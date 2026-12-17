import type { PageEntry } from "./types";
import type { OgAccent } from "../lib/og";
import type { SearchStarter } from "./searchStarters";
import type { LandingPage } from "../lib/analytics";

/**
 * Comparison page-data contract, consumed by the `/alternatives/*` route. One
 * competitor record drives one page: a short answer over the one feature table,
 * the product stages, a "when the other tool is better" paragraph, a short
 * tool list, and a visible FAQ (site-editorial.spec.md § Comparison pages). It drove two near-identical templates until 2026-08-10, when the
 * `/vs/<slug>` twin was folded in (see `alternativesEntries` below).
 *
 * The six original competitors (comfyui, weavy, langflow, n8n, flowise, dify)
 * started as verbatim transcriptions of the hand-built pages they replaced;
 * the prose has since been rewritten for narrative flow and the agent-first
 * positioning (an agent builds, runs, and repairs workflows on the same
 * editors you use). The first-wave additions (`isNew`) follow the same
 * pattern and carry at least one honest concession row.
 */

/** Page accent — full literal Tailwind fragments so the JIT compiler keeps them. */
export type CompetitorTheme =
  | "blue"
  | "violet"
  | "amber"
  | "cyan"
  | "emerald"
  | "rose";

type ThemeSpec = {
  /** Eyebrow chip color classes (border/bg/text). */
  chip: string;
  /** Background glow blobs. */
  glowA: string;
  glowB: string;
  /** CTA button color classes. */
  button: string;
};

export const THEMES: Record<CompetitorTheme, ThemeSpec> = {
  blue: {
    chip: "border-blue-500/30 bg-blue-500/10 text-blue-300",
    glowA: "bg-blue-500/15",
    glowB: "bg-fuchsia-500/10",
    button: "bg-blue-600 hover:bg-blue-500 shadow-blue-900/40",
  },
  violet: {
    chip: "border-violet-500/30 bg-violet-500/10 text-violet-300",
    glowA: "bg-violet-500/15",
    glowB: "bg-cyan-500/10",
    button: "bg-violet-600 hover:bg-violet-500 shadow-violet-900/40",
  },
  amber: {
    chip: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    glowA: "bg-amber-500/15",
    glowB: "bg-rose-500/10",
    button: "bg-amber-600 hover:bg-amber-500 shadow-amber-900/40",
  },
  cyan: {
    chip: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
    glowA: "bg-cyan-500/15",
    glowB: "bg-blue-500/10",
    button: "bg-cyan-600 hover:bg-cyan-500 shadow-cyan-900/40",
  },
  emerald: {
    chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    glowA: "bg-emerald-500/15",
    glowB: "bg-cyan-500/10",
    button: "bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/40",
  },
  rose: {
    chip: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    glowA: "bg-rose-500/15",
    glowB: "bg-fuchsia-500/10",
    button: "bg-rose-600 hover:bg-rose-500 shadow-rose-900/40",
  },
};

/** A single feature-table row. String cells render as text; booleans as ✓ / –. */
export type FeatureRow = {
  label: string;
  competitor: string | boolean;
  nodetool: string | boolean;
};

export type FaqItem = { question: string; answer: string };

export type PresetMappingRow = {
  preset: string;
  template: string;
  href: string;
};

export type CostComparisonTable = {
  checkedDate: string;
  competitorLabel: string;
  byokLabel: string;
  localLabel: string;
  rows: {
    output: string;
    competitor: string;
    byok: string;
    local: string;
  }[];
  footnote?: string;
};

/**
 * A tool on an alternatives list that has no comparison page of its own. Every
 * entry names the project page its facts were read from.
 */
export type ListedTool = {
  name: string;
  note: string;
  /** Where it runs and its licence, e.g. "Windows, macOS, Linux · Apache-2.0". */
  facts: string;
  /** The project's own page. */
  source: string;
};

export type Competitor = {
  slug: string;
  /** Display name, e.g. "ComfyUI". */
  name: string;
  theme: CompetitorTheme;
  /** Grouping label used by the alternatives template, e.g. "Node editor". */
  category: string;

  // --- OG card (the /alternatives opengraph-image route reads this) ---
  og: { image: string; accent: OgAccent; subtitle: string };

  /** Used by the short answer above the comparison table, e.g. "Node editor for image and video generation". */
  competitorTagline: string;

  // --- feature table ---
  rows: FeatureRow[];

  /** When to choose the other tool. Shown under "When <name> is the better choice". */
  explainerParagraph: string;

  // --- closing CTA ---
  ctaHeading: string;
  ctaParagraph: string;

  // --- FAQ (JSON-LD on /vs, rendered on /alternatives) ---
  faq: FaqItem[];

  // --- /alternatives template ---
  /** One-line reason people go looking for an alternative. */
  limitation: string;

  /** First-wave addition (drives footer curation and index gating). */
  isNew?: boolean;
  /** Footer link label override, e.g. to note a product rename. */
  footerName?: string;

  /**
   * Other competitors that searchers treat as alternatives to this one, listed
   * after same-category rivals on the /alternatives page.
   */
  related?: string[];

  /**
   * Where this tool runs and its licence, in one line. Shown on the tool's card
   * wherever another page lists it as an alternative. State only what this
   * record's own rows or sources say.
   */
  listFacts?: string;

  /**
   * The direct answer above the alternatives list, for pages whose searchers
   * want the list itself ("comfyui alternatives"). Names the tools. The cards
   * carry the facts.
   */
  listAnswer?: string;

  /**
   * Tools searchers treat as alternatives that have no comparison page here.
   * Listed after the linked tools, with the day their facts were checked.
   */
  otherTools?: { checked: string; tools: ListedTool[] };

  /** Hero headline and subline, when the category default in `alternativesVisuals.ts` does not fit. */
  hero?: { headline: string; subline: string };
  /** Optional hero chips override when the shared defaults do not differentiate from this tool. */
  heroChips?: string[];

  /** The short answer above the table, when the generic one in `shortAnswer` would only repeat the hero. */
  answer?: string;

  /**
   * Alternatives grouped by what the searcher needs, shown under the hero for
   * pages whose searchers want the list ("comfyui alternatives"). Name only
   * tools the list below carries, or the tool's own hosted edition.
   */
  quickPicks?: { need: string; tools: string }[];

  /** Optional search snippet for pages with a distinct, high-volume query intent. */
  seo?: { title: string; description: string };
  starter?: { id: SearchStarter; source: LandingPage; heading: string };
  sources?: { title: string; href: string }[];
  presetMap?: PresetMappingRow[];
  costComparison?: CostComparisonTable;
};

/** The /alternatives hub's lead, shared with its Markdown mirror. */
export const ALTERNATIVES_INTRO =
  "Each page puts NodeTool next to one product: what the other product does well, what NodeTool does differently, a feature table, and when to pick which. NodeTool is an open-source, agent-first creative workspace that runs on your own provider accounts, on the desktop or self-hosted.";

/** /alternatives categories in reading order. Any category not listed sorts after these. */
export const ALTERNATIVES_CATEGORY_ORDER = [
  "Node editor",
  "Video studio",
  "AI filmmaking",
  "Creative canvas",
  "Workflow automation",
  "Chatbot & agent builder",
  "Agent automation",
  "Local language model runtime",
];

