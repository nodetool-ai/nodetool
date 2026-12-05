/**
 * The save of a native C++ game (service-modules.md S10, game-editor-migration.md
 * G3). A native game is a `games` row plus immutable sources in its workspace,
 * not a reference-set document kind, so it has its own save beside
 * `saveDocument` with the same replay rule: a save whose mutation id
 * committed before writes nothing and answers the candidate and revision it
 * committed.
 *
 * The revision of a native game is its integer document revision. Across the
 * `documents` contract it is the decimal string in `updatedAt`, which is the
 * row's `current_revision` (R3). The candidate document carries the revision
 * it writes. The caller validates the document before the save (D4).
 */

import {
  AmbiguousGameIdError,
  DocumentMutations,
  ModelObserver,
  commitNativeGameSource,
  findNativeGameRow,
  isNativeGameRow,
  nativeGameSourceDigest,
  nativeGameSourcePath,
  withHeldEffects,
  writeNativeGameSource,
  type DocumentMutationResult,
  type NativeGameRow,
  type NativeGameSourceWorkspace
} from "@nodetool-ai/models/documents";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import { documentMutationId } from "@nodetool-ai/protocol/api-schemas/sync.js";
import { DocumentSaveRefusal } from "./save-rules.js";

/** The kind name of a native game in `document_mutations` and in `documents.save`. */
export const NATIVE_GAME_KIND = "nativegame";

export interface NativeGameSaveInput {
  id: string;
  document: NativeGameDocument;
  /** The integer revision the save replaces, as a decimal string. Absent: the stored one. */
  baseUpdatedAt?: string;
  mutationId?: string;
  editingInstance?: string;
}

export interface NativeGameSaveOutput {
  /** The candidate this save committed, also on a replay. */
  document: NativeGameDocument;
  /** The revision this save wrote, as a decimal string. */
  updatedAt: string;
  schemaVersion: 0;
  projectId: string;
  replayed: boolean;
}

/** What a host adds to a native game save. */
export interface NativeGameSaveHost {
  /** The workspace of the game, or null when this host cannot reach it. */
  nativeGameWorkspace?(game: NativeGameRow): Promise<NativeGameSourceWorkspace | null>;
  /** Runs after the commit with the row the save wrote. */
  nativeGameSaved?(game: NativeGameRow): void;
  afterCommitFailed?(step: string, documentId: string, cause: unknown): void;
}

const notFound = () => new DocumentSaveRefusal(ApiErrorCode.NOT_FOUND, "Native game not found", 404);
const conflict = (current: string) => new DocumentSaveRefusal(ApiErrorCode.ALREADY_EXISTS,
  `Native game revision changed. Current revision: ${current}. Reopen before retrying.`, 409, current);
const invalid = (message: string) => new DocumentSaveRefusal(ApiErrorCode.INVALID_INPUT, message, 400);

/** The caller's game `id`. An ambiguous 12-character prefix is refused, never guessed. */
async function findRow(userId: string, id: string): Promise<NativeGameRow | null> {
  try {
    return await findNativeGameRow(userId, id);
  } catch (error) {
    if (error instanceof AmbiguousGameIdError) throw invalid("Native game ID prefix is ambiguous");
    throw error;
  }
}

type Committed =
  | { outcome: "written"; row: NativeGameRow }
  | { outcome: "replayed"; stored: DocumentMutationResult }
  | { outcome: "lost"; current: string | null };

/**
 * Answers a replayed save with the candidate it committed and its revision,
 * never the document stored now: an editor that lost the first reply must
 * keep the base it wrote, so a later save against a newer row conflicts.
 * The mutation id came from this candidate, so its source is in the
 * workspace under its digest. A reused id with another candidate is a
 * conflict.
 */
async function replay(userId: string, id: string, stored: DocumentMutationResult, workspace: NativeGameSourceWorkspace,
  candidate: NativeGameDocument): Promise<NativeGameSaveOutput> {
  const row = await findRow(userId, id);
  if (!row) throw notFound();
  if (candidate.id !== id || String(candidate.revision) !== stored.updatedAt ||
    (await workspace.readText(nativeGameSourcePath(row, nativeGameSourceDigest(candidate)))) === null) {
    throw conflict(row.current_revision);
  }
  return { document: candidate, updatedAt: stored.updatedAt, schemaVersion: 0, projectId: row.project_id, replayed: true };
}

/** Save a native game. Throws {@link DocumentSaveRefusal} when it is refused. */
export async function saveNativeGame(input: NativeGameSaveInput, userId: string, host: NativeGameSaveHost): Promise<NativeGameSaveOutput> {
  const { mutationId, document } = input;
  if (mutationId !== undefined && !documentMutationId.safeParse(mutationId).success) {
    throw invalid("A mutation id is 32 lowercase hex characters");
  }
  const row = await findRow(userId, input.id);
  if (!row) throw notFound();
  if (!isNativeGameRow(row)) throw invalid("Game belongs to the legacy web engine. Use the games route.");
  const workspace = await host.nativeGameWorkspace?.(row);
  if (!workspace) {
    throw new DocumentSaveRefusal(ApiErrorCode.SERVICE_UNAVAILABLE, "Native game workspace is unavailable", 503);
  }
  const id = row.id;
  if (mutationId !== undefined) {
    const stored = await DocumentMutations.find(NATIVE_GAME_KIND, id, mutationId);
    if (stored) return replay(userId, id, stored, workspace, document);
  }
  const base = input.baseUpdatedAt ?? row.current_revision;
  if (base !== row.current_revision) throw conflict(row.current_revision);
  const expected = Number(base);
  if (document.id !== id || document.revision <= expected) {
    throw invalid("Native game candidate identity or revision is invalid");
  }
  // The source is immutable and named by its digest, so it is written before
  // the transaction. A refused compare-and-set leaves only an orphan.
  const digest = await writeNativeGameSource(row, document, workspace);
  const { result, held } = await withHeldEffects(async (): Promise<Committed> => {
    if (mutationId !== undefined) {
      const stored = await DocumentMutations.find(NATIVE_GAME_KIND, id, mutationId);
      if (stored) return { outcome: "replayed", stored };
    }
    const written = await commitNativeGameSource(row, expected, document, digest);
    if (!written) return { outcome: "lost", current: (await findRow(userId, id))?.current_revision ?? null };
    if (mutationId !== undefined) {
      await DocumentMutations.record(NATIVE_GAME_KIND, id, mutationId, { updatedAt: written.current_revision, schemaVersion: 0, leftFile: null });
    }
    return { outcome: "written", row: written };
  });
  for (const { instance, event, meta } of held) ModelObserver.notify(instance, event, meta);
  if (result.outcome === "replayed") return replay(userId, id, result.stored, workspace, document);
  if (result.outcome === "lost") throw result.current === null ? notFound() : conflict(result.current);
  const written = result.row;
  host.nativeGameSaved?.(written);
  if (mutationId !== undefined) {
    try {
      await DocumentMutations.prune(NATIVE_GAME_KIND, id);
    } catch (error) {
      host.afterCommitFailed?.("prune mutations", id, error);
    }
  }
  return { document, updatedAt: written.current_revision, schemaVersion: 0, projectId: written.project_id, replayed: false };
}
