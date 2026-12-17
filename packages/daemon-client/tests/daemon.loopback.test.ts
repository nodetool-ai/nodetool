// The client against a real nodetool-daemon in a temporary data folder
// (sidecar.md 4.3). Run with `npm run test:loopback`. The binary is
// NODETOOL_DAEMON_PATH, else the build of native/daemon/build. The cancel case
// needs a daemon with the test hooks, which a build with BUILD_TESTING has.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { handshake } from "../src/discovery.js";
import { DaemonClient, DaemonError, endpointFor, LOCAL_USER_ID, type CallResult, type ConnectOptions } from "../src/index.js";
import { WIRE_VERSION } from "../src/messages.js";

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
    const client = await connect({ want: ["store.generic.v1", "rows.read.v1"] });
    expect(client.welcome.protocol).toBe(WIRE_VERSION);
    const baseUpdatedAt = "2026-03-01T10:00:00.000Z";
    const make = async (name: string): Promise<{ id: string; updatedAt: string }> => {
      const id = hex32();
      await client.rowsWrite({
        mutationId: hex32(),
        ops: [
          {
            put: "script",
            values: {
              id,
              user_id: LOCAL_USER_ID,
              project_id: "default",
              name,
              document: JSON.stringify({ cast: [], sections: [] }),
              created_at: baseUpdatedAt,
              updated_at: baseUpdatedAt
            }
          }
        ]
      });
      return { id, updatedAt: baseUpdatedAt };
    };
    const held = await make("Held");
    const queued = await make("Queued");
    const save = (doc: { id: string; updatedAt: string }, label: string, signal?: AbortSignal): Promise<CallResult> => {
      const mutationId = hex32();
      const nextIso = new Date(Date.parse(doc.updatedAt) + 1000).toISOString();
      return client.call(
        "rows.write",
        { mutationId },
        Buffer.from(
          JSON.stringify({
            mutationId,
            ops: [
              {
                patch: "script",
                id: doc.id,
                expect: { updated_at: doc.updatedAt },
                set: { name: label, updated_at: nextIso }
              }
            ]
          })
        ),
        signal ? { signal } : {}
      );
    };

    // The first write holds the one write token for 1.5 s after its commit.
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

    // The daemon removed the queued write: the row keeps its original updated_at.
    await sleep(200);
    const loaded = await client.call("rows.get", { kind: "script", id: queued.id, columns: ["id", "name", "updated_at"] });
    expect(JSON.parse(text(loaded))).toMatchObject({ id: queued.id, name: "Queued", updated_at: queued.updatedAt });
    // The connection still serves, and the same write without the abort updates the row.
    const saved = await save(queued, "saved");
    expect(saved.result).toMatchObject({ replayed: false });
    const after = await client.call("rows.get", { kind: "script", id: queued.id, columns: ["id", "name", "updated_at"] });
    expect(JSON.parse(text(after))).toMatchObject({ id: queued.id, name: "saved" });
  });

  it("refuses a v1 client handshake with incompatible before any request", async () => {
    const running = await connect({ want: ["rows.read.v1"] });
    const endpoint = await endpointFor(dataDir);
    const error = await handshake(endpoint, {
      protocol: { min: 1, max: 1 },
      client: { name: "old-v1-client", version: "", pid: process.pid, daemonVersion: "" },
      database: endpoint.database,
      instance: hex32(),
      userId: LOCAL_USER_ID,
      app: { kind: "trusted", name: "old-v1-client" },
      want: []
    }).then(
      () => null,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(DaemonError);
    expect((error as DaemonError).code).toBe("incompatible");

    // T13-1 live §6.5 upgrade handoff: a client advertising a newer daemonVersion retires
    // the running daemon via `retire`, waits for EOF, and starts a fresh daemon instance.
    const oldInstanceId = running.welcome.daemon.instanceId;
    await running.close();
    const upgraded = await connect({ want: ["rows.read.v1"], daemonVersion: "9.9.9" });
    expect(upgraded.welcome.daemon.instanceId).not.toBe(oldInstanceId);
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

  it("executes sql.v1 queries, transactions, savepoints, blobs, authorizer refusals, and live change events", async () => {
    const client = await connect({ want: ["sql.v1", "changes.v1"] });
    const subscriber = await connect({ start: false, want: ["changes.v1"] });
    const received: Array<{ kind: string; id: string; change: string; ownerId: string }> = [];
    const sub = await subscriber.subscribe({
      kinds: ["setting"],
      onEvent: (event) => {
        received.push({ kind: event.kind, id: event.id, change: event.change, ownerId: event.ownerId });
      }
    });
    try {
      // Read-lane query and BLOB round-trip.
      const blob = new Uint8Array([0, 1, 2, 254, 255]);
      const ping = await client.sqlQuery("SELECT ? AS num, ? AS bin", [42, blob]);
      expect(ping.columns).toEqual(["num", "bin"]);
      expect(ping.rows).toEqual([[42, blob]]);

      // Authorizer refuses nodetool_secrets.
      await expect(client.sqlQuery("SELECT * FROM nodetool_secrets")).rejects.toMatchObject({ code: "sql_error" });

      // Interactive transaction with savepoint rollback + commit + change event.
      const key = `loopback_sql_${hex32().slice(0, 8)}`;
      const now = new Date().toISOString();
      await client.withSqlTransaction(async (tx) => {
        await tx.exec(
          "INSERT INTO nodetool_settings (id, user_id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          [hex32(), "1", key, '"v1"', now, now]
        );
        await tx.savepoint("create", "sp1");
        await tx.exec("UPDATE nodetool_settings SET value = ? WHERE key = ?", ['"rolled_back"', key]);
        await tx.savepoint("rollback", "sp1");
        await tx.savepoint("release", "sp1");
        const inside = await tx.query("SELECT value FROM nodetool_settings WHERE key = ?", [key]);
        expect(inside.rows).toEqual([['"v1"']]);
        tx.addEvents([{ kind: "setting", id: key, change: "updated" }]);
      });

      const after = await client.sqlQuery("SELECT value FROM nodetool_settings WHERE key = ?", [key]);
      expect(after.rows).toEqual([['"v1"']]);

      // Initial subscribe without `since` delivers a synthetic resync (TSA12).
      expect(received).toContainEqual({ kind: "setting", id: "", change: "resync", ownerId: "" });

      // Wait briefly for the live ChangeEvent from sql.tx.commit.
      const deadline = Date.now() + 2000;
      while (!received.some((event) => event.id === key && event.change === "updated") && Date.now() < deadline) {
        await sleep(20);
      }
      expect(received).toContainEqual({ kind: "setting", id: key, change: "updated", ownerId: "1" });
    } finally {
      await sub.unsubscribe();
    }
  });
});
