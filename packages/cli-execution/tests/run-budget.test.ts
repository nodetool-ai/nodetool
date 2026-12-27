/**
 * Regression tests for CLI run-budget setting parsing (src/run-budget.ts).
 *
 * Invalid or whitespace-only values for `NODETOOL_AGENT_TURN_COST_CAP_USD`
 * must fall back to the documented $5 default rather than failing open to
 * unlimited spend, while explicit non-positive finite numbers (`0`, `-1`)
 * continue to lift the cap.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Setting } from "@nodetool-ai/models";
import { budgetStopReason, createCliRunBudget } from "../src/run-budget.js";

const BUDGET_ENV_KEYS = [
  "NODETOOL_AGENT_TURN_COST_CAP_USD",
  "NODETOOL_AGENT_TURN_DEADLINE_MS",
  "NODETOOL_AGENT_MAX_CONCURRENCY",
  "NODETOOL_AGENT_MAX_TURNS",
  "NODETOOL_AGENT_UNPRICED_TOKEN_CEILING"
] as const;

/** A reservation on a priced model whose worst-case cost exceeds the $5 default. */
const EXPENSIVE_TURN = {
  provider: "openai",
  model: "gpt-4o",
  inputTokens: 5_000_000
} as const;

describe("createCliRunBudget cost cap parsing", () => {
  const savedEnv = new Map<string, string | undefined>();
  let findSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const key of BUDGET_ENV_KEYS) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    findSpy = vi.spyOn(Setting, "find").mockResolvedValue(null);
  });

  afterEach(() => {
    findSpy.mockRestore();
    for (const key of BUDGET_ENV_KEYS) {
      const value = savedEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("applies the $5 default when NODETOOL_AGENT_TURN_COST_CAP_USD is unset", async () => {
    const budget = await createCliRunBudget();
    expect(budget.turns.reserve(EXPENSIVE_TURN)).toBeNull();
    expect(budgetStopReason(budget)).toContain("turn budget of $5 reached");
  });

  it.each(["   ", "\t\n", "abc", "$5", "NaN", "Infinity", "-Infinity"])(
    "falls back to the 5 USD default instead of unlimited spend for invalid env value %j",
    async (raw) => {
      process.env.NODETOOL_AGENT_TURN_COST_CAP_USD = raw;
      const budget = await createCliRunBudget();
      expect(budget.turns.reserve(EXPENSIVE_TURN)).toBeNull();
      expect(budgetStopReason(budget)).toContain("turn budget of $5 reached");
    }
  );

  it.each(["   ", "not-a-number", "$10"])(
    "falls back to the 5 USD default for invalid stored Setting value %j",
    async (raw) => {
      findSpy.mockImplementation(async (_userId: string, key: string) =>
        key === "NODETOOL_AGENT_TURN_COST_CAP_USD"
          ? ({ value: raw } as never)
          : null
      );
      const budget = await createCliRunBudget();
      expect(budget.turns.reserve(EXPENSIVE_TURN)).toBeNull();
      expect(budgetStopReason(budget)).toContain("turn budget of $5 reached");
    }
  );

  it("falls through a whitespace-only stored setting to a valid env var", async () => {
    findSpy.mockImplementation(async (_userId: string, key: string) =>
      key === "NODETOOL_AGENT_TURN_COST_CAP_USD"
        ? ({ value: "   " } as never)
        : null
    );
    process.env.NODETOOL_AGENT_TURN_COST_CAP_USD = "2.5";
    const budget = await createCliRunBudget();
    expect(budget.turns.reserve(EXPENSIVE_TURN)).toBeNull();
    expect(budgetStopReason(budget)).toContain("turn budget of $2.5 reached");
  });

  it.each(["0", " 0 ", "-1"])(
    "lifts the cap when NODETOOL_AGENT_TURN_COST_CAP_USD is non-positive finite %j",
    async (raw) => {
      process.env.NODETOOL_AGENT_TURN_COST_CAP_USD = raw;
      const budget = await createCliRunBudget();
      expect(budget.turns.reserve(EXPENSIVE_TURN)).not.toBeNull();
      expect(budgetStopReason(budget)).toBeNull();
    }
  );

  it("honors a positive numeric setting and CLI --cost-cap override", async () => {
    process.env.NODETOOL_AGENT_TURN_COST_CAP_USD = "3";
    const fromEnv = await createCliRunBudget();
    expect(fromEnv.turns.reserve(EXPENSIVE_TURN)).toBeNull();
    expect(budgetStopReason(fromEnv)).toContain("turn budget of $3 reached");

    const lifted = await createCliRunBudget({ costCap: 0 });
    expect(lifted.turns.reserve(EXPENSIVE_TURN)).not.toBeNull();
  });
});
