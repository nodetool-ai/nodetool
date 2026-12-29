/**
 * Phase 6 headless `nodetool` MCP parity module (D6 §1–2, D7 Phase 6).
 *
 * Centralizes:
 * - Complete `TimelineMcpHost::buildCatalog()` / `TimelineMcpHost::paidTools()` /
 *   `TimelineMcpGenerate::directTools()` / `TimelineMcpStore::directTools()`
 *   parity audit tables and direct MCP tool registrations on `nodetool` MCP.
 * - Write-free viewport/focus hint tools (`ui_focus_nodes`, `ui_timeline_seek`,
 *   `ui_switch_tab`) routed through `DocumentBackend.emitUiHint(...)` (advisory
 *   no-op when headless, zero SQLite writes).
 * - Headless `nodetool-timeline-render` frame capture (`capture_frame`,
 *   `ui_timeline_capture_frame`, `preview_timeline_frame`), returning a clear
 *   structured error when the binary is absent rather than requiring an open Qt
 *   window.
 * - Live document read/edit/undo/redo tools across all 10 document kinds
 *   (`document_get_snapshot`, `document_apply_op`, `document_undo`,
 *   `document_redo`).
 */

import { inflateSync } from "node:zlib";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { and, eq, like } from "drizzle-orm";
import { z } from "zod";
import { capabilityForName, type CapabilityRun } from "@nodetool-ai/agents";
import {
  jsonSchemaToZodObject,
  toToolErrorResponse as errorResponse,
  toToolResponse
} from "@nodetool-ai/agents/provider-tools";
import {
  DocumentBackendError,
  type DocumentBackend
} from "@nodetool-ai/document-services/backend";
import {
  applications,
  assets,
  games,
  getPortableDb,
  imageDocuments,
  jsScripts,
  scripts,
  storyboards,
  timelineSequences,
  workflows
} from "@nodetool-ai/models";
import {
  documentOperationSchema,
  isShortResourceId,
  liveDocumentKindInputSchema,
  normalizeLiveDocumentKind,
  type DocumentOperation,
  type DocumentUiHintType,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import { getServerDocumentBackend } from "./lib/document-backend.js";
import {
  applyLiveDocumentOp,
  getLiveDocumentSnapshot
} from "./lib/model3d-live-sync.js";
import {
  invokeHeadlessTimelineRender,
  type TimelineRenderOptions
} from "./lib/timeline-render-binary.js";
import { isRecord, isString } from "./lib/wire-values.js";

function newHex32Id(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "");
}

/**
 * Write-free viewport/focus hint tools routed through
 * `DocumentBackend.emitUiHint(...)` when no live editor renderer is attached.
 */
export const MCP_UI_HINT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "ui_focus_nodes",
  "ui_timeline_seek",
  "ui_switch_tab"
]);

/**
 * Direct live-document read/edit/undo/redo tools covering all 10 document kinds
 * (including `"sketch"` normalized to `"image_document"`).
 */
export const MCP_DOCUMENT_LIVE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "document_get_snapshot",
  "document_apply_op",
  "document_undo",
  "document_redo"
]);

/**
 * Headless timeline authoring, music generation, paid generation, and frame
 * capture tools registered directly on `nodetool` MCP for full
 * `TimelineMcpHost` / `TimelineMcpGenerate` parity without a Qt window.
 */
export const MCP_TIMELINE_DIRECT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "generate_clip",
  "generatively_edit_clip",
  "generate_from_beats",
  "plan_beats",
  "set_clip_binding",
  "music_generate",
  "music_regenerate",
  "music_add_instrument",
  "edit_video",
  "capture_frame",
  "preview_timeline_frame",
  "ui_timeline_get_state",
  "ui_timeline_move_clip",
  "ui_timeline_delete_clip",
  "ui_timeline_split_clip",
  "ui_timeline_apply_take",
  "ui_timeline_set_setup",
  "ui_timeline_update_beat",
  "ui_timeline_remove_beat",
  "ui_timeline_add_marker",
  "ui_timeline_delete_marker",
  "ui_timeline_list_commands",
  "ui_timeline_run_command",
  "ui_timeline_read_scopes",
  "ui_timeline_capture_frame"
]);

/**
 * Complete `TimelineMcpGenerate::directTools()` parity map:
 * legacy native tool name -> headless `nodetool` MCP tool name.
 */
export const TIMELINE_MCP_GENERATE_DIRECT_TOOLS: Readonly<Record<string, string>> =
  Object.freeze({
    generate_image: "generate_image",
    generate_video: "generate_video",
    generate_speech: "generate_speech",
    edit_video: "edit_video",
    generate_music: "generate_music",
    animate_image: "animate_image",
    generate_video_from_references: "generate_video_from_references",
    edit_image: "edit_image",
    cancel_generation: "cancel_generation"
  });

/**
 * Complete `TimelineMcpHost::buildCatalog()` + `TimelineMcpHost::paidTools()` +
 * `TimelineMcpStore::directTools()` parity map:
 * legacy native tool name -> headless `nodetool` MCP tool name.
 */
export const TIMELINE_MCP_HOST_PARITY_TOOLS: Readonly<Record<string, string>> =
  Object.freeze({
    // assistantTools() (13)
    ui_timeline_get_state: "ui_timeline_get_state",
    ui_timeline_move_clip: "ui_timeline_move_clip",
    ui_timeline_delete_clip: "ui_timeline_delete_clip",
    ui_timeline_split_clip: "ui_timeline_split_clip",
    ui_timeline_generate_clip: "generate_clip",
    ui_timeline_generatively_edit_clip: "generatively_edit_clip",
    ui_timeline_apply_take: "ui_timeline_apply_take",
    ui_timeline_set_clip_binding: "set_clip_binding",
    ui_timeline_set_setup: "ui_timeline_set_setup",
    ui_timeline_plan_beats: "plan_beats",
    ui_timeline_update_beat: "ui_timeline_update_beat",
    ui_timeline_remove_beat: "ui_timeline_remove_beat",
    ui_timeline_generate_from_beats: "generate_from_beats",
    // TimelineChatHost::tools() (excluding duplicate get_state) (3)
    ui_timeline_seek: "ui_timeline_seek",
    ui_timeline_add_marker: "ui_timeline_add_marker",
    ui_timeline_delete_marker: "ui_timeline_delete_marker",
    // AssistantCommands::tools() (4)
    ui_timeline_list_commands: "ui_timeline_list_commands",
    ui_timeline_run_command: "ui_timeline_run_command",
    ui_timeline_read_scopes: "ui_timeline_read_scopes",
    ui_timeline_capture_frame: "capture_frame",
    // Paid music tools in TimelineMcpHost::paidTools() (3)
    ui_timeline_music_generate: "music_generate",
    ui_timeline_music_regenerate: "music_regenerate",
    ui_timeline_music_add_instrument: "music_add_instrument",
    // TimelineMcpStore::directTools() (3)
    upload_asset: "upload_asset",
    view_image: "view_image",
    await_generation: "await_generation"
  });

const HEADLESS_TIMELINE_COMMANDS: readonly {
  id: string;
  description: string;
  op: string;
}[] = [
  { id: "move_clip", description: "Move a clip to another start time or track.", op: "move_clip" },
  { id: "delete_clip", description: "Delete a clip from the timeline.", op: "delete_clip" },
  { id: "split_clip", description: "Split a clip at a timestamp in milliseconds.", op: "split_clip" },
  { id: "trim_clip", description: "Trim clip in/out points or duration.", op: "trim_clip" },
  { id: "add_marker", description: "Add a timeline marker or review note.", op: "add_marker" },
  { id: "delete_marker", description: "Remove a marker by id or label.", op: "delete_marker" },
  { id: "add_track", description: "Add a video, audio, or midi track.", op: "add_track" },
  { id: "set_track_instrument", description: "Assign an instrument preset to a midi track.", op: "set_track_instrument" },
  { id: "set_clip_binding", description: "Update a generated clip's recipe binding.", op: "set_clip_binding" },
  { id: "apply_take", description: "Accept a completed candidate take on a clip.", op: "apply_take" },
  { id: "undo", description: "Undo the latest revision on DocumentBackend.", op: "undo" },
  { id: "redo", description: "Redo the latest undone revision on DocumentBackend.", op: "redo" }
];

export interface RegisterPhase6McpToolsOptions {
  readonly server: McpServer;
  readonly userId: string;
  readonly capabilityRun: CapabilityRun;
  readonly documentBackend?: DocumentBackend;
  readonly timelineRenderOptions?: TimelineRenderOptions;
  readonly executeFrontend: (
    toolName: string,
    args: Record<string, unknown>
  ) => Promise<{ handled: boolean; result?: unknown }>;
  readonly ensureProviders: () => Promise<void>;
}

function backendFor(options: RegisterPhase6McpToolsOptions): DocumentBackend {
  return options.documentBackend ?? getServerDocumentBackend(options.userId);
}

type IdLookupResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly error: "ambiguous_id"; readonly message: string };

const LIVE_KIND_TABLES = {
  workflow: workflows,
  timeline: timelineSequences,
  script: scripts,
  storyboard: storyboards,
  image_document: imageDocuments,
  application: applications,
  jsscript: jsScripts,
  game: games,
  model3d: assets,
  "text-document": assets
} as const;

/**
 * Resolve an exact 12-character compact resource ID to its canonical 32-char
 * ID within the caller's authorized scope. Refuses ambiguous prefixes rather
 * than guessing, and passes full IDs or unknown IDs through unchanged.
 */
