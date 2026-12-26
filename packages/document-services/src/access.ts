/**
 * Who may do what to a shared project document.
 *
 *   owner  — the row's `user_id`: everything, including delete and sharing
 *   editor — a collaborator grant with role "editor": read and save
 *   viewer — a collaborator grant with role "viewer": read
 *
 * A caller without the required role gets the same NOT_FOUND a missing id
 * gets, so private document ids are not probeable. Workflows have their own
 * tables and checks in the workflows router.
 *
 * `effectiveAccess` combines every grant a person holds into one role and
 * three options, for workflows and the other kinds alike (P1 to P6 of the
 * PRD, docs/plans/native-cloud-sync/prd.md). It is read at every request
 * and never cached, so an option change applies on the next one.
 */

import {
  AmbiguousResourceIdError,
  Application,
  DocumentCollaborator,
  DocumentShare,
  ImageDocument,
  JsScript,
  Script,
  Storyboard,
  TimelineSequence,
  Workflow,
  WorkflowCollaborator,
  WorkflowShare,
  type ShareOptions,
  type SharedDocumentType
} from "@nodetool-ai/models/reads";
import { isShortResourceId } from "@nodetool-ai/protocol";
import type {
  AccessGrantItem,
  EffectiveAccessItem
} from "@nodetool-ai/protocol/api-schemas/workflows.js";

export type DocumentRole = "owner" | "editor" | "viewer";

const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 } satisfies Record<
  DocumentRole,
  number
>;

/** Every kind a grant can name. */
export type AccessKind = SharedDocumentType | "workflow";

const NO_OPTIONS: ShareOptions = {
  allow_history: false,
  allow_download: false,
  allow_duplicate: false
};

const ALL_OPTIONS: ShareOptions = {
  allow_history: true,
  allow_download: true,
  allow_duplicate: true
};

const OPTION_KEYS = [
  "allow_history",
  "allow_download",
  "allow_duplicate"
] as const satisfies ReadonlyArray<keyof ShareOptions>;

function optionsOf(source: ShareOptions): ShareOptions {
  return {
    allow_history: source.allow_history === true,
    allow_download: source.allow_download === true,
    allow_duplicate: source.allow_duplicate === true
  };
}

/**
 * Combine grants into one access (P1, P2). The role is the highest. An
 * option is on when any grant turns it on, and always for an editor or the
 * owner. `given_by` names the grants that give the role and each option.
 */
export function combineGrants(
  grants: readonly AccessGrantItem[]
): EffectiveAccessItem | null {
  if (grants.length === 0) return null;
  let best = 0;
  for (const grant of grants) best = Math.max(best, ROLE_RANK[grant.role]);
  // SAFETY: ROLE_RANK has a key for each DocumentRole and no other, and `best`
  // is the rank of one of the grants, so one role matches.
  const role = (Object.keys(ROLE_RANK) as DocumentRole[]).find(
    (r) => ROLE_RANK[r] === best
  ) as DocumentRole;
  const roleIndexes = grants.flatMap((g, i) =>
    ROLE_RANK[g.role] === best ? [i] : []
  );
  const options = { ...NO_OPTIONS };
  const givenBy: EffectiveAccessItem["given_by"] = {
    role: roleIndexes,
    allow_history: [],
    allow_download: [],
    allow_duplicate: []
  };
  for (const key of OPTION_KEYS) {
    const indexes = grants.flatMap((g, i) =>
      g.role !== "viewer" || g.options[key] ? [i] : []
    );
    options[key] = indexes.length > 0;
    givenBy[key] = indexes;
  }
  return { role, options, grants: [...grants], given_by: givenBy };
}

interface GrantRow extends ShareOptions {
  id: string;
  role: "viewer" | "editor";
  share_id: string | null;
}

type ShareRow = ShareOptions & { id: string; isRevoked: boolean };

