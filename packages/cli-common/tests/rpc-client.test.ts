import { afterEach, describe, expect, it, vi } from "vitest";
import { createRpcClient } from "../src/rpc-client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createRpcClient", () => {
  it.each([
    ["http://localhost:7777", "http://localhost:7777/trpc/health.ping?batch=1"],
    ["http://localhost:7777/", "http://localhost:7777/trpc/health.ping?batch=1"],
    ["http://localhost:7777///", "http://localhost:7777/trpc/health.ping?batch=1"],
    ["https://api.example.com/v1/", "https://api.example.com/v1/trpc/health.ping?batch=1"]
  ])("normalizes %s to %s without double slashes", async (apiUrl, expectedUrl) => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([{ result: { data: { ok: true } } }]), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createRpcClient(apiUrl);
    const result = await client.query("health.ping");

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(expectedUrl);
  });
});
