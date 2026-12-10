// ChildSourceLoader over nodetool_documents_fake and an injected query (A2 of
// the node editor migration).
#include "ui/ChildSourceLoader.h"

#include <nodetool/core/lane.h>
#include <nodetool/documents/fake.h>

#include <QJsonObject>
#include <QtTest>

using namespace nodetool::node_editor;
namespace documents = nodetool::documents;

class ChildSourceLoaderTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<documents::fake::DocumentServer> server_;
  std::shared_ptr<documents::Documents> documents_;
  QStringList queries_;

  ChildSourceLoader::Query query() {
    return [this](const QString &procedure, const QJsonObject &input) {
      queries_.append(procedure);
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      if (input["id"] == "app") { completion.complete(QJsonValue(QJsonObject{{"id", "app"}, {"name", "App"}})); }
      else { completion.complete(QJsonValue(QJsonObject{})); }
      return op;
    };
  }

private slots:
  void init() {
    queries_.clear();
    server_ = std::make_shared<documents::fake::DocumentServer>();
    documents::DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = {documents::DocumentKind::Workflow};
    documents_ = documents::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
    server_->put(documents::DocumentKind::Workflow, "w1", R"({"id":"w1","name":"Child","graph":{"nodes":[],"edges":[]}})");
    server_->put(documents::DocumentKind::Workflow, "broken", R"({"id":"broken","name":"No graph"})");
    server_->put(documents::DocumentKind::Workflow, "local", R"({"role":"owner","workflow":{"id":"local","name":"Local child","graph":{"nodes":[],"edges":[]}}})");
  }
  void cleanup() {
    (void)documents_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    documents_.reset();
  }

  // A load asked for without services runs when they arrive.
  void waitingLoadRunsWhenServicesArrive() {
    ChildSourceLoader loader;
    loader.expectHost(true);
    std::optional<nodetool::Result<QJsonObject>> got;
    loader.workflow("w1", [&](nodetool::Result<QJsonObject> result) { got = std::move(result); });
    QTest::qWait(20);
    QVERIFY(!got);
    loader.setServices(documents_, query());
    QTRY_VERIFY(got.has_value());
    if (!got.has_value()) { return; }
    QVERIFY(got->has_value());
    QCOMPARE(got->value()["name"].toString(), QString("Child"));
  }

  // The local backend's {role, workflow} reply yields the workflow.
  void localEnvelopeIsUnwrapped() {
    ChildSourceLoader loader;
    loader.setServices(documents_, query());
    std::optional<nodetool::Result<QJsonObject>> got;
    loader.workflow("local", [&](nodetool::Result<QJsonObject> result) { got = std::move(result); });
    QTRY_VERIFY(got.has_value());
    if (!got.has_value()) { return; }
    QVERIFY(got->has_value());
    QCOMPARE(got->value()["name"].toString(), QString("Local child"));
  }

  void workflowWithoutGraphOrRowFails() {
    ChildSourceLoader loader;
    loader.setServices(documents_, query());
    std::optional<nodetool::Result<QJsonObject>> broken, missing;
    loader.workflow("broken", [&](nodetool::Result<QJsonObject> result) { broken = std::move(result); });
    loader.workflow("missing", [&](nodetool::Result<QJsonObject> result) { missing = std::move(result); });
    QTRY_VERIFY(broken.has_value() && missing.has_value());
    if (!broken.has_value() || !missing.has_value()) { return; }
    QCOMPARE(broken->error().code, nodetool::Errc::Corrupt);
    QCOMPARE(missing->error().code, nodetool::Errc::NotFound);
  }

  void applicationsGoThroughTheQuery() {
    ChildSourceLoader loader;
    loader.setServices(documents_, query());
    std::optional<nodetool::Result<QJsonObject>> app, gone;
    loader.application("app", [&](nodetool::Result<QJsonObject> result) { app = std::move(result); });
    loader.application("gone", [&](nodetool::Result<QJsonObject> result) { gone = std::move(result); });
    QTRY_VERIFY(app.has_value() && gone.has_value());
    if (!app.has_value() || !gone.has_value()) { return; }
    QCOMPARE(app->value()["name"].toString(), QString("App"));
    QCOMPARE(gone->error().code, nodetool::Errc::NotFound);
    QCOMPARE(queries_, QStringList({"applications.get", "applications.get"}));
  }

  // A host that does not open fails the waiting loads with its reason, once.
  void failedHostFailsWaitingLoads() {
    ChildSourceLoader loader;
    loader.expectHost(true);
    std::optional<nodetool::Result<QJsonObject>> workflow, app;
    loader.workflow("w1", [&](nodetool::Result<QJsonObject> result) { workflow = std::move(result); });
    loader.application("app", [&](nodetool::Result<QJsonObject> result) { app = std::move(result); });
    loader.failWaiting("Server connection failed: refused");
    QVERIFY(workflow.has_value() && app.has_value());
    if (!workflow.has_value() || !app.has_value()) { return; }
    QCOMPARE(workflow->error().code, nodetool::Errc::Offline);
    QCOMPARE(QString::fromStdString(app->error().message), QString("Server connection failed: refused"));
    loader.setServices(documents_, query());
    QTest::qWait(50);
    QVERIFY(queries_.isEmpty());
  }

  // Without a Connect, after a failed host and after a disconnect a load fails at once.
  void loadWithoutComingHostFailsAtOnce() {
    ChildSourceLoader loader;
    std::optional<nodetool::Result<QJsonObject>> before, afterFailure, afterDisconnect, connected;
    loader.workflow("w1", [&](nodetool::Result<QJsonObject> result) { before = std::move(result); });
    QVERIFY(before.has_value());
    if (!before.has_value()) { return; }
    QCOMPARE(before->error().code, nodetool::Errc::Offline);
    QVERIFY(QString::fromStdString(before->error().message).contains("Connect to a server"));
    loader.expectHost(true);
    loader.failWaiting("Server connection failed: refused");
    loader.application("app", [&](nodetool::Result<QJsonObject> result) { afterFailure = std::move(result); });
    QVERIFY(afterFailure.has_value());
    if (!afterFailure.has_value()) { return; }
    QCOMPARE(afterFailure->error().code, nodetool::Errc::Offline);
    loader.expectHost(false);
    loader.workflow("w1", [&](nodetool::Result<QJsonObject> result) { afterDisconnect = std::move(result); });
    QVERIFY(afterDisconnect.has_value());
    loader.expectHost(true);
    loader.workflow("w1", [&](nodetool::Result<QJsonObject> result) { connected = std::move(result); });
    QVERIFY(!connected);
    loader.setServices(documents_, query());
    QTRY_VERIFY(connected.has_value());
    if (!connected.has_value()) { return; }
    QVERIFY(connected->has_value());
  }

  // Services without a query fail an app load instead of calling an empty function.
  void applicationWithoutQueryFails() {
    ChildSourceLoader loader;
    loader.setServices(documents_, {});
    std::optional<nodetool::Result<QJsonObject>> app;
    loader.application("app", [&](nodetool::Result<QJsonObject> result) { app = std::move(result); });
    QVERIFY(app.has_value());
    if (!app.has_value()) { return; }
    QCOMPARE(app->error().code, nodetool::Errc::Unsupported);
  }

  // A null host drops the waiting loads, and a replacement drops those in flight.
  void replacementDropsLoads() {
    ChildSourceLoader loader;
    loader.expectHost(true);
    int calls = 0;
    loader.workflow("w1", [&](nodetool::Result<QJsonObject>) { ++calls; });
    loader.setServices(nullptr, {});
    loader.setServices(documents_, query());
    QTest::qWait(50);
    QCOMPARE(calls, 0);
    loader.workflow("w1", [&](nodetool::Result<QJsonObject>) { ++calls; });
    loader.setServices(documents_, query());
    QTest::qWait(50);
    QCOMPARE(calls, 0);
  }
};

QTEST_GUILESS_MAIN(ChildSourceLoaderTest)
#include "ChildSourceLoaderTest.moc"
