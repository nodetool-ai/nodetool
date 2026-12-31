import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import ts from "typescript";

import {
  BROWSER_LAYERS, SHARED_PEERS, UI_FONTS, isAllowedLegacyF3Wildcard, isBannedBrowserUiLibrary, matchingExport, runtimeDependencies, workspaces
} from "./lib/editor-packages.mjs";
import { installedPackageDirectories } from "./minimal-dependency-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scope = "@nodetool-ai/";
const base = "/editor-check/";
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const sharedInputs = new Set([
  "package.json", "package-lock.json", "web/package.json",
  "tsconfig.base.json", "tsconfig.build.json",
  ".github/workflows/editor-packed.yml", ".github/actions/setup-build/action.yml",
  "scripts/lib/editor-packages.mjs", "scripts/minimal-packed-consumer.mjs",
  "scripts/editor-packed-consumer.mjs", "scripts/check-editor-boundaries.mjs",
  "scripts/minimal-dependency-guard.mjs", "scripts/build-typescript-workspace.mjs",
  "scripts/resolve-tsc.mjs", "scripts/run-tsc.mjs"
]);

function changedFiles(baseRef) {
  const git = (...args) => execFileSync("git", args, {
    cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024
  });
  const mergeBase = git("merge-base", "HEAD", baseRef).trim();
  return [
    ...git("diff", "--name-only", "-z", mergeBase, "--").split("\0"),
    ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0")
  ].filter(Boolean);
}

export function editorClosure(packages, name) {
  const selected = new Map();
  function visit(dependency) {
    if (selected.has(dependency)) { return; }
    const pkg = packages.get(dependency);
    if (!pkg || !Object.hasOwn(BROWSER_LAYERS, pkg.layer)) {
      throw new Error(name + " pulled in a non-browser workspace: " + dependency);
    }
    selected.set(dependency, pkg);
    for (const dep of runtimeDependencies(pkg.manifest)) {
      if (packages.has(dep) || dep.startsWith(scope)) { visit(dep); }
    }
  }
  visit(name);
  if (selected.get(name).layer === "F3") { visit(scope + "editor-host-memory"); }
  return selected;
}

export function affectedProfiles(packages, changes) {
  const profiles = [];
  for (const [name, { dir, layer }] of packages) {
    if (!["FS", "F1", "F3", "F4"].includes(layer) && name !== scope + "document-client") { continue; }
    const closure = [...editorClosure(packages, name).values()];
    if (!changes || changes.some((file) =>
      sharedInputs.has(file) ||
      (layer === "F1" && file === "scripts/fixtures/ui-fonts.ts") ||
      file.startsWith("examples/" + basename(dir) + "/") ||
      file.startsWith("scripts/fixtures/" + basename(dir) + ".") ||
      closure.some((pkg) => file.startsWith(pkg.dir + "/"))
    )) {
      profiles.push(name);
    }
  }
  return profiles;
}

