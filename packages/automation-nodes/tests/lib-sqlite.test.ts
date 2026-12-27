import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLocalWorkspace,
  type ProcessingContext
} from "@nodetool-ai/runtime";
import { GetDatabasePathLibNode } from "../src/nodes/lib-sqlite.js";

describe("lib.sqlite.GetDatabasePath", () => {
  let rootDir: string;
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "nt-sqlite-auto-"));
    workspaceDir = join(rootDir, "workspace");
    outsideDir = join(rootDir, "outside");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("allows ..-prefixed filenames inside the workspace while rejecting parent traversal", async () => {
    const context = {
      workspaceDir,
      workspace: createLocalWorkspace(workspaceDir)
    } as unknown as ProcessingContext;

    const dotdot = await new GetDatabasePathLibNode({
      database_name: "..notes.db"
    }).process(context);
    expect(dotdot.output).toBe(join(workspaceDir, "..notes.db"));

    const nested = await new GetDatabasePathLibNode({
      database_name: "sub/..notes.db"
    }).process(context);
    expect(nested.output).toBe(join(workspaceDir, "sub", "..notes.db"));

    for (const escaping of ["..", "../outside.db", "sub/../../outside.db", ".", ""]) {
      await expect(
        new GetDatabasePathLibNode({ database_name: escaping }).process(context)
      ).rejects.toThrow(/resolves outside the workspace/);
    }
  });

  it("refuses symlinks escaping the workspace (write mode) with workspace or workspaceDir-only context", async () => {
    const outsideTarget = join(outsideDir, "secret.db");
    await writeFile(outsideTarget, "");
    await symlink(outsideTarget, join(workspaceDir, "escape.db"));
    await symlink(join(outsideDir, "dangling.db"), join(workspaceDir, "dangling.db"));

    const workspaceCtx = {
      workspaceDir,
      workspace: createLocalWorkspace(workspaceDir)
    } as unknown as ProcessingContext;
    const dirOnlyCtx = { workspaceDir } as unknown as ProcessingContext;

    for (const ctx of [workspaceCtx, dirOnlyCtx]) {
      for (const linkName of ["escape.db", "dangling.db"]) {
        await expect(
          new GetDatabasePathLibNode({ database_name: linkName }).process(ctx)
        ).rejects.toThrow();
      }
    }
  });

  it("refuses reserved .nodetool paths and nested project folders on workspaceDir-only contexts", async () => {
    await mkdir(join(workspaceDir, "projects/child/.nodetool"), {
      recursive: true
    });
    const dirOnlyCtx = { workspaceDir } as unknown as ProcessingContext;

    await expect(
      new GetDatabasePathLibNode({
        database_name: ".nodetool/internal.db"
      }).process(dirOnlyCtx)
    ).rejects.toThrow();

    await expect(
      new GetDatabasePathLibNode({
        database_name: "projects/child/app.db"
      }).process(dirOnlyCtx)
    ).rejects.toThrow();
  });

  it("does not create a missing workspaceDir while still refusing .nodetool paths", async () => {
    const missingDir = join(rootDir, "not-yet-created");
    const dirOnlyCtx = { workspaceDir: missingDir } as unknown as ProcessingContext;

    const ok = await new GetDatabasePathLibNode({
      database_name: "..notes.db"
    }).process(dirOnlyCtx);
    expect(ok.output).toBe(join(missingDir, "..notes.db"));
    expect(existsSync(missingDir)).toBe(false);

    await expect(
      new GetDatabasePathLibNode({
        database_name: ".nodetool/state.db"
      }).process(dirOnlyCtx)
    ).rejects.toThrow();
    expect(existsSync(missingDir)).toBe(false);
  });
});
