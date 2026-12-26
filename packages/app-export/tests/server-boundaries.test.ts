import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, parse } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import { LoadCSVAssetsNode, LoadTextAssetsNode, SaveTextNode, SaveDocumentNode, SaveImageNode } from "@nodetool-ai/base-nodes";
import { ProcessingContext } from "@nodetool-ai/runtime";
// Load the native runtime before test deadlines start; cold package imports
// can consume the execution budget when CI runs package suites concurrently.
// @ts-expect-error Template modules run as plain ESM.
import { createRunner } from "../template/server/runner.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { createNodeInputBoundary, existingPath, guardExecutor } from "../template/server/input-boundary.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { createInputResolver } from "../template/server/media.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { createLocalStore } from "../template/server/store.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { applyPropertyOverrides } from "../template/server/properties.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { observeSessionCancellation } from "../template/server/lifecycle.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { storageResponseHeaders } from "../template/server/storage-policy.mjs";
// @ts-expect-error Template modules run as plain ESM.
import { decodeRelativePath, parseRequestUrl, serveContainedFile } from "../template/server/http-files.mjs";
import { createRuntimeStore } from "../template/src/runtime/store.js";
import { collectPropertyOverrides } from "../template/src/runtime/useAppRuntime.js";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { getAssetFileName } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "export-boundary-"));
  roots.push(root);
  const storage = new FileStorageAdapter(join(root, "storage"));
  await mkdir(storage.rootDir, { recursive: true });
  return { root, storage };
}

test("HTTP media inputs reject host paths and preserve uploaded and remote media", async () => {
  const { storage } = await fixture();
  const resolve = createInputResolver(storage);
  for (const uri of ["file:///etc/passwd", ".env", "/etc/passwd", "../credentials", "/api/storage/%2e%2e/credentials"]) {
    expect(() => resolve({ document: { type: "document", uri } })).toThrow();
  }
  expect(resolve({ document: { uri: "/api/storage/uploads/document.txt" } })).toEqual({ document: { uri: pathToFileURL(join(storage.rootDir, "uploads/document.txt")).href } });
  expect(resolve({ image: { uri: "https://example.com/image.png" } })).toEqual({ image: { uri: "https://example.com/image.png" } });
});

test("native readers stay in storage even for plain paths and symlinks", async () => {
  const { root, storage } = await fixture();
  await writeFile(join(root, ".env"), "fixture secret");
  await storage.store("document.txt", Buffer.from("uploaded"), "text/plain");
  const escapePath = process.platform === "win32" ? "escape/.env" : "escape";
  await symlink(process.platform === "win32" ? root : join(root, ".env"), join(storage.rootDir, "escape"), process.platform === "win32" ? "junction" : "file");
  const boundary = createNodeInputBoundary([storage.rootDir]);
  const metadata = { properties: [{ name: "path" }] };
  const guarded = guardExecutor({ process: async (inputs: { path: string }) => inputs }, metadata, boundary);
  expect(await guarded.process({ path: ".env" })).toEqual({ path: join(storage.rootDir, ".env") });
  expect(await guarded.process({ path: "document.txt" })).toEqual({ path: join(storage.rootDir, "document.txt") });
  for (const path of [join(root, ".env"), "../.env", escapePath, pathToFileURL(join(root, ".env")).href]) {
    await expect(guarded.process({ path })).rejects.toThrow("storage");
  }
  const reader = guardExecutor({ process: async (inputs: { path: string }) => readFile(inputs.path, "utf8") }, metadata, boundary);
  expect(await reader.process({ path: "document.txt" })).toBe("uploaded");
  await expect(reader.process({ path: ".env" })).rejects.toMatchObject({ code: "ENOENT" });
  await expect(boundary({ image: pathToFileURL(join(root, ".env")).href }, { properties: [{ name: "image", type: { type: "image" } }] })).rejects.toThrow("storage");
  await expect(boundary({ folder: { path: root } }, { properties: [{ name: "folder", type: { type: "folder" } }] })).rejects.toThrow("storage");
  expect(await boundary({}, { properties: [{ name: "folder", type: { type: "folder" }, default: { type: "folder", uri: "" } }] })).toEqual({ folder: { type: "folder", uri: pathToFileURL(storage.rootDir).href } });
});

test("asset storage keys agree with MIME-based runtime readers after updates", async () => {
  const { root, storage } = await fixture();
  const store = createLocalStore({ dataDir: root, storage });
  const asset = await store.interfaces.createAsset({ userId: "1", name: "photo.jpeg", contentType: "image/jpeg", content: Uint8Array.of(1) });
  expect(store.assetKey(asset.uri)).toBe(`1/${getAssetFileName(asset.id, "image/jpeg")}`);
  await store.interfaces.updateAssetBytes({ assetId: asset.id, contentType: "image/png", content: Uint8Array.of(2) });
  expect(store.assetKey(asset.uri)).toBe(`1/${getAssetFileName(asset.id, "image/png")}`);
});

