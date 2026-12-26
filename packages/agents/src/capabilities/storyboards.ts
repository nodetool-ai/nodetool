import {
  cameraPresetIdsSchema,
  normalizeCameraDirection
} from "@nodetool-ai/protocol";
import { compileMediaPresets, mediaPresetSettings, presetIdsSchema } from "@nodetool-ai/presets";
import { presetCatalog } from "./presets.js";
import { editClipRangeCapability } from "./storyboard-clip-edits.js";
import { finishStoryboard, layoutStoryboard, previewStoryboardDesign } from "./finish-storyboard.js";
/**
 * The `storyboards` capability module.
 *
 * Storyboard capabilities: list and create, render stills and clips, revise
 * one take, assemble a timeline, edit the shot list, extract a script, and
 * delete. The render path used to be seven `Tool` subclasses in
 * `../tools/storyboard-render-tools.ts`.
 *
 * Wire names, descriptions and schemas are unchanged. Prompt composition,
 * entity seasoning, and the shot → timeline mapping stay the editor's own
 * (`entitiesForShot` from `@nodetool-ai/protocol`, `buildStoryboardTimeline`
 * from `@nodetool-ai/timeline`), so a board rendered headlessly matches one
 * rendered in the UI. Every heavy dependency is imported inside the
 * implementation that needs it.
 *
 * Design: docs/tool-class-retirement-design.md § "Migration".
 */

import { z } from "zod";
import { SpanStatusCode } from "@opentelemetry/api";
import {
  mp4DurationSeconds,
  withSpan,
  type GenerationRequest,
  type ProcessingContext
} from "@nodetool-ai/runtime";
import type {
  Script,
  Storyboard,
  StoryboardDocument
} from "@nodetool-ai/models";
import type {
  ClipVersion,
  Entity,
  KeyframeVersion,
  Scene,
  Screenplay,
  ScriptLinkDocument,
  OneTakeDirection,
  Shot,
  ShotModelRef,
  ShotCoverage,
  StoryboardBeat,
  VideoRef
} from "@nodetool-ai/protocol";
import {
  normalizeStoryboardBeat,
  storyboardMotionDesign,
  storyboardShotGraphics,
  type StoryboardSetupStage
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  assertProductionGenerationAllowed,
  beatSheetTotalSeconds,
  beatStartSeconds,
  compileOneTake,
  formatBeatTimecode,
  isAspectRatio,
  isFullResourceId,
  isShortResourceId,
  linkBeatsToShots,
  productionRequirement
} from "@nodetool-ai/protocol";
import type { ScriptAssemblyInput, TimelineClip } from "@nodetool-ai/timeline";
import { createLogger } from "@nodetool-ai/config";
import type {
  RenderShotsOptions,
  ShotRenderOutcome,
  ShotRenderPlan,
  ShotRenderPlanOptions,
  StoryboardRenderHost
} from "@nodetool-ai/storyboard";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import { modelFromRecord } from "./model-args.js";
import {
  createRenderStoryboardSceneClips,
  type SceneClipFollowerExpectation,
  type SceneClipTimelineOutcome,
  type SceneClipTimelineSyncGroup,
  type SceneClipTimelineSyncResult,
  type TimelineSourceWindow
} from "./storyboard-scene-clips.js";
import { stampScriptStoryboardId } from "./script-link.js";
import {
  listStoryboardsSpec,
  createStoryboardSpec,
  getStoryboardSpec,
  renderStoryboardStillsSpec,
  renderStoryboardClipsSpec,
  reviseStoryboardClipSpec,
  assembleStoryboardTimelineSpec,
  deriveShotFromClipSpec,
  editStoryboardSpec,
  directStoryboardSpec,
  extractScriptFromStoryboardSpec,
  deleteStoryboardSpec,
  getStoryboardOneTakeSpec,
  updateStoryboardOneTakeSpec
} from "./storyboards.specs.js";
import { boardRevisionConflict } from "./revision-conflict.js";
import { measureStoryboardSources } from "./storyboard-measured-sources.js";
import { clampConcurrency } from "./concurrency.js";
import {
  isNonBlankString,
  isNumber,
  isRecord,
  isString
} from "../utils/type-guards.js";

import { resolveProjectId } from "./project-scope.js";
import { requireCapabilityMethod } from "./store-port.js";
import { localizeProjectAssets, withCopiedAssets } from "./project-asset-copies.js";
import { editWithRename, parseRename, renameOwned } from "./rename.js";
import { type ToolError, isToolError } from "./tool-error.js";
/** Shots one call may render, so a stray `targets: "all"` cannot bankrupt a run. */
const MAX_SHOTS_PER_CALL = 24;
/** Attempts to land a document write: the first try plus one re-read-and-reapply (ADR 0001). */
const log = createLogger("nodetool.agents.capabilities.storyboards");

const CAS_ATTEMPTS = 2;

/** Attempts to move an assembled cut onto freshly rendered clips. */
const TIMELINE_SYNC_ATTEMPTS = 3;
/** The guided-setup stages, in order. Mirrors `storyboardSetupStage`. */
const SETUP_STAGES: readonly StoryboardSetupStage[] = [
  "idea",
  "beats",
  "genre",
  "review",
  "entities",
  "look",
  "done"
];

interface BoardHandle {
  row: Storyboard;
  doc: StoryboardDocument;
}

async function loadBoard(
  run: CapabilityRun,
  storyboardId: unknown
): Promise<BoardHandle | ToolError> {
  if (!isString(storyboardId) || !storyboardId) {
    return {
      error: "storyboard_id is required (use list_storyboards to find one)."
    };
  }
  const { Storyboard } = await import("@nodetool-ai/models");
  const row = await Storyboard.findById(storyboardId);
  // A board owned by someone else reads as missing — the same rule the tRPC
  // router's ownership check applies.
  if (!row || row.user_id !== run.context.userId) {
    return { error: `Storyboard ${storyboardId} was not found.` };
  }
  return { row, doc: row.toDocument() };
}

/**
 * The board as a {@link Screenplay}, which is the shape every script-link
 * function reads. `doc.shots` is the authoritative shot list — `doc.screenplay`
 * carries the piece's framing (title, narration, music, and the `script_id`
 * link) and a board directed shot-by-shot may not have one at all.
 */
function boardScreenplay(row: Storyboard, doc: StoryboardDocument): Screenplay {
  return {
    type: "screenplay",
    id: `sp_${row.id}`,
    title: row.name,
    ...(doc.screenplay ?? {}),
    shots: doc.shots
  };
}

/** The linked script's document, or null when nothing links or it is gone. */
async function loadLinkedScript(
  screenplay: Screenplay,
  userId: string | undefined,
  run?: CapabilityRun
): Promise<ScriptLinkDocument | null> {
  const scriptId = screenplay.script_id;
  if (!scriptId) return null;
  if (run && run.store !== undefined) {
    if (!userId) return null;
    const getScriptFn = await requireCapabilityMethod(run, "getScript");
    const raw = await getScriptFn({ userId, id: scriptId });
    if (!raw) return null;
    const rec = raw as unknown as Record<string, unknown>;
    const rawDoc = rec["document"];
    const doc = (
      typeof rawDoc === "string"
        ? JSON.parse(rawDoc)
        : isRecord(rawDoc)
          ? rawDoc
          : null
    ) as ScriptLinkDocument | null;
    return doc;
  }
  const { Script } = await import("@nodetool-ai/models");
  const row = await Script.findById(scriptId);
  if (!row || row.user_id !== userId) return null;
  return row.toDocument();
}

/**
 * The linked script as the joint assembler wants it, or `null` when nothing
 * links, the script is gone, or reading it failed. Never throws: a broken link
 * downgrades the assemble to the unlinked path with a warning (design §1.3).
 */
async function loadLinkedAssemblyScript(
  scriptId: string,
  userId: string | undefined
): Promise<ScriptAssemblyInput | null> {
  try {
    const { Script } = await import("@nodetool-ai/models");
    const row = await Script.findById(scriptId);
    if (!row || row.user_id !== userId) return null;
    const doc = row.toDocument();
    return { scriptId, cast: doc.cast, sections: doc.sections };
  } catch {
    // A link that cannot be read is a link that is not there.
    return null;
  }
}

/**
 * Link state for a board: what it links, which shots' text has drifted from
 * the lines they project, which lines no shot covers, and what
 * `validateScriptLink` says. Reported by `get_storyboard` so an agent can see
 * what needs fixing without a second round trip.
 */
async function scriptLinkSummary(
  screenplay: Screenplay,
  scriptDoc: ScriptLinkDocument | null
): Promise<{
  linked: boolean;
  script_id: string | null;
  script_found: boolean;
  drifted_shot_ids: string[];
  orphan_line_ids: string[];
  issues: string[];
}> {
  const { orphanedLineIds, shotDialogueDrifted, validateScriptLink } =
    await import("@nodetool-ai/protocol");
  const linked = !!screenplay.script_id;
  const validation = validateScriptLink(screenplay, scriptDoc);
  const linesById = new Map(
    (scriptDoc?.sections ?? [])
      .flatMap((section) => section.lines)
      .map((line) => [line.id, line] as const)
  );
  return {
    linked,
    script_id: screenplay.script_id ?? null,
    script_found: !!scriptDoc,
    drifted_shot_ids: scriptDoc
      ? screenplay.shots
          .filter((shot) => shotDialogueDrifted(shot, linesById))
          .map((shot) => shot.id)
      : [],
    orphan_line_ids: scriptDoc ? orphanedLineIds(screenplay, scriptDoc) : [],
    issues: [...validation.errors, ...validation.warnings].map((i) => i.message)
  };
}

/** Resolve a beat reference: beat id or 0-based index. */
function findBeatIndex(beats: readonly StoryboardBeat[], target: string): number {
  if (!target) return -1;
  const byId = beats.findIndex((b) => b.id === target);
  if (byId !== -1) return byId;
  const index = Number(target);
  if (Number.isInteger(index) && index >= 0 && index < beats.length) {
    return index;
  }
  return -1;
}

/** Resolve a shot reference: shot id, 0-based index, or a slug. */
function findShot(shots: Shot[], target: string): Shot | undefined {
  if (!target.trim()) {
    return undefined;
  }
  const byId = shots.find((s) => s.id === target);
  if (byId) return byId;
  const index = Number(target);
  if (Number.isInteger(index)) {
    const byIndex = shots.find((s) => s.index === index);
    if (byIndex) return byIndex;
  }
  const slug = target.trim().toLowerCase();
  return shots.find((s) => (s.slug ?? "").trim().toLowerCase() === slug);
}

/**
 * Whether a shot's picture already exists — its own clip, or a window into the
 * clip of the shot that covers it.
 *
 * The render selections read this rather than `shot.clip`, so a shot fused
 * into a sibling's generation is not offered up to be generated a second time.
 */
const shotHasPicture = (shot: Shot, shots: readonly Shot[]): boolean => {
  if (shot.clip) return true;
  const coverage = shot.covered_by;
  if (!coverage) return false;
  return shots.some((s) => s.id === coverage.shot_id && !!s.clip);
};

/**
 * The shots a render call acts on: the explicit `targets` when given, else
 * every shot `needsWork` accepts — the "render what is missing" default that
 * makes a whole board one call.
 */
function selectShots(
  shots: Shot[],
  targets: unknown,
  needsWork: (shot: Shot) => boolean
): Shot[] | ToolError {
  const ordered = [...shots].sort((a, b) => a.index - b.index);
  if (targets === undefined || targets === null) {
    return ordered.filter(needsWork);
  }
  const list = Array.isArray(targets) ? targets : [targets];
  const selected: Shot[] = [];
  for (const raw of list) {
    const target = String(raw);
    const shot = findShot(ordered, target);
    if (!shot) {
      return {
        error: `No shot matches "${target}". Call get_storyboard to list shot ids and indexes.`
      };
    }
    if (!selected.includes(shot)) selected.push(shot);
  }
  return selected;
}

/**
 * Apply `patch` to one shot and persist the board.
 *
 * Renders run concurrently against a single row, so the write is a CAS on
 * `updated_at`: on conflict the row is re-read and the patch re-applied to the
 * fresher document, never to the stale copy the render started from.
 */
async function patchShot(
  storyboardId: string,
  shotId: string,
  patch: (shot: Shot) => Shot
): Promise<Shot | ToolError> {
  const { Storyboard } = await import("@nodetool-ai/models");
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const row = await Storyboard.findById(storyboardId);
    if (!row) return { error: `Storyboard ${storyboardId} was not found.` };
    const doc = row.toDocument();
    const index = doc.shots.findIndex((s) => s.id === shotId);
    if (index === -1)
      return { error: `Shot ${shotId} is no longer on the board.` };
    const updated = patch(doc.shots[index]);
    const shots = [...doc.shots];
    shots[index] = updated;
    const saved = await Storyboard.updateFieldsIfUnchanged(
      storyboardId,
      row.updated_at,
      { document: JSON.stringify({ ...doc, shots }) },
      // One update_shot per write, so an open editor merges this into its
      // draft per shot instead of treating the board as replaced.
      { ops: [{ tool: "update_shot", input: { id: shotId } }] }
    );
    if (saved) return updated;
  }
  return {
    error: `Storyboard ${storyboardId} is being modified concurrently; the render finished but could not be saved. Retry the call.`
  };
}

/** The board's library entities, dropping ids that no longer resolve. */
async function loadBoardEntities(
  context: ProcessingContext,
  doc: StoryboardDocument
): Promise<Entity[]> {
  const ids = doc.entityIds ?? [];
  if (ids.length === 0 || !context.userId) return [];
  const { Asset } = await import("@nodetool-ai/models");
  const { entityFromAsset } = await import("./entities.js");
  const loaded = await Promise.all(
    ids.map(async (id) => {
      try {
        const asset = await Asset.find(context.userId, id);
        return asset ? entityFromAsset(asset) : null;
      } catch {
        return null;
      }
    })
  );
  return loaded.filter((e): e is Entity => !!e && e.name.length > 0);
}

interface ModelChoice {
  provider: string;
  model: string;
}

/**
 * The provider+model a render runs on: the call's override, else the board's
 * own selection. There is no fallback default — an unset model is an error
 * that names `find_model`, rather than silent spend on a model nobody chose.
 */
function resolveModel(
  params: Record<string, unknown>,
  boardModel: Record<string, unknown> | null,
  kind: string,
  capability: string
): ModelChoice | ToolError {
  const provider =
    isString(params["provider"]) && params["provider"]
      ? params["provider"]
      : isString(boardModel?.provider)
        ? boardModel.provider
        : "";
  const model =
    isString(params["model"]) && params["model"]
      ? params["model"]
      : isString(boardModel?.id)
        ? boardModel.id
        : "";
  if (!provider || !model) {
    return {
      error: `No ${kind} model is set on this storyboard. Pass provider + model (use find_model with capability=${capability}), or set one on the board.`
    };
  }
  return { provider, model };
}

/**
 * Render through the generation seam and answer with the asset it saved; the
 * board can only reference persisted media. The seam records the row and
 * links the asset (docs/media-generation-tracking-design.md § 8, S2).
 */
async function renderMedia(
  context: ProcessingContext,
  req: Omit<GenerationRequest, "origin" | "persist">,
  namePrefix: string,
  mime?: string,
  /** Lets another client find this render and cancel it. */
  requestId?: string
): Promise<
  | { assetId: string; uri: string; generationId: string; output: unknown }
  | ToolError
> {
  const { randomUUID } = await import("node:crypto");
  const id = randomUUID();
  const persist: GenerationRequest["persist"] = { name: namePrefix };
  if (mime) persist.mime = mime;
  const result = await context.runGeneration({
    ...req,
    id,
    origin: {
      surface: "capability",
      ...(requestId && { request_id: requestId })
    },
    persist
  });
  const asset = result.assets[0];
  if (!asset?.asset_id) {
    return {
      error:
        "The render succeeded but could not be saved as an asset, so it cannot be attached to the shot. This host has no asset storage wired."
    };
  }
  return {
    assetId: asset.asset_id,
    uri: asset.uri,
    generationId: id,
    output: result.output
  };
}

/**
 * The clip a render actually produced, with its real length when readable.
 *
 * A video model quantizes the duration it is asked for — a shot directed at
 * 1.5s came back as 5.184s — and the ref carried only the asset id, so
 * assembly laid down the *intended* 1.5s over five seconds of footage and
 * threw the rest away without saying so. The bytes are already in hand here,
 * so the length is free to read; a container we cannot parse leaves `duration`
 * unset, which every reader treats as unknown rather than zero.
 */
export function renderedVideoRef(saved: {
  assetId: string;
  uri: string;
  output: unknown;
}): VideoRef {
  const clip: VideoRef = {
    type: "video",
    asset_id: saved.assetId,
    uri: saved.uri
  };
  const bytes = saved.output;
  if (bytes instanceof Uint8Array) {
    const seconds = mp4DurationSeconds(bytes);
    if (seconds !== null) clip.duration = seconds;
  }
  return clip;
}

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** Per-shot outcome, one row per selected shot. */
interface ShotOutcome {
  shot_id: string;
  index: number;
  slug?: string;
  /** How the clip was rendered. Absent on a stills outcome. */
  render_mode?: "keyframe" | "direct" | "reference";
  ok: boolean;
  asset_id?: string;
  asset_uri?: string;
  /** The ledger row for this render; `get_generation` reads its cost. */
  generation_id?: string;
  status?: string;
  error?: string;
}

const listStoryboards: CapabilityExport = {
  spec: listStoryboardsSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const limit = Math.max(1, Math.min(Number(params["limit"]) || 20, 100));
    if (run.store !== undefined) {
      const listStoryboardsFn = await requireCapabilityMethod(
        run,
        "listStoryboards"
      );
      const rawRows = await listStoryboardsFn({ userId, limit });
      return {
        storyboards: rawRows.map((row) => {
          const rec = row as unknown as Record<string, unknown>;
          const rawDoc = rec["document"];
          const doc = (
            typeof rawDoc === "string"
              ? JSON.parse(rawDoc)
              : isRecord(rawDoc)
                ? rawDoc
                : {}
          ) as { shots?: Array<{ keyframe?: unknown; clip?: unknown }> };
          const shots = Array.isArray(doc.shots) ? doc.shots : [];
          return {
            id: String(rec["id"] ?? ""),
            name: String(rec["name"] ?? ""),
            shots: shots.length,
            with_keyframe: shots.filter((s) => !!s.keyframe).length,
            with_clip: shots.filter((s) => !!s.clip).length,
            timeline_id:
              typeof rec["timeline_id"] === "string"
                ? rec["timeline_id"]
                : typeof rec["timelineId"] === "string"
                  ? rec["timelineId"]
                  : undefined,
            updated_at: String(rec["updated_at"] ?? rec["updatedAt"] ?? ""),
            revision: typeof rec["revision"] === "number" ? rec["revision"] : 0
          };
        })
      };
    }
    const { Storyboard } = await import("@nodetool-ai/models");
    const rows = await Storyboard.listByUser(userId, limit);
    return {
      storyboards: rows.map((row) => {
        const doc = row.toDocument();
        return {
          id: row.id,
          name: row.name,
          shots: doc.shots.length,
          with_keyframe: doc.shots.filter((s) => !!s.keyframe).length,
          with_clip: doc.shots.filter((s) => !!s.clip).length,
          timeline_id: row.timeline_id ?? undefined,
          updated_at: row.updated_at,
    revision: row.revision
        };
      })
    };
  }
};

/** A blank board matching `storyboards.create` on the tRPC router. */
function createdBoardSummary(row: Storyboard) {
  const doc = row.toDocument();
  return {
    ok: true as const,
    storyboard_id: row.id,
    // The same value under the key a caller reaches for first. Reading `.id`
    // off this result and passing the `undefined` onward is what a create/edit
    // pair actually did, and the edit blamed a missing argument two calls later.
    id: row.id,
    name: row.name,
    project_id: row.project_id,
    shots: doc.shots.length,
    updated_at: row.updated_at,
    revision: row.revision
  };
}

