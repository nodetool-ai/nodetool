/**
 * Play tokens for a game's published web build.
 *
 * A token names one user, one game and one finished build, and expires. It is
 * the only credential the player page carries: the mobile WebView loads
 * `/api/game-play/<token>/index.html`, and every file the player then fetches
 * is relative to that path. No bearer token, refresh token or cookie reaches
 * the page, so game code cannot act as the user on any other route.
 *
 * Tokens are stateless, signed with a key derived from the server's master
 * key (or, in single-user daemon mode, a dedicated signing secret persisted in
 * `nodetool-daemon`'s secret store so signing works without `keytar` or
 * exposing the daemon's own master key). Revocation is expiry plus the
 * ownership check every file request repeats.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { callDaemon, isDaemonDb } from "@nodetool-ai/models";
import { getMasterKey } from "@nodetool-ai/security";

/** How long a minted play URL keeps working. The player fetches its files at startup. */
export const GAME_PLAY_TOKEN_TTL_MS = 15 * 60 * 1000;

/** Internal daemon secret name holding the persistent HMAC key for game play tokens. */
export const GAME_PLAY_SIGNING_SECRET_NAME = "__nodetool_game_play_signing_key";

const PURPOSE = "nodetool.game-play-token.v1";
const GAME_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** `game-builds/<game id>/<revision>-web-<runtime fingerprint>`, as `buildOwnedNativeGame` names a web build. */
const WEB_BUILD_PATH = /^game-builds\/([A-Za-z0-9_-]{1,64})\/[A-Za-z0-9_]{1,64}-web-[a-f0-9]{64}$/;

const payloadSchema = z.strictObject({
  v: z.literal(1),
  u: z.string().min(1).max(256),
  g: z.string().regex(GAME_ID),
  b: z.string().regex(WEB_BUILD_PATH),
  e: z.number().int().positive()
});

export interface GamePlayGrant {
  readonly userId: string;
  readonly gameId: string;
  readonly buildPath: string;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}

