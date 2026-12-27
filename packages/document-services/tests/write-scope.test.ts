/**
 * A create and a remove of a document under the `scope` input (daemon.md
 * 5.4): the project a create writes to, the project of a stored document
 * whose id a create names, and the project of a removed document.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { Application, Project, TimelineSequence, Workflow, initTestDb } from "@nodetool-ai/models";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { createDocumentInScope, removeDocumentInScope } from "../src/lifecycle.js";
import { ScopeDenied } from "../src/write-scope.js";

const USER = "owner";
const graph = { nodes: [], edges: [] };

const frame = { fps: 30, width: 1920, height: 1080 };

async function projectId(name: string): Promise<string> {
  const project = await Project.insertNew({ user_id: USER, name });
  if (!project) throw new Error(`project ${name} was not created`);
  return project.id;
}

describe("document lifecycle under a project scope", () => {
  let p1: string;
  let p2: string;
  let inP1: { projects: string[] };

  beforeEach(async () => {
    initTestDb();
    p1 = await projectId("P1");
    p2 = await projectId("P2");
    inP1 = { projects: [p1] };
  });

  const workflowIn = (project: string): Promise<Workflow> =>
    Workflow.create<Workflow>({ user_id: USER, project_id: project, name: "W", graph });

  it("removes a workflow inside the scope and refuses one of another project", async () => {
    const own = await workflowIn(p1);
    const foreign = await workflowIn(p2);
    const remove = (id: string, scope: object | undefined): Promise<void> =>
      removeDocumentInScope({ kind: "workflow", id, userId: USER }, scope);

    await expect(remove(foreign.id, inP1)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(remove(foreign.id, { projects: [`personal:${USER}`] })).rejects.toBeInstanceOf(ScopeDenied);
    expect(await Workflow.find(USER, foreign.id)).not.toBeNull();

    await remove(own.id, inP1);
    expect(await Workflow.find(USER, own.id)).toBeNull();
    await remove(foreign.id, undefined);
    expect(await Workflow.find(USER, foreign.id)).toBeNull();
  });

  it("refuses a create whose id names a document of another project", async () => {
    const foreign = await TimelineSequence.create<TimelineSequence>({ user_id: USER, project_id: p2, name: "T2" });
    const create = (scope: object | undefined): Promise<TimelineSequence> =>
      createDocumentInScope(
        { kind: "timeline", userId: USER, body: { id: foreign.id, name: "T", projectId: p1, ...frame } },
        scope
      );
    await expect(create(inP1)).rejects.toBeInstanceOf(ScopeDenied);
    // A session with no limit gets its own row back, as a retried create does.
    expect((await create(undefined)).project_id).toBe(p2);
    expect((await create({ projects: "*" })).id).toBe(foreign.id);
  });

  it("checks the project a workflow create writes to, in either spelling", async () => {
    const create = (body: object, scope: object | undefined): Promise<Workflow> =>
      // SAFETY: the guest passes the caller's JSON, which may carry both spellings of the project.
      createDocumentInScope({ kind: "workflow", userId: USER, body: { name: "W", graph, ...body } as never }, scope);

    await expect(create({ projectId: p1, project_id: p2 }, inP1)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(create({ project_id: p1, projectId: p2 }, inP1)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(create({ project_id: p2 }, inP1)).rejects.toBeInstanceOf(ScopeDenied);
    await expect(create({}, inP1)).rejects.toBeInstanceOf(ScopeDenied);
    expect((await Workflow.paginate(USER, { limit: 10 }))[0]).toHaveLength(0);

    // `projectId` alone is the project of the new workflow, not a field the insert drops.
    expect((await create({ projectId: p1 }, inP1)).project_id).toBe(p1);
    expect((await create({ project_id: p1 }, inP1)).project_id).toBe(p1);
    expect((await create({ projectId: p2 }, undefined)).project_id).toBe(p2);
  });

  it("creates a timeline in the project of the scope and refuses another project", async () => {
    const create = (projectId: string): Promise<TimelineSequence> =>
      createDocumentInScope({ kind: "timeline", userId: USER, body: { name: "T", projectId, ...frame } }, inP1);
    await expect(create(p2)).rejects.toBeInstanceOf(ScopeDenied);
    expect((await create(p1)).project_id).toBe(p1);
  });

  it("normalizes padded application ids before checking limited scope", async () => {
    const foreign = await Application.create<Application>({
      user_id: USER,
      project_id: p2,
      name: "Foreign App",
      document: JSON.stringify(createEmptyDocument())
    });
    await expect(
      createDocumentInScope(
        {
          kind: "application",
          userId: USER,
          body: {
            id: `  ${foreign.id}  `,
            name: "Retry",
            description: "",
            projectId: p1,
            document: async () => createEmptyDocument()
          }
        },
        inP1
      )
    ).rejects.toBeInstanceOf(ScopeDenied);
  });
});
