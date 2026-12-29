// StoryDocumentSource over nodetool_documents_fake (A2 of the node editor migration).
#include "server/StoryDocumentSource.h"

#include <nodetool/core/lane.h>
#include <nodetool/documents/fake.h>

#include <QJsonObject>
#include <QtTest>

using namespace nodetool::node_editor;
namespace docs = nodetool::documents;

class StoryDocumentSourceDocumentsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<docs::fake::DocumentServer> server_;
  std::shared_ptr<docs::Documents> documents_;

private slots:
  void init() {
    server_ = std::make_shared<docs::fake::DocumentServer>();
    docs::DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = {docs::DocumentKind::Script, docs::DocumentKind::Storyboard};
    grants.writeDocuments = grants.readDocuments;
    documents_ = docs::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
  }
  void cleanup() {
    (void)documents_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    documents_.reset();
  }

  void loadsAndSavesAScript() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot","document":{"blocks":[]}})");
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_);
    QVERIFY(source.load("s1"));
    QTRY_VERIFY(!source.busy());
    QVERIFY2(source.error().isEmpty(), qPrintable(source.error()));
    QCOMPARE(source.name(), QString("Pilot"));
    const auto loaded = QJsonObject::fromVariantMap(source.result().toMap());
    QCOMPARE(loaded.value("updatedAt").toString(), QString("r0"));

    auto edited = loaded;
    edited.insert("document", QJsonObject{{"blocks", QJsonArray{QJsonObject{{"text", "INT. HOUSE"}}}}});
    QVERIFY(source.saveScript(edited));
    QVERIFY(!source.saveScript(edited)); // one request at a time
    QTRY_VERIFY(!source.busy());
    QVERIFY2(source.error().isEmpty(), qPrintable(source.error()));
    QCOMPARE(source.result().toMap().value("updatedAt").toString(), QString("r1"));
    QCOMPARE(QString::fromStdString(server_->revision(docs::DocumentKind::Script, "s1")), QString("r1"));
  }

  void staleBaseReportsAConflict() {
    server_->put(docs::DocumentKind::Storyboard, "b1", R"({"id":"b1","name":"Board","document":{}})");
    StoryDocumentSource source("storyboards");
    source.setDocuments(documents_);
    QVERIFY(source.saveStoryboard({{"id", "b1"}, {"updatedAt", "r9"}, {"document", QJsonObject{}}}));
    QTRY_VERIFY(!source.busy());
    QVERIFY(!source.error().isEmpty());
  }

  void scriptEditKeepsUnknownFieldsInTheirOriginalOrder() {
    server_->put(docs::DocumentKind::Script, "s1",
                 R"({"document":{"sections":[],"extension":{"z":9007199254740993,"a":1e-7},"brief":"Before"}})");
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_);
    QVERIFY(source.load("s1"));
    QTRY_VERIFY(!source.busy());
    auto resource = QJsonObject::fromVariantMap(source.result().toMap());
    auto document = resource.value("document").toObject();
    document.insert("brief", "After");
    resource.insert("document", document);
    QVERIFY(source.saveScript(resource));
    QTRY_VERIFY(!source.busy());
    QVERIFY2(source.error().isEmpty(), qPrintable(source.error()));
    QCOMPARE(QByteArray::fromStdString(server_->body(docs::DocumentKind::Script, "s1")),
             QByteArray(R"({"document":{"sections":[],"extension":{"z":9007199254740993,"a":1e-7},"brief":"After"}})"));
  }

  void rejectsUnrepresentableNumbersBeforeEditing() {
    server_->put(docs::DocumentKind::Storyboard, "b1",
                 R"({"document":{"shots":[],"seed":18446744073709551615}})");
    StoryDocumentSource source("storyboards");
    source.setDocuments(documents_);
    QVERIFY(source.load("b1"));
    QTRY_VERIFY(!source.busy());
    QVERIFY(!source.error().isEmpty());
    QVERIFY(!source.result().isValid());
    QCOMPARE(server_->writes(docs::DocumentKind::Storyboard, "b1"), 0U);
  }

  void loadErrorIsReported() {
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_);
    QVERIFY(source.load("missing"));
    QTRY_VERIFY(!source.busy());
    QVERIFY(!source.error().isEmpty());
  }

  void hostChangeRunsAnInFlightLoadAgain() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot"})");
    server_->hold(true);
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_, "https://a\nu1");
    QVERIFY(source.load("s1"));
    source.setDocuments(nullptr);
    server_->hold(false);
    QTest::qWait(50);
    QVERIFY(source.busy());
    QVERIFY(!source.result().isValid());
    // A host of the same account runs the load again.
    source.setDocuments(documents_, "https://a\nu1");
    QTRY_VERIFY(!source.busy());
    QCOMPARE(source.name(), QString("Pilot"));
  }

  void anotherAccountClearsAnInFlightLoad() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot"})");
    server_->hold(true);
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_, "https://a\nu1");
    QVERIFY(source.load("s1"));
    source.setDocuments(nullptr);
    source.setDocuments(documents_, "https://a\nu2");
    server_->hold(false);
    QVERIFY(!source.busy());
    QVERIFY(source.error().contains("account"));
    QTest::qWait(50);
    QVERIFY(!source.result().isValid());
  }

  void hostChangeReportsADroppedSave() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot","document":{}})");
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_, "https://a\nu1");
    server_->hold(true);
    QVERIFY(source.saveScript({{"id", "s1"}, {"updatedAt", "r0"}, {"document", QJsonObject{}}}));
    source.setDocuments(nullptr);
    server_->hold(false);
    // The document loads again on the next host of the account, so a retry
    // saves on the current revision.
    QVERIFY(source.busy());
    QVERIFY(source.error().contains("save"));
    source.setDocuments(documents_, "https://a\nu1");
    QTRY_VERIFY(!source.busy());
    QVERIFY(source.error().contains("Save again"));
    QCOMPARE(source.name(), QString("Pilot"));
    QVERIFY(!source.result().toMap().value("updatedAt").toString().isEmpty());
  }

  void hostChangeOnAnotherAccountDropsTheSave() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot","document":{}})");
    StoryDocumentSource source("scripts");
    source.setDocuments(documents_, "https://a\ntok1\nu1");
    server_->hold(true);
    QVERIFY(source.saveScript({{"id", "s1"}, {"updatedAt", "r0"}, {"document", QJsonObject{}}}));
    // Another token for the same user is another account.
    source.setDocuments(documents_, "https://a\ntok2\nu1");
    server_->hold(false);
    QVERIFY(!source.busy());
    QVERIFY(source.error().contains("save"));
    QTest::qWait(20);
    QVERIFY(!source.result().isValid());
  }

  void loadBeforeAnyHostNeedsTheConstructorScope() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot"})");
    StoryDocumentSource source("scripts", QUrl("https://api.example"), "u1");
    source.expectHost(true);
    QVERIFY(source.load("s1"));
    source.setDocuments(documents_, "https://other.example\ntok\nu1", "https://other.example\nu1");
    QVERIFY(!source.busy());
    QVERIFY(source.error().contains("account"));
    QVERIFY(!source.result().isValid());
  }

  void hostFailureFailsAWaitingLoad() {
    StoryDocumentSource source("scripts");
    source.expectHost(true);
    QVERIFY(source.load("s1"));
    QVERIFY(source.busy());
    source.failWaiting("Server connection failed: refused");
    QVERIFY(!source.busy());
    QCOMPARE(source.error(), QString("Server connection failed: refused"));
  }

  void loadOfflineFailsAtOnce() {
    StoryDocumentSource source("scripts");
    QVERIFY(!source.load("s1"));
    QVERIFY(!source.busy());
    QVERIFY(!source.error().isEmpty());
    source.expectHost(true);
    QVERIFY(source.load("s1"));
    source.expectHost(false);
    QVERIFY(!source.busy());
  }

  void loadWithoutAHostRunsOnArrival() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot"})");
    StoryDocumentSource source("scripts", QUrl("https://api.example"), "u1");
    QCOMPARE(source.draftScope(), QString("https://api.example\nu1"));
    source.expectHost(true);
    QVERIFY(source.load("s1"));
    QVERIFY(source.busy());
    source.setDocuments(documents_);
    QTRY_VERIFY(!source.busy());
    QCOMPARE(source.name(), QString("Pilot"));
  }

  void saveWithoutAHostAsksToConnect() {
    StoryDocumentSource source("scripts");
    QVERIFY(!source.saveScript({{"id", "s1"}, {"updatedAt", "2026-01-01"}, {"document", QJsonObject{}}}));
    QVERIFY(source.error().contains("Connect"));
  }
};

QTEST_GUILESS_MAIN(StoryDocumentSourceDocumentsTest)
#include "StoryDocumentSourceDocumentsTest.moc"
