import { describe, it, expect, vi } from "vitest";
import { getNodeMetadata } from "@nodetool-ai/node-sdk";
import {
  ComfyWorkflowNode,
  ComfyWorkerWorkflowNode,
  COMFY_NODES,
  type ComfyJob,
  type ComfyOutput,
  type ComfyPrompt,
  type ComfyRunEvent,
  type ComfyTransport
} from "@nodetool-ai/integration-nodes";
import {
  ComfyProvider,
  type ComfyExecutionHandle,
  type ComfyEvent,
  type ComfyExecuteResult,
  type ComfyNodeOutputs,
  type ComfyProgressEvent,
  type ProcessingContext,
  type PythonBridge
} from "@nodetool-ai/runtime";

const mediaState = vi.hoisted(() => ({
  loadMediaError: null as Error | null
}));

vi.mock("@nodetool-ai/runtime", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadMediaRefBytes: async (...args: unknown[]) => {
      if (mediaState.loadMediaError) {
        throw mediaState.loadMediaError;
      }
      return (actual.loadMediaRefBytes as (...a: unknown[]) => Promise<unknown>)(
        ...args
      );
    }
  };
});

const samplePrompt = {
  "3": {
    class_type: "KSampler",
    inputs: { seed: 1, steps: 20, model: ["4", 0] }
  },
  "9": {
    class_type: "SaveImage",
    inputs: { images: ["8", 0], filename_prefix: "ComfyUI" }
  }
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const v2Output: ComfyOutput = {
  nodeId: "9",
  name: "ComfyUI_00001_.png",
  id: "asset-1",
  type: "image",
  contentType: "image/png",
  sizeBytes: PNG.length,
  toBytes: async () => PNG
};

const scriptedJob: ComfyJob = {
  id: "job-7",
  status: "succeeded",
  outputs: [v2Output],
  error: null,
  async *events(): AsyncGenerator<ComfyRunEvent, void, void> {
    yield { kind: "outputReady", output: v2Output };
    yield { kind: "statusChange", status: "succeeded", queuePosition: null };
  },
  async refresh() {
    return scriptedJob;
  },
  async cancel() {
    return scriptedJob;
  }
};

function fakeTransport(submitted: ComfyPrompt[]): ComfyTransport {
  return {
    submit: async (graph) => {
      submitted.push(graph);
      return scriptedJob;
    },
    assetFromBytes: (_bytes, filename) => ({ __asset: filename })
  };
}

class TestComfyProvider extends ComfyProvider {
  readonly baseUrls: string[] = [];
  readonly transportArgs: Array<[string, string | undefined]> = [];
  readonly submitted: ComfyPrompt[] = [];
  cancelCalls = 0;
  runCalls = 0;
  emitInitialOutput = false;
  fakeBridge: PythonBridge | null = null;

  protected override createV2Transport(
    baseUrl: string,
    token?: string
  ): ComfyTransport {
    this.baseUrls.push(baseUrl);
    this.transportArgs.push([baseUrl, token]);
    return fakeTransport(this.submitted);
  }

  protected override executeNativeComfy(
    _prompt: ComfyPrompt,
    _endpoint: string,
    _onProgress: (event: ComfyProgressEvent) => void,
    _timeoutMs: number,
    onNodeOutput: (nodeId: string, outs: ComfyNodeOutputs) => void
  ): ComfyExecutionHandle {
    this.runCalls += 1;
    if (this.emitInitialOutput) {
      onNodeOutput("9", {
        images: [
          { filename: "out.png", data: "iVBORw0KGgo=", mimeType: "image/png" }
        ]
      });
    }
    return {
      result: new Promise(() => {
        // Never settles: the only way out of this run is cancellation.
      }),
      cancel: () => {
        this.cancelCalls += 1;
      }
    };
  }

  protected override async connectWorkerBridge(): Promise<PythonBridge> {
    if (!this.fakeBridge) {
      throw new Error("fakeBridge not configured");
    }
    return this.fakeBridge;
  }
}

function makeContext(
  provider: ComfyProvider,
  extra: Record<string, unknown> = {}
): ProcessingContext {
  return {
    getProvider: async (id: string) => {
      if (id !== "comfy") throw new Error(`Unexpected provider: ${id}`);
      return provider;
    },
    postMessage: () => {},
    ...extra
  } as unknown as ProcessingContext;
}

function makeNode(props: Record<string, unknown> = {}): ComfyWorkflowNode {
  const node = new ComfyWorkflowNode();
  (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
    endpoint: "127.0.0.1:8188",
    workflow: JSON.stringify(samplePrompt),
    timeout: 600,
    ...props
  });
  return node;
}

