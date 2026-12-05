/**
 * `nodetool projects export` (src/commands/projects.ts): an existing output
 * file is kept unless --force, and a failed export leaves no partial archive.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

const prepareProjectExport = vi.fn();
const writeProjectArchive = vi.fn();
let failZip = false;

vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  LOCAL_USER_ID: "1",
  setupLocalDb: vi.fn(async () => undefined)
}));

vi.mock("@nodetool-ai/models", () => ({
  Project: { findOwned: vi.fn(async () => ({ id: "p1", name: "Demo" })) }
}));

vi.mock("@nodetool-ai/project-services", () => ({
  PROJECT_ARCHIVE_EXTENSION: ".nodetool-project",
  ProjectLinkedFilesError: class extends Error {},
  prepareProjectExport,
  projectArchiveHost: () => ({ storage: {}, openWorkspace: vi.fn() }),
  writeProjectArchive,
  streamZip: (write: (writer: unknown) => Promise<void>) => {
    const out = new PassThrough();
    void write({}).then(() => {
      out.write("PK-archive");
      if (failZip) {
        out.destroy(new Error("disk went away"));
        return;
      }
      out.end();
    });
    return out;
  }
}));

const { registerProjectCommands } = await import("../src/commands/projects.js");

let directory = "";

async function exportProject(...args: string[]): Promise<{ exitCode: number | null; err: string }> {
  const err: string[] = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    err.push(String(line));
  });
  let exitCode: number | null = null;
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exitCode = code ?? 0;
    throw new Error("__exit__");
  }) as typeof process.exit);
  const program = new Command();
  registerProjectCommands(program);
  try {
    await program.parseAsync(["node", "nodetool", "projects", "export", "p1", ...args]);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "__exit__") throw error;
  }
  return { exitCode, err: err.join("\n") };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "nodetool-project-export-"));
  failZip = false;
  prepareProjectExport.mockReset().mockResolvedValue(null);
  writeProjectArchive.mockReset().mockResolvedValue({
    skipped: [],
    counts: {},
    assets: [],
    workspace_files: []
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe("nodetool projects export", () => {
  it("keeps an existing file and copies nothing without --force", async () => {
    const target = join(directory, "Demo.nodetool-project");
    await writeFile(target, "earlier export");

    const { exitCode, err } = await exportProject("-o", target, "--collect");

    expect(exitCode).toBe(1);
    expect(err).toContain("already exists. Pass --force");
    expect(await readFile(target, "utf8")).toBe("earlier export");
    expect(prepareProjectExport).not.toHaveBeenCalled();
  });

  it("replaces an existing file with --force", async () => {
    const target = join(directory, "Demo.nodetool-project");
    await writeFile(target, "earlier export");

    const { exitCode } = await exportProject("-o", target, "--force");

    expect(exitCode).toBeNull();
    expect(await readFile(target, "utf8")).toBe("PK-archive");
  });

  it("removes a partial archive when the export fails", async () => {
    const target = join(directory, "Demo.nodetool-project");
    failZip = true;

    const { exitCode, err } = await exportProject("-o", target);

    expect(exitCode).toBe(1);
    expect(err).toContain("disk went away");
    expect(existsSync(target)).toBe(false);
  });
});
