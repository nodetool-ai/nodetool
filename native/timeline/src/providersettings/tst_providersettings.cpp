#include "ProviderSettings.h"
#include "TimelineProviderSource.h"
#include "server/ServerSource.h"
#include "server/TimelineAssetCacheContext.h"
#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"
#include <QtTest>
#include <QQmlEngine>
#include <QScopeGuard>
#include <QSemaphore>
#include "../../tests/TestHttpServer.h"
#include <QFile>
#include <QJsonDocument>
#include <QMutex>
#include <QMutexLocker>
#include <QTemporaryDir>
#include <QThread>
#include <atomic>

class ProviderSettingsTest : public QObject {
    Q_OBJECT
private:
    static nt::server::SaveTarget target(QString token = "fake-account") { return {QUrl("http://127.0.0.1:12345"), token, {}, {}, "fake-instance"}; }
    struct Fixture {
        QMutex mutex;
        QList<QPair<QString, QJsonObject>> writes, reads;
        bool failSave = false;
        QString validationStatus = "valid";
        bool failValidation = false;
        nt::server::RpcResult call(bool write, const QString& procedure, const QJsonObject& input) {
            QMutexLocker lock(&mutex);
            if (write) { writes.append({procedure, input}); }
            else { reads.append({procedure, input}); }
            if (procedure == "settings.list") {
                return {QJsonObject{{"settings", QJsonArray{
                    QJsonObject{{"env_var", "FAKE_KEY"}, {"group", "Fake"}, {"is_secret", true}, {"value", "****"}},
                    QJsonObject{{"env_var", "FAKE_URL"}, {"group", "Fake"}, {"is_secret", false}, {"value", "http://old"}},
                    QJsonObject{{"env_var", "OTHER_KEY"}, {"group", "Other"}, {"is_secret", true}, {"value", "****"}}
                }}}, {}};
            }
            if (procedure == "settings.secrets.list") { return {QJsonObject{{"secrets", QJsonArray{QJsonObject{{"id", "012345678901234567890123456789ab"}, {"key", "FAKE_KEY"}, {"is_configured", true}}, QJsonObject{{"key", "OTHER_KEY"}, {"is_configured", true}}}}}, {}}; }
            if (procedure == "settings.providerCatalog") { return {QJsonArray{QJsonObject{{"provider", "fake"}, {"name", "Fake"}, {"configured", true}, {"keys", QJsonArray{"FAKE_KEY", "FAKE_URL"}}}, QJsonObject{{"provider", "other"}, {"name", "Other"}, {"configured", false}, {"keys", QJsonArray{"OTHER_KEY"}}}}, {}}; }
            if (procedure == "models.llmByProvider") { return {QJsonArray{QJsonObject{{"id", "fake-server-model"}}}, {}}; }
            if (procedure == "models.providers") { return {QJsonArray{QJsonObject{{"provider", "fake"}}}, {}}; }
            if ((procedure == "settings.update" || procedure == "settings.secrets.upsert") && failSave) { return {{}, {"fake-secret-should-never-appear", "FAILED", {}, 500}}; }
            if (procedure == "settings.secrets.validate" && failValidation) { return {{}, {"fake-key-in-error", "UNAUTHORIZED", {}, 401}}; }
            if (procedure == "settings.secrets.validate") { return {QJsonObject{{"status", validationStatus}, {"message", "fake-secret-should-never-appear"}}, {}}; }
            return {QJsonObject{}, {}};
        }
    };
    static void load(TimelineProviderSource& source, ProviderSettings& settings, Fixture& fixture) {
        settings.setSource(&source);
        source.setTargetForTest(target());
        source.setCallForTest([&fixture](bool write, const QString& procedure, const QJsonObject& input) { return fixture.call(write, procedure, input); });
        settings.reload();
    }
private slots:
    void authenticatedTransportAndIdentity() {
        TestHttpServer server;
        Fixture fixture;
        const auto envelope = [](const QJsonValue& data) { return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson(QJsonDocument::Compact); };
        server.setJson([&](const QByteArray& path, const QUrl&) {
            return envelope(fixture.call(false, QString::fromLatin1(path.mid(6)), {}).data);
        });
        server.setPost([&](const QByteArray& path, const QByteArray& body) {
            return envelope(fixture.call(true, QString::fromLatin1(path.mid(6)), QJsonDocument::fromJson(body).object()).data);
        });
        server.setInstanceSecret("expected-test-instance");
        server.setFile("/ready", ServedFile("{}"));
        TimelineProviderSource source;
        ProviderSettings settings;
        settings.setSource(&source);
        source.setTargetForTest({server.base(), "fake-auth-token", {}, {}, "expected-test-instance"});
        settings.reload(); QTRY_VERIFY(!settings.busy()); QTRY_COMPARE(settings.fields().size(), 2);
        settings.draft("FAKE_KEY", "fake-scoped-test-key"); settings.save(); QTRY_VERIFY(!settings.busy()); QTRY_VERIFY(!settings.dirty());
        QCOMPARE(server.countRequests("POST", "/trpc/settings.secrets.upsert"), 1);
        bool sawWrite = false;
        for (const auto& req : server.requests()) {
            if (req.target.startsWith("/trpc/")) { QCOMPARE(req.headers.value("authorization"), QByteArray("Bearer fake-auth-token")); }
            QVERIFY(!req.target.contains("fake-scoped-test-key"));
            if (req.method == "POST") { sawWrite = true; QVERIFY(req.body.contains("fake-scoped-test-key")); }
            QVERIFY(!req.target.startsWith("/trpc/settings.secrets.get"));
        }
        QVERIFY(sawWrite);
        server.clearRequests();
        source.setTargetForTest({server.base(), "fake-auth-token", {}, {}, "wrong-instance"});
        settings.reload(); QTRY_VERIFY(!settings.busy());
        QVERIFY(settings.message().contains("identity check failed"));
        QCOMPARE(server.countRequests("POST", "/trpc/settings.secrets.upsert"), 0);
        QCOMPARE(server.countRequests("POST", "/trpc/settings.update"), 0);
        for (const auto& req : server.requests()) { QVERIFY(!req.body.contains("another-fake-key")); }
    }
    void staleAccountCompletion_data() {
        QTest::addColumn<QString>("scope");
        QTest::newRow("account") << QString("account");
        QTest::newRow("server") << QString("server");
        QTest::newRow("instance") << QString("instance");
    }
    void staleAccountCompletion() {
        QFETCH(QString, scope);
        Fixture fixture; TimelineProviderSource source; ProviderSettings settings; load(source, settings, fixture); QTRY_VERIFY(!settings.busy());
        QSemaphore entered, release;
        std::atomic_bool completed{false};
        source.setCallForTest([&](bool, const QString&, const QJsonObject&) {
            entered.release(); release.acquire();
            completed.store(true);
            return nt::server::RpcResult{QJsonObject{{"status", "valid"}}, {}};
        });
        settings.test("FAKE_KEY"); QVERIFY(entered.tryAcquire(1, 2000));
        auto switched = target();
        if (scope == "account") { switched.token = "another-fake-account"; }
        else if (scope == "server") { switched.server = QUrl("http://127.0.0.1:12346"); }
        else { switched.expectedInstance = "another-instance"; }
        source.setTargetForTest(switched);
        QVERIFY(settings.fields().isEmpty()); QVERIFY(!settings.dirty()); QVERIFY(!settings.busy());
        release.release(); QTRY_VERIFY(completed.load()); QVERIFY(settings.testMessage().isEmpty()); QVERIFY(settings.fields().isEmpty());
    }
    void localDatastoreModeWithoutServer() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        {
            QFile db(dir.filePath("nodetool.sqlite3"));
            QVERIFY(db.open(QIODevice::WriteOnly));
        }
        nt::server::LocalHostOptions opts;
        opts.owner = nodetool::app::LocalOwner::InProcess;
        const QByteArray utf8 = dir.path().toUtf8();
        opts.dataDir = std::filesystem::path(
            std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
        opts.memorySettings = nodetool::settings::memoryStore();
        opts.secretItems = nodetool::secrets::memoryItems();
        opts.knownSecretNames = {"OPENAI_API_KEY"};
        opts.secretChecker = [](std::string, std::string value) -> nodetool::Op<nodetool::SecretCheck> {
            nodetool::Completion<nodetool::SecretCheck> done;
            auto op = done.operation();
            done.complete(nodetool::SecretCheck{
                value == "sk-local-valid" ? nodetool::SecretCheck::Status::Valid : nodetool::SecretCheck::Status::Invalid,
                {}});
            return op;
        };
        auto opened = nt::server::TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();

        TimelineProviderSource source;
        ProviderSettings settings;
        settings.setSource(&source);
        source.setHostForTest(host);
        settings.reload();
        QTRY_VERIFY(!settings.busy());
        QTRY_COMPARE(settings.groups(), QStringList{"OpenAI"});
        QCOMPARE(settings.fields().size(), 1);
        QVERIFY(!settings.fields().first().toMap().value("configured").toBool());
        QVERIFY(!settings.fields().first().toMap().value("removable").toBool());

        settings.draft("OPENAI_API_KEY", "sk-local-valid");
        QVERIFY(settings.dirty());
        settings.save();
        QTRY_VERIFY(!settings.busy());
        QTRY_VERIFY(!settings.dirty());
        QTRY_VERIFY(settings.fields().first().toMap().value("configured").toBool());
        QVERIFY(settings.fields().first().toMap().value("removable").toBool());
        QCOMPARE(settings.fields().first().toMap().value("value").toString(), QString{});

        settings.test("OPENAI_API_KEY");
        QTRY_VERIFY(!settings.busy());
        QCOMPARE(settings.testMessage(), QString("Credential accepted."));

        settings.remove("OPENAI_API_KEY");
        QTRY_VERIFY(!settings.busy());
        QTRY_VERIFY(!settings.fields().first().toMap().value("configured").toBool());
        QVERIFY(!settings.fields().first().toMap().value("removable").toBool());
    }

