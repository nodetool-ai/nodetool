// The one build library for guest bundles: the job guest (guest/build.mjs)
// and the service modules of docs/plans/native-apps/service-modules.md.
//
//   guestBuildOptions()   the esbuild options every guest bundle shares.
//   jobGuestPlugins()     the capability plugins of the job guest, ahead of
//                         its profile's own plugins.
//   buildServiceModule()  bundles one service module under the module
//                         contract and its slice table, checks its needs
//                         against the contract, writes <name>.js,
//                         <name>.manifest.json and, with a compiler,
//                         <name>.bin.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { bundleAssetPlugins } from "./bundle-assets-build.mjs";
import { ModuleGraph } from "./contract-analysis.mjs";
import { hostModulesPlugin } from "./host-modules.mjs";
import { imageNodePlugin } from "./host/image-node-plugin.mjs";
import { capabilityPlugins } from "./host/plugins.mjs";
import { MODULES } from "./module-contract.mjs";
import { checkContract, contractKey, contractPlugin } from "./module-contract-build.mjs";
import { providerCapabilitiesPlugin } from "./provider-capabilities-plugin.mjs";
import { lazyTextEncodingBanner } from "./text-encoding-banner.mjs";

const guestDir = dirname(fileURLToPath(import.meta.url));

export const HOST_API = 1;

/**
 * The contract specifiers each need depends on. `fetch` and `publicFetch`
 * use the guest's global fetch (host/fetch.mjs), which every bundle has.
 */
export const NEED_SPECIFIERS = {
  db: ["node:sqlite"],
  folders: ["node:fs", "node:fs/promises"],
  fetch: [],
  publicFetch: [],
  sandbox: ["@nodetool-ai/agents/js-sandbox"],
  spawn: ["node:child_process"]
};

/**
 * The slice table: per module name, the imports that resolve to a guest file
 * (relative to guest/) in place of the real code. A key is a bare specifier,
 * or a repository path under packages/ or node_modules/ that replaces the
 * file wherever a relative import reaches it. An export that a slice lacks
 * fails the build.
 */
export const SLICES = {
  reads: {
    "text-encoding": "shims/text-encoding.mjs",
    // zod's other locales are about 220 KB of a bundle with a 2 MB limit.
    "node_modules/zod/v4/locales/index.js": "shims/zod-locales.mjs"
  },
  documents: {
    // QuickJS host-bridge shims for Node builtins and lazy TextEncoding globals.
    "node:async_hooks": "host/async-hooks.mjs",
    "node:timers/promises": "host/timers-promises.mjs",
    "node:os": "host/folders-os.mjs",
    "node:crypto": "host/folders-crypto.mjs",
    "text-encoding": "shims/text-encoding.mjs",
    // Real @nodetool-ai/config for settings (isCloudProfileEnv/settingCatalog),
    // which contractPlugin() otherwise stubs for the job guest.
    "@nodetool-ai/config": "@nodetool-ai/config",
    // Real guest-safe subpaths for project folder locking & lookup (bypasses the
    // job-guest server-only classification on @nodetool-ai/asset-services).
    "@nodetool-ai/asset-services/project-asset": "@nodetool-ai/asset-services/folder-locks",
    "@nodetool-ai/asset-services/project-asset-file": "@nodetool-ai/asset-services/project-asset-file",
    // @nodetool-ai/runtime/workspace currently re-exports through runtime-core's
    // root barrel, which references openai in its unused remote text adapter.
    openai: "shims/empty.cjs"
  }
};

/** The esbuild options every guest bundle shares. */
export async function guestBuildOptions({ entry, outfile, plugins, logLevel = "warning" }) {
  return {
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    outfile,
    banner: { js: await lazyTextEncodingBanner() },
    write: false,
    metafile: true,
    // Smaller source to parse and keep. Names stay: node code and stack traces read them.
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: "none",
    plugins,
    logLevel
  };
}