const createStoryboard: CapabilityExport = {
  spec: createStoryboardSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const name = params["name"];
    if (!isNonBlankString(name)) {
      return { error: "name is required and must be a non-empty string." };
    }
    const projectId = resolveProjectId(run, params);
    const requestedId = isNonBlankString(params["id"])
      ? params["id"].trim()
      : undefined;

    if (run.store !== undefined) {
      const createStoryboardFn = await requireCapabilityMethod(
        run,
        "createStoryboard"
      );
      const document: Record<string, unknown> = {
        brief: isNonBlankString(params["brief"]) ? params["brief"].trim() : "",
        style: isNonBlankString(params["style"]) ? params["style"].trim() : "",
        entityIds: [],
        shots: [],
        aspectRatio: isNonBlankString(params["aspect_ratio"])
          ? params["aspect_ratio"].trim()
          : "16:9",
        directorModel: null,
        imageModel: null,
        videoModel: null
      };
      try {
        const createdRaw = await createStoryboardFn({
          userId,
          ...(requestedId !== undefined && { id: requestedId }),
          name: name.trim(),
          projectId,
          document
        });
        const rec = createdRaw as unknown as Record<string, unknown>;
        const rawDoc = rec["document"];
        const doc = (
          typeof rawDoc === "string"
            ? JSON.parse(rawDoc)
            : isRecord(rawDoc)
              ? rawDoc
              : {}
        ) as { shots?: unknown[] };
        const id = String(rec["id"] ?? "");
        return {
          ok: true as const,
          storyboard_id: id,
          id,
          name: String(rec["name"] ?? name.trim()),
          project_id: String(rec["project_id"] ?? rec["projectId"] ?? projectId),
          shots: Array.isArray(doc.shots) ? doc.shots.length : 0,
          updated_at: String(rec["updated_at"] ?? rec["updatedAt"] ?? ""),
          revision: typeof rec["revision"] === "number" ? rec["revision"] : 0
        };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }

    const { Storyboard, emptyStoryboardDocument } =
      await import("@nodetool-ai/models");
    if (requestedId) {
      const existing = await Storyboard.findById(requestedId);
      if (existing) {
        if (existing.user_id !== userId) {
          return {
            error: `A storyboard with id ${requestedId} already exists.`
          };
        }
        return createdBoardSummary(existing);
      }
    }

    const document = emptyStoryboardDocument();
    if (isNonBlankString(params["brief"])) {
      document.brief = params["brief"].trim();
    }
    if (isNonBlankString(params["style"])) {
      document.style = params["style"].trim();
    }
    if (isNonBlankString(params["aspect_ratio"])) {
      document.aspectRatio = params["aspect_ratio"].trim();
    }

    const fields: ConstructorParameters<typeof Storyboard>[0] = {
      user_id: userId,
      project_id: projectId,
      name: name.trim(),
      document: JSON.stringify(document)
    };
    if (requestedId) {
      fields.id = requestedId;
    }
    const board = new Storyboard(fields);
    await board.save();
    return createdBoardSummary(board);
  }
};

const getStoryboard: CapabilityExport = {
  spec: getStoryboardSpec,
  impl: async (run, params) => {
    let row: {
      id: string;
      name: string;
      timeline_id: string | null;
      revision: number;
    };
    let doc: StoryboardDocument;
    if (run.store !== undefined) {
      const userId = run.context.userId;
      if (!userId) return { error: "No user is bound to this session." };
      const storyboardId = params["storyboard_id"];
      if (!isString(storyboardId) || !storyboardId) {
        return {
          error: "storyboard_id is required (use list_storyboards to find one)."
        };
      }
      const getStoryboardFn = await requireCapabilityMethod(
        run,
        "getStoryboard"
      );
      const raw = await getStoryboardFn({ userId, id: storyboardId });
      if (!raw) return { error: `Storyboard ${storyboardId} was not found.` };
      const rec = raw as unknown as Record<string, unknown>;
      const rawDoc = rec["document"];
      doc = (
        typeof rawDoc === "string"
          ? JSON.parse(rawDoc)
          : isRecord(rawDoc)
            ? rawDoc
            : { shots: [], brief: "", style: "", entityIds: [], aspectRatio: "16:9" }
      ) as StoryboardDocument;
      row = {
        id: String(rec["id"] ?? storyboardId),
        name: String(rec["name"] ?? ""),
        timeline_id:
          typeof rec["timeline_id"] === "string"
            ? rec["timeline_id"]
            : typeof rec["timelineId"] === "string"
              ? rec["timelineId"]
              : null,
        revision: typeof rec["revision"] === "number" ? rec["revision"] : 0
      };
    } else {
      const board = await loadBoard(run, params["storyboard_id"]);
      if (isToolError(board)) return board;
      row = board.row;
      doc = board.doc;
    }
    const screenplay = boardScreenplay(row as Storyboard, doc);
    const scriptDoc = await loadLinkedScript(
      screenplay,
      run.context.userId,
      run
    );
    const link = await scriptLinkSummary(screenplay, scriptDoc);
    const drifted = new Set(link.drifted_shot_ids);
    return {
      id: row.id,
      revision: row.revision,
      name: row.name,
      brief: doc.brief,
      style: doc.style,
      look_preset_ids: doc.look_preset_ids ?? [],
      aspect_ratio: doc.aspectRatio,
      image_model: doc.imageModel ?? null,
      video_model: doc.videoModel ?? null,
      entity_ids: doc.entityIds ?? [],
      beats: (doc.beats ?? []).map((beat, index, all) => {
        const startSeconds = beatStartSeconds(all, index);
        return {
          id: beat.id,
          index,
          start_seconds: startSeconds,
          timecode: formatBeatTimecode(startSeconds),
          label: beat.label,
          line: beat.line,
          duration_seconds: beat.duration_seconds,
          entity_ids: beat.entity_ids ?? [],
          shot_id: beat.shot_id ?? null
        };
      }),
      timeline_id: row.timeline_id ?? undefined,
      narration: doc.screenplay?.narration ?? undefined,
      music_prompt: doc.screenplay?.music_prompt ?? undefined,
      motion_design: doc.screenplay?.motion_design ?? null,
      script_id: link.script_id,
      script_link: link,
      shots: [...doc.shots]
        .sort((a, b) => a.index - b.index)
        .map((shot) => ({
          id: shot.id,
          index: shot.index,
          slug: shot.slug,
          action: shot.action,
          camera: shot.camera,
          look_preset_ids: shot.look_preset_ids ?? [],
          motion: shot.motion,
          end_state: shot.end_state,
          sound: shot.sound,
          graphics: shot.graphics,
          production: shot.production,
          duration_seconds: shot.duration_seconds,
          status: shot.status,
          has_keyframe: !!shot.keyframe,
          keyframe_asset_id: shot.keyframe?.asset_id ?? null,
          keyframe_sketch_id:
            (shot.keyframe as StillVersion | null | undefined)?.sketch_id ??
            null,
          has_clip: shotHasPicture(shot, doc.shots),
          covered_by: shot.covered_by ?? null,
          render_mode: shot.render_mode ?? "keyframe",
          script_line_ids: shot.script_line_ids ?? [],
          duration_source: shot.duration_source,
          script_drifted: drifted.has(shot.id)
        }))
    };
  }
};

/**
 * The render path's host seam (`renderShots` in `@nodetool-ai/storyboard`).
 *
 * The package sits below runtime and models, so it takes these four operations
 * rather than a `ProcessingContext`: the generation seam that records and
 * persists a render, and the board read/write pair the per-shot CAS uses.
 */
function renderHost(context: ProcessingContext): StoryboardRenderHost {
  return {
    runGeneration: async (request) => {
      const result = await context.runGeneration({
        id: request.id,
        provider: request.provider,
        capability: request.capability,
        model: request.model,
        params: request.params,
        origin: { surface: "capability" },
        persist: request.persist,
        destination: request.destination
      });
      return { output: result.output, assets: result.assets };
    },
    getStoryboard: async (id) => {
      const { Storyboard } = await import("@nodetool-ai/models");
      const row = await Storyboard.findById(id);
      return row
        ? { document: row.toDocument(), updatedAt: row.updated_at }
        : null;
    },
    updateStoryboard: async ({
      id,
      document,
      baseUpdatedAt,
      shotId,
      touchedShotIds
    }) => {
      const { Storyboard } = await import("@nodetool-ai/models");
      const ids = touchedShotIds?.length ? touchedShotIds : [shotId];
      const saved = await Storyboard.updateFieldsIfUnchanged(
        id,
        baseUpdatedAt,
        { document: JSON.stringify(document) },
        // One update_shot per modified shot, so an open editor merges this into
        // its draft per shot instead of treating the board as replaced.
        {
          ops: ids.map((touchedId) => ({
            tool: "update_shot",
            input: { id: touchedId }
          }))
        }
      );
      return saved ? { document, updatedAt: saved.updated_at } : null;
    },
    loadMedia: async (ref) => {
      const { loadMediaRefBytes, rasterizeSvgInput } = await import(
        "@nodetool-ai/runtime"
      );
      // Video models take raster frames, so an SVG still is rendered to PNG.
      const bytes = await loadMediaRefBytes(ref, context);
      return bytes ? rasterizeSvgInput(bytes) : bytes;
    },
    videoDurationSeconds: (bytes) => mp4DurationSeconds(bytes)
  };
}

const SHOT_SOURCE_ELEMENT_IDS = new Set<string | undefined>([
  undefined,
  "$source",
  "$source-audio"
]);

interface RetargetShotTarget {
  boardId: string;
  shotId: string;
  assetId: string;
  sourceWindow?: TimelineSourceWindow | null;
}

const isShotSourceTimelineClip = (
  clip: TimelineClip,
  boardId: string,
  shotId: string
): boolean =>
  clip.storyboardShotId === shotId &&
  clip.storyboardBoardId === boardId &&
  !clip.scriptLineId &&
  SHOT_SOURCE_ELEMENT_IDS.has(clip.storyboardElementId) &&
  (clip.mediaType === "video" || clip.mediaType === "audio");

const clipMatchesSourceWindow = (
  clip: TimelineClip,
  sourceWindow: TimelineSourceWindow
): boolean => {
  const startMs = Math.max(0, Math.round(sourceWindow.startSeconds * 1000));
  const endMs = Math.max(startMs, Math.round(sourceWindow.endSeconds * 1000));
  const expectedDurationMs = endMs - startMs;
  const actualInMs = clip.inPointMs ?? 0;
  const actualOutMs = clip.outPointMs ?? actualInMs + clip.durationMs;
  return (
    clip.durationMs === expectedDurationMs &&
    actualInMs === startMs &&
    actualOutMs === endMs
  );
};

const retargetOutcomeClips = (
  retarget: (
    clips: readonly TimelineClip[],
    target: RetargetShotTarget
  ) => TimelineClip[],
  clips: TimelineClip[],
  boardId: string,
  outcome: SceneClipTimelineOutcome & { assetId: string }
): TimelineClip[] => {
  const target: RetargetShotTarget = {
    boardId,
    shotId: outcome.shotId,
    assetId: outcome.assetId
  };
  if (outcome.sourceWindow !== undefined) {
    target.sourceWindow = outcome.sourceWindow;
  }
  return retarget(clips, target);
};

/**
 * Point the board's assembled cut at the clips a render just landed, the way
 * the editor does when its own render lands. Returns the shots whose timeline
 * clips moved along with any cleared former followers that leave the linked
 * timeline needing reassembly. A miss is logged and never fails the render:
 * the clips are on the board, and a re-assemble picks them up.
 */
async function syncRenderedClipsToTimelineWithReassembly(
  context: ProcessingContext,
  row: { id: string; timeline_id: string | null },
  outcomes: readonly SceneClipTimelineOutcome[]
): Promise<SceneClipTimelineSyncResult> {
  const empty: SceneClipTimelineSyncResult = {
    syncedShotIds: [],
    reassemblyNeeded: false,
    reassemblyShotIds: []
  };
  const landed = outcomes.filter(
    (outcome): outcome is SceneClipTimelineOutcome & { assetId: string } =>
      outcome.ok && outcome.kind === "clip" && outcome.assetId !== undefined
  );
  const clearedFollowerShotIds = [
    ...new Set(
      outcomes
        .filter((outcome) => outcome.kind === "clip")
        .flatMap((outcome) => outcome.clearedFollowerShotIds ?? [])
    )
  ];
  if (
    !row.timeline_id ||
    (landed.length === 0 && clearedFollowerShotIds.length === 0)
  ) {
    return empty;
  }
  const { Storyboard: Boards, TimelineSequence } = await import(
    "@nodetool-ai/models"
  );
  const { layoutShot, retargetShotSourceClips, shotSources } = await import(
    "@nodetool-ai/timeline"
  );
  const resolveWindow = (
    shot: Shot,
    sources: ReadonlyMap<
      string,
      ReturnType<typeof shotSources> extends Map<string, infer V> ? V : never
    >
  ): TimelineSourceWindow | null | undefined => {
    const source = sources.get(shot.id) ?? null;
    if (!source) return undefined;
    if (
      source.sourceShotId === shot.id &&
      source.windowMs === null &&
      source.inPointMs === 0
    ) {
      // Standalone clip: explicitly clear any obsolete scene-clip trim.
      return null;
    }
    if (
      source.windowMs !== null &&
      source.availableMs !== null &&
      source.availableMs > 0
    ) {
      return {
        startSeconds: source.inPointMs / 1000,
        endSeconds: (source.inPointMs + source.availableMs) / 1000
      };
    }
    if (shot.covered_by) {
      const layout = layoutShot(shot, source);
      if (
        layout.inPointMs !== undefined &&
        layout.outPointMs !== undefined &&
        layout.outPointMs > layout.inPointMs
      ) {
        return {
          startSeconds: layout.inPointMs / 1000,
          endSeconds: layout.outPointMs / 1000
        };
      }
    }
    return undefined;
  };
  try {
    for (let attempt = 0; attempt < TIMELINE_SYNC_ATTEMPTS; attempt++) {
      const sequence = await TimelineSequence.findById(row.timeline_id);
      if (!sequence || sequence.user_id !== context.userId) return empty;
      const board = await Boards.findById(row.id);
      if (
        board &&
        board.user_id === context.userId &&
        board.timeline_id !== sequence.id
      ) {
        return empty;
      }
      const boardShots =
        board && board.user_id === context.userId
          ? board.toDocument().shots
          : null;
      const shotById = boardShots
        ? new Map(boardShots.map((shot) => [shot.id, shot]))
        : null;
      const sources = boardShots ? shotSources(boardShots) : null;
      const document = sequence.toDocument();
      const synced: string[] = [];
      let clips = document.clips;
      for (const outcome of landed) {
        let resolvedOutcome = outcome;
        if (outcome.sourceWindow === undefined && shotById && sources) {
          const shot = shotById.get(outcome.shotId);
          if (shot) {
            const sourceWindow = resolveWindow(shot, sources);
            if (sourceWindow !== undefined) {
              resolvedOutcome = { ...outcome, sourceWindow };
            }
          }
        }
        const next = retargetOutcomeClips(
          retargetShotSourceClips,
          clips,
          row.id,
          resolvedOutcome
        );
        if (next !== clips) synced.push(outcome.shotId);
        clips = next;
      }
      const syncedSet = new Set(synced);
      const reassemblyShotIds = clearedFollowerShotIds.filter(
        (id) => !syncedSet.has(id)
      );
      if (synced.length === 0) {
        return {
          timelineId: sequence.id,
          syncedShotIds: [],
          reassemblyNeeded: reassemblyShotIds.length > 0,
          reassemblyShotIds
        };
      }
      const saved = await TimelineSequence.updateDocumentIfUnchanged(
        sequence.id,
        sequence.updated_at,
        { ...document, clips }
      );
      if (saved) {
        return {
          timelineId: sequence.id,
          syncedShotIds: synced,
          reassemblyNeeded: reassemblyShotIds.length > 0,
          reassemblyShotIds
        };
      }
    }
    log.warn("Storyboard timeline sync lost every write attempt", {
      storyboardId: row.id,
      timelineId: row.timeline_id
    });
  } catch (error) {
    log.warn("Storyboard timeline sync failed", {
      storyboardId: row.id,
      timelineId: row.timeline_id,
      error: error instanceof Error ? error.message : String(error)
    });
  }
  return {
    timelineId: row.timeline_id,
    syncedShotIds: [],
    reassemblyNeeded: clearedFollowerShotIds.length > 0,
    reassemblyShotIds: clearedFollowerShotIds
  };
}

async function syncRenderedClipsToTimeline(
  context: ProcessingContext,
  row: { id: string; timeline_id: string | null },
  outcomes: readonly SceneClipTimelineOutcome[]
): Promise<string[]> {
  const result = await syncRenderedClipsToTimelineWithReassembly(
    context,
    row,
    outcomes
  );
  return result.syncedShotIds;
}

const WINDOW_EPSILON_SECONDS = 1e-6;

const approxEqualSeconds = (
  a: number | null | undefined,
  b: number
): boolean =>
  typeof a === "number" &&
  Number.isFinite(a) &&
  Math.abs(a - b) <= WINDOW_EPSILON_SECONDS;

interface ActiveSceneClipSyncGroup {
  ownerShotId?: string;
  timelineId?: string | null;
  outcomes: readonly (SceneClipTimelineOutcome & { assetId: string })[];
  expectedFollowers?: readonly SceneClipFollowerExpectation[];
  uncoveredShotIds: readonly string[];
}

function sceneClipSyncGroupMatchesBoard(
  doc: StoryboardDocument,
  group: ActiveSceneClipSyncGroup
): boolean {
  const ownerShotId = group.ownerShotId ?? group.outcomes[0]?.shotId;
  const expectedAssetId = group.outcomes[0]?.assetId;
  if (!ownerShotId || !expectedAssetId) {
    return false;
  }
  if (group.outcomes.some((outcome) => outcome.assetId !== expectedAssetId)) {
    return false;
  }

  const shotById = new Map(doc.shots.map((shot) => [shot.id, shot]));
  const owner = shotById.get(ownerShotId);
  if (
    !owner ||
    owner.covered_by != null ||
    owner.clip?.asset_id !== expectedAssetId
  ) {
    return false;
  }

  const outcomeShotIds = new Set(group.outcomes.map((outcome) => outcome.shotId));
  if (!outcomeShotIds.has(ownerShotId)) {
    return false;
  }

  const expectedFollowerById = new Map(
    (group.expectedFollowers ?? []).map((follower) => [
      follower.shotId,
      follower
    ])
  );

  for (const outcome of group.outcomes) {
    if (outcome.shotId === ownerShotId) {
      if (owner.clip.covers && outcome.sourceWindow) {
        const ownerCover = owner.clip.covers.find(
          (step) => step.shot_id === ownerShotId
        );
        if (
          !ownerCover ||
          !approxEqualSeconds(
            ownerCover.start_seconds,
            outcome.sourceWindow.startSeconds
          )
        ) {
          return false;
        }
        const expectedCoverEnd =
          typeof owner.clip.duration === "number" &&
          owner.clip.duration < ownerCover.end_seconds
            ? Math.max(ownerCover.start_seconds, owner.clip.duration)
            : ownerCover.end_seconds;
        if (
          !approxEqualSeconds(expectedCoverEnd, outcome.sourceWindow.endSeconds)
        ) {
          return false;
        }
      }
      continue;
    }

    const follower = shotById.get(outcome.shotId);
    if (!follower || follower.clip != null || !follower.covered_by) {
      return false;
    }
    if (follower.covered_by.shot_id !== ownerShotId) {
      return false;
    }
    const expectedFollower = expectedFollowerById.get(outcome.shotId);
    if (expectedFollower) {
      if (
        !approxEqualSeconds(
          follower.covered_by.start_seconds,
          expectedFollower.startSeconds
        ) ||
        !approxEqualSeconds(
          follower.covered_by.end_seconds,
          expectedFollower.endSeconds
        )
      ) {
        return false;
      }
    } else if (outcome.sourceWindow) {
      if (
        !approxEqualSeconds(
          follower.covered_by.start_seconds,
          outcome.sourceWindow.startSeconds
        ) ||
        !approxEqualSeconds(
          follower.covered_by.end_seconds,
          outcome.sourceWindow.endSeconds
        )
      ) {
        return false;
      }
    }
  }

  const hasUnexpectedFollower = doc.shots.some(
    (shot) =>
      !outcomeShotIds.has(shot.id) &&
      shot.clip == null &&
      shot.covered_by?.shot_id === ownerShotId
  );
  if (hasUnexpectedFollower) {
    return false;
  }

  return true;
}

/**
 * Synchronize landed scene clips onto the board's assembled timeline as atomic
 * per-group updates so covered shots never stay pointed at stale footage while
 * their owner updates. Before each attempt (attempt 0 and retries), re-read
 * the storyboard so superseded group outcomes never overwrite newer selections.
 * Groups whose timeline layout changed (missing shot, dropped follower still on
 * the timeline, duration mismatch, or unapplied source window) are left
 * untouched and reported as needing reassembly.
 */
