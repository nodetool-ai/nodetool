/**
 * Project model — the unit of the workspace.
 *
 * Every document table already carries `project_id`; a project row is what
 * that column points at. A project owns nothing on its own: its documents,
 * status and spend are derived by reading the rows that name it
 * (`project-summary.ts`).
 *
 * `"default"` stays the loose-documents bucket. It has no row here, and
 * nothing migrates into one.
 */

import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or
} from "drizzle-orm";
import {
  DBModel,
  ModelChangeEvent,
  ModelObserver,
  createTimeOrderedUuid
} from "./base-model.js";
import { createLogger } from "@nodetool-ai/config";
import {
  executeRawQuery,
  executeRawWrite,
  getPortableDb,
  isDaemonDb,
  withTransaction,
  type DbTransaction
} from "./db-runtime.js";
import { rowsOf, type RetainedRows, type TransactionStep } from "./deleted-document.js";
import { projects } from "./schema/projects.js";
import { jobs } from "./schema/jobs.js";
import {
  workflowCollaborators,
  workflowShares
} from "./schema/workflow-sharing.js";
import { workflowVersions } from "./schema/workflow-versions.js";
import { triggerRegistrations } from "./schema/trigger-registrations.js";
import {
  documentCollaborators,
  documentShares,
  shareRoleLimits
} from "./schema/document-sharing.js";
import { timelineSequenceVersions } from "./schema/timeline-sequence-versions.js";
import { imageDocumentVersions } from "./schema/image-document-versions.js";
import { jsScriptVersions } from "./schema/js-script-versions.js";
import { applicationVersions } from "./schema/applications.js";
import { appInstances } from "./schema/app-instances.js";
import { applicationDeployments } from "./schema/application-deployments.js";
import {
  applicationBudgets,
  applicationInvocations
} from "./schema/application-budgets.js";
import type { SharedDocumentType } from "./document-sharing.js";
import { Thread } from "./thread.js";
import { changingAccess } from "./access-epoch.js";

import { LOOSE_PROJECT_ID } from "./project-scope.js";

export { LOOSE_PROJECT_ID };

export const PERSONAL_PROJECT_KIND = "personal";
export const PERSONAL_PROJECT_NAME = "Personal";

const log = createLogger("nodetool.models.project");

/** Gives a newly created Personal project its folder. */
type PersonalFolderProvider = (project: Project) => Promise<void>;

let personalFolderProvider: PersonalFolderProvider | null = null;

/**
 * Install what gives a new Personal project its folder (PRD D1). Project
 * folders live in `@nodetool-ai/execution`, which depends on this package, so
 * it installs `ensureProjectFolder` here rather than this package importing it.
 */
export function setPersonalFolderProvider(
  provider: PersonalFolderProvider | null
): void {
  personalFolderProvider = provider;
}

/**
 * The rows the Personal migration may claim: never assigned, or assigned to the
 * loose bucket. An explicit project id is a user decision and is left alone.
 */
const LOOSE_ROW_SQL = `(project_id IS NULL OR project_id = '' OR project_id = '${LOOSE_PROJECT_ID}')`;

/** Every table whose loose rows {@link Project.migrateToPersonal} claims. */
const PERSONAL_SWEEP_TABLES = [
  "storyboards",
  "scripts",
  "timeline_sequences",
  "image_documents",
  "applications",
  "js_scripts",
  "nodetool_assets",
  "nodetool_workflows",
  "nodetool_threads",
  "nodetool_jobs",
  "nodetool_workspaces",
  "nodetool_predictions"
] as const;

/** One preparation pass per user at a time, shared by concurrent callers. */
const personalPreparations = new Map<string, Promise<Project>>();

/** Bound on the ids one `IN (...)` list carries, under every driver's limit. */
const ID_CHUNK = 500;

/** Run `remove` over `ids` in chunks small enough for one statement each. */
async function forIdChunks(
  ids: string[],
  remove: (chunk: string[]) => Promise<void>
): Promise<void> {
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    await remove(ids.slice(i, i + ID_CHUNK));
  }
}

