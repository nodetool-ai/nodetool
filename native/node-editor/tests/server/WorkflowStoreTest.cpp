// WorkflowStore over nodetool_documents_fake (A3 of the node editor migration).
#include "server/WorkflowStore.h"

#include <nodetool/core/lane.h>
#include <nodetool/documents/fake.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

using namespace nodetool::node_editor;
namespace docs = nodetool::documents;

namespace {
const char *kBody = R"({"name":"W","graph":{"nodes":[{"id":"a","type":"t"}],"edges":[]}})";
QJsonObject withNodes(const QJsonObject &snapshot, const QStringList &ids) {
  auto copy = snapshot;
  auto graph = copy["graph"].toObject();
  QJsonArray nodes;
  for (const auto &id : ids) { nodes.append(QJsonObject{{"id", id}, {"type", "t"}}); }
  graph["nodes"] = nodes;
  copy["graph"] = graph;
  return copy;
}
nodetool::Bytes bytesOf(const char *text) {
  const auto view = std::as_bytes(std::span(text, std::strlen(text)));
  return nodetool::Bytes(std::vector<std::byte>(view.begin(), view.end()));
}
} // namespace

class WorkflowStoreTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<docs::fake::DocumentServer> server_;
  std::shared_ptr<docs::Documents> documents_;

  std::shared_ptr<docs::Documents> open(const char *instance) {
    docs::DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = grants.writeDocuments = {docs::DocumentKind::Workflow};
    return docs::fake::make({std::make_shared<nodetool::Lane>(1), instance, server_}, grants);
  }
  void opened(WorkflowStore &store) {
    store.setAutosaveDelay(20);
    store.setDocuments(documents_);
    QSignalSpy spy(&store, &WorkflowStore::opened);
    store.open("w");
    QVERIFY(spy.wait(2000));
    QCOMPARE(store.revision(), QString("r0"));
  }
  std::size_t writes() const { return server_->writes(docs::DocumentKind::Workflow, "w"); }