    void remoteSwitchNotPinnedToStartupHost() {
        QTemporaryDir cacheDir;
        QVERIFY(cacheDir.isValid());
        TestHttpServer serverA;
        TestHttpServer serverB;
        const auto envelope = [](const QJsonValue& data) {
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson(QJsonDocument::Compact);
        };
        const auto wireServer = [&envelope](TestHttpServer& srv, const QString& label) {
            srv.setJson([label, &envelope](const QByteArray& path, const QUrl&) {
                if (path == "/trpc/settings.list") {
                    return envelope(QJsonObject{{"settings", QJsonArray{QJsonObject{
                        {"env_var", label + "_KEY"}, {"group", label}, {"is_secret", true}, {"value", "****"}}}}});
                }
                if (path == "/trpc/settings.secrets.list") {
                    return envelope(QJsonObject{{"secrets", QJsonArray{QJsonObject{
                        {"id", "11111111111111111111111111111111"}, {"key", label + "_KEY"}, {"is_configured", true}}}}});
                }
                if (path == "/trpc/settings.providerCatalog") {
                    return envelope(QJsonArray{QJsonObject{
                        {"provider", label.toLower()}, {"name", label}, {"configured", true},
                        {"keys", QJsonArray{label + "_KEY"}}}});
                }
                return envelope(QJsonObject{});
            });
        };
        wireServer(serverA, QStringLiteral("Alpha"));
        wireServer(serverB, QStringLiteral("Beta"));

        nt::server::RemoteHostOptions optsA;
        optsA.baseUrl = serverA.base();
        optsA.token = QStringLiteral("tok-a");
        optsA.cacheRoot = cacheDir.path();
        auto openedA = nt::server::TimelineHost::openRemote(std::move(optsA));
        QVERIFY2(openedA.has_value(), openedA ? "" : openedA.error().message.c_str());
        auto hostA = std::move(openedA).value();

        const auto cleanup = qScopeGuard([&] {
            nt::server::clearActiveServerTarget();
            nt::server::clearActiveTimelineHost();
            (void)hostA->shutdown();
        });

        nt::server::setActiveTimelineHost(hostA);
        nt::server::setActiveServerTarget(serverA.base(), QStringLiteral("tl-a"), QStringLiteral("tok-a"),
                                          cacheDir.path());

        QQmlEngine engine;
        nt::server::TimelineAssetCacheContext::install(engine, nt::server::AssetCacheRoot(cacheDir.path()));
        nt::server::installTimelineHost(engine, hostA);

        // MediaHost in remote mode must NOT be pinned to hostA when target switches to serverB.
        const auto mediaBefore = nt::server::mediaHost(&engine)();
        QCOMPARE(mediaBefore, hostA->media());

        TimelineProviderSource source;
        ProviderSettings settings;
        settings.setSource(&source);
        QQmlEngine::setContextForObject(&source, engine.rootContext());
        settings.reload();
        QTRY_VERIFY(!settings.busy());
        QTRY_COMPARE(settings.groups(), QStringList{"Alpha"});
        settings.draft("Alpha_KEY", "unsaved-a");
        QVERIFY(settings.dirty());

        // Switch target in-place to Server B while startup hostA is still installed.
        nt::server::setActiveServerTarget(serverB.base(), QStringLiteral("tl-b"), QStringLiteral("tok-b"),
                                          cacheDir.path());
        const auto mediaAfter = nt::server::mediaHost(&engine)();
        QVERIFY(mediaAfter != nullptr);
        QVERIFY(mediaAfter != hostA->media());

        // ProviderSettings detects the target switch, invalidates cached drafts, and reloads from Server B.
        settings.reload();
        QTRY_VERIFY(!settings.busy());
        QVERIFY(!settings.dirty());
        QTRY_COMPARE(settings.groups(), QStringList{"Beta"});
        QVERIFY(serverB.countRequests("GET", "/trpc/settings.list") >= 1);
    }

