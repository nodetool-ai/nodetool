/**
 * The storage of a native C++ game without the `Game` model, so the native
 * documents guest can bundle it. A native game is a `games` row plus
 * immutable sources at `<source_root>/native/<sha256>.json` in its workspace.
 * The row's `current_revision` holds the integer revision of the document as
 * a decimal string, and `draft_version_id` names the current source.
 */

import { createHash } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { nativeGameDocument, type NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { isShortResourceId } from "@nodetool-ai/protocol";
import { nextUpdatedAtAfter } from "./base-model.js";
import { getPortableDb } from "./db-runtime.js";
import { games } from "./schema/games.js";

export type NativeGameRow = typeof games.$inferSelect;

/** The workspace calls a native game source needs. */
export interface NativeGameSourceWorkspace {
  readText(path: string): Promise<string | null>;
  write(path: string, data: string, contentType?: string): Promise<void>;
}

/** A 12-character game id prefix that matches more than one game of the caller. */
export class AmbiguousGameIdError extends Error {
  constructor() {
    super("Ambiguous game id");
  }
}

/**
 * The row of `userId`'s game `id`, a full id or an exact 12-character prefix.
 * Null when nothing matches. Throws {@link AmbiguousGameIdError} when a prefix
 * matches more than one game.
 */
export async function findNativeGameRow(userId: string, id: string): Promise<NativeGameRow | null> {
  const rows = await getPortableDb()
    .select()
    .from(games)
    .where(and(eq(games.user_id, userId), isShortResourceId(id) ? like(games.id, `${id}%`) : eq(games.id, id)))
    .limit(2);
  if (rows.length > 1) { throw new AmbiguousGameIdError(); }
  return rows[0] ?? null;
}

/** True for a row of the native engine. A legacy web-engine game has no integer revision. */
export function isNativeGameRow(row: NativeGameRow): boolean {
  return /^\d+$/.test(row.current_revision);
}

/** Reads and checks the current source of `row`. */
export async function readNativeGameSource(row: NativeGameRow, workspace: NativeGameSourceWorkspace): Promise<NativeGameDocument> {
  const key = row.draft_version_id || "initial";
  if (key !== "initial" && !/^[a-f0-9]{64}$/.test(key)) { throw new Error("Game is not a native C++ document"); }
  const source = await workspace.readText(`${row.source_root}/native/${key}.json`);
  if (source === null) { throw new Error("Native game source is unavailable"); }
  if (key !== "initial" && createHash("sha256").update(source).digest("hex") !== key) { throw new Error("Native game source digest mismatch"); }
  const document = nativeGameDocument.parse(JSON.parse(source));
  if (document.id !== row.id || String(document.revision) !== row.current_revision) { throw new Error("Native game source identity mismatch"); }
  return document;
}

/**
 * Writes the immutable source of `document` and answers its digest. It runs
 * before the row changes, so a failed compare-and-set leaves only an orphan.
 */
export async function writeNativeGameSource(row: NativeGameRow, document: NativeGameDocument, workspace: NativeGameSourceWorkspace): Promise<string> {
  const source = JSON.stringify(document);
  const digest = nativeGameSourceDigest(document);
  await workspace.write(nativeGameSourcePath(row, digest), source, "application/json");
  return digest;
}

/** The digest that names the immutable source of `document`. */
export function nativeGameSourceDigest(document: NativeGameDocument): string {
  return createHash("sha256").update(JSON.stringify(document)).digest("hex");
}

/** The workspace path of the source `digest` of `row`. */
export function nativeGameSourcePath(row: NativeGameRow, digest: string): string {
  return `${row.source_root}/native/${digest}.json`;
}

/**
 * Points `row` at the source `digest` when it is still at `expectedRevision`.
 * Calls only the database. Null when another save came first.
 */
export async function commitNativeGameSource(row: NativeGameRow, expectedRevision: number, document: NativeGameDocument, digest: string): Promise<NativeGameRow | null> {
  const now = nextUpdatedAtAfter(row.draft_updated_at);
  const rows = await getPortableDb().update(games).set({
    current_revision: String(document.revision), draft_version_id: digest, draft_updated_at: now, updated_at: now, name: document.title
  }).where(and(eq(games.id, row.id), eq(games.user_id, row.user_id),
    eq(games.current_revision, String(expectedRevision)), eq(games.draft_version_id, row.draft_version_id))).returning();
  return rows[0] ?? null;
}
