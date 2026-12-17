/**
 * Keeping the library index in step with its source rows: the reconcile sweep
 * (D14 step 1) and the inline writes on create, save and delete (D4).
 *
 * The reconcile is the correctness mechanism. Change signals only shorten the
 * delay, because a raw Drizzle update produces none (R6).
 */

import { and, eq } from "drizzle-orm";
import { createLogger } from "@nodetool-ai/config";
import {
  Asset,
  getDatabase,
  getPortableDb,
  ModelChangeEvent,
  ModelObserver,
  searchItems,
  type DatabaseConnection,
  type DBModel
} from "@nodetool-ai/models";
import { SEARCH_RESOURCE_TYPES } from "@nodetool-ai/protocol";
import { EXTRACTOR_VERSION } from "./extract.js";
import {
  deleteIndexedItem,
  deleteItemsById,
  writeIndexedItem,
  writeExcludedItem
} from "./index-writer.js";
import { listProjectFiles } from "./project-files.js";
import {
  extractSources,
  listSourceVersions,
  liveProjectIds,
  RESOURCE_TYPE_BY_MODEL,
  type TableResourceType
} from "./sources.js";

const log = createLogger("nodetool.search.sync");

/** What one reconcile did. */
export interface ReconcileResult {
  indexed: number;
  excluded: number;
  removed: number;
  /** Items left for the indexer to extract. */
  pending: number;
}

function emptyResult(): ReconcileResult {
  return { indexed: 0, excluded: 0, removed: 0, pending: 0 };
}

let wakeIndexer: (() => void) | null = null;

/**
 * Called whenever a write leaves work for the indexer. The server points it
 * at the indexer child's IPC channel; the indexer itself points it at its own
 * wait.
 */
export function setLibraryIndexerWake(handler: (() => void) | null): void {
  wakeIndexer = handler;
}

/** Tell the indexer there is work, through whatever handler is set. */
export function wakeLibraryIndexer(): void {
  wakeIndexer?.();
}

/** Bring the items of some source rows up to date. Rows that are gone lose their items. */
async function syncRows(
  resourceType: TableResourceType,
  userId: string,
  rows: ReadonlyArray<{ id: string }>,
  result: ReconcileResult,
  priority = 0
): Promise<void> {
  const extracted = await extractSources(
    resourceType,
    userId,
    rows.map((row) => row.id)
  );
  for (const row of rows) {
    const item = extracted.get(row.id);
    if (item === undefined) {
      await deleteIndexedItem(userId, resourceType, row.id);
      result.removed += 1;
    } else if ("excluded" in item) {
      await writeExcludedItem(userId, resourceType, row.id, item.sourceVersion);
      result.excluded += 1;
    } else {
      const written = await writeIndexedItem(item, { priority });
      result.indexed += 1;
      if (written.pending) result.pending += 1;
    }
  }
}

/**
 * Compare every source row with its item, optionally for one owner. Rows with
 * no item, or whose item was built from another version or by another
 * extractor, are indexed again. Items whose source row is gone are removed.
 */
export async function reconcileLibraryIndex(
  options: { userId?: string } = {}
): Promise<ReconcileResult> {
  const result = emptyResult();
  const db = getPortableDb();
  for (const resourceType of SEARCH_RESOURCE_TYPES) {
    if (resourceType === "project_file") continue;
    // Items first, then sources: an item with no source in the later read
    // lost its source. Read the other way round, an item written inline for
    // a row created between the two reads would look orphaned and be deleted.
    const items = await db
      .select({
        id: searchItems.id,
        user_id: searchItems.user_id,
        resource_id: searchItems.resource_id,
        source_version: searchItems.source_version,
        extractor_version: searchItems.extractor_version
      })
      .from(searchItems)
      .where(
        and(
          eq(searchItems.resource_type, resourceType),
          options.userId ? eq(searchItems.user_id, options.userId) : undefined
        )
      );
    const sources = await listSourceVersions(resourceType, options.userId);
    const itemByKey = new Map(items.map((item) => [`${item.user_id}\u0000${item.resource_id}`, item]));

    const staleByUser = new Map<string, Array<{ id: string; version: string }>>();
    for (const source of sources) {
      const key = `${source.userId}\u0000${source.id}`;
      const item = itemByKey.get(key);
      itemByKey.delete(key);
      if (
        item &&
        item.source_version === source.version &&
        item.extractor_version === EXTRACTOR_VERSION
      ) {
        continue;
      }
      const list = staleByUser.get(source.userId) ?? [];
      list.push({ id: source.id, version: source.version });
      staleByUser.set(source.userId, list);
    }

    // What is left in the map has no source row.
    const orphans = [...itemByKey.values()].map((item) => item.id);
    await deleteItemsById(orphans);
    result.removed += orphans.length;

    for (const [userId, rows] of staleByUser) {
      for (let start = 0; start < rows.length; start += 200) {
        await syncRows(resourceType, userId, rows.slice(start, start + 200), result);
      }
    }
  }
  await reconcileProjectFiles(options.userId, result);
  if (result.pending > 0) wakeIndexer?.();
  return result;
}

