/**
 * Regression tests ensuring timeline CLI commands close the local SQLite DB
 * and release `writer.lock` before calling `process.exit(...)`, and that
 * `timeline preview` cleans up its temp directory if startup fails.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

const dir = mkdtempSync(join(tmpdir(), "cli-timeline-db-cleanup-"));
process.env["NODETOOL_DAEMON"] = "0";
process.env["DB_PATH"] = join(dir, "nodetool.sqlite3");
process.env["ASSET_FOLDER"] = join(dir, "assets");
process.env["PROJECTS_DIR"] = join(dir, "projects");
process.env["NODETOOL_WORKSPACES_DIR"] = join(dir, "workspaces");

import { closeLocalDb, setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { tryAcquireWriterLockDetailed } from "@nodetool-ai/config/writer-lock";
import { resolveProjectWorkspace } from "@nodetool-ai/execution/service";
import { TimelineSequence } from "@nodetool-ai/models";
import { preflightTimeline } from "../src/commands/timeline-preflight.js";
import { registerTimelineCommands } from "../src/commands/timeline.js";

const TIMELINE_DOC = JSON.stringify(preflightTimeline().document);

let seededSequenceId: string;

async function assertWriterLockReleased(): Promise<void> {
  const attempt = await tryAcquireWriterLockDetailed(dir, {
    instanceId: "cleanup-probe",
    appName: "cleanup-probe"
  });
  expect(attempt.status).toBe("locked");
  if (attempt.status === "locked") {
    await attempt.handle.release();
  }
}

async function runTimelineCommand(...args: string[]): Promise<number | null> {
  const program = new Command();
  program.exitOverride();
  registerTimelineCommands(program);

  let exitCode: number | null = null;
  const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exitCode = code ?? 0;
    throw new Error(`__EXIT__${exitCode}`);
  }) as typeof process.exit);
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    await program.parseAsync(["timeline", ...args], { from: "user" });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("__EXIT__")) {
      throw error;
    }
  } finally {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errSpy.mockRestore();
  }

  return exitCode;
}

// The first open runs every SQLite migration. Give it the same budget as a
// CLI command, independently of the lock checks that follow each command.
beforeAll(async () => {
  await setupLocalDb({ unlockSecrets: false });
  const folder = await resolveProjectWorkspace(null, "1");
  if (!folder.ok) {
    throw new Error(folder.reason);
  }
  const seq = await TimelineSequence.create<TimelineSequence>({
    user_id: "1",
    project_id: folder.projectId,
    name: "Cleanup test",
    fps: 30,
    width: 320,
    height: 180,
    duration_ms: 1000,
    document: TIMELINE_DOC
  });
  seededSequenceId = seq.id;
  await closeLocalDb();
}, 30_000);

afterAll(async () => {
  await closeLocalDb().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe("cli-timeline local DB cleanup before process.exit", () => {
  it("releases writer.lock on timeline validate success and failure", async () => {
    expect(await runTimelineCommand("validate", seededSequenceId, "--json")).toBe(0);
    await assertWriterLockReleased();

    expect(await runTimelineCommand("validate", "missing-seq-id", "--json")).toBe(1);
    await assertWriterLockReleased();
  });

  it("releases writer.lock on timeline debug success and failure", async () => {
    const outDir = join(dir, "debug-bundle");
    expect(
      await runTimelineCommand("debug", seededSequenceId, "--out", outDir, "--json")
    ).toBe(0);
    await assertWriterLockReleased();

    expect(await runTimelineCommand("debug", "missing-seq-id", "--json")).toBe(1);
    await assertWriterLockReleased();
  });

  it("releases writer.lock on timeline render error after DB open", async () => {
    expect(await runTimelineCommand("render", "missing-seq-id", "--json")).toBe(1);
    await assertWriterLockReleased();
  });

  it("releases writer.lock on timeline score success and failure", async () => {
    expect(await runTimelineCommand("score", seededSequenceId, "--json")).toBe(0);
    await assertWriterLockReleased();

    expect(await runTimelineCommand("score", "missing-seq-id", "--json")).toBe(1);
    await assertWriterLockReleased();
  });

  it("releases writer.lock and removes preview workDir when timeline preview fails to bind", async () => {
    expect(await runTimelineCommand("preview", "missing-seq-id", "--json")).toBe(1);
    await assertWriterLockReleased();

    const blocker = createServer();
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", () => resolve());
    });
    const address = blocker.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected numeric listen address");
    }

    const before = new Set(
      readdirSync(tmpdir()).filter((entry) => entry.startsWith("nodetool-preview-"))
    );
    try {
      const code = await runTimelineCommand(
        "preview",
        seededSequenceId,
        "--host",
        "127.0.0.1",
        "--port",
        String(address.port),
        "--json"
      );
      expect(code).toBe(1);
      await assertWriterLockReleased();

      const after = readdirSync(tmpdir()).filter(
        (entry) => entry.startsWith("nodetool-preview-") && !before.has(entry)
      );
      expect(after).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("releases writer.lock on timeline reference failure", async () => {
    expect(
      await runTimelineCommand("reference", "missing-seq-id", "clip-1", "--json")
    ).toBe(1);
    await assertWriterLockReleased();
  });
});
