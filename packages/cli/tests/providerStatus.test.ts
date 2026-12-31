import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  getProviderCredentialGroups,
  listRegisteredProviderIds
} from "@nodetool-ai/runtime";
import { encrypt } from "@nodetool-ai/security-core";
import { createProgram } from "../src/lean/program.js";
import {
  KEYED_PROVIDERS,
  providerCredentialGroups,
  providerStates
} from "../src/lean/providerStatus.js";

function normalizeGroups(
  groups: readonly (readonly string[])[]
): string[][] {
  return groups
    .map((group) =>
      group
        .filter((key) => /^[A-Z][A-Z0-9_]*$/.test(key))
        .sort()
    )
    .filter((group) => group.length > 0);
}

/** Credential groups the runtime needs before it builds each keyed provider. */
function runtimeCredentials(): Map<string, string[][]> {
  const credentials = new Map<string, string[][]>();
  for (const id of listRegisteredProviderIds()) {
    const groups = normalizeGroups(getProviderCredentialGroups(id));
    if (groups.length > 0) credentials.set(id, groups);
  }
  return credentials;
}

function createOAuthTestDb(
  dbPath: string,
  rows: ReadonlyArray<{
    id: string;
    userId: string;
    provider: string;
    accessToken: string;
    refreshToken?: string | null;
    expiresAt?: string | null;
  }>,
  masterKey: string
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE nodetool_oauth_credentials (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        account_id TEXT NOT NULL,
        encrypted_access_token TEXT NOT NULL,
        encrypted_refresh_token TEXT,
        token_type TEXT NOT NULL DEFAULT 'Bearer',
        received_at TEXT NOT NULL,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const now = new Date().toISOString();
    const insert = db.prepare(`
      INSERT INTO nodetool_oauth_credentials (
        id, user_id, provider, account_id,
        encrypted_access_token, encrypted_refresh_token,
        token_type, received_at, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'Bearer', ?, ?, ?, ?)
    `);
    for (const row of rows) {
      insert.run(
        row.id,
        row.userId,
        row.provider,
        `acct-${row.id}`,
        encrypt(masterKey, row.userId, row.accessToken),
        row.refreshToken ? encrypt(masterKey, row.userId, row.refreshToken) : null,
        now,
        row.expiresAt ?? null,
        now,
        now
      );
    }
  } finally {
    db.close();
  }
}

