/**
 * Tests for the Workspace model.
 *
 * Covers: defaults, beforeSave (updated_at), isAccessible, isManaged,
 * find, paginate, getDefault, ensureDefault, hasLinkedWorkflows,
 * unsetOtherDefaults.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ModelObserver } from "../src/base-model.js";
import { initTestDb } from "../src/db.js";
import { Workspace } from "../src/workspace.js";
import { Workflow } from "../src/workflow.js";
import * as os from "node:os";
import { existsSync, rmSync, mkdtempSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  getManagedWorkspaceDir,
  getManagedWorkspacesDir,
  managedWorkspaceKey
} from "@nodetool-ai/config";

const { forceAccessSyncThrow } = vi.hoisted(() => {
  return { forceAccessSyncThrow: { value: false } };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    accessSync: (...args: Parameters<typeof actual.accessSync>) => {
      if (forceAccessSyncThrow.value) {
        throw new Error("Mock: permission denied");
      }
      return actual.accessSync(...args);
    }
  };
});

// ── Setup ────────────────────────────────────────────────────────────

let testWorkspacesDir: string | undefined;

function setup() {
  // Keep managed workspaces out of the developer's real data dir: ensureDefault
  // creates the folder for real.
  testWorkspacesDir = mkdtempSync(
    join(os.tmpdir(), "nodetool-ws-test-")
  );
  process.env["NODETOOL_WORKSPACES_DIR"] = testWorkspacesDir;
  initTestDb();
}

// ── Helpers ─────────────────────────────────────────────────────────

async function createWorkspace(
  userId: string,
  name: string,
  path = "/tmp/ws",
  isDefault = false
): Promise<Workspace> {
  return Workspace.create<Workspace>({
    user_id: userId,
    name,
    path,
    is_default: isDefault
  });
}

// ── Tests ─────────────────────────────────────────────────────────────

describe("Workspace model", () => {
  const originalWorkspacesDir = process.env["NODETOOL_WORKSPACES_DIR"];

  beforeEach(setup);
  afterEach(() => {
    ModelObserver.clear();
    if (testWorkspacesDir) {
      rmSync(testWorkspacesDir, { recursive: true, force: true });
      testWorkspacesDir = undefined;
    }
    if (originalWorkspacesDir === undefined) {
      delete process.env["NODETOOL_WORKSPACES_DIR"];
    } else {
      process.env["NODETOOL_WORKSPACES_DIR"] = originalWorkspacesDir;
    }
  });

  it("creates with defaults", async () => {
    const ws = await createWorkspace("u1", "My Workspace");
    expect(ws.id).toBeTruthy();
    expect(ws.user_id).toBe("u1");
    expect(ws.name).toBe("My Workspace");
    expect(ws.path).toBe("/tmp/ws");
    expect(ws.is_default).toBe(false);
    expect(ws.created_at).toBeTruthy();
    expect(ws.updated_at).toBeTruthy();
  });

  it("creates with is_default=true", async () => {
    const ws = await createWorkspace("u1", "Default WS", "/tmp/ws", true);
    expect(ws.is_default).toBe(true);
  });

  it("beforeSave updates updated_at", async () => {
    const ws = await createWorkspace("u1", "WS");
    const original = ws.updated_at;

    // Advance time by at least 1ms
    await new Promise((r) => setTimeout(r, 5));

    ws.name = "Renamed";
    await ws.save();
    expect(ws.updated_at >= original).toBe(true);
  });

  it("isAccessible returns true for an existing writable directory", () => {
    const tmpDir = os.tmpdir();
    const ws = new Workspace({
      user_id: "u1",
      name: "ws",
      path: tmpDir,
      id: "x"
    });
    expect(ws.isAccessible()).toBe(true);
  });

  it("isAccessible returns false for nonexistent path", () => {
    const ws = new Workspace({
      user_id: "u1",
      name: "ws",
      path: "/nonexistent/path/that/does/not/exist",
      id: "x"
    });
    expect(ws.isAccessible()).toBe(false);
  });

  it("coerces legacy numeric is_default values to booleans", () => {
    const ws = new Workspace({
      id: "x",
      user_id: "u1",
      name: "legacy",
      path: "/tmp/ws",
      is_default: 1
    });
    expect(ws.is_default).toBe(true);
  });

  it("isAccessible returns false when accessSync throws", () => {
    const tmpDir = os.tmpdir();
    const ws = new Workspace({
      user_id: "u1",
      name: "ws",
      path: tmpDir,
      id: "x"
    });

    forceAccessSyncThrow.value = true;
    try {
      expect(ws.isAccessible()).toBe(false);
    } finally {
      forceAccessSyncThrow.value = false;
    }
  });

  it("find returns workspace scoped to user", async () => {
    const ws = await createWorkspace("u1", "WS");
    const found = await Workspace.find("u1", ws.id);
    expect(found).not.toBeNull();
    expect(found!.id).toBe(ws.id);
  });

  it("find returns null for wrong user", async () => {
    const ws = await createWorkspace("u1", "WS");
    const found = await Workspace.find("u2", ws.id);
    expect(found).toBeNull();
  });

  it("find returns null for nonexistent id", async () => {
    const found = await Workspace.find("u1", "nonexistent");
    expect(found).toBeNull();
  });

  it("paginate returns only workspaces for the given user", async () => {
    await createWorkspace("u1", "WS-A");
    await createWorkspace("u1", "WS-B");
    await createWorkspace("u2", "WS-C");

    const [workspaces] = await Workspace.paginate("u1");
    expect(workspaces).toHaveLength(2);
    const names = workspaces.map((w) => w.name).sort();
    expect(names).toEqual(["WS-A", "WS-B"]);
  });

  it("paginate respects limit", async () => {
    await createWorkspace("u1", "WS-A");
    await createWorkspace("u1", "WS-B");
    await createWorkspace("u1", "WS-C");

    const [workspaces] = await Workspace.paginate("u1", { limit: 2 });
    expect(workspaces).toHaveLength(2);
  });

  it("paginate returns a cursor when the limit is exceeded", async () => {
    await createWorkspace("u1", "WS-A");
    await createWorkspace("u1", "WS-B");
    await createWorkspace("u1", "WS-C");

    const [workspaces, cursor] = await Workspace.paginate("u1", { limit: 2 });
    expect(workspaces).toHaveLength(2);
    expect(cursor).toBeTruthy();
  });

  it("paginate returns an empty page and empty cursor when limit is zero", async () => {
    await createWorkspace("u1", "WS-A");

    const [workspaces, cursor] = await Workspace.paginate("u1", { limit: 0 });
    expect(workspaces).toEqual([]);
    expect(cursor).toBe("");
  });

  it("paginate returns empty array when user has no workspaces", async () => {
    const [workspaces] = await Workspace.paginate("nobody");
    expect(workspaces).toHaveLength(0);
  });

  it("getDefault returns the default workspace", async () => {
    await createWorkspace("u1", "Regular WS");
    await createWorkspace("u1", "Default WS", "/tmp/ws", true);

    const def = await Workspace.getDefault("u1");
    expect(def).not.toBeNull();
    expect(def!.name).toBe("Default WS");
    expect(def!.is_default).toBe(true);
  });

  it("getDefault returns null when no default is set", async () => {
    await createWorkspace("u1", "Regular WS");
    const def = await Workspace.getDefault("u1");
    expect(def).toBeNull();
  });

  it("getDefault returns null for unknown user", async () => {
    const def = await Workspace.getDefault("nobody");
    expect(def).toBeNull();
  });

  it("hasLinkedWorkflows returns false when no workflows reference the workspace", async () => {
    const ws = await createWorkspace("u1", "WS");
    const result = await Workspace.hasLinkedWorkflows(ws.id);
    expect(result).toBe(false);
  });

  it("hasLinkedWorkflows returns true when a workflow references the workspace", async () => {
    const ws = await createWorkspace("u1", "WS");
    await Workflow.create<Workflow>({
      user_id: "u1",
      name: "Linked Workflow",
      workspace_id: ws.id
    });

    const result = await Workspace.hasLinkedWorkflows(ws.id);
    expect(result).toBe(true);
  });

  it("unsetOtherDefaults clears is_default for all user workspaces", async () => {
    await createWorkspace("u1", "WS-A", "/tmp/a", true);
    await createWorkspace("u1", "WS-B", "/tmp/b", true);
    await createWorkspace("u2", "WS-C", "/tmp/c", true); // different user

    await Workspace.unsetOtherDefaults("u1");

    const [u1Workspaces] = await Workspace.paginate("u1");
    for (const ws of u1Workspaces) {
      expect(ws.is_default).toBe(false);
    }

    // u2's workspace should be unaffected
    const u2Default = await Workspace.getDefault("u2");
    expect(u2Default).not.toBeNull();
    expect(u2Default!.is_default).toBe(true);
  });

  it("unsetOtherDefaults is a no-op when no defaults are set", async () => {
    await createWorkspace("u1", "WS-A");
    await createWorkspace("u1", "WS-B");

    // Should not throw
    await expect(Workspace.unsetOtherDefaults("u1")).resolves.toBeUndefined();
  });

  it("ensureDefault creates a managed workspace when the user has none", async () => {
    const ws = await Workspace.ensureDefault("u-new");
    expect(ws.is_default).toBe(true);
    expect(ws.isManaged()).toBe(true);
    expect(existsSync(ws.path)).toBe(true);

    // Idempotent: a second call answers with the same row, not a new folder.
    const again = await Workspace.ensureDefault("u-new");
    expect(again.id).toBe(ws.id);
  });

  it("ensureDefault promotes an existing workspace instead of creating one", async () => {
    const existing = await createWorkspace("u-promote", "Mine", "/tmp/mine");
    const ws = await Workspace.ensureDefault("u-promote");
    expect(ws.id).toBe(existing.id);
    expect(ws.is_default).toBe(true);
    expect(ws.isManaged()).toBe(false);
  });

  it("ensureDefault recreates a managed folder that went missing", async () => {
    const ws = await Workspace.ensureDefault("u-wiped");
    rmSync(ws.path, { recursive: true, force: true });
    expect(existsSync(ws.path)).toBe(false);

    await Workspace.ensureDefault("u-wiped");
    expect(existsSync(ws.path)).toBe(true);
  });

  it("keeps a user id with path separators inside the workspaces root", async () => {
    const ws = await Workspace.ensureDefault("../../etc/evil");
    // The id is one path segment under the root — the separators and the
    // leading dots that would climb out of it are gone.
    expect(dirname(resolve(ws.path))).toBe(resolve(getManagedWorkspacesDir()));
  });

  it("creates a virtual workspace when the deployment keeps them in storage", async () => {
    process.env["NODETOOL_WORKSPACE_STORAGE"] = "cloud";
    try {
      const ws = await Workspace.ensureDefault("u-cloud");
      // A key prefix, not a path: nothing is created on disk, and the row
      // survives the machine being replaced.
      expect(ws.path).toBe("workspaces/u-cloud");
      expect(ws.isVirtual()).toBe(true);
      expect(ws.isManaged()).toBe(true);
      expect(existsSync(ws.path)).toBe(false);
      // Storage answers for itself, so a virtual workspace is never reported
      // inaccessible — that verdict would send every cloud run down the
      // "no workspace" path.
      expect(ws.isAccessible()).toBe(true);
    } finally {
      delete process.env["NODETOOL_WORKSPACE_STORAGE"];
    }
  });

  it("treats an absolute path as a local workspace", async () => {
    const local = await createWorkspace("u-local", "Mine", "/tmp/mine");
    expect(local.isVirtual()).toBe(false);
  });

  it("isManaged accepts direct managed project paths and rejects traversal or intermediate segments", () => {
    const userId = "u-managed";
    const dir = getManagedWorkspaceDir(userId);
    const key = managedWorkspaceKey(userId);
    const hex64 = "a".repeat(64);
    const make = (path: string) =>
      new Workspace({ id: "ws-1", user_id: userId, name: "ws", path });

    expect(make(`${dir}/projects/${hex64}`).isManaged()).toBe(true);
    expect(make(`${dir}\\projects\\${hex64}`).isManaged()).toBe(true);
    expect(make(`${key}/projects/${hex64}`).isManaged()).toBe(true);

    // Path traversal or extra segments before /projects/<hash> must fail.
    expect(make(`${dir}/../other/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${dir}/../../etc/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${dir}/nested/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${dir}evil/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${dir}/projects/${hex64}/extra`).isManaged()).toBe(false);

    // Virtual key traversal, intermediate segments, or backslashes must fail.
    expect(make(`${key}/../other/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${key}/nested/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${key}evil/projects/${hex64}`).isManaged()).toBe(false);
    expect(make(`${key}\\projects\\${hex64}`).isManaged()).toBe(false);
  });
});