function checkExports(dir, manifest, layer) {
  if (existsSync(join(dir, "src"))) {
    throw new Error("Packed workspace contains source files: " + manifest.name);
  }
  const required = [];
  for (const [key, entry] of Object.entries(manifest.exports ?? {})) {
    if (entry === null || (layer === "F3" && isAllowedLegacyF3Wildcard(manifest.name, key, entry))) { continue; }
    const path = typeof entry === "string" ? entry : entry.import ?? entry.default;
    if (!path) { throw new Error("Missing browser export " + manifest.name + key); }
    const types = /\.[cm]?js$/.test(path) ? entry.types ?? path.replace(/\.[cm]?js$/, ".d.ts") : null;
    if (!path.includes("*")) {
      required.push(path);
      if (types) { required.push(types); }
      continue;
    }
    // Node export wildcards span nested directories. Verify the declaration
    // corresponding to each JS file, not just one match for each glob.
    const matches = globSync(path.replaceAll("*", "**/*"), { cwd: dir });
    if (!matches.length) { throw new Error("Missing packed file " + manifest.name + "/" + path); }
    const [prefix, suffix] = path.replace(/^\.\//, "").split("*");
    for (const match of matches) {
      const capture = match.slice(prefix.length, match.length - suffix.length).replaceAll("\\", "/");
      if (matchingExport(manifest.exports, key.replaceAll("*", () => capture)) !== key) { continue; }
      required.push(match);
      if (types) {
        required.push(types.replaceAll("*", () => capture));
      }
    }
  }
  if (!required.length) { throw new Error("No package exports for " + manifest.name); }
  if (manifest.name === scope + "document-cores-wasm") {
    for (const core of ["workflow", "extras", "script", "storyboard", "timeline", "smoke"]) {
      required.push("wasm/" + core + ".wasm", "wasm/" + core + ".mjs");
    }
  }
  for (const path of required) {
    if (!existsSync(join(dir, path))) {
      throw new Error("Missing packed file " + manifest.name + "/" + path);
    }
  }
}

export function inspectEditorInstall(consumer, selected, tarballs, requested = new Set()) {
  const lock = tarballs && readJson(join(consumer, "package-lock.json")).packages;
  const layers = new Set([...selected.values()].map((pkg) => pkg.layer));
  const hostOnly = layers.has("F4") && !layers.has("F3");
  // An editor may opt out of an unused shared runtime. If another package
  // needs that peer, the closure still installs it once for all consumers.
  const optional = new Set();
  for (const { manifest } of selected.values()) {
    for (const [peer, metadata] of Object.entries(manifest.peerDependenciesMeta ?? {})) {
      if (metadata.optional && (SHARED_PEERS.has(peer) || UI_FONTS.has(peer))) { optional.add(peer); }
    }
  }
  for (const { manifest } of selected.values()) {
    for (const dep of runtimeDependencies(manifest)) { optional.delete(dep); }
  }
  const seen = new Set();
  const tree = {};
  for (const dir of installedPackageDirectories(consumer)) {
    const manifest = readJson(join(dir, "package.json"));
    const { name } = manifest;
    const path = relative(consumer, dir).replaceAll("\\", "/");
    if (isBannedBrowserUiLibrary(name)) {
      throw new Error("Banned MUI/Emotion dependency installed in standalone consumer: " + name + " (" + path + ")");
    }
    if (hostOnly && (SHARED_PEERS.has(name) || UI_FONTS.has(name) ||
        name.startsWith("@mui/") || ["FS", "F1", "F2"].includes(selected.get(name)?.layer))) {
      throw new Error("Standalone host installed a UI dependency " + name);
    }
    if (optional.has(name) && !requested.has(name)) {
      throw new Error("Unexpected optional peer " + name + " in " + path);
    }
    // A vendor can carry unused submodules with their own dependencies.
    // Workspace consumers must always resolve a single root peer. Check
    // vendor imports again on the build output after tree shaking.
    const workspacePath = path.startsWith("node_modules/" + scope);
    if (SHARED_PEERS.has(name) && workspacePath) {
      throw new Error("Duplicate runtime " + name + " in " + path);
    }
    if (name.startsWith(scope)) {
      if (seen.has(name)) { throw new Error("Duplicate runtime " + name); }
      seen.add(name);
    }
    if (name.startsWith(scope) && !selected.has(name)) {
      throw new Error("Unselected workspace " + name);
    }
    if (selected.has(name)) {
      if (tarballs) {
        const pack = tarballs.get(name);
        if (path !== "node_modules/" + name || !pack ||
            lock[path]?.resolved !== "file:" + pack.filename ||
            lock[path]?.integrity !== pack.integrity) {
          throw new Error("Expected local tarball for " + name + " in " + path);
        }
      }
      checkExports(dir, manifest, selected.get(name).layer);
    }
    tree[path] = manifest.version;
  }
  for (const name of selected.keys()) {
    if (!seen.has(name)) { throw new Error("Missing workspace " + name); }
  }
  for (const name of requested) {
    if (!Object.hasOwn(tree, "node_modules/" + name)) { throw new Error("Missing requested peer " + name); }
  }
  return tree;
}

const viteExternal = "__vite-browser-external";

// Vite gives browser:false substitutions and missing Node modules the same
// virtual ID. Only accept the empty module when every importer explicitly
// disabled that dependency in its installed package. The editor packages
// themselves cannot import a Node builtin even with a browser field.
function disablesVendorFile(consumer, importer, specifier) {
  if (!importer || !isAbsolute(importer)) { return false; }
  const path = relative(consumer, importer).replaceAll("\\", "/");
  if (!path.startsWith("node_modules/")) { return false; }
  const nested = path.lastIndexOf("node_modules/") + "node_modules/".length;
  const parts = path.slice(nested).split("/");
  if (parts[0] === "@nodetool-ai") { return false; }
  const dir = join(consumer, path.slice(0, nested), ...parts.slice(0, parts[0].startsWith("@") ? 2 : 1));
  const { browser } = readJson(join(dir, "package.json"));
  if (!browser || typeof browser !== "object") { return false; }
  if (specifier) { return browser[specifier] === false; }
  const { importedFiles } = ts.preProcessFile(readFileSync(importer, "utf8"), true, true);
  return importedFiles.some(({ fileName }) => {
    if (isBuiltin(fileName)) { return browser[fileName] === false; }
    if (!fileName.startsWith(".")) { return false; }
    const file = relative(dir, resolve(dirname(importer), fileName)).replaceAll("\\", "/");
    return !file.startsWith("../") && browser["./" + file] === false;
  });
}

export function browserBuildAudit(consumer, recordCount) {
  return {
    name: "editor-browser-audit",
    enforce: "pre",
    resolveId(specifier, importer) {
      if (isBannedBrowserUiLibrary(specifier)) {
        this.error("Banned MUI/Emotion import " + specifier + " from " + importer);
      }
      if (specifier.startsWith("node:") || (isBuiltin(specifier) && !disablesVendorFile(consumer, importer, specifier))) {
        this.error("Node import " + specifier + " from " + importer);
      }
    },
    generateBundle(_options, bundle) {
      const stub = this.getModuleInfo(viteExternal);
      const importers = stub ? [...stub.importers, ...stub.dynamicImporters] : [];
      const disabled = importers.length > 0 && importers.every((file) => disablesVendorFile(consumer, file));
      const count = inspectBrowserChunks(consumer, Object.values(bundle), disabled);
      recordCount?.(count);
    }
  };
}

export function inspectBrowserChunks(consumer, output, disabledVendorFile = false) {
  const substitutions = new Set(disabledVendorFile
    ? output.filter((chunk) => chunk.type === "chunk" &&
        (chunk.facadeModuleId === viteExternal || Object.hasOwn(chunk.modules, viteExternal)))
      .map((chunk) => resolve(consumer, chunk.fileName))
    : []);
  let count = 0;
  for (const chunk of output) {
    if (chunk.type === "asset" && chunk.names?.includes("smoke.wasm")) {
      throw new Error("Document core test fixture smoke.wasm leaked into " + chunk.fileName);
    }
    if (chunk.type === "asset" && /\.[cm]?js$/.test(chunk.fileName)) {
      const code = typeof chunk.source === "string" ? chunk.source : new TextDecoder().decode(chunk.source);
      inspectBrowserCode(code, chunk.fileName, consumer, substitutions);
    }
    if (chunk.type !== "chunk") { continue; }
    for (const id of Object.keys(chunk.modules)) {
      const file = id.replace(/^\0/, "");
      if (file === viteExternal && disabledVendorFile) { continue; }
      const modules = file.replaceAll("\\", "/").split("/node_modules/");
      if (modules.length >= 2) {
        const [first, second] = modules.at(-1).split("/");
        const name = first.startsWith("@") ? first + "/" + second : first;
        if (isBannedBrowserUiLibrary(name)) {
          throw new Error("Banned MUI/Emotion module bundled in " + chunk.fileName + ": " + name);
        }
        if (modules.length > 2 && SHARED_PEERS.has(name)) {
          throw new Error("Duplicate runtime " + name + " in " + chunk.fileName);
        }
      }
      if ((isAbsolute(file) && !file.startsWith(consumer + "/")) ||
          isBuiltin(file) || /vite-browser-external|\/node_modules\/@nodetool-ai\/[^/]+\/src\//.test(file)) {
        throw new Error("Non-portable browser module " + id);
      }
      count++;
    }
    inspectBrowserCode(chunk.code, chunk.fileName, consumer, substitutions);
  }
  if (!count) { throw new Error("Browser build contained no modules"); }
  return count;
}

function inspectBrowserCode(code, file, consumer, substitutions) {
  if (!/(?:\b(?:import|from|require)\s*\(?\s*["'`]|__vite-browser-external)/.test(code)) { return; }
  const { importedFiles } = ts.preProcessFile(code, true, true);
  for (const { fileName } of importedFiles) {
    const stub = fileName.includes(viteExternal) &&
      !(fileName.startsWith(".") && substitutions.has(resolve(consumer, dirname(file), fileName)));
    if (isBuiltin(fileName) || fileName.startsWith("node:") || stub) {
      throw new Error("Emitted browser chunk contains a Node import: " + fileName + " in " + file);
    }
  }
}

function npm(cwd, args) {
  return execFileSync("npm", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

export function collectEditorPeers(selected, requested = new Set()) {
  const dependencies = {};
  for (const { manifest } of selected.values()) {
    for (const [peer, version] of Object.entries(manifest.peerDependencies ?? {})) {
      if ((!manifest.peerDependenciesMeta?.[peer]?.optional || requested.has(peer)) && !selected.has(peer)) {
        if (dependencies[peer] && dependencies[peer] !== version) {
          throw new Error("Inconsistent peer " + peer + ": " + dependencies[peer] + " and " + version);
        }
        dependencies[peer] = version;
      }
    }
  }
  return dependencies;
}

function install(consumer, packages, selected, requested) {
  const dependencies = collectEditorPeers(selected, requested);
  const tarballs = new Map();
  for (const [name, { dir }] of selected) {
    const [pack] = JSON.parse(npm(join(root, dir), ["pack", "--json", "--pack-destination", consumer]));
    tarballs.set(name, { filename: pack.filename, integrity: pack.integrity });
    dependencies[name] = "file:./" + pack.filename;
  }
  if (dependencies.react) {
    const web = packages.get("nodetool").manifest;
    if (!dependencies["react-dom"]) {
      dependencies["react-dom"] = web.dependencies["react-dom"];
    }
    for (const type of ["@types/react", "@types/react-dom"]) {
      dependencies[type] = web.devDependencies[type] ?? web.dependencies[type];
    }
  }
  writeFileSync(join(consumer, "package.json"), JSON.stringify({
    name: "editor-browser-consumer", private: true, type: "module", dependencies
  }));
  npm(consumer, ["install", "--package-lock", "--no-audit", "--no-fund", "--prefer-offline", "--omit=dev", "--ignore-scripts"]);
  return inspectEditorInstall(consumer, selected, tarballs, requested);
}

export function collectBrowserErrors(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  page.on("console", (message) => {
    if (message.type() === "error") { errors.push("Console error: " + message.text()); }
  });
  page.on("requestfailed", (request) => {
    errors.push((request.failure()?.errorText ?? "Request failed") + " " + request.url());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) { errors.push(response.status() + " " + response.url()); }
  });
  return errors;
}

async function browserSmoke(config) {
  const { preview } = await import("vite");
  const { chromium } = await import("@playwright/test");
  const previewServer = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    const page = await browser.newPage({ serviceWorkers: "block" });
    const url = previewServer.resolvedUrls.local[0];
    const errors = collectBrowserErrors(page);
    const assets = [];
    await page.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected socket " + socket.url());
      void socket.close();
    });
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (!request.url().startsWith(url) || request.method() !== "GET") {
        errors.push("Unexpected browser request " + request.url());
        await route.abort();
        return;
      }
      assets.push(new URL(request.url()).pathname);
      await route.continue();
    });
    try {
      await page.goto(url);
      await page.locator("body[data-ready=true]").waitFor({ state: "attached" });
    } catch (error) {
      errors.push(error.message);
    }
    if (errors.length) { throw new Error(errors.join("\n")); }
    return assets;
  } finally {
    await browser?.close();
    await previewServer.close();
  }
}

/** Count built files once, even if a fixture requests the same URL on reopen. */
export function measureBrowserOutput(dir, paths) {
  const empty = () => ({ files: 0, bytes: 0, gzipBytes: 0, js: 0, css: 0, wasm: 0 });
  const emitted = empty();
  const requested = empty();
  const remaining = new Set(paths.map((path) => path === base ? base + "index.html" : decodeURI(path)));
  for (const entry of globSync("**/*", { cwd: dir, withFileTypes: true })) {
    if (!entry.isFile()) { continue; }
    const file = join(entry.parentPath, entry.name);
    const url = base + relative(dir, file).replaceAll("\\", "/");
    const content = readFileSync(file);
    const gzipBytes = gzipSync(content).length;
    for (const total of remaining.delete(url) ? [emitted, requested] : [emitted]) {
      total.files++;
      total.bytes += content.length;
      total.gzipBytes += gzipBytes;
      if (/\.[cm]?js$/.test(file)) { total.js += content.length; }
      if (file.endsWith(".css")) { total.css += content.length; }
      if (file.endsWith(".wasm")) { total.wasm += content.length; }
    }
  }
  if (remaining.size) {
    throw new Error("Requested files missing from build: " + [...remaining].join(", "));
  }
  if (!requested.files) { throw new Error("Empty browser size report"); }
  return { emitted, requested };
}

async function testProfile(packages, name, profile, report) {
  const consumer = realpathSync(mkdtempSync(join(tmpdir(), "editor-browser-")));
  try {
    if (consumer.startsWith(root + "/")) { throw new Error("TMPDIR must be outside the workspace"); }
    const selected = editorClosure(packages, name);
    const fixture = "scripts/fixtures/" + profile;
    const entry = fixture + (existsSync(join(root, fixture + ".tsx")) ? ".tsx" : ".ts");
    mkdirSync(join(consumer, dirname(entry)), { recursive: true });
    copyFileSync(join(root, entry), join(consumer, entry));
    const example = "examples/" + profile;
    let html = '<!doctype html><link rel="icon" href="data:,"><body><script type="module" src="./' + entry + '"></script></body>';
    if (name === scope + "jsscript-editor") {
      mkdirSync(join(consumer, example), { recursive: true });
      copyFileSync(join(root, example, "main.tsx"), join(consumer, example, "main.tsx"));
      // The fixture imports the same module the example loads directly.
      html = readFileSync(join(root, example, "index.html"), "utf8").replace("./main.tsx", "./" + entry);
    }
    const tree = install(consumer, packages, selected, profile === "ui-fonts" ? UI_FONTS : new Set());
    writeFileSync(join(consumer, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        module: "ESNext", target: "ESNext", moduleResolution: "bundler", strict: true,
        jsx: "react-jsx", lib: ["DOM", "DOM.Iterable", "ESNext"], types: [], noEmit: true
      },
      files: [entry]
    }));
    execFileSync(process.execPath, ["scripts/run-tsc.mjs", "--project", join(consumer, "tsconfig.json")],
      { cwd: root, stdio: "inherit" });
    writeFileSync(join(consumer, "index.html"), html);
    const { build } = await import("vite");
    const config = { root: consumer, configFile: false, base, logLevel: "error" };
    let modules = 0;
    const audit = () => browserBuildAudit(consumer, (count) => { modules += count; });
    await build({
      ...config, plugins: [audit()], worker: { plugins: () => [audit()] },
      build: { manifest: true, target: "esnext" }
    });
    const assets = await browserSmoke(config);
    const manifest = readJson(join(consumer, "dist/.vite/manifest.json"));
    const sizes = report ? measureBrowserOutput(join(consumer, "dist"), assets) : undefined;
    return { name, profile, tree, modules, manifest, assets, sizes };
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}

