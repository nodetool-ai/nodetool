#include "editor/ConsoleTarget.h"
#include <QSet>
#include "editor/EditorController.h"
#include "player/QtPlayerInput.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QImage>
#include <QKeyEvent>
#include <QLocalSocket>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QProcessEnvironment>
#include <QtTest>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <set>
#include <string>
using namespace nodetool::game;
namespace {
Json fixture() {
  return {{"scripts", Json::array({{{"id", "valid"},
                                    {"language", "luau"},
                                    {"source", "return function() return {} end"}}})},
          {"id", "game"},
          {"engine", "native-cpp-1"},
          {"schemaVersion", 4},
          {"dimension", "3d"},
          {"title", "Editor fixture"},
          {"initialSceneId", "scene"},
          {"scenes",
           Json::array(
               {{{"id", "scene"},
                 {"entities",
                  Json::array(
                      {{{"behaviors", Json::array({{{"id", "behavior"}, {"scriptId", "valid"}}})},
                        {"id", "cube"},
                        {"name", "Cube"},
                        {"visual", {{"kind", "primitive"}, {"shape", "box"}}}}})}}})}};
}
Json title(const char *value) { return Json::array({{{"kind", "setTitle"}, {"title", value}}}); }
// open and save complete on the UI thread after the store's lane finishes.
bool openAndWait(EditorController &editor, const QString &path, bool recover = true) {
  auto ok = std::make_shared<std::optional<bool>>();
  editor.open(path, recover, [ok](bool value) { *ok = value; });
  return QTest::qWaitFor([ok] { return ok->has_value(); }, 10000) && ok->value();
}
bool saveAndWait(EditorController &editor, const QString &path = {}) {
  auto ok = std::make_shared<std::optional<bool>>();
  editor.save(path, [ok](bool value) { *ok = value; });
  return QTest::qWaitFor([ok] { return ok->has_value(); }, 10000) && ok->value();
}
bool draftWritten(const QString &path) {
  return QTest::qWaitFor([&path] { return QFile::exists(path + ".draft.json"); }, 10000);
}
} // namespace
class EditorTest final : public QObject {
  Q_OBJECT
private slots:
  void concurrentJsonSaveReports() {
    auto doc = fixture();
    doc["scripts"][0]["source"] = "return function() return { commands = { { kind = 'load', scope "
                                  "= 'progress', slot = 'missing' } } } end";
    Session session(doc);
    JsonSaveHost host;
    std::atomic<bool> finished = false;
    std::atomic<bool> failed = false;
    std::jthread playback([&] {
      try {
        for (int tick = 0; tick < 300; ++tick) {
          host.step(session, Json::object());
        }
      } catch (...) {
        failed = true;
      }
      finished = true;
    });
    std::size_t snapshots = 0;
    do {
      const auto report = host.report();
      const auto &messages = report.at("diagnostics");
      QVERIFY(messages.is_array());
      QVERIFY(messages.size() <= 256);
      for (const auto &message : messages) {
        QCOMPARE(message, Json("JSON save slot is empty"));
      }
      ++snapshots;
    } while (!finished.load());
    playback.join();
    QVERIFY(!failed.load());
    QVERIFY(snapshots > 0);
    QCOMPARE(host.report().at("diagnostics").size(), std::size_t(256));
  }
  void inspectJsonSavesDuringPlayback() {
    auto doc = fixture();
    doc["scripts"][0]["source"] = "return function() return { commands = { { kind = 'load', scope "
                                  "= 'progress', slot = 'missing' } } } end";
    EditorController editor;
    editor.openDocument(doc);
    QVERIFY(editor.start());
    for (int request = 0; request < 100; ++request) {
      const auto result = editor.dispatch({{"operation", "inspect"}});
      QVERIFY(result.at("jsonSaveStorage").at("diagnostics").is_array());
      QTest::qWait(1);
    }
    editor.stop();
    QVERIFY(!editor.dispatch({{"operation", "inspect"}})
                 .at("jsonSaveStorage")
                 .at("diagnostics")
                 .empty());
  }
  void committedJsonSaveStorage() {
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    for (const auto *dimension : {"2d", "3d"}) {
      auto doc = fixture();
      doc["dimension"] = dimension;
      doc["schemaVersion"] = std::string(dimension) == "2d" ? 5 : 4;
      if (std::string(dimension) == "2d") {
        doc["scenes"][0]["entities"][0].erase("visual");
      }
      const auto source = "return function(ctx)\n"
                          "  if ctx.input.write then\n"
                          "    return { commands = {\n"
                          "      { kind = 'save', scope = 'progress', slot = 'slot', data = { "
                          "version = 1, value = 7 } },\n"
                          "      { kind = 'save', scope = 'settings', slot = 'slot', data = { "
                          "version = 1, value = 2 } },\n"
                          "    } }\n"
                          "  elseif ctx.input.load then\n"
                          "    return { commands = {\n"
                          "      { kind = 'load', scope = 'progress', slot = 'slot' },\n"
                          "      { kind = 'load', scope = 'settings', slot = 'slot' },\n"
                          "    } }\n"
                          "  end\n"
                          "  local cmds = ctx.array()\n"
                          "  for _, r in ipairs(ctx.input.loaded or {}) do\n"
                          "    table.insert(cmds, { kind = 'score', amount = (type(r.data) == "
                          "'table' and r.data.value) or 0 })\n"
                          "  end\n"
                          "  return { commands = cmds }\n"
                          "end";
      doc["scripts"][0]["source"] = source;
      Session first(doc);
      JsonSaveHost durable(std::string("game-") + dimension, true, false, directory.path());
      durable.step(first, {{"write", true}});
      durable.drain();
      QCOMPARE(durable.report().at("persistence"), Json("durable"));
      Session reopened(doc);
      JsonSaveHost next(std::string("game-") + dimension, true, false, directory.path());
      next.step(reopened, {{"load", true}});
      next.drain();
      const auto frame = next.step(reopened, Json::object());
      QCOMPARE(frame.at("score"), Json(9));
      const auto checkpoint = reopened.snapshot();
      next.step(reopened, {{"load", true}});
      next.drain();
      reopened.restore(checkpoint);
      QCOMPARE(next.step(reopened, Json::object()).at("score"), Json(9));
      QCOMPARE(reopened.snapshot().at("document").at("scripts")[0].at("source"), Json(source));
      JsonSaveHost memory;
      Session ephemeral(doc);
      memory.step(ephemeral, {{"load", true}});
      QCOMPARE(memory.step(ephemeral, Json::object()).at("score"), Json(0));
      QCOMPARE(memory.report().at("persistence"), Json("memory"));
      QFile denied(directory.path() + "/file");
      QVERIFY(denied.open(QIODevice::WriteOnly));
      denied.close();
      JsonSaveHost inaccessible("denied", true, false, denied.fileName());
      Session failed(doc);
      inaccessible.step(failed, {{"write", true}});
      inaccessible.drain();
      QVERIFY(!inaccessible.report().at("diagnostics").empty());
      QCOMPARE(failed.frame().at("tick"), Json(1));

      // F14: Pre-migration durable JSON save file written under the shared native-cpp-1 namespace
      // loads cleanly into a migrated Luau game without schema changes.
      const std::string preMigrationGameId = std::string("pre-migration-") + dimension;
      const auto nsHash =
          QCryptographicHash::hash(
              QByteArray::fromStdString(Json::array({preMigrationGameId, "native-cpp-1"}).dump()),
              QCryptographicHash::Sha256)
              .toHex();
      const QString slotDir =
          directory.path() + "/json-saves/" + QString::fromLatin1(nsHash) + "/progress";
      QVERIFY(QDir().mkpath(slotDir));
      QFile legacySave(slotDir + "/slot.json");
      QVERIFY(legacySave.open(QIODevice::WriteOnly));
      legacySave.write(R"({"formatVersion":1,"data":{"version":1,"value":13}})");
      legacySave.close();
      Session migratedSession(doc);
      JsonSaveHost migratedHost(preMigrationGameId, true, false, directory.path());
      migratedHost.step(migratedSession, {{"load", true}});
      migratedHost.drain();
      const auto migratedFrame = migratedHost.step(migratedSession, Json::object());
      QCOMPARE(migratedFrame.at("score"), Json(13));
    }
  }
  void pendingJsonSaveLoadsRespectGenerationChanges() {
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    for (const auto *dimension : {"2d", "3d"}) {
      auto doc = fixture();
      doc["dimension"] = dimension;
      doc["schemaVersion"] = std::string(dimension) == "2d" ? 5 : 4;
      if (std::string(dimension) == "2d") {
        doc["scenes"][0]["entities"][0].erase("visual");
      }
      doc["scripts"][0]["source"] =
          "return function(ctx)\n"
          "  if ctx.input.write then\n"
          "    return { commands = { { kind = 'save', scope = 'progress', slot = 'slot', data = { "
          "version = 1, value = 7 } } } }\n"
          "  elseif ctx.input.load then\n"
          "    return { commands = { { kind = 'load', scope = 'progress', slot = 'slot' } } }\n"
          "  end\n"
          "  local cmds = ctx.array()\n"
          "  for _, r in ipairs(ctx.input.loaded or {}) do\n"
          "    table.insert(cmds, { kind = 'score', amount = (type(r.data) == 'table' and "
          "r.data.value) or 0 })\n"
          "  end\n"
          "  return { commands = cmds }\n"
          "end";
      for (const bool durable : {false, true}) {
        Session session(doc);
        JsonSaveHost host(std::string("generation-") + dimension, durable, false, directory.path());
        host.step(session, {{"write", true}});
        host.drain();
        const auto saved = session.snapshot();
        host.step(session, {{"load", true}});
        host.drain();
        session.restore(saved);
        const auto restored = host.step(session, Json::object());
        QCOMPARE(restored.at("score"), Json(0));
        QVERIFY(restored.at("generation") > saved.at("generation"));
        QVERIFY(!host.lastInput().contains("loaded"));
        host.step(session, {{"load", true}});
        host.drain();
        QCOMPARE(host.step(session, Json::object()).at("score"), Json(7));
        QCOMPARE(host.lastInput().at("loaded").size(), std::size_t(1));
        host.step(session, {{"load", true}});
        host.drain();
        session.reload(doc);
        QCOMPARE(host.step(session, Json::object()).at("score"), Json(0));
        QVERIFY(!host.lastInput().contains("loaded"));
        host.step(session, {{"load", true}});
        host.drain();
        QCOMPARE(host.step(session, Json::object()).at("score"), Json(7));
        QCOMPARE(host.lastInput().at("loaded").size(), std::size_t(1));
      }
    }
  }
  void recordedJsonSaveLoadsReplayWithoutStorage() {
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    QFile denied(directory.path() + "/file");
    QVERIFY(denied.open(QIODevice::WriteOnly));
    denied.close();
    for (const auto *dimension : {"2d", "3d"}) {
      auto doc = fixture();
      doc["dimension"] = dimension;
      doc["schemaVersion"] = std::string(dimension) == "2d" ? 5 : 4;
      if (std::string(dimension) == "2d") {
        doc["scenes"][0]["entities"][0].erase("visual");
      }
      doc["scripts"][0]["source"] =
          "return function(ctx)\n"
          "  if ctx.input.write then\n"
          "    return { commands = { { kind = 'save', scope = 'progress', slot = 'slot', data = { "
          "version = 1, value = 7 } } } }\n"
          "  elseif ctx.input.load then\n"
          "    return { commands = { { kind = 'load', scope = 'progress', slot = 'slot' } } }\n"
          "  end\n"
          "  local cmds = ctx.array()\n"
          "  for _, r in ipairs(ctx.input.loaded or {}) do\n"
          "    table.insert(cmds, { kind = 'score', amount = (type(r.data) == 'table' and "
          "r.data.value) or 0 })\n"
          "  end\n"
          "  return { commands = cmds }\n"
          "end";
      Session recorded(doc), replayed(doc);
      JsonSaveHost writer;
      JsonSaveHost replay("recorded", true, true, denied.fileName());
      const auto inputs =
          Json::array({Json{{"write", true}}, Json{{"load", true}}, Json::object()});
      for (const auto &input : inputs) {
        const auto expected = writer.step(recorded, input);
        QCOMPARE(replay.step(replayed, writer.lastInput()), expected);
      }
      replay.drain();
      QVERIFY(writer.lastInput().contains("loaded"));
      QCOMPARE(replayed.frame().at("score"), Json(7));
      QCOMPARE(replay.report().at("replay"), Json(true));
      QVERIFY(replay.report().at("diagnostics").empty());
    }
  }
  void keyboardMovementUses2DObjectInput() {
    auto doc = fixture();
    doc["dimension"] = "2d";
    doc["schemaVersion"] = 5;
    doc["gravity"] = {{"x", 0}, {"y", 0}};
    auto &actor = doc["scenes"][0]["entities"][0];
    actor.erase("visual");
    actor["body2d"] = {{"type", "kinematic"}, {"gravityScale", 0}};
    EditorController editor;
    editor.openDocument(doc);
    QVERIFY(editor.start());
    editor.setAction("right", true);
    QVERIFY(editor.step());
    const auto latest2d = [&]() -> const schema::NativeFrame2D & {
      return std::get<schema::NativeFrame2D>(*editor.mailbox()->latestTyped());
    };
    const auto moved = latest2d().entities[0].transform.x;
    QVERIFY(moved > 0);
    editor.setAction("right", false);
    QVERIFY(editor.step());
    QCOMPARE(latest2d().entities[0].transform.x, moved);
  }
  void dimension2DTransformsAndConflicts() {
    auto doc = fixture();
    doc["dimension"] = "2d";
    doc["schemaVersion"] = 5;
    doc["scenes"][0]["entities"][0].erase("visual");
    EditorController editor;
    editor.openDocument(doc);
    editor.select("cube");
    QVERIFY(editor.is2D());
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(1.1, 2.1, 0, .25);
    QCOMPARE(
        std::get<schema::NativeFrame2D>(*editor.mailbox()->latestTyped()).entities[0].transform.x,
        1.0);
    QVERIFY(editor.endDrag());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["transform"]["y"].get<double>(), 2.0);
    QVERIFY(editor.beginDrag("rotate"));
    editor.previewDrag(.5, 0, 0, 0);
    QVERIFY(editor.endDrag());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["transform"]["rotation"].get<double>(),
             .5);
    QVERIFY(editor.beginDrag("scale"));
    editor.previewDrag(.5, .75, 0, 0);
    QVERIFY(editor.endDrag());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["transform"]["scaleY"].get<double>(),
             1.75);
    editor.navigateCamera(2, 3, 0);
    QCOMPARE(std::get<schema::NativeFrame2D>(*editor.mailbox()->latestTyped()).camera.x, 2.0);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(5, 0, 0, 0);
    editor.dispatch(
        {{"operation", "transaction"}, {"expectedRevision", 3}, {"operations", title("Agent2D")}});
    QVERIFY(!editor.endDrag());
    QCOMPARE(editor.revision(), 4ULL);
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["transform"]["x"].get<double>(), 1.0);
  }
  void transactionsAndHistory() {
    EditorController editor;
    editor.openDocument(fixture());
    editor.select("cube");
    QCOMPARE(editor.entities().size(), 1);
    QVERIFY(editor.transact(QString::fromStdString(title("Edited").dump()), 0));
    QCOMPARE(editor.revision(), 1ULL);
    QVERIFY(editor.undo());
    QCOMPARE(editor.revision(), 2ULL);
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Editor fixture"));
    QVERIFY(editor.redo());
    QCOMPARE(editor.revision(), 3ULL);
  }
  void failedUndoRedoPreservesHistory() {
    EditorController editor;
    editor.openDocument(fixture());
    editor.select("cube");

    // Build edit-mode history containing a revision (sphere collider with
    // radius 1e-6) that validates in edit mode but fails Session construction
    // in play mode ("Sphere radius too small").
    QVERIFY(editor.transact(QString::fromStdString(title("Step 1").dump()), 0));
    QVERIFY(editor.addComponent("collider"));
    QVERIFY(editor.editComponentField("collider", "shape", QString("sphere")));
    QVERIFY(editor.editComponentField("collider", "radius", 1e-6));
    QVERIFY(editor.editComponentField("collider", "radius", 0.5));
    QVERIFY(editor.transact(QString::fromStdString(title("Step 5").dump()), 5));
    QCOMPARE(editor.revision(), 6ULL);
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 5"));

    // Enter play mode at the valid tip, undo once to populate future_, then
    // attempt to undo into the too-small sphere radius revision.
    QVERIFY(editor.start());
    QVERIFY(editor.undo());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 1"));
    const auto revBeforeFailedUndo = editor.revision();

    QVERIFY(!editor.undo());
    QCOMPARE(editor.revision(), revBeforeFailedUndo);
    QVERIFY(!editor.diagnostic().isEmpty());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 1"));

    // future_ must still be intact: redoing back to "Step 5" succeeds.
    QVERIFY(editor.redo());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 5"));

    // Undo back to rev 5, exit play mode, and verify past_ is intact all the
    // way back to revision 0 ("Editor fixture").
    QVERIFY(editor.undo());
    editor.stop();
    QVERIFY(editor.undo());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["collider"]["radius"].get<double>(),
             1e-6);
    QVERIFY(editor.undo());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["collider"]["shape"].get<std::string>(),
             std::string("sphere"));
    QVERIFY(editor.undo());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["collider"]["shape"].get<std::string>(),
             std::string("box"));
    QVERIFY(editor.undo());
    QVERIFY(!editor.document()["scenes"][0]["entities"][0].contains("collider"));
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 1"));
    QVERIFY(editor.undo());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Editor fixture"));

    // Now test failed redo: step forward to the valid sphere revision, enter
    // play mode, and attempt to redo into the invalid radius revision.
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["collider"]["shape"].get<std::string>(),
             std::string("sphere"));
    QVERIFY(editor.start());
    const auto revBeforeFailedRedo = editor.revision();

    QVERIFY(!editor.redo());
    QCOMPARE(editor.revision(), revBeforeFailedRedo);
    QVERIFY(!editor.diagnostic().isEmpty());

    // past_ must still be intact while playing.
    QVERIFY(editor.undo());
    QVERIFY(editor.undo());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 1"));
    QVERIFY(editor.undo());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Editor fixture"));

    // Exit play mode and verify future_ is intact all the way to "Step 5".
    editor.stop();
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QVERIFY(editor.redo());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Step 5"));
  }
  void gestureCommitCancelAndConflict() {
    EditorController editor;
    editor.openDocument(fixture());
    editor.select("cube");
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(1.1, 0, 0, .25);
    QCOMPARE(editor.revision(), 0ULL);
    editor.cancelDrag();
    QCOMPARE(editor.revision(), 0ULL);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(1.1, 0, 0, .25);
    QVERIFY(editor.endDrag());
    QCOMPARE(editor.revision(), 1ULL);
    QCOMPARE(
        editor.document()["scenes"][0]["entities"][0]["transform"]["position"][0].get<double>(),
        1.0);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(3, 0, 0, .25);
    editor.dispatch({{"operation", "transaction"},
                     {"expectedRevision", 1},
                     {"operations", title("Agent edit")}});
    QVERIFY(!editor.endDrag());
    QCOMPARE(editor.revision(), 2ULL);
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Agent edit"));
    QVERIFY(editor.diagnostic().contains("revision", Qt::CaseInsensitive));
  }
  void saveRecoveryAndPlaySeparation() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(saveAndWait(editor, path));
    editor.select("cube");
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(2, 0, 0, 0);
    QVERIFY(editor.endDrag());
    QVERIFY(editor.dirty());
    QVERIFY(draftWritten(path));
    EditorController recovered;
    QVERIFY(openAndWait(recovered, path));
    QVERIFY(recovered.dirty());
    QCOMPARE(recovered.revision(), 1ULL);
    QVERIFY(recovered.start());
    const auto before = recovered.document();
    QVERIFY(recovered.step());
    recovered.stop();
    QVERIFY(recovered.document() == before);
    QVERIFY(saveAndWait(recovered));
    EditorController reopened;
    QVERIFY(openAndWait(reopened, path));
    QCOMPARE(reopened.revision(), 1ULL);
    QVERIFY(!reopened.dirty());
  }
  void scriptsFailWithoutLosingDraft() {
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(!editor.editScript("broken", "return { not valid"));
    QCOMPARE(editor.revision(), 0ULL);
    QVERIFY(!editor.diagnostic().isEmpty());
    QVERIFY(editor.editScript(
        "valid", "return { onUpdate = function(ctx) return { state = ctx.state } end }"));
    QCOMPARE(editor.revision(), 1ULL);
    QVERIFY(editor.start());
    QVERIFY(editor.editScript("valid",
                              "return { onUpdate = function() error('visible failure') end }"));
    QVERIFY(!editor.step());
    QVERIFY(editor.diagnostic().contains("visible failure"));
    QVERIFY(editor.dirty());

    // M6: opening a document with invalid Luau syntax or legacy JavaScript (omitted or explicit
    // language: "js") fails cleanly at admission while preserving the original file bytes
    // untouched.
    auto luauDoc = fixture();
    luauDoc["scripts"].push_back(
        {{"id", "hero_luau"}, {"language", "luau"}, {"source", "i => ({})"}});
    EditorController luauEditor;
    bool openDocRejected = false;
    try {
      luauEditor.openDocument(luauDoc);
    } catch (const Error &err) {
      openDocRejected =
          (err.code == "SCRIPT_ERROR" && std::string(err.what()).find("Luau") != std::string::npos);
    }
    QVERIFY(openDocRejected);
    QTemporaryDir luauDir;
    const QString luauPath = luauDir.filePath("luau_game.json");
    QFile luauFile(luauPath);
    QVERIFY(luauFile.open(QIODevice::WriteOnly));
    luauFile.write(QByteArray::fromStdString(luauDoc.dump()));
    luauFile.close();
    QVERIFY(!openAndWait(luauEditor, luauPath));
    QVERIFY(luauEditor.diagnostic().contains("Luau"));

    // Legacy v4 3D omitted-language JS document rejected explicitly while preserving source bytes
    const std::string legacySource = "i => ({ commands: [{ kind: 'score', amount: 1 }] })";
    auto legacyDoc = fixture();
    legacyDoc["scripts"] = Json::array({{{"id", "legacy_ctrl"}, {"source", legacySource}}});
    legacyDoc["scenes"][0]["entities"][0]["behaviors"][0]["scriptId"] = "legacy_ctrl";
    EditorController legacyEditor;
    bool legacyOpenDocRejected = false;
    try {
      legacyEditor.openDocument(legacyDoc);
    } catch (const Error &err) {
      const std::string msg(err.what());
      legacyOpenDocRejected =
          (err.code == "SCRIPT_ERROR" && err.path == "legacy_ctrl" &&
           msg.find(
               "Legacy JavaScript script 'legacy_ctrl' is no longer executed by native-cpp-1") !=
               std::string::npos &&
           msg.find("language: \"luau\"") != std::string::npos);
    }
    QVERIFY(legacyOpenDocRejected);
    const QString legacyPath = luauDir.filePath("legacy_js_game.json");
    const QByteArray legacyBytes = QByteArray::fromStdString(legacyDoc.dump());
    QFile legacyFile(legacyPath);
    QVERIFY(legacyFile.open(QIODevice::WriteOnly));
    legacyFile.write(legacyBytes);
    legacyFile.close();
    QVERIFY(!openAndWait(legacyEditor, legacyPath));
    QVERIFY(legacyEditor.diagnostic().contains("legacy_ctrl"));
    QVERIFY(legacyEditor.diagnostic().contains("Luau"));
    QFile legacyVerify(legacyPath);
    QVERIFY(legacyVerify.open(QIODevice::ReadOnly));
    QCOMPARE(legacyVerify.readAll(), legacyBytes);
    QCOMPARE(Document(legacyDoc).inspect().at("scripts")[0].at("source"), Json(legacySource));
  }
  void externalSaveConflictAndMissingAsset() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(saveAndWait(editor, path));
    QVERIFY(editor.transact(QString::fromStdString(title("Local").dump()), 0));
    auto foreign = editor.document();
    foreign["title"] = "External";
    QFile file(path);
    QVERIFY(file.open(QIODevice::WriteOnly));
    file.write(QByteArray::fromStdString(foreign.dump()));
    file.close();
    QVERIFY(!saveAndWait(editor));
    QVERIFY(editor.diagnostic().contains("externally"));
    auto doc = fixture();
    doc["assets"] = Json::array({{{"id", "model"},
                                  {"kind", "model"},
                                  {"path", "missing.gltf"},
                                  {"digest", std::string(64, '0')},
                                  {"size", 1}}});
    editor.openDocument(doc, path);
    QTRY_VERIFY_WITH_TIMEOUT(editor.diagnostic().contains("missing.gltf"), 2000);
  }
  void assetLoad3DPreparesHudFontsOnTheGuiThread() {
    const QString fontSource =
        QFileInfo(QStringLiteral(__FILE__)).dir().filePath(
            QStringLiteral("../../ui_primitives/resources/fonts/inter-latin-400-normal.ttf"));
    QFile font(fontSource);
    QVERIFY(font.open(QIODevice::ReadOnly));
    const auto bytes = font.readAll();
    const auto digest =
        QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex().toStdString();
    QTemporaryDir first;
    QTemporaryDir second;
    for (const auto *dir : {&first, &second}) {
      QFile copy(dir->filePath("hud.ttf"));
      QVERIFY(copy.open(QIODevice::WriteOnly));
      copy.write(bytes);
    }
    auto doc = fixture();
    doc["assets"] = Json::array({{{"id", "hud"},
                                  {"kind", "font"},
                                  {"path", "hud.ttf"},
                                  {"digest", digest},
                                  {"size", bytes.size()}}});
    EditorController editor;
    editor.openDocument(doc, first.filePath("game.json"));
    QTRY_VERIFY_WITH_TIMEOUT(editor.assetsLoaded(), 10000);
    QCOMPARE(editor.diagnostic(), QString());
    QCOMPARE(editor.loadedFontCount(), 1);

    // Save As to another directory restarts the load against the new root.
    QVERIFY(saveAndWait(editor, second.filePath("game.json")));
    QTRY_VERIFY_WITH_TIMEOUT(editor.assetsLoaded(), 10000);
    QCOMPARE(editor.diagnostic(), QString());
    QCOMPARE(editor.loadedFontCount(), 1);
  }
  void agentEditProtectsLocalHistory() {
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(editor.transact(QString::fromStdString(title("Local").dump()), 0));
    editor.dispatch(
        {{"operation", "transaction"}, {"expectedRevision", 1}, {"operations", title("Agent")}});
    QVERIFY(!editor.undo());
    QCOMPARE(editor.revision(), 2ULL);
    QVERIFY_THROWS_EXCEPTION(
        Error, editor.dispatch({{"operation", "inspect"}, {"documentId", "another"}}));
  }
  void liveSocketSharesRevision() {
    EditorController editor;
    editor.openDocument(fixture());
    const auto name = "nodetool-editor-test-" + QString::number(QCoreApplication::applicationPid());
    QVERIFY(editor.listen(name));
    QLocalSocket socket;
    socket.connectToServer(name);
    QVERIFY(socket.waitForConnected());
    const auto request = Json{{"requestId", "external"},
                              {"operation", "transaction"},
                              {"expectedRevision", 0},
                              {"operations", title("Socket edit")}};
    socket.write(QByteArray::fromStdString(request.dump()) + '\n');
    socket.flush();
    QTRY_VERIFY_WITH_TIMEOUT(socket.bytesAvailable() > 0, 2000);
    const auto response = Json::parse(socket.readAll().toStdString());
    QCOMPARE(response.at("status").get<std::string>(), std::string("ok"));
    QCOMPARE(editor.revision(), 1ULL);
    QVERIFY(!editor.transact(QString::fromStdString(title("Stale UI").dump()), 0));
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Socket edit"));

    // save answers once the file is written (D9). A retry with the same ID while it
    // runs gets the same answer.
    QTemporaryDir dir;
    const auto savePath = dir.filePath("socket.json");
    const auto save =
        Json{{"requestId", "socket-save"}, {"operation", "save"}, {"path", savePath.toStdString()}};
    socket.write(QByteArray::fromStdString(save.dump()) + '\n');
    socket.write(QByteArray::fromStdString(save.dump()) + '\n');
    socket.flush();
    QByteArray received;
    QTRY_VERIFY_WITH_TIMEOUT((received += socket.readAll()).count('\n') >= 2, 10000);
    for (const auto &line : received.split('\n')) {
      if (line.isEmpty()) {
        continue;
      }
      const auto answer = Json::parse(line.toStdString());
      QCOMPARE(answer.at("requestId").get<std::string>(), std::string("socket-save"));
      QCOMPARE(answer.at("status").get<std::string>(), std::string("ok"));
    }
    QVERIFY(QFile::exists(savePath));
    QVERIFY(!editor.dirty());

    // A reused ID with another payload while the first request waits gets a
    // conflict. A later replay still gets the first request's answer.
    const auto save2 =
        Json{{"requestId", "socket-save-2"}, {"operation", "save"}, {"path", savePath.toStdString()}};
    auto other = save2;
    other["path"] = dir.filePath("other.json").toStdString();
    socket.write(QByteArray::fromStdString(save2.dump()) + '\n');
    socket.write(QByteArray::fromStdString(other.dump()) + '\n');
    socket.flush();
    received.clear();
    QTRY_VERIFY_WITH_TIMEOUT((received += socket.readAll()).count('\n') >= 2, 10000);
    socket.write(QByteArray::fromStdString(save2.dump()) + '\n');
    socket.flush();
    received.clear();
    QTRY_VERIFY_WITH_TIMEOUT((received += socket.readAll()).count('\n') >= 1, 10000);
    const auto replay = Json::parse(received.split('\n').front().toStdString());
    QCOMPARE(replay.at("status").get<std::string>(), std::string("ok"));
  }
  void schemaDrivenInspectorFieldsAndEdits() {
    auto doc = fixture();
    doc["scenes"][0]["entities"][0]["body"] = {{"type", "dynamic"}, {"mass", 2.0}};
    doc["scenes"][0]["entities"][0]["gameplay"] = {{"collectible", false}, {"scoreValue", 5.0}};
    EditorController editor;
    editor.openDocument(doc);
    editor.select("cube");
    const auto fields = editor.selectedFields();
    QVERIFY(!fields.isEmpty());
    QVariantMap bodyTypeField;
    QVariantMap transformPosField;
    for (const auto &item : fields) {
      const auto map = item.toMap();
      if (map.value("path").toString() == "body.type") {
        bodyTypeField = map;
      }
      if (map.value("path").toString() == "transform.position") {
        transformPosField = map;
      }
    }
    QCOMPARE(bodyTypeField.value("kind").toString(), QString("enum"));
    QCOMPARE(bodyTypeField.value("enumValues").toStringList().size(), 3);
    QCOMPARE(transformPosField.value("kind").toString(), QString("vec3"));

    QVERIFY(!editor.editEntityField("id", QString("renamed")));
    QVERIFY(editor.editEntityField("name", QString("Renamed Cube")));
    QVERIFY(editor.editEntityField("transform.position", QVariantList{3.0, 4.0, 5.0}));
    QVERIFY(editor.editEntityField("gameplay.collectible", true));
    QCOMPARE(editor.revision(), 3ULL);
    const auto updated = editor.document().at("scenes")[0].at("entities")[0];
    QCOMPARE(updated.at("name").get<std::string>(), std::string("Renamed Cube"));
    QCOMPARE(updated.at("transform").at("position")[0].get<double>(), 3.0);
    QCOMPARE(updated.at("gameplay").at("collectible").get<bool>(), true);
    QVERIFY(editor.undo());
    QCOMPARE(editor.document()
                 .at("scenes")[0]
                 .at("entities")[0]
                 .at("gameplay")
                 .at("collectible")
                 .get<bool>(),
             false);
  }
  void typedPreviewPlayAndApplySimulation() {
    auto doc3dJson = fixture();
    doc3dJson["scripts"][0]["source"] =
        "return { onUpdate = function() return { commands = { { kind = 'setPosition', entityId = "
        "'parent', position = { 5, 0, 0 } } } } end }";
    doc3dJson["scenes"][0]["entities"] = Json::array({
        {{"id", "parent"},
         {"name", "Parent"},
         {"transform", {{"position", {1.0, 0.0, 0.0}}}},
         {"body", {{"type", "kinematic"}}},
         {"collider", {{"shape", "box"}, {"halfExtents", {0.5, 0.5, 0.5}}}},
         {"behaviors", Json::array({{{"id", "move"}, {"scriptId", "valid"}}})},
         {"visual", {{"kind", "primitive"}, {"shape", "box"}}}},
        {{"id", "child"},
         {"name", "Child"},
         {"parentId", "parent"},
         {"transform", {{"position", {0.0, 2.0, 0.0}}}},
         {"visual", {{"kind", "primitive"}, {"shape", "box"}}}},
    });
    EditorController editor;
    editor.openDocumentTyped(validateDocumentTyped(doc3dJson));
    QVERIFY(std::holds_alternative<schema::NativeGame3dDocument>(editor.typedDocument()));
    const auto initialFrame = editor.mailbox()->latestTyped();
    QVERIFY(initialFrame != nullptr);
    const auto *f3d = std::get_if<schema::NativeFrame3D>(initialFrame.get());
    QVERIFY(f3d != nullptr);
    QVERIFY(f3d->worldTransforms.contains("child"));
    QCOMPARE(f3d->worldTransforms.at("child").position[0], 1.0);
    QCOMPARE(f3d->worldTransforms.at("child").position[1], 2.0);

    editor.navigateCamera(1.0, 2.0, 3.0);
    const auto camFrame = editor.mailbox()->latestTyped();
    QVERIFY(camFrame != nullptr);
    const auto *camF3d = std::get_if<schema::NativeFrame3D>(camFrame.get());
    QVERIFY(camF3d != nullptr);
    const auto *fixedCam = std::get_if<schema::NativeGameFixedCamera>(&camF3d->camera);
    QVERIFY(fixedCam != nullptr);
    QCOMPARE(fixedCam->position[0], 1.0);
    QCOMPARE(fixedCam->position[1], 6.0);
    QCOMPARE(fixedCam->position[2], 11.0);

    editor.select("child");
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(2.0, 0.0, 0.0, 0.0);
    const auto dragFrame = editor.mailbox()->latestTyped();
    QVERIFY(dragFrame != nullptr);
    const auto *dragF3d = std::get_if<schema::NativeFrame3D>(dragFrame.get());
    QVERIFY(dragF3d != nullptr);
    QCOMPARE(dragF3d->worldTransforms.at("child").position[0], 3.0);
    QVERIFY(editor.endDrag());
    const auto &committed3d = std::get<schema::NativeGame3dDocument>(editor.typedDocument());
    QCOMPARE(committed3d.scenes[0].entities[1].transform.position[0], 2.0);

    editor.select("parent");
    QVERIFY(editor.start());
    QVERIFY(editor.step());
    const auto playFrame = editor.mailbox()->latestTyped();
    QVERIFY(playFrame != nullptr);
    const auto *playF3d = std::get_if<schema::NativeFrame3D>(playFrame.get());
    QVERIFY(playF3d != nullptr);
    QVERIFY(playF3d->tick >= 1);
    QVERIFY(editor.applySimulation());
    const auto &applied3d = std::get<schema::NativeGame3dDocument>(editor.typedDocument());
    QCOMPARE(applied3d.scenes[0].entities[0].transform.position[0], 5.0);
    editor.stop();

    auto doc2dJson = fixture();
    doc2dJson["dimension"] = "2d";
    doc2dJson["schemaVersion"] = 5;
    doc2dJson["scenes"][0]["entities"][0].erase("visual");
    editor.openDocumentTyped(validateDocumentTyped(doc2dJson));
    QVERIFY(std::holds_alternative<schema::NativeGame2dDocument>(editor.typedDocument()));
    const auto edit2d = editor.mailbox()->latestTyped();
    QVERIFY(edit2d != nullptr);
    const auto *editF2d = std::get_if<schema::NativeFrame2D>(edit2d.get());
    QVERIFY(editF2d != nullptr);
    QVERIFY(editF2d->omittedFields_.test(schema::NativeFrame2D::kOmitted_worldTransforms));
    QVERIFY(editor.start());
    QVERIFY(editor.step());
    const auto play2d = editor.mailbox()->latestTyped();
    QVERIFY(play2d != nullptr);
    const auto *playF2d = std::get_if<schema::NativeFrame2D>(play2d.get());
    QVERIFY(playF2d != nullptr);
    QVERIFY(!playF2d->omittedFields_.test(schema::NativeFrame2D::kOmitted_worldTransforms));
    editor.stop();
  }
  void selectedComponentsAndVariantReflection() {
    auto doc = fixture();
    doc["scenes"][0]["environment"] = {
        {"background", "#202838"},
        {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
    auto &entity = doc["scenes"][0]["entities"][0];
    entity["collider"] = {{"shape", "box"}, {"halfExtents", {0.5, 0.5, 0.5}}};
    entity["light3d"] = {
        {"kind", "point"}, {"color", "#ffcc88"}, {"intensity", 2.0}, {"range", 12.0}};
    entity["body"] = {{"type", "dynamic"}, {"mass", 3.0}};

    EditorController editor;
    editor.openDocument(doc);
    editor.select("cube");

    // Verify selectedFields() now reflects VariantMeta option structs too.
    const auto flatFields = editor.selectedFields();
    auto findFlat = [&](const QString &path) -> QVariantMap {
      for (const auto &item : flatFields) {
        const auto m = item.toMap();
        if (m.value("path").toString() == path) {
          return m;
        }
      }
      return {};
    };
    QCOMPARE(findFlat("visual.shape").value("value").toString(), QString("box"));
    QCOMPARE(findFlat("visual.kind").value("kind").toString(), QString("enum"));
    QCOMPARE(findFlat("collider.halfExtents").value("kind").toString(), QString("vec3"));
    QCOMPARE(findFlat("light3d.color").value("kind").toString(), QString("color"));
    QCOMPARE(findFlat("light3d.color").value("value").toString(), QString("#ffcc88"));
    QCOMPARE(findFlat("light3d.range").value("value").toDouble(), 12.0);

    // Verify selectedComponents() returns cards for StructMeta, VariantMeta, and CustomWidget.
    const auto components = editor.selectedComponents();
    auto findComponent = [&](const QString &key) -> QVariantMap {
      for (const auto &item : components) {
        const auto m = item.toMap();
        if (m.value("key").toString() == key) {
          return m;
        }
      }
      return {};
    };

    const auto transformCard = findComponent("transform");
    QCOMPARE(transformCard.value("displayName").toString(), QString("Transform 3D"));
    QCOMPARE(transformCard.value("removable").toBool(), false);
    QCOMPARE(transformCard.value("reflectionKind").toString(), QString("struct"));
    QVERIFY(!transformCard.value("fields").toList().isEmpty());

    const auto visualCard = findComponent("visual");
    QCOMPARE(visualCard.value("removable").toBool(), true);
    QCOMPARE(visualCard.value("reflectionKind").toString(), QString("variant"));
    QCOMPARE(visualCard.value("activeVariant").toString(), QString("primitive"));
    QCOMPARE(visualCard.value("variantOptions").toStringList(),
             QStringList({"primitive", "model"}));
    QVERIFY(!visualCard.value("fields").toList().isEmpty());

    const auto colliderCard = findComponent("collider");
    QCOMPARE(colliderCard.value("reflectionKind").toString(), QString("variant"));
    QCOMPARE(colliderCard.value("activeVariant").toString(), QString("box"));
    QCOMPARE(colliderCard.value("variantOptions").toStringList(),
             QStringList({"box", "sphere", "capsule", "mesh", "compound"}));
    bool foundHalfExtents = false;
    for (const auto &f : colliderCard.value("fields").toList()) {
      const auto fm = f.toMap();
      if (fm.value("fieldPath").toString() == "halfExtents") {
        foundHalfExtents = true;
        QCOMPARE(fm.value("kind").toString(), QString("vec3"));
      }
    }
    QVERIFY(foundHalfExtents);

    const auto lightCard = findComponent("light3d");
    QCOMPARE(lightCard.value("reflectionKind").toString(), QString("variant"));
    QCOMPARE(lightCard.value("activeVariant").toString(), QString("point"));
    QCOMPARE(lightCard.value("variantOptions").toStringList(),
             QStringList({"directional", "point"}));
    bool foundRange = false;
    for (const auto &f : lightCard.value("fields").toList()) {
      const auto fm = f.toMap();
      if (fm.value("fieldPath").toString() == "range") {
        foundRange = true;
        QCOMPARE(fm.value("value").toDouble(), 12.0);
      }
    }
    QVERIFY(foundRange);

    const auto behaviorsCard = findComponent("behaviors");
    QCOMPARE(behaviorsCard.value("customWidget").toBool(), true);
    QCOMPARE(behaviorsCard.value("removable").toBool(), false);
    QCOMPARE(behaviorsCard.value("reflectionKind").toString(), QString("none"));
  }
  void addableComponentsFilteringGates() {
    auto hasKey = [](const QVariantList &list, const QString &key) {
      for (const auto &item : list) {
        if (item.toMap().value("key").toString() == key) {
          return true;
        }
      }
      return false;
    };
    auto findEntry = [](const QVariantList &list, const QString &key) -> QVariantMap {
      for (const auto &item : list) {
        const auto m = item.toMap();
        if (m.value("key").toString() == key) {
          return m;
        }
      }
      return {};
    };

    // 3D without scene.environment: environment-gated components hidden, 2D hidden, attached
    // hidden.
    {
      EditorController editor;
      editor.openDocument(fixture());
      editor.select("cube");
      const auto addable = editor.addableComponents();
      QVERIFY(hasKey(addable, "body"));
      QVERIFY(hasKey(addable, "collider"));
      QVERIFY(hasKey(addable, "character"));
      QVERIFY(hasKey(addable, "camera3d"));
      QVERIFY(hasKey(addable, "gameplay"));
      QVERIFY(!hasKey(addable, "visual"));     // already attached
      QVERIFY(!hasKey(addable, "transform"));  // Required
      QVERIFY(!hasKey(addable, "prefabId"));   // PrefabInstance
      QVERIFY(!hasKey(addable, "body2d"));     // wrong dimension
      QVERIFY(!hasKey(addable, "sprite"));     // wrong dimension
      QVERIFY(!hasKey(addable, "light3d"));    // RequiresEnvironment
      QVERIFY(!hasKey(addable, "particles"));  // RequiresEnvironment
      QVERIFY(!hasKey(addable, "decal3d"));    // RequiresEnvironment
      QVERIFY(!hasKey(addable, "animator3d")); // RequiresEnvironment

      const auto colliderMeta = findEntry(addable, "collider");
      QCOMPARE(colliderMeta.value("defaultVariant").toString(), QString("box"));
      QCOMPARE(colliderMeta.value("variantOptions").toStringList(),
               QStringList({"box", "sphere", "capsule", "mesh", "compound"}));
    }

    // 3D with scene.environment + body vs character mutual exclusion.
    {
      auto doc = fixture();
      doc["scenes"][0]["environment"] = {
          {"background", "#202838"},
          {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
      doc["scenes"][0]["entities"][0]["body"] = {{"type", "dynamic"}};
      EditorController editor;
      editor.openDocument(doc);
      editor.select("cube");
      const auto addable = editor.addableComponents();
      QVERIFY(!hasKey(addable, "body"));      // already attached
      QVERIFY(!hasKey(addable, "character")); // mutually exclusive with body
      QVERIFY(hasKey(addable, "light3d"));
      QVERIFY(hasKey(addable, "particles"));
      QVERIFY(hasKey(addable, "decal3d"));
      // cube has a primitive visual, so animator3d is gated until a model visual is attached.
      QVERIFY(!hasKey(addable, "animator3d"));
      QCOMPARE(findEntry(addable, "decal3d").value("requiresEditorInput").toBool(), true);
      QCOMPARE(findEntry(addable, "light3d").value("defaultVariant").toString(), QString("point"));
      QCOMPARE(findEntry(addable, "light3d").value("variantOptions").toStringList(),
               QStringList({"directional", "point"}));

      // Verify animator3d becomes addable when a model visual is attached.
      auto docWithModel = doc;
      docWithModel["assets"] = Json::array({{
          {"id", "hero-mesh"},
          {"kind", "model"},
          {"digest", std::string(64, 'a')},
          {"path", "assets/hero.glb"},
          {"size", 1024},
      }});
      docWithModel["scenes"][0]["entities"][0]["visual"] = {{"kind", "model"},
                                                            {"assetId", "hero-mesh"}};
      EditorController modelEditor;
      modelEditor.openDocument(docWithModel);
      modelEditor.select("cube");
      const auto addableWithModel = modelEditor.addableComponents();
      QVERIFY(hasKey(addableWithModel, "animator3d"));
      QCOMPARE(findEntry(addableWithModel, "animator3d").value("requiresEditorInput").toBool(),
               true);

      // Swap body -> character and verify body is now excluded.
      QVERIFY(editor.removeComponent("body"));
      QVERIFY(editor.addComponent("character"));
      const auto afterCharacter = editor.addableComponents();
      QVERIFY(!hasKey(afterCharacter, "character"));
      QVERIFY(!hasKey(afterCharacter, "body"));
    }

    // 2D dimension filtering + RequiresEditorInput metadata.
    {
      auto doc2d = fixture();
      doc2d["dimension"] = "2d";
      doc2d["schemaVersion"] = 5;
      doc2d["scenes"][0]["entities"][0].erase("visual");
      EditorController editor;
      editor.openDocument(doc2d);
      editor.select("cube");
      const auto addable = editor.addableComponents();
      QVERIFY(hasKey(addable, "body2d"));
      QVERIFY(hasKey(addable, "collider2d"));
      QVERIFY(hasKey(addable, "sprite"));
      QVERIFY(hasKey(addable, "animator"));
      QVERIFY(hasKey(addable, "tilemap"));
      QVERIFY(hasKey(addable, "camera2d"));
      QVERIFY(hasKey(addable, "light2d"));
      QVERIFY(hasKey(addable, "gameplay"));
      QVERIFY(!hasKey(addable, "body"));
      QVERIFY(!hasKey(addable, "visual"));
      QVERIFY(!hasKey(addable, "light3d"));
      QVERIFY(!hasKey(addable, "transform"));
      QCOMPARE(findEntry(addable, "sprite").value("requiresEditorInput").toBool(), true);
      QCOMPARE(findEntry(addable, "tilemap").value("requiresEditorInput").toBool(), true);
    }
  }
  void addRemoveEditComponentsAndHistory() {
    auto doc = fixture();
    doc["scenes"][0]["environment"] = {
        {"background", "#202838"},
        {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
    doc["scenes"][0]["entities"].push_back(
        {{"id", "parent"}, {"name", "Parent"}, {"transform", {{"position", {2.0, 0.0, 0.0}}}}});
    doc["scenes"][0]["entities"].push_back(
        {{"id", "child"}, {"name", "Child"}, {"parentId", "parent"}});

    EditorController editor;
    editor.openDocument(doc);
    editor.select("cube");

    // Reject removing Required components and identity fields without mutating revision.
    const auto initialRev = editor.revision();
    QVERIFY(!editor.removeComponent("transform"));
    QCOMPARE(editor.revision(), initialRev);
    QVERIFY(!editor.diagnostic().isEmpty());
    QVERIFY(!editor.removeComponent("id"));
    QCOMPARE(editor.revision(), initialRev);
    QVERIFY(!editor.removeComponent("name"));
    QCOMPARE(editor.revision(), initialRev);

    // Add collider (default box), gameplay, light3d (default point), camera3d, particles.
    QVERIFY(editor.addComponent("collider"));
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["collider"]["shape"].get<std::string>(),
             std::string("box"));
    QCOMPARE(
        editor.document()["scenes"][0]["entities"][0]["collider"]["halfExtents"][0].get<double>(),
        0.5);

    QVERIFY(editor.addComponent("gameplay"));
    QVERIFY(editor.addComponent("light3d"));
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["light3d"]["kind"].get<std::string>(),
             std::string("point"));
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["light3d"]["color"].get<std::string>(),
             std::string("#ffffff"));
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["light3d"]["range"].get<double>(), 10.0);
    QVERIFY(editor.addComponent("camera3d"));
    QVERIFY(editor.addComponent("particles"));

    // Edit scalar, nested, and variant discriminator fields.
    QVERIFY(editor.editComponentField("collider", "shape", QString("sphere")));
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["collider"]["shape"].get<std::string>(),
             std::string("sphere"));

    QVERIFY(editor.editComponentField("light3d", "color", QString("#ffaa00")));
    QVERIFY(editor.editComponentField("light3d", "intensity", 3.5));
    // Switch variant point -> directional: strips range/decay and preserves color/intensity.
    QVERIFY(editor.editComponentField("light3d", "kind", QString("directional")));
    const auto dirLight = editor.document()["scenes"][0]["entities"][0]["light3d"];
    QCOMPARE(dirLight.at("kind").get<std::string>(), std::string("directional"));
    QCOMPARE(dirLight.at("color").get<std::string>(), std::string("#ffaa00"));
    QCOMPARE(dirLight.at("intensity").get<double>(), 3.5);
    QVERIFY(!dirLight.contains("range"));

    // Switch back directional -> point.
    QVERIFY(editor.editComponentField("light3d", "kind", QString("point")));
    const auto ptLight = editor.document()["scenes"][0]["entities"][0]["light3d"];
    QCOMPARE(ptLight.at("kind").get<std::string>(), std::string("point"));
    QCOMPARE(ptLight.at("color").get<std::string>(), std::string("#ffaa00"));
    QCOMPARE(ptLight.at("intensity").get<double>(), 3.5);
    QCOMPARE(ptLight.at("range").get<double>(), 10.0);

    // Edit nested struct field on camera3d.
    QVERIFY(editor.editComponentField("camera3d", "projection.fov", 75.0));
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["camera3d"]["projection"]["fov"]
                 .get<double>(),
             75.0);

    // Remove component and verify undo/redo round-trip.
    QVERIFY(editor.removeComponent("gameplay"));
    QVERIFY(!editor.document()["scenes"][0]["entities"][0].contains("gameplay"));
    QVERIFY(editor.undo());
    QVERIFY(editor.document()["scenes"][0]["entities"][0].contains("gameplay"));
    QVERIFY(editor.redo());
    QVERIFY(!editor.document()["scenes"][0]["entities"][0].contains("gameplay"));

    // Invalid addComponent calls fail cleanly without mutating revision.
    QVERIFY(editor.removeComponent("visual"));
    const auto revBeforeInvalid = editor.revision();
    QVERIFY(!editor.addComponent("visual", "model")); // missing assetId
    QCOMPARE(editor.revision(), revBeforeInvalid);
    QVERIFY(!editor.diagnostic().isEmpty());

    QVERIFY(!editor.addComponent("body2d")); // wrong dimension
    QCOMPARE(editor.revision(), revBeforeInvalid);

    QVERIFY(!editor.addComponent("collider", "invalidShape")); // already attached / invalid
    QCOMPARE(editor.revision(), revBeforeInvalid);

    // Mutual exclusion rejection: add body then try adding character.
    QVERIFY(editor.addComponent("body"));
    const auto revAfterBody = editor.revision();
    QVERIFY(!editor.addComponent("character"));
    QCOMPARE(editor.revision(), revAfterBody);
    QVERIFY(!editor.diagnostic().isEmpty());

    // Hierarchy physics violation rejection: child under translated parent.
    editor.select("child");
    const auto revBeforeChildBody = editor.revision();
    QVERIFY(!editor.addComponent("body"));
    QCOMPARE(editor.revision(), revBeforeChildBody);
    QVERIFY(!editor.diagnostic().isEmpty());

    // Missing environment rejection on a document without scene.environment.
    EditorController noEnvEditor;
    noEnvEditor.openDocument(fixture());
    noEnvEditor.select("cube");
    QVERIFY(!noEnvEditor.addComponent("light3d"));
    QCOMPARE(noEnvEditor.revision(), 0ULL);
    QVERIFY(!noEnvEditor.diagnostic().isEmpty());

    // 2D add/remove/edit + missing image asset rejection.
    auto doc2d = fixture();
    doc2d["dimension"] = "2d";
    doc2d["schemaVersion"] = 5;
    doc2d["scenes"][0]["entities"][0].erase("visual");
    doc2d["assets"] = Json::array({{{"id", "hero"},
                                    {"kind", "image"},
                                    {"path", "hero.png"},
                                    {"digest", std::string(64, 'a')},
                                    {"size", 16}}});
    EditorController editor2d;
    editor2d.openDocument(doc2d);
    editor2d.select("cube");
    QVERIFY(!editor2d.addComponent("sprite")); // missing assetId
    QCOMPARE(editor2d.revision(), 0ULL);
    QVERIFY(!editor2d.diagnostic().isEmpty());
    QVERIFY(editor2d.addComponent("sprite", {}, QVariantMap{{"assetId", "hero"}}));
    QVERIFY(editor2d.addComponent("body2d"));
    QVERIFY(editor2d.addComponent("collider2d"));
    QVERIFY(editor2d.addComponent("camera2d"));
    QVERIFY(editor2d.addComponent("light2d"));
    QVERIFY(editor2d.addComponent("animator"));
    QVERIFY(editor2d.addComponent("tilemap", {}, QVariantMap{{"assetId", "hero"}}));
    QVERIFY(editor2d.editComponentField("light2d", "radius", 8.0));
    QCOMPARE(editor2d.document()["scenes"][0]["entities"][0]["light2d"]["radius"].get<double>(),
             8.0);
    QVERIFY(editor2d.removeComponent("light2d"));
    QVERIFY(!editor2d.document()["scenes"][0]["entities"][0].contains("light2d"));
    QVERIFY(editor2d.undo());
    QVERIFY(editor2d.document()["scenes"][0]["entities"][0].contains("light2d"));
    QVERIFY(!editor2d.removeComponent("transform"));
  }
  void editorRpcCoverageGuard() {
    auto expectErrorCode = [](auto &&fn, const std::string &expectedCode, const char *context) {
      bool threwExpected = false;
      std::string actualCode;
      std::string actualMessage;
      try {
        fn();
      } catch (const Error &error) {
        actualCode = error.code;
        actualMessage = error.what();
        threwExpected = (error.code == expectedCode);
      }
      if (!threwExpected) {
        QFAIL(QStringLiteral("%1: expected Error('%2'), got code='%3' msg='%4'")
                  .arg(QString::fromUtf8(context), QString::fromStdString(expectedCode),
                       QString::fromStdString(actualCode), QString::fromStdString(actualMessage))
                  .toUtf8()
                  .constData());
      }
    };

    auto hasJsonKey = [](const Json &arr, const std::string &key) {
      if (!arr.is_array()) {
        return false;
      }
      for (const auto &item : arr) {
        if (item.is_object() && item.value("key", std::string{}) == key) {
          return true;
        }
      }
      return false;
    };

    EditorController editor;
    std::set<std::string> exercisedOperations;

    // 1. hello works before any document is opened, omitting documentId.
    const auto canonicalOps = EditorController::supportedRpcOperations();
    QVERIFY(!canonicalOps.empty());
    {
      const auto helloBefore = editor.dispatch({{"operation", "hello"}});
      QCOMPARE(helloBefore.at("engine").get<std::string>(), std::string("native-cpp-1"));
      QVERIFY(!helloBefore.contains("documentId"));
      QCOMPARE(helloBefore.at("revision").get<std::uint64_t>(), 0ULL);
      QCOMPARE(helloBefore.at("is2D").get<bool>(), false);
      QCOMPARE(helloBefore.at("playing").get<bool>(), false);
      const auto &opsBefore = helloBefore.at("operations");
      QVERIFY(opsBefore.is_array());
      QCOMPARE(opsBefore.size(), canonicalOps.size());
      for (std::size_t i = 0; i < canonicalOps.size(); ++i) {
        QCOMPARE(opsBefore[i].get<std::string>(), std::string(canonicalOps[i]));
      }
      expectErrorCode(
          [&] { (void)editor.dispatch({{"operation", "hello"}, {"documentId", "game"}}); },
          "conflict", "hello with documentId before open");
    }

    // Open a 3D document with scene.environment so environment-gated components are addable.
    auto doc = fixture();
    doc["scenes"][0]["environment"] = {
        {"background", "#202838"},
        {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
    editor.openDocument(doc);

    // 2. hello after open includes documentId and matches supportedRpcOperations() exactly.
    std::set<std::string> advertisedOperations;
    {
      const auto helloOpen = editor.dispatch({{"operation", "hello"}, {"documentId", "game"}});
      QCOMPARE(helloOpen.at("engine").get<std::string>(), std::string("native-cpp-1"));
      QCOMPARE(helloOpen.at("documentId").get<std::string>(), std::string("game"));
      QCOMPARE(helloOpen.at("revision").get<std::uint64_t>(), 0ULL);
      QCOMPARE(helloOpen.at("is2D").get<bool>(), false);
      QCOMPARE(helloOpen.at("playing").get<bool>(), false);
      const auto &ops = helloOpen.at("operations");
      QVERIFY(ops.is_array());
      QCOMPARE(ops.size(), canonicalOps.size());
      for (std::size_t i = 0; i < canonicalOps.size(); ++i) {
        const auto opName = ops[i].get<std::string>();
        QCOMPARE(opName, std::string(canonicalOps[i]));
        QVERIFY2(advertisedOperations.insert(opName).second,
                 "Duplicate operation in hello.operations");
      }
      exercisedOperations.insert("hello");
    }

    // 3. inspect + documentId mismatch conflict check.
    {
      const auto inspected = editor.dispatch({{"operation", "inspect"}, {"documentId", "game"}});
      QCOMPARE(inspected.at("document").at("id").get<std::string>(), std::string("game"));
      QCOMPARE(inspected.at("revision").get<std::uint64_t>(), 0ULL);
      QCOMPARE(inspected.at("playing").get<bool>(), false);
      QCOMPARE(inspected.at("dirty").get<bool>(), false);
      QVERIFY(inspected.at("jsonSaveStorage").is_object());
      QVERIFY(inspected.at("diagnostic").is_string());

      expectErrorCode(
          [&] { (void)editor.dispatch({{"operation", "inspect"}, {"documentId", "wrong-doc"}}); },
          "conflict", "inspect with mismatched documentId");
      exercisedOperations.insert("inspect");
    }

    // 4. select
    {
      const auto selected =
          editor.dispatch({{"operation", "select"}, {"documentId", "game"}, {"entityId", "cube"}});
      QCOMPARE(selected.at("revision").get<std::uint64_t>(), 0ULL);
      QCOMPARE(editor.selectedId(), QString("cube"));
      exercisedOperations.insert("select");
    }

    // 5. inspectComponents (current selection and explicit entityId)
    {
      const auto inspectedCurrent =
          editor.dispatch({{"operation", "inspectComponents"}, {"documentId", "game"}});
      QCOMPARE(inspectedCurrent.at("entityId").get<std::string>(), std::string("cube"));
      QVERIFY(hasJsonKey(inspectedCurrent.at("selectedComponents"), "transform"));
      QVERIFY(hasJsonKey(inspectedCurrent.at("selectedComponents"), "visual"));
      QVERIFY(hasJsonKey(inspectedCurrent.at("addableComponents"), "light3d"));
      QVERIFY(hasJsonKey(inspectedCurrent.at("addableComponents"), "collider"));

      editor.select("");
      const auto inspectedExplicit = editor.dispatch(
          {{"operation", "inspectComponents"}, {"documentId", "game"}, {"entityId", "cube"}});
      QCOMPARE(inspectedExplicit.at("entityId").get<std::string>(), std::string("cube"));
      QCOMPARE(editor.selectedId(), QString("cube"));
      QVERIFY(hasJsonKey(inspectedExplicit.at("selectedComponents"), "visual"));
      exercisedOperations.insert("inspectComponents");
    }

    // 6. addComponent (including revision conflict rejection & initParams/variantOption)
    {
      expectErrorCode(
          [&] {
            (void)editor.dispatch({{"operation", "addComponent"},
                                   {"documentId", "game"},
                                   {"expectedRevision", 99},
                                   {"entityId", "cube"},
                                   {"componentKey", "light3d"}});
          },
          "conflict", "addComponent with stale expectedRevision");
      QCOMPARE(editor.revision(), 0ULL);

      const auto added = editor.dispatch({{"operation", "addComponent"},
                                          {"documentId", "game"},
                                          {"expectedRevision", 0},
                                          {"entityId", "cube"},
                                          {"componentKey", "light3d"},
                                          {"variantOption", "point"},
                                          {"initParams", {{"color", "#ffaa00"}, {"range", 14.0}}}});
      QCOMPARE(added.at("revision").get<std::uint64_t>(), 1ULL);
      QCOMPARE(editor.revision(), 1ULL);
      QCOMPARE(added.at("entityId").get<std::string>(), std::string("cube"));
      QVERIFY(hasJsonKey(added.at("selectedComponents"), "light3d"));
      QVERIFY(!hasJsonKey(added.at("addableComponents"), "light3d"));
      const auto &lightJson = added.at("document")["scenes"][0]["entities"][0]["light3d"];
      QCOMPARE(lightJson.at("kind").get<std::string>(), std::string("point"));
      QCOMPARE(lightJson.at("color").get<std::string>(), std::string("#ffaa00"));
      QCOMPARE(lightJson.at("range").get<double>(), 14.0);
      exercisedOperations.insert("addComponent");
    }

    // 7. editComponentField (including revision conflict rejection & variant switch)
    {
      expectErrorCode(
          [&] {
            (void)editor.dispatch({{"operation", "editComponentField"},
                                   {"documentId", "game"},
                                   {"expectedRevision", 0},
                                   {"entityId", "cube"},
                                   {"componentKey", "light3d"},
                                   {"fieldPath", "intensity"},
                                   {"value", 4.5}});
          },
          "conflict", "editComponentField with stale expectedRevision");
      QCOMPARE(editor.revision(), 1ULL);

      const auto edited = editor.dispatch({{"operation", "editComponentField"},
                                           {"documentId", "game"},
                                           {"expectedRevision", 1},
                                           {"entityId", "cube"},
                                           {"componentKey", "light3d"},
                                           {"fieldPath", "intensity"},
                                           {"value", 4.5}});
      QCOMPARE(edited.at("revision").get<std::uint64_t>(), 2ULL);
      QCOMPARE(edited.at("document")["scenes"][0]["entities"][0]["light3d"]
                   .at("intensity")
                   .get<double>(),
               4.5);

      const auto switched = editor.dispatch({{"operation", "editComponentField"},
                                             {"documentId", "game"},
                                             {"expectedRevision", 2},
                                             {"entityId", "cube"},
                                             {"componentKey", "light3d"},
                                             {"fieldPath", "kind"},
                                             {"value", "directional"}});
      QCOMPARE(switched.at("revision").get<std::uint64_t>(), 3ULL);
      const auto &dirLight = switched.at("document")["scenes"][0]["entities"][0]["light3d"];
      QCOMPARE(dirLight.at("kind").get<std::string>(), std::string("directional"));
      QCOMPARE(dirLight.at("intensity").get<double>(), 4.5);
      QVERIFY(!dirLight.contains("range"));
      exercisedOperations.insert("editComponentField");
    }

    // 8. removeComponent (including revision conflict and required-component rejection)
    {
      expectErrorCode(
          [&] {
            (void)editor.dispatch({{"operation", "removeComponent"},
                                   {"documentId", "game"},
                                   {"expectedRevision", 0},
                                   {"entityId", "cube"},
                                   {"componentKey", "light3d"}});
          },
          "conflict", "removeComponent with stale expectedRevision");
      QCOMPARE(editor.revision(), 3ULL);

      expectErrorCode(
          [&] {
            (void)editor.dispatch({{"operation", "removeComponent"},
                                   {"documentId", "game"},
                                   {"expectedRevision", 3},
                                   {"entityId", "cube"},
                                   {"componentKey", "transform"}});
          },
          "validation_error", "removeComponent on required transform");
      QCOMPARE(editor.revision(), 3ULL);

      const auto removed = editor.dispatch({{"operation", "removeComponent"},
                                            {"documentId", "game"},
                                            {"expectedRevision", 3},
                                            {"entityId", "cube"},
                                            {"componentKey", "light3d"}});
      QCOMPARE(removed.at("revision").get<std::uint64_t>(), 4ULL);
      QVERIFY(!removed.at("document")["scenes"][0]["entities"][0].contains("light3d"));
      QVERIFY(!hasJsonKey(removed.at("selectedComponents"), "light3d"));
      QVERIFY(hasJsonKey(removed.at("addableComponents"), "light3d"));
      exercisedOperations.insert("removeComponent");
    }

    // 9. transaction (including revision conflict rejection)
    {
      expectErrorCode(
          [&] {
            (void)editor.dispatch({{"operation", "transaction"},
                                   {"documentId", "game"},
                                   {"expectedRevision", 0},
                                   {"operations", title("Stale")}});
          },
          "conflict", "transaction with stale expectedRevision");

      const auto tx = editor.dispatch({{"operation", "transaction"},
                                       {"documentId", "game"},
                                       {"expectedRevision", 4},
                                       {"operations", title("RPC Title")}});
      QCOMPARE(tx.at("revision").get<std::uint64_t>(), 5ULL);
      QCOMPARE(tx.at("document").at("title").get<std::string>(), std::string("RPC Title"));
      exercisedOperations.insert("transaction");
    }

    // 10. undo (including revision conflict rejection)
    {
      expectErrorCode(
          [&] {
            (void)editor.dispatch(
                {{"operation", "undo"}, {"documentId", "game"}, {"expectedRevision", 0}});
          },
          "conflict", "undo with stale expectedRevision");

      const auto undone =
          editor.dispatch({{"operation", "undo"}, {"documentId", "game"}, {"expectedRevision", 5}});
      QCOMPARE(undone.at("revision").get<std::uint64_t>(), 6ULL);
      QCOMPARE(undone.at("document").at("title").get<std::string>(), std::string("Editor fixture"));
      exercisedOperations.insert("undo");
    }

    // 11. redo (including revision conflict rejection)
    {
      expectErrorCode(
          [&] {
            (void)editor.dispatch(
                {{"operation", "redo"}, {"documentId", "game"}, {"expectedRevision", 0}});
          },
          "conflict", "redo with stale expectedRevision");

      const auto redone =
          editor.dispatch({{"operation", "redo"}, {"documentId", "game"}, {"expectedRevision", 6}});
      QCOMPARE(redone.at("revision").get<std::uint64_t>(), 7ULL);
      QCOMPARE(redone.at("document").at("title").get<std::string>(), std::string("RPC Title"));
      exercisedOperations.insert("redo");
    }

    // 12. save (to temp path, plus saving again to established path)
    {
      QTemporaryDir tempDir;
      QVERIFY(tempDir.isValid());
      const QString savePath = tempDir.filePath("rpc-saved.json");
      // save answers when the write lands (D9). The plain form refuses it.
      expectErrorCode([&] { (void)editor.dispatch({{"operation", "save"}}); }, "unavailable",
                      "save without a completion");
      const auto dispatchAndWait = [&](const Json &request) {
        auto answer = std::make_shared<std::optional<Json>>();
        editor.dispatch(request, [answer](const Json *result, const Error *error) {
          *answer = result ? *result : Json{{"error", error->code}};
        });
        [&] { QVERIFY(QTest::qWaitFor([answer] { return answer->has_value(); }, 10000)); }();
        return answer->value_or(Json{});
      };
      const auto saved = dispatchAndWait(
          {{"operation", "save"}, {"documentId", "game"}, {"path", savePath.toStdString()}});
      QCOMPARE(saved.at("revision").get<std::uint64_t>(), 7ULL);
      QVERIFY(!editor.saving());
      QVERIFY(!editor.dirty());
      QVERIFY(QFile::exists(savePath));
      QFile file(savePath);
      QVERIFY(file.open(QIODevice::ReadOnly));
      const auto onDisk = Json::parse(file.readAll().toStdString());
      QCOMPARE(onDisk.at("title").get<std::string>(), std::string("RPC Title"));
      QCOMPARE(onDisk.at("revision").get<std::uint64_t>(), 7ULL);

      const auto resaved = dispatchAndWait({{"operation", "save"}, {"documentId", "game"}});
      QCOMPARE(resaved.at("revision").get<std::uint64_t>(), 7ULL);
      exercisedOperations.insert("save");

      // exportConflictDraft answers on completion. A file store keeps no conflict draft.
      expectErrorCode([&] { (void)editor.dispatch({{"operation", "exportConflictDraft"}, {"path", "x.json"}}); },
                      "unavailable", "exportConflictDraft without a completion");
      const auto exported = dispatchAndWait(
          {{"operation", "exportConflictDraft"}, {"path", (savePath + ".conflict").toStdString()}});
      QVERIFY(exported.contains("error"));
      exercisedOperations.insert("exportConflictDraft");
    }

    // 13. start, step, stop
    {
      const auto started = editor.dispatch({{"operation", "start"}, {"documentId", "game"}});
      QCOMPARE(started.at("playing").get<bool>(), true);
      QVERIFY(editor.playing());
      exercisedOperations.insert("start");

      const auto stepped = editor.dispatch({{"operation", "step"}, {"documentId", "game"}});
      QCOMPARE(stepped.at("playing").get<bool>(), true);
      const auto latestFrame = editor.mailbox()->latestTyped();
      QVERIFY(latestFrame != nullptr);
      const auto *f3d = std::get_if<schema::NativeFrame3D>(latestFrame.get());
      QVERIFY(f3d != nullptr);
      QVERIFY(f3d->tick >= 1);
      exercisedOperations.insert("step");

      const auto stopped = editor.dispatch({{"operation", "stop"}, {"documentId", "game"}});
      QCOMPARE(stopped.at("playing").get<bool>(), false);
      QVERIFY(!editor.playing());
      exercisedOperations.insert("stop");
    }

    // 14. Unknown operation rejection
    expectErrorCode([&] { (void)editor.dispatch({{"operation", "nonExistentEditorOperation"}}); },
                    "unavailable", "unknown editor RPC operation");

    // 15. Verify hello reports is2D=true on a 2D document.
    {
      auto doc2d = fixture();
      doc2d["dimension"] = "2d";
      doc2d["schemaVersion"] = 5;
      doc2d["scenes"][0]["entities"][0].erase("visual");
      EditorController editor2d;
      editor2d.openDocument(doc2d);
      const auto hello2d = editor2d.dispatch({{"operation", "hello"}});
      QCOMPARE(hello2d.at("is2D").get<bool>(), true);
      QCOMPARE(hello2d.at("documentId").get<std::string>(), std::string("game"));
    }

    // 16. Coverage Meta-Guard: every operation in supportedRpcOperations() / hello
    //     MUST be explicitly exercised above.
    QStringList missingFromGuard;
    for (const auto &op : advertisedOperations) {
      if (!exercisedOperations.contains(op)) {
        missingFromGuard.push_back(QString::fromStdString(op));
      }
    }
    for (const auto op : canonicalOps) {
      const std::string opStr(op);
      if (!exercisedOperations.contains(opStr) &&
          !missingFromGuard.contains(QString::fromStdString(opStr))) {
        missingFromGuard.push_back(QString::fromStdString(opStr));
      }
    }
    if (!missingFromGuard.isEmpty()) {
      QFAIL(QStringLiteral("Advertised EditorController RPC operation(s) not covered by "
                           "editorRpcCoverageGuard: %1")
                .arg(missingFromGuard.join(", "))
                .toUtf8()
                .constData());
    }
    QStringList unadvertised;
    for (const auto &op : exercisedOperations) {
      if (!advertisedOperations.contains(op)) {
        unadvertised.push_back(QString::fromStdString(op));
      }
    }
    if (!unadvertised.isEmpty()) {
      QFAIL(QStringLiteral("Exercised EditorController RPC operation(s) missing from "
                           "supportedRpcOperations() / hello: %1")
                .arg(unadvertised.join(", "))
                .toUtf8()
                .constData());
    }
  }
  void rowModelsSceneSwitchingClipboardAndPlayback() {
    EditorController editor;
    auto doc = fixture();
    doc["scenes"].push_back(Json{
        {"id", "scene2"},
        {"entities",
         Json::array(
             {{{"id", "lamp"},
               {"name", "Lamp"},
               {"transform",
                {{"position", {2, 3, 4}}, {"rotation", {0, 0, 0, 1}}, {"scale", {1, 1, 1}}}}}})}});
    editor.openDocument(doc);

    // SceneListModel & activeSceneId scoping
    QCOMPARE(editor.activeSceneId(), QString("scene"));
    QCOMPARE(editor.sceneModel()->rowCount(), 2);
    QCOMPARE(editor.entityTreeModel()->rowCount(), 2); // Entities header + cube

    editor.selectScene("scene2");
    QCOMPARE(editor.activeSceneId(), QString("scene2"));
    QCOMPARE(editor.entityTreeModel()->rowCount(), 2); // Entities header + lamp
    QVERIFY(editor.entityTreeModel()->rowForEntity("lamp") >= 0);
    QCOMPARE(editor.entityTreeModel()->rowForEntity("cube"), -1);

    // Search filtering
    editor.entityTreeModel()->setFilterText("lam");
    QVERIFY(editor.entityTreeModel()->rowForEntity("lamp") >= 0);
    editor.entityTreeModel()->setFilterText("nomatch");
    QCOMPARE(editor.entityTreeModel()->rowForEntity("lamp"), -1);
    editor.entityTreeModel()->setFilterText("");

    // Entity presets, multi-select, copy/paste, duplicate, delete, undo
    const QString boxId = editor.addEntityPreset("box");
    QVERIFY(!boxId.isEmpty());
    QCOMPARE(editor.selectedId(), boxId);
    QVERIFY(editor.inspectorModel()->rowCount() > 0);
    QVERIFY(editor.addableComponentModel()->rowCount() > 0);

    // InspectorModel component collapse hides field rows and re-expanding restores them
    const int beforeCollapse = editor.inspectorModel()->rowCount();
    editor.inspectorModel()->toggleComponentExpanded("transform");
    QVERIFY(editor.inspectorModel()->rowCount() < beforeCollapse);
    editor.inspectorModel()->toggleComponentExpanded("transform");
    QCOMPARE(editor.inspectorModel()->rowCount(), beforeCollapse);

    // Multi-select + copy/paste + delete + selection repair
    editor.selectAdditive("lamp");
    QCOMPARE(editor.selectedCount(), 2);
    QVERIFY(editor.copySelection());
    QVERIFY(editor.pasteSelection());
    QCOMPARE(editor.selectedCount(), 2);
    const int afterPaste = editor.entityCount();
    QVERIFY(afterPaste >= 4);
    QVERIFY(editor.deleteSelection());
    QVERIFY(editor.entityCount() < afterPaste);

    // Reparent cycle guard
    QVERIFY(!editor.reparentEntity("lamp", "lamp"));

    // Align to ground & camera presets
    editor.select("lamp");
    editor.alignSelectionToGround();
    QCOMPARE(
        editor.document()["scenes"][1]["entities"][0]["transform"]["position"][1].get<double>(),
        0.0);
    editor.frameSelection();
    editor.setCameraPreset("front");
    editor.setCameraPreset("top");

    // Pause / resume / restart / savePlayState / loadPlayState
    editor.selectScene("scene");
    QVERIFY(editor.start());
    QVERIFY(editor.playing());
    editor.pause();
    QVERIFY(editor.playing());
    QVERIFY(editor.paused());
    QVERIFY(editor.step());
    const auto tickAfterStep = editor.currentTick();
    QVERIFY(editor.savePlayState());
    QVERIFY(editor.step());
    QVERIFY(editor.currentTick() > tickAfterStep);
    QVERIFY(editor.loadPlayState());
    QCOMPARE(editor.currentTick(), tickAfterStep);
    QVERIFY(editor.restartPlay());
    editor.stop();
    QVERIFY(!editor.playing());
  }
  void a4ModelsDiagnosticsAndSettings() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString docPath = tempDir.filePath("a4_game.json");
    const QString pngPath = tempDir.filePath("sprite.png");
    {
      QImage img(16, 16, QImage::Format_RGBA8888);
      img.fill(Qt::red);
      QVERIFY(img.save(pngPath, "PNG"));
    }

    auto doc = fixture();
    const std::string fakeDigest(64, 'a');
    doc["assets"] = Json::array({
        {{"id", "hero_tex"},
         {"kind", "image"},
         {"path", "sprite.png"},
         {"digest", fakeDigest},
         {"size", 128}},
        {{"id", "bgm_track"},
         {"kind", "audio"},
         {"path", "bgm.ogg"},
         {"digest", fakeDigest},
         {"size", 256}},
    });
    doc["prefabs"] = Json::array({
        {{"id", "crate_prefab"},
         {"name", "Crate Prefab"},
         {"entities", Json::array({{{"id", "root"}, {"name", "Crate Root"}}})}},
    });
    doc["scenes"].push_back(Json{{"id", "scene2"},
                                 {"name", "Second Scene"},
                                 {"entities", Json::array({{{"id", "target_ent"},
                                                            {"name", "Target Entity"},
                                                            {"assetIds", Json::array({"hero_tex"})},
                                                            {"prefabId", "crate_prefab"}}})}});

    EditorController editor;
    editor.openDocument(doc, docPath);

    // 1. ScriptListModel sync, createScript, editScript, deleteScript, undo/redo
    QCOMPARE(editor.scriptListModel()->rowCount(), 1);
    QCOMPARE(editor.scriptListModel()->rowForScript("valid"), 0);
    QCOMPARE(editor.scriptListModel()->languageForScript("valid"), QString("luau"));
    QCOMPARE(editor.scriptListModel()
                 ->data(editor.scriptListModel()->index(0, 0), ScriptListModel::LanguageRole)
                 .toString(),
             QString("luau"));

    // M4: createScript defaults to explicit "luau" with a valid Luau starter template,
    // and editScript -> undo -> redo -> save -> reopen preserves language="luau".
    QVERIFY(editor.createScript("hero_ctrl"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 2);
    QCOMPARE(editor.scriptListModel()->languageForScript("hero_ctrl"), QString("luau"));
    QCOMPARE(editor.scriptListModel()
                 ->data(editor.scriptListModel()->index(1, 0), ScriptListModel::LanguageRole)
                 .toString(),
             QString("luau"));
    QVERIFY(editor.scriptListModel()->sourceForScript("hero_ctrl").contains("onFixedUpdate"));
    QCOMPARE(editor.document().at("scripts")[1].at("language"), Json("luau"));
    const QString luauScoreSource =
        QStringLiteral("return {\n  onFixedUpdate = function(ctx)\n    ctx.command({ kind = "
                       "'score', amount = 2 })\n  end,\n}\n");
    QVERIFY(editor.editScript("hero_ctrl", luauScoreSource));
    QCOMPARE(editor.scriptListModel()->languageForScript("hero_ctrl"), QString("luau"));
    QCOMPARE(editor.scriptListModel()->sourceForScript("hero_ctrl"), luauScoreSource);
    QVERIFY(editor.undo());
    QCOMPARE(editor.scriptListModel()->languageForScript("hero_ctrl"), QString("luau"));
    QVERIFY(editor.scriptListModel()->sourceForScript("hero_ctrl").contains("onFixedUpdate"));
    QVERIFY(editor.redo());
    QCOMPARE(editor.scriptListModel()->languageForScript("hero_ctrl"), QString("luau"));
    QCOMPARE(editor.scriptListModel()->sourceForScript("hero_ctrl"), luauScoreSource);
    // M6: switching an existing Luau script to legacy JS is rejected explicitly without mutating
    // revision or model state.
    const auto revBeforeJsEdit = editor.revision();
    QVERIFY(!editor.editScript("hero_ctrl", "input => ({ commands: [] })", "js"));
    QCOMPARE(editor.revision(), revBeforeJsEdit);
    QVERIFY(editor.diagnostic().contains("hero_ctrl"));
    QVERIFY(editor.diagnostic().contains("Luau"));
    QCOMPARE(editor.scriptListModel()->languageForScript("hero_ctrl"), QString("luau"));
    QCOMPARE(editor.document().at("scripts")[1].at("language"), Json("luau"));
    // Save and reopen preserves explicit language="luau" and executes cleanly.
    QVERIFY(editor.addBehaviorScript("cube", "hero_ctrl"));
    QVERIFY(saveAndWait(editor));
    {
      EditorController reopened;
      QVERIFY(openAndWait(reopened, docPath));
      QCOMPARE(reopened.scriptListModel()->languageForScript("hero_ctrl"), QString("luau"));
      QCOMPARE(reopened.document().at("scripts")[1].at("language"), Json("luau"));
      QVERIFY(reopened.start());
      QVERIFY(reopened.step());
      QVERIFY(reopened.currentScore() >= 2.0);
      reopened.stop();
    }
    QVERIFY(editor.undo()); // remove hero_ctrl attachment
    QVERIFY(editor.deleteScript("hero_ctrl"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 1);

    // M6: Explicit JS script creation is rejected cleanly without mutating revision or model,
    // while valid Luau script creation succeeds and persists language="luau".
    const auto revBeforeJsCreate = editor.revision();
    QVERIFY(!editor.createScript("legacy_js_new", "input => ({ commands: [] })", "js"));
    QCOMPARE(editor.revision(), revBeforeJsCreate);
    QVERIFY(editor.diagnostic().contains("legacy_js_new"));
    QVERIFY(editor.diagnostic().contains("Luau"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 1);

    QVERIFY(editor.createScript("ai_move", "return function() return {} end", "luau"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 2);
    QCOMPARE(editor.scriptListModel()->sourceForScript("ai_move"),
             QString("return function() return {} end"));
    QCOMPARE(editor.scriptListModel()->languageForScript("ai_move"), QString("luau"));
    QCOMPARE(editor.document().at("scripts")[1].at("language"), Json("luau"));
    // Invalid Luau syntax rejected cleanly without mutating revision or model.
    const auto revBeforeBadLuau = editor.revision();
    QVERIFY(!editor.createScript("bad_luau", "i => ({})", "luau"));
    QCOMPARE(editor.revision(), revBeforeBadLuau);
    QVERIFY(editor.diagnostic().contains("Luau"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 2);
    QVERIFY(editor.createScript("hero_luau", "return {}", "luau"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 3);
    QCOMPARE(editor.scriptListModel()->languageForScript("hero_luau"), QString("luau"));
    QCOMPARE(editor.document().at("scripts")[2].at("language"), Json("luau"));
    QVERIFY(editor.deleteScript("hero_luau"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 2);
    QVERIFY(editor.editScript("ai_move",
                              "return function() return { commands = { { kind = 'score', amount = "
                              "1 } } } end"));
    QCOMPARE(editor.document().at("scripts")[1].at("language"), Json("luau"));
    QCOMPARE(editor.scriptListModel()->sourceForScript("ai_move"),
             QString("return function() return { commands = { { kind = 'score', amount = 1 } } } "
                     "end"));
    QVERIFY(editor.deleteScript("ai_move"));
    QCOMPARE(editor.scriptListModel()->rowCount(), 1);
    QCOMPARE(editor.scriptListModel()->rowForScript("ai_move"), -1);
    QVERIFY(editor.undo());
    QCOMPARE(editor.scriptListModel()->rowCount(), 2);
    QVERIFY(editor.scriptListModel()->rowForScript("ai_move") >= 0);
    QVERIFY(editor.redo());
    QCOMPARE(editor.scriptListModel()->rowCount(), 1);
    QVERIFY(editor.undo()); // restore ai_move for behavior tests below

    // 2. AssetBrowserModel tabs, kind filter, search filter, resolvedAssetPaths & thumbnail
    // provider
    auto *assetsModel = editor.assetBrowserModel();
    QCOMPARE(assetsModel->assetsCount(), 2);
    QCOMPARE(assetsModel->prefabsCount(), 1);
    QCOMPARE(assetsModel->scenesCount(), 2);
    QCOMPARE(assetsModel->rowCount(), 2);

    assetsModel->setKindFilter("image");
    QCOMPARE(assetsModel->rowCount(), 1);
    QCOMPARE(assetsModel->data(assetsModel->index(0, 0), AssetBrowserModel::ItemIdRole).toString(),
             QString("hero_tex"));
    {
      // NodeTool.Media AssetGrid reads rows through the asset role, get() and indexOf().
      QCOMPARE(assetsModel->indexOf("hero_tex"), 0);
      QCOMPARE(assetsModel->indexOf("missing"), -1);
      QCOMPARE(assetsModel->indexOf(""), -1);
      const QVariantMap asset =
          assetsModel->data(assetsModel->index(0, 0), AssetBrowserModel::AssetRole).toMap();
      QCOMPARE(asset.value("id").toString(), QString("hero_tex"));
      QCOMPARE(asset.value("kind").toString(), QString("image"));
      QCOMPARE(asset.value("content_type").toString(), QString("game/image"));
      QCOMPARE(asset.value("thumb_url").toString(),
               assetsModel->data(assetsModel->index(0, 0), AssetBrowserModel::ThumbnailUrlRole)
                   .toUrl()
                   .toString());
      QCOMPARE(assetsModel->get("hero_tex"), asset);
      QVERIFY(assetsModel->get("missing").isEmpty());
      QCOMPARE(assetsModel->roleNames().value(AssetBrowserModel::AssetRole), QByteArray("asset"));
    }
    const int revisionBefore = assetsModel->revision();
    assetsModel->setKindFilter("");
    QVERIFY(assetsModel->revision() > revisionBefore);

    assetsModel->setActiveTab("prefabs");
    QCOMPARE(assetsModel->rowCount(), 1);
    QCOMPARE(assetsModel->data(assetsModel->index(0, 0), AssetBrowserModel::ItemIdRole).toString(),
             QString("crate_prefab"));

    assetsModel->setActiveTab("assets");
    {
      // A tab switch with an equal row count: filterChanged fires after the rows
      // change, and the revision steps once for the whole diff.
      QCOMPARE(assetsModel->rowCount(), 2);
      QString firstIdAtFilterChanged;
      const auto connection = connect(assetsModel, &AssetBrowserModel::filterChanged, this, [&] {
        firstIdAtFilterChanged =
            assetsModel->data(assetsModel->index(0, 0), AssetBrowserModel::RowTabRole).toString();
      });
      const int revisionBeforeTab = assetsModel->revision();
      assetsModel->setActiveTab("scenes");
      disconnect(connection);
      QCOMPARE(firstIdAtFilterChanged, QString("scenes"));
      QCOMPARE(assetsModel->revision(), revisionBeforeTab + 1);
    }
    QCOMPARE(assetsModel->rowCount(), 2);
    assetsModel->setSearchText("Second");
    QCOMPARE(assetsModel->rowCount(), 1);
    assetsModel->setSearchText("");
    assetsModel->setActiveTab("assets");

    const auto resolved = assetsModel->resolvedAssetPaths();
    QVERIFY(resolved.contains("hero_tex"));
    QCOMPARE(QString::fromStdString(resolved.at("hero_tex")),
             QFileInfo(pngPath).absoluteFilePath());

    {
      auto provider = editor.createThumbnailProvider();
      QVERIFY(provider != nullptr);
      std::unique_ptr<QQuickImageResponse> response(
          provider->requestImageResponse("hero_tex", QSize(16, 16)));
      QVERIFY(response != nullptr);
      QSignalSpy finishedSpy(response.get(), &QQuickImageResponse::finished);
      QVERIFY(finishedSpy.count() > 0 || finishedSpy.wait(3000));
      QVERIFY(response->errorString().isEmpty());
      std::unique_ptr<QQuickTextureFactory> factory(response->textureFactory());
      QVERIFY(factory != nullptr);
      // Provider destruction before EditorController must be safe via shared AssetPathStore.
    }
    // Mutating document after provider destruction must not dangle.
    QVERIFY(editor.editDocumentSetting("title", QString("After Thumbnail Provider")));

    // 3. LogModel validation diagnostics, consecutive collapse, filtering & clearStored
    auto *console = editor.consoleLogModel();
    QCOMPARE(console->errorCount(), 0);
    console->setPinnedDiagnostics(
        {{QStringLiteral("Missing mesh asset"), ConsoleTarget::encodeId("scene", "cube"),
          QStringLiteral("Cube"), QStringLiteral("error")}});
    QCOMPARE(console->errorCount(), 1);
    console->appendEntry("warning", "script", "Low ammo", ConsoleTarget::encodeId("scene", "cube"), "Cube", 10);
    console->appendEntry("warning", "script", "Low ammo", ConsoleTarget::encodeId("scene", "cube"), "Cube", 11);
    console->appendEntry("log", "runtime", "Spawned", ConsoleTarget::encodeId("scene", "cube"), "Cube", 12);
    QCOMPARE(console->warningCount(), 2);
    QCOMPARE(console->logCount(), 1);
    QCOMPARE(console->rowCount(), 3); // 1 validation + 1 collapsed warning + 1 log
    QCOMPARE(console->data(console->index(1, 0), nodetool::logpanel::LogModel::RepeatCountRole).toInt(), 2);
    console->setShowLogs(false);
    QCOMPARE(console->rowCount(), 2);
    console->setSearchText("ammo");
    QCOMPARE(console->rowCount(), 1);
    console->setSearchText("");
    console->setShowLogs(true);
    console->clearStored();
    QCOMPARE(console->warningCount(), 0);
    QCOMPARE(console->logCount(), 0);
    QCOMPARE(console->errorCount(), 1); // validation entry remains
    console->clearPinnedDiagnostics();
    QCOMPARE(console->totalCount(), 0);
    const ConsoleTarget decoded = ConsoleTarget::decode(ConsoleTarget::encodeId("scene", "cube"));
    QCOMPARE(decoded.sceneId, QStringLiteral("scene"));
    QCOMPARE(decoded.entityId, QStringLiteral("cube"));
    QCOMPARE(ConsoleTarget::label("cube", ""), QStringLiteral("cube"));
    QVERIFY(ConsoleTarget::label("", "Cube").isEmpty());
    // The codec is injective: empty, scene-only and separator-bearing ids round-trip.
    QVERIFY(ConsoleTarget::encodeId("", "").isEmpty());
    QVERIFY(ConsoleTarget::decode({}).sceneId.isEmpty());
    const QString sep(QChar(0x1f));
    const QList<QPair<QString, QString>> ids{
        {"scene", ""}, {"", "cube"}, {"a" + sep, "b"}, {"a", sep + "b"}, {"1:x", "y"}, {"12", ":3"}};
    QSet<QString> encodedIds;
    for (const auto &[sceneId, entityId] : ids) {
      const QString encoded = ConsoleTarget::encodeId(sceneId, entityId);
      QVERIFY(!encoded.isEmpty());
      encodedIds.insert(encoded);
      const ConsoleTarget roundTrip = ConsoleTarget::decode(encoded);
      QCOMPARE(roundTrip.sceneId, sceneId);
      QCOMPARE(roundTrip.entityId, entityId);
    }
    QCOMPARE(encodedIds.size(), ids.size());
    QVERIFY(ConsoleTarget::decode("9:abc").entityId.isEmpty());
    QVERIFY(ConsoleTarget::decode("scene").sceneId.isEmpty());

    // A consecutive repeat that brings the entity name upgrades the label.
    console->appendEntry("log", "runtime", "Hit", ConsoleTarget::encodeId("scene", "cube"),
                         ConsoleTarget::label("cube", ""), 1, "");
    QCOMPARE(console->data(console->index(0, 0), nodetool::logpanel::LogModel::TargetLabelRole).toString(),
             QStringLiteral("cube"));
    console->appendEntry("log", "runtime", "Hit", ConsoleTarget::encodeId("scene", "cube"),
                         ConsoleTarget::label("cube", "Cube"), 2, "Cube");
    QCOMPARE(console->rowCount(), 1);
    QCOMPARE(console->data(console->index(0, 0), nodetool::logpanel::LogModel::TargetLabelRole).toString(),
             QStringLiteral("Cube"));
    QCOMPARE(console->data(console->index(0, 0), nodetool::logpanel::LogModel::TargetNameRole).toString(),
             QStringLiteral("Cube"));
    console->clearAll();

    // 4. ProfilerSampleModel rolling window, capture mode, missing GPU timestamp, exportJson
    auto *profiler = editor.profilerSampleModel();
    profiler->clear();
    profiler->setTickRate(60.0);
    TickTimings timings;
    timings.recorded = true;
    timings.scriptsMs = 1.2;
    timings.physicsMs = 2.3;
    timings.presentationMs = 0.5;
    timings.totalMs = 4.0;
    RenderReport report;
    report.renderCpuMs = 3.1;
    report.gpuTimestampsSupported = false;
    report.gpuFrameMs.reset();
    report.drawCalls = 12;
    report.triangles = 420;
    report.entitiesRendered = 2;

    profiler->startRecording();
    QVERIFY(profiler->recording());
    for (int i = 0; i < 10; ++i) {
      profiler->recordFromTelemetry(static_cast<std::uint64_t>(i + 1), 16.0, timings, report, 2);
    }
    QVERIFY(!profiler->hasGpuFrameMs());
    QCOMPARE(profiler->sampleCount(), 10);
    profiler->stopRecording();
    QVERIFY(!profiler->recording());
    QVERIFY(profiler->viewingCapture());
    QCOMPARE(profiler->sampleCount(), 10);
    const QString exported = profiler->exportJson();
    QVERIFY(exported.contains(QStringLiteral("\"format\":\"nodetool.game-profile\"")));
    QVERIFY(exported.contains(QStringLiteral("\"latestGpuFrameMs\":null")));
    profiler->showLive();
    QVERIFY(!profiler->viewingCapture());

    // 5. Game command registry defaults, matchShortcut (2D/3D, playing/paused), conflicts, overrides
    auto *commands = editor.commandRegistry();
    commands->resetAllShortcuts();
    QVERIFY(commands->rowCount() > 10);
    QCOMPARE(commands->matchShortcutIn("W", gameCommandContexts(false, false)), QString("tool.move"));
    QCOMPARE(commands->matchShortcutIn("W", gameCommandContexts(true, false)), QString("tool.move"));
    QCOMPARE(commands->matchShortcutIn("W", gameCommandContexts(false, true)), QString());
    QCOMPARE(commands->matchShortcutIn("Ctrl+S", gameCommandContexts(false, true)), QString("editor.save"));
    QCOMPARE(commands->matchShortcutIn("Num+1", gameCommandContexts(false, false)), QString("view.front"));
    QCOMPARE(commands->matchShortcutIn("Num+1", gameCommandContexts(true, false)), QString());
    QCOMPARE(commands->shortcutConflict("tool.rotate", "W"), QString("tool.move"));
    QVERIFY(commands->setShortcut("play.toggle", "F5"));
    QCOMPARE(commands->shortcutForCommand("play.toggle"), QString("F5"));
    commands->resetShortcut("play.toggle");
    QCOMPARE(commands->shortcutForCommand("play.toggle"), QString());

    // 6. Isolated runScriptDiagnostic(1) runs off-thread without mutating editor state
    const qulonglong revBeforeDiag = editor.revision();
    const bool playingBeforeDiag = editor.playing();
    const bool canUndoBeforeDiag = editor.canUndo();
    QSignalSpy diagSpy(&editor, &EditorController::scriptDiagnosticChanged);
    QVERIFY(editor.runScriptDiagnostic(1));
    QTRY_VERIFY_WITH_TIMEOUT(!editor.scriptDiagnosticRunning(), 10000);
    QVERIFY(diagSpy.count() >= 2);
    QVERIFY(editor.scriptDiagnosticError().isEmpty());
    QVERIFY(editor.scriptDiagnosticSummary().contains(QStringLiteral("60 ticks")));
    QCOMPARE(editor.revision(), revBeforeDiag);
    QCOMPARE(editor.playing(), playingBeforeDiag);
    QCOMPARE(editor.canUndo(), canUndoBeforeDiag);

    // 7. Document settings, scene settings, environment presets, collision matrix, behaviors & jump
    QCOMPARE(editor.documentId(), QString("game"));
    QVERIFY(editor.editDocumentSetting("title", QString("A4 Title")));
    QCOMPARE(editor.documentTitle(), QString("A4 Title"));
    QVERIFY(editor.editDocumentSetting("seed", 42));
    QCOMPARE(editor.documentSeed(), 42);
    QVERIFY(editor.editDocumentSetting("tickRate", 120.0));
    QCOMPARE(editor.documentTickRate(), 120.0);
    QCOMPARE(profiler->tickRate(), 120.0);
    QVERIFY(editor.editDocumentSetting("width", 1920));
    QVERIFY(editor.editDocumentSetting("height", 1080));
    QCOMPARE(editor.documentWidth(), 1920);
    QCOMPARE(editor.documentHeight(), 1080);

    QVERIFY(editor.editSceneSetting("name", QString("Main Arena")));
    QCOMPARE(editor.activeSceneName(), QString("Main Arena"));
    QVERIFY(editor.editSceneSetting("gravityX", 1.5));
    QVERIFY(editor.editSceneSetting("gravityY", -12.0));
    QVERIFY(editor.editSceneSetting("gravityZ", -0.5));
    QCOMPARE(editor.activeSceneGravityX(), 1.5);
    QCOMPARE(editor.activeSceneGravityY(), -12.0);
    QCOMPARE(editor.activeSceneGravityZ(), -0.5);

    QVERIFY(editor.applyEnvironmentPreset("sunset"));
    QCOMPARE(editor.activeSceneEnvironmentPreset(), QString("sunset"));
    QVERIFY(editor.activeSceneFogEnabled());
    QVERIFY(editor.editSceneSetting("backgroundColor", QString("#112233")));
    QCOMPARE(editor.activeSceneBackgroundColor(), QString("#112233"));
    QVERIFY(editor.editSceneSetting("fogNear", 5.0));
    QVERIFY(editor.editSceneSetting("fogFar", 80.0));
    QCOMPARE(editor.activeSceneFogNear(), 5.0);
    QVERIFY(std::abs(editor.activeSceneFogFar() - 80.0) < 1e-6);
    QVERIFY(editor.editSceneSetting("fogEnabled", false));
    QVERIFY(!editor.activeSceneFogEnabled());
    QVERIFY(editor.editSceneSetting("ambientColor", QString("#aabbcc")));
    QVERIFY(editor.editSceneSetting("ambientIntensity", 1.25));
    QCOMPARE(editor.activeSceneAmbientColor(), QString("#aabbcc"));
    QCOMPARE(editor.activeSceneAmbientIntensity(), 1.25);

    // Collision matrix updates symmetrically and updates colliders in document
    editor.select("cube");
    QVERIFY(editor.addComponent("collider"));
    QVERIFY(editor.collisionMaskBit(0, 1));
    QVERIFY(editor.setCollisionMaskBit(0, 1, false));
    QVERIFY(!editor.collisionMaskBit(0, 1));
    QVERIFY(!editor.collisionMaskBit(1, 0));
    const auto updatedMask =
        editor.document()["scenes"][0]["entities"][0]["collider"]["mask"].get<std::int64_t>();
    QCOMPARE(updatedMask & (1 << 1), 0LL);

    // Behavior script attach, reorder, detach
    QCOMPARE(editor.selectedEntityScripts(), QStringList{QStringLiteral("valid")});
    QVERIFY(editor.isScriptAttachedToSelected("valid"));
    QVERIFY(!editor.isScriptAttachedToSelected("ai_move"));
    QVERIFY(editor.addBehaviorScript("cube", "ai_move"));
    QCOMPARE(editor.selectedEntityScripts(),
             (QStringList{QStringLiteral("valid"), QStringLiteral("ai_move")}));
    QVERIFY(editor.isScriptAttachedToSelected("ai_move"));
    QVERIFY(editor.moveBehaviorScript("cube", 1, 0));
    QCOMPARE(editor.selectedEntityScripts(),
             (QStringList{QStringLiteral("ai_move"), QStringLiteral("valid")}));
    QVERIFY(editor.removeBehaviorScript("cube", "ai_move"));
    QCOMPARE(editor.selectedEntityScripts(), QStringList{QStringLiteral("valid")});

    // jumpToEntity switches scene and selects entity
    const QString firstScene = editor.activeSceneId();
    editor.jumpToEntity("scene2", "target_ent");
    QCOMPARE(editor.activeSceneId(), QString("scene2"));
    QCOMPARE(editor.selectedId(), QString("target_ent"));

    // jumpToConsoleTarget decodes the console target; a scene-only target does nothing.
    editor.jumpToConsoleTarget(ConsoleTarget::encodeId(firstScene, "cube"));
    QCOMPARE(editor.activeSceneId(), firstScene);
    QCOMPARE(editor.selectedId(), QString("cube"));
    editor.jumpToConsoleTarget(ConsoleTarget::encodeId("scene2", ""));
    QCOMPARE(editor.activeSceneId(), firstScene);
    QCOMPARE(editor.selectedId(), QString("cube"));
    editor.jumpToConsoleTarget(ConsoleTarget::encodeId("scene2", "target_ent"));
    QCOMPARE(editor.activeSceneId(), QString("scene2"));
    QCOMPARE(editor.selectedId(), QString("target_ent"));
  }
  void a5OverlaysParticlesAnimationGraphAndPerf() {
    auto doc = fixture();
    doc["assets"] = Json::array({{{"id", "hero_model"},
                                  {"kind", "model"},
                                  {"path", "hero.glb"},
                                  {"digest", std::string(64, 'b')},
                                  {"size", 64}}});
    doc["scenes"][0]["environment"] = {
        {"background", "#202838"},
        {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
    doc["scenes"][0]["entities"].push_back(
        {{"id", "hero"},
         {"name", "Hero"},
         {"visual", {{"kind", "model"}, {"assetId", "hero_model"}}}});

    EditorController editor;
    const int defaultMask = static_cast<int>(OverlayGrid | OverlaySelection | OverlayGizmo);
    QCOMPARE(editor.overlaysMask(), defaultMask);
    GameViewport viewport;
    editor.attachViewport(&viewport);
    QCOMPARE(viewport.editorOverlay().mask, static_cast<std::uint32_t>(defaultMask));
    editor.setOverlaysMask(0);
    QCOMPARE(viewport.editorOverlay().mask, static_cast<std::uint32_t>(OverlayNone));

    editor.openDocument(doc);
    editor.select("cube");

    // 1. Overlays sync, play-mode suppression, cameraChanged signal, and axis-constrained drag.
    const int customMask = static_cast<int>(OverlayGrid | OverlaySelection | OverlayGizmo);
    editor.setOverlaysMask(customMask);
    QCOMPARE(editor.overlaysMask(), customMask);
    QCOMPARE(viewport.editorOverlay().mask, static_cast<std::uint32_t>(customMask));
    QCOMPARE(viewport.editorOverlay().selectedEntityId, std::string("cube"));
    editor.setHoveredGizmoAxis(2);
    QCOMPARE(viewport.editorOverlay().hoveredAxis, 2);
    editor.setTransformTool("rotate");
    QCOMPARE(viewport.editorOverlay().transformTool, std::string("rotate"));
    editor.setTransformTool("translate");

    QVERIFY(editor.start());
    QCOMPARE(viewport.editorOverlay().mask, static_cast<std::uint32_t>(OverlayNone));
    editor.pause();
    QCOMPARE(viewport.editorOverlay().mask, static_cast<std::uint32_t>(customMask));
    editor.stop();
    QCOMPARE(viewport.editorOverlay().mask, static_cast<std::uint32_t>(customMask));

    QSignalSpy cameraSpy(&editor, &EditorController::cameraChanged);
    editor.navigateCamera(1.0, 0.0, 0.0);
    editor.setCameraPreset("top");
    editor.frameSelection();
    editor.setOrthographic(true);
    QVERIFY(cameraSpy.count() >= 4);

    // Axis-constrained drag: X (1), Y (2), Z (3).
    editor.setActiveDragAxis(1);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(2.0, 5.0, 7.0, 0.0);
    QVERIFY(editor.endDrag());
    auto pos = editor.document()["scenes"][0]["entities"][0]["transform"]["position"];
    QCOMPARE(pos[0].get<double>(), 2.0);
    QCOMPARE(pos[1].get<double>(), 0.0);
    QCOMPARE(pos[2].get<double>(), 0.0);

    editor.setActiveDragAxis(2);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(9.0, 3.5, 7.0, 0.0);
    QVERIFY(editor.endDrag());
    pos = editor.document()["scenes"][0]["entities"][0]["transform"]["position"];
    QCOMPARE(pos[0].get<double>(), 2.0);
    QCOMPARE(pos[1].get<double>(), 3.5);
    QCOMPARE(pos[2].get<double>(), 0.0);

    editor.setActiveDragAxis(3);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(9.0, 8.0, -4.0, 0.0);
    QVERIFY(editor.endDrag());
    pos = editor.document()["scenes"][0]["entities"][0]["transform"]["position"];
    QCOMPARE(pos[0].get<double>(), 2.0);
    QCOMPARE(pos[1].get<double>(), 3.5);
    QCOMPARE(pos[2].get<double>(), -4.0);
    editor.setActiveDragAxis(0);

    // 2. ParticleEmitterModel: add, edit, preset, round-trip, remove, undo/redo.
    auto *particles = editor.particleEmitterModel();
    QSignalSpy particleResetSpy(particles, &QAbstractItemModel::modelReset);
    QVERIFY(!particles->hasParticlesComponent());
    QCOMPARE(particles->rowCount(), 0);
    QVERIFY(editor.addParticleEmitter("fire"));
    QVERIFY(particles->hasParticlesComponent());
    QCOMPARE(particles->rowCount(), 1);
    const QModelIndex pIdx = particles->index(0, 0);
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::EmitterIdRole).toString(),
             QString("fire-1"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::ShapeKindRole).toString(),
             QString("cone"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::BlendRole).toString(),
             QString("additive"));

    QVERIFY(editor.editParticleEmitterField("fire-1", "rate", 72.5));
    QVERIFY(editor.editParticleEmitterField("fire-1", "shapeKind", QString("sphere")));
    QVERIFY(editor.editParticleEmitterField("fire-1", "space", QString("local")));
    QVERIFY(editor.editParticleEmitterField("fire-1", "lifetimeMin", 0.5));
    QVERIFY(editor.editParticleEmitterField("fire-1", "lifetimeMax", 1.25));
    QVERIFY(editor.editParticleEmitterField("fire-1", "gravityY", -4.0));
    QVERIFY(editor.editParticleEmitterField("fire-1", "blend", QString("alpha")));
    QVERIFY(editor.editParticleEmitterField("fire-1", "unlit", false));
    QVERIFY(editor.editParticleEmitterField("fire-1", "color", QString("#12ab34")));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::RateRole).toDouble(), 72.5);
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::ShapeKindRole).toString(),
             QString("sphere"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::SpaceRole).toString(), QString("local"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::LifetimeMinRole).toDouble(), 0.5);
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::LifetimeMaxRole).toDouble(), 1.25);
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::GravityYRole).toDouble(), -4.0);
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::BlendRole).toString(), QString("alpha"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::UnlitRole).toBool(), false);
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::ColorRole).toString(), QString("#12ab34"));

    QVERIFY(editor.applyParticlePreset("fire-1", "magic"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::ColorRole).toString(), QString("#c084fc"));
    QCOMPARE(particles->data(pIdx, ParticleEmitterModel::BlendRole).toString(),
             QString("additive"));
    QCOMPARE(particleResetSpy.count(), 0);

    {
      const Json roundTripJson = editor.document();
      EditorController reopened;
      reopened.openDocument(roundTripJson);
      reopened.select("cube");
      QVERIFY(reopened.particleEmitterModel()->hasParticlesComponent());
      QCOMPARE(reopened.particleEmitterModel()->rowCount(), 1);
      QCOMPARE(
          reopened.particleEmitterModel()
              ->data(reopened.particleEmitterModel()->index(0, 0), ParticleEmitterModel::ColorRole)
              .toString(),
          QString("#c084fc"));
    }

    QVERIFY(editor.removeParticleEmitter("fire-1"));
    QVERIFY(!particles->hasParticlesComponent());
    QCOMPARE(particles->rowCount(), 0);
    QVERIFY(editor.undo());
    QVERIFY(particles->hasParticlesComponent());
    QCOMPARE(particles->rowCount(), 1);
    QVERIFY(editor.redo());
    QVERIFY(!particles->hasParticlesComponent());
    QCOMPARE(particles->rowCount(), 0);

    // 3. AnimationGraphModel: ensure, add, update, initial, playbackRate, loop, round-trip, remove,
    // undo/redo.
    auto *anim = editor.animationGraphModel();
    QSignalSpy animResetSpy(anim, &QAbstractItemModel::modelReset);
    editor.select("hero");
    QVERIFY(!anim->hasAnimator3D());
    QCOMPARE(anim->rowCount(), 0);

    QVERIFY(editor.ensureAnimator3D("hero"));
    QVERIFY(anim->hasAnimator3D());
    QCOMPARE(anim->rowCount(), 1);
    QCOMPARE(anim->initialClip(), QString("idle"));
    QCOMPARE(anim->animatedEntityIds(), QStringList{QStringLiteral("hero")});

    QVERIFY(editor.addAnimationState("run", "clip:1"));
    QCOMPARE(anim->rowCount(), 2);
    QVERIFY(anim->rowForState("run") >= 0);

    QVERIFY(editor.updateAnimationState("run", "sprint", "clip:2"));
    QCOMPARE(anim->rowForState("run"), -1);
    const int sprintRow = anim->rowForState("sprint");
    QVERIFY(sprintRow >= 0);
    QCOMPARE(anim->data(anim->index(sprintRow, 0), AnimationGraphModel::ClipNameRole).toString(),
             QString("clip:2"));

    QVERIFY(editor.setAnimatorInitialClip("sprint"));
    QCOMPARE(anim->initialClip(), QString("sprint"));
    QCOMPARE(anim->data(anim->index(sprintRow, 0), AnimationGraphModel::IsInitialRole).toBool(),
             true);
    QVERIFY(editor.setAnimatorPlaybackRate(1.75));
    QCOMPARE(anim->playbackRate(), 1.75);
    QVERIFY(editor.setAnimatorLoop(false));
    QCOMPARE(anim->loop(), false);
    QCOMPARE(animResetSpy.count(), 0);

    {
      const Json roundTripJson = editor.document();
      EditorController reopened;
      reopened.openDocument(roundTripJson);
      reopened.select("hero");
      QVERIFY(reopened.animationGraphModel()->hasAnimator3D());
      QCOMPARE(reopened.animationGraphModel()->rowCount(), 2);
      QCOMPARE(reopened.animationGraphModel()->initialClip(), QString("sprint"));
      QCOMPARE(reopened.animationGraphModel()->playbackRate(), 1.75);
      QCOMPARE(reopened.animationGraphModel()->loop(), false);
    }

    QVERIFY(editor.removeAnimationState("idle"));
    QCOMPARE(anim->rowCount(), 1);
    QCOMPARE(anim->initialClip(), QString("sprint"));
    QVERIFY(editor.undo());
    QCOMPARE(anim->rowCount(), 2);
    QVERIFY(anim->rowForState("idle") >= 0);
    QVERIFY(editor.redo());
    QCOMPARE(anim->rowCount(), 1);

    // 4. 500-entity scroll/drag zero-reset check.
    auto largeDoc = fixture();
    largeDoc["scenes"][0]["entities"] = Json::array();
    for (int i = 0; i < 500; ++i) {
      largeDoc["scenes"][0]["entities"].push_back(
          {{"id", "entity_" + std::to_string(i)},
           {"name", "Entity " + std::to_string(i)},
           {"transform",
            {{"position", {static_cast<double>(i % 25), 0.0, static_cast<double>(i / 25)}}}},
           {"visual", {{"kind", "primitive"}, {"shape", "box"}}}});
    }
    EditorController perfEditor;
    perfEditor.openDocument(largeDoc);
    QCOMPARE(perfEditor.entityCount(), 500);
    QCOMPARE(perfEditor.entityTreeModel()->rowCount(), 501);

    QSignalSpy treeResetSpy(perfEditor.entityTreeModel(), &QAbstractItemModel::modelReset);
    QSignalSpy inspResetSpy(perfEditor.inspectorModel(), &QAbstractItemModel::modelReset);

    perfEditor.select("entity_250");
    QVERIFY(perfEditor.beginDrag("translate"));
    for (int step = 1; step <= 20; ++step) {
      perfEditor.previewDrag(static_cast<double>(step) * 0.25, 0.0, 0.0, 0.0);
    }
    QVERIFY(perfEditor.endDrag());
    QCOMPARE(treeResetSpy.count(), 0);
    QCOMPARE(inspResetSpy.count(), 0);
    QCOMPARE(perfEditor.document()["scenes"][0]["entities"][250]["transform"]["position"][0]
                 .get<double>(),
             5.0);
  }
  void qtKeyMapperAndApplyViewportInput() {
    const auto containsName = [](const std::vector<std::string> &names, const char *target) {
      return std::ranges::find(names, target) != names.end();
    };
    const auto returnNames = player::physicalNamesForQtKey(Qt::Key_Return);
    const auto enterNames = player::physicalNamesForQtKey(Qt::Key_Enter);
    QVERIFY(containsName(returnNames, "Return") && containsName(returnNames, "Enter"));
    QVERIFY(containsName(enterNames, "Return") && containsName(enterNames, "Enter"));

    const auto shiftNames = player::physicalNamesForQtKey(Qt::Key_Shift);
    QVERIFY(containsName(shiftNames, "Shift") && containsName(shiftNames, "ShiftLeft") &&
            containsName(shiftNames, "ShiftRight"));

    const auto escNames = player::physicalNamesForQtKey(Qt::Key_Escape);
    QVERIFY(containsName(escNames, "Escape") && containsName(escNames, "Esc"));

    const auto leftNames = player::physicalNamesForQtKey(Qt::Key_Left);
    const auto rightNames = player::physicalNamesForQtKey(Qt::Key_Right);
    const auto upNames = player::physicalNamesForQtKey(Qt::Key_Up);
    const auto downNames = player::physicalNamesForQtKey(Qt::Key_Down);
    QVERIFY(containsName(leftNames, "Left") && containsName(leftNames, "ArrowLeft"));
    QVERIFY(containsName(rightNames, "Right") && containsName(rightNames, "ArrowRight"));
    QVERIFY(containsName(upNames, "Up") && containsName(upNames, "ArrowUp"));
    QVERIFY(containsName(downNames, "Down") && containsName(downNames, "ArrowDown"));

    const auto eNames = player::physicalNamesForQtKey(Qt::Key_E);
    QVERIFY(containsName(eNames, "E") && containsName(eNames, "KeyE"));

    const auto makeAction = [](const char *id, std::vector<std::string> bindings) {
      schema::NativeGameInputAction action;
      action.id = id;
      action.bindings = std::move(bindings);
      return action;
    };
    const std::vector<schema::NativeGameInputAction> sunrushActions = {
        makeAction("start", {"Enter", "Return"}),
        makeAction("drift", {"ShiftLeft", "ShiftRight", "Shift"}),
        makeAction("item", {"Space", "KeyE", "E"}),
        makeAction("recover", {"KeyR", "R"}),
        makeAction("pause", {"KeyP", "P", "Escape", "Esc"}),
        makeAction("lookBack", {"KeyQ", "Q"}),
        makeAction("accelerate", {"KeyW", "W", "ArrowUp", "Up"}),
        makeAction("brake", {"KeyS", "S", "ArrowDown", "Down"}),
        makeAction("steerLeft", {"KeyA", "A", "ArrowLeft", "Left"}),
        makeAction("steerRight", {"KeyD", "D", "ArrowRight", "Right"}),
        makeAction("fire", {"MouseLeft"}),
    };
    const auto sendKey = [&](player::InputState &state, int key, bool pressed,
                             const std::vector<schema::NativeGameInputAction> &bindings,
                             bool hostPause = false) {
      TickInput input;
      input.extras.emplace("key", schema::OpaqueJson{std::to_string(key)});
      input.extras.emplace("pressed", schema::OpaqueJson{pressed ? "true" : "false"});
      player::applyViewportInput(state, input, bindings, hostPause);
    };

    player::InputState state;
    state.lookEnabled = true;

    // Short Enter tap (press + immediate release before consume) must survive via
    // pendingPhysicalPresses.
    sendKey(state, Qt::Key_Return, true, sunrushActions);
    sendKey(state, Qt::Key_Return, false, sunrushActions);
    const auto tapTick1 = player::consumeInputTyped(state);
    const auto tapTick2 = player::consumeInputTyped(state);
    QCOMPARE(tapTick1.actions.at("start"), true);
    QCOMPARE(tapTick2.actions.at("start"), false);

    // Sunrush Kart bindings: Shift, Space, E, R, Q, Escape, P (hostPause=false), WASD, Arrows.
    sendKey(state, Qt::Key_Shift, true, sunrushActions);
    sendKey(state, Qt::Key_Space, true, sunrushActions);
    sendKey(state, Qt::Key_R, true, sunrushActions);
    sendKey(state, Qt::Key_Q, true, sunrushActions);
    sendKey(state, Qt::Key_Escape, true, sunrushActions);
    sendKey(state, Qt::Key_W, true, sunrushActions);
    sendKey(state, Qt::Key_A, true, sunrushActions);
    const auto heldTick = player::consumeInputTyped(state);
    QCOMPARE(heldTick.actions.at("drift"), true);
    QCOMPARE(heldTick.actions.at("jump"), true);
    QCOMPARE(heldTick.actions.at("item"), true);
    QCOMPARE(heldTick.actions.at("recover"), true);
    QCOMPARE(heldTick.actions.at("lookBack"), true);
    QCOMPARE(heldTick.actions.at("pause"), true);
    QCOMPARE(heldTick.actions.at("forward"), true);
    QCOMPARE(heldTick.actions.at("accelerate"), true);
    QCOMPARE(heldTick.actions.at("left"), true);
    QCOMPARE(heldTick.actions.at("steerLeft"), true);

    // Clear and check P with hostPause=false vs hostPause=true.
    player::clearInput(state);
    sendKey(state, Qt::Key_P, true, sunrushActions, false);
    QVERIFY(!state.paused.load());
    QCOMPARE(player::consumeInputTyped(state).actions.at("pause"), true);
    sendKey(state, Qt::Key_P, false, sunrushActions, false);
    sendKey(state, Qt::Key_P, true, sunrushActions, true);
    QVERIFY(state.paused.load());
    player::togglePause(state);

    // MouseLeft binding, look delta, and HUD button action.
    TickInput mousePress;
    mousePress.extras.emplace("mouse", schema::OpaqueJson{"\"MouseLeft\""});
    mousePress.extras.emplace("pressed", schema::OpaqueJson{"true"});
    player::applyViewportInput(state, mousePress, sunrushActions, false);
    TickInput lookInput;
    lookInput.look = schema::NativeGame2dVector{.x = 4.5, .y = -2.25};
    player::applyViewportInput(state, lookInput, sunrushActions, false);
    TickInput hudInput;
    hudInput.actions["hudBoost"] = true;
    player::applyViewportInput(state, hudInput, sunrushActions, false);
    const auto combined = player::consumeInputTyped(state);
    QCOMPARE(combined.actions.at("fire"), true);
    QCOMPARE(combined.actions.at("hudBoost"), true);
    QVERIFY(combined.look.has_value());
    QCOMPARE(combined.look->x, 4.5);
    QCOMPARE(combined.look->y, -2.25);

    // Kindle bindings: ArrowLeft, ArrowRight, Space.
    const std::vector<schema::NativeGameInputAction> kindleActions = {
        makeAction("space", {"Space"}),
        makeAction("left", {"ArrowLeft", "Left"}),
        makeAction("right", {"ArrowRight", "Right"}),
    };
    player::InputState kindleState;
    sendKey(kindleState, Qt::Key_Left, true, kindleActions);
    sendKey(kindleState, Qt::Key_Space, true, kindleActions);
    sendKey(kindleState, Qt::Key_Space, false, kindleActions);
    const auto kindleTick = player::consumeInputTyped(kindleState);
    QCOMPARE(kindleTick.actions.at("left"), true);
    QCOMPARE(kindleTick.actions.at("space"), true);
    QCOMPARE(kindleTick.actions.at("jump"), true);
  }
  void playModeRoutesCustomInputActionsToLuau() {
    auto doc = fixture();
    doc["inputActions"] = Json::array({
        {{"id", "start"}, {"bindings", Json::array({"Enter", "Return"})}},
        {{"id", "drift"}, {"bindings", Json::array({"ShiftLeft", "ShiftRight", "Shift"})}},
    });
    doc["scripts"][0]["source"] =
        "return function(ctx)\n"
        "  local state = ctx.state or { sawStart = false, sawDrift = false }\n"
        "  local actions = (ctx.input and ctx.input.actions) or {}\n"
        "  local cmds = ctx.array()\n"
        "  if actions.start and not state.sawStart then\n"
        "    state.sawStart = true\n"
        "    table.insert(cmds, { kind = 'score', amount = 1 })\n"
        "  end\n"
        "  if actions.drift and not state.sawDrift then\n"
        "    state.sawDrift = true\n"
        "    table.insert(cmds, { kind = 'score', amount = 10 })\n"
        "  end\n"
        "  return { state = state, commands = cmds }\n"
        "end";

    EditorController editor;
    editor.openDocument(doc);
    GameViewport viewport;
    editor.attachViewport(&viewport);

    // In Edit mode, GameViewport must ignore key events so editor shortcuts work.
    {
      QKeyEvent editPress(QEvent::KeyPress, Qt::Key_Return, Qt::NoModifier);
      editPress.setAccepted(false);
      QCoreApplication::sendEvent(&viewport, &editPress);
      QVERIFY(!editPress.isAccepted());
    }

    QVERIFY(editor.start());
    QVERIFY(editor.playing() && !editor.paused());

    // Short Enter tap (press + immediate release) + Shift press routed through GameViewport.
    {
      QKeyEvent enterDown(QEvent::KeyPress, Qt::Key_Return, Qt::NoModifier);
      QKeyEvent enterUp(QEvent::KeyRelease, Qt::Key_Return, Qt::NoModifier);
      QKeyEvent shiftDown(QEvent::KeyPress, Qt::Key_Shift, Qt::ShiftModifier);
      QCoreApplication::sendEvent(&viewport, &enterDown);
      QCoreApplication::sendEvent(&viewport, &enterUp);
      QCoreApplication::sendEvent(&viewport, &shiftDown);
      QVERIFY(enterDown.isAccepted());
      QVERIFY(shiftDown.isAccepted());
    }

    QTRY_COMPARE_WITH_TIMEOUT(editor.currentScore(), 11.0, 2000);

    editor.clearPlayInputs();
    editor.pause();
    QVERIFY(editor.paused());
    {
      QKeyEvent pausedPress(QEvent::KeyPress, Qt::Key_Return, Qt::NoModifier);
      pausedPress.setAccepted(false);
      QCoreApplication::sendEvent(&viewport, &pausedPress);
      QVERIFY(!pausedPress.isAccepted());
    }
    editor.stop();
  }
  // F5: the external player gets no server token and no provider key.
  void externalPlayerEnvironmentDropsSecrets() {
    QProcessEnvironment parent;
    parent.insert("PATH", "/usr/bin");
    parent.insert("HOME", "/home/me");
    parent.insert("NODETOOL_TOKEN", "t");
    parent.insert("OPENAI_API_KEY", "k");
    parent.insert("FAL_KEY", "k");
    parent.insert("HF_TOKEN", "k");
    parent.insert("REPLICATE_API_TOKEN", "k");
    parent.insert("HIGGSFIELD_API_KEY_ID", "k");
    parent.insert("SECRETS_MASTER_KEY", "k");
    parent.insert("SOME_NEW_PROVIDER_API_KEY", "k");
    const auto child = EditorController::externalPlayerEnvironment(parent);
    QCOMPARE(child.keys().size(), 2);
    QCOMPARE(child.value("PATH"), QString("/usr/bin"));
    QCOMPARE(child.value("HOME"), QString("/home/me"));
  }
  void externalPlayerResolutionAndTempDocument() {
    EditorController editor;
    QCOMPARE(editor.commandRegistry()->matchShortcutIn("Ctrl+Shift+P", gameCommandContexts(false, false)),
             QString("play.external"));
    QCOMPARE(editor.commandRegistry()->matchShortcutIn("Ctrl+Shift+P", gameCommandContexts(true, true)),
             QString("play.external"));

    const QString playerExe = editor.resolveExternalPlayerExecutable();
    QVERIFY2(!playerExe.isEmpty(), "Expected sibling game-player executable next to test binary");
    QVERIFY(editor.externalPlayerAvailable());
    QVERIFY(QFileInfo(playerExe).isExecutable());

    QTemporaryDir dir;
    QVERIFY(dir.isValid());
    auto doc = fixture();
    doc["title"] = "External Launch Check";
    editor.openDocument(doc);
    const QString savedPath = dir.filePath("game.json");
    QVERIFY(saveAndWait(editor, savedPath));

    const QString tempDocPath = editor.prepareExternalPlayerDocument();
    QVERIFY(!tempDocPath.isEmpty());
    QFileInfo tempInfo(tempDocPath);
    QVERIFY(tempInfo.exists());
    QCOMPARE(tempInfo.absolutePath(), QFileInfo(savedPath).absolutePath());
    QVERIFY(tempInfo.fileName().startsWith(QStringLiteral(".nodetool-play-")));
    QVERIFY(tempInfo.fileName().endsWith(QStringLiteral(".json")));

    QFile file(tempDocPath);
    QVERIFY(file.open(QIODevice::ReadOnly));
    const Json parsed = Json::parse(file.readAll().toStdString());
    file.close();
    QCOMPARE(parsed.at("title"), Json("External Launch Check"));
    QVERIFY(QFile::remove(tempDocPath));
    QVERIFY(!QFile::exists(tempDocPath));

    // Unsaved document falls back cleanly to QDir::tempPath().
    EditorController unsavedEditor;
    unsavedEditor.openDocument(doc);
    const QString fallbackTempPath = unsavedEditor.prepareExternalPlayerDocument();
    QVERIFY(!fallbackTempPath.isEmpty());
    QFileInfo fallbackInfo(fallbackTempPath);
    QVERIFY(fallbackInfo.exists());
    QCOMPARE(fallbackInfo.absolutePath(), QFileInfo(QDir::tempPath()).absoluteFilePath());
    QVERIFY(QFile::remove(fallbackTempPath));
  }

  void previewCacheReusesPrefabsSkipsSnappedDragsAndMetadataPreservesPresentation() {
    // Regressions for R3-2 (reuse preview data on camera & drag gestures, skip identical
    // snapped drags), R3-1 (shared immutable doc snapshots), and R3-13 (metadata-only
    // setTitle preserves presentation snapshot/cache).
    auto doc = fixture();
    doc["scenes"][0]["entities"] = Json::array({
        {{"id", "parent"},
         {"name", "Parent"},
         {"transform", {{"position", {2.0, 0.0, 0.0}}}},
         {"visual", {{"kind", "primitive"}, {"shape", "box"}}}},
        {{"id", "child"},
         {"name", "Child"},
         {"parentId", "parent"},
         {"transform", {{"position", {1.0, 0.0, 0.0}}}},
         {"visual", {{"kind", "primitive"}, {"shape", "box"}}}},
    });
    for (int i = 0; i < 48; ++i) {
      doc["scenes"][0]["entities"].push_back(
          {{"id", "prop_" + std::to_string(i)},
           {"name", "Prop " + std::to_string(i)},
           {"transform", {{"position", {double(i), 0.0, -5.0}}}},
           {"visual", {{"kind", "primitive"}, {"shape", "box"}}}});
    }

    EditorController editor;
    GameViewport viewport;
    editor.openDocument(doc);
    editor.attachViewport(&viewport);

    const auto prefabRebuilds0 = editor.previewPrefabRebuildCount();
    const auto hierRebuilds0 = editor.previewHierarchyRebuildCount();
    const auto docBuilds0 = editor.publishedDocSnapshotBuilds();
    const void *docSnapId0 = viewport.currentDocumentSnapshotIdentity();
    QVERIFY(prefabRebuilds0 >= 1);
    QVERIFY(docSnapId0 != nullptr);

    // Camera gestures must incur ZERO prefab rebuilds, ZERO hierarchy rebuilds, and ZERO doc copies.
    for (int i = 0; i < 6; ++i) {
      editor.navigateCamera(0.5, 0.25, -0.5);
      editor.panViewport(10.0, -5.0, 640.0, 480.0);
      editor.zoomViewport(0.1);
    }
    QCOMPARE(editor.previewPrefabRebuildCount(), prefabRebuilds0);
    QCOMPARE(editor.previewHierarchyRebuildCount(), hierRebuilds0);
    QCOMPARE(editor.publishedDocSnapshotBuilds(), docBuilds0);
    QCOMPARE(viewport.currentDocumentSnapshotIdentity(), docSnapId0);

    // Dragging leaf entity 'child': identical snapped deltas skip publication completely.
    editor.select("child");
    QVERIFY(editor.beginDrag("translate"));
    const auto skipsBefore = editor.previewDragSkipCount();
    for (int i = 0; i < 5; ++i) {
      editor.previewDrag(0.04, 0.0, 0.0, 0.25); // snaps to 0.0 (unchanged)
    }
    QCOMPARE(editor.previewDragSkipCount(), skipsBefore + 5);

    // Non-zero drag updates leaf world transform in O(1) without prefab or hierarchy rebuilds.
    editor.previewDrag(1.0, 0.5, 0.0, 0.25);
    QCOMPARE(editor.previewPrefabRebuildCount(), prefabRebuilds0);
    QCOMPARE(editor.previewHierarchyRebuildCount(), hierRebuilds0);
    const auto dragFrame = editor.mailbox()->latestTyped();
    QVERIFY(dragFrame != nullptr);
    const auto &dragF3d = std::get<schema::NativeFrame3D>(*dragFrame);
    QCOMPARE(dragF3d.worldTransforms.at("child").position[0], 4.0); // parent(2) + local(1+1)
    QCOMPARE(dragF3d.worldTransforms.at("child").position[1], 0.5);
    editor.cancelDrag();

    // R3-13: metadata-only setTitle updates documentTitle() without rebuilding render snapshot.
    const auto revBeforeTitle = editor.revision();
    QVERIFY(editor.editDocumentSetting("title", QStringLiteral("Renamed Without Eviction")));
    QCOMPARE(editor.documentTitle(), QStringLiteral("Renamed Without Eviction"));
    QVERIFY(editor.revision() > revBeforeTitle);
    QCOMPARE(editor.publishedDocSnapshotBuilds(), docBuilds0);
    QCOMPARE(viewport.currentDocumentSnapshotIdentity(), docSnapId0);
    editor.attachViewport(nullptr);
  }

  void taggedPickDeliveryAndDetachedCancellation() {
    // Regression for R3-18: GameViewport::entityPickedTagged must be connected to
    // EditorController::handlePickResult, and detaching or evicting picks must complete them.
    EditorController editor;
    GameViewport viewport;
    auto doc = fixture();
    doc["scenes"][0]["entities"].push_back(
        {{"id", "target_box"},
         {"name", "Target Box"},
         {"transform", {{"position", {3.0, 0.0, 0.0}}}},
         {"visual", {{"kind", "primitive"}, {"shape", "box"}}}});
    editor.openDocument(doc);
    editor.attachViewport(&viewport);

    QSignalSpy completedSpy(&editor, &EditorController::pickCompleted);
    const quint64 reqId = editor.pickViewportAsync(100.0, 100.0, false);
    QVERIFY(reqId > 0);
    emit viewport.entityPickedTagged(reqId, QStringLiteral("target_box"));

    QCOMPARE(editor.selectedId(), QStringLiteral("target_box"));
    QCOMPARE(completedSpy.count(), 1);
    QCOMPARE(completedSpy.at(0).at(0).toULongLong(), reqId);
    QCOMPARE(completedSpy.at(0).at(1).toString(), QStringLiteral("target_box"));

    // Evicting overflow requests (> 32) must explicitly emit pickCompleted(evicted, "").
    completedSpy.clear();
    std::vector<quint64> queuedIds;
    for (int i = 0; i < 35; ++i) {
      queuedIds.push_back(editor.pickViewportAsync(10.0, 10.0, false));
    }
    QCOMPARE(completedSpy.count(), 3);
    QCOMPARE(completedSpy.at(0).at(0).toULongLong(), queuedIds[0]);
    QCOMPARE(completedSpy.at(0).at(1).toString(), QString());

    // Detaching viewport must cancel remaining pending picks so deferred callers never hang.
    completedSpy.clear();
    editor.attachViewport(nullptr);
    QCOMPARE(completedSpy.count(), 32);
  }

  void advancingPlaybackSingleWriterStepReuseAndSynchronizedFailure() {
    // Regressions for R3-3 (single writer while advancing), R3-4 (step reuses committed
    // frame), R3-8 (coherent telemetry snapshot), and R3-10 (synchronized playback failure).
    EditorController editor;
    auto doc = fixture();
    editor.openDocument(doc);
    QVERIFY(editor.start());

    // Let playback worker advance a few ticks, then test savePlayState and resumePlay.
    QVERIFY(QTest::qWaitFor([&] { return editor.currentTick() >= 2; }, 2000));
    const auto tickBeforeSave = editor.currentTick();
    QVERIFY(editor.savePlayState());
    QVERIFY(editor.currentTick() >= tickBeforeSave);
    editor.pause();
    QVERIFY(editor.paused());
    const auto pausedTick = editor.currentTick();
    QVERIFY(editor.step());
    QCOMPARE(editor.currentTick(), pausedTick + 1);
    QVERIFY(editor.resumePlay());
    QVERIFY(!editor.paused());
    QVERIFY(QTest::qWaitFor([&] { return editor.currentTick() > pausedTick + 1; }, 2000));
    editor.stop();

    // R3-10: script runtime failure during playback sets GUI-owned needsPlayRestart safely.
    editor.openDocument(fixture());
    QVERIFY(editor.editScript(
        "valid", "return { onUpdate = function() error('boom_runtime_failure') end }"));
    // Re-open committed document so editEffect_ is empty and only worker failure triggers restart.
    editor.openDocument(editor.document());
    QVERIFY(editor.editEffect().isEmpty());
    QVERIFY(editor.start());
    QVERIFY2(QTest::qWaitFor([&] { return editor.needsPlayRestart(); }, 2000),
             "Playback runtime error must propagate to GUI-owned needsPlayRestart()");
    QVERIFY2(editor.diagnostic().contains(QStringLiteral("boom_runtime_failure")),
             qPrintable(editor.diagnostic()));
    editor.stop();
    QVERIFY(!editor.needsPlayRestart());
  }
};
QTEST_MAIN(EditorTest)
#include "EditorTest.moc"
