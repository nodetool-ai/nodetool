import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  affectedProfiles, editorClosure, inspectBrowserChunks, inspectEditorInstall, browserBuildAudit,
  collectEditorPeers, collectBrowserErrors, measureBrowserOutput
} from "../editor-packed-consumer.mjs";

const scope = "@nodetool-ai/";
const editor = scope + "script-editor";
const memory = scope + "editor-host-memory";
const client = scope + "document-client";
const wasm = scope + "document-cores-wasm";
const server = scope + "editor-host-server";
const ui = scope + "ui";
const canvasCore = scope + "canvas-core";
const canvasStage = scope + "canvas-stage";
const runtime = scope + "runtime";

function workspace(name, layer, dependencies = []) {
  return [name, {
    dir: "packages/" + name.slice(scope.length), layer,
    manifest: {
      name, dependencies: Object.fromEntries(dependencies.map((dep) => [dep, "*"])),
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } }
    }
  }];
}

function packages() {
  const all = new Map([
    workspace(editor, "F3", [ui, client]),
    workspace(memory, "F4", [wasm, client]),
    workspace(server, "F4", [client]),
    workspace(client, "F0"),
    workspace(ui, "F1"),
    workspace(wasm, "F0"),
    workspace(runtime)
  ]);
  all.get(wasm).manifest.peerDependencies = { [runtime]: "*" };
  all.get(wasm).manifest.peerDependenciesMeta = { [runtime]: { optional: true } };
  return all;
}

describe("browser profile selection", () => {
  it("adds the memory host to an editor and excludes optional server peers", () => {
    expect([...editorClosure(packages(), editor).keys()].sort()).toEqual([editor, memory, ui, wasm, client].sort());
  });

  it("includes indirect consumers of a core, and isolates host-specific changes", () => {
    const changed = (path) => affectedProfiles(packages(), [path]).sort();
    expect(changed("packages/document-cores-wasm/wasm/workflow.wasm")).toEqual([memory, editor].sort());
    expect(changed("packages/editor-host-server/src/index.ts")).toEqual([server]);
    expect(changed("packages/ui/src/index.ts")).toEqual([ui, editor].sort());
    expect(changed("scripts/fixtures/script-editor.tsx")).toEqual([editor]);
    expect(changed("packages/runtime/src/index.ts")).toEqual([]);
    expect(changed("package-lock.json")).toEqual([client, editor, server, memory, ui].sort());
  });

  it("fails closed when a dependency pulls in a server workspace", () => {
    const all = packages();
    all.get(client).manifest.dependencies[runtime] = "*";
    expect(() => editorClosure(all, editor)).toThrow(/runtime/);
  });

  it("selects consumers of the build scripts, shared config and standalone page", () => {
    const all = packages();
    const pilot = scope + "jsscript-editor";
    all.set(...workspace(pilot, "F3", [ui, client]));
    for (const path of [
      "tsconfig.base.json", "tsconfig.build.json", ".github/actions/setup-build/action.yml",
      "scripts/minimal-dependency-guard.mjs", "scripts/build-typescript-workspace.mjs",
      "scripts/resolve-tsc.mjs", "scripts/run-tsc.mjs"
    ]) {
      expect(affectedProfiles(all, [path]), path).toEqual(affectedProfiles(all));
    }
    expect(affectedProfiles(all, ["examples/jsscript-editor/main.tsx"])).toEqual([pilot]);
    expect(affectedProfiles(all, ["scripts/fixtures/ui-fonts.ts"])).toEqual([ui]);
  });

  it("selects the FS canvas-stage profile for core, stage, and fixture changes", () => {
    const all = packages();
    all.set(...workspace(canvasCore, "F0"));
    all.set(...workspace(canvasStage, "FS", [canvasCore]));
    expect(affectedProfiles(all, ["packages/canvas-core/src/camera.ts"])).toEqual([canvasStage]);
    expect(affectedProfiles(all, ["packages/canvas-stage/src/stage.css"])).toEqual([canvasStage]);
    expect(affectedProfiles(all, ["scripts/fixtures/canvas-stage.tsx"])).toEqual([canvasStage]);
  });

  it("rejects mismatched peer versions before npm can silently choose one", () => {
    const selected = editorClosure(packages(), editor);
    selected.get(ui).manifest.peerDependencies = { react: "^19.0.0" };
    selected.get(editor).manifest.peerDependencies = { react: "^18.0.0" };
    expect(() => collectEditorPeers(selected)).toThrow(/react.*18.*19/);
  });
});

