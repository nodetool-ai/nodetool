#include "NativeGameJsonCodec.h"
#include "document/Document.h"
#include "editor/EditorController.h"
#include "editor/host/GameAssetStage.h"
#include "editor/host/GameHost.h"
#include "editor/host/HostGameAssetStage.h"
#include "editor/host/HostGameStore.h"
#include <QElapsedTimer>
#include <QDir>
#include <QFile>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>
#include <nodetool/documents/fake.h>
#include <optional>

using namespace nodetool::game;
using nodetool::documents::DocumentKind;

namespace {

constexpr auto kGame = "0123456789abcdef0123456789abcdef";

Json fixtureJson(const char *title = "Host fixture", int revision = 0) {
  return {{"scripts", Json::array({{{"id", "valid"},
                                    {"language", "luau"},
                                    {"source", "return function() return {} end"}}})},
          {"id", kGame},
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

schema::NativeGameDocument fixture(const char *title = "Host fixture", int revision = 0) {
  return validateDocumentTyped(fixtureJson(title, revision));
}

std::string titleOf(const schema::NativeGameDocument &doc) {
  return schema::toJson(doc).at("title").get<std::string>();
}

// The stored body of a native game save is {"document": candidate}.
Json storedDocument(const nodetool::documents::fake::DocumentServer &server) {
  auto body = Json::parse(server.body(DocumentKind::NativeGame, kGame));
  return body.contains("document") ? body.at("document") : body;
}

template <class T> struct Outcome {
  std::optional<nodetool::Result<T>> result;
  GameStore::Done<T> sink() {
    return [this](nodetool::Result<T> value) { result.emplace(std::move(value)); };
  }
  bool wait() {
    return QTest::qWaitFor([this] { return result.has_value(); }, 10000);
  }
};

// One fake documents backend per host. Hosts that share a server model a
// reconnect to the same server.
std::shared_ptr<GameHost> fakeHost(const std::shared_ptr<nodetool::documents::fake::DocumentServer> &server,
                                   std::string instance) {
  nodetool::documents::DocumentGrants grants;
  grants.ownerId = "1";
  grants.readDocuments = {DocumentKind::NativeGame};
  grants.writeDocuments = {DocumentKind::NativeGame};
  auto documents = nodetool::documents::fake::make(
      nodetool::documents::fake::FakeOptions{.work = {}, .instanceId = std::move(instance), .server = server},
      grants);
  return GameHost::adopt(std::shared_ptr<nodetool::documents::Documents>(std::move(documents)), nullptr);
}

} // namespace

class HostGameStoreTest : public QObject {
  Q_OBJECT

  std::shared_ptr<nodetool::documents::fake::DocumentServer> server_;

  void loadInto(HostGameStore &store) {
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY2(loaded.result->has_value(), loaded.result->has_value() ? "" : loaded.result->error().message.c_str());
  }

private slots:
  void init() {
    server_ = std::make_shared<nodetool::documents::fake::DocumentServer>();
    server_->put(DocumentKind::NativeGame, kGame, fixtureJson().dump());
  }
  void cleanup() { server_.reset(); }

  void loadReadsTheRevision() {
    HostGameStore store(fakeHost(server_, "editor"));
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    // A completion never runs inside the call.
    QVERIFY(!loaded.result.has_value());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QCOMPARE(loaded.result->value().location, QString::fromLatin1(kGame));
    QCOMPARE(titleOf(loaded.result->value().document), std::string("Host fixture"));
    QCOMPARE(store.baseRevision(), std::string("0"));
    QCOMPARE(store.location(), QString::fromLatin1(kGame));
  }

  void loadRecordsTheWorkspaceForAssetRefs() {
    auto row = fixtureJson();
    row["workspaceId"] = "0123456789abcdef0123456789abcdef";
    server_->put(DocumentKind::NativeGame, kGame, row.dump());
    HostGameStore store(fakeHost(server_, "editor"));
    auto refFor = remoteGameAssetRef([workspaces = store.workspaces()](const std::string &gameId) {
      return workspaces->of(gameId);
    });
    AssetManifestEntry entry;
    entry.digest = std::string(64, 'a');
    QVERIFY(!refFor(kGame, entry).has_value());
    loadInto(store);
    const auto ref = refFor(kGame, entry);
    QVERIFY(ref.has_value());
    QCOMPARE(ref->id, "workspace://0123456789abcdef0123456789abcdef/games/" + std::string(kGame) + "/assets/" + entry.digest);
  }

  void loadOfAMissingGameFails() {
    HostGameStore store(fakeHost(server_, "editor"));
    Outcome<GameStoreLoad> loaded;
    store.load(QStringLiteral("ffffffffffffffffffffffffffffffff"), false, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(!loaded.result->has_value());
    QCOMPARE(loaded.result->error().code, nodetool::Errc::NotFound);
  }

  void saveAdvancesTheRevision() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    Outcome<GameStoreSaved> first;
    store.save(fixture("First"), std::nullopt, first.sink());
    QVERIFY(first.wait());
    QVERIFY2(first.result->has_value(), first.result->has_value() ? "" : first.result->error().message.c_str());
    QCOMPARE(store.baseRevision(), std::string("1"));
    QCOMPARE(server_->revision(DocumentKind::NativeGame, kGame), std::string("1"));
    QCOMPARE(storedDocument(*server_).at("revision").get<int>(), 1);
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("First"));
    QCOMPARE(changed.size(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), false);

    Outcome<GameStoreSaved> second;
    store.save(fixture("Second"), std::nullopt, second.sink());
    QVERIFY(second.wait());
    QVERIFY(second.result->has_value());
    QCOMPARE(store.baseRevision(), std::string("2"));
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(2));
  }