describe("lean provider credential table", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches the runtime registry credential groups", () => {
    const runtime = runtimeCredentials();
    expect(runtime.size).toBeGreaterThan(10);
    const lean = new Map(
      KEYED_PROVIDERS.map((provider) => [
        provider.id,
        normalizeGroups(providerCredentialGroups(provider))
      ])
    );
    expect(Object.fromEntries(lean)).toEqual(Object.fromEntries(runtime));
    expect(lean.get("krea")).toEqual([["KREA_API_KEY"]]);
    expect(lean.get("krea_account")).toEqual([["KREA_ACCESS_TOKEN"]]);
  });

  it("evaluates separate krea (API key) and krea_account (OAuth) independently", () => {
    const base = {
      env: {},
      storedKeys: new Set<string>(),
      installedPacks: new Set<string>()
    };

    const neither = providerStates(base);
    expect(neither.find((p) => p.id === "krea")).toMatchObject({
      id: "krea",
      requires: "KREA_API_KEY",
      usable: false,
      source: null
    });
    expect(neither.find((p) => p.id === "krea_account")).toMatchObject({
      id: "krea_account",
      requires: "KREA_ACCESS_TOKEN",
      usable: false,
      source: null
    });

    const oauthOnly = providerStates({
      ...base,
      oauthProviders: new Set(["krea"])
    });
    expect(oauthOnly.find((p) => p.id === "krea_account")).toMatchObject({
      id: "krea_account",
      usable: true,
      source: "oauth"
    });
    expect(oauthOnly.find((p) => p.id === "krea")).toMatchObject({
      id: "krea",
      usable: false,
      source: null
    });

    const storedKeyOnly = providerStates({
      ...base,
      storedKeys: new Set(["KREA_API_KEY"])
    });
    expect(storedKeyOnly.find((p) => p.id === "krea")).toMatchObject({
      id: "krea",
      usable: true,
      source: "stored"
    });
    expect(storedKeyOnly.find((p) => p.id === "krea_account")).toMatchObject({
      id: "krea_account",
      usable: false,
      source: null
    });

    const envKeyOnly = providerStates({
      ...base,
      env: { KREA_API_KEY: "krea-env-key" }
    });
    expect(envKeyOnly.find((p) => p.id === "krea")).toMatchObject({
      id: "krea",
      usable: true,
      source: "env"
    });

    const both = providerStates({
      ...base,
      env: { KREA_API_KEY: "krea-env-key" },
      storedKeys: new Set(["KREA_API_KEY"]),
      oauthProviders: new Set(["krea"])
    });
    expect(both.find((p) => p.id === "krea")).toMatchObject({
      id: "krea",
      usable: true,
      source: "stored"
    });
    expect(both.find((p) => p.id === "krea_account")).toMatchObject({
      id: "krea_account",
      usable: true,
      source: "oauth"
    });
  });

  it("marks Pika and Runway usable when owner-scoped OAuth credentials exist", () => {
    const withoutOAuth = providerStates({
      env: {},
      storedKeys: new Set(),
      installedPacks: new Set()
    });
    expect(withoutOAuth.find((p) => p.id === "pika")).toMatchObject({
      usable: false,
      source: null
    });
    expect(withoutOAuth.find((p) => p.id === "runway")).toMatchObject({
      usable: false,
      source: null
    });

    const withOAuth = providerStates({
      env: {},
      storedKeys: new Set(),
      oauthProviders: new Set(["pika", "runway"]),
      installedPacks: new Set()
    });
    expect(withOAuth.find((p) => p.id === "pika")).toMatchObject({
      usable: true,
      source: "oauth"
    });
    expect(withOAuth.find((p) => p.id === "runway")).toMatchObject({
      usable: true,
      source: "oauth"
    });
  });

  it("ignores ordinary stored secret rows named like OAuth access tokens (F39)", async () => {
    const states = providerStates({
      env: {},
      storedKeys: new Set([
        "PIKA_ACCESS_TOKEN",
        "RUNWAY_ACCESS_TOKEN",
        "KREA_ACCESS_TOKEN",
        "CODEX_ACCESS_TOKEN"
      ]),
      installedPacks: new Set()
    });
    for (const id of ["pika", "runway", "krea_account", "codex"] as const) {
      expect(states.find((p) => p.id === id)).toMatchObject({
        usable: false,
        source: null
      });
    }

    // End-to-end check against a SQLite DB with an ordinary `nodetool_secrets`
    // row for `PIKA_ACCESS_TOKEN` and NO `nodetool_oauth_credentials` row.
    const dir = mkdtempSync(join(tmpdir(), "nodetool-cli-stored-oauth-secret-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "nodetool.sqlite3");
    const masterKey = "0123456789abcdef0123456789abcdef";
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE nodetool_secrets (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          key TEXT NOT NULL,
          encrypted_value TEXT NOT NULL
        );
      `);
      db.prepare(
        "INSERT INTO nodetool_secrets (id, user_id, key, encrypted_value) VALUES (?, ?, ?, ?)"
      ).run("1", "owner-1", "PIKA_ACCESS_TOKEN", encrypt(masterKey, "owner-1", "fake-pika-secret"));
    } finally {
      db.close();
    }

    let out = "";
    const program = createProgram({
      env: {
        DB_PATH: dbPath,
        NODETOOL_USER_ID: "owner-1",
        SECRETS_MASTER_KEY: masterKey,
        NODETOOL_DAEMON: "0"
      },
      stdout: (chunk) => {
        out += chunk;
      }
    });
    await program.parseAsync(["node", "nodetool", "providers", "list"]);
    const usable = JSON.parse(out) as Array<{ id: string }>;
    expect(usable.some((entry) => entry.id === "pika")).toBe(false);
  });

  it("reads owner-scoped OAuth credentials in lean CLI providers list and info", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-cli-oauth-status-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "nodetool.sqlite3");
    const masterKey = "0123456789abcdef0123456789abcdef";
    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    const past = new Date(Date.now() - 60 * 60_000).toISOString();

    createOAuthTestDb(
      dbPath,
      [
        {
          id: "1",
          userId: "owner-1",
          provider: "pika",
          accessToken: "pika-tok",
          expiresAt: future
        },
        {
          id: "2",
          userId: "owner-1",
          provider: "runway",
          accessToken: "runway-expired-tok",
          refreshToken: "runway-refresh-tok",
          expiresAt: past
        },
        {
          id: "3",
          userId: "owner-1",
          provider: "krea",
          accessToken: "krea-tok",
          expiresAt: null
        },
        {
          id: "4",
          userId: "other-user",
          provider: "openai",
          accessToken: "other-user-codex",
          expiresAt: future
        },
        {
          id: "5",
          userId: "owner-2",
          provider: "pika",
          accessToken: "expired-no-refresh",
          refreshToken: null,
          expiresAt: past
        }
      ],
      masterKey
    );

    let listOut = "";
    const listProgram = createProgram({
      env: {
        DB_PATH: dbPath,
        NODETOOL_USER_ID: "owner-1",
        SECRETS_MASTER_KEY: masterKey,
        NODETOOL_DAEMON: "0"
      },
      stdout: (chunk) => {
        listOut += chunk;
      }
    });
    await listProgram.parseAsync(["node", "nodetool", "providers", "list"]);
    const usable = JSON.parse(listOut) as Array<{ id: string; usable: boolean; source: string | null }>;
    const byId = new Map(usable.map((entry) => [entry.id, entry]));

    expect(byId.get("pika")).toMatchObject({ usable: true, source: "oauth" });
    expect(byId.get("runway")).toMatchObject({ usable: true, source: "oauth" });
    expect(byId.get("krea_account")).toMatchObject({ usable: true, source: "oauth" });
    expect(byId.has("krea")).toBe(false);
    // Codex belongs to `other-user` only and must not leak to `owner-1`.
    expect(byId.has("codex")).toBe(false);

    // Expired credential without a refresh token for owner-2 must not report usable.
    let owner2Out = "";
    const owner2Program = createProgram({
      env: {
        DB_PATH: dbPath,
        NODETOOL_USER_ID: "owner-2",
        SECRETS_MASTER_KEY: masterKey,
        NODETOOL_DAEMON: "0"
      },
      stdout: (chunk) => {
        owner2Out += chunk;
      }
    });
    await owner2Program.parseAsync(["node", "nodetool", "providers", "list"]);
    const owner2Usable = JSON.parse(owner2Out) as Array<{ id: string }>;
    expect(owner2Usable.some((entry) => entry.id === "pika")).toBe(false);
    expect(owner2Usable.some((entry) => entry.id === "krea_account")).toBe(false);
  });

  it("blocks env KREA_ACCESS_TOKEN fallback for krea_account when stored Krea OAuth is expired without a refresh token (F47)", async () => {
    const states = providerStates({
      env: { KREA_API_KEY: "env-krea-key", KREA_ACCESS_TOKEN: "env-krea-oauth" },
      storedKeys: new Set(["KREA_API_KEY"]),
      oauthProviders: new Set(),
      expiredOAuthProviders: new Set(["krea"]),
      installedPacks: new Set()
    });
    expect(states.find((p) => p.id === "krea_account")).toMatchObject({
      id: "krea_account",
      usable: false,
      source: null
    });
    // Separate API-key provider `krea` remains independently usable.
    expect(states.find((p) => p.id === "krea")).toMatchObject({
      id: "krea",
      usable: true,
      source: "stored"
    });

    const dir = mkdtempSync(join(tmpdir(), "nodetool-cli-expired-krea-oauth-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "nodetool.sqlite3");
    const masterKey = "0123456789abcdef0123456789abcdef";
    const past = new Date(Date.now() - 60 * 60_000).toISOString();

    createOAuthTestDb(
      dbPath,
      [
        {
          id: "krea-expired",
          userId: "owner-1",
          provider: "krea",
          accessToken: "expired-krea-tok",
          refreshToken: null,
          expiresAt: past
        }
      ],
      masterKey
    );

    const cliEnv = {
      DB_PATH: dbPath,
      NODETOOL_USER_ID: "owner-1",
      SECRETS_MASTER_KEY: masterKey,
      NODETOOL_DAEMON: "0",
      KREA_ACCESS_TOKEN: "env-krea-oauth-token"
    };

    let listOut = "";
    const listProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        listOut += chunk;
      }
    });
    await listProgram.parseAsync(["node", "nodetool", "providers", "list"]);
    const usable = JSON.parse(listOut) as Array<{ id: string }>;
    expect(usable.some((entry) => entry.id === "krea_account")).toBe(false);

    let infoOut = "";
    const infoProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        infoOut += chunk;
      }
    });
    await infoProgram.parseAsync(["node", "nodetool", "info", "--json"]);
    const info = JSON.parse(infoOut) as {
      providers: Array<{ id: string; status: string }>;
    };
    expect(info.providers.find((entry) => entry.id === "krea_account")).toMatchObject({
      id: "krea_account",
      status: "not set"
    });
  });

  it("blocks env fallback for krea_account even when an expired refreshless Krea OAuth row was encrypted under a different master key (F47)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-cli-expired-krea-other-key-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "nodetool.sqlite3");
    const originalMasterKey = "0123456789abcdef0123456789abcdef";
    const differentMasterKey = "fedcba9876543210fedcba9876543210";
    const past = new Date(Date.now() - 60 * 60_000).toISOString();

    createOAuthTestDb(
      dbPath,
      [
        {
          id: "krea-expired-other-key",
          userId: "owner-1",
          provider: "krea",
          accessToken: "expired-krea-tok",
          refreshToken: null,
          expiresAt: past
        }
      ],
      originalMasterKey
    );

    const cliEnv = {
      DB_PATH: dbPath,
      NODETOOL_USER_ID: "owner-1",
      SECRETS_MASTER_KEY: differentMasterKey,
      NODETOOL_DAEMON: "0",
      KREA_ACCESS_TOKEN: "env-krea-oauth-token"
    };

    let listOut = "";
    const listProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        listOut += chunk;
      }
    });
    await listProgram.parseAsync(["node", "nodetool", "providers", "list"]);
    const usable = JSON.parse(listOut) as Array<{ id: string }>;
    expect(usable.some((entry) => entry.id === "krea_account")).toBe(false);

    let infoOut = "";
    const infoProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        infoOut += chunk;
      }
    });
    await infoProgram.parseAsync(["node", "nodetool", "info", "--json"]);
    const info = JSON.parse(infoOut) as {
      providers: Array<{ id: string; status: string }>;
    };
    expect(info.providers.find((entry) => entry.id === "krea_account")).toMatchObject({
      id: "krea_account",
      status: "not set"
    });
  });

  it("blocks env fallback for krea_account when an expired Krea OAuth row has an unreadable encrypted refresh token (F47)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-cli-expired-krea-unreadable-refresh-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "nodetool.sqlite3");
    const originalMasterKey = "0123456789abcdef0123456789abcdef";
    const differentMasterKey = "fedcba9876543210fedcba9876543210";
    const past = new Date(Date.now() - 60 * 60_000).toISOString();

    createOAuthTestDb(
      dbPath,
      [
        {
          id: "krea-expired-unreadable-refresh",
          userId: "owner-1",
          provider: "krea",
          accessToken: "expired-krea-tok",
          refreshToken: "unreadable-krea-refresh-tok",
          expiresAt: past
        }
      ],
      originalMasterKey
    );

    const cliEnv = {
      DB_PATH: dbPath,
      NODETOOL_USER_ID: "owner-1",
      SECRETS_MASTER_KEY: differentMasterKey,
      NODETOOL_DAEMON: "0",
      KREA_ACCESS_TOKEN: "env-krea-oauth-token"
    };

    let listOut = "";
    const listProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        listOut += chunk;
      }
    });
    await listProgram.parseAsync(["node", "nodetool", "providers", "list"]);
    const usable = JSON.parse(listOut) as Array<{ id: string }>;
    expect(usable.some((entry) => entry.id === "krea_account")).toBe(false);

    let infoOut = "";
    const infoProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        infoOut += chunk;
      }
    });
    await infoProgram.parseAsync(["node", "nodetool", "info", "--json"]);
    const info = JSON.parse(infoOut) as {
      providers: Array<{ id: string; status: string }>;
    };
    expect(info.providers.find((entry) => entry.id === "krea_account")).toMatchObject({
      id: "krea_account",
      status: "not set"
    });
  });

  it("blocks env KREA_ACCESS_TOKEN fallback when an UNEXPIRED Krea OAuth row fails decryption under masterKey (F82)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-cli-unexpired-krea-bad-key-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "nodetool.sqlite3");
    const originalMasterKey = "0123456789abcdef0123456789abcdef";
    const differentMasterKey = "fedcba9876543210fedcba9876543210";
    const future = new Date(Date.now() + 60 * 60_000).toISOString();

    createOAuthTestDb(
      dbPath,
      [
        {
          id: "krea-unexpired-bad-key",
          userId: "owner-1",
          provider: "krea",
          accessToken: "unexpired-krea-tok",
          refreshToken: "unexpired-refresh-tok",
          expiresAt: future
        }
      ],
      originalMasterKey
    );

    const cliEnv = {
      DB_PATH: dbPath,
      NODETOOL_USER_ID: "owner-1",
      SECRETS_MASTER_KEY: differentMasterKey,
      NODETOOL_DAEMON: "0",
      KREA_ACCESS_TOKEN: "env-krea-oauth-should-not-win"
    };

    let listOut = "";
    const listProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        listOut += chunk;
      }
    });
    await listProgram.parseAsync(["node", "nodetool", "providers", "list"]);
    const usable = JSON.parse(listOut) as Array<{ id: string }>;
    expect(usable.some((entry) => entry.id === "krea_account")).toBe(false);

    let infoOut = "";
    const infoProgram = createProgram({
      env: cliEnv,
      stdout: (chunk) => {
        infoOut += chunk;
      }
    });
    await infoProgram.parseAsync(["node", "nodetool", "info", "--json"]);
    const info = JSON.parse(infoOut) as {
      providers: Array<{ id: string; status: string }>;
    };
    expect(info.providers.find((entry) => entry.id === "krea_account")).toMatchObject({
      id: "krea_account",
      status: "not set"
    });
  });
});
