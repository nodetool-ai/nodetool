/**
 * Real-daemon loopback upgrade parity test for Q6 (`sql.vectors.v1`, `database: "vectors"`).
 *
 * Tests upgrading populated collections at BOTH:
 * 1. Default `<dataDir>/vectorstore.db`
 * 2. Explicit `VECTORSTORE_DB_PATH`
 * verifying collection metadata, IDs, embeddings, and KNN search results survive
 * the handoff from local `SqliteVecStore` to `nodetool-daemon` and a full daemon restart.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DaemonCapability, DaemonClient } from "@nodetool-ai/daemon-client";
import {
  PARTITION_KEY_METADATA_KEY,
  SqliteVecStore
} from "../src/sqlite-vec-store.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env["NODETOOL_DAEMON_PATH"] ||
  [
    join(REPO, "native/daemon/build/server/nodetool-daemon"),
    join(REPO, "native/daemon/build/nodetool-daemon")
  ].find((candidate) => existsSync(candidate)) ||
  "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readDaemonPid(dataDir: string): number {
  const raw = JSON.parse(readFileSync(join(dataDir, "daemon.json"), "utf8")) as {
    pid?: unknown;
  };
  if (typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 0) {
    throw new Error(`Invalid daemon.json pid in ${dataDir}`);
  }
  return raw.pid;
}

async function stopDaemonProcess(pid: number, dataDir?: string): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    const filesGone =
      !dataDir ||
      (!existsSync(join(dataDir, "daemon.json")) &&
        !existsSync(join(dataDir, "scheduler.lock")));
    if (!alive && filesGone) {
      return;
    }
    await sleep(50);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
  const killDeadline = Date.now() + 2000;
  while (Date.now() < killDeadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await sleep(50);
  }
}

describe("SqliteVecStore real nodetool-daemon loopback (Q6 sql.vectors.v1)", () => {
  const tempDirs: string[] = [];
  const activeClients: DaemonClient[] = [];
  const daemonPids: number[] = [];
  const savedKeyStore = process.env["NODETOOL_DAEMON_TEST_KEY_STORE"];
  const savedVectorPath = process.env["VECTORSTORE_DB_PATH"];

  beforeAll(() => {
    if (!existsSync(DAEMON)) {
      throw new Error(
        "No nodetool-daemon binary found. Build native/daemon/build or set NODETOOL_DAEMON_PATH."
      );
    }
  });

  afterEach(async () => {
    while (activeClients.length > 0) {
      await activeClients.pop()!.close().catch(() => undefined);
    }
    while (daemonPids.length > 0) {
      await stopDaemonProcess(daemonPids.pop()!);
    }
    if (savedKeyStore === undefined) {
      delete process.env["NODETOOL_DAEMON_TEST_KEY_STORE"];
    } else {
      process.env["NODETOOL_DAEMON_TEST_KEY_STORE"] = savedKeyStore;
    }
    if (savedVectorPath === undefined) {
      delete process.env["VECTORSTORE_DB_PATH"];
    } else {
      process.env["VECTORSTORE_DB_PATH"] = savedVectorPath;
    }
    await sleep(150);
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50
      });
    }
  });

  async function connectRealDaemon(dataDir: string): Promise<{ client: DaemonClient; pid: number }> {
    process.env["NODETOOL_DAEMON_TEST_KEY_STORE"] = "none";
    const client = await DaemonClient.connect({
      dataDir,
      daemonPath: DAEMON,
      identity: { kind: "trusted", name: "vectorstore-loopback-test" },
      want: [DaemonCapability.sql, DaemonCapability.sqlVectors]
    });
    activeClients.push(client);
    const pid = readDaemonPid(dataDir);
    daemonPids.push(pid);
    return { client, pid };
  }

  it.each([
    { label: "default <dataDir>/vectorstore.db", useEnvOverride: false },
    { label: "explicit VECTORSTORE_DB_PATH", useEnvOverride: true }
  ])(
    "survives upgrade handoff and real daemon restart ($label)",
    async ({ useEnvOverride }) => {
      const dataDir = await mkdtemp(join(tmpdir(), "nodetool-vec-loopback-"));
      tempDirs.push(dataDir);

      const vectorDbPath = useEnvOverride
        ? join(dataDir, "custom-vectors", "explicit.db")
        : join(dataDir, "vectorstore.db");
      if (useEnvOverride) {
        process.env["VECTORSTORE_DB_PATH"] = vectorDbPath;
      } else {
        delete process.env["VECTORSTORE_DB_PATH"];
      }

      // 1. Populate with legacy local sqlite-vec store before daemon starts
      const legacy = new SqliteVecStore(vectorDbPath);
      const legacyCol = await legacy.createCollection({
        name: "library_docs",
        metadata: {
          owner: "1",
          [PARTITION_KEY_METADATA_KEY]: "project"
        }
      });
      await legacyCol.add({
        ids: ["doc-1", "doc-2", "doc-3"],
        documents: [
          "sunset over alpine lake",
          "jazz trumpet solo",
          "mountain trail sunrise"
        ],
        embeddings: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0.9, 0.1, 0, 0]
        ],
        uris: ["file:///lake.txt", "file:///jazz.txt", "file:///trail.txt"],
        metadatas: [
          { project: "p1", topic: "nature" },
          { project: "p2", topic: "music" },
          { project: "p1", topic: "nature" }
        ]
      });
      legacy.close();

      // 2. Connect real nodetool-daemon and read/query/mutate via database: "vectors"
      const { client: client1, pid: firstPid } = await connectRealDaemon(dataDir);
      expect(client1.capabilities.has(DaemonCapability.sqlVectors)).toBe(true);

      const store1 = new SqliteVecStore(undefined, { daemonClient: client1 });
      const listed = await store1.listCollections();
      expect(listed.map((c) => c.name)).toEqual(["library_docs"]);
      expect(listed[0]!.metadata).toMatchObject({
        owner: "1",
        [PARTITION_KEY_METADATA_KEY]: "project",
        dimension: 4
      });

      const col1 = await store1.getCollection({ name: "library_docs" });
      expect(await col1.count()).toBe(3);
      const fetched = await col1.get({
        ids: ["doc-1", "doc-2"],
        includeEmbeddings: true
      });
      expect(fetched.ids).toEqual(["doc-1", "doc-2"]);
      expect(fetched.embeddings?.[0]).toEqual([1, 0, 0, 0]);

      const nearest = await col1.query({
        queryEmbeddings: [[1, 0, 0, 0]],
        nResults: 2,
        partition: "p1"
      });
      expect(nearest.ids[0]).toEqual(["doc-1", "doc-3"]);

      // Mutate through the real daemon
      await col1.upsert({
        ids: ["doc-4"],
        documents: ["deep ocean reef"],
        embeddings: [[0, 0, 1, 0]],
        uris: ["file:///reef.txt"],
        metadatas: [{ project: "p2", topic: "ocean" }]
      });
      await col1.delete({ ids: ["doc-3"] });
      await col1.modify({ metadata: { ...col1.metadata, upgraded: true } });

      // 3. Stop the real daemon and restart a fresh daemon process on the same folder
      await client1.close();
      await stopDaemonProcess(firstPid, dataDir);

      const { client: client2, pid: secondPid } = await connectRealDaemon(dataDir);
      expect(secondPid).not.toBe(firstPid);
      expect(client2.capabilities.has(DaemonCapability.sqlVectors)).toBe(true);

      const store2 = new SqliteVecStore(undefined, { daemonClient: client2 });
      const col2 = await store2.getCollection({ name: "library_docs" });
      expect(col2.metadata.upgraded).toBe(true);
      expect(await col2.count()).toBe(3);

      const oceanMatch = await col2.query({
        queryEmbeddings: [[0, 0, 1, 0]],
        nResults: 1,
        partition: "p2"
      });
      expect(oceanMatch.ids[0]).toEqual(["doc-4"]);
      expect(oceanMatch.documents[0]).toEqual(["deep ocean reef"]);

      const allAfterRestart = await col2.get({});
      expect(allAfterRestart.ids).toEqual(["doc-1", "doc-2", "doc-4"]);
    }
  );
});
