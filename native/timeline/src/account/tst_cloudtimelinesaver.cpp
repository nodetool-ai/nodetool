#include "account/CloudTimelineSaver.h"
#include "model/TimelineModel.h"
#include "nodetool/account/account_session.h"
#include "nodetool/account/cloud_drafts.h"
#include "nodetool/account/net_http_transport.h"
#include "nodetool/account/session_record.h"
#include "nodetool/account/storage.h"
#include "TestHttpServer.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QTemporaryDir>
#include <QTest>

#include <atomic>
#include <memory>
#include <string>
#include <thread>
#include <utility>

namespace {

namespace accountlib = nodetool::account;

class StubTokenEndpoint final : public accountlib::TokenEndpoint {
public:
    accountlib::TokenResult exchangeCode(const accountlib::CodeExchange&) override {
        return {.status = accountlib::TokenStatus::Offline};
    }
    accountlib::TokenResult refresh(std::string_view) override {
        return {.status = accountlib::TokenStatus::Offline};
    }
    accountlib::EndSessionStatus endSession(std::string_view) override {
        return accountlib::EndSessionStatus::Ended;
    }
};

class StubCloudTransport final : public accountlib::HttpTransport {
public:
    accountlib::HttpResponse send(const accountlib::HttpRequest&) override {
        return {.status = 200, .body = R"({"result":{"data":{"updatedAt":"2026-10-01T00:00:00.000Z"}}})"};
    }
};

}  // namespace

class CloudTimelineSaverNetTest : public QObject {
    Q_OBJECT

private slots:
    void localDraftStoreUsesNetHttpTransportOverLoopback() {
        TestHttpServer localServer;
        QByteArray receivedBody;
        localServer.setJson([](const QByteArray&, const QUrl&) {
            return QByteArray(R"({"result":{"data":{"draft":null}}})");
        });
        localServer.setPost([&receivedBody](const QByteArray&, const QByteArray& body) {
            receivedBody = body;
            return QByteArray(R"({"result":{"data":{"draft_id":"draft-net-1"}}})");
        });

        auto store = accountlib::makeLocalServerDraftStore(
            std::make_unique<accountlib::NetHttpTransport>(),
            localServer.base().toString(QUrl::StripTrailingSlash).toStdString(),
            {{"Authorization", "Bearer local-net-token"}});

        const accountlib::CloudDocumentKey key{
            .serverKey = "0123456789abcdef",
            .accountId = "acct-1",
            .kind = "timeline",
            .documentId = "tl-1",
        };

        // NetHttpTransport::send() blocks on a worker thread while TestHttpServer
        // runs on the Qt event loop thread.
        accountlib::DraftLoad loaded;
        std::optional<std::string> draftId;
        std::atomic<bool> done{false};
        std::thread worker([&] {
            loaded = store->load(key);
            draftId = store->put(key, {.updatedAt = "u0", .contentHash = "h0"}, R"({"fps":30})");
            done.store(true, std::memory_order_release);
        });
        QTRY_VERIFY_WITH_TIMEOUT(done.load(std::memory_order_acquire), 5000);
        worker.join();

        QVERIFY(loaded.ok);
        QVERIFY(!loaded.draft.has_value());
        QCOMPARE(localServer.countRequests("GET", "/trpc/cloudLocal.drafts.get"), 1);

        QVERIFY(draftId.has_value());
        QCOMPARE(draftId.value_or(std::string{}), std::string("draft-net-1"));
        QCOMPARE(localServer.countRequests("POST", "/trpc/cloudLocal.drafts.put"), 1);
        QVERIFY(!receivedBody.isEmpty());
    }

    void cloudTimelineSaverOpensAgainstLoopbackDraftServerWithNetHttpTransport() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());

        TestHttpServer localServer;
        localServer.setJson([](const QByteArray&, const QUrl&) {
            return QByteArray(R"({"result":{"data":{"draft":null}}})");
        });
        localServer.setPost([](const QByteArray&, const QByteArray&) {
            return QByteArray(R"({"result":{"data":{"draft_id":"draft-1"}}})");
        });

        accountlib::MemorySecretStore secrets;
        StubTokenEndpoint tokens;
        accountlib::AccountSessionOptions sessionOpts;
        sessionOpts.dataDir = dir.path().toStdString();
        sessionOpts.serverOrigin = "https://cloud.example";
        sessionOpts.userId = "user-1";
        sessionOpts.nowMs = [] { return int64_t{1'700'000'000'000}; };

        // Seed a signed-in record so AccountSession is Ready without network OAuth.
        accountlib::SessionRecord rec;
        rec.state = accountlib::SessionState::SignedIn;
        rec.generation = 1;
        rec.accessToken = "cloud-access-token";
        rec.refreshToken = "cloud-refresh-token";
        rec.accessExpiresAtMs = 1'700'003'600'000;
        rec.sessionId = "sess-1";
        rec.userId = "user-1";
        rec.displayName = "Test User";
        QVERIFY(accountlib::writeSessionRecord(
            secrets, accountlib::keychainAccount("https://cloud.example", "user-1"), rec));
        const auto acctDir = accountlib::accountDir(sessionOpts.dataDir, "https://cloud.example", "user-1");
        QVERIFY(QDir().mkpath(QString::fromStdString(acctDir.string())));
        QFile genFile(QString::fromStdString((acctDir / "session.gen").string()));
        QVERIFY(genFile.open(QIODevice::WriteOnly | QIODevice::Truncate));
        QCOMPARE(genFile.write("1\n"), 2);
        genFile.close();

        auto session = std::make_shared<accountlib::AccountSession>(secrets, tokens, sessionOpts);
        QCOMPARE(session->credentialForRequest().status, accountlib::CredentialStatus::Ready);

        TimelineModel model;
        nt::account::CloudTimelineOptions opts;
        opts.origin = QUrl(QStringLiteral("https://cloud.example"));
        opts.timelineId = QStringLiteral("tl-cloud-1");
        opts.role = QStringLiteral("owner");
        opts.localServer = localServer.base();
        opts.localToken = QStringLiteral("local-token");
        opts.cacheRoot = nt::server::AssetCacheRoot(dir.path());
        opts.accessToken = QStringLiteral("cloud-access-token");
        // Leave opts.draftStore unset so CloudTimelineSaver uses its default NetHttpTransport.
        opts.transport = [] { return std::make_unique<StubCloudTransport>(); };

        nt::account::CloudTimelineSaver saver(model, session, std::move(opts));
        QVERIFY(saver.document() != nullptr);
        QTRY_VERIFY_WITH_TIMEOUT(localServer.countRequests("GET", "/trpc/cloudLocal.drafts.get") >= 1, 5000);
        QVERIFY(saver.error().isEmpty());
    }
};

QTEST_MAIN(CloudTimelineSaverNetTest)
#include "tst_cloudtimelinesaver.moc"
