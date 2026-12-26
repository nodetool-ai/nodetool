import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeHost } from "./fake-host.js";

vi.mock("../src/micromamba.js", () => ({
  ensureMicromambaAvailable: vi.fn(async () => "/fake/micromamba"),
  runMicromambaCommand: vi.fn(),
}));

import { ensureCondaEnvironment } from "../src/conda.js";
import { ensureMicromambaAvailable, runMicromambaCommand } from "../src/micromamba.js";

const mockEnsureMicromamba = vi.mocked(ensureMicromambaAvailable);
const mockRunMicromamba = vi.mocked(runMicromambaCommand);

describe("ensureCondaEnvironment", () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    mockEnsureMicromamba.mockClear();
    mockRunMicromamba.mockReset();
  });

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-conda-test-"));
    tempDirs.push(dir);
    return dir;
  }

  it("preserves an existing conda environment returned by chooseNewCondaEnvPath", async () => {
    const root = await makeTempDir();
    const missingDefault = path.join(root, "missing-default");
    const existingEnv = path.join(root, "existing-env");
    await fs.mkdir(path.join(existingEnv, "conda-meta"), { recursive: true });
    const marker = path.join(existingEnv, "installed-marker.txt");
    await fs.writeFile(marker, "keep-me", "utf8");

    let configuredPath = missingDefault;
    const host = fakeHost({
      dataDir: root,
      condaEnvPath: () => configuredPath,
      setCondaEnvPath: (location: string) => {
        configuredPath = location;
      },
      chooseNewCondaEnvPath: vi.fn(async () => existingEnv),
    });

    const resolved = await ensureCondaEnvironment(host);

    expect(resolved).toBe(existingEnv);
    expect(configuredPath).toBe(existingEnv);
    expect(mockRunMicromamba).not.toHaveBeenCalled();
    expect(await fs.readFile(marker, "utf8")).toBe("keep-me");
  });

  it("serializes concurrent ensureCondaEnvironment calls without wiping the live environment", async () => {
    const root = await makeTempDir();
    const envPath = path.join(root, "nodetool-env");
    const marker = path.join(envPath, "live-marker.txt");

    let releaseCreate: (() => void) | null = null;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });

    mockRunMicromamba.mockImplementation(async (_host, _exe, args) => {
      const prefixIndex = args.indexOf("--prefix");
      const prefix = args[prefixIndex + 1];
      await createGate;
      await fs.mkdir(path.join(prefix, "conda-meta"), { recursive: true });
      await fs.writeFile(marker, "created-once", "utf8");
    });

    let configuredPath = path.join(root, "initial-missing");
    const chooseNewCondaEnvPath = vi.fn(async () => envPath);
    const host = fakeHost({
      dataDir: root,
      condaEnvPath: () => configuredPath,
      setCondaEnvPath: (location: string) => {
        configuredPath = location;
      },
      chooseNewCondaEnvPath,
    });

    const first = ensureCondaEnvironment(host);
    const second = ensureCondaEnvironment(host);
    const third = ensureCondaEnvironment(host, envPath);

    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseCreate!();

    const results = await Promise.all([first, second, third]);
    expect(results).toEqual([envPath, envPath, envPath]);
    expect(chooseNewCondaEnvPath).toHaveBeenCalledTimes(1);
    expect(mockRunMicromamba).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(marker, "utf8")).toBe("created-once");
  });
});