async function syncSceneClipsToTimeline(
  context: ProcessingContext,
  row: { id: string; timeline_id: string | null },
  groups: readonly SceneClipTimelineSyncGroup[]
): Promise<SceneClipTimelineSyncResult> {
  const empty: SceneClipTimelineSyncResult = {
    syncedShotIds: [],
    reassemblyNeeded: false,
    reassemblyShotIds: []
  };
  const activeGroups: ActiveSceneClipSyncGroup[] = groups
    .map((group) => ({
      ownerShotId: group.ownerShotId,
      timelineId: group.timelineId,
      outcomes: group.outcomes.filter(
        (outcome): outcome is SceneClipTimelineOutcome & { assetId: string } =>
          outcome.ok && outcome.kind === "clip" && outcome.assetId !== undefined
      ),
      expectedFollowers: group.expectedFollowers,
      uncoveredShotIds: group.uncoveredShotIds
    }))
    .filter((group) => group.outcomes.length > 0);
  const hasAnyTimeline =
    Boolean(row.timeline_id) ||
    activeGroups.some((group) => Boolean(group.timelineId));
  if (!hasAnyTimeline || activeGroups.length === 0) {
    return empty;
  }
  const { Storyboard: Boards, TimelineSequence } = await import(
    "@nodetool-ai/models"
  );
  const { retargetShotSourceClips } = await import("@nodetool-ai/timeline");
  let lastTimelineId: string | null = null;
  let lastPendingShotIds: string[] = [];
  const fallbackTimelineId =
    row.timeline_id ??
    activeGroups.find((group) => Boolean(group.timelineId))?.timelineId ??
    null;
  const pendingFallback = (): string[] =>
    lastPendingShotIds.length > 0
      ? lastPendingShotIds
      : [
          ...new Set(
            activeGroups.flatMap((group) => [
              ...group.outcomes.map((outcome) => outcome.shotId),
              ...group.uncoveredShotIds
            ])
          )
        ];
  try {
    for (let attempt = 0; attempt < TIMELINE_SYNC_ATTEMPTS; attempt++) {
      const initialBoard = await Boards.findById(row.id);
      if (
        !initialBoard ||
        initialBoard.user_id !== context.userId ||
        !initialBoard.timeline_id
      ) {
        return empty;
      }
      const hasTimelineMatch = activeGroups.some((group) => {
        const expectedTimelineId =
          group.timelineId !== undefined ? group.timelineId : row.timeline_id;
        return expectedTimelineId === initialBoard.timeline_id;
      });
      if (!hasTimelineMatch) {
        return empty;
      }

      const sequence = await TimelineSequence.findById(
        initialBoard.timeline_id
      );
      if (!sequence || sequence.user_id !== context.userId) {
        return empty;
      }

      // Re-read the storyboard after loading the timeline sequence so any
      // storyboard-then-timeline selection change that committed before
      // `sequence` was loaded is seen here instead of slipping past CAS.
      const board = await Boards.findById(row.id);
      if (
        !board ||
        board.user_id !== context.userId ||
        !board.timeline_id
      ) {
        return empty;
      }
      if (board.timeline_id !== sequence.id) {
        lastTimelineId = board.timeline_id;
        continue;
      }
      const boardDoc = board.toDocument();
      const currentGroups = activeGroups.filter((group) => {
        const expectedTimelineId =
          group.timelineId !== undefined ? group.timelineId : row.timeline_id;
        if (expectedTimelineId !== board.timeline_id) {
          return false;
        }
        return sceneClipSyncGroupMatchesBoard(boardDoc, group);
      });
      if (currentGroups.length === 0) {
        return empty;
      }

      const document = sequence.toDocument();
      let clips = document.clips;
      const synced: string[] = [];
      const reassemblyShotIds = new Set<string>();

      for (const group of currentGroups) {
        const uncoveredOnTimeline = group.uncoveredShotIds.filter((shotId) =>
          clips.some((clip) => isShotSourceTimelineClip(clip, row.id, shotId))
        );
        const groupShotIds = group.outcomes.map((outcome) => outcome.shotId);
        const missingShot = group.outcomes.some(
          (outcome) =>
            !clips.some((clip) =>
              isShotSourceTimelineClip(clip, row.id, outcome.shotId)
            )
        );
        if (uncoveredOnTimeline.length > 0 || missingShot) {
          for (const id of [...groupShotIds, ...uncoveredOnTimeline]) {
            reassemblyShotIds.add(id);
          }
          continue;
        }

        let candidateClips = clips;
        const groupSynced: string[] = [];
        for (const outcome of group.outcomes) {
          const next = retargetOutcomeClips(
            retargetShotSourceClips,
            candidateClips,
            row.id,
            outcome
          );
          if (next !== candidateClips) {
            groupSynced.push(outcome.shotId);
          }
          candidateClips = next;
        }

        const layoutValid = group.outcomes.every((outcome) => {
          const matching = candidateClips.filter((clip) =>
            isShotSourceTimelineClip(clip, row.id, outcome.shotId)
          );
          return (
            matching.length > 0 &&
            matching.every(
              (clip) =>
                clip.currentAssetId === outcome.assetId &&
                (!outcome.sourceWindow ||
                  clipMatchesSourceWindow(clip, outcome.sourceWindow))
            )
          );
        });
        if (!layoutValid) {
          for (const id of groupShotIds) {
            reassemblyShotIds.add(id);
          }
          continue;
        }

        clips = candidateClips;
        synced.push(...groupSynced);
      }

      const result: SceneClipTimelineSyncResult = {
        timelineId: board.timeline_id,
        syncedShotIds: synced,
        reassemblyNeeded: reassemblyShotIds.size > 0,
        reassemblyShotIds: [...reassemblyShotIds]
      };
      if (synced.length === 0) {
        return result;
      }
      lastTimelineId = board.timeline_id;
      lastPendingShotIds = [...new Set([...synced, ...reassemblyShotIds])];
      const saved = await TimelineSequence.updateDocumentIfUnchanged(
        sequence.id,
        sequence.updated_at,
        { ...document, clips }
      );
      if (saved) {
        return result;
      }
    }
    log.warn("Storyboard scene-clip timeline sync lost every write attempt", {
      storyboardId: row.id,
      timelineId: lastTimelineId ?? fallbackTimelineId
    });
    return {
      timelineId: lastTimelineId ?? fallbackTimelineId,
      syncedShotIds: [],
      reassemblyNeeded: true,
      reassemblyShotIds: pendingFallback()
    };
  } catch (error) {
    log.warn("Storyboard scene-clip timeline sync failed", {
      storyboardId: row.id,
      timelineId: lastTimelineId ?? fallbackTimelineId,
      error: error instanceof Error ? error.message : String(error)
    });
    return {
      timelineId: lastTimelineId ?? fallbackTimelineId,
      syncedShotIds: [],
      reassemblyNeeded: true,
      reassemblyShotIds: pendingFallback()
    };
  }
}

/** The per-shot result row a render capability answers with. */
function outcomeRow(
  outcome: ShotRenderOutcome,
  withMode: boolean
): ShotOutcome {
  const row: ShotOutcome = {
    shot_id: outcome.shotId,
    index: outcome.index,
    slug: outcome.slug,
    ok: outcome.ok
  };
  if (withMode) row.render_mode = outcome.mode;
  if (outcome.assetId !== undefined) row.asset_id = outcome.assetId;
  if (outcome.assetUri !== undefined) row.asset_uri = outcome.assetUri;
  if (outcome.generationId !== undefined) {
    row.generation_id = outcome.generationId;
  }
  if (outcome.status !== undefined) row.status = outcome.status;
  if (outcome.error !== undefined) row.error = outcome.error;
  return row;
}

/**
 * Drop the shots whose selected version is still current. Additive: without
 * `stale_only` the selection is returned untouched.
 *
 * The freshness question is the render plan's, so a shot this skips is exactly
 * a shot the node's `only_stale` skips.
 */
async function filterStale(
  selected: Shot[],
  params: Record<string, unknown>,
  doc: StoryboardDocument,
  entities: readonly Entity[],
  kind: "keyframe" | "clip"
): Promise<{ shots: Shot[]; skipped: string[] }> {
  if (params["stale_only"] !== true) {
    return { shots: selected, skipped: [] };
  }
  const { planShotRenders } = await import("@nodetool-ai/storyboard");
  const fresh = new Set(
    planShotRenders(
      doc,
      entities,
      kind,
      selected.map((shot) => shot.id),
      { presetCatalog: presetCatalog() }
    )
      .filter((plan) => plan.fresh)
      .map((plan) => plan.shotId)
  );
  return {
    shots: selected.filter((shot) => !fresh.has(shot.id)),
    skipped: selected
      .filter((shot) => fresh.has(shot.id))
      .map((shot) => shot.id)
  };
}

/**
 * The per-call provider and model. `model` takes an id string (with
 * `provider`) or the object `nodetool.models.pick()` / find_model return, or
 * its `.ref`. A `model` that names no model is refused: dropping it left the
 * board's missing model to report, and the caller retried the same call.
 */
function modelOverrides(
  params: Record<string, unknown>
): ShotRenderPlanOptions | ToolError {
  const options: ShotRenderPlanOptions = { presetCatalog: presetCatalog() };
  if (isNonBlankString(params["provider"])) {
    options.provider = params["provider"];
  }
  const model = params["model"];
  if (isNonBlankString(model)) {
    options.model = model;
  } else if (isRecord(model)) {
    const picked = modelFromRecord(model);
    if (!picked) {
      return {
        error: `model ${JSON.stringify(model)} names no model. Pass a model id string with provider, or the result of nodetool.models.pick() (or find_model), or its .ref ({provider, id}).`
      };
    }
    options.provider = picked.provider;
    options.model = picked.model;
  } else if (model !== undefined && model !== null && model !== "") {
    return {
      error: `model must be a model id string or a model object such as nodetool.models.pick().ref; got ${JSON.stringify(model)}.`
    };
  }
  return options;
}

function missingPlanModel(plan: ShotRenderPlan): ToolError | undefined {
  if (plan.model.provider && plan.model.model) {
    return undefined;
  }
  const capability = plan.kind === "keyframe"
    ? "text_to_image"
    : plan.mode === "direct"
      ? "text_to_video"
      : plan.mode === "reference" ? "reference_to_video" : "image_to_video";
  const given = plan.model.model && !plan.model.provider
    ? ` Model "${plan.model.model}" has no provider; pass provider with it.`
    : "";
  return {
    error: `No ${plan.kind === "keyframe" ? "still" : "clip"} model is set for shot ${plan.shotId}.${given} Pass model: the result of nodetool.models.pick("${capability}") in code, or the find_model tool's hit, or a provider + model id pair. Or set one on the shot or board.`
  };
}

async function clipModelError(
  context: ProcessingContext,
  plans: ShotRenderPlan[]
): Promise<ToolError | undefined> {
  const groups = new Map<string, ShotRenderPlan[]>();
  for (const plan of plans) {
    const error = missingPlanModel(plan);
    if (error) {
      return error;
    }
    if (plan.preflightError) {
      continue;
    }
    const key = JSON.stringify([plan.model.provider, plan.model.model]);
    const group = groups.get(key) ?? [];
    group.push(plan);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const model = group[0].model;
    let supportedTasks = model.supportedTasks;
    try {
      const provider = await context.getProvider(model.provider);
      const models = await provider.getAvailableVideoModels();
      supportedTasks =
        models.find((entry) => entry.id === model.model)?.supportedTasks ??
        supportedTasks;
    } catch {
      // Legacy providers can lack discovery, so their persisted task declarations apply.
    }
    const unsupported = group.find((plan) => {
      const task = plan.mode === "direct" ? "text_to_video" : plan.mode === "reference" ? "reference_to_video" : "image_to_video";
      return supportedTasks?.length && !supportedTasks.includes(task);
    });
    if (unsupported) {
      const task = unsupported.mode === "direct" ? "text_to_video" : unsupported.mode === "reference" ? "reference_to_video" : "image_to_video";
      return {
        error: `The selected clip model ${model.provider}/${model.model} does not support ${task}; choose a model that supports the selected shot mode.`
      };
    }
  }
  return undefined;
}

function uniformModel(plans: ShotRenderPlan[]): Partial<ModelChoice> {
  const model = plans[0]?.model;
  return model && plans.every((plan) => plan.model.provider === model.provider && plan.model.model === model.model)
    ? { provider: model.provider, model: model.model }
    : {};
}

const renderStoryboardStills: CapabilityExport = {
  spec: renderStoryboardStillsSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;

    const { shotRenderMode } = await import("@nodetool-ai/protocol");
    // A direct shot renders its clip from the prompt, so it needs no still.
    // Naming it in `targets` still renders one — a board frame to look at is
    // worth having even when the clip does not come from it.
    const selected = selectShots(
      doc.shots,
      params["targets"],
      (s) =>
        (params["stale_only"] === true ? !!s.keyframe : !s.keyframe) &&
        shotRenderMode(s) !== "direct" &&
        !shotHasPicture(s, doc.shots)
    );
    if (isToolError(selected)) return selected;
    const entities = await loadBoardEntities(context, doc);
    const fresh = await filterStale(
      selected,
      params,
      doc,
      entities,
      "keyframe"
    );
    const skipped = fresh.skipped;
    const chosen = fresh.shots;
    if (chosen.length === 0) {
      return {
        rendered: 0,
        results: [],
        skipped,
        note:
          skipped.length > 0
            ? "No selected shot's still is stale."
            : "No shot needs a still: each already has one, or renders its clip directly."
      };
    }
    const protectedStill = chosen.find((shot) => shot.production?.protected_inputs?.some((input) => input.asset_id));
    if (protectedStill) {
      return { error: `Shot ${protectedStill.id} protects source assets; the current still renderer cannot prove source fidelity. Use those assets directly in Timeline materialization or a policy-aware finishing path.` };
    }
    if (chosen.length > MAX_SHOTS_PER_CALL) {
      return {
        error: `${chosen.length} shots selected, over the ${MAX_SHOTS_PER_CALL}-shot per-call limit. Pass targets in batches.`
      };
    }

    const { planShotRenders, renderShots } =
      await import("@nodetool-ai/storyboard");
    // What this call actually renders with, which is not always what the board
    // says: `style` and `model` can be overridden per call. Recording the
    // override is the point — a version rendered against something other than
    // the board's settings reads stale against the board, correctly.
    const planOptions = modelOverrides(params);
    if (isToolError(planOptions)) return planOptions;
    if (isString(params["style"])) {
      planOptions.style = params["style"];
    }
    const plans = planShotRenders(
      doc,
      entities,
      "keyframe",
      chosen.map((shot) => shot.id),
      planOptions
    );
    const { imageModelSupportsTask } = await import("@nodetool-ai/runtime");
    for (const plan of plans) {
      const modelError = missingPlanModel(plan);
      if (modelError) {
        return modelError;
      }
      plan.stillModelTakesImages = await imageModelSupportsTask(
        context,
        plan.model,
        "image_to_image",
        plan.model.supportedTasks
      );
    }
    const outcomes = await withSpan("render", {
      "document.id": row.id,
      "render.kind": "keyframe",
      "render.shot_count": plans.length
    }, async (span) => {
      const allGoogleFlow =
        plans.length > 1 &&
        plans.every((plan) => plan.model.provider === "google_flow");
      const concurrency =
        params["concurrency"] === undefined && allGoogleFlow
          ? Math.min(plans.length, MAX_SHOTS_PER_CALL)
          : clampConcurrency(params["concurrency"]);
      let batchScope: string | undefined;
      if (plans.length > 1) {
        const { randomUUID } = await import("node:crypto");
        const scopeUser = encodeURIComponent(context.userId ?? "local");
        const scopeBoard = encodeURIComponent(row.id);
        batchScope = `storyboard:${scopeUser}:${scopeBoard}:${randomUUID()}`;
      }
      const rendered = await renderShots(
        renderHost(context),
        { id: row.id },
        plans,
        { concurrency, ...(batchScope !== undefined && { batchScope }) }
      );
      if (rendered.some((outcome) => !outcome.ok)) {
        span?.setStatus({ code: SpanStatusCode.ERROR });
      }
      return rendered;
    });
    const results = outcomes.map((outcome) => outcomeRow(outcome, false));

    return {
      storyboard_id: row.id,
      ...uniformModel(plans),
      rendered: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      skipped,
      results
    };
  }
};

const renderStoryboardClips: CapabilityExport = {
  spec: renderStoryboardClipsSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;

    const override = params["mode"];
    if (
      override !== undefined &&
      override !== "keyframe" &&
      override !== "direct" &&
      override !== "reference"
    ) {
      return { error: 'mode must be "keyframe", "direct", or "reference".' };
    }
    const candidates = selectShots(
      doc.shots,
      params["targets"],
      (shot) =>
        (params["stale_only"] === true ? !!shot.clip : !shotHasPicture(shot, doc.shots)) &&
        !shot.covered_by?.shot_id
    );
    if (isToolError(candidates)) {
      return candidates;
    }
    const entities = await loadBoardEntities(context, doc);
    const { planShotRenders, renderShots } =
      await import("@nodetool-ai/storyboard");
    const readinessOptions = modelOverrides(params);
    if (isToolError(readinessOptions)) return readinessOptions;
    if (override !== undefined) {
      readinessOptions.mode = override;
    }
    const ready = new Set(
      planShotRenders(
        doc,
        entities,
        "clip",
        candidates.map((shot) => shot.id),
        readinessOptions
      )
        .filter((plan) => plan.mode !== "keyframe" || !!plan.sourceKeyframe)
        .map((plan) => plan.shotId)
    );
    const selected = params["targets"] === undefined || params["targets"] === null
      ? candidates.filter((shot) => ready.has(shot.id))
      : candidates;
    const fresh = await filterStale(selected, params, doc, entities, "clip");
    const skipped = fresh.skipped;
    const chosen = fresh.shots;
    if (chosen.length === 0) {
      return {
        rendered: 0,
        results: [],
        skipped,
        note:
          skipped.length > 0
            ? "No selected shot's clip is stale."
            : 'No shot is ready for a clip. A keyframe-mode shot needs a still, so set its render_mode to "reference" — or pass mode: "reference" here — to render from the entity reference images. Name shots explicitly with `targets` to override the selection.'
      };
    }
    const forbiddenClip = chosen.find((shot) => shot.production?.media_strategy === "still_motion_graphics");
    if (forbiddenClip) {
      return { error: `Shot ${forbiddenClip.id} is still_motion_graphics; video generation is forbidden. Materialize its still/assets as Timeline layers instead.` };
    }
    if (chosen.length > MAX_SHOTS_PER_CALL) {
      return {
        error: `${chosen.length} shots selected, over the ${MAX_SHOTS_PER_CALL}-shot per-call limit. Pass targets in batches.`
      };
    }

    const { scriptLinesById } = await import("@nodetool-ai/timeline");
    // A linked board times its shots from the words they cover, so a clip is
    // rendered long enough to hold its voiceover (design §2.3). A shot pinned
    // to `manual`, an unvoiced line, or an unlinked board keeps
    // `duration_seconds`.
    const scriptDoc = await loadLinkedScript(
      boardScreenplay(row, doc),
      context.userId,
      run
    );
    // As in the stills path: the record says what this call rendered with, so
    // a per-call model or style override reads stale against the board.
    const planOptions: ShotRenderPlanOptions = {
      ...readinessOptions,
      style: isString(params["style"]) ? params["style"] : doc.style || "",
      scriptLines: scriptLinesById(scriptDoc?.sections ?? [])
    };
    if (override !== undefined) {
      planOptions.mode = override;
    }
    const plans = planShotRenders(
      doc,
      entities,
      "clip",
      chosen.map((shot) => shot.id),
      planOptions
    );
    const modelError = await clipModelError(context, plans);
    if (modelError) {
      return modelError;
    }
    const renderOptions: RenderShotsOptions = {
      concurrency: clampConcurrency(params["concurrency"])
    };
    if (isString(params["resolution"])) {
      renderOptions.resolution = params["resolution"];
    }
    const outcomes = await withSpan("render", {
      "document.id": row.id,
      "render.kind": "clip",
      "render.shot_count": plans.length
    }, async (span) => {
      const rendered = await renderShots(
        renderHost(context),
        { id: row.id },
        plans,
        renderOptions
      );
      if (rendered.some((outcome) => !outcome.ok)) {
        span?.setStatus({ code: SpanStatusCode.ERROR });
      }
      return rendered;
    });
    const results = outcomes.map((outcome) => outcomeRow(outcome, true));
    const timelineSync = await syncRenderedClipsToTimelineWithReassembly(
      context,
      row,
      outcomes
    );

    return {
      storyboard_id: row.id,
      ...uniformModel(plans),
      rendered: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      skipped,
      ...((timelineSync.syncedShotIds.length > 0 ||
        timelineSync.reassemblyNeeded) && {
        timeline_id: timelineSync.timelineId ?? row.timeline_id
      }),
      ...(timelineSync.syncedShotIds.length > 0 && {
        timeline_synced_shot_ids: timelineSync.syncedShotIds
      }),
      ...(timelineSync.reassemblyNeeded && {
        timeline_reassembly_needed: true,
        timeline_reassembly_shot_ids: timelineSync.reassemblyShotIds
      }),
      results
    };
  }
};