/**
 * Bring the items of project folder files up to date (F13). Runs only where a
 * folder source is installed. Items of a project whose folder could not be
 * read are kept, so a disconnected drive does not empty the index.
 */
async function reconcileProjectFiles(userId: string | undefined, result: ReconcileResult): Promise<void> {
  await removeProjectFilesOfGoneProjects(userId, result);
  const listed = await listProjectFiles(userId);
  if (!listed) return;
  const items = await getPortableDb()
    .select({
      id: searchItems.id,
      user_id: searchItems.user_id,
      project_id: searchItems.project_id,
      resource_id: searchItems.resource_id,
      source_version: searchItems.source_version,
      extractor_version: searchItems.extractor_version
    })
    .from(searchItems)
    .where(
      and(
        eq(searchItems.resource_type, "project_file"),
        userId ? eq(searchItems.user_id, userId) : undefined
      )
    );
  const orphans: string[] = [];
  const current = new Set<string>();
  for (const item of items) {
    const key = `${item.user_id}\u0000${item.resource_id}`;
    const file = listed.files.get(key);
    if (!file) {
      if (listed.reachable.has(`${item.user_id}\u0000${item.project_id}`)) orphans.push(item.id);
      continue;
    }
    if (item.source_version === file.sourceVersion && item.extractor_version === EXTRACTOR_VERSION) {
      current.add(key);
    }
  }
  await deleteItemsById(orphans);
  result.removed += orphans.length;
  // A source may still list a project deleted since: its files are not indexed.
  const projectsByUser = new Map<string, Set<string>>();
  for (const file of listed.files.values()) {
    const set = projectsByUser.get(file.userId) ?? new Set<string>();
    set.add(file.projectId);
    projectsByUser.set(file.userId, set);
  }
  const liveByUser = new Map<string, Set<string>>();
  for (const [owner, projectIds] of projectsByUser) {
    liveByUser.set(owner, await liveProjectIds(owner, [...projectIds]));
  }
  for (const [key, file] of listed.files) {
    if (current.has(key) || !liveByUser.get(file.userId)?.has(file.projectId)) continue;
    const written = await writeIndexedItem(file);
    result.indexed += 1;
    if (written.pending) result.pending += 1;
  }
}

/**
 * Remove the folder-file items of projects that are deleted or gone. Runs in
 * every host, with or without a folder source: a deleted project's folder is
 * never listed again, so the listing alone would keep its items forever.
 */
async function removeProjectFilesOfGoneProjects(
  userId: string | undefined,
  result: ReconcileResult
): Promise<void> {
  const items = await getPortableDb()
    .select({ id: searchItems.id, user_id: searchItems.user_id, project_id: searchItems.project_id })
    .from(searchItems)
    .where(
      and(
        eq(searchItems.resource_type, "project_file"),
        userId ? eq(searchItems.user_id, userId) : undefined
      )
    );
  const byUser = new Map<string, typeof items>();
  for (const item of items) byUser.set(item.user_id, [...(byUser.get(item.user_id) ?? []), item]);
  const gone: string[] = [];
  for (const [owner, owned] of byUser) {
    const live = await liveProjectIds(owner, owned.map((item) => item.project_id));
    for (const item of owned) if (!live.has(item.project_id)) gone.push(item.id);
  }
  await deleteItemsById(gone);
  result.removed += gone.length;
}

// ── Inline writes ────────────────────────────────────────────────────

interface PendingWrite {
  resourceType: TableResourceType;
  userId: string;
  id: string;
  deleted: boolean;
  /** An asset folder: its descendants show its name in their folder path. */
  folder: boolean;
}

const pending = new Map<string, PendingWrite>();
let flushing: Promise<void> | null = null;

function fieldOf(instance: DBModel, key: string): unknown {
  return (instance as unknown as Record<string, unknown>)[key];
}

const onModelChange = (instance: DBModel, event: ModelChangeEvent): void => {
  const resourceType = RESOURCE_TYPE_BY_MODEL[instance.constructor.name];
  if (!resourceType) return;
  const id = fieldOf(instance, "id");
  const userId = fieldOf(instance, "user_id");
  if (typeof id !== "string" || typeof userId !== "string") return;
  pending.set(`${resourceType}\u0000${id}`, {
    resourceType,
    userId,
    id,
    deleted: event === ModelChangeEvent.DELETED,
    folder: resourceType === "asset" && fieldOf(instance, "content_type") === "folder"
  });
  scheduleFlush();
};

function scheduleFlush(): void {
  if (flushing) return;
  flushing = new Promise<void>((resolve) => setImmediate(resolve))
    .then(drainPending)
    .finally(() => {
      flushing = null;
      if (pending.size > 0) scheduleFlush();
    });
}

