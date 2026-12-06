import { createResizablePanelStore } from "./createResizablePanelStore";
import { isObjectLike } from "../utils/typePredicates";

/**
 * The bottom panel has two views:
 *  - "activity": every workflow run and media generation in one list, with
 *    the selected run's logs and trace beside it. It replaced the Logs,
 *    Queue, Generations and Trace tabs, which 15 of 15 newcomers in UX study
 *    26 could not explain (study-26-I1).
 *  - "versions": a workflow's version history, opened from the workflow's
 *    "More" menu.
 *
 * Workers moved to Settings > Integrations ("Rented GPUs").
 */
export type BottomPanelView = "activity" | "versions";

/** Views stored by earlier versions; each now opens Activity. */
const RETIRED_VIEWS = new Set([
  "logs",
  "queue",
  "generations",
  "workers",
  "trace",
  "workspace"
]);

export const BOTTOM_PANEL_VIEWS: readonly BottomPanelView[] = [
  "activity",
  "versions"
];

const isBottomPanelView = (value: unknown): value is BottomPanelView =>
  typeof value === "string" &&
  (BOTTOM_PANEL_VIEWS as readonly string[]).includes(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  isObjectLike(value) && !Array.isArray(value);

export const useBottomPanelStore = createResizablePanelStore<BottomPanelView>({
  name: "bottom-panel-storage",
  version: 4,
  sizes: { drag: 40, min: 200, max: 700, initial: 320 },
  defaultView: "activity",
  isView: isBottomPanelView,
  persistVisibility: true,
  // v3 removed the "workspace" view, v4 merged Logs, Queue, Generations,
  // Workers and Trace into Activity. A stored retired view opens Activity.
  migrate: (persistedState) => {
    if (!isRecord(persistedState)) {
      return persistedState;
    }
    const panel = persistedState.panel;
    if (
      !isRecord(panel) ||
      typeof panel.activeView !== "string" ||
      !RETIRED_VIEWS.has(panel.activeView)
    ) {
      return persistedState;
    }
    return {
      ...persistedState,
      panel: { ...panel, activeView: "activity" }
    };
  }
});