const renderStoryboardSceneClips = createRenderStoryboardSceneClips({
  loadBoard,
  loadBoardEntities,
  modelOverrides,
  selectShots,
  shotHasPicture,
  scriptLines: async (run, row, doc) => {
    const { scriptLinesById } = await import("@nodetool-ai/timeline");
    const script = await loadLinkedScript(
      boardScreenplay(row, doc),
      run.context.userId,
      run
    );
    return scriptLinesById(script?.sections ?? []);
  },
  syncSceneClipsToTimeline
});

const reviseStoryboardClip: CapabilityExport = {
  spec: reviseStoryboardClipSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;

    const instruction = String(params["instruction"] ?? "").trim();
    if (!instruction) return { error: "instruction is required." };

    const shot = findShot(doc.shots, String(params["target"] ?? ""));
    if (!shot) {
      return {
        error: `No shot matches "${String(params["target"])}". Call get_storyboard to list shot ids.`
      };
    }
    if (shot.production?.media_strategy === "still_motion_graphics") {
      return { error: `Shot ${shot.id} is still_motion_graphics; video revision is forbidden.` };
    }
    try {
      assertProductionGenerationAllowed(shot.production, "video_to_video");
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    if (!shot.clip) {
      return {
        error: "Shot has no clip to revise. Run render_storyboard_clips first."
      };
    }

    const model = resolveModel(
      params,
      doc.videoModel,
      "clip",
      "video_to_video"
    );
    if (isToolError(model)) return model;

    const { loadMediaRefBytes } = await import("@nodetool-ai/runtime");
    try {
      const compiled = compileMediaPresets(presetIdsSchema.parse(params["preset_ids"]), model.provider, model.model, "video_edit", instruction, presetCatalog());
      const source = await loadMediaRefBytes(shot.clip, context);
      if (!source || source.length === 0) {
        return {
          error: "The shot's clip could not be read back from storage."
        };
      }
      const current = await loadBoard(run, row.id);
      if (isToolError(current)) return current;
      const currentShot = current.doc.shots.find((value) => value.id === shot.id);
      if (!currentShot) return { error: `Shot ${shot.id} no longer exists.` };
      assertProductionGenerationAllowed(currentShot.production, "video_to_video");
      const saved = await renderMedia(
        context,
        {
          provider: model.provider,
          capability: "video_to_video",
          model: model.model,
          params: { ...mediaPresetSettings(compiled, "video_edit"), video: source, prompt: compiled.prompt }
        },
        `shot-${shot.index + 1}-revision`,
        "video/mp4"
      );
      if (isToolError(saved)) return saved;

      const clip = renderedVideoRef(saved);
      const updated = await patchShot(row.id, shot.id, (current) => {
        const versions =
          current.clip_versions ?? (current.clip ? [current.clip] : []);
        return {
          ...current,
          clip,
          clip_versions: [...versions, clip],
          status: "rendered"
        };
      });
      if (isToolError(updated)) return updated;
      return {
        ok: true,
        shot_id: shot.id,
        index: shot.index,
        asset_id: saved.assetId,
        asset_uri: saved.uri,
        generation_id: saved.generationId,
        status: updated.status
      };
    } catch (e) {
      return { error: `video_to_video failed: ${errorMessage(e)}` };
    }
  }
};

const editStoryboardClipRange: CapabilityExport = editClipRangeCapability({
  loadBoard,
  findShot,
  patchShot,
  renderMedia,
  syncTimeline: syncRenderedClipsToTimeline
});

// ---------------------------------------------------------------------------
// assemble_storyboard_timeline
// ---------------------------------------------------------------------------

const assembleStoryboardTimeline: CapabilityExport = {
  spec: assembleStoryboardTimelineSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;

    const { Storyboard, TimelineSequence } =
      await import("@nodetool-ai/models");
    const {
      buildLinkedTimeline,
      buildStoryboardTimeline,
      foreignTimelineParts,
      assertStoryboardReassemblyAllowed,
      frameSizeForAspect
    } = await import("@nodetool-ai/timeline");

    // A board that links a script is cut against the words: shot lengths come
    // from the takes and every voiced line gets its own clip. A link pointing
    // at a script that is gone is a warning, not a failure — the board still
    // assembles on its own (design §1.3).
    const scriptId = doc.screenplay?.script_id ?? null;
    const script = scriptId
      ? await loadLinkedAssemblyScript(scriptId, context.userId)
      : null;
    const warnings: string[] = [];
    if (scriptId && !script) {
      warnings.push(
        `Script ${scriptId} is linked but could not be loaded, so the board was assembled on its own.`
      );
    }

    const measuredShots = await measureStoryboardSources(doc.shots, context);

    const assembled = script
      ? buildLinkedTimeline({
          boardId: row.id,
          shots: measuredShots,
          musicPrompt: doc.screenplay?.music_prompt,
          script
        })
      : buildStoryboardTimeline({
          boardId: row.id,
          shots: measuredShots,
          narration: doc.screenplay?.narration,
          musicPrompt: doc.screenplay?.music_prompt
        });
    const skippedLineIds =
      "skippedLineIds" in assembled ? assembled.skippedLineIds : [];
    // A model returns the length it returns: shots directed at 1.5s come back
    // at 5.2s, and the cut plays all of it. Saying which shots came back off
    // the length they were directed at turns a film longer than the caller
    // planned into a decision they can make.
    if (assembled.retimedShots.length > 0) {
      const worst = assembled.retimedShots.reduce((a, b) =>
        Math.abs(b.directedMs - b.usedMs) > Math.abs(a.directedMs - a.usedMs)
          ? b
          : a
      );
      warnings.push(
        `${assembled.retimedShots.length} shot(s) run at their rendered length, not the length they were directed at — ` +
          `the largest difference is ${Math.round(Math.abs(worst.directedMs - worst.usedMs))}ms on shot ${worst.shotId} ` +
          `(${worst.usedMs}ms in the cut, ${worst.directedMs}ms directed). ` +
          `Re-render with a duration the model honours, or trim the clips in the timeline.`
      );
    }
    // A jointly assembled cut takes its lengths from the words, so a shot can
    // sit in a slot its footage does not fill: black under the voiceover, or a
    // render the cut never reaches the end of.
    if (assembled.trimmedShots.length > 0) {
      const worst = assembled.trimmedShots.reduce((a, b) =>
        Math.abs(b.sourceMs - b.usedMs) > Math.abs(a.sourceMs - a.usedMs)
          ? b
          : a
      );
      warnings.push(
        `${assembled.trimmedShots.length} shot(s) do not match their rendered footage — ` +
          `the longest gap is ${Math.round(Math.abs(worst.sourceMs - worst.usedMs))}ms on shot ${worst.shotId} ` +
          `(${worst.usedMs}ms in the cut, ${worst.sourceMs}ms rendered). ` +
          `Re-render those shots at the length their lines need.`
      );
    }
    if (assembled.durationMs === 0) {
      return {
        error:
          "No shot has an allowed still, video, or graphics source. Add graphics intent or use render_storyboard_stills / render_storyboard_clips where allowed by the shot production policy.",
        skipped_shot_ids: assembled.skippedShotIds,
        skipped_line_ids: skippedLineIds
      };
    }

    const { width, height } = frameSizeForAspect(doc.aspectRatio);
    const fps = Math.max(1, Math.min(Number(params["fps"]) || 30, 120));
    const name =
      isString(params["name"]) && params["name"] ? params["name"] : row.name;

    // Re-assembling replaces the board's existing cut rather than leaving a
    // trail of orphan sequences behind it — and rewrites only what this board
    // (and, when linked, this script) owns.
    const existing = row.timeline_id
      ? await TimelineSequence.findById(row.timeline_id)
      : null;
    const reuse =
      existing && existing.user_id === context.userId ? existing : null;

    if (!reuse) {
      const sequence = new TimelineSequence({
        user_id: context.userId,
        project_id: row.project_id,
        name
      });
      sequence.name = name;
      sequence.fps = fps;
      sequence.width = width;
      sequence.height = height;
      sequence.duration_ms = assembled.durationMs;
      sequence.fromDocument({
        tracks: assembled.tracks,
        clips: assembled.clips,
        markers: []
      });
      await sequence.save();

      if (row.timeline_id !== sequence.id) {
        await Storyboard.updateFieldsIfUnchanged(
          row.id,
          row.updated_at,
          { timeline_id: sequence.id },
          { ops: [{ tool: "set_link", input: { timeline_id: sequence.id } }] }
        );
      }

      const created: Record<string, unknown> = {
        ok: true,
        timeline_id: sequence.id,
        name: sequence.name,
        fps,
        width,
        height,
        duration_ms: assembled.durationMs,
        clip_count: assembled.clips.length,
        track_count: assembled.tracks.length,
        script_id: script ? scriptId : null,
        skipped_shot_ids: assembled.skippedShotIds,
        skipped_line_ids: skippedLineIds,
        trimmed_shots: assembled.trimmedShots,
        retimed_shots: assembled.retimedShots
      };
      if (warnings.length) {
        created.warnings = warnings;
      }
      return created;
    }

    // Re-assembling over an existing sequence is a CAS write carrying its
    // ops (S2.1): the foreign parts are re-read per attempt, and an open
    // editor merges the change instead of seeing the sequence as replaced.
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current =
        attempt === 0 ? reuse : await TimelineSequence.findById(reuse.id);
      if (!current || current.user_id !== context.userId) {
        return {
          error: `Timeline ${reuse.id} was deleted while assembling; create a new timeline by calling this again.`
        };
      }

      const previous = current.toDocument();
      assertStoryboardReassemblyAllowed(previous, row.id);
      const foreign = foreignTimelineParts(
        previous,
        (clip) =>
          clip.storyboardBoardId === row.id ||
          (!!scriptId && clip.scriptId === scriptId)
      );
      const tracks = [...assembled.tracks, ...foreign.tracks];
      const clips = [...assembled.clips, ...foreign.clips];
      const durationMs = clips.reduce(
        (end, clip) => Math.max(end, clip.startMs + clip.durationMs),
        assembled.durationMs
      );

      const nextDocument = {
        ...previous,
        tracks,
        clips,
        markers: previous.markers ?? []
      };
      const saved = await TimelineSequence.updateFieldsIfUnchanged(
        current.id,
        current.updated_at,
        {
          name,
          fps,
          width,
          height,
          duration_ms: durationMs,
          document: JSON.stringify(nextDocument)
        },
        {
          ops: [
            {
              tool: "assemble_storyboard_timeline",
              input: { storyboard_id: row.id }
            }
          ]
        }
      );
      if (!saved) continue;

      if (row.timeline_id !== current.id) {
        await Storyboard.updateFieldsIfUnchanged(
          row.id,
          row.updated_at,
          { timeline_id: current.id },
          { ops: [{ tool: "set_link", input: { timeline_id: current.id } }] }
        );
      }

      const result: Record<string, unknown> = {
        ok: true,
        timeline_id: current.id,
        name,
        fps,
        width,
        height,
        duration_ms: durationMs,
        clip_count: clips.length,
        track_count: tracks.length,
        script_id: script ? scriptId : null,
        skipped_shot_ids: assembled.skippedShotIds,
        skipped_line_ids: skippedLineIds,
        trimmed_shots: assembled.trimmedShots,
        retimed_shots: assembled.retimedShots
      };
      if (warnings.length) {
        result.warnings = warnings;
      }
      return result;
    }

    return {
      error: `Timeline ${reuse.id} is being modified concurrently; the assembly finished but could not be saved. Retry the call.`
    };
  }
};

// ---------------------------------------------------------------------------
// edit_storyboard
// ---------------------------------------------------------------------------
//
// The render capabilities above fill a board in; this one shapes it. Adding,
// rewriting and reordering shots was browser-only — the `ui_storyboard_*` tools
// round-trip into the open editor's Zustand store — so an agent working
// headlessly could render a board it could not author.

/** Operations one call may apply, so a runaway script cannot rewrite a board. */
const MAX_BOARD_OPS = 60;

const BOARD_OPS = [
  "add_shot",
  "update_shot",
  "remove_shot",
  "reorder_shot",
  "move_shot",
  "duplicate_shot",
  "set_board",
  "set_setup",
  "set_beats",
  "add_beat",
  "update_beat",
  "remove_beat",
  "update_scene",
  "create_scene",
  "merge_scene",
  "set_style",
  "select_version",
  "delete_version",
  "add_keyframe_version",
  "edit_keyframe_svg"
] as const;

type BoardOpName = (typeof BOARD_OPS)[number];

/**
 * Op names an agent reaches for that mean one of {@link BOARD_OPS}.
 *
 * The browser tool that casts entities is `ui_storyboard_set_entities`, so a
 * script written against it calls `{op: "set_entities", entity_ids: [...]}`
 * here and was refused — the rejection listed the real ops without
 * saying which one takes `entity_ids`, and the caller had to go read the tool
 * catalogue mid-task. The alias resolves to the op that already does the work.
 */
const BOARD_OP_ALIASES: Readonly<Record<string, BoardOpName>> = {
  set_entities: "set_board",
  set_still: "add_keyframe_version",
  edit_still_svg: "edit_keyframe_svg",
  edit_svg: "edit_keyframe_svg",
  set_storyboard: "set_board",
  add_shots: "add_shot",
  edit_shot: "update_shot",
  delete_shot: "remove_shot",
  // `move_shot` used to alias `reorder_shot`. It is its own op now, and the
  // two coincide on a board with no scenes: one implicit group means a
  // position inside it is a board position.
  copy_shot: "duplicate_shot",
  set_scene: "update_scene",
  add_scene: "create_scene",
  set_setup_stage: "set_setup",
  set_beat_sheet: "set_beats",
  edit_beat: "update_beat",
  delete_beat: "remove_beat"
};

const isBoardOpName = (value: string): value is BoardOpName =>
  (BOARD_OPS as readonly string[]).includes(value);

/** The op a name selects, following {@link BOARD_OP_ALIASES}. */
export const resolveBoardOpName = (value: string): BoardOpName | null => {
  const name = value.trim();
  if (isBoardOpName(name)) return name;
  return BOARD_OP_ALIASES[name] ?? null;
};

interface ParsedBoardOp {
  op: BoardOpName;
  args: Record<string, unknown>;
}

function parseBoardOps(raw: unknown): ParsedBoardOp[] | ToolError {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      error:
        'ops must be a non-empty array of flat op objects. Each holds `op` and that op\'s fields side by side, and add_shot\'s `action` is the shot description as a string, e.g. [{"op": "add_shot", "action": "Wide of the lighthouse at dusk", "duration_seconds": 4}].'
    };
  }
  if (raw.length > MAX_BOARD_OPS) {
    return {
      error: `ops holds ${raw.length} entries; at most ${MAX_BOARD_OPS} per call.`
    };
  }
  const parsed: ParsedBoardOp[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) {
      return { error: `ops[${index}] must be an object.` };
    }
    const { op, ...args } = entry as Record<string, unknown>;
    const resolved = isString(op) ? resolveBoardOpName(op) : null;
    if (op === undefined) {
      // `{add_shot: {...}}` keys the op by name instead of writing `op`.
      const keyed = Object.keys(args).find((key) => resolveBoardOpName(key));
      return {
        error: keyed
          ? `ops[${index}] has no \`op\` field. Write {"op": "${keyed}", ...fields} with the fields beside \`op\`, not {"${keyed}": {...}}.`
          : `ops[${index}] has no \`op\` field. Each op is {"op": <name>, ...fields}; name is one of ${BOARD_OPS.join(", ")}.`
      };
    }
    if (!resolved) {
      return {
        error: `ops[${index}] names "${String(op)}"; expected one of ${BOARD_OPS.join(", ")}.`
      };
    }
    parsed.push({ op: resolved, args: withShotFieldsFlattened(resolved, args) });
  }
  return parsed;
}

/**
 * `{op: "add_shot", shot: {action, ...}}` nests the shot's fields the way a
 * shot record reads. When no nested field clashes with one beside `op`, lift
 * them up, which is what the op means.
 */
function withShotFieldsFlattened(
  op: BoardOpName,
  args: Record<string, unknown>
): Record<string, unknown> {
  if (op !== "add_shot" && op !== "update_shot") return args;
  const { shot, ...rest } = args;
  if (!isRecord(shot)) return args;
  if (Object.keys(shot).some((key) => key in rest)) return args;
  return { ...rest, ...shot };
}

/**
 * The params of an edit_storyboard call. One op written beside storyboard_id,
 * `{storyboard_id, op: "add_shot", action}`, is read as a one-op batch.
 */
function withSingleOp(
  params: Record<string, unknown>
): Record<string, unknown> {
  if (params["ops"] !== undefined || !isString(params["op"])) return params;
  const top: Record<string, unknown> = {};
  const op: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    const isTop =
      key === "storyboard_id" || key === "expected_revision" || key === "name";
    (isTop ? top : op)[key] = value;
  }
  return { ...top, ops: [op] };
}

/** Renumber `index` to the array order — the field the editor sorts on. */
function renumberShots(shots: Shot[]): Shot[] {
  return shots.map((shot, index) =>
    shot.index === index ? shot : { ...shot, index }
  );
}

// ── Scenes ──────────────────────────────────────────────────────────────────
// A scene has no order of its own: its position is the position of its first
// shot, and its shots are contiguous in `index` (PRD § 7.7.3). These mirror
// `web/src/lib/storyboard/sceneOrder.ts` and the store's `structural`, so a
// board edited headlessly and one edited in the browser end up the same shape.

/** The board's scenes. They live on the screenplay; the document reads them. */
function docScenes(doc: StoryboardDocument): Scene[] {
  return doc.screenplay?.scenes ?? [];
}

/**
 * A fresh id for a screenplay, scene or shot. A clock and a count are not
 * enough: ops in one batch run within the same millisecond, and a count
 * repeats after a remove or when two counts coincide.
 */
function newDocId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

/** Write scenes back, materializing a minimal screenplay when there is none. */
function setDocScenes(doc: StoryboardDocument, scenes: Scene[]): void {
  if (doc.screenplay) {
    doc.screenplay = { ...doc.screenplay, scenes };
    return;
  }
  if (scenes.length === 0) return;
  doc.screenplay = {
    type: "screenplay",
    id: newDocId("sp"),
    title: "",
    shots: [],
    scenes
  };
}

interface SceneGroup {
  sceneId: string | null;
  shots: Shot[];
}

