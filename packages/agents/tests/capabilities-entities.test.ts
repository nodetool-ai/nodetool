/**
 * The `entities` capability module — the ingredients library without a browser.
 *
 * The behaviour checks are the two things the marker convention makes easy to
 * get wrong: an asset without a marker (or with an unknown kind) is not an
 * entity, and a prompt is seasoned by the same rule the browser tool uses.
 */

import { describe, expect, it, beforeEach, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { injectEntities, type Entity } from "@nodetool-ai/protocol";
import { Asset, assets as assetsTable, getPortableDb, initTestDb } from "@nodetool-ai/models";
import {
  ENTITY_CAPABILITIES,
  entityFromAsset,
  module as entitiesModule
} from "../src/capabilities/entities.js";
import { UNGATED, createCapabilityRun } from "../src/capabilities/index.js";
import {
  capabilityCategoryFor,
  capabilityModuleIssues,
  loadCapabilityModule
} from "../src/capabilities/registry.js";
import { toolForCapabilityName } from "../src/capabilities/lazy-tool.js";

const USER = "user-entities";

const context = { userId: USER } as unknown as ProcessingContext;
const run = (projectId?: string) =>
  createCapabilityRun({ context, gate: UNGATED, projectId });

async function makeEntity(
  name: string,
  kind: string,
  descriptor: string,
  extra: Record<string, unknown> = {}
): Promise<Asset> {
  return (await Asset.create({
    user_id: USER,
    name: `${name}.png`,
    content_type: "image/png",
    metadata: {
      nodetool_entity: { kind, name, descriptor, ...extra }
    }
  })) as Asset;
}

beforeEach(() => {
  initTestDb();
});

describe("entities capability module", () => {
  it("is registered and drift-clean", async () => {
    const loaded = await loadCapabilityModule("entities");
    expect(loaded).toBe(entitiesModule);
    expect(capabilityModuleIssues("entities", loaded)).toEqual([]);
  });

  it("carries the six wire names and the gate's categories", () => {
    expect(ENTITY_CAPABILITIES.map((e) => e.spec.name)).toEqual([
      "list_entities",
      "get_entity",
      "apply_entities",
      "create_entity",
      "update_entity",
      "delete_entity"
    ]);
    for (const entry of ENTITY_CAPABILITIES) {
      expect([entry.spec.name, entry.spec.category]).toEqual([
        entry.spec.name,
        capabilityCategoryFor(entry.spec.name)
      ]);
    }
  });

  it("renders as a Tool, spec for spec", () => {
    for (const entry of ENTITY_CAPABILITIES) {
      const tool = toolForCapabilityName(entry.spec.name);
      expect(tool.description).toBe(entry.spec.description);
      expect(tool.inputSchema).toEqual(entry.spec.inputSchema);
    }
  });
});

describe("the marker convention", () => {
  it("reads an entity off a tagged asset, and nothing off an untagged one", () => {
    const tagged = {
      id: "a1",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: {
        nodetool_entity: {
          kind: "character",
          name: "Mara",
          descriptor: "a tall woman with red hair",
          voice_id: "v1",
          tags: ["lead", 7]
        }
      }
    };
    expect(entityFromAsset(tagged)).toMatchObject({
      type: "entity",
      id: "a1",
      kind: "character",
      name: "Mara",
      voice_id: "v1",
      tags: ["lead"],
      reference_images: [
        { type: "image", asset_id: "a1", uri: "asset://a1.png" }
      ]
    });

    expect(
      entityFromAsset({
        ...tagged,
        metadata: {
          nodetool_entity: {
            ...tagged.metadata.nodetool_entity,
            reference_asset_id: "a9"
          }
        }
      })
    ).toMatchObject({
      id: "a1",
      reference_images: [{ type: "image", asset_id: "a9", uri: "asset://a9" }]
    });

    const base = { id: "a2", content_type: "image/png", created_at: "" };
    expect(entityFromAsset({ ...base, metadata: null })).toBeNull();
    expect(
      entityFromAsset({ ...base, metadata: { nodetool_entity: { kind: "vehicle" } } })
    ).toBeNull();
  });
});

describe("entities capabilities against the database", () => {
  it("lists the library, filtered by kind and by text", async () => {
    await makeEntity("Mara", "character", "a tall woman with red hair");
    await makeEntity("Rain City", "location", "wet neon streets at night");
    await Asset.create({
      user_id: USER,
      name: "plain.png",
      content_type: "image/png"
    });
    await makeEntity("Theirs", "character", "not yours");
    const foreign = (await Asset.create({
      user_id: "someone-else",
      name: "foreign.png",
      content_type: "image/png",
      metadata: {
        nodetool_entity: { kind: "prop", name: "Sword", descriptor: "a blade" }
      }
    })) as Asset;

    const all = (await run().invoke("list_entities", {})) as {
      entities: Array<{ id: string; name: string; kind: string }>;
      total: number;
    };
    expect(all.entities.map((e) => e.name).sort()).toEqual([
      "Mara",
      "Rain City",
      "Theirs"
    ]);
    expect(all.entities.some((e) => e.id === foreign.id)).toBe(false);

    const locations = (await run().invoke("list_entities", {
      kind: "location"
    })) as { entities: Array<{ name: string }> };
    expect(locations.entities.map((e) => e.name)).toEqual(["Rain City"]);

    const searched = (await run().invoke("list_entities", {
      query: "red hair"
    })) as { entities: Array<{ name: string }> };
    expect(searched.entities.map((e) => e.name)).toEqual(["Mara"]);
  });

  it("reads one entity, and reports an untagged or foreign asset as missing", async () => {
    const mara = await makeEntity("Mara", "character", "red hair", {
      palette: [{ hex: "#ff0000" }]
    });
    const read = (await run().invoke("get_entity", { entity_id: mara.id })) as {
      entity: { name: string; palette: Array<{ hex: string }> };
    };
    expect(read.entity).toMatchObject({
      name: "Mara",
      palette: [{ hex: "#ff0000" }]
    });

    const plain = (await Asset.create({
      user_id: USER,
      name: "plain.png",
      content_type: "image/png"
    })) as Asset;
    expect(
      await run().invoke("get_entity", { entity_id: plain.id })
    ).toMatchObject({ error: expect.stringMatching(/was not found/) });
    expect(await run().invoke("get_entity", {})).toMatchObject({
      error: expect.stringMatching(/entity_id is required/)
    });
  });

  it("seasons a prompt by name, by explicit id, and reports ids that resolve to nothing", async () => {
    const mara = await makeEntity("Mara", "character", "a tall woman with red hair");
    await makeEntity("Rex", "character", "a golden retriever");

    const byName = (await run().invoke("apply_entities", {
      text: "Mara walks into the room"
    })) as {
      prompt: string;
      referenceAssetIds: string[];
      applied: Array<{ name: string }>;
    };
    expect(byName.prompt).toContain("a tall woman with red hair");
    expect(byName.prompt).not.toContain("golden retriever");
    expect(byName.referenceAssetIds).toEqual([mara.id]);
    expect(byName.applied.map((e) => e.name)).toEqual(["Mara"]);

    const byId = (await run().invoke("apply_entities", {
      text: "A quiet street",
      entity_ids: [mara.id, "gone"]
    })) as { prompt: string; missing_entity_ids: string[] };
    expect(byId.prompt).toContain("a tall woman with red hair");
    expect(byId.missing_entity_ids).toEqual(["gone"]);

    const untouched = (await run().invoke("apply_entities", {
      text: "A quiet street"
    })) as { prompt: string; missing_entity_ids?: string[] };
    expect(untouched.prompt).toBe("A quiet street");
    expect(untouched.missing_entity_ids).toBeUndefined();
  });

  it("seasons exactly the way the shared rule does", async () => {
    const mara = await makeEntity("Mara", "character", "red hair");
    const listed = (await run().invoke("get_entity", {
      entity_id: mara.id
    })) as { entity: Parameters<typeof injectEntities>[1][number] };
    const applied = (await run().invoke("apply_entities", {
      text: "Mara waits"
    })) as { prompt: string };
    expect(applied.prompt).toBe(
      injectEntities("Mara waits", [listed.entity]).prompt
    );
  });
});

describe("create_entity and update_entity", () => {
  it("tags an image asset, keeps its other metadata, and lists it", async () => {
    const asset = (await Asset.create({
      user_id: USER,
      name: "mara.png",
      content_type: "image/png",
      metadata: { prompt: "portrait of Mara" }
    })) as Asset;

    const created = (await run().invoke("create_entity", {
      asset_id: asset.id,
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair",
      voice_id: "v1"
    })) as {
      entity: {
        id: string;
        kind: string;
        name: string;
        descriptor: string;
        voice_id: string | null;
        reference_images: Array<{ asset_id: string }>;
      };
    };
    expect(created.entity).toMatchObject({
      id: asset.id,
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair",
      voice_id: "v1"
    });
    expect(created.entity.reference_images[0].asset_id).toBe(asset.id);

    // The write touches only the marker; the rest of the metadata survives.
    const stored = await Asset.find(USER, asset.id);
    expect(stored?.metadata).toMatchObject({
      prompt: "portrait of Mara",
      nodetool_entity: { kind: "character", name: "Mara" }
    });

    const listed = (await run().invoke("list_entities", {})) as {
      entities: Array<{ id: string }>;
    };
    expect(listed.entities.map((e) => e.id)).toContain(asset.id);
  });

  it("refuses non-image assets and assets that are already entities", async () => {
    const doc = (await Asset.create({
      user_id: USER,
      name: "notes.pdf",
      content_type: "application/pdf"
    })) as Asset;
    expect(
      await run().invoke("create_entity", {
        asset_id: doc.id,
        kind: "prop",
        name: "Notes",
        descriptor: "some pages"
      })
    ).toMatchObject({ error: expect.stringMatching(/entities are image assets/) });

    const mara = await makeEntity("Mara", "character", "red hair");
    expect(
      await run().invoke("create_entity", {
        asset_id: mara.id,
        kind: "character",
        name: "Mara II",
        descriptor: "another look"
      })
    ).toMatchObject({ error: expect.stringMatching(/use update_entity/) });
  });

  it("changes only the fields passed, clears optionals on null, and validates input", async () => {
    const mara = await makeEntity("Mara", "character", "red hair", {
      voice_id: "v1",
      tags: ["lead"]
    });

    const updated = (await run().invoke("update_entity", {
      entity_id: mara.id,
      descriptor: "a tall woman with cropped red hair",
      tags: ["lead", "season-2"],
      voice_id: null
    })) as {
      entity: { name: string; kind: string; descriptor: string; tags?: string[]; voice_id: string | null };
    };
    expect(updated.entity).toEqual(
      expect.objectContaining({
        name: "Mara",
        kind: "character",
        descriptor: "a tall woman with cropped red hair",
        tags: ["lead", "season-2"],
        voice_id: null
      })
    );

    expect(
      await run().invoke("update_entity", {
        entity_id: mara.id,
        kind: "vehicle"
      })
    ).toMatchObject({ error: expect.stringMatching(/kind must be one of/) });
    expect(
      await run().invoke("update_entity", {
        entity_id: mara.id,
        name: "  "
      })
    ).toMatchObject({ error: expect.stringMatching(/non-empty/) });
    expect(await run().invoke("update_entity", {})).toMatchObject({
      error: expect.stringMatching(/entity_id is required/)
    });
    expect(
      await run().invoke("update_entity", { entity_id: mara.id })
    ).toMatchObject({ error: expect.stringMatching(/Nothing to update/) });
  });

  it("reports an untagged or foreign asset as not an entity", async () => {
    const plain = (await Asset.create({
      user_id: USER,
      name: "plain.png",
      content_type: "image/png"
    })) as Asset;
    expect(
      await run().invoke("update_entity", { entity_id: plain.id })
    ).toMatchObject({
      error: expect.stringMatching(/use create_entity to tag it/)
    });
    expect(
      await run().invoke("create_entity", {
        asset_id: "gone",
        kind: "style",
        name: "Noir",
        descriptor: "high contrast"
      })
    ).toMatchObject({ error: expect.stringMatching(/was not found/) });
  });

  it("swaps an entity's picture without moving its id", async () => {
    const mara = await makeEntity("Mara", "character", "red hair", {
      voice_id: "v1"
    });
    const target = (await Asset.create({
      user_id: USER,
      name: "mara2.png",
      content_type: "image/png"
    })) as Asset;

    const swapped = (await run().invoke("update_entity", {
      entity_id: mara.id,
      asset_id: target.id,
      descriptor: "a tall woman with cropped red hair"
    })) as {
      entity: {
        id: string;
        descriptor: string;
        voice_id: string | null;
        reference_images: Array<{ asset_id: string; uri: string }>;
      };
    };
    // The id every board and script cast is the marker asset's, and it stays.
    expect(swapped.entity.id).toBe(mara.id);
    expect(swapped.entity.voice_id).toBe("v1");
    expect(swapped.entity.descriptor).toBe("a tall woman with cropped red hair");
    expect(swapped.entity.reference_images[0]).toEqual({
      type: "image",
      asset_id: target.id,
      uri: `asset://${target.id}`
    });

    // The library still lists it once, under the id it always had, and the
    // target asset did not become an entity of its own.
    const listed = (await run().invoke("list_entities", {})) as {
      entities: Array<{ id: string }>;
    };
    expect(listed.entities.map((e) => e.id)).toContain(mara.id);
    expect(listed.entities.map((e) => e.id)).not.toContain(target.id);
    expect(
      (await Asset.find(USER, target.id))?.metadata?.["nodetool_entity"]
    ).toBeUndefined();

    // apply_entities hands the model the swapped picture, not the old one.
    const applied = (await run().invoke("apply_entities", {
      text: "",
      entity_ids: [mara.id]
    })) as { referenceAssetIds: string[] };
    expect(applied.referenceAssetIds).toEqual([target.id]);

    // null puts the entity back on its own bytes.
    const reset = (await run().invoke("update_entity", {
      entity_id: mara.id,
      asset_id: null
    })) as { entity: { reference_images: Array<{ asset_id: string }> } };
    expect(reset.entity.reference_images[0]?.asset_id).toBe(mara.id);
  });

  it("refuses a picture that is missing, not an image, or not yours", async () => {
    const mara = await makeEntity("Mara", "character", "red hair");
    const doc = (await Asset.create({
      user_id: USER,
      name: "notes.pdf",
      content_type: "application/pdf"
    })) as Asset;
    const theirs = (await Asset.create({
      user_id: "someone-else",
      name: "theirs.png",
      content_type: "image/png"
    })) as Asset;

    for (const [assetId, pattern] of [
      [doc.id, /entities are image assets/],
      [theirs.id, /was not found/],
      ["gone", /was not found/]
    ] as const) {
      expect(
        await run().invoke("update_entity", {
          entity_id: mara.id,
          asset_id: assetId
        })
      ).toMatchObject({ error: expect.stringMatching(pattern) });
    }
    // A refused swap leaves the entity showing what it showed before.
    const after = (await run().invoke("get_entity", {
      entity_id: mara.id
    })) as { entity: { reference_images: Array<{ asset_id: string }> } };
    expect(after.entity.reference_images[0]?.asset_id).toBe(mara.id);
  });

  it("removes the marker but keeps the asset, and reports missing ids", async () => {
    const mara = await makeEntity("Mara", "character", "red hair");
    const plain = (await Asset.create({
      user_id: USER,
      name: "plain.png",
      content_type: "image/png"
    })) as Asset;

    const removed = (await run().invoke("delete_entity", {
      entity_id: mara.id
    })) as { ok: boolean; entity_id: string };
    expect(removed).toMatchObject({ ok: true, entity_id: mara.id });

    const listed = (await run().invoke("list_entities", {})) as {
      entities: Array<{ id: string }>;
    };
    expect(listed.entities.map((e) => e.id)).not.toContain(mara.id);

    expect(
      await run().invoke("get_entity", { entity_id: mara.id })
    ).toMatchObject({ error: expect.stringMatching(/was not found/) });

    const asset = await Asset.find(USER, mara.id);
    expect(asset).not.toBeNull();
    expect(asset?.metadata?.["nodetool_entity"]).toBeUndefined();

    expect(
      await run().invoke("delete_entity", { entity_id: plain.id })
    ).toMatchObject({ error: expect.stringMatching(/was not found/) });
    expect(
      await run().invoke("delete_entity", {})
    ).toMatchObject({ error: expect.stringMatching(/entity_id is required/) });
  });

  it("refuses to update or delete a shipped system entity", async () => {
    // A seeded style preset: same marker, plus the flag that makes it read-only.
    const preset = await makeEntity("Noir", "style", "high-contrast mono", {
      system: true,
      preset_id: "noir"
    });

    expect(
      await run().invoke("update_entity", {
        entity_id: preset.id,
        descriptor: "whatever I want"
      })
    ).toMatchObject({ error: expect.stringMatching(/shipped style preset/) });
    expect(
      await run().invoke("delete_entity", { entity_id: preset.id })
    ).toMatchObject({ error: expect.stringMatching(/shipped style preset/) });

    // Retargeting is a write too: moving the marker onto another asset would
    // both edit the preset and strip the row it came from.
    const mine = await makeEntity("Mine", "style", "my own look");
    expect(
      await run().invoke("update_entity", {
        entity_id: preset.id,
        asset_id: mine.id
      })
    ).toMatchObject({ error: expect.stringMatching(/shipped style preset/) });

    const reread = await Asset.find(USER, preset.id);
    expect(
      (reread?.metadata?.["nodetool_entity"] as { descriptor: string })
        .descriptor
    ).toBe("high-contrast mono");
  });
});

describe("entities and projects", () => {
  const imageAsset = async (name: string): Promise<Asset> =>
    (await Asset.create({
      user_id: USER,
      name,
      content_type: "image/png"
    })) as Asset;

  it("files a new entity into the project the run is bound to", async () => {
    const asset = await imageAsset("mara.png");
    const created = (await run("p1").invoke("create_entity", {
      asset_id: asset.id,
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair"
    })) as { entity: { project_id: string } };

    expect(created.entity.project_id).toBe("p1");
    expect((await Asset.find(USER, asset.id))?.project_id).toBe("p1");
  });

  it("lets the call name a project, overriding the run's", async () => {
    const asset = await imageAsset("hall.png");
    await run("p1").invoke("create_entity", {
      asset_id: asset.id,
      kind: "location",
      name: "The Hall",
      descriptor: "a long stone hall",
      project_id: "p2"
    });
    expect((await Asset.find(USER, asset.id))?.project_id).toBe("p2");
  });

  it("leaves a run outside any project in the loose bucket", async () => {
    const asset = await imageAsset("prop.png");
    await run().invoke("create_entity", {
      asset_id: asset.id,
      kind: "prop",
      name: "Lantern",
      descriptor: "a dented brass lantern"
    });
    expect((await Asset.find(USER, asset.id))?.project_id).toBe("default");
  });

  it("moves an entity only when update_entity names a project", async () => {
    const asset = await imageAsset("mara.png");
    await run("p1").invoke("create_entity", {
      asset_id: asset.id,
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair"
    });

    // A field edit inside another project does not drag the entity into it.
    await run("p9").invoke("update_entity", {
      entity_id: asset.id,
      descriptor: "a tall woman with cropped red hair"
    });
    expect((await Asset.find(USER, asset.id))?.project_id).toBe("p1");

    // Naming one moves it, and that alone is a valid update.
    expect(
      await run().invoke("update_entity", {
        entity_id: asset.id,
        project_id: "p2"
      })
    ).toMatchObject({ entity: { project_id: "p2" } });
    expect((await Asset.find(USER, asset.id))?.project_id).toBe("p2");
  });

  it("lists one project's entities when asked, the library otherwise", async () => {
    const inProject = await imageAsset("mara.png");
    await run("p1").invoke("create_entity", {
      asset_id: inProject.id,
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair"
    });
    const loose = await imageAsset("lantern.png");
    await run().invoke("create_entity", {
      asset_id: loose.id,
      kind: "prop",
      name: "Lantern",
      descriptor: "a dented brass lantern"
    });

    const scoped = (await run().invoke("list_entities", {
      project_id: "p1"
    })) as { entities: Array<{ id: string }> };
    expect(scoped.entities.map((e) => e.id)).toEqual([inProject.id]);

    // The library is shared across projects, so an unscoped list from inside
    // one still finds everything — that is what seasoning a prompt needs.
    const all = (await run("p1").invoke("list_entities", {})) as {
      entities: Array<{ id: string }>;
    };
    expect(all.entities.map((e) => e.id)).toEqual(
      expect.arrayContaining([inProject.id, loose.id])
    );
  });

  it("clears tags on null and accepts reference_asset_id as an alias for asset_id", async () => {
    const mara = await makeEntity("Mara", "character", "red hair", {
      tags: ["lead", "season-1"]
    });
    const replacement = await imageAsset("mara-v2.png");

    const updated = (await run().invoke("update_entity", {
      entity_id: mara.id,
      tags: null,
      reference_asset_id: replacement.id
    })) as {
      entity: {
        tags?: string[];
        reference_images: Array<{ asset_id?: string }>;
      };
    };

    expect(updated.entity.tags ?? []).toEqual([]);
    expect(updated.entity.reference_images[0]?.asset_id).toBe(replacement.id);
  });
});

describe("entity pagination and direct ID resolution (F10, F12)", () => {
  it("drizzle-fallback-store listEntities finds an older entity behind 1,001 newer ordinary images (F10)", async () => {
    const older = await Asset.create<Asset>({
      id: `e0${"0".repeat(29)}1`,
      user_id: USER,
      project_id: "p-pages",
      name: "older-style.png",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: {
        nodetool_entity: {
          kind: "style",
          name: "Analog 35mm",
          descriptor: "warm grain and halation"
        }
      }
    });

    const db = getPortableDb();
    const baseMs = Date.parse("2026-01-02T00:00:00.000Z");
    const rows = Array.from({ length: 1001 }, (_, i) => {
      const iso = new Date(baseMs + i * 1000).toISOString();
      return {
        id: `a0${i.toString(16).padStart(30, "0")}`,
        user_id: USER,
        project_id: "p-pages",
        name: `plain-${i}.png`,
        content_type: "image/png",
        size: 10,
        created_at: iso,
        updated_at: iso
      };
    });
    for (let i = 0; i < rows.length; i += 200) {
      await db.insert(assetsTable).values(rows.slice(i, i + 200));
    }

    const listed = (await run().invoke("list_entities", {
      project_id: "p-pages",
      kind: "style"
    })) as { entities: Array<{ id: string }>; total: number };
    expect(listed.entities.map((e) => e.id)).toEqual([older.id]);
    expect(listed.total).toBe(1);
  });

  it("list_entities pushes kind filter into listEntities without imposing a 1,000-entity ceiling (F12)", async () => {
    const synthetic: Entity[] = Array.from({ length: 1050 }, (_, i) => ({
      type: "entity",
      id: `e1${i.toString(16).padStart(30, "0")}`,
      kind: "character",
      name: `Hero ${i}`,
      descriptor: `hero number ${i}`,
      project_id: "p-big",
      reference_images: []
    }));
    const listEntitiesSpy = vi.fn(async () => synthetic);
    const customRun = createCapabilityRun({
      context,
      gate: UNGATED,
      store: { listEntities: listEntitiesSpy }
    });

    const listed = (await customRun.invoke("list_entities", {
      project_id: "p-big",
      kind: "character",
      limit: 5
    })) as { entities: Array<{ id: string }>; count: number; total: number };

    expect(listEntitiesSpy).toHaveBeenCalledWith({
      userId: USER,
      projectId: "p-big",
      kind: "character"
    });
    expect(listed.count).toBe(5);
    expect(listed.total).toBe(1050);
  });

  it("apply_entities resolves explicit entity_ids directly via getEntity without scanning listEntities (F12)", async () => {
    const olderId = `e2${"0".repeat(29)}1`;
    const olderEntity: Entity = {
      type: "entity",
      id: olderId,
      kind: "style",
      name: "Noir",
      descriptor: "high-contrast black and white shadows",
      project_id: "p-big",
      reference_images: [
        { type: "image", asset_id: olderId, uri: `asset://${olderId}.png` }
      ]
    };
    const listEntitiesSpy = vi.fn(async () => []);
    const getEntitySpy = vi.fn(async ({ id }: { userId: string; id: string }) =>
      id === olderId || id === olderId.slice(0, 12) ? olderEntity : null
    );
    const customRun = createCapabilityRun({
      context,
      gate: UNGATED,
      store: {
        listEntities: listEntitiesSpy,
        getEntity: getEntitySpy
      }
    });

    const applied = (await customRun.invoke("apply_entities", {
      text: "A rainy alley",
      entity_ids: [olderId.slice(0, 12), "missing-id"]
    })) as {
      prompt: string;
      referenceAssetIds: string[];
      applied: Array<{ id: string }>;
      missing_entity_ids?: string[];
    };

    expect(listEntitiesSpy).not.toHaveBeenCalled();
    expect(getEntitySpy).toHaveBeenCalledTimes(2);
    expect(applied.prompt).toContain("high-contrast black and white shadows");
    expect(applied.referenceAssetIds).toEqual([olderId]);
    expect(applied.applied.map((e) => e.id)).toEqual([olderId]);
    expect(applied.missing_entity_ids).toEqual(["missing-id"]);
  });
});