async function resolveLiveDocumentId(
  userId: string,
  kind: LiveDocumentKind,
  rawId: string
): Promise<IdLookupResult> {
  if (!isShortResourceId(rawId)) {
    return { ok: true, id: rawId };
  }
  let rows: Array<{ id: string }>;
  try {
    const db = getPortableDb();
    const table = LIVE_KIND_TABLES[kind];
    rows = await db
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.user_id, userId), like(table.id, `${rawId}%`)))
      .limit(2);
  } catch {
    // Allow spy-backed unit tests without an initialized DB to proceed.
    return { ok: true, id: rawId };
  }
  if (rows.length > 1) {
    return {
      ok: false,
      error: "ambiguous_id",
      message: `${kind} id "${rawId}" matches multiple documents. Pass the full 32-character id.`
    };
  }
  return { ok: true, id: rows[0]?.id ?? rawId };
}

function timelineDocOf(snapshot: { document: unknown }): Record<string, unknown> {
  const doc = isRecord(snapshot.document) ? snapshot.document : {};
  if (isRecord(doc["document"]) && !Array.isArray(doc["clips"])) {
    return doc["document"];
  }
  return doc;
}

function tracksOf(doc: Record<string, unknown>): Array<Record<string, unknown>> {
  return Array.isArray(doc["tracks"])
    ? doc["tracks"].filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : [];
}

function clipsOf(doc: Record<string, unknown>): Array<Record<string, unknown>> {
  return Array.isArray(doc["clips"])
    ? doc["clips"].filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : [];
}

function markersOf(doc: Record<string, unknown>): Array<Record<string, unknown>> {
  return Array.isArray(doc["markers"])
    ? doc["markers"].filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : [];
}

function findClipByTarget(
  doc: Record<string, unknown>,
  target: string
): Record<string, unknown> | undefined {
  const clips = clipsOf(doc);
  return (
    clips.find((c) => c["id"] === target) ??
    clips.find((c) => c["name"] === target) ??
    (isShortResourceId(target)
      ? clips.find((c) => isString(c["id"]) && c["id"].startsWith(target)) // key-boundary-ok: exact 12-char short id check
      : undefined)
  );
}

function findMarkerByTarget(
  doc: Record<string, unknown>,
  target: string
): Record<string, unknown> | undefined {
  const markers = markersOf(doc);
  return (
    markers.find((m) => m["id"] === target) ??
    markers.find((m) => m["label"] === target) ??
    (isShortResourceId(target)
      ? markers.find((m) => isString(m["id"]) && m["id"].startsWith(target)) // key-boundary-ok: exact 12-char short id check
      : undefined)
  );
}

function trackEndMs(doc: Record<string, unknown>, trackId: string): number {
  let end = 0;
  for (const clip of clipsOf(doc)) {
    if (clip["trackId"] !== trackId) continue;
    const start = typeof clip["startMs"] === "number" ? clip["startMs"] : 0;
    const duration = typeof clip["durationMs"] === "number" ? clip["durationMs"] : 0;
    end = Math.max(end, start + duration);
  }
  return end;
}

function inferTimelineDurationMs(doc: Record<string, unknown>): number {
  const direct =
    typeof doc["durationMs"] === "number" && Number.isFinite(doc["durationMs"])
      ? doc["durationMs"]
      : typeof doc["duration_ms"] === "number" && Number.isFinite(doc["duration_ms"])
        ? doc["duration_ms"]
        : 0;
  if (direct > 0) return direct;
  let maxEnd = 0;
  for (const clip of clipsOf(doc)) {
    const start = typeof clip["startMs"] === "number" ? clip["startMs"] : 0;
    const duration = typeof clip["durationMs"] === "number" ? clip["durationMs"] : 0;
    maxEnd = Math.max(maxEnd, start + duration);
  }
  return maxEnd;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

interface PngScopeMeasurements {
  readonly width: number;
  readonly height: number;
  readonly pixel_count: number;
  readonly luma_min: number;
  readonly luma_max: number;
  readonly luma_mean: number;
  readonly rgb_mean: { readonly r: number; readonly g: number; readonly b: number };
  readonly saturation_mean: number;
  readonly shadow_clip_pct: number;
  readonly highlight_clip_pct: number;
  readonly luma_histogram_16: number[];
}

function computePngScopes(pngBytes: Uint8Array): PngScopeMeasurements | null {
  const buf = Buffer.from(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  if (buf.length < 33) return null;
  // PNG magic signature
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[i] !== sig[i]) return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) return null;
    if (type === "IHDR" && length >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8] ?? 0;
      colorType = buf[dataStart + 9] ?? 0;
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8 || idatChunks.length === 0) {
    return null;
  }
  const channels =
    colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (channels === 0) return null;

  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }

  const stride = width * channels;
  if (inflated.length < height * (stride + 1)) return null;

  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)] ?? 0;
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[srcRow + x] ?? 0;
      const a = x >= channels ? (pixels[dstRow + x - channels] ?? 0) : 0;
      const b = y > 0 ? (pixels[prevRow + x] ?? 0) : 0;
      const c = y > 0 && x >= channels ? (pixels[prevRow + x - channels] ?? 0) : 0;
      let recon: number;
      if (filter === 0) recon = raw;
      else if (filter === 1) recon = (raw + a) & 0xff;
      else if (filter === 2) recon = (raw + b) & 0xff;
      else if (filter === 3) recon = (raw + Math.floor((a + b) / 2)) & 0xff;
      else if (filter === 4) recon = (raw + paethPredictor(a, b, c)) & 0xff;
      else return null;
      pixels[dstRow + x] = recon;
    }
  }

  const pixelCount = width * height;
  const histogram = new Array<number>(16).fill(0);
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let lumaSum = 0;
  let satSum = 0;
  let lumaMin = 1;
  let lumaMax = 0;
  let shadowClip = 0;
  let highlightClip = 0;

  for (let i = 0; i < pixelCount; i += 1) {
    const base = i * channels;
    const r = (pixels[base] ?? 0) / 255;
    const g = channels >= 3 ? (pixels[base + 1] ?? 0) / 255 : r;
    const b = channels >= 3 ? (pixels[base + 2] ?? 0) / 255 : r;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

    rSum += r;
    gSum += g;
    bSum += b;
    lumaSum += luma;
    satSum += sat;
    if (luma < lumaMin) lumaMin = luma;
    if (luma > lumaMax) lumaMax = luma;
    if (luma <= 0.01) shadowClip += 1;
    if (luma >= 0.99) highlightClip += 1;
    const bin = Math.min(15, Math.max(0, Math.floor(luma * 16)));
    histogram[bin] = (histogram[bin] ?? 0) + 1;
  }

  const round4 = (n: number): number => Math.round(n * 10000) / 10000;
  return {
    width,
    height,
    pixel_count: pixelCount,
    luma_min: round4(lumaMin),
    luma_max: round4(lumaMax),
    luma_mean: round4(lumaSum / pixelCount),
    rgb_mean: {
      r: round4(rSum / pixelCount),
      g: round4(gSum / pixelCount),
      b: round4(bSum / pixelCount)
    },
    saturation_mean: round4(satSum / pixelCount),
    shadow_clip_pct: round4((shadowClip / pixelCount) * 100),
    highlight_clip_pct: round4((highlightClip / pixelCount) * 100),
    luma_histogram_16: histogram
  };
}

/**
 * Emit a write-free advisory `documents.uiHint` event. Returns a structured
 * advisory result and never mutates SQLite or bumps document `revision`.
 */
export async function emitAdvisoryUiHint(
  backend: DocumentBackend,
  args: {
    userId: string;
    toolName: "ui_focus_nodes" | "ui_timeline_seek" | "ui_switch_tab";
    rawArgs: Record<string, unknown>;
  }
): Promise<Record<string, unknown>> {
  let hintType: DocumentUiHintType;
  let kindInput: string;
  let id: string;
  let payload: Record<string, unknown>;

  if (args.toolName === "ui_focus_nodes") {
    hintType = "focus_nodes";
    kindInput = isString(args.rawArgs["kind"]) ? args.rawArgs["kind"] : "workflow";
    id = isString(args.rawArgs["workflow_id"])
      ? args.rawArgs["workflow_id"]
      : isString(args.rawArgs["document_id"])
        ? args.rawArgs["document_id"]
        : isString(args.rawArgs["id"])
          ? args.rawArgs["id"]
          : "";
    payload = {
      node_ids: Array.isArray(args.rawArgs["node_ids"])
        ? args.rawArgs["node_ids"]
        : []
    };
  } else if (args.toolName === "ui_timeline_seek") {
    hintType = "timeline_seek";
    kindInput = "timeline";
    id = isString(args.rawArgs["timeline_id"])
      ? args.rawArgs["timeline_id"]
      : isString(args.rawArgs["document_id"])
        ? args.rawArgs["document_id"]
        : isString(args.rawArgs["id"])
          ? args.rawArgs["id"]
          : "";
    const timeMs =
      typeof args.rawArgs["time_ms"] === "number"
        ? args.rawArgs["time_ms"]
        : typeof args.rawArgs["atMs"] === "number"
          ? args.rawArgs["atMs"]
          : typeof args.rawArgs["ms"] === "number"
            ? args.rawArgs["ms"]
            : 0;
    payload = { time_ms: timeMs };
  } else {
    hintType = "switch_tab";
    kindInput = isString(args.rawArgs["kind"]) ? args.rawArgs["kind"] : "workflow";
    id = isString(args.rawArgs["document_id"])
      ? args.rawArgs["document_id"]
      : isString(args.rawArgs["workflow_id"])
        ? args.rawArgs["workflow_id"]
        : isString(args.rawArgs["timeline_id"])
          ? args.rawArgs["timeline_id"]
          : isString(args.rawArgs["id"])
            ? args.rawArgs["id"]
            : "";
    payload = {
      ...(typeof args.rawArgs["tab_index"] === "number" && {
        tab_index: args.rawArgs["tab_index"]
      }),
      ...(isString(args.rawArgs["tab_id"]) && { tab_id: args.rawArgs["tab_id"] })
    };
  }

  if (!id) {
    return {
      ok: true,
      advisory: true,
      hint_type: hintType,
      emitted: false,
      reason: "no_target_document_id"
    };
  }

  const parsedKind = liveDocumentKindInputSchema.safeParse(kindInput);
  if (!parsedKind.success) {
    return {
      ok: true,
      advisory: true,
      hint_type: hintType,
      emitted: false,
      reason: "unsupported_document_kind"
    };
  }
  const kind = normalizeLiveDocumentKind(parsedKind.data);
  const resolved = await resolveLiveDocumentId(args.userId, kind, id);
  if (!resolved.ok) {
    return {
      ok: true,
      advisory: true,
      hint_type: hintType,
      kind,
      emitted: false,
      reason: resolved.error
    };
  }

  try {
    await backend.emitUiHint({
      userId: args.userId,
      kind,
      id: resolved.id,
      hintType,
      payload,
      editingInstance: "mcp"
    });
    return {
      ok: true,
      advisory: true,
      hint_type: hintType,
      kind,
      id: resolved.id,
      emitted: true
    };
  } catch (error) {
    if (error instanceof DocumentBackendError) {
      return {
        ok: true,
        advisory: true,
        hint_type: hintType,
        kind,
        id,
        emitted: false,
        reason: error.conflictCode ?? "target_unavailable"
      };
    }
    throw error;
  }
}

