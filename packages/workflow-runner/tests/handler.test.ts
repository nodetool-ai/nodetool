import { describe, it, expect, vi } from "vitest";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import { WorkflowRunner, type NodeExecutor } from "@nodetool-ai/kernel";
import type { NodeDescriptor } from "@nodetool-ai/protocol";
import { ProcessingContext } from "@nodetool-ai/runtime/context";
import { createWorkflowHandler } from "../src/handler.js";

function passthrough(): NodeExecutor {
  return {
    async process(inputs: Record<string, unknown>) {
      return inputs;
    }
  };
}

function fakeRegistry(
  resolve: (node: NodeDescriptor) => NodeExecutor = () => passthrough()
): NodeRegistry {
  return {
    resolve,
    createNodeValidator: () => () => [],
    getClass: () => undefined,
    resolveMetadata: () => undefined
  } as unknown as NodeRegistry;
}

function postJson(body: unknown, signal?: AbortSignal): Request {
  return new Request("http://localhost/api/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal
  });
}

function createBlockingExecutor(onAbort?: () => void): {
  executor: NodeExecutor;
  started: Promise<void>;
} {
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const executor: NodeExecutor = {
    async process(_inputs, context) {
      markStarted();
      await new Promise<void>((resolve) => {
        if (context.signal?.aborted) {
          onAbort?.();
          resolve();
          return;
        }
        context.signal?.addEventListener(
          "abort",
          () => {
            onAbort?.();
            resolve();
          },
          { once: true }
        );
      });
      return {};
    }
  };
  return { executor, started };
}

