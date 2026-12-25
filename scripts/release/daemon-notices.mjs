#!/usr/bin/env node
/**
 * Write THIRD_PARTY_NOTICES.txt into a staged nodetool-daemon bundle: the
 * license of every third-party component in it. Run it on the machine that
 * built the bundle, because the texts come from the build tree, from
 * node_modules, and from the package manager that owns each bundled library.
 *
 * A component with no known license fails the build, so a new dependency
 * cannot ship without its notice.
 *
 * Usage:
 *   node scripts/release/daemon-notices.mjs --target <platform-arch> --bundle <dir> [--build <dir>] [--prefix <dir>]
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "../..");
export const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";
/** Texts of components whose release archive, npm package or RPM has none. */
const LICENSES = join(ROOT, "native/daemon/licenses");
const LICENSE_NAME = /^(licen[cs]e|copying|notice|copyright)/i;

/** The CMake FetchContent sources, by folder name. Null: not in the binaries, or no notice needed. */
const FETCHED = {
  nlohmann_json: { name: "JSON for Modern C++", file: source => join(source, "LICENSE.MIT") },
  quickjs: { name: "QuickJS-ng", file: source => join(source, "LICENSE") },
  sqlite_vec: { name: "sqlite-vec", file: () => join(LICENSES, "sqlite-vec.txt") },
  // Public domain.
  sqlite_amalgamation: null,
  // Fetched with the graph runner's libraries, but the daemon links no image code.
  stb: null
};

const entry = (name, files, note) => {
  if (files.length === 0) { throw new Error(`No license text for ${name}`); }
  return { name, note, text: files.map(file => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim()).join("\n\n") };
};

const licenseFiles = directory => existsSync(directory)
  ? readdirSync(directory, { withFileTypes: true }).filter(file => file.isFile() && LICENSE_NAME.test(file.name)).map(file => join(directory, file.name)).sort()
  : [];

export function fetchedNotices(build) {
  const sources = readdirSync(join(build, "_deps")).filter(name => name.endsWith("-src"));
  if (sources.length === 0) { throw new Error(`No fetched dependencies in ${build}`); }
  return sources.flatMap(folder => {
    const key = folder.slice(0, -"-src".length);
    if (!(key in FETCHED)) { throw new Error(`Unknown native dependency ${key}: add its license to scripts/release/daemon-notices.mjs`); }
    const known = FETCHED[key];
    return known ? [entry(known.name, [known.file(join(build, "_deps", folder))])] : [];
  });
}

/** The npm packages in migrate.bin, listed by native/datastore/migrate/build.mjs. */
function npmNotices(build, root) {
  const packages = JSON.parse(readFileSync(join(build, "datastore/migrate/migrate.packages.json"), "utf8"));
  if (packages.length === 0) { throw new Error("The migrate bundle names no npm package"); }
  return packages.map(name => {
    const directory = join(root, "node_modules", name);
    const own = licenseFiles(directory);
    const fallback = join(LICENSES, `${basename(name)}.txt`);
    const { version } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    return entry(`${name} ${version}`, own.length > 0 || !existsSync(fallback) ? own : [fallback]);
  });
}

function rpm(args) {
  const result = spawnSync("rpm", args, { encoding: "utf8" });
  if (result.status !== 0) { throw new Error(`rpm ${args.join(" ")} failed: ${result.error?.message ?? (result.stderr || result.stdout)}`); }
  return result.stdout.trim();
}

/** Read Linux distro PRETTY_NAME from `/etc/os-release`, falling back to `"Linux"`. */
export function readLinuxDistroName(osReleasePath = "/etc/os-release") {
  if (!osReleasePath || !existsSync(osReleasePath)) { return "Linux"; }
  const content = readFileSync(osReleasePath, "utf8");
  const match = /^\s*PRETTY_NAME=(.+)$/m.exec(content);
  if (!match) { return "Linux"; }
  let raw = match[1].trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  }
  return raw.trim() || "Linux";
}