async function runHeadlessFrameCapture(
  options: RegisterPhase6McpToolsOptions,
  rawArgs: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (rawArgs["times_ms"] !== undefined && rawArgs["range"] !== undefined) {
    return {
      ok: false,
      error: "invalid_arguments",
      message: "Pass either times_ms or range, not both."
    };
  }

  let timelineId = isString(rawArgs["timeline_id"])
    ? rawArgs["timeline_id"]
    : undefined;
  if (timelineId) {
    const resolved = await resolveLiveDocumentId(options.userId, "timeline", timelineId);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, message: resolved.message };
    }
    timelineId = resolved.id;
  }

  let document: unknown = rawArgs["document"];
  if (document === undefined && timelineId) {
    try {
      const snapshot = await backendFor(options).getSnapshot({
        userId: options.userId,
        kind: "timeline",
        id: timelineId
      });
      document = snapshot.document;
    } catch {
      document = undefined;
    }
  }

  const timesMs: number[] = [];
  if (Array.isArray(rawArgs["times_ms"])) {
    for (const value of rawArgs["times_ms"]) {
      if (typeof value === "number" && Number.isFinite(value)) {
        timesMs.push(value);
      }
    }
  } else if (isRecord(rawArgs["range"])) {
    const fromMs = Number(rawArgs["range"]["from_ms"]) || 0;
    const toMs = Number(rawArgs["range"]["to_ms"]) || fromMs;
    const count = Math.max(1, Math.min(24, Math.round(Number(rawArgs["range"]["count"]) || 1)));
    if (count === 1) {
      timesMs.push(fromMs);
    } else {
      for (let i = 0; i < count; i += 1) {
        timesMs.push(fromMs + ((toMs - fromMs) * i) / (count - 1));
      }
    }
  } else if (typeof rawArgs["time_ms"] === "number") {
    timesMs.push(rawArgs["time_ms"]);
  } else if (typeof rawArgs["atMs"] === "number") {
    timesMs.push(rawArgs["atMs"]);
  } else if (typeof rawArgs["time_seconds"] === "number") {
    timesMs.push(rawArgs["time_seconds"] * 1000);
  } else if (typeof rawArgs["time"] === "number") {
    timesMs.push(rawArgs["time"] * 1000);
  }
  if (timesMs.length === 0) {
    const requestedCount =
      typeof rawArgs["count"] === "number" && Number.isFinite(rawArgs["count"])
        ? Math.max(1, Math.min(8, Math.round(rawArgs["count"])))
        : 3;
    const durationMs = isRecord(document)
      ? inferTimelineDurationMs(timelineDocOf({ document }))
      : 0;
    if (durationMs > 0 && requestedCount > 1) {
      for (let i = 0; i < requestedCount; i += 1) {
        timesMs.push(Math.round(((i + 0.5) * durationMs) / requestedCount));
      }
    } else {
      timesMs.push(0);
    }
  }

  const rawMode = rawArgs["mode"];
  const mode =
    rawMode === "frame-server" || rawMode === "stills" ? rawMode : undefined;
  const width =
    typeof rawArgs["width"] === "number"
      ? rawArgs["width"]
      : typeof rawArgs["width_px"] === "number"
        ? rawArgs["width_px"]
        : undefined;
  const height =
    typeof rawArgs["height"] === "number"
      ? rawArgs["height"]
      : typeof rawArgs["height_px"] === "number"
        ? rawArgs["height_px"]
        : undefined;
  const sheet = typeof rawArgs["sheet"] === "boolean" ? rawArgs["sheet"] : undefined;
  const pass = isString(rawArgs["pass"]) ? rawArgs["pass"] : undefined;
  const motionBlurSamples =
    typeof rawArgs["motion_blur_samples"] === "number"
      ? rawArgs["motion_blur_samples"]
      : undefined;
  const shutterAngle =
    typeof rawArgs["shutter_angle"] === "number"
      ? rawArgs["shutter_angle"]
      : undefined;

  const rendered = await invokeHeadlessTimelineRender(
    {
      ...(timelineId !== undefined && { timelineId }),
      ...(document !== undefined && { document }),
      timesMs,
      ...(width !== undefined && { width }),
      ...(height !== undefined && { height }),
      ...(mode !== undefined && { mode }),
      ...(sheet !== undefined && { sheet }),
      ...(pass !== undefined && { pass }),
      ...(motionBlurSamples !== undefined && { motionBlurSamples }),
      ...(shutterAngle !== undefined && { shutterAngle })
    },
    options.timelineRenderOptions
  );

  return rendered as unknown as Record<string, unknown>;
}

function hasFailedOpRecord(payload: Record<string, unknown>): boolean {
  if (typeof payload["failed"] === "number" && payload["failed"] > 0) {
    return true;
  }
  if (
    Array.isArray(payload["ops"]) &&
    payload["ops"].some((entry) => isRecord(entry) && entry["ok"] === false)
  ) {
    return true;
  }
  return false;
}

function asToolResponse(payload: unknown): CallToolResult {
  if (isRecord(payload)) {
    if (payload["ok"] === false && isString(payload["error"])) {
      return {
        ...toToolResponse(payload),
        isError: true
      };
    }
    if (hasFailedOpRecord(payload)) {
      return {
        ...toToolResponse(payload),
        isError: true
      };
    }
  }
  return toToolResponse(payload);
}

/**
 * Shared headless handler for `preview_timeline_frame`, `capture_frame`, and
 * `ui_timeline_capture_frame`. Also called from the belt capability wrapper in
 * `mcp-agent-tools.ts` so direct and `execute_code` callers agree.
 */
export async function handleHeadlessTimelineFrameCapture(
  options: Pick<
    RegisterPhase6McpToolsOptions,
    "userId" | "documentBackend" | "timelineRenderOptions" | "executeFrontend"
  >,
  toolName: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const fullOptions = options as RegisterPhase6McpToolsOptions;
  if (toolName === "ui_timeline_capture_frame") {
    const live = await options.executeFrontend(toolName, args);
    if (live.handled) {
      return isRecord(live.result) ? live.result : { ok: true, result: live.result };
    }
    if (isString(args["renderer_id"])) {
      throw new Error(
        `No connected NodeTool renderer with id "${args["renderer_id"]}".`
      );
    }
  }
  return runHeadlessFrameCapture(fullOptions, args);
}

async function runEditTimelineOp(
  options: RegisterPhase6McpToolsOptions,
  timelineId: string,
  op: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const resolved = await resolveLiveDocumentId(options.userId, "timeline", timelineId);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error, message: resolved.message };
  }
  return options.capabilityRun.invoke("edit_timeline", {
    timeline_id: resolved.id,
    ops: [{ op, ...args }]
  });
}

async function commitTimelineOps(
  options: RegisterPhase6McpToolsOptions,
  timelineId: string,
  label: string,
  build: (doc: Record<string, unknown>) => {
    ops: DocumentOperation[];
    extra?: Record<string, unknown>;
  } | { error: string; message: string }
): Promise<Record<string, unknown>> {
  const resolved = await resolveLiveDocumentId(options.userId, "timeline", timelineId);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error, message: resolved.message };
  }
  const backend = backendFor(options);
  let snapshot;
  try {
    snapshot = await backend.getSnapshot({
      userId: options.userId,
      kind: "timeline",
      id: resolved.id
    });
  } catch (error) {
    if (error instanceof DocumentBackendError) {
      return {
        ok: false,
        error: error.conflictCode ?? "not_found",
        message: error.message
      };
    }
    throw error;
  }
  const doc = timelineDocOf(snapshot);
  const built = build(doc);
  if ("error" in built) {
    return { ok: false, error: built.error, message: built.message };
  }
  if (built.ops.length === 0) {
    return {
      ok: true,
      kind: "timeline",
      id: resolved.id,
      timeline_id: resolved.id,
      revision: snapshot.revision,
      history: snapshot.history,
      updated_at: snapshot.updatedAt,
      ...built.extra
    };
  }
  const mutationId = newHex32Id();
  const outcome =
    built.ops.length === 1
      ? await backend.applyOp({
          userId: options.userId,
          kind: "timeline",
          id: resolved.id,
          op: built.ops[0]!,
          expectedRevision: snapshot.revision,
          mutationId,
          idSeed: mutationId,
          editingInstance: "mcp",
          label
        })
      : await backend.applyBatch({
          userId: options.userId,
          kind: "timeline",
          id: resolved.id,
          ops: built.ops,
          expectedRevision: snapshot.revision,
          mutationId,
          idSeed: mutationId,
          label
        });
  return {
    ...serializeDocumentOutcome(outcome),
    timeline_id: resolved.id,
    ...built.extra
  };
}

