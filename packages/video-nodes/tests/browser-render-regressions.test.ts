import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { TimelineSequence } from "@nodetool-ai/timeline";

let mockLaunch: () => Promise<unknown>;

vi.mock("@nodetool-ai/config", async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return {
    ...original,
    importOptionalModule: async (name: string) => {
      if (name === "playwright") {
        return {
          chromium: {
            launch: () => mockLaunch()
          }
        };
      }
      return (original.importOptionalModule as (n: string) => Promise<unknown>)(name);
    }
  };
});

vi.mock("../src/nodes/timeline/renderPage.js", () => ({
  loadTimelineRenderPage: async () => "window.__noop = true;"
}));

const { renderTimelineInBrowser, sendFile } = await import("../src/nodes/timeline/browserRender.js");
const { resolveTimelineOutput } = await import("../src/nodes/timeline/outputFormats.js");

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const MINIMAL_SEQUENCE = {
  id: "seq-browser-reg",
  name: "Browser regression",
  width: 32,
  height: 32,
  fps: 10,
  durationMs: 100,
  tracks: [],
  clips: []
} as TimelineSequence;

describe("browserRender regressions", () => {
  it("closes a Chromium instance that finishes launching after the render is aborted", async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-browser-abort-"));
    dirs.push(workDir);

    const close = vi.fn(async () => undefined);
    let resolveLaunch!: (browser: unknown) => void;
    mockLaunch = () =>
      new Promise((resolve) => {
        resolveLaunch = resolve;
      });

    const controller = new AbortController();
    const renderPromise = renderTimelineInBrowser({
      sequence: MINIMAL_SEQUENCE,
      width: 32,
      height: 32,
      fps: 10,
      durationMs: 100,
      output: resolveTimelineOutput({ format: "mp4" }),
      bitrate: 0,
      resolveAssetPath: async () => null,
      outPath: path.join(workDir, "out.mp4"),
      workDir,
      signal: controller.signal
    });

    // Wait a tick so launchBrowser() is in flight, then abort before it resolves.
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    await expect(renderPromise).rejects.toMatchObject({ name: "AbortError" });

    // Now the in-flight browser launch finishes. It must be closed, not leaked.
    resolveLaunch({ close });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("sendFile serves a 0-byte file cleanly without ERR_OUT_OF_RANGE", async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-sendfile-empty-"));
    dirs.push(workDir);
    const emptyFile = path.join(workDir, "empty.bin");
    await fs.writeFile(emptyFile, Buffer.alloc(0));

    const server = createServer((req, res) => {
      sendFile(req, res, emptyFile, "application/octet-stream").catch((error: unknown) => {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end(error instanceof Error ? error.message : String(error));
        } else if (!res.writableEnded) {
          res.destroy();
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/empty`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-length")).toBe("0");
      expect(new Uint8Array(await response.arrayBuffer())).toHaveLength(0);

      const ranged = await fetch(`http://127.0.0.1:${port}/empty`, {
        headers: { range: "bytes=0-0" }
      });
      expect(ranged.status).toBe(416);
      expect(ranged.headers.get("content-range")).toBe("bytes */0");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("sendFile handles read stream errors without crashing the process", async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-sendfile-err-"));
    dirs.push(workDir);
    // On POSIX, stat(directory) has size > 0 and createReadStream(directory) emits EISDIR.
    const dirStat = await fs.stat(workDir);
    if (dirStat.size === 0) return;

    const server = createServer((req, res) => {
      sendFile(req, res, workDir, "application/octet-stream").catch(() => {
        if (!res.writableEnded) res.destroy();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      // The server catches the EISDIR stream error and destroys the response rather than crashing.
      await expect(fetch(`http://127.0.0.1:${port}/dir`)).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
