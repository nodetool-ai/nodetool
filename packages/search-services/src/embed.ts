/**
 * The embed step of the indexer (docs/plans/library-search.md, D14.3): give
 * every chunk a vector in the configured space. A chunk whose
 * `embedding_space` differs is embedded again, so a model change rebuilds the
 * index in the background and resumes where it stopped (D11). When an owner
 * has no chunk left outside the new space, the old collections are dropped.
 */

import { randomUUID } from "node:crypto";
import { and, eq, gte, inArray, isNotNull, isNull, like, lt, ne, notInArray, or, sql, sum } from "drizzle-orm";
import { createLogger } from "@nodetool-ai/config";
import { getPortableDb, predictions, searchChunks, searchItems } from "@nodetool-ai/models";
import {
  dropLibraryCollections,
  embeddingDailySpendLimit,
  excludedEmbeddingProjects,
  IN_PROCESS_EMBEDDING_PROVIDERS,
  imageVectorId,
  libraryCollection,
  libraryEmbedder,
  libraryEmbeddingSpace,
  LIBRARY_PARTITION_KEY,
  normalize,
  removeChunkVectors,
  type EmbeddingSpace
} from "./semantic.js";
import { acquireSearchLease, claimItems, releaseItemClaims, releaseSearchLease } from "./leases.js";

const log = createLogger("nodetool.search.embed");

/** Chunks embedded in one provider call. */
export const EMBED_BATCH_SIZE = 32;
/** Job id prefix of hosted embedding calls, so their cost can be summed. */
export const EMBED_JOB_PREFIX = "library-search-";
/** How long an embed claim holds an item, and the budget lease a paid call. */
export const EMBED_LEASE_MS = 5 * 60 * 1000;
/** The lease a process holds while it checks the day's hosted spend and makes the paid call. */
export const EMBED_BUDGET_LEASE = "library-embedding-budget";
/**
 * The most characters of one chunk sent to the model. Body passages are far
 * shorter, but a prompt, description, caption or transcript chunk is stored
 * whole, and a hosted model rejects a whole call over one input past its
 * limit. The chunk keeps its full text for search by words.
 */
export const EMBED_TEXT_MAX_CHARS = 4000;
/** Passes a chunk may fail in, while its neighbours embed, before it is set aside. */
export const EMBED_CHUNK_ATTEMPTS = 3;

/**
 * How often the model refused each chunk on its own while it accepted other
 * chunks of the same batch, by `space|chunk id`. Kept in memory: a restart
 * only delays setting a chunk aside.
 */
const chunkFailures = new Map<string, number>();

export interface EmbedPass {
  embedded: number;
  /**
   * Owners whose provider call failed in this pass. Their chunks wait for
   * the next pass, and the other owners' chunks go ahead meanwhile.
   */
  failed?: number;
  /**
   * Why the pass stopped early, if it did: the daily spend limit is reached,
   * or another indexer holds the budget lease for its paid call.
   */
  stopped?: "spend_limit" | "budget_busy";
  /**
   * Chunks set aside in this pass: the model refused each one on its own
   * `EMBED_CHUNK_ATTEMPTS` times. They stay searchable by words and are tried
   * again when their text or the model changes.
   */
  parked?: number;
}

/** Chunks of `userId` (or every owner) that lack a vector in `space`, outside excluded projects. */
function unembeddedCondition(
  space: EmbeddingSpace,
  excluded: readonly string[],
  userId?: string,
  skippedOwners: readonly string[] = [],
  skippedChunks: readonly string[] = []
) {
  const parts = [
    ne(searchItems.state, "excluded"),
    or(isNull(searchChunks.embedding_space), ne(searchChunks.embedding_space, space.id))
  ];
  if (excluded.length > 0) parts.push(notInArray(searchItems.project_id, [...excluded]));
  if (userId) parts.push(eq(searchItems.user_id, userId));
  if (skippedOwners.length > 0) parts.push(notInArray(searchItems.user_id, [...skippedOwners]));
  if (skippedChunks.length > 0) parts.push(notInArray(searchChunks.id, [...skippedChunks]));
  return and(...parts);
}

