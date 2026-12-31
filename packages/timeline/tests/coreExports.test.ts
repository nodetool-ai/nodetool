import { expect, it } from "vitest";
import * as core from "@nodetool-ai/timeline-core";
import * as timeline from "../src/index.js";

it("keeps the existing Timeline API backed by the same portable implementation", () => {
  const exports = new Map<string, unknown>(Object.entries(timeline));
  const portable = Object.entries(core);
  expect(portable.length).toBeGreaterThan(0);
  for (const [name, value] of portable) {
    expect(exports.get(name), name).toBe(value);
  }
});
