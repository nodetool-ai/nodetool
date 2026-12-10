// Document file sync adapters for the `documents` service module.
//
// Installs project-folder file sync for timeline, workflow, jsscript, and
// sketch rows via `@nodetool-ai/project-services/document-file-sync` without
// pulling in the server-only file-import validators or headless canvas
// renderer from `@nodetool-ai/agents/*` or `@nodetool-ai/execution/*`.
//
// Script, storyboard, and application file adapters have no agent/execution
// dependencies and load directly from `@nodetool-ai/project-services/*`.
//
// Every adapter's `parse` performs the shared structural checks and returns a
// `{ ok: false, error }` refusal instead of throwing when the guest cannot
// validate or import an externally edited file, so `documentFileSync.leaving`
// refuses moves cleanly and `writeDocumentFile` records `file_error` instead
// of swallowing an exception.
import { strFromU8, unzipSync } from "fflate";
import {
  ImageDocument,
  ImageDocumentVersion,
  JsScript,
  JsScriptVersion,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowVersion,
  setImageDocumentFileSync,
  setJsScriptFileSync,
  setTimelineFileSync,
  setWorkflowFileSync
} from "@nodetool-ai/models/documents";
import {
  DOCUMENT_FILE_VERSION,
  documentFileSync
} from "@nodetool-ai/project-services/document-file-sync";
import "@nodetool-ai/project-services/script-file";
import "@nodetool-ai/project-services/storyboard-file";
import "@nodetool-ai/project-services/app-file";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Timeline ────────────────────────────────────────────────────────────────

export async function parseTimelineFile(body) {
  const document = body.document;
  if (!isRecord(document)) {
    return { ok: false, error: '"document" must be an object' };
  }
  for (const list of ["tracks", "clips", "markers"]) {
    if (!Array.isArray(document[list])) {
      return {
        ok: false,
        error: '"document" must contain "tracks", "clips" and "markers" lists'
      };
    }
  }
  return {
    ok: false,
    error: "the documents write instance cannot validate edited timeline files"
  };
}

const timelineFileAdapter = {
  kind: "timeline",
  directory: "Timelines",
  suffix: ".timeline.json",
  format: "nodetool.timeline",
  untitled: "Untitled timeline",
  fieldsOf: (row) => ({
    fps: row.fps,
    width: row.width,
    height: row.height,
    duration_ms: row.duration_ms,
    document: JSON.parse(row.document)
  }),
  body: (fields) => ({
    fps: fields.fps,
    width: fields.width,
    height: fields.height,
    duration_ms: fields.duration_ms,
    document: fields.document
  }),
  parse: parseTimelineFile,
  list: (userId, projectIds) => TimelineSequence.listForProjects(userId, projectIds),
  exists: (id) => TimelineSequence.existsExactly(id),
  load: (id) => TimelineSequence.get(id),
  async snapshot(row, reason = "before-import") {
    const document = row.document;
    await TimelineSequenceVersion.snapshot(
      {
        id: row.id,
        user_id: row.user_id,
        fps: row.fps,
        width: row.width,
        height: row.height,
        duration_ms: row.duration_ms,
        document: typeof document === "string" ? document : JSON.stringify(document)
      },
      {
        saveType: "manual",
        name: reason === "replaced-file" ? "File edit replaced by a save" : "Before file edit"
      }
    );
  },
  update(row, fields, name) {
    const { document, ...settings } = fields;
    const changes = { ...settings };
    if (document !== undefined) changes.document = JSON.stringify(document);
    if (name !== undefined) changes.name = name;
    return TimelineSequence.updateFieldsIfUnchanged(row.id, row.updated_at, changes);
  },
  create: ({ id, userId, projectId, name, fields }) =>
    TimelineSequence.insertNew({
      id,
      user_id: userId,
      project_id: projectId,
      name,
      ...fields,
      document: JSON.stringify(fields.document)
    }),
  setFileState: (id, state) => TimelineSequence.setFileState(id, state)
};

// ── Workflow ────────────────────────────────────────────────────────────────

