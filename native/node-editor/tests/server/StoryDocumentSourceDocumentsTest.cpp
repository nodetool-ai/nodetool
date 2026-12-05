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
    source.setDocuments(documents_);
    QVERIFY(source.load("s1"));
    source.setDocuments(nullptr);
    server_->hold(false);
    QTest::qWait(50);
    QVERIFY(source.busy());
    QVERIFY(!source.result().isValid());
    source.setDocuments(documents_);
    QTRY_VERIFY(!source.busy());
    QCOMPARE(source.name(), QString("Pilot"));
  }

  void loadWithoutAHostRunsOnArrival() {
    server_->put(docs::DocumentKind::Script, "s1", R"({"id":"s1","name":"Pilot"})");
    StoryDocumentSource source("scripts", QUrl("https://api.example"), "u1");
    QCOMPARE(source.draftScope(), QString("https://api.example\nu1"));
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