export function jobGuestPlugins() {
  return [providerCapabilitiesPlugin(), imageNodePlugin(), ...capabilityPlugins(), ...bundleAssetPlugins()];
}

/** Each need whose specifier the contract does not provide, with the reason. */
export function unprovidedNeeds(needs) {
  const missing = [];
  for (const [need, value] of Object.entries(needs ?? {})) {
    if (value === undefined || value === false || (Array.isArray(value) && value.length === 0)) continue;
    for (const spec of NEED_SPECIFIERS[need] ?? []) {
      const record = MODULES[contractKey(spec)];
      if (!record?.provider) {
        const why = record?.whole ? ` (${record.whole.reason}: ${record.whole.note})` : "";
        missing.push({ need, specifier: spec, message: `need "${need}" requires ${spec}, which the guest module contract does not provide${why}` });
      }
    }
  }
  return missing;
}

function checkManifest(manifest) {
  const fail = (message) => { throw new Error(`service module ${manifest?.name ?? "?"}: ${message}`); };
  if (typeof manifest?.name !== "string" || !/^[a-z][a-z0-9-]*$/.test(manifest.name)) fail("name must be a lowercase identifier");
  if (!Number.isInteger(manifest.version) || manifest.version < 1) fail("version must be a positive integer");
  if (manifest.hostApi !== HOST_API) fail(`hostApi must be ${HOST_API}`);
  if (!["serial", "concurrent"].includes(manifest.concurrency)) fail('concurrency must be "serial" or "concurrent"');
  for (const need of Object.keys(manifest.needs ?? {})) {
    if (!(need in NEED_SPECIFIERS)) fail(`unknown need "${need}"`);
  }
  const procedures = Object.entries(manifest.procedures ?? {});
  if (procedures.length === 0) fail("it has no procedures");
  for (const [name, p] of procedures) {
    if (!["call", "stream"].includes(p?.shape)) fail(`procedure ${name}: shape must be "call" or "stream"`);
    if (!["read", "write"].includes(p?.effect)) fail(`procedure ${name}: effect must be "read" or "write"`);
  }
  const missing = unprovidedNeeds(manifest.needs);
  if (missing.length) fail(missing.map((m) => m.message).join("; "));
}

const repoDir = join(guestDir, "../../..");

function resolveSliceTarget(file) {
  if (isAbsolute(file)) return file;
  if (file.startsWith("@")) return fileURLToPath(import.meta.resolve(file));
  return join(guestDir, file);
}

export function slicePlugin(slice) {
  const entries = new Map();
  const files = new Map();
  for (const [key, file] of Object.entries(slice ?? {})) {
    const target = resolveSliceTarget(file);
    if (key.startsWith("packages/") || key.startsWith("node_modules/")) files.set(join(repoDir, key), target);
    else entries.set(key, target);
  }
  return {
    name: "service-module-slice",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (entries.has(args.path)) return { path: entries.get(args.path) };
        if (args.path.startsWith(".")) {
          const target = files.get(join(args.resolveDir, args.path));
          if (target) return { path: target };
        }
        return undefined;
      });
    }
  };
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Builds one service module. `manifest` has the plan's shape: name, version,
 * hostApi, concurrency, needs, procedures ({shape, effect, transaction?}).
 * `compiler` is a nodetool-graph-runner binary for the bytecode step.
 * Returns the paths it wrote.
 */
