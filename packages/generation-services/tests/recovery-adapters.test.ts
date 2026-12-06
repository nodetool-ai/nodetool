import { describe, expect, it } from "vitest";

import type {
  AssetFromStreamParams,
  GenerationOutputRecord,
  GenerationRecord
} from "@nodetool-ai/runtime";

import {
  createRecoveryOutputFinalizer,
  type RecoveryAdapterPort,
  type RecoveryOutputInput
} from "../src/index.js";

const generation = {
  id: "g1",
  user_id: "u1",
  project_id: "p1",
  workflow_id: "wf-1",
  job_id: "job-1",
  node_id: "node-1"
} as GenerationRecord;

const output = {
  id: "o1",
  generation_id: "g1",
  attempt_id: "a1",
  status: "saving",
  pending_import: { handle: "h1", assetId: "asset-1" }
} as GenerationOutputRecord;

const input = {
  generation,
  attempt: { id: "a1", generation_id: "g1", user_id: "u1" },
  payload: {},
  descriptor: {
    outputKey: "images",
    outputIndex: 0,
    outputType: "media",
    providerRef: "https://fal.media/out.png",
    rawResult: {}
  },
  output,
  fence: { attemptId: "a1", workerId: "w1", leaseVersion: 1 }
} as unknown as RecoveryOutputInput;

const placement = {
  parentId: "u1",
  workflowId: "wf-1",
  jobId: "job-1",
  nodeId: "node-1"
};

describe("createRecoveryOutputFinalizer", () => {
  it("replays a staged import with the placement and provenance of a first import", async () => {
    const imports: unknown[] = [];
    const streams: AssetFromStreamParams[] = [];
    const port = {
      importStagedAsset: async (args: unknown) => {
        imports.push(args);
        return imports.length === 1
          ? ({ ok: false, error: "not_found" } as const)
          : ({ ok: true, replayed: true, asset: { id: "asset-1", name: "out.png", content_type: "image/png", metadata: null } } as const);
      },
      createAssetFromStream: async (args: AssetFromStreamParams) => {
        streams.push(args);
        return { id: "asset-2", name: args.name, content_type: args.contentType, metadata: null };
      },
      saveGenerationOutput: async () => ({ ok: true, row: output })
    } as unknown as RecoveryAdapterPort;
    const fetchMedia = async (): Promise<Response> => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    const finalize = createRecoveryOutputFinalizer(port, { fetchMedia });

    // The handle is gone, so the finalizer downloads and stages again.
    expect(await finalize(input)).toMatchObject({ status: "ready", asset_id: "asset-2" });
    expect(await finalize(input)).toMatchObject({ status: "ready", asset_id: "asset-1" });
    expect(imports).toEqual([
      { userId: "u1", handle: "h1", ...placement },
      { userId: "u1", handle: "h1", ...placement }
    ]);
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({ projectId: "p1", ...placement });
  });
});
