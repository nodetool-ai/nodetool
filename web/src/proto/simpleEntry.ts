import type { LeftPanelView } from "../stores/PanelStore";

/**
 * Prototype flag for the simple entry surface (Flow-style Home, four nouns,
 * Use/Edit). Off unless `localStorage["proto-simple"] === "1"`.
 */
export const PROTO = (() => {
  try {
    return localStorage.getItem("proto-simple") === "1";
  } catch {
    return false;
  }
})();

/** Rail and panel names the prototype gives, as `simple_entry.rail.*` keys. */
export const PROTO_VIEW_LABEL_KEYS: Partial<Record<LeftPanelView, string>> = {
  library: "media",
  storyboards: "scenes",
  examples: "tools",
  files: "files"
};
