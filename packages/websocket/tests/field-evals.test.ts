/**
 * The field-failure replay cases run through a real chat turn. Each case is a
 * failing action from real chat history; this suite holds today's verdicts as
 * a floor, so a change that makes an error less helpful fails here.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { initTestDb } from "@nodetool-ai/models";
import {
  FIELD_CASES,
  classifyActionError,
  runReplayCase
} from "../src/field-evals/index.js";
import type { ReplayVerdict } from "../src/field-evals/types.js";

const RANK: Record<ReplayVerdict, number> = { error: 0, fail: 1, guided: 2, pass: 3 };

/** The lowest verdict each replay case may reach. */
const FLOOR: Record<string, ReplayVerdict> = {
  "f1-load-skill-global": "guided",
  "f1-camelcase-export": "guided",
  "f1-models-pick-import": "guided",
  "f1-module-path-guess": "guided",
  "f1-ui-tool-without-surface": "guided",
  "f1-object-model-missing-tool": "pass",
  "f1-entities-namespace": "guided",
  "f2-create-storyboard-title": "pass",
  "f2-edit-storyboard-single-op": "pass",
  "f2-edit-storyboard-nested-shot": "pass",
  "f2-edit-storyboard-set-shots": "guided",
  "f2-positional-search-nodes": "pass",
  "f2-model-id-key": "pass",
  "f3-assets-list-map": "guided",
  "f3-storyboards-list-map": "guided",
  "f3-load-skill-slice": "guided",
  "f4-const-tools": "pass",
  "f6-render-stills-no-model": "guided",
  "f6-assemble-before-render": "guided",
  "f8-dynamic-import": "guided"
};

beforeAll(() => initTestDb());

describe("field cases", () => {
  it("have unique ids and a floor for every replay", () => {
    const ids = FIELD_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const replays = FIELD_CASES.filter((c) => c.replay !== undefined).map((c) => c.id);
    expect(replays.length).toBeGreaterThan(0);
    expect(Object.keys(FLOOR).sort()).toEqual([...replays].sort());
  });

  it("classifies errors by recurring failure", () => {
    expect(classifyActionError("SyntaxError: redefinition of 'tools'")).toBe("F4");
    expect(classifyActionError("create_storyboard: missing required argument name.")).toBe("F2");
    expect(classifyActionError("TypeError: not a function")).toBe("F3");
    expect(classifyActionError("ReferenceError: 'ui_x' is not defined")).toBe("F1");
  });
});

describe("replay verdicts", () => {
  for (const fieldCase of FIELD_CASES.filter((c) => c.replay !== undefined)) {
    it(`${fieldCase.id} reaches ${FLOOR[fieldCase.id] ?? "?"}`, async () => {
      const report = await runReplayCase(fieldCase);
      const floor = FLOOR[fieldCase.id] ?? "pass";
      expect(
        RANK[report.verdict],
        `${report.verdict}: ${report.error ?? ""}`
      ).toBeGreaterThanOrEqual(RANK[floor]);
    }, 120_000);
  }
});
