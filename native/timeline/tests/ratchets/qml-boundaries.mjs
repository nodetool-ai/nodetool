// Declining-baseline ratchet for Qt/QML serialization boundaries (P1):
//  1. Raw QJsonValue::fromVariant( outside native/qt-json/ (per-file declining baseline).
//  2. Array.isArray( on known C++ sequence properties in QML (ceiling 0).
//  3. Non-boolean ClipEffectsUi.setFold( keys (ceiling 0; use InspectorPreferences).
//
// Run: node native/timeline/tests/ratchets/qml-boundaries.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const FROM_VARIANT_BASELINES = {
  "node-editor/src/canvas/CanvasInteraction.cpp": 2,
  "node-editor/src/graph/CardBodies.cpp": 1,
  "node-editor/src/graph/CardMedia.cpp": 1,
  "node-editor/src/graph/WorkflowGraphModel.cpp": 2,
  "timeline/src/ai/GenerationController.cpp": 1,
  "timeline/src/assets/libraryscrub/LibraryScrub.cpp": 1,
  "timeline/src/edit/keyframes/CustomCurvesModel.cpp": 1,
  "timeline/src/edit/sourceEdit/SourceViewerState.cpp": 2,
};

const KNOWN_CPP_SEQUENCE_RE =
  /\bArray\.isArray\s*\(\s*[A-Za-z0-9_$.]*\b(?:shots|scenes|entityIds|entity_ids|keyframe_versions|clip_versions|presets|cameras|zones|inputs|outputs|takes|lines|sections|markers|tracks|clips|scopes|shownScopes)\b/;

const NON_BOOL_FOLD_RE =
  /\bClipEffectsUi\.setFold\s*\(\s*["'](?:reference\.display|reference\.scopes|scopes\.shown)["']/;

const FROM_VARIANT_RE = /\bQJsonValue::fromVariant\s*\(/g;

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
  const notes = [];
  let cppInspected = 0;
  let qmlInspected = 0;
  let fromVariantTotal = 0;

  for (const sub of cppRoots) {
    for (const full of walkFiles(join(nativeRoot, sub), /\.(cpp|h|mm)$/)) {
      const rel = relative(nativeRoot, full).replace(/\\/g, "/");
      if (rel.startsWith("qt-json/") || /\/tst_|Test\.cpp$/.test(rel)) continue;
      ++cppInspected;
      const lines = readFileSync(full, "utf8").split("\n");
      let count = 0;
      for (const line of lines) {
        const code = line.replace(/\/\/.*$/, "");
        const m = code.match(FROM_VARIANT_RE);
        if (m) count += m.length;
      }
      fromVariantTotal += count;
      const ceiling = baselines[rel] ?? 0;
      if (count > ceiling) {
        failures.push(
          `${rel}: QJsonValue::fromVariant count ${count} exceeds ceiling ${ceiling} (use nt::qtjson::qmlVariantToJson)`
        );
      } else if (count < ceiling) {
        notes.push(`${rel}: QJsonValue::fromVariant improved ${ceiling} -> ${count}`);
      }
    }
  }

  for (const sub of qmlRoots) {
    for (const full of walkFiles(join(nativeRoot, sub), /\.(qml|js)$/)) {
      const rel = relative(nativeRoot, full).replace(/\\/g, "/");
      if (/\/tests?\//.test(rel)) continue;
      ++qmlInspected;
      const lines = readFileSync(full, "utf8").split("\n");
      for (let i = 0; i < lines.length; ++i) {
        const code = lines[i].replace(/\/\/.*$/, "");
        if (KNOWN_CPP_SEQUENCE_RE.test(code)) {
          failures.push(
            `${rel}:${i + 1}: Array.isArray() used on C++ sequence property (use typed model or sequence length check)`
          );
        }
        if (NON_BOOL_FOLD_RE.test(code)) {
          failures.push(
            `${rel}:${i + 1}: non-boolean ClipEffectsUi.setFold() write (use ClipEffectsUi.preferences)`
          );
        }
      }
    }
  }

  return { failures, notes, cppInspected, qmlInspected, fromVariantTotal };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const nativeRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const res = auditQmlBoundaries(nativeRoot);
  if (res.cppInspected === 0 || res.qmlInspected === 0) {
    console.error("qml-boundaries: no production files inspected");
    process.exit(2);
  }
  for (const note of res.notes) console.log(`NOTE ${note}`);
  console.log(
    `qml-boundaries: fromVariant=${res.fromVariantTotal}, cppFiles=${res.cppInspected}, qmlFiles=${res.qmlInspected}, failures=${res.failures.length}`
  );
  if (res.failures.length > 0) {
    for (const f of res.failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
}