/** Scenes in derived order, each with its shots. `null` is the implicit header. */
function sceneGroups(shots: readonly Shot[]): SceneGroup[] {
  const groups: SceneGroup[] = [];
  const byKey = new Map<string | null, SceneGroup>();
  for (const shot of [...shots].sort((a, b) => a.index - b.index)) {
    const key = shot.scene_id ?? null;
    let group = byKey.get(key);
    if (!group) {
      group = { sceneId: key, shots: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.shots.push(shot);
  }
  return groups;
}

/** Put a shot in a scene, or out of every scene when `sceneId` is null. */
function withScene(shot: Shot, sceneId: string | null): Shot {
  if ((shot.scene_id ?? null) === sceneId) return shot;
  const next = { ...shot };
  if (sceneId === null) {
    delete next.scene_id;
  } else {
    next.scene_id = sceneId;
  }
  return next;
}

/**
 * Finish a structural edit: collect each scene's shots into one run in the
 * order the board already renders them, renumber `0..n-1`, and drop every
 * scene no shot is in. The caller's array order is the intent, so it is
 * stamped before grouping.
 */
function applyStructural(doc: StoryboardDocument, shots: Shot[]): void {
  const proposed = renumberShots(shots);
  doc.shots = renumberShots(
    sceneGroups(proposed).flatMap((group) => group.shots)
  );
  const used = new Set(
    doc.shots.map((shot) => shot.scene_id).filter((id): id is string => !!id)
  );
  const scenes = docScenes(doc);
  const pruned = scenes.filter((scene) => used.has(scene.id));
  if (pruned.length !== scenes.length) {
    setDocScenes(doc, pruned);
  }
}

/**
 * The first scene-creating operation on a board with unscened shots puts them
 * all in one new scene, in index order (PRD § 7.7.3). Returns that scene's id,
 * or null when there was nothing unscened.
 */
function materializeLegacyScene(doc: StoryboardDocument): string | null {
  if (!doc.shots.some((shot) => !shot.scene_id)) return null;
  const scene: Scene = {
    type: "scene",
    id: newDocId("scene"),
    slugline: ""
  };
  doc.shots = doc.shots.map((shot) =>
    shot.scene_id ? shot : withScene(shot, scene.id)
  );
  setDocScenes(doc, [...docScenes(doc), scene]);
  return scene.id;
}

/** A blank planned shot. `index` is stamped by the reindex that follows. */
function blankShot(id: string, sceneId: string | null): Shot {
  const shot: Shot = {
    type: "shot",
    id,
    index: 0,
    action: "",
    status: "planned"
  };
  return sceneId === null ? shot : withScene(shot, sceneId);
}

/** A shot's stills or takes, oldest first, seeded from a legacy single ref. */
function versionList(
  shot: Shot,
  kind: "keyframe" | "clip"
): (KeyframeVersion | ClipVersion)[] {
  if (kind === "keyframe") {
    return shot.keyframe_versions ?? (shot.keyframe ? [shot.keyframe] : []);
  }
  return shot.clip_versions ?? (shot.clip ? [shot.clip] : []);
}

/** Read `kind` and a 0-based `version` off an op, refusing anything else. */
function readVersionTarget(
  shot: Shot,
  args: Record<string, unknown>
): {
  kind: "keyframe" | "clip";
  index: number;
  versions: (KeyframeVersion | ClipVersion)[];
} {
  const kind = String(args["kind"] ?? "keyframe");
  if (kind !== "keyframe" && kind !== "clip") {
    throw new Error('kind must be "keyframe" or "clip".');
  }
  const index = Number(args["version"] ?? args["index"]);
  const versions = versionList(shot, kind);
  if (!Number.isInteger(index) || index < 0 || index >= versions.length) {
    throw new Error(
      `version must be an integer in [0, ${Math.max(versions.length - 1, 0)}]; shot ${shot.id} holds ${versions.length} ${kind} version(s).`
    );
  }
  return { kind, index, versions };
}

const optionalString = (value: unknown): string | undefined =>
  isString(value) ? value : undefined;

/** The shot fields an edit may set, plus the two op-level keys. */
const SHOT_EDIT_FIELDS = new Set([
  "target",
  "index",
  "action",
  "slug",
  "camera",
  "look_preset_ids",
  "motion",
  "end_state",
  "sound",
  "graphics",
  "production",
  "dialogue",
  "narration",
  "notes",
  "duration_seconds",
  "duration_source",
  "render_mode",
  "entity_ids",
  "location_id",
  "covered_by",
  "scene_id",
  "after_shot_id"
]);

/** Fields a caller reaches for to attach media, which an edit cannot set. */
const SHOT_MEDIA_FIELDS = new Set([
  "clip",
  "clip_uri",
  "clip_asset",
  "video",
  "keyframe",
  "keyframe_uri",
  "still",
  "image",
  "status"
]);

/**
 * Refuse a field an edit does not set, instead of dropping it.
 *
 * `{op: "update_shot", target, clip: "asset://…"}` came back `applied: 1` and
 * changed nothing: the write reported success, `has_clip` stayed false, and
 * the session read that as the board rejecting its asset rather than as the
 * op ignoring a field it never had. An op that silently drops half its
 * arguments is indistinguishable from one that worked.
 */
function assertKnownShotFields(
  op: string,
  args: Record<string, unknown>
): void {
  const unknown = Object.keys(args).filter((key) => !SHOT_EDIT_FIELDS.has(key));
  if (unknown.length === 0) return;
  const media = unknown.filter((key) => SHOT_MEDIA_FIELDS.has(key));
  throw new Error(
    `${op} does not take ${unknown.map((k) => `\`${k}\``).join(", ")}. ` +
      (media.length > 0
        ? "A shot's still and clip are written by render_storyboard_stills / " +
          "render_storyboard_clips, not by an edit. "
        : "") +
      `Accepted: ${[...SHOT_EDIT_FIELDS].join(", ")}.`
  );
}

/** Targeted edits must identify a shot before index coercion can run. */
function shotTarget(args: Record<string, unknown>, op: string): string {
  const target = args["target"];
  if ("shot_id" in args ||
      !(isString(target) && target.trim() ||
        isNumber(target) && Number.isInteger(target) && target >= 0)) {
    throw new Error(`${op} requires target: a shot id, slug or non-negative 0-based index. Use target instead of shot_id.`);
  }
  return String(target).trim();
}

/** The board fields `set_board` may set. */
const BOARD_EDIT_FIELDS = new Set([
  "look_preset_ids",
  "brief",
  "style",
  "aspect_ratio",
  "entity_ids",
  "image_model",
  "video_model",
  "narration",
  "music_prompt",
  "motion_design"
]);

const screenplayDirection = z.object({
  narration: z.string().optional(),
  music_prompt: z.string().optional(),
  motion_design: storyboardMotionDesign.nullable().optional()
});

/**
 * The board-level twin of {@link assertKnownShotFields}.
 *
 * `set_board` used to keep whatever it was handed and act on the keys it knew,
 * so `{op: "set_board", image_model: …}` reported success and left the board's
 * model null — and the render then refused for want of a model the caller had
 * just set.
 */
function assertKnownBoardFields(args: Record<string, unknown>): void {
  const unknown = Object.keys(args).filter(
    (key) => !BOARD_EDIT_FIELDS.has(key)
  );
  if (unknown.length === 0) return;
  throw new Error(
    `set_board does not take ${unknown.map((k) => `\`${k}\``).join(", ")}. ` +
      `Accepted: ${[...BOARD_EDIT_FIELDS].join(", ")}.`
  );
}

/**
 * Read `covered_by` on an edit: which shot's clip holds this shot's picture,
 * and the window of it this shot uses.
 *
 * A model that renders a fixed 5.2s window covers several 1.5-2.2s beats in
 * one generation, and the clip lands on one shot. Before this the siblings had
 * no way to say so: they stayed `has_clip: false`, the board read as half
 * unrendered when the cut was locked, and the default clip selection offered
 * to generate them again. The covering shot must own its clip — a window
 * measured against a window has no source length behind it.
 */
function parseShotCoverage(
  shot: Shot,
  shots: readonly Shot[],
  value: unknown
): ShotCoverage | null {
  if (value === null) return null;
  const raw = isString(value) ? { shot_id: value } : value;
  if (!isRecord(raw)) {
    throw new Error(
      "covered_by must be {shot_id, start_seconds?, end_seconds?} or null. " +
        "A bare shot id is accepted and means the whole clip."
    );
  }
  const ref = raw["shot_id"] ?? raw["target"] ?? raw["shot"];
  if (!isString(ref) || ref.trim() === "") {
    throw new Error("covered_by needs a `shot_id` naming the covering shot.");
  }
  const cover = findShot([...shots], ref.trim());
  if (!cover) throw new Error(`covered_by names no shot: "${ref}".`);
  if (cover.id === shot.id) {
    throw new Error("A shot cannot cover itself.");
  }
  if (cover.covered_by) {
    throw new Error(
      `Shot ${cover.id} is itself covered by ${cover.covered_by.shot_id}; ` +
        "point at the shot that owns the clip."
    );
  }
  const seconds = (
    key: "start_seconds" | "end_seconds"
  ): number | undefined => {
    const given = raw[key];
    if (given === undefined || given === null) return undefined;
    const n = Number(given);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`covered_by.${key} must be a number of seconds >= 0.`);
    }
    return n;
  };
  const start = seconds("start_seconds");
  const end = seconds("end_seconds");
  if (start !== undefined && end !== undefined && end <= start) {
    throw new Error(
      `covered_by.end_seconds (${end}) must be after start_seconds (${start}).`
    );
  }
  const coverage: ShotCoverage = { shot_id: cover.id };
  if (start !== undefined) coverage.start_seconds = start;
  if (end !== undefined) coverage.end_seconds = end;
  return coverage;
}

/** The shot fields an edit may set. Media and status stay the render tools'. */
function applyShotFields(
  shot: Shot,
  args: Record<string, unknown>,
  shots: readonly Shot[] = []
): Shot {
  const next: Shot = { ...shot };
  if (args["action"] !== undefined) next.action = String(args["action"]);
  if (args["slug"] !== undefined) next.slug = String(args["slug"]);
  if (args["look_preset_ids"] !== undefined) {
    next.look_preset_ids = cameraPresetIdsSchema.parse(args["look_preset_ids"]);
  }
  if (args["camera"] !== undefined) {
    // A model often sends the camera as one sentence; keep it as structured
    // direction so the saved board stays loadable.
    const camera = normalizeCameraDirection(args["camera"]);
    if (camera) next.camera = camera;
    else delete next.camera;
  }
  if (next.camera?.preset_ids !== undefined) {
    cameraPresetIdsSchema.parse(next.camera.preset_ids);
  }
  if (args["motion"] !== undefined) next.motion = String(args["motion"]);
  for (const field of ["end_state", "sound"] as const) {
    const value = args[field];
    if (value === undefined) continue;
    if (value === null || String(value).trim() === "") {
      delete next[field];
    } else {
      next[field] = String(value);
    }
  }
  if (args["graphics"] !== undefined) {
    if (args["graphics"] === null) {
      delete next.graphics;
    } else {
      const parsed = storyboardShotGraphics.safeParse(args["graphics"]);
      if (!parsed.success) {
        throw new Error(
          `graphics must be a valid Storyboard graphics object: ${parsed.error.issues
            .map((issue) => issue.path.join(".") || issue.message)
            .join(", ")}.`
        );
      }
      next.graphics = parsed.data;
    }
  }
  if (args["production"] !== undefined) {
    if (args["production"] === null) {
      delete next.production;
    } else {
      const parsed = productionRequirement.safeParse(args["production"]);
      if (!parsed.success) {
        throw new Error(
          `production must be a valid production requirement: ${parsed.error.issues
            .map((issue) => issue.path.join(".") || issue.message)
            .join(", ")}.`
        );
      }
      next.production = parsed.data;
    }
  }
  if (args["dialogue"] !== undefined) next.dialogue = String(args["dialogue"]);
  if (args["narration"] !== undefined)
    next.narration = String(args["narration"]);
  if (args["notes"] !== undefined) next.notes = String(args["notes"]);
  if (args["duration_seconds"] !== undefined) {
    const seconds = Number(args["duration_seconds"]);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error("duration_seconds must be a positive number.");
    }
    next.duration_seconds = seconds;
  }
  if (args["duration_source"] !== undefined) {
    const source = String(args["duration_source"]);
    if (source !== "audio" && source !== "manual") {
      throw new Error('duration_source must be "audio" or "manual".');
    }
    next.duration_source = source;
  }
  if (args["render_mode"] !== undefined) {
    const mode = String(args["render_mode"]);
    if (mode !== "keyframe" && mode !== "direct" && mode !== "reference") {
      throw new Error(
        'render_mode must be "keyframe", "direct", or "reference".'
      );
    }
    next.render_mode = mode;
  }
  if (Array.isArray(args["entity_ids"])) {
    next.entity_ids = args["entity_ids"].map(String);
  }
  if (args["location_id"] !== undefined) {
    next.location_id = optionalString(args["location_id"]) ?? null;
  }
  if (args["scene_id"] !== undefined) {
    const sceneId = optionalString(args["scene_id"]);
    if (sceneId) {
      next.scene_id = sceneId;
    } else {
      delete next.scene_id;
    }
  }
  if (args["covered_by"] !== undefined) {
    const coverage = parseShotCoverage(next, shots, args["covered_by"]);
    next.covered_by = coverage;
    // Status is the render tools' to write, with one exception: coverage is
    // the only way a shot's picture arrives without a render, and a covered
    // shot left at `keyframe_ready` is the drift this field exists to remove.
    if (coverage) {
      next.status = "rendered";
    } else if (!next.clip) {
      next.status = next.keyframe ? "keyframe_ready" : "planned";
    }
  }
  return next;
}

interface BoardOpRecord {
  op: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/**
 * Apply one board operation. Returns its summary, or throws with the reason.
 *
 * `entities` is the resolved library `set_style` reads — the document holds
 * ids, and the kinds and descriptors live in the asset rows the caller loaded.
 */
function applyBoardOp(
  doc: StoryboardDocument,
  { op, args }: ParsedBoardOp,
  entities: readonly Entity[] = []
) {
  switch (op) {
    case "add_shot": {
      assertKnownShotFields("add_shot", args);
      if (isRecord(args["action"])) {
        throw new Error(
          "add_shot got an object for `action`. `action` is the shot description as a string, and the other shot fields sit beside `op`: " +
            '{"op": "add_shot", "action": "Wide of the lighthouse at dusk", "duration_seconds": 4}.'
        );
      }
      if (!isString(args["action"]) || args["action"].trim() === "") {
        throw new Error(
          `add_shot needs a non-empty \`action\` string describing the shot; got ${args["action"] === undefined ? "no `action`" : JSON.stringify(args["action"])}.`
        );
      }
      const shot = applyShotFields(
        {
          type: "shot",
          id: newDocId("shot"),
          index: doc.shots.length,
          action: "",
          status: "planned"
        },
        args,
        doc.shots
      );
      // An explicit anchor is the scene-safe insert: the new shot lands in
      // the anchor's scene, which a bare index cannot say.
      const anchorRef = optionalString(args["after_shot_id"]);
      if (anchorRef !== undefined) {
        const anchor = findShot(doc.shots, anchorRef);
        if (!anchor)
          throw new Error(`after_shot_id names no shot: "${anchorRef}".`);
        const ordered = [...doc.shots].sort((a, b) => a.index - b.index);
        const at = ordered.findIndex((s) => s.id === anchor.id) + 1;
        ordered.splice(at, 0, withScene(shot, anchor.scene_id ?? null));
        applyStructural(doc, ordered);
        return { id: shot.id, index: at };
      }
      const at = isNumber(args["index"])
        ? Math.max(0, Math.min(Math.trunc(args["index"]), doc.shots.length))
        : doc.shots.length;
      const shots = [...doc.shots];
      shots.splice(at, 0, shot);
      applyStructural(doc, shots);
      return { id: shot.id, index: at };
    }

    case "update_shot": {
      assertKnownShotFields("update_shot", args);
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const updated = applyShotFields(shot, args, doc.shots);
      doc.shots = doc.shots.map((s) => (s.id === shot.id ? updated : s));
      if (doc.beats && doc.beats.length > 0) {
        doc.beats = doc.beats.map((beat) => {
          if (beat.shot_id !== shot.id) return beat;
          const nextBeat: StoryboardBeat = { ...beat };
          if (args["action"] !== undefined) {
            nextBeat.line = updated.action;
          }
          if (args["slug"] !== undefined && updated.slug?.trim()) {
            nextBeat.label = updated.slug.trim();
          }
          if (args["duration_seconds"] !== undefined) {
            nextBeat.duration_seconds = updated.duration_seconds;
          }
          if (args["entity_ids"] !== undefined) {
            nextBeat.entity_ids = updated.entity_ids;
          }
          return nextBeat;
        });
      }
      return { id: updated.id, action: updated.action };
    }

    case "remove_shot": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      // Coverage pointing at a shot that is gone would read as a picture that
      // exists and assemble as nothing, so the dependents go back to needing
      // their own render.
      const uncovered = doc.shots
        .filter((s) => s.covered_by?.shot_id === shot.id)
        .map((s) => s.id);
      doc.shots = renumberShots(
        doc.shots
          .filter((s) => s.id !== shot.id)
          .map((s) =>
            s.covered_by?.shot_id === shot.id
              ? {
                  ...s,
                  covered_by: null,
                  status: s.keyframe ? "keyframe_ready" : "planned"
                }
              : s
          )
      );
      if (doc.beats && doc.beats.length > 0) {
        doc.beats = doc.beats.map((beat) =>
          beat.shot_id === shot.id ? { ...beat, shot_id: null } : beat
        );
      }
      return uncovered.length > 0
        ? { removed: shot.id, uncovered }
        : { removed: shot.id };
    }

    case "reorder_shot": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const to = Number(args["index"]);
      if (!Number.isInteger(to) || to < 0 || to >= doc.shots.length) {
        throw new Error(
          `reorder_shot needs an \`index\` in [0, ${doc.shots.length - 1}].`
        );
      }
      const ordered = [...doc.shots].sort((a, b) => a.index - b.index);
      const from = ordered.findIndex((s) => s.id === shot.id);
      const [moved] = ordered.splice(from, 1);
      ordered.splice(to, 0, moved);
      doc.shots = renumberShots(ordered);
      if (doc.beats && doc.beats.length > 0) {
        const shotPos = new Map(doc.shots.map((s, idx) => [s.id, idx]));
        const linkedSlots: number[] = [];
        const linkedBeats: StoryboardBeat[] = [];
        doc.beats.forEach((beat, pos) => {
          if (beat.shot_id && shotPos.has(beat.shot_id)) {
            linkedSlots.push(pos);
            linkedBeats.push(beat);
          }
        });
        linkedBeats.sort(
          (a, b) =>
            (shotPos.get(a.shot_id!) ?? 0) - (shotPos.get(b.shot_id!) ?? 0)
        );
        const reordered = [...doc.beats];
        linkedSlots.forEach((pos, idx) => {
          reordered[pos] = linkedBeats[idx];
        });
        doc.beats = reordered;
      }
      return { id: shot.id, index: to };
    }

    case "move_shot": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const seeded = materializeLegacyScene(doc);
      const moved = doc.shots.find((s) => s.id === shot.id) as Shot;
      const sceneGiven = args["scene_id"] !== undefined;
      const sceneId = sceneGiven
        ? (optionalString(args["scene_id"]) ?? null)
        : (moved.scene_id ?? seeded ?? null);
      if (sceneId !== null && !docScenes(doc).some((s) => s.id === sceneId)) {
        throw new Error(
          `move_shot names no scene on this board: "${sceneId}".`
        );
      }
      const position = Number(args["position"] ?? args["index"]);
      if (!Number.isInteger(position) || position < 0) {
        throw new Error(
          "move_shot needs a `position`: the 0-based place inside the target scene."
        );
      }
      const ordered = sceneGroups(doc.shots).flatMap((g) => g.shots);
      const from = ordered.findIndex((s) => s.id === moved.id);
      const rest = ordered.filter((s) => s.id !== moved.id);
      const run: number[] = [];
      rest.forEach((s, i) => {
        if ((s.scene_id ?? null) === sceneId) run.push(i);
      });
      // A target scene the move empties has no run to count from, so the shot
      // holds its place and only changes scene.
      const at =
        run.length > 0
          ? run[0] + Math.min(position, run.length)
          : Math.min(Math.max(from, 0), rest.length);
      applyStructural(doc, [
        ...rest.slice(0, at),
        withScene(moved, sceneId),
        ...rest.slice(at)
      ]);
      const landed = doc.shots.find((s) => s.id === moved.id) as Shot;
      return { id: landed.id, index: landed.index, scene_id: sceneId };
    }

    case "duplicate_shot": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const ordered = [...doc.shots].sort((a, b) => a.index - b.index);
      const at = ordered.findIndex((s) => s.id === shot.id);
      const copy: Shot = {
        ...shot,
        id: newDocId("shot"),
        // The copy covers no script line, so the link fields go with the
        // original and an ERT read off a line is now the user's own.
        duration_source: "manual"
      };
      delete copy.script_line_ids;
      delete copy.script_text_snapshot;
      delete copy.covered_by;
      ordered.splice(at + 1, 0, copy);
      applyStructural(doc, ordered);
      return { id: copy.id, index: at + 1, source: shot.id };
    }

    case "set_setup": {
      const unknown = Object.keys(args).filter(
        (key) => !["brief", "genre", "stage"].includes(key)
      );
      if (unknown.length > 0) {
        throw new Error(
          `set_setup does not take ${unknown.map((k) => `\`${k}\``).join(", ")}. Accepted: brief, genre, stage.`
        );
      }
      if (args["brief"] !== undefined) doc.brief = String(args["brief"]);
      if (args["genre"] !== undefined) doc.genre = String(args["genre"]);
      if (args["stage"] !== undefined) {
        const stage = String(args["stage"]);
        if (!SETUP_STAGES.includes(stage as StoryboardSetupStage)) {
          throw new Error(
            `stage must be one of ${SETUP_STAGES.join(", ")}; got "${stage}".`
          );
        }
        doc.setupStage = stage as StoryboardSetupStage;
      }
      return { brief: doc.brief, genre: doc.genre, stage: doc.setupStage };
    }

    case "set_beats": {
      const rawBeats = args["beats"];
      if (!Array.isArray(rawBeats)) {
        throw new Error(
          "set_beats requires a `beats` array of {label, line, duration_seconds?, entity_ids?, shot_id?}."
        );
      }
      const nextBeats: StoryboardBeat[] = rawBeats.map((entry, idx) =>
        normalizeStoryboardBeat(entry, idx, {
          generateId: () => newDocId("beat")
        })
      );
      doc.beats = nextBeats;
      return {
        beats: nextBeats.length,
        total_seconds: beatSheetTotalSeconds(nextBeats)
      };
    }

    case "add_beat": {
      const current = [...(doc.beats ?? [])];
      const rawIndex = args["index"];
      const insertAt =
        isNumber(rawIndex) && Number.isInteger(rawIndex)
          ? Math.max(0, Math.min(current.length, rawIndex))
          : current.length;
      const beat = normalizeStoryboardBeat(args, insertAt, {
        generateId: () => newDocId("beat")
      });
      current.splice(insertAt, 0, beat);
      doc.beats = current;
      return { id: beat.id, index: insertAt, label: beat.label };
    }

    case "update_beat": {
      const target = String(args["target"] ?? "").trim();
      const current = [...(doc.beats ?? [])];
      const idx = findBeatIndex(current, target);
      if (idx === -1) {
        throw new Error(
          `No beat matches "${target}". Call get_storyboard to list beat ids and indexes.`
        );
      }
      const existing = current[idx];
      const merged: Record<string, unknown> = {
        ...existing,
        ...(args["label"] !== undefined && { label: args["label"] }),
        ...(args["line"] !== undefined && { line: args["line"] }),
        ...(args["duration_seconds"] !== undefined && {
          duration_seconds: args["duration_seconds"]
        }),
        ...(args["durationSeconds"] !== undefined && {
          duration_seconds: args["durationSeconds"]
        }),
        ...(args["entity_ids"] !== undefined && {
          entity_ids: args["entity_ids"]
        }),
        ...(args["entityIds"] !== undefined && {
          entity_ids: args["entityIds"]
        }),
        ...(args["shot_id"] !== undefined && { shot_id: args["shot_id"] }),
        ...(args["shotId"] !== undefined && { shot_id: args["shotId"] })
      };
      const updated = normalizeStoryboardBeat(merged, idx, {
        generateId: () => existing.id
      });
      current[idx] = updated;
      doc.beats = current;
      if (updated.shot_id) {
        doc.shots = doc.shots.map((s) => {
          if (s.id !== updated.shot_id) return s;
          const nextShot: Shot = { ...s };
          if (args["line"] !== undefined) {
            nextShot.action = updated.line;
          }
          if (args["label"] !== undefined && updated.label.trim()) {
            nextShot.slug = updated.label.trim();
          }
          if (
            args["duration_seconds"] !== undefined ||
            args["durationSeconds"] !== undefined
          ) {
            nextShot.duration_seconds = updated.duration_seconds;
          }
          if (
            args["entity_ids"] !== undefined ||
            args["entityIds"] !== undefined
          ) {
            nextShot.entity_ids = updated.entity_ids;
          }
          return nextShot;
        });
      }
      return { id: updated.id, index: idx, label: updated.label };
    }

    case "remove_beat": {
      const target = String(args["target"] ?? "").trim();
      const current = [...(doc.beats ?? [])];
      const idx = findBeatIndex(current, target);
      if (idx === -1) {
        throw new Error(
          `No beat matches "${target}". Call get_storyboard to list beat ids and indexes.`
        );
      }
      const [removed] = current.splice(idx, 1);
      doc.beats = current;
      if (removed.shot_id) {
        const linked = doc.shots.find((s) => s.id === removed.shot_id);
        const hasMedia = Boolean(
          linked &&
            (linked.keyframe ||
              linked.clip ||
              (linked.keyframe_versions?.length ?? 0) > 0 ||
              (linked.clip_versions?.length ?? 0) > 0)
        );
        if (linked && !hasMedia) {
          doc.shots = renumberShots(
            doc.shots.filter((s) => s.id !== linked.id)
          );
        }
      }
      return { removed: removed.id, remaining: current.length };
    }

    case "update_scene": {
      const sceneId = String(args["scene_id"] ?? "");
      const scenes = docScenes(doc);
      const target = scenes.find((scene) => scene.id === sceneId);
      if (!target) {
        throw new Error(`No scene matches "${sceneId}".`);
      }
      const next: Scene = { ...target };
      if (args["slugline"] !== undefined)
        next.slugline = String(args["slugline"]);
      if (args["lighting"] !== undefined)
        next.lighting = String(args["lighting"]);
      setDocScenes(
        doc,
        scenes.map((scene) => (scene.id === sceneId ? next : scene))
      );
      return { id: next.id, slugline: next.slugline, lighting: next.lighting };
    }

    case "create_scene": {
      materializeLegacyScene(doc);
      const scene: Scene = {
        type: "scene",
        id: newDocId("scene"),
        slugline: optionalString(args["slugline"]) ?? ""
      };
      const groups = sceneGroups(doc.shots);
      const afterRef = optionalString(args["after_scene_id"]);
      const after = afterRef
        ? groups.findIndex((g) => g.sceneId === afterRef)
        : -1;
      if (afterRef && after === -1) {
        throw new Error(`after_scene_id names no scene: "${afterRef}".`);
      }
      const ordered = groups.flatMap((g) => g.shots);
      // Right after the last shot of `after_scene_id`, so the new scene lands
      // in the position its first shot's index gives it.
      const at =
        after === -1
          ? ordered.length
          : groups.slice(0, after + 1).reduce((n, g) => n + g.shots.length, 0);
      // A scene with no shot has no position, so it would neither render nor
      // survive the next operation: it opens holding one blank shot.
      const shotId = newDocId("shot");
      ordered.splice(at, 0, blankShot(shotId, scene.id));
      setDocScenes(doc, [...docScenes(doc), scene]);
      applyStructural(doc, ordered);
      return { id: scene.id, shot_id: shotId };
    }

    case "merge_scene": {
      const sceneId = String(args["scene_id"] ?? "");
      const groups = sceneGroups(doc.shots);
      const at = groups.findIndex((g) => g.sceneId === sceneId);
      if (at === -1) throw new Error(`No scene matches "${sceneId}".`);
      if (at === 0) {
        throw new Error(
          `Scene ${sceneId} is the first scene; there is nothing before it to merge into.`
        );
      }
      const into = groups[at - 1].sceneId;
      // The emptied scene is dropped by the reindex that follows.
      applyStructural(
        doc,
        groups.flatMap((g) =>
          g === groups[at] ? g.shots.map((s) => withScene(s, into)) : g.shots
        )
      );
      return { merged: sceneId, into };
    }

    case "set_style": {
      const entityId = optionalString(args["entity_id"]);
      if (entityId) {
        const chosen = entities.find((e) => e.id === entityId);
        if (!chosen) {
          throw new Error(
            `No entity "${entityId}" is in the library. Call list_entities, or pass \`style\` instead.`
          );
        }
        if (chosen.kind !== "style") {
          throw new Error(
            `Entity "${entityId}" is a ${chosen.kind}, not a style. Cast it with set_board's entity_ids.`
          );
        }
        const styleIds = new Set(
          entities.filter((e) => e.kind === "style").map((e) => e.id)
        );
        doc.style = chosen.descriptor;
        doc.entityIds = [
          ...(doc.entityIds ?? []).filter((id) => !styleIds.has(id)),
          entityId
        ];
        // A shot's explicit list is its whole selection, so a style missing
        // from it reads as an exclusion. Styles are board-wide.
        doc.shots = doc.shots.map((shot) => {
          if (!shot.entity_ids) return shot;
          return {
            ...shot,
            entity_ids: [
              ...shot.entity_ids.filter((id) => !styleIds.has(id)),
              entityId
            ]
          };
        });
        return {
          style: doc.style,
          style_entity_id: entityId,
          entity_ids: doc.entityIds
        };
      }
      const descriptor =
        optionalString(args["style"]) ?? optionalString(args["descriptor"]);
      if (descriptor === undefined) {
        throw new Error(
          "set_style needs an `entity_id` or a `style` descriptor."
        );
      }
      doc.style = descriptor;
      return { style: doc.style, style_entity_id: null };
    }

    case "select_version": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const { kind, index, versions } = readVersionTarget(shot, args);
      const chosen = versions[index];
      const updated: Shot =
        kind === "keyframe"
          ? {
              ...shot,
              keyframe: chosen as KeyframeVersion,
              keyframe_versions: versions as KeyframeVersion[]
            }
          : {
              ...shot,
              clip: chosen as ClipVersion,
              clip_versions: versions as ClipVersion[]
            };
      doc.shots = doc.shots.map((s) => (s.id === shot.id ? updated : s));
      return { id: shot.id, kind, version: index };
    }

    case "delete_version": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const { kind, index, versions } = readVersionTarget(shot, args);
      const remaining = versions.filter((_, i) => i !== index);
      const selected = kind === "keyframe" ? shot.keyframe : shot.clip;
      const refId = (v: { asset_id?: string | null; uri?: string } | null) =>
        v?.asset_id ?? v?.uri ?? "";
      const removedSelected =
        !!selected && refId(versions[index]) === refId(selected);
      // The next version at the same position becomes selected, or the last
      // one when the removed version was at the end.
      const next =
        remaining.length === 0
          ? null
          : removedSelected
            ? remaining[Math.min(index, remaining.length - 1)]
            : (selected ?? null);
      const updated: Shot = { ...shot };
      if (kind === "keyframe") {
        updated.keyframe = next as KeyframeVersion | null;
        updated.keyframe_versions = remaining as KeyframeVersion[];
        if (remaining.length === 0 && !updated.clip) updated.status = "planned";
      } else {
        updated.clip = next as ClipVersion | null;
        updated.clip_versions = remaining as ClipVersion[];
        if (remaining.length === 0) {
          updated.status = updated.keyframe ? "keyframe_ready" : "planned";
        }
      }
      doc.shots = doc.shots.map((s) => (s.id === shot.id ? updated : s));
      return { id: shot.id, kind, removed: index, remaining: remaining.length };
    }

    // `svg`, `sketch_id` and an SVG edit were turned into a stored asset
    // before the ops ran (`materializeStillSources`), so both ops land here
    // with an `asset_id`.
    case "add_keyframe_version":
    case "edit_keyframe_svg": {
      const target = shotTarget(args, op);
      const shot = findShot(doc.shots, target);
      if (!shot) throw new Error(`No shot matches "${target}".`);
      const assetId = optionalString(args["asset_id"]);
      if (!assetId) {
        throw new Error(
          "add_keyframe_version needs an `asset_id` naming a stored image."
        );
      }
      const keyframe: StillVersion = {
        type: "image",
        asset_id: assetId,
        uri: `asset://${assetId}`
      };
      // Provenance for a flip, an editor pass, a markup edit or a sketch
      // render. It carries no render record, so the still never reads stale.
      for (const field of STILL_PROVENANCE_FIELDS) {
        const value = optionalString(args[field]);
        if (value) keyframe[field] = value;
      }
      const versions = versionList(shot, "keyframe") as KeyframeVersion[];
      const updated: Shot = {
        ...shot,
        keyframe,
        keyframe_versions: [...versions, keyframe],
        status: shot.status === "planned" ? "keyframe_ready" : shot.status
      };
      doc.shots = doc.shots.map((s) => (s.id === shot.id ? updated : s));
      return { id: shot.id, asset_id: assetId, versions: versions.length + 1 };
    }

    case "set_board": {
      assertKnownBoardFields(args);
      const direction = screenplayDirection.safeParse(args);
      if (!direction.success) {
        throw new Error(
          "set_board has invalid screenplay direction: " +
            direction.error.issues
              .map(
                (issue) =>
                  `${issue.path.join(".") || "direction"}: ${issue.message}`
              )
              .join("; ")
        );
      }
      if (args["look_preset_ids"] !== undefined) {
        doc.look_preset_ids = cameraPresetIdsSchema.parse(
          args["look_preset_ids"]
        );
      }
      if (args["brief"] !== undefined) doc.brief = String(args["brief"]);
      if (args["style"] !== undefined) doc.style = String(args["style"]);
      if (args["aspect_ratio"] !== undefined) {
        // The editor sizes every still from this, and a value that is not a
        // ratio leaves its select blank and the media boxes with no height.
        if (!isAspectRatio(args["aspect_ratio"])) {
          throw new Error(
            `set_board aspect_ratio must be "W:H", such as "16:9"; got ${JSON.stringify(args["aspect_ratio"])}`
          );
        }
        doc.aspectRatio = args["aspect_ratio"].trim();
      }
      if (Array.isArray(args["entity_ids"])) {
        doc.entityIds = args["entity_ids"].map(String);
      }
      // The board's default models. Without these the only way to set one was
      // the editor, so a headless caller passed them here, saw the op succeed,
      // and then had `render_storyboard_stills` refuse for want of a model —
      // the keys were being dropped silently.
      const model = (key: "image_model" | "video_model") => {
        const value = args[key];
        if (value === null) return null;
        return isRecord(value) ? (value as Record<string, unknown>) : undefined;
      };
      const imageModel = model("image_model");
      if (args["image_model"] !== undefined) {
        if (imageModel === undefined) {
          throw new Error(
            "set_board: image_model must be a model object (use find_model) or null"
          );
        }
        doc.imageModel = imageModel;
      }
      const videoModel = model("video_model");
      if (args["video_model"] !== undefined) {
        if (videoModel === undefined) {
          throw new Error(
            "set_board: video_model must be a model object (use find_model) or null"
          );
        }
        doc.videoModel = videoModel;
      }
      if (
        args["narration"] !== undefined ||
        args["music_prompt"] !== undefined ||
        args["motion_design"] !== undefined
      ) {
        const needsScreenplay =
          args["narration"] !== undefined ||
          args["music_prompt"] !== undefined ||
          direction.data.motion_design !== null;
        if (needsScreenplay) {
          doc.screenplay = doc.screenplay ?? {
            type: "screenplay",
            id: newDocId("sp"),
            title: "",
            shots: []
          };
        }
        if (doc.screenplay && direction.data.narration !== undefined) {
          doc.screenplay.narration = direction.data.narration;
        }
        if (doc.screenplay && direction.data.music_prompt !== undefined) {
          doc.screenplay.music_prompt = direction.data.music_prompt;
        }
        if (doc.screenplay && direction.data.motion_design !== undefined) {
          if (direction.data.motion_design === null) {
            delete doc.screenplay.motion_design;
          } else {
            doc.screenplay.motion_design = direction.data.motion_design;
          }
        }
      }
      return {
        brief: doc.brief,
        style: doc.style,
        aspect_ratio: doc.aspectRatio,
        entity_ids: doc.entityIds,
        image_model: doc.imageModel,
        video_model: doc.videoModel,
        narration: doc.screenplay?.narration,
        music_prompt: doc.screenplay?.music_prompt,
        motion_design: doc.screenplay?.motion_design
      };
    }
  }
}

