/**
 * `secrets list` (src/index.ts) prints every stored key, not the first page.
 */
import { describe, expect, it, vi } from "vitest";
import { listAllSecrets } from "../src/commands/secret-keys.js";

const stored = Array.from({ length: 105 }, (_, index) => ({
  key: `KEY_${String(104 - index).padStart(3, "0")}`
}));

/** The model's contract: up to `limit` rows, and a cursor when more remain. */
const listForUser = vi.fn(async (_userId: string, limit: number) => {
  const page = stored.slice(0, limit);
  return [page, stored.length > limit ? (page.at(-1)?.key ?? "") : ""] as const;
});

describe("secrets list", () => {
  it("lists every key in key order, past the first page of 100", async () => {
    const keys = (await listAllSecrets(listForUser, "1")).map((secret) => secret.key);
    expect(keys).toHaveLength(105);
    expect(keys[0]).toBe("KEY_000");
    expect(keys.at(-1)).toBe("KEY_104");
    expect(listForUser).toHaveBeenLastCalledWith("1", 1000);
  });
});
