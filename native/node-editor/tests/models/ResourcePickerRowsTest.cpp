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

  void withoutServicesEveryRequestFails() {
    ResourcePickerController controller;
    QSignalSpy failed(&controller, &ResourcePickerController::failed);
    controller.workflows("k");
    controller.collections("c");
    QCOMPARE(failed.count(), 2);
    QVERIFY(failed.first().at(1).toString().contains("Connect to a server"));
  }

  void workflowsAndVerificationReadRows() {
    ResourcePickerController controller;
    QSignalSpy cleared(&controller, &ResourcePickerController::cleared);
    controller.setServices(rows_, call());
    QCOMPARE(cleared.count(), 1);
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
