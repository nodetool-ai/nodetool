/**
 * Regression tests for daemon-store entity pagination, entity upsert target
 * discovery across pages, and cursor-based asset search (F9, F10, F20).
 */

import { describe, expect, it } from "vitest";
import { ENTITY_METADATA_KEY } from "@nodetool-ai/protocol";
import { rowMethods } from "../src/models.js";
import type { DaemonCall, Row } from "../src/wire.js";

function hexId(prefix: string, index: number): string {
  return `${prefix}${index.toString(16).padStart(32 - prefix.length, "0")}`;
}

function createPaginatedDaemon(initialAssets: Row[], pageCap = 2) {
  const assets = new Map<string, Row>(initialAssets.map((row) => [String(row.id), { ...row }]));
  const listCalls: Array<Record<string, unknown>> = [];

  const call: DaemonCall = async (method, params = {}, body) => {
    if (method === "rows.get" && params.kind === "asset") {
      const found = assets.get(String(params.id)) ?? null;
      return { result: {}, payload: found ? { ...found } : null };
    }
    if (method === "rows.get" && params.kind === "project") {
      return {
        result: {},
        payload: { id: String(params.id), name: "Test Project", deleted_at: null }
      };
    }
    if (method === "rows.list" && params.kind === "asset") {
      const query = (params.query ?? {}) as Record<string, unknown>;
      listCalls.push({ ...query });
      const projectId =
        typeof query.project_id === "string"
          ? query.project_id
          : Array.isArray(query.where)
            ? undefined
            : undefined;
      const contentType = typeof query.content_type === "string" ? query.content_type : undefined;
      const filtered = [...assets.values()]
        .filter((row) => {
          if (projectId && row.project_id !== projectId) return false;
          if (contentType && !String(row.content_type ?? "").startsWith(contentType)) {
            return false;
          }
          return true;
        })
        .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
      const offset = typeof query.cursor === "string" ? Number.parseInt(query.cursor, 10) || 0 : 0;
      const requested = typeof query.page_size === "number" ? query.page_size : pageCap;
      const limit = Math.min(requested, pageCap);
      const slice = filtered.slice(offset, offset + limit);
      const next = offset + slice.length < filtered.length ? String(offset + slice.length) : null;
      return {
        result: { nextCursor: next ?? "", hasMore: next !== null },
        payload: { assets: slice, next }
      };
    }
    if (method === "rows.write") {
      const ops = (body as { ops?: Array<{ patch?: string; id?: string; set?: Row }> })?.ops ?? [];
      const results: Row[] = [];
      for (const op of ops) {
        if (op.patch === "asset" && op.id && op.set) {
          const current = assets.get(op.id);
          if (!current) throw new Error(`Missing asset ${op.id}`);
          const updated = { ...current, ...op.set };
          assets.set(op.id, updated);
          results.push(updated);
        }
      }
      return { result: {}, payload: { results } };
    }
    throw new Error(`Unexpected daemon call: ${method} ${JSON.stringify(params)}`);
  };

  let seq = 0;
  const methods = rowMethods(call, () => hexId("99", ++seq), {
    ownerId: "user-1",
    supports: (cap) => cap === "store.generic.v1"
  });

  return { methods, assets, listCalls };
}

