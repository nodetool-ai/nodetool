import { createTimelineStore as createStore } from "@nodetool-ai/timeline-editor/store";
import { getWebEditorHost } from "../webEditorHost";
import { createWebTimelineServices } from "./webTimelineServices";

export * from "@nodetool-ai/timeline-editor/store";
export { useTimelineStore, useTimelineStoreApi, getTimelineTemporal } from "./TimelineInstance";

/** Standalone browser documents still receive the same save and media services. */
export function createTimelineStore(
  initial?: Parameters<typeof createStore>[0],
  options?: Parameters<typeof createStore>[1]
): ReturnType<typeof createStore> {
  return createStore(initial, { ...createWebTimelineServices(getWebEditorHost()), ...options });
}