export async function buildServiceModule({ entry, outDir, manifest, slices = SLICES, compiler }) {
  checkManifest(manifest);
  const outfile = join(outDir, `${manifest.name}.js`);
  const plugins = [slicePlugin(slices[manifest.name]), ...capabilityPlugins(), hostModulesPlugin(), contractPlugin()];
  const result = await build(await guestBuildOptions({ entry, outfile, plugins, logLevel: "silent" }));
  // A slice replaces its specifier, so the contract does not classify it.
  const sliced = new Set(Object.keys(slices[manifest.name] ?? {}));
  const graph = new ModuleGraph(result.metafile, (spec) => !sliced.has(spec) && contractKey(spec) !== null);
  const problems = await checkContract(graph.importedNames(), { complete: false });
  if (problems.length) {
    throw new Error(`service module ${manifest.name}: the guest module contract (guest/module-contract.mjs) does not match the bundle:\n  - ${problems.join("\n  - ")}`);
  }
  const output = result.outputFiles.find((f) => f.path.endsWith(".js"));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outfile, output.contents);
  const bundle = { sha256: sha256(output.contents) };
  let bytecode = null;
  if (compiler) {
    bytecode = join(outDir, `${manifest.name}.bin`);
    const run = spawnSync(compiler, ["compile", "--bundle", outfile, "--out", bytecode], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`service module ${manifest.name}: bytecode compile failed: ${run.stderr || run.error}`);
    bundle.bytecodeSha256 = sha256(readFileSync(bytecode));
  }
  const { name, version, hostApi, concurrency, needs = {}, procedures } = manifest;
  const manifestPath = join(outDir, `${name}.manifest.json`);
  writeFileSync(manifestPath, `${JSON.stringify({ name, version, hostApi, concurrency, needs, procedures, bundle }, null, 2)}\n`);
  return { bundle: outfile, manifest: manifestPath, bytecode };
}

const GUEST_LICENSE_FILE_RE = /^(licen[cs]e|copying|notice|copyright)/i;
const GUEST_ASSET_PACKAGE_BY_DIR = Object.freeze({
  manifold: "manifold-3d",
  rapier: "@dimforge/rapier3d-compat",
  "text-encoding": "text-encoding",
  tiktoken: "js-tiktoken"
});

function guestLicenseFilesIn(dir) {
  if (!dir || !existsSync(dir)) { return []; }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && GUEST_LICENSE_FILE_RE.test(entry.name))
    .map((entry) => join(dir, entry.name))
    .sort();
}

function sourcePointerForPackage(pkgJson, name) {
  const repoUrl = typeof pkgJson.repository === "string"
    ? pkgJson.repository
    : pkgJson.repository?.url;
  const normalized = repoUrl
    ? repoUrl.replace(/^git\+/, "").replace(/\.git$/, ".git")
    : null;
  if (normalized) { return normalized; }
  if (pkgJson.homepage) { return pkgJson.homepage; }
  return `https://www.npmjs.com/package/${name}/v/${pkgJson.version}`;
}

const MIT_TEXT = (copyright) => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const ISC_TEXT = (copyright) => `${copyright}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

const UNLICENSE_TEXT = `This is free and unencumbered software released into the public domain.

Anyone is free to copy, modify, publish, use, compile, sell, or
distribute this software, either in source code form or as a compiled
binary, for any purpose, commercial or non-commercial, and by any
means.

In jurisdictions that recognize copyright laws, the author or authors
of this software dedicate any and all copyright interest in the
software to the public domain. We make this dedication for the benefit
of the public at large and to the detriment of our heirs and
successors. We intend this dedication to be an overt act of
relinquishment in perpetuity of all present and future rights to this
software under copyright law.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR
OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.

For more information, please refer to <https://unlicense.org/>`;

function readApache20Text(repoRoot) {
  for (const candidate of [
    join(repoRoot, "native/daemon/licenses/drizzle-orm.txt"),
    join(repoDir, "native/daemon/licenses/drizzle-orm.txt"),
    join(repoDir, "native/graph-runner/licenses/tesseract.txt")
  ]) {
    if (existsSync(candidate)) {
      return readFileSync(candidate, "utf8").replaceAll("\r\n", "\n").trim();
    }
  }
  throw new Error("Missing canonical Apache-2.0 license text in repository");
}

/**
 * Reviewed license texts for bundled npm packages whose published tarballs
 * omit a standalone LICENSE file. Each entry pins the reviewed SPDX license
 * so a license change in an upgrade fails closed instead of using stale text.
 */
