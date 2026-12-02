import { describe, expect, it } from "vitest";
import {
  Asset,
  initTestDb,
  Job,
  ModelObserver,
  Setting
} from "@nodetool-ai/models";
import { documentModelInterfaces } from "@nodetool-ai/document-services";
import { getAssetFileName } from "@nodetool-ai/protocol";
import { isHostError } from "@nodetool-ai/runtime-core";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import {
  ProcessingContext,
  type ProcessingContextModelInterfaces
} from "../src/context.js";
import { stubGlobalFetch } from "../src/testing.js";
import {
  HOST_CONTRACT_CASES,
  type HostContractFixture
} from "../../runtime-core/tests/host-contract/cases.js";

const USER_ID = "user-1";
const CONTRACT_FETCH_URL = "https://host-contract.example/ping";

async function createServerContextFixture(): Promise<HostContractFixture> {
  initTestDb();
  const controller = new AbortController();
  const assetStorage = new InMemoryStorageAdapter();
  const docIfaces = documentModelInterfaces();
  const restoreFetch = stubGlobalFetch(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (init?.signal?.aborted) {
      const err = new Error("The operation was aborted.");
      err.name = "AbortError";
      throw err;
    }
    if (url === CONTRACT_FETCH_URL) {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(auth ? `pong-ok:${auth}` : "pong-ok", {
        status: 200
      });
    }
    return new Response("not found", { status: 404 });
  });

  const modelInterfaces: ProcessingContextModelInterfaces = {
    ...docIfaces,
    getSetting: async ({ userId, key }) => {
      const setting = await Setting.find(userId, key);
      return setting && setting.value.length > 0 ? setting.value : null;
    },
    createAsset: async (args) => {
      const asset = await Asset.create({
        user_id: args.userId,
        workflow_id: args.workflowId ?? null,
        job_id: args.jobId ?? null,
        project_id: args.projectId ?? "default",
        parent_id: args.parentId ?? args.userId,
        node_id: args.nodeId ?? null,
        name: args.name,
        content_type: args.contentType,
        metadata: args.metadata ?? null,
        size: args.content.byteLength
      });
      const key = `${args.userId}/${getAssetFileName(asset.id, asset.content_type)}`;
      await assetStorage.store(key, args.content, asset.content_type);
      return {
        id: asset.id,
        user_id: asset.user_id,
        workflow_id: asset.workflow_id ?? null,
        parent_id: asset.parent_id ?? null,
        name: asset.name,
        content_type: asset.content_type,
        size: asset.size ?? null,
        metadata: asset.metadata ?? null,
        sketch_document_id: asset.sketch_document_id ?? null,
        created_at: asset.created_at,
        updated_at: asset.updated_at,
        duration: asset.duration ?? null,
        node_id: asset.node_id ?? null,
        job_id: asset.job_id ?? null,
        timeline_id: asset.timeline_id ?? null,
        project_id: asset.project_id ?? "default"
      };
    },
    updateAssetBytes: async ({
      userId,
      assetId,
      content,
      contentType,
      name
    }) => {
      const asset = await Asset.find(userId, assetId);
      if (!asset) return null;
      if (contentType !== undefined) asset.content_type = contentType;
      if (name !== undefined) asset.name = name;
      asset.size = content.byteLength;
      await asset.save();
      const key = `${userId}/${getAssetFileName(asset.id, asset.content_type)}`;
      await assetStorage.store(key, content, asset.content_type);
      return {
        id: asset.id,
        content_type: asset.content_type,
        name: asset.name,
        metadata: asset.metadata ?? null,
        workspace_path: asset.workspace_path ?? null
      };
    }
  };

  const context = new ProcessingContext({
    jobId: "contract-job",
    workflowId: "contract-workflow",
    userId: USER_ID,
    projectId: "default",
    assetStorage,
    workspace: null,
    inheritHostDefaults: false,
    modelInterfaces
  });
  context.signal = controller.signal;
  context.setSecretResolver(async (key) =>
    key === "OPENAI_API_KEY" ? "sk-test-host-token" : null
  );

  return {
    host: context.host,
    expectedBackend: "server-context",
    fetchUrl: CONTRACT_FETCH_URL,
    fetchExpectedBody: "pong-ok",
    async seedSetting(key: string, value: string) {
      await Setting.upsert({ userId: USER_ID, key, value });
    },
    async createFolder(name: string) {
      const folder = await Asset.create({
        user_id: USER_ID,
        parent_id: USER_ID,
        name,
        content_type: "folder",
        project_id: "default"
      });
      return folder.id;
    },
    async seedJob({ workflowId, status, name }) {
      const job = await Job.create<Job>({
        user_id: USER_ID,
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
      context.host.io.files("project");
    },
    async cleanup() {
      restoreFetch();
      await context.cleanupHostScratch();
      ModelObserver.clear();
    }
  };
}

describe("Host contract suite — server-context", () => {
  for (const tc of HOST_CONTRACT_CASES) {
    it(tc.name, async () => {
      await tc.run(createServerContextFixture);
    });
  }

  it("db.entities round trip against SQLite: create, get, list, update, delete", async () => {
    const fixture = await createServerContextFixture();
    try {
      const img = await fixture.host.storage.assets.put(
        new Uint8Array([137, 80, 78, 71]),
        {
          name: "hero.png",
          contentType: "image/png"
        }
      );
      const created = await fixture.host.db.entities.create({
        kind: "character",
        name: "Nova",
        descriptor: "Red jacket, silver goggles",
        imageAssetId: img.id,
        tags: ["lead", "sci-fi"]
      });
      expect(created.id).toBe(img.id);
      expect(created.kind).toBe("character");
      expect(created.name).toBe("Nova");
      expect(JSON.parse(JSON.stringify(created))).toEqual(created);

      const fetched = await fixture.host.db.entities.get(created.id);
      expect(fetched?.name).toBe("Nova");

      const listed = await fixture.host.db.entities.list({
        kind: "character",
        tags: ["lead"],
        nameContains: "nov"
      });
      expect(listed.rows.map((r) => r.id)).toContain(created.id);

      const updated = await fixture.host.db.entities.update(created.id, {
        descriptor: "Blue jacket, silver goggles"
      });
      expect(updated.descriptor).toBe("Blue jacket, silver goggles");

      await fixture.host.db.entities.delete(created.id);
      expect(await fixture.host.db.entities.get(created.id)).toBeNull();
      expect(await fixture.host.db.assets.get(img.id)).not.toBeNull();
    } finally {
      await fixture.cleanup?.();
    }
  });

  it("io.fetch enforces safeFetch SSRF policy and supports provider auth", async () => {
    const fixture = await createServerContextFixture();
    try {
      let unsafeErr: unknown = null;
      try {
        await fixture.host.io.fetch("http://127.0.0.1:8080/internal");
      } catch (err) {
        unsafeErr = err;
      }
      expect(isHostError(unsafeErr)).toBe(true);
      if (isHostError(unsafeErr)) {
        expect(unsafeErr.code).toBe("not_granted");
      }

      let unknownProviderErr: unknown = null;
      try {
        await fixture.host.io.fetch(CONTRACT_FETCH_URL, {
          auth: "provider:does-not-exist"
        });
      } catch (err) {
        unknownProviderErr = err;
      }
      expect(isHostError(unknownProviderErr)).toBe(true);
      if (isHostError(unknownProviderErr)) {
        expect(unknownProviderErr.code).toBe("invalid");
        expect(unknownProviderErr.message).toContain("does-not-exist");
      }

      const authedRes = await fixture.host.io.fetch(CONTRACT_FETCH_URL, {
        auth: "provider:openai"
      });
      expect(authedRes.status).toBe(200);
      expect(await authedRes.text()).toBe("pong-ok:Bearer sk-test-host-token");
    } finally {
      await fixture.cleanup?.();
    }
  });

  it("io.exec enforces explicit allowlist and stages files/outputs via runHostBinary", async () => {
    const context = new ProcessingContext({
      jobId: "exec-job",
      userId: USER_ID,
      projectId: "default",
      workspace: null,
      inheritHostDefaults: false,
      hostExecAllowlist: { "node-runner": process.execPath }
    });
    try {
      let deniedErr: unknown = null;
      try {
        await context.host.io.exec("disallowed-bin", []);
      } catch (err) {
        deniedErr = err;
      }
      expect(isHostError(deniedErr)).toBe(true);
      if (isHostError(deniedErr)) {
        expect(deniedErr.code).toBe("not_granted");
        expect(deniedErr.backend).toBe("server-context");
      }

      const script = [
        "const fs = require('node:fs');",
        "const txt = fs.readFileSync('in.txt', 'utf8');",
        "fs.mkdirSync('out', { recursive: true });",
        "fs.writeFileSync('out/upper.txt', txt.toUpperCase());",
        "process.stdout.write('ok:' + txt);"
      ].join(" ");
      const res = await context.host.io.exec("node-runner", ["-e", script], {
        files: { "in.txt": new TextEncoder().encode("nodetool") },
        outputPaths: ["out/upper.txt"],
        timeoutMs: 10_000
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toBe("ok:nodetool");
      expect(new TextDecoder().decode(res.outputs["out/upper.txt"])).toBe(
        "NODETOOL"
      );
    } finally {
      await context.cleanupHostScratch();
    }
  });
});