/** One person's grants on a document, with link options read from the links. */
async function grantItems(
  rows: readonly GrantRow[],
  loadShare: (id: string) => Promise<ShareRow | null>
): Promise<AccessGrantItem[]> {
  const items: AccessGrantItem[] = [];
  for (const row of rows) {
    if (row.share_id === null) {
      items.push({
        source: "invitation",
        grant_id: row.id,
        share_id: null,
        role: row.role,
        options: optionsOf(row),
        link_disabled: false
      });
      continue;
    }
    const share = await loadShare(row.share_id);
    items.push({
      source: "link",
      grant_id: row.id,
      share_id: row.share_id,
      role: row.role,
      // A link removed with its document leaves nothing to read.
      options: share ? optionsOf(share) : { ...NO_OPTIONS },
      link_disabled: share ? share.isRevoked : true
    });
  }
  return items;
}

function ownerGrant(): AccessGrantItem {
  return {
    source: "owner",
    grant_id: null,
    share_id: null,
    role: "owner",
    options: { ...ALL_OPTIONS },
    link_disabled: false
  };
}

/** The document row behind an access decision. */
export interface AccessDocument {
  id: string;
  user_id: string;
}

/**
 * The grants of `userId` on a loaded document, without combining them.
 * Empty for a person with no grant.
 */
export async function grantsOn(
  kind: AccessKind,
  document: AccessDocument & { access?: string | null },
  userId: string
): Promise<AccessGrantItem[]> {
  const grants: AccessGrantItem[] = [];
  if (document.user_id === userId) grants.push(ownerGrant());
  if (kind === "workflow") {
    const rows = await WorkflowCollaborator.listFor(document.id, userId);
    grants.push(
      ...(await grantItems(rows, async (id) => {
        // SAFETY: WorkflowShare.get returns a WorkflowShare row or null.
        const share = (await WorkflowShare.get(id)) as WorkflowShare | null;
        return share && share.workflow_id === document.id ? share : null;
      }))
    );
    if (document.access === "public" && grants.length === 0) {
      grants.push({
        source: "public",
        grant_id: null,
        share_id: null,
        role: "viewer",
        options: { ...NO_OPTIONS },
        link_disabled: false
      });
    }
    return grants;
  }
  const rows = await DocumentCollaborator.listFor(kind, document.id, userId);
  grants.push(
    ...(await grantItems(rows, async (id) => {
      // SAFETY: DocumentShare.get returns a DocumentShare row or null.
      const share = (await DocumentShare.get(id)) as DocumentShare | null;
      return share &&
        share.document_type === kind &&
        share.document_id === document.id
        ? share
        : null;
    }))
  );
  return grants;
}

/** Load the row of any kind that carries grants. */
export async function loadAccessDocument(
  kind: AccessKind,
  id: string,
  userId?: string
): Promise<(AccessDocument & { access?: string | null }) | null> {
  if (kind === "workflow") {
    if (userId !== undefined) {
      return Workflow.find(userId, id);
    }
    // SAFETY: Workflow.get returns a Workflow row or null.
    const workflow = (await Workflow.get(id)) as Workflow | null;
    return workflow ?? null;
  }
  return loadSharedDocument(kind, id, userId);
}

/**
 * The effective access of `userId` on a document: role, options and the
 * grants that give them. `null` when the person has no access or the
 * document does not exist.
 */
export async function effectiveAccess(
  userId: string,
  kind: AccessKind,
  id: string
): Promise<EffectiveAccessItem | null> {
  const document = await loadAccessDocument(kind, id, userId);
  if (!document) return null;
  return combineGrants(await grantsOn(kind, document, userId));
}

/**
 * Like {@link effectiveAccess}, from ownership and collaborator grants only.
 * A workflow's `public` setting gives nothing here. Receive and transfer
 * read and write original files, which public viewing never offers.
 */
export async function grantedAccess(
  userId: string,
  kind: AccessKind,
  id: string
): Promise<EffectiveAccessItem | null> {
  const document = await loadAccessDocument(kind, id, userId);
  if (!document) return null;
  const grants = await grantsOn(kind, document, userId);
  return combineGrants(grants.filter((grant) => grant.source !== "public"));
}

