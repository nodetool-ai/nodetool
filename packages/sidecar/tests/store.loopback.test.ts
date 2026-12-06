// readAssetBytes of the sidecar store against a real nodetool-daemon: the
// daemon imports a file into a project folder through assets.stage and
// assets.import, and the store reads the same bytes back.
// The daemon binary is NODETOOL_DAEMON_PATH, else the build of native/daemon/build.
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DaemonClient, LOCAL_USER_ID } from "@nodetool-ai/daemon-client";

import { sidecarStoreOf } from "../src/store.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) =>
    existsSync(path)
  ) ||
  "";
const decoder = new TextDecoder();

let dataDir = "";
let projectsDir = "";
let client: DaemonClient | null = null;

function bodyOf(reply: { payload?: Uint8Array }): Record<string, unknown> {
  return JSON.parse(decoder.decode(reply.payload)) as Record<string, unknown>;
}

beforeAll(async () => {
  if (!existsSync(DAEMON)) {
    throw new Error("No nodetool-daemon binary. Build native/daemon/build or set NODETOOL_DAEMON_PATH.");
  }
  dataDir = realpathSync(await mkdtemp(join(tmpdir(), "sidecar-store-loopback-")));
  // Outside the data folder, as ~/NodeTool is in an app.
  projectsDir = realpathSync(await mkdtemp(join(tmpdir(), "sidecar-store-projects-")));
  client = await DaemonClient.connect({
    dataDir,
    identity: { kind: "trusted", name: "sidecar-store-loopback" },
    want: ["rows.generic.v1"],
    daemonPath: DAEMON,
    daemonArgs: ["--idle-timeout-ms", "300"]
  });
});

afterAll(async () => {
  await client?.close();
  if (projectsDir) await rm(projectsDir, { recursive: true, force: true });
  if (!dataDir) return;
  // The daemon deletes daemon.json when its idle exit starts (daemon.md 6.3).
  const end = Date.now() + 15_000;
  while (existsSync(join(dataDir, "daemon.json")) && Date.now() < end) {
    await sleep(50);
  }
  await sleep(200);
  await rm(dataDir, { recursive: true, force: true });
});

describe("readAssetBytes of the sidecar store against nodetool-daemon", () => {
  it("reads the bytes of a file the daemon imported into a project folder", async () => {
    if (!client) throw new Error("no daemon client");
    const project = bodyOf(await client.call("projects.create", { name: "Loopback Film", location: projectsDir }));
    const projectId = String(project.id);
    const bytes = randomBytes(64 * 1024);
    const source = join(dataDir, "source.mp4");
    await writeFile(source, bytes);
    const staged = (await client.call("assets.stage", { name: "clip.mp4", contentType: "video/mp4", projectId })).result as {
      handle: string;
      assetId: string;
    };
    const imported = bodyOf(await client.call("assets.import", { handle: staged.handle, source }));
    expect(imported).toMatchObject({ id: staged.assetId, project_id: projectId, workspace_path: "Imported/clip.mp4" });

    // The project folder holds the file, the data folder does not. The store finds it through PROJECTS_DIR.
    const store = sidecarStoreOf(client, LOCAL_USER_ID, { env: { PROJECTS_DIR: projectsDir }, home: dataDir });
    const entry = await store.readAssetBytes?.({ userId: LOCAL_USER_ID, id: staged.assetId });
    expect(entry?.asset).toMatchObject({ id: staged.assetId, content_type: "video/mp4", workspace_path: "Imported/clip.mp4" });
    expect(Buffer.from(entry?.bytes ?? new Uint8Array()).equals(bytes)).toBe(true);

    // With no parent that holds the project folder, the asset has no local file.
    const blind = sidecarStoreOf(client, LOCAL_USER_ID, { env: {}, home: dataDir });
    expect(await blind.readAssetBytes?.({ userId: LOCAL_USER_ID, id: staged.assetId })).toBeNull();
    expect(await store.readAssetBytes?.({ userId: LOCAL_USER_ID, id: randomBytes(16).toString("hex") })).toBeNull();
  });
});
