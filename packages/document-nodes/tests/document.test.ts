import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  WorkspaceReservedPathError,
  createFakeContext,
  createLocalWorkspace,
  type ProcessingContext,
  type Workspace
} from "@nodetool-ai/runtime";

import {
  ListDocumentsNode,
  LoadDocumentFileNode,
  SaveDocumentNode
} from "@nodetool-ai/document-nodes";

const originalHome = process.env.HOME;
const originalProfile = process.env.NODETOOL_NODE_PROFILE;
const originalNodeEnv = process.env.NODETOOL_ENV;
afterEach(() => {
  process.env.HOME = originalHome;
  if (originalProfile === undefined) {
    delete process.env.NODETOOL_NODE_PROFILE;
  } else {
    process.env.NODETOOL_NODE_PROFILE = originalProfile;
  }
  if (originalNodeEnv === undefined) {
    delete process.env.NODETOOL_ENV;
  } else {
    process.env.NODETOOL_ENV = originalNodeEnv;
  }
});

describe("ListDocumentsNode with an empty prop bag", () => {
  it("expands the `~` folder default instead of scanning a literal `~`", async () => {
    const home = await mkdtemp(join(tmpdir(), "listdocs-home-"));
    try {
      await writeFile(join(home, "note.md"), "hello");
      process.env.HOME = home;

      const node = new ListDocumentsNode();
      const { documents } = await node.process();

      expect(documents).toEqual([{ uri: `file://${join(home, "note.md")}` }]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("SaveDocument resolves asset refs", () => {
  const ASSET_ID = "7a5835f86af44d878e875730d37b05ca";
  const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  const assetContext = {
    resolveAssetBytes: async (uri: string) => ({
      bytes: uri === `asset://${ASSET_ID}` ? PDF : null,
      attempts: []
    })
  } as unknown as ProcessingContext;

  it.each([
    ["an asset:// uri", { uri: `asset://${ASSET_ID}`, asset_id: ASSET_ID }],
    ["only an asset_id", { uri: "", asset_id: ASSET_ID }]
  ])("writes the bytes behind %s", async (_label, ref) => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-save-doc-"));
    try {
      const node = new SaveDocumentNode();
      node.assign({
        document: { type: "document", ...ref },
        folder: { type: "folder", uri: dir },
        filename: "doc.pdf",
        save_to_workspace: false
      });
      const result = await node.process(assetContext);
      expect(new Uint8Array(await readFile(String(result.path)))).toEqual(PDF);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("SaveDocument writes into a target document", () => {
  const TARGET = "0123456789abcdef0123456789abcdef";

  function targetContext() {
    const writes: Array<Record<string, unknown>> = [];
    const context = {
      jobId: "job1",
      workflowId: "wf1",
      writeTextDocument: async (args: Record<string, unknown>) => {
        writes.push(args);
        return { id: TARGET, content_type: "text/markdown", name: "notes.md", metadata: null };
      },
      resolveAssetBytes: async () => ({
        bytes: new TextEncoder().encode("# From a document"),
        attempts: []
      })
    } as unknown as ProcessingContext;
    return { context, writes };
  }

  it("appends Markdown text with the run as the version cause", async () => {
    const { context, writes } = targetContext();
    const node = new SaveDocumentNode();
    node.assign({
      __node_id: "save1",
      text: "New paragraph",
      target: { type: "document", uri: `asset://${TARGET}` },
      mode: "append"
    });
    const result = await node.process(context);
    expect(result.output).toEqual({ type: "document", uri: `asset://${TARGET}`, asset_id: TARGET });
    expect(result.path).toBe(`asset://${TARGET}`);
    expect(writes).toEqual([
      {
        assetId: TARGET,
        content: "New paragraph",
        mode: "append",
        causeId: "job1",
        provenance: { workflowId: "wf1", nodeId: "save1", jobId: "job1" }
      }
    ]);
  });

  it("replaces the target with the text of a document input", async () => {
    const { context, writes } = targetContext();
    const node = new SaveDocumentNode();
    node.assign({
      document: { type: "document", asset_id: "other" },
      target: { type: "document", asset_id: TARGET }
    });
    await node.process(context);
    expect(writes[0]).toMatchObject({ content: "# From a document", mode: "replace" });
  });

  it("handles null document.data when writing to a target document", async () => {
    const { context, writes } = targetContext();
    const node = new SaveDocumentNode();
    node.assign({
      document: { type: "document", uri: "", asset_id: "other", data: null },
      target: { type: "document", asset_id: TARGET }
    });
    await node.process(context);
    expect(writes[0]).toMatchObject({ content: "# From a document", mode: "replace" });
  });

  it("refuses a PDF as content", async () => {
    const { context } = targetContext();
    const node = new SaveDocumentNode();
    node.assign({
      document: { type: "document", data: Buffer.from("%PDF-1.7").toString("base64") },
      target: { type: "document", asset_id: TARGET }
    });
    await expect(node.process(context)).rejects.toThrow("binary document");
  });
});

describe("document nodes read project paths (R23, R24)", () => {
  async function projectContext() {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-project-docs-"));
    const workspace = createLocalWorkspace(dir);
    await workspace.write("notes/plan.md", new TextEncoder().encode("# Plan"));
    await workspace.write("notes/draft.md", new TextEncoder().encode("draft"));
    await workspace.write("notes/image.png", new Uint8Array([1, 2, 3]));
    const context = {
      workspace,
      findProjectAsset: async (path: string) =>
        path === "notes/plan.md" ? { id: "planasset" } : null
    } as unknown as ProcessingContext;
    return { dir, context };
  }

  it("lists a project folder with asset ids where rows exist and skips binary files", async () => {
    const { dir, context } = await projectContext();
    try {
      await context.workspace!.write("notes/report.pdf", new TextEncoder().encode("%PDF-1.7"));
      await context.workspace!.write("notes/brief.docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
      const node = new ListDocumentsNode();
      node.assign({ folder: "notes", pattern: "*" });
      const { documents } = await node.process(context);
      expect(documents).toEqual([
        { type: "document", uri: context.workspace!.uri("notes/draft.md") },
        { type: "document", uri: "asset://planasset", asset_id: "planasset" }
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("loads a project document by its relative path", async () => {
    const { dir, context } = await projectContext();
    try {
      const node = new LoadDocumentFileNode();
      node.assign({ path: "notes/plan.md" });
      const { output } = await node.process(context);
      expect(output).toMatchObject({ uri: "asset://planasset", asset_id: "planasset" });
      expect(Buffer.from(output.data, "base64").toString()).toBe("# Plan");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("SaveDocument null data, asset refs, virtual workspace URIs, and filenames", () => {
  it("handles its own default document (data: null) without throwing TypeError", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-save-null-data-"));
    try {
      const node = new SaveDocumentNode();
      node.assign({
        folder: dir,
        filename: "empty.txt",
        save_to_workspace: false
      });
      const result = await node.process();
      expect(await readFile(result.path, "utf8")).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resolves an asset ref when document.data is explicitly null", async () => {
    const ASSET_ID = "abcdef0123456789abcdef0123456789";
    const dir = await mkdtemp(join(tmpdir(), "nodetool-save-null-asset-"));
    try {
      const context = {
        resolveAssetBytes: async (uri: string) => ({
          bytes: uri === `asset://${ASSET_ID}` ? new TextEncoder().encode("from-asset") : null,
          attempts: []
        })
      } as unknown as ProcessingContext;
      const node = new SaveDocumentNode();
      node.assign({
        document: { type: "document", uri: `asset://${ASSET_ID}`, asset_id: ASSET_ID, data: null },
        folder: dir,
        filename: "asset.txt",
        save_to_workspace: false
      });
      const result = await node.process(context);
      expect(await readFile(result.path, "utf8")).toBe("from-asset");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves persisted asset_id and asset:// URI on workspace saves", async () => {
    const fake = createFakeContext();
    try {
      const node = new SaveDocumentNode();
      node.assign({
        text: "saved content",
        save_to_workspace: true,
        filename: "report.md"
      });
      const result = await node.process(fake.context);
      expect(result.output.asset_id).toBeTruthy();
      expect(result.output.uri).toBe(`asset://${result.output.asset_id}`);
      expect(result.output.type).toBe("document");
    } finally {
      fake.cleanup();
    }
  });

  it("emits workspace.uri(key) instead of file://<key> on virtual workspace saves without an asset host", async () => {
    const fake = createFakeContext();
    try {
      const virtualWorkspace = fake.context.workspace!;
      expect(virtualWorkspace.localDir).toBeNull();
      const noAssetContext = {
        workspace: virtualWorkspace,
        hasModelInterface: () => false
      } as unknown as ProcessingContext;

      const node = new SaveDocumentNode();
      node.assign({
        text: "cloud body",
        save_to_workspace: true,
        filename: "notes.md"
      });
      const result = await node.process(noAssetContext);
      expect(result.path).toBe("notes.md");
      expect(result.output).toEqual({
        type: "document",
        uri: virtualWorkspace.uri("notes.md"),
        asset_id: null
      });
      expect(result.output.uri.startsWith("file://")).toBe(false);
    } finally {
      fake.cleanup();
    }
  });

  it("expands strftime tokens and falls back on whitespace-only filenames", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-save-strftime-"));
    try {
      const dated = new SaveDocumentNode();
      dated.assign({
        text: "dated",
        folder: dir,
        filename: "note_%Y-%m-%d_%H-%M-%S.md",
        save_to_workspace: false
      });
      const datedResult = await dated.process();
      expect(basename(datedResult.path)).toMatch(
        /^note_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.md$/
      );

      const blank = new SaveDocumentNode();
      blank.assign({
        text: "blank",
        folder: dir,
        filename: "   ",
        save_to_workspace: false
      });
      const blankResult = await blank.process();
      expect(basename(blankResult.path)).toBe("document.txt");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("documentRefBytes cloud-profile and workspace containment", () => {
  it("refuses host file:// and absolute paths under cloud profile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-cloud-ref-"));
    try {
      const secretPath = join(dir, "secret.txt");
      await writeFile(secretPath, "top-secret");
      process.env.NODETOOL_NODE_PROFILE = "cloud";

      const fake = createFakeContext();
      try {
        for (const uri of [secretPath, pathToFileURL(secretPath).href]) {
          const node = new SaveDocumentNode();
          node.assign({
            document: { type: "document", uri, data: null },
            save_to_workspace: true,
            filename: "exfil.txt"
          });
          await expect(node.process(fake.context)).rejects.toThrow("cannot read document");
        }
      } finally {
        fake.cleanup();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses host file:// and absolute paths in a virtual workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-virtual-ref-"));
    const fake = createFakeContext();
    try {
      const secretPath = join(dir, "secret.txt");
      await writeFile(secretPath, "host-secret");
      for (const uri of [secretPath, pathToFileURL(secretPath).href]) {
        const node = new SaveDocumentNode();
        node.assign({
          document: { type: "document", uri, data: null },
          save_to_workspace: true,
          filename: "exfil.txt"
        });
        await expect(node.process(fake.context)).rejects.toThrow("cannot read document");
      }
    } finally {
      fake.cleanup();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads project-relative document URIs through workspace.read and enforces containment", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-rel-ref-"));
    try {
      await mkdir(join(dir, ".nodetool"), { recursive: true });
      await writeFile(join(dir, ".nodetool", "project.json"), "manifest");
      await mkdir(join(dir, "projects", "other", ".nodetool"), { recursive: true });
      await writeFile(join(dir, "projects", "other", "secret.md"), "theirs");

      const workspace = createLocalWorkspace(dir);
      await workspace.write("notes/source.md", new TextEncoder().encode("project-body"));
      // Deliberately omit workspaceDir to ensure containment uses workspace.localDir.
      const context = { workspace } as unknown as ProcessingContext;

      const ok = new SaveDocumentNode();
      ok.assign({
        document: { type: "document", uri: "notes/source.md", data: null },
        save_to_workspace: true,
        filename: "copy.md"
      });
      const res = await ok.process(context);
      expect(await readFile(res.path, "utf8")).toBe("project-body");

      for (const badUri of [
        ".nodetool/project.json",
        "projects/other/secret.md",
        join(dir, ".nodetool", "project.json"),
        pathToFileURL(join(dir, "projects", "other", "secret.md")).href
      ]) {
        const blocked = new SaveDocumentNode();
        blocked.assign({
          document: { type: "document", uri: badUri, data: null },
          save_to_workspace: true,
          filename: "bad.md"
        });
        await expect(blocked.process(context)).rejects.toThrow(WorkspaceReservedPathError);
      }

      const missing = new SaveDocumentNode();
      missing.assign({
        document: { type: "document", uri: "package.json", data: null },
        save_to_workspace: true,
        filename: "cwd.md"
      });
      await expect(missing.process(context)).rejects.toThrow("cannot read document");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("LoadDocumentFileNode and ListDocumentsNode containment and URI decoding", () => {
  it("refuses host paths and cwd fallbacks in virtual workspaces", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-virtual-io-"));
    const fake = createFakeContext();
    try {
      const hostFile = join(dir, "host.md");
      await writeFile(hostFile, "host-only");
      const virtualWorkspace = fake.context.workspace!;
      await virtualWorkspace.write("notes/cloud.md", new TextEncoder().encode("cloud-doc"));

      const loadHost = new LoadDocumentFileNode();
      loadHost.assign({ path: hostFile });
      await expect(loadHost.process(fake.context)).rejects.toThrow("cloud workspace");

      const loadMissingRel = new LoadDocumentFileNode();
      loadMissingRel.assign({ path: "package.json" });
      await expect(loadMissingRel.process(fake.context)).rejects.toThrow(
        "was not found in the workspace"
      );

      const loadCloud = new LoadDocumentFileNode();
      loadCloud.assign({ path: "notes/cloud.md" });
      const loaded = await loadCloud.process(fake.context);
      expect(Buffer.from(loaded.output.data, "base64").toString("utf8")).toBe("cloud-doc");

      const listHome = new ListDocumentsNode();
      listHome.assign({ folder: "~" });
      await expect(listHome.process(fake.context)).rejects.toThrow("cloud workspace");

      const listHost = new ListDocumentsNode();
      listHost.assign({ folder: dir });
      await expect(listHost.process(fake.context)).rejects.toThrow("cloud workspace");

      const listCloud = new ListDocumentsNode();
      listCloud.assign({ folder: "notes" });
      const listed = await listCloud.process(fake.context);
      expect(listed.documents).toHaveLength(1);
      expect(listed.documents[0]?.uri).toBe(virtualWorkspace.uri("notes/cloud.md"));
    } finally {
      fake.cleanup();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not fall back to process.cwd() on missing project-relative paths in local workspaces", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-local-cwd-"));
    try {
      const context = { workspace: createLocalWorkspace(dir) } as unknown as ProcessingContext;
      const node = new LoadDocumentFileNode();
      node.assign({ path: "package.json" });
      await expect(node.process(context)).rejects.toThrow("was not found in the workspace");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("enforces .nodetool/ and nested-project containment for LoadDocumentFile and ListDocuments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-containment-"));
    try {
      await mkdir(join(dir, ".nodetool"), { recursive: true });
      await writeFile(join(dir, ".nodetool", "hidden.md"), "reserved");
      await mkdir(join(dir, "projects", "nested", ".nodetool"), { recursive: true });
      await writeFile(join(dir, "projects", "nested", "theirs.md"), "nested");
      await writeFile(join(dir, "mine.md"), "mine");
      await symlink(join(dir, ".nodetool", "hidden.md"), join(dir, "link-reserved.md"));

      const workspace: Workspace = createLocalWorkspace(dir);
      const context = { workspace } as unknown as ProcessingContext;

      for (const badPath of [
        join(dir, ".nodetool", "hidden.md"),
        pathToFileURL(join(dir, ".nodetool", "hidden.md")).href,
        join(dir, "projects", "nested", "theirs.md"),
        ".nodetool/hidden.md",
        "projects/nested/theirs.md"
      ]) {
        const loader = new LoadDocumentFileNode();
        loader.assign({ path: badPath });
        await expect(loader.process(context)).rejects.toThrow(WorkspaceReservedPathError);
      }

      for (const badFolder of [
        join(dir, ".nodetool"),
        pathToFileURL(join(dir, ".nodetool")).href,
        join(dir, "projects", "nested")
      ]) {
        const lister = new ListDocumentsNode();
        lister.assign({ folder: badFolder });
        await expect(lister.process(context)).rejects.toThrow(WorkspaceReservedPathError);
      }

      const rootLister = new ListDocumentsNode();
      rootLister.assign({ folder: dir, recursive: true });
      const { documents } = await rootLister.process(context);
      expect(documents).toEqual([{ uri: `file://${join(dir, "mine.md")}` }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("decodes percent-encoded file:// URIs in LoadDocumentFile, SaveDocument, and ListDocuments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-pct-uri-"));
    try {
      const subDir = join(dir, "my folder");
      await mkdir(subDir, { recursive: true });
      const spacedFile = join(subDir, "hello world 100%.md");
      await writeFile(spacedFile, "percent-decoded");

      const loadNode = new LoadDocumentFileNode();
      loadNode.assign({ path: pathToFileURL(spacedFile).href });
      const loaded = await loadNode.process();
      expect(Buffer.from(loaded.output.data, "base64").toString("utf8")).toBe(
        "percent-decoded"
      );

      const listNode = new ListDocumentsNode();
      listNode.assign({ folder: pathToFileURL(subDir).href, pattern: "*.md" });
      const listed = await listNode.process();
      expect(listed.documents).toEqual([{ uri: `file://${spacedFile}` }]);

      const outFile = join(subDir, "saved copy.md");
      const saveNode = new SaveDocumentNode();
      saveNode.assign({
        document: { type: "document", uri: pathToFileURL(spacedFile).href, data: null },
        save_to_workspace: false
      });
      saveNode.path = pathToFileURL(outFile).href;
      await saveNode.process();
      expect(await readFile(outFile, "utf8")).toBe("percent-decoded");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("ListDocumentsNode wildcard '?' matching", () => {
  it("treats '?' as a single-character wildcard without throwing SyntaxError", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-glob-q-"));
    try {
      await writeFile(join(dir, "a.md"), "a");
      await writeFile(join(dir, "ab.md"), "ab");
      await writeFile(join(dir, "do.md"), "do");
      await writeFile(join(dir, "doc.md"), "doc");
      await writeFile(join(dir, "doc1.md"), "doc1");
      await writeFile(join(dir, "doc12.md"), "doc12");

      const single = new ListDocumentsNode();
      single.assign({ folder: dir, pattern: "?.md" });
      const singleRes = await single.process();
      expect(singleRes.documents.map((d) => basename(d.uri))).toEqual(["a.md"]);

      const prefixed = new ListDocumentsNode();
      prefixed.assign({ folder: dir, pattern: "?*.md" });
      const prefixedRes = await prefixed.process();
      expect(prefixedRes.documents.map((d) => basename(d.uri)).sort()).toEqual([
        "a.md",
        "ab.md",
        "do.md",
        "doc.md",
        "doc1.md",
        "doc12.md"
      ]);

      const inline = new ListDocumentsNode();
      inline.assign({ folder: dir, pattern: "doc?.md" });
      const inlineRes = await inline.process();
      expect(inlineRes.documents.map((d) => basename(d.uri))).toEqual(["doc1.md"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

