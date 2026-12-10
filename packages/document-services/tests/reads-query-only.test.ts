/**
 * A read function never writes. Every shared read runs on a SQLite connection
 * with `PRAGMA query_only = ON`, over loose rows (empty and `default`
 * project ids), with and without the Personal project row. A write anywhere in
 * a read fails with SQLITE_READONLY.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Asset,
  ImageDocument,
  Job,
  Message,
  ModelObserver,
  Project,
  Script,
  Storyboard,
  Thread,
  TimelineSequence,
  Workflow,
  initTestDb
} from "@nodetool-ai/models";
import * as reads from "../src/reads/index.js";

const USER = "reader";
const OTHER = "stranger";
const PERSONAL = `personal:${USER}`;

type Db = ReturnType<typeof initTestDb>;

interface Seeded {
  thread: string;
  message: string;
  job: string;
  workflow: string;
  script: string;
  storyboard: string;
  image: string;
  timeline: string;
  asset: string;
}

/** Rows in no project, one per kind, with each spelling of "no project". */
async function seed(db: Db): Promise<Seeded> {
  const thread = await Thread.create<Thread>({ user_id: USER, project_id: "default", title: "Loose" });
  const message = await Message.create<Message>({ user_id: USER, thread_id: thread.id, role: "user", content: "hi" });
  const job = await Job.create<Job>({ user_id: USER, project_id: "default", workflow_id: "w", status: "completed" });
  const workflow = await Workflow.create<Workflow>({ user_id: USER, project_id: "default", name: "Loose flow" });
  const script = await Script.create<Script>({ user_id: USER, project_id: "default", name: "Loose script" });
  const storyboard = await Storyboard.create<Storyboard>({ user_id: USER, project_id: "default", name: "Loose board" });
  const image = await ImageDocument.create<ImageDocument>({ user_id: USER, project_id: "default", name: "Loose sketch" });
  const timeline = await TimelineSequence.create<TimelineSequence>({ user_id: USER, project_id: "default", name: "Loose cut" });
  const asset = await Asset.create<Asset>({ user_id: USER, project_id: "default", name: "loose.png", content_type: "image/png", parent_id: USER });
  // An empty project id is loose too. The columns are NOT NULL, so null is not seeded.
  db.$client.exec(`UPDATE nodetool_workflows SET project_id = '' WHERE id = '${workflow.id}'`);
  db.$client.exec(`UPDATE scripts SET project_id = '' WHERE id = '${script.id}'`);
  db.$client.exec(`UPDATE timeline_sequences SET project_id = '' WHERE id = '${timeline.id}'`);
  return {
    thread: thread.id,
    message: message.id,
    job: job.id,
    workflow: workflow.id,
    script: script.id,
    storyboard: storyboard.id,
    image: image.id,
    timeline: timeline.id,
    asset: asset.id
  };
}

function setQueryOnly(db: Db, on: boolean): void {
  db.$client.exec(`PRAGMA query_only = ${on ? "ON" : "OFF"}`);
}