/** How many of an owner's chunks still need a vector in `space`. */
export async function unembeddedChunkCount(userId: string, space: EmbeddingSpace): Promise<number> {
  const excluded = await excludedEmbeddingProjects();
  const [row] = await getPortableDb()
    .select({ n: sql<number>`COUNT(*)` })
    .from(searchChunks)
    .innerJoin(searchItems, eq(searchItems.id, searchChunks.item_id))
    .where(unembeddedCondition(space, excluded, userId));
  return Number(row?.n ?? 0);
}

/** US dollars hosted library search calls (embedding, captions, transcripts) cost since midnight UTC. */
export async function spentToday(): Promise<number> {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  const [row] = await getPortableDb()
    .select({ total: sum(predictions.cost) })
    .from(predictions)
    .where(and(like(predictions.job_id, `${EMBED_JOB_PREFIX}%`), gte(predictions.created_at, midnight.toISOString())));
  return Number(row?.total ?? 0);
}

/** The text a chunk is embedded as: its item title gives a short passage its subject. */
function embeddingText(title: string, field: string, text: string): string {
  const full = field === "title" ? text : `${title}\n\n${text}`;
  return full.length > EMBED_TEXT_MAX_CHARS ? full.slice(0, EMBED_TEXT_MAX_CHARS) : full;
}

/**
 * Remove the vectors of chunks in projects that are now excluded, so their
 * text stops answering queries by meaning (D27).
 */
async function dropExcludedVectors(excluded: readonly string[]): Promise<void> {
  if (excluded.length === 0) return;
  const rows = await getPortableDb()
    .select({ id: searchChunks.id, userId: searchItems.user_id })
    .from(searchChunks)
    .innerJoin(searchItems, eq(searchItems.id, searchChunks.item_id))
    .where(and(inArray(searchItems.project_id, [...excluded]), isNotNull(searchChunks.embedding_space)));
  const byUser = new Map<string, string[]>();
  for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.id]);
  for (const [userId, ids] of byUser) {
    await removeChunkVectors(userId, ids);
    for (let start = 0; start < ids.length; start += 500) {
      await getPortableDb()
        .update(searchChunks)
        .set({ embedding_space: null })
        .where(inArray(searchChunks.id, ids.slice(start, start + 500)));
    }
  }
}

/**
 * Embed chunks that lack a vector in the configured space, newest and
 * highest-priority items first, until none are left or `limit` chunks were
 * embedded. Does nothing without a configured space and an embedder.
 *
 * Each batch claims its items first. A hosted model is called only while
 * this process holds the budget lease, after checking the day's spend under
 * it, so concurrent indexers cannot together spend past the limit.
 *
 * A failed call is tried again one chunk at a time. When no chunk goes
 * through, the owner is skipped for the rest of the pass, so one owner whose
 * key is missing does not stop every other owner's chunks behind it. When
 * some do, the model refused the others for what they hold: such a chunk is
 * left out of this pass, and set aside after `EMBED_CHUNK_ATTEMPTS` passes, so
 * it does not hold back the chunks behind it or the switch to a new space.
 * The pass throws only when it embedded nothing and a call failed.
 */