/**
 * The library `set_style` reads: the board's own cast, plus every entity a
 * `set_style` op names. The named one need not be cast yet — applying a preset
 * is how it gets cast.
 */
async function loadStyleEntities(
  run: CapabilityRun,
  doc: StoryboardDocument,
  ops: readonly ParsedBoardOp[]
): Promise<Entity[]> {
  const named = ops
    .filter((parsed) => parsed.op === "set_style")
    .map((parsed) => optionalString(parsed.args["entity_id"]))
    .filter((id): id is string => !!id);
  if (named.length === 0) return [];
  const cast = await loadBoardEntities(run.context, doc);
  const missing = named.filter((id) => !cast.some((e) => e.id === id));
  if (missing.length === 0) return cast;
  const extra = await loadBoardEntities(run.context, {
    ...doc,
    entityIds: missing
  });
  return [...cast, ...extra];
}

/** Resolve source refs before any edit writes. Guest IDs stay short, stored refs stay canonical. */
// ── Still sources ───────────────────────────────────────────────────────────

/** Provenance a still version may carry beside its image ref. */
const STILL_PROVENANCE_FIELDS = ["flip_of", "edited_from", "sketch_id"] as const;

type StillVersion = KeyframeVersion &
  Partial<Record<(typeof STILL_PROVENANCE_FIELDS)[number], string>>;

const SVG_STILL_MIME = "image/svg+xml";

/** Why `markup` cannot be a still, or null when it is a parsable SVG document. */
async function svgMarkupProblem(markup: string): Promise<string | null> {
  const text = markup.trim();
  const { isSvgBytes } = await import("@nodetool-ai/runtime");
  if (!text.startsWith("<") || !isSvgBytes(new TextEncoder().encode(text))) {
    return "`svg` must be a complete SVG document rooted at <svg>.";
  }
  const { XMLValidator } = await import("fast-xml-parser");
  const valid = XMLValidator.validate(text);
  return valid === true ? null : `The SVG does not parse: ${valid.err.msg}`;
}

/** Save SVG markup as an asset and answer its id. */
async function saveSvgStill(run: CapabilityRun, markup: string): Promise<string> {
  const problem = await svgMarkupProblem(markup);
  if (problem) throw new Error(problem);
  const { persistOutput } = await import("../tools/asset-persist.js");
  const saved = await persistOutput(
    run.context,
    new TextEncoder().encode(markup.trim()),
    { namePrefix: "storyboard-still", mime: SVG_STILL_MIME }
  );
  if (!saved.asset_id) {
    throw new Error("The SVG could not be saved as an asset.");
  }
  return saved.asset_id;
}

/**
 * Point an `add_keyframe_version` at a stored image. It names exactly one
 * source: `asset_id` (any image, SVG included), `svg` (markup, saved as an
 * SVG asset) or `sketch_id` (a sketch, rendered to PNG). The sketch id stays
 * on the version, so the still can be re-rendered after `edit_sketch`.
 */
async function stillFromSource(
  run: CapabilityRun,
  args: Record<string, unknown>
): Promise<void> {
  const given = (["asset_id", "svg", "sketch_id"] as const).filter(
    (key) => args[key] !== undefined && args[key] !== null && args[key] !== ""
  );
  if (given.length !== 1) {
    throw new Error(
      "add_keyframe_version takes exactly one of `asset_id` (a stored image, SVG included), `svg` (SVG markup) or `sketch_id` (a sketch, rendered to PNG)."
    );
  }
  const svg = args["svg"];
  if (svg !== undefined) {
    if (!isString(svg)) throw new Error("`svg` must be a string of SVG markup.");
    args["asset_id"] = await saveSvgStill(run, svg);
    delete args["svg"];
    return;
  }
  const sketchId = args["sketch_id"];
  if (sketchId !== undefined) {
    if (!isNonBlankString(sketchId)) {
      throw new Error("`sketch_id` must be a sketch id from list_sketches.");
    }
    const { renderSketch } = await import("./sketches.js");
    const rendered = (await renderSketch.impl(run, {
      image_document_id: sketchId
    })) as { error?: string; image?: { asset_id?: string } };
    if (isString(rendered.error)) throw new Error(rendered.error);
    const assetId = rendered.image?.asset_id;
    if (!assetId) {
      throw new Error(`Sketch ${sketchId} rendered, but the image could not be saved.`);
    }
    args["asset_id"] = assetId;
    return;
  }
  const assetId = args["asset_id"];
  const userId = run.context.userId;
  if (
    !isString(assetId) ||
    !userId ||
    !(isFullResourceId(assetId) || isShortResourceId(assetId))
  ) {
    return;
  }
  const { Asset } = await import("@nodetool-ai/models");
  const asset = await Asset.find(userId, assetId);
  if (asset && !asset.content_type.startsWith("image/")) {
    throw new Error(
      `Asset ${assetId} is ${asset.content_type}, not an image, so it cannot be a still.`
    );
  }
}

/**
 * Turn an `edit_keyframe_svg` into the still it adds: replace one exact
 * passage of the shot's selected SVG still and save the result as a new SVG
 * asset. The edited still becomes a new version, so the old one stays a take.
 */
