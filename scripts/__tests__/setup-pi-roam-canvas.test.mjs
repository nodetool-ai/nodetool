import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { packageManagerInvocation } from "../package-manager.mjs";

const sdk = "@earendil-works/pi-roam";
const core = "@nodetool-ai/canvas-core";
const stagePkg = "@nodetool-ai/canvas-stage";
const sharedPkg = "@nodetool-ai/pi-roam-shared";
const read = (file) => readFileSync(file, "utf8");
const coreFiles = JSON.parse(read(join(import.meta.dirname, "../../packages/canvas-core/package.json"))).files;
const stageFiles = JSON.parse(read(join(import.meta.dirname, "../../packages/canvas-stage/package.json"))).files;
const manifest = {
  name: "canvas-plugin", private: true, type: "module", version: "0.1.0",
  peerDependencies: { [sdk]: "^1.0.0" },
  devDependencies: { [sdk]: "1.0.0" },
  dependencies: { [core]: "0.1.0", [stagePkg]: "0.1.0", [sharedPkg]: "0.1.0" },
  scripts: { setup: "node ../../scripts/setup-pi-roam-canvas.mjs" }
};

let root;
let plugin;
let target;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "canvas plugin "));
  plugin = join(root, "plugins/pi-roam-canvas");
  target = join(root, "my plugin");
  mkdirSync(join(root, "scripts"));
  for (const script of ["setup-pi-roam-canvas.mjs", "setup-pi-roam.mjs", "package-manager.mjs"]) {
    copyFileSync(join(import.meta.dirname, "..", script), join(root, "scripts", script));
  }
  mkdirSync(join(plugin, "node_modules"), { recursive: true });
  mkdirSync(join(plugin, "view"));
  mkdirSync(join(root, "home"));
  mkdirSync(join(root, "packages/canvas-core/dist"), { recursive: true });
  writeFileSync(join(root, "packages/canvas-core/package.json"), JSON.stringify({
    name: core, private: true, type: "module", version: manifest.dependencies[core],
    exports: "./dist/index.js", files: coreFiles
  }));
  writeFileSync(join(root, "packages/canvas-core/dist/index.js"), "export const version = 1;");
  writeFileSync(join(root, "packages/canvas-core/dist/.nodetool-build-stamp"), "build time");
  mkdirSync(join(root, "packages/canvas-stage/dist"), { recursive: true });
  writeFileSync(join(root, "packages/canvas-stage/package.json"), JSON.stringify({
    name: stagePkg, private: true, type: "module", version: manifest.dependencies[stagePkg],
    exports: { ".": "./dist/index.js", "./styles.css": "./dist/stage.css" },
    files: stageFiles,
    dependencies: { [core]: manifest.dependencies[core] },
    peerDependencies: { react: "^19.2.7" }
  }));
  writeFileSync(join(root, "packages/canvas-stage/dist/index.js"), 'export { version } from "@nodetool-ai/canvas-core"; export const stage = true;');
  writeFileSync(join(root, "packages/canvas-stage/dist/stage.css"), ".nt-stage-root { isolation: isolate; }\n");
  writeFileSync(join(root, "packages/canvas-stage/dist/.nodetool-build-stamp"), "build time");
  mkdirSync(join(root, "plugins/pi-roam-shared"), { recursive: true });
  writeFileSync(join(root, "plugins/pi-roam-shared/package.json"), JSON.stringify({
    name: sharedPkg, private: true, type: "module", version: manifest.dependencies[sharedPkg],
    exports: { "./history.ts": "./history.ts", "./connect.ts": "./connect.ts" },
    files: ["history.ts", "connect.ts"]
  }));
  writeFileSync(join(root, "plugins/pi-roam-shared/history.ts"), "export const history = true;\n");
  writeFileSync(join(root, "plugins/pi-roam-shared/connect.ts"), "export const connect = true;\n");
  writeFileSync(join(plugin, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "nodetool.canvas" }));
  writeFileSync(join(plugin, "server.ts"), 'export { version } from "@nodetool-ai/canvas-core";');
  writeFileSync(join(plugin, "view/board.module.css"), ".board { display: grid; }");
  writeFileSync(join(plugin, "node_modules/installed"), "unchanged");
  writeFileSync(join(plugin, ".env"), "unrelated");
});

afterEach(() => rmSync(root, { force: true, recursive: true }));