describe.each([
  ["with a Personal project", true],
  ["without a Personal project", false]
])("shared reads %s", (_label, withPersonal) => {
  let db: Db;
  let ids: Seeded;

  beforeEach(async () => {
    db = initTestDb();
    if (withPersonal) await Project.ensurePersonal(USER);
    ids = await seed(db);
    setQueryOnly(db, true);
  });

  afterEach(() => {
    setQueryOnly(db, false);
    ModelObserver.clear();
  });

  it("refuses a write on the read connection", async () => {
    await expect(Thread.create({ user_id: USER, project_id: "default", title: "x" })).rejects.toThrow(
      /readonly/i
    );
  });

  it("answers loose rows under Personal and writes nothing", async () => {
    const thread = await reads.getThread(USER, ids.thread);
    expect(thread?.project_id).toBe(PERSONAL);
    expect((await reads.getThreads(USER, [ids.thread, "missing"])).map((t) => t.id)).toEqual([ids.thread]);
    expect((await reads.listThreads(USER, { limit: 10, project_id: PERSONAL })).threads.map((t) => [t.id, t.project_id])).toEqual([[ids.thread, PERSONAL]]);

    expect((await reads.getMessage(USER, ids.message))?.id).toBe(ids.message);
    expect(await reads.getMessage(OTHER, ids.message)).toBeNull();
    expect((await reads.getMessages(USER, [ids.message, "missing"])).map((m) => m.id)).toEqual([ids.message]);
    expect((await reads.listMessages(USER, { thread_id: ids.thread, limit: 10 }))?.messages.map((m) => m.id)).toEqual([ids.message]);
    expect(await reads.listMessages(OTHER, { thread_id: ids.thread, limit: 10 })).toBeNull();

    expect((await reads.getJob(USER, ids.job))?.project_id).toBe(PERSONAL);
    expect((await reads.getJobs(USER, [ids.job, "missing"])).map((j) => j.id)).toEqual([ids.job]);
    expect((await reads.listJobs(USER, { limit: 10, include_outputs: false, project_id: PERSONAL })).jobs.map((j) => [j.id, j.project_id])).toEqual([[ids.job, PERSONAL]]);

    const workflow = await reads.getWorkflow(USER, ids.workflow);
    expect([workflow?.role, workflow?.workflow.project_id]).toEqual(["owner", PERSONAL]);
    expect(await reads.getWorkflow(OTHER, ids.workflow)).toBeNull();
    expect((await reads.getWorkflows(USER, [ids.workflow, "missing"])).map((w) => w.project_id)).toEqual([PERSONAL]);
    expect((await reads.listWorkflows(USER, { limit: 10, project_id: PERSONAL })).workflows.map((w) => w.id)).toEqual([ids.workflow]);

    expect((await reads.getScript(USER, ids.script))?.projectId).toBe(PERSONAL);
    expect(await reads.getScript(OTHER, ids.script)).toBeNull();
    expect((await reads.getScripts(USER, [ids.script, "missing"])).map((s) => s.id)).toEqual([ids.script]);
    expect((await reads.listScripts(USER, { projectId: PERSONAL })).map((s) => [s.id, s.projectId])).toEqual([[ids.script, PERSONAL]]);

    expect((await reads.getStoryboard(USER, ids.storyboard))?.projectId).toBe(PERSONAL);
    expect((await reads.getStoryboards(USER, [ids.storyboard, "missing"])).map((s) => s.id)).toEqual([ids.storyboard]);
    expect((await reads.listStoryboards(USER, { projectId: PERSONAL })).map((s) => [s.id, s.projectId])).toEqual([[ids.storyboard, PERSONAL]]);
    expect(await reads.listStoryboards(USER, { projectId: PERSONAL, recastOf: { templateId: "t", recastKey: "k" } })).toEqual([]);

    expect((await reads.getImageDocument(USER, ids.image))?.projectId).toBe(PERSONAL);
    expect(await reads.getImageDocument(OTHER, ids.image)).toBeNull();
    expect((await reads.getImageDocuments(USER, [ids.image, "missing"])).map((d) => d.id)).toEqual([ids.image]);
    expect((await reads.listImageDocuments(USER, { projectId: PERSONAL })).map((d) => [d.id, d.projectId])).toEqual([[ids.image, PERSONAL]]);

    expect((await reads.getTimeline(USER, ids.timeline))?.projectId).toBe(PERSONAL);
    expect((await reads.getTimelines(USER, [ids.timeline, "missing"])).map((t) => t.id)).toEqual([ids.timeline]);
    expect((await reads.listTimelines(USER, { projectId: PERSONAL })).map((t) => [t.id, t.projectId])).toEqual([[ids.timeline, PERSONAL]]);

    expect((await reads.getAsset(USER, ids.asset, { projectId: PERSONAL }))?.project_id).toBe(PERSONAL);
    expect(await reads.getAsset(OTHER, ids.asset)).toBeNull();
    expect((await reads.getAssets(USER, [ids.asset, "missing"])).map((a) => a.project_id)).toEqual([PERSONAL]);
    expect((await reads.listAssets(USER, { project_id: PERSONAL, page_size: 10 })).assets.map((a) => a.id)).toEqual([ids.asset]);

    const projects = (await reads.listProjects(USER)).map((p) => p.id);
    expect(projects).toEqual(withPersonal ? [PERSONAL] : []);
    expect((await reads.getProject(USER, PERSONAL))?.id ?? null).toBe(withPersonal ? PERSONAL : null);
    expect((await reads.getProjects(USER, [PERSONAL])).length).toBe(withPersonal ? 1 : 0);
    expect(await reads.listProjects(USER, { archived: true })).toEqual([]);
  });

  it("leaves the loose rows unclaimed", async () => {
    await reads.listThreads(USER, { limit: 10, project_id: PERSONAL });
    setQueryOnly(db, false);
    expect((await Thread.get<Thread>(ids.thread))?.project_id).toBe("default");
    expect((await Project.findOwned(USER, PERSONAL)) !== null).toBe(withPersonal);
  });
});