private slots:
  void init() {
    server_ = std::make_shared<docs::fake::DocumentServer>();
    server_->put(docs::DocumentKind::Workflow, "w", kBody);
    documents_ = open("fake");
  }
  void cleanup() {
    (void)documents_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    documents_.reset();
  }

  void editsAreDebouncedIntoOneAutosaveAndAdvanceCas() {
    WorkflowStore store;
    opened(store);
    for (int i = 0; i < 5; ++i) { store.edit(withNodes(store.snapshot(), {"a", QString("n%1").arg(i)})); }
    QTRY_COMPARE(store.state(), QString("saved"));
    QCOMPARE(writes(), std::size_t{1});
    QCOMPARE(store.revision(), QString("r1"));
    QCOMPARE(server_->saveTypes(docs::DocumentKind::Workflow, "w"), (std::vector<std::string>{"autosave"}));
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    QTRY_COMPARE(store.revision(), QString("r2"));
    QVERIFY(!store.dirty());
  }

  void manualSaveAndCheckpointUseTheirSaveTypes() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(60000);
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    store.save();
    QTRY_COMPARE(store.revision(), QString("r1"));
    bool ran = false;
    store.checkpoint([&ran](bool go) { ran = go; });
    QTRY_VERIFY(ran);
    QCOMPARE(server_->saveTypes(docs::DocumentKind::Workflow, "w"), (std::vector<std::string>{"", "checkpoint"}));
  }

  void lostAcknowledgementReplays() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(60000);
    server_->loseNextReply(nodetool::Errc::Timeout);
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    store.save();
    QTRY_COMPARE(store.state(), QString("error"));
    QCOMPARE(writes(), std::size_t{1});
    store.save();
    QTRY_COMPARE(store.state(), QString("saved"));
    QCOMPARE(writes(), std::size_t{1});
    QCOMPARE(store.revision(), QString("r1"));
  }

  void rateLimitRetriesAfterTheWindow() {
    WorkflowStore store;
    opened(store);
    server_->rateLimitNextAutosave(80);
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    QTRY_COMPARE(store.state(), QString("unsaved"));
    QTRY_COMPARE(store.state(), QString("saved"));
    QCOMPARE(writes(), std::size_t{1});
  }

  void echoIsDropped() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(60000);
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    server_->publish({docs::DocumentKind::Workflow, "w", docs::ChangeEvent::Updated, {"r9", 0}, "fake", {}});
    QTest::qWait(50);
    QCOMPARE(store.state(), QString("unsaved"));
    QVERIFY(store.remote().isEmpty());
  }

  void eventWithOpsMergesTheRemoteEdit() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(60000);
    store.edit(withNodes(store.snapshot(), {"a", "local"}));
    server_->writeConcurrently(docs::DocumentKind::Workflow, "w", R"({"name":"W","graph":{"nodes":[{"id":"a","type":"t"},{"id":"remote","type":"t"}],"edges":[]}})");
    server_->publish({docs::DocumentKind::Workflow, "w", docs::ChangeEvent::Updated, {"r1", 0}, "other",
                      bytesOf(R"([{"tool":"add_node","input":{"id":"remote"}}])")});
    QTRY_COMPARE(store.revision(), QString("r1"));
    QCOMPARE(store.state(), QString("unsaved"));
    QStringList ids;
    for (const auto &node : store.snapshot()["graph"].toObject()["nodes"].toArray()) { ids << node.toObject()["id"].toString(); }
    QVERIFY(ids.contains("local") && ids.contains("remote"));
  }

  void eventWithoutOpsOnADirtyDocumentConflicts() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(60000);
    QSignalSpy conflicts(&store, &WorkflowStore::conflict);
    store.edit(withNodes(store.snapshot(), {"a", "local"}));
    server_->writeConcurrently(docs::DocumentKind::Workflow, "w", kBody);
    server_->publish({docs::DocumentKind::Workflow, "w", docs::ChangeEvent::Updated, {"r1", 0}, "other", {}});
    QTRY_COMPARE(store.state(), QString("conflict"));
    QCOMPARE(conflicts.size(), 1);
    QCOMPARE(store.remote()["updated_at"].toString(), QString("r1"));
    // A conflict refuses a save until the user decides.
    store.save();
    QTest::qWait(30);
    QCOMPARE(writes(), std::size_t{0});
    store.keepLocal();
    QTRY_COMPARE(store.state(), QString("saved"));
    QCOMPARE(writes(), std::size_t{1});
    QCOMPARE(store.revision(), QString("r2"));
  }

  void staleSaveConflicts() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(60000);
    server_->writeConcurrently(docs::DocumentKind::Workflow, "w", kBody);
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    store.save();
    QTRY_COMPARE(store.state(), QString("conflict"));
    QTRY_VERIFY(!store.remote().isEmpty());
    store.reloadRemote();
    QCOMPARE(store.state(), QString("reloaded"));
    QCOMPARE(store.revision(), QString("r1"));
    QVERIFY(!store.dirty());
  }

  void deletionBlocksWrites() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(20);
    QSignalSpy failed(&store, &WorkflowStore::failed);
    server_->publish({docs::DocumentKind::Workflow, "w", docs::ChangeEvent::Deleted, {}, "other", {}});
    QTRY_COMPARE(store.state(), QString("deleted"));
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    store.save();
    QCOMPARE(failed.size(), 1);
    QTest::qWait(60);
    QCOMPARE(writes(), std::size_t{0});
  }

  void resyncReloadsACleanDocument() {
    WorkflowStore store;
    opened(store);
    server_->writeConcurrently(docs::DocumentKind::Workflow, "w", R"({"name":"Renamed","graph":{"nodes":[],"edges":[]}})");
    server_->publish({docs::DocumentKind::Workflow, {}, docs::ChangeEvent::Resync, {}, {}, {}});
    QTRY_COMPARE(store.state(), QString("reloaded"));
    QCOMPARE(store.snapshot()["name"].toString(), QString("Renamed"));
  }

  void hostSwitchDuringASaveReplaysOnTheNewHost() {
    WorkflowStore store;
    opened(store);
    store.setAutosaveDelay(20);
    server_->hold(true);
    store.edit(withNodes(store.snapshot(), {"a", "b"}));
    QTRY_VERIFY(server_->saving());
    auto next = open("fake2");
    store.setDocuments(next);
    QVERIFY(!store.saving());
    server_->hold(false);
    QTRY_COMPARE(store.state(), QString("saved"));
    QCOMPARE(writes(), std::size_t{1});
    QCOMPARE(store.revision(), QString("r1"));
    store.setDocuments(nullptr);
    (void)next->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
  }

  void unsupportedGraphFieldsRefuseAnAutosave() {
    WorkflowStore store;
    opened(store);
    auto snapshot = store.snapshot();
    auto graph = snapshot["graph"].toObject();
    graph["viewport"] = QJsonObject{{"x", 1}};
    snapshot["graph"] = graph;
    store.edit(snapshot);
    QTRY_COMPARE(store.state(), QString("error"));
    QCOMPARE(writes(), std::size_t{0});
  }
};

QTEST_GUILESS_MAIN(WorkflowStoreTest)
#include "WorkflowStoreTest.moc"
