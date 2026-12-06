// The local file of an asset (asset-files.ts) with fake rows in a temporary
// projects folder, and readAssetBytes of the sidecar store on a fake client.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { AssetFileRefused, assetFileResolver, leavesFolder, projectParents } from "../src/asset-files.js";
import type { DaemonLinkClient } from "../src/daemon-link.js";
import { sidecarStoreOf } from "../src/store.js";

const PROJECT = "3283b1527d8fdd2ded9252cf813a2265";
const ASSET = "2f9128f794798c202d103d588a708255";
const temporary: string[] = [];

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sidecar-assets-")));
  temporary.push(dir);
  return dir;
}

/** A project folder as `projects.create` makes it, with `files` under it. */
function projectFolder(parent: string, name: string, id: string, files: Record<string, string> = {}): string {
  const folder = join(parent, name);
  mkdirSync(join(folder, ".nodetool"), { recursive: true });
  writeFileSync(join(folder, ".nodetool", "project.json"), JSON.stringify({ format: "nodetool.project", version: 1, id, name }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

function assetRow(workspacePath: string | null, projectId = PROJECT): Record<string, unknown> {
  return {
    id: ASSET,
    user_id: "1",
    project_id: projectId,
    name: "clip.mp4",
    content_type: "video/mp4",
    workspace_path: workspacePath,
    metadata: null
  };
}

function resolverFor(parents: string[], row: Record<string, unknown> | null): (id: string) => Promise<string | null> {
  return assetFileResolver({ readRow: async () => row, projectParents: async () => parents });
}

describe("the project parents", () => {
  it("lists the setting, the environment and ~/NodeTool, without repeats or relative paths", () => {
    expect(projectParents("/data/Projects", { PROJECTS_DIR: "~/Films" }, "/home/me")).toEqual([
      "/data/Projects",
      "/home/me/Films",
      "/home/me/NodeTool"
    ]);
    expect(projectParents(null, { PROJECTS_DIR: "relative/dir" }, "/home/me")).toEqual(["/home/me/NodeTool"]);
    expect(projectParents(" /home/me/NodeTool ", {}, "/home/me")).toEqual(["/home/me/NodeTool"]);
  });

  it("finds a stored path that leaves its folder", () => {
    expect(leavesFolder("Imported/clip.mp4")).toBe(false);
    expect(leavesFolder("../outside.bin")).toBe(true);
    expect(leavesFolder("Imported/../../outside.bin")).toBe(true);
    expect(leavesFolder("Imported\\..\\..\\outside.bin")).toBe(true);
    expect(leavesFolder("/etc/passwd")).toBe(true);
    expect(leavesFolder("C:\\Windows\\win.ini")).toBe(true);
    expect(leavesFolder("C:clip.mp4")).toBe(true);
  });
});

describe("the asset file resolver", () => {
  it("answers the file under the project folder whose manifest names the asset's project", async () => {
    const parent = tempDir();
    projectFolder(parent, "Other", "ffffffffffffffffffffffffffffffff", { "Imported/clip.mp4": "other" });
    const folder = projectFolder(parent, "Probe", PROJECT, { "Imported/clip.mp4": "clip bytes" });
    expect(await resolverFor([join(parent, "missing"), parent], assetRow("Imported/clip.mp4"))(ASSET)).toBe(
      join(folder, "Imported", "clip.mp4")
    );
  });

  it("answers null for no row, no stored path, no project folder and no file", async () => {
    const parent = tempDir();
    projectFolder(parent, "Probe", PROJECT, { "Imported/clip.mp4": "clip bytes" });
    expect(await resolverFor([parent], null)(ASSET)).toBeNull();
    expect(await resolverFor([parent], assetRow(null))(ASSET)).toBeNull();
    expect(await resolverFor([parent], assetRow("Imported/clip.mp4", "personal:1"))(ASSET)).toBeNull();
    expect(await resolverFor([parent], assetRow("Imported/gone.mp4"))(ASSET)).toBeNull();
  });

  it("refuses a stored path that leaves the project folder", async () => {
    const parent = tempDir();
    projectFolder(parent, "Probe", PROJECT, { "Imported/clip.mp4": "clip bytes" });
    writeFileSync(join(parent, "outside.bin"), "secret");
    for (const stored of ["../outside.bin", "Imported/../../outside.bin", join(parent, "outside.bin")]) {
      await expect(resolverFor([parent], assetRow(stored))(ASSET)).rejects.toThrow(AssetFileRefused);
    }
  });

  it("refuses a link to a file and a linked folder that lead out of the project folder", async () => {
    const parent = tempDir();
    const outside = tempDir();
    writeFileSync(join(outside, "secret.bin"), "secret");
    const folder = projectFolder(parent, "Probe", PROJECT);
    mkdirSync(join(folder, "Imported"));
    symlinkSync(join(outside, "secret.bin"), join(folder, "Imported", "link.mp4"));
    symlinkSync(outside, join(folder, "Linked"));
    await expect(resolverFor([parent], assetRow("Imported/link.mp4"))(ASSET)).rejects.toThrow(
      "is not a regular file in its project folder"
    );
    await expect(resolverFor([parent], assetRow("Linked/secret.bin"))(ASSET)).rejects.toThrow("leaves its project folder");
  });

  it("refuses two project folders that name the same project", async () => {
    const first = tempDir();
    const second = tempDir();
    projectFolder(first, "Probe", PROJECT, { "Imported/clip.mp4": "one" });
    projectFolder(second, "Probe copy", PROJECT, { "Imported/clip.mp4": "two" });
    await expect(resolverFor([first, second], assetRow("Imported/clip.mp4"))(ASSET)).rejects.toThrow(
      `More than one project folder holds project ${PROJECT}`
    );
  });
});

describe("readAssetBytes of the sidecar store", () => {
  const encoder = new TextEncoder();

  /** A client that answers rows.get with `row` and settings.get with PROJECTS_DIR. */
  function fakeClient(row: Record<string, unknown>, projectsDir: string | null): DaemonLinkClient & { methods: string[] } {
    const methods: string[] = [];
    return {
      methods,
      async call(method, params) {
        methods.push(method);
        if (method === "rows.get" && (params as { id?: string }).id === row.id) {
          return { result: {}, payload: encoder.encode(JSON.stringify(row)) };
        }
        if (method === "rows.get") return { result: {} };
        if (method === "settings.get") {
          return { result: {}, payload: encoder.encode(JSON.stringify({ settings: { PROJECTS_DIR: projectsDir } })) };
        }
        throw new Error(`${method} is not in the fake client`);
      },
      async close() {}
    };
  }

  it("reads the file of the asset in the folder the PROJECTS_DIR setting names", async () => {
    const parent = tempDir();
    projectFolder(parent, "Probe", PROJECT, { "Imported/clip.mp4": "clip bytes" });
    const client = fakeClient(assetRow("Imported/clip.mp4"), parent);
    const store = sidecarStoreOf(client, "1", { env: {}, home: tempDir() });
    const entry = await store.readAssetBytes?.({ userId: "1", id: ASSET });
    expect(entry?.asset).toMatchObject({ id: ASSET, workspace_path: "Imported/clip.mp4" });
    expect(new TextDecoder().decode(entry?.bytes)).toBe("clip bytes");
    expect(client.methods).toContain("settings.get");
  });

  it("reads the file in the folder the environment names, and answers null for an unknown asset", async () => {
    const parent = tempDir();
    projectFolder(parent, "Probe", PROJECT, { "Imported/clip.mp4": "clip bytes" });
    const store = sidecarStoreOf(fakeClient(assetRow("Imported/clip.mp4"), null), "1", {
      env: { PROJECTS_DIR: parent },
      home: tempDir()
    });
    expect(new TextDecoder().decode((await store.readAssetBytes?.({ userId: "1", id: ASSET }))?.bytes)).toBe("clip bytes");
    expect(await store.readAssetBytes?.({ userId: "1", id: "0".repeat(32) })).toBeNull();
  });

  it("refuses a row whose stored path leaves its project folder", async () => {
    const parent = tempDir();
    projectFolder(parent, "Probe", PROJECT);
    writeFileSync(join(parent, "outside.bin"), "secret");
    const store = sidecarStoreOf(fakeClient(assetRow("../outside.bin"), parent), "1", { env: {}, home: tempDir() });
    await expect(store.readAssetBytes?.({ userId: "1", id: ASSET })).rejects.toThrow(AssetFileRefused);
  });
});
