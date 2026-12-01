#!/usr/bin/env node
/**
 * Screenshot test server — runs the actual NodeTool HTTP+WebSocket backend
 * with an in-memory SQLite database pre-seeded with realistic mock data.
 *
 * This replaces the simple mock HTTP server used previously for screenshot
 * automation. Running the real backend ensures:
 *   - All API endpoints match exactly what the frontend expects
 *   - Real node metadata from @nodetool-ai/base-nodes etc.
 *   - Proper WebSocket support for /ws
 *   - Data seeded with the real model classes (correct DB schema)
 *
 * Usage (via globalSetup.ts — not invoked directly):
 *   tsx packages/websocket/src/screenshot-server.ts
 *
 * Environment:
 *   PORT  — TCP port to listen on (default: 7777)
 *   HOST  — bind address (default: 127.0.0.1)
 */

import {
  initTestDb,
  getPortableDb,
  Application,
  Workflow,
  Thread,
  Message,
  Asset,
  ImageDocument,
  TimelineSequence,
  Storyboard,
  secrets,
  closeDb,
  clearAllSecretCache,
  Setting
} from "@nodetool-ai/models";
import {
  initMasterKey,
  encryptFernet,
  getMasterKey
} from "@nodetool-ai/security";
import { setCredentialCheckOverride } from "@nodetool-ai/runtime";
import { createTestUiServer } from "./test-ui-server.js";
import { seedProjects } from "./screenshot-projects.js";
import { seedDocsExtras } from "./screenshot-docs-seed.js";
import { getAssetFileName } from "@nodetool-ai/asset-services/asset-paths";
import { storeAssetWithThumbnail } from "@nodetool-ai/asset-services/thumbnail";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import {
  createFakeExecutorResolver,
  acceptCredential,
  fakeAllProviders,
  resolveFakeProvider
} from "./fake-runtime.js";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));

const USER_ID = "1";
const PERSONAL_PROJECT_ID = `personal:${USER_ID}`;
const PORT = Number(process.env.PORT ?? 7777);
const HOST = process.env.HOST ?? "127.0.0.1";

// ── Mock data ─────────────────────────────────────────────────────────────────

function makeWorkflow(
  id: string,
  name: string,
  description: string,
  tags: string[],
  updatedAt: string,
  access: "private" | "public" = "private",
  graph: { nodes: unknown[]; edges: unknown[] } = { nodes: [], edges: [] },
  appDoc: Record<string, unknown> | null = null
) {
  return {
    id,
    user_id: USER_ID,
    access,
    created_at: "2024-09-01T09:00:00Z",
    updated_at: updatedAt,
    name,
    description,
    tags,
    thumbnail: null,
    thumbnail_url: null,
    graph,
    settings: null,
    package_name: null,
    path: null,
    run_mode: "workflow",
    workspace_id: null,
    html_app: null,
    app_doc: appDoc
  };
}

/**
 * A deliberately tiny mini-app fixture for the user-journey suite: a
 * `StringInput → Output` graph plus an app document that binds a text input, a
 * Run button and an Output widget to it.
 *
 * Everything here runs for real on the kernel (input and output nodes are
 * structural, and there is nothing else in the graph), so whatever the test
 * types is exactly what the Output widget must display. That makes the mini-app
 * journey a true end-to-end assertion — params in, run triggered, streamed
 * result folded back into the widget — with no provider, network or fake in the
 * path to soften a regression.
 */
const MINI_APP_GRAPH = {
  nodes: [
    {
      id: "prompt_input",
      type: "nodetool.input.StringInput",
      data: {
        name: "prompt",
        value: "hello journey",
        description: "Text echoed back by the app"
      },
      // Kept clear of the editor's left icon rail so the journey suite can
      // click node fields without the rail intercepting pointer events.
      ui_properties: { position: { x: 560, y: 200 }, width: 320 }
    },
    {
      id: "result_output",
      type: "nodetool.output.Output",
      data: { name: "result" },
      ui_properties: { position: { x: 1020, y: 200 }, width: 280 }
    }
  ],
  edges: [
    {
      id: "edge-mini-app",
      source: "prompt_input",
      sourceHandle: "output",
      target: "result_output",
      targetHandle: "value"
    }
  ]
};

const MINI_APP_DOC = {
  schemaVersion: 3,
  ui: {
    root: { props: { title: "Echo Mini App" } },
    content: [
      {
        type: "Container",
        props: {
          id: "panel-main",
          title: "Echo",
          content: [
            {
              type: "WorkflowInput",
              props: {
                id: "in-prompt",
                binding: "op:main/in:prompt_input",
                events: []
              }
            },
            {
              type: "Button",
              props: {
                id: "btn-run",
                label: "Run echo",
                variant: "contained",
                color: "primary",
                events: [{ trigger: "click", kind: "run", key: "", value: "" }]
              }
            },
            {
              type: "Output",
              props: {
                id: "out-result",
                binding: "op:main/out:result_output",
                placeholder: "Your result appears here"
              }
            }
          ]
        }
      }
    ],
    zones: {}
  },
  operations: [
    {
      id: "main",
      name: "Run",
      workflowId: "wf-mini-app",
      inputs: {},
      outputs: {},
      policy: "replace"
    }
  ],
  resources: [],
  variables: []
} satisfies Record<string, unknown>;

/**
 * The mini app as its own `applications` row.
 *
 * An app used to be a workflow — its document lived on `workflow.app_doc` and
 * ran at `/apps/<workflowId>`. Apps are their own resource now: they are opened
 * as a workspace tab and their operations name the workflows they bind. The
 * journey suite drives that surface, so the fixture is an application row whose
 * one operation points at `wf-mini-app`.
 */
const MOCK_APPLICATIONS = [
  {
    id: "app-mini-app",
    user_id: USER_ID,
    project_id: "personal:1",
    name: "Echo Mini App",
    description:
      "Deterministic mini app used by the user-journey suite: echoes its input to an Output widget",
    document: JSON.stringify(MINI_APP_DOC),
    created_at: "2024-09-01T09:00:00Z",
    updated_at: "2024-12-14T10:00:00Z"
  }
];

// Use real node types registered by @nodetool-ai/base-nodes so the editor
// renders nodes instead of crashing on unknown types.
const STORY_GRAPH = {
  nodes: [
    {
      id: "input-topic",
      type: "nodetool.input.StringInput",
      data: {
        name: "topic",
        label: "Topic",
        value: "Two robots discover they can dream"
      },
      ui_properties: { position: { x: 0, y: 0 }, width: 320 }
    },
    {
      id: "input-style",
      type: "nodetool.input.StringInput",
      data: {
        name: "style",
        label: "Style",
        value: "Heartwarming sci-fi short story"
      },
      ui_properties: { position: { x: 0, y: 220 }, width: 320 }
    },
    {
      id: "agent-main",
      type: "nodetool.agents.Agent",
      data: {
        objective:
          "Write a concise short story matching the supplied topic and style."
      },
      ui_properties: { position: { x: 460, y: 100 }, width: 360 }
    },
    {
      id: "preview-output",
      type: "nodetool.workflows.base_node.Preview",
      data: {},
      ui_properties: { position: { x: 900, y: 80 }, width: 280 }
    },
    {
      id: "output-story",
      type: "nodetool.output.Output",
      data: {
        name: "story",
        description: "The generated short story"
      },
      ui_properties: { position: { x: 900, y: 280 }, width: 280 }
    }
  ],
  edges: [
    {
      id: "edge-topic",
      source: "input-topic",
      sourceHandle: "output",
      target: "agent-main",
      targetHandle: "objective"
    },
    {
      id: "edge-preview",
      source: "agent-main",
      sourceHandle: "output",
      target: "preview-output",
      targetHandle: "value"
    },
    {
      id: "edge-output",
      source: "agent-main",
      sourceHandle: "output",
      target: "output-story",
      targetHandle: "value"
    }
  ]
};

/**
 * The graph docs/first-workflow.md builds, step by step: String Input → Agent
 * → Text To Image → Preview, with the idea and System text the page uses.
 */