function generationErrorOf(result: unknown): string | null {
  if (!isRecord(result)) return null;
  if (result["ok"] === false && isString(result["error"])) {
    return result["error"];
  }
  if (isString(result["error"])) {
    return result["error"];
  }
  return null;
}

function generationAssetIdOf(result: unknown): string | undefined {
  if (!isRecord(result)) return undefined;
  if (isString(result["asset_id"])) return result["asset_id"];
  if (isRecord(result["asset"]) && isString(result["asset"]["id"])) {
    return result["asset"]["id"];
  }
  return undefined;
}

function mediaTypeForGenerateKind(kind: string): "video" | "image" | "audio" {
  if (kind === "text-to-video" || kind === "image-to-video") return "video";
  if (kind === "text-to-image" || kind === "image-to-image") return "image";
  return "audio";
}

function trackTypeForMediaType(mediaType: "video" | "image" | "audio"): "video" | "audio" {
  return mediaType === "audio" ? "audio" : "video";
}

function serializeDocumentSnapshot(snapshot: {
  kind: string;
  id: string;
  projectId: string;
  document: unknown;
  revision: number;
  updatedAt: string;
  schemaVersion: number;
  history: unknown;
}): Record<string, unknown> {
  return {
    ok: true,
    kind: snapshot.kind,
    id: snapshot.id,
    project_id: snapshot.projectId,
    document: snapshot.document,
    revision: snapshot.revision,
    updated_at: snapshot.updatedAt,
    schema_version: snapshot.schemaVersion,
    history: snapshot.history
  };
}

function serializeDocumentOutcome(outcome: {
  kind: string;
  id: string;
  baseRevision: number;
  revision: number;
  updatedAt: string;
  delta?: unknown;
  deltaOmitted?: boolean;
  history: unknown;
  idMap?: unknown;
  replayed: boolean;
}): Record<string, unknown> {
  return {
    ok: true,
    kind: outcome.kind,
    id: outcome.id,
    base_revision: outcome.baseRevision,
    revision: outcome.revision,
    updated_at: outcome.updatedAt,
    ...(outcome.delta !== undefined && { delta: outcome.delta }),
    ...(outcome.deltaOmitted !== undefined && {
      delta_omitted: outcome.deltaOmitted
    }),
    history: outcome.history,
    ...(outcome.idMap !== undefined && { id_map: outcome.idMap }),
    replayed: outcome.replayed
  };
}

const SHARED_SCHEMAS = new Map<string, z.ZodObject<z.ZodRawShape>>();

function sharedZodSchema<T extends z.ZodRawShape>(
  name: string,
  factory: () => z.ZodObject<T>
): z.ZodObject<T> {
  const existing = SHARED_SCHEMAS.get(name);
  if (existing) {
    return existing as unknown as z.ZodObject<T>;
  }
  const built = factory();
  SHARED_SCHEMAS.set(name, built as unknown as z.ZodObject<z.ZodRawShape>);
  return built;
}

const FRAME_CAPTURE_SCHEMA = z.object({
  timeline_id: z.string().optional(),
  document: z.record(z.string(), z.unknown()).optional(),
  times_ms: z.array(z.number()).optional(),
  time_ms: z.number().optional(),
  atMs: z.number().optional(),
  time: z.number().optional(),
  time_seconds: z.number().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  width_px: z.number().int().positive().optional(),
  height_px: z.number().int().positive().optional(),
  mode: z.enum(["stills", "frame-server"]).optional(),
  renderer_id: z.string().optional()
});

/**
 * Register all Phase 6 headless parity tools directly on the single `nodetool`
 * MCP server (zero Qt window required).
 */