    void higgsfieldRequiresBothKeyIdAndKeySecret() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        {
            QFile db(dir.filePath("nodetool.sqlite3"));
            QVERIFY(db.open(QIODevice::WriteOnly));
        }
        nt::server::LocalHostOptions opts;
        opts.owner = nodetool::app::LocalOwner::InProcess;
        const QByteArray utf8 = dir.path().toUtf8();
        opts.dataDir = std::filesystem::path(
            std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
        opts.memorySettings = nodetool::settings::memoryStore();
        opts.secretItems = nodetool::secrets::memoryItems();
        auto opened = nt::server::TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto cleanup = qScopeGuard([&] { (void)host->shutdown(); });

        TimelineProviderSource source;
        ProviderSettings settings;
        settings.setSource(&source);
        source.setHostForTest(host);
        settings.reload();
        QTRY_VERIFY(!settings.busy());
        QVERIFY(settings.groups().contains(QStringLiteral("Higgsfield")));
        settings.selectGroup(QStringLiteral("Higgsfield"));

        QStringList fieldKeys;
        for (const auto& f : settings.fields()) {
            fieldKeys << f.toMap().value("key").toString();
        }
        QVERIFY(fieldKeys.contains(QStringLiteral("HIGGSFIELD_API_KEY_ID")));
        QVERIFY(fieldKeys.contains(QStringLiteral("HIGGSFIELD_API_KEY_SECRET")));
        QVERIFY(!fieldKeys.contains(QStringLiteral("HIGGSFIELD_API_KEY")));

        const auto higgsfieldConfigured = [&]() {
            for (const auto& p : settings.providers()) {
                const auto map = p.toMap();
                if (map.value("provider").toString() == u"higgsfield") {
                    return map.value("configured").toBool();
                }
            }
            return false;
        };
        QVERIFY(!higgsfieldConfigured());

        // Setting ONLY HIGGSFIELD_API_KEY_ID must NOT mark Higgsfield configured.
        settings.draft("HIGGSFIELD_API_KEY_ID", "hf-id-123");
        settings.save();
        QTRY_VERIFY(!settings.busy());
        QTRY_VERIFY(!settings.dirty());
        QVERIFY(!higgsfieldConfigured());

        // Setting BOTH HIGGSFIELD_API_KEY_ID and HIGGSFIELD_API_KEY_SECRET marks Higgsfield configured.
        settings.draft("HIGGSFIELD_API_KEY_SECRET", "hf-sec-456");
        settings.save();
        QTRY_VERIFY(!settings.busy());
        QTRY_VERIFY(!settings.dirty());
        QTRY_VERIFY(higgsfieldConfigured());
    }

    void localUnavailableKeychainSurfacesPersistenceError() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        {
            QFile db(dir.filePath("nodetool.sqlite3"));
            QVERIFY(db.open(QIODevice::WriteOnly));
        }
        nt::server::LocalHostOptions opts;
        opts.owner = nodetool::app::LocalOwner::InProcess;
        const QByteArray utf8 = dir.path().toUtf8();
        opts.dataDir = std::filesystem::path(
            std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
        opts.memorySettings = nodetool::settings::memoryStore();
        opts.keychainFactory = []() -> std::shared_ptr<nodetool::SecretItems> { return nullptr; };
        auto opened = nt::server::TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto cleanup = qScopeGuard([&] { (void)host->shutdown(); });

        TimelineProviderSource source;
        ProviderSettings settings;
        settings.setSource(&source);
        source.setHostForTest(host);
        settings.reload();
        QTRY_VERIFY(!settings.busy());
        QVERIFY2(settings.message().contains(QStringLiteral("keychain"), Qt::CaseInsensitive),
                 qPrintable(settings.message()));
    }
};
QTEST_GUILESS_MAIN(ProviderSettingsTest)
#include "tst_providersettings.moc"
