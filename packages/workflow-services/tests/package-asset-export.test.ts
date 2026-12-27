import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  materializeWorkflowConstantAssets,
  type WorkflowGraphLike
} from "../src/package-asset-export.js";

describe("materializeWorkflowConstantAssets filename collision handling", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "nodetool-workflow-services-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("disambiguates distinct sources that derive the same flat filename instead of overwriting", async () => {
    const graph: WorkflowGraphLike = {
      nodes: [
        {
          id: "1",
          type: "x",
          data: { v: { uri: "/api/storage/dir1/photo.png", type: "image" } }
        },
        {
          id: "2",
          type: "x",
          data: { v: { uri: "/api/storage/dir2/photo.png", type: "image" } }
        },
        {
          id: "3",
          type: "x",
          data: { v: { uri: "/api/storage/dir3/Photo.png", type: "image" } }
        },
        {
          id: "4",
          type: "x",
          data: { v: { uri: "/api/storage/dir4/photo-2.png", type: "image" } }
        },
        {
          id: "5",
          type: "x",
          data: { v: { uri: "/api/storage/dir1/photo.png", type: "image" } }
        }
      ],
      edges: []
    };

    const payloadBySource: Record<string, Uint8Array> = {
      "/api/storage/dir1/photo.png": new Uint8Array([1, 1]),
      "/api/storage/dir2/photo.png": new Uint8Array([2, 2]),
      "/api/storage/dir3/Photo.png": new Uint8Array([3, 3]),
      "/api/storage/dir4/photo-2.png": new Uint8Array([4, 4])
    };

    const fetchAssetBytes = vi.fn(
      async (ref: string) => payloadBySource[ref] ?? null
    );

    const result = await materializeWorkflowConstantAssets(graph, {
      packageName: "nodetool-base",
      assetsRoot: root,
      fetchAssetBytes
    });

    // Identical source (node 1 and node 5) is still deduped to one fetch
    expect(fetchAssetBytes).toHaveBeenCalledTimes(4);
    expect(result.exported.map((e) => e.fileName)).toEqual([
      "photo.png",
      "photo-2.png",
      "Photo-3.png",
      "photo-2-2.png"
    ]);

    const nodeUris = result.graph.nodes.map(
      (n) =>
        ((n.data as Record<string, unknown>).v as Record<string, unknown>).uri
    );
    expect(nodeUris).toEqual([
      "package://nodetool-base/photo.png",
      "package://nodetool-base/photo-2.png",
      "package://nodetool-base/Photo-3.png",
      "package://nodetool-base/photo-2-2.png",
      "package://nodetool-base/photo.png"
    ]);

    // Verify all four files exist on disk with their original distinct bytes
    for (const exported of result.exported) {
      const diskBytes = await readFile(
        join(root, "nodetool-base", exported.fileName)
      );
      expect(Array.from(diskBytes)).toEqual(
        Array.from(payloadBySource[exported.source])
      );
    }
  });
});