export interface DaemonSigningKeyClient {
  call?(
    method: string,
    params?: Record<string, unknown>
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
}

let cachedDaemonSigningKey: string | null = null;
let pendingDaemonSigningKeyInit: Promise<string> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDaemonNotFoundError(error: unknown): boolean {
  return isRecord(error) && error.code === "not_found";
}

async function callDaemonSecrets(
  client: DaemonSigningKeyClient | undefined,
  method: string,
  params: Record<string, unknown>
): Promise<{ result: unknown; payload?: Uint8Array }> {
  if (client && typeof client.call === "function") {
    return client.call(method, params);
  }
  return callDaemon(method, params);
}

async function readDaemonSigningSecret(
  client: DaemonSigningKeyClient | undefined
): Promise<string | null> {
  try {
    const reply = await callDaemonSecrets(client, "secrets.get", {
      name: GAME_PLAY_SIGNING_SECRET_NAME
    });
    const body = isRecord(reply.result) ? reply.result : {};
    return typeof body.value === "string" && body.value.length > 0 ? body.value : null;
  } catch (error) {
    if (isDaemonNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/** Set or clear the in-memory daemon signing key (used by startup, teardown, and tests). */
export function setGamePlaySigningKey(key: string | null): void {
  cachedDaemonSigningKey = key && key.length > 0 ? key : null;
  pendingDaemonSigningKeyInit = null;
}

/**
 * Load or atomically generate-and-persist the dedicated game-play token signing
 * secret in `nodetool-daemon`'s secret store (`secrets.get` / `secrets.set` with
 * `ifAbsent: true`). Never touches `keytar` or exposes the daemon's master key.
 */
export async function initGamePlaySigningKeyForDaemon(
  client?: DaemonSigningKeyClient
): Promise<string> {
  if (cachedDaemonSigningKey !== null) {
    return cachedDaemonSigningKey;
  }
  if (pendingDaemonSigningKeyInit !== null) {
    return pendingDaemonSigningKeyInit;
  }
  const initPromise = (async () => {
    const existing = await readDaemonSigningSecret(client);
    if (existing !== null) {
      cachedDaemonSigningKey = existing;
      return existing;
    }
    const candidate = randomBytes(32).toString("base64url");
    const reply = await callDaemonSecrets(client, "secrets.set", {
      name: GAME_PLAY_SIGNING_SECRET_NAME,
      value: candidate,
      ifAbsent: true
    });
    const created =
      isRecord(reply.result) && typeof reply.result.created === "boolean"
        ? reply.result.created
        : true;
    if (!created) {
      const winner = await readDaemonSigningSecret(client);
      if (winner !== null) {
        cachedDaemonSigningKey = winner;
        return winner;
      }
    }
    cachedDaemonSigningKey = candidate;
    return candidate;
  })().finally(() => {
    if (pendingDaemonSigningKeyInit === initPromise) {
      pendingDaemonSigningKeyInit = null;
    }
  });
  pendingDaemonSigningKeyInit = initPromise;
  return initPromise;
}

/**
 * Resolve the signing key for async route/tRPC handlers:
 * - In daemon mode, lazily loads/persists the dedicated daemon signing secret.
 * - Outside daemon mode, returns `undefined` so callers use `getMasterKey()`.
 */
export async function ensureGamePlaySigningKey(): Promise<string | undefined> {
  if (cachedDaemonSigningKey !== null) {
    return cachedDaemonSigningKey;
  }
  if (isDaemonDb()) {
    return initGamePlaySigningKeyForDaemon();
  }
  return undefined;
}

function resolveSigningSecret(explicitMasterKey?: string): string {
  return explicitMasterKey ?? cachedDaemonSigningKey ?? getMasterKey();
}

function signingKey(masterKey: string): Buffer {
  return createHmac("sha256", masterKey).update(PURPOSE).digest();
}

function sign(body: string, masterKey: string): string {
  return createHmac("sha256", signingKey(masterKey)).update(body).digest("base64url");
}

/** Mints a token for a web build of `gameId`. Refuses a build path that belongs to another game. */
export function createGamePlayToken(
  grant: Omit<GamePlayGrant, "expiresAt">,
  options: { now?: number; ttlMs?: number; masterKey?: string } = {}
): { token: string; expiresAt: number } {
  const match = WEB_BUILD_PATH.exec(grant.buildPath);
  if (!match || match[1] !== grant.gameId) {
    throw new Error("A play token needs a web build of the same game");
  }
  const expiresAt = (options.now ?? Date.now()) + (options.ttlMs ?? GAME_PLAY_TOKEN_TTL_MS);
  const payload = payloadSchema.parse({ v: 1, u: grant.userId, g: grant.gameId, b: grant.buildPath, e: Math.floor(expiresAt / 1000) });
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return { token: `${body}.${sign(body, resolveSigningSecret(options.masterKey))}`, expiresAt: payload.e * 1000 };
}

/** The grant a token carries, or null when it is malformed, forged, for another build, or expired. */
export function verifyGamePlayToken(
  token: string,
  options: { now?: number; masterKey?: string } = {}
): GamePlayGrant | null {
  if (token.length > 2048) { return null; }
  const parts = token.split(".");
  if (parts.length !== 2) { return null; }
  const [body, signature] = parts as [string, string];
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(signature)) { return null; }
  const expected = Buffer.from(sign(body, resolveSigningSecret(options.masterKey)));
  const presented = Buffer.from(signature);
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) { return null; }
  let value: unknown;
  try { value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
  const parsed = payloadSchema.safeParse(value);
  if (!parsed.success) { return null; }
  const payload = parsed.data;
  if (WEB_BUILD_PATH.exec(payload.b)?.[1] !== payload.g) { return null; }
  const expiresAt = payload.e * 1000;
  if ((options.now ?? Date.now()) >= expiresAt) { return null; }
  return { userId: payload.u, gameId: payload.g, buildPath: payload.b, expiresAt };
}