describe("createWorkflowHandler", () => {
  describe("request graph validation", () => {
    const handler = createWorkflowHandler({ registry: fakeRegistry() });

    it.each([
      ["null body", null],
      ["array body", []],
      ["string body", "hello"],
      ["number body", 42],
      ["empty object", {}],
      ["null graph", { graph: null }]
    ])("returns 400 missing_graph JSON for %s", async (_label, payload) => {
      const res = await handler(postJson(payload));
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toMatchObject({ error: "missing_graph" });
    });

    it.each([
      ["string graph", { graph: "bad" }],
      ["array graph", { graph: [] }],
      ["empty object graph", { graph: {} }],
      ["non-array nodes", { graph: { nodes: "bad", edges: [] } }],
      ["non-array edges", { graph: { nodes: [], edges: "bad" } }],
      ["null node entry", { graph: { nodes: [null], edges: [] } }],
      ["node missing id/type", { graph: { nodes: [{}], edges: [] } }],
      [
        "node with empty id",
        { graph: { nodes: [{ id: "", type: "test.Echo" }], edges: [] } }
      ],
      [
        "null edge entry",
        {
          graph: {
            nodes: [{ id: "a", type: "test.Echo" }],
            edges: [null]
          }
        }
      ],
      [
        "edge missing required handles",
        {
          graph: {
            nodes: [{ id: "a", type: "test.Echo" }],
            edges: [{ source: "a", target: "a" }]
          }
        }
      ]
    ])("returns 400 invalid_graph JSON for %s", async (_label, payload) => {
      const res = await handler(postJson(payload));
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toMatchObject({ error: "invalid_graph" });
    });

    it("returns 400 invalid_graph when beforeRun returns a malformed graph", async () => {
      const guarded = createWorkflowHandler({
        registry: fakeRegistry(),
        beforeRun: () => ({ graph: {} }) as never
      });
      const res = await guarded(
        postJson({ graph: { nodes: [], edges: [] } })
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_graph" });
    });

    it("streams 200 SSE and final result for a valid graph", async () => {
      const res = await handler(
        postJson({
          graph: {
            nodes: [{ id: "n", type: "test.Echo", properties: { value: 1 } }],
            edges: []
          }
        })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const text = await res.text();
      expect(text).toContain("event: result\n");
      expect(text).toContain('"status":"completed"');
    });
  });

  describe("stream cancellation and error cleanup", () => {
    it("aborts the workflow and resolves reader.cancel() while gen.next() awaits", async () => {
      const cancelSpy = vi.spyOn(WorkflowRunner.prototype, "cancel");
      const context = new ProcessingContext({
        jobId: "handler-cancel",
        retainMessageQueue: false
      });
      const detach = vi.fn();
      const addListener = context.addMessageListener.bind(context);
      vi.spyOn(context, "addMessageListener").mockImplementation((listener) => {
        const unsubscribe = addListener(listener);
        return () => {
          detach();
          unsubscribe();
        };
      });

      let nodeAborted = false;
      const { executor, started } = createBlockingExecutor(() => {
        nodeAborted = true;
      });

      const req = postJson(
        {
          graph: {
            nodes: [{ id: "wait", type: "test.Wait" }],
            edges: []
          }
        },
        new AbortController().signal
      );
      const removeSignalListener = vi.spyOn(req.signal, "removeEventListener");

      try {
        const handler = createWorkflowHandler({
          registry: fakeRegistry(() => executor),
          createContext: () => context
        });
        const res = await handler(req);
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();

        // Read the first SSE frame (job_update: running) and wait until the
        // blocking node is executing so start() is suspended on gen.next().
        const firstChunk = await reader.read();
        expect(firstChunk.done).toBe(false);
        await started;

        // Cancel the ReadableStream without aborting req.signal.
        await Promise.race([
          reader.cancel(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("reader.cancel() hung")), 2000)
          )
        ]);

        expect(nodeAborted).toBe(true);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
        expect(detach).toHaveBeenCalledTimes(1);
        expect(removeSignalListener).toHaveBeenCalledWith(
          "abort",
          expect.any(Function)
        );
      } finally {
        cancelSpy.mockRestore();
      }
    });

    it("cancels the workflow and detaches listeners when formatSse throws", async () => {
      const cancelSpy = vi.spyOn(WorkflowRunner.prototype, "cancel");
      const context = new ProcessingContext({
        jobId: "handler-format-error",
        retainMessageQueue: false
      });
      const detach = vi.fn();
      const addListener = context.addMessageListener.bind(context);
      vi.spyOn(context, "addMessageListener").mockImplementation((listener) => {
        const unsubscribe = addListener(listener);
        return () => {
          detach();
          unsubscribe();
        };
      });

      let nodeAborted = false;
      const { executor: waitExecutor, started } = createBlockingExecutor(() => {
        nodeAborted = true;
      });
      const bigIntExecutor: NodeExecutor = {
        async process() {
          await started;
          return { bad: 1n };
        }
      };

      const req = postJson(
        {
          graph: {
            nodes: [
              { id: "wait", type: "test.Wait" },
              { id: "bad", type: "test.BigInt" }
            ],
            edges: []
          }
        },
        new AbortController().signal
      );
      const removeSignalListener = vi.spyOn(req.signal, "removeEventListener");

      try {
        const handler = createWorkflowHandler({
          registry: fakeRegistry((node) =>
            node.type === "test.BigInt" ? bigIntExecutor : waitExecutor
          ),
          createContext: () => context
        });

        const res = await handler(req);
        expect(res.status).toBe(200);
        const text = await Promise.race([
          res.text(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("stream hung")), 2000)
          )
        ]);

        expect(text).toContain("event: error\n");
        expect(nodeAborted).toBe(true);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
        expect(detach).toHaveBeenCalledTimes(1);
        expect(removeSignalListener).toHaveBeenCalledWith(
          "abort",
          expect.any(Function)
        );
      } finally {
        cancelSpy.mockRestore();
      }
    });

    it("cancels the workflow and detaches listeners when write() fails", async () => {
      const cancelSpy = vi.spyOn(WorkflowRunner.prototype, "cancel");
      const context = new ProcessingContext({
        jobId: "handler-write-error",
        retainMessageQueue: false
      });
      const detach = vi.fn();
      const addListener = context.addMessageListener.bind(context);
      vi.spyOn(context, "addMessageListener").mockImplementation((listener) => {
        const unsubscribe = addListener(listener);
        return () => {
          detach();
          unsubscribe();
        };
      });

      let nodeAborted = false;
      const { executor: waitExecutor } = createBlockingExecutor(() => {
        nodeAborted = true;
      });

      const req = postJson(
        {
          graph: {
            nodes: [{ id: "wait", type: "test.Wait" }],
            edges: []
          }
        },
        new AbortController().signal
      );
      const removeSignalListener = vi.spyOn(req.signal, "removeEventListener");

      const originalEncode = TextEncoder.prototype.encode;
      let encodeSpy: ReturnType<typeof vi.spyOn> | undefined;

      try {
        const handler = createWorkflowHandler({
          registry: fakeRegistry(() => waitExecutor),
          createContext: () => {
            encodeSpy = vi
              .spyOn(TextEncoder.prototype, "encode")
              .mockImplementationOnce(() => {
                throw new Error("enqueue failure");
              })
              .mockImplementation(function (this: TextEncoder, input?: string) {
                return originalEncode.call(this, input);
              });
            return context;
          }
        });

        const res = await handler(req);
        expect(res.status).toBe(200);

        // Wait for start()'s finally cleanup to run and cancel the workflow.
        await vi.waitFor(
          () => {
            expect(nodeAborted).toBe(true);
            expect(cancelSpy).toHaveBeenCalledTimes(1);
            expect(detach).toHaveBeenCalledTimes(1);
            expect(removeSignalListener).toHaveBeenCalledWith(
              "abort",
              expect.any(Function)
            );
          },
          { timeout: 2000 }
        );
      } finally {
        encodeSpy?.mockRestore();
        cancelSpy.mockRestore();
      }
    });
  });
});
