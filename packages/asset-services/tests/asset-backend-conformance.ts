/**
 * Shared `AssetBackend` conformance suite (Spec D7 Phase 1 / Testing Decisions).
 *
 * Reusable across:
 * 1. `WorkspaceAssetBackend` on `createLocalWorkspace` (local dir + SQLite)
 * 2. `WorkspaceAssetBackend` on `createWorkspace` over `InMemoryStorageAdapter`
 *    + `ProjectAssetStorageAdapter` (virtual/cloud `Workspace`)
 * 3. `DaemonAssetBackend` connected to `nodetool-daemon` loopback (Phase 3)
 */
import { writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Asset } from "@nodetool-ai/models";
import {
  ENTITY_METADATA_KEY,
  projectDirectoryId
} from "@nodetool-ai/protocol";
import {
  AssetConflictError,
  AssetForbiddenError,
  AssetInUseError,
  AssetNotFoundError,
  AssetValidationError,
  type AssetBackend
} from "../src/backend/index.js";

/** A valid 1x1 PNG image. */
export const CONFORMANCE_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
);

/** Distinct bytes representing a JPEG payload for extension-change tests. */
export const CONFORMANCE_JPG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9
]);

export type SavedDocumentReferenceKind =
  | "storyboard"
  | "timeline"
  | "sketch_thumbnail"
  | "workflow"
  | "script";

export interface AssetBackendConformanceHarness {
  readonly backend: AssetBackend;
  readonly userId: string;
  readonly otherUserId: string;
  readonly projectId: string;
  readonly secondProjectId: string;
  /** True when the project folder lives on local disk (local Workspace or local daemon). */
  readonly isLocal: boolean;
  /** List all project-relative file paths currently present in `projectId` (excluding `.nodetool/`). */
  listProjectFiles(projectId?: string): Promise<string[]>;
  /** Write raw bytes directly into a project folder (for rescan / relink fixtures). */
  writeProjectFile(
    projectId: string,
    path: string,
    bytes: Uint8Array
  ): Promise<void>;
  /** Delete a file directly from a project folder (for rescan missing-file fixtures). */
  deleteProjectFile(projectId: string, path: string): Promise<void>;
  /** Seed a saved document row referencing `assetId` for Q1 reference-check tests. */
  seedSavedDocumentReference(args: {
    kind: SavedDocumentReferenceKind;
    id: string;
    name: string;
    userId?: string;
    projectId?: string;
    assetId: string;
  }): Promise<void>;
  /** Remove a seeded saved document row so deletion can proceed afterwards. */
  removeSavedDocumentReference(args: {
    kind: SavedDocumentReferenceKind;
    id: string;
  }): Promise<void>;
  /** Seed a shipped read-only system style preset entity row. */
  seedSystemEntity(args: {
    id: string;
    name: string;
    userId?: string;
    projectId?: string;
  }): Promise<Asset>;
  /** Create a temporary file on local disk outside any project folder (when `isLocal` is true). */
  createExternalTempFile?(fileName: string, bytes: Uint8Array): Promise<string>;
  /** Clean up temporary directories, DB connections, and process hooks. */
  cleanup(): Promise<void>;
}

export type AssetBackendConformanceFactory =
  () => Promise<AssetBackendConformanceHarness>;

async function* chunksOf(
  bytes: Uint8Array,
  chunkSize = 16
): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    yield bytes.subarray(offset, offset + chunkSize);
  }
}

