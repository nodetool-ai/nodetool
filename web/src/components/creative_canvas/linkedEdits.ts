/**
 * Live persistence helpers for editing linked NodeTool assets and documents
 * directly from the creative canvas. Each mutation writes to the real backing
 * resource and invalidates its query cache so open tabs and canvas cards stay
 * in sync.
 */

import type {
  ScriptDocumentSchema,
  ScriptLine,
  ScriptSection
} from "@nodetool-ai/protocol/api-schemas/scripts.js";

import type { LinkedItem } from "./types";
import { renameOpenCanvas } from "./canvasRenameRegistry";
import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import { getActiveSketchInstance } from "../../editor_host/sketch/stores/SketchInstance";
import { renameSketchDocument } from "../../editor_host/sketch/stores/SketchSessionStore";
import {
  useWorkspaceTabsStore,
  type WorkspaceTabType
} from "../../stores/WorkspaceTabsStore";
import { assetTabType } from "../workspace/assetTabType";
import { renameTitledDocument } from "../workspace/renameTitledDocument";

export type SavedScriptResponse = Awaited<
  ReturnType<typeof trpcClient.scripts.update.mutate>
>;

export interface DraftScriptLine {
  id: string;
  speakerId?: string | null;
  text: string;
}

export interface DraftScriptSection {
  id: string;
  title?: string;
  lines: DraftScriptLine[];
}

const ASSET_TAB_TYPES: ReadonlySet<WorkspaceTabType> = new Set([
  "image",
  "svg",
  "audio",
  "model3d",
  "text",
  "document",
  "canvas"
]);

export const isInlineEditableLinked = (item: LinkedItem): boolean =>
  item.kind === "document" ||
  item.kind === "script" ||
  (item.kind === "asset" && Boolean(item.contentType?.startsWith("text/")));

export const isVisualLinked = (item: LinkedItem): boolean =>
  item.kind === "shot" ||
  item.kind === "sketch" ||
  (item.kind === "asset" && Boolean(item.contentType?.startsWith("image/")));

/** Save updated text/markdown content back to the linked asset with optimistic concurrency. */
export const saveLinkedDocumentText = async (
  assetId: string,
  text: string,
  expectedUpdatedAt?: string
): Promise<string | undefined> => {
  const payload: Parameters<typeof trpcClient.assets.update.mutate>[0] = {
    id: assetId,
    data: text
  };
  if (expectedUpdatedAt) {
    payload.expected_updated_at = expectedUpdatedAt;
  }
  const updated = await trpcClient.assets.update.mutate(payload);
  void queryClient.invalidateQueries({ queryKey: [["assets"]] });
  return updated?.updated_at ?? undefined;
};

/**
 * Rebuild a strict `ScriptDocumentSchema` from inline-edited sections and lines.
 * Matches every row strictly by `line.id` (never array index) so inserting,
 * deleting, or reordering rows never shifts voice takes onto the wrong line.
 */
export const buildUpdatedScriptDocument = (
  original: ScriptDocumentSchema,
  draftSections: readonly DraftScriptSection[]
): ScriptDocumentSchema => {
  const originalLinesById = new Map<string, ScriptLine>();
  const originalSectionsById = new Map<string, ScriptSection>();
  for (const section of original.sections ?? []) {
    originalSectionsById.set(section.id, section);
    for (const line of section.lines ?? []) {
      originalLinesById.set(line.id, line);
    }
  }

  const nextSections: ScriptSection[] = draftSections.map((draftSection) => {
    const existingSection = originalSectionsById.get(draftSection.id);
    const nextLines: ScriptLine[] = draftSection.lines.map((draftLine) => {
      const existingLine = originalLinesById.get(draftLine.id);
      if (existingLine) {
        const updatedLine: ScriptLine = {
          ...existingLine,
          text: draftLine.text
        };
        if (draftLine.speakerId !== undefined) {
          updatedLine.speakerId = draftLine.speakerId;
        }
        return updatedLine;
      }
      return {
        id: draftLine.id,
        speakerId: draftLine.speakerId ?? null,
        text: draftLine.text,
        takes: []
      };
    });

    const sectionTitle =
      draftSection.title !== undefined
        ? draftSection.title
        : existingSection?.title;
    const section: ScriptSection = {
      id: draftSection.id,
      lines: nextLines
    };
    if (sectionTitle !== undefined) {
      section.title = sectionTitle;
    }
    return section;
  });

  const nextDoc: ScriptDocumentSchema = {
    cast: original.cast ?? [],
    sections: nextSections
  };
  if (original.setup !== undefined) {
    nextDoc.setup = original.setup;
  }
  if (original.templateId !== undefined) {
    nextDoc.templateId = original.templateId;
  }
  if (original.creative_context !== undefined) {
    nextDoc.creative_context = original.creative_context;
  }
  return nextDoc;
};