function runEnv(cwd, release = root, envOverrides = {}) {
  const home = join(root, "home");
  return {
    ...process.env, HOME: home, USERPROFILE: home, INIT_CWD: cwd, PI_ROAM_RELEASE: release,
    npm_config_cache: join(root, "cache"), npm_config_offline: "true", npm_config_update_notifier: "false",
    ...envOverrides
  };
}

function run(command, args, cwd, release = root, envOverrides = {}) {
  return spawnSync(command, args, {
    cwd, encoding: "utf8", timeout: 30_000,
    env: runEnv(cwd, release, envOverrides)
  });
}

function runAsync(command, args, cwd, release = root, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, env: runEnv(cwd, release, envOverrides), stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); }, 30_000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function stage(envOverrides) {
  return run(process.execPath, ["scripts/setup-pi-roam-canvas.mjs", "--stage", target], root, root, envOverrides);
}

function npm(args, cwd, release, envOverrides) {
  const invocation = packageManagerInvocation("npm", args);
  return run(invocation.command, invocation.args, cwd, release, envOverrides);
}

function npmAsync(args, cwd, release, envOverrides) {
  const invocation = packageManagerInvocation("npm", args);
  return runAsync(invocation.command, invocation.args, cwd, release, envOverrides);
}

function packSdk(release) {
  const source = join(root, "sdk");
  const destination = join(release, "tarballs");
  mkdirSync(destination, { recursive: true });
  mkdirSync(source);
  writeFileSync(join(source, "package.json"), JSON.stringify({
    name: sdk, version: manifest.devDependencies[sdk], type: "module"
  }));
  const result = npm(["pack", "--ignore-scripts", "--pack-destination", destination], source);
  expect(result.status, result.stderr).toBe(0);
}

it("stages a folder with only the local core and stage, without resolving Pi's SDK, react or changing the checkout", () => {
  const result = stage();
  expect(result.status, result.stderr).toBe(0);
  const staged = JSON.parse(read(join(target, "package.json")));
  expect(staged.peerDependencies).toEqual(manifest.peerDependencies);
  expect(staged.devDependencies).toEqual(manifest.devDependencies);
  for (const dep of [core, stagePkg, sharedPkg]) {
    expect(staged.dependencies[dep]).toMatch(/^file:\.\/[^/]+\.tgz$/);
    expect(existsSync(join(target, staged.dependencies[dep].slice(5)))).toBe(true);
    expect(lstatSync(join(target, "node_modules", dep)).isSymbolicLink()).toBe(false);
    expect(existsSync(join(target, "node_modules", dep, "dist/.nodetool-build-stamp"))).toBe(false);
  }
  expect(staged.scripts?.setup).toBeUndefined();
  expect(read(join(target, "node_modules", core, "dist/index.js"))).toContain("version = 1");
  expect(read(join(target, "node_modules", stagePkg, "dist/index.js"))).toContain("stage = true");
  expect(read(join(target, "node_modules", stagePkg, "dist/stage.css"))).toContain("isolation: isolate");
  expect(readdirSync(join(target, "node_modules")).filter((entry) => entry !== ".package-lock.json")).toEqual(["@nodetool-ai"]);
  expect(existsSync(join(target, "node_modules/react"))).toBe(false);
  expect(existsSync(join(target, "node_modules", stagePkg, "node_modules"))).toBe(false);
  for (const file of ["server.ts", "plugin.json", "view/board.module.css"]) {
    expect(read(join(target, file))).toBe(read(join(plugin, file)));
  }
  for (const file of [".env", "node_modules/installed", "node_modules/" + sdk]) {
    expect(existsSync(join(target, file))).toBe(false);
  }
  expect(read(join(plugin, "node_modules/installed"))).toBe("unchanged");
  expect(JSON.parse(read(join(plugin, "package.json")))).toEqual(manifest);
}, 40_000);

