import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { auditQmlBoundaries } from "./qml-boundaries.mjs";
import { auditTransportTargets } from "./transport-targets.mjs";

const nativeRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

// 1. Production codebase must pass with non-zero inspected file counts.
const prodQml = auditQmlBoundaries(nativeRoot);
assert.ok(prodQml.cppInspected > 50, `expected >50 cpp files inspected, got ${prodQml.cppInspected}`);
assert.ok(prodQml.qmlInspected > 50, `expected >50 qml files inspected, got ${prodQml.qmlInspected}`);
assert.deepEqual(prodQml.failures, [], `unexpected production qml-boundaries failures: ${prodQml.failures.join("\n")}`);

const prodTransport = auditTransportTargets(nativeRoot);
assert.ok(prodTransport.inspected > 50, `expected >50 transport files inspected, got ${prodTransport.inspected}`);
assert.deepEqual(prodTransport.failures, [], `unexpected production transport failures: ${prodTransport.failures.join("\n")}`);

// 2. Deliberately failing fixtures must be caught, and valid counterexamples must pass.
const tmp = mkdtempSync(join(tmpdir(), "nt-ratchet-test-"));
try {
  mkdirSync(join(tmp, "timeline/src"), { recursive: true });
  mkdirSync(join(tmp, "timeline/qml"), { recursive: true });
  mkdirSync(join(tmp, "timeline-player/src"), { recursive: true });

  // Failing fixture: raw QJsonValue::fromVariant, Array.isArray on C++ sequence, non-bool setFold.
  writeFileSync(
    join(tmp, "timeline/src/Bad.cpp"),
    "QJsonValue f(const QVariant& v) { return QJsonValue::fromVariant(v); }\n"
  );
  writeFileSync(
    join(tmp, "timeline/qml/Bad.qml"),
    "Item { property var x: Array.isArray(doc.shots) ? doc.shots : []; Component.onCompleted: ClipEffectsUi.setFold('scopes.shown', ['waveform']) }\n"
  );
  const badQml = auditQmlBoundaries(tmp, { fromVariantBaselines: {}, cppRoots: ["timeline/src"], qmlRoots: ["timeline/qml"] });
  assert.equal(badQml.failures.length, 3, `expected 3 failures, got: ${badQml.failures.join("; ")}`);

  // Valid counterexample: nt::qtjson::qmlVariantToJson, Array.isArray on parsed JSON, typed folds.
  writeFileSync(
    join(tmp, "timeline/src/Bad.cpp"),
    "auto f(const QVariant& v) { return nt::qtjson::qmlVariantToJson(v); }\n"
  );
  writeFileSync(
    join(tmp, "timeline/qml/Bad.qml"),
    "Item { property var parsed: JSON.parse('[]'); property bool ok: Array.isArray(parsed); Component.onCompleted: ClipEffectsUi.preferences.setFolded('colorPanel.basic', true) }\n"
  );
  const goodQml = auditQmlBoundaries(tmp, { fromVariantBaselines: {}, cppRoots: ["timeline/src"], qmlRoots: ["timeline/qml"] });
  assert.deepEqual(goodQml.failures, []);

  // Failing fixture: direct serverSaveTarget() and fake media URI producer.
  writeFileSync(
    join(tmp, "timeline/src/Bypass.cpp"),
    "auto t = nt::server::serverSaveTarget();\n"
  );
  writeFileSync(
    join(tmp, "timeline-player/src/FakeUri.cpp"),
    'clip.mediaPath = "pending://" + clip.id;\n'
  );
  const badTransport = auditTransportTargets(tmp, { serverSaveTargetBaselines: {}, fakeMediaUriBaselines: {} });
  assert.equal(badTransport.failures.length, 2, `expected 2 transport failures, got: ${badTransport.failures.join("; ")}`);

  // Valid counterexample: generationTarget() and MediaLoadState.
  writeFileSync(
    join(tmp, "timeline/src/Bypass.cpp"),
    "auto t = nt::server::generationTarget(docId);\n"
  );
  writeFileSync(
    join(tmp, "timeline-player/src/FakeUri.cpp"),
    "clip.pictureLoadState = MediaLoadState::Pending;\n"
  );
  const goodTransport = auditTransportTargets(tmp, { serverSaveTargetBaselines: {}, fakeMediaUriBaselines: {} });
  assert.deepEqual(goodTransport.failures, []);
  writeFileSync(join(tmp, "timeline/src/Bad.cpp"), `
    /* QJsonValue::fromVariant(ignored); serverSaveTarget(); */
    const auto text = R"(serverSaveTarget() QJsonValue::fromVariant())";
    auto value = QJsonValue :: fromVariant /* why */
      (input);
    auto target = serverSaveTarget
      ();
    clip.mediaPath = QStringLiteral(
      "pending://") + id;
    // clip.mediaPath = "error://";
  `);
  writeFileSync(join(tmp, "timeline/qml/Bad.qml"), `
    /* Array.isArray(doc.shots) */
    property string example: "ClipEffectsUi.setFold('scopes.shown', false)"
    property bool invalid: Array.isArray(
      doc.shots)
  `);
  const file = "timeline/src/Bad.cpp";
  const qml = auditQmlBoundaries(tmp, { fromVariantBaselines: { [file]: 2 } });
  assert.equal(qml.fromVariantTotal, 1);
  assert.equal(qml.failures.length, 2);
  assert.match(qml.failures[0], /stale/);
  assert.match(qml.failures[1], /Array.isArray/);
  const transport = auditTransportTargets(tmp, {
    serverSaveTargetBaselines: { [file]: 2 },
    fakeMediaUriBaselines: { "deleted.cpp": 1 }
  });
  assert.equal(transport.saveTargetTotal, 1);
  assert.equal(transport.fakeUriTotal, 1);
  assert.equal(transport.failures.filter(f => f.includes("stale")).length, 2);
  assert.equal(transport.failures.length, 3);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log("ratchet boundary tests PASSED");
