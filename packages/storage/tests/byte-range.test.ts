import { describe, expect, it, vi } from "vitest";
import { retrieveByteRange } from "../src/byte-range.js";

describe("retrieveByteRange", () => {
  it("uses the adapter's own ranged read when it has one", async () => {
    const retrieve = vi.fn();
    const retrieveRange = vi.fn(async () => new Uint8Array([5]));
    const bytes = await retrieveByteRange({ retrieve, retrieveRange }, "u", {
      start: 1,
      end: 1
    });
    expect(bytes).toEqual(new Uint8Array([5]));
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("cuts the range out of the whole object otherwise, clamping the end", async () => {
    const retrieve = vi.fn(async () => new Uint8Array([0, 1, 2, 3]));
    expect(await retrieveByteRange({ retrieve }, "u", { start: 1, end: 2 })).toEqual(
      new Uint8Array([1, 2])
    );
    expect(await retrieveByteRange({ retrieve }, "u", { start: 2, end: 99 })).toEqual(
      new Uint8Array([2, 3])
    );
  });

  it("is null for a missing object or a start past the end", async () => {
    expect(
      await retrieveByteRange({ retrieve: async () => null }, "u", { start: 0, end: 1 })
    ).toBeNull();
    expect(
      await retrieveByteRange(
        { retrieve: async () => new Uint8Array([1]) },
        "u",
        { start: 5, end: 9 }
      )
    ).toBeNull();
  });
});
