// The three-phase save and the load of section 7.4, on the real packages.
// The order of the steps follows timeline.update in
// packages/websocket/src/trpc/routers/timeline.ts.
import {
  Project,
  TimelineSequence,
  TimelineSequenceVersion,
  getRawDb,
  initDb,
  inTransaction,
  withTransaction
} from "@nodetool-ai/models";
import * as documentServices from "@nodetool-ai/document-services";
import { documentFileSync, withoutDocumentFileWrites } from "@nodetool-ai/project-services/document-file-sync";
import { timelineFileAdapter } from "@nodetool-ai/project-services/timeline-file";
import { timelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { setProjectFolderResolver } from "@nodetool-ai/runtime";
import { checkSaveAttach, publishSave } from "spike:document-refs";
import * as checks from "@nodetool-ai/protocol/schema-checks/timeline.js";
import { hasDocumentRole } from "spike:document-access";
import { acceptedSchemaVersion, revisionToKeep, writerOf } from "spike:document-save-rules";
import { collectStrippedPaths } from "spike:stripped-paths";
import { makeWorkspace } from "spike:workspace";
import { FAIL, compileSchema } from "./compile-schema.mjs";

// The compiled document parse of alternative A (README.md).
let compiled = null;
const compiledDocument = () => (compiled ??= compileSchema(timelineDocument));
export function compileDocument() {
  const t = now();
  const { stats } = compiledDocument();
  return JSON.stringify({ ms: now() - t, ...stats });
}

const MAX_AUTOSAVE_VERSIONS = 50;
const AUTOSAVE_VERSION_INTERVAL_MS = 5 * 60_000;
const now = () => performance.now();
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// The router input: compiled checks (docs/schema-checks.md), as timeline.update.
const updateInput = checks.timelineUpdateInput;

const EMPTY = { tracks: [], clips: [], markers: [] };
let userId;
const fileSync = documentFileSync(timelineFileAdapter);

export function open(text) {
  const { database, projectDir, user } = JSON.parse(text);
  userId = user;
  initDb(database);
  const raw = getRawDb();
  const workspace = makeWorkspace(projectDir);
  setProjectFolderResolver(async (projectId) => ({ ok: true, projectId, workspace }));
  const tables = raw.prepare("select count(*) n from sqlite_master where type='table'").get().n;
  return JSON.stringify({ tables, documentServices: Object.keys(documentServices).length });
}

function lookupMutation(id, mutationId) {
  return getRawDb()
    .prepare("select result_updated_at, schema_version, stripped_json from document_mutations where kind='timeline' and document_id=? and mutation_id=?")
    .get(id, mutationId);
}

// Memory bisection: setStop(name) makes the next saves end after that mark.
class Stop extends Error {}
let stopAt = "";
export const setStop = (name) => ((stopAt = name), "");
// setLive("1") records the live QuickJS heap at each mark of a save.
let live = false;
let liveLog = [];
export const setLive = (on) => ((live = on === "1"), "");
export const liveOfLast = () => JSON.stringify(liveLog);
export async function save(text) {
  try {
    return await saveSteps(text);
  } catch (error) {
    if (error instanceof Stop) return "{}";
    throw error;
  }
}
// Parsed copies kept alive, to measure the heap one copy costs.
const kept = [];
export const keepParse = () => (kept.push(JSON.parse(held)), String(kept.length));
export const dropKept = () => ((kept.length = 0), "");

async function saveSteps(text) {
  liveLog = [["start", live ? Math.round(__spike.liveHeap() / 1e5) / 10 : 0]];
  const marks = [["start", now()]];
  const mark = (name) => {
    if (live) liveLog.push([name, Math.round(__spike.liveHeap() / 1e5) / 10]);
    marks.push([name, now()]);
    if (name === stopAt) throw new Stop();
  };

  // Phase 1, prepare.
  const request = JSON.parse(text);
  mark("request JSON.parse");
  const replayed = lookupMutation(request.id, request.mutationId);
  if (replayed) return JSON.stringify({ replayed: true, updatedAt: replayed.result_updated_at });
  const seq = await TimelineSequence.findById(request.id);
  if (!seq || !(await hasDocumentRole("timeline", seq, userId, "editor"))) throw new Error("NotFound");
  mark("read row, authorize");
  let input, dropped = true;
  if (request.alternative) {
    // The document through the compiled parse, the rest through Zod. A
    // document the compiled parse refuses goes to Zod, which makes the error.
    const { document: sent, ...rest } = request;
    const parsed = compiledDocument().parse(sent);
    if (parsed === FAIL) input = updateInput.parse(request);
    else {
      dropped = compiledDocument().state.unknown;
      input = { ...updateInput.parse({ ...rest, document: EMPTY }), document: parsed, rawDocument: sent };
    }
  } else input = updateInput.parse(request);
  mark("check");
  // As the timeline kind's prepare: one parse of the stored document, which
  // the attach rule reads in place of the stored text, then dropped.
  let current = seq.toDocument();
  mark("stored JSON.parse");
  const merged = {
    workingColorSpaceVersion: input.document.workingColorSpaceVersion ?? current.workingColorSpaceVersion,
    dropFrame: input.document.dropFrame ?? current.dropFrame,
    tracks: input.document.tracks ?? current.tracks,
    trackFolders: input.document.trackFolders ?? current.trackFolders,
    clips: input.document.clips ?? current.clips,
    markers: input.document.markers ?? current.markers,
    storyboardMaterializations: input.document.storyboardMaterializations ?? current.storyboardMaterializations,
    transcript: input.document.transcript ?? current.transcript,
    scriptEnabled: input.document.scriptEnabled ?? current.scriptEnabled,
    tempo: input.document.tempo ?? current.tempo,
    master: input.document.master ?? current.master,
    music: input.document.music ?? current.music,
    camera2d: input.document.camera2d === undefined ? current.camera2d : input.document.camera2d,
    setup: input.document.setup ?? current.setup,
    mediaTracks: input.document.mediaTracks ?? current.mediaTracks,
    templateId: current.templateId,
    source: current.source
  };
  const document = JSON.stringify(merged);
  mark("JSON.stringify");
  const schemaVersion = acceptedSchemaVersion("timeline", seq.schema_version, input.schemaVersion, false);
  const found = new Set();
  if (dropped) collectStrippedPaths(input.rawDocument, input.document, "", found);
  const stripped = [...found].sort();
  mark("stripped report");
  // The set function also takes the parsed value, which saves two parses.
  // As saveDocument: the stored text before, the sent document next.
  const { toAdmit, refs } = await checkSaveAttach("timeline", { id: seq.id, user_id: seq.user_id, before: seq.document, parsedBefore: current }, userId, input.document);
  current = undefined;
  mark("attach rule");
  const writer = writerOf(userId, input.editingInstance);

  // Phase 2, commit.
  let inside = false;
  const updated = await withoutDocumentFileWrites(() =>
    withTransaction(async () => {
      inside = inTransaction();
      mark("BEGIN IMMEDIATE");
      if (lookupMutation(request.id, request.mutationId)) throw new Error("replayed");
      const row = await TimelineSequence.updateFieldsIfUnchanged(
        seq.id,
        input.baseUpdatedAt ?? seq.updated_at,
        { document, schema_version: schemaVersion, last_writer_instance: writer },
        undefined,
        revisionToKeep("timeline", seq, { writer, base: input.baseUpdatedAt })
      );
      if (!row) throw new Error("Conflict");
      mark("compare and set");
      const newest = getRawDb()
        .prepare("select max(created_at) at from timeline_sequence_versions where timeline_id=? and save_type='autosave'")
        .get(seq.id).at;
      if (request.forceSnapshot || !newest || Date.now() - Date.parse(newest) >= AUTOSAVE_VERSION_INTERVAL_MS) {
        getRawDb().exec("SAVEPOINT snapshot");
        await TimelineSequenceVersion.snapshot(row, { saveType: "autosave" });
        getRawDb().exec("RELEASE snapshot");
        mark("snapshot");
      }
      getRawDb()
        .prepare("insert into document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, created_at) values (?, 'timeline', ?, ?, ?, ?, ?, ?)")
        .run(`${seq.id}:${request.mutationId}`, seq.id, request.mutationId, row.updated_at, schemaVersion, JSON.stringify(stripped), new Date().toISOString());
      if (request.failInside) throw new Error("failInside");
      mark("mutation row");
      return row;
    })
  );
  mark("COMMIT");

  // Phase 3, after commit.
  await fileSync.saved(updated, null);
  mark("project file");
  await publishSave("timeline", updated, toAdmit, refs);
  mark("reference set");
  if (request.forceSnapshot) await TimelineSequenceVersion.pruneAutosaves(seq.id, MAX_AUTOSAVE_VERSIONS);
  mark("prune");

  return JSON.stringify({
    updatedAt: updated.updated_at,
    projectId: updated.project_id,
    filePath: updated.file_path,
    fileHash: updated.file_hash,
    fileError: updated.file_error,
    stripped: stripped.length,
    insideTransaction: inside,
    insideAfter: inTransaction(),
    ...spans(marks)
  });
}

function spans(marks) {
  const phases = [];
  for (let i = 1; i < marks.length; i++) phases.push([marks[i][0], marks[i][1] - marks[i - 1][1]]);
  const at = (name) => (marks.find(([n]) => n === name)?.[1] ?? marks.at(-1)[1]) - marks[0][1];
  return { phases, ackMs: at("COMMIT"), totalMs: marks.at(-1)[1] - marks[0][1] };
}

/** The document of one row as the get procedure answers it. */
export async function load(text) {
  const { id, validate } = JSON.parse(text);
  const marks = [["start", now()]];
  const mark = (name) => marks.push([name, now()]);
  const seq = await TimelineSequence.findById(id);
  if (!seq || !(await hasDocumentRole("timeline", seq, userId, "viewer"))) throw new Error("NotFound");
  mark("read row, authorize");
  let out = seq.toTimelineSequence();
  mark("JSON.parse");
  if (validate) {
    out = checks.timelineSequenceResponse.parse(out);
    mark("compiled output check");
  }
  const body = JSON.stringify(out);
  mark("JSON.stringify");
  lastSpans = { ...spans(marks), bytes: body.length };
  return body;
}

/** The stored text with no parse: row scalars and the document column. */
export async function loadRaw(text) {
  const { id } = JSON.parse(text);
  const marks = [["start", now()]];
  const seq = await TimelineSequence.findById(id);
  if (!seq || !(await hasDocumentRole("timeline", seq, userId, "viewer"))) throw new Error("NotFound");
  marks.push(["read row, authorize", now()]);
  lastSpans = spans(marks);
  return seq.document;
}

let lastSpans = null;
export const spansOfLast = () => JSON.stringify(lastSpans);

/** A small row read, as T7 measures. */
export async function rowGet(text) {
  const project = await Project.get(text);
  return JSON.stringify({ id: project?.id ?? null });
}

// Isolated steps over one text.
let held = null;
export function holdDocument(text) {
  held = text;
  return "";
}
export function step(text) {
  const { name } = JSON.parse(text);
  const value = name === "JSON.parse" ? held : JSON.parse(held);
  let t;
  switch (name) {
    case "JSON.parse":
      t = now();
      JSON.parse(value);
      return String(now() - t);
    case "JSON.stringify":
      t = now();
      JSON.stringify(value);
      return String(now() - t);
    case "zod":
      t = now();
      timelineDocument.parse(value);
      return String(now() - t);
    case "compiled": {
      const run = compiledDocument();
      t = now();
      const result = run.parse(value);
      const ms = now() - t;
      if (result === FAIL) throw new Error("compiled parse failed");
      return String(ms);
    }
    case "compiled equals zod":
      return String(JSON.stringify(compiledDocument().parse(value)) === JSON.stringify(timelineDocument.parse(value)));
    default:
      throw new Error(name);
  }
}
export const updatedAt = async (id) => (await TimelineSequence.findById(id)).updated_at;