const REVIEWED_GUEST_LICENSE_FALLBACKS = Object.freeze({
  "@1password/sdk": {
    spdx: "MIT",
    text: () => MIT_TEXT("Copyright (c) 2024 1Password")
  },
  "@1password/sdk-core": {
    spdx: "MIT",
    text: () => MIT_TEXT("Copyright (c) 2024 1Password")
  },
  "@dimforge/rapier3d-compat": {
    spdx: "Apache-2.0",
    text: (repoRoot) => `Copyright (c) Dimforge\n\n${readApache20Text(repoRoot)}`
  },
  "@nodable/entities": {
    spdx: "MIT",
    text: () => MIT_TEXT("Copyright (c) 2026 Nodable")
  },
  boolbase: {
    spdx: "ISC",
    text: () => ISC_TEXT("Copyright (c) 2014-2015, Felix Boehm <me@feedic.com>")
  },
  "glob-to-regex.js": {
    spdx: "Apache-2.0",
    text: (repoRoot) => `Copyright (c) streamich\n\n${readApache20Text(repoRoot)}`
  },
  "js-tiktoken": {
    spdx: "MIT",
    text: () => MIT_TEXT("Copyright (c) 2022 OpenAI, Shantanu Jain")
  },
  postgres: {
    spdx: "Unlicense",
    text: () => UNLICENSE_TEXT
  },
  "tiny-case": {
    spdx: "MIT",
    text: () => MIT_TEXT("Copyright (c) Jason Quense")
  }
});

const SUBSTANTIVE_LICENSE_TERMS_RE =
  /(permission is hereby granted|redistribution and use|apache license|public domain|without warranty|permission to use,\s*copy,\s*modify)/i;

function extractReadmeLicenseSection(pkgDir) {
  for (const readmeName of ["README.md", "readme.md", "README.MD", "Readme.md"]) {
    const readmePath = join(pkgDir, readmeName);
    if (!existsSync(readmePath)) { continue; }
    const content = readFileSync(readmePath, "utf8").replaceAll("\r\n", "\n");
    const match = /^(#{1,4})\s*licen[cs]e\b[^\n]*\n([\s\S]*)$/im.exec(content);
    if (!match) { continue; }
    const level = match[1].length;
    const tail = match[2];
    const nextHeading = new RegExp(`^#{1,${level}}\\s+`, "m").exec(tail);
    const section = (nextHeading ? tail.slice(0, nextHeading.index) : tail).trim();
    if (section.length >= 120 && SUBSTANTIVE_LICENSE_TERMS_RE.test(section)) {
      return section;
    }
  }
  return null;
}

/**
 * Reviewed repository license files for bundled npm packages that omit a
 * standalone LICENSE file. Keyed by full package name (never stripping
 * `@scope/`) and pinned to the reviewed SPDX identifier so license changes
 * fail closed.
 */
const REVIEWED_REPO_LICENSE_FALLBACKS = Object.freeze({
  "drizzle-orm": {
    spdx: "Apache-2.0",
    files: (repoRoot) => [join(repoRoot, "native/daemon/licenses/drizzle-orm.txt")]
  },
  "yoga-layout": {
    spdx: "MIT",
    files: (repoRoot) => [
      join(repoRoot, "native/timeline-player/third_party/yoga/LICENSE"),
      join(repoDir, "native/timeline-player/third_party/yoga/LICENSE")
    ]
  }
});

function repoFallbackLicenseFiles(name, rawLicense, version, repoRoot) {
  const reviewed = REVIEWED_REPO_LICENSE_FALLBACKS[name];
  if (!reviewed) { return []; }
  if (reviewed.spdx !== rawLicense) {
    throw new Error(
      `Bundled guest dependency ${name}@${version} changed license from reviewed ${reviewed.spdx} to ${rawLicense}`
    );
  }
  for (const candidate of reviewed.files(repoRoot)) {
    if (existsSync(candidate)) { return [candidate]; }
  }
  return [];
}

function packageNoticeEntry(name, pkgDir, repoRoot) {
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`Missing package.json for bundled guest dependency ${name} at ${pkgDir}`);
  }
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  const rawLicense = typeof pkgJson.license === "string"
    ? pkgJson.license.trim()
    : (pkgJson.license?.type
      ?? (Array.isArray(pkgJson.licenses) ? pkgJson.licenses.map((l) => l.type ?? l).join(" OR ").trim() : ""));
  const version = pkgJson.version ?? "unknown";
  if (!rawLicense || /^UNSPECIFIED$/i.test(rawLicense)) {
    throw new Error(`Bundled guest dependency ${name}@${version} has no declared SPDX license (UNSPECIFIED)`);
  }
  let files = guestLicenseFilesIn(pkgDir);
  if (files.length === 0) {
    files = repoFallbackLicenseFiles(name, rawLicense, version, repoRoot);
  }
  let text = "";
  if (files.length > 0) {
    text = files.map((file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim()).filter(Boolean).join("\n\n");
  }
  if (!text) {
    const fromReadme = extractReadmeLicenseSection(pkgDir);
    if (fromReadme) { text = fromReadme; }
  }
  if (!text) {
    const reviewed = REVIEWED_GUEST_LICENSE_FALLBACKS[name];
    if (reviewed) {
      if (reviewed.spdx !== rawLicense) {
        throw new Error(
          `Bundled guest dependency ${name}@${version} changed license from reviewed ${reviewed.spdx} to ${rawLicense}`
        );
      }
      text = reviewed.text(repoRoot).trim();
    }
  }
  if (!text) {
    throw new Error(
      `No verified license text for bundled guest dependency ${name}@${version} (${rawLicense}) at ${pkgDir}`
    );
  }
  const noteLines = [`License: ${rawLicense}`];
  const isCopyleftOrMpl = /\b(MPL|LGPL|GPL|AGPL)\b/i.test(rawLicense);
  if (isCopyleftOrMpl) {
    noteLines.push(`Source: ${sourcePointerForPackage(pkgJson, name)}`);
  }
  return { name: `${name} ${version}`, note: noteLines.join("\n"), text };
}

