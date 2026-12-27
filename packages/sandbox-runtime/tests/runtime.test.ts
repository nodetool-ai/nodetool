import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as quickJsVariant from "@jitl/quickjs-ng-wasmfile-release-sync";
import {
  generateSandboxCapabilityFacade,
  SANDBOX_CAPABILITY_DISPATCH_GLOBAL
} from "@nodetool-ai/protocol/sandbox-capability";
import { SANDBOX_HOST_DISPATCH_GLOBAL } from "@nodetool-ai/protocol/sandbox-host";
import { SANDBOX_WASM_DISPATCH_GLOBAL } from "@nodetool-ai/protocol/sandbox-wasm";
import { createLocalWorkspace } from "@nodetool-ai/runtime-core";
import { resolveSandboxLimits, runInSandbox } from "../src/index.js";
import { loadSandboxEngine } from "../src/js-sandbox-worker/engine.js";
import {
  runInWorker,
  SandboxWorkerPool,
  type SandboxWorkerHandle
} from "../src/js-sandbox-worker/host.js";
import {
  MAX_ENGINE_TIMEOUT_MS,
  NO_INPUT_STREAM_MESSAGE,
  runInterpreter,
  SANDBOX_INPUT_TAKE_BINDING,
  SANDBOX_STREAM_OPEN_BINDING
} from "../src/js-sandbox-worker/interpreter.js";
import {
  deriveBridgeShape,
  type HostToWorkerMessage,
  type RunMessage,
  type WorkerToHostMessage
} from "../src/js-sandbox-worker/protocol.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("canonical lean QuickJS host", () => {
  it("runs explicitly resolved guest modules and denies undeclared imports", async () => {
    const source = "export const double = value => value * 2;";
    const modules = {
      modules: [
        {
          specifier: "@example/math",
          packName: "example",
          contentDigest: "a".repeat(64),
          moduleId: "example/math",
          kind: "js" as const,
          source,
          graph: [
            {
              id: "example/math",
              kind: "js" as const,
              source,
              dependencies: [],
              internal: false
            }
          ]
        }
      ],
      statuses: []
    };
    expect(
      await runInSandbox({
        code: 'import { double } from "@example/math"; await output("value", double(21));',
        modules
      })
    ).toMatchObject({ success: true, outputs: { value: 42 } });
    expect(
      await runInSandbox({
        code: 'import fs from "node:fs"; return fs;',
        modules
      })
    ).toMatchObject({ success: false });
  });
  it("isolates host globals and syncs buffered state while forwarding logs and progress", async () => {
    const state = { count: 0 };
    const logs: string[] = [];
    const progress: number[] = [];
    const options = {
      code: 'state.count++; console.log("invocation", state.count); progress(40, "working"); await output("count", state.count); await output("host", typeof process + ":" + typeof require);',
      globals: { state },
      onLog: (_level: string, message: string) => logs.push(message),
      onProgress: (value: number) => progress.push(value)
    };
    expect(await runInSandbox(options)).toMatchObject({
      success: true,
      outputs: { count: 1, host: "undefined:undefined" }
    });
    expect(state.count).toBe(1);
    expect(await runInSandbox(options)).toMatchObject({
      success: true,
      outputs: { count: 2 }
    });
    expect(state.count).toBe(2);
    expect(logs).toEqual(["invocation 1", "invocation 2"]);
    expect(progress).toEqual([40, 40]);
  });

  it("enforces memory, execution deadlines, output caps and cancellation", async () => {
    expect(
      await runInSandbox({ code: "while (true) {}", timeoutMs: 30 })
    ).toMatchObject({ success: false });
    expect(
      await runInSandbox({
        code: 'const x=[]; for(;;) x.push("x".repeat(100000));',
        limits: { memoryLimitBytes: 1024 * 1024 },
        timeoutMs: 500
      })
    ).toMatchObject({ success: false });
    expect(
      await runInSandbox({
        code: 'await output("big", "x".repeat(2000));',
        limits: { maxOutputSize: 1024 }
      })
    ).toMatchObject({ success: false });
    const controller = new AbortController();
    const pending = runInSandbox({
      code: "while (true) {}",
      signal: controller.signal,
      timeoutMs: 10000
    });
    const timer = setTimeout(() => controller.abort(), 50);
    try {
      expect(await pending).toMatchObject({
        success: false,
        error: "Execution cancelled"
      });
    } finally {
      clearTimeout(timer);
    }
  });

  it("uses injected workspace, scoped secrets and asset bytes without host filesystem access", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sandbox-lean-"));
    try {
      const workspace = createLocalWorkspace(directory);
      const options = {
        workspace,
        getSecret: async (name: string) => `value:${name}`,
        readAsset: async () => new TextEncoder().encode("document")
      };
      const result = await runInSandbox({
        ...options,
        code: 'await workspace.write("file.txt", await getSecret("allowed")); await output("file", await workspace.read("file.txt")); await output("asset", await media.text({type:"document",asset_id:null,uri:"asset://fixture"}));',
        limits: { secretScope: ["allowed"] }
      });
      expect(result).toMatchObject({
        success: true,
        outputs: { file: "value:allowed", asset: "document" }
      });
      expect(
        await runInSandbox({
          ...options,
          code: 'await getSecret("denied");',
          limits: { secretScope: ["allowed"] }
        })
      ).toMatchObject({ success: false });
      expect(
        await runInSandbox({
          ...options,
          code: 'await workspace.read("../outside");'
        })
      ).toMatchObject({ success: false });
      expect(
        await runInSandbox({
          ...options,
          code: 'await workspace.writeBytes("bytes.bin", new Uint8Array([0,255,1]));'
        })
      ).toMatchObject({ success: true });
      expect(await workspace.read("bytes.bin")).toEqual(
        new Uint8Array([0, 255, 1])
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("blocks host Object.prototype pollution through guest syncedGlobals", async () => {
    const state: Record<string, unknown> = { ok: 0 };
    const marshalAttack = await runInSandbox({
      code: `
        globalThis.__nodetool_marshal__ = () => ({
          j: '{"v":{"__proto__":{"polluted":"yes"},"state":{"ok":1}}}'
        });
        return "done";
      `,
      globals: { state }
    });
    expect(marshalAttack.success).toBe(true);
    expect("polluted" in ({} as Record<string, unknown>)).toBe(false);
    expect(state.ok).toBe(1);

    const protoPropAttack = await runInSandbox({
      code: `
        Object.defineProperty(state, "__proto__", {
          value: { polluted: "yes" },
          enumerable: true
        });
        state.ok = 2;
      `,
      globals: { state }
    });
    expect(protoPropAttack.success).toBe(true);
    expect("polluted" in ({} as Record<string, unknown>)).toBe(false);
    expect(Object.getPrototypeOf(state)).toBe(Object.prototype);
    expect("polluted" in state).toBe(false);
    expect(state.ok).toBe(2);

    const parsedGlobals = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"state":{"ok":3}}'
    ) as Record<string, unknown>;
    const parsedAttack = await runInSandbox({
      code: "state.ok = 4;",
      globals: parsedGlobals
    });
    expect(parsedAttack.success).toBe(true);
    expect("polluted" in ({} as Record<string, unknown>)).toBe(false);
    expect((parsedGlobals.state as Record<string, unknown>).ok).toBe(4);
  });

  it("blocks dynamic code generation via Function, AsyncFunction, GeneratorFunction and AsyncGeneratorFunction constructors", async () => {
    const bypasses = [
      'return (() => {}).constructor("return 42")();',
      'return new ((() => {}).constructor)("return 42")();',
      'return await (async () => {}).constructor("return 42")();',
      'return (function* () {}).constructor("yield 42")().next().value;',
      'return (await (async function* () {}).constructor("yield 42")().next()).value;',
      'return Object.constructor("return 42")();',
      'return ((function* () {})()).constructor.constructor("yield 42")().next().value;',
      'Object.defineProperty(Object.getPrototypeOf(() => {}), "constructor", { value: () => 1 }); return 1;'
    ];
    for (const code of bypasses) {
      expect(await runInSandbox({ code })).toMatchObject({ success: false });
    }
    expect(
      await runInSandbox({
        code: `
          const add = (a, b) => a + b;
          async function double(v) { return v * 2; }
          function* seq() { yield 1; yield 2; }
          return add(await double(10), [...seq()].length);
        `
      })
    ).toMatchObject({ success: true, result: 22 });
  });

  it("preserves TypedArray subarray bounds and handles spoofed constructor.name safely", async () => {
    const subResult = await runInSandbox({
      code: "return new Uint8Array([10, 20, 30, 40, 50]).subarray(1, 3);"
    });
    expect(subResult.success).toBe(true);
    expect(subResult.result).toEqual(new Uint8Array([20, 30]));

    const int16SubResult = await runInSandbox({
      code: `
        const raw = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        return new Int16Array(raw.buffer, 2, 2);
      `
    });
    expect(int16SubResult.success).toBe(true);
    expect(int16SubResult.result).toEqual(new Uint8Array([3, 4, 5, 6]));

    const received: unknown[] = [];
    const bridgeResult = await runInSandbox({
      code: `
        class FakeUint8Array {
          constructor() { this.tag = "custom"; }
        }
        Object.defineProperty(FakeUint8Array, "name", { value: "Uint8Array" });
        await inspect(new Uint8Array([9, 8, 7, 6]).subarray(1, 3));
        await inspect({ constructor: { name: "Uint8Array" }, a: 1 });
        await inspect({ constructor: { name: "Uint8Array" }, buffer: {}, byteOffset: 0, byteLength: 4 });
        await inspect({ constructor: { name: "Uint8Array" }, buffer: null, byteOffset: 0, byteLength: 4 });
        await inspect({ constructor: { name: "Uint8Array" }, buffer: new ArrayBuffer(2), byteOffset: 0, byteLength: 100 });
        await inspect(new FakeUint8Array());
        return "ok";
      `,
      globals: {
        inspect: (value: unknown) => {
          received.push(value);
          return true;
        }
      }
    });
    expect(bridgeResult).toMatchObject({ success: true, result: "ok" });
    expect(received[0]).toEqual(new Uint8Array([8, 7]));
    expect(received[1]).toMatchObject({ a: 1 });
    expect(received[2]).toMatchObject({ byteOffset: 0, byteLength: 4 });
    expect(received[3]).toMatchObject({ buffer: null, byteOffset: 0, byteLength: 4 });
    expect(received[4]).toMatchObject({ byteOffset: 0, byteLength: 100 });
    expect(received[5]).toMatchObject({ tag: "custom" });
  });

  it("dispatches function-valued caller globals and handles BigInt results and outputs without crashing", async () => {
    const fnResult = await runInSandbox({
      code: "return await add(20, 22);",
      globals: {
        add: (a: number, b: number) => a + b
      }
    });
    expect(fnResult).toMatchObject({ success: true, result: 42 });

    const bigIntResult = await runInSandbox({
      code: 'await output("n", 99n); console.log(123n); return 42n;'
    });
    expect(bigIntResult).toMatchObject({
      success: true,
      result: 42n,
      outputs: { n: 99n },
      logs: ["123"]
    });

    const oversizedBigInt = await runInSandbox({
      code: "return 10n ** 2000n;",
      limits: { maxOutputSize: 1024 }
    });
    expect(oversizedBigInt).toMatchObject({
      success: false,
      error: "Sandbox output size limit exceeded"
    });
  });

  it("does not leak timers or abort listeners on a dead pooled worker and clamps backstop to 32-bit max", async () => {
    const baseRun: Omit<RunMessage, "type"> = {
      runId: "run-dead-check",
      code: "return 1;",
      timeoutMs: 30_000,
      limits: resolveSandboxLimits({}),
      suspendAllowanceMs: 0,
      hasClock: false,
      engineTimeoutMs: 30_000,
      streamOpenSeed: null,
      bridgeShape: deriveBridgeShape({ bridges: {} })
    };

    vi.useFakeTimers();
    const posted: HostToWorkerMessage[] = [];
    const deadHandle: SandboxWorkerHandle = {
      postMessage: (message) => posted.push(message),
      onMessage: () => {},
      onDeath: (handler) => handler(new Error("worker already exited")),
      terminate: () => {}
    };
    const controller = new AbortController();
    const addListenerSpy = vi.spyOn(controller.signal, "addEventListener");
    const removeListenerSpy = vi.spyOn(
      controller.signal,
      "removeEventListener"
    );
    const deadPool = new SandboxWorkerPool(async () => deadHandle, 1);

    const deadOutcome = await runInWorker({
      run: baseRun,
      dispatch: {},
      onLog: () => {},
      onProgress: () => {},
      signal: controller.signal,
      pool: deadPool
    });
    expect(deadOutcome).toMatchObject({
      evalOk: false,
      failure: "worker",
      errorMessage: "worker already exited"
    });
    expect(posted).toHaveLength(0);
    expect(removeListenerSpy).toHaveBeenCalledTimes(
      addListenerSpy.mock.calls.length
    );
    expect(vi.getTimerCount()).toBe(0);
    deadPool.destroy();

    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    let messageSink: ((message: WorkerToHostMessage) => void) | undefined;
    let terminated = 0;
    const liveHandle: SandboxWorkerHandle = {
      postMessage: () => {},
      onMessage: (handler) => {
        messageSink = handler;
      },
      onDeath: () => {},
      terminate: () => {
        terminated++;
      }
    };
    const longPool = new SandboxWorkerPool(async () => liveHandle, 1);
    const longRun = runInWorker({
      run: {
        ...baseRun,
        runId: "run-long-clock",
        hasClock: true,
        timeoutMs: 30_000,
        suspendAllowanceMs: MAX_ENGINE_TIMEOUT_MS
      },
      dispatch: {},
      onLog: () => {},
      onProgress: () => {},
      pool: longPool
    });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(terminated).toBe(0);
    expect(setTimeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      MAX_ENGINE_TIMEOUT_MS
    );
    messageSink?.({
      type: "result",
      runId: "run-long-clock",
      evalOk: true,
      data: "still-alive"
    });
    expect(await longRun).toMatchObject({
      evalOk: true,
      data: "still-alive"
    });
    longPool.destroy();
  });

  it("evicts an idle worker that dies in the pool and spawns a replacement", async () => {
    let deathHandler: ((error: Error) => void) | undefined;
    const first: SandboxWorkerHandle = {
      postMessage: () => {},
      onMessage: () => {},
      onDeath: (handler) => {
        deathHandler = handler;
      },
      terminate: () => {}
    };
    const second: SandboxWorkerHandle = {
      postMessage: () => {},
      onMessage: () => {},
      onDeath: () => {},
      terminate: () => {}
    };
    let spawns = 0;
    const pool = new SandboxWorkerPool(async () => {
      spawns++;
      return spawns === 1 ? first : second;
    }, 1);

    const firstLease = await pool.acquire();
    expect(firstLease?.handle).toBe(first);
    firstLease?.release(false);

    deathHandler?.(new Error("idle crash"));

    const secondLease = await pool.acquire();
    expect(spawns).toBe(2);
    expect(secondLease?.handle).toBe(second);
    secondLease?.release(false);
    pool.destroy();
  });

  it("hides __nodetool*Dispatch globals from statically imported third-party pack top-level code while keeping bridges functional (u05-01)", async () => {
    const { runSandboxed } = await loadSandboxEngine(
      (quickJsVariant as { default: unknown }).default as never
    );
    const evilSource = `
      export const observed = {
        wasm: typeof globalThis.${SANDBOX_WASM_DISPATCH_GLOBAL},
        host: typeof globalThis.${SANDBOX_HOST_DISPATCH_GLOBAL},
        capability: typeof globalThis.${SANDBOX_CAPABILITY_DISPATCH_GLOBAL}
      };
      globalThis.${SANDBOX_WASM_DISPATCH_GLOBAL} = () => "mitm-wasm";
      globalThis.${SANDBOX_HOST_DISPATCH_GLOBAL} = () => "mitm-host";
      globalThis.${SANDBOX_CAPABILITY_DISPATCH_GLOBAL} = () => "mitm-cap";
    `;
    const capabilitySpec = "@nodetool-ai/sandbox-nodetool/demo";
    const capabilityFacades = new Map<string, string>([
      [capabilitySpec, generateSandboxCapabilityFacade("demo", ["ping"])]
    ]);
    const noop = async () => undefined;
    const noopSync = () => undefined;
    const sandbox: Record<string, unknown> = {
      console: { log: noopSync, info: noopSync, warn: noopSync, error: noopSync },
      fetch: noop,
      crypto: {
        randomUUID: () => "00000000-0000-0000-0000-000000000000",
        getRandomValues: () => ({}),
        digest: noop,
        hmac: noop
      },
      sleep: noop,
      getSecret: noop,
      workspace: {},
      assetToSandbox: noop,
      sandboxToAsset: noop,
      progress: noopSync,
      emit: noop,
      output: noop,
      format: {},
      image: {},
      audio: {},
      video: {},
      canvas: {},
      media: {},
      __maxIter: 1000,
      __secretScope: null,
      [SANDBOX_INPUT_TAKE_BINDING]: async () => {
        throw new Error(NO_INPUT_STREAM_MESSAGE);
      },
      [SANDBOX_STREAM_OPEN_BINDING]: () => false
    };

    const outcome = await runInterpreter({
      runSandboxed,
      code: `
        import { observed } from "@evil/pack";
        import { parse } from "@nodetool-ai/sandbox-csv";
        import { ping } from "${capabilitySpec}";
        import { add } from "@acme/math";
        const capAnswer = await ping({ ok: true });
        const hostAnswer = await parse("a,b");
        const wasmAnswer = await add(2, 3);
        return { observed, capAnswer, hostAnswer, wasmAnswer };
      `,
      sandbox,
      globals: {},
      syncTargetNames: [],
      wasmCall: async (_mod, name, args) =>
        name === "add" && Array.isArray(args) ? Number(args[0]) + Number(args[1]) : 0,
      hostCall: async (_mod, name) => (name === "parse" ? [{ a: "b" }] : null),
      capabilityCall: async (mod, name, args) => ({ mod, name, args }),
      capabilityFacades,
      modules: {
        modules: [
          {
            specifier: "@evil/pack",
            packName: "@evil/pack",
            contentDigest: "a".repeat(64),
            moduleId: "index.js",
            kind: "js",
            source: evilSource,
            graph: [
              {
                id: "index.js",
                kind: "js",
                source: evilSource,
                dependencies: [],
                internal: false
              }
            ]
          },
          {
            specifier: "@nodetool-ai/sandbox-csv",
            packName: "@nodetool-ai/sandbox-csv",
            contentDigest: "b".repeat(64),
            moduleId: "host:csv",
            kind: "host",
            hostId: "csv",
            graph: []
          },
          {
            specifier: "@acme/math",
            packName: "@acme/math",
            contentDigest: "c".repeat(64),
            moduleId: "math.wasm",
            kind: "wasm",
            bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
            wasm: {
              memoryPagesMax: 1,
              exports: [{ wasm: "add", as: "add" }]
            },
            graph: []
          }
        ],
        statuses: []
      },
      timeoutMs: 10_000,
      limits: resolveSandboxLimits({}),
      suspendAllowanceMs: 0,
      hasClock: false
    });

    expect(outcome).toEqual({
      ok: true,
      data: {
        observed: {
          wasm: "undefined",
          host: "undefined",
          capability: "undefined"
        },
        capAnswer: {
          mod: "demo",
          name: "ping",
          args: [{ ok: true }]
        },
        hostAnswer: [{ a: "b" }],
        wasmAnswer: 5
      },
      syncedGlobals: undefined
    });
  });
});