test("property overlays change only exposed properties on a per-run graph", () => {
  const workflow = { key: "w", graph: { nodes: [{ id: "n", type: "fixture", data: { model: "old", code: "trusted" } }], edges: [] } };
  const bundle = { app: { operations: [{ id: "run", workflowId: "w" }], ui: { content: [{ props: { binding: "op:run/prop:n#model" } }] } } };
  const graph = applyPropertyOverrides(bundle, workflow, "run", { "n#model": { value: "new" } });
  expect(graph.nodes[0].data.model).toBe("new");
  expect(workflow.graph.nodes[0].data.model).toBe("old");
  expect(() => applyPropertyOverrides(bundle, workflow, "run", { "n#code": { value: "untrusted" } })).toThrow("not exposed");
});

test("session creation cannot lose an earlier abort", async () => {
  const controller = new AbortController();
  const reasons: string[] = [];
  const pending = Promise.resolve({ cancel: (reason: string) => reasons.push(reason) });
  controller.abort();
  const session = await pending;
  const cleanup = observeSessionCancellation(session, controller.signal);
  expect(reasons).toEqual(["cancelled"]);
  cleanup();
});

test("uploaded active documents download with sandbox and nosniff headers", () => {
  for (const name of ["page.html", "page.HTML", "drawing.svg", "document.xhtml"]) {
    expect(storageResponseHeaders(name)).toEqual({
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
      "content-disposition": "attachment"
    });
  }
  expect(storageResponseHeaders("photo.png")["content-disposition"]).toBeUndefined();
});

test("real exported scripts read uploads through the sandbox workspace", async () => {
  const { root } = await fixture();
  const document = {
    ...emptyJsScriptDocument(),
    code: 'await output("text", await media.text(inputs.document));',
    inputs: [{ name: "document", type: "document" }],
    outputs: [{ name: "text", type: "str" }]
  };
  const nativeDocument = {
    ...emptyJsScriptDocument(),
    code: 'import { invoke_node } from "@nodetool-ai/sandbox-nodetool/flow";\nconst doc = await invoke_node({ type: "nodetool.document.LoadDocumentFile", inputs: { path: inputs.path } });\nawait output("data", doc.output.data);',
    inputs: [{ name: "path", type: "str" }],
    outputs: [{ name: "data", type: "str" }]
  };
  await writeFile(join(root, ".env"), "fixture secret");
  await writeFile(join(root, "app.bundle.json"), JSON.stringify({ app: { operations: [], ui: {} }, workflows: [], scripts: [{ key: "s", name: "Read upload", document }, { key: "native", name: "Native read", document: nativeDocument }] }));
  const runner = createRunner({ root, dataDir: join(root, "data") });
  await runner.storage.store("uploads/document.txt", Buffer.from("uploaded text"), "text/plain");
  const result = await runner.runScript({ scriptKey: "s", params: { document: { type: "document", uri: "/api/storage/uploads/document.txt" } }, send: () => {} });
  expect(result, result.error).toMatchObject({ ok: true });
  expect(result.outputs.text).toBe("uploaded text");
  const native = await runner.runScript({ scriptKey: "native", params: { path: "/api/storage/uploads/document.txt" }, send: () => {} });
  expect(native, native.error).toMatchObject({ ok: true });
  expect(native.outputs.data).toBe(Buffer.from("uploaded text").toString("base64"));
  const rejected = await runner.runScript({ scriptKey: "native", params: { path: join(root, ".env") }, send: () => {} });
  expect(rejected.ok).toBe(false);
  expect(JSON.stringify(rejected)).not.toContain(Buffer.from("fixture secret").toString("base64"));
}, 30_000);

test("real native folder defaults scan storage and reject alternate host path objects", async () => {
  const { root, storage } = await fixture();
  await writeFile(join(root, "host.csv"), "value\nsecret\n");
  const registry = new NodeRegistry();
  registry.register(LoadCSVAssetsNode);
  registry.register(LoadTextAssetsNode);
  const boundary = createNodeInputBoundary([storage.rootDir]);
  const executor = guardExecutor(registry.resolve({ id: "n", type: LoadCSVAssetsNode.nodeType, properties: {} }), registry.resolveMetadata(LoadCSVAssetsNode.nodeType), boundary);
  await executor.initialize();
  const result = await executor.process({});
  expect(result.names).toEqual([]);
  const text = guardExecutor(registry.resolve({ id: "t", type: LoadTextAssetsNode.nodeType, properties: {} }), registry.resolveMetadata(LoadTextAssetsNode.nodeType), boundary);
  await expect(text.process({ folder: { path: root } })).rejects.toThrow("storage");
}, 30_000);

