import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { Asset, initTestDb, ModelObserver, Setting } from "@nodetool-ai/models";
import { initMasterKey } from "@nodetool-ai/security";
import { createTestUiServer } from "../../websocket/src/test-ui-server.js";
import { createNodetoolClient } from "../src/client.js";
import { createServerHost } from "../src/host.js";
import {
  HOST_CONTRACT_CASES,
  type HostContractFixture
} from "../../runtime-core/tests/host-contract/cases.js";

const E2E_TEST_MASTER_KEY_B64 = "RTJFX1RFU1RfS0VZX0RPX05PVF9VU0VfSU5fUFJPRCE=";
const DEFAULT_USER_ID = "1";

let tempDir = "";
let baseUrl = "";
let serverHandle: Awaited<ReturnType<typeof createTestUiServer>> | null = null;

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "nodetool-sdk-host-contract-"));
  process.env.SECRETS_MASTER_KEY =
    process.env.SECRETS_MASTER_KEY ?? E2E_TEST_MASTER_KEY_B64;
  process.env.NODETOOL_DATA_DIR = tempDir;
  process.env.NODETOOL_ASSETS_DIR = join(tempDir, "assets");
  process.env.NODETOOL_STORAGE_BACKEND = "file";

  initTestDb();
  await initMasterKey();

  serverHandle = await createTestUiServer({
    host: "127.0.0.1",
    port: 0,
    passthroughUnknownNodes: true
  });
  await serverHandle.listen();
  const address = serverHandle.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
}, 30_000);

afterAll(async () => {
  if (serverHandle) {
    await serverHandle.close();
    serverHandle = null;
  }
  ModelObserver.clear();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

async function createServerClientFixture(): Promise<HostContractFixture> {
  initTestDb();
  const controller = new AbortController();
  const client = createNodetoolClient({ baseUrl });
  const host = createServerHost(client, { signal: controller.signal });

  return {
    host,
    expectedBackend: "server-client",
    async seedSetting(key: string, value: string) {
      await Setting.upsert({ userId: DEFAULT_USER_ID, key, value });
    },
    async createFolder(name: string) {
      const folder = await Asset.create({
        user_id: DEFAULT_USER_ID,
        parent_id: DEFAULT_USER_ID,
        name,
        content_type: "folder",
        project_id: "default"
      });
      return folder.id;
    },
    cancel() {
      controller.abort();
    },
    async invokeUnserved() {
      await host.secrets.get("ANY_KEY");
    },
    async cleanup() {
      ModelObserver.clear();
    }
  };
}

describe("Host contract suite — server-client", () => {
  for (const tc of HOST_CONTRACT_CASES) {
    it(tc.name, async () => {
      await tc.run(createServerClientFixture);
    });
  }
});
