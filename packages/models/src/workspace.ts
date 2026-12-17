/**
 * Workspace model – stores workspace directories per user.
 *
 * Port of Python's `nodetool.models.workspace`.
 */

import { createHash } from "node:crypto";
import { existsSync, accessSync, constants, mkdirSync } from "node:fs";
import { eq, and, inArray, notInArray, or } from "drizzle-orm";
import { isAbsolute } from "node:path";
import {
  getManagedWorkspaceDir,
  managedWorkspaceKey,
  workspaceStorageKind
} from "@nodetool-ai/config/paths";
import { DBModel, createTimeOrderedUuid } from "./base-model.js";
import { getPortableDb } from "./db-runtime.js";
import { workspaces } from "./schema/workspaces.js";
import { workflows } from "./schema/workflows.js";
import { games } from "./schema/games.js";
import { projects } from "./schema/projects.js";

/** Who made a workspace's folder: NodeTool, or the user who brought it. */
export type WorkspaceOrigin = "created" | "adopted";

export class Workspace extends DBModel {
  static override table = workspaces;

  declare id: string;
  declare user_id: string;
  declare name: string;
  declare path: string;
  declare project_id: string;
  declare is_default: boolean;
  declare origin: WorkspaceOrigin;
  declare created_at: string;
  declare updated_at: string;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.project_id ??= "default";
    // Handle raw integer booleans from legacy data. The column is declared
    // `boolean`, so the legacy integer only shows through a widened read.
    const rawIsDefault: unknown = this.is_default;
    if (typeof rawIsDefault === "number") {
      this.is_default = rawIsDefault !== 0;
    }
    this.is_default ??= false;
    this.origin ??= "created";
    this.created_at ??= now;
    this.updated_at ??= now;
  }

  override beforeSave(): void {
    this.updated_at = new Date().toISOString();
  }

  /**
   * True when this workspace lives in object storage rather than on a disk.
   *
   * Decided by the shape of `path`, which needs no column and cannot drift: a
   * local workspace's path is validated absolute on the way in (see the
   * workspace router), so a relative one is a storage key prefix —
   * `workspaces/<user>` — and nothing else.
   */
  isVirtual(): boolean {
    return !isAbsolute(this.path);
  }

  isAccessible(): boolean {
    // A virtual workspace has no directory to probe. Storage either answers or
    // reports its own error at call time; claiming it is inaccessible here
    // would send every cloud run down the "no workspace" path.
    if (this.isVirtual()) return true;
    if (!existsSync(this.path)) return false;
    try {
      accessSync(this.path, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  static async find(
    userId: string,
    workspaceId: string
  ): Promise<Workspace | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(workspaces)
      .where(
        and(eq(workspaces.user_id, userId), eq(workspaces.id, workspaceId))
      )
      .limit(1);
    return row ? new Workspace(row) : null;
  }

  static async paginate(
    userId: string,
    opts: { limit?: number; projectId?: string; startKey?: string } = {}
  ): Promise<[Workspace[], string]> {
    const { limit = 50, projectId } = opts;
    const db = getPortableDb();
    const conditions = [eq(workspaces.user_id, userId)];
    if (projectId !== undefined) {
      conditions.push(eq(workspaces.project_id, projectId));
    }
    const rows = await db
      .select()
      .from(workspaces)
      .where(and(...conditions))
      .limit(limit + 1);

    const items = rows.map((r: Record<string, unknown>) => new Workspace(r));
    if (items.length <= limit) return [items, ""];
    items.pop();
    const cursor = items[items.length - 1]?.id ?? "";
    return [items, cursor];
  }

  static async listByProject(
    userId: string,
    projectId: string
  ): Promise<Workspace[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.user_id, userId),
          eq(workspaces.project_id, projectId)
        )
      );
    return rows.map((row) => new Workspace(row));
  }

  /**
   * The oldest of a project's workspace rows that no native game uses, or null.
   *
   * This is the row a project that predates project folders keeps as its
   * folder. A game's workspace stays the game's.
   */
  static async oldestProjectFolderCandidate(
    userId: string,
    projectId: string
  ): Promise<Workspace | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.user_id, userId),
          eq(workspaces.project_id, projectId),
          notInArray(
            workspaces.id,
            db.select({ id: games.workspace_id }).from(games)
          )
        )
      )
      .orderBy(workspaces.created_at, workspaces.id)
      .limit(1);
    return row ? new Workspace(row) : null;
  }

  /**
   * The paths of the user's workspace rows that are a folder of their own:
   * the folder a project names in `workspace_id`, or the workspace of a
   * native game.
   *
   * One of them can lie inside another. Personal's managed folder holds
   * `projects/<segment>`, where cloud projects, imported projects and games
   * keep theirs. A scan of the outer folder never enters an inner one.
   */
  static async listFolderPaths(userId: string): Promise<string[]> {
    const db = getPortableDb();
    const rows = await db
      .select({ path: workspaces.path })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.user_id, userId),
          or(
            inArray(
              workspaces.id,
              db
                .select({ id: projects.workspace_id })
                .from(projects)
                .where(eq(projects.user_id, userId))
            ),
            inArray(
              workspaces.id,
              db
                .select({ id: games.workspace_id })
                .from(games)
                .where(eq(games.user_id, userId))
            )
          )
        )
      );
    return rows.map((row) => row.path);
  }

  /** True when a native game keeps its sources in this workspace. */
  static async isUsedByGame(workspaceId: string): Promise<boolean> {
    const db = getPortableDb();
    const [row] = await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.workspace_id, workspaceId))
      .limit(1);
    return row != null;
  }

  /**
   * The first managed path for a project that no workspace row records yet.
   *
   * Native game workspaces and cloud project folders both live at
   * `<managed>/projects/<segment>`. The segment is `sha256(projectId)` when
   * that path is free, then `sha256("<projectId>:2")`, `:3` and so on, so a
   * game and a project folder of one project never share a directory or key
   * prefix. Every segment is 64 hex characters, which `isManaged` requires.
   */
  static async freeManagedProjectPath(
    projectId: string,
    pathFor: (segment: string) => string
  ): Promise<string> {
    for (let n = 1; n <= 1000; n++) {
      const seed = n === 1 ? projectId : `${projectId}:${n}`;
      const path = pathFor(createHash("sha256").update(seed).digest("hex"));
      if (!(await Workspace.isPathTaken(path))) return path;
    }
    throw new Error("No free managed path for this project");
  }

  /** True when any workspace row records `path` as its folder. */
  static async isPathTaken(path: string): Promise<boolean> {
    const db = getPortableDb();
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.path, path))
      .limit(1);
    return row != null;
  }

  static async getDefault(userId: string): Promise<Workspace | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(workspaces)
      .where(
        and(eq(workspaces.user_id, userId), eq(workspaces.is_default, true))
      )
      .limit(1);
    return row ? new Workspace(row) : null;
  }

  static async hasLinkedWorkflows(workspaceId: string): Promise<boolean> {
    const db = getPortableDb();
    const [row] = await db
      .select({ id: workflows.id })
      .from(workflows)
      .where(eq(workflows.workspace_id, workspaceId))
      .limit(1);
    return row != null;
  }

  /**
   * True when this workspace is the folder NodeTool manages for the user,
   * rather than one they pointed at themselves.
   *
   * A managed workspace is the only one a cloud deployment exposes: its path is
   * server-owned, so listing and downloading from it cannot reach host files a
   * locally-created workspace row might still point at.
   */
  isManaged(): boolean {
    const projectSegment = /[\\/]projects[\\/][a-f0-9]{64}$/;
    return (
      this.path === getManagedWorkspaceDir(this.user_id) ||
      this.path === managedWorkspaceKey(this.user_id) ||
      (this.path.startsWith(`${getManagedWorkspaceDir(this.user_id)}/`) &&
        projectSegment.test(this.path)) ||
      (this.path.startsWith(`${managedWorkspaceKey(this.user_id)}/`) &&
        projectSegment.test(this.path))
    );
  }

  /**
   * The user's default workspace, created if they have none.
   *
   * Every run needs somewhere bounded to read and write, so this never returns
   * null: a user with workspaces but no default gets their first one promoted,
   * and a user with none gets the managed folder under the data dir. Callers
   * treat a failure to create the directory as fatal — running with no
   * workspace is what this exists to prevent.
   */
  static async ensureDefault(userId: string): Promise<Workspace> {
    const existing = await Workspace.getDefault(userId);
    if (existing) {
      // A managed folder can be missing after a data-dir wipe or a fresh
      // container on the same database — recreate it rather than handing back
      // an inaccessible workspace. A virtual one has nothing to recreate.
      if (
        existing.isManaged() &&
        !existing.isVirtual() &&
        !existsSync(existing.path)
      ) {
        mkdirSync(existing.path, { recursive: true });
      }
      return existing;
    }

    const [owned] = await Workspace.paginate(userId, { limit: 1 });
    const first = owned[0];
    if (first) {
      first.is_default = true;
      await first.save();
      return first;
    }

    if (workspaceStorageKind() === "cloud") {
      // No directory: the workspace is a key prefix in the same bucket the
      // deployment keeps assets in, so it survives the machine being replaced.
      return (await Workspace.create({
        user_id: userId,
        name: "Default",
        path: managedWorkspaceKey(userId),
        is_default: true
      })) as Workspace;
    }

    const path = getManagedWorkspaceDir(userId);
    mkdirSync(path, { recursive: true });
    return (await Workspace.create({
      user_id: userId,
      name: "Default",
      path,
      is_default: true
    })) as Workspace;
  }

  static async unsetOtherDefaults(userId: string): Promise<void> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.user_id, userId));
    for (const row of rows) {
      const ws = new Workspace(row);
      if (ws.is_default) {
        ws.is_default = false;
        await ws.save();
      }
    }
  }
}
