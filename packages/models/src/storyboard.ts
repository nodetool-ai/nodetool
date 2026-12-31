import { eq, desc, and, sql } from "drizzle-orm";
import { projectScopeCondition } from "./project-scope.js";
import { boardEntityIdsWithShots } from "@nodetool-ai/protocol";
import type {
  CreativeContext,
  Screenplay,
  Shot,
  StoryboardBeat
} from "@nodetool-ai/protocol";
import type { StoryboardSetupStage } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  DBModel,
  ModelChangeEvent,
  ModelChangeMeta,
  ModelObserver,
  createTimeOrderedUuid
} from "./base-model.js";
import { getPortableDb, getDbType, withTransaction } from "./db-runtime.js";
import { storyboards } from "./schema/storyboards.js";
import { removeDocumentSharing } from "./document-sharing.js";
import {
  DocumentFileBinding,
  etagWithoutFileState,
  type DocumentFileFields
} from "./document-file-binding.js";
import {
  DocumentMutations,
  recordLegacySaveInTx,
  removeDocumentLiveHistory
} from "./document-mutations.js";
import type {
  DocumentFileLocation,
  DocumentFileSync
} from "./document-file-sync.js";
import { changingAccess } from "./access-epoch.js";

/**
 * The persisted storyboard payload: everything the web board carries except
 * identity/timestamps (columns) and transient UI state (active shot).
 */
export interface StoryboardDocument {
  screenplay: Screenplay | null;
  shots: Shot[];
  brief: string;
  style: string;
  creative_context?: CreativeContext;
  /** Library entity (asset) ids applied to the board's shot prompts. */
  entityIds: string[];
  look_preset_ids?: string[];
  aspectRatio: string;
  /** Where the board sits in guided setup. Rows written before it read "done". */
  setupStage: StoryboardSetupStage;
  /** Genre lives on the board, not the screenplay: it is picked before one exists. */
  genre: string;
  /** Model selections; loosely typed — validated by the router schemas. */
  directorModel: Record<string, unknown> | null;
  imageModel: Record<string, unknown> | null;
  videoModel: Record<string, unknown> | null;
  /** Ordered beat sheet planning pacing and entity continuity. */
  beats?: StoryboardBeat[];
  /** Board this one was recast from. Absent on a board authored directly. */
  templateId?: string | null;
  /** Canonical substitution mapping, so a re-run finds the copy it made. */
  recastKey?: string | null;
}

export interface StoryboardResponse {
  id: string;
  projectId: string;
  name: string;
  document: StoryboardDocument;
  timelineId?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * One row as a board *listing* needs it: identity, name, and how many shots it
 * holds. Everything else in the row is the `document` column, which carries the
 * whole board — screenplay, every shot, every take. A listing that selects it
 * reads (and JSON-parses) megabytes to print a number, so the count is asked of
 * the database instead. See {@link Storyboard.listSummaries}.
 */
export interface StoryboardSummary {
  id: string;
  projectId: string;
  name: string;
  shotCount: number;
  updatedAt: string;
}

export class StoryboardConflictError extends Error {
  constructor(id: string) {
    super(`Storyboard ${id} was modified concurrently`);
    this.name = "StoryboardConflictError";
  }
}

export const emptyStoryboardDocument = (): StoryboardDocument => ({
  screenplay: null,
  shots: [],
  brief: "",
  style: "",
  entityIds: [],
  aspectRatio: "16:9",
  setupStage: "done",
  genre: "",
  directorModel: null,
  imageModel: null,
  videoModel: null
});

function assertValidDocument(doc: StoryboardDocument): void {
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.shots)) {
    throw new Error("storyboard document must contain a shots array");
  }
}

let lastUpdatedAtMs = 0;

function nextUpdatedAtAfter(previous: string): string {
  const nowMs = Date.now();
  const previousMs = Date.parse(previous);
  const nextMs = Math.max(
    nowMs,
    Number.isFinite(previousMs) ? previousMs + 1 : nowMs,
    lastUpdatedAtMs + 1
  );
  lastUpdatedAtMs = nextMs;
  return new Date(nextMs).toISOString();
}

export class Storyboard extends DBModel {
  static override table = storyboards;

