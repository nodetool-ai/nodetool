import { describe, expect, it } from "vitest";
import {
  classifyProviderFailure,
  isAccountProviderFailure,
  type ProviderFailureKind,
  type ProviderFailureSignals
} from "../src/provider-failure.js";

const cases: Array<[string, ProviderFailureSignals, ProviderFailureKind]> = [
  [
    "OpenAI empty account (429 with insufficient_quota)",
    {
      status: 429,
      code: "insufficient_quota",
      message: "You exceeded your current quota"
    },
    "payment"
  ],
  [
    "OpenAI burst limit",
    {
      status: 429,
      message: "Rate limit reached for gpt-4o on requests per min (RPM)"
    },
    "rate_limit"
  ],
  [
    "Anthropic empty account (400)",
    {
      status: 400,
      message: "Your credit balance is too low to access the Anthropic API."
    },
    "payment"
  ],
  ["payment status", { status: 402 }, "payment"],
  [
    "payment code without status",
    { code: "billing_hard_limit_reached" },
    "payment"
  ],
  [
    "Gemini free tier with no quota",
    { status: 429, message: "Quota exceeded, limit: 0, model: gemini-2.5-pro" },
    "quota"
  ],
  [
    "RESOURCE_EXHAUSTED without a status",
    { message: "RESOURCE_EXHAUSTED: slow down" },
    "quota"
  ],
  [
    "Gemini 400 bad key",
    { status: 400, message: "API key not valid. Please pass a valid API key." },
    "auth"
  ],
  ["401", { status: 401 }, "auth"],
  [
    "403 beats payment words",
    { status: 403, message: "payment required" },
    "auth"
  ],
  ["404", { status: 404 }, "not_found"],
  [
    "model named in a 400",
    { status: 400, message: "The model `gpt-9` does not exist" },
    "not_found"
  ],
  ["408", { status: 408 }, "timeout"],
  ["504", { status: 504 }, "timeout"],
  ["500", { status: 500 }, "server"],
  ["502", { status: 502 }, "server"],
  [
    "payment words beat a 5xx",
    { status: 500, message: "out of credits" },
    "payment"
  ],
  ["other 4xx", { status: 422, message: "bad body" }, "client"],
  [
    "4xx wins over network words",
    { status: 400, message: "fetch failed" },
    "client"
  ],
  ["network text", { message: "fetch failed" }, "network"],
  ["ECONNRESET text", { message: "read ECONNRESET" }, "network"],
  ["timeout text", { message: "Request timed out." }, "timeout"],
  [
    "rate limit text without a status",
    { message: "too many requests" },
    "rate_limit"
  ],
  ["empty signals", {}, "unknown"],
  ["null signals", { status: null, message: null, code: null }, "unknown"],
  ["status 200", { status: 200 }, "unknown"],
  ["status 0", { status: 0 }, "unknown"],
  ["NaN status", { status: NaN, message: "boom" }, "unknown"]
];

describe("classifyProviderFailure", () => {
  it.each(cases)("%s", (_name, signals, expected) => {
    expect(classifyProviderFailure(signals)).toBe(expected);
  });

  it("splits 429 into quota and rate_limit by the words", () => {
    expect(classifyProviderFailure({ status: 429 })).toBe("rate_limit");
    expect(classifyProviderFailure({ status: 429, message: "free tier" })).toBe(
      "quota"
    );
  });
});

describe("isAccountProviderFailure", () => {
  const kinds: ProviderFailureKind[] = [
    "auth",
    "payment",
    "quota",
    "rate_limit",
    "not_found",
    "timeout",
    "server",
    "network",
    "client",
    "unknown"
  ];
  it("is true for exactly the account classes", () => {
    expect(kinds.filter(isAccountProviderFailure)).toEqual([
      "auth",
      "payment",
      "quota",
      "not_found"
    ]);
  });
  it("rejects strings that are not a class", () => {
    expect(isAccountProviderFailure("")).toBe(false);
    expect(isAccountProviderFailure("AUTH")).toBe(false);
  });
});
