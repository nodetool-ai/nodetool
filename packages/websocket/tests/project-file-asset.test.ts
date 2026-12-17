/**
 * `projects.fileAsset` gives a file in the project folder its asset. A
 * Markdown file copied into the folder outside NodeTool gets no row from the
 * folder scan, so Files asks for one when the file is opened, and the file
 * then opens in the document editor by that asset.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Asset,
  ModelObserver,
  Workspace as WorkspaceRow,
  initTestDb
} from "@nodetool-ai/models";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import type { Workspace } from "@nodetool-ai/runtime";
import {
  setWorkspaceCloudStorage,
  workspaceFromRow
} from "@nodetool-ai/execution/service";
import {
  cancelProjectReconciles,
  flushProjectReconciles,
  reconcileProjectIndex
} from "@nodetool-ai/project-services/project-index";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const createCaller = createCallerFactory(appRouter);
const USER = "1";

function makeCtx(userId = USER): Context {
  return {
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context;
}

/** The project's folder, unobserved: writes through it are another app's. */
function folderOf(row: WorkspaceRow): Workspace {
  const workspace = workspaceFromRow(row);
  if (!workspace) throw new Error("no workspace for row");
  return workspace;
}

let folders: ProjectFolderFixture;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER, "2"]);
  vi.stubEnv("NODETOOL_ENV", "development");
});

afterEach(async () => {
  await flushProjectReconciles();
  cancelProjectReconciles();
  vi.unstubAllEnvs();
  ModelObserver.clear();
  setWorkspaceCloudStorage(null);
  await folders.cleanup();
});

describe.each(["local", "cloud"] as const)("projects.fileAsset (%s)", (mode) => {
  beforeEach(() => {
    vi.stubEnv("NODETOOL_WORKSPACE_STORAGE", mode);
    setWorkspaceCloudStorage(mode === "cloud" ? new InMemoryStorageAdapter() : null);
  });

  it("makes the asset of a Markdown file placed in the folder, once", async () => {
    const { project, folder } = await projectWithFolder(USER, "Film");
    await folderOf(folder).write(
      "Docs/brief.md",
      new TextEncoder().encode("# Brief\n")
    );
    await reconcileProjectIndex(project.id, USER);
    expect(await Asset.findByWorkspacePath(USER, project.id, "Docs/brief.md")).toEqual([]);

    const caller = createCaller(makeCtx());
    const asset = await caller.projects.fileAsset({
      id: project.id,
      path: "Docs/brief.md"
    });

    expect(asset).toMatchObject({
      name: "brief.md",
      content_type: "text/markdown",
      workspace_path: "Docs/brief.md"
    });
    const again = await caller.projects.fileAsset({
      id: project.id,
      path: "Docs/brief.md"
    });
    expect(again.id).toBe(asset.id);
    expect(await Asset.findByWorkspacePath(USER, project.id, "Docs/brief.md")).toHaveLength(1);
  });

  it("refuses a missing file and another user's project", async () => {
    const { project, folder } = await projectWithFolder(USER, "Film");
    await folderOf(folder).write("notes.md", new TextEncoder().encode("x"));

    await expect(
      createCaller(makeCtx()).projects.fileAsset({ id: project.id, path: "absent.md" })
    ).rejects.toThrow(/No file at absent.md/);
    await expect(
      createCaller(makeCtx("2")).projects.fileAsset({ id: project.id, path: "notes.md" })
    ).rejects.toThrow(/Project not found/);
  });
});
