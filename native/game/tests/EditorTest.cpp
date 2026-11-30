#include "editor/EditorController.h"
#include <atomic>
#include <QFile>
#include <QLocalSocket>
#include <QTemporaryDir>
#include <QtTest>
using namespace nodetool::game;
namespace {
Json fixture() {
  return {
      {"scripts", Json::array({{{"id", "valid"}, {"source", "input=>({})"}}})},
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
                  {{{"behaviors", Json::array({{{"id", "behavior"},
                                                {"scriptId", "valid"}}})},
                    {"id", "cube"},
                    {"name", "Cube"},
                    {"visual",
                     {{"kind", "primitive"}, {"shape", "box"}}}}})}}})}};
}
Json title(const char *value) {
  return Json::array({{{"kind", "setTitle"}, {"title", value}}});
}
} // namespace
class EditorTest final : public QObject {
  Q_OBJECT
private slots:
  void concurrentJsonSaveReports() {
    auto doc = fixture();
    doc["scripts"][0]["source"] =
        "i=>({commands:[{kind:'load',scope:'progress',slot:'missing'}]})";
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
    doc["scripts"][0]["source"] =
        "i=>({commands:[{kind:'load',scope:'progress',slot:'missing'}]})";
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
                 .at("jsonSaveStorage").at("diagnostics").empty());
  }
  void committedJsonSaveStorage() {
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    for (const auto *dimension : {"2d", "3d"}) {
      auto doc = fixture();
      doc["dimension"] = dimension;
      doc["schemaVersion"] = std::string(dimension) == "2d" ? 5 : 4;
      if (std::string(dimension) == "2d") { doc["scenes"][0]["entities"][0].erase("visual"); }
      const auto source = "i=>({commands:i.input.write?[{kind:'save',scope:'progress',slot:'slot',data:{version:1,value:7}},{kind:'save',scope:'settings',slot:'slot',data:{version:1,value:2}}]:i.input.load?[{kind:'load',scope:'progress',slot:'slot'},{kind:'load',scope:'settings',slot:'slot'}]:(i.input.loaded||[]).map(r=>({kind:'score',amount:r.data?r.data.value:0}))})";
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
      QVERIFY(denied.open(QIODevice::WriteOnly)); denied.close();
      JsonSaveHost inaccessible("denied", true, false, denied.fileName());
      Session failed(doc);
      inaccessible.step(failed, {{"write", true}});
      inaccessible.drain();
      QVERIFY(!inaccessible.report().at("diagnostics").empty());
      QCOMPARE(failed.frame().at("tick"), Json(1));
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
          "i=>({commands:i.input.write?"
          "[{kind:'save',scope:'progress',slot:'slot',data:{version:1,value:7}}]:"
          "i.input.load?[{kind:'load',scope:'progress',slot:'slot'}]:"
          "(i.input.loaded||[]).map(r=>({kind:'score',amount:r.data?r.data.value:0}))})";
      for (const bool durable : {false, true}) {
        Session session(doc);
        JsonSaveHost host(std::string("generation-") + dimension, durable,
                          false, directory.path());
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
          "i=>({commands:i.input.write?"
          "[{kind:'save',scope:'progress',slot:'slot',data:{version:1,value:7}}]:"
          "i.input.load?[{kind:'load',scope:'progress',slot:'slot'}]:"
          "(i.input.loaded||[]).map(r=>({kind:'score',amount:r.data?r.data.value:0}))})";
      Session recorded(doc), replayed(doc);
      JsonSaveHost writer;
      JsonSaveHost replay("recorded", true, true, denied.fileName());
      const auto inputs = Json::array(
          {Json{{"write", true}}, Json{{"load", true}}, Json::object()});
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
    doc["dimension"] = "2d"; doc["schemaVersion"] = 5; doc["gravity"] = {{"x", 0}, {"y", 0}};
    auto &actor = doc["scenes"][0]["entities"][0];
    actor.erase("visual"); actor["body2d"] = {{"type", "kinematic"}, {"gravityScale", 0}};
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
    QCOMPARE(std::get<schema::NativeFrame2D>(*editor.mailbox()->latestTyped())
                 .entities[0]
                 .transform.x,
             1.0);
    QVERIFY(editor.endDrag());
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["transform"]["y"]
                 .get<double>(),
             2.0);
    QVERIFY(editor.beginDrag("rotate"));
    editor.previewDrag(.5, 0, 0, 0);
    QVERIFY(editor.endDrag());
    QCOMPARE(
        editor.document()["scenes"][0]["entities"][0]["transform"]["rotation"]
            .get<double>(),
        .5);
    QVERIFY(editor.beginDrag("scale"));
    editor.previewDrag(.5, .75, 0, 0);
    QVERIFY(editor.endDrag());
    QCOMPARE(
        editor.document()["scenes"][0]["entities"][0]["transform"]["scaleY"]
            .get<double>(),
        1.75);
    editor.navigateCamera(2, 3, 0);
    QCOMPARE(std::get<schema::NativeFrame2D>(*editor.mailbox()->latestTyped())
                 .camera.x,
             2.0);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(5, 0, 0, 0);
    editor.dispatch({{"operation", "transaction"},
                     {"expectedRevision", 3},
                     {"operations", title("Agent2D")}});
    QVERIFY(!editor.endDrag());
    QCOMPARE(editor.revision(), 4ULL);
    QCOMPARE(editor.document()["scenes"][0]["entities"][0]["transform"]["x"]
                 .get<double>(),
             1.0);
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
    QCOMPARE(editor.document().at("title").get<std::string>(),
             std::string("Editor fixture"));
    QVERIFY(editor.redo());
    QCOMPARE(editor.revision(), 3ULL);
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
        editor
            .document()["scenes"][0]["entities"][0]["transform"]["position"][0]
            .get<double>(),
        1.0);
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(3, 0, 0, .25);
    editor.dispatch({{"operation", "transaction"},
                     {"expectedRevision", 1},
                     {"operations", title("Agent edit")}});
    QVERIFY(!editor.endDrag());
    QCOMPARE(editor.revision(), 2ULL);
    QCOMPARE(editor.document().at("title").get<std::string>(),
             std::string("Agent edit"));
    QVERIFY(editor.diagnostic().contains("revision", Qt::CaseInsensitive));
  }
  void saveRecoveryAndPlaySeparation() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(editor.save(path));
    editor.select("cube");
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(2, 0, 0, 0);
    QVERIFY(editor.endDrag());
    QVERIFY(editor.dirty());
    EditorController recovered;
    QVERIFY(recovered.open(path));
    QVERIFY(recovered.dirty());
    QCOMPARE(recovered.revision(), 1ULL);
    QVERIFY(recovered.start());
    const auto before = recovered.document();
    QVERIFY(recovered.step());
    recovered.stop();
    QVERIFY(recovered.document() == before);
    QVERIFY(recovered.save());
    EditorController reopened;
    QVERIFY(reopened.open(path));
    QCOMPARE(reopened.revision(), 1ULL);
    QVERIFY(!reopened.dirty());
  }
  void scriptsFailWithoutLosingDraft() {
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(!editor.editScript("broken", "({ not valid"));
    QCOMPARE(editor.revision(), 0ULL);
    QVERIFY(!editor.diagnostic().isEmpty());
    QVERIFY(editor.editScript(
        "valid", "({onUpdate(input){return {state:input.state};}})"));
    QCOMPARE(editor.revision(), 1ULL);
    QVERIFY(editor.start());
    QVERIFY(editor.editScript(
        "valid", "({onUpdate(input){throw Error('visible failure');}})"));
    QVERIFY(!editor.step());
    QVERIFY(editor.diagnostic().contains("visible failure"));
    QVERIFY(editor.dirty());
  }
  void externalSaveConflictAndMissingAsset() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(editor.save(path));
    QVERIFY(editor.transact(QString::fromStdString(title("Local").dump()), 0));
    auto foreign = editor.document();
    foreign["title"] = "External";
    QFile file(path);
    QVERIFY(file.open(QIODevice::WriteOnly));
    file.write(QByteArray::fromStdString(foreign.dump()));
    file.close();
    QVERIFY(!editor.save());
    QVERIFY(editor.diagnostic().contains("externally"));
    auto doc = fixture();
    doc["assets"] = Json::array({{{"id", "model"},
                                  {"kind", "model"},
                                  {"path", "missing.gltf"},
                                  {"digest", std::string(64, '0')},
                                  {"size", 1}}});
    editor.openDocument(doc, path);
    QTRY_VERIFY_WITH_TIMEOUT(!editor.diagnostic().isEmpty(), 2000);
  }
  void agentEditProtectsLocalHistory() {
    EditorController editor;
    editor.openDocument(fixture());
    QVERIFY(editor.transact(QString::fromStdString(title("Local").dump()), 0));
    editor.dispatch({{"operation", "transaction"},
                     {"expectedRevision", 1},
                     {"operations", title("Agent")}});
    QVERIFY(!editor.undo());
    QCOMPARE(editor.revision(), 2ULL);
    QVERIFY_EXCEPTION_THROWN(
        editor.dispatch({{"operation", "inspect"}, {"documentId", "another"}}),
        Error);
  }
  void liveSocketSharesRevision() {
    EditorController editor;
    editor.openDocument(fixture());
    const auto name = "nodetool-editor-test-" +
                      QString::number(QCoreApplication::applicationPid());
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
    QVERIFY(
        !editor.transact(QString::fromStdString(title("Stale UI").dump()), 0));
    QCOMPARE(editor.document().at("title").get<std::string>(),
             std::string("Socket edit"));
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
      if (map.value("path").toString() == "body.type") { bodyTypeField = map; }
      if (map.value("path").toString() == "transform.position") { transformPosField = map; }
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
    QCOMPARE(editor.document().at("scenes")[0].at("entities")[0].at("gameplay").at("collectible").get<bool>(), false);
  }
  void typedPreviewPlayAndApplySimulation() {
    auto doc3dJson = fixture();
    doc3dJson["scripts"][0]["source"] =
        "({onUpdate(i){return {commands:[{kind:'setPosition',entityId:'parent',position:[5,0,0]}]};}})";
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
    QVERIFY(std::holds_alternative<schema::NativeGame3dDocument>(
        editor.typedDocument()));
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
    const auto *fixedCam =
        std::get_if<schema::NativeGameFixedCamera>(&camF3d->camera);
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
    const auto &committed3d =
        std::get<schema::NativeGame3dDocument>(editor.typedDocument());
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
    const auto &applied3d =
        std::get<schema::NativeGame3dDocument>(editor.typedDocument());
    QCOMPARE(applied3d.scenes[0].entities[0].transform.position[0], 5.0);
    editor.stop();

    auto doc2dJson = fixture();
    doc2dJson["dimension"] = "2d";
    doc2dJson["schemaVersion"] = 5;
    doc2dJson["scenes"][0]["entities"][0].erase("visual");
    editor.openDocumentTyped(validateDocumentTyped(doc2dJson));
    QVERIFY(std::holds_alternative<schema::NativeGame2dDocument>(
        editor.typedDocument()));
    const auto edit2d = editor.mailbox()->latestTyped();
    QVERIFY(edit2d != nullptr);
    const auto *editF2d = std::get_if<schema::NativeFrame2D>(edit2d.get());
    QVERIFY(editF2d != nullptr);
    QVERIFY(editF2d->omittedFields_.test(14));
    QVERIFY(editor.start());
    QVERIFY(editor.step());
    const auto play2d = editor.mailbox()->latestTyped();
    QVERIFY(play2d != nullptr);
    const auto *playF2d = std::get_if<schema::NativeFrame2D>(play2d.get());
    QVERIFY(playF2d != nullptr);
    QVERIFY(!playF2d->omittedFields_.test(14));
    editor.stop();
  }
};
QTEST_MAIN(EditorTest)
#include "EditorTest.moc"
