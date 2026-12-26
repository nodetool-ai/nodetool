import { describe, expect, it } from "vitest";

import { TokenType } from "../src/auth-provider.js";
import {
  GuestSessionTokenProvider,
  isGuestSessionToken,
  mintGuestSessionToken
} from "../src/providers/guest-session-token-provider.js";

const KEY = "test-signing-key";
const GUEST = "0123456789abcdef0123456789abcdef";
const AT = Date.parse("2026-01-01T00:00:00.000Z");

const provider = (now = () => AT): GuestSessionTokenProvider =>
  new GuestSessionTokenProvider(KEY, { now });

describe("guest session tokens", () => {
  it("carries the guest's id and expiry", async () => {
    const { token, expiresAt } = mintGuestSessionToken(KEY, GUEST, 3600, () => AT);
    expect(isGuestSessionToken(token)).toBe(true);
    expect(expiresAt).toBe("2026-01-01T01:00:00.000Z");
    expect(await provider().verifyToken(token)).toEqual({
      ok: true,
      userId: GUEST,
      tokenType: TokenType.GUEST
    });
  });

  it("refuses to mint without a user id", () => {
    expect(() => mintGuestSessionToken(KEY, "", 60)).toThrow(/user id/);
  });

  it("accepts an async signing key", async () => {
    const { token } = mintGuestSessionToken(KEY, GUEST, 60, () => AT);
    const result = await new GuestSessionTokenProvider(async () => KEY, {
      now: () => AT
    }).verifyToken(token);
    expect(result.ok).toBe(true);
  });

  it("passes on a token that is not one of ours", async () => {
    for (const token of ["", "nda_something.sig", "sk-live-abc"]) {
      expect(await provider().verifyToken(token)).toEqual({
        ok: false,
        error: "Not a guest session token"
      });
    }
  });

  it("rejects another key, a spliced payload and a missing signature", async () => {
    const mine = mintGuestSessionToken(KEY, GUEST, 60, () => AT).token;
    const other = mintGuestSessionToken("another-key", "1", 60, () => AT).token;
    const spliced = `${other.slice(0, other.lastIndexOf("."))}${mine.slice(mine.lastIndexOf("."))}`;
    for (const token of [other, spliced]) {
      expect(await provider().verifyToken(token)).toEqual({
        ok: false,
        error: "Invalid guest session token signature"
      });
    }
    expect(
      await provider().verifyToken(mine.slice(0, mine.lastIndexOf(".")))
    ).toEqual({ ok: false, error: "Malformed guest session token" });
  });

  it("expires at the expiry second", async () => {
    const { token } = mintGuestSessionToken(KEY, GUEST, 60, () => AT);
    expect((await provider(() => AT + 59_999).verifyToken(token)).ok).toBe(true);
    expect(await provider(() => AT + 60_000).verifyToken(token)).toEqual({
      ok: false,
      error: "Guest session expired"
    });
  });

  it("returns not-ok without leaking when the signing key accessor throws or rejects", async () => {
    const { token } = mintGuestSessionToken(KEY, GUEST, 60, () => AT);

    const syncThrowing = new GuestSessionTokenProvider(
      () => {
        throw new Error("internal keychain secret failure");
      },
      { now: () => AT }
    );
    expect(await syncThrowing.verifyToken(token)).toEqual({
      ok: false,
      error: "Guest session signing key unavailable"
    });

    const asyncRejecting = new GuestSessionTokenProvider(
      async () => {
        throw new Error("daemon socket ECONNREFUSED");
      },
      { now: () => AT }
    );
    expect(await asyncRejecting.verifyToken(token)).toEqual({
      ok: false,
      error: "Guest session signing key unavailable"
    });

    const invalidKey = new GuestSessionTokenProvider(
      () => null as unknown as string,
      { now: () => AT }
    );
    expect(await invalidKey.verifyToken(token)).toEqual({
      ok: false,
      error: "Guest session signing key unavailable"
    });
  });
});
