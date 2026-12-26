/**
 * The note a failed action gets when its code misread a tool result's shape,
 * such as `.map` on `{ assets, next }`.
 */
import { describe, expect, it } from "vitest";
import {
  describeResultShape,
  resultShapesNote
} from "../src/codeact/chat-codeact-core.js";

describe("describeResultShape", () => {
  it("names an object's fields and their types", () => {
    expect(describeResultShape({ assets: [1, 2, 3], next: null })).toBe(
      "object {assets: array(3), next: null}"
    );
  });

  it("names arrays and scalars by type", () => {
    expect(describeResultShape([1])).toBe("array(1)");
    expect(describeResultShape("text")).toBe("string");
  });

  it("caps the fields it lists", () => {
    const wide = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`k${i}`, i])
    );
    expect(describeResultShape(wide)).toMatch(/k7: number, …\}$/);
  });
});

describe("resultShapesNote", () => {
  const shapes = new Map([["list_assets", "object {assets: array(0), next: null}"]]);

  it("names each call's shape after a type error", () => {
    expect(resultShapesNote("TypeError: not a function", shapes)).toContain(
      "list_assets → object {assets: array(0), next: null}"
    );
  });

  it("stays out of unrelated errors", () => {
    expect(resultShapesNote("Error: rate limited", shapes)).toBeNull();
  });

  it("needs a completed call", () => {
    expect(resultShapesNote("TypeError: not a function", new Map())).toBeNull();
  });
});
