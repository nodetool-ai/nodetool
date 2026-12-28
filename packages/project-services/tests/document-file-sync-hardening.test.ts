/**
 * Regression tests for ASTRA-PKG-CORE-2: failed document reads must never be
 * treated as absent files and overwrite unseen external edits, and recreating
 * a genuinely absent recorded file must use an exclusive write.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Workflow,
  initTestDb,
  setWorkflowFileSync
} from "@nodetool-ai/models";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import {
  createLocalWorkspace,
  createWorkspace,
  setProjectFolderResolver,
  type ProjectFolderResolution,
  type Workspace
} from "@nodetool-ai/runtime";
import { S3Error, S3StorageAdapter } from "@nodetool-ai/storage";
import { documentFileSync } from "../src/document-file-sync.js";
import {
  setWorkflowFileNodeRegistry,
  workflowFileAdapter
} from "../src/workflow-file.js";

const USER = "owner";
const PROJECT = "proj-doc-sync";
const KNOWN_NODE = "nodetool.constant.String";

const registry = {
  availability: (type: string) =>
    type === KNOWN_NODE ? "executable" : "unknown",
  has: (type: string) => type === KNOWN_NODE,
  getMetadata: () => undefined,
  validateNode: () => []
} as unknown as NodeRegistry;

let root = "";

beforeEach(async () => {
  initTestDb();
  setWorkflowFileNodeRegistry(registry);
  root = await mkdtemp(join(tmpdir(), "nodetool-doc-sync-hardening-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setWorkflowFileSync(null);
  setProjectFolderResolver(null);
  setWorkflowFileNodeRegistry(null);
  await rm(root, { recursive: true, force: true });
});

describe("document-file-sync strict read and exclusive recreation (ASTRA-PKG-CORE-2)", () => {
  it("refuses to overwrite an externally edited local file that exceeds the configured read limit", async () => {
    const projectDir = join(root, PROJECT);
    const workspace = createLocalWorkspace(projectDir);
    setProjectFolderResolver(async (): Promise<ProjectFolderResolution> => ({
      ok: true,
      projectId: PROJECT,
      workspace
    }));
    const sync = documentFileSync(workflowFileAdapter);
    setWorkflowFileSync(sync);

    const wf = await Workflow.create<Workflow>({
      user_id: USER,
      project_id: PROJECT,
      name: "OversizedEdit",
      graph: { nodes: [], edges: [] }
    });
    expect(wf.file_path).toBe("Workflows/OversizedEdit.workflow.json");
    const absPath = join(projectDir, wf.file_path!);

    // Simulate an external edit that exceeds NODETOOL_MAX_UPLOAD_BYTES while
    // the database representation stays small.
    const externalEdit = JSON.stringify(
      {
        format: "nodetool.workflow",
        version: 1,
        id: wf.id,
        description: "x".repeat(4096),
        tags: [],
        run_mode: null,
        settings: {},
        graph: { nodes: [], edges: [] }
      },
      null,
      2
    );
    await writeFile(absPath, externalEdit, "utf8");
    vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "512");

    // Saving a smaller DB update must NOT overwrite the unreadable external edit.
    await wf.update({ description: "small db edit" });
    expect(await readFile(absPath, "utf8")).toBe(externalEdit);
  });

  it("refuses to overwrite an S3 document file when getObject fails transiently", async () => {
    const objects = new Map<string, Uint8Array>();
    let failGetObject = false;
    const putObject = vi.fn(async (input: { key: string; body: Uint8Array }) => {
      objects.set(input.key, new Uint8Array(input.body));
      return {};
    });
    const s3 = new S3StorageAdapter({
      bucket: "docs-bucket",
      client: {
        putObject,
        async getObject(input) {
          if (failGetObject) {
            throw new S3Error("ServiceUnavailable", "S3 temporarily down", 503);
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
    // Prime the conditional-write probe behavior (412 on second If-None-Match).
    const basePut = putObject.getMockImplementation()!;
    putObject.mockImplementation(async (input: { key: string; body: Uint8Array; ifNoneMatch?: string }) => {
      if (input.ifNoneMatch === "*" && objects.has(input.key)) {
        throw new S3Error("PreconditionFailed", "exists", 412);
      }
      return basePut(input);
    });

    const workspace = createWorkspace(s3, { prefix: `workspaces/${PROJECT}` });
    setProjectFolderResolver(async (): Promise<ProjectFolderResolution> => ({
      ok: true,
      projectId: PROJECT,
      workspace
    }));
    const sync = documentFileSync(workflowFileAdapter);
    setWorkflowFileSync(sync);

    const wf = await Workflow.create<Workflow>({
      user_id: USER,
      project_id: PROJECT,
      name: "CloudFlow",
      graph: { nodes: [], edges: [] }
    });
    expect(wf.file_path).toBe("Workflows/CloudFlow.workflow.json");
    const key = `workspaces/${PROJECT}/${wf.file_path!}`;
    const externalBytes = new TextEncoder().encode("external-cloud-edit-unseen");
    objects.set(key, externalBytes);

    putObject.mockClear();
    failGetObject = true;
    await wf.update({ description: "save while S3 getObject fails" });

    // putObject must NOT have been called, and the external edit must remain intact.
    expect(putObject).not.toHaveBeenCalled();
    expect(objects.get(key)).toEqual(externalBytes);
  });

  it("uses an exclusive write when recreating a genuinely absent recorded file", async () => {
    const projectDir = join(root, PROJECT);
    const workspace: Workspace = createLocalWorkspace(projectDir);
    setProjectFolderResolver(async (): Promise<ProjectFolderResolution> => ({
      ok: true,
      projectId: PROJECT,
      workspace
    }));
    const sync = documentFileSync(workflowFileAdapter);
    setWorkflowFileSync(sync);

    const wf = await Workflow.create<Workflow>({
      user_id: USER,
      project_id: PROJECT,
      name: "RecreatedRace",
      graph: { nodes: [], edges: [] }
    });
    expect(wf.file_path).toBe("Workflows/RecreatedRace.workflow.json");
    const absPath = join(projectDir, wf.file_path!);

    // Delete the recorded file so strict read genuinely confirms absence.
    await workspace.delete(wf.file_path!);

    // Simulate another writer recreating the file right as writeNew attempts
    // to recreate it.
    const concurrentContent = JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: wf.id,
      description: "concurrently recreated external edit",
      tags: [],
      run_mode: null,
      settings: {},
      graph: { nodes: [], edges: [] }
    });
    const origWriteNew = workspace.writeNew.bind(workspace);
    const writeNewSpy = vi
      .spyOn(workspace, "writeNew")
      .mockImplementation(async (p, data, ct, opts) => {
        await writeFile(absPath, concurrentContent, "utf8");
        return origWriteNew(p, data, ct, opts);
      });
    const writeSpy = vi.spyOn(workspace, "write");

    await wf.update({ description: "db update after file vanished" });

    expect(writeNewSpy).toHaveBeenCalledWith(
      wf.file_path,
      expect.any(String),
      "application/json"
    );
    expect(writeSpy).not.toHaveBeenCalled();
    expect(await readFile(absPath, "utf8")).toBe(concurrentContent);
  });
});
