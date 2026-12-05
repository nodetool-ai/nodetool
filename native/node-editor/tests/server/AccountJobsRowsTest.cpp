// AccountJobs over nodetool_rows_fake (A2 of the node editor migration).
#include "server/AccountJobs.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QSignalSpy>
#include <QtTest>

using namespace nodetool::node_editor;
namespace rows = nodetool::rows;

class AccountJobsRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;
  QStringList mutations_;

  AccountJobs::Mutate mutate() {
    return [this](const QString &procedure, const QJsonObject &) {
      mutations_.append(procedure);
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      completion.complete(QJsonValue(QJsonObject{{"status", "cancelled"}}));
      return op;
    };
  }

private slots:
  void init() {
    mutations_.clear();
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Job, rows::Kind::Asset, rows::Kind::Workflow};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
    server_->put(rows::Kind::Job, "j1", R"({"id":"j1","user_id":"u1","job_type":"workflow","status":"completed","workflow_id":"wf1"})");
    server_->put(rows::Kind::Job, "j2", R"({"id":"j2","user_id":"u1","job_type":"workflow","status":"running","workflow_id":"wf1","name":"Named"})");
    server_->put(rows::Kind::Workflow, "wf1", R"({"id":"wf1","access":"private","name":"Upscale"})");
    server_->put(rows::Kind::Asset, "out", R"({"id":"out","user_id":"u1","name":"out.png","content_type":"image/png","created_at":"2026-01-01T00:00:00Z","job_id":"j1"})");
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
  }

  void jobsNamesAndOutputsLoadThroughRows() {
    AccountJobs jobs;
    jobs.setRows(rows_, mutate());
    jobs.refresh();
    QTRY_COMPARE(jobs.typedRows().size(), 2);
    QVERIFY(jobs.error().isEmpty());
    QTRY_VERIFY(!jobs.typedOutputs("j1").isEmpty());
    QCOMPARE(jobs.typedOutputs("j1").first().id, QString("out"));
    QTRY_VERIFY(std::any_of(jobs.typedRows().cbegin(), jobs.typedRows().cend(), [](const auto &row) { return row.id == "j1" && row.name == "Upscale"; }));
  }

  void cancelUsesTheInjectedMutation() {
    AccountJobs jobs;
    jobs.setRows(rows_, mutate());
    QSignalSpy cancelled(&jobs, &AccountJobs::cancelled);
    jobs.cancel("j2");
    QTRY_COMPARE(cancelled.size(), 1);
    QCOMPARE(cancelled.first().at(1).toString(), QString("cancelled"));
    QCOMPARE(mutations_, QStringList{"jobs.cancel"});
    QVERIFY(!jobs.stopping("j2"));
  }

  void manyPendingCancelsAllDeliver() {
    std::vector<nodetool::Completion<QJsonValue>> held;
    AccountJobs jobs;
    jobs.setRows(rows_, [&held](const QString &, const QJsonObject &) {
      held.emplace_back();
      return held.back().operation();
    });
    QSignalSpy cancelled(&jobs, &AccountJobs::cancelled);
    for (int i = 0; i < 80; ++i) { jobs.cancel(QStringLiteral("job%1").arg(i)); }
    for (auto &completion : held) { completion.complete(QJsonValue(QJsonObject{{"status", "cancelled"}})); }
    QTRY_COMPARE(cancelled.size(), 80);
  }

  void cancelWithoutAMutationFails() {
    AccountJobs jobs;
    jobs.setRows(rows_, {});
    QSignalSpy errors(&jobs, &AccountJobs::errorOccurred);
    jobs.cancel("j2");
    QCOMPARE(errors.size(), 1);
    QVERIFY(!jobs.stopping("j2"));
  }

  void refreshWithoutAHostRunsOnArrival() {
    AccountJobs jobs;
    jobs.refresh();
    QVERIFY(jobs.typedRows().isEmpty());
    jobs.setRows(rows_, mutate());
    QTRY_COMPARE(jobs.typedRows().size(), 2);
  }

  void signedOutOnTheSameHostIsKeptWithoutARetry() {
    server_->failNext(nodetool::Errc::SignedOut);
    AccountJobs jobs;
    jobs.setRows(rows_, mutate());
    jobs.refresh();
    QTRY_VERIFY(!jobs.error().isEmpty());
    QTest::qWait(50);
    QCOMPARE(server_->reads(), std::size_t{1});
  }

  void jobWatchEventsRefreshTheList() {
    AccountJobs jobs;
    jobs.setRows(rows_, mutate());
    jobs.refresh();
    QTRY_COMPARE(jobs.typedRows().size(), 2);
    QTRY_VERIFY(!jobs.typedOutputs("j1").isEmpty());
    QTRY_VERIFY(std::any_of(jobs.typedRows().cbegin(), jobs.typedRows().cend(), [](const auto &row) { return row.name == "Upscale"; }));
    const auto before = server_->reads();
    server_->put(rows::Kind::Job, "j3", R"({"id":"j3","user_id":"u1","job_type":"workflow","status":"running","workflow_id":"wf1","name":"Third"})");
    // A burst of events is debounced into one jobs.list.
    for (int i = 0; i < 5; ++i) {
      server_->publish(rows::RowEvent{rows::Kind::Job, "j3", rows::ChangeEvent::Created, {}, {}});
    }
    QTRY_COMPARE(jobs.typedRows().size(), 3);
    QCOMPARE(server_->reads() - before, std::size_t{1});
    // An event of another kind does not refresh: the resync after it is the
    // only read that follows.
    server_->publish(rows::RowEvent{rows::Kind::Asset, "out", rows::ChangeEvent::Updated, {}, {}});
    server_->remove(rows::Kind::Job, "j2");
    server_->publish(rows::RowEvent{rows::Kind::Job, {}, rows::ChangeEvent::Resync, {}, {}});
    QTRY_COMPARE(jobs.typedRows().size(), 2);
    QCOMPARE(server_->reads() - before, std::size_t{2});
  }

  void everyTabsFeedIsWatched() {
    // A second tab with the same credentials opens its own Rows. Closing it
    // keeps the first tab's feed watched.
    auto server2 = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Job, rows::Kind::Asset, rows::Kind::Workflow};
    std::shared_ptr<rows::Rows> rows2 = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake2", server2}, grants);
    server2->put(rows::Kind::Job, "k1", R"({"id":"k1","user_id":"u1","job_type":"workflow","status":"running","name":"Other"})");
    AccountJobs jobs;
    jobs.setRows(rows_, mutate());
    jobs.setRows(rows2, mutate());
    jobs.refresh();
    QTRY_COMPARE(jobs.typedRows().size(), 1);
    // An event on the older tab's feed refreshes through the newest Rows.
    const auto newest = server2->reads();
    server_->publish(rows::RowEvent{rows::Kind::Job, {}, rows::ChangeEvent::Resync, {}, {}});
    QTRY_VERIFY(server2->reads() > newest);
    // The newest tab closes: the older feed still refreshes, now through its own Rows.
    (void)rows2->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows2.reset();
    server_->publish(rows::RowEvent{rows::Kind::Job, {}, rows::ChangeEvent::Resync, {}, {}});
    QTRY_COMPARE(jobs.typedRows().size(), 2);
  }

  void failWaitingFailsOnlyWithoutALiveHost() {
    AccountJobs jobs;
    QSignalSpy changed(&jobs, &AccountJobs::changed);
    jobs.failWaiting("nothing waits");
    QVERIFY(jobs.error().isEmpty());
    jobs.refresh();
    jobs.failWaiting("Server connection failed");
    QCOMPARE(jobs.error(), QString("Server connection failed"));
    // The failed refresh no longer waits: a host arriving later does not list.
    jobs.setRows(rows_, mutate());
    QTest::qWait(20);
    QCOMPARE(server_->reads(), std::size_t{0});
    // With a live host, another tab's failed open changes nothing.
    jobs.refresh();
    QTRY_COMPARE(jobs.typedRows().size(), 2);
    const auto emitted = changed.size();
    jobs.failWaiting("other tab failed");
    QVERIFY(jobs.error().isEmpty());
    QCOMPARE(changed.size(), emitted);
  }

  void aListLostWithItsHostRunsOnTheNewest() {
    auto serverA = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Job, rows::Kind::Asset, rows::Kind::Workflow};
    std::shared_ptr<rows::Rows> rowsA = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fakeA", serverA}, grants);
    AccountJobs jobs;
    jobs.setRows(rowsA, mutate());
    serverA->failNext(nodetool::Errc::Cancelled);
    serverA->hold(true);
    jobs.refresh();
    QTRY_VERIFY(serverA->reading());
    // Another tab's host arrives, then the first request fails as cancelled:
    // its own host was replaced, so the list runs again on the newest.
    jobs.setRows(rows_, mutate());
    serverA->hold(false);
    QTRY_COMPARE(jobs.typedRows().size(), 2);
    QVERIFY(jobs.error().isEmpty());
    (void)rowsA->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
  }

  void listErrorIsKept() {
    server_->failNext(nodetool::Errc::Offline);
    AccountJobs jobs;
    jobs.setRows(rows_, mutate());
    jobs.refresh();
    QTRY_VERIFY(!jobs.error().isEmpty());
  }
};

QTEST_GUILESS_MAIN(AccountJobsRowsTest)
#include "AccountJobsRowsTest.moc"
