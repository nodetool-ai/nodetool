/**
 * What a project is made of, and what it cost.
 *
 * A project row carries a name and nothing else, so the overview reads its
 * documents: one query per document table filtered on `project_id`, each row
 * reduced to what a card shows. Status is derived from the stored document
 * every time it is asked for — a board that gained a still is behind by
 * exactly one read, never by a stale counter nobody remembered to bump.
 *
 * Spend comes from the prediction ledger, filtered on the same project id.
 * Rows with no price are counted rather than summed as zero, so a total is a
 * lower bound the caller can say so about (the `nodetool costs` convention).
 */

import { and, desc, eq, like, lt, or, sql, type SQL } from "drizzle-orm";
import {
  effectiveAssetId,
  effectiveVoice,
  needsVoicing,
  currentTake,
  scriptLines
} from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";
import type {
  ScriptLine as ProtocolScriptLine,
  ScriptSection as ProtocolScriptSection,
  Speaker as ProtocolSpeaker
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import {
  ENTITY_METADATA_KEY,
  paceSpeed,
  readEntityMarker,
  type EntityMarker
} from "@nodetool-ai/protocol";
import { Application } from "./application.js";
import { getPortableDb } from "./db-runtime.js";
import { Game } from "./game.js";
import { projectScopeCondition } from "./project-scope.js";
import { assets } from "./schema/assets.js";
import {
  listProjectTextFiles,
  listProjectWorkflows,
  projectDocumentKinds,
  type ProjectDocumentKind
} from "./document-index.js";
import { ImageDocument, type ImageDocumentSummary } from "./image-document.js";
import { JsScript } from "./js-script.js";
import { Prediction, type ProjectSpendGroup } from "./prediction.js";
import { Script, type ScriptDocument } from "./script.js";
import { Storyboard, type StoryboardDocument } from "./storyboard.js";
import { TimelineSequence } from "./timeline-sequence.js";
import { Workflow, type WorkflowGraph } from "./workflow.js";
import {
  listDocumentFiles,
  type ProjectDocumentFile
} from "./document-file-state.js";

/**
 * The document kinds a project groups, spelled as the workspace tab type that
 * opens each one — `web`'s `WorkspaceTabType`, so a ref opens a tab with no
 * translation table in between.
 */
export type ProjectDocumentType =
  | "storyboard"
  | "script"
  | "timeline"
  | "sketch"
  | "application"
  | "jsscript"
  | "game";

/** One document in a project, as a tab-open needs it. */
export interface ProjectDocumentRef {
  type: ProjectDocumentType;
  /** The document id — what a tab's `ref` carries. */
  ref: string;
  name: string;
  updatedAt: string;
  /**
   * The document's file in the project folder, for a workflow or timeline
   * that has one. Absent for the other kinds.
   */
  file?: ProjectDocumentFile | null;
}

/**
 * A document in a project's list. The list holds the kinds a tab opens that
 * can be copied, plus workflows, whose files live in the folder too.
 */
export interface ProjectDocumentListEntry
  extends Omit<ProjectDocumentRef, "type"> {
  type: ProjectDocumentType | "workflow";
}

export interface StoryboardStatus {
  kind: "storyboard";
  shots: number;
  /** Shots with a selected still. */
  stills: number;
  /** Shots with a selected clip. */
  clips: number;
}

export interface ScriptStatus {
  kind: "script";
  lines: number;
  /** Lines whose current take matches their text and voice. */
  voiced: number;
  /** Lines with a take that drifted from the text or voice it was voiced from. */
  stale: number;
}

/**
 * A cut's size. Whether it has been *rendered* is not recorded anywhere on the
 * sequence row, so it is not reported — an omitted fact beats an invented one.
 */
export interface TimelineStatus {
  kind: "timeline";
  clips: number;
  durationMs: number;
}

export type ProjectDocumentStatus =
  | StoryboardStatus
  | ScriptStatus
  | TimelineStatus;

/**
 * A media locator a card can render — the stored `*Ref` shape, passed through
 * untouched. `asset://` is an identifier, not a URL, so the client resolves it.
 */
export interface ProjectThumbnail {
  uri?: string;
  asset_id?: string | null;
}

/** One line of a script card's opening excerpt. */
export interface ScriptPreviewLine {
  speaker: string;
  text: string;
  /** `voiced` matches its take; `stale` drifted from it; `draft` has none. */
  state: "voiced" | "stale" | "draft";
}

export interface ScriptPreview {
  kind: "script";
  lines: ScriptPreviewLine[];
}

export interface TimelinePreviewClip {
  startMs: number;
  durationMs: number;
}

const PREVIEW_TRACK_TYPES = [
  "video",
  "audio",
  "overlay",
  "subtitle",
  "midi"
] as const;

export type TimelinePreviewTrackType = (typeof PREVIEW_TRACK_TYPES)[number];

export interface TimelinePreviewTrack {
  type: TimelinePreviewTrackType;
  name: string;
  clips: TimelinePreviewClip[];
}

export interface TimelinePreview {
  kind: "timeline";
  /** Total span the bars are laid out against. */
  durationMs: number;
  /** Image and video assets spread over the cut. */
  frames: ProjectThumbnail[];
  tracks: TimelinePreviewTrack[];
}

/** The opening shots of a board that has no still yet. */
export interface StoryboardPreview {
  kind: "storyboard";
  shots: Array<{ text: string }>;
}

export interface WorkflowPreviewNode {
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A workflow's graph as boxes and connections. */
export interface WorkflowPreview {
  kind: "workflow";
  nodes: WorkflowPreviewNode[];
  /** Indexes into `nodes`. */
  edges: Array<{ source: number; target: number }>;
}

/** The first lines of a JS script. */
export interface CodePreview {
  kind: "code";
  lines: string[];
}

/**
 * What a document card draws when it has no stills. Sliced down to what a card
 * shows, so a card renders from the summary without fetching the document.
 */
export type ProjectDocumentPreview =
  | StoryboardPreview
  | ScriptPreview
  | TimelinePreview
  | WorkflowPreview
  | CodePreview;

/**
 * The kinds a project overview lists: every {@link ProjectDocumentKind}, the
 * same kinds the Documents panel lists. Workflows and text files are not
 * {@link ProjectDocumentType}s: copying a document into another project covers
 * neither.
 */
export type ProjectSummaryDocumentType = ProjectDocumentKind;

/** A document card: the tab-open ref, what it shows, and what it cost. */
export interface ProjectDocumentSummary extends Omit<ProjectDocumentRef, "type"> {
  type: ProjectSummaryDocumentType;
  status: ProjectDocumentStatus | null;
  /** Priced spend attributed to this document, in USD. */
  spendUsd: number;
  /** Calls attributed to it that no catalog priced. */
  unpricedCount: number;
  /** Stills the card montages, oldest shot first. Empty when there are none. */
  thumbnails: ProjectThumbnail[];
  /** What the card draws in place of stills. Null when there is nothing. */
  preview: ProjectDocumentPreview | null;
}

/**
 * One entity in a project: its whole marker, plus the id and timestamp its
 * asset row carries. Entities are tagged image assets rather than document
 * rows, so a card edits one in place instead of opening a tab — which is why
 * this is not a {@link ProjectDocumentSummary}, and why it carries the fields
 * that editor needs rather than only the ones the card draws.
 */
export interface ProjectEntitySummary extends EntityMarker {
  /** The entity's id, which is its asset id — also its reference image. */
  id: string;
  updatedAt: string;
}

/** What a run paid for, in the categories the spend bar is split by. */
export type SpendCategory = "stills" | "clips" | "voice" | "pipeline";

export interface CategorySpend {
  category: SpendCategory;
  usd: number;
  unpricedCount: number;
}

export interface ProjectSpend {
  /** Sum of every priced row. A lower bound when `unpricedCount` is non-zero. */
  totalUsd: number;
  unpricedCount: number;
  /**
   * True when the ledger read hit {@link LEDGER_CAP}, so rows exist that this
   * total does not include. Same convention as `unpricedCount`: the number is
   * a lower bound and says so, rather than reading as the whole spend.
   */
  partial: boolean;
  byCategory: CategorySpend[];
}

export interface ProjectSummary {
  documents: ProjectDocumentSummary[];
  /** True when a document table hit {@link DOCUMENTS_PER_TYPE}. */
  documentsPartial: boolean;
  /** The project's entities, newest first. */
  entities: ProjectEntitySummary[];
  /** True when the entity list hit {@link ENTITIES_PER_PROJECT}. */
  entitiesPartial: boolean;
  spend: ProjectSpend;
}

// ── Status ───────────────────────────────────────────────────────────────────

/** How many stills a card's montage shows — the overview's four-still strip. */
const MONTAGE_LIMIT = 4;

/** Opening lines a script card excerpts. */
const SCRIPT_PREVIEW_LINES = 4;

/** Tracks a cut's miniature draws, and clips per track. */
const TIMELINE_PREVIEW_TRACKS = 3;
const TIMELINE_PREVIEW_CLIPS = 16;

/** Shots an unrendered board shows, and characters per shot. */
const STORYBOARD_PREVIEW_SHOTS = 4;
const STORYBOARD_PREVIEW_CHARS = 120;

/** Nodes a workflow's miniature draws. */
const WORKFLOW_PREVIEW_NODES = 60;
/** The size of a node whose stored graph has none. */
const WORKFLOW_NODE_WIDTH = 280;
const WORKFLOW_NODE_HEIGHT = 160;

/** Lines a JS script card excerpts, and characters per line. */
const CODE_PREVIEW_LINES = 12;
const CODE_PREVIEW_CHARS = 80;

export function storyboardStatus(doc: StoryboardDocument): StoryboardStatus {
  return {
    kind: "storyboard",
    shots: doc.shots.length,
    stills: doc.shots.filter((shot) => shot.keyframe != null).length,
    clips: doc.shots.filter((shot) => shot.clip != null).length
  };
}

/** The first stills a board has rendered, for the card montage. */
export function storyboardThumbnails(
  doc: StoryboardDocument,
  limit = MONTAGE_LIMIT
): ProjectThumbnail[] {
  const stills: ProjectThumbnail[] = [];
  for (const shot of doc.shots) {
    if (stills.length >= limit) break;
    const keyframe = shot.keyframe;
    if (!keyframe) continue;
    stills.push({
      uri: keyframe.uri,
      asset_id: keyframe.asset_id ?? null
    });
  }
  return stills;
}

/** The opening shots of a board, or null when it has a still or no shots. */
export function storyboardPreview(
  doc: StoryboardDocument
): StoryboardPreview | null {
  if (doc.shots.length === 0 || doc.shots.some((shot) => shot.keyframe)) {
    return null;
  }
  return {
    kind: "storyboard",
    shots: doc.shots.slice(0, STORYBOARD_PREVIEW_SHOTS).map((shot) => ({
      text: (shot.action ?? "").slice(0, STORYBOARD_PREVIEW_CHARS)
    }))
  };
}

/** The pace speed a voicing of this script sends now, null for the default. */
const scriptSpeed = (doc: ScriptDocument): number | null =>
  paceSpeed(doc.setup?.pace) ?? null;

export function scriptStatus(doc: ScriptDocument): ScriptStatus {
  const cast = doc.cast as ProtocolSpeaker[];
  const speed = scriptSpeed(doc);
  const lines = scriptLines(doc.sections as ProtocolScriptSection[]);
  let voiced = 0;
  let stale = 0;
  for (const line of lines as ProtocolScriptLine[]) {
    if (!needsVoicing(line, effectiveVoice(line, cast), speed)) {
      voiced += 1;
    } else if (currentTake(line)) {
      stale += 1;
    }
  }
  return { kind: "script", lines: lines.length, voiced, stale };
}

/**
 * The script card's excerpt: its opening lines, each with the voicing state
 * the card's dot reads. Uses the same `needsVoicing` rule the status counts
 * do, so a line cannot be green in one place and amber in the other.
 */
export function scriptPreview(doc: ScriptDocument): ScriptPreview {
  const cast = doc.cast as ProtocolSpeaker[];
  const speed = scriptSpeed(doc);
  const nameOf = new Map(cast.map((speaker) => [speaker.id, speaker.name]));
  const lines = (
    scriptLines(doc.sections as ProtocolScriptSection[]) as ProtocolScriptLine[]
  ).slice(0, SCRIPT_PREVIEW_LINES);
  return {
    kind: "script",
    lines: lines.map((line) => ({
      speaker: (line.speakerId && nameOf.get(line.speakerId)) || "",
      text: line.text,
      state: !needsVoicing(line, effectiveVoice(line, cast), speed)
        ? "voiced"
        : currentTake(line)
          ? "stale"
          : "draft"
    }))
  };
}

/**
 * The cut's miniature: its first tracks with each clip reduced to where it
 * starts and how long it runs. Everything else a clip carries — media,
 * effects, bindings — is not what a 120px card draws.
 */
type PreviewTrackInput = {
  id: string;
  name?: string | null;
  type: string;
  index: number;
};

function isPreviewTrack(
  track: PreviewTrackInput
): track is PreviewTrackInput & { type: TimelinePreviewTrackType } {
  return (PREVIEW_TRACK_TYPES as readonly string[]).includes(track.type);
}

type PreviewClipInput = Pick<
  TimelineClip,
  "trackId" | "startMs" | "durationMs"
> &
  Partial<Pick<TimelineClip, "mediaType" | "status" | "currentAssetId">>;

/** Up to {@link MONTAGE_LIMIT} different pictures, spread evenly over the cut. */
function timelineFrames(clips: readonly PreviewClipInput[]): ProjectThumbnail[] {
  const assetIds = new Set<string>();
  for (const clip of [...clips].sort((a, b) => a.startMs - b.startMs)) {
    if (clip.mediaType !== "video" && clip.mediaType !== "image") continue;
    const assetId = effectiveAssetId(clip);
    if (assetId) assetIds.add(assetId);
  }
  const all = [...assetIds];
  const count = Math.min(all.length, MONTAGE_LIMIT);
  return Array.from({ length: count }, (_, i) => ({
    asset_id: all[Math.floor((i * all.length) / count)]!
  }));
}

export function timelinePreview(
  tracks: readonly PreviewTrackInput[],
  clips: readonly PreviewClipInput[],
  durationMs: number
): TimelinePreview {
  const ordered = tracks
    .filter(isPreviewTrack)
    .sort((a, b) => a.index - b.index)
    .slice(0, TIMELINE_PREVIEW_TRACKS);
  return {
    kind: "timeline",
    durationMs,
    frames: timelineFrames(clips),
    tracks: ordered.map((track) => ({
      type: track.type,
      name: track.name ?? "",
      clips: clips
        .filter((clip) => clip.trackId === track.id)
        .sort((a, b) => a.startMs - b.startMs)
        .slice(0, TIMELINE_PREVIEW_CLIPS)
        .map((clip) => ({
          startMs: clip.startMs,
          durationMs: clip.durationMs
        }))
    }))
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finite = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** Canvas furniture: a group frames other nodes and a comment runs nothing. */
const UNDRAWN_NODE_TYPES: ReadonlySet<unknown> = new Set([
  "nodetool.workflows.base_node.Group",
  "nodetool.workflows.base_node.Comment"
]);

/**
 * A workflow's miniature: each node's box and what connects to what. Null for
 * an empty graph.
 */
export function workflowPreview(
  graph: Pick<WorkflowGraph, "nodes" | "edges">
): WorkflowPreview | null {
  const position = (node: Record<string, unknown>) => {
    const ui = isRecord(node["ui_properties"]) ? node["ui_properties"] : {};
    const at = isRecord(ui["position"]) ? ui["position"] : {};
    return { ui, x: finite(at["x"], 0), y: finite(at["y"], 0) };
  };
  const byId = new Map(graph.nodes.map((node) => [node["id"], node]));
  const drawn = graph.nodes
    .filter((node) => !UNDRAWN_NODE_TYPES.has(node["type"]))
    .slice(0, WORKFLOW_PREVIEW_NODES);
  if (drawn.length === 0) return null;

  const indexOf = new Map(drawn.map((node, index) => [node["id"], index]));
  const nodes = drawn.map((node) => {
    const { ui, x, y } = position(node);
    // A node in a group stores its position relative to the group.
    const parent = node["parent_id"] ? byId.get(node["parent_id"]) : undefined;
    const origin = parent ? position(parent) : { x: 0, y: 0 };
    return {
      type: typeof node["type"] === "string" ? node["type"] : "",
      x: x + origin.x,
      y: y + origin.y,
      width: finite(ui["width"], WORKFLOW_NODE_WIDTH),
      height: finite(ui["height"], WORKFLOW_NODE_HEIGHT)
    };
  });
  const edges: WorkflowPreview["edges"] = [];
  for (const edge of graph.edges) {
    const source = indexOf.get(edge["source"]);
    const target = indexOf.get(edge["target"]);
    if (source !== undefined && target !== undefined) {
      edges.push({ source, target });
    }
  }
  return { kind: "workflow", nodes, edges };
}

/** The first lines of a JS script. Null for an empty body. */
export function codePreview(code: string): CodePreview | null {
  if (!code.trim()) return null;
  return {
    kind: "code",
    lines: code
      .trimStart()
      .split("\n", CODE_PREVIEW_LINES)
      .map((line) => line.trimEnd().slice(0, CODE_PREVIEW_CHARS))
  };
}

export function timelineStatus(
  clipCount: number,
  durationMs: number
): TimelineStatus {
  return { kind: "timeline", clips: clipCount, durationMs };
}

// ── Spend ────────────────────────────────────────────────────────────────────

const CAPABILITY_CATEGORY: Record<string, SpendCategory> = {
  text_to_image: "stills",
  image_to_image: "stills",
  inpainting: "stills",
  outpaint_image: "stills",
  upscale_image: "stills",
  remove_background: "stills",
  segment_image: "stills",
  relight_image: "stills",
  vectorize_image: "stills",
  svg_layering: "stills",
  video_to_image: "stills",
  layer_decomposition: "stills",
  dense_perception: "stills",
  text_to_video: "clips",
  image_to_video: "clips",
  reference_to_video: "clips",
  video_to_video: "clips",
  upscale_video: "clips",
  interpolate_video: "clips",
  outpaint_video: "clips",
  matte_video: "clips",
  lip_sync: "clips",
  text_to_speech: "voice",
  text_to_music: "voice",
  automatic_speech_recognition: "voice"
};

/** The fields of a ledger row the category is read off. */
export interface SpendRow {
  cost: number | null;
  /** The project document the charge belongs to, when the caller named one. */
  document_id?: string | null;
  node_type?: string | null;
  billing_unit?: string | null;
  metadata?: unknown;
}

const capabilityOf = (row: SpendRow): string | null => {
  const metadata = row.metadata;
  if (metadata && typeof metadata === "object") {
    // SAFETY: `metadata` is a non-null object; the assertion only declares
    // `capability` optional and `unknown`, and the read is re-checked below.
    const capability = (metadata as { capability?: unknown }).capability;
    if (typeof capability === "string" && capability.length > 0) {
      return capability;
    }
  }
  // An unpriced generation records its capability as the billing unit, since
  // no catalog answered with a real one.
  return row.billing_unit ?? null;
};

/**
 * Which slice of the spend bar a ledger row belongs to. A capability answers
 * directly; a node-reported charge that carries none is read off the node
 * type, which names its own medium. Everything else is pipeline — the LLM
 * calls that planned the work, and any node that spent without saying on what.
 */
export function spendCategory(row: SpendRow): SpendCategory {
  const capability = capabilityOf(row);
  const byCapability = capability
    ? CAPABILITY_CATEGORY[capability]
    : undefined;
  if (byCapability) return byCapability;

  const nodeType = (row.node_type ?? "").toLowerCase();
  if (nodeType.includes("video")) return "clips";
  if (nodeType.includes("image")) return "stills";
  if (nodeType.includes("speech") || nodeType.includes("audio")) return "voice";
  return "pipeline";
}

const CATEGORY_ORDER: SpendCategory[] = [
  "stills",
  "clips",
  "voice",
  "pipeline"
];

/**
 * Roll a project's ledger rows up into the bar's four segments. `partial` says
 * the caller's read was capped, so the totals are a lower bound.
 */
export function summarizeSpend(rows: SpendRow[], partial = false): ProjectSpend {
  const usd = new Map<SpendCategory, number>();
  const unpriced = new Map<SpendCategory, number>();
  for (const row of rows) {
    const category = spendCategory(row);
    if (row.cost == null) {
      unpriced.set(category, (unpriced.get(category) ?? 0) + 1);
    } else {
      usd.set(category, (usd.get(category) ?? 0) + row.cost);
    }
  }
  const byCategory = CATEGORY_ORDER.map((category) => ({
    category,
    usd: usd.get(category) ?? 0,
    unpricedCount: unpriced.get(category) ?? 0
  }));
  return {
    totalUsd: byCategory.reduce((sum, entry) => sum + entry.usd, 0),
    unpricedCount: byCategory.reduce(
      (sum, entry) => sum + entry.unpricedCount,
      0
    ),
    partial,
    byCategory
  };
}

// ── Entities ─────────────────────────────────────────────────────────────────

/**
 * Entities a project overview keeps. Exported so tests can drive the overflow
 * branch without writing 501 entity assets.
 */
export const ENTITIES_PER_PROJECT = 500;

/** Candidate rows read per page when scanning marked entity images. */
const ENTITY_SCAN_BATCH_SIZE = 500;

const ENTITY_MARKER_PATTERN = `%${JSON.stringify(ENTITY_METADATA_KEY).replace(/[\\%_]/g, "\\$&")}%`;

interface ProjectEntityRows {
  entities: ProjectEntitySummary[];
  partial: boolean;
}

/**
 * Collect up to `limit` valid entities in a project, newest first, reporting
 * whether more matching entities exist beyond `limit`.
 *
 * Filtering on the JSON marker pattern in SQL skips ordinary project images,
 * and cursor pagination handles any number of false-positive text matches
 * before applying the display bound to validated markers.
 */
async function loadProjectEntities(
  userId: string,
  projectId: string,
  limit = ENTITIES_PER_PROJECT,
  batchSizeOverride?: number
): Promise<ProjectEntityRows> {
  const maxEntities = Math.max(0, Math.trunc(limit));
  const batchSize = Math.max(
    1,
    batchSizeOverride ?? Math.min(Math.max(maxEntities + 1, 50), ENTITY_SCAN_BATCH_SIZE)
  );
  const db = getPortableDb();
  const baseConditions = [
    eq(assets.user_id, userId),
    projectScopeCondition(assets.project_id, userId, projectId),
    like(assets.content_type, "image%"),
    sql`${assets.metadata} LIKE ${ENTITY_MARKER_PATTERN} ESCAPE '\\'`
  ];

  const entities: ProjectEntitySummary[] = [];
  let cursor: { updatedAt: string; id: string } | null = null;

  for (;;) {
    const where: SQL | undefined = cursor
      ? and(
          ...baseConditions,
          or(
            lt(assets.updated_at, cursor.updatedAt),
            and(eq(assets.updated_at, cursor.updatedAt), lt(assets.id, cursor.id))
          )!
        )
      : and(...baseConditions);
    const rows: Array<{
      id: string;
      metadata: Record<string, unknown> | null;
      updated_at: string;
    }> = await db
      .select({
        id: assets.id,
        metadata: assets.metadata,
        updated_at: assets.updated_at
      })
      .from(assets)
      .where(where)
      .orderBy(desc(assets.updated_at), desc(assets.id))
      .limit(batchSize);

    for (const row of rows) {
      const marker = readEntityMarker(row.metadata);
      if (!marker) continue;
      if (entities.length >= maxEntities) {
        return { entities, partial: true };
      }
      entities.push({ ...marker, id: row.id, updatedAt: row.updated_at });
    }
    if (rows.length < batchSize) break;
    const last = rows[rows.length - 1]!;
    cursor = { updatedAt: last.updated_at, id: last.id };
  }

  return { entities, partial: false };
}

/** Every entity filed under this project, newest first. */
export async function listProjectEntities(
  userId: string,
  projectId: string,
  limit = ENTITIES_PER_PROJECT
): Promise<ProjectEntitySummary[]> {
  const { entities } = await loadProjectEntities(userId, projectId, limit);
  return entities;
}

// ── Gathering ────────────────────────────────────────────────────────────────

interface ProjectDocumentRows {
  storyboards: Storyboard[];
  scripts: Script[];
  timelines: TimelineSequence[];
  sketches: ImageDocumentSummary[];
  applications: Application[];
  jsScripts: JsScript[];
  games: Game[];
  workflows: Array<{ id: string; name: string; updated_at: string }>;
  textFiles: Array<{ id: string; name: string; updated_at: string }>;
  /** True when any table filled its cap, so documents are missing from these. */
  partial: boolean;
}

/**
 * Documents read per table. The per-table default is 50, which silently drops
 * the 51st document of a kind; 200 is what a project overview can draw, and
 * hitting it is reported rather than swallowed.
 *
 * Exported so a test can drive the overflow branch without writing 201
 * documents of every kind.
 */
export const DOCUMENTS_PER_TYPE = 200;

/**
 * Ledger rows a project rollup reads. Hitting it makes the total a lower bound.
 * Exported for the same reason as {@link DOCUMENTS_PER_TYPE}.
 */
export const LEDGER_CAP = 20_000;

/** The caps a rollup reads with. Injectable so the overflow branches are testable. */
export interface ProjectSummaryLimits {
  documentsPerType?: number;
  entitiesLimit?: number;
  ledgerCap?: number;
}

/**
 * One query per document table — the tables share only the column, so there is
 * no join to make here. Each is asked for one row more than it keeps, so a
 * table that ran out of room says so instead of looking complete.
 */
async function loadProjectDocuments(
  userId: string,
  projectId: string,
  documentsPerType = DOCUMENTS_PER_TYPE
): Promise<ProjectDocumentRows> {
  const cap = documentsPerType + 1;
  const [
    storyboards,
    scripts,
    timelines,
    sketches,
    applications,
    jsScripts,
    games,
    workflows,
    textFiles
  ] = await Promise.all([
      Storyboard.listByProject(projectId, userId, cap),
      Script.listByProject(projectId, userId, cap),
      TimelineSequence.listByProject(projectId, userId, cap),
      ImageDocument.listSummariesByProject(projectId, userId, cap),
      Application.listByProject(projectId, userId, cap),
      JsScript.listByProject(projectId, userId, cap),
      Game.listByProject(userId, projectId),
      listProjectWorkflows(userId, projectId, cap),
      listProjectTextFiles(userId, projectId, cap)
    ]);
  const overflowed =
    storyboards.length > documentsPerType ||
    scripts.length > documentsPerType ||
    timelines.length > documentsPerType ||
    sketches.length > documentsPerType ||
    applications.length > documentsPerType ||
    jsScripts.length > documentsPerType ||
    games.length > documentsPerType ||
    workflows.length > documentsPerType ||
    textFiles.length > documentsPerType;
  const keep = <T>(rows: T[]): T[] => rows.slice(0, documentsPerType);
  return {
    storyboards: keep(storyboards),
    scripts: keep(scripts),
    timelines: keep(timelines),
    sketches: keep(sketches),
    applications: keep(applications),
    jsScripts: keep(jsScripts),
    games: keep(games),
    workflows: keep(workflows),
    textFiles: keep(textFiles),
    partial: overflowed
  };
}

const toRef = <T extends ProjectSummaryDocumentType = ProjectDocumentType>(
  type: T,
  row: { id: string; name: string; updated_at: string }
): Omit<ProjectDocumentRef, "type"> & { type: T } => ({
  type,
  ref: row.id,
  name: row.name,
  updatedAt: row.updated_at
});

const newestFirst = <T extends { updatedAt: string }>(refs: T[]): T[] =>
  refs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/**
 * Every document naming this project, newest first. A document that is a
 * file in the project folder carries the state of that file.
 */
export async function listProjectDocuments(
  userId: string,
  projectId: string
): Promise<ProjectDocumentListEntry[]> {
  const rows = await loadProjectDocuments(userId, projectId);
  const [
    workflowFiles,
    timelineFiles,
    storyboardFiles,
    scriptFiles,
    appFiles,
    jsScriptFiles,
    sketchFiles
  ] =
    await Promise.all([
    listDocumentFiles(
      "workflow",
      userId,
      rows.workflows.map((row) => row.id)
    ),
    listDocumentFiles(
      "timeline",
      userId,
      rows.timelines.map((row) => row.id)
    ),
    listDocumentFiles(
      "storyboard",
      userId,
      rows.storyboards.map((row) => row.id)
    ),
    listDocumentFiles(
      "script",
      userId,
      rows.scripts.map((row) => row.id)
    ),
    listDocumentFiles(
      "application",
      userId,
      rows.applications.map((row) => row.id)
    ),
    listDocumentFiles(
      "jsscript",
      userId,
      rows.jsScripts.map((row) => row.id)
    ),
    listDocumentFiles(
      "sketch",
      userId,
      rows.sketches.map((row) => row.id)
    )
  ]);
  const withFile = <T extends { ref: string }>(
    ref: T,
    files: Map<string, ProjectDocumentFile>
  ): T & { file: ProjectDocumentFile | null } => ({
    ...ref,
    file: files.get(ref.ref) ?? null
  });
  return newestFirst<ProjectDocumentListEntry>([
    ...rows.workflows.map((row) =>
      withFile(toRef("workflow", row), workflowFiles)
    ),
    ...rows.storyboards.map((row) =>
      withFile(toRef("storyboard", row), storyboardFiles)
    ),
    ...rows.scripts.map((row) => withFile(toRef("script", row), scriptFiles)),
    ...rows.timelines.map((row) =>
      withFile(toRef("timeline", row), timelineFiles)
    ),
    ...rows.sketches.map((row) =>
      withFile(toRef("sketch", row), sketchFiles)
    ),
    ...rows.applications.map((row) =>
      withFile(toRef("application", row), appFiles)
    ),
    ...rows.jsScripts.map((row) =>
      withFile(toRef("jsscript", row), jsScriptFiles)
    ),
    ...rows.games.map((row) => toRef("game", row))
  ]);
}

/** Priced spend and unpriced calls per document id. */
function spendByDocument(
  ledger: SpendRow[]
): Map<string, { usd: number; unpriced: number }> {
  const perDocument = new Map<string, { usd: number; unpriced: number }>();
  for (const row of ledger) {
    const documentId = row.document_id;
    if (!documentId) continue;
    const entry = perDocument.get(documentId) ?? { usd: 0, unpriced: 0 };
    if (row.cost == null) entry.unpriced += 1;
    else entry.usd += row.cost;
    perDocument.set(documentId, entry);
  }
  return perDocument;
}

/** What a card draws beyond its name: status, stills, and preview. */
interface DocumentCard {
  status: ProjectDocumentStatus | null;
  thumbnails: ProjectThumbnail[];
  preview: ProjectDocumentPreview | null;
}

const EMPTY_CARD: DocumentCard = { status: null, thumbnails: [], preview: null };

const storyboardCard = (row: Storyboard): DocumentCard => {
  const doc = row.toDocument();
  return {
    status: storyboardStatus(doc),
    thumbnails: storyboardThumbnails(doc),
    preview: storyboardPreview(doc)
  };
};

const scriptCard = (row: Script): DocumentCard => {
  const doc = row.toDocument();
  return {
    status: scriptStatus(doc),
    thumbnails: [],
    preview: scriptPreview(doc)
  };
};

const timelineCard = (row: TimelineSequence): DocumentCard => {
  const doc = row.toDocument();
  return {
    status: timelineStatus(doc.clips.length, row.duration_ms),
    thumbnails: [],
    preview: timelinePreview(doc.tracks, doc.clips, row.duration_ms)
  };
};

// A sketch keeps a rendered thumbnail on its row; nothing else does.
const sketchCard = (
  row: Pick<ImageDocumentSummary, "thumbnail_asset_id">
): DocumentCard => ({
  status: null,
  thumbnails: row.thumbnail_asset_id
    ? [{ asset_id: row.thumbnail_asset_id }]
    : [],
  preview: null
});

const withSpend = (
  ref: Omit<ProjectDocumentRef, "type"> & { type: ProjectSummaryDocumentType },
  card: DocumentCard,
  spend: { usd: number; unpriced: number } | undefined
): ProjectDocumentSummary => ({
  ...ref,
  status: card.status,
  spendUsd: spend?.usd ?? 0,
  unpricedCount: spend?.unpriced ?? 0,
  thumbnails: card.thumbnails,
  preview: card.preview
});

/**
 * The overview's payload: every document with its derived status and its share
 * of the ledger, plus the project's spend split by category.
 */
export async function summarizeProject(
  userId: string,
  projectId: string,
  limits: ProjectSummaryLimits = {}
): Promise<ProjectSummary> {
  const {
    documentsPerType = DOCUMENTS_PER_TYPE,
    entitiesLimit = ENTITIES_PER_PROJECT,
    ledgerCap = LEDGER_CAP
  } = limits;
  const [rows, entityRows] = await Promise.all([
    loadProjectDocuments(userId, projectId, documentsPerType),
    loadProjectEntities(userId, projectId, entitiesLimit)
  ]);
  // Projected to the columns the rollup reads — a ledger row's `logs` and
  // `parameters` are never looked at here. One row past the cap, so a capped
  // read is reported rather than summed as if it were the whole ledger.
  const ledgerRows = await Prediction.listSpendByProject(
    userId,
    projectId,
    ledgerCap + 1
  );
  const ledgerPartial = ledgerRows.length > ledgerCap;
  const ledger = ledgerPartial ? ledgerRows.slice(0, ledgerCap) : ledgerRows;
  const perDocument = spendByDocument(ledger);

  const summarize = (
    ref: Omit<ProjectDocumentRef, "type"> & { type: ProjectSummaryDocumentType },
    card: DocumentCard = EMPTY_CARD
  ): ProjectDocumentSummary =>
    withSpend(ref, card, perDocument.get(ref.ref));

  const documents = newestFirst<ProjectDocumentSummary>([
    ...rows.storyboards.map((row) =>
      summarize(toRef("storyboard", row), storyboardCard(row))
    ),
    ...rows.scripts.map((row) =>
      summarize(toRef("script", row), scriptCard(row))
    ),
    ...rows.timelines.map((row) =>
      summarize(toRef("timeline", row), timelineCard(row))
    ),
    ...rows.sketches.map((row) =>
      summarize(toRef("sketch", row), sketchCard(row))
    ),
    ...rows.applications.map((row) => summarize(toRef("application", row))),
    ...rows.jsScripts.map((row) => summarize(toRef("jsscript", row))),
    ...rows.games.map((row) => summarize(toRef("game", row))),
    ...rows.workflows.map((row) => summarize(toRef("workflow", row))),
    ...rows.textFiles.map((row) => summarize(toRef("text", row)))
  ]);

  return {
    documents,
    documentsPartial: rows.partial,
    entities: entityRows.entities,
    entitiesPartial: entityRows.partial,
    spend: summarizeSpend(ledger, ledgerPartial)
  };
}

// ── The project list ─────────────────────────────────────────────────────────

/** The document kinds whose card reads the whole document. */
const WHOLE_CARD_TYPES: ReadonlySet<ProjectSummaryDocumentType> = new Set([
  "storyboard",
  "script",
  "timeline",
  "sketch"
]);

/**
 * How many documents of each of those kinds a project card reads whole, the
 * newest first. A card shows the newest document's status per kind and the
 * first stills, so older documents keep their name, kind and spend only.
 */
export const LIST_CARDS_PER_TYPE = 3;

/**
 * Category totals from summed ledger groups, the same numbers
 * {@link summarizeSpend} gives for the rows the groups sum.
 */
function summarizeSpendGroups(groups: readonly ProjectSpendGroup[]): ProjectSpend {
  const usd = new Map<SpendCategory, number>();
  const unpriced = new Map<SpendCategory, number>();
  for (const group of groups) {
    const category = spendCategory({ ...group, cost: null });
    if (group.usd !== 0) usd.set(category, (usd.get(category) ?? 0) + group.usd);
    if (group.unpriced > 0) {
      unpriced.set(category, (unpriced.get(category) ?? 0) + group.unpriced);
    }
  }
  const byCategory = CATEGORY_ORDER.map((category) => ({
    category,
    usd: usd.get(category) ?? 0,
    unpricedCount: unpriced.get(category) ?? 0
  }));
  return {
    totalUsd: byCategory.reduce((sum, entry) => sum + entry.usd, 0),
    unpricedCount: byCategory.reduce((sum, entry) => sum + entry.unpricedCount, 0),
    partial: false,
    byCategory
  };
}

/**
 * What the project list shows for each of a user's projects.
 *
 * {@link summarizeProject} serves one project's overview: it reads every
 * document whole, every entity and the whole ledger. Doing that for every
 * project made the list the heaviest read in the app. Here the documents are
 * listed by name and date, only the newest {@link LIST_CARDS_PER_TYPE} of the
 * kinds with a card status are read whole, spend is summed by the database in
 * one query for all projects, and entities are left out: the list shows none.
 */
export async function summarizeProjectList(
  userId: string,
  projectIds: readonly string[],
  documentsPerType = DOCUMENTS_PER_TYPE
): Promise<Map<string, ProjectSummary>> {
  const cap = documentsPerType + 1;
  const [groups, listed] = await Promise.all([
    Prediction.spendGroupsByProject(userId, projectIds),
    Promise.all(
      projectIds.map(async (projectId) => ({
        projectId,
        lists: await Promise.all(
          projectDocumentKinds(userId, projectId, cap).map(async (kind) => ({
            type: kind.type,
            rows: await kind.read()
          }))
        )
      }))
    )
  ]);
  const groupsByProject = new Map<string, ProjectSpendGroup[]>();
  for (const group of groups) {
    const list = groupsByProject.get(group.project_id);
    if (list) list.push(group);
    else groupsByProject.set(group.project_id, [group]);
  }

  const summaries = new Map<string, ProjectSummary>();
  await Promise.all(
    listed.map(async ({ projectId, lists }) => {
      const partial = lists.some(({ rows }) => rows.length > documentsPerType);
      const refs = newestFirst(
        lists.flatMap(({ type, rows }) =>
          rows.slice(0, documentsPerType).map((row) => toRef(type, row))
        )
      );
      const wholeLeft = new Map<ProjectSummaryDocumentType, number>();
      const cards = await Promise.all(
        refs.map((ref) => {
          if (!WHOLE_CARD_TYPES.has(ref.type)) return EMPTY_CARD;
          const used = wholeLeft.get(ref.type) ?? 0;
          if (used >= LIST_CARDS_PER_TYPE) return EMPTY_CARD;
          wholeLeft.set(ref.type, used + 1);
          return loadCard(ref.type, ref.ref);
        })
      );
      const projectGroups = groupsByProject.get(projectId) ?? [];
      const perDocument = new Map<string, { usd: number; unpriced: number }>();
      for (const group of projectGroups) {
        if (!group.document_id) continue;
        const entry = perDocument.get(group.document_id) ?? { usd: 0, unpriced: 0 };
        entry.usd += group.usd;
        entry.unpriced += group.unpriced;
        perDocument.set(group.document_id, entry);
      }
      summaries.set(projectId, {
        documents: refs.map((ref, index) =>
          withSpend(ref, cards[index]!, perDocument.get(ref.ref))
        ),
        documentsPartial: partial,
        entities: [],
        entitiesPartial: false,
        spend: summarizeSpendGroups(projectGroups)
      });
    })
  );
  return summaries;
}

// ── One page of cards ────────────────────────────────────────────────────────

/** A slice of a project's documents, newest first, with the count of all of them. */
export interface ProjectDocumentPage {
  documents: ProjectDocumentSummary[];
  /** Every document the listing found, not only this page. */
  total: number;
  /** True when a document table hit {@link DOCUMENTS_PER_TYPE}. */
  partial: boolean;
}

/** The full row behind a card, for the kinds whose card reads the document. */
async function loadCard(
  type: ProjectSummaryDocumentType,
  id: string
): Promise<DocumentCard> {
  switch (type) {
    case "storyboard": {
      const row = await Storyboard.findById(id);
      return row ? storyboardCard(row) : EMPTY_CARD;
    }
    case "script": {
      const row = await Script.findById(id);
      return row ? scriptCard(row) : EMPTY_CARD;
    }
    case "timeline": {
      const row = await TimelineSequence.findById(id);
      return row ? timelineCard(row) : EMPTY_CARD;
    }
    case "sketch": {
      const row = await ImageDocument.findById(id);
      return row ? sketchCard(row) : EMPTY_CARD;
    }
    default:
      return EMPTY_CARD;
  }
}

/**
 * A card on a page. It adds the picture of the kinds the overview and the
 * project list only name: a workflow's graph and a JS script's code.
 */
async function loadPageCard(
  type: ProjectSummaryDocumentType,
  id: string
): Promise<DocumentCard> {
  switch (type) {
    case "workflow": {
      const row = await Workflow.get<Workflow>(id);
      return row
        ? { ...EMPTY_CARD, preview: workflowPreview(row.getGraph()) }
        : EMPTY_CARD;
    }
    case "jsscript": {
      const row = await JsScript.findById(id);
      return row
        ? { ...EMPTY_CARD, preview: codePreview(row.toDocument().code) }
        : EMPTY_CARD;
    }
    default:
      return loadCard(type, id);
  }
}

/**
 * The cards on one page of a project's documents.
 *
 * {@link summarizeProject} reads every document whole, every entity and the
 * whole ledger, which is what the project overview needs. A page of four
 * cards needs none of that: the listing reads three columns per table, and
 * only the documents on the page are read whole and have their spend summed.
 * The order and the per-card fields match the overview's, except the previews
 * {@link loadPageCard} adds.
 */
export async function summarizeProjectDocumentPage(
  userId: string,
  projectId: string,
  page: { offset: number; limit: number },
  documentsPerType = DOCUMENTS_PER_TYPE
): Promise<ProjectDocumentPage> {
  const cap = documentsPerType + 1;
  // The same kinds the Documents panel lists, read the same way.
  const lists = await Promise.all(
    projectDocumentKinds(userId, projectId, cap).map(async (kind) => ({
      type: kind.type,
      rows: await kind.read()
    }))
  );
  const partial = lists.some(({ rows }) => rows.length > documentsPerType);
  const refs = newestFirst(
    lists.flatMap(({ type, rows }) =>
      rows.slice(0, documentsPerType).map((row) => toRef(type, row))
    )
  );
  const visible = refs.slice(page.offset, page.offset + page.limit);
  const [cards, spend] = await Promise.all([
    Promise.all(visible.map((ref) => loadPageCard(ref.type, ref.ref))),
    Prediction.spendByDocuments(
      userId,
      projectId,
      visible.map((ref) => ref.ref)
    )
  ]);
  return {
    documents: visible.map((ref, index) =>
      withSpend(ref, cards[index]!, spend.get(ref.ref))
    ),
    total: refs.length,
    partial
  };
}