  declare id: string;
  declare user_id: string;
  declare project_id: string;
  declare name: string;
  declare document: string;
  declare timeline_id: string | null;
  declare created_at: string;
  declare revision: number;
  /** The storyboard's file, relative to its project's folder. */
  declare file_path: string | null;
  /**
   * SHA-256 of the file as NodeTool last wrote or imported it. A file with
   * another hash holds an edit NodeTool has not seen.
   */
  declare file_hash: string | null;
  /** What the last reconcile found wrong with the file, or null. */
  declare file_error: string | null;
  declare updated_at: string;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.project_id ??= "default";
    this.name ??= "Untitled storyboard";
    this.document ??= JSON.stringify(emptyStoryboardDocument());
    this.timeline_id ??= null;
    this.created_at ??= now;
    this.revision ??= 0;
    this.file_path ??= null;
    this.file_hash ??= null;
    this.file_error ??= null;
    this.updated_at ??= now;
    storyboardFiles.remember(this);
  }

  /** The etag of the storyboard, without the state of its file. */
  override getEtag(): string {
    return etagWithoutFileState(this.toRow());
  }

  /** Every create and save of a storyboard row writes its file afterwards. */
  protected override async persist(event: ModelChangeEvent): Promise<this> {
    const previous = await storyboardFiles.beforePersist(this);
    await super.persist(event);
    await this.syncFile(previous);
    return this;
  }

  override async delete(): Promise<void> {
    await storyboardFiles.deleting(this, async () => {
      await withTransaction(async () => {
        await getPortableDb()
          .delete(storyboards)
          .where(eq(storyboards.id, this.id));
        await DocumentMutations.removeDocument("storyboard", this.id);
        await removeDocumentLiveHistory("storyboard", this.id);
      });
      ModelObserver.notify(this, ModelChangeEvent.DELETED);
      return this;
    });
  }

  /**
   * Write the file of this row, which a caller just wrote without `save()`.
   * `previous` is the file the row had in the project it left, if it moved.
   */
  async syncFile(previous: DocumentFileLocation | null = null): Promise<void> {
    await storyboardFiles.saved(this, previous);
  }

  /** Record the file state without touching `updated_at` or `revision`. */
  static setFileState(id: string, state: DocumentFileFields): Promise<void> {
    return storyboardFiles.setFileState(id, state);
  }

  /** Whether a storyboard of any user has exactly this ID. */
  static existsExactly(id: string): Promise<boolean> {
    return storyboardFiles.existsExactly(id);
  }

  /** The storyboards whose files belong in the folder of `projectIds`. */
  static listForProjects(
    userId: string,
    projectIds: readonly string[]
  ): Promise<Storyboard[]> {
    return storyboardFiles.listForProjects(userId, projectIds);
  }

  /** The projects that hold a storyboard whose file was never written. */
  static projectsWithUnwrittenFiles(
    userId?: string
  ): Promise<Array<{ user_id: string; project_id: string; count: number }>> {
    return storyboardFiles.projectsWithUnwrittenFiles(userId);
  }

  /**
   * Insert a storyboard only when no row has its ID. Returns null when a row
   * with that ID exists, which is left exactly as it is, whoever owns it.
   */
  static async insertNew(
    data: Record<string, unknown>
  ): Promise<Storyboard | null> {
    const board = new Storyboard(data);
    board.beforeSave();
    return storyboardFiles.insertNew(board);
  }

  /**
   * Point a storyboard the caller owns at `projectId` and take its file
   * along. Returns false when the caller owns no such storyboard.
   */
  static moveToProject(
    userId: string,
    id: string,
    projectId: string
  ): Promise<boolean> {
    return storyboardFiles.moveToProject(userId, id, projectId);
  }

  override beforeSave(): void {
    this.updated_at = nextUpdatedAtAfter(this.updated_at);
    // Resource refs carry this; every write must move it forward.
    this.revision = (this.revision ?? 0) + 1;
    assertValidDocument(JSON.parse(this.document) as StoryboardDocument);
  }

  toDocument(): StoryboardDocument {
    const doc = JSON.parse(this.document) as StoryboardDocument;
    // Rows persisted before these fields existed lack them.
    doc.screenplay ??= null;
    doc.shots ??= [];
    doc.brief ??= "";
    doc.style ??= "";
    doc.entityIds ??= [];
    doc.look_preset_ids ??= [];
    doc.aspectRatio ??= "16:9";
    doc.setupStage ??= "done";
    doc.genre ??= "";
    doc.directorModel ??= null;
    doc.imageModel ??= null;
    doc.videoModel ??= null;
    if (doc.screenplay) {
      doc.screenplay.shots = doc.shots;
      const shotIds = new Set(doc.shots.map((shot) => shot.id));
      const motionDesign = doc.screenplay.motion_design;
      if (motionDesign) {
        if (Array.isArray(motionDesign.transitions)) {
          motionDesign.transitions = motionDesign.transitions.filter(
            (t) => shotIds.has(t.from_shot_id) && shotIds.has(t.to_shot_id)
          );
        }
        if (Array.isArray(motionDesign.continuities)) {
          motionDesign.continuities = motionDesign.continuities
            .map((c) => ({
              ...c,
              shot_ids: c.shot_ids.filter((id) => shotIds.has(id))
            }))
            .filter((c) => c.id.trim().length > 0 && c.shot_ids.length > 0);
        }
      }
    }
    // A shot can name an entity the board was never cast with — agents write
    // shots one at a time and forget the board. Reconcile on read so the cast
    // holds everything the shots reference.
    doc.entityIds = [...boardEntityIdsWithShots(doc.entityIds, doc.shots)];
    return doc;
  }

  toResponse(): StoryboardResponse {
    return {
      id: this.id,
      projectId: this.project_id,
      name: this.name,
      document: this.toDocument(),
      timelineId: this.timeline_id ?? undefined,
      createdAt: this.created_at,
      updatedAt: this.updated_at
    };
  }

  /**
   * Delete a storyboard the caller owns, and everything that hung off it.
   *
   * The ownership test lives here rather than in each caller because there are
   * two of them — the tRPC route and the sandbox's `delete_storyboard`
   * capability — and a delete is not a place for two copies of one rule.
   * Missing and not-yours are the same answer, so a caller cannot probe ids.
   */
  static async deleteOwned(userId: string, id: string): Promise<boolean> {
    const row = await Storyboard.getForUser<Storyboard>(userId, id);
    if (!row) return false;
    return changingAccess([{ kind: "storyboard", id: row.id }], async () => {
      await row.delete();
      await removeDocumentSharing("storyboard", row.id);
      return true;
    });
  }

  static async findById(id: string): Promise<Storyboard | null> {
    return Storyboard.get<Storyboard>(id);
  }

  static async listByUser(userId: string, limit = 50): Promise<Storyboard[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(storyboards)
      .where(eq(storyboards.user_id, userId))
      .orderBy(desc(storyboards.updated_at))
      .limit(limit);
    return rows.map((r: Record<string, unknown>) => new Storyboard(r));
  }

  /**
   * The board this owner already derived from `templateId` for `recastKey`.
   *
   * `RecastStoryboard` reuses its previous copy rather than deriving — and
   * re-rendering — a second one, and it used to find that copy by scanning
   * {@link listByProject}, which answers with a window of the most recently
   * updated rows. A catalog batch larger than the window lost sight of its own
   * copies and paid for them again every pass, so the two identity fields are
   * asked of the database instead.
   *
   * They live inside the `document` JSON rather than in columns of their own,
   * so the predicate is written per dialect: SQLite reads them with
   * `json_extract`, PostgreSQL with `->>` over the same text column.
   */
  static async findRecast(args: {
    userId: string;
    projectId?: string;
    templateId: string;
    recastKey: string;
  }): Promise<Storyboard | null> {
    const db = getPortableDb();
    const postgres = getDbType() === "postgres";
    const templateId = postgres
      ? sql`(${storyboards.document}::json ->> 'templateId')`
      : sql`json_extract(${storyboards.document}, '$.templateId')`;
    const recastKey = postgres
      ? sql`(${storyboards.document}::json ->> 'recastKey')`
      : sql`json_extract(${storyboards.document}, '$.recastKey')`;
    const rows = await db
      .select()
      .from(storyboards)
      .where(
        and(
          eq(storyboards.user_id, args.userId),
          args.projectId
            ? projectScopeCondition(storyboards.project_id, args.userId, args.projectId)
            : undefined,
          eq(templateId, args.templateId),
          eq(recastKey, args.recastKey)
        )
      )
      .orderBy(desc(storyboards.updated_at))
      .limit(1);
    const row = rows[0];
    return row ? new Storyboard(row as Record<string, unknown>) : null;
  }

  /**
   * The boards a listing shows, without reading any of their documents.
   *
   * `document` holds the entire board, so `listByUser(...).map(b =>
   * b.toDocument().shots.length)` pulls every shot, take and prompt of every
   * board out of the database and parses it — to print a shot count. The count
   * is a property of the stored JSON, so it is computed there — written per
   * dialect, like {@link Storyboard.findRecast}: `json_array_length` over a
   * path in SQLite, over the cast text column in PostgreSQL. A document whose
   * `shots` is missing or not an array counts 0 rather than failing the whole
   * listing.
   */
  static async listSummaries(args: {
    userId: string;
    projectId?: string;
    limit?: number;
  }): Promise<StoryboardSummary[]> {
    const db = getPortableDb();
    const postgres = getDbType() === "postgres";
    const shots = postgres
      ? sql<number>`CASE WHEN json_typeof((${storyboards.document}::json) -> 'shots') = 'array' THEN json_array_length((${storyboards.document}::json) -> 'shots') ELSE 0 END`
      : sql<number>`COALESCE(json_array_length(${storyboards.document}, '$.shots'), 0)`;
    const rows = await db
      .select({
        id: storyboards.id,
        project_id: storyboards.project_id,
        name: storyboards.name,
        shot_count: shots,
        updated_at: storyboards.updated_at
      })
      .from(storyboards)
      .where(
        and(
          eq(storyboards.user_id, args.userId),
          args.projectId
            ? projectScopeCondition(storyboards.project_id, args.userId, args.projectId)
            : undefined
        )
      )
      .orderBy(desc(storyboards.updated_at))
      .limit(args.limit ?? 50);
    return rows.map((row: Record<string, unknown>) => ({
      id: row.id as string,
      projectId: row.project_id as string,
      name: row.name as string,
      shotCount: Number(row.shot_count ?? 0),
      updatedAt: row.updated_at as string
    }));
  }

  static async listByProject(
    projectId: string,
    userId: string,
    limit = 50
  ): Promise<Storyboard[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(storyboards)
      .where(
        and(
          eq(storyboards.project_id, projectId),
          eq(storyboards.user_id, userId)
        )
      )
      .orderBy(desc(storyboards.updated_at))
      .limit(limit);
    return rows.map((r: Record<string, unknown>) => new Storyboard(r));
  }

  /**
   * Atomic compare-and-swap save. Applies only when the row's `updated_at`
   * still equals `expectedUpdatedAt`; returns null on conflict so the caller
   * reports it instead of clobbering a concurrent write.
   */
  static async updateFieldsIfUnchanged(
    id: string,
    expectedUpdatedAt: string,
    fields: Partial<{
      name: string;
      document: string;
      timeline_id: string | null;
    }>,
    meta?: ModelChangeMeta
  ): Promise<Storyboard | null> {
    if (fields.document !== undefined) {
      assertValidDocument(JSON.parse(fields.document) as StoryboardDocument);
    }
    const now = nextUpdatedAtAfter(expectedUpdatedAt);
    const row = await withTransaction(async () => {
      const db = getPortableDb();
      const rows = await db
        .update(storyboards)
        .set({ ...fields, revision: sql`${storyboards.revision} + 1`, updated_at: now })
        .where(
          and(
            eq(storyboards.id, id),
            eq(storyboards.updated_at, expectedUpdatedAt)
          )
        )
        .returning();
      const writtenRow = rows[0];
      if (!writtenRow) return null;
      const nextRev = writtenRow.revision ?? 1;
      await recordLegacySaveInTx({
        kind: "storyboard",
        documentId: id,
        ownerUserId: writtenRow.user_id,
        projectId: writtenRow.project_id,
        beforeRevision: Math.max(0, nextRev - 1),
        nextRevision: nextRev,
        actorInstance: meta?.writerInstance ?? "",
        updatedAt: writtenRow.updated_at
      });
      return writtenRow;
    });
    if (!row) return null;

    const updated = new Storyboard(row);
    await updated.syncFile();
    ModelObserver.notify(updated, ModelChangeEvent.UPDATED, meta);
    return updated;
  }
}

const storyboardFiles = new DocumentFileBinding<Storyboard>(
  storyboards,
  (row) => new Storyboard(row)
);

/**
 * Install what writes a storyboard's file in its project folder after the
 * row is saved, and deletes it after the row is deleted. See
 * {@link DocumentFileSync}.
 */
export function setStoryboardFileSync(
  sync: DocumentFileSync<Storyboard> | null
): void {
  storyboardFiles.sync = sync;
}