export async function parseWorkflowFile(body) {
  const { description = "", tags = [], settings = null } = body;
  const run_mode = body.run_mode ?? "workflow";
  if (typeof description !== "string") {
    return { ok: false, error: '"description" must be a string' };
  }
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) {
    return { ok: false, error: '"tags" must be a list of strings' };
  }
  if (typeof run_mode !== "string") {
    return { ok: false, error: '"run_mode" must be a string or null' };
  }
  if (settings !== null && !isRecord(settings)) {
    return { ok: false, error: '"settings" must be an object or null' };
  }
  const graph = body.graph;
  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return {
      ok: false,
      error: '"graph" must be an object with "nodes" and "edges" lists'
    };
  }
  return {
    ok: false,
    error: "the documents write instance cannot validate edited workflow files"
  };
}

const workflowFileAdapter = {
  kind: "workflow",
  directory: "Workflows",
  suffix: ".workflow.json",
  format: "nodetool.workflow",
  untitled: "Untitled workflow",
  fieldsOf: (row) => ({
    description: row.description ?? "",
    tags: row.tags ?? [],
    run_mode: row.run_mode ?? null,
    settings: row.settings ?? null,
    graph: row.graph
  }),
  body: (fields) => ({
    description: fields.description,
    tags: fields.tags,
    run_mode: fields.run_mode,
    settings: fields.settings ?? {},
    graph: fields.graph
  }),
  parse: parseWorkflowFile,
  list: (userId, projectIds) => Workflow.listForProjects(userId, projectIds),
  exists: async (id) => (await Workflow.getManyByIds([id])).has(id),
  load: (id) => Workflow.get(id),
  async snapshot(row, reason = "before-import") {
    const replaced = reason === "replaced-file";
    await WorkflowVersion.create({
      workflow_id: row.id,
      user_id: row.user_id,
      name: replaced ? "File edit replaced by a save" : "Before file edit",
      description: replaced
        ? "The graph of the workflow file that a save in NodeTool replaced"
        : "The workflow as it was before its file was edited",
      graph: row.graph,
      version: await WorkflowVersion.nextVersion(row.id),
      save_type: "checkpoint"
    });
  },
  update(row, fields, name) {
    const changes = { ...fields };
    if (name !== undefined) changes.name = name;
    return Workflow.updateFieldsIfUnchanged(
      row.id,
      row.updated_at,
      changes,
      "graph" in fields ? { ops: [{ tool: "update_graph", input: {} }] } : undefined
    );
  },
  create: ({ id, userId, projectId, name, fields }) =>
    Workflow.insertNew({
      id,
      user_id: userId,
      project_id: projectId,
      name,
      ...fields
    }),
  setFileState: (id, state) => Workflow.setFileState(id, state)
};

// ── JS Script ───────────────────────────────────────────────────────────────

export async function parseJsScriptFile(body) {
  const document = body.document;
  if (!isRecord(document)) {
    return { ok: false, error: '"document" must be an object' };
  }
  return {
    ok: false,
    error: "the documents write instance cannot validate edited jsscript files"
  };
}

const jsScriptFileAdapter = {
  kind: "jsscript",
  directory: "JsScripts",
  suffix: ".jsscript.json",
  format: "nodetool.jsscript",
  untitled: "Untitled script",
  fieldsOf: (row) => ({
    document: JSON.parse(row.document)
  }),
  body: (fields) => ({ document: fields.document }),
  parse: parseJsScriptFile,
  list: (userId, projectIds) => JsScript.listForProjects(userId, projectIds),
  exists: (id) => JsScript.existsExactly(id),
  load: (id) => JsScript.get(id),
  async snapshot(row, reason = "before-import") {
    const document = row.document;
    await JsScriptVersion.snapshot(
      {
        id: row.id,
        user_id: row.user_id,
        document: typeof document === "string" ? document : JSON.stringify(document)
      },
      {
        saveType: "manual",
        name: reason === "replaced-file" ? "File edit replaced by a save" : "Before file edit"
      }
    );
  },
  update(row, fields, name) {
    const changes = {};
    if (fields.document !== undefined) changes.document = JSON.stringify(fields.document);
    if (name !== undefined) changes.name = name;
    return JsScript.updateFieldsIfUnchanged(row.id, row.updated_at, changes);
  },
  create: ({ id, userId, projectId, name, fields }) =>
    JsScript.insertNew({
      id,
      user_id: userId,
      project_id: projectId,
      name,
      document: JSON.stringify(fields.document)
    }),
  setFileState: (id, state) => JsScript.setFileState(id, state)
};

