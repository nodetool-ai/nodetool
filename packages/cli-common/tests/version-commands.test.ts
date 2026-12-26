import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerVersionCommands,
  type VersionCommandSpec,
  type VersionStore
} from "../src/commands/version-commands.js";

interface TestDoc {
  id: string;
  updated_at: string;
  document: string;
}

interface TestVersionRow {
  id: string;
  doc_id: string;
  version: number;
  name: string | null;
  save_type: string;
  document: string;
}

interface TestListItem {
  id: string;
  docId: string;
  version: number;
  name: string | null;
  saveType: string;
}

const FULL_ID = "a1b2c3d4e5f600001111222233334444";
const SHORT_ID = FULL_ID.slice(0, 12);

const makeDoc = (): TestDoc => ({
  id: FULL_ID,
  updated_at: "2026-08-01T10:00:00.000Z",
  document: JSON.stringify({ items: [1, 2] })
});

const makeVersionRow = (
  overrides: Partial<TestVersionRow> = {}
): TestVersionRow => ({
  id: "ver-1",
  doc_id: FULL_ID,
  version: 2,
  name: "saved",
  save_type: "manual",
  document: JSON.stringify({ items: [1] }),
  ...overrides
});

const spec: VersionCommandSpec<
  TestDoc,
  TestVersionRow,
  TestListItem,
  { ok: boolean },
  { items: number },
  void
> = {
  idArg: "doc_id",
  idKey: "docId",
  descriptions: {
    group: "Inspect versions",
    list: "List versions",
    show: "Show version",
    create: "Create version",
    restore: "Restore version",
    delete: "Delete version",
    restoreJson: "Print restore result as JSON"
  },
  notFoundDocument: (id) => `Document not found: ${id}`,
  notFoundVersion: (id, version) => `Version not found: ${id} v${version}`,
  conflict: "Document was modified since last read",
  confirmDelete: (id, version) => `Delete v${version} of ${id}?`,
  deleted: (id, version) => `Deleted v${version} of ${id}`,
  toItem: (row) => ({
    id: row.id,
    docId: row.doc_id,
    version: row.version,
    name: row.name,
    saveType: row.save_type
  }),
  tableRow: (item) => ({ version: item.version, saveType: item.saveType }),
  counts: () => ({ items: 1 }),
  showSummary: (counts) => `${counts.items} item(s)`,
  restoreSummary: (id, version) => `Restored v${version} onto ${id}`,
  restoreJsonExtra: (doc) => ({ document: { id: doc.id } }),
  validateMeta: () => undefined,
  renderValidation: (v) => [v.ok ? "ok" : "invalid"]
};

const load = vi.fn();
const listVersions = vi.fn();
const findVersion = vi.fn();
const snapshot = vi.fn();
const restore = vi.fn();
const deleteVersion = vi.fn();
const validate = vi.fn();
const confirmDelete = vi.fn();

const store: VersionStore<TestDoc, TestVersionRow> = {
  load,
  listVersions,
  findVersion,
  snapshot,
  restore,
  deleteVersion
};

async function captureOutput(
  fn: () => Promise<void> | void
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  const origLog = console.log;
  const origErr = console.error;
  const origExit = process.exit;
  console.log = (...args: unknown[]) => {
    stdout += args.map(String).join(" ") + "\n";
  };
  console.error = (...args: unknown[]) => {
    stderr += args.map(String).join(" ") + "\n";
  };
  process.exit = ((code?: number) => {
    exitCode = code ?? 0;
    throw new Error(`__EXIT__${code ?? 0}`);
  }) as typeof process.exit;
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof Error) || !e.message.startsWith("__EXIT__")) throw e;
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exit = origExit;
  }
  return { stdout, stderr, exitCode };
}

function run(...argv: string[]) {
  const program = new Command();
  program.exitOverride();
  const docCmd = program.command("doc");
  registerVersionCommands(
    docCmd,
    spec,
    {
      store: async () => store,
      validate,
      confirmDelete
    },
    {
      store: async () => store,
      validate
    }
  );
  return captureOutput(() =>
    program.parseAsync(["node", "cli", "doc", "versions", ...argv])
  );
}

