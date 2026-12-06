// The TypeScript side of the native store fixtures (Q25, daemon-native-store.md):
// the read and lifecycle procedures as the service modules of
// native/graph-runner/guest/modules run them, on injected packages. The
// generator calls it once to write the expected values, and the vitest of
// packages/document-services calls it to check the same file.

/** The wire error code of a TypeScript failure (daemon.md 4.5). */
export function wireCodeOf(error) {
  const byCode = { NotGranted: "grant_denied", Invalid: "validation", NotFound: "not_found", Conflict: "conflict", Unauthorized: "unauthorized" };
  if (byCode[error?.code]) return byCode[error.code];
  if (error?.name === "ZodError") return "validation";
  const status = error?.status ?? error?.statusCode;
  if (status === 400) return "validation";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 401 || status === 403) return "unauthorized";
  return "internal";
}

const plain = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
const DOCUMENT_KINDS = { workflow: "workflows", script: "scripts", storyboard: "storyboards", image_document: "imageDocuments", timeline: "timelines" };
const invalid = (message) => Object.assign(new Error(message), { code: "Invalid" });
const missing = (message) => Object.assign(new Error(message), { code: "NotFound" });
const onDisk = (path) => typeof path === "string" && (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\"));

/** The tables that hold rows of one document, with the condition that names it. */
export function documentTables(kind) {
  const typed = "document_type = @type AND document_id = @id";
  const own = {
    workflow: { nodetool_workflows: "id = @id", nodetool_workflow_versions: "workflow_id = @id", trigger_registrations: "workflow_id = @id" },
    timeline: { timeline_sequences: "id = @id", timeline_sequence_versions: "timeline_id = @id" },
    image_document: { image_documents: "id = @id", image_document_versions: "image_document_id = @id" },
    script: { scripts: "id = @id" },
    storyboard: { storyboards: "id = @id" },
    jsscript: { js_scripts: "id = @id", js_script_versions: "js_script_id = @id" },
    application: { applications: "id = @id", application_versions: "application_id = @id" }
  }[kind];
  return {
    ...own,
    nodetool_document_refs: typed,
    nodetool_document_ref_sets: typed,
    nodetool_document_admitted_files: typed,
    document_mutations: "kind = @type AND document_id = @id"
  };
}

/**
 * @param deps {{models: object, reads: object, lifecycle: object, host?: object}} the packages
 *   `@nodetool-ai/models`, `@nodetool-ai/document-services/reads` and `/lifecycle`.
 */
export function makeOracle({ models, reads, lifecycle, host }) {
  const scopeOf = (input) => reads.parseProjectScope(input.scope);
  const requireId = (id) => {
    if (typeof id !== "string" || !id) throw invalid("id is required");
    return id;
  };
  const versionLists = {
    workflow: (id, options) => models.WorkflowVersion.listForWorkflow(id, options),
    timeline: (id, options) => models.TimelineSequenceVersion.listForTimeline(id, options),
    image_document: (id, options) => models.ImageDocumentVersion.listForDocument(id, options)
  };

  // The two kinds the read module does not serve yet: the row of the model, as its response.
  const MODEL_DOCUMENTS = { jsscript: () => models.JsScript, application: () => models.Application };
  async function modelDocument(kind, userId, id, scope) {
    const row = await MODEL_DOCUMENTS[kind]().findById(requireId(id));
    if (!row || row.user_id !== userId) return null;
    reads.requireInScope(scope, userId, row.project_id, kind);
    return plain(row.toResponse());
  }

  async function read(procedure, userId, input) {
    if (procedure === "documents.load" && MODEL_DOCUMENTS[input.kind]) {
      const row = await modelDocument(input.kind, userId, input.id, scopeOf(input));
      if (!row) throw missing(`${input.kind} ${input.id} not found`);
      return row;
    }
    if (procedure === "documents.load") {
      const kind = DOCUMENT_KINDS[input.kind];
      if (!kind) throw invalid(`unknown document kind ${input.kind}`);
      const row = await reads.scopedReads[kind].get(userId, requireId(input.id), scopeOf(input));
      if (!row) throw missing(`${input.kind} ${input.id} not found`);
      return plain(row);
    }
    if (procedure === "versions.list") {
      const documentType = input.documentType ?? input.kind;
      const kind = DOCUMENT_KINDS[documentType];
      if (!kind) throw invalid(`unknown document kind ${documentType}`);
      const id = requireId(input.documentId ?? input.id);
      if (!(await reads.scopedReads[kind].get(userId, id, scopeOf(input)))) throw missing(`${documentType} ${id} not found`);
      const list = versionLists[documentType];
      const rows = list ? await list(id, typeof input.limit === "number" ? { limit: input.limit } : {}) : [];
      return { versions: rows.map((row) => { const { document: _d, graph: _g, ...item } = plain(row); return item; }) };
    }
    if (procedure === "workspaces.folders") {
      const { db, schema } = models.getDatabase();
      const rows = await db.select({ path: schema.workspaces.path, user: schema.workspaces.user_id }).from(schema.workspaces);
      return { folders: [...new Set(rows.filter((row) => row.user === userId && onDisk(row.path)).map((row) => row.path))] };
    }
    const [kind, verb] = procedure.split(".");
    const kindReads = reads.scopedReads[kind];
    if (!kindReads) throw invalid(`unknown procedure ${procedure}`);
    if (verb === "get") return plain(await kindReads.get(userId, requireId(input.id), scopeOf(input)));
    if (verb === "getMany") {
      if (!Array.isArray(input.ids) || input.ids.some((id) => typeof id !== "string")) throw invalid("ids must be an array of strings");
      return plain(await kindReads.getMany(userId, input.ids, scopeOf(input)));
    }
    if (verb === "list") return plain(await kindReads.list(userId, input.query ?? {}, scopeOf(input)));
    throw invalid(`unknown procedure ${procedure}`);
  }

  // The lane procedures `create` and `remove` of the documents module. `kind` is the wire kind.
  async function life(create, userId, wireKind, input) {
    const kind = wireKind === "image_document" ? "sketch" : wireKind;
    const readKind = DOCUMENT_KINDS[wireKind];
    if (!readKind && !MODEL_DOCUMENTS[wireKind]) throw Object.assign(new Error(`unknown document kind ${wireKind}`), { status: 400 });
    const { scope, ...body } = input;
    // The server hands an application its document through a function.
    if (wireKind === "application" && create) {
      const sent = body.document;
      body.document = async () => sent;
    }
    if (!create) {
      if (typeof input.id !== "string" || !input.id) throw Object.assign(new Error("id is required"), { status: 400 });
      await lifecycle.removeDocumentInScope({ kind, id: input.id, userId, host }, scope);
      return null;
    }
    const row = await lifecycle.createDocumentInScope({ kind, userId, body, host }, scope);
    if (!readKind) return modelDocument(wireKind, userId, row.id, undefined);
    const loaded = await reads.scopedReads[readKind].get(userId, row.id);
    return plain(wireKind === "workflow" ? loaded?.workflow ?? null : loaded);
  }

  /** `{body}` or `{error}` of one read. */
  async function runRead(request) {
    try {
      return { body: await read(request.procedure, request.userId, request.input) };
    } catch (error) {
      return { error: wireCodeOf(error) };
    }
  }

  /** `{payload}` or `{error}` of one lifecycle step. */
  async function runLifecycle(step) {
    try {
      return { payload: await life(step.create, step.userId, step.kind, step.input) };
    } catch (error) {
      if (process.env.NATIVE_STORE_DEBUG) console.error(step.kind, JSON.stringify(step.input), String(error?.message).slice(0, 200));
      return { error: wireCodeOf(error) };
    }
  }

  return { runRead, runLifecycle };
}

const TIME_KEYS = new Set(["created_at", "updated_at", "createdAt", "updatedAt"]);
// The state of the project file, which the file sync of the server writes after the functions of this package.
const FILE_KEYS = new Set(["file_path", "file_hash"]);
const NEW_SKETCH_KEYS = new Set(["activeLayerId"]);
/**
 * Replaces what differs at each run in a written document: a time with `$NOW`,
 * which matches any text, and the file state and the id of the first layer of
 * a new sketch with `$ANY`, which matches any value.
 */
export function maskTimes(value, key = "", parent = "") {
  if (TIME_KEYS.has(key) && typeof value === "string") return "$NOW";
  if (FILE_KEYS.has(key) || NEW_SKETCH_KEYS.has(key) || (key === "id" && parent === "layers")) return "$ANY";
  if (Array.isArray(value)) return value.map((item) => maskTimes(item, "", key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, maskTimes(item, name, parent === "layers" && key === "" ? "layers" : key)]));
  }
  return value;
}

