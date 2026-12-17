import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { missingRuntimePackageOf } from "@nodetool-ai/protocol";

const runHostBinaryMock = vi.fn();

vi.mock("@nodetool-ai/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/config")>();
  return {
    ...actual,
    IS_NODE: false,
    importHidden: vi.fn(async () => null),
    importNodeBuiltin: vi.fn(async () => null)
  };
});

vi.mock("@nodetool-ai/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/runtime")>();
  return {
    ...actual,
    runHostBinary: (...args: unknown[]) => runHostBinaryMock(...args)
  };
});

const { HostBinaryMissingError } = await import("@nodetool-ai/runtime");
const {
  BlenderVersionError,
  resetBlenderBinaryCache,
  resolveBlenderBinary
} = await import("../src/blender-binary.js");
const { BLENDER_JOB_VERSION } = await import("../src/job.js");
const { BlenderJobError, LocalBlenderRunner } = await import("../src/runner.js");

describe("Blender guest mode (!IS_NODE)", () => {
  let scratchParent: string;

  beforeEach(async () => {
    runHostBinaryMock.mockReset();
    resetBlenderBinaryCache();
    scratchParent = await mkdtemp(
      path.join(os.tmpdir(), "blender-guest-test-")
    );
  });

  afterEach(async () => {
    resetBlenderBinaryCache();
    await rm(scratchParent, { recursive: true, force: true });
  });

  it("probes the allowlisted blender binary via runHostBinary", async () => {
    runHostBinaryMock.mockResolvedValueOnce({
      stdout: "Blender 5.2.1 (hash deadbeef)\n",
      stderr: "",
      exitCode: 0
    });
    const binary = await resolveBlenderBinary();
    expect(binary).toEqual({ path: "blender", version: [5, 2, 1] });
    expect(runHostBinaryMock).toHaveBeenCalledWith("blender", ["--version"], {
      cwd: "",
      timeoutMs: 15000
    });
  });

  it("maps HostBinaryMissingError to missing blender runtime package", async () => {
    runHostBinaryMock.mockRejectedValueOnce(
      new HostBinaryMissingError("blender")
    );
    const err = await resolveBlenderBinary().then(
      () => null,
      (e: unknown) => e
    );
    expect(missingRuntimePackageOf(err)).toBe("blender");
  });

  it("rejects guest blender below 5.2.0 with BlenderVersionError", async () => {
    runHostBinaryMock.mockResolvedValueOnce({
      stdout: "Blender 4.2.3\n",
      stderr: "",
      exitCode: 0
    });
    const err = await resolveBlenderBinary().then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(BlenderVersionError);
  });

  it("stages embedded ops into scratch and omits blocked PATH from env", async () => {
    runHostBinaryMock
      .mockResolvedValueOnce({
        stdout: "Blender 5.2.1\n",
        stderr: "",
        exitCode: 0
      })
      .mockImplementationOnce(
        async (
          cmd: string,
          argv: string[],
          opts: { cwd: string; env?: Record<string, string> }
        ) => {
          expect(cmd).toBe("blender");
          const pyIdx = argv.indexOf("--python");
          expect(pyIdx).toBeGreaterThan(-1);
          const scriptPath = argv[pyIdx + 1]!;
          expect(scriptPath).toBe(path.join(opts.cwd, "blender_ops", "run_job.py"));
          expect(existsSync(scriptPath)).toBe(true);
          expect(
            existsSync(path.join(opts.cwd, "blender_ops", "ops", "__init__.py"))
          ).toBe(true);
          expect(existsSync(path.join(opts.cwd, "model.glb"))).toBe(true);
          expect(existsSync(path.join(opts.cwd, "job.json"))).toBe(true);
          expect(opts.env?.["PATH"]).toBeUndefined();
          expect(opts.env?.["PYTHONDONTWRITEBYTECODE"]).toBe("1");
          expect(opts.env?.["BLENDER_USER_CONFIG"]).toBe(
            path.join(opts.cwd, "blender-user", "config")
          );
          const scriptText = await readFile(scriptPath, "utf8");
          expect(scriptText).toContain("def main():");

          await writeFile(
            path.join(opts.cwd, "render.png"),
            new Uint8Array([0x89, 0x50, 0x4e, 0x47])
          );
          await writeFile(
            path.join(opts.cwd, "result.json"),
            JSON.stringify({
              ok: true,
              produced: ["image"],
              stats: { blender_version: "5.2.1", render_seconds: 0.2 }
            })
          );
          return { stdout: "", stderr: "", exitCode: 0 };
        }
      );

    const runner = new LocalBlenderRunner({ scratchParent });
    const res = await runner.run(
      {
        version: BLENDER_JOB_VERSION,
        inputs: { model: "model.glb" },
        outputs: { image: "render.png" },
        job: { op: "render_image", params: {} }
      },
      { model: new Uint8Array([1, 2, 3]) },
      { timeoutMs: 10_000 }
    );
    expect(res.outputs["image"]).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    );
    expect(await readdir(scratchParent)).toEqual([]);
  });

  it("maps native exec timeout rejection to BlenderJobError timeout", async () => {
    runHostBinaryMock
      .mockResolvedValueOnce({
        stdout: "Blender 5.2.1\n",
        stderr: "",
        exitCode: 0
      })
      .mockRejectedValueOnce(new Error("exec: process timed out after 5000ms"));

    const runner = new LocalBlenderRunner({ scratchParent });
    const err = await runner
      .run(
        {
          version: BLENDER_JOB_VERSION,
          inputs: { model: "model.glb" },
          outputs: { image: "render.png" },
          job: { op: "render_image", params: {} }
        },
        { model: new Uint8Array([1]) },
        { timeoutMs: 5000 }
      )
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(err).toBeInstanceOf(BlenderJobError);
    expect((err as BlenderJobError).code).toBe("timeout");
    expect(await readdir(scratchParent)).toEqual([]);
  });
});