beforeEach(() => {
  load.mockReset().mockResolvedValue(makeDoc());
  listVersions.mockReset().mockResolvedValue([makeVersionRow()]);
  findVersion.mockReset().mockResolvedValue(makeVersionRow());
  snapshot
    .mockReset()
    .mockResolvedValue(
      makeVersionRow({ id: "ver-3", version: 3, save_type: "restore" })
    );
  restore.mockReset().mockResolvedValue(makeDoc());
  deleteVersion.mockReset().mockResolvedValue(undefined);
  validate.mockReset().mockResolvedValue({ ok: true });
  confirmDelete.mockReset().mockResolvedValue(true);
});

describe("registerVersionCommands short resource ID resolution", () => {
  it("queries listVersions and emits JSON with resolved doc.id", async () => {
    const { stdout, exitCode } = await run("list", SHORT_ID, "--json");
    expect(exitCode).toBeNull();
    expect(load).toHaveBeenCalledWith(SHORT_ID);
    expect(listVersions).toHaveBeenCalledWith(FULL_ID, {});
    expect(JSON.parse(stdout.trim())).toMatchObject({ docId: FULL_ID });
  });

  it("queries findVersion with resolved doc.id in show", async () => {
    const { stdout, exitCode } = await run("show", SHORT_ID, "2", "--json");
    expect(exitCode).toBeNull();
    expect(load).toHaveBeenCalledWith(SHORT_ID);
    expect(findVersion).toHaveBeenCalledWith(FULL_ID, 2);
    expect(JSON.parse(stdout.trim())).toMatchObject({ docId: FULL_ID, version: 2 });
  });

  it("queries findVersion and outputs resolved doc.id in restore", async () => {
    const { stdout, exitCode } = await run("restore", SHORT_ID, "2", "--json");
    expect(exitCode).toBe(0);
    expect(load).toHaveBeenCalledWith(SHORT_ID);
    expect(findVersion).toHaveBeenCalledWith(FULL_ID, 2);
    expect(JSON.parse(stdout.trim())).toMatchObject({ docId: FULL_ID });
  });

  it("queries findVersion, prompts, and deletes with resolved doc.id in delete", async () => {
    const { stdout, exitCode } = await run(
      "delete",
      SHORT_ID,
      "2",
      "--yes",
      "--json"
    );
    expect(exitCode).toBeNull();
    expect(load).toHaveBeenCalledWith(SHORT_ID);
    expect(findVersion).toHaveBeenCalledWith(FULL_ID, 2);
    expect(confirmDelete).toHaveBeenCalledWith(`Delete v2 of ${FULL_ID}?`, true);
    expect(deleteVersion).toHaveBeenCalledWith(FULL_ID, 2);
    expect(JSON.parse(stdout.trim())).toEqual({
      docId: FULL_ID,
      version: 2,
      deleted: true
    });
  });
});

describe("registerVersionCommands restore rollback on failure", () => {
  it("deletes the pre-restore backup snapshot on CAS conflict", async () => {
    restore.mockResolvedValueOnce(null);
    const { exitCode, stderr } = await run("restore", SHORT_ID, "2");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Document was modified since last read");
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(deleteVersion).toHaveBeenCalledWith(FULL_ID, 3);
  });

  it("deletes the pre-restore backup snapshot when restore throws", async () => {
    restore.mockRejectedValueOnce(new Error("database write failed"));
    const { exitCode, stderr } = await run("restore", SHORT_ID, "2");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("database write failed");
    expect(deleteVersion).toHaveBeenCalledWith(FULL_ID, 3);
  });

  it("preserves the restore conflict error when backup cleanup also fails", async () => {
    restore.mockResolvedValueOnce(null);
    deleteVersion.mockRejectedValueOnce(new Error("cleanup failed"));
    const { exitCode, stderr } = await run("restore", SHORT_ID, "2");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Document was modified since last read");
    expect(deleteVersion).toHaveBeenCalledWith(FULL_ID, 3);
  });

  it("keeps the pre-restore backup snapshot when restore succeeds but validation fails", async () => {
    validate.mockResolvedValueOnce({ ok: false });
    const { exitCode } = await run("restore", SHORT_ID, "2");
    expect(exitCode).toBe(1);
    expect(deleteVersion).not.toHaveBeenCalled();
  });
});
