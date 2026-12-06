// WorkflowBrowser over nodetool_rows_fake, nodetool_documents_fake and an
// injected tRPC query (A2 of the node editor migration).
#include "../../src/server/WorkflowBrowser.h"

#include <nodetool/core/lane.h>
#include <nodetool/documents/fake.h>
#include <nodetool/rows/fake.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

using namespace nodetool::node_editor;
namespace rows = nodetool::rows;
namespace documents = nodetool::documents;

class WorkflowBrowserRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> rowServer_;
  std::shared_ptr<documents::fake::DocumentServer> documentServer_;
  std::shared_ptr<rows::Rows> rows_;
  std::shared_ptr<documents::Documents> documents_;
  QStringList queries_;

  WorkflowBrowser::Query query() {
    return [this](const QString &procedure, const QJsonObject &) {
      queries_.append(procedure);
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      completion.complete(QJsonValue(QJsonObject{{"triggers", QJsonArray{QJsonObject{{"workflow_id", "w1"}, {"enabled", true}}}}}));
      return op;
    };
  }
  void attach(WorkflowBrowser &browser) { browser.setServices(rows_, documents_, query()); }
  static std::string workflow(const QString &id, const QString &name) {
    return QJsonDocument(QJsonObject{{"id", id}, {"name", name}, {"access", "private"}, {"updated_at", "2026-11-01T00:00:00Z"},
                                     {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}})
        .toJson(QJsonDocument::Compact).toStdString();
  }

