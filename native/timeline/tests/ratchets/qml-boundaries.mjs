// Declining-baseline ratchet for Qt/QML serialization boundaries (P1):
//  1. Raw QJsonValue::fromVariant( outside native/qt-json/ (per-file declining baseline).
//  2. Array.isArray( on known C++ sequence properties in QML (ceiling 0).
//  3. Legacy ClipEffectsUi fold access (ceiling 0; use InspectorPreferences).
//
// Run: node native/timeline/tests/ratchets/qml-boundaries.mjs [--list]
import { stripCommentsAndStrings } from "../../../../scripts/native-server-ratchet.mjs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const FROM_VARIANT_BASELINES = {};

const KNOWN_CPP_SEQUENCE_RE =
  /\bArray\s*\.\s*isArray\s*\(\s*[A-Za-z0-9_$.]*\b(?:shots|scenes|boardEntityIds|entityIds|entity_ids|keyframe_versions|clip_versions|presets|cameras|zones|inputs|outputs|takes|lines|sections|markers|tracks|clips|scopes|shownScopes)\b/g;

const LEGACY_FOLD_RE = /\bClipEffectsUi\s*\.\s*(?:folds\b|setFold\s*\()/g;

const FROM_VARIANT_RE = /\bQJsonValue\s*::\s*fromVariant\s*\(/g;

function* walkFiles(dir, extRe) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === "generated" || name === "third_party" || name === "build" || name.startsWith("build-")) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      yield* walkFiles(full, extRe);
    } else if (extRe.test(name)) {
      yield full;
    }
  }
}

export function auditQmlBoundaries(nativeRoot, opts = {}) {
  const baselines = opts.fromVariantBaselines ?? FROM_VARIANT_BASELINES;
  const cppRoots = opts.cppRoots ?? ["timeline/src", "storyboard/src", "node-editor/src"];
  const qmlRoots = opts.qmlRoots ?? ["timeline", "storyboard", "node-editor"];

  const failures = [];
  const inspectedPaths = new Set();
  let cppInspected = 0;
  let qmlInspected = 0;
  let fromVariantTotal = 0;

  for (const sub of cppRoots) {
    for (const full of walkFiles(join(nativeRoot, sub), /\.(cpp|h|mm)$/)) {
      const rel = relative(nativeRoot, full).replace(/\\/g, "/");
      if (rel.startsWith("qt-json/") || /\/tst_|Test\.cpp$/.test(rel)) continue;
      ++cppInspected;
      inspectedPaths.add(rel);
      const code = stripCommentsAndStrings(readFileSync(full, "utf8"));
      const count = code.match(FROM_VARIANT_RE)?.length ?? 0;
      fromVariantTotal += count;
      const ceiling = baselines[rel] ?? 0;
      if (count > ceiling) {
        failures.push(
          `${rel}: QJsonValue::fromVariant count ${count} exceeds ceiling ${ceiling} (use nt::qtjson::qmlVariantToJson)`
        );
      } else if (count < ceiling) {
        failures.push(`${rel}: stale QJsonValue::fromVariant baseline ${ceiling} -> ${count}`);
      }
    }
  }

  for (const sub of qmlRoots) {
    for (const full of walkFiles(join(nativeRoot, sub), /\.(qml|js)$/)) {
      const rel = relative(nativeRoot, full).replace(/\\/g, "/");
      if (/\/tests?\//.test(rel)) continue;
      ++qmlInspected;
      const code = stripCommentsAndStrings(readFileSync(full, "utf8"));
      for (const [pattern, message] of [
        [KNOWN_CPP_SEQUENCE_RE, "Array.isArray() used on C++ sequence property (use a typed model or sequence length)"],
        [LEGACY_FOLD_RE, "Legacy inspector folds access (use ClipEffectsUi.preferences)"]
      ]) {
        for (const match of code.matchAll(pattern)) {
          failures.push(`${rel}:${code.slice(0, match.index).split("\n").length}: ${message}`);
        }
      }
    }
  }

  for (const file of Object.keys(baselines)) {
    if (!inspectedPaths.has(file)) failures.push(`${file}: stale fromVariant baseline`);
  }

  return { failures, cppInspected, qmlInspected, fromVariantTotal };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const nativeRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const res = auditQmlBoundaries(nativeRoot);
  if (res.cppInspected === 0 || res.qmlInspected === 0) {
    console.error("qml-boundaries: no production files inspected");
    process.exit(2);
  }
  console.log(
    `qml-boundaries: fromVariant=${res.fromVariantTotal}, cppFiles=${res.cppInspected}, qmlFiles=${res.qmlInspected}, failures=${res.failures.length}`
  );
  if (res.failures.length > 0) {
    for (const f of res.failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
}