async function editSvgStill(
  run: CapabilityRun,
  doc: StoryboardDocument,
  args: Record<string, unknown>
): Promise<void> {
  const target = shotTarget(args, "edit_keyframe_svg");
  const shot = findShot(doc.shots, target);
  if (!shot) throw new Error(`No shot matches "${target}".`);
  const still = shot.keyframe;
  if (!still) {
    throw new Error(
      `Shot "${target}" has no still to edit. Add one with add_keyframe_version {svg}.`
    );
  }
  const find = args["find"];
  const replace = args["replace"];
  if (!isNonBlankString(find) || !isString(replace)) {
    throw new Error(
      "edit_keyframe_svg needs `find` (an exact passage of the still's SVG) and `replace` (its new text, empty to delete it)."
    );
  }
  const { isSvgBytes, loadMediaRefBytes } = await import("@nodetool-ai/runtime");
  const bytes = await loadMediaRefBytes(still, run.context);
  if (!bytes || bytes.length === 0) {
    throw new Error(`The still of shot "${target}" could not be read.`);
  }
  if (!isSvgBytes(bytes)) {
    throw new Error(
      `The still of shot "${target}" is not an SVG, so it cannot be edited as markup. Replace it with add_keyframe_version {svg} or {sketch_id}.`
    );
  }
  const markup = new TextDecoder().decode(bytes);
  const at = markup.indexOf(find);
  if (at < 0) {
    throw new Error(
      "`find` does not occur in the still's SVG. Read it with read_asset and copy the passage exactly."
    );
  }
  if (markup.indexOf(find, at + 1) >= 0) {
    throw new Error(
      "`find` occurs more than once in the still's SVG. Include surrounding markup so it occurs exactly once."
    );
  }
  const edited = markup.slice(0, at) + replace + markup.slice(at + find.length);
  args["asset_id"] = await saveSvgStill(run, edited);
  if (still.asset_id) args["edited_from"] = still.asset_id;
  delete args["find"];
  delete args["replace"];
}

/**
 * Resolve every still source in an op script to a stored asset. A source
 * that fails is reported against its op, by index, and the op is skipped;
 * the rest of the script still runs.
 */
async function materializeStillSources(
  run: CapabilityRun,
  ops: readonly ParsedBoardOp[],
  doc: StoryboardDocument
): Promise<{ ops: ParsedBoardOp[]; errors: (string | undefined)[] }> {
  const resolved = structuredClone(ops) as ParsedBoardOp[];
  const errors: (string | undefined)[] = [];
  for (const [index, parsed] of resolved.entries()) {
    try {
      if (parsed.op === "add_keyframe_version") {
        await stillFromSource(run, parsed.args);
      } else if (parsed.op === "edit_keyframe_svg") {
        await editSvgStill(run, doc, parsed.args);
      }
    } catch (error) {
      errors[index] = error instanceof Error ? error.message : String(error);
    }
  }
  return { ops: resolved, errors };
}

async function resolveStoryboardEditSources(run: CapabilityRun, ops: readonly ParsedBoardOp[]): Promise<ParsedBoardOp[]> {
  const { Asset } = await import("@nodetool-ai/models");
  const canonical = new Map<string, string>();
  const resolve = async (id: string): Promise<string> => {
    if (!isFullResourceId(id) && !isShortResourceId(id)) { return id; }
    const cached = canonical.get(id);
    if (cached) { return cached; }
    const asset = run.context.userId ? await Asset.find(run.context.userId, id) : null;
    if (!asset) { throw new Error(`Source asset or entity ${id} is unavailable.`); }
    canonical.set(id, asset.id);
    return asset.id;
  };
  const resolved = structuredClone(ops) as ParsedBoardOp[];
  for (const {args} of resolved) {
    const references: Record<string, unknown>[] = [args];
    const graphics = args["graphics"];
    if (isRecord(graphics) && Array.isArray(graphics["elements"])) {
      references.push(...graphics["elements"].filter(isRecord));
    }
    const production = args["production"];
    if (isRecord(production) && Array.isArray(production["protected_inputs"])) {
      references.push(...production["protected_inputs"].filter(isRecord));
    }
    for (const reference of references) {
      for (const field of ["asset_id", "entity_id", "location_id"]) {
        const id = reference[field];
        if (isString(id)) { reference[field] = await resolve(id); }
      }
    }
    if (Array.isArray(args["entity_ids"])) {
      args["entity_ids"] = await Promise.all(
        args["entity_ids"].map(async (id) => (isString(id) ? resolve(id) : id))
      );
    }
  }
  return resolved;
}

const editStoryboard: CapabilityExport = {
  spec: editStoryboardSpec,
  impl: async (run, raw) => {
    const params = withSingleOp(raw);
    const name = parseRename(params["name"]);
    if (isToolError(name)) return name;
    return editWithRename({
      ops: params["ops"],
      name,
      idKey: "storyboard_id",
      applyOps: () => applyStoryboardEdit(run, params),
      rename: async (next) => {
        const board = await loadBoard(run, params["storyboard_id"]);
        if (isToolError(board)) return board;
        // With ops, the op script already checked expected_revision and bumped
        // the revision, so checking again here would refuse the call's own edit.
        const opsRan = params["ops"] !== undefined && params["ops"] !== null;
        if (
          !opsRan &&
          params["expected_revision"] !== undefined &&
          params["expected_revision"] !== board.row.revision
        ) {
          return boardRevisionConflict(
            "expected_revision",
            params["expected_revision"],
            board.row.revision
          );
        }
        const { Storyboard } = await import("@nodetool-ai/models");
        return renameOwned(Storyboard, {
          id: board.row.id,
          userId: run.context.userId,
          name: next,
          label: "Storyboard"
        });
      }
    });
  }
};

/** The op script of one edit_storyboard call, run and saved. */
async function applyStoryboardEdit(
  run: CapabilityRun,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const parsedOps = parseBoardOps(params["ops"]);
  if (isToolError(parsedOps)) return parsedOps;

  const { Storyboard } = await import("@nodetool-ai/models");

  // Stills given as markup, a sketch or an edit become assets once, before
  // the CAS loop, so a retried write does not save them twice.
  const initial = await loadBoard(run, params["storyboard_id"]);
  if (isToolError(initial)) return initial;
  if (params["expected_revision"] !== undefined && params["expected_revision"] !== initial.row.revision) {
    return boardRevisionConflict("expected_revision", params["expected_revision"], initial.row.revision);
  }
  const { ops, errors: sourceErrors } = await materializeStillSources(
    run,
    parsedOps,
    initial.doc
  );

  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;
    if (params["expected_revision"] !== undefined && params["expected_revision"] !== row.revision) {
      return boardRevisionConflict("expected_revision", params["expected_revision"], row.revision);
    }

    // A failing op is recorded and the script continues: stopping at the
    // first error hides every problem behind it.
    const records: BoardOpRecord[] = [];
    let sourceOps: ParsedBoardOp[];
    try { sourceOps = await resolveStoryboardEditSources(run, ops); }
    catch (error) { return {error: error instanceof Error ? error.message : String(error)}; }
    const entities = await loadStyleEntities(run, doc, sourceOps);
    const resolvedOps: { tool: string; input: Record<string, unknown> }[] =
      [];
    for (const [opIndex, parsed] of sourceOps.entries()) {
      // The open editor merges a markup edit as the still it adds.
      const mergeTool =
        parsed.op === "edit_keyframe_svg" ? "add_keyframe_version" : parsed.op;
      try {
        const sourceError = sourceErrors[opIndex];
        if (sourceError) throw new Error(sourceError);
        const result = applyBoardOp(doc, parsed, entities) as
          | Record<string, unknown>
          | undefined;
        records.push({
          op: parsed.op,
          ok: true,
          result
        });
        // Resolve non-id targets (index/slug) to the canonical shot id so
        // the merge adapter can attribute the write to the real unit.
        const canonicalId =
          typeof result?.["id"] === "string"
            ? (result["id"] as string)
            : typeof result?.["removed"] === "string"
              ? (result["removed"] as string)
              : undefined;
        if (
          canonicalId &&
          (parsed.op === "update_shot" ||
            parsed.op === "remove_shot" ||
            parsed.op === "reorder_shot" ||
            parsed.op === "move_shot" ||
            parsed.op === "select_version" ||
            parsed.op === "delete_version" ||
            mergeTool === "add_keyframe_version")
        ) {
          resolvedOps.push({
            tool: mergeTool,
            input: { ...parsed.args, target: canonicalId, id: canonicalId }
          });
        } else {
          resolvedOps.push({ tool: mergeTool, input: parsed.args });
        }
      } catch (e) {
        records.push({
          op: parsed.op,
          ok: false,
          error: e instanceof Error ? e.message : String(e)
        });
        resolvedOps.push({ tool: mergeTool, input: parsed.args });
      }
    }

    const failed = records.filter((record) => !record.ok);
    if (failed.length === records.length) {
      // Nothing changed, so nothing is saved and the revision stays put. A
      // write here would bump the revision and turn the caller's retry with
      // the old `expected_revision` into a false conflict.
      return {
        storyboard_id: row.id,
        updated_at: row.updated_at,
        revision: row.revision,
        applied: 0,
        failed: failed.length,
        saved: false,
        ops: records
      };
    }

    if (doc.screenplay) {
      doc.screenplay.shots = doc.shots;
    }
    // An asset of another project is stored as its copy in this one, in the
    // document and in the ops an open editor merges, and the op records
    // report the copy's id.
    const local = await localizeProjectAssets(run, row.project_id, {
      doc,
      ops: resolvedOps,
      records
    });
    if (isToolError(local)) return local;
    const saved = await Storyboard.updateFieldsIfUnchanged(
      row.id,
      row.updated_at,
      {
        document: JSON.stringify(local.value.doc)
      },
      // The ops ride on the write so an open editor can merge this change
      // per shot instead of treating the board as replaced.
      { ops: local.value.ops }
    );
    if (!saved) continue;

    return withCopiedAssets({
      storyboard_id: row.id,
      updated_at: saved.updated_at,
      revision: saved.revision,
      applied: records.length - failed.length,
      failed: failed.length,
      ops: local.value.records,
      shots: [...doc.shots]
        .sort((a, b) => a.index - b.index)
        .map((shot) => ({
          id: shot.id,
          index: shot.index,
          slug: shot.slug,
          action: shot.action,
          status: shot.status
        }))
    }, local.copies);
  }

  return {
    error: `Storyboard ${String(params["storyboard_id"])} is being modified concurrently; nothing was saved. Retry the call.`
  };
}

// ---------------------------------------------------------------------------
// derive_shot_from_clip
// ---------------------------------------------------------------------------

const DEFAULT_DERIVED_FRAMES = 3;

const formatSeconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/**
 * The headless twin of the editor's Derived shot section
 * (`useDeriveShotFromClip`): frames → assets → a shot after the source shot
 * → a clip following it on a new track above the source clip. The board is
 * written before the timeline, so a timeline conflict leaves the shot on the
 * board and says so.
 */
const deriveShotFromClip: CapabilityExport = {
  spec: deriveShotFromClipSpec,
  impl: async (run, params) => {
    const timelineId = params["timeline_id"];
    if (!isNonBlankString(timelineId)) {
      return {
        error: "timeline_id is required (use list_timelines to find one)."
      };
    }
    if (!isNonBlankString(params["clip_id"])) {
      return { error: "clip_id is required (a clip id or name)." };
    }
    const { MAX_DERIVED_FRAMES } = await import("@nodetool-ai/timeline");
    const frameCount =
      params["frame_count"] === undefined
        ? DEFAULT_DERIVED_FRAMES
        : params["frame_count"];
    if (
      !isNumber(frameCount) ||
      !Number.isInteger(frameCount) ||
      frameCount < 1 ||
      frameCount > MAX_DERIVED_FRAMES
    ) {
      return {
        error: `frame_count must be a whole number from 1 to ${MAX_DERIVED_FRAMES}.`
      };
    }
    const actionParam = params["action"];
    if (actionParam !== undefined && !isString(actionParam)) {
      return { error: "action must be a string." };
    }

    const { TimelineSequence, Storyboard } = await import(
      "@nodetool-ai/models"
    );
    const sequence = await TimelineSequence.findById(timelineId);
    if (!sequence || sequence.user_id !== run.context.userId) {
      return { error: `Timeline ${timelineId} was not found.` };
    }
    const { findDocumentClip, captureDerivedFrames, placeDerivedShotClip } =
      await import("./derive-shot.js");
    const source = findDocumentClip(
      sequence.toDocument().clips,
      params["clip_id"]
    );
    if (!source) {
      return {
        error: `No clip matching "${params["clip_id"]}" in timeline ${timelineId}.`
      };
    }
    const boardId = source.storyboardBoardId;
    const sourceShotId = source.storyboardShotId;
    if (!boardId || !sourceShotId) {
      return {
        error: `Clip "${source.name}" is not linked to a storyboard shot.`
      };
    }
    if (source.mediaType !== "video" || !source.currentAssetId) {
      return {
        error: "Reference frames come from a video clip with footage."
      };
    }
    const board = await loadBoard(run, boardId);
    if (isToolError(board)) return board;
    const sourceShot = board.doc.shots.find((shot) => shot.id === sourceShotId);
    if (!sourceShot) {
      return {
        error: `The shot clip "${source.name}" follows is no longer on its board.`
      };
    }

    const label = sourceShot.slug ?? `Shot ${sourceShot.index + 1}`;
    let frames: Awaited<ReturnType<typeof captureDerivedFrames>>;
    try {
      frames = await captureDerivedFrames(run.context, source, frameCount);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    const bindings: Array<{ kind: "style"; asset_id: string; label: string }> =
      [];
    for (const [index, frame] of frames.entries()) {
      const created = await run.context.createAsset({
        name: `${label}-frame-${index + 1}.png`,
        contentType: "image/png",
        content: frame.png
      });
      const assetId =
        isRecord(created) && isString(created["id"]) ? created["id"] : null;
      if (!assetId) {
        return { error: "A reference frame was saved without an asset id." };
      }
      bindings.push({
        kind: "style",
        asset_id: assetId,
        label: `${label} at ${formatSeconds(frame.sourceTimeMs)}`
      });
    }

    const action = actionParam?.trim() || sourceShot.action;
    const shotArgs: Record<string, unknown> = {
      after_shot_id: sourceShot.id,
      action,
      slug: `${label} (derived)`,
      duration_seconds: source.durationMs / 1000,
      duration_source: "manual",
      render_mode: "reference",
      production: {
        schema_version: 1,
        speech_mode: "none",
        requested_take_count: 1,
        reference_bindings: bindings
      }
    };
    if (sourceShot.camera !== undefined) shotArgs["camera"] = sourceShot.camera;
    if (sourceShot.motion !== undefined) shotArgs["motion"] = sourceShot.motion;
    if (sourceShot.entity_ids !== undefined) {
      shotArgs["entity_ids"] = sourceShot.entity_ids;
    }
    if (sourceShot.location_id !== undefined) {
      shotArgs["location_id"] = sourceShot.location_id;
    }

    let shot: Shot | undefined;
    for (let attempt = 0; attempt < CAS_ATTEMPTS && !shot; attempt++) {
      const current = await loadBoard(run, boardId);
      if (isToolError(current)) return current;
      const { row, doc } = current;
      let shotId: string;
      try {
        const added = applyBoardOp(doc, { op: "add_shot", args: shotArgs }) as {
          id: string;
        };
        shotId = added.id;
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error)
        };
      }
      const index = doc.shots.findIndex((candidate) => candidate.id === shotId);
      if (sourceShot.clip_model !== undefined) {
        doc.shots[index] = {
          ...doc.shots[index],
          clip_model: sourceShot.clip_model
        };
      }
      if (doc.screenplay) {
        doc.screenplay.shots = doc.shots;
      }
      const saved = await Storyboard.updateFieldsIfUnchanged(
        row.id,
        row.updated_at,
        { document: JSON.stringify(doc) },
        { ops: [{ tool: "add_shot", input: { ...shotArgs, id: shotId } }] }
      );
      if (saved) shot = doc.shots[index];
    }
    if (!shot) {
      return {
        error: `Storyboard ${boardId} is being modified concurrently; nothing was saved. Retry the call.`
      };
    }

    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current = await TimelineSequence.findById(timelineId);
      if (!current) break;
      const document = current.toDocument();
      const latest = document.clips.find((clip) => clip.id === source.id);
      if (!latest) break;
      const placed = placeDerivedShotClip(document, latest, {
        boardId,
        shotId: shot.id,
        name: shot.slug ?? "Derived shot"
      });
      const saved = await TimelineSequence.updateDocumentIfUnchanged(
        current.id,
        current.updated_at,
        { ...document, tracks: placed.tracks, clips: placed.clips },
        {
          ops: [
            {
              tool: "ui_timeline_add_track",
              input: { id: placed.trackId, type: "video" }
            },
            {
              tool: "ui_timeline_add_media_clip",
              input: { id: placed.clipId, track_id: placed.trackId }
            }
          ]
        }
      );
      if (saved) {
        return {
          storyboard_id: boardId,
          shot_id: shot.id,
          shot_index: shot.index,
          slug: shot.slug,
          reference_asset_ids: bindings.map((binding) => binding.asset_id),
          timeline_id: timelineId,
          track_id: placed.trackId,
          clip_id: placed.clipId,
          next:
            "Render the shot with render_storyboard_clips, targets " +
            `["${shot.id}"]. The clip plays the take once it lands.`
        };
      }
    }
    return {
      error:
        `Shot ${shot.id} was added to storyboard ${boardId}, but timeline ` +
        `${timelineId} changed or its source clip was removed, so no clip ` +
        "was placed. Add a clip for the shot with edit_timeline, or remove " +
        "the shot with edit_storyboard."
    };
  }
};

// ---------------------------------------------------------------------------
// direct_storyboard
// ---------------------------------------------------------------------------

const DEFAULT_DIRECTED_SHOTS = 6;

/**
 * The Director, headless. The browser runs the same three protocol functions
 * from `useDirectScreenplay`; keeping the prompt, the schema and the parse in
 * `@nodetool-ai/protocol` is what makes a board directed here and one directed
 * in the editor the same artifact.
 */