/** Whether `actual` equals `expected`, where `$NOW` in `expected` matches any text and `$ANY` any value. */
export function matches(expected, actual) {
  if (expected === "$ANY") return true;
  if (expected === "$NOW") return typeof actual === "string" && actual.length > 0;
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.length === actual.length && expected.every((item, i) => matches(item, actual[i]));
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
    const keys = Object.keys(expected);
    return keys.length === Object.keys(actual).length && keys.every((key) => key in actual && matches(expected[key], actual[key]));
  }
  return expected === actual;
}

/** The count of rows of one document in each table of {@link documentTables}. `sqlite` is a better-sqlite3 database. */
export function countRows(sqlite, kind, id) {
  const type = kind === "image_document" ? "sketch" : kind;
  const out = {};
  for (const [table, where] of Object.entries(documentTables(kind))) {
    const params = where.includes("@type") ? { type, id } : { id };
    out[table] = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(params).n;
  }
  return out;
}

/** Inserts the stored rows of a fixture into a migrated database. */
export function loadTables(sqlite, tables) {
  for (const [table, rows] of Object.entries(tables)) {
    for (const row of rows) {
      const columns = Object.keys(row);
      sqlite.prepare(`INSERT OR REPLACE INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...columns.map((column) => row[column]));
    }
  }
}

const PROJECT_TABLES = [
  "storyboards", "scripts", "timeline_sequences", "image_documents", "applications", "js_scripts", "nodetool_assets",
  "nodetool_workflows", "nodetool_threads", "nodetool_jobs"
];
/** The count of the rows of `userId` in no project. A script create moves them to the Personal project. */
export function looseRows(sqlite, userId) {
  let count = 0;
  for (const table of PROJECT_TABLES) {
    count += sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? AND (project_id IS NULL OR project_id = '' OR project_id = 'default')`).get(userId).n;
  }
  return count;
}

/** `text` with `$ROOT` replaced by `root`, escaped as JSON text holds it. A Windows path holds backslashes. */
export function withRoot(text, root) {
  return text.replaceAll("$ROOT", JSON.stringify(root).slice(1, -1));
}
