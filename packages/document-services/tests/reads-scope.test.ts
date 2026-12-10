/**
 * The `scope` input (daemon.md 5.4): the shared reads and the save under a
 * project scope. A get of a row outside the scope is refused, a list filters
 * by the project before its page limit, a message follows its thread, and a
 * save checks the stored project and a target project.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import {
  Asset,
  Message,
  ModelObserver,
  Project,
  Thread,
  TimelineSequence,
  Workflow,
  initTestDb
} from "@nodetool-ai/models";
import { documents } from "../src/module.js";
import { ScopeDenied, parseProjectScope, scopedReads, type ProjectScope } from "../src/reads/index.js";

const USER = "owner";

interface Side {
  project: string;
  timeline: string;
  workflow: Workflow;
  thread: string;
  message: string;
  assets: string[];
}

async function seedSide(name: string, assetCount: number): Promise<Side> {
  const project = await Project.insertNew({ user_id: USER, name });
  const timeline = await TimelineSequence.create<TimelineSequence>({ user_id: USER, project_id: project.id, name });
  const workflow = await Workflow.create<Workflow>({
    user_id: USER,
    project_id: project.id,
    name,
    graph: { nodes: [], edges: [] }
  });
  const thread = await Thread.create<Thread>({ user_id: USER, project_id: project.id, title: name });
  const message = await Message.create<Message>({ user_id: USER, thread_id: thread.id, role: "user", content: name });
  const assets: string[] = [];
  for (let i = 0; i < assetCount; i += 1) {
    const asset = await Asset.create<Asset>({
      user_id: USER,
      project_id: project.id,
      name: `${name}-${i}.png`,
      content_type: "image/png",
      parent_id: USER
    });
    assets.push(asset.id);
  }
  return { project: project.id, timeline: timeline.id, workflow, thread: thread.id, message: message.id, assets };
}

describe("reads under a project scope", () => {
  let a: Side;
  let b: Side;
  let onlyA: ProjectScope;

  beforeEach(async () => {
    initTestDb();
    a = await seedSide("A", 2);
    // B is larger and newer, so an unscoped page fills with its rows.
    b = await seedSide("B", 8);
    onlyA = { projects: [a.project] };
  });

  afterEach(() => {
    ModelObserver.clear();
  });

  it("parses the scope input and refuses another shape", () => {
    expect(parseProjectScope(undefined)).toBeUndefined();
    expect(parseProjectScope({ projects: "*" })).toEqual({ projects: "*" });
    expect(parseProjectScope({ projects: ["p"] })).toEqual({ projects: ["p"] });
    expect(() => parseProjectScope({ projects: "session" })).toThrow(/scope\.projects/);
    expect(() => parseProjectScope({})).toThrow(/scope\.projects/);
    expect(() => parseProjectScope(null)).toThrow(/scope\.projects/);
  });

  it("does not limit a read without a scope or with every project", async () => {
    expect((await scopedReads.timelines.get(USER, b.timeline))?.id).toBe(b.timeline);
    expect((await scopedReads.timelines.get(USER, b.timeline, { projects: "*" }))?.id).toBe(b.timeline);
    expect((await scopedReads.assets.list(USER, { page_size: 100 })).assets).toHaveLength(10);
  });

  it("refuses a get of a row in another project", async () => {
    expect((await scopedReads.timelines.get(USER, a.timeline, onlyA))?.id).toBe(a.timeline);
    await expect(scopedReads.timelines.get(USER, b.timeline, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(scopedReads.assets.get(USER, b.assets[0], onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(scopedReads.workflows.get(USER, b.workflow.id, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(scopedReads.threads.get(USER, b.thread, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(scopedReads.projects.get(USER, b.project, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    expect((await scopedReads.projects.get(USER, a.project, onlyA))?.id).toBe(a.project);
    // A missing row stays a missing row.
    expect(await scopedReads.timelines.get(USER, "missing", onlyA)).toBeNull();
    // An empty scope covers nothing.
    await expect(scopedReads.timelines.get(USER, a.timeline, { projects: [] })).rejects.toBeInstanceOf(ScopeDenied);
  });

  it("answers only the rows in scope from a getMany", async () => {
    const rows = await scopedReads.assets.getMany(USER, [b.assets[0], a.assets[0]], onlyA);
    expect(rows.map((row) => row.id)).toEqual([a.assets[0]]);
    const timelines = await scopedReads.timelines.getMany(USER, [a.timeline, b.timeline], onlyA);
    expect(timelines.map((row) => row.id)).toEqual([a.timeline]);
    const projects = await scopedReads.projects.getMany(USER, [a.project, b.project], onlyA);
    expect(projects.map((row) => row.id)).toEqual([a.project]);
  });

  it("filters a list by the project before the page limit", async () => {
    const unscoped = await scopedReads.assets.list(USER, { page_size: 4 });
    expect(unscoped.assets.every((asset) => asset.project_id === b.project)).toBe(true);
    const scoped = await scopedReads.assets.list(USER, { page_size: 4 }, onlyA);
    expect(scoped.assets.map((asset) => asset.id).sort()).toEqual([...a.assets].sort());
    expect((await scopedReads.timelines.list(USER, {}, onlyA)).map((row) => row.id)).toEqual([a.timeline]);
    expect((await scopedReads.threads.list(USER, { limit: 10 }, onlyA)).threads.map((row) => row.id)).toEqual([a.thread]);
    expect((await scopedReads.projects.list(USER, {}, onlyA)).map((row) => row.id)).toEqual([a.project]);
  });

  it("refuses a list of a project outside the scope, and a list that names none of several", async () => {
    await expect(scopedReads.assets.list(USER, { page_size: 4, project_id: b.project }, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(scopedReads.timelines.list(USER, { projectId: b.project }, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    const both: ProjectScope = { projects: [a.project, b.project] };
    await expect(scopedReads.timelines.list(USER, {}, both)).rejects.toBeInstanceOf(ScopeDenied);
    expect((await scopedReads.timelines.list(USER, { projectId: b.project }, both)).map((row) => row.id)).toEqual([b.timeline]);
    await expect(scopedReads.timelines.list(USER, {}, { projects: [] })).rejects.toBeInstanceOf(ScopeDenied);
  });

  it("joins a message through its thread", async () => {
    expect((await scopedReads.messages.get(USER, a.message, onlyA))?.id).toBe(a.message);
    await expect(scopedReads.messages.get(USER, b.message, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    const many = await scopedReads.messages.getMany(USER, [a.message, b.message], onlyA);
    expect(many.map((message) => message.id)).toEqual([a.message]);
    const page = await scopedReads.messages.list(USER, { thread_id: a.thread, limit: 10 }, onlyA);
    expect(page?.messages.map((message) => message.id)).toEqual([a.message]);
    await expect(scopedReads.messages.list(USER, { thread_id: b.thread, limit: 10 }, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(scopedReads.messages.list(USER, { thread_id: "missing", limit: 10 }, onlyA)).rejects.toBeInstanceOf(ScopeDenied);
  });

  describe("save", () => {
    const client = createNodeClient(documents, {});
    const body = { graph: { nodes: [], edges: [] } };

    async function code(run: Promise<unknown>): Promise<string> {
      const error = await run.then(
        () => null,
        (caught: Error) => caught
      );
      if (error === null) return "ok";
      if (error instanceof ServiceModuleError) return error.code;
      // The Node client throws the operation's own error. The guest maps it with errorOf.
      return documents.errorOf?.(error)?.code ?? `threw ${error.message}`;
    }

    async function projectOf(id: string): Promise<string | undefined> {
      return (await Workflow.get<Workflow>(id))?.project_id;
    }

    it("saves a document of a project in scope", async () => {
      const saved = await client.save(
        { kind: "workflow", id: a.workflow.id, body, baseUpdatedAt: a.workflow.updated_at, scope: onlyA },
        { userId: USER }
      );
      expect(saved).toMatchObject({ projectId: a.project });
    });

    it("refuses a save of a document in another project", async () => {
      const save = client.save(
        { kind: "workflow", id: b.workflow.id, body: { ...body, name: "changed" }, scope: onlyA },
        { userId: USER }
      );
      expect(await code(save)).toBe("NotGranted");
      expect((await Workflow.get<Workflow>(b.workflow.id))?.name).toBe("B");
    });

    it("refuses a move in both directions", async () => {
      const out = client.save(
        { kind: "workflow", id: a.workflow.id, body: { ...body, project_id: b.project }, scope: onlyA },
        { userId: USER }
      );
      expect(await code(out)).toBe("NotGranted");
      const into = client.save(
        { kind: "workflow", id: b.workflow.id, body: { ...body, project_id: a.project }, scope: onlyA },
        { userId: USER }
      );
      expect(await code(into)).toBe("NotGranted");
      expect(await projectOf(a.workflow.id)).toBe(a.project);
      expect(await projectOf(b.workflow.id)).toBe(b.project);
    });

    it("moves a document when both projects are in scope, and without a scope", async () => {
      await client.save(
        { kind: "workflow", id: a.workflow.id, body: { ...body, project_id: b.project }, scope: { projects: [a.project, b.project] } },
        { userId: USER }
      );
      expect(await projectOf(a.workflow.id)).toBe(b.project);
      await client.save({ kind: "workflow", id: a.workflow.id, body: { ...body, project_id: a.project } }, { userId: USER });
      expect(await projectOf(a.workflow.id)).toBe(a.project);
    });

    it("refuses a scope of another shape", async () => {
      const save = client.save(
        // SAFETY: the wrong shape is the case under test.
        { kind: "workflow", id: a.workflow.id, body, scope: { projects: "session" } } as never,
        { userId: USER }
      );
      expect(await code(save)).not.toBe("ok");
      expect(await code(save)).not.toBe("NotGranted");
    });
  });
});
