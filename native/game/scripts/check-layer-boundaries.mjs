#!/usr/bin/env node
/**
 * Enforces unidirectional CMake library layer boundaries in native/game:
 * parses native/game/CMakeLists.txt and every native/game/cmake/*.cmake module
 * and verifies target link edges, transitive dependency isolation, DAG acyclicity,
 * source ownership, and World.cpp RTTI-disabled compile options.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const gameDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cmakeDir = join(gameDir, "cmake");

const REQUIRED_CMAKE_MODULES = [
  "Portable.cmake",
  "Audio.cmake",
  "Animation.cmake",
  "Dependencies.cmake",
  "Scripts.cmake",
  "Assets.cmake",
  "Player.cmake",
  "Editor.cmake"
];

const LINK_KEYWORDS = new Set([
  "PUBLIC",
  "PRIVATE",
  "INTERFACE",
  "LINK_PUBLIC",
  "LINK_PRIVATE",
  "LINK_INTERFACE_LIBRARIES",
  "debug",
  "optimized",
  "general"
]);

const LIBRARY_TYPES = new Set([
  "STATIC",
  "SHARED",
  "MODULE",
  "OBJECT",
  "INTERFACE",
  "UNKNOWN",
  "EXCLUDE_FROM_ALL",
  "GLOBAL",
  "IMPORTED"
]);

const EXPECTED_TARGETS = [
  "game_types",
  "game_scene",
  "game_boundary_json",
  "game_physics",
  "game_presentation",
  "game_document",
  "game_audio",
  "game_player_audio",
  "game_animation",
  "game_scripts",
  "game_assets",
  "game_core",
  "game_service",
  "game_browser_bridge",
  "game_render",
  "game_editor_model"
];

/**
 * Parse top-level CMake commands `name(arg1 arg2 ...)` across multiple lines.
 * Handles quoted strings, `#` comments, and nested parentheses inside arguments.
 */
function parseCmakeCommands(text, fileName) {
  const commands = [];
  const len = text.length;
  let i = 0;

  const skipWhitespaceAndComments = () => {
    while (i < len) {
      const ch = text[i];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        i += 1;
      } else if (ch === "#") {
        while (i < len && text[i] !== "\n") {
          i += 1;
        }
      } else {
        break;
      }
    }
  };

  while (i < len) {
    skipWhitespaceAndComments();
    if (i >= len) {
      break;
    }

    const start = i;
    while (i < len && /[A-Za-z0-9_]/.test(text[i])) {
      i += 1;
    }
    if (i === start) {
      i += 1;
      continue;
    }
    const name = text.slice(start, i).toLowerCase();

    skipWhitespaceAndComments();
    if (i >= len || text[i] !== "(") {
      continue;
    }
    i += 1; // consume '('

    const args = [];
    let depth = 1;
    while (i < len && depth > 0) {
      skipWhitespaceAndComments();
      if (i >= len) {
        break;
      }
      const ch = text[i];
      if (ch === ")") {
        depth -= 1;
        i += 1;
        if (depth === 0) {
          break;
        }
        continue;
      }
      if (ch === "(") {
        depth += 1;
        i += 1;
        continue;
      }
      if (ch === '"') {
        i += 1;
        let value = "";
        while (i < len && text[i] !== '"') {
          if (text[i] === "\\" && i + 1 < len) {
            value += text[i + 1];
            i += 2;
          } else {
            value += text[i];
            i += 1;
          }
        }
        if (i < len && text[i] === '"') {
          i += 1;
        }
        args.push(value);
        continue;
      }

      let token = "";
      while (
        i < len &&
        text[i] !== " " &&
        text[i] !== "\t" &&
        text[i] !== "\r" &&
        text[i] !== "\n" &&
        text[i] !== "#" &&
        text[i] !== ")" &&
        text[i] !== "("
      ) {
        token += text[i];
        i += 1;
      }
      if (token.length > 0) {
        args.push(token);
      }
    }

    commands.push({ name, args, fileName });
  }

  return commands;
}

const declaredLibraries = new Set();
const librarySources = new Map();
const directLinks = new Map();
const worldCppCompileOptions = new Set();
const violations = [];

function ensureSet(map, key) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  return set;
}

const cmakeFilesToScan = [];
const rootCmakePath = join(gameDir, "CMakeLists.txt");
if (existsSync(rootCmakePath)) {
  cmakeFilesToScan.push(rootCmakePath);
} else {
  violations.push("Missing expected root CMake file: native/game/CMakeLists.txt");
}