private slots:
  void init() {
    queries_.clear();
    rowServer_ = std::make_shared<rows::fake::RowServer>();
    documentServer_ = std::make_shared<documents::fake::DocumentServer>();
    rows::RowGrants rowGrants;
    rowGrants.ownerId = "u1";
    rowGrants.readRows = {rows::Kind::Workflow, rows::Kind::Project};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", rowServer_}, rowGrants);
    documents::DocumentGrants documentGrants;
    documentGrants.ownerId = "u1";
    documentGrants.readDocuments = {documents::DocumentKind::Workflow};
    documentGrants.writeDocuments = {documents::DocumentKind::Workflow};
    documents_ = documents::fake::make({std::make_shared<nodetool::Lane>(1), "fake", documentServer_}, documentGrants);
    rowServer_->put(rows::Kind::Workflow, "w1", workflow("w1", "Alpha"));
    rowServer_->put(rows::Kind::Workflow, "w2", workflow("w2", "Beta"), "p1");
    rowServer_->put(rows::Kind::Project, "p1", R"({"id":"p1","name":"Spot"})");
    documentServer_->put(documents::DocumentKind::Workflow, "w1", workflow("w1", "Alpha"));
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    (void)documents_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
    documents_.reset();
  }

  // A replaced host drops the list in flight on the old one, so its late reply changes nothing.
  void hostReplacementDropsTheOldList() {
    WorkflowBrowser browser;
    attach(browser);
    rowServer_->hold(true);
    browser.refresh();
    QTRY_VERIFY(rowServer_->reading());
    auto otherServer = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Workflow, rows::Kind::Project};
    std::shared_ptr<rows::Rows> otherRows = rows::fake::make({std::make_shared<nodetool::Lane>(1), "other", otherServer}, grants);
    otherServer->put(rows::Kind::Workflow, "w9", workflow("w9", "Other"));
    browser.setServices(otherRows, documents_, query());
    browser.refresh();
    QTRY_COMPARE(browser.rows().size(), 1);
    rowServer_->hold(false);
    QTest::qWait(50);
    QCOMPARE(browser.rows().size(), 1);
    QCOMPARE(browser.rows()[0].toMap()["id"].toString(), QString("w9"));
    QVERIFY(browser.error().isEmpty());
    (void)otherRows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
  }

  // A host that does not open fails the waiting loads, so no load spins forever.
  void failedHostFailsWaitingLoads() {
    WorkflowBrowser browser;
    browser.expectHost(true);
    QSignalSpy changed(&browser, &WorkflowBrowser::changed);
    browser.loadProjects();
    browser.refresh();
    browser.failWaiting("Server connection failed: refused");
    QCOMPARE(browser.error(), QString("Server connection failed: refused"));
    QVERIFY(!browser.loading() && !browser.projectsLoading());
    QVERIFY(changed.count() >= 1);
    attach(browser);
    QTest::qWait(50);
    QCOMPARE(rowServer_->reads(), std::size_t(0));
  }

  // Without a Connect and after a failed host a list fails at once. A waiting badge alone fails silently.
  void listWithoutComingHostFailsAtOnce() {
    WorkflowBrowser browser;
    browser.refresh();
    QVERIFY(browser.error().contains("Connect to a server"));
    browser.expectHost(true);
    browser.loadTriggers();
    browser.failWaiting("Server connection failed: refused");
    QVERIFY(!browser.error().contains("refused"));
    browser.loadProjects();
    QVERIFY(browser.error().contains("Connect to a server"));
    attach(browser);
    QTest::qWait(50);
    QCOMPARE(rowServer_->reads(), std::size_t(0));
  }

  // A list and its triggers asked for before the services arrive run then.
  void waitingLoadsRunWhenServicesArrive() {
    WorkflowBrowser browser;
    browser.expectHost(true);
    browser.refresh();
    browser.loadTriggers();
    QCOMPARE(rowServer_->reads(), std::size_t(0));
    attach(browser);
    QTRY_COMPARE(browser.rows().size(), 2);
    QTRY_VERIFY(browser.rows()[0].toMap()["trigger"].isValid() || browser.rows()[1].toMap()["trigger"].isValid());
    QCOMPARE(queries_, QStringList{"jobs.triggersRunning"});
    browser.setProjectId("p1");
    QTRY_VERIFY(!browser.loading());
    QCOMPARE(browser.rows().size(), 1);
    QCOMPARE(browser.rows()[0].toMap()["name"].toString(), QString("Beta"));
  }

  void workflowEventsAndResyncReloadTheList() {
    WorkflowBrowser browser;
    attach(browser);
    browser.refresh();
    QTRY_COMPARE(browser.rows().size(), 2);
    rowServer_->put(rows::Kind::Workflow, "w3", workflow("w3", "Gamma"));
    rowServer_->publish(rows::RowEvent{rows::Kind::Workflow, "w3", rows::ChangeEvent::Created, {}, {}});
    QTRY_COMPARE(browser.rows().size(), 3);
    rowServer_->remove(rows::Kind::Workflow, "w1");
    rowServer_->publish(rows::RowEvent{rows::Kind::Workflow, {}, rows::ChangeEvent::Resync, {}, {}});
    QTRY_COMPARE(browser.rows().size(), 2);
  }

  // A shown, empty list still reloads on the first workflow made elsewhere.
  void emptyShownListReloadsOnFirstCreate() {
    rowServer_->remove(rows::Kind::Workflow, "w1");
    rowServer_->remove(rows::Kind::Workflow, "w2");
    WorkflowBrowser browser;
    attach(browser);
    browser.refresh();
    QTRY_VERIFY(!browser.loading());
    QCOMPARE(browser.rows().size(), 0);
    rowServer_->put(rows::Kind::Workflow, "w3", workflow("w3", "Gamma"));
    rowServer_->publish(rows::RowEvent{rows::Kind::Workflow, "w3", rows::ChangeEvent::Created, {}, {}});
    QTRY_COMPARE(browser.rows().size(), 1);
  }

  void projectsListThroughRows() {
    WorkflowBrowser browser;
    attach(browser);
    browser.loadProjects();
    QTRY_COMPARE(browser.projects().size(), 1);
    QCOMPARE(browser.projects()[0].toMap()["name"].toString(), QString("Spot"));
  }

  void pagesFollowTheRowCursor() {
    for (int i = 0; i < 120; ++i) {
      const auto id = QStringLiteral("x%1").arg(i);
      rowServer_->put(rows::Kind::Workflow, id.toStdString(), workflow(id, id));
    }
    WorkflowBrowser browser;
    attach(browser);
    browser.refresh();
    QTRY_VERIFY(!browser.loading());
    QCOMPARE(browser.loadedCount(), 100);
    QVERIFY(browser.hasNext());
    browser.loadNext();
    QTRY_COMPARE(browser.loadedCount(), 122);
    QVERIFY(!browser.hasNext());
  }

  void renameSavesThroughDocuments() {
    WorkflowBrowser browser;
    attach(browser);
    QSignalSpy renamed(&browser, &WorkflowBrowser::renamed);
    browser.renameWorkflow("w1", "Renamed");
    QTRY_COMPARE(renamed.count(), 1);
    QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
    QCOMPARE(documentServer_->writes(documents::DocumentKind::Workflow, "w1"), std::size_t(1));
    const auto saved = QJsonDocument::fromJson(QByteArray::fromStdString(documentServer_->body(documents::DocumentKind::Workflow, "w1"))).object();
    QCOMPARE(saved["name"].toString(), QString("Renamed"));
    QVERIFY(saved["graph"].isObject());
  }

  void createDuplicateAndDelete() {
    WorkflowBrowser browser;
    attach(browser);
    QSignalSpy created(&browser, &WorkflowBrowser::created);
    QSignalSpy deleted(&browser, &WorkflowBrowser::deleted);
    browser.createWorkflow("Fresh");
    QTRY_COMPARE(created.count(), 1);
    const auto fresh = created.first().first().toString();
    QVERIFY(!fresh.isEmpty());
    QTRY_VERIFY(!browser.loading() && !browser.busy());
    browser.duplicateWorkflow("w1");
    QTRY_COMPARE(created.count(), 2);
    const auto copy = created.last().first().toString();
    QCOMPARE(QJsonDocument::fromJson(QByteArray::fromStdString(documentServer_->body(documents::DocumentKind::Workflow, copy.toStdString()))).object()["name"].toString(),
             QString("Alpha (1)"));
    QTRY_VERIFY(!browser.loading() && !browser.busy());
    browser.deleteWorkflows({fresh, "missing"});
    QTRY_COMPARE(deleted.count(), 1);
    QTRY_VERIFY(!browser.busy() && !browser.loading());
    QVERIFY(browser.error().contains("1 workflow"));
  }
};

QTEST_GUILESS_MAIN(WorkflowBrowserRowsTest)
#include "WorkflowBrowserRowsTest.moc"
