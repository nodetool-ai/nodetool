import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getDefaultDbPath,
  getPostgresDatabaseUrl,
  loadEnvironment,
  resetEnvironment
} from "@nodetool-ai/config";
import {
  embedLibraryQuery,
  embeddingSpace,
  setLibraryQueryEmbedder
} from "@nodetool-ai/search-services";
import {
  buildSearchIndexerEnv,
  installLibraryQueryEmbedder,
  isSearchIndexerProcess,
  searchIndexerMode,
  terminateSearchIndexerChild,
  type SearchIndexerSupervisor
} from "../src/search-indexer.js";

afterEach(() => {
  setLibraryQueryEmbedder(null);
});

describe("search indexer mode", () => {
  it("defaults to a supervised child", () => {
    expect(searchIndexerMode({})).toBe("child");
    expect(searchIndexerMode({ NODETOOL_SEARCH_INDEXER: "bogus" })).toBe("child");
  });

  it("reads external and off, ignoring case and spaces", () => {
    expect(searchIndexerMode({ NODETOOL_SEARCH_INDEXER: " External " })).toBe("external");
    expect(searchIndexerMode({ NODETOOL_SEARCH_INDEXER: "off" })).toBe("off");
  });

  it("recognizes the forked indexer by its role", () => {
    expect(isSearchIndexerProcess({ NODETOOL_PROCESS_ROLE: "search-indexer" })).toBe(true);
    expect(isSearchIndexerProcess({})).toBe(false);
  });
});

describe("query embedding for library search", () => {
  const local = embeddingSpace("transformers_js", "Xenova/all-MiniLM-L6-v2");

  it("asks the indexer process for a local model's query vector", async () => {
    const asked: string[] = [];
    const indexer: SearchIndexerSupervisor = {
      stop: () => undefined,
      embedQuery: async (text) => {
        asked.push(text);
        return [3, 4];
      }
    };
    installLibraryQueryEmbedder(indexer);
    expect(await embedLibraryQuery("a red fox", local, "u1")).toEqual([0.6, 0.8]);
    expect(asked).toEqual(["a red fox"]);
  });

  it("never loads a local model in the server: without the indexer the answer is null", async () => {
    installLibraryQueryEmbedder(null);
    expect(await embedLibraryQuery("a red fox", local, "u1")).toBeNull();
  });
});

describe("search indexer child environment & termination (A1R3-5, A1R3-13)", () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tempDir: string | null = null;

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    resetEnvironment();
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("sets DATABASE_URL to empty string when pinning dbPath so dotenv cannot re-introduce a conflict (A1R3-13)", () => {
    const pinned = "/tmp/pinned/nodetool.sqlite3";
    const childEnv = buildSearchIndexerEnv(
      { DATABASE_URL: "postgresql://user:pass@localhost/db", PATH: "/usr/bin" },
      pinned
    );
    expect(childEnv["DB_PATH"]).toBe(pinned);
    expect(childEnv["DATABASE_URL"]).toBe("");
    expect("DATABASE_URL" in childEnv).toBe(true);

    // Simulate child startup calling loadEnvironment() in a directory with a .env
    // file defining DATABASE_URL — system env DATABASE_URL="" must win cleanly.
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-indexer-env-"));
    writeFileSync(join(tempDir, ".env"), "DATABASE_URL=postgresql://dotenv/conflict\n");

    savedEnv["DB_PATH"] = process.env["DB_PATH"];
    savedEnv["DATABASE_URL"] = process.env["DATABASE_URL"];
    process.env["DB_PATH"] = childEnv["DB_PATH"];
    process.env["DATABASE_URL"] = childEnv["DATABASE_URL"];

    loadEnvironment(tempDir);
    expect(process.env["DATABASE_URL"]).toBe("");
    expect(getPostgresDatabaseUrl()).toBeUndefined();
    expect(getDefaultDbPath()).toBe(pinned);
  });

  it("awaits actual child exit after SIGKILL timeout escalation and propagates non-ESRCH kill errors (A1R3-5)", async () => {
    // 1. Fake child that ignores SIGTERM and delays exit after SIGKILL
    const signals: NodeJS.Signals[] = [];
    const fake = new EventEmitter() as EventEmitter & {
      pid: number;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      kill: (sig?: NodeJS.Signals | number) => boolean;
    };
    fake.pid = 999999;
    fake.exitCode = null;
    fake.signalCode = null;
    fake.kill = (sig) => {
      signals.push(sig as NodeJS.Signals);
      return true;
    };

    let resolved = false;
    const stopPromise = terminateSearchIndexerChild(fake, 40).then(() => {
      resolved = true;
    });

    // Wait past the 40ms timeout so SIGKILL has been sent
    await new Promise((r) => setTimeout(r, 80));
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    // MUST NOT have resolved immediately on SIGKILL!
    expect(resolved).toBe(false);

    fake.signalCode = "SIGKILL";
    fake.emit("exit", null, "SIGKILL");
    await stopPromise;
    expect(resolved).toBe(true);

    // 2. Non-ESRCH kill error (EPERM) must reject instead of silently resolving
    const epermChild = new EventEmitter() as EventEmitter & {
      pid: number;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      kill: (sig?: NodeJS.Signals | number) => boolean;
    };
    epermChild.pid = 999998;
    epermChild.exitCode = null;
    epermChild.signalCode = null;
    epermChild.kill = (sig) => {
      if (sig === "SIGKILL") {
        const err = new Error("Operation not permitted") as NodeJS.ErrnoException;
        err.code = "EPERM";
        throw err;
      }
      return true;
    };

    await expect(terminateSearchIndexerChild(epermChild, 30)).rejects.toThrow(
      /Operation not permitted/i
    );

    // 3. Real OS child ignoring SIGTERM: must stay alive until SIGKILL and be fully exited when stop resolves
    if (process.platform !== "win32") {
      const realChild = spawn(
        process.execPath,
        [
          "-e",
          'process.on("SIGTERM", () => {}); process.stdout.write("READY\\n"); setInterval(() => {}, 1000);'
        ],
        { stdio: ["ignore", "pipe", "ignore"] }
      );
      await new Promise<void>((resolveReady, rejectReady) => {
        let out = "";
        realChild.stdout?.on("data", (c: Buffer) => {
          out += c.toString("utf8");
          if (out.includes("READY")) resolveReady();
        });
        realChild.once("error", rejectReady);
        realChild.once("exit", (code) => rejectReady(new Error(`child exited early: ${code}`)));
      });

      const startedAt = Date.now();
      await terminateSearchIndexerChild(realChild, 60);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(50);
      expect(realChild.signalCode).toBe("SIGKILL");
      expect(() => process.kill(realChild.pid!, 0)).toThrow();
    }
  });
});
