import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeHost } from "./fake-host.js";

vi.mock("node:child_process", () => ({
  spawn: vi.fn(),
  spawnSync: vi.fn(() => ({ status: 1 })),
}));
vi.mock("node:https", () => ({
  get: vi.fn(),
}));

import * as httpsModule from "node:https";
import { ensureMicromambaAvailable, micromambaRootPrefix } from "../src/micromamba.js";

const httpsGet = vi.mocked(httpsModule.get) as unknown as ReturnType<typeof vi.fn>;

type FakeResponse = EventEmitter & {
  statusCode: number;
  headers: Record<string, string>;
  complete?: boolean;
  destroy: ReturnType<typeof vi.fn>;
};

function makeResponse(
  statusCode: number,
  headers: Record<string, string> = {}
): FakeResponse {
  return Object.assign(new EventEmitter(), {
    statusCode,
    headers,
    complete: true,
    destroy: vi.fn(),
  });
}

function makeRequest() {
  return Object.assign(new EventEmitter(), {
    setTimeout: vi.fn(),
    destroy: vi.fn(),
  });
}

describe("ensureMicromambaAvailable", () => {
  const originalMicromambaExe = process.env.MICROMAMBA_EXE;
  const tempDirs: string[] = [];

  beforeEach(() => {
    delete process.env.MICROMAMBA_EXE;
    httpsGet.mockReset();
  });

  afterEach(async () => {
    if (originalMicromambaExe === undefined) {
      delete process.env.MICROMAMBA_EXE;
    } else {
      process.env.MICROMAMBA_EXE = originalMicromambaExe;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function makeTempDataDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-micromamba-test-"));
    tempDirs.push(dir);
    return dir;
  }

  it("refuses HTTPS-to-HTTP redirect downgrades and leaves no destination or temp files", async () => {
    const dataDir = await makeTempDataDir();
    const host = fakeHost({ dataDir, platform: "linux", arch: "x64" });

    httpsGet.mockImplementation((_url: string, cb: (res: FakeResponse) => void) => {
      const res = makeResponse(302, { location: "http://insecure.example.com/micromamba" });
      process.nextTick(() => cb(res));
      return makeRequest();
    });

    await expect(ensureMicromambaAvailable(host)).rejects.toThrow(/non-HTTPS/i);
    expect(httpsGet).toHaveBeenCalledTimes(1);

    const binDir = path.join(micromambaRootPrefix(host), "bin");
    const entries = await fs.readdir(binDir);
    expect(entries).toEqual([]);
  });

  it("follows HTTPS redirects, writes atomically with executable permissions, and serializes concurrent downloads", async () => {
    const dataDir = await makeTempDataDir();
    const host = fakeHost({ dataDir, platform: "linux", arch: "x64" });

    let releaseBody: (() => void) | null = null;
    const bodyGate = new Promise<void>((resolve) => {
      releaseBody = resolve;
    });

    const requestedUrls: string[] = [];
    httpsGet.mockImplementation((url: string, cb: (res: FakeResponse) => void) => {
      requestedUrls.push(url);
      if (requestedUrls.length === 1) {
        const redirect = makeResponse(302, {
          location: "https://objects.githubusercontent.com/micromamba-linux-64",
        });
        process.nextTick(() => cb(redirect));
        return makeRequest();
      }
      const res = makeResponse(200);
      process.nextTick(() => {
        cb(res);
        void bodyGate.then(() => {
          res.emit("data", Buffer.from("#!/bin/sh\necho micromamba\n"));
          res.emit("end");
        });
      });
      return makeRequest();
    });

    const first = ensureMicromambaAvailable(host);
    const second = ensureMicromambaAvailable(host);

    // Give both callers time to enter ensureMicromambaAvailable before releasing the body.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const binDir = path.join(micromambaRootPrefix(host), "bin");
    const dest = path.join(binDir, "micromamba");
    // Destination must not exist before download finishes and is atomically renamed.
    await expect(fs.access(dest)).rejects.toThrow();

    releaseBody!();
    const [path1, path2] = await Promise.all([first, second]);

    expect(path1).toBe(dest);
    expect(path2).toBe(dest);
    // Only one redirect + one final GET across both concurrent callers.
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[1]).toBe("https://objects.githubusercontent.com/micromamba-linux-64");

    const entries = await fs.readdir(binDir);
    expect(entries).toEqual(["micromamba"]);
    const stat = await fs.stat(dest);
    expect(stat.mode & 0o111).toBe(0o111);
  });
});
