/**
 * Unit tests for the byte-based token estimator.
 */
import { describe, it, expect } from "vitest";
import type { Message } from "../src/providers/types.js";
import {
  countTokens,
  estimateMessageTokens,
  estimatePromptTokens,
  MESSAGE_OVERHEAD_TOKENS,
  truncateToTokens,
  withEstimateMargin
} from "../src/token-counter.js";

describe("countTokens", () => {
  it("returns 0 for empty or nullish input", () => {
    expect(countTokens("")).toBe(0);
    expect(countTokens(null)).toBe(0);
    expect(countTokens(undefined)).toBe(0);
  });

  it("counts ASCII at 4 bytes per token, rounded up", () => {
    expect(countTokens("abcd")).toBe(1);
    expect(countTokens("abcde")).toBe(2);
    expect(countTokens("x".repeat(400))).toBe(100);
  });

  it("counts CJK by UTF-8 bytes (3 per character)", () => {
    expect(countTokens("界".repeat(4))).toBe(3);
    expect(countTokens("界".repeat(26_000))).toBe(19_500);
  });

  it("counts emoji as 4 bytes, not as two surrogates", () => {
    expect(countTokens("😀")).toBe(1);
    expect(countTokens("😀".repeat(10))).toBe(10);
  });

  it("is linear on a long boundary-free run", () => {
    const start = performance.now();
    expect(countTokens("x".repeat(1_000_000))).toBe(250_000);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("truncateToTokens", () => {
  it("returns the text when it fits and '' for a non-positive budget", () => {
    expect(truncateToTokens("hello", 100)).toBe("hello");
    expect(truncateToTokens("hello", 0)).toBe("");
    expect(truncateToTokens("hello", -5)).toBe("");
  });

  it("cuts to the byte budget without splitting a surrogate pair", () => {
    expect(truncateToTokens("x".repeat(100), 3)).toBe("x".repeat(12));
    const cut = truncateToTokens("a😀😀", 1);
    expect(cut).toBe("a");
    expect(countTokens(truncateToTokens("界".repeat(100), 5))).toBeLessThanOrEqual(5);
  });
});

describe("estimateMessageTokens", () => {
  it("charges a fixed figure per image, not its base64 length", () => {
    const message = {
      role: "user",
      content: [
        { type: "image_url", image: { uri: `data:image/png;base64,${"A".repeat(200_000)}` } }
      ]
    } as unknown as Message;
    expect(estimateMessageTokens(message)).toBe(MESSAGE_OVERHEAD_TOKENS + 1_600);
  });

  it("counts a tool call as its name plus its serialized arguments", () => {
    const args = { query: "compaction" };
    const message = {
      role: "assistant",
      content: null,
      toolCalls: [{ id: "1", name: "search", args }]
    } as unknown as Message;
    expect(estimateMessageTokens(message)).toBe(
      MESSAGE_OVERHEAD_TOKENS + countTokens("search") + countTokens(JSON.stringify(args))
    );
  });

  it("adds the per-message overhead once per message", () => {
    const messages = [
      { role: "user", content: "abcd" },
      { role: "assistant", content: "abcd" }
    ] as Message[];
    expect(estimatePromptTokens(messages)).toBe(2 * (MESSAGE_OVERHEAD_TOKENS + 1));
  });
});

describe("withEstimateMargin", () => {
  it("adds 10 percent, rounded up", () => {
    expect(withEstimateMargin(1000)).toBe(1100);
    expect(withEstimateMargin(1)).toBe(2);
  });
});
