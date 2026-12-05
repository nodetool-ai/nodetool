#include "document/Document.h"
#include "NativeGameJsonCodec.h"
#include "editor/EditorController.h"
#include "editor/host/FileGameStore.h"
#include "editor/host/UiReceiver.h"
#include <QFile>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>
#include <optional>

using namespace nodetool::game;

namespace {

Json fixtureJson(const char *title = "Store fixture", int revision = 0, const char *id = "game") {
  return {{"scripts", Json::array({{{"id", "valid"},
                                    {"language", "luau"},
                                    {"source", "return function() return {} end"}}})},
          {"id", id},
          {"engine", "native-cpp-1"},
          {"schemaVersion", 4},
          {"dimension", "3d"},
          {"title", title},
          {"revision", revision},
          {"initialSceneId", "scene"},
          {"scenes",
           Json::array({{{"id", "scene"},
                         {"entities", Json::array({{{"id", "cube"},
                                                    {"name", "Cube"},
                                                    {"visual",
                                                     {{"kind", "primitive"}, {"shape", "box"}}}}})}}})}};
}

schema::NativeGameDocument fixture(const char *title = "Store fixture", int revision = 0,
                                   const char *id = "game") {
  return validateDocumentTyped(fixtureJson(title, revision, id));
}

std::string titleOf(const schema::NativeGameDocument &doc) {
  return schema::toJson(doc).at("title").get<std::string>();
}

std::string titleOnDisk(const QString &path) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly)) {
    return {};
  }
  return Json::parse(file.readAll().toStdString()).at("title").get<std::string>();
}

void writeJson(const QString &path, const Json &value) {
  QFile file(path);
  QVERIFY(file.open(QIODevice::WriteOnly));
  file.write(QByteArray::fromStdString(value.dump()));
}

// Collects one completion. The completion must arrive later, never inside the call.
template <class T> struct Outcome {
  std::optional<nodetool::Result<T>> result;
  GameStore::Done<T> sink() {
    return [this](nodetool::Result<T> value) { result.emplace(std::move(value)); };
  }
  bool wait() {
    return QTest::qWaitFor([this] { return result.has_value(); }, 10000);
  }
};

QString setTitle(const char *value) {
  return QString::fromStdString(
      Json::array({{{"kind", "setTitle"}, {"title", value}}}).dump());
}

bool saveAndWait(EditorController &editor, const QString &path = {}) {
  auto ok = std::make_shared<std::optional<bool>>();
  editor.save(path, [ok](bool value) { *ok = value; });
  return QTest::qWaitFor([ok] { return ok->has_value(); }, 10000) && ok->value();
}

} // namespace

// Thread affinity: Qt test thread only.
class GameStoreTest final : public QObject {
  Q_OBJECT

private slots:
  void saveWritesTheDocumentAndRemovesTheDraft() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    FileGameStore store;
    store.setLocation(path);
    QSignalSpy changed(&store, &GameStore::changed);

    Outcome<void> drafted;
    store.writeDraft(fixture("Draft"), drafted.sink());
    QVERIFY(!drafted.result.has_value());
    QVERIFY(drafted.wait());
    QVERIFY(bool(*drafted.result));
    QCOMPARE(titleOnDisk(FileGameStore::draftPathFor(path)), std::string("Draft"));

