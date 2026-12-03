import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineModule } from "../src/index.js";
import { serveModule, type EndResult } from "../src/guest.js";

function record() {
  const items: unknown[] = [];
  const ends: { callId: string; result: EndResult }[] = [];
  let ended: (() => void) | null = null;
  globalThis.__host = {
    emit: (_callId, item) => items.push(item),
    end: (callId, result) => {
      ends.push({ callId, result });
      ended?.();
    }
  };
  const nextEnd = () => new Promise<void>((resolve) => (ended = resolve));
  return { items, ends, nextEnd };
}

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

  it("ends with Unsupported for an unknown procedure", () => {
    const host = record();
    serveModule(module, undefined);
    globalThis.__module!.start("c4", "missing", { userId: "u" }, "{}");
    expect(host.ends[0].result).toMatchObject({ ok: false, error: { code: "Unsupported" } });
  });
});
