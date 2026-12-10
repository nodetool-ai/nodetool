// ResourcePickerController over nodetool_rows_fake and a scripted call (A2 of
// the node editor migration).
#include "properties/ResourcePickerController.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QJsonArray>
#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

using namespace nodetool::node_editor;
namespace rows = nodetool::rows;

class ResourcePickerRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;
  QList<QPair<QByteArray, QString>> calls_;
  QHash<QString, nodetool::Result<QJsonValue>> replies_;

  ResourcePickerController::Call call() {
    return [this](const QByteArray &method, const QString &name, const QJsonObject &) {
      calls_.append({method, name});
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      completion.complete(replies_.value(name, nodetool::Error{nodetool::Errc::NotFound, "no reply", {}}));
      return op;
    };
  }

private slots:
  void init() {
    calls_.clear();
    replies_.clear();
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Workflow, rows::Kind::Asset};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
    server_->put(rows::Kind::Workflow, "w1", R"({"id":"w1","name":"First","access":"private"})");
    server_->put(rows::Kind::Asset, "f1", R"({"id":"f1","name":"Folder","content_type":"folder","user_id":"u1","parent_id":"u1"})", "default");
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
  }

  // Lists and checks asked for without services wait for them. A user action fails at once.
  void withoutServicesListsWaitAndActionsFail() {
    ResourcePickerController controller;
    controller.expectHost(true);
    QSignalSpy failed(&controller, &ResourcePickerController::failed);
    QSignalSpy listed(&controller, &ResourcePickerController::listed);
    QSignalSpy collections(&controller, &ResourcePickerController::collectionsListed);
    controller.workflows("k");
    controller.collections("c");
    controller.createFolder("f", "u1", "New");
    QCOMPARE(failed.count(), 1);
    QCOMPARE(failed.first().at(0).toString(), QString("f"));
    QVERIFY(failed.first().at(1).toString().contains("Connect to a server"));
    replies_.insert("collections.list", QJsonValue(QJsonObject{{"collections", QJsonArray{QJsonObject{{"name", "docs"}}}}}));
    controller.setServices(rows_, call());
    QTRY_COMPARE(listed.count(), 1);
    QTRY_COMPARE(collections.count(), 1);
    QCOMPARE(failed.count(), 1);
  }

  // A host that does not open fails the waiting requests with its reason.
  void failedHostFailsWaitingRequests() {
    ResourcePickerController controller;
    controller.expectHost(true);
    QSignalSpy failed(&controller, &ResourcePickerController::failed);
    controller.workflows("k");
    controller.verifyWorkflow("v", "w1");
    controller.cancel("v");
    controller.failWaiting("Server connection failed: refused");
    QCOMPARE(failed.count(), 1);
    QCOMPARE(failed.first().at(0).toString(), QString("k"));
    QCOMPARE(failed.first().at(1).toString(), QString("Server connection failed: refused"));
    controller.setServices(rows_, call());
    QTest::qWait(50);
    QCOMPARE(failed.count(), 1);
  }

  // Without a Connect, after a failed host and after a disconnect a list fails at once.
  void listWithoutComingHostFailsAtOnce() {
    ResourcePickerController controller;
    QSignalSpy failed(&controller, &ResourcePickerController::failed);
    QSignalSpy listed(&controller, &ResourcePickerController::listed);
    controller.workflows("a");
    QCOMPARE(failed.count(), 1);
    QVERIFY(failed.last().at(1).toString().contains("Connect to a server"));
    controller.expectHost(true);
    controller.failWaiting("Server connection failed: refused");
    controller.workflows("b");
    QCOMPARE(failed.count(), 2);
    QCOMPARE(failed.last().at(0).toString(), QString("b"));
    controller.expectHost(true);
    controller.workflows("c");
    controller.expectHost(false);
    QCOMPARE(failed.count(), 3);
    QCOMPARE(failed.last().at(0).toString(), QString("c"));
    controller.workflows("d");
    QCOMPARE(failed.count(), 4);
    controller.setServices(rows_, call());
    QTest::qWait(50);
    QCOMPARE(listed.count(), 0);
  }

  // A Connect sends a null host and then the new one. Only the drop of live services clears.
  void connectClearsOnce() {
    ResourcePickerController controller;
    QSignalSpy cleared(&controller, &ResourcePickerController::cleared);
    controller.setServices(rows_, call());
    QCOMPARE(cleared.count(), 0);
    controller.setServices(nullptr, {});
    controller.setServices(rows_, call());
    QCOMPARE(cleared.count(), 1);
    controller.setServices(rows_, call());
    QCOMPARE(cleared.count(), 2);
  }

  // Unauthorized is a sign-in problem, not a missing target. A transport error keeps its text.
  void unauthorizedAndTransportErrorsSurface() {
    ResourcePickerController controller;
    controller.setServices(rows_, call());
    QSignalSpy failed(&controller, &ResourcePickerController::failed);
    QSignalSpy verified(&controller, &ResourcePickerController::verified);
    server_->failNext(nodetool::Errc::Unauthorized);
    controller.verifyWorkflow("v", "w1");
    QTRY_COMPARE(failed.count(), 1);
    QCOMPARE(verified.count(), 0);
    server_->failNext(nodetool::Errc::NotGranted);
    controller.verifyWorkflow("v", "w1");
    QTRY_COMPARE(verified.count(), 1);
    QVERIFY(!verified.last().at(2).toBool());
    server_->failNext(nodetool::Errc::Unauthorized);
    controller.verifyAsset("a", "img");
    QTRY_COMPARE(failed.count(), 2);
    QCOMPARE(verified.count(), 1);
    server_->failNext(nodetool::Errc::NotFound);
    controller.verifyAsset("a", "img");
    QTRY_COMPARE(verified.count(), 2);
    QVERIFY(!verified.last().at(2).toBool());
    server_->failNext(nodetool::Errc::Offline);
    controller.workflows("k");
    QTRY_COMPARE(failed.count(), 3);
    QVERIFY(failed.last().at(1).toString().contains("scripted failure"));
    server_->failNext(nodetool::Errc::Offline);
    controller.remaining("r", "folder");
    QTRY_COMPARE(failed.count(), 4);
    QVERIFY(failed.last().at(1).toString().contains("scripted failure"));
  }

  void workflowsAndVerificationReadRows() {
    ResourcePickerController controller;
    QSignalSpy cleared(&controller, &ResourcePickerController::cleared);
    controller.setServices(rows_, call());
    QCOMPARE(cleared.count(), 0);
    QSignalSpy listed(&controller, &ResourcePickerController::listed);
    QSignalSpy verified(&controller, &ResourcePickerController::verified);
    controller.workflows("k");
    QTRY_COMPARE(listed.count(), 1);
    QCOMPARE(listed.first().at(1).toList().first().toMap()["name"].toString(), QString("First"));
    controller.verifyWorkflow("v", "w1");
    QTRY_COMPARE(verified.count(), 1);
    QVERIFY(verified.last().at(2).toBool());
    controller.verifyWorkflow("v", "gone");
    QTRY_COMPARE(verified.count(), 2);
    QVERIFY(!verified.last().at(2).toBool());
    QVERIFY(calls_.isEmpty());
  }

  void foldersReadRowsAndCreateThroughTheCall() {
    ResourcePickerController controller;
    controller.setServices(rows_, call());
    QSignalSpy remaining(&controller, &ResourcePickerController::remainingListed);
    controller.remaining("r", "folder");
    QTRY_COMPARE(remaining.count(), 1);
    QCOMPARE(remaining.first().at(1).toList().first().toMap()["id"].toString(), QString("f1"));
    QVERIFY(calls_.isEmpty());
    replies_.insert("/api/assets", QJsonValue(QJsonObject{{"id", "new-folder"}}));
    QSignalSpy created(&controller, &ResourcePickerController::folderCreated);
    controller.createFolder("r", "u1", "New");
    QTRY_COMPARE(created.count(), 1);
    QCOMPARE(calls_.last(), (QPair<QByteArray, QString>{"REST", "/api/assets"}));
  }

  void listsWithoutRowsGoThroughTheCall() {
    ResourcePickerController controller;
    controller.setServices(rows_, call());
    replies_.insert("applications.list", QJsonValue(QJsonArray{QJsonObject{{"id", "a1"}, {"name", "App"}}}));
    replies_.insert("collections.list", QJsonValue(QJsonObject{{"collections", QJsonArray{QJsonObject{{"name", "docs"}, {"count", 2}}}}}));
    replies_.insert("fonts.list", QJsonValue(QJsonObject{{"fonts", QJsonArray{QJsonObject{{"name", "Inter"}}}}}));
    QSignalSpy listed(&controller, &ResourcePickerController::listed);
    QSignalSpy collections(&controller, &ResourcePickerController::collectionsListed);
    QSignalSpy remaining(&controller, &ResourcePickerController::remainingListed);
    controller.applications("a");
    controller.collections("c");
    controller.remaining("f", "font");
    QTRY_COMPARE(listed.count(), 1);
    QTRY_COMPARE(collections.count(), 1);
    QTRY_COMPARE(remaining.count(), 1);
    QCOMPARE(listed.first().at(1).toList().first().toMap()["id"].toString(), QString("a1"));
    QCOMPARE(calls_.size(), 3);
    for (const auto &call : calls_) { QCOMPARE(call.first, QByteArray("GET")); }
  }
};

QTEST_GUILESS_MAIN(ResourcePickerRowsTest)
#include "ResourcePickerRowsTest.moc"