export const competitors: Competitor[] = [
  {
    slug: "higgsfield",
    name: "Higgsfield",
    theme: "violet",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Higgsfield Alternative for Editable AI Video Workflows | NodeTool",
      description: "Compare Higgsfield with NodeTool for AI video production. Cinema Studio and hosted credits, or editable workflows with your own provider accounts.",
    },
    og: { image: "screen_storyboard.png", accent: "violet", subtitle: "Every camera move, character, lipsync, and ad workflow on your own keys." },
    hero: {
      headline: "An open-source Higgsfield alternative you run on your own keys",
      subline: "Every camera move, character workflow, lipsync pass, and ad template — with a full timeline, local models, and provider-rate billing that never expires.",
    },
    starter: { id: "camera-move", source: "higgsfield", heading: "Try the Camera Move workflow in Studio" },
    sources: [
      { title: "Higgsfield production and integrations", href: "https://higgsfield.ai/blog/how-studios-scale-ai-video-production" },
      { title: "Higgsfield plans", href: "https://higgsfield.ai/pricing" },
      { title: "Higgsfield subscription and credit terms", href: "https://higgsfield.ai/terms-of-use-agreement" },
    ],
    competitorTagline: "Hosted preset studio for AI video, characters, and ads",
    listFacts: "Browser, hosted · Proprietary, credit plans",
    rows: [
      { label: "License & source", competitor: "Proprietary SaaS", nodetool: "AGPL-3.0 open source on GitHub" },
      { label: "Where it runs", competitor: "Browser only (Higgsfield cloud)", nodetool: "macOS, Windows, Linux desktop, Docker self-host, or Cloud alpha" },
      { label: "Pricing & rollover", competitor: "$9–$79/mo; unused credits expire each cycle", nodetool: "$0 app; pay providers per call at list price with no expiry" },
      { label: "Video models", competitor: "Veo 3.1, Kling 3.0, Seedance 2.0, Wan 2.6", nodetool: "Same models + Sora 2, Runway Gen-4, Luma Ray, Hailuo, Pika, LTX-2 + Higgsfield API" },
      { label: "Local / offline models", competitor: false, nodetool: "Ollama, llama.cpp, MLX, Flux, SD.cpp, whisper.cpp, Wan 2.2, ComfyUI" },
      { label: "Camera-move presets", competitor: "Cinema Studio (70+ presets)", nodetool: "Camera Move template + 30-move shared storyboard vocabulary" },
      { label: "Consistent character", competitor: "Soul ID (3–5 reference photos)", nodetool: "Train a Character + Character in Any Scene + Storyboard Entities" },
      { label: "Lipsync & dubbing", competitor: "Lipsync Studio", nodetool: "Talking Avatar, Lip-sync a Clip, and 5-language dubbing templates" },
      { label: "Product URL to ad", competitor: "Marketing Studio & UGC Builder", nodetool: "Product URL to UGC Ad, CGI Commercial, and 50 Ad Variants Overnight" },
      { label: "Timeline editor", competitor: "Single-clip trims", nodetool: "Multi-track video, audio, text, and SFX timeline with keyframe curves" },
      { label: "Batch & automation", competitor: "Automated usage prohibited in terms; MCP/CLI burn credits", nodetool: "ForEach batch nodes, CLI runner, REST/WebSocket API, and one-command MCP" },
    ],
    presetMap: [
      { preset: "Cinema Studio camera move", template: "Camera Move", href: "/templates/camera-move" },
      { preset: "Cinema Studio multi-angle test", template: "Camera Move Contact Sheet", href: "/templates/camera-move-contact-sheet" },
      { preset: "Cinema Studio lens & stock controls", template: "Lens and Look", href: "/templates/lens-and-look" },
      { preset: "VFX & motion effects", template: "Effects Gallery", href: "/templates/effects-gallery" },
      { preset: "Soul ID character creation", template: "Train a Character", href: "/templates/train-a-character" },
      { preset: "Soul ID character shot", template: "Character in Any Scene", href: "/templates/character-in-any-scene" },
      { preset: "Multi-shot character sequence", template: "Consistent Cast Storyboard", href: "/templates/consistent-cast-storyboard" },
      { preset: "Marketing Studio URL to UGC", template: "Product URL to UGC Ad", href: "/templates/product-url-to-ugc-ad" },
      { preset: "Marketing Studio CGI packshot", template: "Product URL to CGI Commercial", href: "/templates/product-url-to-cgi-commercial" },
      { preset: "Campaign ad batching", template: "50 Ad Variants Overnight", href: "/templates/50-ad-variants-overnight" },
      { preset: "Lipsync Studio talking portrait", template: "Talking Avatar from a Photo and a Script", href: "/templates/talking-avatar-from-a-photo-and-a-script" },
      { preset: "Lipsync Studio multilingual dub", template: "Dub a Video into 5 Languages", href: "/templates/dub-a-video-into-5-languages" },
    ],
    costComparison: {
      checkedDate: "October 20, 2026",
      competitorLabel: "Higgsfield Pro annual ($23/mo, 600 credits ≈ 3.8¢/credit)",
      byokLabel: "NodeTool + your fal key (list price)",
      localLabel: "NodeTool local (your GPU)",
      rows: [
        {
          output: "1 Nano Banana Pro image (2K)",
          competitor: "2 credits ≈ $0.08 (or promo tier on web)",
          byok: "$0.15 on fal",
          local: "$0 (Flux / SD.cpp)",
        },
        {
          output: "5 s Kling 3.0 video (720p)",
          competitor: "~8 credits ≈ $0.30",
          byok: "~$0.84 on fal",
          local: "$0 (Wan 2.2)",
        },
        {
          output: "4 s Veo 3.1 video (1080p, audio)",
          competitor: "40 credits ≈ $1.52",
          byok: "$0.60 on fal (Veo 3.1 Fast)",
          local: "–",
        },
        {
          output: "5 s Wan video (720p)",
          competitor: "~10 credits ≈ $0.38",
          byok: "~$0.25 on fal",
          local: "$0 (Wan 2.2)",
        },
        {
          output: "Unused monthly allowance",
          competitor: "Expires at end of billing cycle",
          byok: "None — pay per API call",
          local: "None",
        },
      ],
      footnote: "Higgsfield subsidizes some models (such as Nano Banana Pro and Kling 3.0) inside its subscription tiers, while direct provider keys cost less on Veo 3.1 Fast and Wan, never expire between shoots, and run local models at $0.",
    },
    explainerParagraph: "Higgsfield is built for speed on a single clip: pick a Cinema Studio preset, spend subscription credits, and download an MP4. It even subsidizes Nano Banana Pro and Kling 3.0 inside its Pro plan. NodeTool is built for creators and production teams who want to own the pipeline: every camera move, character sheet, lipsync pass, and URL-to-ad template opens as a graph you can edit, batch across 50 SKUs, cut on a multi-track timeline, or run locally at $0. And you do not have to choose between their models and your workflow — NodeTool ships a Higgsfield provider pack covering 80 Higgsfield API endpoints (including Soul 2 and Cinema Studio), so you can call Higgsfield inside a NodeTool graph alongside fal, Replicate, OpenAI, and local models.",
    ctaHeading: "Open the Camera Move template and inspect every node.",
    ctaParagraph: "Download Studio for macOS, Windows, or Linux, connect your provider key or local model, and run your first shot.",
    faq: [
      {
        question: "Is NodeTool cheaper than Higgsfield?",
        answer: "It depends on the model and how steadily you produce. On Higgsfield Pro annual ($23/mo for 600 credits, checked October 20, 2026), Higgsfield subsidizes Nano Banana Pro (~$0.08 vs $0.15 on fal) and 5-second Kling 3.0 clips (~$0.30 vs ~$0.84 on fal). NodeTool with your own fal key costs less on 4-second Veo 3.1 clips with audio ($0.60 on fal Veo 3.1 Fast vs 40 credits / ~$1.52 on Higgsfield) and 5-second Wan clips (~$0.25 vs ~$0.38), never expires unused balance at month-end, and runs local Flux and Wan 2.2 models at $0.",
      },
      {
        question: "Can I still use Higgsfield's Soul and Cinema Studio models inside NodeTool?",
        answer: "Yes. NodeTool includes a first-party Higgsfield provider pack (@nodetool-ai/higgsfield-nodes) that wraps 80 Higgsfield API endpoints, including Soul 2, Cinema Studio, motion transfer, and Marketing Studio Image. Connect your Higgsfield API key in Studio and wire those nodes directly into a larger storyboard, batch loop, or timeline.",
      },
      {
        question: "How does automation compare between Higgsfield and NodeTool?",
        answer: "Higgsfield offers a REST API, MCP, and CLI, which always bill per-generation credits (website \"Unlimited\" promos do not apply to API, MCP, or CLI calls), and its Terms of Use prohibit automated bots or scraping on the web app. NodeTool is licensed under AGPL-3.0 and designed for automation: run batches with ForEach nodes, execute workflows headlessly via the nodetool CLI, or connect Claude Code and Codex with nodetool-mcp install.",
      },
      {
        question: "Is NodeTool affiliated with Higgsfield?",
        answer: "No. Higgsfield, Cinema Studio, and Soul are trademarks of Higgsfield AI Inc. NodeTool is an independent open-source project and is not affiliated with or endorsed by Higgsfield AI Inc.",
      },
    ],
    limitation: "Higgsfield bills in monthly credits that expire each cycle and locks presets to its hosted studio. NodeTool is an open-source alternative when you want editable camera, character, lipsync, and ad workflows on your own provider keys or local GPU.",
  },
  {
    slug: "openart",
    name: "OpenArt",
    theme: "rose",
    category: "Video studio",
    isNew: true,
    seo: { title: "OpenArt Alternative for AI Images and Video Workflows | NodeTool", description: "Compare OpenArt Director and character tools with NodeTool's editable workflows, local models, and your own provider accounts." },
    og: { image: "screen_canvas.png", accent: "rose", subtitle: "A hosted creative suite or editable workflows on your own machine." },
    starter: { id: "write-the-prompt-then-make-the-image", source: "openart", heading: "Try an image workflow with inspectable outputs" },
    sources: [
      { title: "OpenArt creative tools", href: "https://openart.ai/" },
      { title: "OpenArt plans", href: "https://openart.ai/pricing" },
    ],
    competitorTagline: "Hosted image, video, and audio creation studio",
    listFacts: "Hosted · Subscription allowances and credits",
    rows: [
      { label: "Video direction", competitor: "OpenArt Director", nodetool: "Agents and editable storyboards" },
      { label: "Media", competitor: "Image, video, voice, and audio tools", nodetool: "Image, video, audio, and text workflows" },
      { label: "Agent access", competitor: "OpenArt MCP", nodetool: "MCP tools across project editors" },
      { label: "Model billing", competitor: "Subscription allowances and credits", nodetool: "Your connected provider accounts" },
      { label: "Workspace deployment", competitor: "OpenArt hosted studio", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "OpenArt fits creators who want its character library, editing tools, and Director in a managed service. NodeTool fits projects that need inspectable steps, local execution, or provider accounts controlled by the creator. Both offer agent integrations. The distinction is how the project and generation costs are managed.",
    ctaHeading: "Keep the prompt beside the image.",
    ctaParagraph: "Try a starter that exposes the written prompt and generated image as separate outputs.",
    faq: [
      { question: "Does OpenArt only generate still images?", answer: "No. OpenArt offers video, voice, audio, character tools, and Director. This comparison concerns project control and deployment, not a lack of video support." },
      { question: "Can I use agents with OpenArt?", answer: "Yes. OpenArt lists MCP access in its plans. NodeTool exposes its workflow and editing surfaces through MCP too." },
      { question: "Do I need provider keys for NodeTool?", answer: "The image starter uses OpenAI and FAL keys. Other workflows can use local models supported by Studio. OpenArt instead provides its hosted model access through its plans." },
    ],
    limitation: "OpenArt bundles hosted creation tools and model access into its plans. NodeTool is an alternative when you want editable graphs, local models, and direct provider accounts.",
  },
  {
    slug: "ltx-studio",
    name: "LTX Studio",
    theme: "cyan",
    category: "AI filmmaking",
    isNew: true,
    seo: { title: "LTX Studio Alternative for Editable AI Video Projects | NodeTool", description: "Compare LTX Studio storyboards, timeline editing, and Flows with NodeTool's open-source creative workspace and your own provider accounts." },
    og: { image: "screen_storyboard.png", accent: "cyan", subtitle: "Compare the storyboard, the workflow, and where they run." },
    starter: { id: "movie-trailer-generator", source: "ltx-studio", heading: "Build a trailer from a visible workflow" },
    sources: [
      { title: "LTX Studio production tools", href: "https://ltx.io/studio" },
      { title: "LTX Studio plans and Flows", href: "https://ltx.io/studio/pricing" },
    ],
    competitorTagline: "Hosted AI video production workspace",
    listFacts: "Hosted · Generation credits",
    rows: [
      { label: "Production planning", competitor: "Dynamic Storyboard and Elements", nodetool: "Scripts, entities, and storyboards" },
      { label: "Editing", competitor: "Timeline Editor and Sound Design", nodetool: "Timeline, audio, and sketch editors" },
      { label: "Node-based workflows", competitor: "Flows, subject to plan", nodetool: "Workflow canvas in Studio" },
      { label: "Model billing", competitor: "Generation credits", nodetool: "Your connected provider accounts" },
      { label: "Workspace deployment", competitor: "Hosted LTX Studio", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "LTX Studio already offers planning, editing, and node-based automation. Choose it when that managed production environment suits the team. NodeTool fits when deployment, direct provider accounts, or mixing media and data in the same workflow matters. Model settings and generation quality remain specific to the provider you select.",
    ctaHeading: "Follow the brief through every step.",
    ctaParagraph: "Inspect a trailer graph and begin with one shot before increasing generation spend.",
    faq: [
      { question: "Does LTX Studio have node-based workflows?", answer: "Yes. Its plan comparison lists Flows for node-based automation. Check the current plan for access and limits." },
      { question: "How is LTX Studio different from the LTX video model?", answer: "This page compares the hosted Studio product and its production tools. Choosing a video model is a separate decision from choosing the workspace that runs it." },
      { question: "Does NodeTool include free video generation?", answer: "Studio is free, but hosted video models charge your provider account. The trailer starter uses Gemini and KIE. Local inference depends on compatible models and your hardware." },
    ],
    limitation: "LTX Studio packages production tools and generation allowances in a hosted workspace. NodeTool is an alternative for running the workspace yourself and controlling provider accounts.",
  },
  {
    slug: "google-flow",
    name: "Google Flow",
    theme: "blue",
    category: "AI filmmaking",
    isNew: true,
    related: ["higgsfield", "ltx-studio", "runway", "kling-ai"],
    listAnswer:
      "For open-source software that runs video models on your own computer, the closest Google Flow alternatives are NodeTool, LTX Desktop, and Wan 2.2. For a studio in the browser, they are Higgsfield, LTX Studio, Runway, Kling AI, Artlist Studio, and Hailuo AI. Each entry below says where the tool runs and how it is licensed or billed.",
    otherTools: {
      checked: "December 6, 2026",
      tools: [
        {
          name: "LTX Desktop",
          note: "Lightricks' desktop app that generates video with LTX models on your own GPU. It is in beta.",
          facts: "Windows and Linux with a 24 GB NVIDIA GPU, Apple Silicon Mac · Open source (Apache-2.0)",
          source: "https://github.com/Lightricks/LTX-Desktop",
        },
        {
          name: "Wan 2.2",
          note: "Open video models for text-to-video and image-to-video. The 5B model runs on a 24 GB consumer GPU, and ComfyUI and Diffusers can load it.",
          facts: "Runs locally · Open weights (Apache-2.0)",
          source: "https://github.com/Wan-Video/Wan2.2",
        },
        {
          name: "Hailuo AI",
          note: "MiniMax's web app that makes videos and images from text or photos.",
          facts: "Browser, hosted · Monthly plans",
          source: "https://hailuoai.video/",
        },
      ],
    },
    quickPicks: [
      { need: "Open source, on your own computer", tools: "NodeTool, LTX Desktop, Wan 2.2" },
      { need: "Veo on your own provider accounts", tools: "NodeTool, through Gemini or KIE" },
      { need: "Storyboards and scene planning", tools: "NodeTool, LTX Studio, Artlist Studio" },
      { need: "In the browser, nothing to install", tools: "Higgsfield, LTX Studio, Runway, Kling AI, Artlist Studio, Hailuo AI" },
    ],
    seo: {
      title: "9 Google Flow Alternatives: Open Source, Local & Online",
      description: "Google Flow alternatives by need. Open source: NodeTool, LTX Desktop, Wan 2.2. Online: Higgsfield, LTX Studio, Runway, Kling AI, Hailuo AI.",
    },
    og: { image: "screen_storyboard.png", accent: "blue", subtitle: "Plan the scenes and choose how the production runs." },
    starter: { id: "movie-trailer-generator", source: "google-flow", heading: "Plan a trailer with providers you choose" },
    sources: [
      { title: "Google Flow creative tools", href: "https://labs.google/fx/tools/flow" },
      { title: "Google Flow models and supported features", href: "https://support.google.com/flow/answer/16352836?hl=en" },
      { title: "Google Flow credits", href: "https://support.google.com/flow/answer/16526234?hl=en" },
    ],
    competitorTagline: "Creative studio for connected film scenes",
    rows: [
      { label: "Film planning", competitor: "Creative agent and scene-building tools", nodetool: "Scripts, entities, and editable storyboards" },
      { label: "Shot references", competitor: "Frames and ingredients, depending on model", nodetool: "Reference inputs supported by the selected node" },
      { label: "Workflow customization", competitor: "Google Flow Tools and conversational edits", nodetool: "Editable node graphs and project tools" },
      { label: "Generation billing", competitor: "Google Flow or AI credits", nodetool: "Your connected provider accounts" },
      { label: "Workspace deployment", competitor: "Google-hosted service", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Google Flow fits filmmakers who want Google's generation and scene controls together. NodeTool fits productions that need a saved graph, direct provider accounts, or self-hosting. A model accessed through NodeTool does not bring the Google Flow interface with it. Review reference support, audio, and extension controls for each model before committing to a sequence.",
    ctaHeading: "Make the first shot a visible workflow.",
    ctaParagraph: "Inspect the trailer starter's direction, keyframe, and video stages before running a one-shot test.",
    faq: [
      { question: "Is NodeTool a Google Flow alternative for filmmaking?", answer: "Yes, for planning and generating AI media in an editable project. Google Flow has its own scene tools. NodeTool adds an open-source workspace, a workflow canvas, and direct provider accounts." },
      { question: "Does Google Flow have an AI agent?", answer: "Yes. Google Flow includes an agent and tools for conversational creation and editing. NodeTool agents also work on editable project surfaces." },
      { question: "Can I use Google Flow credits in NodeTool?", answer: "No. The NodeTool trailer starter calls Gemini and KIE through your connected accounts. Google Flow credits belong to Google's service." },
      { question: "What is the best free alternative to Google Flow?", answer: "NodeTool, LTX Desktop, and Wan 2.2 are free and open source. LTX Desktop and Wan 2.2 run video models on your own hardware. Wan 2.2's 5B model needs a 24 GB graphics card, and LTX Desktop needs a 24 GB NVIDIA card or an Apple Silicon Mac on macOS 26. NodeTool Studio is free and can also call hosted models such as Veo with your own provider accounts, billed by the provider at its list price." },
    ],
    limitation: "Google Flow packages its models and production tools in Google's hosted service. NodeTool is an alternative when you want to inspect the graph, mix providers, or run the workspace yourself.",
  },
  {
    slug: "artlist",
    name: "Artlist Studio",
    theme: "amber",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Artlist Alternative for AI Film Production | NodeTool",
      description: "Compare Artlist Studio's casting and shot controls with NodeTool's editable production workflows, storyboards, and direct provider accounts.",
    },
    og: { image: "screen_storyboard.png", accent: "amber", subtitle: "Compare casting, shot direction, and the production workflow." },
    starter: { id: "movie-trailer-generator", source: "artlist", heading: "Inspect a trailer production graph" },
    sources: [
      { title: "Artlist Studio production features", href: "https://artlist.io/studio" },
      { title: "Artlist AI Toolkit agent", href: "https://help.artlist.io/hc/en-us/articles/35805602922269-AI-Toolkit-AI-Agent" },
    ],
    competitorTagline: "Hosted production studio with casting and shot direction",
    listFacts: "Hosted · Artlist AI plan credits",
    rows: [
      { label: "Cast and locations", competitor: "Capture elements and reuse prompt tags", nodetool: "Entity library and storyboard casting" },
      { label: "Shot direction", competitor: "Dedicated composition and cinematic controls", nodetool: "Storyboard direction and model-specific node inputs" },
      { label: "Agent assistance", competitor: "AI Toolkit conversational generation", nodetool: "Agents across workflow and project editors" },
      { label: "Model billing", competitor: "Artlist AI plan credits", nodetool: "Your connected provider accounts" },
      { label: "Workspace deployment", competitor: "Hosted Artlist Studio", nodetool: "Free Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Artlist Studio is a focused option when its casting and framing controls suit your film. NodeTool fits when you want to change the production graph or run the workspace yourself. The tools can also serve different stages of a project. Review outputs and licensing for the actual models and assets you use.",
    ctaHeading: "Keep the production graph beside the footage.",
    ctaParagraph: "Open the trailer starter and inspect each generation stage before increasing the shot count.",
    faq: [
      { question: "What does this Artlist comparison cover?", answer: "It compares Artlist Studio's AI production tools and the connected AI Toolkit. It does not treat NodeTool as a replacement for Artlist's licensed music or stock catalog." },
      { question: "Does Artlist offer an AI agent?", answer: "Yes. Its AI Toolkit agent generates and refines images and videos conversationally. NodeTool also offers agents, with editable workflows and self-hosted deployment." },
      { question: "Can NodeTool reproduce Artlist's shot controls?", answer: "Model-specific controls vary. NodeTool exposes supported inputs through nodes and storyboards, but its interface does not duplicate Artlist Studio's casting and framing tools." },
    ],
    limitation: "Artlist Studio provides dedicated film controls within its hosted AI plans. NodeTool is an alternative for owning the production graph and connecting your own provider accounts.",
  },
  {
    slug: "invideo",
    name: "Invideo",
    theme: "violet",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Invideo Alternative for Editable AI Filmmaking | NodeTool",
      description: "Compare Invideo's filmmaking agents and timeline editor with NodeTool's open-source creative workspace, editable graphs, and direct provider accounts.",
    },
    og: { image: "screen_storyboard.png", accent: "violet", subtitle: "Compare filmmaking agents and where the project runs." },
    starter: { id: "movie-trailer-generator", source: "invideo", heading: "Follow a film brief through a saved graph" },
    sources: [
      { title: "Invideo filmmaking agents", href: "https://invideo.io/make/ai-filmmaking/" },
      { title: "Invideo agentic timeline editor and exports", href: "https://invideo.io/make/agentic-video-editor/" },
    ],
    competitorTagline: "Browser filmmaking platform with production agents",
    rows: [
      { label: "Film planning", competitor: "Production agents with persistent project context", nodetool: "Agents, scripts, entities, and storyboards" },
      { label: "Manual editing", competitor: "Browser timeline with color and audio tools", nodetool: "Timeline, audio, and sketch editors" },
      { label: "Editing handoff", competitor: "Documents exports to Premiere, Final Cut, and Resolve", nodetool: "Review and export through NodeTool's project tools" },
      { label: "Workflow visibility", competitor: "Agent tasks and editable timeline", nodetool: "Agent tools, editable node graphs, and project editors" },
      { label: "Workspace deployment", competitor: "Invideo-hosted browser workspace", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Invideo is a strong fit when you want its managed production agents and browser editing environment. NodeTool fits when the saved workflow graph, direct provider accounts, or deployment control matters. Invideo's documented editor handoff is a separate consideration from NodeTool's workflow export. Check the deliverables your finishing process needs.",
    ctaHeading: "Make the brief and generation stages inspectable.",
    ctaParagraph: "Try a short trailer graph and review its outputs before expanding the production.",
    faq: [
      { question: "Is Invideo only a social-video generator?", answer: "No. Its current filmmaking tools include script breakdown, casting, storyboards, production agents, and timeline editing. This comparison covers those film-production capabilities." },
      { question: "Can I edit Invideo's agent output manually?", answer: "Yes. Invideo documents an editable timeline and project export to other editors. NodeTool also keeps agent work editable, with an additional workflow canvas and open-source deployment." },
      { question: "Is the NodeTool trailer starter a complete feature-film pipeline?", answer: "No. It demonstrates a short trailer workflow using Gemini and KIE. A larger film needs shot review, continuity work, editing, and sound decisions." },
    ],
    limitation: "Invideo runs its production agents and editor in a managed browser workspace. NodeTool is an alternative when you want a visible generation graph and control over workspace deployment.",
  },
  {
    slug: "katalist",
    name: "Katalist",
    theme: "rose",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Katalist Alternative for AI Storyboards and Film Workflows | NodeTool",
      description: "Compare Katalist's script-to-storyboard and product-swap tools with NodeTool's entities, storyboards, editable workflows, and self-hosting.",
    },
    og: { image: "screen_storyboard.png", accent: "rose", subtitle: "From a script and cast to a production workflow." },
    starter: { id: "movie-trailer-generator", source: "katalist", heading: "Build a short trailer from an editable logline" },
    sources: [
      { title: "Katalist script, storyboard, and production tools", href: "https://www.katalist.ai/" },
      { title: "Katalist short-film storyboarding guide", href: "https://www.katalist.ai/how-to-storyboard/short-film" },
    ],
    competitorTagline: "Script-to-video creative studio for storyboards and ads",
    rows: [
      { label: "Script planning", competitor: "Script-to-shot and storyboard workflow", nodetool: "Scripts and agent-authored storyboards" },
      { label: "Cast continuity", competitor: "Character references across shots", nodetool: "Reusable entities and reference assets" },
      { label: "Advertising variations", competitor: "Dedicated product-swap and localization tools", nodetool: "Custom workflows using supported models" },
      { label: "Generation control", competitor: "Refine shots in Katalist's hosted canvas", nodetool: "Inspect prompts, nodes, and intermediate outputs" },
      { label: "Workspace deployment", competitor: "Katalist-hosted studio", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Katalist's dedicated product-swap tools can suit agencies producing many ad variations. Its storyboarding also serves film planning. NodeTool fits when you need to build a broader media pipeline or retain control of the graph and provider accounts. Reference assets help guide both workflows, but review generated shots for continuity.",
    ctaHeading: "Take a logline through the generation graph.",
    ctaParagraph: "Inspect the trailer starter's prompts and models, then start with one shot.",
    faq: [
      { question: "Can Katalist make storyboards for films?", answer: "Yes. It breaks scripts into shots and storyboards, with character references and shot refinement. Its current studio also emphasizes performance advertising and product swaps." },
      { question: "Does NodeTool have Katalist's product-swap interface?", answer: "No. NodeTool uses editable workflows and supported model inputs for asset changes. Katalist offers a dedicated product-swap workflow." },
      { question: "Can I keep a cast in NodeTool?", answer: "Yes. The entity library holds reusable characters, objects, locations, and reference assets. Consistency in generated footage still depends on the selected model and shot review." },
    ],
    limitation: "Katalist combines storyboarding with dedicated ad-production tools in a hosted studio. NodeTool is an alternative for a customizable film pipeline and self-hosted workspace.",
  },
  {
    slug: "storyboarder-ai",
    name: "Storyboarder.ai",
    theme: "cyan",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Storyboarder.ai Alternative for AI Film Pre-production | NodeTool",
      description: "Compare Storyboarder.ai's shot lists, animatics, and pitch decks with NodeTool's editable storyboards, generation graphs, and timeline.",
    },
    og: { image: "screen_storyboard.png", accent: "cyan", subtitle: "Compare pre-production deliverables and the generation pipeline." },
    starter: { id: "movie-trailer-generator", source: "storyboarder-ai", heading: "Inspect the steps from shot plan to trailer" },
    sources: [
      { title: "Storyboarder.ai features, exports, and plan details", href: "https://www.storyboarder.ai/" },
    ],
    competitorTagline: "Film pre-production platform for boards and animatics",
    rows: [
      { label: "Pre-production", competitor: "Shot lists, storyboards, and animatics", nodetool: "Scripts, entities, and editable storyboards" },
      { label: "Camera tools", competitor: "Dedicated 3D camera-angle tool", nodetool: "Shot direction and model-specific controls" },
      { label: "Pitch deliverables", competitor: "PDF boards and designed pitch-deck exports", nodetool: "Project assets and workflow outputs" },
      { label: "Generation billing", competitor: "Unlimited images on paid plans, separate video limits", nodetool: "Selected providers bill your accounts" },
      { label: "Workspace deployment", competitor: "Hosted Storyboarder.ai platform", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Storyboarder.ai is a focused choice for pitch decks, PDF boards, and animatic deliverables. NodeTool fits when you want storyboard decisions connected to a generation pipeline that you can inspect and rerun. Its trailer starter demonstrates that pipeline, rather than duplicating Storyboarder.ai's pitch-deck or camera-angle interface.",
    ctaHeading: "Inspect the steps after the shot plan.",
    ctaParagraph: "Review how the trailer starter turns a logline into direction, keyframes, and video.",
    faq: [
      { question: "Does Storyboarder.ai generate video?", answer: "Yes. It offers image-to-video animatics, including camera motion and audio. This comparison does not treat it as a still-image-only tool." },
      { question: "Does NodeTool replace Storyboarder.ai's pitch-deck exports?", answer: "NodeTool is useful for editable storyboards and generation workflows. If formatted pitch decks or PDF shot lists are the main deliverable, Storyboarder.ai's dedicated exports may fit better." },
      { question: "Are Storyboarder.ai images and videos billed the same way?", answer: "Its paid plans advertise unlimited image generation, while video has separate allowances and add-ons. NodeTool's hosted image and video calls are billed by your selected providers." },
    ],
    limitation: "Storyboarder.ai specializes in pre-production deliverables within a hosted service. NodeTool is an alternative when you want planning connected to a customizable generation workflow.",
  },
  {
    slug: "story-com",
    name: "Story.com",
    theme: "emerald",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Story.com Alternative for AI Movie Workflows | NodeTool",
      description: "Compare Story.com's script-to-movie tools and AI timeline editor with NodeTool's scripts, storyboards, editable graphs, and self-hosting.",
    },
    og: { image: "screen_storyboard.png", accent: "emerald", subtitle: "Keep the story, shots, and workflow open to revision." },
    starter: { id: "movie-trailer-generator", source: "story-com", heading: "Try a trailer with visible intermediate outputs" },
    sources: [
      { title: "Story.com movie, storyboard, and editing products", href: "https://www.story.com/" },
      { title: "Story.com script-to-movie workflow", href: "https://www.story.com/explain/ai-movie-maker" },
    ],
    competitorTagline: "Hosted storytelling platform with an AI movie editor",
    rows: [
      { label: "Story planning", competitor: "Script-to-movie and storyboarding products", nodetool: "Scripts, entities, and storyboards" },
      { label: "Film editing", competitor: "Timeline-based AI Studio", nodetool: "Timeline and audio editors" },
      { label: "Agent assistance", competitor: "AI Movie Agent for scenes and pacing", nodetool: "Agents across project editors and workflow tools" },
      { label: "Generation pipeline", competitor: "Hosted movie and editing tools", nodetool: "Saved node graphs with intermediate outputs" },
      { label: "Workspace deployment", competitor: "Story.com-hosted platform", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Story.com fits creators who want its movie generation and AI timeline editor together. NodeTool fits when you also want to inspect how a shot was generated, replace a stage in the workflow, or run the workspace yourself. Both support story planning and editing. Test a short sequence before trusting either workflow with a larger narrative.",
    ctaHeading: "Keep the intermediate outputs with the story.",
    ctaParagraph: "Try a trailer graph with visible direction and keyframe stages before video generation.",
    faq: [
      { question: "Is Story.com only for short clips?", answer: "No. It offers script-to-movie tools, storyboards, and a timeline editor designed for longer projects. The NodeTool starter on this page is deliberately a short trailer." },
      { question: "Does Story.com include an AI editing agent?", answer: "Yes. Its AI Movie Agent supports scene development and editing. NodeTool's agents operate its project editors and workflow tools too." },
      { question: "Can I change individual stages in NodeTool?", answer: "Yes. Saved workflows expose prompts, model nodes, and connections. You can revise a generation stage and review its outputs before assembling the film." },
    ],
    limitation: "Story.com packages movie generation and editing in a hosted storytelling platform. NodeTool is an alternative for an inspectable generation graph and open-source deployment.",
  },
  {
    slug: "mootion",
    name: "Mootion",
    theme: "rose",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Mootion Alternative for AI Storytelling and Film Workflows | NodeTool",
      description: "Compare Mootion's connected story scenes and Director Mode with NodeTool's scripts, entities, storyboards, and editable production graphs.",
    },
    og: { image: "screen_storyboard.png", accent: "rose", subtitle: "Plan the characters and review how every scene is made." },
    starter: { id: "movie-trailer-generator", source: "mootion", heading: "Start a trailer with one generated shot" },
    sources: [
      { title: "Mootion video and audio creation", href: "https://www.mootion.com/" },
      { title: "Mootion Director Mode and story workflow", href: "https://mootion.com/ugc/en/use-case/ai-storytelling-video-generator" },
    ],
    competitorTagline: "Visual storytelling studio with directed multi-scene creation",
    rows: [
      { label: "Story planning", competitor: "Director Mode character and scene stages", nodetool: "Scripts, entities, and editable storyboards" },
      { label: "References", competitor: "Image, video, and audio Smart Reference inputs", nodetool: "Asset references supported by selected nodes" },
      { label: "Sound", competitor: "Voice, music, and effects in story creation", nodetool: "Audio generation workflows and timeline editing" },
      { label: "Generation control", competitor: "Guided Director and Instant modes", nodetool: "Editable graphs with model-specific inputs" },
      { label: "Workspace deployment", competitor: "Mootion-hosted creation platform", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Mootion is a useful option when its guided character and scene workflow suits your story. NodeTool fits when you want to inspect intermediate assets, combine models with other processing, or run the workspace yourself. Character references guide generation, but continuity and performance still need review across the finished sequence.",
    ctaHeading: "Review one shot before expanding the story.",
    ctaParagraph: "Use the trailer starter to inspect the brief, keyframe, and video steps before generating more clips.",
    faq: [
      { question: "Does Mootion support multi-scene stories?", answer: "Yes. Director Mode organizes characters, scenes, generated clips, and assembly. Instant Mode provides a shorter creation path." },
      { question: "Can Mootion create audio as well as video?", answer: "Yes. Its creation tools include voice, music, and effects. NodeTool can also combine audio and video workflows with timeline editing." },
      { question: "Does the NodeTool starter duplicate Mootion Director Mode?", answer: "No. It demonstrates an editable trailer graph using Gemini and KIE. NodeTool's script, entity, storyboard, and timeline editors support broader production work." },
    ],
    limitation: "Mootion offers guided storytelling in its hosted production modes. NodeTool is an alternative when you want a saved, editable graph and direct control of provider accounts.",
  },
  {
    slug: "moonvalley",
    name: "Moonvalley Marey",
    theme: "amber",
    category: "AI filmmaking",
    isNew: true,
    seo: {
      title: "Moonvalley Marey Alternative for AI Film Workflows | NodeTool",
      description: "Compare Marey's camera, motion, and reference controls with NodeTool's film-production workspace. Learn where a video model fits in an editable workflow.",
    },
    og: { image: "screen_storyboard.png", accent: "amber", subtitle: "Choose shot controls and the workspace that connects them." },
    starter: { id: "movie-trailer-generator", source: "moonvalley", heading: "Inspect a film workflow before selecting models" },
    sources: [
      { title: "Moonvalley Marey shot controls", href: "https://www.moonvalley.com/marey" },
      { title: "Marey API access through FAL", href: "https://www.moonvalley.com/beyondtheframe/marey-launches-on-fal-ai" },
    ],
    competitorTagline: "Filmmaking video model with dedicated shot controls",
    rows: [
      { label: "Primary role", competitor: "Video model and shot-generation controls", nodetool: "Creative workspace and workflow execution" },
      { label: "Camera and motion", competitor: "Dedicated camera, trajectory, and transfer tools", nodetool: "Controls exposed by the selected provider node" },
      { label: "Production planning", competitor: "Visual references and shot inputs", nodetool: "Scripts, reusable entities, and storyboards" },
      { label: "Automation", competitor: "API and selected FAL endpoints", nodetool: "Node graphs, agents, API, MCP, and CLI" },
      { label: "Workspace deployment", competitor: "Moonvalley or provider-hosted model access", nodetool: "Studio, self-hosting, or Cloud alpha" },
    ],
    explainerParagraph: "Marey can suit shots that need its specific camera and motion tools. NodeTool organizes generation within a broader production project. API access means a model can also be part of a pipeline rather than a competing workspace. Check which Marey endpoints and controls your provider exposes before selecting the model for a shot.",
    ctaHeading: "Inspect the pipeline before choosing a shot model.",
    ctaParagraph: "The trailer starter uses Gemini and KIE, so you can review the workflow without assuming Marey feature parity.",
    faq: [
      { question: "Is NodeTool a replacement for the Marey model?", answer: "NodeTool is a workspace, not a video model. It helps plan and connect model calls, review assets, and edit a project. Marey's specific shot controls remain a model choice." },
      { question: "Does Marey have an API?", answer: "Yes. Moonvalley documents API access and selected text-to-video, image-to-video, motion-transfer, and pose-transfer endpoints on FAL." },
      { question: "Does this trailer starter use Marey?", answer: "No. It uses Gemini and KIE. Inspect its graph before adapting a stage to another supported provider or model." },
    ],
    limitation: "Marey provides specialized shot-generation controls. NodeTool is an alternative for the surrounding production workflow, and can complement model services rather than replace their capabilities.",
  },
  {
    slug: "kling-ai",
    name: "Kling AI",
    theme: "amber",
    category: "Video studio",
    isNew: true,
    seo: {
      title: "Kling AI Alternative for Editable Video Workflows | NodeTool",
      description: "Compare Kling AI's motion and shot controls with NodeTool's editable video workflows, storyboards, and direct provider accounts."
    },
    og: {
      image: "screen_storyboard.png",
      accent: "amber",
      subtitle: "Direct a shot, then keep the production workflow editable."
    },
    starter: {
      id: "movie-trailer-generator",
      source: "kling-ai",
      heading: "Try a trailer with visible shot-planning steps"
    },
    sources: [
      {
        title: "Kling video and reference controls",
        href: "https://app.klingai.com/cn/quickstart/klingai-video-3-model-user-guide"
      },
      {
        title: "Kuaishou on Kling motion control",
        href: "https://ir.kuaishou.com/news-releases/news-release-details/kuaishou-technology-announces-fourth-quarter-and-full-year-2025"
      }
    ],
    competitorTagline: "Creative video platform with motion and reference controls",
    listFacts: "Kling's own creative platform",
    rows: [
      {
        label: "Motion direction",
        competitor: "Kling Motion Control",
        nodetool: "Settings exposed by the selected provider node"
      },
      {
        label: "Shot planning",
        competitor: "Storyboard and reference controls",
        nodetool: "Editable storyboard and generation graph"
      },
      {
        label: "Audio",
        competitor: "Native audio on supported models",
        nodetool: "Audio generation and timeline assembly"
      },
      {
        label: "Execution",
        competitor: "Kling creative platform",
        nodetool: "Desktop or self-hosted workflows"
      }
    ],
    explainerParagraph: "Choose Kling when its movement and reference controls are the main requirement. Choose NodeTool when you need the brief, model calls, and editing steps saved as a workflow. Model-specific controls still depend on the provider integration you select.",
    ctaHeading: "Keep the brief connected to the finished clip.",
    ctaParagraph: "Inspect the trailer starter and its selected models before running a one-shot test.",
    faq: [
      {
        question: "Does this starter use Kling?",
        answer: "The shipped trailer starter uses Gemini and KIE, including Veo video. It demonstrates an editable production graph. It does not reproduce Kling Motion Control."
      },
      {
        question: "Does NodeTool replace Kling's motion controls?",
        answer: "Provider nodes expose their own supported settings. A workflow canvas does not make different models' motion controls interchangeable."
      },
      {
        question: "Can I run the workspace myself?",
        answer: "Yes. Studio runs on your desktop, and NodeTool supports self-hosting. Hosted generation still runs through the providers you connect."
      }
    ],
    limitation: "Kling's shot controls may solve the generation task. NodeTool is an alternative when you also need an editable workflow for planning, asset generation, and assembly."
  },
  {
    slug: "pika",
    name: "Pika",
    theme: "rose",
    category: "Video studio",
    isNew: true,
    seo: {
      title: "Pika Alternative for Repeatable AI Media Workflows | NodeTool",
      description: "Compare Pika's creative apps and model access with NodeTool's saved workflows, storyboard and timeline editors, and your own provider accounts."
    },
    og: {
      image: "screen_storyboard.png",
      accent: "rose",
      subtitle: "Creative apps or a production workflow you can rerun."
    },
    starter: {
      id: "movie-trailer-generator",
      source: "pika",
      heading: "Build a short trailer as a saved workflow"
    },
    sources: [
      {
        title: "Pika apps, models, and plans",
        href: "https://pika.art/pricing"
      },
      {
        title: "Pika developer platform",
        href: "https://dev.pika.art/"
      }
    ],
    competitorTagline: "Hosted creative platform for video, images, and audio",
    listFacts: "Hosted · App plans and credit packs",
    rows: [
      {
        label: "Creative interface",
        competitor: "Task-specific apps",
        nodetool: "Agents and editable project surfaces"
      },
      {
        label: "Media types",
        competitor: "Video, image, and audio",
        nodetool: "Video, image, audio, text, and data"
      },
      {
        label: "Automation",
        competitor: "Developer platform",
        nodetool: "CLI, API, MCP, and workflow execution"
      },
      {
        label: "Billing",
        competitor: "App plans and credit packs with separate developer terms",
        nodetool: "Provider charges on connected accounts"
      }
    ],
    explainerParagraph: "Pika is useful when a dedicated app gets the effect or clip you need. NodeTool fits repeated production where the brief and intermediate outputs should stay inspectable. A NodeTool workflow does not promise an equivalent for every Pika effect.",
    ctaHeading: "Save the workflow for the next brief.",
    ctaParagraph: "Start with one trailer shot, inspect the output, and retain the graph for another run.",
    faq: [
      {
        question: "Is Pika only a video generator?",
        answer: "No. Pika currently lists video, image, and audio apps and several model families."
      },
      {
        question: "Does Pika support developers?",
        answer: "Yes. Pika links a developer platform. Its app credit packs have separate usage terms from API and MCP access."
      },
      {
        question: "Will the starter recreate a Pika effect?",
        answer: "The trailer starter demonstrates planning and video assembly with Gemini and KIE. A particular effect depends on the model and integration you choose."
      }
    ],
    limitation: "Pika packages creation into hosted apps and their usage plans. NodeTool fits when you want to save and rerun the full production workflow on your own workspace."
  },
  {
    slug: "luma-dream-machine",
    name: "Luma Dream Machine",
    theme: "cyan",
    category: "Video studio",
    isNew: true,
    seo: {
      title: "Luma Dream Machine Alternative for AI Video Projects | NodeTool",
      description: "Compare Dream Machine boards, reference controls, and video tools with NodeTool's editable production graphs and your own provider accounts."
    },
    og: {
      image: "screen_storyboard.png",
      accent: "cyan",
      subtitle: "Organize ideas and keep the generation steps visible."
    },
    starter: {
      id: "movie-trailer-generator",
      source: "luma-dream-machine",
      heading: "Follow a logline through a trailer workflow"
    },
    sources: [
      {
        title: "Dream Machine boards and creation tools",
        href: "https://lumalabs.ai/changelog/welcome-to-the-all-new-dream-machine"
      },
      {
        title: "Dream Machine credits and API billing",
        href: "https://lumalabs.ai/learning-hub/dream-machine-credit-system"
      }
    ],
    competitorTagline: "Creative workspace for image and video ideas",
    listFacts: "Hosted · Subscription credits",
    rows: [
      {
        label: "Project organization",
        competitor: "Boards and Ideas",
        nodetool: "Scripts, entities, storyboards, and workflows"
      },
      {
        label: "Reference controls",
        competitor: "Style, character, and keyframe tools",
        nodetool: "Controls supported by the selected model nodes"
      },
      {
        label: "Billing",
        competitor: "Subscription credits and separate API balance",
        nodetool: "Your connected providers"
      },
      {
        label: "Workspace",
        competitor: "Hosted Dream Machine",
        nodetool: "Studio or self-hosted deployment"
      }
    ],
    explainerParagraph: "Dream Machine suits visual exploration within its boards and generation tools. NodeTool suits work where you need to inspect the pipeline and revise individual steps. This comparison concerns the Dream Machine product, rather than every tool in Luma's broader platform.",
    ctaHeading: "Inspect each shot before expanding the trailer.",
    ctaParagraph: "Review the trailer starter's keyframes and model calls, then begin with one shot.",
    faq: [
      {
        question: "Does Dream Machine have project organization?",
        answer: "Yes. It provides Boards and Ideas, alongside generation and reference tools."
      },
      {
        question: "Can Dream Machine app credits pay for API calls?",
        answer: "Luma documents separate subscription and API balances. Credits do not transfer between them."
      },
      {
        question: "Does the NodeTool starter use Luma?",
        answer: "The shipped trailer graph uses Gemini and KIE. It provides an inspectable production example, not a claim of identical Luma output."
      }
    ],
    limitation: "Dream Machine combines visual organization with hosted generation. NodeTool is an alternative when you need the generation and editing pipeline saved as a workflow you can run yourself."
  },
  {
    slug: "pixverse",
    name: "PixVerse",
    theme: "violet",
    category: "Video studio",
    isNew: true,
    seo: {
      title: "PixVerse Alternative for Editable AI Video Pipelines | NodeTool",
      description: "Compare PixVerse video generation and API workflows with NodeTool's storyboard, timeline, and reusable generation graphs."
    },
    og: {
      image: "screen_storyboard.png",
      accent: "violet",
      subtitle: "Generation endpoints or a project around every shot."
    },
    starter: {
      id: "movie-trailer-generator",
      source: "pixverse",
      heading: "Inspect the graph behind a short trailer"
    },
    sources: [
      {
        title: "PixVerse generation and developer tools",
        href: "https://pixverse.ai/en/developers"
      },
      {
        title: "PixVerse API subscription terms",
        href: "https://docs.platform.pixverse.ai/subscribe-api-plans-882969m0"
      }
    ],
    competitorTagline: "Generative media platform with production APIs",
    listFacts: "Web and API · Separate memberships",
    rows: [
      {
        label: "Generation",
        competitor: "Video, image, and effect endpoints",
        nodetool: "Selected provider nodes in a workflow"
      },
      {
        label: "Developer access",
        competitor: "API, task status, and webhooks",
        nodetool: "API, CLI, MCP, and workflow execution"
      },
      {
        label: "Billing",
        competitor: "Web and API memberships are separate",
        nodetool: "Your connected provider accounts"
      },
      {
        label: "Production project",
        competitor: "PixVerse creative and integration tools",
        nodetool: "Script, storyboard, workflow, and timeline"
      }
    ],
    explainerParagraph: "PixVerse is a direct choice for integrating its generation capabilities into a product. NodeTool fits when creators need to inspect and revise the pipeline themselves. The model service and the workspace have different roles, so compare both against the task.",
    ctaHeading: "Keep the generated shots connected to the brief.",
    ctaParagraph: "Open the trailer graph, inspect its providers, and review each output.",
    faq: [
      {
        question: "Does PixVerse have an API?",
        answer: "Yes. Its developer site documents generation requests, asynchronous task status, and webhook integration."
      },
      {
        question: "Are PixVerse web and API subscriptions interchangeable?",
        answer: "PixVerse states that API memberships are separate from web memberships. Check the subscription for the surface you intend to use."
      },
      {
        question: "Does this starter reproduce PixVerse effects?",
        answer: "No specific effect is promised. The starter uses Gemini and KIE to demonstrate an editable trailer pipeline."
      }
    ],
    limitation: "PixVerse supports generation and developer integrations. NodeTool is an alternative when the priority is an editable production workspace and control of the workflow around model calls."
  },
  {
    slug: "leonardo-ai",
    name: "Leonardo AI",
    theme: "emerald",
    category: "Creative canvas",
    isNew: true,
    seo: {
      title: "Leonardo AI Alternative for Editable Creative Workflows | NodeTool",
      description: "Compare Leonardo's image, video, Realtime Canvas, and API tools with NodeTool's open-source creative workspace and direct provider accounts."
    },
    og: {
      image: "screen_canvas.png",
      accent: "emerald",
      subtitle: "Explore visuals, then retain the production graph."
    },
    starter: {
      id: "generate-then-upscale-a-poster",
      source: "leonardo-ai",
      heading: "Generate and upscale an image in a visible graph"
    },
    sources: [
      {
        title: "Leonardo creation and editing tools",
        href: "https://leonardo.ai/"
      },
      {
        title: "Leonardo individual, team, and API plans",
        href: "https://leonardo.ai/pricing"
      }
    ],
    competitorTagline: "Hosted creation platform for images, video, and design",
    listFacts: "Hosted · Plan allowances, separate API plans",
    rows: [
      {
        label: "Image iteration",
        competitor: "Image editing and Realtime Canvas",
        nodetool: "Workflow canvas and sketch editing"
      },
      {
        label: "Video",
        competitor: "Generation and editing tools",
        nodetool: "Storyboard, generation nodes, and timeline"
      },
      {
        label: "Automation",
        competitor: "API plans and hosted creation tools",
        nodetool: "CLI, API, MCP, and saved workflows"
      },
      {
        label: "Billing",
        competitor: "Plan allowances and separate API offerings",
        nodetool: "Connected providers bill model calls"
      }
    ],
    explainerParagraph: "Leonardo fits creators who want its hosted canvas, model tools, and team offering. NodeTool fits when generation is one stage of a repeatable process with inspectable inputs and outputs. Custom-model features depend on the selected provider rather than the graph alone.",
    ctaHeading: "Inspect the draft and the upscaled poster.",
    ctaParagraph: "Try a two-stage image workflow with the model and output of each stage visible.",
    faq: [
      {
        question: "Does Leonardo support video and APIs?",
        answer: "Yes. Leonardo lists video generation and editing, plus individual, team, and API offerings."
      },
      {
        question: "Is NodeTool's canvas the same as Realtime Canvas?",
        answer: "No. NodeTool's workflow canvas connects operations. Its sketch editor handles image layers. These serve different tasks from Leonardo's Realtime Canvas."
      },
      {
        question: "What does the poster starter require?",
        answer: "It uses a FAL API key for FLUX.1 Schnell and Clarity Upscaler. Review the models and their costs before running it."
      }
    ],
    limitation: "Leonardo provides a managed creative service and its own plan structure. NodeTool fits when you want the production graph, deployment, and provider accounts under your control."
  },
  {
    slug: "midjourney",
    name: "Midjourney",
    theme: "blue",
    category: "Creative canvas",
    isNew: true,
    seo: {
      title: "Midjourney Alternative for AI Image Workflows | NodeTool",
      description: "Compare Midjourney's image editor, video generation, and subscription model with NodeTool's saved workflows and your own generation providers."
    },
    og: {
      image: "screen_canvas.png",
      accent: "blue",
      subtitle: "An image service or a workflow around the whole project."
    },
    starter: {
      id: "write-the-prompt-then-make-the-image",
      source: "midjourney",
      heading: "Keep the written prompt beside the generated image"
    },
    sources: [
      {
        title: "Midjourney editor capabilities",
        href: "https://docs.midjourney.com/hc/en-us/articles/32764383466893-Editor"
      },
      {
        title: "Midjourney plans, video, and privacy",
        href: "https://docs.midjourney.com/hc/en-us/articles/27870484040333-Comparing-Midjourney-Plans"
      }
    ],
    competitorTagline: "Image and video creation service with a web editor",
    listFacts: "Midjourney service with a web editor · Subscription",
    rows: [
      {
        label: "Image editing",
        competitor: "Web Editor with layers and Retexture",
        nodetool: "Sketch layers and model-specific editing nodes"
      },
      {
        label: "Video",
        competitor: "Video generation within plan limits",
        nodetool: "Provider generation, storyboard, and timeline"
      },
      {
        label: "Usage model",
        competitor: "Subscription GPU time and generation modes",
        nodetool: "Provider billing or compatible local inference"
      },
      {
        label: "Workspace deployment",
        competitor: "Midjourney service",
        nodetool: "Desktop or self-hosted workspace"
      }
    ],
    explainerParagraph: "Midjourney fits creators who prefer its generation and editing experience. NodeTool fits projects where the prompt and output need to become reusable steps in a wider graph. Choosing NodeTool does not imply access to Midjourney's models or identical results.",
    ctaHeading: "See the prompt that made the image.",
    ctaParagraph: "Try a starter with separate prompt and image outputs, then save it for the next idea.",
    faq: [
      {
        question: "Does Midjourney have editing and video tools?",
        answer: "Yes. Its Editor includes image adjustments and layers, and its plans list video generation."
      },
      {
        question: "Does this NodeTool starter call Midjourney?",
        answer: "No. It uses OpenAI and FAL. Compare the workflow and providers you intend to use rather than assuming model equivalence."
      },
      {
        question: "Are Midjourney generations always private?",
        answer: "Midjourney documents Stealth Mode on selected plans and different editor visibility rules. Review its current documentation for your workflow."
      }
    ],
    limitation: "Midjourney centers on its hosted generation and editing experience. NodeTool is an alternative for keeping generation in a saved workflow with direct provider accounts and other media stages."
  },
  {
    slug: "adobe-firefly",
    name: "Adobe Firefly",
    theme: "amber",
    category: "Creative canvas",
    isNew: true,
    seo: {
      title: "Adobe Firefly Alternative for Editable AI Projects | NodeTool",
      description: "Compare Firefly's models, Boards, and Adobe editing tools with NodeTool's open-source workspace, workflow canvas, and direct provider accounts."
    },
    og: {
      image: "screen_canvas.png",
      accent: "amber",
      subtitle: "Compare the creative workspace, model access, and deployment."
    },
    starter: {
      id: "write-the-prompt-then-make-the-image",
      source: "adobe-firefly",
      heading: "Try an editable image workflow outside a hosted suite"
    },
    sources: [
      {
        title: "Adobe Firefly features and plans",
        href: "https://www.adobe.com/products/firefly.html"
      }
    ],
    competitorTagline: "Creative AI suite with Adobe and partner models",
    listFacts: "Adobe service · Plans with generative allowances",
    rows: [
      {
        label: "Ideation",
        competitor: "Firefly Boards",
        nodetool: "Agents, scripts, entities, and storyboards"
      },
      {
        label: "Models",
        competitor: "Adobe and partner models",
        nodetool: "Connected providers and compatible local models"
      },
      {
        label: "Editing",
        competitor: "Firefly tools and Adobe products",
        nodetool: "Sketch and timeline beside the workflow graph"
      },
      {
        label: "Usage",
        competitor: "Plan features and generative allowances",
        nodetool: "Studio plus provider model charges"
      }
    ],
    explainerParagraph: "Firefly fits teams working within Adobe's creative environment. NodeTool fits teams that want to run the workspace themselves and connect provider accounts directly. Different model licenses and commercial-use terms still apply to the assets each workflow produces.",
    ctaHeading: "Keep the idea, prompt, and image in one graph.",
    ctaParagraph: "Inspect a starter's separate outputs before adding more production steps.",
    faq: [
      {
        question: "Does Firefly only use Adobe models?",
        answer: "No. Adobe lists partner models alongside its own models."
      },
      {
        question: "Does Firefly support agents and video?",
        answer: "Yes. Adobe lists an AI Assistant, video tools, and audio tools."
      },
      {
        question: "Does NodeTool replace Photoshop or Illustrator?",
        answer: "NodeTool focuses on editable AI workflows and project surfaces. It does not promise the same toolset as Adobe's specialist editors."
      }
    ],
    limitation: "Firefly offers a managed creative suite with Adobe and partner models. NodeTool is an alternative when workspace deployment and direct provider accounts are requirements."
  },
  {
    slug: "ideogram",
    name: "Ideogram",
    theme: "rose",
    category: "Creative canvas",
    isNew: true,
    seo: {
      title: "Ideogram Alternative for Editable Image Workflows | NodeTool",
      description: "Compare Ideogram's typography, creative apps, API, and MCP tools with NodeTool's production workflows and provider accounts."
    },
    og: {
      image: "screen_canvas.png",
      accent: "rose",
      subtitle: "Compare image tools with the workflow around them."
    },
    starter: {
      id: "movie-posters",
      source: "ideogram",
      heading: "Try a poster workflow with editable art direction"
    },
    sources: [
      {
        title: "Ideogram models, apps, and agent access",
        href: "https://ideogram.ai/"
      },
      {
        title: "Ideogram plans and API billing",
        href: "https://docs.ideogram.ai/plans-and-pricing/available-plans"
      }
    ],
    competitorTagline: "Generative media platform with typography and creative apps",
    rows: [
      {
        label: "Typography",
        competitor: "Dedicated text-rendering and editing features",
        nodetool: "Depends on the chosen model and editing workflow"
      },
      {
        label: "Creative tasks",
        competitor: "Ad resizing, background removal, and other apps",
        nodetool: "Operations connected in a saved graph"
      },
      {
        label: "Agent access",
        competitor: "MCP and media API",
        nodetool: "MCP across project editors, API, and CLI"
      },
      {
        label: "Local control",
        competitor: "Open-model licensing and hosted services",
        nodetool: "Open-source workspace and compatible local models"
      }
    ],
    explainerParagraph: "Ideogram fits work that needs its typography and focused creative apps. Its open-model offering means local use is a licensing and hardware question, not a blanket limitation. NodeTool fits when the whole production process needs editable steps across media.",
    ctaHeading: "Keep the art direction beside the poster.",
    ctaParagraph: "Open the poster starter, review the selected models, and revise the brief.",
    faq: [
      {
        question: "Does Ideogram support video and agents?",
        answer: "Its current platform lists image and video models through a unified API, plus MCP for agent workflows."
      },
      {
        question: "Is Ideogram entirely closed?",
        answer: "Ideogram lists open-model weights under an applicable license. Compare that model license separately from the hosted product and your workspace."
      },
      {
        question: "Will the poster starter reproduce Ideogram typography?",
        answer: "The starter uses OpenAI and FAL. Typography quality depends on the selected model. Review generated lettering and refine it before delivery."
      }
    ],
    limitation: "Ideogram provides typography-focused models and creative apps. NodeTool is an alternative for managing the production graph and combining those kinds of tasks with other media and data."
  },
  {
    slug: "recraft",
    name: "Recraft",
    theme: "violet",
    category: "Creative canvas",
    isNew: true,
    seo: {
      title: "Recraft Alternative for Repeatable AI Design Workflows | NodeTool",
      description: "Compare Recraft's image and vector design tools with NodeTool's editable media workflows, sketch editor, and direct provider accounts."
    },
    og: {
      image: "screen_canvas.png",
      accent: "violet",
      subtitle: "Specialist design tools or a workflow across media."
    },
    starter: {
      id: "generate-then-upscale-a-poster",
      source: "recraft",
      heading: "Try a repeatable image generation and upscale workflow"
    },
    sources: [
      {
        title: "Recraft image, vector, and API tools",
        href: "https://www.recraft.ai/"
      },
      {
        title: "Recraft plans",
        href: "https://www.recraft.ai/pricing"
      }
    ],
    competitorTagline: "AI design platform for images and vector graphics",
    rows: [
      {
        label: "Vector design",
        competitor: "Dedicated editable vector generation",
        nodetool: "Provider-dependent generation, not a vector-editor replacement"
      },
      {
        label: "Image workflow",
        competitor: "Design-focused generation and styles",
        nodetool: "Inspect and connect individual operations"
      },
      {
        label: "Automation",
        competitor: "API access",
        nodetool: "API, CLI, MCP, and workflow execution"
      },
      {
        label: "Workspace",
        competitor: "Recraft hosted design service",
        nodetool: "Desktop or self-hosted project workspace"
      }
    ],
    explainerParagraph: "Recraft is a focused choice when editable vectors and visual consistency are the deliverable. NodeTool fits when an image is one output of a larger repeatable workflow. A NodeTool sketch editor is not a substitute for every vector design operation.",
    ctaHeading: "Keep the draft and the final asset connected.",
    ctaParagraph: "Try the image-and-upscale starter and inspect both outputs.",
    faq: [
      {
        question: "Does NodeTool replace Recraft's vector editor?",
        answer: "No equivalent vector toolset is promised. NodeTool's sketch surface works with image layers, while Recraft offers dedicated vector generation."
      },
      {
        question: "Can Recraft be automated?",
        answer: "Yes. Recraft provides API access alongside its Studio."
      },
      {
        question: "What does the starter produce?",
        answer: "A generated image and an upscaled poster through FAL. It demonstrates a saved production graph rather than editable SVG output."
      }
    ],
    limitation: "Recraft specializes in image and vector design. NodeTool is an alternative when you need a reusable workflow connecting asset creation to other production stages."
  },
  {
    slug: "dreamina",
    name: "Dreamina",
    theme: "emerald",
    category: "Video studio",
    isNew: true,
    seo: {
      title: "8 Dreamina Alternatives: Open Source, Local & Online",
      description: "Dreamina alternatives by need. Online: Kling AI, Hailuo AI, Pika, Luma Dream Machine, PixVerse, OpenArt. Open source and local: NodeTool, LTX Desktop."
    },
    listAnswer:
      "For hosted video generation, the closest Dreamina alternatives are Kling AI, Hailuo AI, Pika, Luma Dream Machine, PixVerse, and OpenArt. For open-source software on your own computer, they are NodeTool and LTX Desktop. Each entry below says where the tool runs and how it is licensed or billed.",
    otherTools: {
      checked: "December 6, 2026",
      tools: [
        {
          name: "Hailuo AI",
          note: "MiniMax's web app that makes videos and images from text or photos.",
          facts: "Browser, hosted · Monthly plans",
          source: "https://hailuoai.video/"
        },
        {
          name: "LTX Desktop",
          note: "Lightricks' desktop app that generates video with LTX models on your own GPU. It is in beta.",
          facts: "Windows and Linux with a 24 GB NVIDIA GPU, Apple Silicon Mac · Open source (Apache-2.0)",
          source: "https://github.com/Lightricks/LTX-Desktop"
        }
      ]
    },
    quickPicks: [
      { need: "Hosted video generation", tools: "Kling AI, Hailuo AI, Pika, Luma Dream Machine, PixVerse" },
      { need: "Images, video, and audio in one hosted app", tools: "OpenArt, Pika" },
      { need: "Generation through an API", tools: "PixVerse, Pika" },
      { need: "Open source, on your own computer", tools: "NodeTool, LTX Desktop" }
    ],
    og: {
      image: "screen_storyboard.png",
      accent: "emerald",
      subtitle: "Hosted creative templates or an editable production graph."
    },
    starter: {
      id: "movie-trailer-generator",
      source: "dreamina",
      heading: "Build a trailer from an editable brief"
    },
    sources: [
      {
        title: "Dreamina image, video, and marketing tools",
        href: "https://dreamina.capcut.com/"
      }
    ],
    competitorTagline: "Hosted creative platform for images, video, and avatars",
    rows: [
      {
        label: "Starting point",
        competitor: "Creative templates and task-specific studios",
        nodetool: "Agents, saved graphs, and shipped workflows"
      },
      {
        label: "Video direction",
        competitor: "Image, sketch, and reference-led tools",
        nodetool: "Storyboard plus model-specific provider settings"
      },
      {
        label: "Avatars",
        competitor: "Dedicated avatar creation tools",
        nodetool: "Capabilities of selected provider nodes"
      },
      {
        label: "Workspace control",
        competitor: "Hosted Dreamina experience",
        nodetool: "Open-source workspace and direct provider accounts"
      }
    ],
    explainerParagraph: "Dreamina suits creators who want its templates and dedicated marketing or avatar tools. NodeTool suits repeated work where you need to revise the brief, switch a generation step, and inspect the result. Template convenience and workflow control address different production needs.",
    ctaHeading: "Revise the brief without losing the graph.",
    ctaParagraph: "Inspect a trailer starter and begin with one paid shot.",
    faq: [
      {
        question: "Is Dreamina only an image generator?",
        answer: "No. Dreamina lists video, avatars, and marketing studios alongside image generation and editing."
      },
      {
        question: "Does the starter use Seedance?",
        answer: "The shipped trailer starter uses Gemini and KIE, including Veo video. Other models require a compatible provider node and account."
      },
      {
        question: "Can NodeTool run the workspace locally?",
        answer: "Yes. Studio runs on your desktop. Hosted model calls still run through their providers and incur their charges."
      },
      {
        question: "What is a free alternative to Dreamina?",
        answer: "NodeTool and LTX Desktop are free and open source. LTX Desktop generates video with LTX models on your own GPU and is in beta. NodeTool Studio is free and runs local models, or hosted models on your own provider accounts, which bill at their own rates."
      }
    ],
    limitation: "Dreamina combines hosted models, templates, and dedicated creative tools. NodeTool fits when you want to retain and run the production workflow with your own providers."
  },
  {
    slug: "comfyui",
    related: ["figma-weave", "flora", "krea"],
    listFacts: "Runs locally or on Comfy Cloud · Open source (GPL-3.0)",
    listAnswer:
      "For open-source software on your own computer, the closest ComfyUI alternatives are NodeTool, InvokeAI, SwarmUI, and Stable Diffusion WebUI Forge. For a hosted canvas in the browser, they are Figma Weave, Flora, and Krea. Each entry below says where the tool runs and under which license.",
    otherTools: {
      checked: "November 12, 2026",
      tools: [
        {
          name: "InvokeAI",
          note: "Image generation app with a unified canvas and a node-based workflow editor.",
          facts: "Windows, macOS, Linux · Open source (Apache-2.0)",
          source: "https://github.com/invoke-ai/InvokeAI",
        },
        {
          name: "SwarmUI",
          note: "A form-first interface for image and video models, with a Comfy Workflow tab that opens the raw graph.",
          facts: "Windows, Linux, macOS on Apple Silicon · Open source (MIT)",
          source: "https://github.com/mcmonkeyprojects/SwarmUI",
        },
        {
          name: "Stable Diffusion WebUI Forge",
          note: "A web interface built on AUTOMATIC1111's Stable Diffusion WebUI, with settings in forms instead of a graph.",
          facts: "Runs locally · Open source (AGPL-3.0)",
          source: "https://github.com/lllyasviel/stable-diffusion-webui-forge",
        },
        {
          name: "Draw Things",
          note: "An app that runs image models offline on Apple devices.",
          facts: "Mac, iPhone, iPad · Free app with in-app purchases",
          source: "https://apps.apple.com/us/app/id6444050820",
        },
      ],
    },
    starter: { id: "generate-then-upscale-a-poster", source: "comfyui", heading: "Try a generation graph in NodeTool" },
    name: "ComfyUI",
    seo: {
      title: "8 ComfyUI Alternatives: Open Source, Mac, Linux & Online",
      description:
        "ComfyUI alternatives by need. Open source and local: NodeTool, InvokeAI, SwarmUI, Forge. Online: Figma Weave, Flora, Krea. Mac: Draw Things. Licenses checked.",
    },
    quickPicks: [
      { need: "Open source, on your own computer", tools: "NodeTool, InvokeAI, SwarmUI, Stable Diffusion WebUI Forge" },
      { need: "Easier than a node graph", tools: "Forge or SwarmUI for settings in forms, NodeTool for an agent that builds the graph" },
      { need: "Mac and Linux", tools: "NodeTool, InvokeAI, SwarmUI, Draw Things (Mac only)" },
      { need: "In the browser, nothing to install", tools: "Figma Weave, Flora, Krea, or ComfyUI's own Comfy Cloud" },
      { need: "Keep running your ComfyUI graphs", tools: "NodeTool, through its Run ComfyUI Workflow node" },
    ],
    theme: "blue",
    category: "Node editor",
    og: {
      image: "screen_canvas.png",
      accent: "blue",
      subtitle:
        "The studio around the node editor — every medium, every provider.",
    },
    competitorTagline: "Node editor for image and video generation",
    hero: {
      headline: "Keep the ComfyUI graph. Add the editors around it.",
      subline:
        "NodeTool replaces Python environments and broken custom nodes with a single open-source desktop app for cloud and local models, a built-in agent, a storyboard, and a timeline. Need an existing ComfyUI graph? Import it in API format and run it as a node.",
    },
    heroChips: ["One desktop installer", "Built-in agent", "Runs ComfyUI API graphs"],
    answer:
      "ComfyUI is a node editor for image and video generation graphs, with fine control over every sampler and model setting. NodeTool is a creative workspace in which a generation graph is one editor beside a storyboard, layered sketch, script, and video timeline. It can call a ComfyUI server, a NodeTool GPU worker, or Comfy Cloud as a node in that graph.",
    rows: [
      { label: "Setup", competitor: "Python environment & custom-node manager", nodetool: "Single desktop installer or Docker" },
      { label: "Built-in agent", competitor: "Community nodes", nodetool: "Builds, validates, and repairs graphs" },
      { label: "Media types", competitor: "Image, video, audio via supported workflows", nodetool: "Image, video, audio, text" },
      { label: "Models", competitor: "Local and partner image/video models", nodetool: "Local and hosted models across media types" },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: "Available through workflows and nodes", nodetool: "Integrated editors and nodes" },
      { label: "Local models", competitor: "Broad local diffusion, LoRA, and ControlNet support", nodetool: "Ollama, MLX, llama.cpp, Flux, SD.cpp, Wan, plus hosted APIs" },
      { label: "Desktop + browser", competitor: "Local web interface and Comfy Cloud", nodetool: "Studio and Cloud (alpha)" },
      { label: "Open source", competitor: true, nodetool: true },
      { label: "Custom-node stability", competitor: "Third-party, versions can conflict", nodetool: "Built-in, one maintained codebase" },
      { label: "Workflow portability across machines", competitor: "Custom nodes may need installation", nodetool: "Requires matching models and provider access" },
      { label: "Runs ComfyUI workflows", competitor: true, nodetool: "As a node, on your ComfyUI server, a NodeTool GPU worker, or Comfy Cloud" },
    ],
    explainerParagraph:
      "Choose ComfyUI when the graph itself is the work and you tune samplers, schedulers, and custom nodes by hand. It runs text-to-video and image-to-video as well as diffusion images. Shared graphs that use custom nodes need the same extensions and models on the next machine, and so do NodeTool workflows that call them.",
    ctaHeading: "Replace the setup, keep the control.",
    ctaParagraph:
      "Download Studio for macOS, Windows, or Linux. Build new graphs with the agent, or import an existing ComfyUI API workflow as a node.",
    faq: [
      {
        question: "Why do ComfyUI workflows break after sharing or updating?",
        answer:
          "A shared ComfyUI graph may refer to custom nodes or models that are missing on another machine. ComfyUI Manager can help install missing nodes. Check extension and model requirements before sharing. NodeTool workflows also need matching models and provider access, although its core editing surfaces ship with the app.",
      },
      {
        question: "Can NodeTool run my existing ComfyUI workflows?",
        answer:
          "Yes, when the workflow is exported in API (prompt) format. The Run ComfyUI Workflow node sends it to a ComfyUI server you run, to a NodeTool GPU worker that fronts ComfyUI, or to Comfy Cloud with a COMFY_API_KEY. The server needs the workflow's custom nodes and models.",
      },
      {
        question: "Is there a ComfyUI alternative for Mac or Linux?",
        answer:
          "Yes. NodeTool Studio ships a .dmg for Apple Silicon and Intel Macs, a Windows installer, and a Linux AppImage. On Apple Silicon with macOS 14 or newer, local models can run on Apple's MLX framework. InvokeAI runs on macOS and Linux too, SwarmUI runs on Linux and on Apple Silicon Macs, and Draw Things is a free app for Mac, iPhone, and iPad that runs image models offline.",
      },
      {
        question: "What is the best online alternative to ComfyUI?",
        answer:
          "For a hosted canvas with nothing to install, Figma Weave, Flora, and Krea run in the browser, each on its own model list and credits. Comfy Cloud is ComfyUI's own hosted version. NodeTool Cloud also runs in the browser and is in alpha, so use NodeTool Studio on the desktop for paid work.",
      },
      {
        question: "Is there an easier alternative to ComfyUI?",
        answer:
          "It depends on which part is hard. If the graph is the obstacle, Stable Diffusion WebUI Forge puts the settings in forms, and SwarmUI shows a form first and keeps the graph in a separate tab. If setup is the obstacle, a hosted canvas such as Krea or Flora needs no install. In NodeTool you describe the result and the agent builds and validates the workflow, or you start from a template, and hosted models need no graphics card or model downloads.",
      },
      {
        question: "ComfyUI vs n8n: which one do I need?",
        answer:
          "They do different jobs. ComfyUI builds image and video generation graphs and runs the models on your own GPU or Comfy Cloud. n8n automates business apps, with 400+ integrations, and reaches AI models through API calls. To use both, an n8n HTTP Request node can send a workflow to a ComfyUI server's API. NodeTool sits on the generation side: native image, video, audio, and text nodes, plus the Run ComfyUI Workflow node for graphs you already have.",
      },
      {
        question: "Is there a free, open-source ComfyUI alternative?",
        answer:
          "Yes. NodeTool is free and open source under AGPL-3.0, InvokeAI under Apache-2.0, SwarmUI under MIT, and Stable Diffusion WebUI Forge under AGPL-3.0. All four run local models on your own computer. NodeTool also calls hosted models with your own provider keys, billed by the provider at its list price.",
      },
    ],
    limitation:
      "ComfyUI supports image and video workflows, but shared graphs that use custom nodes may require matching extensions and models on another machine. NodeTool adds a storyboard, timeline, and other editors around the workflow canvas.",
  },
  {
    slug: "weavy",
    name: "Weavy",
    seo: {
      title: "Weavy Alternative — Now Figma Weave | NodeTool",
      description:
        "Looking for a Weavy alternative? Weavy is now Figma Weave. Compare NodeTool's open-source, self-hosted canvas, your own API keys, and workflows you own.",
    },
    footerName: "Weavy (Figma Weave)",
    theme: "blue",
    category: "Creative canvas",
    related: ["flora", "krea", "comfyui"],
    listFacts: "Browser, hosted · Closed source",
    og: {
      image: "screen_canvas.png",
      accent: "violet",
      subtitle: "Open source and your own keys — no credits, no hand-picked list of models, no lock-in.",
    },
    competitorTagline: "Hosted AI canvas, now Figma Weave",
    rows: [
      { label: "Pricing model", competitor: "Credits", nodetool: "Your keys, provider prices" },
      { label: "Models", competitor: "Hand-picked list", nodetool: "Every provider" },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0" },
      { label: "Self-host", competitor: false, nodetool: true },
      { label: "Data ownership", competitor: false, nodetool: true },
      { label: "Desktop app", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Figma Weave fits a team that already designs in Figma and wants a hosted canvas with nothing to install. Choose it when a curated model list billed in credits suits how you budget.",
    ctaHeading: "Own your canvas.",
    ctaParagraph:
      "Download Studio and build with every provider, at provider prices.",
    faq: [
      {
        question: "How is NodeTool different from Weavy?",
        answer:
          "Weavy and similar closed SaaS canvases lock you into a credit system and a curated list of models. NodeTool is open source and runs on your own keys: every provider, your keys, provider prices, and you own your workflows and files. NodeTool Cloud is just managed hosting of the same open-source code you can self-host.",
      },
      {
        question: "What happened to Weavy?",
        answer:
          "Figma acquired Weavy in October 2025 and renamed it Figma Weave. The product runs as a standalone tool at weave.figma.com with its own AI credits and billing, separate from Figma, and is being folded into the Figma platform over time. It remains closed source and hosted-only.",
      },
      {
        question: "Does NodeTool use credits?",
        answer:
          "No. NodeTool runs on your own keys — you bring your own API keys and pay each provider their list price directly. There are no credits, no markup, and no hand-picked model list.",
      },
      {
        question: "Can I self-host NodeTool?",
        answer:
          "Yes. NodeTool is open source under AGPL-3.0. You can run it as a desktop app on macOS, Windows, or Linux, or self-host the same code that powers NodeTool Cloud.",
      },
      {
        question: "Who owns my workflows and files in NodeTool?",
        answer:
          "You do. In the desktop app your workflows and files stay on your machine. NodeTool does not lock your work behind a proprietary platform — the code is open source and self-hostable.",
      },
    ],
    limitation:
      "Weavy — now Figma Weave after Figma's October 2025 acquisition — is a closed, hosted canvas billed in credits: you can't self-host it, and your work lives on their platform.",
  },
  {
    slug: "figma-weave",
    starter: { id: "write-the-prompt-then-make-the-image", source: "figma-weave", heading: "Try an editable image project on your own keys" },
    name: "Figma Weave",
    seo: {
      title: "8 Figma Weave Alternatives: Open Source & Online Canvases",
      description:
        "Figma Weave alternatives by need. Open source and self-hosted: NodeTool, ComfyUI, InvokeAI. Online: Flora, Krea, Magnific Spaces. Licenses checked.",
    },
    theme: "violet",
    category: "Creative canvas",
    related: ["flora", "krea", "comfyui"],
    listFacts: "Browser, hosted · Closed source",
    listAnswer:
      "For open-source software you run yourself, the closest Figma Weave alternatives are NodeTool, ComfyUI, and InvokeAI, each with a node editor. For a hosted canvas in the browser, they are Flora, Krea, and Magnific Spaces (formerly Freepik Spaces). Leonardo AI and Midjourney are hosted image and video services. Each entry below says where the tool runs and under which license.",
    otherTools: {
      checked: "December 6, 2026",
      tools: [
        {
          name: "Magnific Spaces (formerly Freepik Spaces)",
          note: "A node-based canvas that connects image and video models in workflows, with real-time collaboration.",
          facts: "Web app · Free plan with up to 3 Spaces, generation billed in credits",
          source: "https://www.magnific.com/ai/spaces",
        },
        {
          name: "InvokeAI",
          note: "Image generation app with a unified canvas and a node-based workflow editor.",
          facts: "Windows, macOS, Linux · Open source (Apache-2.0)",
          source: "https://github.com/invoke-ai/InvokeAI",
        },
      ],
    },
    quickPicks: [
      { need: "Open source and self-hosted", tools: "NodeTool, ComfyUI, InvokeAI" },
      { need: "Your own API keys instead of credits", tools: "NodeTool, at each provider's list price" },
      { need: "Local models on your own computer", tools: "NodeTool, ComfyUI, InvokeAI" },
      { need: "Hosted canvas in the browser", tools: "Flora, Krea, Magnific Spaces" },
    ],
    og: {
      image: "screen_canvas.png",
      accent: "violet",
      subtitle: "The open-source, your own keys alternative to Figma Weave.",
    },
    competitorTagline: "Hosted AI canvas inside Figma's product suite",
    sources: [
      { title: "Figma Weave pricing", href: "https://weave.figma.com/pricing" },
      { title: "NodeTool pricing calculator", href: "/pricing" },
    ],
    rows: [
      { label: "Pricing model", competitor: "AI credits ($24–$60/mo plans)", nodetool: "Your keys, provider list prices" },
      { label: "Models", competitor: "Hand-picked list", nodetool: "OpenAI, Anthropic, Google, fal.ai, Replicate, Kie.ai, local" },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0" },
      { label: "Free tier", competitor: "150 credits/mo (no video)", nodetool: "Studio is free" },
      { label: "Self-host", competitor: false, nodetool: true },
      { label: "Desktop app / offline", competitor: false, nodetool: "Desktop app; offline with local models" },
      { label: "Local models (Ollama, MLX, llama.cpp)", competitor: false, nodetool: true },
    ],
    costComparison: {
      checkedDate: "August 24, 2026",
      competitorLabel: "Figma Weave Starter ($24/mo, 1,500 credits)",
      byokLabel: "NodeTool + your provider key (list price)",
      localLabel: "NodeTool local (your GPU)",
      rows: [
        {
          output: "1 Flux 2 Pro image",
          competitor: "5 credits ≈ $0.08",
          byok: "$0.025 on Kie.ai",
          local: "$0 (Flux / SD.cpp)",
        },
        {
          output: "1 Seedream V5 image",
          competitor: "4 credits ≈ $0.06",
          byok: "$0.035 on Kie.ai",
          local: "$0 (Flux / SD.cpp)",
        },
        {
          output: "1 Kling 3 clip (8 s)",
          competitor: "100 credits ≈ $1.60",
          byok: "$0.56 on Kie.ai ($0.07/s)",
          local: "$0 (Wan 2.2)",
        },
        {
          output: "1 Seedance 1.5 clip (8 s)",
          competitor: "31 credits ≈ $0.50",
          byok: "$0.14 on Kie.ai ($0.0175/s)",
          local: "$0 (Wan 2.2)",
        },
        {
          output: "1 Veo 3.1 clip (8 s)",
          competitor: "88 credits ≈ $1.41",
          byok: "$1.60 on AtlasCloud ($0.20/s)",
          local: "–",
        },
      ],
      footnote:
        "Figma Weave per-generation figures are derived from the Starter plan allowance (1,500 credits for $24/mo) on weave.figma.com/pricing, using 8 s as the video clip length. Provider list prices via genspend.io.",
    },
    explainerParagraph:
      "Figma Weave fits a team that already designs in Figma and wants a hosted canvas with nothing to install. Choose it when a curated model list billed in credits suits how you budget.",
    ctaHeading: "Own your canvas and your workflows.",
    ctaParagraph:
      "Download Studio: open source, your own keys, and major cloud or local providers at list price.",
    faq: [
      {
        question: "Is Figma Weave the same as Weavy?",
        answer:
          "Yes. Figma acquired Weavy in October 2025 and renamed it Figma Weave. It runs as a standalone product at weave.figma.com with its own AI credits and billing, separate from Figma, and is being integrated into the Figma platform over time.",
      },
      {
        question: "Which image and video models can I run in NodeTool?",
        answer:
          "Flux, Seedream, GPT Image, Nano Banana, Recraft, Veo, Kling, Seedance, Sora, Hailuo, and Wan through providers such as fal.ai, Replicate, Kie.ai, AtlasCloud, OpenAI, and Google, plus local models via Ollama, MLX, and llama.cpp.",
      },
      {
        question: "Does NodeTool use credits like Figma Weave?",
        answer:
          "No. NodeTool sells no credits and adds nothing on your own keys. You connect your provider API keys and pay each provider its published list price directly, or run supported local models on your own hardware.",
      },
      {
        question: "Can a team self-host NodeTool and share workflows?",
        answer:
          "Yes. NodeTool is AGPL-3.0 open source and runs on your own server with Docker or as a desktop app on macOS, Windows, and Linux. Workflows and projects are stored as files you can version, share, and rerun across machines.",
      },
      {
        question: "What is the best free alternative to Figma Weave?",
        answer:
          "NodeTool, ComfyUI, and InvokeAI are free and open source, and each has a node editor for image workflows that runs on your own computer. NodeTool also calls hosted models with your own provider keys at list price and sells no credits. Magnific Spaces has a free plan with up to 3 Spaces, and its generators use credits.",
      },
    ],
    limitation:
      "Figma Weave is a closed, hosted canvas billed in its own AI credits. You cannot self-host it, and its roadmap follows Figma's platform plans.",
    isNew: true,
  },
  {
    slug: "runway",
    name: "Runway",
    theme: "violet",
    category: "Video studio",
    isNew: true,
    og: {
      image: "screen_workflow.png",
      accent: "violet",
      subtitle:
        "An open workspace for the whole edit — every video model on your own keys, on a timeline you own.",
    },
    competitorTagline: "Hosted video studio",
    listFacts: "Hosted · Closed source, subscription and credits",
    rows: [
      { label: "Video models", competitor: "First-party", nodetool: "Every major provider" },
      { label: "Swap models mid-project", competitor: "Within the list", nodetool: "One node change" },
      { label: "Multi-track timeline", competitor: "Built-in", nodetool: "Built-in" },
      { label: "Storyboard + script + voice", competitor: "Partial", nodetool: "One document each, linked" },
      { label: "Automate a repeat job", competitor: "Manual per piece", nodetool: "A workflow you rerun" },
      { label: "Pricing model", competitor: "Subscription + credits", nodetool: "Your keys, provider prices" },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0" },
      { label: "Self-host + local models", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Choose Runway when you want its own video models, which only Runway serves, in a hosted studio with a built-in timeline and one subscription. NodeTool fits when the model should be a swappable part: the same workflow calls Veo, Kling, Sora, Hailuo, Wan, or Seedance on your own provider key, and you rerun it for the next piece.",
    ctaHeading: "Keep the edit, swap the model.",
    ctaParagraph:
      "Download Studio and build the whole video pipeline on your own keys.",
    faq: [
      {
        question: "What is the difference between NodeTool and Runway?",
        answer:
          "Runway is a closed, hosted video studio built around its own models and billed in credits. NodeTool is an open-source (AGPL-3.0) workspace that calls every major video provider with your own keys at list price, and puts a storyboard, script, voice, and multi-track timeline around the generation step. You can self-host it or run it as a desktop app.",
      },
      {
        question: "Can NodeTool use the same video models as Runway?",
        answer:
          "NodeTool calls whichever models the providers it supports serve — Veo, Kling, Sora, Hailuo, Wan, Seedance and others through fal, Replicate, Kie, and the model APIs directly. Runway's own first-party models are exclusive to Runway.",
      },
      {
        question: "Does NodeTool have a video editor?",
        answer:
          "Yes. Clips, audio, captions, and transitions sit on a multi-track timeline in the same app that generated them, and an agent can edit that timeline through the same tools you click.",
      },
      {
        question: "Is NodeTool cheaper than Runway?",
        answer:
          "NodeTool adds nothing per generation — you pay each provider its list price with your own key, and Studio is free and open source. Whether the total is lower depends on your workload and which models you pick; there is simply no platform margin on top.",
      },
    ],
    limitation:
      "Runway is a closed, credit-billed studio built on its own model list — no self-hosting, no bringing your own keys, and no swapping in a model it does not ship.",
    seo: {
      title: "Runway alternative — open source, your own keys | NodeTool",
      description:
        "An open-source alternative to Runway: every video model from every provider on your own keys, with a storyboard, script, voice, and multi-track timeline in the same workspace.",
    },
  },
  {
    slug: "langflow",
    related: ["n8n"],
    name: "Langflow",
    theme: "blue",
    category: "Chatbot & agent builder",
    seo: {
      title: "Langflow Alternative with Image, Video, and Audio Generation | NodeTool",
      description: "Langflow is text-first. NodeTool builds agents and generates image, video, and audio in the same open-source workflow, on your own provider keys.",
    },
    og: {
      image: "screen_workflow.png",
      accent: "emerald",
      subtitle: "Agents plus native image, video, and music generation — on one canvas.",
    },
    competitorTagline: "Drag-and-drop builder for chatbot and agent apps",
    rows: [
      { label: "Focus", competitor: "chatbot and agent apps: chat, document search, agents", nodetool: "Agents + image, video, audio, text" },
      { label: "Native media generation (image, video, music)", competitor: "Via external APIs", nodetool: "Built-in nodes" },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: false, nodetool: true },
      { label: "Agents & document search", competitor: true, nodetool: true },
      { label: "Local models", competitor: "Text models via Ollama", nodetool: "Ollama, MLX, llama.cpp" },
      { label: "Your own API keys", competitor: true, nodetool: true },
      { label: "Open source", competitor: "MIT", nodetool: "AGPL-3.0" },
      { label: "Desktop app", competitor: "macOS, Windows", nodetool: "macOS, Windows, Linux" },
    ],
    explainerParagraph:
      "If your project ends at a chatbot or document question-answering, Langflow is a solid choice — visual flows, Python extensibility, a mature LangChain community. But the moment an agent needs to produce something you can look at or listen to — a storyboard, a product video, a soundtrack — Langflow hands you an API key form and a blank HTTP node. NodeTool keeps going: generation nodes for image, video, and music from every major provider sit on the same canvas as your agents and retrieval, with masks, inpaint, relight, upscale, and layers built in. And the agents don't just live in the workflow, they build it: NodeTool is agent-first, so you can describe a pipeline and an agent authors the graph, validates it, and repairs what fails. You bring your own keys and pay provider list prices — no credits, no markup — and run local models via Ollama, MLX, and llama.cpp on the desktop.",
    ctaHeading: "Build agents that make things.",
    ctaParagraph:
      "Download Studio and put generation on the same canvas as your agents.",
    faq: [
      {
        question: "What is the difference between NodeTool and Langflow?",
        answer:
          "Langflow is a drag-and-drop visual builder for chatbot and agent apps, covering chat, document question-answering, and agents, rooted in the Python and LangChain ecosystem. NodeTool covers the same agent and document-search ground but treats media as a built-in output: image, video, and music generation run as native nodes on the same canvas, with editing tools like masks, inpaint, and layers built in. Both are open source and self-hostable.",
      },
      {
        question: "Can Langflow generate images and video?",
        answer:
          "Langflow is built for text and text work; generating media means wiring up external APIs yourself. NodeTool ships native generation nodes for image, video, and music across every major provider, plus built-in editing tools — masks, inpaint, outpaint, relight, upscale, layers, and compositing.",
      },
      {
        question: "Is NodeTool open source like Langflow?",
        answer:
          "Yes. Langflow is MIT-licensed; NodeTool is open source under AGPL-3.0. Both can be self-hosted. NodeTool also ships as a desktop app for macOS, Windows, and Linux, and NodeTool Cloud is managed hosting of the same open-source code.",
      },
      {
        question: "Can I run local models in NodeTool?",
        answer:
          "Yes. NodeTool runs local models via Ollama, MLX, and llama.cpp in the desktop app, and connects to every major cloud provider with your own keys — your keys, provider list prices, no credits or markup.",
      },
    ],
    limitation:
      "Langflow is text-first: generating image, video, or audio means wiring up external APIs by hand.",
  },
  {
    slug: "n8n",
    related: ["langflow", "flowise", "dify", "lindy"],
    name: "n8n",
    theme: "blue",
    category: "Workflow automation",
    seo: {
      title: "n8n Alternative for AI Media Workflows | NodeTool",
      description: "n8n connects apps and sends AI calls through a generic HTTP node. NodeTool is open source and generates image, video, audio, and text with native nodes.",
    },
    og: {
      image: "screen_canvas.png",
      accent: "cyan",
      subtitle: "Workflows that create, not just connect — native generation and agents.",
    },
    competitorTagline: "Workflow automation platform",
    rows: [
      { label: "Focus", competitor: "App-to-app automation", nodetool: "AI generation + agents" },
      { label: "Native media generation (image, video, music)", competitor: "Via external APIs", nodetool: "Built-in nodes" },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: false, nodetool: true },
      { label: "Business app connectors", competitor: "400+ integrations", nodetool: "AI-focused set" },
      { label: "License", competitor: "Sustainable Use (fair-code)", nodetool: "AGPL-3.0 (open source)" },
      { label: "Local models", competitor: "Text models via Ollama", nodetool: "Ollama, MLX, llama.cpp" },
      { label: "Pricing model", competitor: "Per-execution plans (cloud)", nodetool: "Your keys, provider prices" },
      { label: "Desktop app", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "If the hard part of your workflow is moving records between Salesforce, Slack, and a spreadsheet on a schedule, n8n is built for exactly that. But when the workflow's output is the thing itself — a product video, a batch of campaign images, a soundtrack, an agent's research report — the generation can't live in a generic HTTP node. NodeTool makes it native: image, video, and music models from every major provider as built-in blocks, agents and retrieval on the same canvas, and editing tools — masks, inpaint, relight, upscale, layers — built in. It is also agent-first: describe the pipeline and an agent authors the graph, runs it, and repairs what fails, so the automation can build itself. Open source under AGPL-3.0 rather than fair-code, it runs as a desktop app on macOS, Windows, and Linux and calls models with your own keys at provider list prices.",
    ctaHeading: "Make the workflow the studio.",
    ctaParagraph:
      "Download Studio and generate image, video, and music where your agents already work.",
    faq: [
      {
        question: "What is the difference between NodeTool and n8n?",
        answer:
          "n8n is a workflow automation platform: it moves data between hundreds of business apps, with AI agent nodes built on LangChain. NodeTool is built for workflows where the AI work is the point — native image, video, and music generation, agents, and media editing tools on one visual canvas. If the job is connecting Salesforce to Slack on a schedule, use n8n. If the job is producing something with AI, use NodeTool.",
      },
      {
        question: "Is n8n open source?",
        answer:
          "n8n is fair-code under its Sustainable Use License: the source is available, but commercial use is restricted. NodeTool is open source under AGPL-3.0, an OSI-approved license — you can self-host it, modify it, and build on it, and NodeTool Cloud is managed hosting of the same code.",
      },
      {
        question: "Can n8n generate images or video?",
        answer:
          "Only by calling external APIs from generic HTTP or integration nodes. NodeTool ships native generation nodes for image, video, and music across every major provider, plus built-in editing tools — masks, inpaint, outpaint, relight, upscale, layers, and compositing.",
      },
      {
        question: "When should I pick n8n instead of NodeTool?",
        answer:
          "When the hard part of your workflow is business-app plumbing: hundreds of connectors, schedules, retries, and branching between SaaS tools. That is what n8n is built for. NodeTool is the better fit when the workflow's output is AI-generated media or agent work, and you want local models, provider pricing on your own keys, and a desktop app.",
      },
    ],
    limitation: "n8n is built for app-to-app plumbing. AI generation lands in a generic HTTP node, and its license is fair-code, not open source.",
  },
  {
    slug: "flowise",
    related: ["n8n"],
    name: "Flowise",
    theme: "violet",
    category: "Chatbot & agent builder",
    seo: {
      title: "Flowise Alternative for AI Media Generation | NodeTool",
      description: "Flowise builds LangChain chatbots. NodeTool adds native image, video, and audio generation to agent workflows, open source and on your own keys.",
    },
    og: {
      image: "screen_workflow.png",
      accent: "violet",
      subtitle: "chatbots that answer from your documents plus native image, video, and music generation.",
    },
    competitorTagline: "Drag-and-drop LangChain builder",
    rows: [
      { label: "Focus", competitor: "LangChain chatbots & document search", nodetool: "AI generation + agents" },
      { label: "Native media generation (image, video, music)", competitor: "Via HTTP request nodes", nodetool: "Built-in nodes" },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: false, nodetool: true },
      { label: "Vector store / document search nodes", competitor: true, nodetool: true },
      { label: "License", competitor: "Apache 2.0 (source-available)", nodetool: "AGPL-3.0 (open source)" },
      { label: "Local models", competitor: "Text models via Ollama", nodetool: "Ollama, MLX, llama.cpp" },
      { label: "Pricing model", competitor: "Usage-based credits (cloud)", nodetool: "Your keys, provider prices" },
      { label: "Desktop app", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Flowise is genuinely fast at what it's built for: wire a vector store, a retriever, and a language model node into a working chatbot that answers from your documents in minutes. But the moment the workflow needs to produce something — a rendered image, a video cut, a voice line — that step lands in a generic HTTP node calling an external API by hand. In NodeTool, image, video, and music models from every major provider sit on the same canvas as the agent and retrieval nodes, with masks, inpaint, relight, upscale, and layers built in. The workspace is agent-first too: describe what the chatbot and its media pipeline should do, and an agent wires the graph, validates it, and repairs what fails. Every call runs on your own keys at list price, no credit tiers on top.",
    ctaHeading: "Build the chatbot. Ship the media too.",
    ctaParagraph:
      "Download Studio and put generation on the same canvas as your agents and retrieval.",
    faq: [
      {
        question: "What is the difference between NodeTool and Flowise?",
        answer:
          "Flowise is a drag-and-drop builder for LangChain-based chatbot and agent apps — its fastest path is a chatbot that answers from your documents backed by a vector store. NodeTool covers the same agent and retrieval ground, then adds native image, video, and music generation nodes, plus editing tools (masks, inpaint, relight, layers), on the same canvas. If the deliverable is a chatbot, Flowise gets there fastest. If the deliverable includes generated media, NodeTool is built for the whole pipeline.",
      },
      {
        question: "Is Flowise open source?",
        answer:
          "Flowise is source-available under the Apache 2.0 license, with a hosted Flowise Cloud sold on usage-based credit tiers. NodeTool is open source under AGPL-3.0 and your own keys: you connect your own provider keys and pay providers directly at their list prices, with no credit markup on either self-hosted or NodeTool Cloud usage.",
      },
      {
        question: "Can Flowise generate images or video?",
        answer:
          "Only by wiring a generic HTTP request node to an external API. NodeTool ships native generation nodes for image, video, and music across every major provider, plus built-in editing tools, as built-in blocks on the same canvas as its agent and document search nodes.",
      },
      {
        question: "When should I pick Flowise instead of NodeTool?",
        answer:
          "When the job is strictly a LangChain-flavored chatbot or assistant over a document set, and you want the fastest drag-and-drop path to that specific shape. NodeTool is the better fit once the workflow also needs to produce image, video, or audio, or you want a desktop app with local-model support and pricing on your own keys across everything, not just the language model calls.",
      },
    ],
    limitation:
      "Flowise nails the LangChain chatbot that answers from your documents, but generating media drops you into a raw HTTP node, and its cloud is billed in credits.",
  },
  {
    slug: "dify",
    related: ["n8n", "lindy"],
    name: "Dify",
    theme: "amber",
    category: "Chatbot & agent builder",
    seo: {
      title: "Dify Alternative for Agents and Media Workflows | NodeTool",
      description: "Dify builds text-first chatbot and agent apps. NodeTool runs agents and native image, video, and audio generation in one AGPL-3.0 workspace.",
    },
    og: {
      image: "screen_llms.png",
      accent: "amber",
      subtitle: "Agents and document search, plus native image, video, and music generation.",
    },
    competitorTagline: "language model app development platform",
    rows: [
      { label: "Focus", competitor: "Text-first chatbot and agent apps & knowledge bases", nodetool: "AI generation + agents" },
      { label: "Native media generation (image, video, music)", competitor: "Via tool/plugin calls", nodetool: "Built-in nodes" },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: false, nodetool: true },
      { label: "Agent debugging & tracing", competitor: true, nodetool: true },
      { label: "License", competitor: "Modified Apache 2.0 (commercial limits)", nodetool: "AGPL-3.0 (open source)" },
      { label: "Local models", competitor: "language models via self-hosted endpoints", nodetool: "Ollama, MLX, llama.cpp" },
      { label: "Pricing model", competitor: "Seat/usage plans (cloud)", nodetool: "Your keys, provider prices" },
      { label: "Desktop app", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Dify earns its reputation on debugging and knowledge-base tooling for text-first chatbot and agent apps — a support bot, an internal copilot, a document Q&A assistant. But when the deliverable includes a generated image, a video cut, or a synthesized voice line, that step has to leave the platform. NodeTool puts image, video, and music models from every major provider on the same canvas as its agent and retrieval nodes, with masks, inpaint, relight, upscale, and layers built in. And because the workspace is agent-first, an agent can author that canvas itself — build the workflow, run it, and repair what fails — with every call on your own keys at list price.",
    ctaHeading: "Build past the chatbot.",
    ctaParagraph:
      "Download Studio and put generation on the same canvas as your agents and knowledge base.",
    faq: [
      {
        question: "What is the difference between NodeTool and Dify?",
        answer:
          "Dify is a language model app development platform focused on prompt management, knowledge bases, and agent debugging for text-first products like chatbots and copilots. NodeTool covers the same agent and document-search ground on a visual canvas, then adds native image, video, and music generation and editing tools — masks, inpaint, relight, layers — as built-in blocks, so a workflow can produce media, not just text and structured output.",
      },
      {
        question: "Is Dify open source?",
        answer:
          "Dify's source is published under a modified Apache 2.0 license that adds commercial-use conditions above certain usage thresholds — check Dify's own license file for the current terms before relying on it for a commercial deployment. NodeTool is open source under AGPL-3.0, an OSI-approved license, and is fully your own keys on both self-hosted and NodeTool Cloud deployments.",
      },
      {
        question: "Can Dify generate images or video?",
        answer:
          "Dify can call image-generation APIs through its tool/plugin system, but it is not built around media generation the way it is built around text and document search. NodeTool ships native generation nodes for image, video, and music across every major provider, plus built-in editing tools, on the same canvas as its agent and knowledge-base nodes.",
      },
      {
        question: "When should I pick Dify instead of NodeTool?",
        answer:
          "When the product is a text-first language model app — a support chatbot, an internal copilot, a knowledge-base assistant — and you want Dify's prompt-management interface, built-in observability, and app-store-style deployment. NodeTool is the better fit when the workflow needs to produce image, video, or audio alongside the agent and document search work, or when you want a desktop app with local-model support and pricing on your own keys throughout.",
      },
    ],
    limitation: "Dify is built around text-first chatbot and agent apps. Media generation happens through plugins, and its license adds commercial limits.",
  },

  // --- First wave of new competitors (drafted from the same pattern) ---
  {
    slug: "flora",
    name: "Flora",
    theme: "rose",
    category: "Creative canvas",
    related: ["figma-weave", "krea", "comfyui"],
    listFacts: "Browser, hosted · Closed source",
    isNew: true,
    seo: {
      title: "Flora Alternative: Open-Source AI Canvas on Your Own Keys | NodeTool",
      description: "Flora is a closed, credit-metered hosted canvas. NodeTool is an open-source canvas for image, video, audio, and text that you can self-host on your own keys.",
    },
    og: {
      image: "screen_canvas.png",
      accent: "rose",
      subtitle: "A creative AI canvas that's open source and runs on your own keys — not credit-metered.",
    },
    competitorTagline: "Hosted infinite canvas",
    rows: [
      { label: "Design / onboarding polish", competitor: "Purpose-built creative interface", nodetool: "A visual canvas built for depth" },
      { label: "Media types", competitor: "Image, video", nodetool: "Image, video, audio, text" },
      { label: "Models", competitor: "Hand-picked list", nodetool: "Every major provider" },
      { label: "Pricing model", competitor: "Credits", nodetool: "Your keys, provider prices" },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0" },
      { label: "Self-host / data ownership", competitor: false, nodetool: true },
      { label: "Desktop app + local models", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Flora is genuinely pleasant to use — the onboarding and the canvas feel designed, and for a quick hosted image or video it's fast to reach for. But it's closed and credit-metered: the model list is curated, each render burns credits, and your work lives on their platform. NodeTool trades some of that turnkey polish for control. Image, video, music, and text share one canvas, every provider is called at list price with your own keys, and local models run via Ollama, MLX, and llama.cpp. It's agent-first too — describe what you want and an agent wires the graph and runs it — and the whole thing is open source under AGPL-3.0, so you can self-host it and keep your files.",
    ctaHeading: "Create on a canvas you own.",
    ctaParagraph:
      "Download Studio and build across image, video, audio, and text — your keys, your files.",
    faq: [
      {
        question: "What is the difference between NodeTool and Flora?",
        answer:
          "Flora is a hosted, closed-source creative canvas for AI image and video, billed in credits. NodeTool is an open-source (AGPL-3.0) visual canvas, run on your own keys, that spans image, video, audio, and text, connects to every major provider at list price, and can be self-hosted or run as a desktop app with local models.",
      },
      {
        question: "Is NodeTool a free alternative to Flora?",
        answer:
          "NodeTool Studio is free to download and open source; you pay only the providers you call, at their list prices, using your own API keys. There are no credits or platform markup. You can also run local models for free on your own hardware.",
      },
      {
        question: "Can I self-host NodeTool instead of using a hosted canvas?",
        answer:
          "Yes. NodeTool is open source under AGPL-3.0 and self-hostable, and NodeTool Cloud is managed hosting of the same code. Your workflows and files stay yours either way.",
      },
    ],
    limitation: "Flora is a closed, credit-metered hosted canvas. You can't self-host it or bring your own keys.",
  },
  {
    slug: "krea",
    name: "Krea",
    theme: "cyan",
    category: "Creative canvas",
    related: ["leonardo-ai", "flora", "figma-weave"],
    listFacts: "Browser, hosted · Closed source",
    isNew: true,
    listAnswer:
      "For real-time generation on your own computer, the closest open-source Krea alternative is Krita AI Diffusion. NodeTool, also open source, runs multi-step image and video workflows with local or hosted models. Leonardo AI, Midjourney, Adobe Firefly, Flora, Figma Weave, and Magnific Spaces are hosted services sold on plans or credits.",
    otherTools: {
      checked: "December 6, 2026",
      tools: [
        {
          name: "Krita AI Diffusion",
          note: "A plugin for the Krita painting app. Live Painting interprets the canvas in real time, and it inpaints and outpaints with an optional text prompt.",
          facts: "Windows, macOS, Linux, on a local ComfyUI or in the cloud · Open source (GPL-3.0)",
          source: "https://github.com/Acly/krita-ai-diffusion",
        },
        {
          name: "Magnific Spaces (formerly Freepik Spaces)",
          note: "A node-based canvas that connects image and video models in workflows, with real-time collaboration.",
          facts: "Web app · Free plan with up to 3 Spaces, generation billed in credits",
          source: "https://www.magnific.com/ai/spaces",
        },
      ],
    },
    quickPicks: [
      { need: "Real-time drawing to image", tools: "Krita AI Diffusion (Live Painting), Leonardo AI (Realtime Canvas)" },
      { need: "Open source, on your own computer", tools: "NodeTool, Krita AI Diffusion" },
      { need: "Multi-step workflows on a canvas", tools: "NodeTool, Flora, Figma Weave, Magnific Spaces" },
      { need: "Hosted image and video generation", tools: "Leonardo AI, Midjourney, Adobe Firefly" },
    ],
    seo: {
      title: "8 Krea Alternatives: Open Source, Real-Time & Online",
      description: "Krea alternatives by need. Real-time and open source: Krita AI Diffusion. Workflows: NodeTool, Flora, Figma Weave. Hosted: Leonardo AI, Midjourney.",
    },
    og: {
      image: "screen_canvas.png",
      accent: "cyan",
      subtitle: "An open canvas that runs on your own keys, built for the whole process rather than one instant render.",
    },
    competitorTagline: "Hosted real-time studio",
    rows: [
      { label: "Real-time / instant generation", competitor: "Built-in, real-time", nodetool: "Batch & workflow, not real-time" },
      { label: "Media types", competitor: "Image, video", nodetool: "Image, video, audio, text" },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: "Enhance / upscale", nodetool: "Full editing on canvas" },
      { label: "Models", competitor: "Hand-picked list", nodetool: "Every major provider" },
      { label: "Pricing model", competitor: "Subscription + credits", nodetool: "Your keys, provider prices" },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0" },
      { label: "Self-host + local models", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Krea's real-time canvas is legitimately great: type or sketch and watch the image resolve instantly, then enhance and upscale — all hosted, nothing to install. If a fast, interactive single render is the job, Krea is hard to beat. NodeTool optimizes for the opposite end: composing multi-step pipelines that mix image, video, music, and text, editing on the same canvas with masks and layers, calling every provider with your own keys at list price, and running local models. It's agent-first, so an agent can author those pipelines from a description, run them, and repair what fails — and it's open source and self-hostable, so the whole pipeline is yours.",
    ctaHeading: "Own the whole pipeline.",
    ctaParagraph:
      "Download Studio and compose image, video, audio, and text on one open canvas.",
    faq: [
      {
        question: "What is the difference between NodeTool and Krea?",
        answer:
          "Krea is a hosted, closed-source studio built around real-time image generation and enhancement, sold on subscription and credits. NodeTool is an open-source (AGPL-3.0) visual canvas that runs on your own keys for multi-step pipelines across image, video, audio, and text, with editing tools built in, every major provider at list price, and self-hosting plus local models.",
      },
      {
        question: "Does NodeTool do real-time generation like Krea?",
        answer:
          "Not in the same instant, interactive way — Krea is purpose-built for real-time renders. NodeTool is built for composing and editing workflows: you wire up multi-step pipelines across different media and run them, rather than watching a single image resolve live.",
      },
      {
        question: "Is NodeTool cheaper than Krea?",
        answer:
          "NodeTool runs on your own keys — you pay each provider their list price with your own keys, with no subscription or credit markup, and Studio itself is free and open source. Whether that's cheaper depends on your usage, but there's no platform margin on top of the model cost.",
      },
      {
        question: "What is a free alternative to Krea?",
        answer:
          "Krita AI Diffusion is a free, open-source plugin for Krita. Its Live Painting mode interprets the canvas in real time, running on a local ComfyUI or in the cloud. NodeTool is free and open source too, and runs image and video workflows with local models or with hosted models on your own provider keys.",
      },
    ],
    limitation: "Krea is a closed, credit-based hosted studio built for real-time renders. It has no self-hosting, no option to bring your own keys, and covers image and video only.",
  },
  {
    slug: "lm-studio",
    name: "LM Studio",
    seo: {
      title: "6 LM Studio Alternatives: Open Source Local LLM Apps",
      description:
        "LM Studio alternatives, all open source: Ollama and llama.cpp to run models, Jan, GPT4All, and AnythingLLM for chat, NodeTool for media workflows.",
    },
    theme: "emerald",
    category: "Local language model runtime",
    isNew: true,
    listAnswer:
      "For running local language models, the closest LM Studio alternatives are Ollama and llama.cpp, and for chat in a desktop app they are Jan, GPT4All, and AnythingLLM. NodeTool runs local models through Ollama, MLX, and llama.cpp and builds media generation and agent workflows around them. All six are open source. LM Studio is free but proprietary.",
    otherTools: {
      checked: "December 6, 2026",
      tools: [
        {
          name: "Ollama",
          note: "A model runner for open models such as gpt-oss, Qwen, Gemma, and DeepSeek, with a local REST API.",
          facts: "macOS, Windows, Linux, Docker · Open source (MIT)",
          source: "https://github.com/ollama/ollama",
        },
        {
          name: "llama.cpp",
          note: "Language model inference in C/C++. Its server offers an OpenAI-compatible API and a built-in web UI.",
          facts: "Runs locally on CPU or GPU (CUDA, Metal, Vulkan, and others) · Open source (MIT)",
          source: "https://github.com/ggml-org/llama.cpp",
        },
        {
          name: "AnythingLLM",
          note: "An app for chatting with your documents and running agents. It has a built-in local model engine and also connects to Ollama or LM Studio.",
          facts: "macOS, Windows, Linux, Docker · Open source (MIT)",
          source: "https://github.com/Mintplex-Labs/anything-llm",
        },
        {
          name: "GPT4All",
          note: "Nomic's desktop app for running language models privately on laptops and desktops.",
          facts: "Windows, macOS, Linux (x86-64) · Open source (MIT)",
          source: "https://github.com/nomic-ai/gpt4all",
        },
      ],
    },
    quickPicks: [
      { need: "Run and serve models for other apps", tools: "Ollama, llama.cpp" },
      { need: "Chat with local models in a desktop app", tools: "Jan, GPT4All, AnythingLLM" },
      { need: "Chat with your documents", tools: "AnythingLLM, NodeTool" },
      { need: "Local models plus image, video, and music generation", tools: "NodeTool" },
    ],
    og: {
      image: "screen_llms.png",
      accent: "emerald",
      subtitle: "Run local models, then build the whole workflow around them.",
    },
    competitorTagline: "Desktop local-language model runtime",
    rows: [
      { label: "Local language model chat & model browser", competitor: "Purpose-built, polished", nodetool: "Supported via Ollama/MLX/llama.cpp" },
      { label: "OpenAI-compatible local server", competitor: true, nodetool: "Via provider integrations" },
      { label: "Native media generation (image, video, music)", competitor: false, nodetool: true },
      { label: "Agents and document search", competitor: "Document chat and MCP tools", nodetool: "Editable agent and retrieval workflows" },
      { label: "Cloud providers (your own keys)", competitor: false, nodetool: true },
      { label: "Source", competitor: "Proprietary (free)", nodetool: "AGPL-3.0 (open source)" },
      { label: "Visual canvas", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "LM Studio is a focused choice for downloading local models, chatting with documents, connecting MCP tools, and serving an OpenAI-compatible endpoint. NodeTool can use local models in a visual workflow alongside retrieval, image, video, and audio steps. Its agents can build and revise that workflow, and its editors keep the resulting media in an editable project.",
    ctaHeading: "From local chat to full workflow.",
    ctaParagraph:
      "Download Studio and put your local models on a canvas with generation, agents, and document search.",
    faq: [
      {
        question: "What is the difference between NodeTool and LM Studio?",
        answer:
          "LM Studio is a desktop app specialized in running local GGUF language models — model browser, chat UI, and an OpenAI-compatible local server. NodeTool is an open source visual canvas that also runs local models (via Ollama, MLX, and llama.cpp) and additionally generates image, video, and music and builds agents and document search workflows around them.",
      },
      {
        question: "Should I use LM Studio or NodeTool for local models?",
        answer:
          "If you mainly want to download a local language model and chat with it, or serve it over an OpenAI-compatible endpoint, LM Studio is the more specialized tool. If you want to build workflows around local (and cloud) models — retrieval, agents, media generation — NodeTool is the canvas for that.",
      },
      {
        question: "Is NodeTool open source?",
        answer:
          "Yes. NodeTool is open source under AGPL-3.0 and runs as a desktop app on macOS, Windows, and Linux. LM Studio is free but proprietary.",
      },
      {
        question: "What is the best open-source alternative to LM Studio?",
        answer:
          "For downloading and running models, Ollama has apps for macOS, Windows, and Linux and a local REST API, under the MIT license. llama.cpp, also MIT, has a server with an OpenAI-compatible API and a web UI. For a chat window, Jan, GPT4All, and AnythingLLM are open-source desktop apps. NodeTool, under AGPL-3.0, runs local models through Ollama, MLX, and llama.cpp inside agent, document search, and media workflows.",
      },
    ],
    limitation:
      "LM Studio supports document retrieval and MCP tools, but its desktop interface centers on local-model chat and serving. NodeTool centers on editable creative workflows and media production.",
  },
  {
    slug: "jan",
    name: "Jan",
    theme: "blue",
    category: "Local language model runtime",
    isNew: true,
    seo: {
      title: "Jan Alternative with Local Models and Media Generation | NodeTool",
      description: "Jan is a local chat app. NodeTool runs local models too and adds agents, document search, and image, video, and audio generation.",
    },
    og: {
      image: "screen_chat.png",
      accent: "blue",
      subtitle: "Open and local-first — plus generation, agents, and document search on one canvas.",
    },
    competitorTagline: "Open source local chat app",
    listFacts: "Local, offline-first · Open source",
    rows: [
      { label: "Local language model chat", competitor: "Purpose-built, offline-first", nodetool: "Supported, plus workflows" },
      { label: "Offline / privacy focus", competitor: "Offline-first by design", nodetool: "Local models supported" },
      { label: "Native media generation (image, video, music)", competitor: false, nodetool: true },
      { label: "Agents, document search, multi-step workflows", competitor: false, nodetool: true },
      { label: "Cloud providers (your own keys)", competitor: "Optional", nodetool: "Every major provider" },
      { label: "Open source", competitor: true, nodetool: true },
      { label: "Visual canvas", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Jan does one thing well and openly: private, offline-first chat with local models, with a UI that feels like a local ChatGPT. If that's what you want, Jan is a lovely, focused choice and fully open source. NodeTool aims wider: it runs the same local models via Ollama, MLX, and llama.cpp, but puts them on a visual canvas alongside native image, video, and music generation, agents, and document search — so a local model can drive a whole workflow, not just a chat window. It's agent-first too: describe the workflow and an agent builds it, runs it, and repairs what fails. Both are open source; the difference is scope.",
    ctaHeading: "Take local models past the chat window.",
    ctaParagraph:
      "Download Studio and build workflows around your local and cloud models.",
    faq: [
      {
        question: "What is the difference between NodeTool and Jan?",
        answer:
          "Jan is an open source, offline-first desktop app focused on chatting with local language models. NodeTool is an open source (AGPL-3.0) visual canvas that runs local models too, and additionally generates image, video, and music and builds agents and document search workflows around them.",
      },
      {
        question: "Are both NodeTool and Jan open source?",
        answer:
          "Yes. Jan is open source and offline-first; NodeTool is open source under AGPL-3.0 and runs as a desktop app on macOS, Windows, and Linux with local-model support plus your own keys cloud providers.",
      },
      {
        question: "Can NodeTool run fully offline like Jan?",
        answer:
          "NodeTool can run local models via Ollama, MLX, and llama.cpp for offline language model and media work. Cloud provider nodes need network access, but you choose which models are local and which are cloud.",
      },
    ],
    limitation: "Jan is a focused local chat app. It has no media generation and no multi-step agent or document search workflows.",
  },
  {
    slug: "lindy",
    related: ["n8n", "gumloop"],
    name: "Lindy",
    theme: "violet",
    category: "Agent automation",
    isNew: true,
    seo: {
      title: "Lindy Alternative for Open-Source AI Agents | NodeTool",
      description: "Lindy is a closed, hosted ops-automation platform. NodeTool is an open-source workspace for agents and image, video, and audio workflows on your own keys.",
    },
    og: {
      image: "screen_workflow.png",
      accent: "violet",
      subtitle: "When the agent's job is to create — image, video, music — not just plumb ops.",
    },
    competitorTagline: "Hosted business-ops agents",
    rows: [
      { label: "Focus", competitor: "Business-ops automation", nodetool: "AI generation + agents" },
      { label: "Business-app integrations", competitor: "Deep, prebuilt", nodetool: "AI-focused set" },
      { label: "Native media generation (image, video, music)", competitor: false, nodetool: true },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: false, nodetool: true },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0 (open source)" },
      { label: "Pricing model", competitor: "Tasks/credits + seats", nodetool: "Your keys, provider prices" },
      { label: "Desktop app + local models", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Lindy is strong where its integrations are strong: wiring an assistant into your inbox, calendar, and CRM to handle repetitive operations, all hosted and built without code. If the job is ops automation across business apps, that prebuilt depth is a real advantage. NodeTool is built for a different job — producing things with AI. Image, video, and music models sit on the same canvas as agents and document search, with editing tools built in, and the workspace is agent-first: describe the pipeline and an agent authors it, runs it, and repairs what fails. Every call is made with your own keys at provider prices, and the whole workspace is open source under AGPL-3.0 with local-model support and a desktop app.",
    ctaHeading: "Put creation on the canvas.",
    ctaParagraph:
      "Download Studio and build agents that generate image, video, and music.",
    faq: [
      {
        question: "What is the difference between NodeTool and Lindy?",
        answer:
          "Lindy is a hosted, closed-source platform for AI assistants that automate business operations like email, scheduling, and CRM. NodeTool is an open-source (AGPL-3.0) visual canvas, run on your own keys, focused on AI generation — image, video, and music — plus agents and document search, with a desktop app and local-model support.",
      },
      {
        question: "When should I pick Lindy instead of NodeTool?",
        answer:
          "When the job is automating business operations with deep prebuilt integrations into your inbox, calendar, and CRM. That's what Lindy is built for. NodeTool is the better fit when the workflow's output is AI-generated media or creative agent work.",
      },
      {
        question: "Is NodeTool open source, and does it run on your own keys?",
        answer:
          "Yes. NodeTool is open source under AGPL-3.0 and your own keys — you connect your own provider keys and pay list prices, with no per-task credits or platform markup, and you can run local models on your own hardware.",
      },
    ],
    limitation: "Lindy is a closed, hosted ops-automation platform. It has no native media generation and bills in tasks and seats.",
  },
  {
    slug: "gumloop",
    related: ["lindy", "dify"],
    name: "Gumloop",
    theme: "amber",
    category: "Workflow automation",
    isNew: true,
    seo: {
      title: "Gumloop Alternative for Open-Source AI Workflows | NodeTool",
      description: "Gumloop is a closed, hosted automation platform billed in credits. NodeTool is open source, runs on your own keys, and generates media natively.",
    },
    og: {
      image: "screen_workflow.png",
      accent: "amber",
      subtitle: "When the workflow's output is generated media — not a business process.",
    },
    competitorTagline: "Hosted automation, no code required",
    rows: [
      { label: "Focus", competitor: "Business-process automation", nodetool: "AI generation + agents" },
      { label: "Prebuilt integrations", competitor: "Broad SaaS library", nodetool: "AI-focused set" },
      { label: "Native media generation (image, video, music)", competitor: false, nodetool: true },
      { label: "Editing tools (masks, inpaint, relight, layers)", competitor: false, nodetool: true },
      { label: "Source", competitor: "Closed", nodetool: "AGPL-3.0 (open source)" },
      { label: "Pricing model", competitor: "Credits + seats", nodetool: "Your keys, provider prices" },
      { label: "Desktop app + local models", competitor: false, nodetool: true },
    ],
    explainerParagraph:
      "Gumloop is good at what it's built for: automating business processes without writing code, with prebuilt nodes and broad SaaS integrations that get an ops workflow running fast and hosted. If that's the job, its integration library is a real edge. NodeTool is built to produce, not just process — image, video, and music models on the same canvas as agents and document search, editing tools built in, and an agent-first workspace where an agent authors the workflow, runs it, and repairs what fails. Every call is made with your own keys at provider prices, and the whole workspace is open source under AGPL-3.0 with local models and a desktop app.",
    ctaHeading: "Automate the creation itself.",
    ctaParagraph:
      "Download Studio and build workflows that generate image, video, and music.",
    faq: [
      {
        question: "What is the difference between NodeTool and Gumloop?",
        answer:
          "Gumloop is a hosted, closed-source platform for business-process automation with prebuilt nodes and SaaS integrations. NodeTool is an open-source (AGPL-3.0) visual canvas, run on your own keys, focused on AI generation — image, video, and music — plus agents and document search, with a desktop app and local-model support.",
      },
      {
        question: "When should I pick Gumloop instead of NodeTool?",
        answer:
          "When the job is automating a business process across SaaS tools with ready-made integrations that need no code. That's Gumloop's strength. NodeTool is the better fit when the workflow's output is AI-generated media or creative agent work you want to own and self-host.",
      },
      {
        question: "Is NodeTool open source and self-hostable?",
        answer:
          "Yes. NodeTool is open source under AGPL-3.0, self-hostable, and your own keys — you pay providers directly at list prices with no credits or platform markup, and you can run local models on your own hardware.",
      },
    ],
    limitation: "Gumloop is a closed, hosted process-automation platform. It has no native media generation and bills in credits and seats.",
  },
];

/** Look up a competitor by slug. */
export function getCompetitor(slug: string): Competitor | undefined {
  return competitors.find((c) => c.slug === slug);
}

/**
 * The two-sentence answer that opens a `/vs` or `/alternatives` page, directly
 * under the H1: what the other tool is, then what NodeTool is. Built from the
 * record's own fields so it never states more than the page already claims,
 * and short enough to be quoted whole.
 */
export function shortAnswer(c: Competitor): string {
  if (c.answer) return c.answer;
  const article = /^[aeiou]/i.test(c.competitorTagline) ? "an" : "a";
  const tagline =
    c.competitorTagline.charAt(0).toLowerCase() + c.competitorTagline.slice(1);
  return `${c.name} is ${article} ${tagline}. NodeTool is an open-source creative workspace for image, video, audio, and text workflows, with agents, desktop or self-hosted deployment, and your own provider accounts.`;
}

/**
 * Sibling comparison links for the in-content ComparisonMesh — every competitor
 * except the current one. Same
 * category first, so the most relevant comparisons lead.
 */
export function siblings(slug: string): Competitor[] {
  const current = getCompetitor(slug);
  const others = competitors.filter((c) => c.slug !== slug);
  if (!current) return others;
  return [...others].sort((a, b) => {
    const aSame = a.category === current.category ? 0 : 1;
    const bSame = b.category === current.category ? 0 : 1;
    return aSame - bSame;
  });
}

/** Where NodeTool runs and its licence, for the first card of every list. */
export const NODETOOL_LIST_FACTS =
  "macOS, Windows, Linux, or self-hosted · Open source (AGPL-3.0)";

export type AlternativeTool = {
  name: string;
  /** A comparison page on this site, or the project's own page when `external`. */
  href: string | null;
  note: string;
  isNodetool: boolean;
  /** Where the tool runs and its licence. */
  facts?: string;
  /** `href` leaves the site. */
  external?: boolean;
};

/**
 * The tool list for an `/alternatives/<slug>` page: NodeTool first (the
 * recommended alternative), then `related` entries and same-category rivals,
 * capped at five, then the record's `otherTools`, which have no comparison
 * page. Unrelated competitors never fill the list.
 */
export function alternativesFor(slug: string): AlternativeTool[] {
  const current = getCompetitor(slug);
  const nodetool: AlternativeTool = {
    name: "NodeTool",
    href: null,
    note: current
      ? `An open-source canvas for image, video, audio, and text that runs on your own keys — the ${current.category.toLowerCase()} alternative you can host yourself.`
      : "An open-source canvas for image, video, audio, and text that runs on your own keys.",
    isNodetool: true,
    facts: NODETOOL_LIST_FACTS,
  };
  // Hand-picked `related` tools lead, in the order given, so a large category
  // (the creative canvases include image generators) cannot push the closest
  // rivals off the list. Same-category tools fill the remaining places.
  const related = current?.related ?? [];
  const relatedRivals = related
    .map((relatedSlug) => getCompetitor(relatedSlug))
    .filter((c): c is Competitor => c !== undefined && c.slug !== slug);
  const sameCategory = siblings(slug).filter(
    (c) => c.category === current?.category && !related.includes(c.slug)
  );
  const rivals = [...relatedRivals, ...sameCategory]
    .slice(0, 5)
    .map(
      (c): AlternativeTool => ({
        name: c.name,
        href: `/alternatives/${c.slug}`,
        note: c.competitorTagline,
        isNodetool: false,
        ...(c.listFacts ? { facts: c.listFacts } : {}),
      })
    );
  const others = (current?.otherTools?.tools ?? []).map(
    (tool): AlternativeTool => ({
      name: tool.name,
      href: tool.source,
      note: tool.note,
      isNodetool: false,
      facts: tool.facts,
      external: true,
    })
  );
  return [nodetool, ...rivals, ...others];
}


/**
 * `/alternatives/*` page entries for the registry, sitemap, and smoke suite.
 *
 * One record, one page. The `/vs/<slug>` twin this engine used to emit is gone
 * (2026-08-10): both routes generated from this same array, so they competed for
 * one query set, and `/alternatives` won 11 of the 12 head-to-head pairs — 4,817
 * impressions to 1,117 (SEO_STRATEGY.md § 0.10, finding 3). `/vs/<slug>` now
 * 301s here from `next.config.mjs`, and the head-to-head copy it owned (the
 * at-a-glance cards and the explainer) is rendered on this page instead, so the
 * "NodeTool vs X" queries keep their on-page support. The `vs*` fields below are
 * still the source of that copy — they name the section, not a route.
 */
export const alternativesEntries: PageEntry[] = competitors.map((c) => ({
  route: `/alternatives/${c.slug}`,
  title: c.seo?.title ?? `${c.name} Alternative for ${c.category} | NodeTool`,
  description:
    c.seo?.description ??
    `${c.limitation} Compare NodeTool with other ${c.category.toLowerCase()} alternatives: open source, run with your own keys, one canvas for image, video, audio, and text.`,
  priority: c.isNew ? 0.6 : 0.7,
  changeFrequency: "monthly",
  indexable: true,
}));

/** The comparison engine's contribution to the registry. */
export const competitorEntries: PageEntry[] = alternativesEntries;

/**
 * Footer "Compare" column, derived from the data module. The established
 * competitors (not first-wave additions) keep the footer tidy.
 */
export const footerCompareLinks: { name: string; href: string }[] = competitors
  .filter((c) => !c.isNew)
  .map((c) => ({
    name: `vs ${c.footerName ?? c.name}`,
    href: `/alternatives/${c.slug}`,
  }));
