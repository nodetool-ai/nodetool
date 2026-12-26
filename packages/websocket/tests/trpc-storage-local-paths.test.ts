import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStorageAdapter } from "@nodetool-ai/storage";

// A real file store in a temp directory, so the procedure resolves real
// files with the adapter's own path checks.
const state = vi.hoisted(() => ({
  adapter: null as unknown as FileStorageAdapter,
  localServer: true
}));

vi.mock("@nodetool-ai/asset-services/storage", () => ({
  getAssetAdapter: () => state.adapter
}));

vi.mock("../src/lib/external-assets.js", () => ({
  externalAssetsAvailable: () => state.localServer
}));

vi.mock("../src/lib/shared-assets.js", () => ({
  isAssetIdSharedWithUser: async () => false
}));

const { OWN, FLAT, FOREIGN, FOLDER } = vi.hoisted(() => ({
  OWN: "0123456789abcdef0123456789abcdef",
  FLAT: "fedcba9876543210fedcba9876543210",
  FOREIGN: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  FOLDER: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}));

vi.mock("@nodetool-ai/models", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/models")>();
  const rows: Record<string, { user_id: string; content_type: string }> = {
    [OWN]: { user_id: "user-1", content_type: "image/png" },
    [FLAT]: { user_id: "user-1", content_type: "image/png" },
    [FOREIGN]: { user_id: "user-2", content_type: "image/png" },
    [FOLDER]: { user_id: "user-1", content_type: "folder" }
  };
  class MockAsset extends actual.Asset {
    static find = vi.fn(async (userId: string, id: string) => {
      const row = rows[id];
      if (!row || row.user_id !== userId) return null;
      return {
        id,
        ...row,
        name: `${id}.png`,
        parent_id: null,
        workflow_id: null,
        metadata: null,
        sketch_document_id: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
        duration: null,
        node_id: null,
        job_id: null,
        timeline_id: null,
        project_id: "default",
        favorite: false,
        external_path: null,
        workspace_path: null
      } as never;
    });
  }
  return { ...actual, Asset: MockAsset };
});

import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import { createContextFactory, type Context } from "../src/trpc/context.js";
import { LOCAL_PATHS_HEADER } from "@nodetool-ai/protocol/api-schemas/assets.js";
import { attachLocalPaths } from "../src/lib/local-paths.js";
import { unpack } from "msgpackr";
import { initTestDb } from "@nodetool-ai/models";
import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import {
  CommandRouter,
  type CommandRouterDeps
} from "../src/session/commands.js";

const createCaller = createCallerFactory(appRouter);

function caller(userId = "user-1", localPaths = false) {
  const ctx: Context = {
    userId,
    localPaths,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  };
  return createCaller(ctx);
}

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "local-paths-")));
  await mkdir(join(root, "user-1"), { recursive: true });
  await mkdir(join(root, "user-2"), { recursive: true });
  await mkdir(join(root, "temp"), { recursive: true });
  await writeFile(join(root, "user-1", `${OWN}.png`), "own-bytes");
  await writeFile(join(root, "user-1", `${FLAT}.png`), "flat-bytes");
  await writeFile(join(root, "user-2", `${FOREIGN}.png`), "foreign");
  await writeFile(join(root, "temp", "11111111-2222-4333-8444-555555555555.png"), "temp");
  state.adapter = new FileStorageAdapter(root, { externalPathLookup: null });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  state.localServer = true;
});

