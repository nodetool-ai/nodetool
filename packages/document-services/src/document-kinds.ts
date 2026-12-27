/**
 * What the save functions need to know about each document kind: how its row
 * is loaded, who may save it, which fields a save writes, and its snapshots.
 */

import {
  Application,
  changingAccess,
  ImageDocument,
  ImageDocumentVersion,
  JsScript,
  Script,
  Storyboard,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowCollaborator,
  WorkflowVersion,
  Project,
  timelineDocumentDurationMs,
  workflowFileLeftBy,
  type DocumentFileLocation,
  type FolderLockHandle,
  type FolderLockOps,
  type StoryboardDocument,
  type TimelineDocument,
  type WorkflowGraph,
  type WorkflowUpdateFields
} from "@nodetool-ai/models/documents";

export type { FolderLockHandle, FolderLockOps };
import { z } from "zod";
import {
  isString,
  type RefDocumentKind,
  type SceneClipClaim
} from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import type { PatchApplicationInput } from "@nodetool-ai/protocol/api-schemas/applications.js";
import {
  validateJsScriptDocument,
  type PatchJsScriptInput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { PatchScriptInput } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import {
  sceneClipClaim,
  type PatchStoryboardInput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { PatchTimelineInput } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import {
  hasDocumentRole,
  loadSharedDocument,
  loadSharedDocumentExact
} from "./access.js";
import { requireInScope, type ProjectScope } from "./reads/scope.js";
import { sketchSaveContent, type DocumentContent } from "./refs.js";
import {
  DocumentSaveRefusal,
  acceptedSchemaVersion,
  revisionToKeep,
  writerOf
} from "./save-rules.js";

/** A document write makes a snapshot when the newest autosave is this old. */
export const AUTOSAVE_VERSION_INTERVAL_MS = 5 * 60 * 1000;
/** Autosave snapshots kept per document. Older ones are pruned. */
export const MAX_AUTOSAVE_VERSIONS = 20;

/** The fields of a workflow save. An absent field keeps its stored value. */
export interface WorkflowSaveBody
  extends Omit<WorkflowUpdateFields, "graph" | "access" | "last_writer_instance" | "schema_version"> {
  graph: WorkflowGraph;
  /** Only the owner can change it. An editor's value is ignored. */
  access?: "public" | "private";
  /** The version row every save with this makes, whatever the cadence. */
  version?: {
    saveType: "autosave" | "checkpoint";
    description?: string;
    /** Autosaves to keep. */
    maxAutosaves: number;
  };
}

/** The fields of a sketch save. An absent field keeps its stored value. */
export interface SketchSaveBody {
  name?: string;
  width?: number;
  height?: number;
  backgroundColor?: string;
  document?: object;
  thumbnailAssetId?: string | null;
}

/** The parsed body of a save, per kind. */
export interface SaveBodies {
  workflow: WorkflowSaveBody;
  timeline: PatchTimelineInput;
  storyboard: PatchStoryboardInput;
  script: PatchScriptInput;
  sketch: SketchSaveBody;
  application: PatchApplicationInput;
  jsscript: PatchJsScriptInput;
}

export interface DocumentRows {
  workflow: Workflow;
  timeline: TimelineSequence;
  storyboard: Storyboard;
  script: Script;
  sketch: ImageDocument;
  application: Application;
  jsscript: JsScript;
}

export interface SnapshotRows {
  workflow: WorkflowVersion;
  timeline: TimelineSequenceVersion;
  storyboard: never;
  script: never;
  sketch: ImageDocumentVersion;
  application: never;
  jsscript: never;
}

/** What a host adds to a save. */
export interface SaveHost {
  /** Refuses when `userId` may not make a workflow public. */
  allowPublic?(userId: string): Promise<void>;
  /** Runs after the commit with the workflow stored now, also on a replay. */
  workflowSaved?(workflow: Workflow): Promise<void>;
  /** A step after the commit failed. The save itself is stored. */
  afterCommitFailed?(step: string, documentId: string, cause: unknown): void;
  /**
   * The caller reads only the revision. `save` of the module then answers at
   * the commit with the revision and runs phase 3 after the answer.
   */
  answerAtCommit?: boolean;
  /**
   * Host filesystem primitives for cross-process folder locks
   * (`openExclusive`, `link`, `readlink`, optional `rmdir`). On Node, provide
   * `createNodeFolderLockOps()`; in QuickJS, back with `globalThis.__host.folders`.
   */
  folderLockOps?: FolderLockOps;
}

/** One save of one document. */
export interface SaveDocumentRequest<K extends RefDocumentKind = RefDocumentKind> {
  kind: K;
  id: string;
  userId: string;
  /** The parsed body. */
  body: SaveBodies[K];
  /** The revision the save replaces. Absent: the revision stored now. */
  baseUpdatedAt?: string;
  /** See `documentMutationId` in the protocol. */
  mutationId?: string;
  /** The editing instance of the save. */
  editingInstance?: string;
  /** The schema version of the document in `body`. */
  schemaVersion?: number;
  /** True for a request without the protocol header. */
  legacyClient?: boolean;
  /**
   * The projects the save may touch (daemon.md 5.4). The stored project and a
   * target project must both be inside it. Absent: no limit.
   */
  scope?: ProjectScope;
  host?: SaveHost;
  /**
   * Takes phase 3, which then runs after the save answers. Absent: the save
   * answers after phase 3.
   */
  afterReply?: (work: () => Promise<void>) => void;
}

/** The write a save makes, decided before its transaction. */
export interface SavePlan<K extends RefDocumentKind> {
  /** The content the attach rule reads, or undefined when the save has none. */
  content: DocumentContent;
  /**
   * The stored content as prepare parsed it. The attach rule reads it instead
   * of parsing the stored text again.
   */
  stored?: DocumentContent;
  /** The compare-and-set. It may call only the database. */
  write(expectedUpdatedAt: string): Promise<DocumentRows[K] | null>;
  /** The snapshot of the new row, null when none is due. Only the database. */
  snapshot?(row: DocumentRows[K]): Promise<SnapshotRows[K] | null>;
  /** The file a workflow leaves behind in another project. */
  previousFile?: DocumentFileLocation | null;
}

export interface DocumentKind<K extends RefDocumentKind> {
  notFoundCode: ApiErrorCode;
  notFoundMessage: string;
  conflictMessage: string;
  load(id: string, userId?: string): Promise<DocumentRows[K] | null>;
  loadExact?(id: string): Promise<DocumentRows[K] | null>;
  mayEdit(row: DocumentRows[K], userId: string): Promise<boolean>;
  /** The stored schema version, for a kind that records one. */
  schemaVersion?(row: DocumentRows[K]): number;
  prepare(
    row: DocumentRows[K],
    request: SaveDocumentRequest<K>
  ): Promise<SavePlan<K>>;
  pruneSnapshots?(id: string, request: SaveDocumentRequest<K>): Promise<void>;
  /** Remove a document of `userId`. False when there is none. */
  remove(userId: string, id: string): Promise<boolean>;
}

/** Whether a snapshot is due, from when the newest autosave was made. */
async function snapshotDue(newestAutosaveAt: Promise<string | null>): Promise<boolean> {
  const newest = await newestAutosaveAt;
  return (
    newest === null ||
    Date.now() - Date.parse(newest) >= AUTOSAVE_VERSION_INTERVAL_MS
  );
}

function modifiedMessage(label: string): string {
  return `${label} was modified since last read (optimistic concurrency conflict)`;
}

function editable(kind: Exclude<RefDocumentKind, "workflow">) {
  return (row: { id: string; user_id: string }, userId: string): Promise<boolean> =>
    hasDocumentRole(kind, row, userId, "editor");
}

/** The stored document with the fields an editor's save sent. */
function mergedTimelineDocument(
  current: TimelineDocument,
  sent: NonNullable<PatchTimelineInput["document"]>
): TimelineDocument {
  return {
    workingColorSpaceVersion: sent.workingColorSpaceVersion ?? current.workingColorSpaceVersion,
    dropFrame: sent.dropFrame ?? current.dropFrame,
    tracks: sent.tracks ?? current.tracks,
    trackFolders: sent.trackFolders ?? current.trackFolders,
    // SAFETY: the save schema checked the sent clips against the timeline clip schema.
    clips: (sent.clips as TimelineDocument["clips"]) ?? current.clips,
    markers: sent.markers ?? current.markers,
    storyboardMaterializations: sent.storyboardMaterializations ?? current.storyboardMaterializations,
    transcript: sent.transcript ?? current.transcript,
    scriptEnabled: sent.scriptEnabled ?? current.scriptEnabled,
    tempo: sent.tempo ?? current.tempo,
    master: sent.master ?? current.master,
    music: sent.music ?? current.music,
    camera2d: sent.camera2d === undefined ? current.camera2d : sent.camera2d,
    setup: sent.setup ?? current.setup,
    mediaTracks: sent.mediaTracks ?? current.mediaTracks,
    // Lineage is set when a sequence is retargeted; a save keeps it.
    templateId: current.templateId,
    // The authoring code and its scene hashes belong to the server. An
    // editor save never carries them, and must not remove them.
    source: current.source
  };
}

type StoryboardShotLike = {
  id: string;
  status?: string;
  clip?: {
    asset_id?: string | null;
    uri?: string | null;
    temp_id?: unknown;
  } | null;
};

type StoryboardDocumentLike = {
  shots: readonly StoryboardShotLike[];
  screenplay?: { shots?: readonly StoryboardShotLike[] } | null;
  scene_clip_claims?: readonly SceneClipClaim[];
};

const storedSceneClipClaimsSchema = z.object({
  scene_clip_claims: z.array(z.unknown()).optional()
});

function shotClipIdentity(shot: StoryboardShotLike | undefined): string | null {
  const clip = shot?.clip;
  if (!clip) return null;
  if (clip.asset_id) {
    return `asset:${clip.asset_id}`;
  }
  if (clip.uri) {
    return `uri:${clip.uri}`;
  }
  if (isString(clip.temp_id) && clip.temp_id.length > 0) {
    return `temp:${clip.temp_id}`;
  }
  return "present";
}

function readStoredSceneClipClaims(doc: StoryboardDocument): SceneClipClaim[] {
  const parsed = storedSceneClipClaimsSchema.safeParse(doc);
  if (!parsed.success || !parsed.data.scene_clip_claims) return [];
  const claims: SceneClipClaim[] = [];
  for (const entry of parsed.data.scene_clip_claims) {
    const valid = sceneClipClaim.safeParse(entry);
    if (valid.success) {
      claims.push(valid.data);
    }
  }
  return claims;
}

interface SyncedStoryboardShots {
  shots: StoryboardShotLike[];
  changed: boolean;
}

function syncGeneratingShotStatuses(
  shots: readonly StoryboardShotLike[],
  generatingShotIds: ReadonlySet<string>
): SyncedStoryboardShots {
  let changed = false;
  const updated = shots.map((shot) => {
    if (generatingShotIds.has(shot.id) && shot.status !== "clip_generating") {
      changed = true;
      return { ...shot, status: "clip_generating" };
    }
    return shot;
  });
  return { shots: updated, changed };
}

/**
 * The stored storyboard document with the fields an editor's save sent.
 *
 * Server-owned `scene_clip_claims` (and the `clip_generating` status on shots
 * covered by a preserved active claim) survive ordinary client saves that omit
 * `scene_clip_claims`. A stored claim is dropped when its lease expired, any
 * claimed shot was deleted, or its owner shot's active clip was explicitly
 * replaced by the client.
 */
export function mergedStoryboardDocument<T extends StoryboardDocumentLike>(
  current: StoryboardDocument,
  sent: T,
  now = Date.now()
): T {
  // Callers that explicitly send `scene_clip_claims` (including `[]`) own the
  // field and are not overridden by stored claims.
  if (sent.scene_clip_claims !== undefined) {
    return sent;
  }
  const storedClaims = readStoredSceneClipClaims(current);
  if (storedClaims.length === 0) {
    return sent;
  }

  const storedShotsById = new Map(current.shots.map((shot) => [shot.id, shot]));
  const sentShotsById = new Map(sent.shots.map((shot) => [shot.id, shot]));

  const preservedClaims: SceneClipClaim[] = [];
  const preservedGeneratingShotIds = new Set<string>();

  for (const claim of storedClaims) {
    if (claim.lease_until <= now) continue;
    const sentOwner = sentShotsById.get(claim.owner_shot_id);
    if (!sentOwner) continue;
    if (!claim.shot_ids.every((id) => sentShotsById.has(id))) continue;

    const storedOwner = storedShotsById.get(claim.owner_shot_id);
    const storedClipKey = shotClipIdentity(storedOwner);
    const sentClipKey = shotClipIdentity(sentOwner);
    if (sentClipKey !== null && sentClipKey !== storedClipKey) {
      continue;
    }

    preservedClaims.push(claim);
    for (const shotId of [claim.owner_shot_id, ...claim.shot_ids]) {
      if (storedShotsById.get(shotId)?.status === "clip_generating") {
        preservedGeneratingShotIds.add(shotId);
      }
    }
  }

  if (preservedClaims.length === 0) {
    return sent;
  }

  const { shots, changed: shotsChanged } = syncGeneratingShotStatuses(
    sent.shots,
    preservedGeneratingShotIds
  );

  const syncedScreenplayShots = sent.screenplay?.shots
    ? syncGeneratingShotStatuses(
        sent.screenplay.shots,
        preservedGeneratingShotIds
      )
    : null;
  const screenplayShotsChanged = syncedScreenplayShots?.changed ?? false;

  if (!shotsChanged && !screenplayShotsChanged) {
    return {
      ...sent,
      scene_clip_claims: preservedClaims
    };
  }

  if (sent.screenplay && screenplayShotsChanged && syncedScreenplayShots) {
    return {
      ...sent,
      shots: shotsChanged ? shots : sent.shots,
      screenplay: { ...sent.screenplay, shots: syncedScreenplayShots.shots },
      scene_clip_claims: preservedClaims
    };
  }

  return {
    ...sent,
    shots,
    scene_clip_claims: preservedClaims
  };
}

/** Refuse an invalid document as the caller's error, not a server fault. */
export function assertValidJsScript(
  document: NonNullable<PatchJsScriptInput["document"]>
): void {
  const errors = validateJsScriptDocument(document).filter(
    (issue) => issue.severity === "error"
  );
  if (errors.length > 0) {
    throw new DocumentSaveRefusal(
      ApiErrorCode.INVALID_INPUT,
      `invalid js script document: ${errors
        .map((issue) => issue.message)
        .join("; ")}`,
      400
    );
  }
}

const timeline: DocumentKind<"timeline"> = {
  notFoundCode: ApiErrorCode.NOT_FOUND,
  notFoundMessage: "Timeline sequence not found",
  conflictMessage: "Timeline has been modified since last load",
  load: (id, userId) => loadSharedDocument("timeline", id, userId),
  loadExact: (id) => loadSharedDocumentExact("timeline", id),
  mayEdit: editable("timeline"),
  schemaVersion: (row) => row.schema_version,
  async prepare(row, request) {
    const { body } = request;
    const fields: Parameters<typeof TimelineSequence.updateFieldsIfUnchanged>[2] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.fps !== undefined) fields.fps = body.fps;
    if (body.width !== undefined) fields.width = body.width;
    if (body.height !== undefined) fields.height = body.height;
    if (body.durationMs !== undefined) fields.duration_ms = body.durationMs;
    if (body.document === undefined) {
      return {
        content: undefined,
        write: (expected) =>
          TimelineSequence.updateFieldsIfUnchanged(row.id, expected, fields)
      };
    }
    const writer = writerOf(request.userId, request.editingInstance);
    const stored = row.toDocument();
    const merged = mergedTimelineDocument(stored, body.document);
    fields.document = JSON.stringify(merged);
    fields.duration_ms ??= timelineDocumentDurationMs(merged);
    fields.schema_version = acceptedSchemaVersion(
      "timeline",
      row.schema_version,
      request.schemaVersion,
      request.legacyClient === true
    );
    fields.last_writer_instance = writer;
    const keep = revisionToKeep("timeline", row, {
      writer,
      base: request.baseUpdatedAt
    });
    return {
      content: fields.document,
      stored,
      write: (expected) =>
        TimelineSequence.updateFieldsIfUnchanged(row.id, expected, fields, undefined, keep, merged),
      async snapshot(written) {
        if (!(await snapshotDue(TimelineSequenceVersion.newestAutosaveAt(row.id)))) {
          return null;
        }
        return TimelineSequenceVersion.snapshot(written, { saveType: "autosave" });
      }
    };
  },
  pruneSnapshots: (id) =>
    TimelineSequenceVersion.pruneAutosaves(id, MAX_AUTOSAVE_VERSIONS),
  remove: (userId, id) => TimelineSequence.deleteOwned(userId, id)
};

const sketch: DocumentKind<"sketch"> = {
  notFoundCode: ApiErrorCode.NOT_FOUND,
  notFoundMessage: "Image document not found",
  conflictMessage: modifiedMessage("Document"),
  load: (id, userId) => loadSharedDocument("sketch", id, userId),
  loadExact: (id) => loadSharedDocumentExact("sketch", id),
  mayEdit: editable("sketch"),
  async prepare(row, { body }) {
    const fields: Parameters<typeof ImageDocument.updateFieldsIfUnchanged>[2] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.width !== undefined) fields.width = body.width;
    if (body.height !== undefined) fields.height = body.height;
    if (body.backgroundColor !== undefined) fields.background_color = body.backgroundColor;
    if (body.thumbnailAssetId !== undefined) fields.thumbnail_asset_id = body.thumbnailAssetId;
    if (body.document !== undefined) fields.document = JSON.stringify(body.document);
    return {
      content: sketchSaveContent(row, fields),
      write: (expected) => ImageDocument.updateFieldsIfUnchanged(row.id, expected, fields),
      async snapshot(written) {
        if (
          body.document === undefined ||
          !(await snapshotDue(ImageDocumentVersion.newestAutosaveAt(row.id)))
        ) {
          return null;
        }
        return ImageDocumentVersion.snapshot(written, { saveType: "autosave" });
      }
    };
  },
  pruneSnapshots: (id) =>
    ImageDocumentVersion.pruneAutosaves(id, MAX_AUTOSAVE_VERSIONS),
  remove: (userId, id) => ImageDocument.deleteOwned(userId, id)
};