export async function editorPackedConsumer(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    base: { type: "string" }, list: { type: "boolean" }, report: { type: "string" }
  } });
  const packages = workspaces(root);
  const changes = values.base && changedFiles(values.base);
  const profiles = positionals.length
    ? positionals.map((name) => name.startsWith(scope) ? name : scope + name)
    : affectedProfiles(packages, changes);
  for (const name of profiles) {
    if (!affectedProfiles(packages).includes(name)) { throw new Error("Unknown browser profile " + name); }
    console.log("Packed browser profile", name);
    if (values.list) { continue; }
    const fixtures = name === scope + "ui" ? ["ui", "ui-fonts"] : [basename(name)];
    for (const fixture of fixtures) {
      const result = await testProfile(packages, name, fixture, values.report);
      if (values.report) {
        mkdirSync(values.report, { recursive: true });
        writeFileSync(join(values.report, fixture + ".json"), JSON.stringify(result, null, 2) + "\n");
      }
      const installed = Object.keys(result.tree).length;
      console.log(fixture, "passed with", installed, "installed packages,", result.modules,
        "browser modules and", result.assets.length, "requests");
      if (result.sizes) {
        console.log("Requested assets total", result.sizes.requested.bytes, "bytes,",
          result.sizes.requested.gzipBytes, "bytes with gzip");
      }
    }
  }
}
