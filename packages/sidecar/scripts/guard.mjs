// The dependency guard of the sidecar (sidecar.md 4.1, rules R1 and R4).
// The bundle's inputs, read from the esbuild metafile, and the package's
// production dependency closure contain no package that owns data or reads
// the keychain. The bundle and its inputs contain no native addon.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

/** Packages the sidecar must not contain (R1): the data owners and the keychain. */
export const FORBIDDEN_PACKAGES = new Set([
  "@nodetool-ai/models",
  "@nodetool-ai/models-core",
  "@nodetool-ai/database-sqlite",
  "@nodetool-ai/database-postgres",
  "@nodetool-ai/security",
  "better-sqlite3",
  "keytar"
]);

/**
 * Native addons an import of the bundle resolves to a throwing module (R4).
 * A forbidden package is never stubbed here: its import must reach the
 * metafile, where the guard finds it.
 */
export const NATIVE_ADDONS = new Set([
  "sharp",
  "node-av",
  "@napi-rs/canvas",
  "@mediabunny/server",
  "node-llama-cpp",
  "@fugood/whisper.node",
  "onnxruntime-node",
  "onnxruntime-common",
  "@huggingface/transformers",
  "webgpu",
  "fsevents"
]);

/** Optional addons whose importer loads them in a try block: the load fails and the importer falls back to JavaScript. */
export const LOAD_FAILING = new Set(["bufferutil", "utf-8-validate", "msgpackr-extract"]);

/** The package name of a module specifier. */
export function packageNameOf(specifier) {
  return specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
}

/** The module an addon import resolves to: a proxy that throws at every use. */
function throwingModule(name) {
  return `
    const fail = () => { throw new Error("not available in the sidecar: " + ${name}); };
    const proxy = new Proxy(fail, {
      get(_target, prop) {
        if (prop === "__esModule") return false;
        if (prop === "default") return proxy;
        if (prop === Symbol.toPrimitive || prop === "then") return undefined;
        return new Proxy(fail, { apply: fail, construct: fail, get: fail });
      },
      apply: fail,
      construct: fail
    });
    module.exports = proxy;`;
}

/** An optional addon its importer loads in a try block: the load itself fails, and the importer falls back. */
function failingLoad(name) {
  return `throw new Error("not available in the sidecar: " + ${name});`;
}

/**
 * The esbuild plugin that resolves each import of {@link NATIVE_ADDONS},
 * {@link LOAD_FAILING} and every `.node` file to a stub, so the bundle ships
 * no native addon (R4). tests/tier1-smoke.test.ts bundles with it.
 */
export function nativeAddonStubs() {
  return {
    name: "native-addons",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        const root = packageNameOf(args.path);
        if (NATIVE_ADDONS.has(root) || LOAD_FAILING.has(root) || args.path.endsWith(".node")) {
          return { path: args.path, namespace: "native-addon" };
        }
        return undefined;
      });
      b.onLoad({ filter: /.*/, namespace: "native-addon" }, (args) => {
        const name = JSON.stringify(args.path);
        return { loader: "js", contents: LOAD_FAILING.has(packageNameOf(args.path)) ? failingLoad(name) : throwingModule(name) };
      });
    }
  };
}

/** Whether the package in `dir` with `manifest` builds or loads a native addon. */
export function isNativeAddonPackage(dir, manifest) {
  if (manifest.gypfile || manifest.napi || existsSync(join(dir, "binding.gyp"))) return true;
  const deps = { ...manifest.dependencies, ...manifest.optionalDependencies };
  return ["node-gyp-build", "prebuild-install", "node-addon-api", "bindings"].some((name) => name in deps);
}

function readManifest(dir) {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
}

/** The nearest folder at or above `file` that holds a package.json with a name. */
function owningPackage(file, cache) {
  let dir = dirname(file);
  const visited = [];
  while (true) {
    if (cache.has(dir)) {
      const found = cache.get(dir);
      for (const seen of visited) cache.set(seen, found);
      return found;
    }
    visited.push(dir);
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.name === "string") {
        const found = { name: manifest.name, dir, manifest };
        for (const seen of visited) cache.set(seen, found);
        return found;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      for (const seen of visited) cache.set(seen, null);
      return null;
    }
    dir = parent;
  }
}

/**
 * Check the inputs of an esbuild metafile. Input paths are relative to
 * `cwd`, the working folder of the build. A plugin namespace input, such as
 * `native-addon:sharp`, is the throwing module and passes.
 */
export function inspectMetafile(metafile, cwd) {
  const violations = [];
  const packages = new Set();
  const cache = new Map();
  const inputs = Object.keys(metafile.inputs ?? {});
  for (const input of inputs) {
    if (/^[a-z-]+:/.test(input) && !isAbsolute(input)) continue;
    const file = resolve(cwd, input);
    if (file.endsWith(".node")) {
      violations.push(`bundle input is a native addon file: ${input}`);
      continue;
    }
    const owner = owningPackage(file, cache);
    if (!owner) continue;
    packages.add(owner.name);
    if (FORBIDDEN_PACKAGES.has(owner.name)) {
      violations.push(`bundle input from forbidden package ${owner.name}: ${input}`);
    } else if (isNativeAddonPackage(owner.dir, owner.manifest)) {
      violations.push(`bundle input from native addon package ${owner.name}: ${input}`);
    }
  }
  return { violations, inputs: inputs.length, packages: packages.size };
}

/** Every `.node` file under `dir`. */
export function nodeFilesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".node"))
    .map((entry) => join(entry.parentPath, entry.name));
}

function resolvePackageDir(name, fromDir) {
  let dir = fromDir;
  while (true) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The production dependency closure of the package in `packageDir`, resolved
 * the way Node resolves it: dependencies, optional dependencies and required
 * peers. Each entry names the package that pulled it in first.
 */
export function productionClosure(packageDir) {
  const root = readManifest(packageDir);
  const pulledBy = new Map();
  const pending = [{ dir: realpathSync(packageDir), name: root.name }];
  while (pending.length > 0) {
    const { dir, name } = pending.shift();
    const manifest = readManifest(dir);
    const names = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies });
    for (const peer of Object.keys(manifest.peerDependencies ?? {})) {
      if (!manifest.peerDependenciesMeta?.[peer]?.optional) names.push(peer);
    }
    for (const dependency of names) {
      if (pulledBy.has(dependency) || dependency === root.name) continue;
      pulledBy.set(dependency, name);
      const resolved = resolvePackageDir(dependency, dir);
      if (resolved) pending.push({ dir: resolved, name: dependency });
    }
  }
  return pulledBy;
}

/** The chain from the root package to `name`, root first. */
export function chainOf(closure, name, rootName) {
  const chain = [name];
  let current = name;
  while (closure.has(current) && closure.get(current) !== rootName) {
    current = closure.get(current);
    chain.unshift(current);
  }
  chain.unshift(rootName);
  return chain.join(" -> ");
}

/** Check the production closure for forbidden packages. */
export function inspectClosure(packageDir) {
  const rootName = readManifest(packageDir).name;
  const closure = productionClosure(packageDir);
  const violations = [...FORBIDDEN_PACKAGES]
    .filter((name) => closure.has(name))
    .map((name) => `production dependency on forbidden package ${name}: ${chainOf(closure, name, rootName)}`);
  return { violations, packages: closure.size };
}
