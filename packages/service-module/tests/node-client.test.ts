import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createNodeClient,
  defineModule,
  ServiceModuleError,
  type TransactionRunner
} from "../src/index.js";

const caller = { userId: "user-1" };

const saveInput = z.object({
  id: z.string(),
  body: z.object({ title: z.string().min(1), shots: z.array(z.number()) })
});

/** A store whose writes inside a transaction land only when the body resolves. */
function fakeDatabase() {
  const committed = new Map<string, string>();
  let staged: Map<string, string> | null = null;
  const runner: TransactionRunner = async (body) => {
    staged = new Map();
    try {
      const result = await body();
      for (const [key, value] of staged) committed.set(key, value);
      return result;
    } finally {
      staged = null;
    }
  };
  const write = (key: string, value: string): void => {
    (staged ?? committed).set(key, value);
  };
  return { committed, runner, write };
}

function testModule(write: (key: string, value: string) => void, fail = false) {
  return defineModule({
    name: "test",
    version: 1,
    hostApi: 1,
    concurrency: "serial",
    needs: { db: "write" },
    procedures: {
      save: {
        shape: "call",
        effect: "write",
        transaction: true,
        input: saveInput,
        output: z.object({ id: z.string() }),
        async run(input: z.infer<typeof saveInput>) {
          write(input.id, input.body.title);
          if (fail) throw new Error("disk full");
          return { id: input.id };
        }
      },
      list: {
        shape: "stream",
        effect: "read",
        input: z.object({ count: z.number() }),
        output: { trusted: true },
        item: z.number(),
        async run(input: { count: number }, ctx) {
          for (let i = 0; i < input.count; i++) ctx.emit(i);
          return { total: input.count };
        }
      }
    }
  });
}