function readBundledFontCatalog(repoRoot) {
  const catalogPath = join(repoRoot, "packages/timeline/src/fonts/catalog.ts");
  if (!existsSync(catalogPath)) {
    throw new Error(`Bundled font catalog missing: ${catalogPath}`);
  }
  const source = readFileSync(catalogPath, "utf8");
  const arrayBody = /export const BUNDLED_FONTS[^=]*=\s*\[([\s\S]*?)\n\];/.exec(source)?.[1]
    ?? /export const BUNDLED_FONTS[^=]*=\s*\[([\s\S]*?)\];/.exec(source)?.[1]
    ?? "";
  const entries = [];
  for (const block of arrayBody.matchAll(/\{([^{}]*)\}/g)) {
    const body = block[1];
    const file = /file:\s*"([^"]+)"/.exec(body)?.[1];
    const family = /family:\s*"([^"]+)"/.exec(body)?.[1];
    const license = /license:\s*"([^"]+)"/.exec(body)?.[1];
    if (file && family && license) {
      entries.push({ file, family, license });
    }
  }
  return entries;
}

function resolveNodeModuleDir(name, repoRoot) {
  const direct = join(repoRoot, "node_modules", name);
  if (existsSync(join(direct, "package.json"))) { return direct; }
  throw new Error(`Could not locate bundled guest dependency ${name} under ${join(repoRoot, "node_modules")}`);
}

/**
 * Collect third-party notices for a built `guest.js` bundle from its esbuild
 * metafile and sibling `guest.assets/` directory. Fails closed on unknown
 * asset subdirectories or missing font licenses.
 */
