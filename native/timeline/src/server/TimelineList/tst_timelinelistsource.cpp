#include "server/ServerSource.h"
#include "server/TimelineList/TimelineLaunch.h"
#include <QProcess>
#include <QScopeGuard>
#include "TestHttpServer.h"

#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QUrlQuery>
#include <QtTest>
#include <array>

namespace {
constexpr auto DOCUMENT = R"({"id":"label-cut","name":"Label cut","fps":30,"width":1920,"height":1080,"tracks":[],"clips":[]})";

void serveTimeline(TestHttpServer& server) {
    server.setJson([](const QByteArray&, const QUrl&) {
        return QByteArray("{\"result\":{\"data\":") + DOCUMENT + "}}";
    });
}
}

class TestTimelineListSource : public QObject {
    Q_OBJECT
private slots:
    void initTestCase() {
        QVERIFY(m_cache.isValid());
        m_oldCache = qgetenv("NODETOOL_TIMELINE_CACHE_DIR");
        m_oldToken = qgetenv("NODETOOL_API_TOKEN");
        m_oldInstance = qgetenv("NODETOOL_TIMELINE_EXPECT_INSTANCE");
        qputenv("NODETOOL_TIMELINE_CACHE_DIR", m_cache.path().toUtf8());
        qputenv("NODETOOL_API_TOKEN", "label-token");
        qputenv("NODETOOL_TIMELINE_EXPECT_INSTANCE", "label-instance");
    }

    void switchLaunchPreservesExplicitToken_data() {
        QTest::addColumn<bool>("unset");
        QTest::newRow("inherited-token") << false;
        QTest::newRow("unset-token") << true;
    }
    void switchLaunchPreservesExplicitToken() {
        QFETCH(bool, unset);
        const auto originalToken = qgetenv("NODETOOL_API_TOKEN");
        const auto restore = qScopeGuard([&] { qputenv("NODETOOL_API_TOKEN", originalToken); });
        if (unset) {
            qunsetenv("NODETOOL_API_TOKEN");
        }
        const auto parentToken = qgetenv("NODETOOL_API_TOKEN");
        const nt::server::SaveTarget target{QUrl("http://localhost:17863"), "explicit-token", "next", {}, {}};
        QProcess child;
        child.setProcessEnvironment(nt::server::timelineLaunchEnvironment(target));
        QCOMPARE(child.processEnvironment().value("NODETOOL_API_TOKEN"), QString("explicit-token"));
        QCOMPARE(qgetenv("NODETOOL_API_TOKEN"), parentToken);
    }

    void localFileWithHash() {
        const auto path = m_cache.filePath("local#timeline=cut.json");
        QFile file(path);
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(DOCUMENT);
        file.close();
        const auto loaded = nt::server::loadTimelineSource(path, nt::server::AssetCacheRoot(m_cache.path()));
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        QCOMPARE(loaded.timeline->name, std::string("Label cut"));
        QVERIFY(!nt::server::serverSaveTarget());
    }

    void malformedLabels_data() {
        QTest::addColumn<QString>("suffix");
        QTest::newRow("empty-id") << QStringLiteral("#timeline=");
        QTest::newRow("extra-key") << QStringLiteral("#timeline=cut&other=value");
        QTest::newRow("duplicate-key") << QStringLiteral("#timeline=cut&timeline=other");
        QTest::newRow("wrong-key") << QStringLiteral("#other=cut");
        QTest::newRow("ftp") << QStringLiteral("ftp://127.0.0.1:1#timeline=cut");
        QTest::newRow("missing-host") << QStringLiteral("http:///path#timeline=cut");
    }

    void malformedLabels() {
        QFETCH(QString, suffix);
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        QVERIFY(server.base().port() != 7777);
        const auto source = suffix.startsWith('#') ? server.base().toString() + suffix : suffix;
        const auto loaded = nt::server::loadTimelineSource(source, nt::server::AssetCacheRoot(m_cache.path()));
        QVERIFY(!loaded.timeline);
        QVERIFY2(loaded.error.startsWith("cannot open "), qPrintable(loaded.error));
        QVERIFY(server.requests().empty());
        QVERIFY(!nt::server::serverSaveTarget());
    }

    void labelSaveTarget() {
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        QVERIFY(server.base().port() != 7777);
        serveTimeline(server);
        const auto loaded = runOnTestWorker([&] {
            return nt::server::loadTimelineSource(server.base().toString() + "#timeline=label-cut", nt::server::AssetCacheRoot(m_cache.path()));
        });
        const auto target = nt::server::serverSaveTarget();
        QVERIFY(target.has_value());
        QCOMPARE(target->server, server.base());
        QCOMPARE(target->timelineId, QString("label-cut"));
        QCOMPARE(target->token, QString("label-token"));
        QCOMPARE(target->expectedInstance, QString("label-instance"));
        QVERIFY(target->backupDir.startsWith(m_cache.path() + '/'));
        QVERIFY(target->backupDir.endsWith("/timelines"));
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        // Media of a server timeline is read from the same server, with its
        // token and instance. Its files go to the injected cache root.
        const auto media = nt::server::mediaSource();
        QVERIFY(media.has_value());
        QCOMPARE(media->server, server.base());
        QCOMPARE(media->token, QString("label-token"));
        QCOMPARE(media->expectedInstance, QString("label-instance"));
        QVERIFY(!media->authorizer);
    }

