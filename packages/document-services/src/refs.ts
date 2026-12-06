/**
 * Reference sets of every shared kind, and the two rules that read them
 * (docs/plans/native-cloud-sync/technical-design.md, "Reference sets and file
 * authorization").
 *
 * Read rule: a file of another person is readable when it is in a set of a
 * document the reader can open, in a scope their access may read. The current
 * revision's `viewer` set is readable by everyone with access, its `editor`
 * set by editors, a version's `version_viewer` set by viewers with history
 * and by editors, and its `version_editor` set by editors.
 *
 * Attach rule: a save that adds a file the document did not hold before is
 * accepted only when the writer owns the asset, or the file is in a set the
 * writer may read on a document the writer may duplicate. Otherwise it is
 * refused with FILE_NOT_READABLE and nothing is written.
 *
 * The current set is keyed by the hash of the content it was computed from.
 * An authorization reads the document, hashes the content it holds now and
 * consults exactly that set, computing it when missing. A set computed from
 * an older read is therefore never read as current. A save publishes the
 * set of the content it stored, after its compare-and-set succeeded, and
 * removes the other current sets.
 *
 * A computed set holds a file only when the document's owner owns it or the
 * attach rule admitted it, so a reference that reached a document without
 * the check exposes nothing of another library. The attach rule only reads:
 * a save admits files after its compare-and-set succeeded, so a refused or
 * conflicting save admits nothing.
 */

import { createHash } from "node:crypto";
import {
  Application,
  Asset,
  DocumentCollaborator,
  DocumentRefs,
  ImageDocument,
  ImageDocumentVersion,
  JsScript,
  JsScriptVersion,
  Script,
  Storyboard,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowCollaborator,
  WorkflowVersion,
  type DocumentRefScopeValue,
  type TimelineDocument,
  type WorkflowGraph
} from "@nodetool-ai/models/reads";
import {
  isFullResourceId,
  isRefDocumentKind,
  REF_DOCUMENT_KINDS,
  refsOf,
  type RefDocumentKind
} from "@nodetool-ai/protocol";
import type { EffectiveAccessItem } from "@nodetool-ai/protocol/api-schemas/workflows.js";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import { effectiveAccess } from "./access.js";
import { DocumentSaveRefusal } from "./save-rules.js";

/** Versions read per document when its version sets are computed. */
const VERSION_LIMIT = 1000;

const ASSET_LOOKUP_CHUNK = 900;

interface RefDocument {
  id: string;
  user_id: string;
}

/** A decoded JSON value. */
export type StoredJson =
  | string
  | number
  | boolean
  | null
  | StoredJson[]
  | { [key: string]: StoredJson };

/** A sketch's content: its decoded document and its thumbnail. */
export interface SketchContent {
  document: StoredJson;
  thumbnail_asset_id?: string | null;
}

/**
 * The stored content of a document as the set function reads it: the stored
 * text, a workflow graph, a timeline document or a sketch's content. Undefined when a save leaves
 * the content as it is.
 */
export type DocumentContent =
  | string
  | WorkflowGraph
  | TimelineDocument
  | SketchContent
  | StoredJson
  | undefined;

/** How the set functions read one kind: its row, its content and its saved versions. */
interface RefKindSource {
  load(id: string): Promise<RefDocument | null>;
  /** The stored content the set function reads. */
  content(document: RefDocument): DocumentContent;
  /** The saved versions, newest first. Kinds without a version table have none. */
  versions(documentId: string): Promise<Array<{ id: string; content: DocumentContent }>>;
}

/** A stored JSON column as a value, so it can sit beside another column. */
function parseStored(text: string | null | undefined): StoredJson {
  if (!text) return null;
  try {
    // SAFETY: JSON.parse returns a decoded JSON value.
    return JSON.parse(text) as StoredJson;
  } catch {
    // Not JSON: read the text as one string value.
    return text;
  }
}

const NO_VERSIONS = async (): Promise<Array<{ id: string; content: DocumentContent }>> => [];