const directStoryboard: CapabilityExport = {
  spec: directStoryboardSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;

    const brief = doc.brief.trim();
    if (!brief) {
      return {
        error: `Storyboard ${row.id} has no brief, so there is nothing to direct. Write one with edit_storyboard's set_setup op.`
      };
    }
    if (doc.shots.length > 0 && params["redirect"] !== true) {
      return {
        error: `Storyboard ${row.id} already has ${doc.shots.length} shots. Pass redirect: true to run the Director over them again — retained shots keep their ids and their rendered media.`
      };
    }

    const model = resolveModel(
      params,
      doc.directorModel,
      "director",
      "generate_text"
    );
    if (isToolError(model)) return model;

    const {
      DIRECTOR_SYSTEM_PROMPT,
      SCREENPLAY_TOOL_DESCRIPTION,
      SCREENPLAY_TOOL_NAME,
      buildDirectorPrompt,
      buildScreenplaySchema,
      clampShotCount,
      fallbackScreenplay,
      parseScreenplay
    } = await import("@nodetool-ai/protocol");
    const { generateStructured } = await import("@nodetool-ai/runtime");

    const shotCount = clampShotCount(
      isNumber(params["shot_count"])
        ? params["shot_count"]
        : doc.beats && doc.beats.length > 0
          ? doc.beats.length
          : DEFAULT_DIRECTED_SHOTS
    );
    const aspectRatio = doc.aspectRatio || "16:9";
    // The cast reaches the model so the screenplay names entities by their
    // exact names, which is what activates them per shot.
    const entities = await loadBoardEntities(context, doc);
    const castLines = entities.map(
      (e) => `- ${e.name} (${e.kind})${e.descriptor ? `: ${e.descriptor}` : ""}`
    );
    const beatLines = (doc.beats ?? []).map((beat, idx, all) => {
      const tc = formatBeatTimecode(beatStartSeconds(all, idx));
      const dur = beat.duration_seconds ? ` (${beat.duration_seconds}s)` : "";
      return `- [${tc}] ${beat.label}${dur}: ${beat.line}`;
    });
    const genre = doc.genre.trim();
    const directedBrief = [
      brief,
      genre ? `Genre: ${genre}` : "",
      beatLines.length > 0
        ? `Beat sheet — follow this pacing and beat order:\n${beatLines.join("\n")}`
        : "",
      castLines.length > 0
        ? `Cast & ingredients — reference these by exact name in the shots:\n${castLines.join("\n")}`
        : ""
    ]
      .filter((part) => part !== "")
      .join("\n\n");

    const provider = await context.getProvider(model.provider);
    const raw = await generateStructured(provider, {
      model: model.model,
      maxTokens: 8192,
      messages: [
        { role: "system", content: DIRECTOR_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDirectorPrompt(
            directedBrief,
            doc.style,
            shotCount,
            aspectRatio
          )
        }
      ],
      toolName: SCREENPLAY_TOOL_NAME,
      toolDescription: SCREENPLAY_TOOL_DESCRIPTION,
      schema: buildScreenplaySchema(shotCount)
    });
    const parsed = raw
      ? parseScreenplay(raw, {
          shotCount,
          aspectRatio,
          genre: genre || undefined
        })
      : null;
    // No usable answer — a provider without tool support, or the fake provider
    // — falls back to placeholder shots derived from the brief, the same rule
    // the Director node and the editor apply. A provider error still throws.
    const screenplay =
      parsed && parsed.shots.length > 0
        ? parsed
        : fallbackScreenplay({
            brief,
            style: doc.style,
            shotCount,
            aspectRatio
          });

    const { Storyboard } = await import("@nodetool-ai/models");
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current = await loadBoard(run, row.id);
      if (isToolError(current)) return current;
      const next = current.doc;
      // A screenplay describes direction. Its media can predate renders made
      // while the Director ran, so a retained shot keeps its own.
      const existing = new Map(next.shots.map((shot) => [shot.id, shot]));
      next.shots = screenplay.shots.map((shot, index) => {
        const held = existing.get(shot.id);
        if (!held) return { ...shot, index };
        return {
          ...held,
          ...shot,
          index,
          graphics: held.graphics,
          production: held.production,
          keyframe: held.keyframe,
          keyframe_versions: held.keyframe_versions,
          clip: held.clip,
          clip_versions: held.clip_versions,
          covered_by: held.covered_by,
          status: held.status
        };
      });
      const previousMotionDesign = next.screenplay?.motion_design;
      next.screenplay = { ...screenplay, shots: next.shots };
      if (previousMotionDesign !== undefined) {
        next.screenplay.motion_design = previousMotionDesign;
      }
      next.style = screenplay.style_bible ?? next.style;
      // The board's ratio was the Director's input. An answer whose ratio is
      // not "W:H" (the fake provider's "fake") does not replace it.
      if (isAspectRatio(screenplay.aspect_ratio)) {
        next.aspectRatio = screenplay.aspect_ratio.trim();
      } else {
        next.screenplay.aspect_ratio = next.aspectRatio;
      }
      if (screenplay.genre) next.genre = screenplay.genre;
      if (next.beats && next.beats.length > 0) {
        next.beats = linkBeatsToShots(next.beats, next.shots);
      }

      const saved = await Storyboard.updateFieldsIfUnchanged(
        current.row.id,
        current.row.updated_at,
        { document: JSON.stringify(next) }
      );
      if (!saved) continue;
      return {
        storyboard_id: current.row.id,
        updated_at: saved.updated_at,
        revision: saved.revision,
        title: screenplay.title,
        genre: next.genre,
        redirected: params["redirect"] === true,
        scenes: (screenplay.scenes ?? []).map((scene) => ({
          id: scene.id,
          slugline: scene.slugline,
          lighting: scene.lighting
        })),
        shots: next.shots.map((shot) => ({
          id: shot.id,
          index: shot.index,
          slug: shot.slug,
          action: shot.action,
          scene_id: shot.scene_id,
          status: shot.status,
          has_keyframe: !!shot.keyframe,
          has_clip: !!shot.clip
        }))
      };
    }

    return {
      error: `Storyboard ${row.id} is being modified concurrently; the screenplay was directed but could not be saved. Retry the call.`
    };
  }
};

// ---------------------------------------------------------------------------
// extract_script_from_storyboard
// ---------------------------------------------------------------------------
//
// The board is the consumer of the words: it projects line text into shots and
// reads take durations for timing. Extraction moves ownership of the words to a
// script resource and leaves the keys behind — `script_id` on the screenplay,
// `script_line_ids` and a text snapshot on each shot.

const extractScriptFromStoryboard: CapabilityExport = {
  spec: extractScriptFromStoryboardSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    const { row, doc } = board;

    const relink = params["relink"] === true;
    const screenplay = boardScreenplay(row, doc);
    const linkedScriptId = screenplay.script_id ?? null;
    if (linkedScriptId && !relink) {
      return {
        error: `Storyboard ${row.id} already links script ${linkedScriptId}. Pass relink: true to re-project the board's words onto that script.`
      };
    }

    const { extractScriptFromScreenplay, joinLineTexts, validateScriptLink } =
      await import("@nodetool-ai/protocol");
    const entities = await loadBoardEntities(context, doc);
    const extracted = extractScriptFromScreenplay(screenplay, entities);
    const lines = extracted.document.sections.flatMap((s) => s.lines);
    if (lines.length === 0) {
      return {
        error:
          "No shot on this board carries dialogue or narration, so there is nothing to extract. Write the words with edit_storyboard first."
      };
    }
    const textByLineId = new Map(lines.map((line) => [line.id, line.text]));

    /** Stamp the projection onto whatever shots the board holds right now. */
    const project = (shots: Shot[]): Shot[] =>
      shots.map((shot) => {
        const lineIds = extracted.lineIdsByShotId[shot.id];
        const next: Shot = { ...shot };
        if (!lineIds || lineIds.length === 0) {
          delete next.script_line_ids;
          delete next.script_text_snapshot;
          return next;
        }
        next.script_line_ids = lineIds;
        next.script_text_snapshot = joinLineTexts(
          lineIds.map((id) => textByLineId.get(id) ?? "")
        );
        return next;
      });

    // Bound as a namespace so the `Script` / `Storyboard` row types imported at
    // the top of this file stay visible here.
    const models = await import("@nodetool-ai/models");
    const document = JSON.stringify(extracted.document);

    // The link is stamped only after the row it names exists (design §7), so a
    // failed second write leaves an unlinked-but-valid pair rather than a
    // half-link no validation would accept.
    let scriptId: string;
    let reused = false;
    const existing =
      relink && linkedScriptId
        ? await models.Script.findById(linkedScriptId)
        : null;
    if (existing && existing.user_id === context.userId) {
      const saved = await models.Script.updateFieldsIfUnchanged(
        existing.id,
        existing.updated_at,
        { document }
      );
      if (!saved) {
        return {
          error: `Script ${existing.id} is being modified concurrently; nothing was written. Retry the call.`
        };
      }
      scriptId = saved.id;
      reused = true;
    } else {
      const name =
        isString(params["name"]) && params["name"]
          ? (params["name"] as string)
          : `${row.name} script`;
      const created = await models.Script.create<Script>({
        user_id: context.userId,
        project_id: row.project_id,
        name,
        document
      });
      scriptId = created.id;
    }

    const validation = validateScriptLink(
      { ...screenplay, script_id: scriptId, shots: project(doc.shots) },
      extracted.document
    );
    if (validation.errors.length > 0) {
      return {
        error: `The projected link is invalid, so the board was left unlinked: ${validation.errors
          .map((issue) => issue.message)
          .join(" ")}`,
        script_id: scriptId
      };
    }

    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current = await models.Storyboard.findById(row.id);
      if (!current) return { error: `Storyboard ${row.id} was not found.` };
      const currentDoc = current.toDocument();
      const shots = project(currentDoc.shots);
      const saved = await models.Storyboard.updateFieldsIfUnchanged(
        current.id,
        current.updated_at,
        {
          document: JSON.stringify({
            ...currentDoc,
            shots,
            screenplay: {
              ...boardScreenplay(current, currentDoc),
              script_id: scriptId
            }
          })
        },
        { ops: [{ tool: "set_link", input: { script_id: scriptId } }] }
      );
      if (!saved) continue;

      // Last write, and only now that the board carries the forward link: the
      // back-pointer never names a board that failed to link (design §7).
      const stamped = await stampScriptStoryboardId(
        scriptId,
        current.id,
        context.userId
      );
      if (isToolError(stamped)) {
        return {
          error: `Storyboard ${current.id} links script ${scriptId}, but the script's back-pointer could not be written: ${stamped.error} The board is valid; the script reads as unlinked until this is retried with relink: true.`,
          storyboard_id: current.id,
          script_id: scriptId
        };
      }

      return {
        ok: true,
        storyboard_id: current.id,
        script_id: scriptId,
        relinked: reused,
        line_count: lines.length,
        cast_count: extracted.document.cast.length,
        linked_shot_ids: shots
          .filter((shot) => (shot.script_line_ids ?? []).length > 0)
          .map((shot) => shot.id),
        warnings: validation.warnings.map((issue) => issue.message)
      };
    }

    return {
      error: `Storyboard ${row.id} is being modified concurrently, so script ${scriptId} was written but the board could not be linked to it. Retry with relink: true.`,
      script_id: scriptId
    };
  }
};

/** Every storyboard capability, in the order the tool file declared them. */
/**
 * Delete a storyboard the caller owns.
 *
 * The ownership check and the version cascade are `Storyboard.deleteOwned`, the
 * same function the tRPC route calls — a delete is not a place for two copies
 * of one rule, and version rows outliving their document would be unreachable
 * garbage. Missing and not-yours are one answer.
 */
const deleteStoryboard: CapabilityExport = {
  spec: deleteStoryboardSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const id = String(params["storyboard_id"]);
    if (run.store !== undefined) {
      const deleteStoryboardFn = await requireCapabilityMethod(
        run,
        "deleteStoryboard"
      );
      const deleted = await deleteStoryboardFn({ userId, id });
      return deleted
        ? { storyboard_id: id, deleted: true }
        : { error: `Storyboard ${id} was not found, or it is not yours.` };
    }
    const { Storyboard } = await import("@nodetool-ai/models");
    const deleted = await Storyboard.deleteOwned(userId, id);
    return deleted
      ? { storyboard_id: id, deleted: true }
      : { error: `Storyboard ${id} was not found, or it is not yours.` };
  }
};
// ---------------------------------------------------------------------------
// get_storyboard_one_take / update_storyboard_one_take
// ---------------------------------------------------------------------------

/** Above this the providers that take one continuous clip refuse or truncate. */
const ONE_TAKE_MAX_SECONDS = 30;
/** The most reference images a one-take provider accepts. */
const ONE_TAKE_MAX_IMAGES = 9;

/** The document's `one_take`, which the models-layer type does not name yet. */
type OneTakeDoc = StoryboardDocument & { one_take?: OneTakeDirection };

const oneTakeUpdateInput = z.object({
  prompt: z.string().optional(),
  duration_seconds: z.number().positive().nullable().optional(),
  aspect_ratio: z.string().trim().min(1).nullable().optional(),
  resolution: z.string().trim().min(1).nullable().optional(),
  model: z
    .object({
      provider: z.string().trim().min(1),
      id: z.string().trim().min(1),
      name: z.string().optional()
    })
    .nullable()
    .optional(),
  reference_source: z.enum(["stills", "entities"]).nullable().optional(),
  shots: z
    .array(
      z.object({
        shot_id: z.string().trim().min(1),
        end_state: z.string().nullable().optional(),
        sound: z.string().nullable().optional()
      })
    )
    .optional()
});

/** The one-take render settings a call may set; null clears one. */
const ONE_TAKE_SETTINGS = [
  "duration_seconds",
  "aspect_ratio",
  "resolution",
  "model",
  "reference_source"
] as const;

/** The board's `videoModel` as a model ref, or null when it names none. */
function boardVideoModel(value: unknown): ShotModelRef | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = record["id"];
  const provider = record["provider"];
  if (typeof id !== "string" || id === "" || typeof provider !== "string" || provider === "") {
    return null;
  }
  const model: ShotModelRef = {
    id,
    provider: provider as ShotModelRef["provider"]
  };
  const name = record["name"];
  if (typeof name === "string") {
    model.name = name;
  }
  return model;
}

/** The shape both one-take capabilities return. */
async function oneTakeSummary(
  context: ProcessingContext,
  row: Storyboard,
  doc: OneTakeDoc
) {
  const compiled = compileOneTake({
    shots: doc.shots,
    oneTake: doc.one_take,
    entities: await loadBoardEntities(context, doc),
    scenes: doc.screenplay?.scenes,
    style: doc.style
  });
  const direction = doc.one_take;
  const settings = {
    duration_seconds: direction?.duration_seconds ?? null,
    aspect_ratio: direction?.aspect_ratio ?? null,
    resolution: direction?.resolution ?? null,
    model: direction?.model ?? null,
    reference_source: direction?.reference_source ?? null
  };
  const effective = {
    reference_source: compiled.reference_source,
    duration_seconds: compiled.duration_seconds,
    shot_total_seconds: compiled.shot_total_seconds,
    aspect_ratio: settings.aspect_ratio ?? doc.aspectRatio ?? null,
    resolution: settings.resolution,
    model: settings.model ?? boardVideoModel(doc.videoModel)
  };
  const warnings: string[] = [];
  if (!effective.model) {
    warnings.push(
      "No video model is chosen: set `model` here or the board's video model."
    );
  }
  if (compiled.duration_seconds > ONE_TAKE_MAX_SECONDS) {
    warnings.push(
      `The take runs ${compiled.duration_seconds}s, over the ${ONE_TAKE_MAX_SECONDS}s one-take limit.`
    );
  }
  if (compiled.references.length > ONE_TAKE_MAX_IMAGES) {
    warnings.push(
      `${compiled.references.length} reference images; one-take models accept at most ${ONE_TAKE_MAX_IMAGES}.`
    );
  }
  const byId = new Map(doc.shots.map((shot) => [shot.id, shot]));
  const withoutStill = compiled.steps
    .map((step) => byId.get(step.shot_id))
    .filter((shot): shot is Shot => !!shot && !shot.keyframe?.asset_id);
  if (compiled.reference_source === "entities") {
    if (compiled.references.length === 0) {
      warnings.push(
        "reference_source is entities, but no entity the shots use has a reference image: the take sends no image."
      );
    }
  } else if (withoutStill.length > 0) {
    warnings.push(
      `Shots without a still send no image: ${withoutStill
        .map((shot) => shot.slug?.trim() || shot.id)
        .join(", ")}.`
    );
  }
  return {
    storyboard_id: row.id,
    revision: row.revision,
    updated_at: row.updated_at,
    stored: doc.one_take !== undefined,
    prompt: doc.one_take?.prompt ?? "",
    compiled: compiled.compiled,
    full_prompt: compiled.prompt,
    references: compiled.references.map((reference, index) => ({
      image_number: index + 1,
      marker: `[Image ${index + 1}]`,
      ...reference
    })),
    steps: compiled.steps.map((step) => {
      const shot = byId.get(step.shot_id);
      return {
        shot_id: step.shot_id,
        index: shot?.index,
        slug: shot?.slug,
        start_seconds: step.start_seconds,
        end_seconds: step.end_seconds,
        end_state: shot?.end_state ?? null,
        sound: shot?.sound ?? null
      };
    }),
    duration_seconds: compiled.duration_seconds,
    settings,
    effective,
    warnings
  };
}

const getStoryboardOneTake: CapabilityExport = {
  spec: getStoryboardOneTakeSpec,
  impl: async (run, params) => {
    const board = await loadBoard(run, params["storyboard_id"]);
    if (isToolError(board)) return board;
    return oneTakeSummary(run.context, board.row, board.doc);
  }
};

const updateStoryboardOneTake: CapabilityExport = {
  spec: updateStoryboardOneTakeSpec,
  impl: async (run, params) => {
    const parsed = oneTakeUpdateInput.safeParse({
      prompt: params["prompt"],
      duration_seconds: params["duration_seconds"],
      aspect_ratio: params["aspect_ratio"],
      resolution: params["resolution"],
      model: params["model"],
      reference_source: params["reference_source"],
      shots: params["shots"]
    });
    if (!parsed.success) {
      return {
        error: parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
          .join("; ")
      };
    }
    const { prompt, shots: shotPatches } = parsed.data;
    const settingsGiven = ONE_TAKE_SETTINGS.filter(
      (key) => parsed.data[key] !== undefined
    );
    if (prompt === undefined && settingsGiven.length === 0 && !shotPatches) {
      return {
        error:
          "Pass prompt, duration_seconds, aspect_ratio, resolution, model, reference_source or shots to update."
      };
    }

    const { Storyboard } = await import("@nodetool-ai/models");

    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const board = await loadBoard(run, params["storyboard_id"]);
      if (isToolError(board)) return board;
      const { row } = board;
      const doc: OneTakeDoc = board.doc;
      if (
        params["expected_revision"] !== undefined &&
        params["expected_revision"] !== row.revision
      ) {
        return boardRevisionConflict(
          "expected_revision",
          params["expected_revision"],
          row.revision
        );
      }

      const ops: { tool: string; input: Record<string, unknown> }[] = [];
      if (prompt !== undefined || settingsGiven.length > 0) {
        const next: OneTakeDirection = {
          ...doc.one_take,
          prompt: prompt ?? doc.one_take?.prompt ?? ""
        };
        const { duration_seconds, aspect_ratio, resolution, model, reference_source } =
          parsed.data;
        if (reference_source !== undefined) next.reference_source = reference_source;
        if (duration_seconds !== undefined) next.duration_seconds = duration_seconds;
        if (aspect_ratio !== undefined) next.aspect_ratio = aspect_ratio;
        if (resolution !== undefined) next.resolution = resolution;
        if (model !== undefined) {
          next.model = model && {
            ...model,
            provider: model.provider as ShotModelRef["provider"]
          };
        }
        // A null clears the setting: store it absent, not null.
        for (const key of ONE_TAKE_SETTINGS) {
          if (next[key] === null) delete next[key];
        }
        doc.one_take = next;
        // Field-level, the way set_board is: an open editor takes the
        // direction whole.
        ops.push({ tool: "set_board", input: { one_take: doc.one_take } });
      }

      for (const patch of shotPatches ?? []) {
        const shot = findShot(doc.shots, patch.shot_id);
        if (!shot) {
          return {
            error: `No shot matches "${patch.shot_id}". Call get_storyboard for shot ids.`
          };
        }
        const next: Shot = { ...shot };
        for (const field of ["end_state", "sound"] as const) {
          const value = patch[field];
          if (value === undefined) continue;
          if (value === null || value.trim() === "") {
            delete next[field];
          } else {
            next[field] = value;
          }
        }
        doc.shots = doc.shots.map((s) => (s.id === shot.id ? next : s));
        ops.push({
          tool: "update_shot",
          input: { id: shot.id, target: shot.id }
        });
      }

      if (doc.screenplay) doc.screenplay.shots = doc.shots;
      const saved = await Storyboard.updateFieldsIfUnchanged(
        row.id,
        row.updated_at,
        { document: JSON.stringify(doc) },
        { ops }
      );
      if (!saved) continue;
      return oneTakeSummary(run.context, saved, doc);
    }
    return {
      error: `Storyboard ${String(params["storyboard_id"])} is being modified concurrently; nothing was saved. Retry the call.`
    };
  }
};

export const STORYBOARD_CAPABILITIES: readonly CapabilityExport[] = [
  finishStoryboard,
  layoutStoryboard,
  previewStoryboardDesign,
  listStoryboards,
  createStoryboard,
  getStoryboard,
  renderStoryboardStills,
  renderStoryboardClips,
  renderStoryboardSceneClips,
  reviseStoryboardClip,
  editStoryboardClipRange,
  assembleStoryboardTimeline,
  deriveShotFromClip,
  editStoryboard,
  directStoryboard,
  extractScriptFromStoryboard,
  deleteStoryboard,
  getStoryboardOneTake,
  updateStoryboardOneTake
];

export const module: CapabilityModule = {
  module: "storyboards",
  exports: STORYBOARD_CAPABILITIES
};

export {
  finishStoryboard,
  layoutStoryboard,
  previewStoryboardDesign,
  listStoryboards,
  createStoryboard,
  getStoryboard,
  renderStoryboardStills,
  renderStoryboardClips,
  renderStoryboardSceneClips,
  reviseStoryboardClip,
  editStoryboardClipRange,
  assembleStoryboardTimeline,
  deriveShotFromClip,
  editStoryboard,
  directStoryboard,
  extractScriptFromStoryboard,
  deleteStoryboard,
  getStoryboardOneTake,
  updateStoryboardOneTake
};
