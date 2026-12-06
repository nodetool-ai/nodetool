import { afterEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdtemp, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolvePackDependency, type PackResolution } from "../../src/packs/resolution.js";
import { inspectResolutionEnvironment } from "../../src/packs/resolution-environment.js";
import { verifyNativeBindings } from "../../src/packs/installer-load-check.js";
import { otherCoreVersionProjects } from "../../src/packs/project.js";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function writePackage(directory: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): Promise<string> {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify(manifest));
  for (const [file, source] of Object.entries(files)) { await writeFile(join(directory, file), source); }
  return directory;
}

const where = "export const where = import.meta.url;\n";

/**
 * A home directory holding a stray `node_modules` with an old beta of a core
 * package, a global CLI install that lacks the package, and a pack project
 * that installed the current version. This is the layout that broke 0.8.20.
 */
async function strayHome() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "pack-stray-home-"))); roots.push(home);
  const globalModules = join(home, ".npm-global", "lib", "node_modules");
  const cliRoot = await writePackage(join(globalModules, "@nodetool-ai", "cli"), { name: "@nodetool-ai/cli", version: "1.0.0", type: "module" });
  const projectRoot = join(home, ".nodetool", "packs", "1.0.0", "g-0-0000000000000000");
  const project = join(projectRoot, "node_modules");
  const stray = await writePackage(join(home, "node_modules", "@nodetool-ai", "vectorstore"),
    { name: "@nodetool-ai/vectorstore", version: "0.9.0-beta.7", type: "module", exports: "./index.js" }, { "index.js": where });
  await writePackage(join(home, "node_modules", "stray-only"), { name: "stray-only", version: "1.0.0", type: "module", exports: "./index.js" }, { "index.js": where });
  const installed = await writePackage(join(project, "@nodetool-ai", "vectorstore"),
    { name: "@nodetool-ai/vectorstore", version: "1.0.0", type: "module", exports: "./index.js" }, { "index.js": where });
  // The CLI has an old copy of another core package. Packs must not load it.
  await writePackage(join(cliRoot, "node_modules", "@nodetool-ai", "config"), { name: "@nodetool-ai/config", version: "0.9.0", type: "module", exports: "./index.js" }, { "index.js": where });
  const projectConfig = await writePackage(join(project, "@nodetool-ai", "config"), { name: "@nodetool-ai/config", version: "1.0.0", type: "module", exports: "./index.js" }, { "index.js": where });
  const pack = await writePackage(join(project, "@nodetool-ai", "rag-nodes"), {
    name: "@nodetool-ai/rag-nodes", version: "1.0.0", type: "module", exports: "./index.js",
    dependencies: { "@nodetool-ai/vectorstore": "1.0.0", "@nodetool-ai/config": "1.0.0" }
  }, { "index.js": 'export { where as vectorstore } from "@nodetool-ai/vectorstore";\nexport { where as config } from "@nodetool-ai/config";\n' });
  const resolution: PackResolution = { cliRoot, cliBoundary: cliRoot, projectRoot, coreVersion: "1.0.0",
    packNames: ["@nodetool-ai/rag-nodes"], sharedNames: [] };
  return { home, cliRoot, projectRoot, project, stray, installed, projectConfig, pack, resolution };
}

async function runHost(cliRoot: string, resolution: PackResolution, body: string): Promise<string> {
  const module = new URL("../../src/packs/resolution.ts", import.meta.url).href;
  const host = join(cliRoot, `host-${Math.random().toString(36).slice(2)}.mjs`);
  await writeFile(host, `const { activatePackResolution } = await import(${JSON.stringify(module)});
activatePackResolution(${JSON.stringify(resolution)});
${body}
`);
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", host], { cwd: fileURLToPath(new URL("../../../..", import.meta.url)) });
  return stdout;
}

it("ignores a stray node_modules above the CLI and loads the pack project's copy", async () => {
  const f = await strayHome();
  const stdout = await runHost(f.cliRoot, f.resolution, `const pack = await import(${JSON.stringify(pathToFileURL(join(f.pack, "index.js")).href)});
process.stdout.write(JSON.stringify({ vectorstore: pack.vectorstore, config: pack.config }));`);
  expect(JSON.parse(stdout)).toEqual({
    vectorstore: pathToFileURL(join(f.installed, "index.js")).href,
    config: pathToFileURL(join(f.projectConfig, "index.js")).href
  });
  expect(resolvePackDependency("@nodetool-ai/vectorstore", f.pack, f.resolution)).toBe(f.installed);
  expect(resolvePackDependency("@nodetool-ai/config", f.pack, f.resolution)).toBe(f.projectConfig);
});