describe("createNodeClient", () => {
  it("reports input issues with the paths Zod gives", async () => {
    const db = fakeDatabase();
    const client = createNodeClient(testModule(db.write), undefined, {
      transaction: db.runner
    });
    const bad = { id: 7, body: { title: "", shots: [1, "x"] } };
    const zodPaths = saveInput.safeParse(bad).error!.issues.map((i) => i.path);
    expect(zodPaths.length).toBeGreaterThan(1);

    const error = await client.save(bad as never, caller).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceModuleError);
    const refusal = error as ServiceModuleError;
    expect(refusal.code).toBe("Invalid");
    expect(refusal.issues?.map((i) => i.path)).toEqual(zodPaths);
    expect(db.committed.size).toBe(0);
  });

  it("skips the input check for a caller that checked the input", async () => {
    const db = fakeDatabase();
    const client = createNodeClient(testModule(db.write), undefined, {
      transaction: db.runner,
      inputChecked: true
    });
    const unchecked = { id: "a", body: { title: "", shots: [] } };
    await expect(client.save(unchecked, caller)).resolves.toEqual({ id: "a" });
    expect(db.committed.get("a")).toBe("");
  });

  it("keeps the data of a refused input and of a refusal", async () => {
    const thrown = new ServiceModuleError({
      code: "Conflict",
      message: "Changed",
      data: { currentUpdatedAt: "t2" }
    });
    expect(thrown.data).toEqual({ currentUpdatedAt: "t2" });
    expect(thrown.toShape()).toEqual({
      code: "Conflict",
      message: "Changed",
      data: { currentUpdatedAt: "t2" }
    });
  });

  it("rolls the transaction back when run throws", async () => {
    const db = fakeDatabase();
    const client = createNodeClient(testModule(db.write, true), undefined, {
      transaction: db.runner
    });
    await expect(
      client.save({ id: "a", body: { title: "T", shots: [] } }, caller)
    ).rejects.toThrow("disk full");
    expect(db.committed.size).toBe(0);
  });

  it("commits the transaction when run resolves", async () => {
    const db = fakeDatabase();
    const client = createNodeClient(testModule(db.write), undefined, {
      transaction: db.runner
    });
    await expect(
      client.save({ id: "a", body: { title: "T", shots: [] } }, caller)
    ).resolves.toEqual({ id: "a" });
    expect(db.committed.get("a")).toBe("T");
  });

  it("answers Cancelled and does not run when the signal aborted first", async () => {
    const db = fakeDatabase();
    const client = createNodeClient(testModule(db.write), undefined, {
      transaction: db.runner
    });
    const abort = new AbortController();
    abort.abort();
    const error = await client
      .save({ id: "a", body: { title: "T", shots: [] } }, caller, { signal: abort.signal })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceModuleError);
    expect((error as ServiceModuleError).code).toBe("Cancelled");
    expect(db.committed.size).toBe(0);
  });

  it("answers after the work the procedure left for after the reply", async () => {
    const runs: string[] = [];
    const module = defineModule({
      name: "later",
      version: 1,
      hostApi: 1,
      concurrency: "serial",
      needs: {},
      procedures: {
        save: {
          shape: "call",
          effect: "write",
          input: { trusted: true },
          output: { trusted: true },
          run(_input: unknown, ctx) {
            ctx.afterReply(async () => {
              await Promise.resolve();
              runs.push("work");
            });
            return Promise.resolve("reply");
          }
        }
      }
    });
    const client = createNodeClient(module, undefined);
    await expect(client.save({}, caller)).resolves.toBe("reply");
    expect(runs).toEqual(["work"]);
  });

  it("refuses a module with a transaction procedure and no runner", () => {
    const db = fakeDatabase();
    expect(() => createNodeClient(testModule(db.write), undefined)).toThrow(/transaction/);
  });

  it("streams items, then the result", async () => {
    const db = fakeDatabase();
    const client = createNodeClient(testModule(db.write), undefined, {
      transaction: db.runner
    });
    const stream = client.list({ count: 3 }, caller);
    const items: number[] = [];
    for await (const item of stream) items.push(item);
    expect(items).toEqual([0, 1, 2]);
    await expect(stream.result).resolves.toEqual({ total: 3 });
  });

  it("rejects an output that fails its check", async () => {
    const module = defineModule({
      name: "bad",
      version: 1,
      hostApi: 1,
      concurrency: "concurrent",
      needs: {},
      procedures: {
        get: {
          shape: "call",
          effect: "read",
          input: z.object({}),
          output: z.object({ id: z.string() }),
          async run() {
            return { id: 1 } as never;
          }
        }
      }
    });
    const error = await createNodeClient(module, undefined)
      .get({}, caller)
      .catch((e: unknown) => e);
    expect((error as ServiceModuleError).code).toBe("Internal");
  });
  it("awaits an input check that loads its schema at first use", async () => {
    let loads = 0;
    const lazyInput = {
      async parse(value: unknown) {
        loads++;
        return z.object({ id: z.string() }).parse(value);
      }
    };
    const module = defineModule({
      name: "lazy",
      version: 1,
      hostApi: 1,
      concurrency: "concurrent",
      needs: {},
      procedures: {
        get: {
          shape: "call",
          effect: "read",
          input: lazyInput,
          output: z.object({ id: z.string() }),
          async run(input: { id: string }) {
            return { id: input.id };
          }
        }
      }
    });
    const client = createNodeClient(module, undefined);
    await expect(client.get({ id: "a" }, caller)).resolves.toEqual({ id: "a" });
    const error = await client.get({ id: 7 } as never, caller).catch((e: unknown) => e);
    expect((error as ServiceModuleError).code).toBe("Invalid");
    expect((error as ServiceModuleError).issues?.[0]?.path).toEqual(["id"]);
    expect(loads).toBe(2);
  });

  it("answers Cancelled before checking input when already aborted", async () => {
    let parsed = 0;
    const module = defineModule({
      name: "preabort",
      version: 1,
      hostApi: 1,
      concurrency: "concurrent",
      needs: {},
      procedures: {
        check: {
          shape: "call",
          effect: "read",
          input: {
            parse(value: unknown) {
              parsed++;
              return saveInput.parse(value);
            }
          },
          output: { trusted: true },
          run: () => Promise.resolve("ok")
        }
      }
    });
    const abort = new AbortController();
    abort.abort();
    const error = await createNodeClient(module, undefined)
      .check({ bad: true } as never, caller, { signal: abort.signal })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceModuleError);
    expect((error as ServiceModuleError).code).toBe("Cancelled");
    expect(parsed).toBe(0);
  });

  it("rolls back a transaction and answers Cancelled when aborted mid-call", async () => {
    const db = fakeDatabase();
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const module = defineModule({
      name: "txcancel",
      version: 1,
      hostApi: 1,
      concurrency: "serial",
      needs: { db: "write" },
      procedures: {
        save: {
          shape: "call",
          effect: "write",
          transaction: true,
          input: { trusted: true },
          output: { trusted: true },
          async run() {
            db.write("k", "v");
            entered();
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return { saved: true };
          }
        },
        failOnAbort: {
          shape: "call",
          effect: "write",
          transaction: true,
          input: { trusted: true },
          output: { trusted: true },
          async run(_input, ctx) {
            db.write("k2", "v2");
            await new Promise<void>((_resolve, reject) => {
              ctx.signal.addEventListener("abort", () => reject(new Error("interrupted")));
            });
            return { saved: true };
          }
        }
      }
    });
    const client = createNodeClient(module, undefined, { transaction: db.runner });

    const abort1 = new AbortController();
    const pending1 = client.save({}, caller, { signal: abort1.signal }).catch((e: unknown) => e);
    await ready;
    abort1.abort();
    release();
    const error1 = await pending1;
    expect(error1).toBeInstanceOf(ServiceModuleError);
    expect((error1 as ServiceModuleError).code).toBe("Cancelled");
    expect(db.committed.size).toBe(0);

    const abort2 = new AbortController();
    const pending2 = client
      .failOnAbort({}, caller, { signal: abort2.signal })
      .catch((e: unknown) => e);
    await Promise.resolve();
    abort2.abort();
    const error2 = await pending2;
    expect(error2).toBeInstanceOf(ServiceModuleError);
    expect((error2 as ServiceModuleError).code).toBe("Cancelled");
    expect(db.committed.size).toBe(0);
  });

  it("yields undefined stream items without dropping or stalling", async () => {
    const module = defineModule({
      name: "undef",
      version: 1,
      hostApi: 1,
      concurrency: "concurrent",
      needs: {},
      procedures: {
        items: {
          shape: "stream",
          effect: "read",
          input: { trusted: true },
          output: { trusted: true },
          item: z.string().optional(),
          async run(_input, ctx) {
            ctx.emit(undefined);
            ctx.emit("a");
            await Promise.resolve();
            ctx.emit(undefined);
            return "done";
          }
        }
      }
    });
    const stream = createNodeClient(module, undefined).items({}, caller);
    const items: (string | undefined)[] = [];
    for await (const item of stream) items.push(item);
    expect(items).toEqual([undefined, "a", undefined]);
    await expect(stream.result).resolves.toBe("done");
  });

  it("ignores ctx.emit after procedure.run settles", async () => {
    let emitLater!: (item: number) => void;
    const module = defineModule({
      name: "lateemit",
      version: 1,
      hostApi: 1,
      concurrency: "concurrent",
      needs: {},
      procedures: {
        stream: {
          shape: "stream",
          effect: "read",
          input: { trusted: true },
          output: { trusted: true },
          item: z.number(),
          async run(_input, ctx) {
            emitLater = (n) => ctx.emit(n);
            ctx.emit(1);
            ctx.afterReply(async () => {
              ctx.emit(2);
            });
            return "done";
          }
        }
      }
    });
    const stream = createNodeClient(module, undefined).stream({}, caller);
    const items: number[] = [];
    for await (const item of stream) items.push(item);
    emitLater(3);
    expect(items).toEqual([1]);
    await expect(stream.result).resolves.toBe("done");
  });
});