// SAFETY: each kind's `content` receives only a row its own `load` returned,
// so the row is that kind's model.
const REF_KIND_SOURCES = {
  workflow: {
    load: async (id) => ((await Workflow.get(id)) as Workflow | null) ?? null,
    content: (document) => (document as Workflow).graph ?? null,
    versions: async (id) =>
      (await WorkflowVersion.listForWorkflow(id, { limit: VERSION_LIMIT })).map((v) => ({
        id: v.id,
        content: v.graph
      }))
  },
  timeline: {
    load: (id) => TimelineSequence.findById(id),
    content: (document) => (document as TimelineSequence).document ?? null,
    versions: async (id) =>
      (await TimelineSequenceVersion.listForTimeline(id, { limit: VERSION_LIMIT })).map((v) => ({
        id: v.id,
        content: v.document
      }))
  },
  storyboard: {
    load: (id) => Storyboard.findById(id),
    content: (document) => (document as Storyboard).document ?? null,
    versions: NO_VERSIONS
  },
  script: {
    load: (id) => Script.findById(id),
    content: (document) => (document as Script).document ?? null,
    versions: NO_VERSIONS
  },
  // A sketch's list and editor show its thumbnail, which the row holds
  // beside the document.
  sketch: {
    load: (id) => ImageDocument.findById(id),
    content: (document) => ({
      document: parseStored((document as ImageDocument).document),
      thumbnail_asset_id: (document as ImageDocument).thumbnail_asset_id ?? null
    }),
    versions: async (id) =>
      (await ImageDocumentVersion.listForDocument(id, { limit: VERSION_LIMIT })).map((v) => ({
        id: v.id,
        content: { document: parseStored(v.document) }
      }))
  },
  application: {
    load: (id) => Application.findById(id),
    content: (document) => (document as Application).document ?? null,
    versions: NO_VERSIONS
  },
  jsscript: {
    load: (id) => JsScript.findById(id),
    content: (document) => (document as JsScript).document ?? null,
    versions: async (id) =>
      (await JsScriptVersion.listForScript(id, { limit: VERSION_LIMIT })).map((v) => ({
        id: v.id,
        content: v.document
      }))
  }
} satisfies Record<RefDocumentKind, RefKindSource>;

/** The stored content of a document, as the set function reads it. */
export function currentContent(kind: RefDocumentKind, document: RefDocument): DocumentContent {
  return REF_KIND_SOURCES[kind].content(document);
}

/**
 * The content a sketch save stores, or undefined when the save leaves it as
 * it is. A sketch's content is its document and its thumbnail.
 */
export function sketchSaveContent(
  stored: Pick<ImageDocument, "id" | "user_id" | "document" | "thumbnail_asset_id">,
  change: { document?: string; thumbnail_asset_id?: string | null }
): DocumentContent {
  if (change.document === undefined && change.thumbnail_asset_id === undefined) {
    return undefined;
  }
  const next = {
    id: stored.id,
    user_id: stored.user_id,
    document: change.document ?? stored.document,
    thumbnail_asset_id:
      change.thumbnail_asset_id === undefined
        ? stored.thumbnail_asset_id
        : change.thumbnail_asset_id
  };
  return currentContent("sketch", next);
}

/** SHA-256 of the content as JSON. Equal content gives an equal hash. */
function isText(content: DocumentContent): content is string {
  return typeof content === "string";
}

export function contentHash(content: DocumentContent): string {
  const text = isText(content) ? content : (JSON.stringify(content) ?? "null");
  return createHash("sha256").update(text).digest("hex");
}

async function loadRefDocument(kind: RefDocumentKind, id: string): Promise<RefDocument | null> {
  return REF_KIND_SOURCES[kind].load(id);
}

/** The ids among `ids` that are assets of `ownerId`. */
async function ownedBy(ownerId: string, ids: readonly string[]): Promise<Set<string>> {
  const owned = new Set<string>();
  for (let start = 0; start < ids.length; start += ASSET_LOOKUP_CHUNK) {
    const assets = await Asset.findMany(
      ownerId,
      ids.slice(start, start + ASSET_LOOKUP_CHUNK)
    );
    for (const asset of assets) owned.add(asset.id);
  }
  return owned;
}

