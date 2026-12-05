/**
 * Flag parsing for `nodetool errors` (src/commands/errors.ts). The trace store
 * is mocked, so these check what reaches it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

const listErrorTraces = vi.fn();
const summarizeErrorTraces = vi.fn();
const pruneErrorTraces = vi.fn();

vi.mock("@nodetool-ai/models", () => ({
  formatErrorReport: () => "",
  getErrorTrace: vi.fn(),
  listErrorTraces,
  pruneErrorTraces,
  summarizeErrorTraces,
  DEFAULT_ERROR_TRACE_RETENTION_DAYS: 30
}));

vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupLocalDb: vi.fn().mockResolvedValue(undefined),
  LOCAL_USER_ID: "1"
}));

async function buildProgram(): Promise<Command> {
  const { registerErrorsCommands } = await import("../src/commands/errors.js");
  const program = new Command();
  registerErrorsCommands(program);
  for (const command of [program, ...program.commands.flatMap((c) => [c, ...c.commands])]) {
    command.exitOverride().configureOutput({ writeErr: () => undefined });
  }
  return program;
}

async function run(args: string[]): Promise<void> {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await (await buildProgram()).parseAsync(["node", "cli", "errors", ...args]);
  } finally {
    log.mockRestore();
  }
}

beforeEach(() => {
  listErrorTraces.mockReset().mockResolvedValue([]);
  summarizeErrorTraces.mockReset().mockResolvedValue([]);
  pruneErrorTraces.mockReset().mockResolvedValue(0);
});

describe("errors --since", () => {
  it("passes the instant as the UTC ISO string traces are stored in", async () => {
    await run(["list", "--since", "2026-12-05T20:00:00+02:00"]);
    expect(summarizeErrorTraces).toHaveBeenCalledWith("1", { since: "2026-12-05T18:00:00.000Z", limit: 20 });
    await run(["list", "--all", "--since", "2026-12-05"]);
    expect(listErrorTraces).toHaveBeenCalledWith("1", expect.objectContaining({ since: "2026-12-05T00:00:00.000Z" }));
  });

  it("refuses text that is not a date instead of matching nothing", async () => {
    for (const bad of ["yesterday", "2026-13-45", "1"]) {
      await expect(run(["list", "--since", bad])).rejects.toMatchObject({ code: "commander.invalidArgument" });
      await expect(run(["export", "--since", bad])).rejects.toMatchObject({ code: "commander.invalidArgument" });
    }
    expect(summarizeErrorTraces).not.toHaveBeenCalled();
    expect(listErrorTraces).not.toHaveBeenCalled();
  });
});

describe("errors numeric flags", () => {
  it("refuses a malformed --limit instead of using the default", async () => {
    for (const bad of ["abc", "5x", "0"]) {
      await expect(run(["list", "--limit", bad])).rejects.toMatchObject({ code: "commander.invalidArgument" });
    }
    await run(["list", "--all", "--limit", "5"]);
    expect(listErrorTraces).toHaveBeenCalledWith("1", expect.objectContaining({ limit: 5 }));
  });

  it("refuses a fractional or mistyped --days rather than pruning with another window", async () => {
    for (const bad of ["0.5", "3O", "0"]) {
      await expect(run(["prune", "--days", bad])).rejects.toMatchObject({ code: "commander.invalidArgument" });
    }
    expect(pruneErrorTraces).not.toHaveBeenCalled();
    await run(["prune"]);
    expect(pruneErrorTraces).toHaveBeenCalledWith(30);
  });
});