export function generateGuestNotices({ metafile, assetsDir, repoRoot = repoDir }) {
  const packagesByDir = new Map();
  for (const input of Object.keys(metafile?.inputs ?? {})) {
    const normalized = input.replaceAll("\\", "/");
    // Skip esbuild virtual/plugin-namespaced keys (e.g. "(disabled):...", "data:...")
    // while keeping Windows drive-letter paths ("C:/...").
    if (/^[^/]+:/.test(normalized) && !/^[a-zA-Z]:\//.test(normalized)) { continue; }
    const marker = "node_modules/";
    const idx = normalized.lastIndexOf(marker);
    if (idx === -1) { continue; }
    const rest = normalized.slice(idx + marker.length);
    const parts = rest.split("/");
    const name = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!name) { continue; }
    const relDir = normalized.slice(0, idx + marker.length + name.length);
    const absDir = resolve(isAbsolute(relDir) ? relDir : join(repoRoot, relDir));
    if (!packagesByDir.has(absDir)) {
      packagesByDir.set(absDir, name);
    }
  }

  const assetEntries = [];
  if (assetsDir && existsSync(assetsDir)) {
    const dirEntries = readdirSync(assetsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of dirEntries) {
      if (!entry.isDirectory()) { continue; }
      if (entry.name === "fonts") {
        const fontCatalog = readBundledFontCatalog(repoRoot);
        const byFile = new Map(fontCatalog.map((f) => [f.file, f]));
        const fontsDir = join(assetsDir, "fonts");
        for (const fontFile of readdirSync(fontsDir).sort()) {
          const meta = byFile.get(fontFile);
          if (!meta) {
            throw new Error(`Unattributed bundled font asset: fonts/${fontFile}`);
          }
          const licensePath = join(repoRoot, "packages/timeline/fonts", meta.license);
          if (!existsSync(licensePath)) {
            throw new Error(`Missing license file ${licensePath} for fonts/${fontFile}`);
          }
          assetEntries.push({
            name: `fonts/${fontFile}`,
            note: `Family: ${meta.family}\nLicense file: ${meta.license}`,
            text: readFileSync(licensePath, "utf8").replaceAll("\r\n", "\n").trim()
          });
        }
        continue;
      }
      const mappedPackage = GUEST_ASSET_PACKAGE_BY_DIR[entry.name];
      if (!mappedPackage) {
        throw new Error(`Unattributed guest.assets subdirectory: ${entry.name}`);
      }
      const alreadyIncluded = [...packagesByDir.values()].includes(mappedPackage);
      if (!alreadyIncluded) {
        const absDir = resolve(resolveNodeModuleDir(mappedPackage, repoRoot));
        packagesByDir.set(absDir, mappedPackage);
      }
    }
  }

  const deduped = new Map();
  for (const [pkgDir, name] of packagesByDir.entries()) {
    const item = packageNoticeEntry(name, pkgDir, repoRoot);
    const dedupeKey = `${item.name}\0${item.text}`;
    if (!deduped.has(dedupeKey)) {
      deduped.set(dedupeKey, item);
    }
  }

  const packageNotices = [...deduped.values()]
    .sort((a, b) => a.name.localeCompare(b.name));

  return [...packageNotices, ...assetEntries];
}

export function formatGuestNotices(notices) {
  const rule = "=".repeat(78);
  const header = "The @nodetool-ai/native-runtime guest.js bundle and guest.assets contain the third-party software below.\n";
  if (notices.length === 0) {
    return `${header}\nNo bundled third-party components.\n`;
  }
  return `${header}${notices
    .map(({ name, note, text }) => `\n${rule}\n${name}\n${note ? `${note}\n` : ""}${rule}\n\n${text}\n`)
    .join("")}`;
}

export function writeGuestNotices({ metafilePath, assetsDir, outFile, repoRoot = repoDir }) {
  if (!existsSync(metafilePath)) {
    throw new Error(`Guest esbuild metafile missing: ${metafilePath}`);
  }
  const metafile = JSON.parse(readFileSync(metafilePath, "utf8"));
  const notices = generateGuestNotices({ metafile, assetsDir, repoRoot });
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, formatGuestNotices(notices));
  return { outFile, count: notices.length };
}