describe("storage.localPaths", () => {
  it("is refused where external assets are off", async () => {
    state.localServer = false;
    await expect(
      caller().storage.localPaths({ uris: [`/api/storage/user-1/${OWN}.png`] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("resolves the caller's storage URLs to files, with size and mtime", async () => {
    const own = join(root, "user-1", `${OWN}.png`);
    const result = await caller().storage.localPaths({
      uris: [
        `/api/storage/user-1/${OWN}.png`,
        `http://127.0.0.1:7777/api/storage/user-1/${OWN}.png?v=2026`,
        "/api/storage/temp/11111111-2222-4333-8444-555555555555.png"
      ]
    });
    expect(result.uris.map((entry) => entry.path)).toEqual([
      own,
      own,
      join(root, "temp", "11111111-2222-4333-8444-555555555555.png")
    ]);
    expect(result.uris[0]).toMatchObject({
      uri: `/api/storage/user-1/${OWN}.png`,
      size: "own-bytes".length
    });
    expect(result.uris[0].modified_at).toEqual(expect.any(Number));
    expect(result.asset_ids).toEqual([]);
  });

  it("resolves an asset:// reference to the owner-prefixed file", async () => {
    const result = await caller().storage.localPaths({
      uris: [`asset://${FLAT}.png`]
    });
    expect(result.uris[0].path).toBe(join(root, "user-1", `${FLAT}.png`));
  });

  it("answers null for references the caller cannot read or that name no file", async () => {
    const result = await caller().storage.localPaths({
      uris: [
        `/api/storage/user-2/${FOREIGN}.png`,
        `asset://${FOREIGN}.png`,
        `/api/storage/user-1/${"c".repeat(32)}.png`,
        "/api/storage/user-1/%2e%2e/user-2/x.png",
        "/api/storage/../user-2/x.png",
        "https://example.com/elsewhere.png",
        `asset://${OWN}`
      ]
    });
    for (const entry of result.uris) {
      expect(entry).toMatchObject({ path: null, size: null, modified_at: null });
    }
  });

  it("resolves the caller's own asset ids and nothing else", async () => {
    const result = await caller().storage.localPaths({
      asset_ids: [OWN, FOREIGN, FOLDER, "missing"]
    });
    expect(result.asset_ids.map((entry) => [entry.asset_id, entry.path])).toEqual([
      [OWN, join(root, "user-1", `${OWN}.png`)],
      [FOREIGN, null],
      [FOLDER, null],
      ["missing", null]
    ]);
  });

  it("does not hand another user a file by its id", async () => {
    const result = await caller("user-2").storage.localPaths({
      uris: [`/api/storage/user-1/${OWN}.png`],
      asset_ids: [OWN]
    });
    expect(result.uris[0].path).toBeNull();
    expect(result.asset_ids[0].path).toBeNull();
  });

  it("caps the references per call", async () => {
    await expect(
      caller().storage.localPaths({
        uris: Array.from({ length: 150 }, () => `asset://${OWN}.png`),
        asset_ids: Array.from({ length: 51 }, () => OWN)
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("storage.signUrl", () => {
  // `temp` is a reserved prefix, not a user id, so resolving it as an owner
  // threw instead of signing the run's output.
  it("signs a run's scratch key", async () => {
    const result = await caller().storage.signUrl({
      key: "temp/11111111-2222-4333-8444-555555555555.png"
    });
    expect(result.url).toContain("temp/11111111-2222-4333-8444-555555555555.png");
  });
});

describe("assets.get local_path", () => {
  it("carries the file path when the client asked for paths", async () => {
    const asset = await caller("user-1", true).assets.get({ id: OWN });
    expect(asset.local_path).toBe(join(root, "user-1", `${OWN}.png`));
    expect(asset.get_url).toEqual(expect.any(String));
  });

  it("leaves it out when the client did not ask", async () => {
    const asset = await caller("user-1", false).assets.get({ id: OWN });
    expect(asset).not.toHaveProperty("local_path");
  });

  it("leaves it out where external assets are off", async () => {
    state.localServer = false;
    const asset = await caller("user-1", true).assets.get({ id: OWN });
    expect(asset).not.toHaveProperty("local_path");
  });

  it("reads the request header into the context", () => {
    const factory = createContextFactory({
      registry: {} as never,
      apiOptions: {} as never,
      pythonBridge: {} as never,
      getPythonBridgeReady: () => false
    });
    expect(factory({ req: { headers: { [LOCAL_PATHS_HEADER]: "1" } } }).localPaths).toBe(true);
    expect(factory({ req: { headers: { [LOCAL_PATHS_HEADER]: "0" } } }).localPaths).toBe(false);
    expect(factory({ req: { headers: {} } }).localPaths).toBe(false);
  });
});

describe("WebSocket local paths", () => {
  const TEMP = "/api/storage/temp/11111111-2222-4333-8444-555555555555.png";

  it("adds local_path to the media refs of a run's outputs", async () => {
    const message = {
      type: "output_update",
      node_id: "n1",
      value: {
        images: [
          { type: "image", uri: TEMP },
          { type: "image", uri: "", asset_id: OWN },
          { type: "image", uri: "https://cdn.example.com/x.png" }
        ],
        caption: "kept as is"
      }
    };
    const out = await attachLocalPaths(message, "user-1");
    expect(out.value).toEqual({
      images: [
        {
          type: "image",
          uri: TEMP,
          local_path: join(root, "temp", "11111111-2222-4333-8444-555555555555.png")
        },
        { type: "image", uri: "", asset_id: OWN, local_path: join(root, "user-1", `${OWN}.png`) },
        { type: "image", uri: "https://cdn.example.com/x.png", local_path: null }
      ],
      caption: "kept as is"
    });
    expect(out.node_id).toBe("n1");
  });

  it("does not resolve another user's asset", async () => {
    const out = await attachLocalPaths(
      { type: "node_update", result: { output: { type: "image", asset_id: OWN } } },
      "user-2"
    );
    expect(out.result).toEqual({ output: { type: "image", asset_id: OWN, local_path: null } });
  });

  it("returns a message without media refs unchanged", async () => {
    const message = { type: "node_update", result: { output: "text" } };
    expect(await attachLocalPaths(message, "user-1")).toBe(message);
  });

  function commandRouter(setLocalPaths: (enabled: boolean) => void): CommandRouter {
    // SAFETY: set_local_paths reads only the session's userId, app scope, and the
    // host's setter.
    return new CommandRouter({
      session: { userId: "1", appSession: null },
      host: { setLocalPaths },
      jobs: { resolveJobControl: () => null, activeJobIds: () => [] }
    } as unknown as CommandRouterDeps);
  }

  it("set_local_paths turns paths on where the server can give them", async () => {
    const setLocalPaths = vi.fn();
    const reply = await commandRouter(setLocalPaths).handle("set_local_paths", { enabled: true });
    expect(reply).toMatchObject({ local_paths: true });
    expect(setLocalPaths).toHaveBeenCalledWith(true);
  });

  it("set_local_paths stays off where external assets are off", async () => {
    state.localServer = false;
    const setLocalPaths = vi.fn();
    const reply = await commandRouter(setLocalPaths).handle("set_local_paths", { enabled: true });
    expect(reply).toMatchObject({ local_paths: false });
    expect(setLocalPaths).toHaveBeenCalledWith(false);
  });

  it("set_local_paths refuses a missing flag", async () => {
    const setLocalPaths = vi.fn();
    const reply = await commandRouter(setLocalPaths).handle("set_local_paths", {});
    expect(reply).toEqual({ error: "enabled must be true or false" });
    expect(setLocalPaths).not.toHaveBeenCalled();
  });
});

describe("WebSocket frames with set_local_paths", () => {
  class RecordingSocket implements WebSocketConnection {
    clientState: "connected" | "disconnected" = "connected";
    applicationState: "connected" | "disconnected" = "connected";
    sent: Uint8Array[] = [];
    async accept(): Promise<void> {}
    async receive(): Promise<WebSocketReceiveFrame> {
      return { type: "websocket.disconnect" };
    }
    async sendBytes(data: Uint8Array): Promise<void> {
      this.sent.push(data);
    }
    async sendText(): Promise<void> {}
    async close(): Promise<void> {
      this.clientState = "disconnected";
      this.applicationState = "disconnected";
    }
  }

  const frame = {
    type: "output_update",
    node_id: "n1",
    node_name: "Output",
    output_name: "output",
    output_type: "image",
    metadata: {},
    value: { type: "image", uri: "/api/storage/temp/11111111-2222-4333-8444-555555555555.png" }
  };

  async function sentValue(enable: boolean): Promise<Record<string, unknown>> {
    await initTestDb();
    const socket = new RecordingSocket();
    const session = new WebSocketClientSession({
      resolveExecutor: () => ({ async process() { return {}; } })
    });
    await session.connect(socket, "user-1");
    if (enable) {
      await session.handleCommand({ command: "set_local_paths", data: { enabled: true } });
    }
    await session.sendMessage({ ...frame });
    const frames = socket.sent.map((bytes) => unpack(bytes) as Record<string, unknown>);
    const output = frames.find((sent) => sent.type === "output_update");
    return output?.value as Record<string, unknown>;
  }

  it("carries local_path on output refs once the client asked", async () => {
    expect((await sentValue(true)).local_path).toBe(
      join(root, "temp", "11111111-2222-4333-8444-555555555555.png")
    );
  });

  it("sends frames unchanged otherwise", async () => {
    expect(await sentValue(false)).not.toHaveProperty("local_path");
  });
});
