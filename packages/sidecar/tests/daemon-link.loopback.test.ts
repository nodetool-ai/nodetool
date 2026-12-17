// The daemon link of the sidecar against a real nodetool-daemon whose master
// key load blocks, as it does while macOS shows a keychain prompt. The
// secrets.get calls wait in the daemon for the key and hold request credits,
// and the link's probe must still be answered.
// The daemon binary is NODETOOL_DAEMON_PATH, else the build of native/daemon/build,
// which has the fault hooks of the key store.
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DaemonClient } from "@nodetool-ai/daemon-client";

import { DaemonLink, type DaemonLinkClient } from "../src/daemon-link.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) =>
    existsSync(path)
  ) ||
  "";
// The daemon's request credits for this test, and how long the key load blocks.
const MAX_REQUESTS = 4;
const KEY_LOAD_MS = 6_000;

let dataDir = "";

beforeAll(async () => {
  if (!existsSync(DAEMON)) {
    throw new Error("No nodetool-daemon binary. Build native/daemon/build or set NODETOOL_DAEMON_PATH.");
  }
  dataDir = realpathSync(await mkdtemp(join(tmpdir(), "sidecar-link-loopback-")));
  // The daemon this file starts inherits these. The key file does not exist,
  // so the fault store waits KEY_LOAD_MS before it answers "no entry". The
  // load can also wait longer, for master-key.lock of another daemon of this
  // user, which holds it while its own keychain prompt waits.
  delete process.env.SECRETS_MASTER_KEY;
  process.env.NODETOOL_DAEMON_TEST_KEY_STORE = join(dataDir, "key-store");
  process.env.NODETOOL_DAEMON_TEST_KEY_STORE_MODE = `block-read:${KEY_LOAD_MS}`;
});

afterAll(async () => {
  if (!dataDir) return;
  // The daemon deletes daemon.json when its idle exit starts (daemon.md 6.3).
  const end = Date.now() + 20_000;
  while (existsSync(join(dataDir, "daemon.json")) && Date.now() < end) {
    await sleep(50);
  }
  await rm(dataDir, { recursive: true, force: true });
});

describe("the daemon link while secrets wait for the master key", () => {
  it("stays healthy while secrets.get calls hold every other request credit", async () => {
    const lines: string[] = [];
    let connected: DaemonLinkClient | null = null;
    let gaveUp = "";
    const link = new DaemonLink({
      connect: () =>
        DaemonClient.connect({
          dataDir,
          identity: { kind: "trusted", name: "nodetool-sidecar" },
          daemonPath: DAEMON,
          daemonArgs: ["--idle-timeout-ms", "300", "--max-requests", String(MAX_REQUESTS)]
        }),
      onConnected: (client) => {
        connected = client;
      },
      onGiveUp: (reason) => {
        gaveUp = reason;
      },
      log: (line) => lines.push(line),
      probeIntervalMs: 100,
      probeTimeoutMs: 500,
      giveUpAfterMs: 60_000
    });
    link.start();
    try {
      const end = Date.now() + 15_000;
      while (connected === null && Date.now() < end) await sleep(20);
      const client = connected as DaemonLinkClient | null;
      if (client === null) throw new Error(`The link did not connect: ${lines.join("; ")}`);
      expect(link.healthy).toBe(true);

      // More calls than credits: each waits in the daemon until the key loads.
      const secrets = Array.from({ length: MAX_REQUESTS + 2 }, (_, index) =>
        client.call("secrets.get", { name: `KEY_${index}` }).then(
          () => "answered",
          (error: unknown) => (error as { code?: string }).code ?? "failed"
        )
      );
      // Ten probe intervals and four probe deadlines pass while the key loads.
      await sleep(2_000);
      expect(lines.filter((line) => line.includes("lost"))).toEqual([]);
      expect(link.healthy).toBe(true);
      expect(gaveUp).toBe("");

      // The stop ends every call that still waits. A key that loaded first
      // answers not_found: the store has no rows.
      await link.stop();
      for (const outcome of await Promise.all(secrets)) {
        expect(["closed", "not_found"]).toContain(outcome);
      }
    } finally {
      await link.stop();
    }
  }, 60_000);
});