// ── Sketch (read & archive validation without headless canvas renderer) ─────

const SKETCH_FILE_CONTENT_TYPE = "image/openraster";
const SKETCH_FILE_FORMAT = "nodetool.sketch";
const SKETCH_DOCUMENT_ENTRY = "nodetool/sketch.json";
const MAX_SKETCH_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_SKETCH_ARCHIVE_ENTRIES = 10_000;
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
const IMAGE_PATH = /^(?:data|nodetool\/history)\/[^/]+(?:\/[^/]+)?\.(png|jpg|webp)$/;
const NTLAYER = "ntlayer:";
const BLEND_MODES = {
  "svg:src-over": "normal",
  "svg:multiply": "multiply",
  "svg:screen": "screen",
  "svg:overlay": "overlay",
  "svg:darken": "darken",
  "svg:lighten": "lighten",
  "svg:color-dodge": "color-dodge",
  "svg:color-burn": "color-burn",
  "svg:hard-light": "hard-light",
  "svg:soft-light": "soft-light",
  "svg:difference": "difference",
  "svg:exclusion": "exclusion",
  "svg:plus": "add"
};

function sketchOf(file) {
  const document = file.document;
  if (!isRecord(document)) return null;
  const sketch = document.sketch;
  return isRecord(sketch) ? sketch : null;
}

function layersOf(file) {
  const layers = sketchOf(file)?.layers;
  return Array.isArray(layers) ? layers.filter(isRecord) : [];
}

function historyOf(file) {
  const history = sketchOf(file)?.history;
  return Array.isArray(history) ? history.filter(isRecord) : [];
}

function dataUrlOf(path, bytes) {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return `data:${IMAGE_TYPES[ext] ?? "image/png"};base64,${Buffer.from(bytes).toString("base64")}`;
}

function internalizeSketchData(data, entries) {
  if (typeof data === "string" && IMAGE_PATH.test(data)) {
    const bytes = entries[data];
    return bytes ? dataUrlOf(data, bytes) : data;
  }
  if (isRecord(data) && isRecord(data.ntlayer)) {
    const envelope = data.ntlayer;
    const image = envelope.image;
    if (typeof image === "string" && IMAGE_PATH.test(image)) {
      const bytes = entries[image];
      if (!bytes) return data;
      envelope.image = dataUrlOf(image, bytes);
    }
    return `${NTLAYER}${Buffer.from(JSON.stringify(envelope), "utf8").toString("base64")}`;
  }
  return data;
}

function attributesOf(tag) {
  const attributes = {};
  for (const match of tag.matchAll(/([\w:-]+)="([^"]*)"/g)) {
    attributes[match[1]] = match[2]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }
  return attributes;
}

