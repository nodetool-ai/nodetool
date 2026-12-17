import { describe, it, expect } from "vitest";
import { ComfyProvider, type ProcessingContext } from "@nodetool-ai/runtime";
import type { ComfyObjectInfo } from "@nodetool-ai/protocol";
import {
  COMFY_NODES,
  ComfyCloudGraphNode,
  describeComfyTarget,
  type ComfyJob,
  type ComfyLiveFrame,
  type ComfyOutput,
  type ComfyPrompt,
  type ComfyRunEvent,
  type ComfyTransport
} from "@nodetool-ai/integration-nodes";

const INFO: ComfyObjectInfo = {
  EmptyImage: { output: ["IMAGE"], output_name: ["IMAGE"] },
  SaveImage: { output: [] }
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const output: ComfyOutput = {
  nodeId: "save",
  name: "out.png",
  id: "asset-1",
  type: "image",
  contentType: "image/png",
  sizeBytes: PNG.length,
  toBytes: async () => PNG
};

function job(status: string, error: ComfyJob["error"] = null): ComfyJob {
  const self: ComfyJob = {
    id: "job-1",
    status,
    outputs: status === "succeeded" ? [output] : [],
    error,
    async *events(): AsyncGenerator<ComfyRunEvent, void, void> {
      yield { kind: "statusChange", status: "running", queuePosition: null };
      yield {
        kind: "progress",
        value: 0.5,
        message: null,
        nodesDone: 1,
        nodesTotal: 2,
        currentNode: "make",
        step: 2,
        steps: 4
      };
      yield { kind: "statusChange", status, queuePosition: null };
    },
    refresh: async () => self,
    cancel: async () => self
  };
  return self;
}

class TestGraphComfyProvider extends ComfyProvider {
  submitted: ComfyPrompt[] = [];
  result!: ComfyJob;
  liveFrames: ComfyLiveFrame[] = [];
  liveClosed = false;

  protected override loadCloudObjectInfo(): Promise<ComfyObjectInfo> {
    return Promise.resolve(INFO);
  }

  protected override openLiveFrames(
    _apiKey: string,
    onFrame: (frame: ComfyLiveFrame) => void
  ): () => void {
    for (const frame of this.liveFrames) onFrame(frame);
    return () => {
      this.liveClosed = true;
    };
  }

  protected override createCloudTransport(): ComfyTransport {
    return {
      submit: async (graph) => {
        this.submitted.push(graph);
        return this.result;
      },
      assetFromBytes: () => ({})
    };
  }
}

function setup(result: ComfyJob) {
  const provider = new TestGraphComfyProvider();
  provider.result = result;
  const node = new ComfyCloudGraphNode();
  (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
    nodes: [
      { id: "make", type: "comfy.EmptyImage", properties: { width: 64, height: 64 } },
      { id: "save", type: "comfy.SaveImage", properties: { filename_prefix: "t", images: null } }
    ],
    edges: [{ source: "make", sourceHandle: "IMAGE", target: "save", targetHandle: "images" }],
    timeout: 60
  });
  (node as unknown as { setDynamic: (k: string, v: unknown) => void }).setDynamic(
    "_secrets",
    { COMFY_API_KEY: "ck_test" }
  );
  const messages: Array<Record<string, unknown>> = [];
  const context = {
    postMessage: (m: Record<string, unknown>) => messages.push(m),
    normalizeOutputValue: async (v: unknown) => v,
    getSecret: async () => null,
    getProvider: async (id: string) => {
      if (id !== "comfy") throw new Error(`Unexpected provider: ${id}`);
      return provider;
    }
  } as unknown as ProcessingContext;
  return { node, provider, messages, context };
}