test("real exported workflow cannot read project credentials through string paths", async () => {
  const { root } = await fixture();
  await writeFile(join(root, ".env"), "fixture secret");
  const workflow = {
    key: "w",
    graph: {
      nodes: [
        { id: "input", type: "nodetool.input.StringInput", data: { name: "document", value: "" } },
        { id: "load", type: "nodetool.document.LoadDocumentFile", data: {} },
        { id: "out", type: "nodetool.output.Output", data: { name: "result" } }
      ],
      edges: [
        { source: "input", sourceHandle: "output", target: "load", targetHandle: "path" },
        { source: "load", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    }
  };
  await writeFile(join(root, "app.bundle.json"), JSON.stringify({ app: { operations: [], ui: {} }, workflows: [workflow], scripts: [] }));
  const runner = createRunner({ root, dataDir: join(root, "data") });
  await runner.storage.store("uploads/document.txt", Buffer.from("uploaded text"), "text/plain");
  const upload = await runner.run({ workflowKey: "w", params: { document: "/api/storage/uploads/document.txt" }, send: () => {} });
  expect(upload.status).toBe("completed");
  for (const path of [".env", join(root, ".env"), pathToFileURL(join(root, ".env")).href]) {
    const result = await runner.run({ workflowKey: "w", params: { document: path }, send: () => {} });
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).not.toContain(Buffer.from("fixture secret").toString("base64"));
  }
}, 30_000);

test("real filesystem writers preserve nested destinations and blank filename fallbacks", async () => {
  const { root, storage } = await fixture();
  const registry = new NodeRegistry();
  for (const cls of [SaveTextNode, SaveDocumentNode, SaveImageNode]) registry.register(cls);
  const context = new ProcessingContext({ userId: "1", jobId: "writer-test", workflowId: null, workspaceDir: storage.rootDir });
  const assets = join(root, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "sample.txt"), "trusted asset");
  const boundary = createNodeInputBoundary([storage.rootDir, assets]);
  const execute = async (type: string, inputs: Record<string, unknown>) => {
    const executor = guardExecutor(registry.resolve({ id: "write", type, properties: inputs }), registry.resolveMetadata(type), boundary, inputs);
    await executor.initialize();
    return executor.process(inputs, context);
  };
  const folder = join(storage.rootDir, "sub");
  await execute(SaveTextNode.nodeType, { text: "text", folder, filename: "note.txt", save_to_workspace: false });
  expect(await readFile(join(folder, "note.txt"), "utf8")).toBe("text");
  await execute(SaveDocumentNode.nodeType, { document: { type: "document", text: "document" }, folder, filename: "", save_to_workspace: false });
  expect(await readFile(join(folder, "document.txt"), "utf8")).toBe("document");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1cAAAAASUVORK5CYII=";
  await execute(SaveImageNode.nodeType, { image: { type: "image", data: png }, folder, filename: "photo.png", save_to_workspace: false });
  expect((await readFile(join(folder, "photo.png"))).length).toBeGreaterThan(0);
  const defaultImage = await execute(SaveImageNode.nodeType, { image: { type: "image", data: png }, folder, filename: "", save_to_workspace: false });
  expect(dirname(defaultImage.path)).toBe(folder);
  expect(basename(defaultImage.path)).toMatch(/^image_/);
  const escapeFolder = process.platform === "win32" ? join(folder, "escape") : folder;
  const escapeName = process.platform === "win32" ? "outside" : "escape";
  await symlink(process.platform === "win32" ? root : join(root, "outside.png"), process.platform === "win32" ? escapeFolder : join(folder, "escape.png"), process.platform === "win32" ? "junction" : "file");
  await expect(execute(SaveImageNode.nodeType, { image: { type: "image", data: png }, folder: escapeFolder, filename: escapeName, save_to_workspace: false })).rejects.toThrow("storage");
  for (const name of ["../../.env", ["../../.env"], join(root, "credential.txt")]) {
    await expect(execute(SaveTextNode.nodeType, { text: "overwrite", folder, filename: name, save_to_workspace: false })).rejects.toThrow("storage");
  }
  await expect(execute(SaveDocumentNode.nodeType, { document: { type: "document", text: "overwrite" }, folder, filename: "../../.env", save_to_workspace: false })).rejects.toThrow("storage");
  await expect(execute(SaveDocumentNode.nodeType, { document: { type: "document", text: "overwrite" }, path: join(root, ".env"), save_to_workspace: false })).rejects.toThrow("storage");
  await expect(execute(SaveDocumentNode.nodeType, { document: { type: "document", text: "overwrite" }, path: join(assets, "page.html"), save_to_workspace: false })).rejects.toThrow("storage");
  expect(await boundary({ path: join(assets, "sample.txt") }, { properties: [{ name: "path" }] })).toEqual({ path: join(assets, "sample.txt") });
  await expect(execute(SaveImageNode.nodeType, { image: { type: "image", data: png }, folder, filename: "../../.env", save_to_workspace: false })).rejects.toThrow("storage");
}, 30_000);