describe("ComfyWorkflowNode", () => {
  it("is registered as a server node", () => {
    expect(COMFY_NODES).toContain(ComfyWorkflowNode);
  });

  it("declares streaming dynamic-schema metadata", () => {
    const metadata = getNodeMetadata(ComfyWorkflowNode);
    expect(metadata.node_type).toBe("lib.comfy.RunWorkflow");
    expect(metadata.supports_dynamic_inputs).toBe(true);
    expect(metadata.supports_dynamic_outputs).toBe(true);
    expect(metadata.is_streaming_output).toBe(true);
    const propNames = metadata.properties.map((p) => p.name);
    expect(propNames).toEqual(
      expect.arrayContaining(["endpoint", "api", "workflow", "timeout"])
    );
    const api = metadata.properties.find((p) => p.name === "api");
    expect(api?.type.type).toBe("enum");
    expect(api?.type.values).toEqual(["native", "v2"]);
  });

  it("throws when the endpoint is empty", async () => {
    const node = makeNode({ endpoint: "  " });
    await expect(drain(node, makeContext(new TestComfyProvider()))).rejects.toThrow(
      /endpoint is required/i
    );
  });

  it("throws when the workflow is empty", async () => {
    const node = makeNode({ workflow: "" });
    await expect(drain(node, makeContext(new TestComfyProvider()))).rejects.toThrow(
      /workflow is required/i
    );
  });

  it("throws a helpful error when the workflow JSON is malformed", async () => {
    const node = makeNode({ workflow: "{not json" });
    await expect(drain(node, makeContext(new TestComfyProvider()))).rejects.toThrow(
      /not valid JSON/i
    );
  });

  it("uses the native executor when `api` keeps its default", async () => {
    const provider = new TestComfyProvider();
    const controller = new AbortController();
    const context = makeContext(provider, { signal: controller.signal });
    const node = makeNode({
      endpoint: "127.0.0.1:8188",
      workflow: JSON.stringify(samplePrompt)
    });

    const pending = node.genProcess(context).next();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(provider.runCalls).toBe(1);
    expect(provider.baseUrls).toEqual([]);

    controller.abort();
    await expect(pending).rejects.toThrow(/canceled/i);
  });

  it("runs over the v2 transport when `api` is v2, and never calls the executor", async () => {
    const provider = new TestComfyProvider();
    const node = makeNode({
      endpoint: "127.0.0.1:8189",
      workflow: JSON.stringify(samplePrompt),
      api: "v2",
      "3:seed": 99
    });

    const frames = await drain(node, makeContext(provider));

    expect(provider.baseUrls).toEqual(["http://127.0.0.1:8189"]);
    expect(provider.runCalls).toBe(0);
    expect(provider.submitted[0]["3"].inputs.seed).toBe(99);
    expect(frames[0]["9:image"]).toMatchObject({
      type: "image",
      mimeType: "image/png"
    });
    expect(frames[1].output).toMatchObject({ job_id: "job-7" });
  });

  it("cancels the ComfyUI execution when the run signal aborts", async () => {
    const provider = new TestComfyProvider();
    const controller = new AbortController();
    const context = makeContext(provider, { signal: controller.signal });

    const node = makeNode();
    const gen = node.genProcess(context);
    const pending = gen.next();
    await new Promise((resolve) => setTimeout(resolve, 0));

    controller.abort();
    expect(provider.cancelCalls).toBe(1);
    await expect(pending).rejects.toThrow(/canceled/i);
  });

  it("cancels the ComfyUI execution when the consumer exits the generator early", async () => {
    const provider = new TestComfyProvider();
    provider.emitInitialOutput = true;
    const node = makeNode();
    const gen = node.genProcess(makeContext(provider));
    const first = await gen.next();
    expect(first.done).toBe(false);
    expect(provider.runCalls).toBe(1);

    await gen.return(undefined);
    expect(provider.cancelCalls).toBe(1);
  });

  it("replays buffered outputs and logs when bridged without live onEvent", async () => {
    const messages: Array<Record<string, unknown>> = [];
    const bridgedProvider = {
      runComfyWorkflow: vi.fn(async () => ({
        status: "completed",
        outputs: [
          {
            slot: "9:image",
            nodeId: "9",
            name: "out.png",
            id: "out-1",
            kind: "image" as const,
            mimeType: "image/png",
            bytes: PNG
          }
        ],
        rawOutput: { history: true },
        logs: [{ content: "Done", severity: "info" as const }]
      })),
      runComfyOnCloud: vi.fn(),
      runComfyOnWorker: vi.fn(),
      runComfyGraph: vi.fn()
    };
    const context = {
      getProvider: async () => bridgedProvider,
      postMessage: (m: Record<string, unknown>) => messages.push(m)
    } as unknown as ProcessingContext;

    const frames = await drain(makeNode(), context);
    expect(frames[0]["9:image"]).toMatchObject({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(PNG).toString("base64")
    });
    expect(frames[1].output).toEqual({ history: true });
    expect(messages).toContainEqual(
      expect.objectContaining({ type: "log_update", content: "Done" })
    );
  });
});

