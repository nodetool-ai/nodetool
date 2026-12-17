import { describe, expect, it, vi } from "vitest";
import type { ComfyObjectInfo } from "@nodetool-ai/protocol";
import {
  ComfyProvider,
  COMFY_PROVIDER_ID,
  getProvider,
  type ComfyExecutionHandle,
  type ComfyEvent,
  type ComfyExecuteResult,
  type ComfyNodeOutputs,
  type ComfyProgressEvent,
  type ComfyProviderEvent,
  type ComfyProviderJob,
  type ComfyProviderLiveFrame,
  type ComfyProviderOutput,
  type ComfyProviderPrompt,
  type ComfyProviderRunEvent,
  type ComfyProviderTransport,
  type PythonBridge
} from "../../src/index.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_B64 = Buffer.from(PNG).toString("base64");

const samplePrompt: ComfyProviderPrompt = {
  "3": { class_type: "KSampler", inputs: { seed: 1, steps: 20 } },
  "5": { class_type: "LoadImage", inputs: { image: "" } },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0] } }
};

function makeOutput(nodeId = "9"): ComfyProviderOutput {
  return {
    nodeId,
    name: "out.png",
    id: `asset-${nodeId}`,
    type: "image",
    contentType: "image/png",
    sizeBytes: PNG.length,
    toBytes: async () => PNG
  };
}

function makeScriptedJob(
  nodeId = "9",
  status = "succeeded",
  error: ComfyProviderJob["error"] = null
): ComfyProviderJob {
  const out = makeOutput(nodeId);
  const job: ComfyProviderJob = {
    id: "job-42",
    status,
    outputs: status === "succeeded" ? [out] : [],
    error,
    async *events(): AsyncGenerator<ComfyProviderRunEvent, void, void> {
      yield { kind: "statusChange", status: "running", queuePosition: null };
      yield {
        kind: "progress",
        value: 0.5,
        message: null,
        nodesDone: 1,
        nodesTotal: 2,
        currentNode: "3",
        step: 1,
        steps: 2
      };
      if (status === "succeeded") {
        yield { kind: "outputReady", output: out };
      }
      yield { kind: "statusChange", status, queuePosition: null };
    },
    refresh: async () => job,
    cancel: async () => job
  };
  return job;
}

class HarnessComfyProvider extends ComfyProvider {
  readonly uploaded: Array<{ endpoint: string; filename: string; bytes: Uint8Array }> = [];
  readonly submitted: ComfyProviderPrompt[] = [];
  readonly v2Calls: Array<[string, string | undefined]> = [];
  readonly cloudKeys: string[] = [];
  cancelNativeCalls = 0;
  nativeResult: () => ComfyExecutionHandle = () => ({
    result: Promise.resolve({ status: "completed", raw_output: { ok: true } }),
    cancel: () => {
      this.cancelNativeCalls += 1;
    }
  });
  v2Job: ComfyProviderJob = makeScriptedJob("9");
  bridge: PythonBridge | null = null;
  objectInfo: ComfyObjectInfo = {
    EmptyImage: { output: ["IMAGE"], output_name: ["IMAGE"] },
    SaveImage: { output: [], output_node: true }
  };
  liveFrames: ComfyProviderLiveFrame[] = [];
  liveClosed = false;

  protected override uploadNativeComfyFile(
    endpoint: string,
    bytes: Uint8Array,
    filename: string
  ): Promise<string> {
    this.uploaded.push({ endpoint, filename, bytes });
    return Promise.resolve(`stored_${filename}`);
  }

  protected override executeNativeComfy(
    prompt: ComfyProviderPrompt,
    _endpoint: string,
    onProgress: (event: ComfyProgressEvent) => void,
    _timeoutMs: number,
    onNodeOutput: (nodeId: string, outputs: ComfyNodeOutputs) => void
  ): ComfyExecutionHandle {
    this.submitted.push(prompt);
    const handle = this.nativeResult();
    onProgress({ type: "execution_start" });
    onProgress({ type: "progress", node: "3", progress: 1, total: 2 });
    onNodeOutput("9", {
      images: [{ filename: "out.png", data: PNG_B64, mimeType: "image/png" }]
    });
    return handle;
  }

