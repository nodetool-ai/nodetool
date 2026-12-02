import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Asset,
  initTestDb,
  Job,
  ModelObserver,
  Setting
} from "@nodetool-ai/models";
import { isHostError } from "@nodetool-ai/runtime-core";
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

// Valid 1x1 red PNG file bytes.
const SAMPLE_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
    "base64"
  )
);

let tempDir = "";
let baseUrl = "";
let prevProjectsDir: string | undefined;
let serverHandle: Awaited<ReturnType<typeof createTestUiServer>> | null = null;

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "nodetool-sdk-host-contract-"));
  prevProjectsDir = process.env.PROJECTS_DIR;
  process.env.SECRETS_MASTER_KEY =
    process.env.SECRETS_MASTER_KEY ?? E2E_TEST_MASTER_KEY_B64;
  process.env.NODETOOL_DATA_DIR = tempDir;
  process.env.NODETOOL_ASSETS_DIR = join(tempDir, "assets");
  process.env.PROJECTS_DIR = join(tempDir, "projects");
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
  if (prevProjectsDir === undefined) {
    delete process.env.PROJECTS_DIR;
  } else {
    process.env.PROJECTS_DIR = prevProjectsDir;
  }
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
    async seedJob({ workflowId, status, name }) {
      const job = await Job.create<Job>({
        user_id: DEFAULT_USER_ID,
        workflow_id: workflowId,
        project_id: "default",
        job_type: "workflow",
        status: status ?? "completed",
        name: name ?? "Seeded job"
      });
      return job.id;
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

  it("db.entities round trip: create, get, list with filters, update, delete", async () => {
    const fixture = await createServerClientFixture();
    try {
      const { host } = fixture;
      const img1 = await host.storage.assets.put(SAMPLE_PNG, {
        name: "nova-portrait.png",
        contentType: "image/png"
      });
      const img2 = await host.storage.assets.put(SAMPLE_PNG, {
        name: "nova-alt.png",
        contentType: "image/png"
      });
      const txt = await host.storage.assets.put(new Uint8Array([65, 66]), {
        name: "notes.txt",
        contentType: "text/plain"
      });

      let nonImageErr: unknown = null;
      try {
        await host.db.entities.create({
          kind: "character",
          name: "Bad",
          descriptor: "not an image",
          imageAssetId: txt.id
        });
      } catch (err) {
        nonImageErr = err;
      }
      expect(isHostError(nonImageErr) && nonImageErr.code).toBe("invalid");

      const created = await host.db.entities.create({
        kind: "character",
        name: "Nova",
        descriptor: "courier in a red coat",
        imageAssetId: img1.id,
        tags: ["hero", "lead"],
        voiceId: "voice-nova"
      });
      expect(created.id).toBe(img1.id);
      expect(created.kind).toBe("character");
      expect(created.name).toBe("Nova");
      expect(created.tags).toEqual(["hero", "lead"]);
      expect(created.voice_id).toBe("voice-nova");
      expect(JSON.parse(JSON.stringify(created))).toEqual(created);

      const fetched = await host.db.entities.get(created.id);
      expect(fetched).not.toBeNull();
      expect(fetched?.id).toBe(created.id);
      expect(fetched?.descriptor).toBe("courier in a red coat");

      const byKind = await host.db.entities.list({
        kind: "character",
        tags: ["hero"],
        nameContains: "nov"
      });
      expect(byKind.rows.map((row) => row.id)).toContain(created.id);

      const wrongKind = await host.db.entities.list({ kind: "prop" });
      expect(wrongKind.rows.map((row) => row.id)).not.toContain(created.id);

      const updated = await host.db.entities.update(created.id, {
        descriptor: "courier in a blue coat",
        imageAssetId: img2.id,
        voiceId: null
      });
      expect(updated.id).toBe(created.id);
      expect(updated.descriptor).toBe("courier in a blue coat");
      expect(updated.reference_images?.[0]?.asset_id).toBe(img2.id);
      expect(updated.voice_id).toBeNull();

      await host.db.entities.delete(created.id);
      const afterDelete = await host.db.entities.get(created.id);
      expect(afterDelete).toBeNull();
      // Underlying image asset remains intact after untagging.
      const assetStillThere = await host.db.assets.get(img1.id);
      expect(assetStillThere).not.toBeNull();

      let missingErr: unknown = null;
      try {
        await host.db.entities.update(created.id, { name: "Ghost" });
      } catch (err) {
        missingErr = err;
      }
      expect(isHostError(missingErr) && missingErr.code).toBe("not_found");
    } finally {
      await fixture.cleanup?.();
    }
  });
});
