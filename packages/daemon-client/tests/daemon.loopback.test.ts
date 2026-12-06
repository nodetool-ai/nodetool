// The client against a real nodetool-daemon in a temporary data folder
// (sidecar.md 4.3). Run with `npm run test:loopback`. The binary is
// NODETOOL_DAEMON_PATH, else the build of native/daemon/build. The cancel case
// needs a daemon with the test hooks, which a build with BUILD_TESTING has.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DaemonClient, DaemonError, type CallResult, type ConnectOptions } from "../src/index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) => existsSync(path)) ||
  "";

const hex32 = (): string => randomBytes(16).toString("hex");
const text = (reply: CallResult): string => Buffer.from(reply.payload ?? new Uint8Array()).toString("utf8");

let dataDir = "";
const clients: DaemonClient[] = [];

function options(extra: Partial<ConnectOptions> = {}): ConnectOptions {
  // A short idle timeout lets the daemon exit before the folder is removed.
  return { dataDir, identity: { kind: "trusted", name: "sidecar" }, daemonPath: DAEMON, daemonArgs: ["--idle-timeout-ms", "300"], ...extra };
}

async function connect(extra: Partial<ConnectOptions> = {}): Promise<DaemonClient> {
  const client = await DaemonClient.connect(options(extra));
  clients.push(client);
  return client;
}

beforeAll(async () => {
  if (!existsSync(DAEMON)) {
    throw new Error(
      "No nodetool-daemon binary. Build it with `cmake --build native/daemon/build --target nodetool-daemon` or set NODETOOL_DAEMON_PATH."
    );
  }
  dataDir = await mkdtemp(join(tmpdir(), "daemon-client-loopback-"));
});

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  if (!dataDir) {
    return;
  }
  // The daemon deletes daemon.json when its idle exit starts (daemon.md 6.3).
  const end = Date.now() + 15_000;
  while (existsSync(join(dataDir, "daemon.json")) && Date.now() < end) {
    await sleep(50);
  }
  await sleep(200);
  await rm(dataDir, { recursive: true, force: true });
});

describe("DaemonClient against nodetool-daemon", () => {
  it("starts the daemon of an empty folder and lists an empty project", async () => {
    const client = await connect({ want: ["rows.read.v1"] });
    expect(client.welcome.dataDir).toBe(await realpath(dataDir));
    expect(client.capabilities.has("rows.read.v1")).toBe(true);
    expect(existsSync(join(dataDir, "nodetool.sqlite3"))).toBe(true);

    const projectId = hex32();
    const page = await client.call("rows.list", { kind: "timeline", projectId, query: { projectId } });
    expect(JSON.parse(text(page))).toEqual([]);
    expect(page.result).toMatchObject({ hasMore: false });

    // A second client finds the running daemon and starts none.
    const second = await connect({ start: false });
    expect(second.welcome.daemon.instanceId).toBe(client.welcome.daemon.instanceId);
  });

  it("cancels a request that waits in the daemon's write scheduler", async () => {
    const client = await connect({ want: ["documents.core.v1", "documents.lifecycle.v1", "projects.write.v1"] });
    const location = join(dataDir, "Cancel");
    await mkdir(location);
    const project = await client.call("projects.create", { name: "Cancel", location });
    const projectId = (JSON.parse(text(project)) as { id: string }).id;
    const make = async (name: string): Promise<{ id: string; revision: unknown }> => {
      const id = hex32();
      const made = await client.call("documents.create", { kind: "timeline", projectId }, Buffer.from(JSON.stringify({ id, name })));
      return { id, revision: (made.result as { revision: unknown }).revision };
    };
    const held = await make("Held");
    const queued = await make("Queued");
    const save = (doc: { id: string; revision: unknown }, label: string, signal?: AbortSignal): Promise<CallResult> =>
      client.call(
        "documents.save",
        { kind: "timeline", id: doc.id, mutationId: hex32(), base: doc.revision },
        Buffer.from(JSON.stringify({ document: { tracks: [], clips: [], markers: [{ id: "m1", timeMs: 0, label }] } })),
        signal ? { signal } : {}
      );

    // The first save holds the one write token for 1.5 s after its commit.
    await client.call("test.holdAfterCommit", { ms: 1500 });
    const first = save(held, "held");
    await sleep(200);
    const controller = new AbortController();
    const second = save(queued, "queued", controller.signal);
    setImmediate(() => controller.abort());
    const error = await second.then(
      () => null,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(DaemonError);
    expect((error as DaemonError).code).toBe("cancelled");
    expect((await first).result).toMatchObject({ replayed: false });

    // The daemon removed the queued save: the document keeps its revision.
    await sleep(200);
    const loaded = await client.call("documents.load", { kind: "timeline", id: queued.id });
    expect((loaded.result as { revision: unknown }).revision).toEqual(queued.revision);
    // The connection still serves, and the same save without the abort changes the document.
    const saved = await save(queued, "saved");
    expect((saved.result as { revision: unknown }).revision).not.toEqual(queued.revision);
  });

  it("refuses an absent capability with missing_capability before any request", async () => {
    const error = await DaemonClient.connect(options({ want: ["rows.read.v1", "no.such.capability.v1"] })).then(
      () => null,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(DaemonError);
    expect((error as DaemonError).code).toBe("missing_capability");
    expect((error as DaemonError).details).toEqual({ capability: "no.such.capability.v1" });
  });
});
