// App "pages" that open as workspace tabs (type: "page") instead of their own
// route. The title is looked up here so the tab bar and the More panel stay in
// sync.
export type PageTabKey =
  | "assets"
  | "documents"
  | "tutorials"
  | "apps"
  | "workflows"
  | "examples"
  | "costs"
  | "models"
  | "packages"
  | "collections"
  | "entities"
  | "lipsync"
  | "effects"
  | "memory"
  | "settings"
  | "admin"
  | "scenes";

export const PAGE_TAB_TITLES = {
  assets: "Library",
  documents: "Documents",
  tutorials: "Tutorials",
  apps: "Apps",
  workflows: "Workflows",
  examples: "Examples",
  costs: "Costs",
  models: "Model manager",
  packages: "Package manager",
  collections: "Collections",
  entities: "References",
  lipsync: "Lipsync",
  effects: "Effects",
  memory: "Memory",
  settings: "Settings",
  admin: "Admin",
  scenes: "Scenes"
} satisfies Record<PageTabKey, string>;

export const isPageTabKey = (value: string): value is PageTabKey =>
  Object.prototype.hasOwnProperty.call(PAGE_TAB_TITLES, value);