/** Bundled Linux libraries, by the RPM that owns each one. */
export function linuxLibraryNotices(libraries, query = rpm, { osReleasePath = "/etc/os-release", distroName } = {}) {
  const distro = distroName ?? readLinuxDistroName(osReleasePath);
  const owners = new Map();
  for (const library of libraries) {
    const [name, version, license, source] = query(["-qf", "--qf", "%{NAME}\\t%{VERSION}-%{RELEASE}\\t%{LICENSE}\\t%{SOURCERPM}\\n", `/usr/lib64/${library}`]).split("\n")[0].split("\t");
    const owner = owners.get(name) ?? { version, license, source, libraries: [] };
    owner.libraries.push(library);
    owners.set(name, owner);
  }
  const missing = [];
  const notices = [...owners].flatMap(([name, { version, license, source, libraries: owned }]) => {
    const files = query(["-ql", name]).split("\n").filter(file => (file.startsWith("/usr/share/licenses/") || LICENSE_NAME.test(basename(file))) && existsSync(file) && statSync(file).isFile());
    const fallback = join(LICENSES, `${name}.txt`);
    if (files.length === 0 && existsSync(fallback)) { files.push(fallback); }
    if (files.length === 0) { missing.push(`${name} (${license})`); return []; }
    return [entry(`${name} ${version}`, files, `${owned.join(", ")}\nLicense: ${license}\nUnmodified ${distro} library, apart from its library search path. Source package: ${source}`)];
  });
  if (missing.length > 0) { throw new Error(`No license text for ${missing.join(", ")}`); }
  return notices;
}

/** Bundled Windows DLLs, by the vcpkg port that owns each one. */
export function windowsLibraryNotices(libraries, prefix) {
  const info = resolve(prefix, "../vcpkg/info");
  const triplet = basename(prefix);
  const ports = readdirSync(info).filter(file => file.endsWith(`_${triplet}.list`))
    .map(file => ({ port: file.split("_")[0], files: new Set(readFileSync(join(info, file), "utf8").toLowerCase().split(/\r?\n/)) }));
  const names = new Set();
  for (const library of libraries) {
    // The Visual C++ runtime, which Microsoft's terms allow to ship with an app.
    if (/^(msvcp|vcruntime|concrt|vcomp)\d/i.test(library)) { continue; }
    const owner = ports.find(({ files }) => files.has(`${triplet}/bin/${library}`.toLowerCase()));
    if (!owner) { throw new Error(`No vcpkg port owns ${library}`); }
    names.add(owner.port);
  }
  return [...names].map(port => entry(port, [join(prefix, "share", port, "copyright")]));
}

export function daemonNotices({ target, bundle, build, prefix, root = ROOT }) {
  const notices = [...fetchedNotices(build), ...npmNotices(build, root)];
  const lib = join(bundle, "lib");
  const libraries = existsSync(lib) ? readdirSync(lib).sort() : [];
  if (target.startsWith("linux-")) {
    if (libraries.length === 0) { throw new Error(`No bundled libraries in ${lib}`); }
    // libcurl is linked statically.
    notices.push(entry("curl", [join(prefix, "share/curl/copyright")]), ...linuxLibraryNotices(libraries));
  } else if (target.startsWith("win32-")) {
    notices.push(...windowsLibraryNotices(readdirSync(bundle).filter(file => /\.dll$/i.test(file)).sort(), prefix));
  } else if (libraries.length > 0) {
    throw new Error(`Bundled macOS libraries have no known license: ${libraries.join(", ")}`);
  }
  return notices;
}

export function formatNotices(notices) {
  const rule = "=".repeat(78);
  return `The nodetool-daemon binaries contain the third-party software below.\n${
    notices.map(({ name, note, text }) => `\n${rule}\n${name}\n${note ? `${note}\n` : ""}${rule}\n\n${text}\n`).join("")}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    target: { type: "string" }, bundle: { type: "string" },
    build: { type: "string", default: join(ROOT, "native/daemon/build-release") },
    prefix: { type: "string", default: process.env.CMAKE_PREFIX_PATH }
  } });
  if (!values.target || !values.bundle) { throw new Error("--target and --bundle are required"); }
  const notices = daemonNotices({ ...values, bundle: resolve(values.bundle), build: resolve(values.build) });
  writeFileSync(join(values.bundle, NOTICES_FILE), formatNotices(notices));
  console.log(`Wrote the notices of ${notices.length} components: ${notices.map(({ name }) => name).join(", ")}`);
}
