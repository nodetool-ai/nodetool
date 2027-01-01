import { describe, expect, it } from "vitest";
import { createCallerFactory } from "../src/trpc/index.js";
import { generationsRouter } from "../src/trpc/routers/generations.js";
import type { TRPCContext } from "../src/trpc/context.js";

const createCaller = createCallerFactory(generationsRouter);

function makeCtx(userId: string | null): TRPCContext {
  return {
    userId,
    isAuthenticated: userId !== null
  } as unknown as TRPCContext;
}

describe("generations pricing tRPC procedures", () => {
  it("estimates cost for a known bundled model and applies count multiplier", async () => {
    const caller = createCaller(makeCtx("user-1"));
    const single = await caller.estimateCost({
      provider: "comfy_cloud",
      model: "byteplus/seedream-5-0-flash-260915"
    });
    expect(single.unitPriceUsd).toBe(0.035);
    expect(single.estimatedUsd).toBe(0.035);
    expect(single.currency).toBe("USD");
    expect(single.priceSource).toBe("bundle");
    expect(single.declinedReason).toBeNull();

    const batch = await caller.estimateCost({
      provider: "comfy_cloud",
      model: "byteplus/seedream-5-0-flash-260915",
      count: 4
    });
    expect(batch.unitPriceUsd).toBe(0.035);
    expect(batch.estimatedUsd).toBeCloseTo(0.14, 6);
  });

  it("returns null estimate for an unknown model without failing", async () => {
    const caller = createCaller(makeCtx("user-1"));
    const res = await caller.estimateCost({
      provider: "fake",
      model: "fake-image"
    });
    expect(res).toEqual({
      estimatedUsd: null,
      unitPriceUsd: null,
      billingUnit: null,
      currency: "USD",
      priceSource: null,
      breakdown: null,
      assumptions: [],
      warnings: [],
      declinedReason: null
    });
  });

  it("lists bundled model prices and supports provider filtering", async () => {
    const caller = createCaller(makeCtx("user-1"));
    const all = await caller.listModelPrices();
    expect(all.prices.length).toBeGreaterThan(0);

    const falOnly = await caller.listModelPrices({ providers: ["fal_ai"] });
    expect(falOnly.prices.length).toBeGreaterThan(0);
    expect(falOnly.prices.every((entry) => entry.provider === "fal_ai")).toBe(true);
  });

  it("requires authentication for estimateCost and listModelPrices", async () => {
    const unauth = createCaller(makeCtx(null));
    await expect(
      unauth.estimateCost({ provider: "fake", model: "fake-image" })
    ).rejects.toThrow();
    await expect(unauth.listModelPrices()).rejects.toThrow();
  });
});
