import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineModule } from "../src/index.js";
import { serveModule, type EndResult } from "../src/guest.js";

function record() {
  const items: unknown[] = [];
  const ends: { callId: string; result: EndResult; more?: boolean }[] = [];
  const order: string[] = [];
  let ended: (() => void) | null = null;
  let settled: (() => void) | null = null;
  // The Host's emit and end take JSON text, as ModuleRuntime does.
  globalThis.__host = {
    emit: (_callId, item) => items.push(JSON.parse(item)),
    end: (callId, result, more) => {
      ends.push({ callId, result: JSON.parse(result) as EndResult, ...(more && { more }) });
      order.push(`end ${callId}`);
      ended?.();
    },
    settled: (callId) => {
      order.push(`settled ${callId}`);
      settled?.();
    }
  };
  const nextEnd = () => new Promise<void>((resolve) => (ended = resolve));
  const nextSettled = () => new Promise<void>((resolve) => (settled = resolve));
  return { items, ends, order, nextEnd, nextSettled };
}

const laterRuns: string[] = [];

const module = defineModule({
  name: "test",
  version: 2,
  hostApi: 1,
  concurrency: "concurrent",
  needs: { db: "read" },
  procedures: {
    count: {
      shape: "stream",
      effect: "read",
      input: z.object({ to: z.number() }),
      output: { trusted: true },
      item: z.number(),
      async run(input: { to: number }, ctx) {
        for (let i = 0; i < input.to; i++) ctx.emit(i);
        return { done: true };
      }
    },
    wait: {
      shape: "call",
      effect: "read",
      input: z.object({}),
      output: { trusted: true },
      run: (_input: object, ctx) =>
        new Promise((resolve) => ctx.signal.addEventListener("abort", () => resolve(1)))
    },
    echo: {
      shape: "call",
      effect: "read",
      input: { trusted: true },
      output: { trusted: true },
      run: (input: unknown, ctx) => Promise.resolve({ input, userId: ctx.caller.userId })
    },
    later: {
      shape: "call",
      effect: "write",
      input: { trusted: true },
      output: { trusted: true },
      run(_input: unknown, ctx) {
        ctx.afterReply(async () => {
          await Promise.resolve();
          laterRuns.push("work");
        });
        return Promise.resolve({ revision: 1 });
      }
    },
    stale: {
      shape: "call",
      effect: "write",
      input: z.object({}),
      output: { trusted: true },
      run: () => Promise.reject(new Error("stale"))
    },
    strict: {
      shape: "call",
      effect: "write",
      input: {
        parse(value: unknown) {
          throw Object.assign(new Error("unknown keys"), {
            issues: [{ path: [], message: "Unrecognized key", code: "unrecognized_keys" }],
            data: { unknownFields: ["notAField"] }
          });
        }
      },
      output: { trusted: true },
      run: () => Promise.resolve(1)
    }
  },
  errorOf: (error) =>
    error instanceof Error && error.message === "stale"
      ? {
          code: "Conflict",
          message: "Changed",
          status: 409,
          data: { currentUpdatedAt: "t2" }
        }
      : undefined
});

afterEach(() => {
  globalThis.__host = undefined;
  globalThis.__module = undefined;
});