describe("ComfyCloudGraphNode", () => {
  it("is registered", () => {
    expect(COMFY_NODES).toContain(ComfyCloudGraphNode);
  });

  it("submits one API-format prompt and reports status per Comfy node", async () => {
    const { node, provider, messages, context } = setup(job("succeeded"));
    const result = await node.process(context);
    expect(provider.submitted[0]).toEqual({
      make: { class_type: "EmptyImage", inputs: { width: 64, height: 64 } },
      save: { class_type: "SaveImage", inputs: { filename_prefix: "t", images: ["make", 0] } }
    });
    const updates = messages.filter((m) => m.type === "node_update");
    expect(updates.filter((m) => m.node_id === "make").map((m) => m.status)).toEqual([
      "queued",
      "running",
      "completed"
    ]);
    const saved = updates.find((m) => m.node_id === "save" && m.status === "completed");
    expect(saved?.result).toMatchObject({ output: { type: "image" } });
    expect(messages).toContainEqual(
      expect.objectContaining({ type: "node_progress", node_id: "make", progress: 2, total: 4 })
    );
    expect(result.output).toMatchObject({ job_id: "job-1", status: "succeeded" });
  });

  it("lights nodes from Cloud frames of this job only and closes the socket", async () => {
    const { node, provider, messages, context } = setup(job("succeeded"));
    const state = (id: string, nodeState: string) => ({
      [id]: { node_id: id, display_node_id: id, state: nodeState, value: 2, max: 4 }
    });
    provider.liveFrames = [
      { type: "progress_state", data: { prompt_id: "other-job", nodes: state("save", "running") } },
      { type: "progress_state", data: { prompt_id: "job-1", nodes: state("make", "running") } },
      { type: "progress_state", data: { prompt_id: "job-1", nodes: state("make", "finished") } }
    ];
    await node.process(context);
    const statuses = messages
      .filter((m) => m.type === "node_update" && m.node_id === "make")
      .map((m) => m.status);
    expect(statuses.slice(0, 3)).toEqual(["queued", "running", "completed"]);
    const save = messages
      .filter((m) => m.type === "node_update" && m.node_id === "save")
      .map((m) => m.status);
    expect(save).not.toContain("running");
    expect(provider.liveClosed).toBe(true);
  });

  it("saves an output as an asset of the Comfy node that produced it", async () => {
    const { node, context } = setup(job("succeeded"));
    const created: Array<Record<string, unknown>> = [];
    Object.assign(context, {
      hasModelInterface: () => true,
      createAsset: async (args: Record<string, unknown>) => {
        created.push(args);
        return { id: "a".repeat(32) };
      }
    });
    const result = await node.process(context);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      name: "out.png",
      contentType: "image/png",
      nodeId: "save",
      metadata: { output_name: "output" }
    });
    expect(result["save:image"]).toEqual({
      type: "image",
      uri: `asset://${"a".repeat(32)}.png`,
      asset_id: "a".repeat(32),
      mimeType: "image/png"
    });
  });

  it("keeps the bytes when the asset save fails", async () => {
    const { node, messages, context } = setup(job("succeeded"));
    Object.assign(context, {
      hasModelInterface: () => true,
      createAsset: async () => {
        throw new Error("disk full");
      }
    });
    const result = await node.process(context);
    expect(result["save:image"]).toMatchObject({ type: "image", data: expect.any(String) });
    expect(messages).toContainEqual(
      expect.objectContaining({ type: "log_update", severity: "warning" })
    );
  });

  it("marks the failing Comfy node", async () => {
    const { node, messages, context } = setup(
      job("failed", { code: "execution_error", message: "boom", node_id: "save", class_type: "SaveImage" })
    );
    await expect(node.process(context)).rejects.toThrow(/boom/);
    expect(messages).toContainEqual(
      expect.objectContaining({ type: "node_update", node_id: "save", status: "error" })
    );
  });

  it("writes run inputs into the prompt and repeats files on the output handle", async () => {
    const { node, provider, context } = setup(job("succeeded"));
    (node as unknown as { setDynamic: (k: string, v: unknown) => void }).setDynamic("make:width", 128);
    const frames: Array<Record<string, unknown>> = [];
    for await (const frame of node.genProcess(context)) frames.push(frame);
    expect(provider.submitted[0]?.make?.inputs.width).toBe(128);
    expect(frames[0]?.["save:output"]).toEqual(frames[0]?.["save:image"]);
  });

  it("refuses an Output wired to a socket that Comfy does not return", async () => {
    const { node, provider, context } = setup(job("succeeded"));
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      output_slots: ["make:IMAGE"]
    });
    await expect(node.process(context)).rejects.toThrow("Connect the Output to a Save node");
    expect(provider.submitted).toHaveLength(0);
  });

  it("cancels the job when the consumer exits genProcess early", async () => {
    let canceled = 0;
    const slowJob: ComfyJob = {
      id: "job-early",
      status: "running",
      outputs: [],
      error: null,
      async *events(signal?: AbortSignal): AsyncGenerator<ComfyRunEvent, void, void> {
        yield { kind: "outputReady", output };
        await new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true }
          );
        });
      },
      refresh: async () => slowJob,
      cancel: async () => {
        canceled += 1;
        return slowJob;
      }
    };
    const { node, provider, context } = setup(slowJob);
    const gen = node.genProcess(context);
    const first = await gen.next();
    expect(first.done).toBe(false);

    await gen.return(undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canceled).toBe(1);
    expect(provider.liveClosed).toBe(true);
  });

  it("fails before opening a worker transport if input loading fails", async () => {
    let transportOpened = false;
    class WorkerFailProvider extends ComfyProvider {
      protected override loadWorkerObjectInfo(): Promise<ComfyObjectInfo> {
        return Promise.resolve(INFO);
      }
      protected override async openWorkerTransport(): Promise<ComfyTransport> {
        transportOpened = true;
        return {
          submit: async () => {
            throw new Error("should not submit");
          },
          assetFromBytes: () => ({})
        };
      }
    }
    const provider = new WorkerFailProvider();
    const node = new ComfyCloudGraphNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      nodes: [
        { id: "make", type: "comfy.EmptyImage", properties: { width: 64, height: 64 } },
        { id: "save", type: "comfy.SaveImage", properties: { filename_prefix: "t", images: null } }
      ],
      edges: [{ source: "make", sourceHandle: "IMAGE", target: "save", targetHandle: "images" }],
      timeout: 60
    });
    (node as unknown as { setDynamic: (k: string, v: unknown) => void }).setDynamic(
      "make:width",
      { type: "image", asset_id: "b".repeat(32) }
    );
    const context = {
      postMessage: () => {},
      getSecret: async (key: string) =>
        key === "COMFY_TARGET"
          ? "worker"
          : key === "COMFY_WORKER_URL"
            ? "ws://127.0.0.1:7777/ws"
            : null,
      getProvider: async () => provider
    } as unknown as ProcessingContext;

    await expect(node.process(context)).rejects.toThrow(/could not read/i);
    expect(transportOpened).toBe(false);
  });

  it("strips credentials and query tokens in describeComfyTarget", () => {
    expect(
      describeComfyTarget({
        kind: "server",
        url: "https://alice:s3cr3t@comfy.example.com:8188/sub?token=abc#frag"
      })
    ).toBe("the ComfyUI server at https://comfy.example.com:8188/sub");
    expect(
      describeComfyTarget({
        kind: "worker",
        url: "wss://user:pw@worker.example.com/ws?token=xyz"
      })
    ).toBe("the ComfyUI worker at wss://worker.example.com/ws");
  });
});
