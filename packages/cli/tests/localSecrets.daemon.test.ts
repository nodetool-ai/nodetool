import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tryAcquireWriterLock, type WriterLockHandle } from "@nodetool-ai/config/writer-lock";
import {
  boundsAfterWelcome,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  encodeFrame,
  endpointFor,
  FrameDecoder,
  FrameType
} from "@nodetool-ai/daemon-client";
import { createSqliteRepository } from "@nodetool-ai/database-sqlite";
import { encrypt } from "@nodetool-ai/security-core";
import { createProgram } from "../src/lean/program.js";
import { usesDaemonLocalSecretStore, withLocalSecretStore } from "../src/lean/localSecrets.js";

const masterKey = "0123456789abcdef0123456789abcdef";

interface FakeDaemonHarness {
  readonly store: Map<string, string>;
  readonly calls: Array<{ method: string; params: unknown }>;
  readonly connectArgs: Array<Parameters<typeof DaemonClient.connect>[0]>;
  readonly closeCount: () => number;
}

function installFakeDaemonClient(
  initial: Record<string, string> = {},
  hooks: {
    afterCall?: (method: string, store: Map<string, string>) => void;
    capabilities?: readonly string[];
  } = {}
): FakeDaemonHarness {
  const store = new Map<string, string>(Object.entries(initial));
  const calls: Array<{ method: string; params: unknown }> = [];
  const connectArgs: Array<Parameters<typeof DaemonClient.connect>[0]> = [];
  const capabilities = new Set<string>(
    hooks.capabilities ?? [DaemonCapability.secrets, "secrets.if_absent.v1"]
  );
  let closes = 0;

  vi.spyOn(DaemonClient, "connect").mockImplementation(async (options) => {
    connectArgs.push(options);
    const fakeClient = {
      capabilities,
      call: async (method: string, params: unknown = {}) => {
        calls.push({ method, params });
        const input = (params ?? {}) as Record<string, unknown>;
        let reply: { result: Record<string, unknown> };
        if (method === "secrets.list") {
          reply = {
            result: {
              secrets: [...store.keys()].sort().map((name) => ({ name, configured: true }))
            }
          };
        } else if (method === "secrets.get") {
          const name = String(input.name ?? "");
          reply = { result: { value: store.has(name) ? store.get(name)! : null } };
        } else if (method === "secrets.set") {
          const name = String(input.name ?? "");
          const value = String(input.value ?? "").trim();
          if (input.ifAbsent === true) {
            if (store.has(name)) {
              reply = { result: { created: false } };
            } else {
              store.set(name, value);
              reply = { result: { created: true } };
            }
          } else {
            store.set(name, value);
            reply = { result: {} };
          }
        } else if (method === "secrets.remove") {
          const name = String(input.name ?? "");
          if (!store.delete(name)) {
            throw new DaemonError("not_found", `no secret is stored for ${name}`);
          }
          reply = { result: {} };
        } else {
          throw new DaemonError("unsupported", `unexpected method ${method}`);
        }
        hooks.afterCall?.(method, store);
        return reply;
      },
      close: async () => {
        closes += 1;
      }
    };
    return fakeClient as unknown as DaemonClient;
  });

  return { store, calls, connectArgs, closeCount: () => closes };
}