it("stages offline with a warm cache containing registry-resolvable react without installing react or nested node_modules", async () => {
  const reactDir = join(root, "fake-react");
  mkdirSync(reactDir, { recursive: true });
  writeFileSync(join(reactDir, "package.json"), JSON.stringify({ name: "react", version: "19.2.7", main: "index.js" }));
  writeFileSync(join(reactDir, "index.js"), "export const version = '19.2.7';\n");
  const packed = npm(["pack", "--json", "--ignore-scripts", "--pack-destination", root], reactDir);
  expect(packed.status, packed.stderr).toBe(0);
  const [{ filename }] = JSON.parse(packed.stdout);
  const tarballBytes = readFileSync(join(root, filename));
  const shasum = createHash("sha1").update(tarballBytes).digest("hex");
  const integrity = "sha512-" + createHash("sha512").update(tarballBytes).digest("base64");

  const server = createServer((req, res) => {
    res.setHeader("Connection", "close");
    if (req.url === "/react") {
      const registryUrl = `http://127.0.0.1:${server.address().port}`;
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" });
      res.end(JSON.stringify({
        name: "react",
        "dist-tags": { latest: "19.2.7" },
        versions: {
          "19.2.7": {
            name: "react",
            version: "19.2.7",
            main: "index.js",
            dist: {
              tarball: `${registryUrl}/react/-/${filename}`,
              shasum,
              integrity
            }
          }
        }
      }));
      return;
    }
    if (req.url === `/react/-/${filename}`) {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(tarballBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const registryUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const seedDir = join(root, "seed-cache");
    mkdirSync(seedDir, { recursive: true });
    writeFileSync(join(seedDir, "package.json"), JSON.stringify({
      private: true,
      dependencies: { react: "^19.2.7" }
    }));
    const seeded = await npmAsync(
      ["install", "--workspaces=false", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"],
      seedDir,
      root,
      { npm_config_registry: registryUrl, npm_config_offline: "false" }
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    expect(existsSync(join(seedDir, "node_modules/react/package.json"))).toBe(true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }

  // Verify offline install without --legacy-peer-deps resolves react from the warm cache.
  const probeDir = join(root, "peer-probe");
  mkdirSync(probeDir, { recursive: true });
  const corePacked = npm(["pack", "--json", "--ignore-scripts", "--pack-destination", probeDir], join(root, "packages/canvas-core"));
  expect(corePacked.status, corePacked.stderr).toBe(0);
  const stagePacked = npm(["pack", "--json", "--ignore-scripts", "--pack-destination", probeDir], join(root, "packages/canvas-stage"));
  expect(stagePacked.status, stagePacked.stderr).toBe(0);
  const [{ filename: coreTgz }] = JSON.parse(corePacked.stdout);
  const [{ filename: stageTgz }] = JSON.parse(stagePacked.stdout);
  writeFileSync(join(probeDir, "package.json"), JSON.stringify({
    private: true,
    dependencies: { [core]: "file:./" + coreTgz, [stagePkg]: "file:./" + stageTgz }
  }));
  const offlineEnv = { npm_config_registry: registryUrl, npm_config_offline: "true" };
  const probe = npm(
    ["install", "--workspaces=false", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", "--offline"],
    probeDir,
    root,
    offlineEnv
  );
  expect(probe.status, probe.stderr).toBe(0);
  expect(JSON.parse(read(join(probeDir, "node_modules/react/package.json"))).version).toBe("19.2.7");

  const result = stage(offlineEnv);
  expect(result.status, result.stderr).toBe(0);
  for (const dep of [core, stagePkg]) {
    expect(lstatSync(join(target, "node_modules", dep)).isSymbolicLink()).toBe(false);
  }
  expect(readdirSync(join(target, "node_modules")).filter((entry) => entry !== ".package-lock.json")).toEqual(["@nodetool-ai"]);
  expect(existsSync(join(target, "node_modules/react"))).toBe(false);
  expect(existsSync(join(target, "node_modules", stagePkg, "node_modules"))).toBe(false);
}, 40_000);

it("fails staging and cleans up if react is installed into staged node_modules", () => {
  const reactDir = join(root, "fake-react");
  mkdirSync(reactDir, { recursive: true });
  writeFileSync(join(reactDir, "package.json"), JSON.stringify({ name: "react", version: "19.2.7", main: "index.js" }));
  writeFileSync(join(reactDir, "index.js"), "export const version = '19.2.7';\n");
  const packed = npm(["pack", "--json", "--ignore-scripts", "--pack-destination", root], reactDir);
  expect(packed.status, packed.stderr).toBe(0);
  const [{ filename }] = JSON.parse(packed.stdout);
  writeFileSync(join(root, "packages/canvas-stage/package.json"), JSON.stringify({
    name: stagePkg, private: true, type: "module", version: manifest.dependencies[stagePkg],
    exports: { ".": "./dist/index.js", "./styles.css": "./dist/stage.css" },
    files: stageFiles,
    dependencies: { [core]: manifest.dependencies[core], react: "file:" + join(root, filename) }
  }));

  const result = stage();
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/must not install react/);
  expect(existsSync(target)).toBe(false);
}, 40_000);

it("requires canvas-stage version parity and built stage.css before staging", () => {
  rmSync(join(root, "packages/canvas-stage/dist/stage.css"));
  const missingCss = stage();
  expect(missingCss.status).toBe(1);
  expect(missingCss.stderr).toMatch(/npm run build --workspace=packages\/canvas-stage/);

  writeFileSync(join(root, "packages/canvas-stage/dist/stage.css"), ".nt-stage-root {}\n");
  writeFileSync(join(plugin, "package.json"), JSON.stringify({
    ...manifest,
    dependencies: { ...manifest.dependencies, [stagePkg]: "0.0.1" }
  }));
  const mismatch = stage();
  expect(mismatch.status).toBe(1);
  expect(mismatch.stderr).toMatch(/@nodetool-ai\/canvas-stage dependency to 0\.1\.0/);
});

it("keeps Pi's required SDK declaration in the stage without including test and lint tools", () => {
  writeFileSync(join(plugin, "package.json"), JSON.stringify({
    ...manifest,
    devDependencies: { ...manifest.devDependencies, typescript: "6.0.2" }
  }));
  const result = stage();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(read(join(target, "package.json"))).devDependencies).toEqual({ [sdk]: "1.0.0" });
}, 40_000);

it("refuses an existing destination without touching its contents", () => {
  mkdirSync(target);
  writeFileSync(join(target, "existing"), "unchanged");
  const result = stage();
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/already exists/);
  expect(read(join(target, "existing"))).toBe("unchanged");
});

it("stages relative to the npm caller and creates missing parent folders", () => {
  const caller = join(root, "caller");
  mkdirSync(caller);
  const relative = "new folder/nested/canvas";
  const result = npm(["--prefix", plugin, "run", "setup", "--", "--stage", relative], caller);
  expect(result.status, result.stderr).toBe(0);
  expect(read(join(caller, relative, "plugin.json"))).toBe(read(join(plugin, "plugin.json")));
  expect(existsSync(join(plugin, "new folder"))).toBe(false);
}, 40_000);

it.each(["direct", "linked"])("rejects a %s stage inside the plugin before creating parents", (kind) => {
  const alias = join(root, "plugin link");
  if (kind === "linked") {
    symlinkSync(plugin, alias, "junction");
  }
  target = kind === "linked" ? join(alias, "nested", "canvas") : join(plugin, "nested");
  const result = stage();
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/outside the plugin/i);
  expect(existsSync(join(plugin, "nested"))).toBe(false);
});

it.each(["relative", "empty", "no root modules"])("installs the local development SDK offline (%s)", (kind) => {
  const caller = join(root, "caller");
  mkdirSync(caller);
  const local = join(caller, "local release");
  const release = kind === "empty" ? join(root, "home/.local/share/pi-roam-release") : local;
  packSdk(release);
  if (kind !== "no root modules") {
    mkdirSync(join(root, "node_modules"));
  }
  const configured = kind === "relative" ? "local release" : kind === "empty" ? "" : release;
  const result = npm(["--prefix", plugin, "run", "setup"], caller, configured);
  expect(result.status, result.stderr).toBe(0);
  for (const dep of [core, stagePkg, sharedPkg, sdk]) {
    const installed = join(plugin, "node_modules", dep);
    expect(lstatSync(installed).isSymbolicLink()).toBe(false);
    expect(JSON.parse(read(join(installed, "package.json"))).name).toBe(dep);
  }
  expect(read(join(plugin, "node_modules", core, "dist/index.js"))).toContain("version = 1");
  expect(read(join(plugin, "node_modules", stagePkg, "dist/stage.css"))).toContain("isolation: isolate");
  expect(existsSync(join(plugin, "node_modules/installed"))).toBe(false);
  expect(JSON.parse(read(join(plugin, "package.json")))).toEqual(manifest);
  expect(readdirSync(join(root, "node_modules"))).toEqual([]);
}, 40_000);

it("keeps installed modules when the SDK falls back to npm and the registry is offline", () => {
  mkdirSync(join(root, "node_modules"));
  mkdirSync(join(root, "tarballs"));
  const result = npm(["--prefix", plugin, "run", "setup"], root, root);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/ENOTCACHED|only-if-cached/);
  expect(read(join(plugin, "node_modules/installed"))).toBe("unchanged");
  expect(JSON.parse(read(join(plugin, "package.json")))).toEqual(manifest);
  expect(readdirSync(join(root, "node_modules"))).toEqual([]);
}, 40_000);
