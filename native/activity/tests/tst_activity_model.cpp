#include "ActivityModel.h"
#include "ActivityRows.h"
#include "FakeActivitySource.h"

#include <QAbstractItemModelTester>
#include <QSignalSpy>
#include <QtTest>
#include <memory>

class TestActivityModel : public QObject {
    Q_OBJECT
private:
    static QString idAt(const ActivityModel& model, int row) {
        return model.data(model.index(row), ActivityModel::IdRole).toString();
    }
private slots:
    void mergesSourcesInOrderAndFilters() {
        FakeActivitySource local;
        FakeActivitySource server;
        ActivityModel model;
        QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);
        local.rowsValue = {FakeActivitySource::row("render", "Local", "running", true)};
        server.rowsValue = {FakeActivitySource::row("job", "Server job", "failed", false),
            FakeActivitySource::row("generation", "Generation", "completed", false)};
        model.setSources({&local, &server});
        QCOMPARE(model.count(), 3);
        QCOMPARE(model.totalCount(), 3);
        QCOMPARE(idAt(model, 0), QString("render"));
        QCOMPARE(idAt(model, 1), QString("job"));
        QVERIFY(model.data(model.index(0), ActivityModel::RunningRole).toBool());
        QVERIFY(model.data(model.index(1), ActivityModel::FailedRole).toBool());
        QVERIFY(model.data(model.index(2), ActivityModel::SucceededRole).toBool());
        QCOMPARE(model.data(model.index(0), ActivityModel::StatusLabelRole).toString(), QString("Running"));
        model.setFilterState("Active");
        QCOMPARE(model.count(), 1);
        QCOMPARE(idAt(model, 0), QString("render"));
        model.setFilterState("Failures");
        QCOMPARE(model.count(), 1);
        QCOMPARE(idAt(model, 0), QString("job"));
        QCOMPARE(model.totalCount(), 3);
        model.setFilterState("All");
        model.setSearchText("  GENERATION ");
        QCOMPARE(model.count(), 1);
        QCOMPARE(idAt(model, 0), QString("generation"));
        model.clearFilters();
        QCOMPARE(model.count(), 3);
        QCOMPARE(model.searchText(), QString());
    }
    void sameRowsUpdateInPlace() {
        FakeActivitySource source;
        source.rowsValue = {FakeActivitySource::row("a", "Local", "running", true)};
        ActivityModel model;
        model.setSources({&source});
        QSignalSpy resets(&model, &QAbstractItemModel::modelReset);
        QSignalSpy updates(&model, &QAbstractItemModel::dataChanged);
        source.rowsValue = {FakeActivitySource::row("a", "Local", "completed", false)};
        source.update();
        QCOMPARE(resets.count(), 0);
        QCOMPARE(updates.count(), 1);
        QVERIFY(model.data(model.index(0), ActivityModel::SucceededRole).toBool());
        source.rowsValue.append(FakeActivitySource::row("b", "Local", "running", true));
        source.update();
        QCOMPARE(resets.count(), 1);
        QCOMPARE(model.count(), 2);
    }
    void routesActionsToTheOwningSource() {
        FakeActivitySource local;
        FakeActivitySource server;
        local.rowsValue = {FakeActivitySource::row("same-id", "Local", "running", true)};
        server.rowsValue = {FakeActivitySource::row("same-id", "Generation", "running", true),
            FakeActivitySource::row("done", "Generation", "completed", false)};
        server.hasMoreValue = true;
        ActivityModel model;
        model.setSources({&local, &server});
        model.cancel(1);
        QCOMPARE(server.cancelled, QStringList{"same-id"});
        QCOMPARE(server.cancelledSources, QStringList{"Generation"});
        QVERIFY(local.cancelled.isEmpty());
        model.cancel(0);
        QCOMPARE(local.cancelled, QStringList{"same-id"});
        model.cancel(2);
        model.cancel(7);
        QCOMPARE(server.cancelled.size(), 1);
        model.refresh();
        QCOMPARE(local.refreshes, 1);
        QCOMPARE(server.refreshes, 1);
        model.loadMore();
        QCOMPARE(local.loads, 0);
        QCOMPARE(server.loads, 1);
        QVERIFY(model.hasMore());
    }
    void cancellationNeedsAnIdleConnectedSource() {
        FakeActivitySource server;
        server.rowsValue = {FakeActivitySource::row("job", "Server job", "running", true)};
        ActivityModel model;
        model.setSources({&server});
        QVERIFY(model.data(model.index(0), ActivityModel::CancelEnabledRole).toBool());
        server.busyValue = true;
        server.update();
        QVERIFY(!model.data(model.index(0), ActivityModel::CancelEnabledRole).toBool());
        QCOMPARE(model.data(model.index(0), ActivityModel::CancelReasonRole).toString(), QString("Wait for the refresh to finish."));
        server.busyValue = false;
        server.connectedValue = false;
        server.update();
        QVERIFY(!model.data(model.index(0), ActivityModel::CancelEnabledRole).toBool());
        QCOMPARE(model.data(model.index(0), ActivityModel::CancelReasonRole).toString(), QString("Reconnect to the server to cancel this job."));
    }
    void summaryAndActivePropagation() {
        FakeActivitySource local;
        FakeActivitySource server;
        server.scopeValue = "Project p";
        server.lastUpdatedValue = "2026-10-30T12:00:00Z";
        local.lastUpdatedValue = "2026-10-29T12:00:00Z";
        server.errorValue = "Offline";
        local.errorValue = "History unreadable";
        ActivityModel model;
        model.setSources({&local, &server});
        QCOMPARE(model.scopeLabel(), QString("Project p"));
        QCOMPARE(model.lastUpdated(), QString("2026-10-30T12:00:00Z"));
        QCOMPARE(model.error(), QString("History unreadable\nOffline"));
        QVERIFY(model.retryable());
        server.busyValue = true;
        local.errorValue.clear();
        server.update();
        QVERIFY(model.busy());
        QVERIFY(!model.retryable());
        QVERIFY(!server.active());
        model.setActive(true);
        QVERIFY(local.active());
        QVERIFY(server.active());
        FakeActivitySource late;
        model.setSources({&local, &server, &late});
        QVERIFY(late.active());
    }
    void destroyedSourceDropsOut() {
        auto source = std::make_unique<FakeActivitySource>();
        source->rowsValue = {FakeActivitySource::row("a", "Local", "running", true)};
        ActivityModel model;
        model.setSources({source.get()});
        QCOMPARE(model.count(), 1);
        source.reset();
        QCOMPARE(model.count(), 0);
        QVERIFY(model.sources().isEmpty());
        model.cancel(0);
    }
    void clockFormatsLocalTime() {
        QCOMPARE(ActivityModel::clock({}), QString());
        QCOMPARE(ActivityModel::clock("not a time"), QString("not a time"));
        const auto now = QDateTime::currentDateTimeUtc();
        QCOMPARE(ActivityModel::clock(now.toString(Qt::ISODate)), now.toLocalTime().toString("HH:mm:ss"));
        QCOMPARE(ActivityModel::clock("2020-01-02T03:04:05.678Z"),
            QDateTime::fromString("2020-01-02T03:04:05.678Z", Qt::ISODateWithMs).toLocalTime().toString("d MMM HH:mm"));
    }
    void serverRecordRows() {
        auto job = nodetool::activity::jobRow(QJsonObject{{"id", "0123456789abcdef0123456789abcdef"}, {"status", "running"}, {"cost", 0}});
        QCOMPARE(job.value("source").toString(), QString("Server job"));
        QCOMPARE(job.value("cost").toString(), QString("0 (currency not reported)"));
        QVERIFY(job.value("cancellable").toBool());
        QCOMPARE(nodetool::activity::jobRow(QJsonObject{{"cost", -1}}).value("cost").toString(), QString("Not reported"));
        auto generation = nodetool::activity::generationRow({{"generation_id", "full-id"}, {"status", "running"}, {"cost", 2.4},
            {"currency", "EUR"}, {"quantity", 3}, {"billing_unit", "seconds"}, {"price_source", "provider_reported"},
            {"can_cancel", true}, {"cancellation_requested", true}, {"provider_status", "queued"}});
        QCOMPARE(generation.value("cost").toString(), QString("2.4 EUR (provider_reported) · 3 seconds"));
        QVERIFY(!generation.value("cancellable").toBool());
        QCOMPARE(generation.value("detail").toString(), QString("provider status: queued\nCancellation requested"));
        nodetool::rows::Asset asset;
        asset.id = "proxy";
        asset.name = "Video";
        asset.proxy_status = nodetool::protocol::assets::VideoProxyStatus::Failed;
        const auto proxy = nodetool::activity::proxyRow(asset);
        QCOMPARE(proxy.value("status").toString(), QString("failed"));
        QVERIFY(!proxy.value("cancellable").toBool());
    }
};
QTEST_MAIN(TestActivityModel)
#include "tst_activity_model.moc"
