#!/usr/bin/env node
// Pi Roam builds plugins inside their own package root. Install a real tarball
// so a workspace symlink cannot escape that root or bring in the NodeTool app.
import { execFileSync } from "node:child_process";
import {
  copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { packageManagerInvocation } from "./package-manager.mjs";

const { values: { stage } } = parseArgs({ options: { stage: { type: "string" } } });
// npm runs setup inside the plugin even when invoked with --prefix elsewhere.
const caller = process.env.INIT_CWD || process.cwd();
const root = fileURLToPath(new URL("../", import.meta.url));
const plugin = join(root, "plugins/pi-roam-canvas");
const workspaces = [
  { dir: join(root, "packages/canvas-core"), workspace: "packages/canvas-core", required: ["dist/index.js"] },
  { dir: join(root, "packages/canvas-stage"), workspace: "packages/canvas-stage", required: ["dist/index.js", "dist/stage.css"] }
];
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const manifest = readManifest(plugin);
const sdk = "@earendil-works/pi-roam";
const release = resolve(caller, process.env.PI_ROAM_RELEASE || join(homedir(), ".local/share/pi-roam-release"));
const tarballs = join(release, "tarballs");
const resolvedWorkspaces = workspaces.map((entry) => {
  const { name, version } = readManifest(entry.dir);
  if (manifest.dependencies?.[name] !== version) {
    throw new Error("Update the plugin's " + name + " dependency to " + version + ".");
  }
  for (const artifact of entry.required) {
    if (!existsSync(join(entry.dir, artifact))) {
      throw new Error("Run npm run build --workspace=" + entry.workspace + " before setting up the plugin.");
    }
  }
  return { ...entry, name, version };
});

// A local Pi release also supplies the matching Chord and Pi packages.
// Keep the machine-specific paths out of the committed plugin manifest.
if (stage === undefined && existsSync(tarballs)) {
  const suffix = "-" + manifest.devDependencies[sdk] + ".tgz";
  for (const file of readdirSync(tarballs)) {
    if (!file.startsWith("earendil-works-") || !file.endsWith(suffix)) {
      continue;
    }
    const dep = "@earendil-works/" + file.slice("earendil-works-".length, -suffix.length);
    const spec = "file:" + join(tarballs, file);
    if (dep === sdk) {
      manifest.devDependencies[sdk] = spec;
    } else {
      (manifest.overrides ??= {})[dep] = spec;
    }
  }
}

function assertCleanStageInstall(dir) {
  const modulesDir = join(dir, "node_modules");
  if (existsSync(join(modulesDir, "react"))) {
    throw new Error("Staged plugin must not install react in node_modules.");
  }
  const topLevel = readdirSync(modulesDir).filter((entry) => entry !== ".package-lock.json");
  const unexpected = topLevel.filter((entry) => entry !== "@nodetool-ai");
  if (unexpected.length > 0) {
    throw new Error("Staged plugin installed unexpected top-level packages: " + unexpected.join(", "));
  }
  if (existsSync(join(modulesDir, "@nodetool-ai/canvas-stage/node_modules"))) {
    throw new Error("Staged @nodetool-ai/canvas-stage must not contain nested node_modules.");
  }
}

function install(dir) {
  const pack = packageManagerInvocation("npm", [
    "pack", "--json", "--ignore-scripts", "--pack-destination", dir
  ]);
  for (const entry of resolvedWorkspaces) {
    const [{ filename }] = JSON.parse(execFileSync(pack.command, pack.args, { cwd: entry.dir, encoding: "utf8" }));
    manifest.dependencies[entry.name] = "file:./" + filename;
  }
  // Pi supplies the host at runtime. Even --omit=dev would ask the registry
  // to resolve its development SDK, which may be a local release.
  const dependencies = stage === undefined ? manifest : { private: true, dependencies: manifest.dependencies };
  writeFileSync(join(dir, "package.json"), JSON.stringify(dependencies));
  const npm = packageManagerInvocation("npm", [
    "install", "--workspaces=false", "--legacy-peer-deps", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock",
    stage === undefined ? "--prefer-offline" : "--offline"
  ]);
  execFileSync(npm.command, npm.args, { cwd: dir, stdio: "inherit" });
  if (stage !== undefined) {
    assertCleanStageInstall(dir);
  }
}

function contains(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

if (stage !== undefined) {
  // The SDK's own plugins live inside the development folder. Pi refuses a
  // source that contains another plugin root, so give it a separate folder.
  const target = resolve(caller, stage);
  // Resolve any symlink in the existing path before creating missing parents.
  let ancestor = target;
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) {
    ancestor = dirname(ancestor);
  }
  if (contains(plugin, target) || contains(realpathSync.native(plugin), realpathSync.native(ancestor))) {
    throw new Error("Choose a staging folder outside the plugin source: " + plugin);
  }
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(target);
  try {
    install(target);
    const sources = globSync([
      "*.ts", "*.tsx", "*.css", "*.md", "plugin.json", "tsconfig.json", "biome.json",
      "{board,server,view,worker}/**/*.{ts,tsx,css}"
    ], { cwd: plugin });
    for (const source of sources) {
      mkdirSync(dirname(join(target, source)), { recursive: true });
      copyFileSync(join(plugin, source), join(target, source));
    }
    delete manifest.scripts;
    // Pi checks the SDK pin alongside its peer range. The host supplies the SDK.
    manifest.devDependencies = { [sdk]: manifest.devDependencies[sdk] };
    writeFileSync(join(target, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
    console.log("Staged Pi Roam plugin in " + target);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
} else {
  const modules = join(root, "node_modules");
  mkdirSync(modules, { recursive: true });
  const temp = mkdtempSync(join(modules, ".canvas-install-"));
  try {
    install(temp);
    const target = join(plugin, "node_modules");
    const old = join(temp, "previous");
    if (existsSync(target)) {
      renameSync(target, old);
    }
    try {
      renameSync(join(temp, "node_modules"), target);
    } catch (error) {
      if (existsSync(old)) {
        renameSync(old, target);
      }
      throw error;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