function pngSize(bytes) {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function importedSketchFile(entries) {
  const xml = entries["stack.xml"];
  if (!xml) {
    throw new Error(`The file is no sketch: it has neither ${SKETCH_DOCUMENT_ENTRY} nor stack.xml`);
  }
  const text = strFromU8(xml);
  const image = attributesOf(/<image\b[^>]*>/.exec(text)?.[0] ?? "");
  const width = Number.parseInt(image.w ?? "", 10);
  const height = Number.parseInt(image.h ?? "", 10);
  if (!(width > 0 && height > 0)) {
    throw new Error("The stack.xml of the file has no valid image size");
  }
  const layers = [];
  const tags = [...text.matchAll(/<layer\b[^>]*>/g)].map((match) => attributesOf(match[0]));
  for (const [index, tag] of tags.entries()) {
    const src = tag.src ?? "";
    const bytes = entries[src];
    if (!bytes) {
      throw new Error(`The image of layer "${tag.name ?? index + 1}" is missing: ${src}`);
    }
    const size = pngSize(bytes) ?? { width, height };
    const x = Number.parseFloat(tag.x ?? "0") || 0;
    const y = Number.parseFloat(tag.y ?? "0") || 0;
    const opacity = Number.parseFloat(tag.opacity ?? "1");
    layers.push({
      id: `layer-${index + 1}`,
      name: tag.name || `Layer ${index + 1}`,
      type: "raster",
      visible: tag.visibility !== "hidden",
      opacity: Number.isFinite(opacity) ? opacity : 1,
      locked: false,
      alphaLock: false,
      blendMode: BLEND_MODES[tag["composite-op"] ?? ""] ?? "normal",
      data: dataUrlOf(src, bytes),
      transform: { x, y },
      contentBounds: { x: 0, y: 0, width: size.width, height: size.height },
      effects: []
    });
  }
  layers.reverse();
  return {
    format: SKETCH_FILE_FORMAT,
    version: DOCUMENT_FILE_VERSION,
    width,
    height,
    background_color: "#ffffff",
    workflow_id: null,
    document: {
      sketch: {
        version: 3,
        canvas: { width, height, backgroundColor: "#ffffff" },
        layers,
        activeLayerId: layers.at(-1)?.id ?? "",
        maskLayerId: null
      },
      layerBindings: []
    }
  };
}

function unzipSketchBounded(zipBytes) {
  let totalUncompressed = 0;
  let entryCount = 0;
  return unzipSync(zipBytes, {
    filter: (file) => {
      entryCount += 1;
      if (entryCount > MAX_SKETCH_ARCHIVE_ENTRIES) {
        throw new Error(`Bundle rejected: too many entries (limit ${MAX_SKETCH_ARCHIVE_ENTRIES})`);
      }
      totalUncompressed += file.originalSize;
      if (totalUncompressed > MAX_SKETCH_ARCHIVE_BYTES) {
        throw new Error(`Bundle rejected: decompressed size exceeds ${MAX_SKETCH_ARCHIVE_BYTES} bytes`);
      }
      return true;
    }
  });
}

export async function decodeSketchFile(bytes) {
  let entries;
  try {
    entries = unzipSketchBounded(bytes);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The file is not a zip: ${reason}`);
  }
  const mimetype = entries.mimetype;
  if (mimetype && strFromU8(mimetype).trim() !== SKETCH_FILE_CONTENT_TYPE) {
    throw new Error(`The file's mimetype must be "${SKETCH_FILE_CONTENT_TYPE}"`);
  }
  const json = entries[SKETCH_DOCUMENT_ENTRY];
  if (!json) return `${JSON.stringify(importedSketchFile(entries), null, 2)}\n`;
  let file;
  try {
    file = JSON.parse(strFromU8(json));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The ${SKETCH_DOCUMENT_ENTRY} of the file is not valid JSON: ${reason}`);
  }
  if (!isRecord(file)) {
    throw new Error(`The ${SKETCH_DOCUMENT_ENTRY} of the file is not a JSON object`);
  }
  for (const layer of layersOf(file)) {
    layer.data = internalizeSketchData(layer.data, entries);
  }
  for (const entry of historyOf(file)) {
    const snapshots = entry.layerSnapshots;
    if (!isRecord(snapshots)) continue;
    for (const key of Object.keys(snapshots)) {
      snapshots[key] = internalizeSketchData(snapshots[key], entries);
    }
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}

function missingSketchImage(data) {
  if (typeof data === "string" && IMAGE_PATH.test(data)) return data;
  if (isRecord(data)) {
    const image = isRecord(data.ntlayer) ? data.ntlayer.image : undefined;
    return typeof image === "string" ? image : JSON.stringify(data);
  }
  return null;
}

export async function parseSketchFile(body) {
  const document = body.document;
  if (!isRecord(document)) {
    return { ok: false, error: '"document" must be an object' };
  }
  if (!isRecord(document.sketch) || !Array.isArray(document.layerBindings)) {
    return {
      ok: false,
      error: '"document" must contain "sketch" and "layerBindings"'
    };
  }
  for (const layer of layersOf(body)) {
    const missing = missingSketchImage(layer.data);
    if (missing !== null) {
      return {
        ok: false,
        error: `The image of layer "${String(layer.id)}" is missing: ${missing}`
      };
    }
  }
  for (const entry of historyOf(body)) {
    const snapshots = entry.layerSnapshots;
    if (!isRecord(snapshots)) continue;
    for (const [key, value] of Object.entries(snapshots)) {
      const missing = missingSketchImage(value);
      if (missing !== null) {
        return {
          ok: false,
          error: `The history image of layer "${key}" is missing: ${missing}`
        };
      }
    }
  }
  for (const key of ["width", "height"]) {
    const value = body[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      return { ok: false, error: `"${key}" must be a positive integer` };
    }
  }
  const background = body.background_color;
  if (typeof background !== "string") {
    return { ok: false, error: '"background_color" must be a string' };
  }
  const workflowId = body.workflow_id ?? null;
  if (workflowId !== null && typeof workflowId !== "string") {
    return { ok: false, error: '"workflow_id" must be a string or null' };
  }
  // This write instance does not render or rewrite `.sketch.ora` archives, so
  // refuse replacing an unseen external edit before `keepUnseenEdit` creates a
  // manual replacement snapshot that would otherwise repeat on every save.
  return {
    ok: false,
    error: "the documents write instance does not render sketch files"
  };
}

const sketchFileAdapter = {
  kind: "sketch",
  directory: "Sketches",
  suffix: ".sketch.ora",
  format: SKETCH_FILE_FORMAT,
  untitled: "Untitled sketch",
  codec: {
    contentType: SKETCH_FILE_CONTENT_TYPE,
    encode: async () => {
      throw new Error("the documents write instance does not render sketch files");
    },
    decode: decodeSketchFile
  },
  fieldsOf: (row) => ({
    width: row.width,
    height: row.height,
    background_color: row.background_color,
    workflow_id: row.workflow_id,
    document: JSON.parse(row.document)
  }),
  body: (fields) => ({
    width: fields.width,
    height: fields.height,
    background_color: fields.background_color,
    workflow_id: fields.workflow_id,
    document: fields.document
  }),
  parse: parseSketchFile,
  list: (userId, projectIds) => ImageDocument.listForProjects(userId, projectIds),
  exists: (id) => ImageDocument.existsExactly(id),
  load: (id) => ImageDocument.get(id),
  async snapshot(row, reason = "before-import") {
    const document = row.document;
    await ImageDocumentVersion.snapshot(
      {
        id: row.id,
        user_id: row.user_id,
        width: row.width,
        height: row.height,
        background_color: row.background_color,
        document: typeof document === "string" ? document : JSON.stringify(document)
      },
      {
        saveType: "manual",
        name: reason === "replaced-file" ? "File edit replaced by a save" : "Before file edit"
      }
    );
  },
  update(row, fields, name) {
    const changes = {};
    if (fields.document !== undefined) changes.document = JSON.stringify(fields.document);
    if (fields.width !== undefined) changes.width = fields.width;
    if (fields.height !== undefined) changes.height = fields.height;
    if (fields.background_color !== undefined) changes.background_color = fields.background_color;
    if (fields.workflow_id !== undefined) changes.workflow_id = fields.workflow_id;
    if (name !== undefined) changes.name = name;
    return ImageDocument.updateFieldsIfUnchanged(row.id, row.updated_at, changes);
  },
  create: ({ id, userId, projectId, name, fields }) =>
    ImageDocument.insertNew({
      id,
      user_id: userId,
      project_id: projectId,
      name,
      width: fields.width,
      height: fields.height,
      background_color: fields.background_color,
      workflow_id: fields.workflow_id,
      document: JSON.stringify(fields.document)
    }),
  setFileState: (id, state) => ImageDocument.setFileState(id, state)
};

setTimelineFileSync(documentFileSync(timelineFileAdapter));
setWorkflowFileSync(documentFileSync(workflowFileAdapter));
setJsScriptFileSync(documentFileSync(jsScriptFileAdapter));
setImageDocumentFileSync(documentFileSync(sketchFileAdapter));