export function registerPhase6McpParityTools(
  options: RegisterPhase6McpToolsOptions
): string[] {
  const { server } = options;
  const registered: string[] = [];

  const registerTool = <T extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: T | z.ZodObject<T>,
    handler: (args: Record<string, unknown>) => Promise<unknown>
  ): void => {
    const inputSchema =
      schema instanceof z.ZodObject
        ? schema
        : sharedZodSchema(name, () => z.object(schema));
    server.registerTool(
      name,
      {
        description,
        inputSchema
      },
      async (args: Record<string, unknown>) => {
        try {
          return asToolResponse(await handler(args ?? {}));
        } catch (err) {
          return errorResponse(err);
        }
      }
    );
    registered.push(name);
  };

  // ── 1. Write-free advisory uiHint tools ────────────────────────────────────

  registerTool(
    "ui_focus_nodes",
    "Select and frame nodes on a connected editor, or emit a write-free advisory documents.uiHint event when headless (no DB writes).",
    {
      node_ids: z.array(z.string()).default([]),
      workflow_id: z.string().optional(),
      document_id: z.string().optional(),
      kind: liveDocumentKindInputSchema.optional(),
      renderer_id: z.string().optional()
    },
    async (args) => {
      const live = await options.executeFrontend("ui_focus_nodes", args);
      if (live.handled) return live.result;
      if (isString(args["renderer_id"])) {
        throw new Error(
          `No connected NodeTool renderer with id "${args["renderer_id"]}".`
        );
      }
      return emitAdvisoryUiHint(backendFor(options), {
        userId: options.userId,
        toolName: "ui_focus_nodes",
        rawArgs: args
      });
    }
  );

  registerTool(
    "ui_timeline_seek",
    "Move the timeline playhead on a connected editor, or emit a write-free advisory documents.uiHint event when headless (no DB writes).",
    {
      timeline_id: z.string().optional(),
      time_ms: z.number().optional(),
      atMs: z.number().optional(),
      ms: z.number().optional(),
      renderer_id: z.string().optional()
    },
    async (args) => {
      const live = await options.executeFrontend("ui_timeline_seek", args);
      if (live.handled) return live.result;
      if (isString(args["renderer_id"])) {
        throw new Error(
          `No connected NodeTool renderer with id "${args["renderer_id"]}".`
        );
      }
      return emitAdvisoryUiHint(backendFor(options), {
        userId: options.userId,
        toolName: "ui_timeline_seek",
        rawArgs: args
      });
    }
  );

  registerTool(
    "ui_switch_tab",
    "Switch tab on a connected editor, or emit a write-free advisory documents.uiHint event when headless (no DB writes).",
    {
      tab_index: z.number().int().nonnegative().optional(),
      tab_id: z.string().optional(),
      kind: liveDocumentKindInputSchema.optional(),
      document_id: z.string().optional(),
      workflow_id: z.string().optional(),
      timeline_id: z.string().optional(),
      renderer_id: z.string().optional()
    },
    async (args) => {
      const live = await options.executeFrontend("ui_switch_tab", args);
      if (live.handled) return live.result;
      if (isString(args["renderer_id"])) {
        throw new Error(
          `No connected NodeTool renderer with id "${args["renderer_id"]}".`
        );
      }
      return emitAdvisoryUiHint(backendFor(options), {
        userId: options.userId,
        toolName: "ui_switch_tab",
        rawArgs: args
      });
    }
  );

  // ── 2. Headless nodetool-timeline-render frame capture ─────────────────────

  registerTool(
    "capture_frame",
    "Capture composited timeline frame(s) headlessly via nodetool-timeline-render (stills or frame-server). Returns a structured error if the binary is not installed.",
    FRAME_CAPTURE_SCHEMA,
    async (args) => handleHeadlessTimelineFrameCapture(options, "capture_frame", args)
  );

  registerTool(
    "ui_timeline_capture_frame",
    "Capture a composited timeline frame via a connected editor or headlessly via nodetool-timeline-render (stills or frame-server).",
    FRAME_CAPTURE_SCHEMA,
    async (args) =>
      handleHeadlessTimelineFrameCapture(options, "ui_timeline_capture_frame", args)
  );

  const previewSpec = capabilityForName("preview_timeline_frame").spec;
  const previewInputSchema = sharedZodSchema("preview_timeline_frame", () =>
    jsonSchemaToZodObject(previewSpec.inputSchema)
  );
  server.registerTool(
    "preview_timeline_frame",
    {
      description:
        `${previewSpec.description} On headless nodetool MCP, delegates to ` +
        "nodetool-timeline-render (stills or frame-server) and returns a " +
        "structured error if the binary is not installed.",
      inputSchema: previewInputSchema
    },
    async (args: Record<string, unknown>) => {
      try {
        return asToolResponse(
          await handleHeadlessTimelineFrameCapture(
            options,
            "preview_timeline_frame",
            args ?? {}
          )
        );
      } catch (err) {
        return errorResponse(err);
      }
    }
  );
  registered.push("preview_timeline_frame");

  // ── 3. TimelineMcpHost paid / authoring / catalog direct tools ─────────────

  registerTool(
    "generate_clip",
    "Create a generated media clip on a timeline and optionally start provider generation headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      kind: z.enum([
        "text-to-video",
        "text-to-image",
        "text-to-audio",
        "text-to-music",
        "image-to-video",
        "image-to-image"
      ]),
      prompt: z.string(),
      trackId: z.string().optional(),
      startMs: z.number().optional(),
      durationMs: z.number().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      voice: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      aspectRatio: z.string().optional(),
      resolution: z.string().optional(),
      autoGenerate: z.boolean().optional()
    },
    async (args) => {
      const resolved = await resolveLiveDocumentId(
        options.userId,
        "timeline",
        String(args["timeline_id"])
      );
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const timelineId = resolved.id;
      const backend = backendFor(options);
      try {
        await backend.getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: timelineId
        });
      } catch (error) {
        if (error instanceof DocumentBackendError) {
          return {
            ok: false,
            error: error.conflictCode ?? "not_found",
            message: error.message
          };
        }
        throw error;
      }

      const kind = String(args["kind"]);
      const mediaType = mediaTypeForGenerateKind(kind);
      const trackType = trackTypeForMediaType(mediaType);
      const prompt = String(args["prompt"]);
      const durationMs =
        typeof args["durationMs"] === "number" && args["durationMs"] > 0
          ? args["durationMs"]
          : mediaType === "image"
            ? 3000
            : 5000;
      const autoGenerate = args["autoGenerate"] !== false;

      let generated: unknown = undefined;
      let generatedAssetId: string | undefined;
      if (autoGenerate) {
        await options.ensureProviders();
        const capabilityName =
          kind === "text-to-image" || kind === "image-to-image"
            ? "generate_image"
            : kind === "text-to-video" || kind === "image-to-video"
              ? "generate_video"
              : kind === "text-to-music"
                ? "generate_music"
                : "generate_speech";
        try {
          generated = await options.capabilityRun.invoke(capabilityName, {
            ...(capabilityName === "generate_speech"
              ? { text: prompt }
              : { prompt }),
            ...(isString(args["provider"]) && { provider: args["provider"] }),
            ...(isString(args["model"]) && { model: args["model"] }),
            ...(isString(args["voice"]) && { voice: args["voice"] }),
            ...(typeof args["width"] === "number" && { width: args["width"] }),
            ...(typeof args["height"] === "number" && { height: args["height"] }),
            ...(isString(args["aspectRatio"]) && { aspect_ratio: args["aspectRatio"] }),
            ...(isString(args["resolution"]) && { resolution: args["resolution"] }),
            ...(mediaType !== "image" && {
              duration_seconds: Math.max(1, Math.round(durationMs / 1000))
            })
          });
        } catch (error) {
          return {
            ok: false,
            stage: "generation",
            error: "generation_failed",
            message: error instanceof Error ? error.message : String(error)
          };
        }
        const genErr = generationErrorOf(generated);
        if (genErr) {
          return {
            ok: false,
            stage: "generation",
            error: genErr,
            generation: generated
          };
        }
        generatedAssetId = generationAssetIdOf(generated);
      }

      const clipId = newHex32Id();
      try {
        const committed = await commitTimelineOps(
          options,
          timelineId,
          `Generate ${mediaType} clip`,
          (doc) => {
            const existingTracks = tracksOf(doc);
            const requestedTrackId = isString(args["trackId"])
              ? args["trackId"]
              : undefined;
            let trackId = requestedTrackId;
            const ops: DocumentOperation[] = [];
            if (requestedTrackId) {
              const found = existingTracks.find((t) => t["id"] === requestedTrackId);
              if (!found) {
                return {
                  error: "track_not_found",
                  message: `Track "${requestedTrackId}" was not found on timeline ${timelineId}.`
                };
              }
            } else {
              const match = existingTracks.find((t) => t["type"] === trackType);
              if (match && isString(match["id"])) {
                trackId = match["id"];
              } else {
                trackId = newHex32Id();
                ops.push({
                  op: "createTrack",
                  type: trackType,
                  name: trackType === "audio" ? "Audio" : "Video",
                  trackId
                } as DocumentOperation);
              }
            }
            const startMs =
              typeof args["startMs"] === "number" && args["startMs"] >= 0
                ? args["startMs"]
                : trackEndMs(doc, trackId!);
            const clip: Record<string, unknown> = {
              id: clipId,
              trackId,
              mediaType,
              name: prompt.slice(0, 48) || `Generated ${mediaType}`,
              startMs,
              durationMs,
              sourceOffsetMs: 0,
              ...(generatedAssetId && {
                currentAssetId: generatedAssetId,
                assets: [generatedAssetId]
              }),
              generationBinding: {
                kind,
                prompt,
                ...(isString(args["provider"]) && { provider: args["provider"] }),
                ...(isString(args["model"]) && { model: args["model"] }),
                ...(isString(args["voice"]) && { voice: args["voice"] }),
                ...(typeof args["width"] === "number" && { width: args["width"] }),
                ...(typeof args["height"] === "number" && { height: args["height"] }),
                ...(isString(args["aspectRatio"]) && { aspectRatio: args["aspectRatio"] }),
                ...(isString(args["resolution"]) && { resolution: args["resolution"] }),
                status: generatedAssetId ? "ready" : "pending"
              }
            };
            ops.push({ op: "addClip", clip } as DocumentOperation);
            return {
              ops,
              extra: {
                clip_id: clipId,
                track_id: trackId,
                ...(generatedAssetId && { asset_id: generatedAssetId }),
                ...(generated !== undefined && { generation: generated })
              }
            };
          }
        );
        if (committed["ok"] === false) {
          return {
            ...committed,
            stage: "attachment",
            ...(generated !== undefined && { generation: generated })
          };
        }
        return committed;
      } catch (error) {
        return {
          ok: false,
          stage: "attachment",
          error: "attachment_failed",
          message: error instanceof Error ? error.message : String(error),
          ...(generated !== undefined && { generation: generated })
        };
      }
    }
  );

  registerTool(
    "generatively_edit_clip",
    "Start a nondestructive generative edit on a timeline clip headlessly via DocumentBackend and the provider registry.",
    {
      timeline_id: z.string(),
      clip_id: z.string(),
      instruction: z.string(),
      provider: z.string().optional(),
      model: z.string().optional()
    },
    async (args) => {
      await options.ensureProviders();
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(
        options,
        String(timeline_id),
        "generatively_edit_clip",
        rest
      );
    }
  );

  registerTool(
    "edit_video",
    "Edit a video clip on a timeline with a video-to-video model headlessly via DocumentBackend and the provider registry.",
    {
      timeline_id: z.string(),
      clip_id: z.string(),
      prompt: z.string(),
      provider: z.string(),
      model: z.string(),
      background: z.boolean().optional()
    },
    async (args) => {
      await options.ensureProviders();
      const { timeline_id, clip_id, prompt, provider, model } = args;
      return runEditTimelineOp(options, String(timeline_id), "generatively_edit_clip", {
        clip_id,
        instruction: prompt,
        provider,
        model
      });
    }
  );

  registerTool(
    "generate_from_beats",
    "Turn a timeline's beat plan into generated clips headlessly via DocumentBackend and the provider registry.",
    {
      timeline_id: z.string(),
      provider: z.string().optional(),
      model: z.string().optional(),
      voice: z.string().optional(),
      music: z.boolean().optional()
    },
    async (args) => {
      await options.ensureProviders();
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(
        options,
        String(timeline_id),
        "generate_from_beats",
        rest
      );
    }
  );

  registerTool(
    "plan_beats",
    "Write or update a timeline beat plan headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      beats: z.array(z.record(z.string(), z.unknown())).optional(),
      replan: z.boolean().optional()
    },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Plan beats", (doc) => {
        const existingSetup = isRecord(doc["setup"]) ? { ...doc["setup"] } : {};
        const beats = Array.isArray(args["beats"])
          ? args["beats"]
          : args["replan"] === true
            ? []
            : Array.isArray(existingSetup["beats"])
              ? existingSetup["beats"]
              : [];
        return {
          ops: [
            {
              op: "setTimelineMeta",
              setup: { ...existingSetup, beats }
            } as DocumentOperation
          ],
          extra: { beats_count: beats.length }
        };
      })
  );

  registerTool(
    "set_clip_binding",
    "Update a generated clip's recipe binding headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      target: z.string(),
      prompt: z.string().optional(),
      negativePrompt: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      voice: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      aspectRatio: z.string().optional(),
      resolution: z.string().optional(),
      strength: z.number().optional(),
      numInferenceSteps: z.number().optional(),
      regenerate: z.boolean().optional()
    },
    async (args) => {
      await options.ensureProviders();
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(
        options,
        String(timeline_id),
        "set_clip_binding",
        rest
      );
    }
  );

  registerTool(
    "music_generate",
    "Generate music through the configured provider registry and attach it to a timeline headlessly.",
    {
      timeline_id: z.string(),
      prompt: z.string(),
      provider: z.string().optional(),
      model: z.string().optional(),
      trackId: z.string().optional(),
      startMs: z.number().optional(),
      durationMs: z.number().optional(),
      duration_seconds: z.number().optional(),
      background: z.boolean().optional()
    },
    async (args) => {
      const resolved = await resolveLiveDocumentId(
        options.userId,
        "timeline",
        String(args["timeline_id"])
      );
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const timelineId = resolved.id;
      const backend = backendFor(options);
      let snapshot;
      try {
        snapshot = await backend.getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: timelineId
        });
      } catch (error) {
        if (error instanceof DocumentBackendError) {
          return {
            ok: false,
            stage: "validation",
            error: error.conflictCode ?? "not_found",
            message: error.message
          };
        }
        throw error;
      }
      const doc = timelineDocOf(snapshot);
      if (isString(args["trackId"])) {
        const exists = tracksOf(doc).some((t) => t["id"] === args["trackId"]);
        if (!exists) {
          return {
            ok: false,
            stage: "validation",
            error: "track_not_found",
            message: `Track "${args["trackId"]}" was not found on timeline ${timelineId}.`
          };
        }
      }

      await options.ensureProviders();
      let generated: unknown;
      try {
        generated = await options.capabilityRun.invoke("generate_music", {
          prompt: args["prompt"],
          ...(isString(args["provider"]) && { provider: args["provider"] }),
          ...(isString(args["model"]) && { model: args["model"] }),
          ...(typeof args["duration_seconds"] === "number" && {
            duration_seconds: args["duration_seconds"]
          }),
          ...(typeof args["background"] === "boolean" && {
            background: args["background"]
          })
        });
      } catch (error) {
        return {
          ok: false,
          stage: "generation",
          error: "generation_failed",
          message: error instanceof Error ? error.message : String(error)
        };
      }
      const genErr = generationErrorOf(generated);
      if (genErr) {
        return {
          ok: false,
          stage: "generation",
          error: genErr,
          generation: generated
        };
      }
      const assetId = generationAssetIdOf(generated);
      if (!assetId) {
        return {
          ok: false,
          stage: "generation",
          error: "missing_generated_asset",
          message: "generate_music did not return an asset_id.",
          generation: generated
        };
      }

      const clipId = newHex32Id();
      try {
        const attached = await commitTimelineOps(
          options,
          timelineId,
          "Attach generated music",
          (currentDoc) => {
            const existingTracks = tracksOf(currentDoc);
            let trackId = isString(args["trackId"]) ? args["trackId"] : undefined;
            const ops: DocumentOperation[] = [];
            if (trackId) {
              if (!existingTracks.some((t) => t["id"] === trackId)) {
                return {
                  error: "track_not_found",
                  message: `Track "${trackId}" was not found on timeline ${timelineId}.`
                };
              }
            } else {
              const audioTrack = existingTracks.find((t) => t["type"] === "audio");
              if (audioTrack && isString(audioTrack["id"])) {
                trackId = audioTrack["id"];
              } else {
                trackId = newHex32Id();
                ops.push({
                  op: "createTrack",
                  type: "audio",
                  name: "Music",
                  trackId
                } as DocumentOperation);
              }
            }
            const durationMs =
              typeof args["durationMs"] === "number" && args["durationMs"] > 0
                ? args["durationMs"]
                : typeof args["duration_seconds"] === "number" && args["duration_seconds"] > 0
                  ? Math.round(args["duration_seconds"] * 1000)
                  : 30_000;
            const startMs =
              typeof args["startMs"] === "number" && args["startMs"] >= 0
                ? args["startMs"]
                : trackEndMs(currentDoc, trackId!);
            ops.push({
              op: "addClip",
              clip: {
                id: clipId,
                trackId,
                mediaType: "audio",
                name: String(args["prompt"]).slice(0, 48) || "Generated Music",
                startMs,
                durationMs,
                sourceOffsetMs: 0,
                currentAssetId: assetId,
                assets: [assetId],
                prompt: String(args["prompt"]),
                ...(isString(args["provider"]) && { provider: args["provider"] }),
                ...(isString(args["model"]) && { model: args["model"] }),
                generationBinding: {
                  kind: "text-to-music",
                  prompt: String(args["prompt"]),
                  ...(isString(args["provider"]) && { provider: args["provider"] }),
                  ...(isString(args["model"]) && { model: args["model"] }),
                  status: "ready"
                }
              }
            } as DocumentOperation);
            return {
              ops,
              extra: {
                clip_id: clipId,
                track_id: trackId,
                asset_id: assetId,
                generation: generated
              }
            };
          }
        );
        if (attached["ok"] === false) {
          return { ...attached, stage: "attachment", generation: generated };
        }
        return attached;
      } catch (error) {
        return {
          ok: false,
          stage: "attachment",
          error: "attachment_failed",
          message: error instanceof Error ? error.message : String(error),
          generation: generated
        };
      }
    }
  );

  registerTool(
    "music_regenerate",
    "Regenerate a music clip on a timeline headlessly using its stored binding or updated prompt.",
    {
      timeline_id: z.string(),
      clip_id: z.string(),
      prompt: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      duration_seconds: z.number().optional(),
      background: z.boolean().optional()
    },
    async (args) => {
      const resolved = await resolveLiveDocumentId(
        options.userId,
        "timeline",
        String(args["timeline_id"])
      );
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const timelineId = resolved.id;
      const requestedClipId = String(args["clip_id"]);
      let snapshot;
      try {
        snapshot = await backendFor(options).getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: timelineId
        });
      } catch (error) {
        if (error instanceof DocumentBackendError) {
          return {
            ok: false,
            stage: "validation",
            error: error.conflictCode ?? "not_found",
            message: error.message
          };
        }
        throw error;
      }
      const doc = timelineDocOf(snapshot);
      const clip = findClipByTarget(doc, requestedClipId);
      if (!clip || !isString(clip["id"])) {
        return {
          ok: false,
          stage: "validation",
          error: "clip_not_found",
          message: `Clip "${requestedClipId}" was not found on timeline ${timelineId}.`
        };
      }
      const clipId = clip["id"];
      const binding = isRecord(clip["generationBinding"])
        ? clip["generationBinding"]
        : {};
      const prompt = isString(args["prompt"])
        ? args["prompt"]
        : isString(clip["prompt"])
          ? clip["prompt"]
          : isString(binding["prompt"])
            ? binding["prompt"]
            : "";
      const provider = isString(args["provider"])
        ? args["provider"]
        : isString(clip["provider"])
          ? clip["provider"]
          : isString(binding["provider"])
            ? binding["provider"]
            : undefined;
      const model = isString(args["model"])
        ? args["model"]
        : isString(clip["model"])
          ? clip["model"]
          : isString(binding["model"])
            ? binding["model"]
            : undefined;
      if (!prompt) {
        return {
          ok: false,
          stage: "validation",
          error: "missing_music_prompt",
          message: "Provide prompt or select a music clip with a stored prompt."
        };
      }

      await options.ensureProviders();
      let generated: unknown;
      try {
        generated = await options.capabilityRun.invoke("generate_music", {
          prompt,
          ...(provider !== undefined && { provider }),
          ...(model !== undefined && { model }),
          ...(typeof args["duration_seconds"] === "number" && {
            duration_seconds: args["duration_seconds"]
          }),
          ...(typeof args["background"] === "boolean" && {
            background: args["background"]
          })
        });
      } catch (error) {
        return {
          ok: false,
          stage: "generation",
          error: "generation_failed",
          message: error instanceof Error ? error.message : String(error)
        };
      }
      const genErr = generationErrorOf(generated);
      if (genErr) {
        return {
          ok: false,
          stage: "generation",
          error: genErr,
          generation: generated
        };
      }
      const assetId = generationAssetIdOf(generated);
      if (!assetId) {
        return {
          ok: false,
          stage: "generation",
          error: "missing_generated_asset",
          message: "generate_music did not return an asset_id.",
          generation: generated
        };
      }

      try {
        const patched = await commitTimelineOps(
          options,
          timelineId,
          "Regenerate music clip",
          (currentDoc) => {
            const currentClip = findClipByTarget(currentDoc, clipId);
            if (!currentClip || !isString(currentClip["id"])) {
              return {
                error: "clip_not_found",
                message: `Clip "${clipId}" was removed before the regenerated asset could be attached.`
              };
            }
            const prevAssets = Array.isArray(currentClip["assets"])
              ? currentClip["assets"].filter((a): a is string => isString(a))
              : [];
            const nextAssets = prevAssets.includes(assetId)
              ? prevAssets
              : [...prevAssets, assetId];
            const currentBinding = isRecord(currentClip["generationBinding"])
              ? currentClip["generationBinding"]
              : {};
            return {
              ops: [
                {
                  op: "patchClip",
                  clipId: currentClip["id"],
                  patch: {
                    currentAssetId: assetId,
                    assets: nextAssets,
                    prompt,
                    ...(provider !== undefined && { provider }),
                    ...(model !== undefined && { model }),
                    generationBinding: {
                      ...currentBinding,
                      kind: "text-to-music",
                      prompt,
                      ...(provider !== undefined && { provider }),
                      ...(model !== undefined && { model }),
                      status: "ready"
                    }
                  }
                } as DocumentOperation
              ],
              extra: {
                clip_id: currentClip["id"],
                asset_id: assetId,
                generation: generated
              }
            };
          }
        );
        if (patched["ok"] === false) {
          return { ...patched, stage: "attachment", generation: generated };
        }
        return patched;
      } catch (error) {
        return {
          ok: false,
          stage: "attachment",
          error: "attachment_failed",
          message: error instanceof Error ? error.message : String(error),
          generation: generated
        };
      }
    }
  );

  registerTool(
    "music_add_instrument",
    "Add a MIDI instrument track or assign an instrument on a timeline headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      track_id: z.string().optional(),
      name: z.string().optional(),
      instrument: z.string(),
      settings: z.record(z.string(), z.unknown()).optional()
    },
    async (args) => {
      const timelineId = String(args["timeline_id"]);
      const instrumentName = String(args["instrument"]);
      const instrumentSettings = isRecord(args["settings"]) ? args["settings"] : {};
      const instrumentPayload = {
        ...instrumentSettings,
        device: isString(instrumentSettings["device"])
          ? instrumentSettings["device"]
          : instrumentName,
        type: isString(instrumentSettings["type"])
          ? instrumentSettings["type"]
          : "juce"
      };

      return commitTimelineOps(
        options,
        timelineId,
        isString(args["track_id"]) ? "Set track instrument" : "Add instrument track",
        (doc) => {
          if (isString(args["track_id"])) {
            const targetTrack = tracksOf(doc).find((t) => t["id"] === args["track_id"]);
            if (!targetTrack || !isString(targetTrack["id"])) {
              return {
                error: "track_not_found",
                message: `Track "${args["track_id"]}" was not found.`
              };
            }
            return {
              ops: [
                {
                  op: "setTrackInstrument",
                  trackId: targetTrack["id"],
                  instrument: instrumentPayload
                } as DocumentOperation
              ],
              extra: { track_id: targetTrack["id"], instrument: instrumentPayload }
            };
          }
          const trackId = newHex32Id();
          return {
            ops: [
              {
                op: "createTrack",
                type: "midi",
                name: isString(args["name"]) ? args["name"] : instrumentName,
                trackId
              } as DocumentOperation,
              {
                op: "setTrackInstrument",
                trackId,
                instrument: instrumentPayload
              } as DocumentOperation
            ],
            extra: { track_id: trackId, instrument: instrumentPayload }
          };
        }
      );
    }
  );

  registerTool(
    "ui_timeline_get_state",
    "Read a timeline sequence headlessly via DocumentBackend (zero Qt window required).",
    { timeline_id: z.string() },
    async (args) => {
      const resolved = await resolveLiveDocumentId(
        options.userId,
        "timeline",
        String(args["timeline_id"])
      );
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      return serializeDocumentSnapshot(
        await backendFor(options).getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: resolved.id
        })
      );
    }
  );

  registerTool(
    "ui_timeline_move_clip",
    "Move a clip on a timeline headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      target: z.string(),
      startMs: z.number().optional(),
      trackId: z.string().optional()
    },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Move clip", (doc) => {
        const clip = findClipByTarget(doc, String(args["target"]));
        if (!clip || !isString(clip["id"])) {
          return { error: "clip_not_found", message: `Clip "${String(args["target"])}" was not found.` };
        }
        const currentStart = typeof clip["startMs"] === "number" ? clip["startMs"] : 0;
        const deltaMs =
          typeof args["startMs"] === "number" ? args["startMs"] - currentStart : 0;
        return {
          ops: [
            {
              op: "moveClips",
              clipId: clip["id"],
              deltaMs,
              ...(isString(args["trackId"]) && { toTrackId: args["trackId"] })
            } as DocumentOperation
          ],
          extra: { clip_id: clip["id"] }
        };
      })
  );

  registerTool(
    "ui_timeline_delete_clip",
    "Delete a clip from a timeline headlessly via DocumentBackend.",
    { timeline_id: z.string(), target: z.string() },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Delete clip", (doc) => {
        const clip = findClipByTarget(doc, String(args["target"]));
        if (!clip || !isString(clip["id"])) {
          return { error: "clip_not_found", message: `Clip "${String(args["target"])}" was not found.` };
        }
        return {
          ops: [{ op: "deleteClips", clipId: clip["id"] } as DocumentOperation],
          extra: { clip_id: clip["id"] }
        };
      })
  );

  registerTool(
    "ui_timeline_split_clip",
    "Split a clip on a timeline headlessly via DocumentBackend.",
    { timeline_id: z.string(), target: z.string(), atMs: z.number().optional() },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Split clip", (doc) => {
        const clip = findClipByTarget(doc, String(args["target"]));
        if (!clip || !isString(clip["id"])) {
          return { error: "clip_not_found", message: `Clip "${String(args["target"])}" was not found.` };
        }
        const startMs = typeof clip["startMs"] === "number" ? clip["startMs"] : 0;
        const durationMs = typeof clip["durationMs"] === "number" ? clip["durationMs"] : 0;
        const atMs =
          typeof args["atMs"] === "number" ? args["atMs"] : startMs + durationMs / 2;
        return {
          ops: [
            {
              op: "splitClips",
              scope: "clip",
              clipId: clip["id"],
              atMs
            } as DocumentOperation
          ],
          extra: { clip_id: clip["id"], at_ms: atMs }
        };
      })
  );

  registerTool(
    "ui_timeline_apply_take",
    "Accept a completed candidate take on a timeline clip headlessly via DocumentBackend.",
    { timeline_id: z.string(), clip_id: z.string(), take_id: z.string() },
    async (args) => {
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(options, String(timeline_id), "apply_take", rest);
    }
  );

  registerTool(
    "ui_timeline_set_setup",
    "Update video setup metadata on a timeline headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      stage: z.enum(["idea", "format", "review", "look", "done"]).optional(),
      brief: z.string().optional(),
      format: z.string().optional(),
      voiceover: z.boolean().optional()
    },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Update setup", (doc) => {
        const existingSetup = isRecord(doc["setup"]) ? { ...doc["setup"] } : {};
        const nextSetup: Record<string, unknown> = {
          ...existingSetup,
          ...(isString(args["stage"]) && { stage: args["stage"] }),
          ...(isString(args["brief"]) && { brief: args["brief"] }),
          ...(isString(args["format"]) && { format: args["format"] }),
          ...(typeof args["voiceover"] === "boolean" && { voiceover: args["voiceover"] })
        };
        return {
          ops: [{ op: "setTimelineMeta", setup: nextSetup } as DocumentOperation],
          extra: { setup: nextSetup }
        };
      })
  );

  registerTool(
    "ui_timeline_update_beat",
    "Update one beat in a timeline plan headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      beat: z.string(),
      prompt: z.string().optional(),
      durationMs: z.number().optional(),
      transition: z.string().nullable().optional(),
      voiceover: z.string().optional(),
      music: z.boolean().optional()
    },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Update beat", (doc) => {
        const existingSetup = isRecord(doc["setup"]) ? { ...doc["setup"] } : {};
        const beats = Array.isArray(existingSetup["beats"])
          ? existingSetup["beats"].map((b) => (isRecord(b) ? { ...b } : b))
          : [];
        const target = String(args["beat"]);
        const index = beats.findIndex(
          (b, i) =>
            (isRecord(b) && (b["id"] === target || b["label"] === target)) ||
            String(i) === target
        );
        if (index < 0 || !isRecord(beats[index])) {
          return { error: "beat_not_found", message: `Beat "${target}" was not found.` };
        }
        const current = beats[index] as Record<string, unknown>;
        beats[index] = {
          ...current,
          ...(isString(args["prompt"]) && { prompt: args["prompt"] }),
          ...(typeof args["durationMs"] === "number" && { durationMs: args["durationMs"] }),
          ...(args["transition"] !== undefined && { transition: args["transition"] }),
          ...(isString(args["voiceover"]) && { voiceover: args["voiceover"] }),
          ...(typeof args["music"] === "boolean" && { music: args["music"] })
        };
        return {
          ops: [
            {
              op: "setTimelineMeta",
              setup: { ...existingSetup, beats }
            } as DocumentOperation
          ],
          extra: { beat: target }
        };
      })
  );

  registerTool(
    "ui_timeline_remove_beat",
    "Remove a beat from a timeline plan headlessly via DocumentBackend.",
    { timeline_id: z.string(), beat: z.string() },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Remove beat", (doc) => {
        const existingSetup = isRecord(doc["setup"]) ? { ...doc["setup"] } : {};
        const beats = Array.isArray(existingSetup["beats"])
          ? existingSetup["beats"]
          : [];
        const target = String(args["beat"]);
        const nextBeats = beats.filter(
          (b, i) =>
            !(
              (isRecord(b) && (b["id"] === target || b["label"] === target)) ||
              String(i) === target
            )
        );
        if (nextBeats.length === beats.length) {
          return { error: "beat_not_found", message: `Beat "${target}" was not found.` };
        }
        return {
          ops: [
            {
              op: "setTimelineMeta",
              setup: { ...existingSetup, beats: nextBeats }
            } as DocumentOperation
          ],
          extra: { beat: target }
        };
      })
  );

  registerTool(
    "ui_timeline_add_marker",
    "Add a marker or review note to a timeline headlessly via DocumentBackend.",
    {
      timeline_id: z.string(),
      timeMs: z.number().optional(),
      time: z.number().optional(),
      label: z.string().optional(),
      note: z.string().optional(),
      color: z.string().optional(),
      durationMs: z.number().optional()
    },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Add marker", () => {
        const timeMs =
          typeof args["timeMs"] === "number"
            ? args["timeMs"]
            : typeof args["time"] === "number"
              ? args["time"] * 1000
              : 0;
        const markerId = newHex32Id();
        return {
          ops: [
            {
              op: "markers.add",
              id: markerId,
              timeMs,
              ...(isString(args["label"]) && { label: args["label"] }),
              ...(isString(args["note"]) && { note: args["note"] }),
              ...(isString(args["color"]) && { color: args["color"] }),
              ...(typeof args["durationMs"] === "number" && {
                durationMs: args["durationMs"]
              })
            } as DocumentOperation
          ],
          extra: { marker_id: markerId, time_ms: timeMs }
        };
      })
  );

  registerTool(
    "ui_timeline_delete_marker",
    "Delete a marker from a timeline headlessly via DocumentBackend.",
    { timeline_id: z.string(), target: z.string().optional(), id: z.string().optional() },
    async (args) =>
      commitTimelineOps(options, String(args["timeline_id"]), "Delete marker", (doc) => {
        const rawTarget = isString(args["id"])
          ? args["id"]
          : isString(args["target"])
            ? args["target"]
            : "";
        if (!rawTarget) {
          return {
            error: "marker_id_required",
            message: "Provide id or target to delete a marker."
          };
        }
        const marker = findMarkerByTarget(doc, rawTarget);
        if (!marker || !isString(marker["id"])) {
          return {
            error: "marker_not_found",
            message: `Marker "${rawTarget}" was not found.`
          };
        }
        return {
          ops: [{ op: "markers.remove", id: marker["id"] } as DocumentOperation],
          extra: { marker_id: marker["id"] }
        };
      })
  );

  registerTool(
    "ui_timeline_list_commands",
    "List headless timeline editor commands available through ui_timeline_run_command.",
    {},
    async () => ({
      ok: true,
      commands: HEADLESS_TIMELINE_COMMANDS
    })
  );

  registerTool(
    "ui_timeline_run_command",
    "Run a headless timeline editor command (including undo/redo via DocumentBackend).",
    {
      timeline_id: z.string(),
      command: z.string(),
      args: z.record(z.string(), z.unknown()).optional()
    },
    async (args) => {
      const resolved = await resolveLiveDocumentId(
        options.userId,
        "timeline",
        String(args["timeline_id"])
      );
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const timelineId = resolved.id;
      const commandId = String(args["command"]);
      const commandArgs = isRecord(args["args"]) ? args["args"] : {};
      if (commandId === "undo" || commandId === "redo") {
        const backend = backendFor(options);
        const snapshot = await backend.getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: timelineId
        });
        const outcome =
          commandId === "undo"
            ? await backend.undo({
                userId: options.userId,
                kind: "timeline",
                id: timelineId,
                expectedRevision: snapshot.revision,
                mutationId: newHex32Id(),
                editingInstance: "mcp"
              })
            : await backend.redo({
                userId: options.userId,
                kind: "timeline",
                id: timelineId,
                expectedRevision: snapshot.revision,
                mutationId: newHex32Id(),
                editingInstance: "mcp"
              });
        return serializeDocumentOutcome(outcome);
      }
      if (commandId === "add_marker") {
        return commitTimelineOps(options, timelineId, "Add marker", () => {
          const timeMs =
            typeof commandArgs["timeMs"] === "number"
              ? commandArgs["timeMs"]
              : typeof commandArgs["time"] === "number"
                ? commandArgs["time"] * 1000
                : 0;
          const markerId = newHex32Id();
          return {
            ops: [
              {
                op: "markers.add",
                id: markerId,
                timeMs,
                ...(isString(commandArgs["label"]) && { label: commandArgs["label"] }),
                ...(isString(commandArgs["note"]) && { note: commandArgs["note"] }),
                ...(isString(commandArgs["color"]) && { color: commandArgs["color"] }),
                ...(typeof commandArgs["durationMs"] === "number" && {
                  durationMs: commandArgs["durationMs"]
                })
              } as DocumentOperation
            ],
            extra: { marker_id: markerId, time_ms: timeMs }
          };
        });
      }
      if (commandId === "delete_marker") {
        return commitTimelineOps(options, timelineId, "Delete marker", (doc) => {
          const rawTarget = isString(commandArgs["id"])
            ? commandArgs["id"]
            : isString(commandArgs["target"])
              ? commandArgs["target"]
              : "";
          const marker = rawTarget ? findMarkerByTarget(doc, rawTarget) : undefined;
          if (!marker || !isString(marker["id"])) {
            return { error: "marker_not_found", message: `Marker "${rawTarget}" was not found.` };
          }
          return {
            ops: [{ op: "markers.remove", id: marker["id"] } as DocumentOperation],
            extra: { marker_id: marker["id"] }
          };
        });
      }
      if (commandId === "add_track") {
        return commitTimelineOps(options, timelineId, "Add track", () => {
          const trackId = isString(commandArgs["trackId"])
            ? commandArgs["trackId"]
            : newHex32Id();
          return {
            ops: [
              {
                op: "createTrack",
                type: isString(commandArgs["type"]) ? commandArgs["type"] : "video",
                ...(isString(commandArgs["name"]) && { name: commandArgs["name"] }),
                trackId
              } as DocumentOperation
            ],
            extra: { track_id: trackId }
          };
        });
      }
      return runEditTimelineOp(options, timelineId, commandId, commandArgs);
    }
  );

  registerTool(
    "ui_timeline_read_scopes",
    "Read audio/video scopes for a timeline headlessly via nodetool-timeline-render (no Qt window required).",
    {
      timeline_id: z.string(),
      time_ms: z.number().optional()
    },
    async (args) => {
      const captured = await runHeadlessFrameCapture(options, args);
      if (captured["ok"] !== true) {
        return captured;
      }
      const frames = Array.isArray(captured["frames"]) ? captured["frames"] : [];
      const first = frames.find((f) => isRecord(f) && isString(f["data_base64"]));
      if (!first || !isRecord(first) || !isString(first["data_base64"])) {
        return {
          ok: false,
          error: "scope_measurement_unavailable",
          message: "Renderer did not return inline PNG bytes required to compute scope measurements."
        };
      }
      const scopes = computePngScopes(Buffer.from(first["data_base64"], "base64"));
      if (!scopes) {
        return {
          ok: false,
          error: "scope_measurement_unavailable",
          message: "Captured frame could not be decoded as an 8-bit RGB/RGBA/grayscale PNG for scope analysis."
        };
      }
      return {
        ok: true,
        timeline_id: captured["timeline_id"],
        time_ms: first["time_ms"] ?? args["time_ms"] ?? 0,
        mode: captured["mode"],
        scopes
      };
    }
  );

  // ── 4. Live document read / edit / undo / redo across all 10 kinds ─────────

  registerTool(
    "document_get_snapshot",
    "Read a live document snapshot, integer revision, and undo/redo history across all 10 document kinds (including 'sketch' alias for 'image_document').",
    {
      kind: liveDocumentKindInputSchema,
      id: z.string().min(1)
    },
    async (args) => {
      const kind = normalizeLiveDocumentKind(
        liveDocumentKindInputSchema.parse(args["kind"])
      );
      const resolved = await resolveLiveDocumentId(options.userId, kind, String(args["id"]));
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      return serializeDocumentSnapshot(
        await getLiveDocumentSnapshot(backendFor(options), {
          userId: options.userId,
          kind,
          id: resolved.id
        })
      );
    }
  );

  registerTool(
    "document_apply_op",
    "Apply one atomic operation to any of the 10 live document kinds through DocumentBackend.",
    {
      kind: liveDocumentKindInputSchema,
      id: z.string().min(1),
      op: documentOperationSchema,
      expected_revision: z.number().int().nonnegative().optional(),
      mutation_id: z.string().optional(),
      label: z.string().optional(),
      group_id: z.string().optional(),
      node_type_contracts: z.record(z.string(), z.unknown()).optional()
    },
    async (args) => {
      const kind = normalizeLiveDocumentKind(
        liveDocumentKindInputSchema.parse(args["kind"])
      );
      const resolved = await resolveLiveDocumentId(options.userId, kind, String(args["id"]));
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const id = resolved.id;
      const backend = backendFor(options);
      const expectedRevision =
        typeof args["expected_revision"] === "number"
          ? args["expected_revision"]
          : (
              await backend.getSnapshot({
                userId: options.userId,
                kind,
                id
              })
            ).revision;
      const mutationId = isString(args["mutation_id"])
        ? args["mutation_id"]
        : newHex32Id();
      const outcome = await applyLiveDocumentOp(backend, {
        userId: options.userId,
        kind,
        id,
        op: args["op"] as DocumentOperation,
        expectedRevision,
        mutationId,
        idSeed: mutationId,
        editingInstance: "mcp",
        ...(isString(args["label"]) && { label: args["label"] }),
        ...(isString(args["group_id"]) && { groupId: args["group_id"] }),
        ...(isRecord(args["node_type_contracts"]) && {
          nodeTypeContracts: args["node_type_contracts"] as Record<string, never>
        })
      });
      return serializeDocumentOutcome(outcome);
    }
  );

  registerTool(
    "document_undo",
    "Undo the latest revision on any of the 10 live document kinds through DocumentBackend.",
    {
      kind: liveDocumentKindInputSchema,
      id: z.string().min(1),
      expected_revision: z.number().int().nonnegative().optional(),
      target_seq: z.number().int().positive().optional(),
      allow_cross_user_undo: z.boolean().optional()
    },
    async (args) => {
      const kind = normalizeLiveDocumentKind(
        liveDocumentKindInputSchema.parse(args["kind"])
      );
      const resolved = await resolveLiveDocumentId(options.userId, kind, String(args["id"]));
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const id = resolved.id;
      const backend = backendFor(options);
      const expectedRevision =
        typeof args["expected_revision"] === "number"
          ? args["expected_revision"]
          : (
              await backend.getSnapshot({
                userId: options.userId,
                kind,
                id
              })
            ).revision;
      const outcome = await backend.undo({
        userId: options.userId,
        kind,
        id,
        expectedRevision,
        mutationId: newHex32Id(),
        editingInstance: "mcp",
        ...(typeof args["target_seq"] === "number" && {
          targetSeq: args["target_seq"]
        }),
        ...(typeof args["allow_cross_user_undo"] === "boolean" && {
          allowCrossUserUndo: args["allow_cross_user_undo"]
        })
      });
      return serializeDocumentOutcome(outcome);
    }
  );

  registerTool(
    "document_redo",
    "Redo the latest undone revision on any of the 10 live document kinds through DocumentBackend.",
    {
      kind: liveDocumentKindInputSchema,
      id: z.string().min(1),
      expected_revision: z.number().int().nonnegative().optional(),
      target_seq: z.number().int().positive().optional()
    },
    async (args) => {
      const kind = normalizeLiveDocumentKind(
        liveDocumentKindInputSchema.parse(args["kind"])
      );
      const resolved = await resolveLiveDocumentId(options.userId, kind, String(args["id"]));
      if (!resolved.ok) {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      const id = resolved.id;
      const backend = backendFor(options);
      const expectedRevision =
        typeof args["expected_revision"] === "number"
          ? args["expected_revision"]
          : (
              await backend.getSnapshot({
                userId: options.userId,
                kind,
                id
              })
            ).revision;
      const outcome = await backend.redo({
        userId: options.userId,
        kind,
        id,
        expectedRevision,
        mutationId: newHex32Id(),
        editingInstance: "mcp",
        ...(typeof args["target_seq"] === "number" && {
          targetSeq: args["target_seq"]
        })
      });
      return serializeDocumentOutcome(outcome);
    }
  );

  return registered;
}
