import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ModelObserver,
  initTestDb,
  listErrorTraces,
  listUnsyncedErrorTraces,
  recordErrorTrace
} from "@nodetool-ai/models";
import {
  captureError,
  startErrorTraceMaintenance,
  syncErrorTraces
} from "../src/index.js";

function trackedResponse(status: number, onCancel: () => void | Promise<void>): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{}"));
    },
    cancel() {
      return onCancel();
    }
  });
  return new Response(stream, { status });
}

beforeEach(() => {
  initTestDb();
});

afterEach(() => {
  vi.unstubAllGlobals();
  ModelObserver.clear();
});

describe("captureError version detection", () => {
  it("records __NODETOOL_VERSION__ when defined", async () => {
    vi.stubGlobal("__NODETOOL_VERSION__", "9.8.7");

    captureError(new Error("bundled failure"), {
      source: "server",
      userId: "user-version-1"
    });

    await vi.waitFor(async () => {
      const traces = await listErrorTraces("user-version-1");
      expect(traces).toHaveLength(1);
      expect(traces[0].app_version).toBe("9.8.7");
    });
  });

  it("falls back to package.json version when __NODETOOL_VERSION__ is empty or absent", async () => {
    vi.stubGlobal("__NODETOOL_VERSION__", "");

    captureError(new Error("empty global version"), {
      source: "server",
      userId: "user-version-2"
    });

    await vi.waitFor(async () => {
      const traces = await listErrorTraces("user-version-2");
      expect(traces).toHaveLength(1);
      expect(traces[0].app_version).toBeTruthy();
      expect(traces[0].app_version).not.toBe("unknown");
    });
  });
});

describe("syncErrorTraces", () => {
  it("replaces empty stored messages with a non-empty fallback on the wire", async () => {
    const stored = await recordErrorTrace({
      userId: "user-empty-msg",
      source: "server",
      message: "x".repeat(4001)
    });
    expect(stored).not.toBeNull();
    expect(stored!.message).toBe("");

    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const result = await syncErrorTraces(
      { url: "https://api.example.com", token: "tok" },
      fetchImpl as unknown as typeof fetch
    );

    expect(result).toEqual({ pushed: 1 });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as {
      traces: Array<{ message: string }>;
    };
    expect(body.traces[0].message).toBe("(no message)");
    expect(await listUnsyncedErrorTraces()).toEqual([]);
  });

  it("cancels response.body on successful responses", async () => {
    await recordErrorTrace({
      userId: "user-cancel-ok",
      source: "server",
      message: "ok cancel"
    });
    const onCancel = vi.fn();
    const fetchImpl = vi.fn(async () => trackedResponse(200, onCancel));

    const result = await syncErrorTraces(
      { url: "https://api.example.com", token: "tok" },
      fetchImpl as unknown as typeof fetch
    );

    expect(result).toEqual({ pushed: 1 });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("cancels response.body on non-ok responses", async () => {
    await recordErrorTrace({
      userId: "user-cancel-err",
      source: "server",
      message: "err cancel"
    });
    const onCancel = vi.fn();
    const fetchImpl = vi.fn(async () => trackedResponse(500, onCancel));

    const result = await syncErrorTraces(
      { url: "https://api.example.com", token: "tok" },
      fetchImpl as unknown as typeof fetch
    );

    expect(result.pushed).toBe(0);
    expect(result.error).toContain("500");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(await listUnsyncedErrorTraces()).toHaveLength(1);
  });

  it("ignores response.body.cancel rejections", async () => {
    await recordErrorTrace({
      userId: "user-cancel-reject",
      source: "server",
      message: "reject cancel"
    });
    const onCancel = vi.fn(async () => {
      throw new Error("stream already closed");
    });
    const fetchImpl = vi.fn(async () => trackedResponse(200, onCancel));

    const result = await syncErrorTraces(
      { url: "https://api.example.com", token: "tok" },
      fetchImpl as unknown as typeof fetch
    );

    expect(result).toEqual({ pushed: 1 });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("startErrorTraceMaintenance retentionDays", () => {
  it("uses default retention when NODETOOL_ERROR_TRACE_RETENTION_DAYS is empty or whitespace", async () => {
    const recentCreatedAt = new Date(Date.now() - 60_000).toISOString();
    const expiredCreatedAt = new Date(
      Date.now() - 31 * 24 * 60 * 60 * 1000
    ).toISOString();

    await recordErrorTrace({
      userId: "user-retention",
      source: "server",
      message: "recent trace",
      createdAt: recentCreatedAt
    });
    await recordErrorTrace({
      userId: "user-retention",
      source: "server",
      message: "expired trace",
      createdAt: expiredCreatedAt
    });

    const stopEmpty = startErrorTraceMaintenance({
      NODETOOL_ERROR_TRACE_RETENTION_DAYS: ""
    });
    stopEmpty();

    await vi.waitFor(async () => {
      const remaining = await listErrorTraces("user-retention");
      expect(remaining.map((trace) => trace.message)).toEqual(["recent trace"]);
    });

    const stopWhitespace = startErrorTraceMaintenance({
      NODETOOL_ERROR_TRACE_RETENTION_DAYS: "   "
    });
    stopWhitespace();

    await new Promise((resolve) => setTimeout(resolve, 25));
    const afterWhitespace = await listErrorTraces("user-retention");
    expect(afterWhitespace.map((trace) => trace.message)).toEqual([
      "recent trace"
    ]);
  });

  it("still honors explicit NODETOOL_ERROR_TRACE_RETENTION_DAYS=0", async () => {
    await recordErrorTrace({
      userId: "user-retention-zero",
      source: "server",
      message: "older than now",
      createdAt: new Date(Date.now() - 60_000).toISOString()
    });

    const stop = startErrorTraceMaintenance({
      NODETOOL_ERROR_TRACE_RETENTION_DAYS: "0"
    });
    stop();

    await vi.waitFor(async () => {
      const remaining = await listErrorTraces("user-retention-zero");
      expect(remaining).toEqual([]);
    });
  });
});