test("folder objects with mismatched path and uri cannot write outside storage", async () => {
  const { root, storage } = await fixture();
  const registry = new NodeRegistry();
  registry.register(SaveTextNode);
  const context = new ProcessingContext({ userId: "1", jobId: "folder-obj-test", workflowId: null, workspaceDir: storage.rootDir });
  const assets = join(root, "assets");
  await mkdir(assets);
  const boundary = createNodeInputBoundary([storage.rootDir, assets]);
  const execute = async (inputs: Record<string, unknown>) => {
    const executor = guardExecutor(
      registry.resolve({ id: "write", type: SaveTextNode.nodeType, properties: inputs }),
      registry.resolveMetadata(SaveTextNode.nodeType),
      boundary,
      inputs
    );
    await executor.initialize();
    return executor.process(inputs, context);
  };
  await expect(
    execute({
      text: "escape",
      folder: { path: storage.rootDir, uri: assets },
      filename: "pwn.html",
      save_to_workspace: false
    })
  ).rejects.toThrow("storage");
  await expect(
    execute({
      text: "escape",
      folder: { path: storage.rootDir, uri: "asset://../../../../../../tmp/app-export-escape" },
      filename: "pwn.txt",
      save_to_workspace: false
    })
  ).rejects.toThrow("storage");
  await expect(
    execute({
      text: "escape",
      folder: { path: storage.rootDir, uri: "https://../../../../../../tmp/app-export-escape" },
      filename: "pwn.txt",
      save_to_workspace: false
    })
  ).rejects.toThrow("storage");
  await expect(
    boundary(
      { folder: { path: storage.rootDir, uri: "asset://../../../../etc" } },
      { properties: [{ name: "folder", type: { type: "folder" } }] }
    )
  ).rejects.toThrow("storage");
  const sub = join(storage.rootDir, "sub");
  await execute({
    text: "safe",
    folder: { path: sub, uri: pathToFileURL(sub).href },
    filename: "ok.txt",
    save_to_workspace: false
  });
  expect(await readFile(join(sub, "ok.txt"), "utf8")).toBe("safe");
}, 30_000);

test("existingPath preserves direct nonexistent children under the filesystem root", async () => {
  const fsRoot = parse(tmpdir()).root;
  const missingLong = join(fsRoot, "nodetool-nonexistent-root-probe");
  const missingSingle = join(fsRoot, "z");
  expect(await existingPath(missingLong)).toBe(missingLong);
  expect(await existingPath(missingSingle)).toBe(missingSingle);
});

test("untouched optional media inputs with empty uri pass input resolution", async () => {
  const { storage } = await fixture();
  const resolve = createInputResolver(storage);
  expect(resolve({ image: { type: "image", uri: "" }, document: { type: "document", uri: "" } })).toEqual({
    image: { type: "image", uri: "" },
    document: { type: "document", uri: "" }
  });
});

