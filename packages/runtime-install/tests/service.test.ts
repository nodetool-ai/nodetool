import { describe, expect, it, vi } from "vitest";

import {
  RuntimeJobConflictError,
  RuntimeJobManager,
  RuntimeRegistry,
  UnknownRuntimeError,
  installRuntimeIds,
  installableRuntimes,
  listRuntimes,
  removeRuntimeIds,
} from "../src/index.js";
import type { RuntimePackageId } from "@nodetool-ai/protocol/missing-runtime-package";
import type { RuntimeProgress, RuntimeStatus } from "../src/packages/types.js";
import { fakeHost } from "./fake-host.js";

function makeStubRegistry(initialInstalled: Record<string, boolean> = {}) {
  const host = fakeHost({ platform: "darwin", arch: "arm64" });
  const registry = new RuntimeRegistry(host);
  const installed = new Map<string, boolean>(Object.entries(initialInstalled));
  const installOrder: string[] = [];
  const uninstallOrder: string[] = [];
  let pendingAbort: (() => void) | null = null;
  let blockId: string | null = null;

  vi.spyOn(registry, "status").mockImplementation(async (id: RuntimePackageId): Promise<RuntimeStatus & { id: RuntimePackageId }> => {
    const isInstalled = installed.get(id) ?? false;
    return { id, installed: isInstalled, installedVersion: isInstalled ? "1.0.0" : undefined };
  });

  vi.spyOn(registry, "runToCompletion").mockImplementation(
    async (id: RuntimePackageId, _op, onProgress?: (event: RuntimeProgress) => void) => {
      installOrder.push(id);
      onProgress?.({ type: "stage", label: `Preparing ${id}` });
      if (blockId === id) {
        await new Promise<void>((resolve) => {
          pendingAbort = resolve;
        });
        return { success: false, message: "cancelled" };
      }
      installed.set(id, true);
      return { success: true, message: `${id} ok` };
    }
  );

  vi.spyOn(registry, "cancel").mockImplementation(() => {
    if (pendingAbort) {
      const done = pendingAbort;
      pendingAbort = null;
      done();
      return true;
    }
    return false;
  });

  vi.spyOn(registry, "uninstall").mockImplementation(async (id: RuntimePackageId) => {
    uninstallOrder.push(id);
    installed.set(id, false);
  });

  return {
    registry,
    installed,
    installOrder,
    uninstallOrder,
    setBlockId(id: string | null) {
      blockId = id;
    },
  };
}

describe("runtime service", () => {
  it("lists only installable runtimes and excludes provided runtimes", async () => {
    const { registry } = makeStubRegistry({ python: true });
    const rows = await listRuntimes(registry);
    const ids = rows.map((row) => row.id);
    expect(ids).toContain("python");
    expect(ids).toContain("sd-cpp");
    expect(ids).toContain("blender");
    expect(ids).not.toContain("nodejs");
    expect(ids).not.toContain("imaging");
    expect(rows.find((row) => row.id === "python")).toMatchObject({
      installed: true,
      version: "1.0.0",
      installCommand: "nodetool runtime add python",
    });
    expect(installableRuntimes(registry).length).toBe(rows.length);
  });

  it("installs dependencies before the requested runtime and skips installed ones", async () => {
    const { registry, installOrder } = makeStubRegistry();
    const lines: string[] = [];
    await installRuntimeIds(registry, ["wan2gp"], { onProgress: (line) => lines.push(line) });
    expect(installOrder).toEqual(["python", "wan2gp"]);
    expect(lines.some((line) => line.includes("Preparing python"))).toBe(true);
    expect(lines.some((line) => line.includes("Preparing wan2gp"))).toBe(true);

    installOrder.length = 0;
    await installRuntimeIds(registry, ["wan2gp"]);
    expect(installOrder).toEqual([]);
  });

  it("rejects unknown runtime ids", async () => {
    const { registry } = makeStubRegistry();
    await expect(installRuntimeIds(registry, ["not-a-runtime"])).rejects.toBeInstanceOf(UnknownRuntimeError);
  });

  it("uninstalls requested runtimes", async () => {
    const { registry, installed, uninstallOrder } = makeStubRegistry({ blender: true });
    await removeRuntimeIds(registry, ["blender"]);
    expect(uninstallOrder).toEqual(["blender"]);
    expect(installed.get("blender")).toBe(false);
  });

  it("runs single-flight background jobs with progress, conflict check, and cancellation", async () => {
    const { registry, setBlockId } = makeStubRegistry();
    const manager = new RuntimeJobManager(() => registry);

    const started = manager.startInstall(["blender"]);
    expect(started.status).toBe("running");
    expect(started.ids).toEqual(["blender"]);
    await manager.waitForIdle();

    const finished = manager.snapshot(started.jobId);
    expect(finished.status).toBe("succeeded");
    expect(finished.packages?.find((row) => row.id === "blender")?.installed).toBe(true);

    setBlockId("rust");
    const blocked = manager.startInstall(["rust"]);
    expect(() => manager.startInstall(["yt-dlp"])).toThrow(RuntimeJobConflictError);
    const cancelled = manager.cancel(blocked.jobId);
    expect(cancelled.status).toBe("cancelled");
    await manager.waitForIdle();
    expect(manager.snapshot(blocked.jobId).status).toBe("cancelled");
  });

  it("keeps single-flight active after cancel() until the cancelled job settles", async () => {
    const { registry } = makeStubRegistry({ blender: true });
    let releaseUninstall: (() => void) | null = null;
    vi.spyOn(registry, "uninstall").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseUninstall = resolve;
        })
    );

    const manager = new RuntimeJobManager(() => registry);
    const started = manager.startRemove(["blender"]);
    expect(started.status).toBe("running");

    // Wait a tick so uninstall() has been entered.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const cancelled = manager.cancel(started.jobId);
    expect(cancelled.status).toBe("cancelled");

    // Job is still settling: starting another job must still conflict.
    expect(() => manager.startInstall(["yt-dlp"])).toThrow(RuntimeJobConflictError);
    expect(() => manager.startRemove(["rust"])).toThrow(RuntimeJobConflictError);

    releaseUninstall!();
    await manager.waitForIdle();

    // Once settled, a new job may start cleanly.
    const next = manager.startInstall(["yt-dlp"]);
    expect(next.status).toBe("running");
    await manager.waitForIdle();
    expect(manager.snapshot(next.jobId).status).toBe("succeeded");
  });
});