describe("packed browser audit", () => {
  let root;
  function put(file, content = "") {
    const path = join(root, "node_modules", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "browser-profile-test-")));
    put(client + "/package.json", JSON.stringify(packages().get(client).manifest));
    put(client + "/dist/index.d.ts", "export {};");
    put(client + "/dist/index.js", "export {};");
  });

  it("measures emitted and requested bytes separately, counting each requested asset once", () => {
    const dir = join(root, "dist");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "index.html"), "page");
    writeFileSync(join(dir, "assets/main.js"), "é");
    writeFileSync(join(dir, "assets/app.css"), "body{}");
    writeFileSync(join(dir, "assets/lazy.wasm"), Buffer.alloc(20));
    const sizes = measureBrowserOutput(dir, [
      "/editor-check/", "/editor-check/assets/main.js", "/editor-check/assets/main.js"
    ]);
    expect(sizes.emitted).toMatchObject({ files: 4, bytes: 32, js: 2, css: 6, wasm: 20 });
    expect(sizes.requested).toMatchObject({ files: 2, bytes: 6, js: 2, css: 0, wasm: 0 });
    expect(sizes.requested.gzipBytes).toBeGreaterThan(0);
    expect(sizes.emitted.gzipBytes).toBeGreaterThan(sizes.requested.gzipBytes);
  });

  it("rejects empty or incomplete size reports", () => {
    const dir = join(root, "dist");
    mkdirSync(dir);
    expect(() => measureBrowserOutput(dir, [])).toThrow(/empty/i);
    writeFileSync(join(dir, "index.html"), "page");
    expect(() => measureBrowserOutput(dir, ["/editor-check/", "/editor-check/oops.js"])).toThrow(/oops.js/);
  });
  afterEach(() => rmSync(root, { force: true, recursive: true }));

  it("requires the exported declarations and every shipped WASM core", () => {
    const selection = editorClosure(packages(), client);
    expect(() => inspectEditorInstall(root, selection)).not.toThrow();
    rmSync(join(root, "node_modules", client, "dist/index.d.ts"));
    expect(() => inspectEditorInstall(root, selection)).toThrow(/index.d.ts/);
    put(client + "/dist/index.d.ts", "export {};");
    selection.set(wasm, packages().get(wasm));
    put(wasm + "/package.json", JSON.stringify(packages().get(wasm).manifest));
    put(wasm + "/dist/index.d.ts", "export {};");
    put(wasm + "/dist/index.js", "export {};");
    expect(() => inspectEditorInstall(root, selection)).toThrow(/wasm\/.*\.wasm/);
  });

  it("rejects dev-only wildcard exports from the installed export inventory on all F3 packages (W0-18)", () => {
    const timeline = scope + "timeline-editor";
    const selected = new Map([workspace(timeline, "F3"), workspace(editor, "F3"), workspace(client, "F0")]);
    put(timeline + "/dist/index.d.ts", "export {};");
    put(timeline + "/dist/index.js", "export {};");
    put(editor + "/dist/index.d.ts", "export {};");
    put(editor + "/dist/index.js", "export {};");
    put(editor + "/package.json", JSON.stringify(selected.get(editor).manifest));

    // Legacy Timeline wildcard allowlist is empty: dev-only wildcards fail closed on Timeline too.
    const tlManifest = selected.get(timeline).manifest;
    tlManifest.exports["./views/*"] = { "nodetool-dev": "./src/views/*.tsx" };
    put(timeline + "/package.json", JSON.stringify(tlManifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Missing browser export/);

    // Adding types without import/default also fails closed.
    tlManifest.exports["./views/*"] = { "nodetool-dev": "./src/views/*.tsx", types: "./src/views/*.tsx" };
    put(timeline + "/package.json", JSON.stringify(tlManifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Missing browser export/);

    // Restore Timeline, then test another F3 package declaring a dev-only wildcard -> fails closed.
    delete tlManifest.exports["./views/*"];
    put(timeline + "/package.json", JSON.stringify(tlManifest));
    const edManifest = selected.get(editor).manifest;
    edManifest.exports["./views/*"] = { "nodetool-dev": "./src/views/*.tsx" };
    put(editor + "/package.json", JSON.stringify(edManifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Missing browser export/);
    delete edManifest.exports["./views/*"];

    edManifest.exports["./views/Public"] = { "nodetool-dev": "./src/views/Public.tsx", import: "./dist/views/Public.js" };
    put(editor + "/package.json", JSON.stringify(edManifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Missing packed file .*Public\.js/);
    edManifest.exports["./views/Public"] = { "nodetool-dev": "./src/views/Public.tsx" };
    put(editor + "/package.json", JSON.stringify(edManifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Missing browser export .*Public/);
  });

  it("rejects @mui/* and @emotion/* in installed node_modules and emitted browser chunks", () => {
    const selected = editorClosure(packages(), ui);
    selected.set(client, packages().get(client));
    put(ui + "/package.json", JSON.stringify(selected.get(ui).manifest));
    put(ui + "/dist/index.d.ts", "export {};");
    put(ui + "/dist/index.js", "export {};");
    expect(() => inspectEditorInstall(root, selected)).not.toThrow();

    put("@mui/material/package.json", JSON.stringify({ name: "@mui/material", version: "7.3.11" }));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Banned MUI\/Emotion.*@mui\/material/);
    rmSync(join(root, "node_modules/@mui"), { recursive: true });

    put("@emotion/react/package.json", JSON.stringify({ name: "@emotion/react", version: "11.14.0" }));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/Banned MUI\/Emotion.*@emotion\/react/);
    rmSync(join(root, "node_modules/@emotion"), { recursive: true });

    const muiModule = root + "/node_modules/@mui/system/esm/index.js";
    expect(() => inspectBrowserChunks(root, [
      { type: "chunk", fileName: "assets/index.js", code: "", modules: { [muiModule]: {} } }
    ])).toThrow(/Banned MUI\/Emotion.*@mui\/system/);

    const emotionModule = root + "/node_modules/@emotion/styled/dist/emotion-styled.esm.js";
    expect(() => inspectBrowserChunks(root, [
      { type: "chunk", fileName: "assets/index.js", code: "", modules: { [emotionModule]: {} } }
    ])).toThrow(/Banned MUI\/Emotion.*@emotion\/styled/);
  });

  it("rejects extra installed server packages and nested duplicate runtimes", () => {
    const selection = editorClosure(packages(), client);
    put(runtime + "/package.json", JSON.stringify({ name: runtime }));
    expect(() => inspectEditorInstall(root, selection)).toThrow(/runtime/);
    rmSync(join(root, "node_modules", runtime), { recursive: true });
    put("react/package.json", JSON.stringify({ name: "react" }));
    put(client + "/node_modules/react/package.json", JSON.stringify({ name: "react" }));
    expect(() => inspectEditorInstall(root, selection)).toThrow(/duplicate.*react/i);
  });

  it("keeps the host-only browser install free of UI packages and runtime peers", () => {
    const selected = editorClosure(packages(), server);
    put(server + "/package.json", JSON.stringify(selected.get(server).manifest));
    put(server + "/dist/index.d.ts", "export {};");
    put(server + "/dist/index.js", "export {};");
    expect(() => inspectEditorInstall(root, selected)).not.toThrow();
    put("react/package.json", JSON.stringify({ name: "react" }));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/host.*react/);
    rmSync(join(root, "node_modules/react"), { recursive: true });
    selected.set(ui, packages().get(ui));
    put(ui + "/package.json", JSON.stringify(selected.get(ui).manifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/host.*ui/);
    selected.delete(ui);
    rmSync(join(root, "node_modules", ui), { recursive: true });
    const stageEntry = workspace(canvasStage, "FS", [canvasCore])[1];
    selected.set(canvasStage, stageEntry);
    put(canvasStage + "/package.json", JSON.stringify(stageEntry.manifest));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/host.*canvas-stage/);
  });

  it("keeps optional shared peers out of an isolated install until the closure requires them", () => {
    const selected = editorClosure(packages(), client);
    const { manifest } = selected.get(client);
    const peer = "@tanstack/react-query";
    manifest.peerDependencies = { [peer]: "^5.0.0", three: "^0.185.1", meshoptimizer: "^1.1.1" };
    manifest.peerDependenciesMeta = {
      [peer]: { optional: true }, three: { optional: true }, meshoptimizer: { optional: true }
    };
    expect(collectEditorPeers(selected)).toEqual({});
    expect(() => inspectEditorInstall(root, selected)).not.toThrow();
    put(peer + "/package.json", JSON.stringify({ name: peer }));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/optional peer.*react-query/i);

    const consumer = workspace(editor, "F3", [client, "three", "meshoptimizer"])[1];
    consumer.manifest.peerDependencies = { [peer]: "^5.0.0" };
    selected.set(editor, consumer);
    put(editor + "/package.json", JSON.stringify(consumer.manifest));
    put(editor + "/dist/index.d.ts", "export {};");
    put(editor + "/dist/index.js", "export {};");
    put("three/package.json", JSON.stringify({ name: "three" }));
    put("meshoptimizer/package.json", JSON.stringify({ name: "meshoptimizer" }));
    expect(collectEditorPeers(selected)).toEqual({ [peer]: "^5.0.0" });
    expect(() => inspectEditorInstall(root, selected)).not.toThrow();
  });

  it("installs both font packages only when the UI fonts subpath is exercised", () => {
    const selected = editorClosure(packages(), ui);
    selected.set(client, packages().get(client));
    const { manifest } = selected.get(ui);
    const fonts = { "@fontsource/inter": "^5.2.8", "@fontsource/jetbrains-mono": "^5.2.8" };
    const requested = new Set(Object.keys(fonts));
    manifest.peerDependencies = fonts;
    manifest.peerDependenciesMeta = Object.fromEntries([...requested].map((name) => [name, { optional: true }]));
    put(ui + "/package.json", JSON.stringify(manifest));
    put(ui + "/dist/index.d.ts", "export {};");
    put(ui + "/dist/index.js", "export {};");
    expect(collectEditorPeers(selected)).toEqual({});
    expect(collectEditorPeers(selected, requested)).toEqual(fonts);
    expect(() => inspectEditorInstall(root, selected)).not.toThrow();
    put("@fontsource/inter/package.json", JSON.stringify({ name: "@fontsource/inter" }));
    expect(() => inspectEditorInstall(root, selected)).toThrow(/optional peer.*inter/i);
    expect(() => inspectEditorInstall(root, selected, undefined, requested)).toThrow(/jetbrains-mono/);
    put("@fontsource/jetbrains-mono/package.json", JSON.stringify({ name: "@fontsource/jetbrains-mono" }));
    expect(() => inspectEditorInstall(root, selected, undefined, requested)).not.toThrow();
  });

  it("requires the installed workspace to resolve to the local tarball with its integrity", () => {
    const selection = editorClosure(packages(), client);
    const tarballs = new Map([[client, { filename: "client.tgz", integrity: "sha512-test" }]]);
    function install(resolved, integrity) {
      writeFileSync(join(root, "package-lock.json"), JSON.stringify({
        packages: { ["node_modules/" + client]: { resolved, integrity } }
      }));
      return inspectEditorInstall(root, selection, tarballs);
    }
    expect(() => install("file:client.tgz", "sha512-test")).not.toThrow();
    expect(() => install("https://registry.invalid/client.tgz", "sha512-test")).toThrow(/tarball/);
    expect(() => install("file:client.tgz", "sha512-stale")).toThrow(/tarball/);
  });

  it("checks each wildcard export including nested declarations and rejects packed sources", () => {
    const selected = editorClosure(packages(), client);
    const { manifest } = selected.get(client);
    manifest.exports["./*"] = { import: "./dist/*.js", types: "./dist/*.d.ts" };
    manifest.exports["./submodule/*-worklet"] = null;
    manifest.exports["./submodule/worker"] = null;
    put(client + "/package.json", JSON.stringify(manifest));
    put(client + "/dist/submodule/extra.js", "export {};");
    expect(() => inspectEditorInstall(root, selected)).toThrow(/extra.d.ts/);
    put(client + "/dist/submodule/extra.d.ts", "export {};");
    put(client + "/dist/submodule/file-worklet.js", "registerProcessor();");
    put(client + "/dist/submodule/worker.js", "onmessage = () => {};");
    expect(() => inspectEditorInstall(root, selected)).not.toThrow();
    put(client + "/src/index.ts");
    expect(() => inspectEditorInstall(root, selected)).toThrow(/source/i);
  });

  it("reports failed requests and console errors even if a fixture marked itself ready", () => {
    const page = new EventEmitter();
    const errors = collectBrowserErrors(page);
    page.emit("console", { type: () => "info", text: () => "loaded" });
    page.emit("console", { type: () => "error", text: () => "missing locale" });
    page.emit("requestfailed", { url: () => "/worker.js", failure: () => ({ errorText: "aborted" }) });
    expect(errors).toEqual([expect.stringContaining("missing locale"), expect.stringContaining("/worker.js")]);
  });

  it("inspects lazy chunks too and rejects workspace source leaks and Node stubs", () => {
    const chunk = (id) => ({ type: "chunk", modules: { [id]: {} }, code: "" });
    const good = chunk(root + "/node_modules/" + client + "/dist/index.js");
    expect(() => inspectBrowserChunks(root, [good])).not.toThrow();
    expect(() => inspectBrowserChunks(root, [good, chunk("/checkout/web/src/app.ts")])).toThrow(/app\.ts/);
    expect(() => inspectBrowserChunks(root, [good, chunk("__vite-browser-external:node:fs")])).toThrow(/node:fs/);
    expect(() => inspectBrowserChunks(root, [good, {
      type: "asset", fileName: "worker.js", source: 'import "fs/promises";'
    }])).toThrow(/fs\/promises/);
    expect(() => inspectBrowserChunks(root, [])).toThrow(/no .*modules/i);
  });

  it("keeps the document-core smoke fixture out of production browser assets", () => {
    const entry = { type: "chunk", modules: { "main.js": {} }, code: "" };
    const asset = (name) => ({ type: "asset", fileName: "assets/" + name + "-abc.wasm", names: [name + ".wasm"] });
    expect(() => inspectBrowserChunks(root, [entry, asset("timeline")])).not.toThrow();
    expect(() => inspectBrowserChunks(root, [entry, asset("smoke")])).toThrow(/smoke\.wasm/);
  });

  it("allows unreferenced vendor dependencies but rejects a second shared runtime in browser modules", () => {
    const selection = editorClosure(packages(), client);
    for (const [name, { manifest }] of selection) {
      put(name + "/package.json", JSON.stringify(manifest));
      put(name + "/dist/index.d.ts", "export {};");
      put(name + "/dist/index.js", "export {};");
    }
    for (const dir of ["zustand", "unreferenced/node_modules/zustand"]) {
      put(dir + "/package.json", JSON.stringify({ name: "zustand" }));
    }
    put("unreferenced/package.json", JSON.stringify({ name: "unreferenced" }));
    expect(() => inspectEditorInstall(root, selection)).not.toThrow();
    const nested = root + "/node_modules/unreferenced/node_modules/zustand/esm/index.mjs";
    expect(() => inspectBrowserChunks(root, [
      { type: "chunk", code: "", modules: { [nested]: {} } }
    ])).toThrow(/duplicate.*zustand/i);
  });

  it("accepts explicitly disabled vendor files and builtins, rejects actual Node imports", async () => {
    const { build } = await import("vite");
    const compile = async (dependency, name = "vendor") => {
      writeFileSync(join(root, "index.html"), '<script type="module" src="./main.js"></script>');
      writeFileSync(join(root, "main.js"), 'import "' + name + '";');
      put(name + "/package.json", JSON.stringify({
        name, type: "module", main: "./lib/index.js",
        browser: { "./lib/disk.js": false, worker_threads: false }
      }));
      put(name + "/lib/index.js", 'import * as alias from "./disk.js";\n' + dependency + '\nconsole.log(alias);');
      put(name + "/lib/disk.js", 'export * as disk from "node:fs/promises";');
      return build({
        root, configFile: false, logLevel: "silent", plugins: [browserBuildAudit(root)],
        build: { write: false, target: "esnext" }
      });
    };
    await expect(compile("")).resolves.toBeTruthy();
    const fallback = 'if (typeof Worker === "undefined") console.log(await import("worker_threads"));';
    await expect(compile(fallback)).resolves.toBeTruthy();
    await expect(compile(fallback, client)).rejects.toThrow(/worker_threads/);
    await expect(compile('import "node:worker_threads";')).rejects.toThrow(/worker_threads/);
    await expect(compile('import "node:fs/promises";')).rejects.toThrow(/node:fs/);
    await expect(compile('import { join } from "path"; console.log(join);')).rejects.toThrow(/path/);
    await expect(compile('import "./missing.js";')).rejects.toThrow(/missing\.js/);
  });
});