    void labelOpenAndReport() {
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        QVERIFY(server.base().port() != 7777);
        serveTimeline(server);
        const auto loaded = runOnTestWorker([&] {
            return nt::server::loadTimelineSource(server.base().toString() + "/path#timeline=label-cut", nt::server::AssetCacheRoot(m_cache.path()));
        });
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        QCOMPARE(loaded.timeline->id, std::string("label-cut"));
        const auto target = nt::server::serverSaveTarget();
        QVERIFY(target.has_value());
        QCOMPARE(target->server.path(), QString("/path"));
        QVERIFY(QFile::exists(QDir(target->backupDir).filePath("label-cut.json")));
        QFile report(QDir(target->backupDir).filePath("label-cut.report.json"));
        QVERIFY(report.open(QIODevice::ReadOnly));
        const auto json = QJsonDocument::fromJson(report.readAll()).object();
        QCOMPARE(json.value("source").toObject().value("timelineId").toString(), QString("label-cut"));
        QCOMPARE(server.countRequests("GET", "/trpc/timeline.get"), 1);
        const auto request = server.requests().front();
        QCOMPARE(request.headers.value("authorization"), QByteArray("Bearer label-token"));
        const auto input = QUrlQuery(QUrl(QString::fromLatin1(request.target))).queryItemValue("input", QUrl::FullyDecoded);
        QCOMPARE(QJsonDocument::fromJson(input.toUtf8()).object().value("id").toString(), QString("label-cut"));
    }

    void differentLabelOverridesServerArgs() {
        TestHttpServer original;
        TestHttpServer selected;
        QVERIFY(original.base().port() > 0);
        QVERIFY(selected.base().port() > 0);
        QVERIFY(original.base().port() != 7777);
        QVERIFY(selected.base().port() != 7777);
        serveTimeline(original);
        serveTimeline(selected);
        QByteArray program("test"), serverFlag("--server"), serverUrl(original.base().toEncoded());
        QByteArray timelineFlag("--timeline"), id("original"), tokenFlag("--token"), token("explicit-token");
        QByteArray cacheFlag("--cache-dir"), cache(m_cache.filePath("explicit").toUtf8());
        QByteArray reportFlag("--loader-report"), reportPath(m_cache.filePath("explicit-report.json").toUtf8());
        std::array<char*, 12> argv = {program.data(), serverFlag.data(), serverUrl.data(), timelineFlag.data(), id.data(),
                        tokenFlag.data(), token.data(), cacheFlag.data(), cache.data(),
                        reportFlag.data(), reportPath.data(), nullptr};
        int argc = static_cast<int>(argv.size() - 1);
        QCOMPARE(nt::server::takeServerArgs(argc, argv.data()), 0);
        QCOMPARE(argc, 2);
        const auto commandLineLabel = QString::fromUtf8(argv[1]);
        const auto explicitOpen = runOnTestWorker([&] {
            return nt::server::loadTimelineSource(QString::fromUtf8(argv[1]), nt::server::AssetCacheRoot(QString::fromUtf8(cache)));
        });
        QVERIFY2(explicitOpen.timeline.has_value(), qPrintable(explicitOpen.error));
        const auto explicitTarget = nt::server::serverSaveTarget();
        QVERIFY(explicitTarget.has_value());
        QCOMPARE(explicitTarget->token, QString("explicit-token"));
        QVERIFY(explicitTarget->backupDir.startsWith(QString::fromUtf8(cache) + '/'));
        const auto loaded = runOnTestWorker([&] {
            return nt::server::loadTimelineSource(selected.base().toString() + "#timeline=chosen", nt::server::AssetCacheRoot(m_cache.path()));
        });
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        QCOMPARE(QString::fromUtf8(argv[1]), commandLineLabel);
        const auto target = nt::server::serverSaveTarget();
        QVERIFY(target.has_value());
        QCOMPARE(target->server, selected.base());
        QCOMPARE(target->timelineId, QString("chosen"));
        QCOMPARE(target->token, QString("label-token"));
        QVERIFY(!target->backupDir.startsWith(QString::fromUtf8(cache) + '/'));
        QVERIFY(target->backupDir.startsWith(m_cache.path() + '/'));
        QFile report(QString::fromUtf8(reportPath));
        QVERIFY(report.open(QIODevice::ReadOnly));
        const auto json = QJsonDocument::fromJson(report.readAll()).object();
        QCOMPARE(json.value("source").toObject().value("timelineId").toString(), QString("original"));
        QCOMPARE(original.countRequests("GET", "/trpc/timeline.get"), 1);
        QCOMPARE(selected.countRequests("GET", "/trpc/timeline.get"), 1);
    }