/**
 * The files of `content` a set may hold: those the document's owner owns and
 * those the attach rule admitted.
 */
async function eligibleFiles(
  kind: RefDocumentKind,
  document: RefDocument,
  content: DocumentContent,
  ids: readonly string[] = refsOf(kind, content)
): Promise<string[]> {
  if (ids.length === 0) return [];
  const [owned, admitted] = await Promise.all([
    ownedBy(document.user_id, ids),
    DocumentRefs.admitted(kind, document.id)
  ]);
  return ids.filter((id) => owned.has(id) || admitted.has(id));
}

async function writeCurrentSet(
  kind: RefDocumentKind,
  document: RefDocument,
  content: DocumentContent,
  key: string,
  hash: string,
  refs?: readonly string[]
): Promise<void> {
  const files = await eligibleFiles(kind, document, content, refs);
  // Whole documents in phase 1: the viewer and editor sets are equal.
  await DocumentRefs.writeSet(kind, document.id, key, hash, {
    viewer: files,
    editor: files
  });
}

/**
 * The key of the current set of `document` as loaded, writing the set when
 * it is missing. Load the document right before, so the key names the
 * content stored now.
 */
export async function ensureCurrentSet(
  kind: RefDocumentKind,
  document: RefDocument
): Promise<string> {
  const content = currentContent(kind, document);
  const hash = contentHash(content);
  const key = DocumentRefs.currentKey(hash);
  if (!(await DocumentRefs.hasSet(kind, document.id, key))) {
    await writeCurrentSet(kind, document, content, key, hash);
  }
  return key;
}

/**
 * The files of the current set of `document` as loaded, without writing it.
 * The viewer and editor sets of a whole document are equal.
 */
async function currentFilesForRead(
  kind: RefDocumentKind,
  document: RefDocument
): Promise<string[]> {
  const content = currentContent(kind, document);
  const key = DocumentRefs.currentKey(contentHash(content));
  if (await DocumentRefs.hasSet(kind, document.id, key)) {
    return DocumentRefs.filesOf(kind, document.id, "viewer", key);
  }
  return eligibleFiles(kind, document, content);
}

/**
 * After a save's compare-and-set succeeded: admit the files the attach rule
 * allowed, write the set of the stored content, and remove the sets of
 * earlier content. `document` is the row the save returned. `refs` is
 * `refsOf` of that row's content when the caller already has it.
 */
export async function publishSave(
  kind: RefDocumentKind,
  document: RefDocument,
  toAdmit: readonly string[],
  refs?: readonly string[]
): Promise<void> {
  if (toAdmit.length > 0) await DocumentRefs.admit(kind, document.id, toAdmit);
  const content = currentContent(kind, document);
  const hash = contentHash(content);
  const key = DocumentRefs.currentKey(hash);
  // Rewritten even when present: a reader may have computed it before the
  // admissions above.
  await writeCurrentSet(kind, document, content, key, hash, refs);
  await DocumentRefs.removeOtherCurrentSets(kind, document.id, key);
}

/**
 * A save under the attach rule, for every kind: refuses a file `writerId` may
 * not add before `write` runs, and publishes the set of the stored row after
 * it. `document` is the row as loaded; `next` is the content the save stores,
 * in the shape the kind's set function reads, or undefined when the save
 * leaves the content as it is. `write` is the save's compare-and-set and
 * returns null when it lost, which admits nothing. A restore calls
 * {@link ensureVersionSets} first, so the files of its version are not new.
 */
export async function saveUnderAttachRule<T extends RefDocument>(
  kind: RefDocumentKind,
  document: RefDocument,
  writerId: string,
  next: DocumentContent,
  write: () => Promise<T | null>
): Promise<T | null> {
  if (next === undefined) return write();
  const { toAdmit, refs } = await checkSaveAttach(
    kind,
    {
      id: document.id,
      user_id: document.user_id,
      before: currentContent(kind, document)
    },
    writerId,
    next
  );
  const stored = await write();
  if (stored) await publishSave(kind, stored, toAdmit, refs);
  return stored;
}

/**
 * {@link publishSave} for a document written elsewhere, such as by a
 * transfer: loads the stored row first. Does nothing when it is gone.
 */
