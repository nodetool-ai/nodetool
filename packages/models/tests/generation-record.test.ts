import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelObserver } from "../src/base-model.js";
import { initTestDb } from "../src/db.js";
import { toGenerationRecord } from "../src/generation-record.js";
import { Prediction } from "../src/prediction.js";

describe("toGenerationRecord", () => {
  beforeEach(() => initTestDb());
  afterEach(() => ModelObserver.clear());

  async function row(): Promise<Prediction> {
    return Prediction.create<Prediction>({
      user_id: "u1",
      provider: "fal",
      model: "flux",
      status: "completed",
      parameters: { prompt: "a cat" },
      preset_ids: ["p1"],
      created_at: new Date().toISOString()
    });
  }

  it("omits parameters unless asked", async () => {
    const record = toGenerationRecord(await row());
    expect("parameters" in record).toBe(false);
    expect(record.preset_ids).toEqual(["p1"]);
    expect(record.capability).toBeNull();
    expect(record.node_type).toBe("");
  });

  it("includes parameters on request", async () => {
    const record = toGenerationRecord(await row(), true);
    expect(record).toHaveProperty("parameters", { prompt: "a cat" });
  });
});
