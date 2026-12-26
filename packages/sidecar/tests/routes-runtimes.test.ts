import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RuntimePackageId } from "@nodetool-ai/protocol/missing-runtime-package";
import {
  RuntimeJobManager,
  RuntimeRegistry,
  type RuntimeInstallHost,
  type RuntimeProgress,
  type RuntimeStatus
} from "@nodetool-ai/runtime-install";

import { startSidecar } from "../src/composition.js";
import { createManagedRuntimeRoutes, createRuntimeRoutes } from "../src/routes/runtimes.js";
import { createSidecarRoutes, routeTable, TrpcRouteError, type RouteContext } from "../src/routes/index.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

function stubContext(): RouteContext {
  return {
    store: {} as RouteContext["store"],
    userId: "1",
    secret: async () => null
  };
}

function stubRegistry(initialInstalled: Record<string, boolean> = {}) {
  const saved = new Map<string, unknown>();
  const host: RuntimeInstallHost = {
    platform: "darwin",
    arch: "arm64",
    dataDir: "/tmp/nodetool-test-data",
    npmCacheDir: null,
    condaEnvPath: () => "/tmp/nodetool-test-env",
    setCondaEnvPath: () => {},
    processEnv: () => ({}),
    npmInvocation: () => ({ command: "npm", baseArgs: [] }),
    micromambaResourceDirs: () => [],
    settings: {
      read: (key) => saved.get(key),
      write: (key, value) => {
        saved.set(key, value);
      }
    },
    log: vi.fn(),
    output: vi.fn(),
    status: vi.fn(),
    progress: vi.fn()
  };

  const registry = new RuntimeRegistry(host);
  const installed = new Map<string, boolean>(Object.entries(initialInstalled));

  vi.spyOn(registry, "status").mockImplementation(
    async (id: RuntimePackageId): Promise<RuntimeStatus & { id: RuntimePackageId }> => {
      const present = installed.get(id) ?? false;
      return { id, installed: present, installedVersion: present ? "2.0.0" : undefined };
    }
  );
  vi.spyOn(registry, "runToCompletion").mockImplementation(
    async (id: RuntimePackageId, _op, onProgress?: (event: RuntimeProgress) => void) => {
      onProgress?.({ type: "stage", label: `Installing ${id}` });
      installed.set(id, true);
      return { success: true, message: "ok" };
    }
  );
  vi.spyOn(registry, "uninstall").mockImplementation(async (id: RuntimePackageId) => {
    installed.set(id, false);
  });

  return { registry, installed };
}

