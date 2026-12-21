/**
 * Live persistence helpers for editing linked NodeTool assets and documents
 * directly from the creative canvas. Each mutation writes to the real backing
 * resource and invalidates its query cache so open tabs and canvas cards stay
 * in sync.
 */

import type { LinkedItem } from "./types";
import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";

export const isInlineEditableLinked = (item: LinkedItem): boolean =>
  item.kind === "document" ||
  item.kind === "script" ||
  (item.kind === "asset" && Boolean(item.contentType?.startsWith("text/")));

export const isVisualLinked = (item: LinkedItem): boolean =>
  item.kind === "shot" ||
  item.kind === "sketch" ||
  (item.kind === "asset" && Boolean(item.contentType?.startsWith("image/")));

/** Save updated text/markdown content back to the linked asset. */
export const saveLinkedDocumentText = async (
  assetId: string,
  text: string
): Promise<void> => {
  await trpcClient.assets.update.mutate({ id: assetId, data: text });
  void queryClient.invalidateQueries({ queryKey: [["assets"]] });
};

/** Save updated lines back to a linked script document. */
export const saveLinkedScriptDocument = async (
  scriptId: string,
  document: Record<string, unknown>
): Promise<void> => {
  await trpcClient.scripts.update.mutate({ id: scriptId, document });
  void queryClient.invalidateQueries({ queryKey: [["scripts"]] });
};

/** Rename the backing NodeTool asset or document from the canvas card. */
export const renameLinkedResource = async (
  item: LinkedItem,
  nextName: string
): Promise<void> => {
  const name = nextName.trim();
  if (!name) {
    return;
  }
  const setTabTitle = useWorkspaceTabsStore.getState().setTitle;
  switch (item.kind) {
    case "asset":
    case "document":
      await trpcClient.assets.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["assets"]] });
      setTabTitle(item.refId, item.kind === "document" ? "text" : "image", name);
      return;
    case "sketch":
      await trpcClient.sketch.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["sketch"]] });
      setTabTitle(item.refId, "sketch", name);
      return;
    case "storyboard":
      await trpcClient.storyboards.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["storyboards"]] });
      setTabTitle(item.refId, "storyboard", name);
      return;
    case "timeline":
      await trpcClient.timeline.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["timeline"]] });
      setTabTitle(item.refId, "timeline", name);
      return;
    case "script":
      await trpcClient.scripts.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["scripts"]] });
      setTabTitle(item.refId, "script", name);
      return;
    case "workflow":
      await trpcClient.workflows.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["workflows"]] });
      setTabTitle(item.refId, "workflow", name);
      return;
    case "shot":
    case "entity":
      return;
  }
};
