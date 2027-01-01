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

const root = fileURLToPath(new URL("../", import.meta.url));
const sdk = "@earendil-works/pi-roam";
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const profiles = {
  canvas: ["canvas-core", "canvas-stage", "pi-roam-shared"],
  connect: ["pi-roam-shared"],
  timeline: ["timeline-core", "pi-roam-shared"],
  sketch: ["image-editor", "pi-roam-shared"]
};
const runtimeExports = {
  "@nodetool-ai/timeline-core": ["defaults", "subtitles", "types"],
  "@nodetool-ai/image-editor": ["painting.js"]
};

function localPackages(editor, manifest, staging) {
  const sources = profiles[editor].map((pkg) => {
    const workspace = pkg === "pi-roam-shared" ? "plugins/" + pkg : "packages/" + pkg;
    const required = pkg === "pi-roam-shared" ? ["history.ts", "connect.ts"] : ["dist/index.js"];
    if (pkg === "canvas-stage") {
      required.push("dist/stage.css");
    }
    const dir = join(root, workspace);
    const { name, version } = readManifest(dir);
    if (manifest.dependencies?.[name] !== version) {
      throw new Error("Update the plugin's " + name + " dependency to " + version + ".");
    }
    for (const artifact of required) {
      if (!existsSync(join(dir, artifact))) {
        throw new Error("Run npm run build --workspace=" + workspace + " before setting up the plugin.");
      }
    }
    return { dir, name };
  });
  // The full declarations used in development refer to the protocol package.
  if (!staging && (editor === "timeline" || editor === "sketch")) {
    sources.push({ dir: join(root, "packages/protocol"), name: "@nodetool-ai/protocol" });
    sources.push({ dir: join(root, "node_modules/zod"), name: "zod" });
  }
  return sources;
}

// Only these public subpaths are used at runtime. Packing their ESM keeps
// unrelated protocol schemas, Node-only code and declarations out of Pi.
async function bundleRuntime({ dir, name }, destination) {
  const { build } = await import("esbuild");
  const { version, license } = readManifest(dir);
  const entryPoints = {};
  const exports = {};
  for (const subpath of runtimeExports[name]) {
    const file = subpath.replace(/\.js$/, "");
    entryPoints[file] = fileURLToPath(import.meta.resolve(name + "/" + subpath));
    exports["./" + subpath] = "./" + file + ".js";
  }
  await build({ entryPoints, outdir: destination, bundle: true, format: "esm", platform: "browser", target: "es2022" });
  writeFileSync(join(destination, "package.json"), JSON.stringify({ name, version, license, type: "module", exports }));
}

function useLocalRelease(manifest, caller) {
  const release = resolve(caller, process.env.PI_ROAM_RELEASE || join(homedir(), ".local/share/pi-roam-release"));
  const tarballs = join(release, "tarballs");
  if (!existsSync(tarballs)) {
    return;
  }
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

function assertCleanStageInstall(dir, packages) {
  const modulesDir = join(dir, "node_modules");
  if (existsSync(join(modulesDir, "react"))) {
    throw new Error("Staged plugin must not install react in node_modules.");
  }
  const expected = new Set(packages.map(({ name }) => name));
  const installed = readdirSync(modulesDir).flatMap((name) =>
    name === "@nodetool-ai" ? readdirSync(join(modulesDir, name)).map((pkg) => name + "/" + pkg) : [name]
  );
  for (const name of installed) {
    if (name !== ".package-lock.json" && !expected.has(name)) {
      throw new Error("Staged plugin installed an unexpected package: " + name);
    }
    if (existsSync(join(modulesDir, name, "node_modules"))) {
      throw new Error("Staged " + name + " must not contain nested node_modules.");
    }
  }
}

async function install(dir, manifest, packages, staging) {
  const pack = packageManagerInvocation("npm", [
    "pack", "--json", "--ignore-scripts", "--pack-destination", dir
  ]);
  for (const entry of packages) {
    let cwd = entry.dir;
    if (staging && runtimeExports[entry.name]) {
      cwd = mkdtempSync(join(dir, ".runtime-"));
      await bundleRuntime(entry, cwd);
    }
    const [{ filename }] = JSON.parse(execFileSync(pack.command, pack.args, { cwd, encoding: "utf8" }));
    if (cwd !== entry.dir) {
      rmSync(cwd, { recursive: true, force: true });
    }
    manifest.dependencies[entry.name] = "file:./" + filename;
  }
  // Pi supplies the host at runtime. Even --omit=dev would ask the registry
  // to resolve its development SDK, which may be a local release.
  const dependencies = staging ? { private: true, dependencies: manifest.dependencies } : manifest;
  writeFileSync(join(dir, "package.json"), JSON.stringify(dependencies));
  const npm = packageManagerInvocation("npm", [
    "install", "--workspaces=false", "--legacy-peer-deps", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock",
    staging ? "--offline" : "--prefer-offline"
  ]);
  execFileSync(npm.command, npm.args, { cwd: dir, stdio: "inherit" });
  if (staging) {
    assertCleanStageInstall(dir, packages);
  }
}

function contains(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

async function stagePlugin(plugin, manifest, packages, target) {
  // The SDK's own plugins live inside the development folder. Pi refuses a
  // source that contains another plugin root, so give it a separate folder.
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
    await install(target, manifest, packages, true);
    const sources = globSync([
      "*.ts", "*.tsx", "*.css", "README.md", "CHANGELOG.md", "plugin.json", "tsconfig.json", "biome.json",
      "{board,nodetool,sequence,server,view,worker}/**/*.{ts,tsx,css}"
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
}

async function installDevelopment(plugin, manifest, packages) {
  const modules = join(root, "node_modules");
  mkdirSync(modules, { recursive: true });
  const temp = mkdtempSync(join(modules, ".pi-roam-install-"));
  try {
    await install(temp, manifest, packages, false);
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

export async function setupPiRoam(defaultEditor) {
  const { values: { stage, plugin: editor = defaultEditor } } = parseArgs({
    options: { stage: { type: "string" }, plugin: { type: "string" } }
  });
  if (!Object.hasOwn(profiles, editor)) {
    throw new Error("Choose --plugin " + Object.keys(profiles).join(", ") + ".");
  }
  // npm sets INIT_CWD to the caller even when --prefix changes directories.
  const caller = process.env.INIT_CWD || process.cwd();
  const plugin = join(root, "plugins/pi-roam-" + editor);
  const manifest = readManifest(plugin);
  const packages = localPackages(editor, manifest, stage !== undefined);
  if (stage !== undefined) {
    await stagePlugin(plugin, manifest, packages, resolve(caller, stage));
  } else {
    useLocalRelease(manifest, caller);
    await installDevelopment(plugin, manifest, packages);
  }
}

if (import.meta.main) {
  await setupPiRoam();
}