/** Ids of one owner's rows in a project. Both values arrive SQL-escaped. */
async function projectRowIds(
  table: string,
  owner: string,
  project: string
): Promise<string[]> {
  const { rows } = await executeRawQuery(
    `SELECT id FROM ${table} WHERE user_id = '${owner}' AND project_id = '${project}'`
  );
  return rows.map((row) => String((row as { id: unknown }).id));
}

/**
 * Remove what the single-item deletes cascade for a project's workflows and
 * documents, before the bulk delete removes the rows themselves.
 *
 * The bulk delete is raw SQL and never runs `Workflow.deleteOwned`, the
 * document `deleteOwned` methods or `Application.delete`. Without this, a
 * deleted project's trigger registrations kept firing, its version rows kept
 * full graph snapshots (secrets included), and grants and links outlived
 * their documents. Ids are client-minted, so a grant left behind would apply
 * to a document later recreated under the same id.
 */
async function removeProjectDependents(
  owner: string,
  project: string
): Promise<void> {
  const db = getPortableDb();

  const workflowIds = await projectRowIds("nodetool_workflows", owner, project);
  await forIdChunks(workflowIds, async (ids) => {
    await db
      .delete(triggerRegistrations)
      .where(inArray(triggerRegistrations.workflow_id, ids));
    await db
      .delete(workflowVersions)
      .where(inArray(workflowVersions.workflow_id, ids));
    await db
      .delete(workflowCollaborators)
      .where(inArray(workflowCollaborators.workflow_id, ids));
    await db
      .delete(workflowShares)
      .where(inArray(workflowShares.workflow_id, ids));
    await db
      .delete(shareRoleLimits)
      .where(
        and(
          eq(shareRoleLimits.document_type, "workflow"),
          inArray(shareRoleLimits.document_id, ids)
        )
      );
  });

  const documents: Array<{
    table: string;
    type: SharedDocumentType;
    removeChildren?: (ids: string[]) => Promise<void>;
  }> = [
    { table: "storyboards", type: "storyboard" },
    { table: "scripts", type: "script" },
    {
      table: "timeline_sequences",
      type: "timeline",
      removeChildren: async (ids) => {
        await db
          .delete(timelineSequenceVersions)
          .where(inArray(timelineSequenceVersions.timeline_id, ids));
      }
    },
    {
      table: "image_documents",
      type: "sketch",
      removeChildren: async (ids) => {
        await db
          .delete(imageDocumentVersions)
          .where(inArray(imageDocumentVersions.image_document_id, ids));
      }
    },
    {
      // The child tables `Application.delete` removes.
      table: "applications",
      type: "application",
      removeChildren: async (ids) => {
        await db
          .delete(appInstances)
          .where(inArray(appInstances.application_id, ids));
        await db
          .delete(applicationVersions)
          .where(inArray(applicationVersions.application_id, ids));
        await db
          .delete(applicationInvocations)
          .where(inArray(applicationInvocations.application_id, ids));
        await db
          .delete(applicationBudgets)
          .where(inArray(applicationBudgets.application_id, ids));
        await db
          .delete(applicationDeployments)
          .where(inArray(applicationDeployments.application_id, ids));
      }
    },
    {
      table: "js_scripts",
      type: "jsscript",
      removeChildren: async (ids) => {
        await db
          .delete(jsScriptVersions)
          .where(inArray(jsScriptVersions.js_script_id, ids));
      }
    }
  ];

  for (const { table, type, removeChildren } of documents) {
    const documentIds = await projectRowIds(table, owner, project);
    await forIdChunks(documentIds, async (ids) => {
      await removeChildren?.(ids);
      await db
        .delete(documentCollaborators)
        .where(
          and(
            eq(documentCollaborators.document_type, type),
            inArray(documentCollaborators.document_id, ids)
          )
        );
      await db
        .delete(documentShares)
        .where(
          and(
            eq(documentShares.document_type, type),
            inArray(documentShares.document_id, ids)
          )
        );
      await db
        .delete(shareRoleLimits)
        .where(
          and(
            eq(shareRoleLimits.document_type, type),
            inArray(shareRoleLimits.document_id, ids)
          )
        );
    });
  }
}

export interface PersonalMigrationReport {
  project: Project;
  migrated: number;
  dangling: number;
}

