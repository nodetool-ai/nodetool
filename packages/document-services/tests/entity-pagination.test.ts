/**
 * Regression tests for entity listing and upsert target discovery beyond the
 * 1,000-image window (F9, F10).
 */

import { beforeEach, describe, expect, it } from "vitest";
import { Asset, assets, getPortableDb, initTestDb } from "@nodetool-ai/models";
import { ENTITY_METADATA_KEY } from "@nodetool-ai/protocol";
import { entityModelInterfaces } from "../src/index.js";
import { listEntities as readListEntities } from "../src/reads/entities.js";

const USER = "user-entity-pages";
const PROJECT = "project-entity-pages";

beforeEach(() => {
  initTestDb();
});

function hexId(prefix: string, index: number): string {
  return `${prefix}${index.toString(16).padStart(32 - prefix.length, "0")}`;
}

async function seedPlainImages(count: number, startMs: number): Promise<void> {
  const db = getPortableDb();
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const iso = new Date(startMs + i * 1000).toISOString();
    rows.push({
      id: hexId("a1", i),
      user_id: USER,
      project_id: PROJECT,
      name: `plain-${i}.png`,
      content_type: "image/png",
      size: 10,
      created_at: iso,
      updated_at: iso
    });
  }
  const chunkSize = 200;
  for (let i = 0; i < rows.length; i += chunkSize) {
    await db.insert(assets).values(rows.slice(i, i + chunkSize));
  }
}

describe("entity pagination beyond 1,000 newer images (F9, F10)", () => {
  it("lists older entities behind 1,001 newer ordinary images in both document-services and reads/entities", async () => {
    const older = await Asset.create<Asset>({
      id: hexId("e0", 1),
      user_id: USER,
      project_id: PROJECT,
      name: "older-style.png",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "style",
          name: "Vintage Film",
          descriptor: "warm 35mm grain",
          tags: ["analog", "warm"]
        }
      }
    });

    await seedPlainImages(1001, Date.parse("2026-01-02T00:00:00.000Z"));

    const api = entityModelInterfaces();
    const fromInterfaces = await api.listEntities!({
      userId: USER,
      projectId: PROJECT,
      kind: "style",
      tags: ["analog"],
      nameContains: "vintage",
      limit: 5
    });
    expect(fromInterfaces.map((e) => e.id)).toEqual([older.id]);

    const zero = await api.listEntities!({
      userId: USER,
      projectId: PROJECT,
      limit: 0
    });
    expect(zero).toEqual([]);

    const fromReads = await readListEntities(USER, {
      projectId: PROJECT,
      kind: "style",
      tags: ["analog"],
      limit: 5
    });
    expect(fromReads.map((e) => e.id)).toEqual([older.id]);

    expect(await readListEntities(USER, { projectId: PROJECT, limit: 0 })).toEqual([]);
  });

  it("upsertEntity finds an older source.key entity behind 1,001 newer images and prefers source.key over a newer keyless name match", async () => {
    const original = await Asset.create<Asset>({
      id: hexId("e1", 1),
      user_id: USER,
      project_id: PROJECT,
      name: "sku-a.png",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "prop",
          name: "Sneaker",
          descriptor: "original sku a",
          source: { key: "sku:a" }
        }
      }
    });

    await seedPlainImages(1001, Date.parse("2026-01-02T00:00:00.000Z"));

    // Newer keyless entity with the same kind+name sits on page 1; the keyed
    // match on page 2 must still win.
    const keylessOnPage1 = await Asset.create<Asset>({
      id: hexId("e2", 1),
      user_id: USER,
      project_id: PROJECT,
      name: "manual-sneaker.png",
      content_type: "image/png",
      created_at: "2026-02-01T00:00:00.000Z",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "prop",
          name: "Sneaker",
          descriptor: "hand-made sneaker"
        }
      }
    });

    const replacementImage = await Asset.create<Asset>({
      id: hexId("e3", 1),
      user_id: USER,
      project_id: PROJECT,
      name: "sku-a-v2.png",
      content_type: "image/png",
      created_at: "2026-02-02T00:00:00.000Z"
    });

    const api = entityModelInterfaces();
    const updated = await api.upsertEntity!({
      userId: USER,
      projectId: PROJECT,
      kind: "prop",
      name: "Sneaker",
      descriptor: "updated sku a",
      imageAssetId: replacementImage.id,
      source: { key: "sku:a" }
    });

    expect(updated.created).toBe(false);
    expect(updated.entity.id).toBe(original.id);
    expect(updated.entity.descriptor).toBe("updated sku a");
    expect((await api.getEntity!({ userId: USER, id: keylessOnPage1.id }))?.descriptor).toBe(
      "hand-made sneaker"
    );

    // A different source key with the same display name must not overwrite the
    // existing keyed entity; it may claim the keyless one, and once all
    // same-name rows carry different keys it creates a new entity.
    const thirdImage = await Asset.create<Asset>({
      id: hexId("e4", 1),
      user_id: USER,
      project_id: PROJECT,
      name: "sku-b.png",
      content_type: "image/png",
      created_at: "2026-02-03T00:00:00.000Z"
    });
    const claimedKeyless = await api.upsertEntity!({
      userId: USER,
      projectId: PROJECT,
      kind: "prop",
      name: "Sneaker",
      descriptor: "sku b",
      imageAssetId: thirdImage.id,
      source: { key: "sku:b" }
    });
    expect(claimedKeyless.created).toBe(false);
    expect(claimedKeyless.entity.id).toBe(keylessOnPage1.id);

    const fourthImage = await Asset.create<Asset>({
      id: hexId("e5", 1),
      user_id: USER,
      project_id: PROJECT,
      name: "sku-c.png",
      content_type: "image/png",
      created_at: "2026-02-04T00:00:00.000Z"
    });
    const createdDistinct = await api.upsertEntity!({
      userId: USER,
      projectId: PROJECT,
      kind: "prop",
      name: "Sneaker",
      descriptor: "sku c",
      imageAssetId: fourthImage.id,
      source: { key: "sku:c" }
    });
    expect(createdDistinct.created).toBe(true);
    expect(createdDistinct.entity.id).toBe(fourthImage.id);
  });
});
