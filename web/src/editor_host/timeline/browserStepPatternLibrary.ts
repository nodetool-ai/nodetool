import {
  isFullResourceId,
  isShortResourceId,
  listsByDirectory,
  projectDirectoryId
} from "@nodetool-ai/protocol";
import { midiInstrument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type {
  MidiInstrument,
  StepPattern,
  StepPatternLibraryKind
} from "@nodetool-ai/timeline";
import {
  STEP_PATTERN_ASSET_CONTENT_TYPE,
  STEP_PATTERN_FOLDER_METADATA_KEY,
  STEP_PATTERN_METADATA_KEY,
  normalizePattern,
  normalizeStepPatternFolderPath,
  presetIdForInstrument,
  stepPatternFolderName,
  stepPatternRootFolder
} from "@nodetool-ai/timeline";
import {
  collectStepPatternFolders,
  resolveCreateStepPatternFolderTarget,
  resolveMoveDestinationFolder,
  resolveUserStepPatternRef,
  type FullStepPatternLibrary,
  type TimelineOpUserStepPattern
} from "@nodetool-ai/timeline/ops";
import { useAssetStore } from "../../stores/AssetStore";
import { trpcClient } from "../../trpc/client";
import { getAssetUrl } from "../../utils/assetHelpers";
import { isObjectLike } from "../../utils/typePredicates";

/** A metadata value that is an object, or null when it is absent or not one. */
const metadataEntry = (
  metadata: Record<string, unknown> | null | undefined,
  key: string
): Record<string, unknown> | null => {
  const entry: unknown = metadata?.[key];
  return isObjectLike(entry) ? entry : null;
};

function slugForBrowserPatternFile(name: string, fallback: string): string {
  return trimDashes(name.trim().replace(/[^\w.-]+/g, "-")) || fallback;
}

/** `value` without leading and trailing dashes, in one linear pass. */
function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "-") start++;
  while (end > start && value[end - 1] === "-") end--;
  return value.slice(start, end);
}

/**
 * Browser-backed step pattern library (SQ43, SQ44, D92).
 * Exposes `list`, `save`, `listFolders`, `createFolder`, `renameFolder`,
 * `deleteFolder`, and `movePattern` for both the `ui_timeline_*` agent tools
 * and the Pattern Browser UI.
 */
