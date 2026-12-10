import { describe, expect, it } from "vitest";
import { imageNumberOptions } from "../src/commands/generate.js";

describe("nodetool generate image number flags", () => {
  it("reads each flag as a number", () => {
    expect(imageNumberOptions({ numImages: "2", width: "1024", height: "768", seed: "-1", steps: "30", guidance: "7.5", strength: "0.4" }))
      .toEqual({ numImages: 2, width: 1024, height: 768, seed: -1, steps: 30, guidance: 7.5, strength: 0.4 });
    expect(imageNumberOptions({})).toEqual({ numImages: 1 });
  });

  it.each([
    [{ width: "1024px" }, "--width must be an integer"],
    [{ height: "abc" }, "--height must be an integer"],
    [{ seed: "1.5" }, "--seed must be an integer"],
    [{ numImages: "0" }, "--num-images must be an integer >= 1"],
    [{ numImages: "two" }, "--num-images must be an integer"],
    [{ guidance: "7,5" }, "--guidance must be a number"],
    [{ strength: "40" }, "--strength must be a number <= 1"]
  ])("refuses %o instead of sending a different request", (opts, message) => {
    expect(() => imageNumberOptions(opts)).toThrow(message);
  });
});
