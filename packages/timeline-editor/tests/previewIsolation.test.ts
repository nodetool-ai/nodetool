import { describe, expect, it, vi } from "vitest";
import { watchVideoProxy } from "../src/components/preview/videoProxyWatch.js";

describe("preview ownership", () => {
  it("can close one preview without cancelling a different host's poll for the same asset ID", async () => {
    vi.useFakeTimers();
    const a = new AbortController();
    const b = new AbortController();
    const fetchAsset = vi.fn(async () => ({ proxy_status: "ready" }));
    const first = vi.fn();
    const second = vi.fn();
    try {
      watchVideoProxy("shared", { fetchAsset, onReady: first, signal: a.signal });
      watchVideoProxy("shared", { fetchAsset, onReady: second, signal: b.signal });
      watchVideoProxy("shared", { fetchAsset, onReady: second, signal: b.signal });
      a.abort();
      await vi.runAllTimersAsync();
      expect(second).toHaveBeenCalledWith("shared");
      expect(first).not.toHaveBeenCalled();
      expect(fetchAsset).toHaveBeenCalledTimes(1);
    } finally {
      b.abort();
      vi.useRealTimers();
    }
  });
});
