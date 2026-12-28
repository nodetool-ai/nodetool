#include "server/GenerationTarget.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <QDir>
#include <QFile>
#include <QTemporaryDir>
#include <QtTest>

#include <filesystem>

class TestGenerationTarget final : public QObject {
    Q_OBJECT
private slots:
    void resolvesFixtureRemoteAndLocalHostModes() {
        // 1. Fixture mode (no active host, no server target) -> nullopt.
        nt::server::clearActiveTimelineHost();
        nt::server::clearActiveServerTarget();
        QVERIFY(!nt::server::generationTarget(QStringLiteral("doc-1")).has_value());

        // 2. Remote server mode -> resolves configured remote SaveTarget.
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        nt::server::setActiveServerTarget(
            QUrl(QStringLiteral("http://127.0.0.1:7777")),
            QStringLiteral("seq-remote"),
            QStringLiteral("tok-remote"),
            dir.filePath(QStringLiteral("cache")));
        const auto remote = nt::server::generationTarget(QStringLiteral("seq-remote"));
        QVERIFY(remote.has_value());
        QVERIFY(!nt::server::isLocalTarget(*remote));
        QCOMPARE(remote->server, QUrl(QStringLiteral("http://127.0.0.1:7777")));
        QCOMPARE(remote->token, QStringLiteral("tok-remote"));
        QVERIFY(nt::server::localGenerationRefusal(*remote).isEmpty());

        // 3. Local in-process host mode -> local target takes precedence over server target.
        {
            QFile dbFile(dir.filePath(QStringLiteral("nodetool.sqlite3")));
            QVERIFY(dbFile.open(QIODevice::WriteOnly | QIODevice::Truncate));
        }
        nt::server::LocalHostOptions opts;
        opts.owner = nodetool::app::LocalOwner::InProcess;
        const QByteArray dirUtf8 = dir.path().toUtf8();
        opts.dataDir = std::filesystem::path(
            std::u8string_view(reinterpret_cast<const char8_t*>(dirUtf8.constData()),
                               static_cast<std::size_t>(dirUtf8.size())));
        opts.userId = "user-local";
        opts.appName = "nodetool-timeline-test";
        auto opened = nt::server::TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        const auto localHost = std::move(opened).value();
        nt::server::setActiveTimelineHost(localHost);

        const auto local = nt::server::generationTarget(QStringLiteral("doc-local"));
        QVERIFY(local.has_value());
        QVERIFY(nt::server::isLocalTarget(*local));
        QCOMPARE(local->timelineId, QStringLiteral("doc-local"));
        QVERIFY(local->server.isEmpty());
        QVERIFY(local->host == localHost);
        // In-process local host (without daemon) reports an explicit refusal for sidecar calls.
        QVERIFY(!nt::server::localGenerationRefusal(*local).isEmpty());

        nt::server::clearActiveTimelineHost();
        nt::server::clearActiveServerTarget();
        QCOMPARE(localHost->shutdown(), nodetool::ShutdownStatus::Complete);
    }
};

QTEST_GUILESS_MAIN(TestGenerationTarget)
#include "tst_generationtarget.moc"