describe("sidecar runtime & builtin pack routes", () => {
  const originalPacksConfig = process.env["NODETOOL_PACKS_CONFIG"];
  let tempDir: string | null = null;

  afterEach(() => {
    if (originalPacksConfig === undefined) {
      delete process.env["NODETOOL_PACKS_CONFIG"];
    } else {
      process.env["NODETOOL_PACKS_CONFIG"] = originalPacksConfig;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("lists runtimes, runs install/remove jobs, and reports packs.runtimeStatuses", async () => {
    const { registry } = stubRegistry({ python: true });
    const manager = new RuntimeJobManager(() => registry);
    const routes = routeTable(createRuntimeRoutes(manager));
    const ctx = stubContext();

    const listed = (await routes.get("runtimes.list")!.handle(undefined, ctx)) as {
      packages: Array<{ id: string; installed: boolean; version: string }>;
    };
    expect(listed.packages.find((p) => p.id === "python")).toMatchObject({ installed: true, version: "2.0.0" });
    expect(listed.packages.find((p) => p.id === "blender")).toMatchObject({ installed: false, version: "" });

    const started = (await routes.get("runtimes.install")!.handle({ ids: ["blender"] }, ctx)) as {
      jobId: string;
      status: string;
    };
    expect(started.status).toBe("running");
    await manager.waitForIdle();

    const job = (await routes.get("runtimes.job")!.handle({ jobId: started.jobId }, ctx)) as {
      status: string;
      progress: string;
      packages: Array<{ id: string; installed: boolean }>;
    };
    expect(job.status).toBe("succeeded");
    expect(job.progress).toContain("Installing blender");
    expect(job.packages.find((p) => p.id === "blender")?.installed).toBe(true);

    const statuses = (await routes.get("packs.runtimeStatuses")!.handle({ ids: ["python", "blender"] }, ctx)) as {
      statuses: Array<{ id: string; installed: boolean }>;
    };
    expect(statuses.statuses).toEqual([
      { id: "python", installed: true },
      { id: "blender", installed: true }
    ]);

    await routes.get("runtimes.remove")!.handle({ ids: ["blender"] }, ctx);
    await manager.waitForIdle();
    const afterRemove = (await routes.get("packs.runtimeStatuses")!.handle({ ids: ["blender"] }, ctx)) as {
      statuses: Array<{ id: string; installed: boolean }>;
    };
    expect(afterRemove.statuses).toEqual([{ id: "blender", installed: false }]);
  });

  it("rejects unknown runtime ids with BAD_REQUEST", async () => {
    const { registry } = stubRegistry();
    const manager = new RuntimeJobManager(() => registry);
    const routes = routeTable(createRuntimeRoutes(manager));
    await expect(
      routes.get("runtimes.install")!.handle({ ids: ["nonexistent-runtime"] }, stubContext())
    ).rejects.toMatchObject({ code: "BAD_REQUEST" } satisfies Partial<TrpcRouteError>);
  });

  it("reads and persists built-in pack overrides via packs.listBuiltins and packs.setBuiltinEnabled", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-packs-route-"));
    process.env["NODETOOL_PACKS_CONFIG"] = join(tempDir, "packs.json");

    const { registry } = stubRegistry();
    const routes = routeTable(createRuntimeRoutes(new RuntimeJobManager(() => registry)));
    const ctx = stubContext();

    const initial = (await routes.get("packs.listBuiltins")!.handle(undefined, ctx)) as {
      packs: Array<{ id: string; enabled: boolean; required: boolean }>;
    };
    expect(initial.packs.length).toBeGreaterThan(0);

    const optional = initial.packs.find((p) => !p.required);
    expect(optional).toBeDefined();

    const toggled = (await routes.get("packs.setBuiltinEnabled")!.handle(
      { id: optional!.id, enabled: !optional!.enabled },
      ctx
    )) as {
      packs: Array<{ id: string; enabled: boolean }>;
    };
    expect(toggled.packs.find((p) => p.id === optional!.id)?.enabled).toBe(!optional!.enabled);

    const required = initial.packs.find((p) => p.required);
    if (required) {
      await expect(
        routes.get("packs.setBuiltinEnabled")!.handle({ id: required.id, enabled: false }, ctx)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("cancels an active runtime job when sidecar.stop() is called and skips lazy load when unused", async () => {
    const { registry } = stubRegistry();
    const cancelled: string[] = [];
    let releaseRun!: () => void;
    vi.spyOn(registry, "runToCompletion").mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRun = () => resolve({ success: false, message: "cancelled" });
        })
    );
    vi.spyOn(registry, "cancel").mockImplementation((id: RuntimePackageId) => {
      cancelled.push(id);
      releaseRun?.();
    });

    // 1. Active runtime install is cancelled on sidecar.stop()
    const manager = new RuntimeJobManager(() => registry);
    const sidecar = await startSidecar({
      config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
      connectDaemon: async () => new FakeDaemon(),
      storeOf: () => fakeStore(),
      exit: () => undefined,
      link: { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 },
      recoveryIntervalMs: 60_000,
      routes: createSidecarRoutes(async () => createManagedRuntimeRoutes(manager))
    });
    await vi.waitFor(async () => {
      const response = await fetch(`http://127.0.0.1:${sidecar.port}/health`);
      await response.arrayBuffer();
      expect(response.status).toBe(200);
    });

    const installResponse = await fetch(`http://127.0.0.1:${sidecar.port}/trpc/runtimes.install`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ ids: ["blender"] })
    });
    expect(installResponse.status).toBe(200);
    await vi.waitFor(() => expect(releaseRun).toBeDefined());
    expect(manager.snapshot().status).toBe("running");

    await sidecar.stop();
    await manager.waitForIdle();
    expect(cancelled).toEqual(["blender"]);
    expect(manager.snapshot().status).toBe("cancelled");

    // 2. Stopping a sidecar that never handled a runtime route does not load runtime routes
    const loadSpy = vi.fn(async () => createManagedRuntimeRoutes(new RuntimeJobManager(() => registry)));
    const idleSidecar = await startSidecar({
      config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
      connectDaemon: async () => new FakeDaemon(),
      storeOf: () => fakeStore(),
      exit: () => undefined,
      link: { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 },
      recoveryIntervalMs: 60_000,
      routes: createSidecarRoutes(loadSpy)
    });
    await idleSidecar.stop();
    expect(loadSpy).not.toHaveBeenCalled();
  });
});
