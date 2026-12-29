/**
 * Phase 6 MCP consolidation suite (D6 §1–2, D7 Phase 6):
 * - 100% TimelineMcpHost / TimelineMcpGenerate / TimelineMcpStore tool-name
 *   parity on `createMcpServer(...)` with zero Qt window open.
 * - Headless `nodetool-timeline-render` frame capture (`stills` / `frame-server`)
 *   for `capture_frame`, `ui_timeline_capture_frame`, and `preview_timeline_frame`.
 * - Write-free advisory `documents.uiHint` routing for `ui_focus_nodes`,
 *   `ui_timeline_seek`, and `ui_switch_tab` (zero DB revision bump).
 * - Live document read/edit/undo/redo across all 10 kinds (including `sketch`
 *   normalized to `image_document`).
 * - Bundled desktop `.app` and Windows stdio MCP launcher discovery with empty
 *   `PATH` (zero `npx` fallback).
 * - `removeStaleMcpClientEntries` removing both `nodetool-node-editor` and
 *   `nodetool-timeline` across Claude Code, Codex, OpenCode, and Antigravity.
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { initTestDb } from "@nodetool-ai/models";
import type {
  ApplyDocumentBatchRequest,
  ApplyDocumentOpRequest,
  CommitDocumentPatchRequest,
  DocumentBackend,
  DocumentCheckpointOutcome,
  DocumentCheckpointRequest,
  DocumentDeltasSinceResult,
  DocumentMutationOutcome,
  DocumentSnapshotResult,
  DocumentUiHintRequest,
  DocumentUndoRequest
} from "@nodetool-ai/document-services/backend";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  LIVE_DOCUMENT_KINDS,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import {
  TIMELINE_RENDER_ERROR_CODE,
  invokeHeadlessTimelineRender,
  locateTimelineRenderBinary
} from "../src/lib/timeline-render-binary.js";
import {
  MCP_DOCUMENT_LIVE_TOOL_NAMES,
  MCP_TIMELINE_DIRECT_TOOL_NAMES,
  MCP_UI_HINT_TOOL_NAMES,
  TIMELINE_MCP_GENERATE_DIRECT_TOOLS,
  TIMELINE_MCP_HOST_PARITY_TOOLS
} from "../src/mcp-agent-tools.js";
import {
  STALE_MCP_SERVER_NAMES,
  findBundledDesktopMcpLaunch,
  readMcpClientEntry,
  removeStaleMcpClientEntries,
  stdioLaunch,
  writeMcpClientEntry,
  type McpLaunch
} from "../src/mcp-client-config.js";
import { createMcpServer } from "../src/mcp-server.js";

const scope = { userId: "1", source: "stdio-local" as const };

type ToolResponse = {
  content: Array<{ type?: string; text?: string }>;
  isError?: boolean;
};

function toolNames(server: ReturnType<typeof createMcpServer>): string[] {
  const registered = (
    server as unknown as { _registeredTools: Record<string, unknown> }
  )._registeredTools;
  return Object.keys(registered);
}

function callTool(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>
): Promise<ToolResponse> {
  const registered = (
    server as unknown as {
      _registeredTools: Record<
        string,
        { handler: (input: Record<string, unknown>) => Promise<unknown> }
      >;
    }
  )._registeredTools;
  return registered[name]!.handler(args) as Promise<ToolResponse>;
}

function parseJsonBody(response: ToolResponse): Record<string, unknown> {
  return JSON.parse(response.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function createSpyDocumentBackend() {
  const uiHints: DocumentUiHintRequest[] = [];
  const revisions = new Map<string, number>();
  const ops: Array<{ kind: LiveDocumentKind; id: string; method: string }> = [];

  const keyOf = (kind: LiveDocumentKind, id: string): string => `${kind}:${id}`;
  const revisionOf = (kind: LiveDocumentKind, id: string): number =>
    revisions.get(keyOf(kind, id)) ?? 3;

  const backend: DocumentBackend = {
    async getSnapshot<TDoc = unknown>(req: {
      userId: string;
      kind: LiveDocumentKind;
      id: string;
    }): Promise<DocumentSnapshotResult<TDoc>> {
      return {
        kind: req.kind,
        id: req.id,
        projectId: `personal:${req.userId}`,
        document: { tracks: [], clips: [], markers: [], kind: req.kind } as TDoc,
        revision: revisionOf(req.kind, req.id),
        updatedAt: "2026-12-26T00:00:00.000Z",
        schemaVersion: 1,
        history: {
          ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
          canUndo: true,
          canRedo: true,
          undoDepth: 1,
          redoDepth: 1
        }
      };
    },
    async getDeltasSince(req): Promise<DocumentDeltasSinceResult> {
      return {
        kind: req.kind,
        id: req.id,
        currentRevision: revisionOf(req.kind, req.id),
        updatedAt: "2026-12-26T00:00:00.000Z",
        fullReloadRequired: false,
        deltas: [],
        history: EMPTY_DOCUMENT_HISTORY_SUMMARY
      };
    },
    async applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome> {
      const baseRevision = revisionOf(req.kind, req.id);
      const nextRevision = baseRevision + 1;
      revisions.set(keyOf(req.kind, req.id), nextRevision);
      ops.push({ kind: req.kind, id: req.id, method: "applyOp" });
      return {
        kind: req.kind,
        id: req.id,
        baseRevision,
        revision: nextRevision,
        updatedAt: "2026-12-26T00:00:01.000Z",
        history: {
          ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
          canUndo: true,
          undoDepth: 1
        },
        replayed: false
      };
    },
    async applyBatch(
      req: ApplyDocumentBatchRequest
    ): Promise<DocumentMutationOutcome> {
      const baseRevision = revisionOf(req.kind, req.id);
      const nextRevision = baseRevision + 1;
      revisions.set(keyOf(req.kind, req.id), nextRevision);
      ops.push({ kind: req.kind, id: req.id, method: "applyBatch" });
      return {
        kind: req.kind,
        id: req.id,
        baseRevision,
        revision: nextRevision,
        updatedAt: "2026-12-26T00:00:01.000Z",
        history: EMPTY_DOCUMENT_HISTORY_SUMMARY,
        replayed: false
      };
    },
    async commitPatch(
      req: CommitDocumentPatchRequest
    ): Promise<DocumentMutationOutcome> {
      const baseRevision = revisionOf(req.kind, req.id);
      const nextRevision = baseRevision + 1;
      revisions.set(keyOf(req.kind, req.id), nextRevision);
      ops.push({ kind: req.kind, id: req.id, method: "commitPatch" });
      return {
        kind: req.kind,
        id: req.id,
        baseRevision,
        revision: nextRevision,
        updatedAt: "2026-12-26T00:00:01.000Z",
        history: EMPTY_DOCUMENT_HISTORY_SUMMARY,
        replayed: false
      };
    },
    async undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
      const baseRevision = revisionOf(req.kind, req.id);
      const nextRevision = baseRevision + 1;
      revisions.set(keyOf(req.kind, req.id), nextRevision);
      ops.push({ kind: req.kind, id: req.id, method: "undo" });
      return {
        kind: req.kind,
        id: req.id,
        baseRevision,
        revision: nextRevision,
        updatedAt: "2026-12-26T00:00:02.000Z",
        history: {
          ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
          canRedo: true,
          redoDepth: 1
        },
        replayed: false
      };
    },
    async redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
      const baseRevision = revisionOf(req.kind, req.id);
      const nextRevision = baseRevision + 1;
      revisions.set(keyOf(req.kind, req.id), nextRevision);
      ops.push({ kind: req.kind, id: req.id, method: "redo" });
      return {
        kind: req.kind,
        id: req.id,
        baseRevision,
        revision: nextRevision,
        updatedAt: "2026-12-26T00:00:03.000Z",
        history: {
          ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
          canUndo: true,
          undoDepth: 1
        },
        replayed: false
      };
    },
    async checkpoint(
      req: DocumentCheckpointRequest
    ): Promise<DocumentCheckpointOutcome> {
      return {
        kind: req.kind,
        id: req.id,
        revision: revisionOf(req.kind, req.id),
        updatedAt: "2026-12-26T00:00:00.000Z"
      };
    },
    async emitUiHint(req: DocumentUiHintRequest): Promise<void> {
      uiHints.push(req);
    },
    async saveLegacy() {
      throw new Error("saveLegacy should not be called by Phase 6 MCP tools");
    }
  };

  return { backend, uiHints, revisions, ops, revisionOf };
}

let dataDir: string;
const dataDirEnv = process.platform === "win32" ? "APPDATA" : "XDG_DATA_HOME";
let previousDataDir: string | undefined;

beforeAll(() => {
  previousDataDir = process.env[dataDirEnv];
  dataDir = mkdtempSync(join(tmpdir(), "nodetool-mcp-phase6-"));
  process.env[dataDirEnv] = dataDir;
});

afterAll(() => {
  if (previousDataDir === undefined) delete process.env[dataDirEnv];
  else process.env[dataDirEnv] = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  initTestDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Phase 6 TimelineMcpHost & TimelineMcpGenerate tool parity", () => {
  it("registers every direct TimelineMcpHost, TimelineMcpGenerate, and TimelineMcpStore tool with zero GUI open", () => {
    const server = createMcpServer({ agentToolsScope: scope });
    const names = new Set(toolNames(server));

    const expectedHost = Object.values(TIMELINE_MCP_HOST_PARITY_TOOLS);
    const expectedGenerate = Object.values(TIMELINE_MCP_GENERATE_DIRECT_TOOLS);
    const expectedPaid = [
      "generate_clip",
      "generatively_edit_clip",
      "generate_from_beats",
      "plan_beats",
      "set_clip_binding",
      "music_generate",
      "music_regenerate",
      "music_add_instrument"
    ];
    const expectedDirect = [
      ...expectedHost,
      ...expectedGenerate,
      ...expectedPaid,
      ...MCP_TIMELINE_DIRECT_TOOL_NAMES,
      ...MCP_UI_HINT_TOOL_NAMES,
      ...MCP_DOCUMENT_LIVE_TOOL_NAMES
    ];

    const missing = [...new Set(expectedDirect)].filter((n) => !names.has(n));
    expect(missing).toEqual([]);
  });

  it("supports headless document read/edit/undo/redo across all 10 kinds (including sketch alias)", async () => {
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend
    });

    const inputKinds: readonly string[] = [...LIVE_DOCUMENT_KINDS, "sketch"];
    for (const kind of inputKinds) {
      const id = `doc-${kind}`;
      const expectedCanonical = kind === "sketch" ? "image_document" : kind;

      const snap = parseJsonBody(
        await callTool(server, "document_get_snapshot", { kind, id })
      );
      expect(snap["ok"]).toBe(true);
      expect(snap["kind"]).toBe(expectedCanonical);
      expect(snap["revision"]).toBe(3);

      const applied = parseJsonBody(
        await callTool(server, "document_apply_op", {
          kind,
          id,
          op: { op: "setWorkflowMeta", name: "Renamed" }
        })
      );
      expect(applied["ok"]).toBe(true);
      expect(applied["kind"]).toBe(expectedCanonical);
      expect(applied["revision"]).toBe(4);

      const undone = parseJsonBody(
        await callTool(server, "document_undo", { kind, id })
      );
      expect(undone["ok"]).toBe(true);
      expect(undone["kind"]).toBe(expectedCanonical);
      expect(undone["revision"]).toBe(5);

      const redone = parseJsonBody(
        await callTool(server, "document_redo", { kind, id })
      );
      expect(redone["ok"]).toBe(true);
      expect(redone["kind"]).toBe(expectedCanonical);
      expect(redone["revision"]).toBe(6);
    }
  });
});

describe("Phase 6 write-free advisory uiHint tools", () => {
  it("routes ui_focus_nodes, ui_timeline_seek, and ui_switch_tab through emitUiHint with zero DB revision bump", async () => {
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend
    });

    const focus = parseJsonBody(
      await callTool(server, "ui_focus_nodes", {
        workflow_id: "wf-1",
        node_ids: ["n1", "n2"]
      })
    );
    expect(focus).toMatchObject({
      ok: true,
      advisory: true,
      hint_type: "focus_nodes",
      emitted: true
    });

    const seek = parseJsonBody(
      await callTool(server, "ui_timeline_seek", {
        timeline_id: "tl-1",
        time_ms: 2500
      })
    );
    expect(seek).toMatchObject({
      ok: true,
      advisory: true,
      hint_type: "timeline_seek",
      emitted: true
    });

    const tab = parseJsonBody(
      await callTool(server, "ui_switch_tab", {
        document_id: "wf-2",
        kind: "sketch",
        tab_index: 1
      })
    );
    expect(tab).toMatchObject({
      ok: true,
      advisory: true,
      hint_type: "switch_tab",
      kind: "image_document",
      emitted: true
    });

    // Zero mutations and zero revision bumps on DocumentBackend.
    expect(spy.ops).toEqual([]);
    expect(spy.revisions.size).toBe(0);
    expect(spy.uiHints).toHaveLength(3);
    expect(spy.uiHints.map((h) => h.hintType)).toEqual([
      "focus_nodes",
      "timeline_seek",
      "switch_tab"
    ]);
  });

  it("treats missing target id as a write-free advisory no-op when headless", async () => {
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend
    });

    const res = parseJsonBody(
      await callTool(server, "ui_switch_tab", { tab_index: 0 })
    );
    expect(res).toMatchObject({
      ok: true,
      advisory: true,
      hint_type: "switch_tab",
      emitted: false
    });
    expect(spy.ops).toEqual([]);
    expect(spy.uiHints).toEqual([]);
  });
});

describe("Phase 6 headless nodetool-timeline-render frame capture", () => {
  it("locates nodetool-timeline-render via NODETOOL_TIMELINE_RENDER_PATH and @nodetool-ai/native-runtime", () => {
    expect(
      locateTimelineRenderBinary({
        env: { NODETOOL_TIMELINE_RENDER_PATH: "/custom/bin/nodetool-timeline-render" },
        exists: () => false
      })
    ).toBe("/custom/bin/nodetool-timeline-render");

    const pkgDir = "/opt/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const expected = `${pkgDir}/bin/nodetool-timeline-render`;
    expect(
      locateTimelineRenderBinary({
        env: {},
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        resolvePackageDir: (name) =>
          name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null,
        exists: (path) => path === expected
      })
    ).toBe(expected);
  });

  it("returns a clear structured error when nodetool-timeline-render is not installed", async () => {
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend,
      timelineRenderOptions: {
        env: {},
        execPath: "/nonexistent/node",
        resolvePackageDir: () => null,
        exists: () => false
      }
    });

    for (const tool of ["capture_frame", "preview_timeline_frame"]) {
      const response = await callTool(server, tool, {
        timeline_id: "tl-1",
        times_ms: [1000]
      });
      expect(response.isError).toBe(true);
      const body = parseJsonBody(response);
      expect(body["ok"]).toBe(false);
      expect(body["error"]).toBe(TIMELINE_RENDER_ERROR_CODE);
      expect(String(body["message"])).not.toMatch(/open Qt window/i);
    }
  });

  it("delegates capture_frame (stills) and preview_timeline_frame (frame-server) headlessly", async () => {
    const calls: Array<{ binary: string; args: readonly string[]; stdin?: string }> = [];
    const exec = vi.fn(async (binary, args, options) => {
      if (args[0] === "capabilities") {
        return {
          stdout: JSON.stringify({
            commands: ["capabilities", "probe-rhi", "stills", "frame-server"],
            features: ["sheet", "passes", "motion_blur"]
          }),
          stderr: ""
        };
      }
      calls.push({ binary, args, stdin: options.stdin });
      return {
        stdout: JSON.stringify({
          frames: [{ time_ms: 500, mime_type: "image/png", data_base64: "iVBORw==" }]
        }),
        stderr: ""
      };
    });
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend,
      timelineRenderOptions: {
        explicitPath: "/opt/bin/nodetool-timeline-render",
        defaultMode: "frame-server",
        exec
      }
    });

    const stills = parseJsonBody(
      await callTool(server, "capture_frame", {
        timeline_id: "tl-42",
        times_ms: [500],
        width: 1280,
        height: 720,
        mode: "stills"
      })
    );
    expect(stills["ok"]).toBe(true);
    expect(stills["mode"]).toBe("stills");
    expect(stills["binary"]).toBe("/opt/bin/nodetool-timeline-render");
    expect(calls[0]?.args[0]).toBe("stills");
    expect(calls[0]?.args).toContain("--times");
    expect(calls[0]?.args).toContain("500");

    const frameServer = parseJsonBody(
      await callTool(server, "preview_timeline_frame", {
        timeline_id: "tl-42",
        times_ms: [500]
      })
    );
    expect(frameServer["ok"]).toBe(true);
    expect(frameServer["mode"]).toBe("frame-server");
    expect(calls[1]?.args).toEqual(["frame-server", "--stdio"]);
    expect(JSON.parse(calls[1]?.stdin ?? "{}")).toMatchObject({
      command: "capture_frames",
      timeline_id: "tl-42",
      times_ms: [500]
    });

    // Direct helper check for consistent behavior outside MCP wrapper.
    const direct = await invokeHeadlessTimelineRender(
      { timesMs: [0] },
      { env: {}, exists: () => false, resolvePackageDir: () => null }
    );
    expect(direct).toMatchObject({ ok: false, error: TIMELINE_RENDER_ERROR_CODE });
  });
});

describe("Phase 6 bundled desktop stdio launcher & stale config cleanup", () => {
  it("keeps nodetool-timeline installed until headless capture ships and retires nodetool-node-editor", () => {
    expect(STALE_MCP_SERVER_NAMES).toEqual([
      "nodetool-node-editor"
    ]);
  });

  it("removes nodetool-node-editor while preserving nodetool and nodetool-timeline across all four clients", () => {
    const home = mkdtempSync(join(tmpdir(), "mcp-stale-cleanup-"));
    try {
      const keep: McpLaunch = {
        transport: "stdio",
        command: "nodetool-mcp",
        args: ["serve"]
      };
      const ne: McpLaunch = {
        transport: "stdio",
        command: "/opt/nt/nodetool-mcp-relay",
        args: ["--app", "node-editor"]
      };
      const tl: McpLaunch = {
        transport: "stdio",
        command: "/opt/nt/nodetool-mcp-relay",
        args: ["--app", "timeline"]
      };
      for (const client of ["claude", "codex", "opencode", "antigravity"] as const) {
        writeMcpClientEntry(client, keep, home);
        writeMcpClientEntry(client, ne, home, "nodetool-node-editor");
        writeMcpClientEntry(client, tl, home, "nodetool-timeline");

        const removed = removeStaleMcpClientEntries(client, home);
        expect(removed).toEqual(["nodetool-node-editor"]);
        expect(readMcpClientEntry(client, home)).toEqual(keep);
        expect(readMcpClientEntry(client, home, "nodetool-node-editor")).toBeNull();
        expect(readMcpClientEntry(client, home, "nodetool-timeline")).toEqual(tl);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("discovers bundled macOS .app stdio launcher (mcp-stdio.mjs) with empty PATH and avoids npx", () => {
    const root = mkdtempSync(join(tmpdir(), "nodetool-mac-app-"));
    try {
      const resources = join(root, "NodeTool.app", "Contents", "Resources");
      const nodePath = join(resources, "backend", "runtime", "node");
      const entryPath = join(resources, "backend", "mcp-stdio.mjs");
      mkdirSync(join(resources, "backend", "runtime"), { recursive: true });
      writeFileSync(nodePath, "#!/bin/sh\n");
      chmodSync(nodePath, 0o755);
      writeFileSync(entryPath, "export {};\n");

      const launch = stdioLaunch({
        npx: true,
        platform: "darwin",
        env: { PATH: "" },
        execPath: join(root, "NodeTool.app", "Contents", "MacOS", "NodeTool")
      });
      expect(launch).toEqual({
        transport: "stdio",
        command: nodePath,
        args: [entryPath, "serve"]
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("discovers bundled Windows desktop stdio launcher (cli-mcp dist/nodetool.js) with empty PATH and avoids dist/index.js", () => {
    const winInstall = "C:\\Program Files\\NodeTool";
    const winNode = `${winInstall}\\resources\\backend\\runtime\\node.exe`;
    const winEntry = `${winInstall}\\resources\\backend\\node_modules\\@nodetool-ai\\cli-mcp\\dist\\nodetool.js`;
    const nonExecIndex = `${winInstall}\\resources\\backend\\node_modules\\@nodetool-ai\\cli-mcp\\dist\\index.js`;
    const launch = stdioLaunch({
      npx: true,
      platform: "win32",
      env: { PATH: "" },
      execPath: `${winInstall}\\NodeTool.exe`,
      exists: (path) => path === winNode || path === winEntry
    });
    expect(launch).toEqual({
      transport: "stdio",
      command: winNode,
      args: [winEntry, "serve"]
    });
    expect(
      findBundledDesktopMcpLaunch({
        platform: "win32",
        env: { PATH: "" },
        execPath: `${winInstall}\\NodeTool.exe`,
        exists: (path) => path === winNode || path === nonExecIndex
      })
    ).toBeNull();
  });
});

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTestPngBase64(r: number, g: number, b: number): string {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.from([
    0, r, g, b, r, g, b,
    0, r, g, b, r, g, b
  ]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0))
  ]).toString("base64");
}

describe("Astra R1 MCP timeline parity regressions (BE-26, BE-27, BE-28, BE-52, BE-53)", () => {
  it("routes ui_timeline_add_marker through DocumentBackend with flattened canonical args (BE-26)", async () => {
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend
    });

    const response = await callTool(server, "ui_timeline_add_marker", {
      timeline_id: "tl-marker",
      timeMs: 1200,
      label: "Cut here"
    });
    expect(response.isError).not.toBe(true);
    const body = parseJsonBody(response);
    expect(body["ok"]).toBe(true);
    expect(body["time_ms"]).toBe(1200);
    expect(spy.ops).toContainEqual({
      kind: "timeline",
      id: "tl-marker",
      method: "applyOp"
    });
  });

  it("handles generate_clip directly via DocumentBackend without hitting excluded edit_timeline op (BE-27)", async () => {
    const spy = createSpyDocumentBackend();
    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend
    });

    const response = await callTool(server, "generate_clip", {
      timeline_id: "tl-gen",
      kind: "text-to-image",
      prompt: "A lighthouse at dusk",
      autoGenerate: false
    });
    expect(response.isError).not.toBe(true);
    const body = parseJsonBody(response);
    expect(body["ok"]).toBe(true);
    expect(typeof body["clip_id"]).toBe("string");
    expect(typeof body["track_id"]).toBe("string");
    expect(spy.ops).toContainEqual({
      kind: "timeline",
      id: "tl-gen",
      method: "applyBatch"
    });
  });

  it("rejects renderer binaries that do not advertise stills/frame-server commands (BE-28)", async () => {
    const exec = vi.fn(async () => ({
      stdout: JSON.stringify({ commands: ["capabilities", "probe-rhi"] }),
      stderr: ""
    }));
    const res = await invokeHeadlessTimelineRender(
      { timesMs: [0], mode: "stills" },
      { explicitPath: "/opt/bin/nodetool-timeline-render", exec }
    );
    expect(res).toMatchObject({
      ok: false,
      error: "timeline_render_unsupported_command",
      supported_commands: ["capabilities", "probe-rhi"]
    });
  });

  it("enforces preview sampling defaults, feature checks, empty output errors, and real PNG scopes (BE-52)", async () => {
    const pngBase64 = makeTestPngBase64(255, 0, 0);
    const capturedCalls: Array<{ args: readonly string[]; stdin?: string }> = [];
    const exec = vi.fn(async (_binary, args, options) => {
      if (args[0] === "capabilities") {
        return {
          stdout: JSON.stringify({
            commands: ["capabilities", "stills", "frame-server"],
            features: []
          }),
          stderr: ""
        };
      }
      capturedCalls.push({ args, stdin: options.stdin });
      return {
        stdout: JSON.stringify({
          frames: [{ time_ms: 0, mime_type: "image/png", data_base64: pngBase64 }]
        }),
        stderr: ""
      };
    });

    const spy = createSpyDocumentBackend();
    const baseGetSnapshot = spy.backend.getSnapshot.bind(spy.backend);
    spy.backend.getSnapshot = async (req) => {
      const snap = await baseGetSnapshot(req);
      return {
        ...snap,
        document: {
          tracks: [],
          clips: [{ id: "c1", trackId: "t1", startMs: 0, durationMs: 6000 }],
          markers: [],
          durationMs: 6000
        }
      } as typeof snap;
    };

    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend,
      timelineRenderOptions: {
        explicitPath: "/opt/bin/nodetool-timeline-render",
        defaultMode: "frame-server",
        exec
      }
    });

    // Rejects times_ms + range together
    const conflict = await callTool(server, "preview_timeline_frame", {
      timeline_id: "tl-preview",
      times_ms: [0],
      range: { from_ms: 0, to_ms: 1000, count: 2 }
    });
    expect(conflict.isError).toBe(true);

    // Defaults to 3 evenly spaced samples across durationMs
    const preview = parseJsonBody(
      await callTool(server, "preview_timeline_frame", {
        timeline_id: "tl-preview"
      })
    );
    expect(preview["ok"]).toBe(true);
    const reqPayload = JSON.parse(capturedCalls[0]?.stdin ?? "{}") as { times_ms: number[] };
    expect(reqPayload.times_ms).toHaveLength(3);

    // Rejects unsupported sheet / pass / motion_blur_samples
    const unsupported = await callTool(server, "preview_timeline_frame", {
      timeline_id: "tl-preview",
      sheet: true
    });
    expect(unsupported.isError).toBe(true);
    expect(parseJsonBody(unsupported)["error"]).toBe("timeline_render_unsupported_feature");

    // Computes real PNG scope measurements
    const scopesRes = await callTool(server, "ui_timeline_read_scopes", {
      timeline_id: "tl-preview",
      time_ms: 1000
    });
    expect(scopesRes.isError).not.toBe(true);
    const scopesBody = parseJsonBody(scopesRes);
    expect(scopesBody["ok"]).toBe(true);
    expect(scopesBody["scopes"]).toMatchObject({
      width: 2,
      height: 2,
      pixel_count: 4,
      rgb_mean: { r: 1, g: 0, b: 0 }
    });

    // Rejects empty renderer output
    const emptyRes = await invokeHeadlessTimelineRender(
      { timesMs: [0], mode: "frame-server" },
      {
        explicitPath: "/opt/bin/nodetool-timeline-render",
        exec: vi.fn(async (_bin, args) => ({
          stdout:
            args[0] === "capabilities"
              ? JSON.stringify({ commands: ["capabilities", "frame-server"] })
              : JSON.stringify({ frames: [] }),
          stderr: ""
        }))
      }
    );
    expect(emptyRes).toMatchObject({
      ok: false,
      error: "timeline_render_empty_output"
    });
  });

  it("assigns requested instrument and settings atomically in music_add_instrument (BE-53)", async () => {
    const spy = createSpyDocumentBackend();
    let capturedOps: unknown[] = [];
    const origBatch = spy.backend.applyBatch.bind(spy.backend);
    spy.backend.applyBatch = async (req) => {
      capturedOps = [...req.ops];
      return origBatch(req);
    };

    const server = createMcpServer({
      agentToolsScope: scope,
      documentBackend: spy.backend
    });

    const response = await callTool(server, "music_add_instrument", {
      timeline_id: "tl-music",
      name: "Warm Keys",
      instrument: "rhodex",
      settings: { type: "juce", reverb: 0.3 }
    });
    expect(response.isError).not.toBe(true);
    const body = parseJsonBody(response);
    expect(body["ok"]).toBe(true);
    expect(capturedOps).toEqual([
      expect.objectContaining({ op: "createTrack", type: "midi", name: "Warm Keys" }),
      expect.objectContaining({
        op: "setTrackInstrument",
        instrument: { type: "juce", device: "rhodex", reverb: 0.3 }
      })
    ]);
  });
});