export function describeAssetBackendConformance(
  name: string,
  factory: AssetBackendConformanceFactory
): void {
  describe(`AssetBackend conformance: ${name}`, () => {
    let harness: AssetBackendConformanceHarness;

    beforeEach(async () => {
      harness = await factory();
    });

    afterEach(async () => {
      await harness.cleanup();
    });

    // ── 1. Directory & provenance parity ──────────────────────────────────

    describe("directory and provenance parity", () => {
      it("saves into Generated/ by default and round-trips all provenance fields", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "fox in snow",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG },
          provenance: {
            workflow_id: "wf-1",
            node_id: "node-2",
            job_id: "job-3",
            timeline_id: "tl-4",
            sketch_document_id: "sk-5"
          },
          metadata: { prompt: "arctic fox" },
          duration: 12.5
        });

        expect(asset.workspace_path).toBe("Generated/fox-in-snow.png");
        expect(asset.workflow_id).toBe("wf-1");
        expect(asset.node_id).toBe("node-2");
        expect(asset.job_id).toBe("job-3");
        expect(asset.timeline_id).toBe("tl-4");
        expect(asset.sketch_document_id).toBe("sk-5");
        expect(asset.duration).toBe(12.5);
        expect(asset.size).toBe(CONFORMANCE_PNG.byteLength);
        expect(asset.metadata).toMatchObject({
          prompt: "arctic fox",
          workspace_size: CONFORMANCE_PNG.byteLength
        });

        expect(await harness.listProjectFiles()).toEqual([
          "Generated/fox-in-snow.png"
        ]);

        const fetched = await harness.backend.get({
          userId: harness.userId,
          id: asset.id
        });
        expect(fetched?.id).toBe(asset.id);
        expect(fetched?.timeline_id).toBe("tl-4");
        expect(fetched?.sketch_document_id).toBe("sk-5");

        // 12-character short id lookup
        const byShortId = await harness.backend.get({
          userId: harness.userId,
          id: asset.id.slice(0, 12)
        });
        expect(byShortId?.id).toBe(asset.id);

        const byPath = await harness.backend.findByWorkspacePath({
          userId: harness.userId,
          projectId: harness.projectId,
          path: "Generated/fox-in-snow.png"
        });
        expect(byPath?.id).toBe(asset.id);

        const read = await harness.backend.readBytes({
          userId: harness.userId,
          id: asset.id
        });
        expect(read?.bytes).toEqual(CONFORMANCE_PNG);

        const local = await harness.backend.localPath({
          userId: harness.userId,
          id: asset.id
        });
        if (harness.isLocal) {
          expect(local).toBeTruthy();
        } else {
          expect(local).toBeNull();
        }
      });

      it("places files into Imported/, custom subdirectories, and project root ''", async () => {
        const imported = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "plate",
          contentType: "image/png",
          directory: "Imported",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const nested = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "take",
          contentType: "image/png",
          directory: "Shots/Scene 1",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const atRoot = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "readme",
          contentType: "text/plain",
          directory: "",
          source: { kind: "bytes", bytes: new TextEncoder().encode("hi") }
        });

        expect(imported.workspace_path).toBe("Imported/plate.png");
        expect(nested.workspace_path).toBe("Shots/Scene 1/take.png");
        expect(atRoot.workspace_path).toBe("readme.txt");
        expect(await harness.listProjectFiles()).toEqual([
          "Imported/plate.png",
          "Shots/Scene 1/take.png",
          "readme.txt"
        ]);
      });

      it("upserts exact path without creating a second row or file", async () => {
        const first = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "cover",
          contentType: "image/png",
          path: "Exports/cover.png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const secondBytes = Uint8Array.from([1, 2, 3, 4, 5]);
        const second = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "cover-updated",
          contentType: "image/png",
          path: "Exports/cover.png",
          source: { kind: "bytes", bytes: secondBytes }
        });

        expect(second.id).toBe(first.id);
        expect(second.name).toBe("cover-updated");
        expect(second.size).toBe(secondBytes.byteLength);
        expect(await harness.listProjectFiles()).toEqual(["Exports/cover.png"]);
        const read = await harness.backend.readBytes({
          userId: harness.userId,
          id: first.id
        });
        expect(read?.bytes).toEqual(secondBytes);
      });

      it("replays stable id idempotently without writing a second file", async () => {
        const stableId = "11111111222222223333333344444444";
        const first = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          id: stableId,
          name: "shot",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const replay = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          id: stableId,
          name: "shot-different",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_JPG }
        });

        expect(first.id).toBe(stableId);
        expect(replay.id).toBe(stableId);
        expect(replay.name).toBe("shot");
        expect(await harness.listProjectFiles()).toEqual(["Generated/shot.png"]);
        const read = await harness.backend.readBytes({
          userId: harness.userId,
          id: stableId
        });
        expect(read?.bytes).toEqual(CONFORMANCE_PNG);
      });

      it("normalizes Unicode filenames to NFC and deduplicates collisions", async () => {
        const nfd = "cafe\u0301";
        const nfc = "caf\u00e9";
        const first = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: nfd,
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const second = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: nfc,
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        expect(first.workspace_path).toBe(`Generated/${nfc}.png`);
        expect(second.workspace_path).toBe(`Generated/${nfc}-2.png`);
      });

      it("saves from a stream and leaves no file or row when aborted mid-stream", async () => {
        const ok = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "streamed",
          contentType: "image/png",
          source: { kind: "stream", stream: chunksOf(CONFORMANCE_PNG, 8) }
        });
        const read = await harness.backend.readBytes({
          userId: harness.userId,
          id: ok.id
        });
        expect(read?.bytes).toEqual(CONFORMANCE_PNG);

        const controller = new AbortController();
        async function* abortingStream(): AsyncGenerator<Uint8Array> {
          yield Uint8Array.from([1, 2, 3]);
          controller.abort(new Error("stream cancelled"));
          yield Uint8Array.from([4, 5, 6]);
        }

        await expect(
          harness.backend.save({
            userId: harness.userId,
            projectId: harness.projectId,
            name: "aborted",
            contentType: "image/png",
            source: {
              kind: "stream",
              stream: abortingStream(),
              signal: controller.signal
            }
          })
        ).rejects.toThrow(/cancelled|abort/i);

        expect(await harness.listProjectFiles()).toEqual([
          "Generated/streamed.png"
        ]);
      });

      it("enforces tenant isolation across users", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "private",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const dir = await harness.backend.createFolder({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: harness.userId,
          name: "SecretDir"
        });

        expect(
          await harness.backend.get({
            userId: harness.otherUserId,
            id: asset.id
          })
        ).toBeNull();
        expect(
          await harness.backend.get({
            userId: harness.otherUserId,
            id: dir.id
          })
        ).toBeNull();
        expect(
          await harness.backend.getMany({
            userId: harness.otherUserId,
            ids: [asset.id, dir.id]
          })
        ).toEqual([]);
        expect(
          await harness.backend.readBytes({
            userId: harness.otherUserId,
            id: asset.id
          })
        ).toBeNull();
        await expect(
          harness.backend.update({
            userId: harness.otherUserId,
            id: asset.id,
            name: "stolen"
          })
        ).rejects.toBeInstanceOf(AssetNotFoundError);
        await expect(
          harness.backend.delete({
            userId: harness.otherUserId,
            id: asset.id
          })
        ).rejects.toBeInstanceOf(AssetNotFoundError);
        await expect(
          harness.backend.delete({
            userId: harness.otherUserId,
            id: dir.id
          })
        ).rejects.toBeInstanceOf(AssetNotFoundError);
      });
    });

    // ── 2. Metadata, rename, move, replaceBytes & CAS conflicts ───────────

    describe("update, rename, move, replaceBytes, and CAS conflicts", () => {
      it("renames and moves a project asset file while preserving server fingerprint keys", async () => {
        const folder = await harness.backend.createFolder({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: harness.userId,
          name: "Finals"
        });
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "draft",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const originalHash = asset.metadata?.["workspace_hash"];

        const updated = await harness.backend.update({
          userId: harness.userId,
          id: asset.id,
          name: "hero",
          parentId: folder.id,
          favorite: true,
          tags: ["Hero", " hero ", "FINAL"],
          timelineId: "tl-99",
          sketchDocumentId: "sk-99",
          metadata: {
            note: "approved",
            workspace_hash: "forged"
          }
        });

        expect(updated.workspace_path).toBe("Finals/hero.png");
        expect(updated.favorite).toBe(true);
        expect(updated.timeline_id).toBe("tl-99");
        expect(updated.sketch_document_id).toBe("sk-99");
        expect(updated.metadata?.["note"]).toBe("approved");
        expect(updated.metadata?.["tags"]).toEqual(["hero", "final"]);
        expect(updated.metadata?.["workspace_hash"]).toBe(originalHash);
        expect(await harness.listProjectFiles()).toEqual(["Finals/hero.png"]);
      });

      it("rejects stale expectedUpdatedAt and expectedMetadata with AssetConflictError", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "cas",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG },
          metadata: { label: "v1" }
        });
        const initialUpdatedAt = asset.updated_at;

        const firstUpdate = await harness.backend.update({
          userId: harness.userId,
          id: asset.id,
          name: "cas-v2",
          expectedUpdatedAt: initialUpdatedAt
        });
        expect(firstUpdate.updated_at).not.toBe(initialUpdatedAt);

        await expect(
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            name: "cas-stale",
            expectedUpdatedAt: initialUpdatedAt
          })
        ).rejects.toBeInstanceOf(AssetConflictError);

        await expect(
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            metadata: { label: "v2" },
            expectedMetadata: { label: "wrong" }
          })
        ).rejects.toBeInstanceOf(AssetConflictError);

        const metaUpdated = await harness.backend.update({
          userId: harness.userId,
          id: asset.id,
          metadata: { label: "v2" },
          expectedMetadata: firstUpdate.metadata
        });
        expect(metaUpdated.metadata?.["label"]).toBe("v2");
      });

      it("replaces bytes in place and changes extension when contentType changes", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "frame",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        // Refuses extension change without bytes
        await expect(
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            contentType: "image/jpeg"
          })
        ).rejects.toBeInstanceOf(AssetValidationError);

        // Accepts extension change when new bytes are supplied
        const replaced = await harness.backend.update({
          userId: harness.userId,
          id: asset.id,
          contentType: "image/jpeg",
          source: { kind: "bytes", bytes: CONFORMANCE_JPG }
        });

        expect(replaced.content_type).toBe("image/jpeg");
        expect(replaced.workspace_path).toBe("Generated/frame.jpg");
        expect(replaced.size).toBe(CONFORMANCE_JPG.byteLength);
        expect(await harness.listProjectFiles()).toEqual(["Generated/frame.jpg"]);
        const read = await harness.backend.readBytes({
          userId: harness.userId,
          id: asset.id
        });
        expect(read?.bytes).toEqual(CONFORMANCE_JPG);
      });

      it("refuses mutations and deletion on shipped system entities", async () => {
        const preset = await harness.seedSystemEntity({
          id: "aaaaaaaabbbbbbbbccccccccdddddddd",
          name: "Cinematic Preset"
        });

        await expect(
          harness.backend.update({
            userId: harness.userId,
            id: preset.id,
            name: "Mutated"
          })
        ).rejects.toBeInstanceOf(AssetForbiddenError);

        await expect(
          harness.backend.delete({
            userId: harness.userId,
            id: preset.id
          })
        ).rejects.toBeInstanceOf(AssetForbiddenError);
      });
    });

    // ── 3. Folder creation, rename/move, list, cursor & recursive ─────────

    describe("folders, listing, cursor pagination, and recursive tree", () => {
      it("creates, renames, moves, and deletes project directories", async () => {
        const scenes = await harness.backend.createFolder({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: harness.userId,
          name: "Scenes"
        });
        expect(scenes.id).toBe(projectDirectoryId(harness.projectId, "Scenes"));

        // On local workspaces an empty directory already exists on disk;
        // on virtual object stores a directory exists once it holds an entry.
        if (harness.isLocal) {
          await expect(
            harness.backend.createFolder({
              userId: harness.userId,
              projectId: harness.projectId,
              parentId: harness.userId,
              name: "Scenes"
            })
          ).rejects.toBeInstanceOf(AssetConflictError);
        }

        // Hidden folder name is rejected
        await expect(
          harness.backend.createFolder({
            userId: harness.userId,
            projectId: harness.projectId,
            parentId: harness.userId,
            name: ".hidden"
          })
        ).rejects.toBeInstanceOf(AssetValidationError);

        const shot = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "clip",
          contentType: "image/png",
          directory: "Scenes",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        // Populated directory collides on both local and virtual workspaces
        await expect(
          harness.backend.createFolder({
            userId: harness.userId,
            projectId: harness.projectId,
            parentId: harness.userId,
            name: "Scenes"
          })
        ).rejects.toBeInstanceOf(AssetConflictError);

        const renamed = await harness.backend.update({
          userId: harness.userId,
          id: scenes.id,
          name: "Sequences"
        });
        expect(renamed.id).toBe(
          projectDirectoryId(harness.projectId, "Sequences")
        );
        const reloadedShot = await harness.backend.get({
          userId: harness.userId,
          id: shot.id
        });
        expect(reloadedShot?.workspace_path).toBe("Sequences/clip.png");
        expect(await harness.listProjectFiles()).toEqual(["Sequences/clip.png"]);

        const removed = await harness.backend.delete({
          userId: harness.userId,
          id: renamed.id
        });
        expect(removed.deleted_asset_ids).toContain(shot.id);
        expect(removed.deleted_asset_ids).toContain(renamed.id);
        expect(await harness.listProjectFiles()).toEqual([]);
      });

      it("paginates list and listRecursive with cursor and filters out system entities", async () => {
        await harness.seedSystemEntity({
          id: "99999999888888887777777766666666",
          name: "Shipped Style"
        });

        const savedIds: string[] = [];
        for (let i = 1; i <= 5; i++) {
          const asset = await harness.backend.save({
            userId: harness.userId,
            projectId: harness.projectId,
            name: `item-${i}`,
            contentType: "image/png",
            directory: "Generated",
            provenance: { workflow_id: i <= 2 ? "wf-filter" : "wf-other" },
            source: { kind: "bytes", bytes: CONFORMANCE_PNG }
          });
          savedIds.push(asset.id);
        }
        await harness.backend.createFolder({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: projectDirectoryId(harness.projectId, "Generated"),
          name: "Sub"
        });
        const nestedAsset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "nested-item",
          contentType: "image/png",
          directory: "Generated/Sub",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        // Directory listing with cursor pagination
        const genDirId = projectDirectoryId(harness.projectId, "Generated");
        const page1 = await harness.backend.list({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: genDirId,
          pageSize: 2
        });
        expect(page1.assets.filter((a) => a.content_type === "folder")).toHaveLength(1);
        expect(page1.assets.filter((a) => a.content_type !== "folder")).toHaveLength(2);
        expect(page1.next).toBeTruthy();

        const page2 = await harness.backend.list({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: genDirId,
          pageSize: 2,
          cursor: page1.next ?? undefined
        });
        // Later pages omit folders
        expect(page2.assets.filter((a) => a.content_type === "folder")).toHaveLength(0);
        expect(page2.assets).toHaveLength(2);
        expect(page2.next).toBeTruthy();

        const page3 = await harness.backend.list({
          userId: harness.userId,
          projectId: harness.projectId,
          parentId: genDirId,
          pageSize: 2,
          cursor: page2.next ?? undefined
        });
        expect(page3.assets).toHaveLength(1);
        expect(page3.next).toBeNull();

        const pagedFileIds = [
          ...page1.assets.filter((a) => a.content_type !== "folder"),
          ...page2.assets,
          ...page3.assets
        ].map((a) => a.id);
        expect(new Set(pagedFileIds)).toEqual(new Set(savedIds));
        expect(pagedFileIds).not.toContain("99999999888888887777777766666666");

        // Invalid cursor fails cleanly
        await expect(
          harness.backend.list({
            userId: harness.userId,
            projectId: harness.projectId,
            parentId: genDirId,
            pageSize: 2,
            cursor: "not-a-valid-cursor"
          })
        ).rejects.toBeInstanceOf(AssetValidationError);

        // Cross-folder workflow filter omits system entities
        const byWf = await harness.backend.list({
          userId: harness.userId,
          projectId: harness.projectId,
          workflowId: "wf-filter"
        });
        expect(byWf.assets).toHaveLength(2);

        // Recursive tree with pagination (5 in Generated + 1 in Generated/Sub = 6 files)
        const rec1 = await harness.backend.listRecursive({
          userId: harness.userId,
          id: harness.userId,
          projectId: harness.projectId,
          pageSize: 4
        });
        expect(rec1.assets.some((a) => a.content_type === "folder")).toBe(true);
        expect(rec1.assets.filter((a) => a.content_type !== "folder")).toHaveLength(4);
        expect(rec1.next).toBeTruthy();

        const rec2 = await harness.backend.listRecursive({
          userId: harness.userId,
          id: harness.userId,
          projectId: harness.projectId,
          pageSize: 4,
          cursor: rec1.next ?? undefined
        });
        expect(rec2.assets.filter((a) => a.content_type === "folder")).toHaveLength(0);
        expect(rec2.assets).toHaveLength(2);
        expect(rec2.next).toBeNull();
        const recursiveFileIds = [
          ...rec1.assets.filter((a) => a.content_type !== "folder"),
          ...rec2.assets
        ].map((a) => a.id);
        expect(new Set(recursiveFileIds)).toEqual(
          new Set([...savedIds, nestedAsset.id])
        );
        expect(recursiveFileIds).not.toContain("99999999888888887777777766666666");
      });
    });

    // ── 4. Delete + Q1 saved-document reference refusal ───────────────────

    describe("delete and Q1 saved-document reference protection", () => {
      it("refuses deleting an asset referenced by storyboard, timeline, sketch thumbnail, workflow, Markdown file, or entity", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "referenced",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        // 1. Saved document tables (storyboard, timeline, image_documents.thumbnail_asset_id, workflow)
        for (const kind of [
          "storyboard",
          "timeline",
          "sketch_thumbnail",
          "workflow"
        ] as const) {
          const docId = `doc-${kind}`;
          await harness.seedSavedDocumentReference({
            kind,
            id: docId,
            name: `Ref ${kind}`,
            assetId: asset.id
          });

          let caught: unknown;
          try {
            await harness.backend.delete({
              userId: harness.userId,
              id: asset.id
            });
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(AssetInUseError);
          expect((caught as AssetInUseError).references.length).toBeGreaterThan(0);
          expect(
            await harness.backend.get({ userId: harness.userId, id: asset.id })
          ).not.toBeNull();
          expect(await harness.listProjectFiles()).toContain(
            "Generated/referenced.png"
          );

          await harness.removeSavedDocumentReference({ kind, id: docId });
        }

        // 2. Markdown project file reference (and historical text_document_versions)
        const note = await harness.backend.textDocuments.create({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "script-notes.md",
          content: `# Notes\n\n![hero](asset://${asset.id}.png)\n`
        });
        await expect(
          harness.backend.delete({ userId: harness.userId, id: asset.id })
        ).rejects.toBeInstanceOf(AssetInUseError);

        // Editing the Markdown file with a version snapshot removes it from the
        // live file while keeping the reference in text_document_versions.
        await harness.backend.textDocuments.write({
          userId: harness.userId,
          assetId: note.id,
          content: "# Notes\n\nNo image now.\n",
          cause: { saveType: "manual" }
        });
        await expect(
          harness.backend.delete({ userId: harness.userId, id: asset.id })
        ).rejects.toBeInstanceOf(AssetInUseError);

        // Deleting the Markdown document removes its file AND its version history
        await harness.backend.delete({ userId: harness.userId, id: note.id });

        // 3. Entity metadata reference
        const entity = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "Hero Character",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG },
          metadata: {
            [ENTITY_METADATA_KEY]: {
              kind: "character",
              reference_asset_id: asset.id
            }
          }
        });
        await expect(
          harness.backend.delete({ userId: harness.userId, id: asset.id })
        ).rejects.toBeInstanceOf(AssetInUseError);
        await harness.backend.delete({ userId: harness.userId, id: entity.id });

        // Unreferenced now — delete succeeds
        const deleted = await harness.backend.delete({
          userId: harness.userId,
          id: asset.id
        });
        expect(deleted.deleted_asset_ids).toEqual([asset.id]);
        expect(
          await harness.backend.get({ userId: harness.userId, id: asset.id })
        ).toBeNull();
        expect(await harness.listProjectFiles()).toEqual([]);
      });

      it("allows deleting a directory containing both a Markdown file and the asset it references", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "diagram",
          contentType: "image/png",
          directory: "Bundle",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const md = await harness.backend.textDocuments.create({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "doc.md",
          directory: "Bundle",
          content: `See ![diagram](asset://${asset.id}.png)`
        });

        const dirId = projectDirectoryId(harness.projectId, "Bundle");
        const result = await harness.backend.delete({
          userId: harness.userId,
          id: dirId
        });
        expect(result.deleted_asset_ids).toContain(asset.id);
        expect(result.deleted_asset_ids).toContain(md.id);
        expect(await harness.listProjectFiles()).toEqual([]);
      });

      it("supports force: true escape hatch on referenced assets", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "forced",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        await harness.seedSavedDocumentReference({
          kind: "storyboard",
          id: "sb-force",
          name: "Force Board",
          assetId: asset.id
        });

        await expect(
          harness.backend.delete({ userId: harness.userId, id: asset.id })
        ).rejects.toBeInstanceOf(AssetInUseError);

        const result = await harness.backend.delete({
          userId: harness.userId,
          id: asset.id,
          force: true
        });
        expect(result.deleted_asset_ids).toEqual([asset.id]);
      });
    });

    // ── 5. Cross-project copy & move ──────────────────────────────────────

    describe("copyToProject and moveToProject", () => {
      it("copies into Imported/, deduplicates unchanged source, and recursively copies entity refs", async () => {
        const refImage = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "face-ref",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const entity = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "character",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_JPG },
          metadata: {
            [ENTITY_METADATA_KEY]: {
              kind: "character",
              reference_asset_id: refImage.id
            }
          }
        });

        const firstCopy = await harness.backend.copyToProject({
          userId: harness.userId,
          assetId: entity.id,
          projectId: harness.secondProjectId
        });
        expect(firstCopy.copied).toBe(true);
        expect(firstCopy.asset.project_id).toBe(harness.secondProjectId);
        expect(firstCopy.asset.workspace_path).toMatch(/^Imported\//);

        const copiedMarker = firstCopy.asset.metadata?.[ENTITY_METADATA_KEY] as
          | Record<string, unknown>
          | undefined;
        expect(copiedMarker?.["reference_asset_id"]).toBeTruthy();
        expect(copiedMarker?.["reference_asset_id"]).not.toBe(refImage.id);

        // Repeat copy deduplicates unchanged source
        const secondCopy = await harness.backend.copyToProject({
          userId: harness.userId,
          assetId: entity.id,
          projectId: harness.secondProjectId
        });
        expect(secondCopy.copied).toBe(false);
        expect(secondCopy.asset.id).toBe(firstCopy.asset.id);

        // Same-project copy returns source unchanged
        const sameProject = await harness.backend.copyToProject({
          userId: harness.userId,
          assetId: entity.id,
          projectId: harness.projectId
        });
        expect(sameProject.copied).toBe(false);
        expect(sameProject.asset.id).toBe(entity.id);
      });

      it("moves an asset and its file to another project", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "portable",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        const moved = await harness.backend.moveToProject({
          userId: harness.userId,
          assetId: asset.id,
          projectId: harness.secondProjectId
        });

        expect(moved.id).toBe(asset.id);
        expect(moved.project_id).toBe(harness.secondProjectId);
        expect(moved.workspace_path).toBe("Generated/portable.png");
        expect(await harness.listProjectFiles(harness.projectId)).toEqual([]);
        expect(await harness.listProjectFiles(harness.secondProjectId)).toEqual([
          "Generated/portable.png"
        ]);
      });
    });

    // ── 6. Staging lifecycle ──────────────────────────────────────────────

    describe("stage, commitStaged, and discardStaged", () => {
      it("stages, commits, replays committed handles, and discards uncommitted handles", async () => {
        const staged = await harness.backend.stage({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "staged-shot",
          contentType: "image/png",
          directory: "Imported"
        });
        expect(staged.handle).toBeTruthy();
        expect(staged.assetId).toBeTruthy();
        if (harness.isLocal) {
          expect(staged.stagingPath).toBeTruthy();
          await writeFile(staged.stagingPath!, CONFORMANCE_PNG);
        } else {
          expect(staged.stagingPath).toBeNull();
        }

        const committed = await harness.backend.commitStaged({
          userId: harness.userId,
          handle: staged.handle,
          ...(staged.stagingPath === null
            ? { source: { kind: "bytes" as const, bytes: CONFORMANCE_PNG } }
            : {}),
          provenance: { workflow_id: "wf-stage", timeline_id: "tl-stage" }
        });
        expect(committed.replayed).toBe(false);
        expect(committed.asset.id).toBe(staged.assetId);
        expect(committed.asset.workspace_path).toBe("Imported/staged-shot.png");
        expect(committed.asset.workflow_id).toBe("wf-stage");
        expect(committed.asset.timeline_id).toBe("tl-stage");

        // Replaying the same handle returns the committed row
        const replayed = await harness.backend.commitStaged({
          userId: harness.userId,
          handle: staged.handle
        });
        expect(replayed.replayed).toBe(true);
        expect(replayed.asset.id).toBe(committed.asset.id);

        // Discarding a committed handle fails with conflict
        await expect(
          harness.backend.discardStaged({
            userId: harness.userId,
            handle: staged.handle
          })
        ).rejects.toBeInstanceOf(AssetConflictError);

        // Discard an uncommitted handle
        const toDiscard = await harness.backend.stage({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "discarded",
          contentType: "image/png"
        });
        await harness.backend.discardStaged({
          userId: harness.userId,
          handle: toDiscard.handle
        });
        await expect(
          harness.backend.commitStaged({
            userId: harness.userId,
            handle: toDiscard.handle
          })
        ).rejects.toBeInstanceOf(AssetNotFoundError);
      });

      it("invokes onStaged during save and discards on onStaged failure", async () => {
        const seenHandles: string[] = [];
        const saved = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "leased",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG },
          onStaged: async (staged) => {
            seenHandles.push(staged.handle);
          }
        });
        expect(seenHandles).toHaveLength(1);
        expect(saved.workspace_path).toBe("Generated/leased.png");

        await expect(
          harness.backend.save({
            userId: harness.userId,
            projectId: harness.projectId,
            name: "lease-failed",
            contentType: "image/png",
            source: { kind: "bytes", bytes: CONFORMANCE_PNG },
            onStaged: async () => {
              throw new Error("lease expired");
            }
          })
        ).rejects.toThrow("lease expired");
        expect(await harness.listProjectFiles()).toEqual(["Generated/leased.png"]);
      });
    });

    // ── 7. Rescan ─────────────────────────────────────────────────────────

    describe("rescan", () => {
      it("updates modified files and prunes only unreferenced missing rows", async () => {
        const modified = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "editable",
          contentType: "text/plain",
          source: { kind: "bytes", bytes: new TextEncoder().encode("v1") }
        });
        const missingFree = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "gone-free",
          contentType: "text/plain",
          source: { kind: "bytes", bytes: new TextEncoder().encode("bye") }
        });
        const missingReferenced = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "gone-used",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        await harness.seedSavedDocumentReference({
          kind: "storyboard",
          id: "sb-rescan",
          name: "Rescan Board",
          assetId: missingReferenced.id
        });

        await harness.writeProjectFile(
          harness.projectId,
          modified.workspace_path!,
          new TextEncoder().encode("v2-longer-content")
        );
        await harness.deleteProjectFile(
          harness.projectId,
          missingFree.workspace_path!
        );
        await harness.deleteProjectFile(
          harness.projectId,
          missingReferenced.workspace_path!
        );

        const report = await harness.backend.rescan({
          userId: harness.userId,
          projectId: harness.projectId,
          pruneMissing: true
        });
        expect(report.total).toBe(3);
        expect(report.updated).toBe(1);
        expect(report.missing).toBe(2);
        expect(report.pruned).toBe(1);

        expect(
          (await harness.backend.get({ userId: harness.userId, id: modified.id }))
            ?.size
        ).toBe("v2-longer-content".length);
        expect(
          await harness.backend.get({ userId: harness.userId, id: missingFree.id })
        ).toBeNull();
        expect(
          await harness.backend.get({
            userId: harness.userId,
            id: missingReferenced.id
          })
        ).not.toBeNull();
      });
    });

    // ── 8. Text documents CRUD + versions + restore ───────────────────────

    describe("textDocuments CRUD, versions, and restore", () => {
      it("creates, reads, writes with version history, renames/deletes versions, and restores", async () => {
        const doc = await harness.backend.textDocuments.create({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "outline",
          content: "# V1"
        });
        expect(doc.name).toBe("outline.md");
        expect(doc.workspace_path).toBe("outline.md");

        const initial = await harness.backend.textDocuments.read({
          userId: harness.userId,
          assetId: doc.id
        });
        expect(initial.content).toBe("# V1");

        // Write with cause records prior content as version 1
        const afterV2 = await harness.backend.textDocuments.write({
          userId: harness.userId,
          assetId: doc.id,
          content: "# V2",
          cause: { saveType: "agent_turn", causeId: "turn-1" },
          expectedUpdatedAt: initial.asset.updated_at
        });

        // Stale expectedUpdatedAt rejects with AssetConflictError
        await expect(
          harness.backend.textDocuments.write({
            userId: harness.userId,
            assetId: doc.id,
            content: "# Stale",
            expectedUpdatedAt: initial.asset.updated_at
          })
        ).rejects.toBeInstanceOf(AssetConflictError);

        // Same causeId deduplicates snapshot
        const afterV3 = await harness.backend.textDocuments.write({
          userId: harness.userId,
          assetId: doc.id,
          content: "# V3",
          cause: { saveType: "agent_turn", causeId: "turn-1" },
          expectedUpdatedAt: afterV2.updated_at
        });

        let versions = await harness.backend.textDocuments.listVersions({
          userId: harness.userId,
          assetId: doc.id
        });
        expect(versions).toHaveLength(1);
        expect(versions[0]!.version).toBe(1);
        expect(versions[0]!.content).toBe("# V1");

        // Explicit version snapshot + rename + get + delete
        const manual = await harness.backend.textDocuments.createVersion({
          userId: harness.userId,
          assetId: doc.id,
          content: "# Manual Snapshot",
          cause: { saveType: "manual" },
          name: "Checkpoint"
        });
        const renamed = await harness.backend.textDocuments.renameVersion({
          userId: harness.userId,
          assetId: doc.id,
          version: manual.version,
          name: "Milestone 1"
        });
        expect(renamed.name).toBe("Milestone 1");

        const fetchedVer = await harness.backend.textDocuments.getVersion({
          userId: harness.userId,
          assetId: doc.id,
          version: manual.version
        });
        expect(fetchedVer?.name).toBe("Milestone 1");

        await harness.backend.textDocuments.deleteVersion({
          userId: harness.userId,
          assetId: doc.id,
          version: manual.version
        });
        expect(
          await harness.backend.textDocuments.getVersion({
            userId: harness.userId,
            assetId: doc.id,
            version: manual.version
          })
        ).toBeNull();

        // Restore version 1 (preserves # V3 first, writes # V1, appends Restored entry)
        const restored = await harness.backend.textDocuments.restoreVersion({
          userId: harness.userId,
          assetId: doc.id,
          version: 1
        });
        expect(restored.changed).toBe(true);
        expect(restored.asset.updated_at).not.toBe(afterV3.updated_at);
        expect(
          (
            await harness.backend.textDocuments.read({
              userId: harness.userId,
              assetId: doc.id
            })
          ).content
        ).toBe("# V1");

        versions = await harness.backend.textDocuments.listVersions({
          userId: harness.userId,
          assetId: doc.id
        });
        expect(versions.map((v) => v.content)).toContain("# V3");
        expect(versions[0]!.name).toContain("Restored from");

        // Restoring identical content is a no-op
        const noop = await harness.backend.textDocuments.restoreVersion({
          userId: harness.userId,
          assetId: doc.id,
          version: 1
        });
        expect(noop.changed).toBe(false);
      });
    });

    // ── 9. Concurrent races (duplicate names, CAS conflicts, rename/delete) ─

    describe("concurrent save and CAS conflict races", () => {
      it("gives concurrent duplicate-name saves distinct files and rows", async () => {
        const results = await Promise.all(
          Array.from({ length: 4 }, () =>
            harness.backend.save({
              userId: harness.userId,
              projectId: harness.projectId,
              name: "burst",
              contentType: "image/png",
              source: { kind: "bytes", bytes: CONFORMANCE_PNG }
            })
          )
        );

        const ids = new Set(results.map((a) => a.id));
        const paths = results.map((a) => a.workspace_path).sort();
        expect(ids.size).toBe(4);
        expect(paths).toEqual([
          "Generated/burst-2.png",
          "Generated/burst-3.png",
          "Generated/burst-4.png",
          "Generated/burst.png"
        ]);
        expect(await harness.listProjectFiles()).toEqual(paths);
      });

      it("resolves concurrent expectedUpdatedAt updates with one success and AssetConflictError for the rest", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "race-cas",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        const settled = await Promise.allSettled([
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            name: "winner-a",
            expectedUpdatedAt: asset.updated_at
          }),
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            name: "winner-b",
            expectedUpdatedAt: asset.updated_at
          })
        ]);

        const fulfilled = settled.filter((r) => r.status === "fulfilled");
        const rejected = settled.filter((r) => r.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
          AssetConflictError
        );
      });

      it("resolves concurrent expectedMetadata updates with one success and AssetConflictError for the rest", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "race-meta",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG },
          metadata: { tag: "initial" }
        });

        const settled = await Promise.allSettled([
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            metadata: { tag: "branch-a" },
            expectedMetadata: asset.metadata
          }),
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            metadata: { tag: "branch-b" },
            expectedMetadata: asset.metadata
          })
        ]);

        const fulfilled = settled.filter((r) => r.status === "fulfilled");
        const rejected = settled.filter((r) => r.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
          AssetConflictError
        );
      });

      it("leaves neither orphan file nor dangling row under concurrent rename and delete", async () => {
        const asset = await harness.backend.save({
          userId: harness.userId,
          projectId: harness.projectId,
          name: "ephemeral",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });

        const [renameOutcome, deleteOutcome] = await Promise.allSettled([
          harness.backend.update({
            userId: harness.userId,
            id: asset.id,
            name: "renamed-ephemeral"
          }),
          harness.backend.delete({
            userId: harness.userId,
            id: asset.id
          })
        ]);

        expect(deleteOutcome.status).toBe("fulfilled");
        if (renameOutcome.status === "rejected") {
          expect(renameOutcome.reason).toBeInstanceOf(AssetNotFoundError);
        }
        expect(
          await harness.backend.get({ userId: harness.userId, id: asset.id })
        ).toBeNull();
        expect(await harness.listProjectFiles()).toEqual([]);
      });
    });

    // ── 10. Local external assets (local backends only) ───────────────────

    describe("local external assets", () => {
      it("links, deduplicates, relinks, and collects external files on local backends", async () => {
        if (!harness.isLocal || !harness.createExternalTempFile) {
          return;
        }
        const ext1 = await harness.createExternalTempFile(
          "footage.png",
          CONFORMANCE_PNG
        );
        const ext2 = await harness.createExternalTempFile(
          "footage-v2.png",
          CONFORMANCE_JPG
        );

        const linked = await harness.backend.createExternal({
          userId: harness.userId,
          projectId: harness.projectId,
          path: ext1
        });
        expect(linked.external_path).toBeTruthy();
        expect(linked.workspace_path).toBeNull();

        // Deduplicates unchanged file in same project
        const deduped = await harness.backend.createExternal({
          userId: harness.userId,
          projectId: harness.projectId,
          path: ext1
        });
        expect(deduped.id).toBe(linked.id);

        // localPath excludes external by default and includes when asked
        expect(
          await harness.backend.localPath({
            userId: harness.userId,
            id: linked.id
          })
        ).toBeNull();
        expect(
          await harness.backend.localPath({
            userId: harness.userId,
            id: linked.id,
            includeExternal: true
          })
        ).toBe(linked.external_path);

        // Relink external asset to ext2
        const relinked = await harness.backend.relink({
          userId: harness.userId,
          id: linked.id,
          path: ext2
        });
        expect(relinked.size).toBe(CONFORMANCE_JPG.byteLength);

        // Collect linked files into Imported/
        const collected = await harness.backend.collectLinked({
          userId: harness.userId,
          projectId: harness.projectId
        });
        expect(collected.copied).toHaveLength(1);
        expect(collected.copied[0]!.id).toBe(linked.id);
        expect(collected.copied[0]!.workspace_path).toMatch(/^Imported\//);

        const afterCollect = await harness.backend.get({
          userId: harness.userId,
          id: linked.id
        });
        expect(afterCollect?.external_path).toBeNull();
        expect(afterCollect?.workspace_path).toBe(
          collected.copied[0]!.workspace_path
        );
      });
    });
  });
}
