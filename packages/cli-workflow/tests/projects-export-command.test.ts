/**
 * `nodetool projects export` (src/commands/projects.ts): an existing output
 * file is kept unless --force, and a failed export leaves no partial archive.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

const { publishFileExclusively, registerProjectCommands } = await import(
  "../src/commands/projects.js"
);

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
    expect(await readdir(directory)).toEqual([]);
  });

  it("preserves an existing archive when a --force export fails (ASTRA-PKG-CORE-5)", async () => {
    const target = join(directory, "Demo.nodetool-project");
    await writeFile(target, "valid earlier backup");
    failZip = true;

    const { exitCode, err } = await exportProject("-o", target, "--force");

    expect(exitCode).toBe(1);
    expect(err).toContain("disk went away");
    expect(await readFile(target, "utf8")).toBe("valid earlier backup");
    expect(await readdir(directory)).toEqual(["Demo.nodetool-project"]);
  });

  it("preserves a destination created concurrently during export when --force is absent (ASTRA-PKG-CORE-5)", async () => {
    const target = join(directory, "Demo.nodetool-project");
    writeProjectArchive.mockImplementationOnce(async () => {
      // Another process writes the target while export is in flight.
      await writeFile(target, "concurrently created archive");
      return {
        skipped: [],
        counts: {},
        assets: [],
        workspace_files: []
      };
    });

    const { exitCode, err } = await exportProject("-o", target);

    expect(exitCode).toBe(1);
    expect(err).toContain("already exists. Pass --force");
    expect(await readFile(target, "utf8")).toBe("concurrently created archive");
    expect(await readdir(directory)).toEqual(["Demo.nodetool-project"]);
  });

  it("ASTRA-R2-PKG-6: fallback exclusive publication refuses to overwrite a concurrent archive when hard-linking fails with EPERM", async () => {
    const temp = join(directory, ".Demo.tmp");
    const target = join(directory, "Demo.nodetool-project");
    await writeFile(temp, "new-archive");

    // Simulate link() rejecting with EPERM while another process creates target before fallback opens it.
    const failingLink = (async () => {
      await writeFile(target, "concurrent-archive");
      const err = new Error("EPERM") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    }) as typeof import("node:fs/promises").link;

    await expect(
      publishFileExclusively(temp, target, failingLink)
    ).rejects.toThrow(/already exists\. Pass --force/);
    expect(await readFile(target, "utf8")).toBe("concurrent-archive");

    // When destination is genuinely absent, EPERM fallback creates it exclusively and removes temp.
    const target2 = join(directory, "Demo2.nodetool-project");
    const epermOnly = (async () => {
      const err = new Error("EPERM") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    }) as typeof import("node:fs/promises").link;
    await publishFileExclusively(temp, target2, epermOnly);
    expect(await readFile(target2, "utf8")).toBe("new-archive");
    expect(existsSync(temp)).toBe(false);
  });

  it("ASTRA-R2-PKG-13: passes both temp and final archive paths in excludeLocalPaths", async () => {
    const target = join(directory, "Demo.nodetool-project");
    const { exitCode } = await exportProject("-o", target);
    expect(exitCode).toBeNull();
    expect(writeProjectArchive).toHaveBeenCalledTimes(1);
    const opts = writeProjectArchive.mock.calls[0]![0] as {
      excludeLocalPaths?: string[];
    };
    expect(opts.excludeLocalPaths).toBeDefined();
    expect(opts.excludeLocalPaths).toContain(target);
    expect(
      opts.excludeLocalPaths!.some(
        (p) => p.includes(".Demo.nodetool-project.") && p.endsWith(".tmp")
      )
    ).toBe(true);
  });
});
