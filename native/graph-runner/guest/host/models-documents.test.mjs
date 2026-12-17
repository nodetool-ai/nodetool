// Regression tests for models-documents.mjs entity listing and upsert target
// discovery beyond 1,000 image assets (F9, F10).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTITY_METADATA_KEY } from "@nodetool-ai/protocol";
import { documentModelInterfaces } from "./models-documents.mjs";

function hexId(prefix, index) {
  return `${prefix}${index.toString(16).padStart(32 - prefix.length, "0")}`;
}

function makeFakeRepository(initialAssets) {
  const assets = new Map(initialAssets.map((row) => [row.id, { ...row }]));
  return {
    get(kind, id) {
      if (kind !== "assets") return null;
      const row = assets.get(id);
      return row ? { ...row } : null;
    },
    put(kind, row) {
      if (kind !== "assets") throw new Error(`unexpected kind ${kind}`);
      const saved = { ...row };
      assets.set(saved.id, saved);
      return { ...saved };
    },
    query(kind, { equals = {}, prefix = {}, orderBy, descending = false, limit } = {}) {
      if (kind !== "assets") return [];
      let rows = [...assets.values()].filter((row) => {
        for (const [key, value] of Object.entries(equals)) {
          if (row[key] !== value) return false;
        }
        for (const [key, value] of Object.entries(prefix)) {
          if (!String(row[key] ?? "").startsWith(value)) return false;
        }
        return true;
      });
      if (orderBy) {
        rows.sort((a, b) => {
          const cmp = String(a[orderBy] ?? "").localeCompare(String(b[orderBy] ?? ""));
          return descending ? -cmp : cmp;
        });
      }
      if (limit !== undefined) {
        rows = rows.slice(0, limit);
      }
      return rows.map((row) => ({ ...row }));
    }
  };
}

test("listEntities finds entities behind 1,001 newer ordinary images (F10)", async () => {
  const rows = [
    {
      id: hexId("e0", 1),
      project_id: "proj-1",
      name: "older-entity.png",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "style",
          name: "Vintage Film",
          descriptor: "warm 35mm grain",
          tags: ["analog"]
        }
      }
    }
  ];
  const baseMs = Date.parse("2026-01-02T00:00:00.000Z");
  for (let i = 0; i < 1001; i += 1) {
    rows.push({
      id: hexId("a0", i),
      project_id: "proj-1",
      name: `plain-${i}.png`,
      content_type: "image/png",
      created_at: new Date(baseMs + i * 1000).toISOString(),
      metadata: null
    });
  }

  const api = documentModelInterfaces(makeFakeRepository(rows));
  const listed = await api.listEntities({
    projectId: "proj-1",
    kind: "style",
    tags: ["analog"],
    limit: 5
  });
  assert.deepEqual(
    listed.map((e) => e.id),
    [hexId("e0", 1)]
  );
  assert.deepEqual(await api.listEntities({ projectId: "proj-1", limit: 0 }), []);
});

test("upsertEntity finds older source.key behind 1,001 newer images and prefers it over a newer keyless name match (F9)", async () => {
  const originalId = hexId("e1", 1);
  const keylessId = hexId("e2", 1);
  const replacementId = hexId("e3", 1);

  const rows = [
    {
      id: originalId,
      project_id: "proj-1",
      name: "sku-a.png",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "prop",
          name: "Sneaker",
          descriptor: "old sku a",
          source: { key: "sku:a" }
        }
      }
    },
    {
      id: keylessId,
      project_id: "proj-1",
      name: "manual.png",
      content_type: "image/png",
      created_at: "2026-02-01T00:00:00.000Z",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "prop",
          name: "Sneaker",
          descriptor: "manual entry"
        }
      }
    },
    {
      id: replacementId,
      project_id: "proj-1",
      name: "sku-a-v2.png",
      content_type: "image/png",
      created_at: "2026-02-02T00:00:00.000Z",
      metadata: null
    }
  ];
  const baseMs = Date.parse("2026-01-02T00:00:00.000Z");
  for (let i = 0; i < 1001; i += 1) {
    rows.push({
      id: hexId("a1", i),
      project_id: "proj-1",
      name: `plain-${i}.png`,
      content_type: "image/png",
      created_at: new Date(baseMs + i * 1000).toISOString(),
      metadata: null
    });
  }

  const api = documentModelInterfaces(makeFakeRepository(rows));
  const result = await api.upsertEntity({
    projectId: "proj-1",
    kind: "prop",
    name: "Sneaker",
    descriptor: "updated sku a",
    imageAssetId: replacementId,
    source: { key: "sku:a" }
  });

  assert.equal(result.created, false);
  assert.equal(result.entity.id, originalId);
  assert.equal(result.entity.descriptor, "updated sku a");
  assert.equal((await api.getEntity({ id: keylessId })).descriptor, "manual entry");
});
