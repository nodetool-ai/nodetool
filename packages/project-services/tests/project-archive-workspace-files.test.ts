/**
 * Regression tests for ASTRA-PKG-CORE-4: project archive exports must never
 * silently omit unreadable workspace files, must stream local workspace files
 * even above NODETOOL_MAX_UPLOAD_BYTES, and must check known sizes before reading.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { Project, Workspace, initTestDb } from "@nodetool-ai/models";
import {
  createLocalWorkspace,
  createWorkspace,
  observeWorkspace,
  type Workspace as RuntimeWorkspace
} from "@nodetool-ai/runtime";
import {
  InMemoryStorageAdapter,
  S3Error,
  S3StorageAdapter
} from "@nodetool-ai/storage";
import {
  importProjectArchive,
  writeProjectArchive,
  type OpenWorkspace,
  type ProjectArchiveManifest
} from "../src/project-archive.js";
import {
  collectZip,
  MAX_ZIP_ENTRY_BYTES,
  ZipStreamWriter
} from "../src/zip-stream.js";

const OWNER = "archive-owner";
let root = "";

beforeEach(async () => {
  initTestDb();
  root = await mkdtemp(join(tmpdir(), "nodetool-archive-ws-files-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function seedProjectWithWorkspace(path: string): Promise<{
  project: Project;
  wsRow: Workspace;
}> {
  const project = (await Project.insertNew({
    user_id: OWNER,
    name: "Archive Test",
    kind: "project"
  }))!;
  const wsRow = await Workspace.create<Workspace>({
    user_id: OWNER,
    project_id: project.id,
    name: "Folder",
    path
  });
  return { project, wsRow };
}

describe("writeProjectArchive workspace file handling (ASTRA-PKG-CORE-4)", () => {
  it("streams local workspace files above NODETOOL_MAX_UPLOAD_BYTES instead of silently omitting them", async () => {
    const wsDir = join(root, "local-ws");
    const localWs = createLocalWorkspace(wsDir);
    const payload = new Uint8Array(1024).fill(0x41);
    await localWs.write("media/large.bin", payload);

    const { project, wsRow } = await seedProjectWithWorkspace(wsDir);
    // Lower the local buffer read limit below the file's size so workspace.read()
    // would return null, while streaming LocalFileSource still archives it.
    vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "256");

    let manifest: ProjectArchiveManifest | undefined;
    const openWorkspace: OpenWorkspace = () => createLocalWorkspace(wsDir);
    const zipBytes = await collectZip(async (writer) => {
      manifest = await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace
        },
        writer
      );
    });

    expect(manifest).toBeDefined();
    expect(manifest!.skipped).toEqual([]);
    expect(manifest!.workspace_files).toHaveLength(1);
    expect(manifest!.workspace_files[0]).toMatchObject({
      workspace_id: wsRow.id,
      path: "media/large.bin",
      bytes: 1024
    });

    const entries = unzipSync(zipBytes);
    expect(entries[`workspaces/${wsRow.id}/media/large.bin`]).toEqual(payload);
  });

  it("records a workspace_file skip entry when a cloud workspace file fails to read", async () => {
    const objects = new Map<string, Uint8Array>([
      ["ok.txt", new TextEncoder().encode("readable")],
      ["broken.bin", new TextEncoder().encode("exists-but-unreadable")]
    ]);
    const s3 = new S3StorageAdapter({
      bucket: "export-bucket",
      client: {
        async putObject(input) {
          objects.set(input.key, new Uint8Array(input.body));
          return {};
        },
        async getObject(input) {
          if (input.key === "broken.bin") {
            throw new S3Error("ServiceUnavailable", "storage read error", 503);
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

    const { project, wsRow } = await seedProjectWithWorkspace("s3://export-bucket");
    const openWorkspace: OpenWorkspace = () => createWorkspace(s3);

    let manifest: ProjectArchiveManifest | undefined;
    await collectZip(async (writer) => {
      manifest = await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace
        },
        writer
      );
    });

    expect(manifest!.workspace_files.map((f) => f.path)).toEqual(["ok.txt"]);
    expect(manifest!.skipped).toContainEqual({
      kind: "workspace_file",
      id: `${wsRow.id}/broken.bin`,
      reason: expect.stringContaining("storage read error")
    });
  });

  it("checks known file size before reading and skips entries larger than 4 GiB without calling read", async () => {
    const readSpy = vi.fn(async () => null);
    const fakeWs = {
      localDir: null,
      list: vi.fn(async () => [
        {
          path: "huge.mov",
          name: "huge.mov",
          size: MAX_ZIP_ENTRY_BYTES + 1,
          modifiedAt: 0,
          isDirectory: false
        }
      ]),
      read: readSpy,
      stat: vi.fn(async () => null)
    } as unknown as RuntimeWorkspace;

    const { project, wsRow } = await seedProjectWithWorkspace("virtual://ws");
    let manifest: ProjectArchiveManifest | undefined;
    await collectZip(async (writer) => {
      manifest = await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace: () => fakeWs
        },
        writer
      );
    });

    expect(readSpy).not.toHaveBeenCalled();
    expect(manifest!.skipped).toContainEqual({
      kind: "workspace_file",
      id: `${wsRow.id}/huge.mov`,
      reason: "Larger than 4 GiB"
    });
  });

  it("records a workspace_file skip entry if a listed local file disappears before archiving", async () => {
    const wsDir = join(root, "vanish-ws");
    const localWs = createLocalWorkspace(wsDir);
    await localWs.write("keep.txt", "kept");
    await writeFile(join(wsDir, "vanished.txt"), "temp");

    const origList = localWs.list.bind(localWs);
    vi.spyOn(localWs, "list").mockImplementation(async (p, opts) => {
      const entries = await origList(p, opts);
      // Remove vanished.txt right after list() returns it.
      await rm(join(wsDir, "vanished.txt"), { force: true });
      return entries;
    });

    const { project, wsRow } = await seedProjectWithWorkspace(wsDir);
    let manifest: ProjectArchiveManifest | undefined;
    await collectZip(async (writer) => {
      manifest = await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace: () => localWs
        },
        writer
      );
    });

    expect(manifest!.workspace_files.map((f) => f.path)).toEqual(["keep.txt"]);
    expect(manifest!.skipped).toContainEqual({
      kind: "workspace_file",
      id: `${wsRow.id}/vanished.txt`,
      reason: expect.stringContaining("Read failed:")
    });
  });

  it("ASTRA-R2-PKG-4: observed virtual workspaces propagate simultaneous GET and HEAD failures", async () => {
    const s3 = new S3StorageAdapter({
      bucket: "obs-bucket",
      client: {
        async putObject() {
          return {};
        },
        async getObject() {
          throw new S3Error("ServiceUnavailable", "get 503", 503);
        },
        async headObject() {
          throw new S3Error("ServiceUnavailable", "head 503", 503);
        },
        async deleteObject() {},
        async listObjectsV2() {
          return {
            contents: [{ key: "broken.txt", size: 5, lastModified: new Date(1) }],
            commonPrefixes: [],
            isTruncated: false
          };
        }
      }
    });

    const { project, wsRow } = await seedProjectWithWorkspace("s3://obs-bucket");
    const observed = observeWorkspace(createWorkspace(s3), () => {});

    let manifest: ProjectArchiveManifest | undefined;
    await collectZip(async (writer) => {
      manifest = await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace: () => observed
        },
        writer
      );
    });

    expect(manifest!.workspace_files).toEqual([]);
    expect(manifest!.skipped).toContainEqual({
      kind: "workspace_file",
      id: `${wsRow.id}/broken.txt`,
      reason: expect.stringContaining("get 503")
    });
  });

  it("ASTRA-R2-PKG-11: single-pass streaming keeps manifest sha256 and size consistent with ZIP bytes even if file mutates", async () => {
    const wsDir = join(root, "mutate-ws");
    const localWs = createLocalWorkspace(wsDir);
    await localWs.write("mutable.txt", "version-A");

    const { project } = await seedProjectWithWorkspace(wsDir);
    const chunks: Uint8Array[] = [];
    const writer = new ZipStreamWriter(async (c) => {
      chunks.push(c);
    });
    const origAdd = writer.add.bind(writer);
    vi.spyOn(writer, "add").mockImplementation(async (name, source, opts) => {
      if (name.endsWith("mutable.txt")) {
        // Replace file on disk right before writer.add opens it.
        await writeFile(join(wsDir, "mutable.txt"), "version-B-longer-payload");
      }
      return origAdd(name, source, opts);
    });

    const manifest = await writeProjectArchive(
      {
        userId: OWNER,
        projectId: project.id,
        storage: new InMemoryStorageAdapter(),
        openWorkspace: () => createLocalWorkspace(wsDir)
      },
      writer
    );
    await writer.finish();

    const zipBytes = new Uint8Array(Buffer.concat(chunks));
    const importedDir = join(root, "imported-mutate");
    const imported = await importProjectArchive(zipBytes, {
      userId: OWNER,
      storage: new InMemoryStorageAdapter(),
      openWorkspace: (row) => createLocalWorkspace(row.path),
      workspacePath: () => importedDir
    });
    expect(imported.checksumMismatches).toEqual([]);
    expect(manifest.workspace_files[0]!.bytes).toBe(
      Buffer.byteLength("version-B-longer-payload")
    );
  });

  it("ASTRA-R2-PKG-12: oversized local exports round-trip through importProjectArchive under the same NODETOOL_MAX_UPLOAD_BYTES limit", async () => {
    const wsDir = join(root, "roundtrip-ws");
    const localWs = createLocalWorkspace(wsDir);
    const payload = new Uint8Array(1024).fill(0x5a);
    await localWs.write("media/large.bin", payload);

    const { project } = await seedProjectWithWorkspace(wsDir);
    vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "256");

    const zipBytes = await collectZip(async (writer) => {
      await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace: () => createLocalWorkspace(wsDir)
        },
        writer
      );
    });

    const importedDir = join(root, "roundtrip-imported");
    const result = await importProjectArchive(zipBytes, {
      userId: OWNER,
      storage: new InMemoryStorageAdapter(),
      openWorkspace: (row) => createLocalWorkspace(row.path),
      workspacePath: () => importedDir
    });
    expect(result.checksumMismatches).toEqual([]);
    expect(result.missing).toEqual([]);
    const restoredPath = join(importedDir, "media", "large.bin");
    const { readFile } = await import("node:fs/promises");
    const restoredBytes = new Uint8Array(await readFile(restoredPath));
    expect(restoredBytes).toEqual(payload);
  });

  it("ASTRA-R2-PKG-13: excludes temp and final export archive paths located inside the project folder", async () => {
    const wsDir = join(root, "self-export-ws");
    const localWs = createLocalWorkspace(wsDir);
    await localWs.write("real.txt", "keep-me");
    const tempArchive = join(wsDir, ".backup.nodetool-project.123.tmp");
    const finalArchive = join(wsDir, "backup.nodetool-project");
    await writeFile(tempArchive, "partial-temp-zip");
    await writeFile(finalArchive, "previous-zip");

    const { project } = await seedProjectWithWorkspace(wsDir);
    let manifest: ProjectArchiveManifest | undefined;
    await collectZip(async (writer) => {
      manifest = await writeProjectArchive(
        {
          userId: OWNER,
          projectId: project.id,
          storage: new InMemoryStorageAdapter(),
          openWorkspace: () => createLocalWorkspace(wsDir),
          excludeLocalPaths: [tempArchive, finalArchive]
        },
        writer
      );
    });

    expect(manifest!.workspace_files.map((f) => f.path)).toEqual(["real.txt"]);
    expect(manifest!.skipped).toEqual([]);
  });
});