/** Whether an access may read the document's saved versions (AC26). */
export function mayReadHistory(access: EffectiveAccessItem | null): boolean {
  return access !== null && access.options.allow_history;
}

/** The fields every shared document row carries. */
export interface SharedDocumentRow {
  id: string;
  user_id: string;
  name: string;
  updated_at: string;
}

/** Whether the caller holds at least `minimum` on the document. */
export async function hasDocumentRole(
  type: SharedDocumentType,
  document: Pick<SharedDocumentRow, "id" | "user_id">,
  userId: string,
  minimum: DocumentRole
): Promise<boolean> {
  if (document.user_id === userId) return true;
  if (minimum === "owner") return false;
  const grant = await DocumentCollaborator.findFor(type, document.id, userId);
  return grant !== null && ROLE_RANK[grant.role] >= ROLE_RANK[minimum];
}

export interface SharedDocumentRows {
  storyboard: Storyboard;
  script: Script;
  timeline: TimelineSequence;
  sketch: ImageDocument;
  application: Application;
  jsscript: JsScript;
}

interface SharedLoader<T> {
  findById(id: string): Promise<T | null>;
  getExact(id: string): Promise<T | null>;
  getForUser(userId: string, id: string): Promise<T | null>;
  getMany(ids: readonly string[]): Promise<T[]>;
}

interface SharedLoaderMap {
  storyboard: SharedLoader<Storyboard>;
  script: SharedLoader<Script>;
  timeline: SharedLoader<TimelineSequence>;
  sketch: SharedLoader<ImageDocument>;
  application: SharedLoader<Application>;
  jsscript: SharedLoader<JsScript>;
}

const SHARED_LOADERS = {
  storyboard: {
    findById: (id) => Storyboard.findById(id),
    getExact: (id) => Storyboard.getExact<Storyboard>(id),
    getForUser: (userId, id) => Storyboard.getForUser<Storyboard>(userId, id),
    getMany: (ids) => Storyboard.getMany<Storyboard>(ids)
  },
  script: {
    findById: (id) => Script.findById(id),
    getExact: (id) => Script.getExact<Script>(id),
    getForUser: (userId, id) => Script.getForUser<Script>(userId, id),
    getMany: (ids) => Script.getMany<Script>(ids)
  },
  timeline: {
    findById: (id) => TimelineSequence.findById(id),
    getExact: (id) => TimelineSequence.getExact<TimelineSequence>(id),
    getForUser: (userId, id) => TimelineSequence.getForUser<TimelineSequence>(userId, id),
    getMany: (ids) => TimelineSequence.getMany<TimelineSequence>(ids)
  },
  sketch: {
    findById: (id) => ImageDocument.findById(id),
    getExact: (id) => ImageDocument.getExact<ImageDocument>(id),
    getForUser: (userId, id) => ImageDocument.getForUser<ImageDocument>(userId, id),
    getMany: (ids) => ImageDocument.getMany<ImageDocument>(ids)
  },
  application: {
    findById: (id) => Application.findById(id),
    getExact: (id) => Application.getExact<Application>(id),
    getForUser: (userId, id) => Application.getForUser<Application>(userId, id),
    getMany: (ids) => Application.getMany<Application>(ids)
  },
  jsscript: {
    findById: (id) => JsScript.findById(id),
    getExact: (id) => JsScript.getExact<JsScript>(id),
    getForUser: (userId, id) => JsScript.getForUser<JsScript>(userId, id),
    getMany: (ids) => JsScript.getMany<JsScript>(ids)
  }
} satisfies SharedLoaderMap;

function sharedLoader<K extends SharedDocumentType>(type: K): SharedLoader<SharedDocumentRows[K]> {
  // SAFETY: SHARED_LOADERS maps each SharedDocumentType K to SharedLoader<SharedDocumentRows[K]>.
  return SHARED_LOADERS[type] as SharedLoader<SharedDocumentRows[K]>;
}