if (existsSync(cmakeDir)) {
  const discoveredModules = readdirSync(cmakeDir)
    .filter((entry) => entry.endsWith(".cmake"))
    .sort();
  const discoveredSet = new Set(discoveredModules);
  for (const requiredModule of REQUIRED_CMAKE_MODULES) {
    if (!discoveredSet.has(requiredModule)) {
      violations.push(`Missing expected CMake module: native/game/cmake/${requiredModule}`);
    }
  }
  for (const fileName of discoveredModules) {
    cmakeFilesToScan.push(join(cmakeDir, fileName));
  }
} else {
  violations.push("Missing expected CMake directory: native/game/cmake");
}

for (const fullPath of cmakeFilesToScan) {
  const fileName = relative(gameDir, fullPath).replace(/\\/g, "/");
  const text = readFileSync(fullPath, "utf8");
  const commands = parseCmakeCommands(text, fileName);

  for (const cmd of commands) {
    if (cmd.name === "add_library" && cmd.args.length >= 1) {
      const target = cmd.args[0];
      if (cmd.args[1] === "ALIAS") {
        continue;
      }
      declaredLibraries.add(target);
      ensureSet(directLinks, target);
      const sources = ensureSet(librarySources, target);
      for (let idx = 1; idx < cmd.args.length; idx += 1) {
        const arg = cmd.args[idx];
        if (!LIBRARY_TYPES.has(arg)) {
          sources.add(basename(arg));
        }
      }
    } else if (cmd.name === "target_sources" && cmd.args.length >= 2) {
      const target = cmd.args[0];
      const sources = ensureSet(librarySources, target);
      for (let idx = 1; idx < cmd.args.length; idx += 1) {
        const arg = cmd.args[idx];
        if (!LINK_KEYWORDS.has(arg)) {
          sources.add(basename(arg));
        }
      }
    } else if (cmd.name === "target_link_libraries" && cmd.args.length >= 2) {
      const target = cmd.args[0];
      const links = ensureSet(directLinks, target);
      for (let idx = 1; idx < cmd.args.length; idx += 1) {
        const dep = cmd.args[idx];
        if (LINK_KEYWORDS.has(dep) || dep.startsWith("-")) {
          continue;
        }
        links.add(dep);
      }
    } else if (cmd.name === "set_source_files_properties" && cmd.args.length >= 3) {
      const propsIndex = cmd.args.indexOf("PROPERTIES");
      if (propsIndex <= 0) {
        continue;
      }
      const files = cmd.args.slice(0, propsIndex);
      const touchesWorldCpp = files.some((file) => /(?:^|\/)World\.cpp$/.test(file));
      if (!touchesWorldCpp) {
        continue;
      }
      for (let idx = propsIndex + 1; idx + 1 < cmd.args.length; idx += 2) {
        if (cmd.args[idx] === "COMPILE_OPTIONS") {
          for (const opt of cmd.args[idx + 1].split(/[;\s]+/).filter(Boolean)) {
            worldCppCompileOptions.add(opt);
          }
        }
      }
    }
  }
}

for (const target of EXPECTED_TARGETS) {
  if (!declaredLibraries.has(target)) {
    violations.push(`Expected CMake library target '${target}' was not found in native/game/cmake/*.cmake`);
  }
}

/**
 * Returns a Map<dep, string[]> mapping every directly or transitively linked
 * dependency of `root` to the shortest dependency chain `[root, ..., dep]`.
 */
function computeReachable(root) {
  const chains = new Map();
  const queue = [[root]];
  const visited = new Set([root]);

  while (queue.length > 0) {
    const path = queue.shift();
    const current = path[path.length - 1];
    const deps = directLinks.get(current);
    if (!deps) {
      continue;
    }
    for (const dep of deps) {
      const nextPath = [...path, dep];
      if (!chains.has(dep)) {
        chains.set(dep, nextPath);
      }
      if (!visited.has(dep)) {
        visited.add(dep);
        queue.push(nextPath);
      }
    }
  }
  return chains;
}