describe("serveModule", () => {
  it("answers the manifest", () => {
    serveModule(module, undefined);
    expect(JSON.parse(globalThis.__module!.manifest())).toEqual(module.manifest);
    expect(module.manifest.procedures.count).toEqual({
      shape: "stream",
      effect: "read",
      transaction: false
    });
  });

  it("emits items, then ends once with the value", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c1", "count", { userId: "u" }, new TextEncoder().encode('{"to":2}'));
    await end;
    expect(host.items).toEqual([0, 1]);
    expect(host.ends).toEqual([{ callId: "c1", result: { ok: true, value: { done: true } } }]);
  });

  it("ends with Invalid and the issue paths for a bad payload", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c2", "count", { userId: "u" }, '{"to":"x"}');
    await end;
    const result = host.ends[0].result;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("Invalid");
      expect(result.error.issues?.map((i) => i.path)).toEqual([["to"]]);
    }
  });

  it("ends a conflict with the revision stored now", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c5", "stale", { userId: "u" }, "{}");
    await end;
    expect(host.ends[0].result).toEqual({
      ok: false,
      error: { code: "Conflict", message: "Changed", status: 409, data: { currentUpdatedAt: "t2" } }
    });
  });

  it("ends a refused input with the data its check gave", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c6", "strict", { userId: "u" }, "{}");
    await end;
    expect(host.ends[0].result).toMatchObject({
      ok: false,
      error: { code: "Invalid", data: { unknownFields: ["notAField"] } }
    });
  });

  it("takes the caller as JSON text, as the Host sends it", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c7", "echo", '{"userId":"u7","projectId":null}', '{"a":1}');
    await end;
    expect(host.ends[0].result).toEqual({ ok: true, value: { input: { a: 1 }, userId: "u7" } });
  });

  it("runs a trusted-input procedure without a check and says so in the manifest", async () => {
    const host = record();
    serveModule(module, undefined);
    const manifest = JSON.parse(globalThis.__module!.manifest());
    expect(manifest.procedures.echo).toMatchObject({ trustedInput: true });
    expect(manifest.procedures.count.trustedInput).toBeUndefined();
    const end = host.nextEnd();
    globalThis.__module!.start("c8", "echo", { userId: "u" }, '"anything"');
    await end;
    expect(host.ends[0].result).toMatchObject({ ok: true, value: { input: "anything" } });
  });

  it("cancels without a global AbortController", async () => {
    const saved = globalThis.AbortController;
    // @ts-expect-error The module env of the Host installs no AbortController.
    delete globalThis.AbortController;
    try {
      const host = record();
      serveModule(module, undefined);
      const end = host.nextEnd();
      globalThis.__module!.start("c9", "wait", { userId: "u" }, "{}");
      globalThis.__module!.cancel("c9");
      await end;
      expect(host.ends[0].result).toMatchObject({ ok: false, error: { code: "Cancelled" } });
    } finally {
      globalThis.AbortController = saved;
    }
  });

  it("ends with Cancelled after a cancel", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c3", "wait", { userId: "u" }, "{}");
    globalThis.__module!.cancel("c3");
    await end;
    expect(host.ends).toHaveLength(1);
    expect(host.ends[0].result).toMatchObject({ ok: false, error: { code: "Cancelled" } });
  });

  it("ends before the work after the reply, then runs it and settles", async () => {
    const host = record();
    serveModule(module, undefined);
    laterRuns.length = 0;
    const end = host.nextEnd();
    const settled = host.nextSettled();
    globalThis.__module!.start("c10", "later", { userId: "u" }, "{}");
    await end;
    expect(host.ends).toEqual([{ callId: "c10", result: { ok: true, value: { revision: 1 } }, more: true }]);
    expect(laterRuns).toEqual([]);
    await settled;
    expect(laterRuns).toEqual(["work"]);
    expect(host.order).toEqual(["end c10", "settled c10"]);
  });

  it("ends a call without work after the reply with no settle", async () => {
    const host = record();
    serveModule(module, undefined);
    const end = host.nextEnd();
    globalThis.__module!.start("c11", "echo", { userId: "u" }, "{}");
    await end;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.ends[0].more).toBeUndefined();
    expect(host.order).toEqual(["end c11"]);
  });

  it("ends with Unsupported for an unknown procedure", () => {
    const host = record();
    serveModule(module, undefined);
    globalThis.__module!.start("c4", "missing", { userId: "u" }, "{}");
    expect(host.ends[0].result).toMatchObject({ ok: false, error: { code: "Unsupported" } });
  });
});