  void saveValidatesInProcess() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    auto invalid = fixtureJson("Broken");
    invalid["initialSceneId"] = "missing";
    std::optional<schema::NativeGameDocument> typed;
    try {
      typed = schema::fromJson_NativeGameDocument(invalid);
    } catch (...) {
      QSKIP("The codec refuses the invalid fixture before validation");
    }
    Outcome<GameStoreSaved> saved;
    store.save(*typed, std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::Invalid);
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(0));
  }

  void lostAcknowledgementReplays() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    server_->loseNextReply(nodetool::Errc::Timeout);
    Outcome<GameStoreSaved> lost;
    store.save(fixture("Once"), std::nullopt, lost.sink());
    QVERIFY(lost.wait());
    QVERIFY(!lost.result->has_value());
    QCOMPARE(lost.result->error().code, nodetool::Errc::Timeout);
    // The save committed, its reply was lost. The base did not move.
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(store.baseRevision(), std::string("0"));

    Outcome<GameStoreSaved> retry;
    store.save(fixture("Once"), std::nullopt, retry.sink());
    QVERIFY(retry.wait());
    QVERIFY2(retry.result->has_value(), retry.result->has_value() ? "" : retry.result->error().message.c_str());
    // The retry replayed the same mutation id: no second write, no conflict.
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(store.baseRevision(), std::string("1"));
  }

  void changedPayloadAfterALostAcknowledgementConflicts() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    server_->loseNextReply(nodetool::Errc::Offline);
    Outcome<GameStoreSaved> lost;
    store.save(fixture("Once"), std::nullopt, lost.sink());
    QVERIFY(lost.wait());
    // Another payload gets a new mutation id. The committed write makes it a conflict.
    Outcome<GameStoreSaved> other;
    store.save(fixture("Other"), std::nullopt, other.sink());
    QVERIFY(other.wait());
    QVERIFY(!other.result->has_value());
    QCOMPARE(other.result->error().code, nodetool::Errc::Conflict);
  }

  void concurrentWriterConflicts() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    QSignalSpy changed(&store, &GameStore::changed);
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Mine"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::Conflict);
    QCOMPARE(changed.size(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), true);
    QCOMPARE(Json::parse(server_->body(DocumentKind::NativeGame, kGame)).at("title").get<std::string>(),
             std::string("Theirs"));
  }

  void saveAsIsUnsupported() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    Outcome<GameStoreSaved> saved;
    store.saveAs(QStringLiteral("other"), fixture(), saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::Unsupported);
  }

  void hostSwitchDuringASave() {
    HostGameStore store(fakeHost(server_, "first"));
    loadInto(store);
    server_->hold(true);
    Outcome<GameStoreSaved> held;
    store.save(fixture("Switched"), std::nullopt, held.sink());
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));

    // Replacing the host returns at once, while the old host still has a save in flight.
    QElapsedTimer timer;
    timer.start();
    store.setHost(fakeHost(server_, "second"));
    QVERIFY2(timer.elapsed() < 100, qPrintable(QString::number(timer.elapsed())));
    QVERIFY(!held.result.has_value());
    QVERIFY(held.wait());
    QVERIFY(!held.result->has_value());
    QCOMPARE(held.result->error().code, nodetool::Errc::Cancelled);
    server_->hold(false);

    // The retry of the same payload on the new host lands once, whether or not
    // the old save committed.
    Outcome<GameStoreSaved> retry;
    store.save(fixture("Switched"), std::nullopt, retry.sink());
    QVERIFY(retry.wait());
    QVERIFY2(retry.result->has_value(), retry.result->has_value() ? "" : retry.result->error().message.c_str());
    QCOMPARE(store.baseRevision(), std::string("1"));
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("Switched"));
  }

  void destructionDuringASaveDoesNotBlock() {
    auto store = std::make_unique<HostGameStore>(fakeHost(server_, "editor"));
    loadInto(*store);
    server_->hold(true);
    bool ran = false;
    store->save(fixture("Gone"), std::nullopt, [&ran](nodetool::Result<GameStoreSaved>) { ran = true; });
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));
    QElapsedTimer timer;
    timer.start();
    store.reset();
    QVERIFY2(timer.elapsed() < 100, qPrintable(QString::number(timer.elapsed())));
    server_->hold(false);
    QTest::qWait(50);
    QVERIFY(!ran);
  }

  void draftDispositionRule() {
    QCOMPARE(draftDisposition("3", "3"), DraftDisposition::Recover);
    QCOMPARE(draftDisposition("2", "3"), DraftDisposition::Conflict);
    QCOMPARE(draftDisposition("4", "3"), DraftDisposition::Conflict);
    QCOMPARE(hostDraftPath("/d", QString::fromLatin1(kGame), "3"),
             QStringLiteral("/d/") + QString::fromLatin1(kGame) + QStringLiteral(".3.draft.json"));
    QVERIFY(hostDraftPath("/d", QStringLiteral("../escape"), "3").isEmpty());
    QVERIFY(hostDraftPath("/d", QString::fromLatin1(kGame), "r3").isEmpty());
    QVERIFY(hostDraftPath({}, QString::fromLatin1(kGame), "3").isEmpty());
  }

  void draftOnTheCurrentRevisionIsRecovered() {
    QTemporaryDir drafts;
    {
      HostGameStore store(fakeHost(server_, "editor"), drafts.path());
      loadInto(store);
      Outcome<void> written;
      store.writeDraft(fixture("Draft"), written.sink());
      QVERIFY(written.wait());
      QVERIFY(written.result->has_value());
      QVERIFY(QFile::exists(hostDraftPath(drafts.path(), QString::fromLatin1(kGame), "0")));
    }
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QVERIFY(loaded.result->value().recovered);
    QVERIFY(!loaded.result->value().draftConflict);
    QCOMPARE(titleOf(loaded.result->value().document), std::string("Draft"));
    QCOMPARE(titleOf(loaded.result->value().base), std::string("Host fixture"));
  }

  void draftOnAnOlderRevisionOpensAsAConflict() {
    QTemporaryDir drafts;
    {
      HostGameStore store(fakeHost(server_, "editor"), drafts.path());
      loadInto(store);
      Outcome<void> written;
      store.writeDraft(fixture("Draft"), written.sink());
      QVERIFY(written.wait());
    }
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QVERIFY(!loaded.result->value().recovered);
    QVERIFY(loaded.result->value().draftConflict);
    QCOMPARE(titleOf(loaded.result->value().document), std::string("Theirs"));

    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor"), drafts.path()));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    QVERIFY(editor.diagnostic().contains("older revision"));
    QVERIFY(!editor.dirty());
  }

  void saveRemovesTheDraft() {
    QTemporaryDir drafts;
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    loadInto(store);
    Outcome<void> written;
    store.writeDraft(fixture("Draft"), written.sink());
    QVERIFY(written.wait());
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Draft"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(saved.result->has_value());
    QTRY_VERIFY(QDir(drafts.path()).entryList(QDir::Files).isEmpty());
  }

  void echoIsDropped() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"7", 0}, "editor", {}});
    QTRY_COMPARE(store.droppedEchoes(), 1);
    QCOMPARE(changed.size(), 0);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"7", 0}, "other", {}});
    QTRY_COMPARE(changed.size(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), true);
  }

  void ownRevisionWithoutWriterIsDropped() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"0", 0}, {}, {}});
    QTest::qWait(100);
    QCOMPARE(changed.size(), 0);
  }

  void eventWithoutRevisionLoadsAndCompares() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    // The server sends native game events without a revision. Same revision: no change.
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {}, {}, {}});
    QTest::qWait(150);
    QCOMPARE(changed.size(), 0);
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, {}, nodetool::documents::ChangeEvent::Resync, {}, {}, {}});
    QTRY_COMPARE(changed.size(), 1);
  }

  void deletionBlocksSaves() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy removed(&store, &GameStore::removed);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Deleted, {}, "other", {}});
    QTRY_COMPARE(removed.size(), 1);
    QVERIFY(store.deleted());
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Late"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::NotFound);
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(0));
  }

  void cleanEditorReloadsAnExternalChange() {
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor")));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    QCOMPARE(opened.at(0).at(0).toBool(), true);
    QVERIFY(!editor.dirty());
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"1", 0}, "other", {}});
    QTRY_COMPARE(opened.size(), 2);
    QCOMPARE(titleOf(editor.typedDocument()), std::string("Theirs"));
    QCOMPARE(static_cast<HostGameStore *>(editor.store())->baseRevision(), std::string("1"));
  }

  void dirtyEditorShowsAConflict() {
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor")));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    QVERIFY(editor.transact(QString::fromStdString(Json::array({{{"kind", "setTitle"}, {"title", "Mine"}}}).dump()),
                            editor.revision()));
    QVERIFY(editor.dirty());
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"1", 0}, "other", {}});
    QTRY_VERIFY(editor.diagnostic().contains("changed in another editor"));
    QVERIFY(editor.dirty());
    QCOMPARE(titleOf(editor.typedDocument()), std::string("Mine"));
    QCOMPARE(opened.size(), 1);
  }
};

QTEST_MAIN(HostGameStoreTest)
#include "HostGameStoreTest.moc"