export async function publishStoredDocument(
  kind: RefDocumentKind,
  id: string,
  toAdmit: readonly string[]
): Promise<void> {
  const document = await loadRefDocument(kind, id);
  if (document) await publishSave(kind, document, toAdmit);
}

/**
 * Write the set of every saved version that has none, and remove the sets of
 * versions that no longer exist. A version never changes once written.
 */
export async function ensureVersionSets(
  kind: RefDocumentKind,
  document: RefDocument
): Promise<void> {
  const versions = await REF_KIND_SOURCES[kind].versions(document.id);
  const sets = await DocumentRefs.listSets(kind, document.id);
  const written = new Set(sets.map((s) => s.versionId));
  const live = new Set(versions.map((v) => v.id));
  for (const version of versions) {
    if (written.has(version.id)) continue;
    const files = await eligibleFiles(kind, document, version.content);
    await DocumentRefs.writeSet(
      kind,
      document.id,
      version.id,
      contentHash(version.content),
      { version_viewer: files, version_editor: files }
    );
  }
  for (const set of sets) {
    if (DocumentRefs.isCurrentKey(set.versionId) || live.has(set.versionId)) {
      continue;
    }
    await DocumentRefs.removeSet(kind, document.id, set.versionId);
  }
}

/** The scopes an access may read on one document. */
export function readableScopes(
  access: EffectiveAccessItem
): DocumentRefScopeValue[] {
  const scopes: DocumentRefScopeValue[] = ["viewer"];
  if (access.role !== "viewer") scopes.push("editor", "version_editor");
  if (access.options.allow_history) scopes.push("version_viewer");
  return scopes;
}

function readsVersions(access: EffectiveAccessItem): boolean {
  return access.role !== "viewer" || access.options.allow_history;
}

/**
 * Whether `access` may read `file` through the sets of one document. The
 * sets are brought up to date first.
 */
export async function isFileInReadableSet(
  kind: RefDocumentKind,
  document: RefDocument,
  access: EffectiveAccessItem,
  file: string
): Promise<boolean> {
  const current = await ensureCurrentSet(kind, document);
  if (readsVersions(access)) await ensureVersionSets(kind, document);
  return DocumentRefs.contains(
    kind,
    document.id,
    file,
    readableScopes(access),
    current
  );
}

/**
 * The files among `files` that `access` may read through the sets of the
 * document `id`, in their order. Empty when the document is gone. The sets
 * are brought up to date first.
 */
export async function readableFilesOf(
  kind: RefDocumentKind,
  id: string,
  access: EffectiveAccessItem,
  files: readonly string[]
): Promise<string[]> {
  if (files.length === 0) return [];
  const document = await loadRefDocument(kind, id);
  if (!document) return [];
  const current = await ensureCurrentSet(kind, document);
  if (readsVersions(access)) await ensureVersionSets(kind, document);
  const scopes = readableScopes(access);
  const readable: string[] = [];
  for (const file of files) {
    if (await DocumentRefs.contains(kind, document.id, file, scopes, current)) readable.push(file);
  }
  return readable;
}

