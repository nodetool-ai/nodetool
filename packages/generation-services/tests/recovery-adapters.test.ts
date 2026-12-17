import { describe, expect, it } from "vitest";

import type {
  AssetFromStreamParams,
  GenerationAttachmentRecord,
  GenerationOutputRecord,
  GenerationRecord
} from "@nodetool-ai/runtime";

import {
  createRecoveryAttacher,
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

describe("createRecoveryAttacher for a take a client adds to its clip", () => {
  const HOUR = 60 * 60_000;
  const take = (createdAgoMs: number) =>
    ({
      id: "a".repeat(32),
      user_id: "u1",
      request_id: "request-1",
      document_id: "timeline-1",
      created_at: new Date(Date.now() - createdAgoMs).toISOString(),
      parameters: { prompt: "a fox" }
    }) as unknown as GenerationRecord;
  const ready = { id: "o1", generation_id: "a".repeat(32), asset_id: "asset-1", status: "ready" } as GenerationOutputRecord;
  const attachment = (clipId: string) =>
    ({ id: "at1", target_type: "timeline_clip", target_id: clipId, status: "pending", selected: false }) as GenerationAttachmentRecord;

  /** A port whose timeline holds clip-1 with `versions`, or no timeline. */
  function portWith(generation: GenerationRecord, clip: Record<string, unknown> | null): RecoveryAdapterPort {
    return {
      getGeneration: async () => generation,
      loadTimelineDocument: async ({ id }: { id: string }) =>
        clip === null || id !== "timeline-1"
          ? null
          : { id, projectId: "p1", updatedAt: "t0", document: { tracks: [], clips: [{ id: "clip-1", ...clip }], markers: [] } },
      saveTimelineDocument: async () => {
        throw new Error("A client take is never saved by recovery");
      }
    } as unknown as RecoveryAdapterPort;
  }

  async function attach(generation: GenerationRecord, clip: Record<string, unknown> | null, clipId = "clip-1") {
    const attachOutput = createRecoveryAttacher(portWith(generation, clip));
    return attachOutput({ generation, output: ready, attachment: attachment(clipId) } as unknown as Parameters<
      typeof attachOutput
    >[0]);
  }

  it("answers attached once the take is on the clip, and selected while the clip plays it", async () => {
    const generation = take(HOUR);
    expect(await attach(generation, { versions: [{ id: "request-1", assetId: "asset-1" }], currentAssetId: "other" })).toEqual({
      status: "attached",
      selected: false,
      error: null
    });
    expect(await attach(generation, { versions: [{ id: "take-9", assetId: "asset-1" }], currentAssetId: "asset-1" })).toEqual({
      status: "attached",
      selected: true,
      error: null
    });
  });

  it("waits for a take that has not landed, and supersedes it after a day", async () => {
    expect(await attach(take(HOUR), { versions: [] })).toBeNull();
    expect(await attach(take(25 * HOUR), { versions: [] })).toMatchObject({ status: "superseded", selected: false });
  });

  it("answers target_deleted when the timeline or the clip is gone", async () => {
    expect(await attach(take(HOUR), null)).toMatchObject({ status: "target_deleted" });
    expect(await attach(take(HOUR), { versions: [] }, "clip-gone")).toMatchObject({ status: "target_deleted" });
  });
});
