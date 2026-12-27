import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Asset, initTestDb } from "@nodetool-ai/models";
import { projectDirectoryId } from "@nodetool-ai/protocol";
import {
  createLocalWorkspace,
  createWorkspace,
  setProjectFolderResolver,
  type ProjectFolderResolution,
  type Workspace
} from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { withProjectFolderLock } from "../src/folder-locks.js";
import {
  ProjectDirectoryError,
  createProjectDirectory,
  moveProjectDirectory
} from "../src/project-asset-directories.js";

const USER = "owner";
const PROJECT = "project-a";
const PNG = Uint8Array.from([137, 80, 78, 71]);

let root: string;
let rawStore: InMemoryStorageAdapter;
let workspace: Workspace;

const kinds = {
  local: (): Workspace => createLocalWorkspace(join(root, PROJECT)),
  storage: (): Workspace =>
    createWorkspace(rawStore, { prefix: `workspaces/${USER}/${PROJECT}` })
} as const;

beforeEach(async () => {
  initTestDb();
  root = await mkdtemp(join(tmpdir(), "nodetool-project-dirs-"));
  rawStore = new InMemoryStorageAdapter();
});

afterEach(async () => {
  setProjectFolderResolver(null);
  await rm(root, { recursive: true, force: true });
});

function useFolder(kind: keyof typeof kinds): void {
  workspace = kinds[kind]();
  setProjectFolderResolver(
    async (projectId): Promise<ProjectFolderResolution> => ({
      ok: true,
      projectId: projectId ?? "personal",
      workspace
    })
  );
}

describe.each(["local", "storage"] as const)(
  "project directory operations in a %s folder",
  (kind) => {
    beforeEach(() => useFolder(kind));

    it("normalizes trailing slashes and dot prefixes in moveProjectDirectory", async () => {
      await workspace.write("Shots/clip.png", PNG);
      const fileAsset = await Asset.create<Asset>({
        user_id: USER,
        project_id: PROJECT,
        parent_id: USER,
        name: "clip.png",
        content_type: "image/png",
        workspace_path: "Shots/clip.png"
      });
      const legacyAsset = await Asset.create<Asset>({
        user_id: USER,
        project_id: PROJECT,
        parent_id: projectDirectoryId(PROJECT, "Shots"),
        name: "legacy.png",
        content_type: "image/png"
      });

      const noop = await moveProjectDirectory(USER, PROJECT, "Shots/", "Shots");
      expect(noop).toEqual({ from: "Shots", to: "Shots", files: 0, legacy: 0 });

      await expect(
        moveProjectDirectory(USER, PROJECT, "Shots/", "Shots/Sub")
      ).rejects.toThrow("into itself");

      await expect(
        moveProjectDirectory(USER, PROJECT, ".", "Takes")
      ).rejects.toBeInstanceOf(ProjectDirectoryError);

      await expect(
        moveProjectDirectory(USER, PROJECT, "../outside", "Takes")
      ).rejects.toBeInstanceOf(ProjectDirectoryError);

      const moved = await moveProjectDirectory(USER, PROJECT, "./Shots/", "Takes");
      expect(moved).toEqual({ from: "Shots", to: "Takes", files: 1, legacy: 1 });
      expect((await Asset.find(USER, fileAsset.id))?.workspace_path).toBe("Takes/clip.png");
      expect((await Asset.find(USER, legacyAsset.id))?.parent_id).toBe(
        projectDirectoryId(PROJECT, "Takes")
      );
      expect(await workspace.exists("Takes/clip.png")).toBe(true);
      expect(await workspace.exists("Shots/clip.png")).toBe(false);
    });

    it("loads a fresh directory index inside the folder lock for createProjectDirectory", async () => {
      let releaseFirst!: () => void;
      const firstEntered = new Promise<void>((resolve) => {
        void withProjectFolderLock(USER, PROJECT, async () => {
          resolve();
          await new Promise<void>((done) => {
            releaseFirst = done;
          });
          // While holding the lock, create a row-only directory named Shots.
          await Asset.create<Asset>({
            user_id: USER,
            project_id: PROJECT,
            parent_id: USER,
            name: "Shots",
            content_type: "folder"
          });
        });
      });
      await firstEntered;

      const queuedCreate = createProjectDirectory(USER, PROJECT, "", "Shots");
      // Let queuedCreate reach the lock wait before the first holder writes and releases.
      await Promise.resolve();
      releaseFirst();

      await expect(queuedCreate).rejects.toThrow("already exists");
    });

    it("loads a fresh directory index inside the folder lock for moveProjectDirectory", async () => {
      await workspace.write("Shots/clip.png", PNG);
      await Asset.create<Asset>({
        user_id: USER,
        project_id: PROJECT,
        parent_id: USER,
        name: "clip.png",
        content_type: "image/png",
        workspace_path: "Shots/clip.png"
      });

      let addedLegacyId = "";
      let releaseFirst!: () => void;
      const firstEntered = new Promise<void>((resolve) => {
        void withProjectFolderLock(USER, PROJECT, async () => {
          resolve();
          await new Promise<void>((done) => {
            releaseFirst = done;
          });
          // Add a legacy asset under Shots while the move is waiting for the lock.
          const row = await Asset.create<Asset>({
            user_id: USER,
            project_id: PROJECT,
            parent_id: projectDirectoryId(PROJECT, "Shots"),
            name: "late.png",
            content_type: "image/png"
          });
          addedLegacyId = row.id;
        });
      });
      await firstEntered;

      const queuedMove = moveProjectDirectory(USER, PROJECT, "Shots", "Takes");
      await Promise.resolve();
      releaseFirst();

      const result = await queuedMove;
      expect(result).toEqual({ from: "Shots", to: "Takes", files: 1, legacy: 1 });
      expect((await Asset.find(USER, addedLegacyId))?.parent_id).toBe(
        projectDirectoryId(PROJECT, "Takes")
      );
    });
  }
);