export async function runEmbedPass(
  options: { limit?: number; batchSize?: number; signal?: AbortSignal; owner?: string } = {}
): Promise<EmbedPass> {
  const pass: EmbedPass = { embedded: 0 };
  const space = await libraryEmbeddingSpace();
  const embedder = libraryEmbedder();
  if (!space || !embedder) return pass;
  const excluded = await excludedEmbeddingProjects();
  await dropExcludedVectors(excluded);
  const owner = options.owner ?? `embed:${randomUUID()}`;
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const batchSize = options.batchSize ?? EMBED_BATCH_SIZE;
  const hosted = !IN_PROCESS_EMBEDDING_PROVIDERS.has(space.provider) && space.provider !== "ollama";
  const touched = new Set<string>();
  const failedOwners = new Set<string>();
  const skippedChunks = new Set<string>();
  let lastError: unknown = null;

  while (pass.embedded < limit && !options.signal?.aborted) {
    const now = new Date();
    const rows = await getPortableDb()
      .select({
        id: searchChunks.id,
        field: searchChunks.field,
        text: searchChunks.text,
        userId: searchItems.user_id,
        projectId: searchItems.project_id,
        itemId: searchItems.id,
        title: searchItems.title
      })
      .from(searchChunks)
      .innerJoin(searchItems, eq(searchItems.id, searchChunks.item_id))
      .where(
        and(
          unembeddedCondition(space, excluded, undefined, [...failedOwners], [...skippedChunks]),
          or(isNull(searchItems.lease_expires_at), lt(searchItems.lease_expires_at, now.toISOString()))
        )
      )
      .orderBy(sql`${searchItems.priority} DESC`, sql`${searchItems.updated_at} DESC`, searchChunks.id)
      .limit(Math.min(batchSize, limit - pass.embedded));
    if (rows.length === 0) break;

    // One owner per provider call keeps the cost on that owner's ledger.
    const userId = rows[0]!.userId;
    const claims = await claimItems(
      [...new Set(rows.filter((row) => row.userId === userId).map((row) => row.itemId))],
      owner,
      EMBED_LEASE_MS,
      now
    );
    if (claims.size === 0) continue;
    const batch = rows.filter((row) => row.userId === userId && claims.has(row.itemId));
    let budgetHeld = false;
    try {
      if (hosted) {
        budgetHeld = await acquireSearchLease(EMBED_BUDGET_LEASE, owner, EMBED_LEASE_MS);
        if (!budgetHeld) {
          pass.stopped = "budget_busy";
          break;
        }
        const cap = await embeddingDailySpendLimit();
        if (cap !== null && (await spentToday()) >= cap) {
          log.info("Library embedding paused at the daily spend limit", { limit_usd: cap });
          pass.stopped = "spend_limit";
          break;
        }
      }
      const embedTexts = async (texts: string[]): Promise<number[][]> => {
        const result = await embedder.embed(texts, space, userId);
        if (result.length !== texts.length) {
          throw new Error(`The embedding model returned ${result.length} vectors for ${texts.length} passages.`);
        }
        return result;
      };
      const texts = batch.map((row) => embeddingText(row.title, row.field, row.text));
      let vectors: Array<number[] | null>;
      try {
        vectors = await embedTexts(texts);
      } catch (error) {
        lastError = error;
        // One chunk at a time tells a chunk the model refuses from a call that cannot succeed.
        vectors = [];
        if (batch.length > 1) {
          for (const text of texts) {
            if (options.signal?.aborted) break;
            try {
              vectors.push((await embedTexts([text]))[0]!);
            } catch (single) {
              lastError = single;
              vectors.push(null);
            }
          }
        }
        // A chunk already refused beside chunks that embedded is refused again when it is alone.
        const refusedBefore = batch.length === 1 && chunkFailures.has(`${space.id}|${batch[0]!.id}`);
        if (refusedBefore) vectors = [null];
        if (vectors.length !== batch.length || (!refusedBefore && vectors.every((vector) => vector === null))) {
          failedOwners.add(userId);
          log.warn("Library embedding failed for one owner; continuing with the others", {
            space: space.id,
            error: error instanceof Error ? error.message : String(error)
          });
          continue;
        }
      }
      if (budgetHeld) {
        // The call's cost is in the ledger now: the next check sees it.
        await releaseSearchLease(EMBED_BUDGET_LEASE, owner);
        budgetHeld = false;
      }
      const embedded = batch.flatMap((row, index) => {
        const vector = vectors[index];
        return vector ? [{ row, vector }] : [];
      });
      const refused = batch.filter((_, index) => vectors[index] === null);
      if (embedded.length > 0) {
        const collection = await libraryCollection(userId, space);
        await collection.upsert(
          embedded.map(({ row, vector }) => ({
            id: row.id,
            embedding: normalize(vector),
            metadata: { item_id: row.itemId, [LIBRARY_PARTITION_KEY]: row.projectId }
          }))
        );
      }
      // Mark only chunks whose text and project are still the embedded ones:
      // a chunk the extractor replaced, or an item that moved project,
      // meanwhile keeps its null space and is embedded again.
      const db = getPortableDb();
      const markInSpace = async (row: (typeof batch)[number]): Promise<void> => {
        await db
          .update(searchChunks)
          .set({ embedding_space: space.id })
          .where(
            and(
              eq(searchChunks.id, row.id),
              eq(searchChunks.text, row.text),
              sql`EXISTS (SELECT 1 FROM nodetool_search_items i WHERE i.id = ${row.itemId} AND i.project_id = ${row.projectId})`
            )
          );
      };
      for (const { row } of embedded) {
        chunkFailures.delete(`${space.id}|${row.id}`);
        await markInSpace(row);
      }
      let parked = 0;
      for (const row of refused) {
        const key = `${space.id}|${row.id}`;
        const failures = (chunkFailures.get(key) ?? 0) + 1;
        if (failures < EMBED_CHUNK_ATTEMPTS) {
          chunkFailures.set(key, failures);
          skippedChunks.add(row.id);
          continue;
        }
        // Set aside: the chunk counts as done in this space without a vector,
        // so it no longer blocks the owner's switch away from the old space.
        chunkFailures.delete(key);
        await markInSpace(row);
        parked += 1;
        log.warn("Library embedding set a chunk aside; the model refuses it", {
          space: space.id,
          item_id: row.itemId,
          chunk_id: row.id,
          field: row.field,
          error: lastError instanceof Error ? lastError.message : String(lastError)
        });
      }
      pass.embedded += embedded.length;
      if (parked > 0) pass.parked = (pass.parked ?? 0) + parked;
      if (embedded.length > 0 || parked > 0) touched.add(userId);
    } finally {
      if (budgetHeld) await releaseSearchLease(EMBED_BUDGET_LEASE, owner);
      await releaseItemClaims(claims);
    }
  }

  // An owner whose chunks are all in the new space no longer needs the old ones.
  for (const userId of touched) {
    if ((await unembeddedChunkCount(userId, space)) === 0) {
      await dropLibraryCollections(userId, space);
    }
  }
  if (failedOwners.size > 0) {
    if (pass.embedded === 0) throw lastError instanceof Error ? lastError : new Error(String(lastError));
    pass.failed = failedOwners.size;
  }
  return pass;
}

/**
 * Vector ids of the given items, by owner, for removing their vectors: each
 * chunk's id and the item's image vector id.
 */
export async function chunkIdsOfItems(itemIds: readonly string[]): Promise<Map<string, string[]>> {
  const byUser = new Map<string, string[]>();
  const add = (userId: string, id: string): void => {
    const list = byUser.get(userId);
    if (list) list.push(id);
    else byUser.set(userId, [id]);
  };
  for (let start = 0; start < itemIds.length; start += 500) {
    const batch = itemIds.slice(start, start + 500);
    const db = getPortableDb();
    const items = await db
      .select({ id: searchItems.id, userId: searchItems.user_id, imageVersion: searchItems.image_embedded_version })
      .from(searchItems)
      .where(inArray(searchItems.id, batch));
    for (const item of items) if (item.imageVersion) add(item.userId, imageVectorId(item.id));
    const rows = await db
      .select({ id: searchChunks.id, userId: searchItems.user_id })
      .from(searchChunks)
      .innerJoin(searchItems, eq(searchItems.id, searchChunks.item_id))
      .where(inArray(searchChunks.item_id, batch));
    for (const row of rows) add(row.userId, row.id);
  }
  return byUser;
}