/**
 * Write the queued changes one at a time. A failed write is logged and left
 * for the reconcile, which finds the item out of date.
 */
async function drainPending(): Promise<void> {
  const writes = [...pending.values()];
  pending.clear();
  for (const write of writes) {
    try {
      if (write.deleted) {
        await deleteIndexedItem(write.userId, write.resourceType, write.id);
      } else if (write.folder) {
        await resyncFolderDescendants(write.userId, write.id);
      } else {
        // A person's own change goes ahead of backfill (D14).
        const result = emptyResult();
        await syncRows(write.resourceType, write.userId, [{ id: write.id }], result, 2);
        if (result.pending > 0) wakeIndexer?.();
      }
    } catch (error) {
      log.warn("Library index write failed; the reconcile will retry it", {
        resource_type: write.resourceType,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
}

/** Page size when walking folder children for descendant re-indexing. */
const DESCENDANT_PAGE_SIZE = 1000;

/**
 * Re-extract every asset under a folder. A rename or move of the folder
 * changes the folder path of each of them without touching their own rows.
 */
async function resyncFolderDescendants(userId: string, folderId: string): Promise<void> {
  const folder = await Asset.find(userId, folderId);
  if (!folder) return;
  const visited = new Set<string>();
  const queue: string[] = [folderId];
  const pendingIds: string[] = [];
  const counts = emptyResult();

  const flushBatch = async (): Promise<void> => {
    if (pendingIds.length === 0) return;
    const batch = pendingIds.splice(0, pendingIds.length);
    await syncRows(
      "asset",
      userId,
      batch.map((id) => ({ id })),
      counts
    );
  };

  while (queue.length > 0) {
    const currentFolderId = queue.shift()!;
    if (visited.has(currentFolderId)) continue;
    visited.add(currentFolderId);
    const seenCursors = new Set<string>();
    let startKey: string | undefined;
    for (;;) {
      const [children, nextCursor] = await Asset.paginate(userId, {
        parentId: currentFolderId,
        limit: DESCENDANT_PAGE_SIZE,
        startKey
      });
      for (const child of children) {
        if (child.content_type === "folder") {
          if (!visited.has(child.id)) queue.push(child.id);
        } else {
          pendingIds.push(child.id);
          if (pendingIds.length >= 200) {
            await flushBatch();
          }
        }
      }
      if (!nextCursor || seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      startKey = nextCursor;
    }
  }
  await flushBatch();
  if (counts.pending > 0) wakeIndexer?.();
}

/** Wait until the inline writes queued so far are in the index. */
export async function flushLibraryIndexWrites(): Promise<void> {
  while (flushing) await flushing;
}

/**
 * Index assets and documents as they are created, saved and deleted.
 * Idempotent: a test database setup that clears `ModelObserver` can call it
 * again.
 */
export function startLibraryIndexWrites(): void {
  ModelObserver.unsubscribe(onModelChange);
  ModelObserver.subscribe(onModelChange);
}

export function stopLibraryIndexWrites(): void {
  ModelObserver.unsubscribe(onModelChange);
}

// ── Reconcile before a query ─────────────────────────────────────────

/** How long a per-owner reconcile stays fresh for queries. */
const OWNER_RECONCILE_TTL_MS = 60_000;

const reconciledAt = new WeakMap<DatabaseConnection, Map<string, number>>();
const inFlight = new Map<string, Promise<void>>();
/** Set by a host whose indexer or sweep reconciles the index on its own. */
let maintained = false;

/**
 * Declare that this host keeps the index current with its own reconcile, as
 * the server does with the indexer process or its sweep. Queries then never
 * reconcile, so a search costs one index query however large the library.
 */
export function setLibraryIndexMaintained(value: boolean): void {
  maintained = value;
}

/**
 * Make sure one owner's items are current before a query. In a maintained
 * host this only flushes the inline writes. A host that runs no sweep, such
 * as the CLI, reconciles the owner first, cached per connection and owner for
 * a minute; the inline writes cover changes made in this process meanwhile.
 */
export async function ensureLibraryIndexed(userId: string): Promise<void> {
  startLibraryIndexWrites();
  await flushLibraryIndexWrites();
  if (maintained) return;
  const connection = getDatabase();
  const owners = reconciledAt.get(connection) ?? new Map<string, number>();
  reconciledAt.set(connection, owners);
  const last = owners.get(userId);
  if (last !== undefined && Date.now() - last < OWNER_RECONCILE_TTL_MS) return;
  // Concurrent queries for one owner share one reconcile.
  let running = inFlight.get(userId);
  if (!running) {
    running = reconcileLibraryIndex({ userId })
      .then(() => {
        owners.set(userId, Date.now());
      })
      .finally(() => inFlight.delete(userId));
    inFlight.set(userId, running);
  }
  await running;
}
