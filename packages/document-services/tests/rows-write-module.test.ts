import { beforeEach, describe, expect, it } from "vitest";
import { Asset, Project, Workflow, initTestDb } from "@nodetool-ai/models";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import { entityFromAsset } from "@nodetool-ai/models/documents";
import { readEntityMarker } from "@nodetool-ai/protocol";
import { rowsWrite } from "../src/rows-write-module.js";

const client = createNodeClient(rowsWrite, {});
const caller = { userId: "u1" };
const other = { userId: "u2" };

/** The module's error code of a refused call: what a guest caller gets. */
async function refusalCode(call: Promise<unknown>): Promise<string | undefined> {
  const error = await call.catch((e: unknown) => e);
  if (error instanceof ServiceModuleError) return error.code;
  return rowsWrite.errorOf?.(error)?.code;
}

async function image(userId: string, name = "prop.png"): Promise<Asset> {
  return Asset.create<Asset>({ user_id: userId, project_id: "default", name, content_type: "image/png" });
}

async function projectId(name: string): Promise<string> {
  const project = await Project.insertNew({ user_id: "u1", name });
  if (!project) throw new Error(`project ${name} was not created`);
  return project.id;
}

beforeEach(() => {
  initTestDb();
});

describe("rows write module workflows", () => {
  it("creates a workflow row of the caller and removes it", async () => {
    const created = await client["workflows.create"](
      { name: "W", graph: { nodes: [], edges: [] }, project_id: "default", access: "private" },
      caller
    );
    expect(created).toMatchObject({ name: "W", user_id: "u1" });
    const id = created.id;
    expect(await Workflow.find("u1", id)).not.toBeNull();

    expect(await refusalCode(client["workflows.delete"]({ id }, other))).toBe("NotFound");
    expect(await Workflow.find("u1", id)).not.toBeNull();

    expect(await client["workflows.delete"]({ id }, caller)).toEqual({ ok: true, id, project_id: "personal:u1" });
    expect(await Workflow.find("u1", id)).toBeNull();
    expect(await refusalCode(client["workflows.delete"]({ id }, caller))).toBe("NotFound");
  });

  it("refuses a create with no graph", async () => {
    const call = client["workflows.create"]({ name: "W", project_id: "default", access: "private" }, caller);
    expect(await refusalCode(call)).toBe("Invalid");
    expect((await Workflow.paginate("u1", { limit: 10 }))[0]).toHaveLength(0);
  });
});

describe("rows write module entities", () => {
  it("makes an entity of an image, updates it and removes the marker", async () => {
    const asset = await image("u1");
    const made = await client["entities.upsert"](
      { kind: "prop", name: "Cube", descriptor: "a red cube", imageAssetId: asset.id },
      caller
    );
    expect(made.created).toBe(true);
    expect(made.entity).toMatchObject({ id: asset.id, kind: "prop", name: "Cube", descriptor: "a red cube" });

    const again = await client["entities.upsert"](
      { kind: "prop", name: "cube", descriptor: "a green cube", imageAssetId: asset.id },
      caller
    );
    expect(again.created).toBe(false);
    expect(again.entity.id).toBe(asset.id);

    const updated = await client["entities.update"]({ id: asset.id, descriptor: "a blue cube" }, caller);
    expect(updated).toMatchObject({ id: asset.id, name: "cube", descriptor: "a blue cube" });

    expect(await client["entities.delete"]({ id: asset.id }, caller)).toEqual({ ok: true, id: asset.id, project_id: "personal:u1" });
    const row = await Asset.find("u1", asset.id);
    expect(row).not.toBeNull();
    expect(entityFromAsset(row as Asset)).toBeNull();
    expect(await refusalCode(client["entities.delete"]({ id: asset.id }, caller))).toBe("NotFound");
  });

  it("answers NotFound for an entity of another user", async () => {
    const asset = await image("u2");
    await client["entities.upsert"](
      { kind: "style", name: "Theirs", descriptor: "d", imageAssetId: asset.id },
      other
    );
    expect(await refusalCode(client["entities.update"]({ id: asset.id, name: "Mine" }, caller))).toBe("NotFound");
    expect(await refusalCode(client["entities.delete"]({ id: asset.id }, caller))).toBe("NotFound");
    const row = await Asset.find("u2", asset.id);
    expect(entityFromAsset(row as Asset)?.name).toBe("Theirs");
  });

  it("refuses an unknown entity kind", async () => {
    const asset = await image("u1");
    const call = client["entities.upsert"](
      { kind: "vehicle", name: "Car", descriptor: "d", imageAssetId: asset.id } as never,
      caller
    );
    await expect(call).rejects.toBeInstanceOf(ServiceModuleError);
  });
});