    // A cloud timeline names its server and id. It has no server save
    // target: its edits go to the drafts, not to timeline.update.
    void cloudServerArgs() {
        QByteArray program("test"), serverFlag("--cloud-server"), serverUrl("https://cloud.example");
        QByteArray timelineFlag("--cloud-timeline"), id("t1"), roleFlag("--cloud-role"), role("editor");
        std::array<char*, 8> argv = {program.data(), serverFlag.data(), serverUrl.data(), timelineFlag.data(),
                                     id.data(), roleFlag.data(), role.data(), nullptr};
        int argc = static_cast<int>(argv.size() - 1);
        QCOMPARE(nt::server::takeServerArgs(argc, argv.data()), 0);
        QCOMPARE(argc, 2);
        QCOMPARE(QString::fromUtf8(argv[1]), QString("https://cloud.example#cloud_timeline=t1"));
        const auto cloud = nt::server::cloudTimelineSource();
        QVERIFY(cloud.has_value());
        QCOMPARE(cloud->origin, QUrl("https://cloud.example"));
        QCOMPARE(cloud->timelineId, QString("t1"));
        QCOMPARE(cloud->role, QString("editor"));
        QVERIFY(!nt::server::timelineCacheDirectory().isEmpty());
        QVERIFY(!nt::server::serverSaveTarget().has_value());

        // Takes and mattes of a cloud timeline are read from the cloud
        // server, each request asking the account for its credential.
        int authorized = 0;
        nt::server::setCloudToken("account-token", [&authorized](std::stop_token) {
            ++authorized;
            return nt::server::RpcAuthorization{QStringLiteral("fresh-token"), {}};
        });
        const auto media = nt::server::mediaSource();
        QVERIFY(media.has_value());
        QCOMPARE(media->server, QUrl("https://cloud.example"));
        QCOMPARE(media->token, QString("account-token"));
        QVERIFY(media->expectedInstance.isEmpty());
        QVERIFY(media->authorizer);
        QCOMPARE(media->authorizer({}).token, QString("fresh-token"));
        QCOMPARE(authorized, 1);
        QVERIFY(media->client(1000) != nullptr);

        // The local server's token is never sent to the cloud, and the
        // account's token never goes to a plain HTTP address.
        QByteArray tokenFlag("--token"), token("local-token"), plain("http://cloud.example");
        std::array<char*, 8> withToken = {program.data(), serverFlag.data(), serverUrl.data(), timelineFlag.data(),
                                          id.data(), tokenFlag.data(), token.data(), nullptr};
        argc = static_cast<int>(withToken.size() - 1);
        QCOMPARE(nt::server::takeServerArgs(argc, withToken.data()), 2);
        std::array<char*, 6> http = {program.data(), serverFlag.data(), plain.data(), timelineFlag.data(), id.data(),
                                     nullptr};
        argc = static_cast<int>(http.size() - 1);
        QCOMPARE(nt::server::takeServerArgs(argc, http.data()), 2);
    }

    // F27: clearActiveServerTarget clears CLI --server --timeline args as well as loadedSource.
    void clearActiveServerTargetClearsCliArgs() {
        nt::server::clearActiveServerTarget();
        const auto cleanup = qScopeGuard([] { nt::server::clearActiveServerTarget(); });
        QByteArray program("test"), serverFlag("--server"), serverUrl("http://127.0.0.1:17899");
        QByteArray timelineFlag("--timeline"), id("cli-timeline");
        std::array<char*, 6> argv = {program.data(), serverFlag.data(), serverUrl.data(),
                                     timelineFlag.data(), id.data(), nullptr};
        int argc = static_cast<int>(argv.size() - 1);
        QCOMPARE(nt::server::takeServerArgs(argc, argv.data()), 0);
        const auto initial = nt::server::serverSaveTarget();
        QVERIFY(initial.has_value());
        QCOMPARE(initial->timelineId, QString("cli-timeline"));

        nt::server::clearActiveServerTarget();
        QVERIFY(!nt::server::serverSaveTarget().has_value());
        QVERIFY(!nt::server::mediaSource().has_value());

        nt::server::setActiveServerTarget(QUrl("http://127.0.0.1:17899"), QStringLiteral("cli-timeline"), {},
                                          m_cache.path());
        const auto reopened = nt::server::serverSaveTarget();
        QVERIFY(reopened.has_value());
        QCOMPARE(reopened->timelineId, QString("cli-timeline"));
    }

    void cleanupTestCase() {
        const auto restore = [](const char* name, const QByteArray& value) {
            if (value.isNull()) {
                qunsetenv(name);
            } else {
                qputenv(name, value);
            }
        };
        restore("NODETOOL_TIMELINE_CACHE_DIR", m_oldCache);
        restore("NODETOOL_API_TOKEN", m_oldToken);
        restore("NODETOOL_TIMELINE_EXPECT_INSTANCE", m_oldInstance);
    }

private:
    QTemporaryDir m_cache;
    QByteArray m_oldCache, m_oldToken, m_oldInstance;
};

QTEST_GUILESS_MAIN(TestTimelineListSource)
#include "tst_timelinelistsource.moc"