/** The documents `userId` holds a grant on, each once. */
async function grantedRefDocuments(
  userId: string,
  documentGrants?: readonly DocumentCollaborator[]
): Promise<Array<{ kind: RefDocumentKind; id: string }>> {
  const [workflows, documents] = await Promise.all([
    WorkflowCollaborator.listForUser(userId),
    documentGrants ?? DocumentCollaborator.listForUser(userId)
  ]);
  const seen = new Set<string>();
  const out: Array<{ kind: RefDocumentKind; id: string }> = [];
  const add = (kind: RefDocumentKind, id: string): void => {
    const key = `${kind}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, id });
  };
  for (const grant of workflows) add("workflow", grant.workflow_id);
  for (const grant of documents) {
    if (isRefDocumentKind(grant.document_type)) add(grant.document_type, grant.document_id);
  }
  return out;
}

/**
 * Every file of another person that `userId` may read through a document
 * shared with them. Each document's access is computed now, so a
 * removed grant or an option turned off applies to the next build.
 * `documentGrants` are the caller's document grants when already loaded.
 */
export async function readableSharedFiles(
  userId: string,
  documentGrants?: readonly DocumentCollaborator[]
): Promise<Set<string>> {
  const files = new Set<string>();
  for (const { kind, id } of await grantedRefDocuments(userId, documentGrants)) {
    const document = await loadRefDocument(kind, id);
    if (!document || document.user_id === userId) continue;
    const access = await effectiveAccess(userId, kind, id);
    if (!access) continue;
    const scopes = readableScopes(access);
    // A read writes nothing: a set that is not stored yet is computed here
    // and left for the next save to store.
    if (scopes.some((scope) => scope === "viewer" || scope === "editor")) {
      for (const file of await currentFilesForRead(kind, document)) files.add(file);
    }
    if (readsVersions(access)) {
      const versionScoped = scopes.some(
        (scope) => scope === "version_viewer" || scope === "version_editor"
      );
      if (!versionScoped) continue;
      const written = new Set(
        (await DocumentRefs.listSets(kind, id)).map((set) => set.versionId)
      );
      for (const version of await REF_KIND_SOURCES[kind].versions(id)) {
        const versionFiles = written.has(version.id)
          ? await DocumentRefs.filesOf(kind, id, "version_viewer", version.id)
          : await eligibleFiles(kind, document, version.content);
        for (const file of versionFiles) files.add(file);
      }
    }
  }
  return files;
}

/**
 * The documents that may show `file` to `writerId`: those with a stored set
 * naming it, and every document shared with the writer, whose sets may not
 * have been computed yet.
 */
async function attachCandidates(
  writerId: string,
  file: string
): Promise<Array<{ kind: RefDocumentKind; id: string }>> {
  const out = await grantedRefDocuments(writerId);
  const seen = new Set(out.map((d) => `${d.kind}:${d.id}`));
  for (const kind of REF_DOCUMENT_KINDS) {
    for (const id of await documentsShowing(kind, file)) {
      if (seen.has(`${kind}:${id}`)) continue;
      seen.add(`${kind}:${id}`);
      out.push({ kind, id });
    }
  }
  return out;
}

/** May `writerId` duplicate a document that shows `file`? */
async function isFileReadableForAttach(
  writerId: string,
  file: string,
  exclude: { kind: RefDocumentKind; id: string }
): Promise<boolean> {
  for (const { kind, id } of await attachCandidates(writerId, file)) {
    if (kind === exclude.kind && id === exclude.id) continue;
    const access = await effectiveAccess(writerId, kind, id);
    if (!access || !access.options.allow_duplicate) continue;
    const document = await loadRefDocument(kind, id);
    if (!document) continue;
    if (await isFileInReadableSet(kind, document, access, file)) return true;
  }
  return false;
}

/** Ids of the documents of `kind` with a stored set that names `file`. */
async function documentsShowing(
  kind: RefDocumentKind,
  file: string
): Promise<string[]> {
  return DocumentRefs.documentsWithFile(kind, file);
}

/** The document a save writes to, as the attach rule reads it. */
export interface AttachTarget {
  id: string;
  /** The document's owner. */
  user_id: string;
  /** The stored content before the save, null for a new document. */
  before: DocumentContent;
  /** `before` as a value, when the caller has parsed it already. */
  parsedBefore?: DocumentContent;
}

/** The attach rule's answer for one save. */
export interface AttachCheck {
  /** The first file the writer may not add, or null. */
  unreadable: string | null;
  /** Files of other people to admit once the save is stored. */
  toAdmit: string[];
}

/**
 * Apply the attach rule to a save of `content` by `writerId`. It writes
 * nothing: pass `toAdmit` to {@link publishSave} after the save's
 * compare-and-set succeeded.
 */
export async function findUnreadableFile(
  kind: RefDocumentKind,
  document: { id: string; user_id: string; before: unknown },
  writerId: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- A cloud transfer passes content decoded from its payload.
  content: unknown
): Promise<AttachCheck> {
  // SAFETY: a transfer's content and stored content are decoded JSON values.
  const target = document as AttachTarget;
  // SAFETY: as above.
  const decoded = content as DocumentContent;
  const { unreadable, toAdmit } = await attachCheck(kind, target, writerId, decoded);
  return { unreadable, toAdmit };
}

/**
 * The files the stored content names, read from its current set. The set is
 * missing for rows saved before sets existed and after a failed post-commit
 * set write, so then the stored content is walked instead.
 */
async function storedFiles(
  kind: RefDocumentKind,
  document: AttachTarget
): Promise<Set<string>> {
  if (document.before === null) return new Set();
  const key = DocumentRefs.currentKey(contentHash(document.before));
  if (await DocumentRefs.hasSet(kind, document.id, key)) {
    return new Set(await DocumentRefs.filesOf(kind, document.id, "editor", key));
  }
  return new Set(refsOf(kind, document.parsedBefore ?? document.before));
}

async function attachCheck(
  kind: RefDocumentKind,
  document: AttachTarget,
  writerId: string,
  content: DocumentContent
): Promise<AttachCheck & { refs: string[] }> {
  const refs = refsOf(kind, content);
  const pass = { unreadable: null, toAdmit: [], refs };
  if (refs.length === 0) return pass;
  const exists = document.before !== null;
  const [before, admitted] = await Promise.all([
    storedFiles(kind, document),
    DocumentRefs.admitted(kind, document.id)
  ]);
  const added = refs.filter(
    (id) => !before.has(id) && !admitted.has(id) && isFullResourceId(id)
  );
  if (added.length === 0) return pass;
  const toAdmit: string[] = [];
  let storedWalk: Set<string> | undefined;
  // The set omits files of the stored content that were never admitted, such
  // as those of rows saved before the rule. A save that keeps one did not add it.
  const stored = (file: string): boolean => {
    storedWalk ??= new Set(exists ? refsOf(kind, document.parsedBefore ?? document.before) : []);
    return storedWalk.has(file);
  };
  for (const file of added) {
    // A file a stored set of this document already names, such as one of a
    // version being restored, is not new to it.
    if (exists && (await DocumentRefs.namesFile(kind, document.id, file))) {
      continue;
    }
    // SAFETY: Asset.get returns an Asset row or null.
    const asset = (await Asset.get(file)) as Asset | null;
    // An id that names no asset gives access to nothing.
    if (!asset || asset.id !== file) continue;
    if (asset.user_id === writerId) {
      if (writerId !== document.user_id && !stored(file)) toAdmit.push(file);
      continue;
    }
    if (await isFileReadableForAttach(writerId, file, { kind, id: document.id })) {
      if (asset.user_id !== document.user_id && !stored(file)) toAdmit.push(file);
      continue;
    }
    if (stored(file)) continue;
    return { unreadable: file, toAdmit: [], refs };
  }
  return { unreadable: null, toAdmit, refs };
}

/** The message of a FILE_NOT_READABLE refusal. */
export function fileNotReadableMessage(file: string): string {
  return `File ${file} is not readable to you, so it cannot be added`;
}

/**
 * {@link findUnreadableFile} for a save: refuses with FILE_NOT_READABLE, and
 * returns the files to admit after the save.
 */
export async function checkAttach(
  kind: RefDocumentKind,
  document: AttachTarget,
  writerId: string,
  content: DocumentContent
): Promise<string[]> {
  return (await checkSaveAttach(kind, document, writerId, content)).toAdmit;
}

/**
 * {@link checkAttach} that also returns `refsOf(kind, content)`, for
 * {@link publishSave} after the save stored that content.
 */
export async function checkSaveAttach(
  kind: RefDocumentKind,
  document: AttachTarget,
  writerId: string,
  content: DocumentContent
): Promise<{ toAdmit: string[]; refs: string[] }> {
  const { unreadable, toAdmit, refs } = await attachCheck(
    kind,
    document,
    writerId,
    content
  );
  if (unreadable !== null) {
    throw new DocumentSaveRefusal(
      ApiErrorCode.FILE_NOT_READABLE,
      fileNotReadableMessage(unreadable),
      403,
      undefined,
      { refs: [unreadable] }
    );
  }
  return { toAdmit, refs };
}
