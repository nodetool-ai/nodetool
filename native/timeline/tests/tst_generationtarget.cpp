#include "TestHttpServer.h"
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
    void cleanup() {
        nt::server::clearActiveTimelineHost();
        nt::server::clearActiveServerTarget();
    }

    void preservesDocumentBytesOnTheWire() {
        TestHttpServer http;
        const QByteArray document = R"({"z":1e-7,"seed":9007199254740993,"a":true})";
        const QByteArray response = R"({"result":{"data":{"id":"b","updatedAt":"r","document":)" + document + "}}}";
        http.setJson([response](const QByteArray&, const QUrl&) { return response; });
        http.setPost([response](const QByteArray&, const QByteArray&) { return response; });
        nt::server::SaveTarget target;
        target.server = http.base();
        const auto result = runOnTestWorker([target] {
            nt::server::TargetClient client(target);
            const auto loaded = client.query("storyboards.get", {{"id", "b"}});
            if (!loaded.ok()) { return loaded; }
            return client.mutate("storyboards.update", {{"id", "b"}, {"baseUpdatedAt", "r"},
                                 {"document", loaded.data.toObject().value("document")}}, 0, loaded.documentJson);
        });
        QVERIFY2(result.ok(), qPrintable(result.describe()));
        QCOMPARE(result.documentJson, document);
        const auto requests = http.requests();
        QVERIFY(!requests.empty());
        QCOMPARE(requests.back().method, QByteArrayLiteral("POST"));
        QCOMPARE(nt::qtjson::jsonAt(requests.back().body, {"document"}), document);
        const auto invalid = nt::server::detail::parseTrpcDataString(R"({"document":{"seed":18446744073709551615}})");
        QCOMPARE(invalid.error.code, QStringLiteral("INVALID_JSON"));
    }

    void borrowsOnlyTheMatchingRemoteHost() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QUrl server(QStringLiteral("http://127.0.0.1:7777"));
        nt::server::RemoteHostOptions opts;
        opts.baseUrl = server;
        opts.token = QStringLiteral("active");
        opts.expectedInstance = qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE");
        auto opened = nt::server::TimelineHost::openRemote(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        nt::server::setActiveTimelineHost(host);
        nt::server::setActiveServerTarget(server, "seq", "active", dir.path());
        const auto matching = nt::server::remoteGenerationTarget();
        QVERIFY(matching && matching->host == host);
        nt::server::setActiveServerTarget(server, "seq", "different", dir.path());
        const auto changed = nt::server::remoteGenerationTarget();
        QVERIFY(changed && !changed->host);
        nt::server::clearActiveTimelineHost();
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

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
        QVERIFY(!nt::server::remoteGenerationTarget());
        const auto unscoped = nt::server::generationTarget();
        if (!unscoped) {
            QFAIL("Expected an unscoped generation target");
        }
        QCOMPARE(unscoped->host, localHost);
        QVERIFY(unscoped->backupDir.contains(nt::server::localAutosaveSubdir(*localHost)));
        const auto unguarded = runOnTestWorker([unscoped] {
            nt::server::TargetClient client(*unscoped);
            return client.mutate("assets.update", {{"id", "asset"}, {"metadata", QJsonObject{}}});
        });
        QCOMPARE(unguarded.error.code, QStringLiteral("BAD_REQUEST"));
        // In-process local host (without daemon) reports an explicit refusal for sidecar calls.
        QVERIFY(!nt::server::localGenerationRefusal(*local).isEmpty());

        nt::server::clearActiveTimelineHost();
        nt::server::clearActiveServerTarget();
        QCOMPARE(localHost->shutdown(), nodetool::ShutdownStatus::Complete);
    }
};

QTEST_GUILESS_MAIN(TestGenerationTarget)
#include "tst_generationtarget.moc"