/** Save an updated script document back to the server with optimistic concurrency. */
export const saveLinkedScriptDocument = async (
  scriptId: string,
  document: ScriptDocumentSchema,
  baseUpdatedAt?: string
): Promise<SavedScriptResponse | undefined> => {
  const payload: Parameters<typeof trpcClient.scripts.update.mutate>[0] = {
    id: scriptId,
    document
  };
  if (baseUpdatedAt) {
    payload.baseUpdatedAt = baseUpdatedAt;
  }
  const updated = await trpcClient.scripts.update.mutate(payload);
  void queryClient.invalidateQueries({ queryKey: [["scripts"]] });
  return updated;
};

const syncAssetTabTitles = (
  item: LinkedItem,
  name: string,
  updated?: {
    content_type?: string | null;
    name?: string | null;
    timeline_id?: string | null;
  }
): void => {
  const tabState = useWorkspaceTabsStore.getState();
  const setTabTitle = tabState.setTitle;
  const contentType = updated?.content_type ?? item.contentType ?? "";
  const resolvedTabType =
    item.kind === "document"
      ? "text"
      : assetTabType({
          content_type: contentType,
          name: updated?.name ?? item.title ?? name
        });

  if (resolvedTabType) {
    setTabTitle(item.refId, resolvedTabType, name);
  }

  const assetUri = `asset://${item.refId}`;
  for (const tab of tabState.tabs ?? []) {
    if (
      ASSET_TAB_TYPES.has(tab.type) &&
      (tab.ref === item.refId || tab.ref === assetUri)
    ) {
      setTabTitle(tab.ref, tab.type, name);
    }
  }

  if (contentType.startsWith("video/")) {
    setTabTitle(item.refId, "document", name);
    setTabTitle(assetUri, "document", name);
  }
  if (updated?.timeline_id) {
    setTabTitle(updated.timeline_id, "timeline", name);
  }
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
    case "document": {
      if (
        item.kind === "asset" &&
        assetTabType({
          content_type: item.contentType,
          name: item.title ?? name
        }) === "canvas"
      ) {
        const handled = await renameOpenCanvas(item.refId, name);
        if (handled) {
          setTabTitle(item.refId, "canvas", name);
          return;
        }
      }
      const updated = await trpcClient.assets.update.mutate({
        id: item.refId,
        name
      });
      void queryClient.invalidateQueries({ queryKey: [["assets"]] });
      syncAssetTabTitles(item, name, updated);
      return;
    }
    case "sketch": {
      const instance = getActiveSketchInstance();
      if (instance.session.getState().documentId === item.refId) {
        await renameSketchDocument(instance, name);
      } else {
        await trpcClient.sketch.update.mutate({ id: item.refId, name });
      }
      void queryClient.invalidateQueries({ queryKey: [["sketch"]] });
      setTabTitle(item.refId, "sketch", name);
      return;
    }
    case "storyboard":
      await renameTitledDocument("storyboard", item.refId, name);
      void queryClient.invalidateQueries({ queryKey: [["storyboards"]] });
      setTabTitle(item.refId, "storyboard", name);
      return;
    case "timeline":
      await trpcClient.timeline.update.mutate({ id: item.refId, name });
      void queryClient.invalidateQueries({ queryKey: [["timeline"]] });
      setTabTitle(item.refId, "timeline", name);
      return;
    case "script":
      await renameTitledDocument("script", item.refId, name);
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
