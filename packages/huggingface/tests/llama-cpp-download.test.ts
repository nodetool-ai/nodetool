/**
 * The llama.cpp flat-cache download: a file in a repo subdirectory lands flat
 * in the cache, an abort during a pending read removes the partial file, and
 * concurrent downloads of one file do not share a temp file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Writable } from "node:stream";
import {
  mkdtemp,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getLlamaCppCacheDir } from "@nodetool-ai/config";
import {
  downloadLlamaCppModel,
  getLlamaCppModelFilename,
  getLlamaCppModelPath
} from "../src/llama-cpp-download.js";

let home: string;
const platform = process.platform;
const saved: Record<string, string | undefined> = {};

const { actualOpenRef } = vi.hoisted(() => ({
  actualOpenRef: { fn: null as null | typeof import("node:fs/promises").open }
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  actualOpenRef.fn = actual.open;
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    open: vi.fn(actual.open)
  };
});

beforeEach(async () => {
  vi.mocked(rename).mockReset();
  vi.mocked(open).mockReset();
  if (actualOpenRef.fn) {
    vi.mocked(open).mockImplementation(actualOpenRef.fn);
  }
  home = await mkdtemp(join(tmpdir(), "llama-dl-"));
  for (const key of [
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "XDG_CACHE_HOME",
    "LLAMA_CACHE"
  ]) {
    saved[key] = process.env[key];
  }
  delete process.env["LLAMA_CACHE"];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.LOCALAPPDATA = home;
  process.env.XDG_CACHE_HOME = join(home, ".cache");
});

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  vi.unstubAllGlobals();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(home, { recursive: true, force: true });
});

function headResponse(size: number): Response {
  return new Response(null, {
    status: 200,
    headers: { "content-length": String(size), etag: '"abc"' }
  });
}

describe("getLlamaCppModelFilename", () => {
  it("flattens a subdirectory in the file name", () => {
    expect(
      getLlamaCppModelFilename(
        "org/repo-GGUF",
        "Q4_K_M/model-00001-of-00002.gguf"
      )
    ).toBe("org_repo-GGUF_Q4_K_M_model-00001-of-00002.gguf");
  });

  it.each([
    ["../evil", "model.gguf"],
    ["org/repo/../../evil", "model.gguf"],
    ["org\\..\\evil", "model.gguf"],
    ["org/repo", "../evil.gguf"],
    ["org/repo", "Q4_K_M/../../evil.gguf"],
    ["org/repo", "..\\..\\evil.gguf"],
    ["org/repo", "C:evil.gguf"]
  ])("rejects path traversal inputs (%s, %s)", (repoId, filename) => {
    expect(() => getLlamaCppModelFilename(repoId, filename)).toThrow();
    expect(() => getLlamaCppModelPath(repoId, filename)).toThrow();
  });
});

describe("downloadLlamaCppModel", () => {
  it.each([
    ["win32", "EPERM", false, 2],
    ["win32", "EACCES", false, 2],
    ["win32", "EPERM", true, 11],
    ["win32", "EINVAL", true, 1],
    ["linux", "EPERM", true, 1]
  ] as const)("handles %s %s replacement failures (permanent=%s)", async (os, code, permanent, attempts) => {
    Object.defineProperty(process, "platform", { value: os, configurable: true });
    const directory = getLlamaCppCacheDir();
    await mkdir(directory, { recursive: true });
    const output = join(directory, getLlamaCppModelFilename("org/repo", "m.gguf"));
    await writeFile(output, "previous");
    const failure = Object.assign(new Error("replacement failed"), { code });
    if (permanent) {
      vi.mocked(rename).mockRejectedValue(failure);
    } else {
      vi.mocked(rename).mockRejectedValueOnce(failure);
    }
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "HEAD" ? headResponse(4) : new Response("gguf")));
    const pending = downloadLlamaCppModel("org/repo", "m.gguf");
    if (permanent) {
      await expect(pending).rejects.toBe(failure);
    } else {
      await expect(pending).resolves.toBe(output);
    }
    expect(rename).toHaveBeenCalledTimes(attempts);
    expect(await readFile(output, "utf8")).toBe(permanent ? "previous" : "gguf");
    expect((await readdir(directory)).filter(file => file.endsWith(".tmp"))).toEqual([]);
  });

  it("cleans up and preserves the cached model when replacement retries are cancelled", async () => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    const directory = getLlamaCppCacheDir();
    await mkdir(directory, { recursive: true });
    const output = join(directory, getLlamaCppModelFilename("org/repo", "m.gguf"));
    await writeFile(output, "previous");
    const controller = new AbortController();
    vi.mocked(rename).mockImplementation(async () => {
      controller.abort();
      throw Object.assign(new Error("sharing violation"), { code: "EPERM" });
    });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "HEAD" ? headResponse(4) : new Response("gguf")));
    await expect(downloadLlamaCppModel("org/repo", "m.gguf", {
      cancelSignal: controller.signal
    })).rejects.toThrow(/abort/i);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(await readFile(output, "utf8")).toBe("previous");
    expect(await readdir(directory)).toEqual([getLlamaCppModelFilename("org/repo", "m.gguf")]);
  });

  it("writes a sharded file from a subdirectory into the flat cache", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "HEAD"
          ? headResponse(4)
          : new Response("gguf", { status: 200 })
      )
    );
    const out = await downloadLlamaCppModel(
      "org/repo",
      "Q4_K_M/model-00001-of-00002.gguf"
    );
    expect(out).toBe(
      join(getLlamaCppCacheDir(), "org_repo_Q4_K_M_model-00001-of-00002.gguf")
    );
    expect(await readFile(out, "utf-8")).toBe("gguf");
  });

  it("removes the partial file when aborted during a pending read", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") return headResponse(100);
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array(10));
            // Never closes: the next read stays pending until the abort.
            init?.signal?.addEventListener("abort", () =>
              c.error(new DOMException("aborted", "AbortError"))
            );
          }
        });
        return new Response(body, { status: 200 });
      })
    );
    const pending = downloadLlamaCppModel("org/repo", "m.gguf", {
      cancelSignal: controller.signal,
      progressCallback: () => {
        setTimeout(() => controller.abort(), 5);
      }
    });
    await expect(pending).rejects.toThrow(/abort/i);
    expect(await readdir(getLlamaCppCacheDir())).toEqual([]);
  });

  it("lets two concurrent downloads of one file both complete", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") return headResponse(8);
        const body = new ReadableStream<Uint8Array>({
          async start(c) {
            for (const part of ["abcd", "efgh"]) {
              await new Promise((resolve) => setTimeout(resolve, 5));
              c.enqueue(new TextEncoder().encode(part));
            }
            c.close();
          }
        });
        return new Response(body, { status: 200 });
      })
    );
    const [a, b] = await Promise.all([
      downloadLlamaCppModel("org/repo", "m.gguf"),
      downloadLlamaCppModel("org/repo", "m.gguf")
    ]);
    expect(a).toBe(b);
    expect(await readFile(a, "utf-8")).toBe("abcdefgh");
    const leftovers = (await readdir(getLlamaCppCacheDir())).filter((f) =>
      f.endsWith(".tmp")
    );
    expect(leftovers).toEqual([]);
  });

  it.each([
    { label: "traversal tag", repoId: "org/repo", filename: "m.gguf", tag: "../../escape" },
    { label: "backslash tag", repoId: "org/repo", filename: "m.gguf", tag: "..\\escape" },
    { label: "multi-slash repoId", repoId: "org/repo/../../escape", filename: "m.gguf", tag: "latest" },
    { label: "backslash filename", repoId: "org/repo", filename: "..\\..\\escape.gguf", tag: "latest" }
  ])("rejects $label before touching disk or network", async ({ repoId, filename, tag }) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      downloadLlamaCppModel(repoId, filename, { tag })
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects truncated responses that do not match Content-Length and removes partial temp file", async () => {
    const directory = getLlamaCppCacheDir();
    await mkdir(directory, { recursive: true });
    const output = join(directory, getLlamaCppModelFilename("org/repo", "m.gguf"));
    await writeFile(output, "previous");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "HEAD"
          ? headResponse(10)
          : new Response("short", {
              status: 200,
              headers: { "content-length": "10" }
            })
      )
    );

    await expect(downloadLlamaCppModel("org/repo", "m.gguf")).rejects.toThrow(
      /incomplete download/i
    );
    expect(await readFile(output, "utf-8")).toBe("previous");
    expect(
      (await readdir(directory)).filter((f) => f.endsWith(".tmp"))
    ).toEqual([]);
  });

  it("handles WriteStream error events during write without crashing and cleans up temp file", async () => {
    const directory = getLlamaCppCacheDir();
    await mkdir(directory, { recursive: true });
    const output = join(directory, getLlamaCppModelFilename("org/repo", "m.gguf"));
    await writeFile(output, "previous");

    const diskErr = Object.assign(new Error("no space left"), { code: "ENOSPC" });
    vi.mocked(open).mockImplementationOnce(async (filePath, flags) => {
      const realHandle = await actualOpenRef.fn!(filePath, flags);
      return Object.assign(Object.create(Object.getPrototypeOf(realHandle)), realHandle, {
        close: () => realHandle.close(),
        createWriteStream: () =>
          new Writable({
            write(_chunk, _enc, cb) {
              cb(diskErr);
            }
          })
      });
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "HEAD" ? headResponse(4) : new Response("gguf")
      )
    );

    await expect(downloadLlamaCppModel("org/repo", "m.gguf")).rejects.toThrow(
      "no space left"
    );
    expect(await readFile(output, "utf-8")).toBe("previous");
    expect(
      (await readdir(directory)).filter((f) => f.endsWith(".tmp"))
    ).toEqual([]);
  });

  it("propagates flush errors on writable.end() instead of overwriting the cached model", async () => {
    const directory = getLlamaCppCacheDir();
    await mkdir(directory, { recursive: true });
    const output = join(directory, getLlamaCppModelFilename("org/repo", "m.gguf"));
    await writeFile(output, "previous");

    const flushErr = Object.assign(new Error("flush I/O failure"), { code: "EIO" });
    vi.mocked(open).mockImplementationOnce(async (filePath, flags) => {
      const realHandle = await actualOpenRef.fn!(filePath, flags);
      return Object.assign(Object.create(Object.getPrototypeOf(realHandle)), realHandle, {
        close: () => realHandle.close(),
        createWriteStream: () =>
          new Writable({
            write(_chunk, _enc, cb) {
              cb();
            },
            final(cb) {
              cb(flushErr);
            }
          })
      });
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "HEAD" ? headResponse(4) : new Response("gguf")
      )
    );

    await expect(downloadLlamaCppModel("org/repo", "m.gguf")).rejects.toThrow(
      "flush I/O failure"
    );
    expect(await readFile(output, "utf-8")).toBe("previous");
    expect(
      (await readdir(directory)).filter((f) => f.endsWith(".tmp"))
    ).toEqual([]);
  });
});
