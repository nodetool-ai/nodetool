// readAssetBytes of the sidecar store on a fake daemon client: the bytes come
// from the path that assets.localPath answers.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { DaemonLinkClient } from "../src/daemon-link.js";
import { sidecarStoreOf } from "../src/store.js";

const ASSET = "2f9128f794798c202d103d588a708255";
const encoder = new TextEncoder();
const temporary: string[] = [];

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A client whose assets.localPath answers `path`, or a not_found error when `path` is null. */
function fakeClient(path: string | null): DaemonLinkClient & { methods: string[] } {
  const row = { id: ASSET, user_id: "1", project_id: "p", name: "clip.mp4", content_type: "video/mp4", workspace_path: "Imported/clip.mp4" };
  const methods: string[] = [];
  return {
    methods,
    async call(method, params) {
      methods.push(method);
      const id = (params as { id?: string }).id;
      if (method === "rows.get") {
        return id === ASSET ? { result: {}, payload: encoder.encode(JSON.stringify(row)) } : { result: {} };
      }
      if (method === "assets.localPath") {
        if (path === null || id !== ASSET) throw Object.assign(new Error("Asset not found"), { code: "not_found" });
        return { result: { path } };
      }
      throw new Error(`${method} is not in the fake client`);
    },
    async close() {}
  };
}

describe("readAssetBytes of the sidecar store", () => {
  it("reads the file that assets.localPath names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sidecar-store-"));
    temporary.push(dir);
    const file = join(dir, "clip.mp4");
    writeFileSync(file, "clip bytes");
    const client = fakeClient(file);
    const entry = await sidecarStoreOf(client, "1").readAssetBytes?.({ userId: "1", id: ASSET });
    expect(entry?.asset).toMatchObject({ id: ASSET, workspace_path: "Imported/clip.mp4" });
    expect(new TextDecoder().decode(entry?.bytes)).toBe("clip bytes");
    expect(client.methods).toContain("assets.localPath");
  });

  it("answers null when the daemon answers not_found", async () => {
    const store = sidecarStoreOf(fakeClient(null), "1");
    expect(await store.readAssetBytes?.({ userId: "1", id: ASSET })).toBeNull();
    expect(await store.readAssetBytes?.({ userId: "1", id: "0".repeat(32) })).toBeNull();
  });
});
