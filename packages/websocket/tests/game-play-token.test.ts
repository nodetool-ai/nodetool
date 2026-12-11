/**
 * Play tokens are the only credential a mobile player page holds, so these
 * pin what a token can and cannot be turned into.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonError } from "@nodetool-ai/daemon-client";
import { closeDb, initDaemonDb, type DaemonCloseableSqlClient } from "@nodetool-ai/models";
import {
  createGamePlayToken,
  ensureGamePlaySigningKey,
  GAME_PLAY_SIGNING_SECRET_NAME,
  GAME_PLAY_TOKEN_TTL_MS,
  initGamePlaySigningKeyForDaemon,
  setGamePlaySigningKey,
  verifyGamePlayToken
} from "../src/lib/game-play-token.js";

const KEY = "test-master-key";
const GAME = "0123456789abcdef0123456789abcdef";
const BUILD = `game-builds/${GAME}/${"a".repeat(32)}-web-${"b".repeat(64)}`;
const NOW = 1_800_000_000_000;

describe("game play tokens", () => {
  it("round-trips the grant until it expires", () => {
    const { token, expiresAt } = createGamePlayToken({ userId: "user-1", gameId: GAME, buildPath: BUILD }, { now: NOW, masterKey: KEY });
    expect(expiresAt).toBe(NOW + GAME_PLAY_TOKEN_TTL_MS);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(verifyGamePlayToken(token, { now: NOW + 1000, masterKey: KEY })).toEqual({
      userId: "user-1", gameId: GAME, buildPath: BUILD, expiresAt
    });
    expect(verifyGamePlayToken(token, { now: expiresAt, masterKey: KEY })).toBeNull();
  });

  it("refuses a token signed with another key, or with a changed payload", () => {
    const { token } = createGamePlayToken({ userId: "user-1", gameId: GAME, buildPath: BUILD }, { now: NOW, masterKey: KEY });
    expect(verifyGamePlayToken(token, { now: NOW, masterKey: "other-key" })).toBeNull();
    const [, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, u: "user-2", g: GAME, b: BUILD, e: NOW / 1000 + 900 })).toString("base64url");
    expect(verifyGamePlayToken(`${forged}.${signature}`, { now: NOW, masterKey: KEY })).toBeNull();
    for (const malformed of ["", "abc", "a.b.c", `${token}x`, "a b.c", "x".repeat(3000)]) {
      expect(verifyGamePlayToken(malformed, { now: NOW, masterKey: KEY })).toBeNull();
    }
  });

  it("only names a web build of the same game", () => {
    const other = "fedcba9876543210fedcba9876543210";
    expect(() => createGamePlayToken({ userId: "u", gameId: other, buildPath: BUILD }, { masterKey: KEY })).toThrow(/same game/);
    for (const buildPath of [
      `game-builds/${GAME}/${"a".repeat(32)}-tauri-${"b".repeat(64)}`,
      `game-builds/${GAME}/../../secrets`,
      `${BUILD}/index.html`
    ]) {
      expect(() => createGamePlayToken({ userId: "u", gameId: GAME, buildPath }, { masterKey: KEY })).toThrow();
    }
  });

  describe("TSB8: daemon-compatible persistent signing key without SECRETS_MASTER_KEY or keytar", () => {
    afterEach(async () => {
      setGamePlaySigningKey(null);
      await closeDb();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    function makeDaemonSecretClient(initial: Record<string, string> = {}) {
      const store = new Map<string, string>(Object.entries(initial));
      const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
      const client: DaemonCloseableSqlClient = {
        sqlQuery: vi.fn(async () => ({ columns: [], rows: [] })),
        sqlExec: vi.fn(async () => ({ changes: 0, lastInsertRowid: 0 })),
        sqlTxBegin: vi.fn(async () => ({ txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 })),
        sqlTxSavepoint: vi.fn(async () => undefined),
        sqlTxCommit: vi.fn(async () => undefined),
        sqlTxRollback: vi.fn(async () => undefined),
        call: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
          calls.push({ method, params });
          if (method === "secrets.get") {
            const name = String(params.name ?? "");
            if (!store.has(name)) {
              throw new DaemonError("not_found", `secret ${name} not found`);
            }
            return { result: { value: store.get(name)! } };
          }
          if (method === "secrets.set") {
            const name = String(params.name ?? "");
            const value = String(params.value ?? "");
            if (params.ifAbsent === true) {
              if (store.has(name)) {
                return { result: { created: false } };
              }
              store.set(name, value);
              return { result: { created: true } };
            }
            store.set(name, value);
            return { result: {} };
          }
          throw new DaemonError("unsupported", `unexpected method ${method}`);
        })
      };
      return { client, store, calls };
    }

    it("generates, persists, and reloads a dedicated signing secret in daemon mode without SECRETS_MASTER_KEY", async () => {
      vi.stubEnv("SECRETS_MASTER_KEY", "");
      delete process.env["SECRETS_MASTER_KEY"];

      const fake = makeDaemonSecretClient();
      initDaemonDb(fake.client);

      const firstKey = await initGamePlaySigningKeyForDaemon(fake.client);
      expect(firstKey.length).toBeGreaterThanOrEqual(32);
      expect(fake.store.get(GAME_PLAY_SIGNING_SECRET_NAME)).toBe(firstKey);
      expect(fake.calls).toContainEqual({
        method: "secrets.set",
        params: { name: GAME_PLAY_SIGNING_SECRET_NAME, value: firstKey, ifAbsent: true }
      });

      const { token } = createGamePlayToken(
        { userId: "1", gameId: GAME, buildPath: BUILD },
        { now: NOW }
      );

      // Simulate server restart: clear in-memory cache, verify lazy reload via ensureGamePlaySigningKey verifies the previously minted token.
      setGamePlaySigningKey(null);
      const reloaded = await ensureGamePlaySigningKey();
      expect(reloaded).toBe(firstKey);
      expect(verifyGamePlayToken(token, { now: NOW + 1000 })).toEqual({
        userId: "1",
        gameId: GAME,
        buildPath: BUILD,
        expiresAt: NOW + GAME_PLAY_TOKEN_TTL_MS
      });
    });

    it("adopts the winning key when a concurrent startup already created the signing secret (ifAbsent -> created: false)", async () => {
      vi.stubEnv("SECRETS_MASTER_KEY", "");
      delete process.env["SECRETS_MASTER_KEY"];

      const fake = makeDaemonSecretClient();
      const origCall = fake.client.call!;
      fake.client.call = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
        const res = await origCall(method, params).catch((err: unknown) => {
          if (method === "secrets.get" && !fake.store.has(GAME_PLAY_SIGNING_SECRET_NAME)) {
            // Simulate concurrent process creating the key right after our initial miss.
            fake.store.set(GAME_PLAY_SIGNING_SECRET_NAME, "concurrently-created-signing-key-0123456789");
          }
          throw err;
        });
        return res;
      });
      initDaemonDb(fake.client);

      const resolved = await initGamePlaySigningKeyForDaemon(fake.client);
      expect(resolved).toBe("concurrently-created-signing-key-0123456789");
      expect(fake.store.get(GAME_PLAY_SIGNING_SECRET_NAME)).toBe("concurrently-created-signing-key-0123456789");
    });
  });
});
