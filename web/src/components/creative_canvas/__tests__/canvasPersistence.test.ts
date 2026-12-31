import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import {
  CANVAS_MIME_TYPE,
  canvasDocumentSchema,
  loadServerCanvas,
  parseCanvasDocument,
  saveServerCanvas
} from "../canvasPersistence";
import { emptyDocument } from "../CreativeCanvasStore";
import { resetImageUploadState } from "../imageUploadState";
import type { CanvasDocument, ImageItem } from "../types";
import { trpcClient } from "../../../trpc/client";
import { queryClient } from "../../../queryClient";
import { resolveMediaUri } from "../../../utils/resolveMediaUri";
import { asMock } from "../../../test-utils/doubles";

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    assets: {
      get: { query: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

jest.mock("../../../utils/resolveMediaUri", () => ({
  resolveMediaUri: jest.fn()
}));

const assetGetQuery = asMock(trpcClient.assets.get.query);
const assetUpdateMutate = asMock(trpcClient.assets.update.mutate);
const resolveMediaUriMock = asMock(resolveMediaUri);

const hex = (ch: string): string => ch.repeat(32);

describe("canvasPersistence", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    resetImageUploadState();
    resolveMediaUriMock.mockResolvedValue("https://assets.example/canvas.json");
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe("F1: optimistic concurrency (expected_updated_at)", () => {
    it("passes expected_updated_at from serverUpdatedAt to assets.update", async () => {
      const invalidateSpy = jest
        .spyOn(queryClient, "invalidateQueries")
        .mockResolvedValue(undefined);
      assetUpdateMutate.mockResolvedValue({
        id: hex("a"),
        updated_at: "2026-01-01T00:01:00.000Z"
      });

      const doc: CanvasDocument = {
        ...emptyDocument(hex("a"), "proj-1"),
        title: "Board A",
        revision: 2
      };

      const nextUpdatedAt = await saveServerCanvas(doc, "2026-01-01T00:00:00.000Z");

      expect(nextUpdatedAt).toBe("2026-01-01T00:01:00.000Z");
      expect(assetUpdateMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          id: hex("a"),
          name: "Board A.canvas.json",
          expected_updated_at: "2026-01-01T00:00:00.000Z"
        })
      );
      invalidateSpy.mockRestore();
    });

    it("rejects stale concurrent tab saves instead of silently overwriting", async () => {
      const invalidateSpy = jest
        .spyOn(queryClient, "invalidateQueries")
        .mockResolvedValue(undefined);
      let serverUpdatedAt = "rev-A";
      let serverBody = "";

      assetUpdateMutate.mockImplementation(
        async (input: {
          id: string;
          data?: string;
          expected_updated_at?: string;
        }) => {
          if (
            input.expected_updated_at !== undefined &&
            input.expected_updated_at !== serverUpdatedAt
          ) {
            const err = Object.assign(
              new Error(
                "Asset was modified since last read (optimistic concurrency conflict)"
              ),
              { data: { code: "CONFLICT", apiCode: "ALREADY_EXISTS" } }
            );
            throw err;
          }
          serverUpdatedAt = serverUpdatedAt === "rev-A" ? "rev-B" : "rev-C";
          serverBody = input.data ?? "";
          return { id: input.id, updated_at: serverUpdatedAt };
        }
      );

      const tab1Doc: CanvasDocument = {
        ...emptyDocument(hex("a"), "proj-1"),
        title: "Tab 1 Edit",
        revision: 1
      };
      const tab2Doc: CanvasDocument = {
        ...emptyDocument(hex("a"), "proj-1"),
        title: "Tab 2 Edit",
        revision: 1
      };

      // Tab 1 saves based on rev-A -> succeeds, server advances to rev-B.
      const revAfterTab1 = await saveServerCanvas(tab1Doc, "rev-A");
      expect(revAfterTab1).toBe("rev-B");

      // Tab 2 tries to save based on stale rev-A -> must reject with conflict and keep Tab 1's save.
      await expect(saveServerCanvas(tab2Doc, "rev-A")).rejects.toThrow(
        /modified since last read|conflict/i
      );
      expect(JSON.parse(serverBody).title).toBe("Tab 1 Edit");
      invalidateSpy.mockRestore();
    });
  });

  describe("F13: Zod schema validation and asset-derived identity on load", () => {
    const mockAssetResponse = (
      jsonPayload: unknown,
      assetOverrides: Partial<{
        id: string;
        name: string;
        content_type: string;
        project_id: string | null;
        updated_at: string;
      }> = {}
    ): void => {
      assetGetQuery.mockResolvedValue({
        id: hex("c"),
        name: "Server Canvas.canvas.json",
        content_type: CANVAS_MIME_TYPE,
        project_id: "proj-from-asset",
        get_url: "https://assets.example/canvas.json",
        updated_at: "2026-01-02T00:00:00.000Z",
        created_at: "2026-01-01T00:00:00.000Z",
        ...assetOverrides
      });
      global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => jsonPayload
      } as Response);
    };

    it("rejects invalid items, relationships, tags, or viewport values", async () => {
      mockAssetResponse({
        id: hex("c"),
        title: "Corrupt",
        items: "not-an-array",
        relationships: [],
        requests: [],
        tags: {},
        nextTag: 1,
        viewport: { x: 0, y: 0, zoom: 1 }
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);

      mockAssetResponse({
        items: [],
        relationships: null,
        tags: {}
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);

      mockAssetResponse({
        items: [],
        relationships: [],
        tags: ["not-a-record"]
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);

      mockAssetResponse({
        items: [],
        relationships: [],
        viewport: { x: 0, y: 0, zoom: 0 }
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);
    });

    it("rejects unknown or malformed discriminated CanvasItem entries", async () => {
      mockAssetResponse({
        items: [
          {
            id: "bad-1",
            type: "script-injection",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            createdBy: "user"
          }
        ]
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);

      // Image item missing required mediaKey.
      mockAssetResponse({
        items: [
          {
            id: "img-bad",
            type: "image",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            createdBy: "user"
          }
        ]
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);

      // Ink item with malformed points.
      mockAssetResponse({
        items: [
          {
            id: "ink-bad",
            type: "ink",
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            points: ["not-a-tuple"],
            createdBy: "user"
          }
        ]
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);
    });

    it("derives id and projectId strictly from the loaded asset instead of JSON payload", async () => {
      const canonicalAssetId = hex("c");
      const shortPrefixId = canonicalAssetId.slice(0, 12);

      mockAssetResponse(
        {
          id: hex("f"),
          projectId: "attacker-project-id",
          title: "Board Title",
          revision: 3,
          items: [
            {
              id: "t1",
              type: "text",
              x: 10,
              y: 20,
              width: 200,
              height: 40,
              content: "Hello",
              createdBy: "user"
            }
          ],
          relationships: [],
          requests: [],
          tags: { t1: 4 },
          nextTag: 2,
          viewport: { x: 10, y: 20, zoom: 1.5 }
        },
        {
          id: canonicalAssetId,
          project_id: "proj-owner"
        }
      );

      const loaded = await loadServerCanvas(shortPrefixId, "fallback-proj");

      expect(loaded.doc.id).toBe(canonicalAssetId);
      expect(loaded.doc.projectId).toBe("proj-owner");
      expect(loaded.doc.nextTag).toBeGreaterThanOrEqual(5);
      expect(loaded.serverUpdatedAt).toBe("2026-01-02T00:00:00.000Z");
    });

    it("prefers renamed asset.name over a stale JSON title on load, falling back to parsed.title only when asset.name is empty", async () => {
      mockAssetResponse(
        { title: "Old Stale Title", items: [] },
        { name: "Renamed Closed Canvas.canvas.json" }
      );
      expect((await loadServerCanvas(hex("c"))).doc.title).toBe(
        "Renamed Closed Canvas"
      );

      mockAssetResponse(
        { title: "Old Stale Title", items: [] },
        { name: "Renamed Via Json.json" }
      );
      expect((await loadServerCanvas(hex("c"))).doc.title).toBe(
        "Renamed Via Json"
      );

      mockAssetResponse(
        { title: "Old Stale Title", items: [] },
        { name: "Plain Renamed Title" }
      );
      expect((await loadServerCanvas(hex("c"))).doc.title).toBe(
        "Plain Renamed Title"
      );

      mockAssetResponse(
        { title: "Fallback JSON Title", items: [] },
        { name: "   " }
      );
      expect((await loadServerCanvas(hex("c"))).doc.title).toBe(
        "Fallback JSON Title"
      );

      mockAssetResponse(
        { title: "Fallback From Bare Extension", items: [] },
        { name: ".canvas.json" }
      );
      expect((await loadServerCanvas(hex("c"))).doc.title).toBe(
        "Fallback From Bare Extension"
      );

      mockAssetResponse({ items: [] }, { name: "" });
      expect((await loadServerCanvas(hex("c"))).doc.title).toBe(
        "Untitled canvas"
      );
    });

    it("accepts all valid discriminated CanvasItem types and rejects unknown extra keys", async () => {
      mockAssetResponse({
        title: "Full Canvas",
        revision: 4,
        items: [
          {
            id: "i1",
            type: "image",
            x: 0,
            y: 0,
            width: 100,
            height: 80,
            mediaKey: "k1",
            uploadStatus: "failed",
            uploadError: "Offline",
            createdBy: "user"
          },
          {
            id: "i2",
            type: "svg",
            x: 10,
            y: 10,
            width: 100,
            height: 80,
            svg: "<svg/>",
            createdBy: "agent"
          },
          {
            id: "i3",
            type: "text",
            x: 20,
            y: 20,
            width: 100,
            height: 30,
            content: "Heading",
            createdBy: "user"
          },
          {
            id: "i4",
            type: "note",
            x: 30,
            y: 30,
            width: 100,
            height: 60,
            content: "Pinned",
            parentId: "i1",
            pin: { x: 0.5, y: 0.5 },
            createdBy: "user"
          },
          {
            id: "i5",
            type: "frame",
            x: 0,
            y: 0,
            width: 300,
            height: 200,
            title: "Group",
            createdBy: "user"
          },
          {
            id: "i6",
            type: "ink",
            x: 0,
            y: 0,
            width: 50,
            height: 50,
            points: [
              [0, 0],
              [10, 20]
            ],
            color: "blue",
            createdBy: "agent"
          },
          {
            id: "i7",
            type: "slot",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            requestId: "req-1",
            index: 0,
            createdBy: "user"
          },
          {
            id: "i8",
            type: "linked",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            kind: "asset",
            refId: hex("1"),
            createdBy: "user"
          },
          {
            id: "i9",
            type: "storyboard-strip",
            x: 0,
            y: 0,
            width: 400,
            height: 200,
            storyboardId: hex("2"),
            createdBy: "user"
          },
          {
            id: "i10",
            type: "storyboard-shot",
            x: 10,
            y: 40,
            width: 120,
            height: 90,
            storyboardId: hex("2"),
            shotId: "shot-1",
            stripId: "i9",
            createdBy: "user"
          },
          {
            id: "i11",
            type: "take",
            x: 10,
            y: 10,
            width: 180,
            height: 120,
            storyboardId: hex("2"),
            shotId: "shot-1",
            assetId: hex("3"),
            createdBy: "user"
          }
        ],
        relationships: [
          {
            id: "r1",
            source: "i4",
            target: "i1",
            type: "annotation",
            label: "note"
          }
        ],
        requests: [
          {
            id: "req-1",
            prompt: "Test",
            inputs: [{ itemId: "i1", role: "subject" }],
            count: 1,
            frameId: "i5",
            slotIds: ["i7"],
            createdAt: 1700000000000,
            kind: "image"
          }
        ],
        tags: { i1: 1 },
        nextTag: 2,
        viewport: { x: 0, y: 0, zoom: 1 }
      });

      const loaded = await loadServerCanvas(hex("c"));
      expect(loaded.doc.items).toHaveLength(11);
      expect(loaded.doc.relationships).toHaveLength(1);
      expect(loaded.doc.requests).toHaveLength(1);

      mockAssetResponse({
        items: [],
        unexpectedField: true
      });
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(/invalid canvas/i);
    });

    it("rejects duplicate item IDs on parse and load", async () => {
      const duplicatePayload = {
        items: [
          {
            id: "dup-1",
            type: "text",
            x: 0,
            y: 0,
            width: 100,
            height: 40,
            content: "First",
            createdBy: "user"
          },
          {
            id: "dup-1",
            type: "text",
            x: 120,
            y: 0,
            width: 100,
            height: 40,
            content: "Second",
            createdBy: "user"
          }
        ]
      };

      expect(() => parseCanvasDocument(duplicatePayload)).toThrow(
        /duplicate item id/i
      );
      mockAssetResponse(duplicatePayload);
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(
        /duplicate item id/i
      );
    });

    it("rejects self-parent and multi-node cyclic parentId chains", async () => {
      const selfCycle = {
        items: [
          {
            id: "a",
            type: "frame",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            parentId: "a",
            title: "Self",
            createdBy: "user"
          }
        ]
      };
      expect(() => parseCanvasDocument(selfCycle)).toThrow(/cyclic parentId/i);

      const twoCycle = {
        items: [
          {
            id: "a",
            type: "frame",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            parentId: "b",
            title: "A",
            createdBy: "user"
          },
          {
            id: "b",
            type: "frame",
            x: 10,
            y: 10,
            width: 100,
            height: 100,
            parentId: "a",
            title: "B",
            createdBy: "user"
          }
        ]
      };
      expect(() => parseCanvasDocument(twoCycle)).toThrow(/cyclic parentId/i);
      mockAssetResponse(twoCycle);
      await expect(loadServerCanvas(hex("c"))).rejects.toThrow(
        /cyclic parentId/i
      );

      const threeCycleWithTail = {
        items: [
          {
            id: "d",
            type: "note",
            x: 5,
            y: 5,
            width: 80,
            height: 40,
            parentId: "a",
            content: "Tail into cycle",
            createdBy: "user"
          },
          {
            id: "a",
            type: "frame",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            parentId: "b",
            title: "A",
            createdBy: "user"
          },
          {
            id: "b",
            type: "frame",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            parentId: "c",
            title: "B",
            createdBy: "user"
          },
          {
            id: "c",
            type: "frame",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            parentId: "a",
            title: "C",
            createdBy: "user"
          }
        ]
      };
      expect(() => parseCanvasDocument(threeCycleWithTail)).toThrow(
        /cyclic parentId/i
      );
    });

    it("transitions persisted pending image uploads without active uploads to retryable failed on load (F29)", async () => {
      mockAssetResponse({
        items: [
          {
            id: "img-pending",
            type: "image",
            x: 10,
            y: 20,
            width: 200,
            height: 150,
            mediaKey: "k-reloaded",
            uploadStatus: "pending",
            createdBy: "user"
          }
        ]
      });

      const loaded = await loadServerCanvas(hex("c"));
      const img = loaded.doc.items[0] as ImageItem;
      expect(img.uploadStatus).toBe("failed");
      expect(img.uploadError).toMatch(/interrupted|retry/i);
    });

    it("round-trips recoverableCompletions and drops entries already placed on the canvas (F17)", async () => {
      mockAssetResponse({
        items: [
          {
            id: "slot-on-board",
            type: "image",
            x: 0,
            y: 0,
            width: 200,
            height: 120,
            mediaKey: "",
            assetId: hex("1"),
            createdBy: "user"
          }
        ],
        recoverableCompletions: [
          {
            slotId: "slot-on-board",
            assetId: hex("1"),
            mediaKey: "",
            kind: "image",
            prompt: "Already present",
            width: 200,
            height: 120,
            completedAt: 1700000000000
          },
          {
            slotId: "slot-orphaned",
            requestId: "req-9",
            assetId: hex("2"),
            mediaKey: "",
            kind: "image",
            prompt: "Neon storefront",
            width: 260,
            height: 146,
            completedAt: 1700000001000
          }
        ]
      });

      const loaded = await loadServerCanvas(hex("c"));
      expect(loaded.doc.recoverableCompletions).toEqual([
        {
          slotId: "slot-orphaned",
          requestId: "req-9",
          assetId: hex("2"),
          mediaKey: "",
          kind: "image",
          prompt: "Neon storefront",
          width: 260,
          height: 146,
          completedAt: 1700000001000
        }
      ]);
    });

    it("rejects large cyclic parentId chains in linear time with one issue per cycle (F32)", () => {
      const cycleSize = 4000;
      const items = Array.from({ length: cycleSize }, (_, index) => ({
        id: `n-${index}`,
        type: "frame" as const,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        title: `Frame ${index}`,
        parentId: `n-${(index + 1) % cycleSize}`,
        createdBy: "user" as const
      }));

      const parsed = canvasDocumentSchema.safeParse({ items });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        const cycleIssues = parsed.error.issues.filter((issue) =>
          /cyclic parentId/i.test(issue.message)
        );
        expect(cycleIssues).toHaveLength(1);
      }

      // Two disjoint cycles report one issue per cycle, including tails pointing into them.
      const twoCycles = canvasDocumentSchema.safeParse({
        items: [
          { id: "tail", type: "text", x: 0, y: 0, width: 50, height: 20, content: "t", parentId: "a1", createdBy: "user" },
          { id: "a1", type: "frame", x: 0, y: 0, width: 100, height: 100, title: "A1", parentId: "a2", createdBy: "user" },
          { id: "a2", type: "frame", x: 0, y: 0, width: 100, height: 100, title: "A2", parentId: "a1", createdBy: "user" },
          { id: "b1", type: "frame", x: 0, y: 0, width: 100, height: 100, title: "B1", parentId: "b2", createdBy: "user" },
          { id: "b2", type: "frame", x: 0, y: 0, width: 100, height: 100, title: "B2", parentId: "b1", createdBy: "user" }
        ]
      });
      expect(twoCycles.success).toBe(false);
      if (!twoCycles.success) {
        const cycleIssues = twoCycles.error.issues.filter((issue) =>
          /cyclic parentId/i.test(issue.message)
        );
        expect(cycleIssues).toHaveLength(2);
      }
    });

    it("ASTRA2-2: round-trips optional locked: true and locked: false item fields across save and reload", async () => {
      const invalidateSpy = jest
        .spyOn(queryClient, "invalidateQueries")
        .mockResolvedValue(undefined);
      let savedBody = "";
      assetUpdateMutate.mockImplementation(
        async (input: { id: string; data?: string }) => {
          savedBody = input.data ?? "";
          return { id: input.id, updated_at: "2026-01-03T00:00:00.000Z" };
        }
      );

      const doc: CanvasDocument = {
        ...emptyDocument(hex("c"), "proj-from-asset"),
        title: "Locked Items",
        items: [
          {
            id: "note-locked",
            type: "note",
            x: 10,
            y: 20,
            width: 180,
            height: 80,
            content: "Stay put",
            locked: true,
            createdBy: "user"
          },
          {
            id: "note-unlocked",
            type: "note",
            x: 220,
            y: 20,
            width: 180,
            height: 80,
            content: "Move freely",
            locked: false,
            createdBy: "user"
          },
          {
            id: "note-default",
            type: "note",
            x: 420,
            y: 20,
            width: 180,
            height: 80,
            content: "Unspecified lock",
            createdBy: "user"
          }
        ]
      };

      await saveServerCanvas(doc, "2026-01-02T00:00:00.000Z");
      const serialized = JSON.parse(savedBody) as unknown;

      mockAssetResponse(serialized);
      const reloaded = await loadServerCanvas(hex("c"));
      expect(reloaded.doc.items).toEqual([
        expect.objectContaining({ id: "note-locked", locked: true }),
        expect.objectContaining({ id: "note-unlocked", locked: false }),
        expect.objectContaining({ id: "note-default" })
      ]);
      expect(reloaded.doc.items[2].locked).toBeUndefined();

      // parseCanvasDocument also accepts both locked boolean values directly.
      const parsed = parseCanvasDocument(serialized);
      expect(parsed.items.map((item) => item.locked)).toEqual([true, false, undefined]);
      invalidateSpy.mockRestore();
    });
  });
});