it("refuses a pack import that only a folder outside both installs satisfies, and names that folder", async () => {
  const f = await strayHome();
  await writePackage(join(f.project, "@nodetool-ai", "leaky-nodes"), { name: "@nodetool-ai/leaky-nodes", version: "1.0.0", type: "module", exports: "./index.js" },
    { "index.js": 'export { where } from "stray-only";\n' });
  const stdout = await runHost(f.cliRoot, f.resolution, `try {
  await import(${JSON.stringify(pathToFileURL(join(f.project, "@nodetool-ai", "leaky-nodes", "index.js")).href)});
  process.stdout.write("loaded");
} catch (error) { process.stdout.write(JSON.stringify({ code: error.code, message: error.message })); }`);
  const result = JSON.parse(stdout) as { code: string; message: string };
  expect(result.code).toBe("ERR_MODULE_NOT_FOUND");
  expect(result.message).toContain("The pack project does not contain it");
  expect(result.message).toContain(`Ignored ${join(f.home, "node_modules", "stray-only")} (version 1.0.0)`);
  expect(resolvePackDependency("stray-only", join(f.project, "@nodetool-ai", "leaky-nodes"), f.resolution)).toBeNull();
});

it("reports stray core packages and mismatched CLI copies in the resolution environment", async () => {
  const f = await strayHome();
  const environment = inspectResolutionEnvironment(f.resolution);
  expect(environment.shadowing).toEqual([{ name: "@nodetool-ai/vectorstore", path: f.stray, version: "0.9.0-beta.7" }]);
  expect(environment.mismatchedHostCopies).toEqual([{ name: "@nodetool-ai/config", path: join(f.cliRoot, "node_modules", "@nodetool-ai", "config"), version: "0.9.0", expected: "1.0.0" }]);
});

/** A pack project with an unbuilt native addon, and a CLI copy that is built or not. */
async function nativeFixture(cliCopy: "built" | "other-version" | "none") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pack-native-"))); roots.push(root);
  const cliRoot = await writePackage(join(root, "cli"), { name: "@nodetool-ai/cli", version: "1.0.0" });
  const projectRoot = join(root, "packs", "1.0.0", "g-0-0000000000000000");
  const sqlite = createRequire(import.meta.url).resolve("better-sqlite3/package.json");
  const version = (createRequire(import.meta.url)("better-sqlite3/package.json") as { version: string }).version;
  const unbuilt = await writePackage(join(projectRoot, "node_modules", "better-sqlite3"), { name: "better-sqlite3", version }, { "binding.gyp": "{}" });
  await writeFile(join(projectRoot, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/better-sqlite3": { version, hasInstallScript: true } } }));
  let cliCopy_: string | null = null;
  if (cliCopy !== "none") {
    cliCopy_ = await writePackage(join(cliRoot, "node_modules", "better-sqlite3"), { name: "better-sqlite3", version: cliCopy === "built" ? version : "0.0.1" }, { "binding.gyp": "{}" });
    const release = join(cliCopy_, "build", "Release");
    await mkdir(release, { recursive: true });
    const built = join(dirname(sqlite), "build", "Release");
    for (const file of await readdir(built)) { if (file.endsWith(".node")) { await copyFile(join(built, file), join(release, file)); } }
  }
  const resolution: PackResolution = { cliRoot, cliBoundary: cliRoot, projectRoot, coreVersion: "1.0.0", packNames: [], sharedNames: ["better-sqlite3"] };
  return { resolution, unbuilt, cliCopy: cliCopy_, version };
}

it("loads a native addon's binary from the CLI copy of the same version", async () => {
  const f = await nativeFixture("built");
  expect(await verifyNativeBindings(f.resolution)).toEqual([`better-sqlite3 native binding loaded: ${join(f.cliCopy!, "build", "Release", "better_sqlite3.node")}, version: ${f.version}`]);
});

it("fails the load check when the selected native addon copy has no binary", async () => {
  for (const variant of ["other-version", "none"] as const) {
    const f = await nativeFixture(variant);
    await expect(verifyNativeBindings(f.resolution)).rejects.toThrow(`Native addon better-sqlite3 resolved: ${f.unbuilt}, version: ${f.version} has no built binary`);
  }
});

it("skips an unbuilt native addon that only optional dependencies reach", async () => {
  const f = await nativeFixture("none");
  const lock = join(f.resolution.projectRoot, "node_modules", ".package-lock.json");
  await writeFile(lock, JSON.stringify({ packages: { "node_modules/better-sqlite3": { version: f.version, hasInstallScript: true, optional: true } } }));
  expect(await verifyNativeBindings(f.resolution)).toEqual([`better-sqlite3 optional native addon has no built binary, skipped: ${f.unbuilt}, version: ${f.version}`]);
});

it("lists pack projects that other core versions left in the packs home", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "pack-home-"))); roots.push(home);
  for (const version of ["0.8.10", "0.8.17", "0.8.20"]) { await mkdir(join(home, version, "g-0-0000000000000000"), { recursive: true }); }
  await mkdir(join(home, "unrelated"));
  expect(await otherCoreVersionProjects(join(home, "0.8.20"))).toEqual([
    { coreVersion: "0.8.10", path: join(home, "0.8.10") },
    { coreVersion: "0.8.17", path: join(home, "0.8.17") }
  ]);
});