describe("local secret store daemon mode", () => {
  let root: string;
  let legacyDir: string;
  let legacyPath: string;
  let sharedPath: string;
  let fakeDaemonBinary: string;
  let heldLock: WriterLockHandle | null = null;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "nodetool-cli-daemon-secrets-"));
    legacyDir = join(root, "nodetool-data");
    legacyPath = join(legacyDir, "nodetool.db");
    sharedPath = join(root, "xdg", "nodetool", "nodetool.sqlite3");
    fakeDaemonBinary = join(
      root,
      process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon"
    );
    const migrateName =
      process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
    await mkdir(join(root, "modules"), { recursive: true });
    await writeFile(fakeDaemonBinary, "#!/bin/sh\nexit 0\n", "utf8");
    await writeFile(join(root, migrateName), "#!/bin/sh\nexit 0\n", "utf8");
    await writeFile(join(root, "modules", "descriptors.json"), "{}", "utf8");
    await writeFile(join(root, "modules", "migrate.bin"), "", "utf8");
    if (process.platform !== "win32") {
      await chmod(fakeDaemonBinary, 0o755);
      await chmod(join(root, migrateName), 0o755);
    }
  });

  afterEach(async () => {
    if (heldLock) {
      await heldLock.release().catch(() => undefined);
      heldLock = null;
    }
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  function daemonEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      NODETOOL_DATA_DIR: legacyDir,
      XDG_DATA_HOME: join(root, "xdg"),
      APPDATA: join(root, "xdg"),
      NODETOOL_DAEMON_PATH: fakeDaemonBinary,
      PATH: "",
      ...overrides
    };
  }

  it("detects when daemon mode applies, falls back for NODETOOL_DAEMON=0/:memory:/non-local user, and fails closed on invalid NODETOOL_DAEMON_PATH", () => {
    expect(usesDaemonLocalSecretStore(daemonEnv(), "1")).toBe(true);
    expect(usesDaemonLocalSecretStore(daemonEnv({ NODETOOL_DAEMON: "0" }), "1")).toBe(false);
    expect(usesDaemonLocalSecretStore(daemonEnv({ DB_PATH: ":memory:" }), "1")).toBe(false);
    expect(usesDaemonLocalSecretStore(daemonEnv(), "alice")).toBe(false);
    expect(() =>
      usesDaemonLocalSecretStore(
        {
          NODETOOL_DATA_DIR: legacyDir,
          XDG_DATA_HOME: join(root, "xdg"),
          APPDATA: join(root, "xdg"),
          NODETOOL_DAEMON_PATH: join(root, "missing-nodetool-daemon"),
          PATH: ""
        },
        "1"
      )
    ).toThrow(DaemonError);
    expect(
      usesDaemonLocalSecretStore(
        {
          NODETOOL_DATA_DIR: legacyDir,
          XDG_DATA_HOME: join(root, "xdg"),
          APPDATA: join(root, "xdg"),
          NODETOOL_DAEMON: "0",
          NODETOOL_DAEMON_PATH: join(root, "missing-nodetool-daemon"),
          PATH: ""
        },
        "1"
      )
    ).toBe(false);
  });

  it("lists, sets, and gets secrets through nodetool-daemon without SECRETS_MASTER_KEY or writer.lock", async () => {
    const harness = installFakeDaemonClient();
    const sharedDir = dirname(sharedPath);
    await mkdir(sharedDir, { recursive: true });
    await writeFile(sharedPath, "", "utf8");

    // Hold writer.lock externally (simulating an open daemon/app) — daemon mode must NOT touch writer.lock.
    heldLock = await tryAcquireWriterLock(sharedDir, {
      instanceId: "daemon-owner",
      appName: "nodetool-daemon"
    });
    expect(heldLock).not.toBeNull();

    const env = daemonEnv(); // Intentionally NO SECRETS_MASTER_KEY!

    // `nodetool secrets set` writes via secrets.set without requiring SECRETS_MASTER_KEY.
    vi.spyOn(process, "stdin", "get").mockReturnValue(
      Object.assign(Readable.from(["sk-daemon-secret\n"]), { isTTY: false }) as unknown as typeof process.stdin
    );
    const setOut: string[] = [];
    await createProgram({ env, stdout: (text) => setOut.push(text) }).parseAsync([
      "node",
      "nodetool",
      "secrets",
      "set",
      "OPENAI_API_KEY"
    ]);
    expect(harness.store.get("OPENAI_API_KEY")).toBe("sk-daemon-secret");
    expect(setOut.join("")).not.toContain("sk-daemon-secret");
    expect(harness.connectArgs[0]).toMatchObject({
      want: [DaemonCapability.secrets],
      daemonPath: fakeDaemonBinary
    });

    // `nodetool secrets list` reads via secrets.list without returning values.
    const listOut: string[] = [];
    await createProgram({ env, stdout: (text) => listOut.push(text) }).parseAsync([
      "node",
      "nodetool",
      "secrets",
      "list"
    ]);
    const listed = JSON.parse(listOut.join("")) as Array<Record<string, unknown>>;
    expect(listed).toHaveLength(1);
    expect(listed[0]?.key).toBe("OPENAI_API_KEY");
    expect(listOut.join("")).not.toContain("sk-daemon-secret");

    // `withLocalSecretStore` get() calls secrets.get and returns the plaintext value.
    const fetched = await withLocalSecretStore({ env, userId: "1", create: false }, async (repo) => {
      return repo.get("secrets", "1", "OPENAI_API_KEY");
    });
    expect(fetched?.value).toBe("sk-daemon-secret");
    expect(harness.calls.map((c) => c.method)).toContain("secrets.set");
    expect(harness.calls.map((c) => c.method)).toContain("secrets.list");
    expect(harness.calls.map((c) => c.method)).toContain("secrets.get");
    expect(harness.closeCount()).toBe(3);
  });

  it("migrates legacy nodetool.db secrets read-only into the daemon once and writes the marker", async () => {
    await mkdir(legacyDir, { recursive: true });
    const legacyRepo = createSqliteRepository(legacyPath);
    try {
      await legacyRepo.put("secrets", "1", {
        key: "FAL_API_KEY",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "fal-legacy-value")
      });
      await legacyRepo.put("secrets", "1", {
        key: "OPENAI_API_KEY",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "old-openai")
      });
    } finally {
      legacyRepo.close();
    }

    const harness = installFakeDaemonClient({ OPENAI_API_KEY: "current-openai" });
    const env = daemonEnv({ SECRETS_MASTER_KEY: masterKey });
    const migrated: string[] = [];

    const listed = await withLocalSecretStore(
      {
        env,
        userId: "1",
        create: true,
        onMigrated: (m) => migrated.push(...m.copied)
      },
      async (repo) => (await repo.list("secrets", "1")).map((row) => String(row.key))
    );

    expect(migrated).toEqual(["FAL_API_KEY"]);
    expect(harness.store.get("FAL_API_KEY")).toBe("fal-legacy-value");
    expect(harness.store.get("OPENAI_API_KEY")).toBe("current-openai");
    expect(listed.sort()).toEqual(["FAL_API_KEY", "OPENAI_API_KEY"]);
    expect(existsSync(`${legacyPath}.secrets-migrated.json`)).toBe(true);

    // Deleting FAL_API_KEY in daemon does not re-import it on the next run.
    harness.store.delete("FAL_API_KEY");
    const listedAgain = await withLocalSecretStore(
      { env, userId: "1", create: true },
      async (repo) => (await repo.list("secrets", "1")).map((row) => String(row.key))
    );
    expect(listedAgain).toEqual(["OPENAI_API_KEY"]);
  });

  it("falls back to database-sqlite + writer.lock when NODETOOL_DAEMON=0", async () => {
    const connectSpy = vi.spyOn(DaemonClient, "connect");
    const env = daemonEnv({ NODETOOL_DAEMON: "0", SECRETS_MASTER_KEY: masterKey });

    vi.spyOn(process, "stdin", "get").mockReturnValue(
      Object.assign(Readable.from(["sqlite-secret\n"]), { isTTY: false }) as unknown as typeof process.stdin
    );
    await createProgram({ env, stdout: () => undefined }).parseAsync([
      "node",
      "nodetool",
      "secrets",
      "set",
      "FAL_API_KEY"
    ]);

    expect(connectSpy).not.toHaveBeenCalled();
    expect(existsSync(sharedPath)).toBe(true);
    const verify = createSqliteRepository(sharedPath);
    try {
      expect((await verify.list("secrets", "1")).map((row) => row.key)).toEqual(["FAL_API_KEY"]);
    } finally {
      verify.close();
    }
  });

  it("TSB7: legacy migration uses atomic ifAbsent and never overwrites a concurrently saved secret", async () => {
    await mkdir(legacyDir, { recursive: true });
    const legacyRepo = createSqliteRepository(legacyPath);
    try {
      await legacyRepo.put("secrets", "1", {
        key: "FAL_API_KEY",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "stale-legacy-fal")
      });
      await legacyRepo.put("secrets", "1", {
        key: "NEW_ONLY_KEY",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "legacy-new-only")
      });
    } finally {
      legacyRepo.close();
    }

    const harness = installFakeDaemonClient({}, {
      afterCall(method, store) {
        // Simulate another client saving FAL_API_KEY right after secrets.list returns.
        if (method === "secrets.list" && !store.has("FAL_API_KEY")) {
          store.set("FAL_API_KEY", "newer-concurrent-fal");
        }
      }
    });

    const migrated: string[] = [];
    await withLocalSecretStore(
      {
        env: daemonEnv({ SECRETS_MASTER_KEY: masterKey }),
        userId: "1",
        create: true,
        onMigrated: (m) => migrated.push(...m.copied)
      },
      async () => undefined
    );

    const setCalls = harness.calls.filter((c) => c.method === "secrets.set");
    expect(setCalls).toEqual(
      expect.arrayContaining([
        { method: "secrets.set", params: { name: "FAL_API_KEY", value: "stale-legacy-fal", ifAbsent: true } },
        { method: "secrets.set", params: { name: "NEW_ONLY_KEY", value: "legacy-new-only", ifAbsent: true } }
      ])
    );
    expect(harness.store.get("FAL_API_KEY")).toBe("newer-concurrent-fal");
    expect(harness.store.get("NEW_ONLY_KEY")).toBe("legacy-new-only");
    expect(migrated).toEqual(["NEW_ONLY_KEY"]);
    expect(existsSync(`${legacyPath}.secrets-migrated.json`)).toBe(true);
  });

  it("TSB7: refuses legacy secret import and leaves migration pending against an older secrets.v1-only daemon without secrets.if_absent.v1", async () => {
    await mkdir(legacyDir, { recursive: true });
    const legacyRepo = createSqliteRepository(legacyPath);
    try {
      await legacyRepo.put("secrets", "1", {
        key: "FAL_API_KEY",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "stale-legacy-fal")
      });
    } finally {
      legacyRepo.close();
    }

    // Older daemon advertises only secrets.v1 (no secrets.if_absent.v1).
    const harness = installFakeDaemonClient(
      { OPENAI_API_KEY: "current-openai" },
      { capabilities: [DaemonCapability.secrets] }
    );

    const migrated: string[] = [];
    const listed = await withLocalSecretStore(
      {
        env: daemonEnv({ SECRETS_MASTER_KEY: masterKey }),
        userId: "1",
        create: true,
        onMigrated: (m) => migrated.push(...m.copied)
      },
      async (repo) => (await repo.list("secrets", "1")).map((row) => String(row.key))
    );

    // Must NOT call secrets.set, must NOT overwrite or import, and must NOT write .secrets-migrated.json.
    expect(harness.calls.filter((c) => c.method === "secrets.set")).toEqual([]);
    expect(harness.store.has("FAL_API_KEY")).toBe(false);
    expect(harness.store.get("OPENAI_API_KEY")).toBe("current-openai");
    expect(listed).toEqual(["OPENAI_API_KEY"]);
    expect(migrated).toEqual([]);
    expect(existsSync(`${legacyPath}.secrets-migrated.json`)).toBe(false);
  });

  it("TSB7: aborts legacy migration without sending secrets.set or writing marker if a reconnect downgrades to a secrets.v1-only daemon", async () => {
    await mkdir(legacyDir, { recursive: true });
    const legacyRepo = createSqliteRepository(legacyPath);
    try {
      await legacyRepo.put("secrets", "1", {
        key: "KEY_ONE",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "legacy-one")
      });
      await legacyRepo.put("secrets", "1", {
        key: "KEY_TWO",
        description: "",
        encrypted_value: encrypt(masterKey, "1", "stale-legacy-two")
      });
    } finally {
      legacyRepo.close();
    }

    const sharedDir = dirname(sharedPath);
    await mkdir(sharedDir, { recursive: true });
    const endpoint = await endpointFor(sharedDir);
    await mkdir(endpoint.socketDir, { recursive: true, mode: 0o700 });
    await unlink(endpoint.socket).catch(() => undefined);

    const limits = {
      maxPayloadBytes: 64 * 1024 * 1024,
      maxRequests: 64,
      maxInboundBytes: 96 * 1024 * 1024,
      maxOutboundBytes: 96 * 1024 * 1024,
      eventQueue: 1024
    };
    const store = new Map<string, string>();
    const setNamesOnDowngradedConn: string[] = [];
    let connectionCount = 0;

    const server: Server = createServer((socket) => {
      connectionCount += 1;
      const connNo = connectionCount;
      const decoder = new FrameDecoder();
      let welcomed = false;
      const encode = (type: FrameType, header: Record<string, unknown>, payload = new Uint8Array()) =>
        encodeFrame({ type, header, payload }, boundsAfterWelcome(limits.maxPayloadBytes));
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.feed(chunk)) {
          if (!welcomed) {
            welcomed = true;
            decoder.setBounds(boundsAfterWelcome(limits.maxPayloadBytes));
            // Connection #1 advertises secrets.if_absent.v1; reconnect (#2) downgrades to secrets.v1 only.
            const caps =
              connNo === 1
                ? [DaemonCapability.secrets, DaemonCapability.secretsIfAbsent]
                : [DaemonCapability.secrets];
            socket.write(
              encode(FrameType.welcome, {
                protocol: 2,
                daemon: { version: "0.9.0", pid: process.pid, instanceId: `d0000000d0000000d0000000d000000${connNo}` },
                database: endpoint.database,
                dataDir: endpoint.dbDir,
                session: connNo,
                schemaVersion: "20261211_000001",
                capabilities: caps,
                grants: { trusted: true },
                limits,
                idleTimeoutMs: 30_000
              })
            );
            continue;
          }
          if (frame.type === FrameType.goodbye) {
            socket.end();
            continue;
          }
          if (frame.type !== FrameType.request) {
            continue;
          }
          const id = frame.header.id as number;
          const method = frame.header.method as string;
          const params = (frame.header.params ?? {}) as Record<string, unknown>;
          if (method === "secrets.list") {
            socket.write(
              encode(FrameType.response, {
                id,
                ok: true,
                result: { secrets: [...store.keys()].sort().map((name) => ({ name, configured: true })) }
              })
            );
          } else if (method === "secrets.set") {
            const name = String(params.name ?? "");
            const value = String(params.value ?? "");
            if (connNo > 1) {
              setNamesOnDowngradedConn.push(name);
              // Simulate an older secrets.v1 daemon that ignores ifAbsent and overwrites!
              store.set(name, value);
              socket.write(encode(FrameType.response, { id, ok: true, result: {} }));
              continue;
            }
            if (params.ifAbsent === true) {
              const created = !store.has(name);
              if (created) {
                store.set(name, value);
              }
              // After first key migrates, another writer saves KEY_TWO and daemon restarts downgraded.
              store.set("KEY_TWO", "newer-concurrent-two");
              socket.write(
                Buffer.concat([
                  encode(FrameType.response, { id, ok: true, result: { created } }),
                  encode(FrameType.goodbye, { reason: "restart" })
                ])
              );
              socket.end();
            }
          }
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint.socket, () => resolve());
    });

    try {
      const migrated: string[] = [];
      const listed = await withLocalSecretStore(
        {
          env: daemonEnv({ SECRETS_MASTER_KEY: masterKey }),
          userId: "1",
          create: true,
          onMigrated: (m) => migrated.push(...m.copied)
        },
        async (repo) => (await repo.list("secrets", "1")).map((row) => String(row.key))
      );

      // Reconnect downgraded to secrets.v1-only: KEY_TWO must NEVER have been sent to conn #2,
      // newer-concurrent-two must stay intact, and .secrets-migrated.json must NOT be written.
      expect(connectionCount).toBeGreaterThanOrEqual(2);
      expect(setNamesOnDowngradedConn).toEqual([]);
      expect(store.get("KEY_ONE")).toBe("legacy-one");
      expect(store.get("KEY_TWO")).toBe("newer-concurrent-two");
      expect(listed.sort()).toEqual(["KEY_ONE", "KEY_TWO"]);
      expect(migrated).toEqual([]);
      expect(existsSync(`${legacyPath}.secrets-migrated.json`)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await unlink(endpoint.socket).catch(() => undefined);
    }
  });

  it("TSB6: nodetool serve uses shared minimal-server daemon selection without SECRETS_MASTER_KEY for owner 1", async () => {
    const tokenOne = "serve-token-1-000000000000000000000000000";
    const tokenTwo = "serve-token-2-000000000000000000000000000";
    const harness = installFakeDaemonClient({ OPENAI_API_KEY: "sk-serve" });

    // 1. Single-user owner "1" with NODETOOL_DAEMON=1 and NO SECRETS_MASTER_KEY succeeds on daemon.
    const out: string[] = [];
    await createProgram({
      env: daemonEnv({ NODETOOL_DAEMON: "1", NODETOOL_API_TOKEN: tokenOne }),
      stdout: (text) => out.push(text)
    }).parseAsync(["node", "nodetool", "serve", "--host", "127.0.0.1", "--port", "0"]);

    expect(harness.connectArgs).toHaveLength(1);
    expect(harness.connectArgs[0]).toMatchObject({
      database: legacyPath
    });
    const parsed = JSON.parse(out.join("")) as { url: string };
    expect(parsed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // Stop the listening server via SIGTERM handler registered by `serve`.
    process.emit("SIGTERM");
    await vi.waitFor(() => {
      expect(harness.closeCount()).toBe(1);
    });

    // 2. Multi-user tokens with NODETOOL_DAEMON=1 and NO SECRETS_MASTER_KEY still require master key and never connect daemon.
    await expect(
      createProgram({
        env: daemonEnv({
          NODETOOL_DAEMON: "1",
          NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "1", [tokenTwo]: "alice" })
        }),
        stdout: () => undefined
      }).parseAsync(["node", "nodetool", "serve", "--host", "127.0.0.1", "--port", "0"])
    ).rejects.toThrow(/SECRETS_MASTER_KEY/);
    expect(harness.connectArgs).toHaveLength(1);
  });
});
