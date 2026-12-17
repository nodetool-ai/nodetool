/**
 * One lazy loader per capability namespace, read by `registry.ts`. Each
 * implementation imports its heavy dependencies inside itself, and esbuild
 * still inlines the dynamic imports into the packaged `server.mjs`.
 */
import type { CapabilityModule, CapabilitySpec } from "./types.js";
import { CAPABILITY_SPECS } from "./metadata.js";

type Loader = () => Promise<CapabilityModule>;

/** Lazy implementations refer to the independent eager metadata table. */
export interface CapabilityModuleEntry {
  readonly loader: Loader;
  readonly specs: readonly CapabilitySpec[];
}

export const CAPABILITY_MODULES: Readonly<Record<string, CapabilityModuleEntry>> = {
  presets: { loader: () => import("./presets.js").then((m) => m.module), specs: CAPABILITY_SPECS["presets"] },
  workflows: {
    loader: () => import("./workflows.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["workflows"]
  },
  models: {
    loader: () => import("./models.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["models"]
  },
  media: {
    loader: () => import("./media.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["media"]
  },
  collections: {
    loader: () => import("./collections.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["collections"]
  },
  workers: {
    loader: () => import("./workers.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["workers"]
  },
  costs: {
    loader: () => import("./costs.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["costs"]
  },
  search: {
    loader: () => import("./search.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["search"]
  },
  nodes: {
    loader: () => import("./nodes.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["nodes"]
  },
  jobs: {
    loader: () => import("./jobs.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["jobs"]
  },
  errors: {
    loader: () => import("./errors.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["errors"]
  },
  runs: {
    loader: () => import("./runs.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["runs"]
  },
  generations: {
    loader: () => import("./generations.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["generations"]
  },
  assets: {
    loader: () => import("./assets.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["assets"]
  },
  browser: {
    loader: () => import("./browser.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["browser"]
  },
  apps: {
    loader: () => import("./apps.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["apps"]
  },
  documents: {
    loader: () => import("./documents.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["documents"]
  },
  memory: {
    loader: () => import("./memory.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["memory"]
  },
  shared: {
    loader: () => import("./shared.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["shared"]
  },
  web: {
    loader: () => import("./web.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["web"]
  },
  "video-production": {
    loader: () => import("./video-production.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["video-production"]
  },
  files: {
    loader: () => import("./files.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["files"]
  },
  agents: {
    loader: () => import("./agents.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["agents"]
  },
  google: {
    loader: () => import("./google.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["google"]
  },
  threads: {
    loader: () => import("./threads.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["threads"]
  },
  projects: {
    loader: () => import("./projects.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["projects"]
  },
  trash: {
    loader: () => import("./trash.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["trash"]
  },
  "text-documents": {
    loader: () => import("./text-documents.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["text-documents"]
  },
  "example-timelines": {
    loader: () => import("./example-timelines.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["example-timelines"]
  },
  timelines: {
    loader: () => import("./timelines.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["timelines"]
  },
  fonts: {
    loader: () => import("./fonts.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["fonts"]
  },
  "hf-downloads": {
    loader: () => import("./hf-downloads.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["hf-downloads"]
  },
  sketches: {
    loader: () => import("./sketches.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["sketches"]
  },
  model3d: {
    loader: () => import("./model3d.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["model3d"]
  },
  "native-cpp-game": {
    loader: () => import("./native-cpp-game.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["native-cpp-game"]
  },
  game: {
    loader: () => import("./game.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["game"]
  },
  scripts: {
    loader: () => import("./scripts.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["scripts"]
  },
  storyboards: {
    loader: () => import("./storyboards.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["storyboards"]
  },
  entities: {
    loader: () => import("./entities.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["entities"]
  },
  compositions: {
    loader: () => import("./compositions.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["compositions"]
  },
  code: {
    loader: () => import("./code.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["code"]
  },
  flow: {
    loader: () => import("./flow.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["flow"]
  },
  "js-scripts": {
    loader: () => import("./js-scripts.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["js-scripts"]
  },
  packs: {
    loader: () => import("./packs.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["packs"]
  },
  ui: {
    loader: () => import("./ui.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["ui"]
  },
  apify: {
    loader: () => import("./apify.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["apify"]
  },
  serpapi: {
    loader: () => import("./serpapi.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["serpapi"]
  },
  settings: {
    loader: () => import("./settings.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["settings"]
  },
  skills: {
    loader: () => import("./skills.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["skills"]
  },
  analysis: {
    loader: () => import("./analysis.js").then((m) => m.module),
    specs: CAPABILITY_SPECS["analysis"]
  }
} satisfies Readonly<Record<keyof typeof CAPABILITY_SPECS, CapabilityModuleEntry>>;
