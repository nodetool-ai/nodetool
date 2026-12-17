/**
 * Action-level tests for `nodetool search` (src/commands/search.ts).
 *
 * Mocks the search services and the local-db bootstrap so the command's exit
 * status and output run without a database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

const readLibraryPassage = vi.fn();
const searchLibrary = vi.fn();

vi.mock("@nodetool-ai/search-services", () => ({
  DEFAULT_LOCAL_EMBEDDING: { provider: "transformers_js", model: "m" },
  DEFAULT_LOCAL_IMAGE_EMBEDDING: { provider: "transformers_js", model: "i" },
  EMBED_JOB_PREFIX: "embed-",
  IN_PROCESS_EMBEDDING_PROVIDERS: new Set<string>(),
  readLibraryPassage,
  searchLibrary,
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
  searchLibrary.mockReset();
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

describe("search query pagination (F19)", () => {
  it("fetches successive pages when --limit exceeds 200 and preserves nextCursor", async () => {
    const makeHit = (i: number) => ({
      resourceType: "asset",
      resourceId: `a-${i}`,
      kind: "image",
      title: `img-${i}.png`,
      matches: [{ snippet: `match ${i}` }]
    });
    searchLibrary
      .mockResolvedValueOnce({
        hits: Array.from({ length: 200 }, (_, i) => makeHit(i)),
        total: 320,
        nextCursor: "200",
        index: { mode: "keyword" }
      })
      .mockResolvedValueOnce({
        hits: Array.from({ length: 50 }, (_, i) => makeHit(200 + i)),
        total: 320,
        nextCursor: "250",
        index: { mode: "keyword" }
      });

    const { stdout, exitCode } = await run([
      "search",
      "query",
      "sunset",
      "--limit",
      "250",
      "--json"
    ]);
    expect(exitCode).toBeUndefined();
    const parsed = JSON.parse(stdout) as {
      hits: Array<{ resourceId: string }>;
      total: number;
      nextCursor: string | null;
    };
    expect(parsed.hits).toHaveLength(250);
    expect(parsed.hits[0]?.resourceId).toBe("a-0");
    expect(parsed.hits[249]?.resourceId).toBe("a-249");
    expect(parsed.nextCursor).toBe("250");
    expect(searchLibrary).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ query: "sunset", limit: 200 })
    );
    expect(searchLibrary).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ query: "sunset", limit: 50, cursor: "200" })
    );
  });

  it("forwards --cursor to searchLibrary", async () => {
    searchLibrary.mockResolvedValueOnce({
      hits: [
        {
          resourceType: "asset",
          resourceId: "a-200",
          kind: "image",
          title: "img-200.png",
          matches: []
        }
      ],
      total: 201,
      nextCursor: null,
      index: { mode: "keyword" }
    });

    const { stdout } = await run([
      "search",
      "query",
      "sunset",
      "--limit",
      "10",
      "--cursor",
      "200",
      "--json"
    ]);
    expect(searchLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ query: "sunset", limit: 10, cursor: "200" })
    );
    expect(JSON.parse(stdout)).toMatchObject({
      hits: [{ resourceId: "a-200" }],
      nextCursor: null
    });
  });
});
