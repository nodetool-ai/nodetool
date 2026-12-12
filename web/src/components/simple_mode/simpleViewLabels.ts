import type { LeftPanelView } from "../../stores/PanelStore";

/** Rail and panel names that simple mode gives, as `simple_entry.rail.*` keys. */
export const SIMPLE_VIEW_LABEL_KEYS: Partial<Record<LeftPanelView, string>> = {
  library: "media",
  storyboards: "scenes",
  examples: "tools",
  files: "files"
};