/**
 * Load a shared document row by exact id without prefix matching.
 */
export function loadSharedDocumentExact<K extends SharedDocumentType>(
  type: K,
  id: string
): Promise<SharedDocumentRows[K] | null> {
  return sharedLoader(type).getExact(id);
}

/**
 * Load any shared document row by kind and id. When `userId` is provided,
 * 12-char short-id resolution is scoped to rows the caller owns or holds a
 * collaborator grant on so colliding prefixes across tenants never leak or
 * trigger `AmbiguousResourceIdError`.
 */
export async function loadSharedDocument<K extends SharedDocumentType>(
  type: K,
  id: string,
  userId?: string
): Promise<SharedDocumentRows[K] | null> {
  const loader = sharedLoader(type);
  if (userId === undefined) {
    return loader.findById(id);
  }
  const exact = await loader.getExact(id);
  if (exact) return exact;
  if (!isShortResourceId(id)) return null;

  const owned = await loader.getForUser(userId, id);
  const grants = await DocumentCollaborator.listForUser(userId);
  const grantedIds = [
    ...new Set(
      grants
        .filter(
          (grant) =>
            grant.document_type === type &&
            grant.document_id.startsWith(id) &&
            grant.document_id !== owned?.id
        )
        .map((grant) => grant.document_id)
    )
  ];
  if (grantedIds.length === 0) return owned;
  const grantedRows = await loader.getMany(grantedIds);
  const totalMatches = (owned ? 1 : 0) + grantedRows.length;
  if (totalMatches > 1) {
    throw new AmbiguousResourceIdError(
      id,
      `short id "${id}" matches more than one row; use the full id`
    );
  }
  return owned ?? grantedRows[0] ?? null;
}

const MANY_LOADERS = {
  storyboard: (ids) => Storyboard.getMany<Storyboard>(ids),
  script: (ids) => Script.getMany<Script>(ids),
  timeline: (ids) => TimelineSequence.getMany<TimelineSequence>(ids),
  sketch: (ids) => ImageDocument.getMany<ImageDocument>(ids),
  application: (ids) => Application.getMany<Application>(ids),
  jsscript: (ids) => JsScript.getMany<JsScript>(ids)
} satisfies Record<
  SharedDocumentType,
  (ids: readonly string[]) => Promise<SharedDocumentRow[]>
>;

/**
 * Shared document rows by kind and full id, one query per kind. A missing
 * id gives no row.
 */
export async function loadSharedDocuments(
  refs: ReadonlyArray<{ type: SharedDocumentType; id: string }>
): Promise<Map<string, SharedDocumentRow>> {
  const idsByType = new Map<SharedDocumentType, string[]>();
  for (const ref of refs) {
    const ids = idsByType.get(ref.type);
    if (ids) ids.push(ref.id);
    else idsByType.set(ref.type, [ref.id]);
  }
  const found = new Map<string, SharedDocumentRow>();
  await Promise.all(
    [...idsByType].map(async ([type, ids]) => {
      for (const row of await MANY_LOADERS[type](ids)) {
        found.set(`${type}:${row.id}`, row);
      }
    })
  );
  return found;
}

/**
 * Each person who holds a grant on a document, once, with their effective
 * role and options and the grants that give them (P6). The owner is left
 * out.
 */
export async function peopleOn(
  kind: AccessKind,
  document: AccessDocument,
  userIds: Iterable<string>
): Promise<Array<{ user_id: string; access: EffectiveAccessItem }>> {
  const people: Array<{ user_id: string; access: EffectiveAccessItem }> = [];
  for (const userId of new Set(userIds)) {
    if (userId === document.user_id) continue;
    const access = combineGrants(await grantsOn(kind, document, userId));
    if (access) people.push({ user_id: userId, access });
  }
  return people;
}