describe("rows write module scope", () => {
  const limited = { projects: ["p1"] };

  it("refuses a workflow outside the scope and takes one inside it", async () => {
    const graph = { nodes: [], edges: [] };
    const outside = client["workflows.create"]({ name: "W", graph, project_id: "default", access: "private", scope: limited }, caller);
    expect(await refusalCode(outside)).toBe("NotGranted");
    expect((await Workflow.paginate("u1", { limit: 10 }))[0]).toHaveLength(0);

    const loose = await client["workflows.create"]({ name: "W", graph, project_id: "default", access: "private" }, caller);
    expect(await refusalCode(client["workflows.delete"]({ id: loose.id, scope: limited }, caller))).toBe("NotGranted");
    expect(await Workflow.find("u1", loose.id)).not.toBeNull();
    const personal = { projects: ["personal:u1"] };
    expect(await client["workflows.delete"]({ id: loose.id, scope: personal }, caller)).toMatchObject({ ok: true });
  });

  it("refuses an entity write on an asset outside the scope", async () => {
    const asset = await image("u1");
    const input = { kind: "prop" as const, name: "Cube", descriptor: "red", imageAssetId: asset.id };
    expect(await refusalCode(client["entities.upsert"]({ ...input, scope: limited }, caller))).toBe("NotGranted");
    expect(entityFromAsset((await Asset.find("u1", asset.id))!)).toBeNull();

    await client["entities.upsert"]({ ...input, scope: { projects: "*" } }, caller);
    expect(await refusalCode(client["entities.update"]({ id: asset.id, name: "Box", scope: limited }, caller))).toBe("NotGranted");
    expect(await refusalCode(client["entities.delete"]({ id: asset.id, scope: limited }, caller))).toBe("NotGranted");
    expect(entityFromAsset((await Asset.find("u1", asset.id))!)?.name).toBe("Cube");
  });

  it("keeps an upsert inside the scope when it names no project", async () => {
    const p1 = await projectId("P1");
    const p2 = await projectId("P2");
    const inProject = (project: string, name: string): Promise<Asset> =>
      Asset.create<Asset>({ user_id: "u1", project_id: project, name, content_type: "image/png" });
    const theirs = await inProject(p2, "hero-p2.png");
    const mine = await inProject(p1, "hero-p1.png");
    const hero = { kind: "character" as const, name: "Hero", descriptor: "the hero of P2" };
    await client["entities.upsert"]({ ...hero, imageAssetId: theirs.id, projectId: p2 }, caller);

    const scope = { projects: [p1] };
    const next = { ...hero, descriptor: "the hero of P1", imageAssetId: mine.id };
    expect(await refusalCode(client["entities.upsert"]({ ...next, scope }, caller))).toBe("Invalid");
    const made = await client["entities.upsert"]({ ...next, projectId: p1, scope }, caller);
    expect(made).toMatchObject({ created: true, entity: { id: mine.id } });
    expect(entityFromAsset((await Asset.find("u1", theirs.id))!)?.descriptor).toBe("the hero of P2");

    // Without a limit an upsert with no project still finds the row by name.
    const anywhere = await client["entities.upsert"]({ ...hero, descriptor: "again", imageAssetId: mine.id }, caller);
    expect(anywhere.created).toBe(false);
  });

  it("refuses an entity update whose picture is outside the scope", async () => {
    const p1 = await projectId("P1");
    const p2 = await projectId("P2");
    const inProject = (project: string, name: string): Promise<Asset> =>
      Asset.create<Asset>({ user_id: "u1", project_id: project, name, content_type: "image/png" });
    const entity = await inProject(p1, "cube.png");
    const inside = await inProject(p1, "cube-2.png");
    const outside = await inProject(p2, "secret.png");
    await client["entities.upsert"](
      { kind: "prop", name: "Cube", descriptor: "red", imageAssetId: entity.id, projectId: p1 },
      caller
    );
    const scope = { projects: [p1] };
    const update = (imageAssetId: string): Promise<unknown> =>
      client["entities.update"]({ id: entity.id, imageAssetId, scope }, caller);
    expect(await refusalCode(update(outside.id))).toBe("NotGranted");
    expect(readEntityMarker((await Asset.find("u1", entity.id))!.metadata)?.reference_asset_id).not.toBe(outside.id);
    await update(inside.id);
    expect(readEntityMarker((await Asset.find("u1", entity.id))!.metadata)?.reference_asset_id).toBe(inside.id);
  });

  it("refuses an empty projectId on entities.upsert so it cannot scan out-of-scope entities", async () => {
    const p2 = await projectId("P2");
    const foreignAsset = await Asset.create<Asset>({
      user_id: "u1",
      project_id: p2,
      name: "hero-p2.png",
      content_type: "image/png"
    });
    const personalAsset = await Asset.create<Asset>({
      user_id: "u1",
      project_id: "default",
      name: "hero-personal.png",
      content_type: "image/png"
    });
    const hero = { kind: "character" as const, name: "Hero", descriptor: "the hero of P2" };
    await client["entities.upsert"]({ ...hero, imageAssetId: foreignAsset.id, projectId: p2 }, caller);

    const personalScope = { projects: ["personal:u1"] };
    const call = client["entities.upsert"](
      { ...hero, descriptor: "overwritten from personal", imageAssetId: personalAsset.id, projectId: "", scope: personalScope },
      caller
    );
    expect(await refusalCode(call)).toBe("Invalid");
    expect(entityFromAsset((await Asset.find("u1", foreignAsset.id))!)?.descriptor).toBe("the hero of P2");
    expect(entityFromAsset((await Asset.find("u1", personalAsset.id))!)).toBeNull();
  });
});
