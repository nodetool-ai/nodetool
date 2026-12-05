#include "document/Document.h"
#include "NativeGameJsonCodec.h"
#include "editor/host/FileGameStore.h"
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

  void destructionDropsCompletions() {
    QTemporaryDir dir;
    bool called = false;
    {
      FileGameStore store;
      store.saveAs(dir.filePath("game.json"), fixture(),
                   [&called](nodetool::Result<GameStoreSaved>) { called = true; });
    }
    QCoreApplication::processEvents();
    QVERIFY(!called);
  }
};

QTEST_MAIN(GameStoreTest)
#include "GameStoreTest.moc"
