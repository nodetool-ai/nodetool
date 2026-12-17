import { describe, expect, it, vi } from "vitest";
import { clearProviderCache } from "@nodetool-ai/runtime";
import {
  EMPTY_CATALOG_TTL_MS,
  MODEL_CATALOG_TTL_MS,
  cachedModelListing
} from "../src/capabilities/model-catalog-cache.js";

const provider = () => ({ provider: "test" });

describe("cachedModelListing", () => {
  it("fetches once per provider and kind within the TTL", async () => {
    const p = provider();
    let now = 0;
    const fetch = vi.fn(async () => [{ id: "a" }]);
    await cachedModelListing(p, "image", fetch, { now: () => now });
    now = MODEL_CATALOG_TTL_MS - 1;
    expect(await cachedModelListing(p, "image", fetch, { now: () => now })).toEqual([{ id: "a" }]);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = MODEL_CATALOG_TTL_MS + 1;
    await cachedModelListing(p, "image", fetch, { now: () => now });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps kinds and provider instances apart", async () => {
    const fetch = vi.fn(async () => [{ id: "a" }]);
    const p = provider();
    await cachedModelListing(p, "image", fetch);
    await cachedModelListing(p, "video", fetch);
    await cachedModelListing(provider(), "image", fetch);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("shares one fetch between callers that miss together", async () => {
    const fetch = vi.fn(async () => [{ id: "a" }]);
    const p = provider();
    await Promise.all([
      cachedModelListing(p, "image", fetch),
      cachedModelListing(p, "image", fetch)
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps an empty listing only briefly", async () => {
    const p = provider();
    let now = 0;
    const fetch = vi.fn(async () => [] as Array<{ id: string }>);
    await cachedModelListing(p, "image", fetch, { now: () => now });
    now = EMPTY_CATALOG_TTL_MS + 1;
    await cachedModelListing(p, "image", fetch, { now: () => now });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("caches neither a failure nor a timeout", async () => {
    const p = provider();
    await expect(
      cachedModelListing(p, "image", async () => {
        throw new Error("down");
      })
    ).rejects.toThrow("down");
    await expect(
      cachedModelListing(p, "image", () => new Promise<never>(() => undefined), {
        timeoutMs: 10
      })
    ).rejects.toThrow("did not answer within 10 ms");
    const fetch = vi.fn(async () => [{ id: "a" }]);
    expect(await cachedModelListing(p, "image", fetch)).toEqual([{ id: "a" }]);
  });

  it("drops entries when a credential write bumps the provider cache version", async () => {
    const p = provider();
    const fetch = vi.fn(async () => [{ id: "a" }]);
    await cachedModelListing(p, "image", fetch);
    clearProviderCache();
    await cachedModelListing(p, "image", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