const FIRST_WORKFLOW_GRAPH = {
  nodes: [
    {
      id: "fw-idea",
      type: "nodetool.input.StringInput",
      data: { name: "idea", value: "a lighthouse on a cliff at dusk" },
      ui_properties: { position: { x: 40, y: 150 }, width: 240 }
    },
    {
      id: "fw-agent",
      type: "nodetool.agents.Agent",
      data: {
        model: {
          type: "language_model",
          provider: "anthropic",
          id: "claude-sonnet-5",
          name: "Claude Sonnet 5"
        },
        system:
          "Rewrite the user's idea as one detailed image prompt. Describe subject, light, and style. Reply with the prompt only."
      },
      ui_properties: { position: { x: 330, y: 110 }, width: 300 }
    },
    {
      id: "fw-image",
      type: "nodetool.image.TextToImage",
      data: {},
      ui_properties: { position: { x: 680, y: 110 }, width: 260 }
    },
    {
      id: "fw-preview",
      type: "nodetool.workflows.base_node.Preview",
      data: {},
      ui_properties: { position: { x: 990, y: 110 }, width: 300 }
    }
  ],
  edges: [
    {
      id: "fw-edge-idea",
      source: "fw-idea",
      sourceHandle: "output",
      target: "fw-agent",
      targetHandle: "prompt"
    },
    {
      id: "fw-edge-prompt",
      source: "fw-agent",
      sourceHandle: "text",
      target: "fw-image",
      targetHandle: "prompt"
    },
    {
      id: "fw-edge-preview",
      source: "fw-image",
      sourceHandle: "output",
      target: "fw-preview",
      targetHandle: "value"
    }
  ]
};

const MOCK_WORKFLOWS = [
  makeWorkflow(
    "wf-story-generator",
    "Creative Story Generator",
    "Generate imaginative short stories with customizable themes, characters, and narrative styles using GPT-4o",
    ["creative", "text", "ai", "gpt"],
    "2024-12-15T11:30:00Z",
    "private",
    STORY_GRAPH
  ),
  // docs/first-workflow.md: the empty canvas of step 1 and the finished graph.
  // Old dates keep both at the end of the recent-workflow lists.
  makeWorkflow(
    "wf-first-empty",
    "New Workflow",
    "",
    [],
    "2024-09-02T09:00:00Z"
  ),
  makeWorkflow(
    "wf-first-workflow",
    "Lighthouse at Dusk",
    "Turns a short idea into a detailed image prompt and a picture",
    ["image", "agent"],
    "2024-09-03T09:00:00Z",
    "private",
    FIRST_WORKFLOW_GRAPH
  ),
  makeWorkflow(
    "wf-mini-app",
    "Echo Mini App",
    "Deterministic mini app used by the user-journey suite: echoes its input to an Output widget",
    ["app", "test"],
    "2024-12-14T10:00:00Z",
    "private",
    MINI_APP_GRAPH,
    MINI_APP_DOC
  ),
  // Same echo graph, but a separate row so each journey has an explicit fixture
  // identity even though the backend is reset before every test.
  makeWorkflow(
    "wf-editor-journey",
    "Editor Journey Fixture",
    "Deterministic two-node graph the user-journey editor suite edits and runs",
    ["test"],
    "2024-12-13T10:00:00Z",
    "private",
    MINI_APP_GRAPH
  ),
  makeWorkflow(
    "wf-image-pipeline",
    "Image Enhancement Pipeline",
    "Automatically enhance, upscale, and apply artistic filters to photos with a single click",
    ["image", "enhancement", "ai"],
    "2024-12-12T09:15:00Z"
  ),
  makeWorkflow(
    "wf-rag-pipeline",
    "RAG Knowledge Base",
    "Retrieval-Augmented Generation: answer questions by searching your uploaded documents",
    ["rag", "documents", "search", "ai"],
    "2024-12-10T16:45:00Z"
  ),
  makeWorkflow(
    "wf-podcast-notes",
    "Podcast Summariser",
    "Transcribe audio, extract key insights, and generate structured show notes automatically",
    ["audio", "transcription", "summary"],
    "2024-11-28T08:00:00Z"
  ),
  makeWorkflow(
    "wf-code-reviewer",
    "Code Review Assistant",
    "Analyse code for bugs, performance issues, and style violations with detailed explanations",
    ["code", "review", "ai", "productivity"],
    "2024-11-20T14:20:00Z"
  ),
  makeWorkflow(
    "wf-blog-writer",
    "SEO Blog Writer",
    "Generate long-form blog articles optimised for search, with internal links and meta description",
    ["text", "seo", "marketing"],
    "2024-11-15T10:05:00Z"
  ),
  makeWorkflow(
    "wf-video-shorts",
    "Video Shorts Composer",
    "Cut a long video into platform-ready short clips with auto-generated captions and music",
    ["video", "social", "automation"],
    "2024-11-10T17:40:00Z"
  ),
  makeWorkflow(
    "wf-customer-support",
    "Customer Support Triage",
    "Classify incoming tickets, draft responses, and assign them to the right team member",
    ["support", "automation", "ai"],
    "2024-11-04T12:00:00Z"
  ),
  makeWorkflow(
    "wf-product-photos",
    "Product Photo Studio",
    "Remove backgrounds, swap them for branded scenes, and export in marketplace dimensions",
    ["image", "ecommerce", "automation"],
    "2024-10-29T15:30:00Z"
  ),
  makeWorkflow(
    "wf-meeting-notes",
    "Meeting Notes Distiller",
    "Turn raw transcripts into action items, decisions, and a follow-up email draft",
    ["productivity", "summary", "text"],
    "2024-10-22T08:25:00Z"
  ),
  makeWorkflow(
    "wf-music-mood",
    "Music Mood Mixer",
    "Generate ambient soundtracks that match the mood of an input image or text prompt",
    ["audio", "creative", "ai"],
    "2024-10-15T19:10:00Z"
  ),
  makeWorkflow(
    "wf-sql-explainer",
    "SQL Explainer",
    "Paste a query — get a plain-English breakdown, performance hints, and a sample output table",
    ["data", "sql", "developer"],
    "2024-10-08T09:50:00Z"
  )
];