// Verify acyclicity across all declared library targets.
{
  const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = done
  const stack = [];

  const dfs = (node) => {
    state.set(node, 1);
    stack.push(node);
    const deps = directLinks.get(node);
    if (deps) {
      for (const dep of deps) {
        if (!declaredLibraries.has(dep)) {
          continue;
        }
        const depState = state.get(dep) ?? 0;
        if (depState === 1) {
          const cycleStart = stack.indexOf(dep);
          const cycle = [...stack.slice(cycleStart), dep].join(" -> ");
          violations.push(`Cyclic CMake library dependency detected: ${cycle}`);
        } else if (depState === 0) {
          dfs(dep);
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const target of declaredLibraries) {
    if ((state.get(target) ?? 0) === 0) {
      dfs(target);
    }
  }
}

const isJsonDep = (dep) => dep === "nlohmann_json" || dep.startsWith("nlohmann_json::");
const isQtDep = (dep) => dep.startsWith("Qt6::") || dep.startsWith("Qt::");
const isScriptVmDep = (dep) =>
  dep === "game_quickjs" ||
  dep === "game_luau" ||
  dep.startsWith("Luau.") ||
  dep.startsWith("Luau::");

function checkForbidden(target, matchers, reason) {
  const reachable = computeReachable(target);
  for (const [dep, chain] of reachable.entries()) {
    for (const matcher of matchers) {
      const matched = typeof matcher === "function" ? matcher(dep) : dep === matcher;
      if (matched) {
        violations.push(
          `${target} must not link ${dep} (${reason}): ${chain.join(" -> ")}`
        );
      }
    }
  }
}

// Rule 1: Lower-tier pure/internal targets must never link JSON, Qt, or game_core.
const jsonFreeLowLevelTargets = [
  "game_types",
  "game_scene",
  "game_audio",
  "game_physics",
  "game_presentation"
];
for (const target of jsonFreeLowLevelTargets) {
  checkForbidden(
    target,
    [isJsonDep, "game_boundary_json", isQtDep, "game_core"],
    "lower-layer isolation"
  );
}

// Rule 1b: Lower layers must never link QuickJS or Luau directly or transitively.
const vmIsolatedLowerTargets = [
  "game_types",
  "game_scene",
  "game_boundary_json",
  "game_physics",
  "game_presentation",
  "game_document",
  "game_audio",
  "game_player_audio",
  "game_animation",
  "game_assets"
];
for (const target of vmIsolatedLowerTargets) {
  checkForbidden(target, [isScriptVmDep], "script VM isolation");
}

// Rule 1c: game_scripts direct dependencies are strictly allowlisted.
const allowedGameScriptsDirectDeps = new Set(["game_document", "game_quickjs", "game_luau"]);
for (const dep of directLinks.get("game_scripts") ?? []) {
  if (!allowedGameScriptsDirectDeps.has(dep)) {
    violations.push(
      `game_scripts has forbidden direct dependency '${dep}' (allowed: ${[...allowedGameScriptsDirectDeps].join(", ")})`
    );
  }
}

// Rule 2: game_physics must never link game_scene (RTTI/EnTT isolation) or game_render.
checkForbidden(
  "game_physics",
  ["game_scene", "game_render"],
  "physics RTTI and headless isolation"
);

// Rule 3: Headless core/document/scripts/service/audio targets must never link Qt6::* or game_render.
const headlessTargets = [
  "game_core",
  "game_document",
  "game_scripts",
  "game_service",
  "game_audio"
];
for (const target of headlessTargets) {
  checkForbidden(target, [isQtDep, "game_render"], "headless simulation isolation");
}

// Rule 4: game_audio links game_types and stays decoupled from game_assets.
if (!(directLinks.get("game_audio")?.has("game_types"))) {
  violations.push("game_audio must explicitly link game_types");
}
checkForbidden("game_audio", ["game_assets"], "headless audio mixer isolation");

// Rule 5: Expected source ownership across split targets.
const expectedOwnership = [
  ["game_boundary_json", ["NativeGameTypes.cpp", "RuntimeJsonCodec.cpp", "Schema.cpp"]],
  ["game_physics", ["World.cpp", "WorldRtti.cpp", "SpatialWorld.cpp", "World2D.cpp"]],
  ["game_presentation", ["VisualHierarchy3D.cpp", "Particles3D.cpp"]],
  ["game_document", ["Document.cpp"]],
  ["game_scripts", ["ScriptHost.cpp", "QuickJsBackend.cpp"]],
  ["game_core", ["Session.cpp"]]
];
for (const [target, requiredSources] of expectedOwnership) {
  const actual = librarySources.get(target) ?? new Set();
  for (const src of requiredSources) {
    if (!actual.has(src)) {
      violations.push(`${target} must own source file ${src}`);
    }
  }
}

// Rule 6: World.cpp must explicitly disable RTTI for both non-MSVC and MSVC builds.
if (!worldCppCompileOptions.has("-fno-rtti")) {
  violations.push("src/physics/World.cpp must explicitly set COMPILE_OPTIONS -fno-rtti");
}
if (!worldCppCompileOptions.has("/GR-")) {
  violations.push("src/physics/World.cpp must explicitly set COMPILE_OPTIONS /GR-");
}

if (violations.length > 0) {
  process.stderr.write(
    `CMake layer-boundary check failed (${violations.length} violation(s)):\n` +
      violations.map((v) => `  - ${v}`).join("\n") +
      "\n"
  );
  process.exit(1);
}

process.stdout.write(
  `CMake layer-boundary check OK: ${declaredLibraries.size} library targets verified across ${cmakeFilesToScan.length} CMake files (DAG acyclic, lower layers JSON/Qt/QuickJS-free, World.cpp RTTI-disabled).\n`
);