test("collectPropertyOverrides unwraps InputSlot values and runner resolves uploaded media overrides", async () => {
  const store = createRuntimeStore();
  store.dispatch({ type: "setInput", key: "run:load#path", value: "/api/storage/uploads/document.txt" });
  store.dispatch({ type: "setInput", key: "run:other#unset", value: undefined });
  store.dispatch({ type: "setInput", key: "run:plainInput", value: "ignored" });
  store.dispatch({ type: "setInput", key: "otherOp:load#path", value: "ignored" });

  const overrides = collectPropertyOverrides(store.getState().inputs, "run");
  expect(overrides).toEqual({
    "load#path": { value: "/api/storage/uploads/document.txt" }
  });

  const { root } = await fixture();
  await writeFile(join(root, ".env"), "fixture secret");
  const workflow = {
    key: "w",
    graph: {
      nodes: [
        { id: "load", type: "nodetool.document.LoadDocumentFile", data: { path: "" } },
        { id: "out", type: "nodetool.output.Output", data: { name: "result" } }
      ],
      edges: [{ source: "load", sourceHandle: "output", target: "out", targetHandle: "value" }]
    }
  };
  const bundle = {
    app: {
      operations: [{ id: "run", workflowId: "w" }],
      ui: {
        content: [{ props: { binding: "op:run/prop:load#path" } }]
      }
    },
    workflows: [workflow],
    scripts: []
  };
  await writeFile(join(root, "app.bundle.json"), JSON.stringify(bundle));
  const runner = createRunner({ root, dataDir: join(root, "data") });
  await runner.storage.store("uploads/document.txt", Buffer.from("override text"), "text/plain");
  const completed = await runner.run({
    workflowKey: "w",
    operationId: "run",
    propertyOverrides: overrides,
    send: () => {}
  });
  expect(completed.status).toBe("completed");
  await expect(
    runner.run({
      workflowKey: "w",
      operationId: "run",
      propertyOverrides: { "load#path": { value: { type: "document", uri: pathToFileURL(join(root, ".env")).href } } },
      send: () => {}
    })
  ).rejects.toThrow("Input media");
}, 30_000);

test("static file serving blocks symlink escapes and handles stream errors, malformed URLs, and bad percent-encoding", async () => {
  expect(parseRequestUrl("http://[invalid")).toBeNull();
  expect(parseRequestUrl("//:bad")).toBeNull();
  expect(parseRequestUrl("/api/storage/uploads/a.png")?.pathname).toBe("/api/storage/uploads/a.png");

  expect(decodeRelativePath("%ZZ")).toBeNull();
  expect(decodeRelativePath("%E0%A4%A")).toBeNull();
  expect(decodeRelativePath("ok%00.txt")).toBeNull();
  expect(decodeRelativePath("uploads/my%20file.txt")).toBe("uploads/my file.txt");

  const { root, storage } = await fixture();
  await writeFile(join(root, ".env"), "SECRET_KEY=top-secret");
  await storage.store("hello.txt", Buffer.from("hello world"), "text/plain");
  await symlink(
    process.platform === "win32" ? root : join(root, ".env"),
    join(storage.rootDir, "leak"),
    process.platform === "win32" ? "junction" : "file"
  );
  await symlink(root, join(storage.rootDir, "escape-dir"), process.platform === "win32" ? "junction" : "dir");

  let streamMode: "normal" | "open-error" | "mid-error" = "normal";
  const server = createServer(async (req, res) => {
    const url = parseRequestUrl(req.url);
    if (!url) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_url" }));
      return;
    }
    if (url.pathname.startsWith("/api/storage/")) {
      const key = decodeRelativePath(url.pathname.slice("/api/storage/".length));
      if (key === null) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_path" }));
        return;
      }
      await serveContainedFile(res, storage.rootDir, key, {
        untrusted: true,
        ...(streamMode === "open-error" && {
          createStream: () => {
            const fake = new Readable({ read() {} }) as Readable & { pending?: boolean };
            fake.pending = true;
            process.nextTick(() => fake.emit("error", Object.assign(new Error("missing"), { code: "ENOENT" })));
            return fake;
          }
        }),
        ...(streamMode === "mid-error" && {
          createStream: () => {
            const fake = new PassThrough();
            process.nextTick(() => {
              fake.write("partial");
              fake.emit("error", new Error("read failed"));
            });
            return fake;
          }
        })
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const ok = await fetch(`${baseUrl}/api/storage/hello.txt`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("hello world");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");

    const symlinkTarget = process.platform === "win32" ? "leak/.env" : "leak";
    const leak = await fetch(`${baseUrl}/api/storage/${symlinkTarget}`);
    expect(leak.status).toBe(400);
    expect(await leak.text()).not.toContain("top-secret");

    const dirLeak = await fetch(`${baseUrl}/api/storage/escape-dir/.env`);
    expect(dirLeak.status).toBe(400);
    expect(await dirLeak.text()).not.toContain("top-secret");

    const badEncoding = await fetch(`${baseUrl}/api/storage/%ZZ`);
    expect(badEncoding.status).toBe(400);

    streamMode = "open-error";
    const openErr = await fetch(`${baseUrl}/api/storage/hello.txt`);
    expect(openErr.status).toBe(404);

    streamMode = "mid-error";
    await expect(fetch(`${baseUrl}/api/storage/hello.txt`).then((r) => r.text())).rejects.toThrow();

    // Server stayed alive after both stream errors.
    streamMode = "normal";
    const alive = await fetch(`${baseUrl}/api/storage/hello.txt`);
    expect(alive.status).toBe(200);
    expect(await alive.text()).toBe("hello world");
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
