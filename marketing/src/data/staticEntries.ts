import type { PageEntry } from "./types";

/**
 * Hand-authored routes that don't come from a generated page engine — the
 * homepage, product/segment landings, the current comparison and use-case
 * pages, and the legal pages. Ordered by importance so the priority hints stay
 * obvious. This is just another data module: adding an entry here flows into the
 * sitemap and the smoke suite with no other edits.
 *
 * priority / changeFrequency reproduce the previous hand-ordered sitemap exactly
 * (this list is the source of that sitemap now). title / description are
 * placeholders for these routes — each static page owns its own <title> via its
 * own metadata; the sitemap only reads route / priority / changeFrequency.
 */
export const staticEntries: PageEntry[] = [
  { route: "/", title: "NodeTool", description: "The agent-first creative workspace.", priority: 1.0, changeFrequency: "weekly", indexable: true },
  { route: "/download", title: "Download NodeTool", description: "Installers for macOS, Windows and Linux, with what the app needs and how to open it.", priority: 0.9, changeFrequency: "weekly", indexable: true },
  { route: "/studio", title: "NodeTool Studio", description: "Open-source agent-first creative workspace for your desktop. Agents build and revise; you inspect and edit.", priority: 0.9, changeFrequency: "weekly", indexable: true },
  { route: "/cloud", title: "NodeTool Cloud", description: "Run NodeTool workflows in the cloud.", priority: 0.9, changeFrequency: "weekly", indexable: true },
  { route: "/pricing", title: "Pricing", description: "Free Studio, your own keys, pay providers directly.", priority: 0.8, changeFrequency: "weekly", indexable: true },
  // The entity page for the "node based ai" / "ai node editor" cluster — the
  // largest non-branded query set the site has (SEO_STRATEGY.md § 0.10,
  // finding 2). Priority sits with the segment landings, above the comparison
  // pages it feeds.
  { route: "/node-based-ai", title: "Node-based AI", description: "Build AI workflows with nodes, not prompts.", priority: 0.9, changeFrequency: "monthly", indexable: true },
  // The landing page for "node based workflow" searches: why the graph can be
  // trusted with paid runs, with the rendered workflow reel as its hero.
  { route: "/node-based-workflows", title: "Node-based workflows", description: "Node-based workflows you can check, run, and rerun.", priority: 0.9, changeFrequency: "monthly", indexable: true },
  // Both in-browser editor demos on one page, linked from the header.
  { route: "/demo", title: "Live demo", description: "NodeTool's timeline editor and node editor, running in the browser.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/agents", title: "Open-source creative harness", description: "The tools, editors, and limits your AI agent works inside.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/developers", title: "For Developers", description: "Give your coding agent images, video, speech, and workflows over MCP.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/libraries/browser", title: "@nodetool-ai/browser", description: "Drive one Chrome page over CDP, headless or in your own signed-in tab.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  { route: "/libraries/sandbox-compiler", title: "@nodetool-ai/sandbox-compiler", description: "Check whether an npm package runs in a QuickJS sandbox before you load it.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  { route: "/marketing", title: "For Marketing", description: "Produce campaign assets with AI workflows.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/gamedev", title: "Open-source AI game engine", description: "A 2D and 3D game engine an AI agent builds and playtests in, with a Game Editor for you and web export.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  // English page for India, the second country by search clicks: Sarvam voices
  // and transcription in Indian languages, captions, dubs and vertical cuts.
  { route: "/indian-languages", title: "AI voiceover in Indian languages", description: "Voice, transcribe and caption videos in Hindi, Tamil and other Indian languages with Sarvam.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/ai-image-editor", title: "Open-source AI image editor", description: "A layered image editor where one layer is regenerated without touching the rest.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/3d-blockout", title: "3D blockout for AI video", description: "Stage a shot as a grey 3D set and send it to a video model as the camera reference.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/ai-video-editor", title: "Open-source AI video editor", description: "An agent plans, renders, and cuts a multi-track timeline you keep editing.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/ja", title: "NodeTool（日本語）", description: "Japanese overview of NodeTool: films, the agent, the live timeline, local projects, and the Japanese app interface.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/zh", title: "NodeTool（简体中文）", description: "Simplified Chinese overview of NodeTool: films, the agent, the live timeline, local projects, and the Simplified Chinese app interface.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/hi", title: "NodeTool (हिन्दी)", description: "Hindi overview of NodeTool: films, the agent, the live timeline, local projects, and the Hindi app interface.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/es", title: "NodeTool (Español)", description: "Spanish overview of NodeTool: films, the agent, the live timeline, local projects, and the Spanish app interface.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/pt", title: "NodeTool (Português)", description: "Portuguese overview of NodeTool: films, the agent, the live timeline, local projects, and the Portuguese app interface.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/ko", title: "NodeTool (한국어)", description: "Korean overview of NodeTool: films, the agent, the live timeline, local projects, and the Korean app interface.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/mcp", title: "Creative MCP server", description: "Image, video, and speech generation plus editable storyboards, timelines, and games for Claude Code, Codex, and Cursor.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/alternatives", title: "Compare NodeTool", description: "Every NodeTool comparison page, grouped by product category.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  { route: "/gamedev/ai-game-engines", title: "AI game engines compared", description: "NodeTool, Unity, Godot, Roblox Studio, Summer Engine, and Rosebud for agent-built games.", priority: 0.7, changeFrequency: "monthly", indexable: true },
  // /alternatives/* comes from the competitorEntries engine module.
  { route: "/templates", title: "AI Workflow Templates", description: "Browse ready-to-run NodeTool workflow templates by category.", priority: 0.8, changeFrequency: "weekly", indexable: true },
  { route: "/recipes", title: "AI Workflow Recipes", description: "Multi-step NodeTool recipes: the workflows to run, in order, shipped inside Studio.", priority: 0.8, changeFrequency: "monthly", indexable: true },
  { route: "/use-cases/product-video", title: "Product Video", description: "Make product videos with AI workflows.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  { route: "/apps/catalog-motion", title: "Catalog Motion", description: "Turn a product catalog CSV into one product video per row.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  { route: "/use-cases/movie-poster", title: "Movie Poster", description: "Generate movie posters with AI workflows.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  { route: "/use-cases/movie-trailer", title: "Movie Trailer", description: "Storyboard a trailer, then cut it on the timeline.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  { route: "/use-cases/documentary-teaser", title: "Documentary Teaser", description: "Board a documentary teaser shot by shot, then cut it on the timeline.", priority: 0.6, changeFrequency: "monthly", indexable: true },
  // A joke DAW (Windows 98 look, hardstyle Turkish March), full screen.
  { route: "/disableton", title: "Disableton Live 98", description: "A joke music studio in your browser that makes your mix worse on request.", priority: 0.3, changeFrequency: "yearly", indexable: true },
  { route: "/imprint", title: "Imprint", description: "Legal imprint.", priority: 0.3, changeFrequency: "yearly", indexable: true },
  { route: "/privacy", title: "Privacy Policy", description: "Privacy policy.", priority: 0.3, changeFrequency: "yearly", indexable: true },
  { route: "/terms", title: "Terms of Service", description: "Terms of service.", priority: 0.3, changeFrequency: "yearly", indexable: true },
];
