/**
 * Action-level tests for `nodetool search` (src/commands/search.ts).
 *
 * Mocks the search services and the local-db bootstrap so the command's exit
 * status and output run without a database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

const readLibraryPassage = vi.fn();

vi.mock("@nodetool-ai/search-services", () => ({
  DEFAULT_LOCAL_EMBEDDING: { provider: "transformers_js", model: "m" },
  DEFAULT_LOCAL_IMAGE_EMBEDDING: { provider: "transformers_js", model: "i" },
  EMBED_JOB_PREFIX: "embed-",
  IN_PROCESS_EMBEDDING_PROVIDERS: new Set<string>(),
  readLibraryPassage,
  setLibraryEmbedder: vi.fn(),
  stopLibraryIndexWrites: vi.fn()
}));
vi.mock("@nodetool-ai/models", () => ({ getSecret: vi.fn() }));
vi.mock("@nodetool-ai/runtime", () => ({ ProcessingContext: class {} }));
vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupLocalDb: vi.fn().mockResolvedValue(undefined)
}));

async function run(
  argv: string[]
): Promise<{ stdout: string; exitCode: number | undefined }> {
  const { registerSearchCommands } = await import("../src/commands/search.js");
  const program = new Command();
  program.exitOverride();
  registerSearchCommands(program);
  let stdout = "";
  const log = vi.spyOn(console, "log").mockImplementation((...args) => {
    stdout += `${args.map(String).join(" ")}\n`;
  });
  try {
    await program.parseAsync(argv, { from: "user" });
  } finally {
    log.mockRestore();
  }
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  return { stdout, exitCode: exitCode === undefined ? undefined : Number(exitCode) };
}

afterEach(() => {
  readLibraryPassage.mockReset();
  process.exitCode = undefined;
});

describe("search read --before/--after", () => {
  it("rejects a count that is not a whole number instead of reading no passages", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`__exit_${code ?? 0}`);
    }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(run(["search", "read", "x", "--before", "two"])).rejects.toThrow("__exit_1");
      expect(error).toHaveBeenCalledWith('--before must be an integer (got "two")');
      expect(readLibraryPassage).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});

describe("search read --json", () => {
  it("exits 1 when the item is missing, with the error in the JSON", async () => {
    readLibraryPassage.mockResolvedValue({ ok: false, error: "No library item x." });
    const { stdout, exitCode } = await run(["search", "read", "x", "--json"]);
    expect(JSON.parse(stdout)).toEqual({ ok: false, error: "No library item x." });
    expect(exitCode).toBe(1);
  });

  it("exits 0 when the item is found", async () => {
    readLibraryPassage.mockResolvedValue({
      ok: true,
      item: { title: "t", kind: "document" },
      passages: []
    });
    const { exitCode } = await run(["search", "read", "x", "--json"]);
    expect(exitCode).toBeUndefined();
  });
});