    Outcome<GameStoreSaved> saved;
    store.save(fixture("Saved"), std::nullopt, saved.sink());
    QVERIFY(!saved.result.has_value());
    QVERIFY(saved.wait());
    QVERIFY(bool(*saved.result));
    QCOMPARE(saved.result->value().location, path);
    QCOMPARE(titleOnDisk(path), std::string("Saved"));
    QVERIFY(!QFile::exists(FileGameStore::draftPathFor(path)));
    QCOMPARE(changed.count(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), false);
  }

  void saveWithoutLocationFails() {
    FileGameStore store;
    Outcome<GameStoreSaved> saved;
    store.save(fixture(), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!*saved.result);
    QVERIFY(QString::fromStdString(saved.result->error().message).contains("save path"));
  }

  void externalChangeIsAConflict() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    FileGameStore store;
    Outcome<GameStoreSaved> first;
    store.saveAs(path, fixture("Base"), first.sink());
    QVERIFY(first.wait());
    QVERIFY(bool(*first.result));
    QCOMPARE(store.location(), path);

    writeJson(path, fixtureJson("External"));
    QSignalSpy changed(&store, &GameStore::changed);
    Outcome<GameStoreSaved> conflicted;
    store.save(fixture("Local"), fixture("Base"), conflicted.sink());
    QVERIFY(conflicted.wait());
    QVERIFY(!*conflicted.result);
    QCOMPARE(conflicted.result->error().code, nodetool::Errc::Conflict);
    QVERIFY(QString::fromStdString(conflicted.result->error().message).contains("externally"));
    QCOMPARE(titleOnDisk(path), std::string("External"));
    QCOMPARE(changed.count(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), true);

    // An unknown base is a conflict too when a document exists.
    Outcome<GameStoreSaved> unknownBase;
    store.save(fixture("Local"), std::nullopt, unknownBase.sink());
    QVERIFY(unknownBase.wait());
    QCOMPARE(unknownBase.result->error().code, nodetool::Errc::Conflict);

    // With the current base the save goes through.
    Outcome<GameStoreSaved> resolved;
    store.save(fixture("Local"), fixture("External"), resolved.sink());
    QVERIFY(resolved.wait());
    QVERIFY(bool(*resolved.result));
    QCOMPARE(titleOnDisk(path), std::string("Local"));
  }

  void draftRecovery() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    {
      FileGameStore writer;
      Outcome<GameStoreSaved> saved;
      writer.saveAs(path, fixture("Durable", 2), saved.sink());
      QVERIFY(saved.wait());
      Outcome<void> drafted;
      writer.writeDraft(fixture("Unsaved", 3), drafted.sink());
      QVERIFY(drafted.wait());
      QVERIFY(bool(*drafted.result));
    }

    FileGameStore store;
    Outcome<GameStoreLoad> recovered;
    store.load(path, true, recovered.sink());
    QVERIFY(recovered.wait());
    QVERIFY(bool(*recovered.result));
    QVERIFY(recovered.result->value().recovered);
    QCOMPARE(titleOf(recovered.result->value().document), std::string("Unsaved"));
    QCOMPARE(titleOf(recovered.result->value().base), std::string("Durable"));
    QCOMPARE(store.location(), path);

    Outcome<GameStoreLoad> plain;
    store.load(path, false, plain.sink());
    QVERIFY(plain.wait());
    QVERIFY(!plain.result->value().recovered);
    QCOMPARE(titleOf(plain.result->value().document), std::string("Durable"));

    // A draft of another document, or an older revision, is not recovered.
    writeJson(FileGameStore::draftPathFor(path), fixtureJson("Foreign", 5, "other"));
    Outcome<GameStoreLoad> foreign;
    store.load(path, true, foreign.sink());
    QVERIFY(foreign.wait());
    QVERIFY(!foreign.result->value().recovered);
    writeJson(FileGameStore::draftPathFor(path), fixtureJson("Older", 1));
    Outcome<GameStoreLoad> older;
    store.load(path, true, older.sink());
    QVERIFY(older.wait());
    QVERIFY(!older.result->value().recovered);

    // A failed load keeps the location.
    Outcome<GameStoreLoad> missing;
    store.load(dir.filePath("missing.json"), true, missing.sink());
    QVERIFY(missing.wait());
    QVERIFY(!*missing.result);
    QCOMPARE(store.location(), path);
  }

  void discardRemovesTheDraft() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    FileGameStore store;
    Outcome<GameStoreSaved> saved;
    store.saveAs(path, fixture("Durable"), saved.sink());
    QVERIFY(saved.wait());
    Outcome<void> drafted;
    store.writeDraft(fixture("Unsaved", 1), drafted.sink());
    QVERIFY(drafted.wait());
    QVERIFY(QFile::exists(FileGameStore::draftPathFor(path)));

    Outcome<void> discarded;
    store.discardDraft(discarded.sink());
    QVERIFY(discarded.wait());
    QVERIFY(bool(*discarded.result));
    QVERIFY(!QFile::exists(FileGameStore::draftPathFor(path)));
    Outcome<GameStoreLoad> loaded;
    store.load(path, true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(!loaded.result->value().recovered);
  }

  void draftsCoalesceAndASaveLeavesNoStaleDraft() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    FileGameStore store;
    store.setLocation(path);
    std::vector<Outcome<void>> drafts(4);
    for (int i = 0; i < 4; ++i) {
      store.writeDraft(fixture("Burst", i), drafts[static_cast<std::size_t>(i)].sink());
    }
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Saved", 3), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(bool(*saved.result));
    for (auto &draft : drafts) {
      QVERIFY(draft.wait());
    }
    // Every completion arrived. Waiting drafts were replaced by the save.
    QVERIFY(bool(*drafts.front().result));
    QCOMPARE(drafts.back().result->error().code, nodetool::Errc::Cancelled);
    QVERIFY(!QFile::exists(FileGameStore::draftPathFor(path)));
    QCOMPARE(titleOnDisk(path), std::string("Saved"));
  }

  void controllerShowsSavingAndQueuesASecondSave() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixtureJson("First"));
    QSignalSpy finished(&editor, &EditorController::saveFinished);
    QVERIFY(editor.save(path));
    QVERIFY(editor.saving());
    QCOMPARE(editor.saveState(), QStringLiteral("Saving"));
    QVERIFY(editor.transact(setTitle("Second"), editor.revision()));
    // The second save waits for the first, then compares against its base.
    QVERIFY(editor.save());
    QTRY_COMPARE_WITH_TIMEOUT(finished.count(), 2, 10000);
    QVERIFY(finished.at(0).at(0).toBool());
    QVERIFY(finished.at(1).at(0).toBool());
    QCOMPARE(titleOnDisk(path), std::string("Second"));
    QVERIFY(!editor.saving());
    QVERIFY(!editor.dirty());
    QCOMPARE(editor.saveState(), QStringLiteral("Saved"));
    QCOMPARE(editor.path(), path);

    // An edit made while a save runs stays unsaved.
    QVERIFY(editor.save());
    QVERIFY(editor.transact(setTitle("Third"), editor.revision()));
    QTRY_COMPARE_WITH_TIMEOUT(finished.count(), 3, 10000);
    QVERIFY(finished.at(2).at(0).toBool());
    QCOMPARE(titleOnDisk(path), std::string("Second"));
    QVERIFY(editor.dirty());
    QCOMPARE(editor.saveState(), QStringLiteral("Unsaved draft"));
  }

  void controllerReportsAnExternalChange() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixtureJson("Base"));
    QVERIFY(saveAndWait(editor, path));
    QVERIFY(editor.transact(setTitle("Local"), editor.revision()));
    writeJson(path, fixtureJson("External"));
    QVERIFY(!saveAndWait(editor));
    QVERIFY(editor.diagnostic().contains("externally"));
    QVERIFY(editor.dirty());
    QCOMPARE(titleOnDisk(path), std::string("External"));
  }

  void controllerDraftRecoveryAndDiscard() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    {
      EditorController editor;
      editor.openDocument(fixtureJson("Durable"));
      QVERIFY(saveAndWait(editor, path));
      QVERIFY(editor.transact(setTitle("Unsaved"), editor.revision()));
      QTRY_VERIFY_WITH_TIMEOUT(QFile::exists(FileGameStore::draftPathFor(path)), 10000);
    }
    EditorController editor;
    QSignalSpy opened(&editor, &EditorController::openFinished);
    QVERIFY(editor.open(path));
    QVERIFY(!editor.hasDocument());
    QTRY_COMPARE_WITH_TIMEOUT(opened.count(), 1, 10000);
    QVERIFY(opened.at(0).at(0).toBool());
    QVERIFY(editor.dirty());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Unsaved"));

    QVERIFY(editor.discardDraft());
    QTRY_COMPARE_WITH_TIMEOUT(opened.count(), 2, 10000);
    QVERIFY(opened.at(1).at(0).toBool());
    QVERIFY(!editor.dirty());
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Durable"));
    QVERIFY(!QFile::exists(FileGameStore::draftPathFor(path)));
  }

  void documentSwitchDuringASave() {
    QTemporaryDir dir;
    const auto pathA = dir.filePath("a.json");
    const auto pathB = dir.filePath("b.json");
    EditorController editor;
    editor.openDocument(fixtureJson("A"));
    QSignalSpy finished(&editor, &EditorController::saveFinished);

    // A switch to a document held in memory, while the save is on the lane.
    QVERIFY(editor.save(pathA));
    editor.openDocument(fixtureJson("B", 0, "other"), pathB);
    QVERIFY(editor.transact(setTitle("B edited"), editor.revision()));
    QTRY_COMPARE_WITH_TIMEOUT(finished.count(), 1, 10000);
    QVERIFY(finished.at(0).at(0).toBool());
    QCOMPARE(titleOnDisk(pathA), std::string("A"));
    QCOMPARE(editor.path(), pathB);
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("B edited"));
    // The save of A did not mark B as saved.
    QVERIFY(editor.dirty());
    QVERIFY(!editor.saving());
    QVERIFY(!QFile::exists(pathB));

    // A switch through open, which the lane runs after the save.
    QSignalSpy opened(&editor, &EditorController::openFinished);
    QVERIFY(editor.save());
    QVERIFY(editor.open(pathA, false));
    QTRY_COMPARE_WITH_TIMEOUT(opened.count(), 1, 10000);
    QCOMPARE(finished.count(), 2);
    QVERIFY(finished.at(1).at(0).toBool());
    QVERIFY(opened.at(0).at(0).toBool());
    QCOMPARE(titleOnDisk(pathB), std::string("B edited"));
    QCOMPARE(editor.path(), pathA);
    QCOMPARE(editor.document().at("title").get<std::string>(), std::string("A"));
    QVERIFY(!editor.dirty());

    // Draft writes follow the shown document.
    QVERIFY(editor.transact(setTitle("A edited"), editor.revision()));
    QTRY_VERIFY_WITH_TIMEOUT(QFile::exists(FileGameStore::draftPathFor(pathA)), 10000);
    QVERIFY(!QFile::exists(FileGameStore::draftPathFor(pathB)));
  }

  void destructionDropsCompletions() {
    QTemporaryDir dir;
    bool called = false;
    {
      FileGameStore store;
      store.saveAs(dir.filePath("game.json"), fixture(),
                   [&called](nodetool::Result<GameStoreSaved>) { called = true; });
      // Destruction drains the lane, so this completion is already queued
      // on the UI thread when the store dies.
    }
    QVERIFY(QFile::exists(dir.filePath("game.json")));
    QCoreApplication::processEvents();
    QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
    QCoreApplication::processEvents();
    QVERIFY(!called);
  }

  void destructionFinishesQueuedWrites() {
    QTemporaryDir dir;
    {
      FileGameStore store;
      store.saveAs(dir.filePath("a.json"), fixture("A"), [](auto) {});
      store.saveAs(dir.filePath("b.json"), fixture("B"), [](auto) {});
      store.setLocation(dir.filePath("b.json"));
      store.writeDraft(fixture("B draft"), [](auto) {});
      store.writeDraft(fixture("B draft 2"), [](auto) {});
    }
    QCOMPARE(titleOnDisk(dir.filePath("a.json")), std::string("A"));
    QCOMPARE(titleOnDisk(dir.filePath("b.json")), std::string("B"));
    QCOMPARE(titleOnDisk(FileGameStore::draftPathFor(dir.filePath("b.json"))),
             std::string("B draft 2"));
  }

  void setLocationKeepsTheOldLocationsNewestDraft() {
    QTemporaryDir dir;
    const auto pathA = dir.filePath("a.json");
    const auto pathB = dir.filePath("b.json");
    FileGameStore store;
    store.setLocation(pathA);
    Outcome<void> a1;
    Outcome<void> a2;
    Outcome<void> b1;
    store.writeDraft(fixture("A1"), a1.sink());
    store.writeDraft(fixture("A2"), a2.sink());
    store.setLocation(pathB);
    store.writeDraft(fixture("B1"), b1.sink());
    QVERIFY(a1.wait());
    QVERIFY(a2.wait());
    QVERIFY(b1.wait());
    QVERIFY(bool(*a2.result));
    QVERIFY(bool(*b1.result));
    QCOMPARE(titleOnDisk(FileGameStore::draftPathFor(pathA)), std::string("A2"));
    QCOMPARE(titleOnDisk(FileGameStore::draftPathFor(pathB)), std::string("B1"));
  }

  void receiverSurvivesDestructionFromAPostedFunction() {
    auto receiver = std::make_unique<UiReceiver>();
    int later = 0;
    receiver->post([&receiver] { receiver.reset(); });
    receiver->post([&later] { ++later; });
    QCoreApplication::processEvents();
    QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
    QCoreApplication::processEvents();
    QVERIFY(!receiver);
    // Functions queued behind the destruction are dropped.
    QCOMPARE(later, 0);
  }

  void saveThenCloseWaitsForItsOwnSave() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixtureJson("First"));
    QSignalSpy finished(&editor, &EditorController::saveFinished);
    QSignalSpy closeReady(&editor, &EditorController::closeReady);
    QVERIFY(editor.save(path));
    QVERIFY(editor.transact(setTitle("Second"), editor.revision()));
    // The dialog's save queues behind the running one.
    std::vector<qsizetype> closeReadyAtFinish;
    connect(&editor, &EditorController::saveFinished, &editor,
            [&] { closeReadyAtFinish.push_back(closeReady.count()); });
    QVERIFY(editor.saveThenClose());
    QTRY_COMPARE_WITH_TIMEOUT(closeReady.count(), 1, 10000);
    // The running save finished first, and the close did not follow it.
    QCOMPARE(closeReadyAtFinish, (std::vector<qsizetype>{0, 0}));
    QVERIFY(closeReady.at(0).at(0).toBool());
    QCOMPARE(finished.count(), 2);
    QCOMPARE(titleOnDisk(path), std::string("Second"));
  }

  void discardThenCloseReportsFailure() {
    {
      // A document without a location has no draft: the window may close.
      EditorController editor;
      editor.openDocument(fixtureJson("Memory"));
      QSignalSpy closeReady(&editor, &EditorController::closeReady);
      QVERIFY(editor.discardThenClose());
      QTRY_COMPARE_WITH_TIMEOUT(closeReady.count(), 1, 10000);
      QVERIFY(closeReady.at(0).at(0).toBool());
    }
    // The saved file is gone, so showing it again fails: the window stays.
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixtureJson("Saved"));
    QVERIFY(saveAndWait(editor, path));
    QVERIFY(QFile::remove(path));
    QSignalSpy closeReady(&editor, &EditorController::closeReady);
    QVERIFY(editor.discardThenClose());
    QTRY_COMPARE_WITH_TIMEOUT(closeReady.count(), 1, 10000);
    QVERIFY(!closeReady.at(0).at(0).toBool());
  }

  void whenIdleWaitsForTheRunningSave() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    EditorController editor;
    editor.openDocument(fixtureJson("Saving"));
    QVERIFY(editor.save(path));
    QSignalSpy idle(&editor, &EditorController::idleForClose);
    editor.requestCloseWhenIdle();
    QCOMPARE(idle.count(), 0);
    QTRY_COMPARE_WITH_TIMEOUT(idle.count(), 1, 10000);
    QVERIFY(!editor.saving());
    QVERIFY(QFile::exists(path));
  }
};

QTEST_MAIN(GameStoreTest)
#include "GameStoreTest.moc"
