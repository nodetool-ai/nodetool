import { describe, it, expect, vi, beforeEach } from "vitest";

const runInSandbox = vi.fn(async () => ({
  success: true as const,
  result: { ok: true }
}));

vi.mock("@nodetool-ai/agents/js-sandbox", () => ({
  runInSandbox,
  prepareNodetoolModules: () => ({
    ok: true as const,
    imports: "",
    facades: new Map<string, string>(),
    needsToolbelt: false,
    analysis: {
      usesNodetool: false,
      usesWholeNodetool: false,
      nodetoolMembers: [],
      usesTools: false,
      toolsMembers: [],
      usesToolNames: false,
      errors: []
    }
  }),
  mergeCapabilityFacades: (base: unknown) => base
}));

// Import the source module so vitest processes it and the mock above applies.
const { CodeNode, MAX_SAFE_TIMEOUT_MS } = await import("../src/nodes/code-node");

interface CapturedSandboxCall {
  limits?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  globals?: Record<string, unknown>;
}

/** The options object handed to the sandbox by the last call. */
function lastCall(): CapturedSandboxCall {
  const call = runInSandbox.mock.calls.at(-1) as unknown as [
    CapturedSandboxCall
  ];
  return call[0];
}

/** The `limits` object handed to the sandbox by the last call. */
function lastLimits(): Record<string, unknown> {
  return lastCall().limits ?? {};
}

describe("CodeNode — sandbox limits", () => {
  beforeEach(() => {
    runInSandbox.mockClear();
  });

  it("converts max_response_mb to bytes", async () => {
    await new CodeNode({ code: "return {}", max_response_mb: 5 }).process();
    expect(lastLimits().maxResponseBodyBytes).toBe(5 * 1024 * 1024);
  });

  it("defaults max_response_mb to one megabyte", async () => {
    await new CodeNode({ code: "return {}" }).process();
    expect(lastLimits().maxResponseBodyBytes).toBe(1024 * 1024);
  });

  it("does not clamp above the sandbox ceiling — the sandbox does that", async () => {
    await new CodeNode({ code: "return {}", max_response_mb: 500 }).process();
    expect(lastLimits().maxResponseBodyBytes).toBe(500 * 1024 * 1024);
  });

  it("does not send a userAgent", async () => {
    await new CodeNode({ code: "return {}" }).process();
    expect(lastLimits().userAgent).toBeUndefined();
  });

  it("passes limits on the streaming path too", async () => {
    runInSandbox.mockResolvedValueOnce({
      success: true as const,
      result: [{ a: 1 }]
    } as never);
    const node = new CodeNode({ code: "yield({ a: 1 });", max_response_mb: 3 });
    for await (const _ of node.genProcess()) {
      // drain
    }
    expect(lastLimits().maxResponseBodyBytes).toBe(3 * 1024 * 1024);
  });

  it("maps timeout: 0 (no limit) to MAX_SAFE_TIMEOUT_MS instead of undefined", async () => {
    await new CodeNode({ code: "return {}", timeout: 0 }).process();
    expect(lastCall().timeoutMs).toBe(MAX_SAFE_TIMEOUT_MS);
  });

  it("clamps huge timeout values to MAX_SAFE_TIMEOUT_MS to avoid 32-bit timer overflow", async () => {
    await new CodeNode({ code: "return {}", timeout: 1_000_000_000 }).process();
    expect(lastCall().timeoutMs).toBe(MAX_SAFE_TIMEOUT_MS);
  });

  it("forwards context.signal to runInSandbox across process() and genProcess()", async () => {
    const controller = new AbortController();
    const ctx = { signal: controller.signal } as never;

    await new CodeNode({ code: 'await output("ok", true);' }).process(ctx);
    expect(lastCall().signal).toBe(controller.signal);

    await new CodeNode({ code: "return { ok: true };" }).process(ctx);
    expect(lastCall().signal).toBe(controller.signal);

    runInSandbox.mockResolvedValueOnce({
      success: true as const,
      result: [{ a: 1 }]
    } as never);
    for await (const _ of new CodeNode({ code: "yield({ a: 1 });" }).genProcess(ctx)) {
      // drain
    }
    expect(lastCall().signal).toBe(controller.signal);
  });

  it("encodes media ref Uint8Array bytes to base64 even when Buffer is unavailable", async () => {
    const raw = new Uint8Array([0, 137, 80, 78, 71, 0]);
    const slice = raw.subarray(1, 5);
    const large = new Uint8Array(40_000);
    for (let i = 0; i < large.length; i++) large[i] = i & 0xff;
    const expectedLarge = Buffer.from(large).toString("base64");

    vi.stubGlobal("Buffer", undefined);
    try {
      await new CodeNode({
        code: "return {}",
        img: { type: "image", data: slice },
        big: { type: "document", data: large }
      }).process();
    } finally {
      vi.unstubAllGlobals();
    }

    const inputs = lastCall().globals?.inputs as Record<
      string,
      { type: string; data: string }
    >;
    expect(inputs.img).toEqual({ type: "image", data: "iVBORw==" });
    expect(inputs.big).toEqual({ type: "document", data: expectedLarge });
  });
});
