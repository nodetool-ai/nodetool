/**
 * Guest session tokens: HMAC-signed bearer tokens for a person who joined a
 * shared document through a guest link, with a name and no account.
 *
 * The token carries the guest's own user id, never the owner's. What the
 * guest may open is decided by the grants stored for that id at every
 * request, so removing the guest from a document ends their access while the
 * token is still valid. `TokenType.GUEST` is distinct from `USER`, because a
 * host must confine a guest to the documents shared with them.
 *
 * The signature is the whole state: there is no token table. Rotating the
 * signing key ends every guest session.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { AuthProvider, AuthResult, TokenType } from "../auth-provider.js";
import {
  isFiniteNumber,
  isJsonObject,
  isNonEmptyString
} from "../json-wire.js";

/** What marks a token as this provider's. */
export const GUEST_SESSION_TOKEN_PREFIX = "ntg_";

/** Payload version, so a future field is a version bump rather than a guess. */
const PAYLOAD_VERSION = 1;

interface GuestSessionTokenPayload {
  v: number;
  /** The guest's user id. */
  u: string;
  /** Expiry as whole seconds since the epoch. */
  e: number;
}

export interface MintedGuestSessionToken {
  token: string;
  /** Expiry as an ISO-8601 string. */
  expiresAt: string;
}

/**
 * The signing key, or a function returning it. The accessor may be async: a
 * server backed by the local daemon reads its signing secret from there.
 */
export type GuestSessionSigningKey =
  | Buffer
  | string
  | (() => Buffer | string | Promise<Buffer | string>);

function isKeyAccessor(
  key: GuestSessionSigningKey
): key is () => Buffer | string | Promise<Buffer | string> {
  return typeof key === "function";
}

export interface GuestSessionTokenProviderOptions {
  /** Injected clock, so expiry is testable without a wait. */
  now?: () => number;
}

function sign(key: Buffer | string, material: string): string {
  return createHmac("sha256", key).update(material).digest("base64url");
}

/** Whether a token claims to be a guest session token at all. */
export function isGuestSessionToken(token: string): boolean {
  return token.startsWith(GUEST_SESSION_TOKEN_PREFIX);
}

/**
 * Mint a session token for one guest.
 *
 * @param key - HMAC signing key. The same key must reach the provider.
 * @param userId - The guest's user id.
 * @param ttlSeconds - Lifetime from now. A zero or negative value mints an
 *   already-expired token, which is how the expiry path is tested.
 */
export function mintGuestSessionToken(
  key: Buffer | string,
  userId: string,
  ttlSeconds: number,
  now: () => number = Date.now
): MintedGuestSessionToken {
  if (!isNonEmptyString(userId)) {
    throw new Error("A guest session token needs a user id");
  }
  const payload: GuestSessionTokenPayload = {
    v: PAYLOAD_VERSION,
    u: userId,
    e: Math.floor(now() / 1000 + ttlSeconds)
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf-8").toString(
    "base64url"
  );
  const material = `${GUEST_SESSION_TOKEN_PREFIX}${encoded}`;
  return {
    token: `${material}.${sign(key, material)}`,
    expiresAt: new Date(payload.e * 1000).toISOString()
  };
}

/** Read a payload back, or null when it is not the shape one was written in. */
function decodePayload(encoded: string): GuestSessionTokenPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8"));
  } catch {
    // Not base64url-encoded JSON, so not a payload this minted.
    return null;
  }
  if (!isJsonObject(parsed)) return null;
  const { v, u, e } = parsed;
  if (v !== PAYLOAD_VERSION) return null;
  if (!isNonEmptyString(u)) return null;
  if (!isFiniteNumber(e)) return null;
  return { v, u, e };
}

export class GuestSessionTokenProvider extends AuthProvider {
  private readonly key: GuestSessionSigningKey;
  private readonly now: () => number;

  constructor(
    key: GuestSessionSigningKey,
    options: GuestSessionTokenProviderOptions = {}
  ) {
    super();
    this.key = key;
    this.now = options.now ?? Date.now;
  }

  /**
   * Verify a guest session token. Every failure (wrong prefix, malformed,
   * tampered, expired) is a not-ok result rather than a throw.
   */
  async verifyToken(token: string): Promise<AuthResult> {
    if (!isNonEmptyString(token) || !isGuestSessionToken(token)) {
      return { ok: false, error: "Not a guest session token" };
    }
    const separator = token.lastIndexOf(".");
    if (separator < 0) {
      return { ok: false, error: "Malformed guest session token" };
    }
    const material = token.slice(0, separator);
    const presented = Buffer.from(token.slice(separator + 1), "utf-8");
    let expected: Buffer;
    try {
      const key = isKeyAccessor(this.key) ? await this.key() : this.key;
      expected = Buffer.from(sign(key, material), "utf-8");
    } catch {
      return { ok: false, error: "Guest session signing key unavailable" };
    }
    if (
      presented.length !== expected.length ||
      !timingSafeEqual(presented, expected)
    ) {
      return { ok: false, error: "Invalid guest session token signature" };
    }
    const payload = decodePayload(
      material.slice(GUEST_SESSION_TOKEN_PREFIX.length)
    );
    if (!payload) {
      return { ok: false, error: "Malformed guest session token" };
    }
    if (payload.e * 1000 <= this.now()) {
      return { ok: false, error: "Guest session expired" };
    }
    return { ok: true, userId: payload.u, tokenType: TokenType.GUEST };
  }
}