const storyboard: DocumentKind<"storyboard"> = {
  notFoundCode: ApiErrorCode.NOT_FOUND,
  notFoundMessage: "Storyboard not found",
  conflictMessage: modifiedMessage("Storyboard"),
  load: (id, userId) => loadSharedDocument("storyboard", id, userId),
  loadExact: (id) => loadSharedDocumentExact("storyboard", id),
  mayEdit: editable("storyboard"),
  async prepare(row, { body }) {
    const fields: Parameters<typeof Storyboard.updateFieldsIfUnchanged>[2] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.document !== undefined) {
      const merged = mergedStoryboardDocument(row.toDocument(), body.document);
      fields.document = JSON.stringify(merged);
    }
    if (body.timelineId !== undefined) fields.timeline_id = body.timelineId;
    return {
      content: fields.document,
      write: (expected) => Storyboard.updateFieldsIfUnchanged(row.id, expected, fields)
    };
  },
  remove: (userId, id) => Storyboard.deleteOwned(userId, id)
};

const script: DocumentKind<"script"> = {
  notFoundCode: ApiErrorCode.NOT_FOUND,
  notFoundMessage: "Script not found",
  conflictMessage: modifiedMessage("Script"),
  load: (id, userId) => loadSharedDocument("script", id, userId),
  loadExact: (id) => loadSharedDocumentExact("script", id),
  mayEdit: editable("script"),
  async prepare(row, { body }) {
    const fields: Parameters<typeof Script.updateFieldsIfUnchanged>[2] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.document !== undefined) fields.document = JSON.stringify(body.document);
    if (body.timelineId !== undefined) fields.timeline_id = body.timelineId;
    if (body.storyboardId !== undefined) fields.storyboard_id = body.storyboardId;
    return {
      content: fields.document,
      write: (expected) => Script.updateFieldsIfUnchanged(row.id, expected, fields)
    };
  },
  remove: (userId, id) => Script.deleteOwned(userId, id)
};

