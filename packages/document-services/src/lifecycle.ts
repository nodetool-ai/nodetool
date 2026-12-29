/**
 * Creating and removing a document, for every kind `saveDocument` saves.
 *
 * A caller may name the id of a new document. Creating it again returns the
 * row that exists, so a retried create makes one document. An id another
 * user holds is answered as a missing one.
 */

import {
  Application,
  ApplicationIdInUseError,
  DocumentRefs,
  ImageDocument,
  InvalidApplicationIdError,
  JsScript,
  Project,
  Script,
  Storyboard,
  TimelineSequence,
  Workflow,
  createTimeOrderedUuid,
  emptyScriptDocument,
  emptyStoryboardDocument,
  normalizeApplicationId,
  withFolderLockOps,
  type ImageDocumentData,
  type WorkflowGraph,
  type WorkflowUpdateFields
} from "@nodetool-ai/models/documents";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import {
  emptyJsScriptDocument,
  type CreateJsScriptInput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { CreateScriptInput } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { CreateImageDocumentInput } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import type { CreateStoryboardInput } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type {
  CreateTimelineInput,
  PatchTimelineInput
} from "@nodetool-ai/protocol/api-schemas/timeline.js";
import {
  DOCUMENT_KINDS,
  assertValidJsScript,
  notFound,
  type DocumentKind,
  type DocumentRows,
  type SaveHost
} from "./document-kinds.js";
import {
  isLimited,
  parseProjectScope,
  requireInScope,
  type ProjectScopeInput
} from "./reads/scope.js";
import { checkSaveAttach, publishSave } from "./refs.js";
import { DocumentSaveRefusal } from "./save-rules.js";

const DEFAULT_SKETCH_ACTIVE_TOOL = "brush";

/** The fields of a new workflow. */
export interface CreateWorkflowBody
  extends Omit<WorkflowUpdateFields, "graph" | "access" | "last_writer_instance" | "schema_version"> {
  /** The id, when an upsert names one. */
  id?: string;
  graph: WorkflowGraph;
  access?: "public" | "private";
  /** False admits no file of another person and skips the attach rule. */
  checkAttach?: boolean;
}

export interface CreateApplicationBody {
  id?: string;
  name: string;
  description: string;
  projectId: string;
  /** Runs only when the application does not exist yet. */
  document: () => Promise<object>;
}

/** The parsed body of a create, per kind. */
export interface CreateBodies {
  workflow: CreateWorkflowBody;
  timeline: CreateTimelineInput & { document?: PatchTimelineInput["document"] };
  storyboard: CreateStoryboardInput;
  script: CreateScriptInput;
  sketch: CreateImageDocumentInput & { document?: object };
  application: CreateApplicationBody;
  jsscript: CreateJsScriptInput;
}

export interface CreateDocumentRequest<K extends RefDocumentKind = RefDocumentKind> {
  kind: K;
  userId: string;
  body: CreateBodies[K];
  host?: SaveHost;
}

export interface RemoveDocumentRequest {
  kind: RefDocumentKind;
  id: string;
  userId: string;
  host?: SaveHost;
}

type Create<K extends RefDocumentKind> = (
  body: CreateBodies[K],
  userId: string,
  host: SaveHost | undefined
) => Promise<DocumentRows[K]>;

/**
 * Insert a new row, or answer the row that holds its id. The insert never
 * replaces a row: the caller's own row comes back, so a retried create makes
 * one document, and an id another user holds is refused like a missing one.
 */
async function insertOrExisting<K extends RefDocumentKind>(
  kind: K,
  id: string | undefined,
  userId: string,
  insert: () => Promise<DocumentRows[K] | null>
): Promise<DocumentRows[K]> {
  // SAFETY: DOCUMENT_KINDS maps each kind to the DocumentKind of that kind.
  const spec = DOCUMENT_KINDS[kind] as DocumentKind<K>;
  if (id) {
    const existing = await exactRow(spec, id);
    if (existing) {
      if (existing.user_id !== userId) throw notFound(spec);
      return existing;
    }
  }
  const created = await insert();
  if (created) return created;
  // Another create took the id after the lookup.
  const existing = id ? await exactRow(spec, id) : null;
  if (existing && existing.user_id === userId) return existing;
  throw notFound(spec);
}

/** The row with exactly this id. A model's lookup also answers a short id. */
async function exactRow<K extends RefDocumentKind>(
  spec: DocumentKind<K>,
  id: string
): Promise<DocumentRows[K] | null> {
  const row = spec.loadExact ? await spec.loadExact(id) : await spec.load(id);
  return row?.id === id ? row : null;
}

function clipsDurationMs(
  clips: readonly { startMs?: number; durationMs?: number }[]
): number {
  let maxEnd = 0;
  for (const clip of clips) {
    const end = (Number(clip.startMs) || 0) + (Number(clip.durationMs) || 0);
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

const createTimeline: Create<"timeline"> = (body, userId) =>
  insertOrExisting("timeline", body.id, userId, () => insertTimeline(body, userId));

async function insertTimeline(
  body: CreateBodies["timeline"],
  userId: string
): Promise<TimelineSequence | null> {
  const fields: ConstructorParameters<typeof TimelineSequence>[0] = {
    user_id: userId,
    project_id: body.projectId,
    name: body.name,
    fps: body.fps,
    width: body.width,
    height: body.height
  };
  // Set only when the client supplied one — the model defaults an id it
  // does not already own as a property.
  if (body.id) fields.id = body.id;
  // Lineage names one of the caller's own sequences, by its full id.
  if (body.templateId !== undefined) {
    const template = await TimelineSequence.findById(body.templateId);
    if (!template || template.user_id !== userId) {
      throw notFound(DOCUMENT_KINDS.timeline);
    }
    const templateDocument = template.toDocument();
    const document = body.document ?? {
      workingColorSpaceVersion: templateDocument.workingColorSpaceVersion,
      tracks: [],
      clips: [],
      markers: []
    };
    fields.document = JSON.stringify({
      ...document,
      workingColorSpaceVersion:
        document.workingColorSpaceVersion ??
        templateDocument.workingColorSpaceVersion,
      templateId: template.id
    });
  } else if (body.document !== undefined) {
    fields.document = JSON.stringify(body.document);
  }
  if (body.document !== undefined) {
    fields.duration_ms = clipsDurationMs(body.document.clips);
  }
  return TimelineSequence.insertNew(fields);
}

const createSketch: Create<"sketch"> = (body, userId) =>
  insertOrExisting("sketch", body.id, userId, () => insertSketch(body, userId));

async function insertSketch(
  body: CreateBodies["sketch"],
  userId: string
): Promise<ImageDocument | null> {
  const now = new Date().toISOString();
  const fields: ConstructorParameters<typeof ImageDocument>[0] = {
    user_id: userId,
    project_id: body.projectId,
    name: body.name,
    width: body.width,
    height: body.height,
    background_color: body.backgroundColor,
    document: JSON.stringify(body.document ?? emptySketch(body, now)),
    created_at: now,
    updated_at: now
  };
  if (body.id) fields.id = body.id;
  return ImageDocument.insertNew(fields);
}

function emptySketch(
  size: Pick<CreateImageDocumentInput, "width" | "height" | "backgroundColor">,
  now: string
): ImageDocumentData {
  const initialLayerId = createTimeOrderedUuid();
  return {
    sketch: {
      version: 3,
      canvas: {
        width: size.width,
        height: size.height,
        backgroundColor: size.backgroundColor
      },
      layers: [
        {
          id: initialLayerId,
          name: "Layer 1",
          type: "raster",
          visible: true,
          opacity: 1,
          locked: false,
          alphaLock: false,
          blendMode: "normal",
          data: null,
          transform: { x: 0, y: 0 },
          contentBounds: { x: 0, y: 0, width: size.width, height: size.height },
          effects: []
        }
      ],
      activeLayerId: initialLayerId,
      maskLayerId: null,
      activeTool: DEFAULT_SKETCH_ACTIVE_TOOL,
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      history: [],
      historyIndex: -1,
      metadata: { createdAt: now, updatedAt: now }
    },
    layerBindings: []
  };
}

const createStoryboard: Create<"storyboard"> = (body, userId) =>
  insertOrExisting("storyboard", body.id, userId, () =>
    Storyboard.insertNew({
      id: body.id,
      user_id: userId,
      project_id: body.projectId,
      name: body.name,
      document: JSON.stringify(body.document ?? emptyStoryboardDocument())
    })
  );

const createScript: Create<"script"> = async (body, userId) => {
  const personal = await Project.migrateToPersonal(userId);
  const projectId =
    !body.projectId || body.projectId === "default"
      ? personal.project.id
      : body.projectId;
  if (
    projectId !== personal.project.id &&
    !(await Project.findOwned(userId, projectId))
  ) {
    throw new DocumentSaveRefusal(ApiErrorCode.NOT_FOUND, "Project not found", 404);
  }
  return insertOrExisting("script", body.id, userId, () =>
    Script.insertNew({
      id: body.id,
      user_id: userId,
      project_id: projectId,
      name: body.name,
      document: JSON.stringify(body.document ?? emptyScriptDocument())
    })
  );
};

const createJsScript: Create<"jsscript"> = async (body, userId) => {
  if (body.document !== undefined) assertValidJsScript(body.document);
  return insertOrExisting("jsscript", body.id, userId, () => insertJsScript(body, userId));
};

async function insertJsScript(
  body: CreateBodies["jsscript"],
  userId: string
): Promise<JsScript | null> {
  const fields: ConstructorParameters<typeof JsScript>[0] = {
    user_id: userId,
    project_id: body.projectId,
    name: body.name,
    document: JSON.stringify(body.document ?? emptyJsScriptDocument())
  };
  if (body.id) fields.id = body.id;
  return JsScript.insertNew(fields);
}

function invalidApplicationId(): DocumentSaveRefusal {
  return new DocumentSaveRefusal(
    ApiErrorCode.INVALID_INPUT,
    "Invalid application id",
    400
  );
}

const createApplication: Create<"application"> = async (body, userId) => {
  let id: string | undefined;
  if (body.id) {
    try {
      id = normalizeApplicationId(body.id);
    } catch {
      throw invalidApplicationId();
    }
    // The id must never be reused, because the app's versions, ledger and
    // budget are keyed on it and a deleted app's children could otherwise be
    // inherited.
    const existing = await exactRow(DOCUMENT_KINDS.application, id);
    if (existing) {
      if (existing.user_id !== userId) throw notFound(DOCUMENT_KINDS.application);
      return existing;
    }
  }
  const data = {
    id,
    user_id: userId,
    project_id: body.projectId,
    name: body.name,
    description: body.description,
    document: JSON.stringify(await body.document())
  };
  return insertApplication(userId, data);
};

/**
 * Create the row, mapping the model's id errors onto refusals.
 *
 * Ids are global: an app the caller does not own occupies its id just as much
 * as one they do, and the row it names is reported the same way a missing one
 * is — the caller learns their id was refused, not who holds it.
 */
/** The fields of a new application row. */
export type NewApplication = {
  id?: string;
  user_id: string;
  project_id?: string | null;
  name?: string;
  description?: string | null;
  document: string;
};

export async function insertApplication(
  userId: string,
  data: NewApplication
): Promise<Application> {
  try {
    return await Application.createUnique(data);
  } catch (error) {
    if (error instanceof InvalidApplicationIdError) throw invalidApplicationId();
    if (error instanceof ApplicationIdInUseError) {
      // The id was taken between the caller's existence check and this insert.
      // Answer exactly as that check would have: the owner gets their app back
      // so a retried create stays idempotent, and everyone else gets the same
      // answer a missing id gets. Reporting "already exists" here would make
      // the losing side of the race the one place that reveals an id is held.
      const existing =
        data.id !== undefined ? await Application.findById(data.id) : null;
      if (existing && existing.user_id === userId) return existing;
      throw notFound(DOCUMENT_KINDS.application);
    }
    throw error;
  }
}

const createWorkflow: Create<"workflow"> = async (body, userId, host) => {
  if (body.project_id !== undefined && body.project_id !== "default") {
    await Project.requireOwned(userId, body.project_id);
  }
  if (body.id) {
    const existing = await exactRow(DOCUMENT_KINDS.workflow, body.id);
    if (existing) {
      if (existing.user_id !== userId) throw notFound(DOCUMENT_KINDS.workflow);
      return existing;
    }
  }
  const id = body.id ?? createTimeOrderedUuid();
  // A new workflow holds no file yet, so every file of another person in the
  // graph is checked like a file a save adds.
  const { toAdmit, refs } =
    body.checkAttach === false
      ? { toAdmit: [], refs: undefined }
      : await checkSaveAttach(
          "workflow",
          { id, user_id: userId, before: null },
          userId,
          body.graph
        );
  if (body.access === "public") await host?.allowPublic?.(userId);
  const inserted = await Workflow.insertNew({
    id,
    user_id: userId,
    name: body.name,
    tool_name: body.tool_name ?? null,
    package_name: body.package_name ?? null,
    path: body.path ?? null,
    tags: body.tags ?? [],
    description: body.description ?? "",
    thumbnail: body.thumbnail ?? null,
    thumbnail_url: body.thumbnail_url ?? null,
    access: body.access ?? "private",
    graph: body.graph,
    settings: body.settings ?? null,
    run_mode: body.run_mode ?? "workflow",
    workspace_id: body.workspace_id ?? null,
    project_id: body.project_id ?? "default",
    html_app: body.html_app ?? null,
    app_doc: body.app_doc ?? null
  });
  if (!inserted) {
    // Another create took the id after the lookup.
    const existing = await exactRow(DOCUMENT_KINDS.workflow, id);
    if (existing && existing.user_id === userId) return existing;
    throw notFound(DOCUMENT_KINDS.workflow);
  }
  const row = inserted;
  if (toAdmit.length > 0) await DocumentRefs.admit("workflow", row.id, toAdmit);
  try {
    // The set is computed when it is missing, so it does not fail the create.
    await publishSave("workflow", row, [], refs);
  } catch (error) {
    host?.afterCommitFailed?.("reference set", row.id, error);
  }
  await host?.workflowSaved?.(row);
  return row;
};

/** The create function of each kind. */
type Creates = { [K in RefDocumentKind]: Create<K> };

const CREATES: Creates = {
  workflow: createWorkflow,
  timeline: createTimeline,
  storyboard: createStoryboard,
  script: createScript,
  sketch: createSketch,
  application: createApplication,
  jsscript: createJsScript
};

/** Create a document. Returns the row, or the caller's row with that id. */
export async function createDocument<K extends RefDocumentKind>(
  request: CreateDocumentRequest<K>
): Promise<DocumentRows[K]> {
  // SAFETY: CREATES maps each kind to the Create of that kind.
  const create = CREATES[request.kind] as Create<K>;
  const run = () => create(request.body, request.userId, request.host);
  return request.host?.folderLockOps
    ? withFolderLockOps(request.host.folderLockOps, run)
    : run();
}

/** Remove a document the caller owns, with its versions, grants and file. */
export async function removeDocument(request: RemoveDocumentRequest): Promise<void> {
  const kind = DOCUMENT_KINDS[request.kind];
  const run = async () => {
    if (!(await kind.remove(request.userId, request.id))) throw notFound(kind);
  };
  if (request.host?.folderLockOps) {
    await withFolderLockOps(request.host.folderLockOps, run);
    return;
  }
  await run();
}

/** The project of a create body, in the two spellings a caller may send. */
interface ProjectFields {
  projectId?: string | null;
  project_id?: string | null;
}

/**
 * `body` with its project under the one field the create of `kind` reads:
 * `project_id` for a workflow, `projectId` for every other kind. A limited
 * scope must cover each project the body names, so no spelling passes one
 * project to the check and another to the insert.
 */
function inOneProjectField<K extends RefDocumentKind>(
  kind: K,
  body: CreateBodies[K],
  check: (projectId: string | null | undefined) => void
): CreateBodies[K] {
  const { projectId, project_id, ...rest }: ProjectFields = body;
  const named = [projectId, project_id].filter((id) => id !== undefined && id !== null);
  if (named.length === 0) check(undefined);
  for (const id of named) check(id);
  const [own, other] = kind === "workflow" ? [project_id, projectId] : [projectId, project_id];
  const project = own ?? other;
  if (project === undefined || project === null) {
    // SAFETY: `rest` is `body` without its two project fields, which are optional on every kind that reaches here with none.
    return rest as CreateBodies[K];
  }
  // SAFETY: `rest` is `body` without its project fields, and the field of the kind is set again.
  return { ...rest, [kind === "workflow" ? "project_id" : "projectId"]: project } as CreateBodies[K];
}

/**
 * {@link createDocument} under the `scope` input of a limited session
 * (daemon.md 5.4). The project of the new document is inside the scope, and
 * so is the stored row when the id names a document that exists. Without a
 * scope, or with every project in scope, it is `createDocument` on the
 * project field of the kind.
 */
export async function createDocumentInScope<K extends RefDocumentKind>(
  request: CreateDocumentRequest<K>,
  scopeInput: ProjectScopeInput | null | undefined
): Promise<DocumentRows[K]> {
  const scope = parseProjectScope(scopeInput);
  const body = inOneProjectField(request.kind, request.body, (projectId) =>
    requireInScope(scope, request.userId, projectId, "The new document")
  );
  if (isLimited(scope) && body.id) {
    let lookupId = body.id;
    if (request.kind === "application") {
      try {
        lookupId = normalizeApplicationId(body.id);
      } catch {
        throw invalidApplicationId();
      }
    }
    // SAFETY: DOCUMENT_KINDS maps each kind to the DocumentKind of that kind.
    const existing = await exactRow(DOCUMENT_KINDS[request.kind] as DocumentKind<K>, lookupId);
    if (existing && existing.user_id === request.userId) {
      requireInScope(scope, request.userId, existing.project_id, `Document ${existing.id}`);
    }
  }
  return createDocument({ ...request, body });
}

/**
 * {@link removeDocument} under the `scope` input of a limited session: the
 * stored document of the caller is inside the scope.
 */
export async function removeDocumentInScope(
  request: RemoveDocumentRequest,
  scopeInput: ProjectScopeInput | null | undefined
): Promise<void> {
  const scope = parseProjectScope(scopeInput);
  if (isLimited(scope)) {
    const stored = await DOCUMENT_KINDS[request.kind].load(request.id, request.userId);
    if (stored && stored.user_id === request.userId) {
      requireInScope(scope, request.userId, stored.project_id, `Document ${request.id}`);
    }
  }
  await removeDocument(request);
}
