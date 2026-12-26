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

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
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
  documentOperationSchema,
  liveDocumentKindInputSchema,
  normalizeLiveDocumentKind,
  type DocumentOperation,
  type DocumentUiHintType
} from "@nodetool-ai/protocol";
import { getServerDocumentBackend } from "./lib/document-backend.js";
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

  try {
    await backend.emitUiHint({
      userId: args.userId,
      kind,
      id,
      hintType,
      payload,
      editingInstance: "mcp"
    });
    return {
      ok: true,
      advisory: true,
      hint_type: hintType,
      kind,
      id,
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
  const timelineId = isString(rawArgs["timeline_id"])
    ? rawArgs["timeline_id"]
    : undefined;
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
    const count = Math.max(1, Math.round(Number(rawArgs["range"]["count"]) || 1));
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
    timesMs.push(0);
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

  const rendered = await invokeHeadlessTimelineRender(
    {
      ...(timelineId !== undefined && { timelineId }),
      ...(document !== undefined && { document }),
      timesMs,
      ...(width !== undefined && { width }),
      ...(height !== undefined && { height }),
      ...(mode !== undefined && { mode })
    },
    options.timelineRenderOptions
  );

  return rendered as unknown as Record<string, unknown>;
}

function asToolResponse(payload: unknown): CallToolResult {
  if (isRecord(payload) && payload["ok"] === false && isString(payload["error"])) {
    return {
      ...toToolResponse(payload),
      isError: true
    };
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
  return options.capabilityRun.invoke("edit_timeline", {
    timeline_id: timelineId,
    ops: [{ op, args }]
  });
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
      await options.ensureProviders();
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(options, String(timeline_id), "generate_clip", rest);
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
    async (args) => {
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(options, String(timeline_id), "plan_beats", rest);
    }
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
      await options.ensureProviders();
      const generated = await options.capabilityRun.invoke("generate_music", {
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
      if (
        isRecord(generated) &&
        isString(generated["asset_id"]) &&
        isString(args["timeline_id"])
      ) {
        const timelineResult = await runEditTimelineOp(
          options,
          args["timeline_id"],
          "add_media_clip",
          {
            asset_id: generated["asset_id"],
            mediaType: "audio",
            ...(isString(args["trackId"]) && { trackId: args["trackId"] }),
            ...(typeof args["startMs"] === "number" && { startMs: args["startMs"] }),
            ...(typeof args["durationMs"] === "number" && {
              durationMs: args["durationMs"]
            })
          }
        );
        return { ok: true, generation: generated, timeline: timelineResult };
      }
      return generated;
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
      await options.ensureProviders();
      const timelineId = String(args["timeline_id"]);
      const clipId = String(args["clip_id"]);
      let prompt = isString(args["prompt"]) ? args["prompt"] : "";
      let provider = isString(args["provider"]) ? args["provider"] : undefined;
      let model = isString(args["model"]) ? args["model"] : undefined;

      if (!prompt) {
        const snapshot = await backendFor(options).getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: timelineId
        });
        const doc = isRecord(snapshot.document) ? snapshot.document : {};
        const clips = Array.isArray(doc["clips"]) ? doc["clips"] : [];
        const clip = clips.find(
          (entry) => isRecord(entry) && entry["id"] === clipId
        );
        if (isRecord(clip)) {
          if (isString(clip["prompt"])) prompt = clip["prompt"];
          if (!provider && isString(clip["provider"])) provider = clip["provider"];
          if (!model && isString(clip["model"])) model = clip["model"];
        }
      }
      if (!prompt) {
        return {
          ok: false,
          error: "missing_music_prompt",
          message: "Provide prompt or select a music clip with a stored prompt."
        };
      }
      const generated = await options.capabilityRun.invoke("generate_music", {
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
      return { ok: true, clip_id: clipId, timeline_id: timelineId, generation: generated };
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
      if (isString(args["track_id"])) {
        return runEditTimelineOp(options, timelineId, "set_track_instrument", {
          trackId: args["track_id"],
          instrument: args["instrument"],
          ...(isRecord(args["settings"]) && { settings: args["settings"] })
        });
      }
      return options.capabilityRun.invoke("edit_timeline", {
        timeline_id: timelineId,
        ops: [
          {
            op: "add_track",
            args: {
              type: "midi",
              name: isString(args["name"]) ? args["name"] : String(args["instrument"])
            }
          }
        ]
      });
    }
  );

  registerTool(
    "ui_timeline_get_state",
    "Read a timeline sequence headlessly via DocumentBackend (zero Qt window required).",
    { timeline_id: z.string() },
    async (args) =>
      serializeDocumentSnapshot(
        await backendFor(options).getSnapshot({
          userId: options.userId,
          kind: "timeline",
          id: String(args["timeline_id"])
        })
      )
  );

  for (const [toolName, op, desc, shape] of [
    [
      "ui_timeline_move_clip",
      "move_clip",
      "Move a clip on a timeline headlessly via DocumentBackend.",
      { timeline_id: z.string(), target: z.string(), startMs: z.number().optional(), trackId: z.string().optional() }
    ],
    [
      "ui_timeline_delete_clip",
      "delete_clip",
      "Delete a clip from a timeline headlessly via DocumentBackend.",
      { timeline_id: z.string(), target: z.string() }
    ],
    [
      "ui_timeline_split_clip",
      "split_clip",
      "Split a clip on a timeline headlessly via DocumentBackend.",
      { timeline_id: z.string(), target: z.string(), atMs: z.number().optional() }
    ],
    [
      "ui_timeline_apply_take",
      "apply_take",
      "Accept a completed candidate take on a timeline clip headlessly via DocumentBackend.",
      { timeline_id: z.string(), clip_id: z.string(), take_id: z.string() }
    ],
    [
      "ui_timeline_set_setup",
      "set_setup",
      "Update video setup metadata on a timeline headlessly via DocumentBackend.",
      {
        timeline_id: z.string(),
        stage: z.enum(["idea", "format", "review", "look", "done"]).optional(),
        brief: z.string().optional(),
        format: z.string().optional(),
        voiceover: z.boolean().optional()
      }
    ],
    [
      "ui_timeline_update_beat",
      "update_beat",
      "Update one beat in a timeline plan headlessly via DocumentBackend.",
      {
        timeline_id: z.string(),
        beat: z.string(),
        prompt: z.string().optional(),
        durationMs: z.number().optional(),
        transition: z.string().nullable().optional(),
        voiceover: z.string().optional(),
        music: z.boolean().optional()
      }
    ],
    [
      "ui_timeline_remove_beat",
      "remove_beat",
      "Remove a beat from a timeline plan headlessly via DocumentBackend.",
      { timeline_id: z.string(), beat: z.string() }
    ],
    [
      "ui_timeline_add_marker",
      "add_marker",
      "Add a marker or review note to a timeline headlessly via DocumentBackend.",
      {
        timeline_id: z.string(),
        timeMs: z.number().optional(),
        time: z.number().optional(),
        label: z.string().optional(),
        note: z.string().optional(),
        color: z.string().optional(),
        durationMs: z.number().optional()
      }
    ],
    [
      "ui_timeline_delete_marker",
      "delete_marker",
      "Delete a marker from a timeline headlessly via DocumentBackend.",
      { timeline_id: z.string(), target: z.string().optional(), id: z.string().optional() }
    ]
  ] as const) {
    registerTool(toolName, desc, shape, async (args) => {
      const { timeline_id, ...rest } = args;
      return runEditTimelineOp(options, String(timeline_id), op, rest);
    });
  }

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
      const timelineId = String(args["timeline_id"]);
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
    async (args) => runHeadlessFrameCapture(options, args)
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
      return serializeDocumentSnapshot(
        await backendFor(options).getSnapshot({
          userId: options.userId,
          kind,
          id: String(args["id"])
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
      const id = String(args["id"]);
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
      const outcome = await backend.applyOp({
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
      const id = String(args["id"]);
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
      const id = String(args["id"]);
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
