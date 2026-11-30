#!/usr/bin/env node
/**
 * Enforces the boundary-only JSON rule in native/game:
 * Internal C++ headers and simulation/audio/render/physics sources must NOT
 * include <nlohmann/json.hpp>, document/Schema.h, NativeGameJsonCodec.h, or
 * boundary/RuntimeJsonCodec.h, or reference nlohmann::json directly.
 *
 * Only explicitly allowlisted external boundaries (schema/disk I/O, wire RPC,
 * browser bridge, QuickJS guest FFI, CLI/editor raw-JSON views, glTF asset
 * parsing, and authenticated snapshot boundary codecs) may touch JSON.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const gameDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

const ALLOWED_JSON_FILES = new Set([
  // Generated & runtime boundary codecs
  "generated/NativeGameJsonCodec.h",
  "generated/NativeGameTypes.cpp",
  "src/boundary/RuntimeJsonCodec.h",
  "src/boundary/RuntimeJsonCodec.cpp",
  // Document JSON-Schema ingress/egress & glTF asset file parsing
  "src/document/Schema.h",
  "src/document/Schema.cpp",
  "src/document/Document.h",
  "src/document/Document.cpp",
  "src/assets/PreparedAssets.h",
  "src/assets/PreparedAssets.cpp",
  // External wire RPC, CLI, WASM bridge, host save files, and QuickJS guest FFI
  "src/core/JsonSave.h",
  "src/player/JsonSaveHost.h",
  "src/player/Main.cpp",
  "src/bench/Main.cpp",
  "src/scripts/ScriptHost.cpp",
  "src/service/Dispatcher.h",
  "src/service/Dispatcher.cpp",
  "src/host/Worker.cpp",
  "src/browser/Bridge.cpp",
  "src/browser/Model.h",
  "src/browser/Model.cpp",
  "src/editor/EditorController.h",
  "src/editor/EditorController.cpp",
  // Authenticated JSON snapshot envelope codecs (Decision D2)
  "src/core/Session.h",
  "src/core/Session.cpp",
  "src/physics/World.cpp",
  "src/physics/World2D.cpp",
  "src/presentation/Particles3D.cpp"
]);

const FORBIDDEN_PATTERNS = [
  { name: "nlohmann/json include", re: /#include\s*[<"]nlohmann\/json/ },
  { name: "nlohmann::json type", re: /\bnlohmann::json\b/ },
  { name: "document/Schema.h include", re: /#include\s*"document\/Schema\.h"/ },
  { name: "NativeGameJsonCodec.h include", re: /#include\s*"NativeGameJsonCodec\.h"/ },
  { name: "boundary/RuntimeJsonCodec.h include", re: /#include\s*"boundary\/RuntimeJsonCodec\.h"/ }
];

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(h|hpp|cpp|cc|cxx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = [
  ...walkFiles(join(gameDir, "src")),
  ...walkFiles(join(gameDir, "generated"))
].sort();

const violations = [];

for (const file of files) {
  const rel = relative(gameDir, file).replace(/\\/g, "/");
  if (ALLOWED_JSON_FILES.has(rel)) {
    continue;
  }
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) {
      return;
    }
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(line)) {
        violations.push(`${rel}:${idx + 1}: forbidden ${rule.name}: ${trimmed}`);
      }
    }
  });
}

if (violations.length > 0) {
  process.stderr.write(
    `Boundary-only JSON check failed (${violations.length} violation(s)):\n` +
      violations.map((v) => `  - ${v}`).join("\n") +
      "\n"
  );
  process.exit(1);
}

process.stdout.write(
  `Boundary-only JSON check OK: ${files.length - ALLOWED_JSON_FILES.size} internal C++ files verified JSON-free (${ALLOWED_JSON_FILES.size} boundary files allowlisted).\n`
);
