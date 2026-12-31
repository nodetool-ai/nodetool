import { readFileSync } from "node:fs";
import { join } from "node:path";

// Workspace surfaces, routes, demos and tools compose the editors. They are
// incoming consumers, so their app imports are intentionally outside the ratchet.
export const WEB_EDITORS = {
  jsscript: ["components/jsScript", "hooks/jsScript", "stores/jsScript"],
  script: ["components/script", "hooks/script", "stores/script"],
  storyboard: ["components/storyboard", "hooks/storyboard", "stores/storyboard"],
  timeline: ["components/timeline", "hooks/timeline", "stores/timeline"],
  sketch: ["components/sketch", "hooks/sketch", "stores/sketch"],
  model3d: ["components/model_editor", "hooks/model3d"],
  document: ["components/documentEditor", "hooks/document"],
  audio: ["components/audio_editor", "hooks/audio"],
  workflow: ["components/node_editor", "components/node", "components/node_types", "hooks/workflow"]
};

export const EDITOR_SHARED_PEERS = new Set([
  "react", "react-dom", "zustand", "@tanstack/react-query", "i18next", "react-i18next"
]);

export const F1_ONLY_UI_PEERS = new Set();

export const SHARED_PEERS = new Set([
  ...EDITOR_SHARED_PEERS,
  ...F1_ONLY_UI_PEERS
]);

export const BANNED_BROWSER_UI_PATTERN = /^(?:@mui\/|@emotion\/)/;

export function isBannedBrowserUiLibrary(specifier) {
  return BANNED_BROWSER_UI_PATTERN.test(specifier);
}

export const UI_FONTS = new Set(["@fontsource/inter", "@fontsource/jetbrains-mono"]);

export const WEB_BASELINE = "web/editor-boundary-baseline.json";

// These public exports intentionally load server-only optional peers. The
// rest of each package must not re-export or import their implementations.
export const NODE_ENTRIES = new Set([
  "@nodetool-ai/gpu/node",
  "@nodetool-ai/image-editor/dependencyHash.js",
  "@nodetool-ai/timeline/dependencyHash.js",
  "@nodetool-ai/timeline/examples/node",
  "@nodetool-ai/timeline/fonts/node",
  "@nodetool-ai/timeline/fonts/google-node",
  "@nodetool-ai/timeline/fonts/google-fetch",
  "@nodetool-ai/timeline/fonts/list"
]);

export const BROWSER_LAYERS = {
  F0: ["F0"],
  FS: ["F0"],
  F1: [],
  F2: ["F0", "F1"],
  F3: ["F0", "F1", "F2", "FS"],
  F4: ["F0"]
};

export const RESERVED_F1_PATTERN = /^(?:@mui\/|@emotion\/|@base-ui\/|lucide-react(?:\/|$)|@radix-ui\/|@floating-ui\/)/;

export function isReservedF1Library(specifier) {
  return RESERVED_F1_PATTERN.test(specifier);
}

// All F3 packages must maintain strict nodetool-dev <-> import/default export
// parity; dev-only wildcard exports are forbidden across every F3 package.
export const LEGACY_F3_WILDCARD_ALLOWLIST = new Map();

// Exact matches take precedence, followed by the most specific wildcard.
// Both source imports and packed file checks must respect null exclusions.
export function matchingExport(map, subpath) {
  if (Object.hasOwn(map, subpath)) { return subpath; }
  return Object.keys(map).filter((pattern) => {
    const [prefix, suffix] = pattern.split("*");
    return suffix !== undefined && subpath.length > prefix.length + suffix.length &&
      subpath.startsWith(prefix) && subpath.endsWith(suffix);
  }).sort((a, b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length)[0];
}

// A legacy app alias resolves only in a workspace build (nodetool-dev -> ./src/*
// with no built import/default runtime entry, even if a types condition is added).
export function webAliasPattern(key, entry) {
  const path = entry?.["nodetool-dev"];
  if (!key?.includes("*") || !entry || typeof entry !== "object" || typeof path !== "string" ||
      entry.import || entry.default ||
      !/^\.\/src\/[^*]*\*\.tsx?$/.test(path) || path.includes("..")) {
    return undefined;
  }
  return path;
}

export function isAllowedLegacyF3Wildcard(pkgName, key, entry) {
  return Boolean(
    LEGACY_F3_WILDCARD_ALLOWLIST.get(pkgName)?.has(key) &&
    webAliasPattern(key, entry) &&
    !entry?.types
  );
}

function normalizeDevTargetToBuilt(devTarget) {
  if (!devTarget.startsWith("./src/")) { return devTarget; }
  const rel = devTarget.slice("./src/".length);
  return "./dist/" + rel.replace(/\.(?:tsx?|mts|cts)$/, ".js");
}

export function checkF3ExportParity(manifest) {
  const violations = [];
  const exportsMap = manifest.exports;
  if (typeof exportsMap === "string") {
    if (exportsMap.startsWith("./src/")) {
      violations.push(`export "." points directly to source (${exportsMap}) on F3 package ${manifest.name}`);
    }
    return violations;
  }
  if (!exportsMap || typeof exportsMap !== "object") { return violations; }
  const keys = Object.keys(exportsMap);
  const isConditionalRoot = keys.length > 0 && keys.every((k) => !k.startsWith("."));
  const entries = isConditionalRoot ? [[".", exportsMap]] : Object.entries(exportsMap);
  for (const [key, entry] of entries) {
    if (entry === null) { continue; }
    if (typeof entry === "string") {
      if (key.includes("*") && entry.startsWith("./src/")) {
        violations.push(`dev-only wildcard export "${key}" is forbidden on F3 package ${manifest.name}`);
      }
      continue;
    }
    if (typeof entry !== "object") { continue; }
    if (webAliasPattern(key, entry)) {
      if (!isAllowedLegacyF3Wildcard(manifest.name, key, entry)) {
        violations.push(`dev-only wildcard export "${key}" is forbidden on F3 package ${manifest.name}`);
      }
      continue;
    }
    const devTarget = entry["nodetool-dev"];
    const builtTarget = entry.import ?? entry.default;
    if (devTarget !== undefined) {
      if (typeof builtTarget !== "string") {
        violations.push(`export "${key}" defines nodetool-dev (${devTarget}) without installed import/default target`);
        continue;
      }
      if (entry.import && entry.default && entry.import !== entry.default) {
        violations.push(`export "${key}" import (${entry.import}) differs from default (${entry.default})`);
      }
      const expectedBuilt = normalizeDevTargetToBuilt(devTarget);
      if (expectedBuilt !== builtTarget) {
        violations.push(`export "${key}" nodetool-dev (${devTarget}) does not match installed target (${builtTarget})`);
      }
    } else if (typeof builtTarget !== "string") {
      violations.push(`export "${key}" missing installed import/default target`);
    }
  }
  return violations;
}

export function workspaces(root) {
  const { workspaces: dirs } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return new Map(dirs.map((dir) => {
    const manifest = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    return [manifest.name, { dir, manifest, layer: manifest.nodetool?.layer }];
  }));
}

export function runtimeDependencies(manifest) {
  return new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}).filter(
      (name) => !manifest.peerDependenciesMeta?.[name]?.optional
    )
  ]);
}