export function createBrowserStepPatternLibrary(): FullStepPatternLibrary {
  const scanLibrary = async () => {
    const store = useAssetStore.getState();
    const { assets } = await store.load({
      content_type: STEP_PATTERN_ASSET_CONTENT_TYPE
    });

    type BrowserFolderAsset = {
      type: "folder";
      id: string;
      kind: StepPatternLibraryKind;
      name: string;
      folder: string;
      asset: (typeof assets)[number];
    };
    type BrowserPatternAsset = {
      type: "pattern";
      entry: TimelineOpUserStepPattern;
      asset: (typeof assets)[number];
    };

    const read = async (
      asset: (typeof assets)[number]
    ): Promise<BrowserFolderAsset | BrowserPatternAsset | null> => {
      const folderMeta = metadataEntry(
        asset.metadata,
        STEP_PATTERN_FOLDER_METADATA_KEY
      );
      if (folderMeta && typeof folderMeta.folder === "string") {
        const kind: StepPatternLibraryKind =
          folderMeta.kind === "template" ? "template" : "pattern";
        const folder = normalizeStepPatternFolderPath(kind, folderMeta.folder);
        const name =
          typeof folderMeta.name === "string"
            ? folderMeta.name
            : stepPatternFolderName(folder);
        return { type: "folder", id: asset.id, kind, name, folder, asset };
      }

      const url = getAssetUrl(asset);
      if (!url) return null;
      try {
        const response = await fetch(url);
        if (!response.ok) return null;
        const rec: unknown = await response.json();
        if (!isObjectLike(rec)) {
          return null;
        }
        if (rec.entryType === "folder" && typeof rec.folder === "string") {
          const kind: StepPatternLibraryKind =
            rec.kind === "template" ? "template" : "pattern";
          const folder = normalizeStepPatternFolderPath(kind, rec.folder);
          const name =
            typeof rec.name === "string"
              ? rec.name
              : stepPatternFolderName(folder);
          return { type: "folder", id: asset.id, kind, name, folder, asset };
        }
        if (!rec.pattern || typeof rec.pattern !== "object") {
          return null;
        }
        const meta =
          metadataEntry(asset.metadata, STEP_PATTERN_METADATA_KEY) ?? {};
        const name =
          typeof meta.name === "string"
            ? meta.name
            : typeof rec.name === "string"
              ? rec.name
              : asset.name;
        const kind: StepPatternLibraryKind =
          meta.kind === "template" || rec.kind === "template"
            ? "template"
            : "pattern";
        const category =
          typeof rec.category === "string"
            ? rec.category
            : kind === "template"
              ? "templates"
              : "user";
        const tags = Array.isArray(rec.tags)
          ? rec.tags.filter((t): t is string => typeof t === "string")
          : [kind, "user"];
        const rawFolder =
          typeof meta.folder === "string"
            ? meta.folder
            : typeof rec.folder === "string"
              ? rec.folder
              : undefined;
        const folder =
          rawFolder !== undefined
            ? normalizeStepPatternFolderPath(kind, rawFolder)
            : undefined;
        const parsedInstrument =
          rec.instrument !== undefined
            ? midiInstrument.safeParse(rec.instrument)
            : null;
        const rawInstrumentPreset =
          typeof rec.instrumentPreset === "string"
            ? rec.instrumentPreset.trim()
            : typeof meta.instrumentPreset === "string"
              ? meta.instrumentPreset.trim()
              : "";
        const instrumentPreset =
          rawInstrumentPreset.length > 0 ? rawInstrumentPreset : undefined;
        const entry: TimelineOpUserStepPattern = {
          id: asset.id,
          name,
          kind,
          category,
          tags,
          // SAFETY: the file is user-stored JSON, and `normalizePattern` fills
          // every field a partial pattern leaves out.
          pattern: normalizePattern(rec.pattern as Partial<StepPattern>)
        };
        if (folder !== undefined) entry.folder = folder;
        if (parsedInstrument?.success) entry.instrument = parsedInstrument.data;
        if (instrumentPreset !== undefined) entry.instrumentPreset = instrumentPreset;
        return { type: "pattern", asset, entry };
      } catch {
        // Skip unreadable user pattern assets without breaking the library list.
        return null;
      }
    };

    const items = await Promise.all(assets.map(read));
    const folderAssets: BrowserFolderAsset[] = [];
    const patternAssets: BrowserPatternAsset[] = [];
    for (const item of items) {
      if (!item) continue;
      if (item.type === "folder") folderAssets.push(item);
      else patternAssets.push(item);
    }
    return { folderAssets, patternAssets };
  };

  const rewriteBrowserPatternFolder = async (
    item: {
      entry: TimelineOpUserStepPattern;
      asset: {
        id: string;
        project_id?: string;
        metadata?: Record<string, unknown> | null;
      };
    },
    nextFolder: string
  ): Promise<void> => {
    const store = useAssetStore.getState();
    const category =
      item.entry.category ??
      (item.entry.kind === "template" ? "templates" : "user");
    const tags = [...(item.entry.tags ?? [item.entry.kind, "user"])];
    const instrumentFields: { instrument?: MidiInstrument; instrumentPreset?: string } = {};
    if (item.entry.instrument) instrumentFields.instrument = structuredClone(item.entry.instrument);
    if (item.entry.instrumentPreset) instrumentFields.instrumentPreset = item.entry.instrumentPreset;
    const presetField: { instrumentPreset?: string } = {};
    if (item.entry.instrumentPreset) presetField.instrumentPreset = item.entry.instrumentPreset;
    const nextEnvelope = {
      version: 1 as const,
      name: item.entry.name,
      kind: item.entry.kind,
      category,
      tags,
      folder: nextFolder,
      pattern: item.entry.pattern,
      ...instrumentFields
    };
    const prevMeta =
      metadataEntry(item.asset.metadata, STEP_PATTERN_METADATA_KEY) ?? {};
    const parentField: { parent_id?: string } = {};
    if (listsByDirectory(item.asset.project_id)) {
      parentField.parent_id = projectDirectoryId(item.asset.project_id, nextFolder);
    }
    await store.update({
      id: item.asset.id,
      ...parentField,
      metadata: {
        ...(item.asset.metadata ?? {}),
        [STEP_PATTERN_METADATA_KEY]: {
          ...prevMeta,
          name: item.entry.name,
          kind: item.entry.kind,
          folder: nextFolder,
          category,
          tags,
          ...presetField
        }
      },
      data: `${JSON.stringify(nextEnvelope, null, 2)}\n`
    });
  };

  return {
    async list(): Promise<TimelineOpUserStepPattern[]> {
      const { patternAssets } = await scanLibrary();
      return patternAssets.map((p) => p.entry);
    },
    async listFolders() {
      const { folderAssets, patternAssets } = await scanLibrary();
      return collectStepPatternFolders(
        folderAssets.map((f) => ({ id: f.id, kind: f.kind, folder: f.folder })),
        patternAssets.map((p) => p.entry)
      );
    },
    async save({ name, kind, folder, pattern, instrument, instrumentPreset }) {
      let folderInput = folder;
      const trimmedFolder = folderInput?.trim();
      if (
        trimmedFolder &&
        (isShortResourceId(trimmedFolder) || isFullResourceId(trimmedFolder))
      ) {
        const { folderAssets, patternAssets } = await scanLibrary();
        const allFolders = collectStepPatternFolders(
          folderAssets.map((f) => ({
            id: f.id,
            kind: f.kind,
            folder: f.folder
          })),
          patternAssets.map((p) => p.entry)
        );
        folderInput = resolveMoveDestinationFolder(
          allFolders,
          kind,
          trimmedFolder
        );
      }
      const fullFolder = normalizeStepPatternFolderPath(kind, folderInput);
      const category = kind === "template" ? "templates" : "user";
      const tags = [kind, "user"];
      const savedInstrument = instrument ? structuredClone(instrument) : undefined;
      const savedInstrumentPreset =
        instrumentPreset ??
        (savedInstrument ? presetIdForInstrument(savedInstrument) : undefined);
      const presetField: { instrumentPreset?: string } = {};
      if (savedInstrumentPreset) presetField.instrumentPreset = savedInstrumentPreset;
      const instrumentFields: { instrument?: MidiInstrument; instrumentPreset?: string } = {};
      if (savedInstrument) instrumentFields.instrument = savedInstrument;
      if (savedInstrumentPreset) instrumentFields.instrumentPreset = savedInstrumentPreset;
      const envelope = {
        version: 1 as const,
        name,
        kind,
        category,
        tags,
        folder: fullFolder,
        pattern: normalizePattern(structuredClone(pattern)),
        ...instrumentFields
      };
      const fileSlug = slugForBrowserPatternFile(name, "pattern");
      const file = new File(
        [`${JSON.stringify(envelope, null, 2)}\n`],
        `${fileSlug}.step-pattern.json`,
        { type: STEP_PATTERN_ASSET_CONTENT_TYPE }
      );
      const store = useAssetStore.getState();
      const created = await store.createAsset(
        file,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        fullFolder
      );
      if (typeof store.update === "function") {
        await store
          .update({
            id: created.id,
            metadata: {
              ...(created.metadata ?? {}),
              [STEP_PATTERN_METADATA_KEY]: {
                name,
                kind,
                folder: fullFolder,
                category,
                tags,
                ...presetField
              }
            }
          })
          .catch(() => undefined);
      }
      return { id: created.id, assetId: created.id, folder: fullFolder };
    },
    async createFolder({ kind, name, parentFolder }) {
      const { folderAssets, patternAssets } = await scanLibrary();
      const allFolders = collectStepPatternFolders(
        folderAssets.map((f) => ({ id: f.id, kind: f.kind, folder: f.folder })),
        patternAssets.map((p) => p.entry)
      );
      const target = resolveCreateStepPatternFolderTarget(allFolders, {
        kind,
        name,
        parentFolder
      });
      const envelope = {
        version: 1 as const,
        entryType: "folder" as const,
        kind: target.kind,
        name: target.name,
        folder: target.folder
      };
      const fileSlug = slugForBrowserPatternFile(target.name, "folder");
      const file = new File(
        [`${JSON.stringify(envelope, null, 2)}\n`],
        `folder-${fileSlug}.step-pattern.json`,
        { type: STEP_PATTERN_ASSET_CONTENT_TYPE }
      );
      const store = useAssetStore.getState();
      const created = await store.createAsset(
        file,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        target.folder
      );
      if (typeof store.update === "function") {
        await store
          .update({
            id: created.id,
            metadata: {
              ...(created.metadata ?? {}),
              [STEP_PATTERN_FOLDER_METADATA_KEY]: {
                kind: target.kind,
                name: target.name,
                folder: target.folder
              }
            }
          })
          .catch(() => undefined);
      }
      return {
        id: created.id,
        name: target.name,
        kind: target.kind,
        folder: target.folder,
        parentFolder: target.parentFolder
      };
    },
    async renameFolder({ folder, newName, kind }) {
      const result = await trpcClient.timeline.stepPatternFolders.rename.mutate(
        {
          folder,
          newName,
          kind
        }
      );
      useAssetStore.getState().invalidateQueries?.(["assets"]);
      return result;
    },
    async deleteFolder({ folder, kind }) {
      const result = await trpcClient.timeline.stepPatternFolders.delete.mutate(
        {
          folder,
          kind
        }
      );
      useAssetStore.getState().invalidateQueries?.(["assets"]);
      return result;
    },
    async movePattern({ pattern, folder }) {
      const { folderAssets, patternAssets } = await scanLibrary();
      const allFolders = collectStepPatternFolders(
        folderAssets.map((f) => ({ id: f.id, kind: f.kind, folder: f.folder })),
        patternAssets.map((p) => p.entry)
      );
      const match = resolveUserStepPatternRef(
        patternAssets.map((p) => p.entry),
        pattern
      );
      const targetFolder = resolveMoveDestinationFolder(
        allFolders,
        match.kind,
        folder
      );
      const previousFolder = match.folder ?? stepPatternRootFolder(match.kind);
      const item = patternAssets.find((p) => p.entry.id === match.id)!;
      await rewriteBrowserPatternFolder(item, targetFolder);
      return {
        id: match.id,
        name: match.name,
        kind: match.kind,
        previousFolder,
        folder: targetFolder
      };
    }
  };
}