  protected override createV2Transport(
    baseUrl: string,
    token?: string
  ): ComfyProviderTransport {
    this.v2Calls.push([baseUrl, token]);
    return {
      submit: async (graph) => {
        this.submitted.push(graph);
        return this.v2Job;
      },
      assetFromBytes: (_bytes, filename) => ({ __asset: filename })
    };
  }

  protected override createCloudTransport(apiKey: string): ComfyProviderTransport {
    this.cloudKeys.push(apiKey);
    return {
      submit: async (graph) => {
        this.submitted.push(graph);
        return this.v2Job;
      },
      assetFromBytes: (_bytes, filename) => ({ __asset: filename })
    };
  }

  protected override async connectWorkerBridge(): Promise<PythonBridge> {
    if (!this.bridge) throw new Error("bridge not configured");
    return this.bridge;
  }

  protected override loadCloudObjectInfo(): Promise<ComfyObjectInfo> {
    return Promise.resolve(this.objectInfo);
  }

  protected override openLiveFrames(
    _apiKey: string,
    onFrame: (frame: ComfyProviderLiveFrame) => void
  ): () => void {
    for (const frame of this.liveFrames) onFrame(frame);
    return () => {
      this.liveClosed = true;
    };
  }
}

describe("ComfyProvider", () => {
  it("is registered under 'comfy', requires no secrets, and rejects chat", async () => {
    const provider = await getProvider(COMFY_PROVIDER_ID, async () => null);
    expect(provider).toBeInstanceOf(ComfyProvider);
    expect(ComfyProvider.requiredSecrets()).toEqual([]);
    await expect(
      provider.generateMessage({ messages: [], model: "any" })
    ).rejects.toThrow(/does not support chat/);
  });

  it("runs native local ComfyUI workflow with media uploads and Uint8Array outputs", async () => {
    const provider = new HarnessComfyProvider();
    const events: ComfyProviderEvent[] = [];

    const res = await provider.runComfyWorkflow({
      endpoint: "127.0.0.1:8188",
      api: "native",
      prompt: samplePrompt,
      scalarInputs: { "3:seed": 77 },
      mediaInputs: [
        {
          handle: "5:image",
          bytes: new Uint8Array([1, 2, 3]),
          filename: "nodetool_5_image.png",
          contentType: "image/png"
        }
      ],
      onEvent: (e) => events.push(e)
    });

    expect(provider.uploaded).toHaveLength(1);
    expect(provider.submitted[0]["3"].inputs.seed).toBe(77);
    expect(provider.submitted[0]["5"].inputs.image).toBe("stored_nodetool_5_image.png");
    expect(res.status).toBe("completed");
    expect(res.outputs).toHaveLength(1);
    expect(res.outputs[0]).toMatchObject({
      slot: "9:image",
      nodeId: "9",
      kind: "image",
      mimeType: "image/png"
    });
    expect(res.outputs[0].bytes).toEqual(PNG);
    expect(res.rawOutput).toEqual({ ok: true });
    expect(events.some((e) => e.type === "output")).toBe(true);
    expect(events.some((e) => e.type === "progress")).toBe(true);
  });

  it("runs v2 ComfyUI workflow against normalized endpoint", async () => {
    const provider = new HarnessComfyProvider();
    const res = await provider.runComfyWorkflow({
      endpoint: "127.0.0.1:8189/",
      api: "v2",
      prompt: samplePrompt,
      scalarInputs: { "3:seed": 88 }
    });

    expect(provider.v2Calls).toEqual([["http://127.0.0.1:8189", undefined]]);
    expect(provider.submitted[0]["3"].inputs.seed).toBe(88);
    expect(res.jobId).toBe("job-42");
    expect(res.outputs[0].bytes).toEqual(PNG);
    expect(res.rawOutput).toMatchObject({ job_id: "job-42", status: "succeeded" });
  });

  it("runs Comfy Cloud workflow using configured default COMFY_API_KEY", async () => {
    const provider = new HarnessComfyProvider({ COMFY_API_KEY: "ck_default" });
    const res = await provider.runComfyOnCloud({
      prompt: samplePrompt,
      scalarInputs: { "3:steps": 12 }
    });

    expect(provider.cloudKeys).toEqual(["ck_default"]);
    expect(provider.submitted[0]["3"].inputs.steps).toBe(12);
    expect(res.status).toBe("succeeded");
    expect(res.outputs[0].bytes).toEqual(PNG);
  });

  it("runs worker workflow over bridge and sniffs output blobs", async () => {
    let closed = false;
    const executeSpy = vi.fn(
      async (
        _prompt: Record<string, unknown>,
        _opts?: unknown,
        onEvent?: (e: ComfyEvent) => void
      ): Promise<ComfyExecuteResult> => {
        onEvent?.({ event: "started", prompt_id: "p1" });
        return {
          prompt_id: "p1",
          outputs: { "9": { images: [] } },
          blobs: { "9_image": PNG }
        };
      }
    );
    const provider = new HarnessComfyProvider();
    provider.bridge = {
      supportsComfy: () => true,
      getComfyStatus: () => ({ enabled: true }),
      comfyExecute: executeSpy,
      close: () => {
        closed = true;
      }
    } as unknown as PythonBridge;

    const res = await provider.runComfyOnWorker({
      workerUrl: "ws://worker.local:7777/ws",
      prompt: samplePrompt,
      mediaInputs: [
        {
          handle: "5:image",
          bytes: PNG,
          filename: "in.png",
          contentType: "image/png"
        }
      ]
    });

    expect(closed).toBe(true);
    const [sentPrompt, sentOpts] = executeSpy.mock.calls[0] as [
      ComfyProviderPrompt,
      { blobs?: Record<string, Uint8Array> }
    ];
    expect(sentPrompt["5"].inputs.image).toBe("blob:5_image");
    expect(sentOpts.blobs?.["5_image"]).toEqual(PNG);
    expect(res.outputs[0]).toMatchObject({
      slot: "9_image",
      kind: "image",
      mimeType: "image/png"
    });
    expect(res.outputs[0].bytes).toEqual(PNG);
  });

  it("switches worker workflow to v2 when worker advertises api_v2", async () => {
    let closed = false;
    const provider = new HarnessComfyProvider();
    provider.bridge = {
      supportsComfy: () => true,
      getComfyStatus: () => ({ enabled: true, api_v2: true }),
      close: () => {
        closed = true;
      }
    } as unknown as PythonBridge;

    const res = await provider.runComfyOnWorker({
      workerUrl: "wss://pod-7777.proxy.runpod.net/ws",
      workerToken: "secret-tok",
      prompt: samplePrompt
    });

    expect(closed).toBe(true);
    expect(provider.v2Calls).toEqual([
      ["https://pod-7777.proxy.runpod.net", "secret-tok"]
    ]);
    expect(res.jobId).toBe("job-42");
  });

  it("compiles and executes a ComfyGraph with live frames and closes the socket", async () => {
    const provider = new HarnessComfyProvider();
    provider.v2Job = makeScriptedJob("save");
    provider.liveFrames = [
      {
        type: "progress_state",
        data: {
          prompt_id: "job-42",
          nodes: {
            make: { node_id: "make", state: "running", value: 1, max: 2 }
          }
        }
      }
    ];

    const res = await provider.runComfyGraph({
      nodes: [
        { id: "make", type: "comfy.EmptyImage", properties: { width: 64, height: 64 } },
        { id: "save", type: "comfy.SaveImage", properties: { filename_prefix: "t", images: null } }
      ],
      edges: [
        { source: "make", sourceHandle: "IMAGE", target: "save", targetHandle: "images" }
      ],
      outputSlots: ["save:output"],
      target: { kind: "cloud", apiKey: "ck_graph" }
    });

    expect(provider.liveClosed).toBe(true);
    expect(provider.submitted[0]).toEqual({
      make: { class_type: "EmptyImage", inputs: { width: 64, height: 64 } },
      save: { class_type: "SaveImage", inputs: { filename_prefix: "t", images: ["make", 0] } }
    });
    expect(res.outputs[0]).toMatchObject({
      slot: "save:image",
      nodeId: "save",
      kind: "image"
    });
    expect(res.outputs[0].bytes).toEqual(PNG);
    expect(res.nodeUpdates?.some((u) => u.nodeId === "make" && u.status === "completed")).toBe(true);
  });
});
