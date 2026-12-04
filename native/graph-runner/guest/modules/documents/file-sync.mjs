// Write-only document file sync adapters for the `documents` service module.
//
// Installs project-folder file writers for timeline, workflow, and jsscript
// rows directly via `@nodetool-ai/project-services/document-file-sync` so the
// write instance never pulls in the server-only file-import validators from
// `@nodetool-ai/agents/*` or `@nodetool-ai/execution/*`.
//
// Script, storyboard, and application file adapters have no agent/execution
// dependencies and load directly from `@nodetool-ai/project-services/*`.
// Sketch files require headless canvas rendering (`@nodetool-ai/agents/sketch-render`),
// which the write instance does not provide.
import {
  JsScript,
  JsScriptVersion,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowVersion,
  setJsScriptFileSync,
  setTimelineFileSync,
  setWorkflowFileSync
} from "@nodetool-ai/models/documents";
import { documentFileSync } from "@nodetool-ai/project-services/document-file-sync";
import "@nodetool-ai/project-services/script-file";
import "@nodetool-ai/project-services/storyboard-file";
import "@nodetool-ai/project-services/app-file";

const importUnsupported = () => {
  throw new Error("the documents write instance does not import edited project files");
};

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
  parse: importUnsupported,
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
  parse: importUnsupported,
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
  parse: importUnsupported,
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

setTimelineFileSync(documentFileSync(timelineFileAdapter));
setWorkflowFileSync(documentFileSync(workflowFileAdapter));
setJsScriptFileSync(documentFileSync(jsScriptFileAdapter));