describe("daemon-store entity pagination and search cursor regressions (F9, F10, F20)", () => {
  it("listEntities follows pages past non-entity images before applying limit (F10)", async () => {
    const rows: Row[] = [
      {
        id: hexId("a0", 1),
        user_id: "user-1",
        project_id: "proj-1",
        name: "plain-1.png",
        content_type: "image/png",
        created_at: "2026-01-05T00:00:00.000Z"
      },
      {
        id: hexId("a0", 2),
        user_id: "user-1",
        project_id: "proj-1",
        name: "plain-2.png",
        content_type: "image/png",
        created_at: "2026-01-04T00:00:00.000Z"
      },
      {
        id: hexId("e0", 1),
        user_id: "user-1",
        project_id: "proj-1",
        name: "hero.png",
        content_type: "image/png",
        created_at: "2026-01-03T00:00:00.000Z",
        metadata: {
          [ENTITY_METADATA_KEY]: {
            kind: "character",
            name: "Mara",
            descriptor: "tall woman with red hair",
            tags: ["lead"]
          }
        }
      },
      {
        id: hexId("e0", 2),
        user_id: "user-1",
        project_id: "proj-1",
        name: "villain.png",
        content_type: "image/png",
        created_at: "2026-01-02T00:00:00.000Z",
        metadata: {
          [ENTITY_METADATA_KEY]: {
            kind: "character",
            name: "Vex",
            descriptor: "armored rival",
            tags: ["antagonist"]
          }
        }
      }
    ];

    const { methods, listCalls } = createPaginatedDaemon(rows, 2);
    const listed = await methods.listEntities!({
      userId: "user-1",
      projectId: "proj-1",
      kind: "character",
      tags: ["lead"],
      limit: 1
    });
    expect(listed.map((entity) => entity.id)).toEqual([hexId("e0", 1)]);
    expect(listCalls.length).toBeGreaterThanOrEqual(2);

    expect(
      await methods.listEntities!({
        userId: "user-1",
        projectId: "proj-1",
        limit: 0
      })
    ).toEqual([]);
  });

  it("upsertEntity scans all pages for source.key before falling back to a newer keyless name match (F9)", async () => {
    const keyedOldId = hexId("e1", 1);
    const keylessNewId = hexId("e2", 1);
    const replacementId = hexId("e3", 1);

    const rows: Row[] = [
      {
        id: replacementId,
        user_id: "user-1",
        project_id: "proj-1",
        name: "sku-a-v2.png",
        content_type: "image/png",
        created_at: "2026-01-06T00:00:00.000Z"
      },
      {
        id: keylessNewId,
        user_id: "user-1",
        project_id: "proj-1",
        name: "manual.png",
        content_type: "image/png",
        created_at: "2026-01-05T00:00:00.000Z",
        metadata: {
          [ENTITY_METADATA_KEY]: {
            kind: "prop",
            name: "Sneaker",
            descriptor: "manual entry"
          }
        }
      },
      {
        id: hexId("a1", 1),
        user_id: "user-1",
        project_id: "proj-1",
        name: "plain-1.png",
        content_type: "image/png",
        created_at: "2026-01-04T00:00:00.000Z"
      },
      {
        id: keyedOldId,
        user_id: "user-1",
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
      }
    ];

    const { methods } = createPaginatedDaemon(rows, 2);
    const result = await methods.upsertEntity!({
      userId: "user-1",
      projectId: "proj-1",
      kind: "prop",
      name: "Sneaker",
      descriptor: "new sku a",
      imageAssetId: replacementId,
      source: { key: "sku:a" }
    });

    expect(result.created).toBe(false);
    expect(result.entity.id).toBe(keyedOldId);
    expect(result.entity.descriptor).toBe("new sku a");
  });

  it("searchAssets returns and accepts pagination cursors (F20)", async () => {
    const rows: Row[] = [1, 2, 3, 4, 5].map((i) => ({
      id: hexId("b0", i),
      user_id: "user-1",
      project_id: "proj-1",
      name: `shot-${i}.png`,
      content_type: "image/png",
      created_at: `2026-01-0${i}T00:00:00.000Z`
    }));

    const { methods } = createPaginatedDaemon(rows, 10);
    const page1 = await methods.searchAssets!({
      userId: "user-1",
      projectId: "proj-1",
      query: "shot",
      limit: 2
    });
    expect(page1.assets).toHaveLength(2);
    expect(page1.total).toBe(5);
    expect(page1.nextCursor).toBe("2");

    const page2 = await methods.searchAssets!({
      userId: "user-1",
      projectId: "proj-1",
      query: "shot",
      limit: 2,
      cursor: page1.nextCursor
    });
    expect(page2.assets).toHaveLength(2);
    expect(page2.nextCursor).toBe("4");

    const page3 = await methods.searchAssets!({
      userId: "user-1",
      projectId: "proj-1",
      query: "shot",
      limit: 2,
      cursor: page2.nextCursor
    });
    expect(page3.assets).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();
    const seen = new Set([
      ...page1.assets.map((a) => a.id),
      ...page2.assets.map((a) => a.id),
      ...page3.assets.map((a) => a.id)
    ]);
    expect(seen.size).toBe(5);
  });
});
