// The store conformance suite on the daemon store, against a real
// nodetool-daemon. Run with `npm run test:loopback`. The binary is
// NODETOOL_DAEMON_PATH, else the build of native/daemon/build. Each case
// starts a daemon in a new data folder, so no case sees the rows of another.

import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { DaemonClient, LOCAL_USER_ID } from "@nodetool-ai/daemon-client";
import {
  describeGenerationStoreConformance,
  type GenerationStoreUnderTest
} from "@nodetool-ai/generation-services/testing";

import { daemonStoreOf } from "../src/node.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) =>
    existsSync(path)
  ) ||
  "";

/** Wait until the daemon of `dataDir` ends its idle exit, which deletes daemon.json (daemon.md 6.3). */
async function daemonStopped(dataDir: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (existsSync(join(dataDir, "daemon.json")) && Date.now() < end) {
    await sleep(50);
  }
  await sleep(200);
}

async function freshDaemonStore(): Promise<GenerationStoreUnderTest> {
  if (!existsSync(DAEMON)) {
    throw new Error(
      "No nodetool-daemon binary. Build it with `cmake --build native/daemon/build --target nodetool-daemon` or set NODETOOL_DAEMON_PATH."
    );
  }
  const dataDir = await mkdtemp(join(tmpdir(), "daemon-store-conformance-"));
  let client: DaemonClient;
  try {
    client = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "daemon-store-conformance" },
      daemonPath: DAEMON,
      // A short idle timeout lets the daemon exit before the folder is removed.
      daemonArgs: ["--idle-timeout-ms", "300"],
      want: ["rows.generic.v1"]
    });
  } catch (error) {
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }
  return {
    port: daemonStoreOf(client, LOCAL_USER_ID),
    ownerId: LOCAL_USER_ID,
    teardown: async () => {
      await client.close();
      await daemonStopped(dataDir);
      await rm(dataDir, { recursive: true, force: true });
    }
  };
}

await describeGenerationStoreConformance("the daemon store", freshDaemonStore);