const jsscript: DocumentKind<"jsscript"> = {
  notFoundCode: ApiErrorCode.NOT_FOUND,
  notFoundMessage: "JS script not found",
  conflictMessage: modifiedMessage("JS script"),
  load: (id, userId) => loadSharedDocument("jsscript", id, userId),
  loadExact: (id) => loadSharedDocumentExact("jsscript", id),
  mayEdit: editable("jsscript"),
  async prepare(row, { body }) {
    const fields: Parameters<typeof JsScript.updateFieldsIfUnchanged>[2] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.document !== undefined) {
      assertValidJsScript(body.document);
      fields.document = JSON.stringify(body.document);
    }
    return {
      content: fields.document,
      write: (expected) => JsScript.updateFieldsIfUnchanged(row.id, expected, fields)
    };
  },
  remove: (userId, id) => JsScript.deleteOwned(userId, id)
};

const application: DocumentKind<"application"> = {
  notFoundCode: ApiErrorCode.NOT_FOUND,
  notFoundMessage: "Application not found",
  conflictMessage: modifiedMessage("Application"),
  load: (id, userId) => loadSharedDocument("application", id, userId),
  loadExact: (id) => loadSharedDocumentExact("application", id),
  mayEdit: editable("application"),
  async prepare(row, { body }) {
    const fields: Parameters<typeof Application.updateFieldsIfUnchanged>[2] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.description !== undefined) fields.description = body.description;
    if (body.document !== undefined) {
      if (row.toDocument().recipe && body.document.recipe === undefined) {
        throw new DocumentSaveRefusal(
          ApiErrorCode.INVALID_INPUT,
          "Recipe metadata cannot be removed by an ordinary Application document update. Use a Recipe-compatible client.",
          400
        );
      }
      fields.document = JSON.stringify(body.document);
    }
    return {
      content: fields.document,
      write: (expected) => Application.updateFieldsIfUnchanged(row.id, expected, fields)
    };
  },
  // The model's delete is the cascade: the child tables carry no owner check
  // of their own, so a row left behind goes to whoever next claims this id.
  async remove(userId, id) {
    const row = await Application.getForUser<Application>(userId, id);
    if (!row) return false;
    return changingAccess([{ kind: "application", id: row.id }], async () => {
      await row.delete();
      return true;
    });
  }
};

