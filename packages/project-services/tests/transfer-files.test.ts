/**
 * The file operations of a transfer (technical design, "Operations of a
 * transfer" and "Placement", WP2.4): puts and deletes of workspace and asset
 * files, keeping both on a changed base, recovery copies and the sweeper. On
 * an in-process PostgreSQL engine, with each project folder a key prefix in
 * an in-memory object store.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Asset,
  addTransferPlacements,
  closeDb,
  listRecoveryCopies,
  listTransferPlacements,
  lockProjectFiles,
  withTransaction,
  pendingPlacementPaths
} from "@nodetool-ai/models";
import {
  createWorkspace,
  observeWorkspace,
  setProjectFolderResolver,
  type ProjectFolderResolution,
  type Workspace
} from "@nodetool-ai/runtime";
import {
  InMemoryStorageAdapter,
  S3Error,
  S3StorageAdapter
} from "@nodetool-ai/storage";
import { readBlob } from "@nodetool-ai/asset-services/blob-store";
import type {
  CommitTransferInput,
  TransferAttemptResult,
  TransferFileOperation
} from "@nodetool-ai/protocol/api-schemas/transfer.js";
import { commitTransfer, openTransfer, stageTransferFile, type TransferHost } from "../src/cloud-transfer.js";
import { sweepTransferPlacements } from "../src/transfer-files.js";
import { initPgliteDb } from "./_helpers/pglite-db.js";

const OWNER = "user-owner";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function id(): string {
  return randomBytes(16).toString("hex");
}

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function host(): TransferHost {
  return {
    storage: new InMemoryStorageAdapter(),
    async documentRole() {
      return "owner";
    },
    async checkAttach() {
      return { unreadable: null, toAdmit: [] };
    },
    async published() {}
  };
}

describe("transfer file operations on PostgreSQL", { timeout: 30_000 }, () => {
  let server: TransferHost;
  let folders: Map<string, Workspace>;
  let folderDown: boolean;

  beforeEach(async () => {
    await initPgliteDb();
    server = host();
    folders = new Map();
    folderDown = false;
    setProjectFolderResolver(async (projectId): Promise<ProjectFolderResolution> => {
      if (folderDown || !projectId) return { ok: false, reason: "The folder is not reachable" };
      let workspace = folders.get(projectId);
      if (!workspace) {
        workspace = createWorkspace(new InMemoryStorageAdapter(), { prefix: `workspaces/${projectId}` });
        folders.set(projectId, workspace);
      }
      return { ok: true, projectId, workspace };
    });
  });

  afterEach(async () => {
    setProjectFolderResolver(null);
    await closeDb();
  });

  /** Opens, stages and commits one transfer of file operations. */
  async function send(
    projectId: string,
    firstPublication: boolean,
    operations: TransferFileOperation[],
    files: Uint8Array[],
    extra: Partial<CommitTransferInput["manifest"]> = {}
  ): Promise<TransferAttemptResult> {
    const transferId = id();
    const manifest = {
      project_name: "Files",
      operations: [],
      required_files: [],
      file_operations: operations,
      device_name: "Studio Mac",
      ...extra
    };
    const opened = await openTransfer(server, OWNER, {
      transfer_id: transferId,
      project_id: projectId,
      first_publication: firstPublication,
      manifest
    });
    for (const bytes of files) {
      if (!opened.needed_hashes.includes(sha(bytes))) continue;
      await stageTransferFile(server, OWNER, { transfer_id: transferId, hash: sha(bytes), size: bytes.byteLength, bytes });
    }
    return commitTransfer(server, OWNER, {
      transfer_id: transferId,
      attempt_id: id(),
      manifest,
      decisions: [],
      missing_files: [],
      payloads: []
    });
  }

  async function text(projectId: string, path: string): Promise<string | null> {
    const bytes = await folders.get(projectId)?.read(path);
    return bytes ? decoder.decode(bytes) : null;
  }

  /** Publishes a project holding `notes.txt` and the asset `clip.mp4`. */
  async function published(): Promise<{ projectId: string; assetId: string; notes: Uint8Array; clip: Uint8Array }> {
    const projectId = id();
    const assetId = id();
    const notes = encoder.encode("cloud notes");
    const clip = encoder.encode("cloud clip");
    const result = await send(
      projectId,
      true,
      [
        { op: "put_workspace_file", path: "notes.txt", hash: sha(notes), size: notes.byteLength, base_hash: null },
        {
          op: "put_asset_file",
          asset_id: assetId,
          path: "media/clip.mp4",
          hash: sha(clip),
          size: clip.byteLength,
          base_hash: null,
          name: "clip.mp4",
          content_type: "video/mp4"
        }
      ],
      [notes, clip]
    );
    expect(result.outcome).toBe("committed");
    return { projectId, assetId, notes, clip };
  }

  it("places the files of a first publication and records the asset", async () => {
    const { projectId, assetId, clip } = await published();
    expect(await text(projectId, "notes.txt")).toBe("cloud notes");
    expect(await text(projectId, "media/clip.mp4")).toBe("cloud clip");
    const asset = await Asset.get<Asset>(assetId);
    expect(asset).toMatchObject({ project_id: projectId, workspace_path: "media/clip.mp4", content_hash: sha(clip) });
    expect(asset?.metadata).toMatchObject({ workspace_size: clip.byteLength });
    expect(await listTransferPlacements(projectId)).toEqual([]);
  });

  it("replaces a file on its base and keeps the replaced bytes as a recovery copy", async () => {
    const { projectId, notes } = await published();
    const next = encoder.encode("new notes");
    const result = await send(
      projectId,
      false,
      [{ op: "put_workspace_file", path: "notes.txt", hash: sha(next), size: next.byteLength, base_hash: sha(notes) }],
      [next]
    );
    expect(result).toMatchObject({ outcome: "committed" });
    expect(result.outcome === "committed" ? result.kept_beside : null).toBeUndefined();
    expect(await text(projectId, "notes.txt")).toBe("new notes");
    const copies = await listRecoveryCopies(projectId);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ workspace_path: "notes.txt", blob_hash: sha(notes), operation: "put_workspace_file" });
    const kept = await readBlob(server.storage, { projectId, hash: sha(notes) });
    expect(kept && decoder.decode(kept)).toBe("cloud notes");
  });

  it("keeps both files when the cloud file changed since the base", async () => {
    const { projectId } = await published();
    const mine = encoder.encode("my notes");
    const result = await send(
      projectId,
      false,
      [{ op: "put_workspace_file", path: "notes.txt", hash: sha(mine), size: mine.byteLength, base_hash: sha(encoder.encode("older")) }],
      [mine]
    );
    expect(result.outcome).toBe("committed");
    const keptPath = `notes (Studio Mac ${new Date().toISOString().slice(0, 10)}).txt`;
    expect(result.outcome === "committed" ? result.kept_beside : null).toEqual([{ path: "notes.txt", kept_path: keptPath }]);
    expect(await text(projectId, "notes.txt")).toBe("cloud notes");
    expect(await text(projectId, keptPath)).toBe("my notes");
    expect(await listRecoveryCopies(projectId)).toEqual([]);
  });

  it("places a file at its own path when the cloud copy was deleted since the base", async () => {
    const { projectId, notes } = await published();
    const removed = await send(projectId, false, [{ op: "delete_workspace_file", path: "notes.txt", base_hash: sha(notes) }], []);
    expect(removed.outcome).toBe("committed");
    expect(await text(projectId, "notes.txt")).toBeNull();

    // Another device edited the file it last saw as `notes`.
    const mine = encoder.encode("my notes");
    const result = await send(
      projectId,
      false,
      [{ op: "put_workspace_file", path: "notes.txt", hash: sha(mine), size: mine.byteLength, base_hash: sha(notes) }],
      [mine]
    );
    expect(result.outcome).toBe("committed");
    expect(result.outcome === "committed" ? result.kept_beside : null).toBeUndefined();
    expect(await text(projectId, "notes.txt")).toBe("my notes");
    const folder = await folders.get(projectId)!.list("");
    expect(folder.map((entry) => entry.path).filter((path) => path.startsWith("notes"))).toEqual(["notes.txt"]);
  });

  it("sanitizes path separators and traversal segments in device_name when keeping a conflicting file beside another", async () => {
    const { projectId } = await published();
    const mine = encoder.encode("conflict from weird device");
    const result = await send(
      projectId,
      false,
      [{ op: "put_workspace_file", path: "notes.txt", hash: sha(mine), size: mine.byteLength, base_hash: sha(encoder.encode("older")) }],
      [mine],
      { device_name: "a/../../outside\\evil" }
    );
    expect(result.outcome).toBe("committed");
    if (result.outcome !== "committed") throw new Error("expected a commit");
    const keptPath = result.kept_beside?.[0]?.kept_path ?? "";
    expect(keptPath).not.toContain("/");
    expect(keptPath).not.toContain("\\");
    expect(keptPath).not.toContain("..");
    expect(await text(projectId, keptPath)).toBe("conflict from weird device");
  });

  it("keeps a changed asset's sent bytes as a new asset beside it (V22)", async () => {
    const { projectId, assetId } = await published();
    const mine = encoder.encode("my clip");
    const result = await send(
      projectId,
      false,
      [
        {
          op: "put_asset_file",
          asset_id: assetId,
          path: "media/clip.mp4",
          hash: sha(mine),
          size: mine.byteLength,
          base_hash: sha(encoder.encode("older clip")),
          name: "clip.mp4",
          content_type: "video/mp4"
        }
      ],
      [mine]
    );
    if (result.outcome !== "committed") throw new Error("expected a commit");
    const keptPath = `media/clip (Studio Mac ${new Date().toISOString().slice(0, 10)}).mp4`;
    expect(result.kept_beside).toHaveLength(1);
    const [entry] = result.kept_beside ?? [];
    expect(entry).toMatchObject({ path: "media/clip.mp4", kept_path: keptPath, asset_id: assetId });
    expect(entry?.kept_asset_id).not.toBe(assetId);
    expect(await text(projectId, "media/clip.mp4")).toBe("cloud clip");
    expect(await text(projectId, keptPath)).toBe("my clip");
    const keptAsset = await Asset.get<Asset>(entry?.kept_asset_id ?? "");
    expect(keptAsset).toMatchObject({ workspace_path: keptPath, content_hash: sha(mine), project_id: projectId });
    expect((await Asset.get<Asset>(assetId))?.content_hash).toBe(sha(encoder.encode("cloud clip")));
  });

  it("replaces an asset's bytes on its base and counts the same bytes again as done", async () => {
    const { projectId, assetId, clip } = await published();
    const next = encoder.encode("recut clip");
    const op: TransferFileOperation = {
      op: "put_asset_file",
      asset_id: assetId,
      path: "media/clip.mp4",
      hash: sha(next),
      size: next.byteLength,
      base_hash: sha(clip),
      name: "clip.mp4",
      content_type: "video/mp4"
    };
    expect((await send(projectId, false, [op], [next])).outcome).toBe("committed");
    expect(await text(projectId, "media/clip.mp4")).toBe("recut clip");
    expect((await Asset.get<Asset>(assetId))?.content_hash).toBe(sha(next));
    expect(await listRecoveryCopies(projectId)).toMatchObject([{ asset_id: assetId, blob_hash: sha(clip) }]);
    const again = await send(projectId, false, [op], [next]);
    expect(again.outcome === "committed" ? again.kept_beside : null).toBeUndefined();
    expect(await listRecoveryCopies(projectId)).toHaveLength(1);
  });

  it("deletes a file on its base, and refuses a delete over a changed file", async () => {
    const { projectId, notes } = await published();
    const refused = await send(projectId, false, [{ op: "delete_workspace_file", path: "notes.txt", base_hash: sha(encoder.encode("x")) }], []);
    expect(refused).toMatchObject({
      outcome: "refused",
      failures: [{ code: "BASE_CHANGED", path: "notes.txt", stored_hash: sha(notes) }]
    });
    expect(await text(projectId, "notes.txt")).toBe("cloud notes");
    const deleted = await send(projectId, false, [{ op: "delete_workspace_file", path: "notes.txt", base_hash: sha(notes) }], []);
    expect(deleted.outcome).toBe("committed");
    expect(await text(projectId, "notes.txt")).toBeNull();
    expect(await listRecoveryCopies(projectId)).toMatchObject([{ operation: "delete_workspace_file", blob_hash: sha(notes) }]);
    // An absent path counts as done.
    const again = await send(projectId, false, [{ op: "delete_workspace_file", path: "notes.txt", base_hash: sha(notes) }], []);
    expect(again.outcome).toBe("committed");
  });

  it("refuses a document file sent as a workspace file, and a put whose bytes were not staged", async () => {
    const projectId = id();
    const bytes = encoder.encode("{}");
    const refused = await send(
      projectId,
      true,
      [
        { op: "put_workspace_file", path: "a.workflow.json", hash: sha(bytes), size: bytes.byteLength, base_hash: null },
        { op: "put_workspace_file", path: "b.txt", hash: sha(encoder.encode("never sent")), size: 10, base_hash: null }
      ],
      [bytes]
    );
    expect(refused.outcome).toBe("refused");
    const codes = refused.outcome === "refused" ? refused.failures.map((f) => `${f.code}:${f.path}`) : [];
    expect(codes).toEqual(expect.arrayContaining(["PAYLOAD_INVALID:a.workflow.json", "FILE_NOT_STAGED:b.txt"]));
    expect(await listTransferPlacements(projectId)).toEqual([]);
  });

  it("leaves a placement that could not run in flux until the sweeper places it", async () => {
    const projectId = id();
    const assetId = id();
    const clip = encoder.encode("late clip");
    folderDown = true;
    const result = await send(
      projectId,
      true,
      [
        {
          op: "put_asset_file",
          asset_id: assetId,
          path: "clip.mp4",
          hash: sha(clip),
          size: clip.byteLength,
          base_hash: null,
          name: "clip.mp4",
          content_type: "video/mp4"
        }
      ],
      [clip]
    );
    expect(result.outcome).toBe("committed");
    expect(await pendingPlacementPaths(projectId)).toEqual(new Set(["clip.mp4"]));
    folderDown = false;
    // Too young for the sweeper.
    expect(await sweepTransferPlacements(server.storage)).toBe(0);
    expect(await sweepTransferPlacements(server.storage, new Date(Date.now() + 31_000))).toBe(1);
    expect(await text(projectId, "clip.mp4")).toBe("late clip");
    expect(await pendingPlacementPaths(projectId)).toEqual(new Set());
    expect((await Asset.get<Asset>(assetId))?.metadata).toMatchObject({ workspace_size: clip.byteLength });
  });

  it("retries a failed delete before placing a newer write at the same path", async () => {
    const { projectId, notes } = await published();
    const workspace = folders.get(projectId)!;
    const remove = vi.spyOn(workspace, "delete").mockRejectedValue(new Error("Delete unavailable"));
    const later = encoder.encode("new notes");

    expect(await send(projectId, false, [
      { op: "delete_workspace_file", path: "notes.txt", base_hash: sha(notes) }
    ], [])).toMatchObject({ outcome: "committed" });
    expect(await send(projectId, false, [
      { op: "put_workspace_file", path: "notes.txt", hash: sha(later), size: later.byteLength, base_hash: null },
      { op: "put_workspace_file", path: "other.txt", hash: sha(later), size: later.byteLength, base_hash: null }
    ], [later])).toMatchObject({ outcome: "committed" });

    expect(await text(projectId, "other.txt")).toBe("new notes");
    const notesBeforeSweep = await text(projectId, "notes.txt");
    remove.mockRestore();
    const swept = await sweepTransferPlacements(server.storage, new Date(Date.now() + 31_000));
    expect(await text(projectId, "notes.txt")).toBe("new notes");
    expect(notesBeforeSweep).toBe("cloud notes");
    expect(swept).toBe(2);
    expect(await listTransferPlacements(projectId)).toEqual([]);
  });

  it("orders successive commits of the same path within one millisecond", async () => {
    const projectId = id();
    const now = new Date();
    const file = { projectId, userId: OWNER, path: "notes.txt" };
    const older = { ...file, transferId: id(), hash: null };
    const newer = { ...file, transferId: id(), hash: sha(encoder.encode("new notes")) };
    for (const placement of [older, newer]) {
      await withTransaction(async () => {
        await lockProjectFiles(projectId);
        await addTransferPlacements([placement], now);
      });
    }

    const [first, second] = await listTransferPlacements(projectId);
    expect(Date.parse(second!.created_at)).toBeGreaterThan(Date.parse(first!.created_at));
    expect([first!.transfer_id, second!.transfer_id]).toEqual([older.transferId, newer.transferId]);
  });

  it("sets workspace_path and records fingerprint when replacing a cloud asset with null workspace_path", async () => {
    const { projectId } = await published();
    const oldBytes = encoder.encode("legacy bytes");
    const newBytes = encoder.encode("replacement bytes");
    const legacy = await Asset.create<Asset>({
      user_id: OWNER,
      project_id: projectId,
      parent_id: OWNER,
      name: "legacy.png",
      content_type: "image/png",
      workspace_path: null,
      size: oldBytes.byteLength,
      content_hash: sha(oldBytes)
    });

    const result = await send(
      projectId,
      false,
      [
        {
          op: "put_asset_file",
          asset_id: legacy.id,
          path: "media/legacy.png",
          hash: sha(newBytes),
          size: newBytes.byteLength,
          base_hash: sha(oldBytes),
          name: "legacy.png",
          content_type: "image/png"
        }
      ],
      [newBytes]
    );
    expect(result).toMatchObject({ outcome: "committed" });
    expect(await text(projectId, "media/legacy.png")).toBe("replacement bytes");

    const updated = await Asset.get<Asset>(legacy.id);
    expect(updated).toMatchObject({
      workspace_path: "media/legacy.png",
      content_hash: sha(newBytes),
      size: newBytes.byteLength
    });
    expect(updated?.metadata).toMatchObject({ workspace_size: newBytes.byteLength });
  });

  it("refuses planning and preserves existing cloud files without overwriting when reads fail transiently (ASTRA-PKG-CORE-3)", async () => {
    const objects = new Map<string, Uint8Array>();
    let failGet = false;
    const s3 = new S3StorageAdapter({
      bucket: "transfer-bucket",
      client: {
        async putObject(input) {
          if (input.ifNoneMatch === "*" && objects.has(input.key)) {
            throw new S3Error("PreconditionFailed", "exists", 412);
          }
          objects.set(input.key, new Uint8Array(input.body));
          return {};
        },
        async getObject(input) {
          if (failGet) {
            throw new S3Error("ServiceUnavailable", "S3 read outage", 503);
          }
          const body = objects.get(input.key);
          if (!body) throw new S3Error("NoSuchKey", "missing", 404);
          return { body: new Uint8Array(body) };
        },
        async headObject(input) {
          const body = objects.get(input.key);
          if (!body) throw new S3Error("NotFound", "Not Found", 404);
          return { contentLength: body.byteLength };
        },
        async deleteObject(input) {
          objects.delete(input.key);
        },
        async listObjectsV2() {
          return { contents: [], commonPrefixes: [], isTruncated: false };
        }
      }
    });

    const projectId = id();
    const s3Workspace = createWorkspace(s3, { prefix: `workspaces/${projectId}` });
    folders.set(projectId, s3Workspace);

    const original = encoder.encode("precious cloud content");
    const first = await send(
      projectId,
      true,
      [{ op: "put_workspace_file", path: "notes.txt", hash: sha(original), size: original.byteLength, base_hash: null }],
      [original]
    );
    expect(first.outcome).toBe("committed");
    expect(await text(projectId, "notes.txt")).toBe("precious cloud content");

    // 1) Planning must propagate indeterminate read errors instead of treating the path as absent.
    const next = encoder.encode("incoming update");
    failGet = true;
    await expect(
      send(
        projectId,
        false,
        [{ op: "put_workspace_file", path: "notes.txt", hash: sha(next), size: next.byteLength, base_hash: sha(original) }],
        [next]
      )
    ).rejects.toThrow(/S3 read outage/);
    failGet = false;
    expect(await text(projectId, "notes.txt")).toBe("precious cloud content");

    // 2) Placement must also fail and keep the placement pending if read fails transiently during place(),
    //    never overwriting the existing object without creating a recovery copy first.
    const transferId = id();
    const open = await openTransfer(server, OWNER, {
      transfer_id: transferId,
      project_id: projectId,
      first_publication: false,
      manifest: {
        project_name: "Files",
        operations: [],
        required_files: [],
        file_operations: [{ op: "put_workspace_file", path: "notes.txt", hash: sha(next), size: next.byteLength, base_hash: sha(original) }],
        device_name: "Studio Mac"
      }
    });
    if (open.needed_hashes.includes(sha(next))) {
      await stageTransferFile(server, OWNER, {
        transfer_id: transferId,
        hash: sha(next),
        size: next.byteLength,
        bytes: next
      });
    }
    // Fail only the placement read (after planning succeeds):
    const origReadStrict = (s3Workspace as unknown as { readStrict: (p: string) => Promise<Uint8Array | null> }).readStrict.bind(s3Workspace);
    let reads = 0;
    const readStrictSpy = vi
      .spyOn(s3Workspace as unknown as { readStrict: (p: string) => Promise<Uint8Array | null> }, "readStrict")
      .mockImplementation(async (p) => {
        reads += 1;
        // First read is during planFileOperations; second is during place().
        if (reads === 2) {
          throw new S3Error("ServiceUnavailable", "transient placement read failure", 503);
        }
        return origReadStrict(p);
      });

    const committed = await commitTransfer(server, OWNER, {
      transfer_id: transferId,
      attempt_id: id(),
      manifest: {
        project_name: "Files",
        operations: [],
        required_files: [],
        file_operations: [{ op: "put_workspace_file", path: "notes.txt", hash: sha(next), size: next.byteLength, base_hash: sha(original) }],
        device_name: "Studio Mac"
      },
      decisions: [],
      missing_files: [],
      payloads: []
    });
    expect(committed.outcome).toBe("committed");
    readStrictSpy.mockRestore();

    // Existing file must remain untouched and placement must remain pending.
    expect(await text(projectId, "notes.txt")).toBe("precious cloud content");
    expect(await listTransferPlacements(projectId)).toHaveLength(1);
    expect(await listRecoveryCopies(projectId)).toEqual([]);

    // Once reads recover, the sweeper creates the recovery copy BEFORE replacing the file.
    expect(await sweepTransferPlacements(server.storage, new Date(Date.now() + 31_000))).toBe(1);
    expect(await text(projectId, "notes.txt")).toBe("incoming update");
    expect(await listTransferPlacements(projectId)).toEqual([]);
    const copies = await listRecoveryCopies(projectId);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ workspace_path: "notes.txt", blob_hash: sha(original) });
    const recovered = await readBlob(server.storage, { projectId, hash: sha(original) });
    expect(recovered && decoder.decode(recovered)).toBe("precious cloud content");
  });

  it("uses conditional creation when destination is believed absent so concurrent writes are preserved (ASTRA-PKG-CORE-3)", async () => {
    const { projectId } = await published();
    const workspace = folders.get(projectId)!;
    const incoming = encoder.encode("incoming new file");
    const concurrent = encoder.encode("concurrently written file");

    const origWriteNew = workspace.writeNew.bind(workspace);
    const writeNewSpy = vi
      .spyOn(workspace, "writeNew")
      .mockImplementationOnce(async (p, data, ct, opts) => {
        // Another writer lands at the path before writeNew runs.
        await workspace.write(p, concurrent);
        return origWriteNew(p, data, ct, opts);
      });

    const result = await send(
      projectId,
      false,
      [{ op: "put_workspace_file", path: "fresh.txt", hash: sha(incoming), size: incoming.byteLength, base_hash: null }],
      [incoming]
    );
    expect(result.outcome).toBe("committed");
    expect(writeNewSpy).toHaveBeenCalledTimes(1);

    // Concurrent file was NOT overwritten without recovery; placement stayed pending.
    expect(await text(projectId, "fresh.txt")).toBe("concurrently written file");
    expect(await listTransferPlacements(projectId)).toHaveLength(1);

    // Retry via sweeper now sees the concurrent file, saves a recovery copy, then replaces.
    expect(await sweepTransferPlacements(server.storage, new Date(Date.now() + 31_000))).toBe(1);
    expect(await text(projectId, "fresh.txt")).toBe("incoming new file");
    expect(await listRecoveryCopies(projectId)).toMatchObject([
      { workspace_path: "fresh.txt", blob_hash: sha(concurrent) }
    ]);
  });

  it("keeps delete placement pending when workspace.delete returns false while the file still exists (ASTRA-PKG-CORE-7)", async () => {
    const { projectId, notes } = await published();
    const workspace = folders.get(projectId)!;
    const deleteSpy = vi.spyOn(workspace, "delete").mockResolvedValue(false);
    const later = encoder.encode("replacement after delete");

    expect(
      await send(
        projectId,
        false,
        [{ op: "delete_workspace_file", path: "notes.txt", base_hash: sha(notes) }],
        []
      )
    ).toMatchObject({ outcome: "committed" });

    // Even though workspace.delete returned false (without throwing), the file
    // still exists so the placement MUST remain pending and block newer writes at notes.txt.
    expect(await text(projectId, "notes.txt")).toBe("cloud notes");
    expect(await listTransferPlacements(projectId)).toHaveLength(1);

    expect(
      await send(
        projectId,
        false,
        [{ op: "put_workspace_file", path: "notes.txt", hash: sha(later), size: later.byteLength, base_hash: null }],
        [later]
      )
    ).toMatchObject({ outcome: "committed" });
    expect(await text(projectId, "notes.txt")).toBe("cloud notes");
    expect(await listTransferPlacements(projectId)).toHaveLength(2);

    // Once delete succeeds, the sweeper finishes both placements in order.
    deleteSpy.mockRestore();
    expect(await sweepTransferPlacements(server.storage, new Date(Date.now() + 31_000))).toBe(2);
    expect(await text(projectId, "notes.txt")).toBe("replacement after delete");
    expect(await listTransferPlacements(projectId)).toEqual([]);
  });

  it("ASTRA-R2-PKG-4: observed workspaces preserve strict reads and delete verification on simultaneous GET/HEAD outages", async () => {
    const { projectId } = await published();
    const objects = new Map<string, Uint8Array>();
    let failAll = false;
    const s3 = new S3StorageAdapter({
      bucket: "obs-transfer-bucket",
      client: {
        async putObject(input) {
          objects.set(input.key, new Uint8Array(input.body));
          return {};
        },
        async getObject(input) {
          if (failAll) throw new S3Error("ServiceUnavailable", "get outage", 503);
          const body = objects.get(input.key);
          if (!body) throw new S3Error("NoSuchKey", "missing", 404);
          return { body: new Uint8Array(body) };
        },
        async headObject(input) {
          if (failAll) throw new S3Error("ServiceUnavailable", "head outage", 503);
          const body = objects.get(input.key);
          if (!body) throw new S3Error("NotFound", "Not Found", 404);
          return { contentLength: body.byteLength };
        },
        async deleteObject(input) {
          objects.delete(input.key);
        },
        async listObjectsV2() {
          return {
            contents: [...objects.entries()].map(([key, body]) => ({
              key,
              size: body.byteLength,
              lastModified: new Date(1)
            })),
            commonPrefixes: [],
            isTruncated: false
          };
        }
      }
    });
    const observed = observeWorkspace(createWorkspace(s3), () => {});
    const original = encoder.encode("cloud-v1");
    await observed.write("notes.txt", original);
    folders.set(projectId, observed);

    // Simultaneous GET + HEAD failure must throw during planning, never treating notes.txt as absent.
    failAll = true;
    const next = encoder.encode("cloud-v2");
    await expect(
      send(
        projectId,
        false,
        [{ op: "put_workspace_file", path: "notes.txt", hash: sha(next), size: next.byteLength, base_hash: sha(original) }],
        [next]
      )
    ).rejects.toThrow(/get outage/);
    failAll = false;
    expect(await text(projectId, "notes.txt")).toBe("cloud-v1");
  });
});