export interface ProjectResponse {
  id: string;
  name: string;
  /** Free text — "spot", "trailer", "report". Not an enum on purpose. */
  kind: string;
  isPersonal: boolean;
  archivedAt: string | null;
  /** The conversation that builds it, or null while nobody has asked for one. */
  threadId: string | null;
  createdAt: string;
  updatedAt: string;
}

export class Project extends DBModel {
  static override table = projects;

  declare id: string;
  declare user_id: string;
  declare name: string;
  declare kind: string;
  declare archived_at: string | null;
  declare deleted_at: string | null;
  declare thread_id: string | null;
  /** The workspace row that is this project's folder, or null before it has one. */
  declare workspace_id: string | null;
  declare created_at: string;
  declare updated_at: string;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.name ??= "Untitled project";
    this.kind ??= "";
    this.thread_id ??= null;
    this.workspace_id ??= null;
    this.archived_at ??= null;
    this.deleted_at ??= null;
    this.created_at ??= now;
    this.updated_at ??= now;
  }

  override beforeSave(): void {
    this.updated_at = new Date().toISOString();
  }

  toResponse(): ProjectResponse {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      isPersonal: this.kind === PERSONAL_PROJECT_KIND,
      archivedAt: this.archived_at,
      threadId: this.thread_id,
      createdAt: this.created_at,
      updatedAt: this.updated_at
    };
  }

  static async findById(id: string): Promise<Project | null> {
    const project = await Project.get<Project>(id);
    return project?.deleted_at ? null : project;
  }

  static async ensurePersonal(userId: string): Promise<Project> {
    const db = getPortableDb();
    const existing = await db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.user_id, userId),
          eq(projects.kind, PERSONAL_PROJECT_KIND)
        )
      )
      .orderBy(projects.created_at)
      .limit(1);
    if (existing[0]) return new Project(existing[0]);

    const created = await Project.insertNew({
      id: `personal:${userId}`,
      user_id: userId,
      name: PERSONAL_PROJECT_NAME,
      kind: PERSONAL_PROJECT_KIND
    });
    if (created) {
      // Personal is created lazily, by whatever first needs it. Its folder is
      // made here, with the row, so no run in it finds the project without one.
      // A folder that cannot be made is logged: the startup migration retries
      // it, and a run reports the missing folder rather than writing elsewhere.
      try {
        await personalFolderProvider?.(created);
      } catch (error) {
        log.warn("Could not give the Personal project a folder", {
          projectId: created.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
      return created;
    }

    const resolved = await db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.user_id, userId),
          eq(projects.kind, PERSONAL_PROJECT_KIND)
        )
      )
      .orderBy(projects.created_at)
      .limit(1);
    if (!resolved[0]) throw new Error("Unable to resolve Personal project");
    return new Project(resolved[0]);
  }

  /**
   * The user's Personal project, after claiming any loose rows for it.
   *
   * For request paths that read projects, threads or documents.
   * {@link migrateToPersonal} runs about 27 statements, a dozen of them
   * UPDATEs, and most reads find nothing to claim. This asks once whether any
   * loose row exists and runs the migration only then. Concurrent calls for
   * one user share one pass, so a page that fires several reads at once
   * doesn't run the UPDATEs against the same rows in parallel.
   */
  static preparePersonal(userId: string): Promise<Project> {
    const running = personalPreparations.get(userId);
    if (running) return running;
    const pass = (async () => {
      if (await Project.hasLooseRows(userId)) {
        return (await Project.migrateToPersonal(userId)).project;
      }
      return Project.ensurePersonal(userId);
    })().finally(() => {
      personalPreparations.delete(userId);
    });
    personalPreparations.set(userId, pass);
    return pass;
  }

  /** Whether any table {@link migrateToPersonal} sweeps holds a loose row of the user. */
  static async hasLooseRows(userId: string): Promise<boolean> {
    const owner = userId.replace(/'/g, "''");
    const probes = PERSONAL_SWEEP_TABLES.map(
      (table) =>
        `EXISTS (SELECT 1 FROM ${table} WHERE user_id = '${owner}' AND ${LOOSE_ROW_SQL})`
    );
    const result = await executeRawQuery(
      `SELECT CASE WHEN ${probes.join(" OR ")} THEN 1 ELSE 0 END AS loose`
    );
    const value = (result.rows[0] as { loose?: unknown } | undefined)?.loose;
    return Number(value ?? 0) === 1;
  }

  /** Claim only loose legacy rows. Explicit project ids are never rewritten. */
  static async migrateToPersonal(
    userId: string
  ): Promise<PersonalMigrationReport> {
    const personal = await Project.ensurePersonal(userId);
    const owner = userId.replace(/'/g, "''");
    const target = personal.id.replace(/'/g, "''");
    let migrated = 0;
    // Restore the legacy project.thread_id association before claiming
    // remaining threads for Personal. Loose rows only, like every other
    // statement here: a thread already assigned to a project stays there even
    // when some project still names it as its own thread_id — that stale
    // pointer is not authority to move a row the user placed. Two projects
    // naming one thread is a broken legacy reference, so the oldest wins
    // rather than whichever row the engine reaches first.
    await executeRawWrite(
      `UPDATE nodetool_threads SET project_id = (` +
        `SELECT p.id FROM projects p WHERE p.thread_id = nodetool_threads.id ` +
        `AND p.user_id = nodetool_threads.user_id ` +
        `ORDER BY p.created_at, p.id LIMIT 1) ` +
        `WHERE user_id = '${owner}' AND ${LOOSE_ROW_SQL} AND EXISTS (` +
        `SELECT 1 FROM projects p WHERE p.thread_id = nodetool_threads.id ` +
        `AND p.user_id = nodetool_threads.user_id) RETURNING id`
    );
    // Runs created from an already-assigned workflow inherit that ownership.
    // Jobs without a project column were otherwise indistinguishable from
    // genuinely unassigned runs.
    await executeRawWrite(
      `UPDATE nodetool_jobs SET project_id = (` +
        `SELECT w.project_id FROM nodetool_workflows w ` +
        `WHERE w.id = nodetool_jobs.workflow_id AND w.user_id = nodetool_jobs.user_id) ` +
        `WHERE user_id = '${owner}' AND ${LOOSE_ROW_SQL} AND EXISTS (` +
        `SELECT 1 FROM nodetool_workflows w WHERE w.id = nodetool_jobs.workflow_id ` +
        `AND w.user_id = nodetool_jobs.user_id AND w.project_id <> 'default') RETURNING id`
    );
    const tables = PERSONAL_SWEEP_TABLES;
    const claimedIds: string[] = [];
    for (const table of tables) {
      const result = await executeRawWrite(
        `UPDATE ${table} SET project_id = '${target}' ` +
          `WHERE user_id = '${owner}' AND ${LOOSE_ROW_SQL} RETURNING id`
      );
      migrated += result.rows.length;
      for (const row of result.rows) {
        const id = (row as { id?: unknown }).id;
        if (typeof id === "string") claimedIds.push(id);
      }
    }
    // The library index files each item under its row's project. These
    // statements bypass the models, so the index is not told, and a moved
    // row keeps its source version, so a reconcile would not see it either.
    // Move the claimed rows' items with them, or every search scoped to
    // Personal, such as the References list, misses them.
    for (let i = 0; i < claimedIds.length; i += ID_CHUNK) {
      const list = claimedIds
        .slice(i, i + ID_CHUNK)
        .map((id) => `'${id.replace(/'/g, "''")}'`)
        .join(", ");
      await executeRawWrite(
        `UPDATE nodetool_search_items SET project_id = '${target}' ` +
          `WHERE user_id = '${owner}' AND ${LOOSE_ROW_SQL} ` +
          `AND resource_id IN (${list}) RETURNING id`
      );
    }
    // Dangling non-default ids are intentionally left in place. They need a
    // repair decision, and moving them would hide a broken legacy reference.
    let dangling = 0;
    for (const table of tables) {
      const result = await executeRawQuery(
        `SELECT COUNT(*) AS count FROM ${table} r ` +
          `WHERE r.user_id = '${owner}' AND r.project_id IS NOT NULL ` +
          `AND r.project_id <> 'default' AND r.project_id <> '${target}' ` +
          `AND NOT EXISTS (SELECT 1 FROM projects p ` +
          `WHERE p.id = r.project_id AND p.user_id = r.user_id)`
      );
      const rows = result.rows;
      const count = (rows[0] as { count?: unknown } | undefined)?.count;
      dangling += Number(count ?? 0);
    }
    return { project: personal, migrated, dangling };
  }

  static async findOwned(userId: string, id: string): Promise<Project | null> {
    const row = await Project.getForUser<Project>(userId, id);
    return row?.deleted_at ? null : row;
  }

  static async findOwnedIncludingDeleted(
    userId: string,
    id: string
  ): Promise<Project | null> {
    return Project.getForUser<Project>(userId, id);
  }

  static async tombstoneOwned(
    userId: string,
    id: string
  ): Promise<Project | null> {
    return changingAccess([{ kind: "project", id }], async () => {
      const row = await Project.findOwnedIncludingDeleted(userId, id);
      if (!row || row.kind === PERSONAL_PROJECT_KIND) return null;
      if (row.deleted_at) return row;
      const now = new Date().toISOString();
      const db = getPortableDb();
      const [updated] = await db
        .update(projects)
        .set({ deleted_at: now, archived_at: null, updated_at: now })
        .where(and(eq(projects.id, row.id), eq(projects.user_id, userId)))
        .returning();
      return updated ? new Project(updated) : null;
    });
  }

  /**
   * The statement that clears the tombstone of the owner's deleted project,
   * for a restore inside its restore period. It runs in the restore's
   * transaction and throws when the row is gone or not the owner's, which
   * rolls the restore back.
   */
  static *untombstoneSteps(
    tx: DbTransaction,
    userId: string,
    id: string
  ): Generator<TransactionStep, void, RetainedRows> {
    const updated = yield rowsOf(
      tx
        .update(projects)
        .set({ deleted_at: null, updated_at: new Date().toISOString() })
        .where(and(eq(projects.id, id), eq(projects.user_id, userId)))
        .returning({ id: projects.id })
    );
    if (updated.length === 0) throw new Error("The project row is gone");
  }

  /** Resolve a caller-supplied project without permitting cross-user writes. */
  static async requireOwned(userId: string, id: string): Promise<Project> {
    // Personal is created lazily, so a client that targets its own id before
    // anything has listed or saved to it (the Examples page) must not fail.
    if (id === `personal:${userId}`) return Project.ensurePersonal(userId);
    const project = await Project.findOwned(userId, id);
    if (!project) throw new Error("Project not found");
    return project;
  }

  /**
   * The project whose agent thread this is. A chat turn knows its thread, so
   * this is how a run learns which project the documents it creates belong to.
   */
  static async findByThread(
    userId: string,
    threadId: string
  ): Promise<Project | null> {
    const thread = await Thread.find(userId, threadId);
    if (thread && thread.project_id !== LOOSE_PROJECT_ID) {
      return Project.findOwned(userId, thread.project_id);
    }
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(projects)
      .where(
        and(eq(projects.user_id, userId), eq(projects.thread_id, threadId))
      )
      .limit(1);
    const row = rows[0];
    return row ? new Project(row as Record<string, unknown>) : null;
  }

  /**
   * Record `workspaceId` as the project's folder unless another caller already
   * recorded one.
   *
   * The write applies only while the column still holds `expected` (null, or
   * a row id that no longer exists), so two callers racing (a create and the
   * startup migration) settle on one folder. Answers the folder the project
   * ends up with, or null when the project is gone.
   */
  static async claimWorkspace(
    userId: string,
    id: string,
    workspaceId: string,
    expected: string | null = null
  ): Promise<string | null> {
    const db = getPortableDb();
    const rows = await db
      .update(projects)
      // `updated_at` is left alone: naming the folder is bookkeeping.
      .set({ workspace_id: workspaceId })
      .where(
        and(
          eq(projects.id, id),
          eq(projects.user_id, userId),
          expected === null
            ? isNull(projects.workspace_id)
            : eq(projects.workspace_id, expected)
        )
      )
      .returning();
    if (rows.length > 0) return workspaceId;
    const current = await Project.get<Project>(id);
    return current?.user_id === userId ? current.workspace_id : null;
  }

  /**
   * Live projects of every user, or of `userId` when given, that have no
   * folder yet, in creation order, starting after the `after` cursor.
   */
  static async listWithoutFolder(
    limit: number,
    after?: { created_at: string; id: string },
    userId?: string
  ): Promise<Project[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(projects)
      .where(
        and(
          isNull(projects.workspace_id),
          isNull(projects.deleted_at),
          userId === undefined ? undefined : eq(projects.user_id, userId),
          after
            ? or(
                gt(projects.created_at, after.created_at),
                and(
                  eq(projects.created_at, after.created_at),
                  gt(projects.id, after.id)
                )
              )
            : undefined
        )
      )
      .orderBy(projects.created_at, projects.id)
      .limit(limit);
    return rows.map((row) => new Project(row));
  }

  /**
   * Every live project of the user that has a folder, archived ones included.
   * Opening a folder as a project compares it with each of their folders.
   */
  static async listWithFolder(userId: string): Promise<Project[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.user_id, userId),
          isNull(projects.deleted_at),
          isNotNull(projects.workspace_id)
        )
      );
    return rows.map((row) => new Project(row));
  }

  static async listByUser(
    userId: string,
    limit = 100,
    archived = false
  ): Promise<Project[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.user_id, userId),
          isNull(projects.deleted_at),
          archived
            ? isNotNull(projects.archived_at)
            : isNull(projects.archived_at)
        )
      )
      .orderBy(desc(projects.updated_at))
      .limit(limit);
    return rows.map((r: Record<string, unknown>) => new Project(r));
  }

  /**
   * Create a project without ever rewriting a row that already exists.
   *
   * `save()` is an upsert, and the primary key is install-global with no
   * `(user_id, id)` uniqueness — so an id the caller supplies could otherwise
   * overwrite another user's project. This inserts and answers null on
   * conflict, leaving the existing row untouched for the caller to report.
   */
  static async insertNew(
    data: Record<string, unknown>
  ): Promise<Project | null> {
    const project = new Project(data);
    project.beforeSave();
    const db = getPortableDb();
    const rows = await db
      .insert(projects)
      .values({
        id: project.id,
        user_id: project.user_id,
        name: project.name,
        kind: project.kind,
        archived_at: project.archived_at,
        deleted_at: project.deleted_at,
        thread_id: project.thread_id,
        workspace_id: project.workspace_id,
        created_at: project.created_at,
        updated_at: project.updated_at
      })
      .onConflictDoNothing()
      .returning();
    const row = rows[0];
    if (!row) return null;
    const created = new Project(row as Record<string, unknown>);
    // `create()` notifies, and the websocket forwards that as the resource
    // event an open project list refreshes on.
    ModelObserver.notify(created, ModelChangeEvent.CREATED);
    return created;
  }

  /** Delete all project-owned rows and leave a tombstone for late run writes. */
  static async deleteOwned(userId: string, id: string): Promise<boolean> {
    return withTransaction(() =>
      changingAccess([{ kind: "project", id }], async () => {
        // `get` resolves a short resource id. Every write below must use the full
        // id, or it matches no row and the delete silently does nothing.
        const row = await Project.findOwnedIncludingDeleted(userId, id);
        if (!row) return false;
        if (row.kind === PERSONAL_PROJECT_KIND) return false;
        const projectId = row.id;
        const db = getPortableDb();
        const now = new Date().toISOString();
        await Project.tombstoneOwned(userId, projectId);

        // Mark active jobs before removing them. Their runner observes
        // cancellation, and the tombstone blocks delayed output writes.
        await db
          .update(jobs)
          .set({ status: "cancelled", finished_at: now, updated_at: now })
          .where(
            and(
              eq(jobs.user_id, userId),
              eq(jobs.project_id, projectId),
              notInArray(jobs.status, ["completed", "failed", "cancelled"])
            )
          );

        const owner = userId.replace(/'/g, "''");
        const project = projectId.replace(/'/g, "''");
        await executeRawWrite(
          `DELETE FROM nodetool_messages WHERE thread_id IN (SELECT id FROM nodetool_threads WHERE user_id = '${owner}' AND project_id = '${project}') RETURNING id`
        );
        await executeRawWrite(
          `DELETE FROM nodetool_memories WHERE user_id = '${owner}' AND thread_id IN (SELECT id FROM nodetool_threads WHERE user_id = '${owner}' AND project_id = '${project}') RETURNING id`
        );
        await removeProjectDependents(owner, project);
        // This mirrors the complete ownership inventory. Global credentials,
        // templates, and copies in other projects carry no matching project id.
        for (const table of [
          "storyboards",
          "scripts",
          "timeline_sequences",
          "image_documents",
          "applications",
          "js_scripts",
          "games",
          "nodetool_assets",
          "nodetool_workflows",
          "nodetool_threads",
          "nodetool_jobs",
          "nodetool_workspaces",
          "nodetool_predictions",
          // The blob cleanup deletes the objects no row names any more.
          "project_blobs",
          "project_workspace_hashes",
          "transfer_placements",
          ...(isDaemonDb() ? [] : ["recovery_copies"]),
          "transferred_conversations",
          "revision_set_files",
          "revision_set_workspace_files",
          "revision_set_entries",
          "revision_sets",
          // A local project's link to a cloud project goes with it.
          "cloud_receives",
          "cloud_sends",
          "cloud_link_files",
          "cloud_link_workspace_files",
          "cloud_link_documents",
          "cloud_links"
        ]) {
          await executeRawWrite(
            `DELETE FROM ${table} WHERE user_id = '${owner}' AND project_id = '${project}' RETURNING id`
          );
        }
        return true;
      })
    );
  }

  static async archiveOwned(
    userId: string,
    id: string
  ): Promise<Project | null> {
    return Project.updateOwned(userId, id, {
      archived_at: new Date().toISOString()
    });
  }

  static async restoreOwned(
    userId: string,
    id: string
  ): Promise<Project | null> {
    return Project.updateOwned(userId, id, { archived_at: null });
  }

  /**
   * The project's agent thread, created on first ask.
   *
   * The row is created here rather than left to the chat path, because the
   * project has to be able to name it before anyone has said anything. The
   * write claims the column only while it is still null, so two callers
   * racing settle on one thread and the loser's row is dropped rather than
   * left as a conversation nothing points at.
   */
  static async ensureThread(
    userId: string,
    id: string
  ): Promise<string | null> {
    const project = await Project.findOwned(userId, id);
    if (!project) return null;
    if (project.thread_id) return project.thread_id;

    const thread = await Thread.create<Thread>({
      user_id: userId,
      title: project.name,
      project_id: project.id
    });
    const db = getPortableDb();
    const rows = await db
      .update(projects)
      // `updated_at` is left alone: naming the thread is bookkeeping, not
      // work on the project, and the list orders by when it was last worked on.
      .set({ thread_id: thread.id })
      .where(
        and(
          eq(projects.id, project.id),
          eq(projects.user_id, userId),
          isNull(projects.thread_id)
        )
      )
      .returning();
    if (rows.length > 0) return thread.id;

    await thread.delete();
    const winner = await Project.findOwned(userId, id);
    return winner?.thread_id ?? null;
  }

  static async updateOwned(
    userId: string,
    id: string,
    fields: Partial<{
      name: string;
      kind: string;
      thread_id: string;
      archived_at: string | null;
    }>
  ): Promise<Project | null> {
    const existing = await Project.findOwned(userId, id);
    if (!existing) return null;
    // Personal is a permanent account space. Keep its marker immutable, and
    // do not let a named project be converted into the reserved kind.
    if (
      fields.kind !== undefined &&
      fields.kind !== existing.kind &&
      (existing.kind === PERSONAL_PROJECT_KIND ||
        fields.kind === PERSONAL_PROJECT_KIND)
    ) {
      return null;
    }
    const db = getPortableDb();
    const rows = await db
      .update(projects)
      .set({ ...fields, updated_at: new Date().toISOString() })
      .where(and(eq(projects.id, existing.id), eq(projects.user_id, userId)))
      .returning();
    const row = rows[0];
    return row ? new Project(row) : null;
  }
}