const workflow: DocumentKind<"workflow"> = {
  notFoundCode: ApiErrorCode.WORKFLOW_NOT_FOUND,
  notFoundMessage: "Workflow not found",
  conflictMessage: modifiedMessage("Workflow"),
  load: async (id, userId) =>
    userId !== undefined
      ? Workflow.findForEdit(userId, id)
      : ((await Workflow.get<Workflow>(id)) ?? null),
  loadExact: (id) => Workflow.getExact<Workflow>(id),
  async mayEdit(row, userId) {
    if (row.user_id === userId) return true;
    return (await WorkflowCollaborator.findFor(row.id, userId))?.role === "editor";
  },
  schemaVersion: (row) => row.schema_version,
  async prepare(row, request) {
    const { access, project_id: projectId, version, ...sent } = request.body;
    const { userId, host } = request;
    const isOwner = row.user_id === userId;
    const fields: WorkflowUpdateFields = { ...sent };
    if (projectId !== undefined) {
      // A move needs the target project in scope, as well as the stored one.
      requireInScope(request.scope, row.user_id, projectId, "the target project");
      if (projectId !== row.project_id) {
        if (!isOwner) throw notFound(workflow);
        if (projectId !== "default") await Project.requireOwned(userId, projectId);
      }
      if (isOwner) fields.project_id = projectId;
    }
    if (isOwner && access !== undefined) {
      if (access === "public" && row.access !== "public") {
        await host?.allowPublic?.(userId);
      }
      fields.access = access;
    }
    const writer = writerOf(userId, request.editingInstance);
    fields.schema_version = acceptedSchemaVersion(
      "workflow",
      row.schema_version,
      request.schemaVersion,
      request.legacyClient === true
    );
    fields.last_writer_instance = writer;
    const keep = revisionToKeep("workflow", row, {
      writer,
      base: request.baseUpdatedAt
    });
    const left = await workflowFileLeftBy(row.id, fields.project_id);
    return {
      content: sent.graph,
      // A later save can replace the hash on the row before the file is removed.
      previousFile: left && { ...left, file_hash: row.file_hash },
      write: (expected) =>
        Workflow.updateFieldsIfUnchanged(row.id, expected, fields, undefined, keep),
      async snapshot(written) {
        if (!version) return null;
        const made = new WorkflowVersion({
          workflow_id: row.id,
          user_id: userId,
          graph: sent.graph,
          version: await WorkflowVersion.nextVersion(row.id),
          save_type: version.saveType,
          name: written.name,
          description: version.description ?? written.description
        });
        await made.save();
        return made;
      }
    };
  },
  async pruneSnapshots(id, { body }) {
    if (body.version) {
      await WorkflowVersion.pruneOldAutosaves(id, body.version.maxAutosaves);
    }
  },
  // A workflow row can be recreated under the same id, so `deleteOwned`
  // carries the collaborator and share rows with it.
  remove: (userId, id) => Workflow.deleteOwned(userId, id)
};

export const DOCUMENT_KINDS = {
  workflow,
  timeline,
  storyboard,
  script,
  sketch,
  application,
  jsscript
} satisfies { [K in RefDocumentKind]: DocumentKind<K> };

/** The refusal for a document the caller cannot reach or that is gone. */
export function notFound(kind: {
  notFoundCode: ApiErrorCode;
  notFoundMessage: string;
}): DocumentSaveRefusal {
  return new DocumentSaveRefusal(kind.notFoundCode, kind.notFoundMessage, 404);
}
