import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { initTestDb, grantCredits, Prediction, reservedSpendUsd } from "@nodetool-ai/models";
import {
  admitSpend,
  releaseSpend,
  admitAndReserveSpend
} from "../src/credit-gate.js";

const USER = "u1";

describe("credit gate", () => {
  let savedSignup: string | undefined;
  let savedModels: string | undefined;

  beforeEach(() => {
    // The balance arithmetic below is stated in the free plan's grant, so the
    // welcome grant is off and the whitelist unset unless a test sets them.
    savedSignup = process.env.NODETOOL_SIGNUP_CREDITS;
    savedModels = process.env.NODETOOL_CREDIT_MODELS;
    process.env.NODETOOL_SIGNUP_CREDITS = "0";
    delete process.env.NODETOOL_CREDIT_MODELS;
    initTestDb();
  });

  afterEach(() => {
    if (savedSignup === undefined) delete process.env.NODETOOL_SIGNUP_CREDITS;
    else process.env.NODETOOL_SIGNUP_CREDITS = savedSignup;
    if (savedModels === undefined) delete process.env.NODETOOL_CREDIT_MODELS;
    else process.env.NODETOOL_CREDIT_MODELS = savedModels;
  });

  it("admits a funded user", async () => {
    // First check accrues the free plan's monthly grant.
    const funded = await admitSpend(USER, 0.05);
    expect(funded.allowed).toBe(true);
  });

  it("refuses a drained balance", async () => {
    await grantCredits(USER, 10, "adjustment", "test");
    await Prediction.create<Prediction>({
      user_id: USER,
      node_id: "n",
      node_type: "test",
      provider: "nodetool",
      model: "nodetool/flux-schnell",
      cost: 1_000
    });
    const drained = await admitSpend(USER, 0);
    expect(drained.allowed).toBe(false);
    if (!drained.allowed) {
      expect(drained.reason).toContain("credits");
    }
  });

  it("refuses an estimate beyond the balance", async () => {
    const decision = await admitSpend(USER, 100); // $100 ≫ free grant
    expect(decision.allowed).toBe(false);
  });

  it("in-flight reservations count against the balance until released", async () => {
    // Free grant = 300 credits = $3. Two concurrent $2 runs must not both
    // pass: the first reserves, the second sees the reservation and refuses.
    const first = await admitAndReserveSpend(USER, 2, [], "job-1");
    expect(first.allowed).toBe(true);

    const second = await admitSpend(USER, 2);
    expect(second.allowed).toBe(false);

    await releaseSpend(USER, "job-1");
    expect(await reservedSpendUsd(USER)).toBe(0);
    const afterRelease = await admitSpend(USER, 2);
    expect(afterRelease.allowed).toBe(true);
  });

  it("releasing an unknown reservation is a no-op", async () => {
    await releaseSpend(USER, "never-reserved");
    expect(await reservedSpendUsd(USER)).toBe(0);
  });

  it("refuses a model outside the operator's whitelist", async () => {
    process.env.NODETOOL_CREDIT_MODELS = "nodetool/flux-schnell";

    const allowed = await admitSpend(USER, 0.01, ["nodetool/flux-schnell"]);
    expect(allowed.allowed).toBe(true);

    const refused = await admitSpend(USER, 0.01, ["nodetool/seedream"]);
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) {
      expect(refused.refusal).toBe("model_not_allowed");
      expect(refused.reason).toContain("nodetool/seedream");
    }
  });

  it("names the balance, not the model, when no whitelist is configured", async () => {
    const decision = await admitSpend(USER, 100, ["nodetool/seedream"]);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.refusal).toBe("insufficient_credits");
    }
  });

  it("ignores non-finite reservations so NaN cannot poison subsequent spend checks", async () => {
    await admitAndReserveSpend(USER, Number.NaN, [], "bad-nan");
    expect(await reservedSpendUsd(USER)).toBe(0);

    const overBudget = await admitSpend(USER, 100);
    expect(overBudget.allowed).toBe(false);
    await releaseSpend(USER, "bad-nan");
  });

  it("refuses an infinite estimate instead of failing open", async () => {
    // A funded user and no whitelist: only the estimate can refuse this call.
    const funded = await admitSpend(USER, 0.05);
    expect(funded.allowed).toBe(true);
    const decision = await admitSpend(USER, Number.POSITIVE_INFINITY);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.refusal).toBe("insufficient_credits");
    }
  });

  it("refuses an infinite estimate on a model that is not whitelisted", async () => {
    process.env.NODETOOL_CREDIT_MODELS = "nodetool/allowed";
    const decision = await admitSpend(USER, Number.POSITIVE_INFINITY, [
      "nodetool/other"
    ]);
    expect(decision.allowed).toBe(false);
  });

  it("sanitizes a NaN estimate in admitSpend so existing reservations still enforce the balance", async () => {
    await admitAndReserveSpend(USER, 2, [], "real-job");
    await grantCredits(USER, -200, "adjustment");
    try {
      const decision = await admitSpend(USER, Number.NaN);
      expect(decision.allowed).toBe(false);
    } finally {
      await releaseSpend(USER, "real-job");
    }
  });
});