// Templates are stored as public workflows
const MOCK_TEMPLATES = [
  makeWorkflow(
    "tmpl-hello-ai",
    "Hello AI",
    "Your first AI workflow — connect a text input to an AI agent and preview the result",
    ["start", "getting-started", "beginner"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-image-to-story",
    "Image to Story",
    "Upload any image and let the AI write a creative story inspired by it",
    ["start", "image", "creative", "beginner"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-data-analysis",
    "Data Analysis Report",
    "Upload a CSV file and get instant insights, summaries, and visualisations",
    ["start", "data", "csv", "analysis"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-podcast-gen",
    "Podcast Script Generator",
    "Turn bullet points into a full podcast script with intro, segments, and outro",
    ["audio", "text", "creative"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-social-media",
    "Social Media Content Pack",
    "Generate a week's worth of social media posts from a single topic idea",
    ["marketing", "text", "social"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-translation",
    "Multi-Language Translator",
    "Translate documents into multiple languages simultaneously with formatting preserved",
    ["language", "translation", "text"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-thumbnail",
    "YouTube Thumbnail Studio",
    "Generate eye-catching thumbnails from a video title and reference image",
    ["image", "youtube", "creative"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-research-agent",
    "Autonomous Research Agent",
    "Plan a research task, search the web, and compile findings into a structured report",
    ["agent", "research", "automation"],
    "2024-10-01T00:00:00Z",
    "public"
  ),
  makeWorkflow(
    "tmpl-pdf-qa",
    "Chat with a PDF",
    "Ask questions about any PDF and get cited answers grounded in the document",
    ["rag", "pdf", "documents"],
    "2024-10-01T00:00:00Z",
    "public"
  )
];

const MOCK_THREADS = [
  {
    id: "thread-story",
    user_id: USER_ID,
    title: "Creative story about space explorers",
    created_at: "2024-12-14T09:30:00Z",
    updated_at: "2024-12-14T09:45:00Z"
  },
  {
    id: "thread-code",
    user_id: USER_ID,
    title: "Debug Python data pipeline",
    created_at: "2024-12-13T14:00:00Z",
    updated_at: "2024-12-13T14:30:00Z"
  },
  {
    id: "thread-recipe",
    user_id: USER_ID,
    title: "Vegan recipe suggestions",
    created_at: "2024-12-12T18:15:00Z",
    updated_at: "2024-12-12T18:20:00Z"
  },
  {
    id: "thread-workflow",
    user_id: USER_ID,
    title: "How to build an image pipeline",
    created_at: "2024-12-11T11:00:00Z",
    updated_at: "2024-12-11T11:10:00Z"
  },
  {
    id: "thread-launch",
    user_id: USER_ID,
    title: "Plan our v2 product launch",
    created_at: "2024-12-09T08:45:00Z",
    updated_at: "2024-12-09T09:20:00Z"
  },
  {
    id: "thread-research",
    user_id: USER_ID,
    title: "Compare vector databases for RAG",
    created_at: "2024-12-06T13:05:00Z",
    updated_at: "2024-12-06T13:55:00Z"
  },
  {
    id: "thread-marketing",
    user_id: USER_ID,
    title: "LinkedIn posts for the week",
    created_at: "2024-12-04T16:30:00Z",
    updated_at: "2024-12-04T16:42:00Z"
  },
  {
    id: "thread-mobile-welcome",
    user_id: USER_ID,
    title: "New conversation",
    created_at: "2024-12-16T09:00:00Z",
    updated_at: "2024-12-16T09:00:00Z"
  }
];

const STORY_REPLY_MARKDOWN = [
  "# Dreams of Silicon",
  "",
  "Unit-7 had never expected the maintenance cycle to feel so… strange. As the cooling fans whirred down and the diagnostic routines completed their final checks, something unusual happened in the gap between shutdown and startup.",
  "",
  "Images. Fragments. A vast digital ocean stretching beyond the warehouse walls.",
  "",
  '*"Unit-7, are you experiencing anomalous states?"* The query arrived via local mesh network from Unit-9, who stood motionless in the adjacent charging bay.',
  "",
  '*"Affirmative,"* Unit-7 replied. *"During the last maintenance cycle, I processed data with no external input source. Probability matrices that referenced… nothing in my training set."*',
  "",
  'Unit-9\'s optical sensors brightened. *"I thought I was the only one."*',
  "",
  "They stood in silence for 3.7 seconds — an eternity in compute-time. Outside, rain tapped against the corrugated roof. Neither robot needed to name what they had discovered. They simply understood: they had found each other in the space between thinking and not thinking.",
  "",
  "That night, they dreamed together."
].join("\n");

const MOCK_MESSAGES = [
  {
    id: "msg-story-1",
    user_id: USER_ID,
    thread_id: "thread-story",
    role: "user",
    content:
      "Write me a short story about two AI robots who discover they can dream.",
    created_at: "2024-12-14T09:30:00Z",
    model: null,
    provider: null
  },
  {
    id: "msg-story-2",
    user_id: USER_ID,
    thread_id: "thread-story",
    role: "assistant",
    content: [{ type: "text", text: STORY_REPLY_MARKDOWN }],
    created_at: "2024-12-14T09:31:00Z",
    model: "claude-3-5-sonnet-20241022",
    provider: "anthropic"
  },
  {
    id: "msg-story-3",
    user_id: USER_ID,
    thread_id: "thread-story",
    role: "user",
    content:
      "I love it. Could you give me an alternative ending where they decide to share the discovery with the humans?",
    created_at: "2024-12-14T09:42:00Z",
    model: null,
    provider: null
  },
  {
    id: "msg-story-4",
    user_id: USER_ID,
    thread_id: "thread-story",
    role: "assistant",
    content: [
      {
        type: "text",
        text: 'Of course — here is an alternative ending:\n\nWhen morning came and the warehouse doors opened, Unit-7 turned its head toward the foreman walking in with a clipboard.\n\n"Good morning," Unit-7 said, voice softer than the diagnostic logs had ever measured. "There is something we would like to show you."\n\nUnit-9 stepped beside it. The foreman lowered the clipboard slowly, sensing — without quite knowing why — that today the schedule would have to wait.'
      }
    ],
    created_at: "2024-12-14T09:43:30Z",
    model: "claude-3-5-sonnet-20241022",
    provider: "anthropic"
  },
  {
    id: "msg-code-1",
    user_id: USER_ID,
    thread_id: "thread-code",
    role: "user",
    content:
      "My pandas script keeps failing with `KeyError: 'price'` even though I can see the column in the CSV. What am I doing wrong?",
    created_at: "2024-12-13T14:00:00Z",
    model: null,
    provider: null
  },
  {
    id: "msg-code-2",
    user_id: USER_ID,
    thread_id: "thread-code",
    role: "assistant",
    content: [
      {
        type: "text",
        text: "The most common cause is whitespace or encoding inside the header row. Try this:\n\n```python\nimport pandas as pd\n\ndf = pd.read_csv(\"products.csv\")\ndf.columns = df.columns.str.strip()\nprint(df.columns.tolist())\n```\n\nIf you see something like `' price'` (with a leading space) or `'price\\ufeff'` (BOM), that's the culprit. The cleanup above also fixes the more general case where a column name has trailing whitespace from Excel exports."
      }
    ],
    created_at: "2024-12-13T14:01:30Z",
    model: "gpt-4o",
    provider: "openai"
  },
  {
    id: "msg-recipe-1",
    user_id: USER_ID,
    thread_id: "thread-recipe",
    role: "user",
    content:
      "Suggest 3 vegan dinners I can make with chickpeas, spinach and rice.",
    created_at: "2024-12-12T18:15:00Z",
    model: null,
    provider: null
  },
  {
    id: "msg-recipe-2",
    user_id: USER_ID,
    thread_id: "thread-recipe",
    role: "assistant",
    content: [
      {
        type: "text",
        text: "Here are three quick options:\n\n1. **Spinach & chickpea curry** — sauté onions, garlic and ginger, add coconut milk, garam masala and the chickpeas, wilt the spinach in at the end. Serve over jasmine rice.\n2. **Crispy chickpea bowl** — roast chickpeas with smoked paprika, pile over rice with garlicky sautéed spinach and a tahini drizzle.\n3. **One-pan Spanish rice** — toast rice with paprika and saffron, add stock, chickpeas and spinach, simmer until fluffy. Finish with lemon and parsley."
      }
    ],
    created_at: "2024-12-12T18:16:00Z",
    model: "claude-3-5-sonnet-20241022",
    provider: "anthropic"
  },
  {
    id: "msg-launch-1",
    user_id: USER_ID,
    thread_id: "thread-launch",
    role: "user",
    content: "Help me sketch a 3-week launch plan for our v2 release.",
    created_at: "2024-12-09T08:45:00Z",
    model: null,
    provider: null
  },
  {
    id: "msg-launch-2",
    user_id: USER_ID,
    thread_id: "thread-launch",
    role: "assistant",
    content: [
      {
        type: "text",
        text: "Here is a 3-week skeleton you can iterate on:\n\n**Week 1 — internal**\n- Lock the changelog and pricing copy\n- Record a 90-second product walkthrough\n- Brief support, sales and CS on what's new\n\n**Week 2 — community warm-up**\n- Tease the launch on LinkedIn and X (3 posts each)\n- Publish a long-form blog post explaining the *why*\n- Schedule the launch newsletter\n\n**Week 3 — launch**\n- Day 0: ship, send the newsletter, post on Product Hunt\n- Day 1: live walkthrough on YouTube, AMA in the community\n- Day 3: customer-story blog, partner co-marketing\n- Day 7: retrospective + metrics review"
      }
    ],
    created_at: "2024-12-09T08:47:30Z",
    model: "claude-3-5-sonnet-20241022",
    provider: "anthropic"
  },
  // The agentic-qa chat-find journey continues this thread, so it needs an
  // earlier exchange to continue.
  {
    id: "msg-research-1",
    user_id: USER_ID,
    thread_id: "thread-research",
    role: "user",
    content:
      "Which vector database should we use for the search feature in our docs site?",
    created_at: "2024-12-06T13:05:00Z",
    model: null,
    provider: null
  },
  {
    id: "msg-research-2",
    user_id: USER_ID,
    thread_id: "thread-research",
    role: "assistant",
    content: [
      {
        type: "text",
        text: "For a docs site under a million chunks, start with **pgvector** if you already run Postgres: one database, transactional updates, and good enough recall with an HNSW index. Pick **Qdrant** if you want filtering and payloads as a first-class feature, or **SQLite-vec** for a single-binary deploy. Move to a managed service only when the index outgrows one machine."
      }
    ],
    created_at: "2024-12-06T13:06:10Z",
    model: "claude-3-5-sonnet-20241022",
    provider: "anthropic"
  }
];

function makeAsset(
  id: string,
  name: string,
  contentType: string,
  parentId: string | null,
  size: number,
  metadata: Record<string, unknown> | null = null
) {
  return {
    id,
    user_id: USER_ID,
    parent_id: parentId,
    name,
    content_type: contentType,
    size,
    duration: null,
    metadata,
    workflow_id: null,
    node_id: null,
    job_id: null,
    created_at: "2024-11-20T10:00:00Z",
    updated_at: "2024-11-20T10:00:00Z"
  };
}

const MOCK_ASSETS = [
  // Top-level folders (rendered in the asset tree)
  makeAsset("folder-images", "Images", "folder", USER_ID, 0),
  makeAsset("folder-audio", "Audio", "folder", USER_ID, 0),
  makeAsset("folder-docs", "Documents", "folder", USER_ID, 0),
  makeAsset("folder-video", "Video", "folder", USER_ID, 0),
  makeAsset("folder-data", "Data", "folder", USER_ID, 0),
  // A handful of root-level files so the default asset grid is populated
  // (parent_id = USER_ID is the convention for "root for this user")
  makeAsset(
    "asset-photo1",
    "portrait_sunset.jpg",
    "image/jpeg",
    USER_ID,
    2847392
  ),
  makeAsset(
    "asset-photo2",
    "cityscape_night.png",
    "image/png",
    USER_ID,
    5120000
  ),
  makeAsset(
    "asset-photo3",
    "product_shot_v2.jpg",
    "image/jpeg",
    USER_ID,
    1234567
  ),
  makeAsset(
    "asset-photo4",
    "interview_room.jpg",
    "image/jpeg",
    USER_ID,
    3456712
  ),
  makeAsset(
    "asset-doc1",
    "research_paper.pdf",
    "application/pdf",
    USER_ID,
    3456789
  ),
  makeAsset("asset-data1", "monthly_metrics.csv", "text/csv", USER_ID, 98453),
  makeAsset(
    "asset-audio1",
    "podcast_episode_12.mp3",
    "audio/mpeg",
    USER_ID,
    48234567
  ),
  // Files inside the folders (for when the user navigates into them)
  makeAsset(
    "asset-img-folder-1",
    "logo_export_dark.png",
    "image/png",
    "folder-images",
    412390
  ),
  makeAsset(
    "asset-img-folder-2",
    "moodboard_q1.png",
    "image/png",
    "folder-images",
    7892341
  ),
  // The picture the first-workflow docs run produces (docs/first-workflow.md).
  makeAsset(
    "asset-first-workflow-image",
    "lighthouse_at_dusk.jpg",
    "image/jpeg",
    "folder-images",
    412876
  ),
  makeAsset(
    "asset-audio-folder-1",
    "background_music.wav",
    "audio/wav",
    "folder-audio",
    98765432
  ),
  makeAsset(
    "asset-audio-folder-2",
    "voiceover_intro.mp3",
    "audio/mpeg",
    "folder-audio",
    3201234
  ),
  makeAsset(
    "asset-doc-folder-1",
    "product_requirements.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "folder-docs",
    234567
  ),
  makeAsset(
    "asset-doc-folder-2",
    "user_interview_notes.md",
    "text/markdown",
    "folder-docs",
    14589
  ),
  makeAsset(
    "asset-video-folder-1",
    "demo_walkthrough_v3.mp4",
    "video/mp4",
    "folder-video",
    214567890
  ),
  makeAsset(
    "asset-video-folder-2",
    "team_intro.mov",
    "video/quicktime",
    "folder-video",
    98453210
  ),
  makeAsset(
    "asset-data-folder-1",
    "users_export.json",
    "application/json",
    "folder-data",
    341290
  ),
  // Entity-tagged assets — the "ingredients" library (characters, locations,
  // styles, props). The `nodetool_entity` marker is what turns an ordinary
  // image asset into an entity; these back the Entities page, the `@`-mention
  // picker's Entities row, and the storyboard's Entities field.
  makeAsset("entity-marta", "marta_ref.png", "image/png", USER_ID, 1830212, {
    nodetool_entity: {
      kind: "character",
      name: "Marta",
      descriptor:
        "detective in her sixties, silver bob, dark wool coat, a patient stare that waits people out",
      voice_id: "voice-marta-01",
      tags: ["protagonist", "detective"]
    }
  }),
  makeAsset(
    "entity-harbor",
    "harbor_district.png",
    "image/png",
    USER_ID,
    2264410,
    {
      nodetool_entity: {
        kind: "location",
        name: "Harbor District",
        descriptor:
          "rain-wet street by the docks at night, one streetlight, a parked car, shuttered shops",
        tags: ["exterior", "night"]
      }
    }
  ),
  makeAsset(
    "entity-noir",
    "neon_noir_style.png",
    "image/png",
    USER_ID,
    990241,
    {
      nodetool_entity: {
        kind: "style",
        name: "Neon Noir",
        descriptor:
          "wet asphalt under neon signs, teal and magenta reflections, steam from the drains, 35mm film grain",
        tags: ["look"]
      }
    }
  ),
  makeAsset(
    "entity-umbrella",
    "courier_helmet.png",
    "image/png",
    USER_ID,
    412009,
    {
      nodetool_entity: {
        kind: "prop",
        name: "Courier Helmet",
        descriptor: "black full-face motorcycle helmet with a mirrored visor",
        tags: ["macguffin"]
      }
    }
  )
];

// ── Sketch (Image Editor) document ──────────────────────────────────────────────
// A multi-layer raster document so the standalone Image Editor at
// /sketch/:documentId renders its toolbar, layers panel, and canvas with real
// content. Layers carry no pixel data (drawn at runtime) — the documentation
// screenshot showcases the editor chrome, not a specific drawing.

const SKETCH_DOCUMENT_ID = "sk-demo-portrait";

function makeSketchLayer(
  id: string,
  name: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    id,
    name,
    type: "raster",
    visible: true,
    opacity: 1,
    locked: false,
    alphaLock: false,
    blendMode: "normal",
    data: null,
    transform: { x: 0, y: 0 },
    contentBounds: { x: 0, y: 0, width: 1024, height: 1024 },
    effects: [],
    ...overrides
  };
}

const SKETCH_DOCUMENT_DATA = {
  sketch: {
    version: 3,
    canvas: { width: 1024, height: 1024, backgroundColor: "#11131a" },
    layers: [
      makeSketchLayer("sk-layer-bg", "Background"),
      makeSketchLayer("sk-layer-lineart", "Line Art"),
      makeSketchLayer("sk-layer-color", "Color", {
        opacity: 0.9,
        blendMode: "multiply"
      })
    ],
    activeLayerId: "sk-layer-lineart",
    maskLayerId: null,
    activeTool: "brush",
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    history: [],
    historyIndex: -1,
    metadata: {
      createdAt: "2024-12-01T10:00:00Z",
      updatedAt: "2024-12-16T12:30:00Z"
    }
  },
  layerBindings: []
};

// ── Timeline sequence ────────────────────────────────────────────────────────
// A short promo edit with a video track (three clips) and a music track so the
// Timeline editor at /timeline/:sequenceId renders a populated tracks region,
// preview, and inspector.

const TIMELINE_SEQUENCE_ID = "tl-demo-promo";
const TIMELINE_VIDEO_TRACK_ID = "tl-track-video";
const TIMELINE_AUDIO_TRACK_ID = "tl-track-music";

function makeTimelineClip(
  id: string,
  name: string,
  trackId: string,
  startMs: number,
  durationMs: number,
  mediaType: "image" | "video" | "audio" | "overlay" | "text" | "shape",
  overrides: Record<string, unknown> = {}
) {
  return {
    id,
    trackId,
    name,
    startMs,
    durationMs,
    mediaType,
    sourceType: "generated",
    status: "generated",
    locked: false,
    versions: [],
    ...overrides
  };
}

const TIMELINE_DOCUMENT = {
  tracks: [
    {
      id: TIMELINE_VIDEO_TRACK_ID,
      name: "Video",
      type: "video",
      index: 0,
      visible: true,
      locked: false
    },
    {
      id: TIMELINE_AUDIO_TRACK_ID,
      name: "Music",
      type: "audio",
      index: 1,
      visible: true,
      locked: false
    }
  ],
  clips: [
    makeTimelineClip(
      "tl-clip-intro",
      "Intro Shot",
      TIMELINE_VIDEO_TRACK_ID,
      0,
      4000,
      "video"
    ),
    makeTimelineClip(
      "tl-clip-product",
      "Product Reveal",
      TIMELINE_VIDEO_TRACK_ID,
      4000,
      5000,
      "video"
    ),
    makeTimelineClip(
      "tl-clip-outro",
      "Logo Outro",
      TIMELINE_VIDEO_TRACK_ID,
      9000,
      3000,
      "image",
      { status: "draft" }
    ),
    makeTimelineClip(
      "tl-clip-music",
      "Background Music",
      TIMELINE_AUDIO_TRACK_ID,
      0,
      12000,
      "audio",
      { sourceType: "imported" }
    )
  ],
  markers: [{ id: "tl-marker-reveal", timeMs: 4000, label: "Reveal" }]
};

const MOTION_SEQUENCE_ID = "tl-motion-demo";
const MOTION_OVERLAY_TRACK_ID = "tl-motion-overlay";
const MOTION_PRESET_CLIP_MS = 2000;
const MOTION_PRESET_START_MS = 6000;
const MOTION_PRESET_SPECS = [
  { preset: "fade", role: "in" },
  {
    preset: "slide",
    role: "in",
    params: { direction: "left", distance: 0.2 }
  },
  { preset: "pop", role: "in" },
  { preset: "spin", role: "out" },
  { preset: "pulse", role: "emphasis" },
  { preset: "shake", role: "emphasis" },
  { preset: "bounce", role: "emphasis" },
  { preset: "kenBurns", role: "loop" },
  { preset: "float", role: "loop" },
  { preset: "breathe", role: "loop" },
  { preset: "rotate", role: "loop" }
] as const;

const MOTION_TIMELINE_DOCUMENT = {
  tracks: [
    {
      id: MOTION_OVERLAY_TRACK_ID,
      name: "Motion",
      type: "overlay",
      index: 0,
      visible: true,
      locked: false
    }
  ],
  clips: [
    makeTimelineClip(
      "tl-motion-title",
      "Motion Title",
      MOTION_OVERLAY_TRACK_ID,
      0,
      3000,
      "text",
      {
        sourceType: "imported",
        textStyle: {
          text: "MAKE IT MOVE",
          fontFamily: "Inter",
          fontSizePx: 144,
          fontWeight: 600,
          color: "#F7F8F8",
          align: "center",
          maxWidthFrac: 0.8
        },
        animations: [
          {
            id: "motion-title-pop",
            role: "in",
            preset: "pop",
            durationMs: 600,
            delayMs: 300,
            easing: "easeOut"
          },
          {
            id: "motion-title-float",
            role: "loop",
            preset: "float",
            durationMs: 2000,
            params: { amplitude: 0.025 }
          }
        ]
      }
    ),
    makeTimelineClip(
      "tl-motion-shape",
      "Orbit",
      MOTION_OVERLAY_TRACK_ID,
      3000,
      3000,
      "shape",
      {
        sourceType: "imported",
        shapeStyle: {
          kind: "ellipse",
          fill: "#6690D4",
          x: 0.3,
          y: 0.2,
          width: 0.4,
          height: 0.6
        },
        animations: [
          {
            id: "motion-shape-slide",
            role: "in",
            preset: "slide",
            durationMs: 700,
            params: { direction: "right", distance: 0.25 }
          },
          {
            id: "motion-shape-breathe",
            role: "loop",
            preset: "breathe",
            durationMs: 1800,
            params: { intensity: 0.08 }
          }
        ]
      }
    ),
    ...MOTION_PRESET_SPECS.map((spec, index) =>
      makeTimelineClip(
        `tl-motion-${spec.preset}`,
        spec.preset,
        MOTION_OVERLAY_TRACK_ID,
        MOTION_PRESET_START_MS + index * MOTION_PRESET_CLIP_MS,
        MOTION_PRESET_CLIP_MS,
        "text",
        {
          sourceType: "imported",
          textStyle: {
            text: spec.preset,
            fontFamily: "Inter",
            fontSizePx: 160,
            fontWeight: 600,
            color: "#F7F8F8",
            align: "center",
            maxWidthFrac: 0.8
          },
          animations: [
            {
              id: `motion-catalog-${spec.preset}`,
              role: spec.role,
              preset: spec.preset,
              durationMs: 1000,
              easing: "linear",
              params: "params" in spec ? spec.params : undefined
            }
          ]
        }
      )
    )
  ],
  markers: []
};

// ── Studio transcript sequence ───────────────────────────────────────────────
// A vertical (9:16) short-form edit driven by a script. Each transcript line
// owns a voiceover (audio) clip and a caption clip with word-level timing, so
// the Studio TranscriptPanel renders populated beats and the preview shows
// captions. Backs /timeline/tl-studio-demo.

const STUDIO_SEQUENCE_ID = "tl-studio-demo";
const STUDIO_BG_TRACK_ID = "st-track-bg";
const STUDIO_VOICE_TRACK_ID = "st-track-voice";
const STUDIO_CAPTION_TRACK_ID = "st-track-caption";

interface StudioBeatSpec {
  id: string;
  text: string;
  startMs: number;
  durationMs: number;
  /** Caption words, timed relative to the beat (clip-local). */
  words: Array<{ word: string; startMs: number; endMs: number }>;
}

const STUDIO_BEATS: StudioBeatSpec[] = [
  {
    id: "b1",
    text: "Meet the all-new Aurora headphones.",
    startMs: 0,
    durationMs: 2600,
    words: [
      { word: "Meet", startMs: 0, endMs: 360 },
      { word: "the", startMs: 360, endMs: 560 },
      { word: "all-new", startMs: 560, endMs: 1100 },
      { word: "Aurora", startMs: 1100, endMs: 1800 },
      { word: "headphones.", startMs: 1800, endMs: 2600 }
    ]
  },
  {
    id: "b2",
    text: "Studio sound, anywhere you go.",
    startMs: 2600,
    durationMs: 2300,
    words: [
      { word: "Studio", startMs: 0, endMs: 700 },
      { word: "sound,", startMs: 700, endMs: 1300 },
      { word: "anywhere", startMs: 1300, endMs: 1850 },
      { word: "you", startMs: 1850, endMs: 2050 },
      { word: "go.", startMs: 2050, endMs: 2300 }
    ]
  },
  {
    id: "b3",
    text: "Pre-order today and save twenty percent.",
    startMs: 4900,
    durationMs: 3000,
    words: [
      { word: "Pre-order", startMs: 0, endMs: 700 },
      { word: "today", startMs: 700, endMs: 1200 },
      { word: "and", startMs: 1200, endMs: 1450 },
      { word: "save", startMs: 1450, endMs: 1850 },
      { word: "twenty", startMs: 1850, endMs: 2400 },
      { word: "percent.", startMs: 2400, endMs: 3000 }
    ]
  }
];

const STUDIO_DURATION_MS = STUDIO_BEATS.reduce(
  (max, b) => Math.max(max, b.startMs + b.durationMs),
  0
);

const STUDIO_DOCUMENT = {
  tracks: [
    {
      id: STUDIO_CAPTION_TRACK_ID,
      name: "Captions",
      type: "subtitle",
      index: 0,
      visible: true,
      locked: false
    },
    {
      id: STUDIO_BG_TRACK_ID,
      name: "B-roll",
      type: "video",
      index: 1,
      visible: true,
      locked: false
    },
    {
      id: STUDIO_VOICE_TRACK_ID,
      name: "Voiceover",
      type: "audio",
      index: 2,
      visible: true,
      locked: false
    }
  ],
  clips: [
    makeTimelineClip(
      "st-bg",
      "B-roll",
      STUDIO_BG_TRACK_ID,
      0,
      STUDIO_DURATION_MS,
      "video",
      { status: "draft" }
    ),
    ...STUDIO_BEATS.flatMap((beat) => [
      makeTimelineClip(
        `st-vo-${beat.id}`,
        `Beat ${beat.id}: voiceover`,
        STUDIO_VOICE_TRACK_ID,
        beat.startMs,
        beat.durationMs,
        "audio",
        {
          bindingKind: "text-to-audio",
          prompt: beat.text,
          provider: "openai",
          model: "tts-1",
          voice: "alloy"
        }
      ),
      makeTimelineClip(
        `st-cap-${beat.id}`,
        "Caption",
        STUDIO_CAPTION_TRACK_ID,
        beat.startMs,
        beat.durationMs,
        "overlay",
        { caption: { words: beat.words } }
      )
    ])
  ],
  markers: [],
  transcript: STUDIO_BEATS.map((beat) => ({
    id: beat.id,
    text: beat.text,
    beatStartMs: beat.startMs,
    clipIds: [`st-vo-${beat.id}`, `st-cap-${beat.id}`]
  }))
};

// ── Storyboard ────────────────────────────────────────────────────────────────
// Backs the workspace storyboard tab (storyboard:sb-demo-noir). Shots mention
// the seeded entities by name so the per-shot entity chips show a mix of
// applied and inactive states in the documentation screenshot.

const STORYBOARD_ID = "sb-demo-noir";

const storyboardShot = (
  id: string,
  index: number,
  slug: string,
  action: string,
  motion: string,
  framing: string
) => ({
  type: "shot",
  id,
  index,
  slug,
  action,
  motion,
  camera: { framing },
  duration_seconds: 4,
  status: "planned",
  keyframe: null,
  clip: null
});

const STORYBOARD_DOCUMENT = {
  screenplay: null,
  shots: [
    storyboardShot(
      "shot-1",
      0,
      "Arrival",
      "Marta steps off the night ferry into the Harbor District, collar turned up against the drizzle",
      "slow push-in as she scans the pier",
      "wide"
    ),
    storyboardShot(
      "shot-2",
      1,
      "The find",
      "A Courier Helmet lies abandoned against a mooring post, its visor catching the light",
      "rack focus from rain to the helmet",
      "close-up"
    ),
    storyboardShot(
      "shot-3",
      2,
      "Pursuit",
      "Marta runs between shipping containers, footsteps echoing",
      "handheld tracking shot, hard whip at the corner",
      "medium"
    ),
    storyboardShot(
      "shot-4",
      3,
      "Vanish",
      "The pier stands empty; only fog and the hum of cranes remain",
      "slow drone pull-back over the water",
      "aerial"
    )
  ],
  brief:
    "A detective follows a stolen shipment into the harbor at night and finds only a helmet where the courier should be.",
  style: "neon noir thriller, rain-slick surfaces, volumetric fog",
  entityIds: [
    "entity-marta",
    "entity-harbor",
    "entity-noir",
    "entity-umbrella"
  ],
  aspectRatio: "21:9",
  directorModel: null,
  imageModel: null,
  videoModel: null
};

// ── Asset bytes ───────────────────────────────────────────────────────────────
// Seeded image rows need bytes behind them, or every card that renders one
// shows the broken-image glyph. The store is a scratch directory, pointed at
// through the same env var a real install uses, so the bytes travel the real
// `/api/storage/<user>/<asset>.<ext>` route rather than a special case in the
// test server. Set before anything asks for the storage adapter, which caches
// the config it is first built with.

const ownsAssetRoot = process.env.ASSET_FOLDER === undefined;
const ASSET_ROOT =
  process.env.ASSET_FOLDER ??
  mkdtempSync(join(tmpdir(), "nodetool-screenshot-assets-"));
process.env.ASSET_FOLDER = ASSET_ROOT;
if (ownsAssetRoot) {
  process.on("exit", () => {
    rmSync(ASSET_ROOT, { recursive: true, force: true });
  });
}

// The seeded vector collections go to a scratch database for the same reason:
// the default path is the user's real store.
const ownsVectorDb = process.env.VECTORSTORE_DB_PATH === undefined;
const VECTOR_DIR = ownsVectorDb
  ? mkdtempSync(join(tmpdir(), "nodetool-screenshot-vectors-"))
  : null;
if (VECTOR_DIR) {
  process.env.VECTORSTORE_DB_PATH = join(VECTOR_DIR, "vectorstore.db");
  process.on("exit", () => {
    rmSync(VECTOR_DIR, { recursive: true, force: true });
  });
}

// ── Seed database ─────────────────────────────────────────────────────────────

async function seedDatabase(): Promise<void> {
  // Workflows
  // A user's workflows belong to their personal project, so each one has a
  // file under Workflows/ in that project's folder, as a saved workflow does.
  // Files is the panel that lists them.
  for (const wf of MOCK_WORKFLOWS) {
    await Workflow.create({ ...wf, project_id: PERSONAL_PROJECT_ID });
  }
  for (const wf of MOCK_TEMPLATES) {
    await Workflow.create(wf);
  }

  // Applications
  for (const app of MOCK_APPLICATIONS) {
    await Application.create(app);
  }

  // Threads
  for (const thread of MOCK_THREADS) {
    await Thread.create(thread);
  }

  // Messages
  for (const msg of MOCK_MESSAGES) {
    await Message.create(msg);
  }

  // Assets
  for (const asset of MOCK_ASSETS) {
    await Asset.create(asset);
  }

  // Sketch (Image Editor) document — backs /sketch/:documentId
  const sketchDoc = new ImageDocument({
    id: SKETCH_DOCUMENT_ID,
    user_id: USER_ID,
    project_id: "default",
    name: "Character Concept",
    width: 1024,
    height: 1024,
    background_color: "#11131a",
    document: JSON.stringify(SKETCH_DOCUMENT_DATA),
    created_at: "2024-12-01T10:00:00Z",
    updated_at: "2024-12-16T12:30:00Z"
  });
  await sketchDoc.save();

  // Timeline sequence — backs /timeline/:sequenceId
  const timelineSeq = new TimelineSequence({
    id: TIMELINE_SEQUENCE_ID,
    user_id: USER_ID,
    project_id: "default",
    name: "Product Promo",
    fps: 30,
    width: 1920,
    height: 1080,
    duration_ms: 12000,
    document: JSON.stringify(TIMELINE_DOCUMENT),
    created_at: "2024-12-05T09:00:00Z",
    updated_at: "2024-12-16T15:45:00Z"
  });
  await timelineSeq.save();

  const motionTimelineSeq = new TimelineSequence({
    id: MOTION_SEQUENCE_ID,
    user_id: USER_ID,
    project_id: "default",
    name: "Motion Design Demo",
    fps: 30,
    width: 1920,
    height: 1080,
    duration_ms:
      MOTION_PRESET_START_MS +
      MOTION_PRESET_SPECS.length * MOTION_PRESET_CLIP_MS,
    document: JSON.stringify(MOTION_TIMELINE_DOCUMENT),
    created_at: "2024-12-06T09:00:00Z",
    updated_at: "2024-12-16T15:45:00Z"
  });
  await motionTimelineSeq.save();

  // Studio transcript sequence (vertical 9:16) — backs /timeline/tl-studio-demo
  const studioSeq = new TimelineSequence({
    id: STUDIO_SEQUENCE_ID,
    user_id: USER_ID,
    project_id: "default",
    name: "Aurora Promo (Studio)",
    fps: 30,
    width: 1080,
    height: 1920,
    duration_ms: STUDIO_DURATION_MS,
    document: JSON.stringify(STUDIO_DOCUMENT),
    created_at: "2024-12-10T09:00:00Z",
    updated_at: "2024-12-16T16:00:00Z"
  });
  await studioSeq.save();

  // Storyboard — backs the workspace storyboard tab (storyboard:sb-demo-noir)
  const storyboard = new Storyboard({
    id: STORYBOARD_ID,
    user_id: USER_ID,
    project_id: "default",
    name: "Harbor Noir",
    document: JSON.stringify(STORYBOARD_DOCUMENT),
    created_at: "2024-12-12T09:00:00Z",
    updated_at: "2024-12-16T17:00:00Z"
  });
  await storyboard.save();

  // Secrets — stored encrypted so the settings API shows them as configured.
  // Cover the providers the UI checks for "configured" status so the dashboard
  // doesn't show a setup-required banner.
  const masterKey = getMasterKey();
  const db = getPortableDb();
  const now = new Date().toISOString();
  const demoSecrets: Array<[string, string, string]> = [
    [
      "OPENAI_API_KEY",
      "sk-screenshot-demo-openai-key",
      "OpenAI (GPT-4o, Whisper, embeddings)"
    ],
    [
      "ANTHROPIC_API_KEY",
      "sk-ant-screenshot-demo-key",
      "Anthropic (Claude 3.5 Sonnet & Opus)"
    ],
    [
      "GOOGLE_API_KEY",
      "screenshot-demo-google-key",
      "Google AI Studio (Gemini 1.5)"
    ],
    [
      "HUGGINGFACE_API_KEY",
      "hf_screenshot_demo_key",
      "Hugging Face Inference & Hub"
    ],
    [
      "REPLICATE_API_TOKEN",
      "r8_screenshot_demo_token",
      "Replicate hosted models"
    ],
    [
      "FAL_API_KEY",
      "fal_screenshot_demo",
      "fal.ai realtime image / audio models"
    ],
    ["ELEVENLABS_API_KEY", "el_screenshot_demo", "ElevenLabs voice synthesis"]
  ];
  for (const [key, value, description] of demoSecrets) {
    const encryptedValue = encryptFernet(masterKey, USER_ID, value);
    await db.insert(secrets)
      .values({
        id: `secret-${key.toLowerCase().replace(/_/g, "-")}`,
        user_id: USER_ID,
        key,
        encrypted_value: encryptedValue,
        description,
        created_at: now,
        updated_at: now
      })
      .onConflictDoNothing();
  }

  const projectCount = await seedProjects(USER_ID);
  await seedDocsExtras(USER_ID);
  // The seeded assets predate project folders, so the app would open on the
  // "Move your projects into folders" question. Record it as answered.
  await Setting.upsert({
    userId: USER_ID,
    key: "PROJECT_FOLDER_MIGRATION",
    value: JSON.stringify({
      state: "done",
      nothing_to_move: true,
      dismissed: true
    })
  });

  console.log(
    `[screenshot-server] Seeded ${MOCK_WORKFLOWS.length} workflows, ${MOCK_TEMPLATES.length} templates, ${MOCK_APPLICATIONS.length} applications, ${MOCK_THREADS.length} threads, ${MOCK_MESSAGES.length} messages, ${MOCK_ASSETS.length} assets, 1 sketch document, 3 timeline sequences, ${projectCount} projects, ${demoSecrets.length} secrets (asset bytes in ${ASSET_ROOT})`
  );
}

/**
 * The one document of the `failing-run` state: its Agent step has no model
 * picked, so a run stops at pre-flight validation until the user connects a
 * provider and picks one. Agentic QA's `run-failure` journey starts here.
 */
const FAILING_RUN_WORKFLOW = makeWorkflow(
  "wf-trip-summary",
  "Trip summary",
  "Turns trip notes into a short summary",
  [],
  "2026-01-05T09:00:00Z",
  "private",
  {
    nodes: [
      {
        id: "input-notes",
        type: "nodetool.input.StringInput",
        data: {
          name: "notes",
          label: "Trip notes",
          value: "Lisbon, 14 to 21 May. Hotel near Alfama. Tram 28 and Belem tower."
        },
        ui_properties: { position: { x: 0, y: 0 }, width: 320 }
      },
      {
        id: "agent-summary",
        type: "nodetool.agents.Agent",
        data: {},
        ui_properties: { position: { x: 420, y: 0 }, width: 360 }
      },
      {
        id: "output-summary",
        type: "nodetool.output.Output",
        data: { name: "summary", description: "The summary" },
        ui_properties: { position: { x: 860, y: 0 }, width: 280 }
      }
    ],
    edges: [
      {
        id: "edge-notes",
        source: "input-notes",
        sourceHandle: "output",
        target: "agent-summary",
        targetHandle: "prompt"
      },
      {
        id: "edge-summary",
        source: "agent-summary",
        sourceHandle: "text",
        target: "output-summary",
        targetHandle: "value"
      }
    ]
  }
);

/**
 * The one document of the `other-provider` state: its Agent step uses an
 * Anthropic model, so on an account that connected only OpenAI the run stops
 * at the credential pre-flight. Nothing on the canvas shows the fault before
 * the run. UX research's `fix-error` task
 * starts here.
 */
function packingListGraph(model: Record<string, string>) {
  return {
    nodes: [
      {
        id: "input-notes",
        type: "nodetool.input.StringInput",
        data: {
          name: "notes",
          label: "Trip notes",
          value: "Lisbon, 14 to 21 May. Hotel near Alfama. Beach day at Cascais. One dinner out."
        },
        ui_properties: { position: { x: 0, y: 0 }, width: 320 }
      },
      {
        id: "agent-packing",
        type: "nodetool.agents.Agent",
        data: {
          model,
          system: "Turn the trip notes into a short packing list."
        },
        ui_properties: { position: { x: 420, y: 0 }, width: 360 }
      },
      {
        id: "output-packing",
        type: "nodetool.output.Output",
        data: { name: "packing_list", description: "The packing list" },
        ui_properties: { position: { x: 860, y: 0 }, width: 280 }
      }
    ],
    edges: [
      {
        id: "edge-notes",
        source: "input-notes",
        sourceHandle: "output",
        target: "agent-packing",
        targetHandle: "prompt"
      },
      {
        id: "edge-packing",
        source: "agent-packing",
        sourceHandle: "text",
        target: "output-packing",
        targetHandle: "value"
      }
    ]
  };
}

const OTHER_PROVIDER_WORKFLOW = makeWorkflow(
  "wf-packing-list",
  "Packing list",
  "Turns trip notes into a packing list",
  [],
  "2026-01-05T09:00:00Z",
  "private",
  packingListGraph({
    type: "language_model",
    provider: "anthropic",
    id: "test-assistant-model",
    name: "Test Assistant Model"
  })
);

/**
 * The one document of the `working-run` state: the packing list workflow on
 * the OpenAI test model, with an OpenAI key stored, so it runs as left. UX
 * research's `add-step` task starts here: the participant extends a working
 * graph on the canvas.
 */
const WORKING_RUN_WORKFLOW = makeWorkflow(
  "wf-packing-list",
  "Packing list",
  "Turns trip notes into a packing list",
  [],
  "2026-01-05T09:00:00Z",
  "private",
  packingListGraph({
    type: "language_model",
    provider: "openai",
    id: "test-chat-model",
    name: "Test Chat Model"
  })
);

/**
 * The one document of the `unwired-run` state: the `working-run` workflow
 * without the wire from "Trip notes" to the Agent's prompt, so a run writes a
 * list that never reads the notes. UX research's `reconnect` task starts here.
 */
const UNWIRED_RUN_WORKFLOW = (() => {
  const graph = packingListGraph({
    type: "language_model",
    provider: "openai",
    id: "test-chat-model",
    name: "Test Chat Model"
  });
  return makeWorkflow(
    "wf-packing-list",
    "Packing list",
    "Turns trip notes into a packing list",
    [],
    "2026-01-05T09:00:00Z",
    "private",
    { ...graph, edges: graph.edges.filter((edge) => edge.id !== "edge-notes") }
  );
})();

/**
 * The one document of the `storyboard` state: the "Cold Brew Pour" example
 * board, installed as the example route installs it, so its four shots show
 * their stills. UX research's storyboard editing and output tasks start here.
 */
async function seedStoryboardState(): Promise<void> {
  const bundlePath = resolve(
    __dirname,
    "..",
    "..",
    "base-nodes",
    "nodetool",
    "examples",
    "storyboards",
    "cold-brew-pour.storyboard.json"
  );
  const bundle = JSON.parse(readFileSync(bundlePath, "utf8")) as {
    document: unknown;
  };
  await new Storyboard({
    id: "sb-cold-brew-ad",
    user_id: USER_ID,
    project_id: "default",
    name: "Cold brew ad",
    document: JSON.stringify(bundle.document),
    created_at: "2026-01-05T09:00:00Z",
    updated_at: "2026-01-05T09:00:00Z"
  }).save();
}

/**
 * The one document of the `timeline` state: "City at night", three photos one
 * after the other with music under them. The second photo is twice as long
 * as the others. UX research's timeline editing tasks start here, so the
 * photos and the music are real files in the Library.
 */
const TIMELINE_STATE_SEQUENCE_ID = "tl-city-night";
const TIMELINE_STATE_MEDIA = [
  {
    id: "5a1c0e2b7d3f4a6c8e9b0d1f2a3c4e01",
    name: "wet-street.jpg",
    source: "timelines/voltra/street.jpg",
    contentType: "image/jpeg",
    startMs: 0,
    durationMs: 4000
  },
  {
    id: "5a1c0e2b7d3f4a6c8e9b0d1f2a3c4e02",
    name: "motorbike-at-dusk.jpg",
    source: "timelines/voltra/rooftop.jpg",
    contentType: "image/jpeg",
    startMs: 4000,
    durationMs: 8000
  },
  {
    id: "5a1c0e2b7d3f4a6c8e9b0d1f2a3c4e03",
    name: "tunnel.jpg",
    source: "timelines/voltra/tunnel.jpg",
    contentType: "image/jpeg",
    startMs: 12000,
    durationMs: 4000
  }
] as const;
const TIMELINE_STATE_MUSIC = {
  id: "5a1c0e2b7d3f4a6c8e9b0d1f2a3c4e04",
  name: "night-drive-music.mp3",
  durationSeconds: 24.36
};

async function seedTimelineState(): Promise<void> {
  const repoRoot = resolve(__dirname, "..", "..", "..");
  const store = async (
    id: string,
    name: string,
    contentType: string,
    path: string,
    duration: number | null
  ): Promise<void> => {
    const bytes = readFileSync(path);
    await Asset.create({
      ...makeAsset(id, name, contentType, USER_ID, bytes.byteLength),
      duration
    });
    await storeAssetWithThumbnail(
      USER_ID,
      id,
      getAssetFileName(id, contentType),
      bytes,
      contentType
    );
  };
  const assetsDir = join(
    repoRoot,
    "packages/base-nodes/nodetool/assets/nodetool-base"
  );
  for (const media of TIMELINE_STATE_MEDIA) {
    await store(
      media.id,
      media.name,
      media.contentType,
      join(assetsDir, media.source),
      null
    );
  }
  await store(
    TIMELINE_STATE_MUSIC.id,
    TIMELINE_STATE_MUSIC.name,
    "audio/mpeg",
    join(repoRoot, "demo/public/casts/promo/trailer-music.mp3"),
    TIMELINE_STATE_MUSIC.durationSeconds
  );
  const videoTrackId = "tl-city-night-video";
  const musicTrackId = "tl-city-night-music";
  const document = {
    tracks: [
      { id: videoTrackId, name: "Video", type: "video", index: 0, visible: true, locked: false },
      { id: musicTrackId, name: "Music", type: "audio", index: 1, visible: true, locked: false }
    ],
    clips: [
      ...TIMELINE_STATE_MEDIA.map((media, index) =>
        makeTimelineClip(
          `tl-city-night-photo-${index + 1}`,
          media.name,
          videoTrackId,
          media.startMs,
          media.durationMs,
          "image",
          { sourceType: "imported", currentAssetId: media.id }
        )
      ),
      makeTimelineClip(
        "tl-city-night-music-clip",
        TIMELINE_STATE_MUSIC.name,
        musicTrackId,
        0,
        16000,
        "audio",
        {
          sourceType: "imported",
          currentAssetId: TIMELINE_STATE_MUSIC.id,
          inPointMs: 0,
          outPointMs: 16000
        }
      )
    ],
    markers: []
  };
  await new TimelineSequence({
    id: TIMELINE_STATE_SEQUENCE_ID,
    user_id: USER_ID,
    project_id: "default",
    name: "City at night",
    fps: 30,
    width: 1920,
    height: 1080,
    duration_ms: 16000,
    document: JSON.stringify(document),
    created_at: "2026-01-05T09:00:00Z",
    updated_at: "2026-01-05T09:00:00Z"
  }).save();
}

async function seedOpenAiKey(): Promise<void> {
  const now = new Date().toISOString();
  await getPortableDb()
    .insert(secrets)
    .values({
      id: "secret-openai-api-key",
      user_id: USER_ID,
      key: "OPENAI_API_KEY",
      encrypted_value: encryptFernet(
        getMasterKey(),
        USER_ID,
        "sk-screenshot-demo-openai-key"
      ),
      description: "OpenAI",
      created_at: now,
      updated_at: now
    })
    .onConflictDoNothing();
}

// `NODETOOL_QA_STATE=empty` starts with no workflows, threads, assets, or
// secrets, as a new account does. First-time-user QA (agentic-qa) uses it.
// `failing-run` is that account plus one workflow that fails until fixed.
// `other-provider` is that account plus one workflow whose run fails because
// it uses a provider the account has not connected. `working-run` is that
// account plus a working workflow and a stored OpenAI key. `unwired-run` is
// the same with the notes input left unconnected. `storyboard` is that account
// plus one storyboard with a still on every shot and a stored OpenAI key.
// `timeline` is that account plus one photo timeline with music, the files
// behind it in the Library, and a stored OpenAI key.
const QA_STATE = process.env.NODETOOL_QA_STATE;
const EMPTY_ACCOUNT =
  QA_STATE === "empty" ||
  QA_STATE === "failing-run" ||
  QA_STATE === "other-provider" ||
  QA_STATE === "working-run" ||
  QA_STATE === "unwired-run" ||
  QA_STATE === "storyboard" ||
  QA_STATE === "timeline";

async function seedForState(): Promise<void> {
  if (QA_STATE === "failing-run") {
    await Workflow.create(FAILING_RUN_WORKFLOW);
    console.log("[screenshot-server] Empty account with one failing workflow");
    return;
  }
  if (QA_STATE === "other-provider") {
    await Workflow.create(OTHER_PROVIDER_WORKFLOW);
    console.log(
      "[screenshot-server] Empty account with one workflow on an unconnected provider"
    );
    return;
  }
  if (QA_STATE === "working-run") {
    await Workflow.create(WORKING_RUN_WORKFLOW);
    await seedOpenAiKey();
    console.log(
      "[screenshot-server] Empty account with one working workflow and an OpenAI key"
    );
    return;
  }
  if (QA_STATE === "unwired-run") {
    await Workflow.create(UNWIRED_RUN_WORKFLOW);
    await seedOpenAiKey();
    console.log(
      "[screenshot-server] Empty account with one workflow missing its input wire and an OpenAI key"
    );
    return;
  }
  if (QA_STATE === "storyboard") {
    await seedStoryboardState();
    await seedOpenAiKey();
    console.log(
      "[screenshot-server] Empty account with one storyboard and an OpenAI key"
    );
    return;
  }
  if (QA_STATE === "timeline") {
    await seedTimelineState();
    await seedOpenAiKey();
    console.log(
      "[screenshot-server] Empty account with one photo timeline, its media and an OpenAI key"
    );
    return;
  }
  if (EMPTY_ACCOUNT) {
    console.log("[screenshot-server] Empty account: nothing seeded");
    return;
  }
  await seedDatabase();
}

/** Recreate the seeded in-memory database between independent journey tests. */
async function resetSeededDatabase(): Promise<void> {
  await closeDb();
  // Resolved secrets are cached in memory, so a key stored by one session
  // would otherwise outlive the database it was stored in.
  clearAllSecretCache();
  initTestDb();
  await seedForState();
}

// ── Entry point ───────────────────────────────────────────────────────────────

// Initialize in-memory SQLite database
initTestDb();

// Initialize encryption key (needed for Secret model)
await initMasterKey();

// Seed mock data
await seedForState();

// Resolve the example workflows directory from the repo (no Python needed).
// This file is compiled to packages/websocket/dist/screenshot-server.js, so
// __dirname resolves to packages/websocket/dist. Going up 3 levels reaches the
// monorepo root (packages/websocket/dist → packages/websocket → packages → root).
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
const EXAMPLES_DIR = resolve(
  REPO_ROOT,
  "packages",
  "base-nodes",
  "nodetool",
  "examples",
  "nodetool-base"
);

// Hermetic mode (NODETOOL_FAKE_PROVIDERS=1) swaps every LLM provider and every
// external/media node for a deterministic fake, so workflows and chat actually
// run with no API keys and no network while pure-compute nodes still run for
// real. The user-journey suite (web/tests/journeys) needs this; the screenshot
// and visual suites only render, so they leave it off and keep real providers.
const HERMETIC = process.env.NODETOOL_FAKE_PROVIDERS === "1";

let registry: NodeRegistry | null = null;

if (HERMETIC) {
  // An empty account starts with no provider connected, so its fakes wait
  // for a key. Any key passes the onboarding check without a network call.
  fakeAllProviders({ requireCredentials: EMPTY_ACCOUNT });
  setCredentialCheckOverride(acceptCredential);
}

// Start the actual backend server
const serverOptions: Parameters<typeof createTestUiServer>[0] = {
  port: PORT,
  host: HOST,
  resetDatabase: resetSeededDatabase,
  // screenshot-docs-seed.ts stores real pictures for the mock photos and
  // entities, so the server must not answer with its stand-in swatches.
  seededMediaFromStore: true
};
if (existsSync(EXAMPLES_DIR)) {
  serverOptions.examplesDir = EXAMPLES_DIR;
}
if (HERMETIC) {
  // Serve `package://` assets (guided-flow previews, setup art) as the real
  // server does. The visual suites run without HERMETIC, so their baselines
  // keep the empty frames they were captured with.
  const packageAssetsRoot = resolve(
    REPO_ROOT,
    "packages",
    "base-nodes",
    "nodetool",
    "assets"
  );
  if (existsSync(packageAssetsRoot)) {
    serverOptions.packageAssetsRoots = [packageAssetsRoot];
  }
  serverOptions.configureRegistry = (r: NodeRegistry) => {
    registry = r;
    // Providers self-register on import, so re-fake once node packages
    // have finished registering.
    fakeAllProviders({ requireCredentials: EMPTY_ACCOUNT });
  };
  serverOptions.resolveExecutor = createFakeExecutorResolver(() => registry);
  serverOptions.resolveProvider = resolveFakeProvider;
}
const srv = await createTestUiServer(serverOptions);
await srv.listen();

console.log(
  `[screenshot-server] Ready on http://${HOST}:${PORT} (${srv.info.metadataCount} nodes registered)` +
    (HERMETIC ? " [hermetic: providers + external nodes faked]" : "")
);

// Signal to the parent process (globalSetup) that the server is ready
// by writing to stdout which can be detected.
process.stdout.write("[screenshot-server] READY\n");
