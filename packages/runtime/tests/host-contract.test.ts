import { describe, it } from "vitest";
import {
  Asset,
  initTestDb,
  ModelObserver,
  Setting
} from "@nodetool-ai/models";
import { documentModelInterfaces } from "@nodetool-ai/document-services";
import { getAssetFileName } from "@nodetool-ai/protocol";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import {
  ProcessingContext,
  type ProcessingContextModelInterfaces
} from "../src/context.js";
import {
  HOST_CONTRACT_CASES,
  type HostContractFixture
} from "../../runtime-core/tests/host-contract/cases.js";

const USER_ID = "user-1";

async function createServerContextFixture(): Promise<HostContractFixture> {
  initTestDb();
  const controller = new AbortController();
  const assetStorage = new InMemoryStorageAdapter();
  const docIfaces = documentModelInterfaces();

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

  return {
    host: context.host,
    expectedBackend: "server-context",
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
    cancel() {
      controller.abort();
    },
    async invokeUnserved() {
      context.host.io.files("project");
    },
    async cleanup() {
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
});