function makeFakeBridge(
  overrides: Partial<PythonBridge> = {}
): PythonBridge & { closed: boolean; lastExecuteArgs: unknown[] } {
  const bridge = {
    closed: false,
    lastExecuteArgs: [] as unknown[],
    supportsComfy: () => true,
    getComfyStatus: () => ({ enabled: true }),
    comfyExecute: async (
      prompt: Record<string, unknown>,
      options?: unknown,
      onEvent?: (e: ComfyEvent) => void
    ): Promise<ComfyExecuteResult> => {
      bridge.lastExecuteArgs = [prompt, options];
      onEvent?.({ event: "started", prompt_id: "p1" });
      onEvent?.({ event: "executing", prompt_id: "p1", node: "3" });
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return {
        prompt_id: "p1",
        outputs: { "9": { images: [] } },
        blobs: { "9_image": png }
      };
    },
    close: () => {
      bridge.closed = true;
    },
    ...overrides
  } as unknown as PythonBridge & { closed: boolean; lastExecuteArgs: unknown[] };
  return bridge;
}

describe("ComfyWorkerWorkflowNode", () => {
  it("is registered as a server node", () => {
    expect(COMFY_NODES).toContain(ComfyWorkerWorkflowNode);
  });

  it("declares worker + dynamic-schema metadata", () => {
    const metadata = getNodeMetadata(ComfyWorkerWorkflowNode);
    expect(metadata.node_type).toBe("lib.comfy.RunWorkflowOnWorker");
    expect(metadata.supports_dynamic_inputs).toBe(true);
    expect(metadata.supports_dynamic_outputs).toBe(true);
    const propNames = metadata.properties.map((p) => p.name);
    expect(propNames).toEqual(
      expect.arrayContaining(["worker_url", "workflow", "timeout", "previews"])
    );
  });

  it("throws when the worker URL is empty", async () => {
    const provider = new TestComfyProvider();
    provider.fakeBridge = makeFakeBridge();
    const node = new ComfyWorkerWorkflowNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      worker_url: "  ",
      workflow: JSON.stringify(samplePrompt)
    });
    await expect(node.process(makeContext(provider))).rejects.toThrow(
      /worker url is required/i
    );
  });

  it("errors when the worker does not front ComfyUI, and still closes the bridge", async () => {
    const bridge = makeFakeBridge({ supportsComfy: () => false });
    const provider = new TestComfyProvider();
    provider.fakeBridge = bridge;
    const node = new ComfyWorkerWorkflowNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      worker_url: "ws://host:7777/ws",
      workflow: JSON.stringify(samplePrompt)
    });
    await expect(node.process(makeContext(provider))).rejects.toThrow(
      /does not front a ComfyUI/i
    );
    expect(bridge.closed).toBe(true);
  });

  it("runs the workflow over the bridge and maps output blobs to media refs", async () => {
    const bridge = makeFakeBridge();
    const provider = new TestComfyProvider();
    provider.fakeBridge = bridge;
    const node = new ComfyWorkerWorkflowNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      worker_url: "ws://host:7777/ws",
      workflow: JSON.stringify(samplePrompt),
      timeout: 120,
      previews: false
    });

    const result = await node.process(makeContext(provider));

    expect(bridge.closed).toBe(true);
    expect(result["9_image"]).toMatchObject({
      type: "image",
      mimeType: "image/png"
    });
    expect(typeof (result["9_image"] as { data: string }).data).toBe("string");
    expect(result.output).toEqual({ "9": { images: [] } });
    const [, options] = bridge.lastExecuteArgs as [unknown, { timeout: number }];
    expect(options.timeout).toBe(120);
    expect(provider.transportArgs).toEqual([]);
  });

  it("takes the v2 path when the worker reports comfy.api_v2", async () => {
    const bridge = makeFakeBridge({
      getComfyStatus: () => ({ enabled: true, api_v2: true })
    });
    const provider = new TestComfyProvider();
    provider.fakeBridge = bridge;
    const node = new ComfyWorkerWorkflowNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      worker_url: "wss://abc-7777.proxy.runpod.net/ws",
      worker_token: "tok",
      workflow: JSON.stringify(samplePrompt),
      timeout: 120,
      previews: true,
      "3:seed": 42
    });

    const frames: Array<Record<string, unknown>> = [];
    for await (const frame of node.genProcess(makeContext(provider))) {
      frames.push(frame);
    }

    expect(bridge.closed).toBe(true);
    expect(bridge.lastExecuteArgs).toEqual([]);
    expect(provider.transportArgs).toEqual([
      ["https://abc-7777.proxy.runpod.net", "tok"]
    ]);
    expect(provider.submitted[0]["3"].inputs.seed).toBe(42);
    expect(frames[0]["9:image"]).toMatchObject({
      type: "image",
      uri: "",
      mimeType: "image/png",
      data: Buffer.from(PNG).toString("base64")
    });
    expect(frames[1].output).toMatchObject({
      job_id: "job-7",
      status: "succeeded"
    });
  });

  it("cancels bridge execution and closes the bridge when context.signal aborts", async () => {
    const cancelCalls: string[] = [];
    const bridge = makeFakeBridge({
      comfyExecute: (_prompt, _options, _onEvent, requestId) =>
        new Promise(() => {
          void requestId;
        }),
      cancelComfyExecute: (requestId: string) => {
        cancelCalls.push(requestId);
      }
    });
    const provider = new TestComfyProvider();
    provider.fakeBridge = bridge;
    const controller = new AbortController();
    const context = makeContext(provider, { signal: controller.signal });

    const node = new ComfyWorkerWorkflowNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      worker_url: "ws://host:7777/ws",
      workflow: JSON.stringify(samplePrompt),
      timeout: 600
    });

    const pending = node.process(context);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(pending).rejects.toThrow(/canceled/i);
    expect(cancelCalls).toHaveLength(1);
    expect(bridge.closed).toBe(true);
  });

  it("fails before connecting a worker bridge when loading a dynamic media input fails", async () => {
    mediaState.loadMediaError = new Error("asset storage unavailable");
    const connectSpy = vi.fn();
    const provider = new TestComfyProvider();
    provider.fakeBridge = makeFakeBridge();
    const origConnect = provider["connectWorkerBridge"].bind(provider);
    provider["connectWorkerBridge"] = async (...args) => {
      connectSpy();
      return origConnect(...args);
    };

    const node = new ComfyWorkerWorkflowNode();
    (node as unknown as { assign: (p: Record<string, unknown>) => void }).assign({
      worker_url: "ws://host:7777/ws",
      workflow: JSON.stringify(samplePrompt)
    });
    (node as unknown as { setDynamic: (k: string, v: unknown) => void }).setDynamic(
      "3:image",
      { type: "image", asset_id: "a".repeat(32) }
    );

    try {
      await expect(node.process(makeContext(provider))).rejects.toThrow(
        /asset storage unavailable/i
      );
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      mediaState.loadMediaError = null;
    }
  });
});

async function drain(
  node: ComfyWorkflowNode,
  context: ProcessingContext
): Promise<Array<Record<string, unknown>>> {
  const frames: Array<Record<string, unknown>> = [];
  for await (const frame of node.genProcess(context)) {
    frames.push(frame);
  }
  return frames;
}
