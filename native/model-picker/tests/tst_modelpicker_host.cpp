#include "ModelPickerHost.h"

#include <QtEndian>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QTest>

#include <nodetool/net/egress.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#endif

#include <map>
#include <memory>
#include <mutex>
#include <thread>

using nt::modelpicker::Catalog;
using nt::modelpicker::DownloadHandlers;
using nt::modelpicker::DownloadSocket;
using nt::modelpicker::Host;

namespace {

// Answers each call on its own thread, as EditorRpc does.
struct FakeRpc {
    std::map<QString, QJsonValue> replies;
    QStringList calls;
    QList<QJsonValue> inputs;
    QList<nodetool::Completion<QJsonValue>> held;
    bool hold = false;
    Host::Rpc rpc() {
        return [this](const QString& procedure, const QJsonValue& input, bool mutation) {
            calls.append((mutation ? "mutate " : "query ") + procedure);
            inputs.append(input);
            nodetool::Completion<QJsonValue> completion;
            auto op = completion.operation();
            if (hold) {
                held.append(completion);
                return op;
            }
            const auto it = replies.find(procedure);
            std::thread([completion, value = it == replies.end() ? QJsonValue{} : it->second, found = it != replies.end()] {
                if (found) completion.complete(value);
                else completion.complete(nodetool::Error{nodetool::Errc::NotFound, "no such procedure", {}});
            }).join();
            return op;
        };
    }
};

struct FakeSocket final : DownloadSocket {
    std::mutex mutex;
    QStringList sent;
    bool closed = false;
    bool refuse = false;
    nodetool::Result<void> sendText(std::string_view text) override {
        std::lock_guard lock(mutex);
        if (refuse) return nodetool::Error{nodetool::Errc::Offline, "half-open", {}};
        sent.append(QString::fromUtf8(text.data(), static_cast<qsizetype>(text.size())));
        return {};
    }
    void shutdown() override { closed = true; }
};

struct FakeOpener {
    std::shared_ptr<FakeSocket> socket;
    DownloadHandlers handlers;
    int opens = 0;
    nt::modelpicker::OpenDownloadSocket open() {
        return [this](DownloadHandlers h) {
            ++opens;
            handlers = std::move(h);
            socket = std::make_shared<FakeSocket>();
            return socket;
        };
    }
};

QVariantMap hfTarget(const QString& repo) {
    return {{"id", repo}, {"repo_id", repo}, {"model_type", "hf.text_to_image"}};
}

} // namespace

class ModelPickerHostTest : public QObject {
    Q_OBJECT
private slots:
    void init() {
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, m_settings.path());
    }

    void downloadRequestSendsTokenOnlyWhereSafe() {
        const auto https = nt::modelpicker::downloadRequest("https://api.example.com/", "secret", "7");
        QCOMPARE(QString::fromStdString(https.url), QStringLiteral("wss://api.example.com/ws/download"));
        QCOMPARE(https.headers.size(), std::size_t{2});
        QCOMPARE(QString::fromStdString(https.headers[0].value), QStringLiteral("Bearer secret"));
        const auto loopback = nt::modelpicker::downloadRequest("http://127.0.0.1:7777", "secret", "1");
        QCOMPARE(QString::fromStdString(loopback.url), QStringLiteral("ws://127.0.0.1:7777/ws/download"));
        QCOMPARE(QString::fromStdString(loopback.headers[0].name), QStringLiteral("Authorization"));
        const auto remote = nt::modelpicker::downloadRequest("http://example.com", "secret", "1");
        QCOMPARE(remote.headers.size(), std::size_t{1});
        QCOMPARE(QString::fromStdString(remote.headers[0].name), QStringLiteral("x-user-id"));
        QVERIFY(nt::modelpicker::downloadRequest("ftp://example.com", "", "1").url.empty());
    }

    // A token over cleartext ws:// goes only to a loopback address, whatever
    // the loopback name resolves to.
    void cleartextTokenIsPinnedToLoopbackAddresses() {
        const auto named = nt::modelpicker::downloadRequest("http://localhost:7777", "secret", "1");
        QVERIFY(named.egress);
        const auto route = named.egress->classify(named.url);
        sockaddr_in remote{};
        remote.sin_family = AF_INET;
        remote.sin_addr.s_addr = qToBigEndian<quint32>(0x0A000001U);
        QVERIFY(!named.egress->isAddressAllowed(route, reinterpret_cast<const sockaddr*>(&remote)));
        sockaddr_in local{};
        local.sin_family = AF_INET;
        local.sin_addr.s_addr = qToBigEndian<quint32>(0x7F000001U);
        QVERIFY(named.egress->isAddressAllowed(route, reinterpret_cast<const sockaddr*>(&local)));
        QVERIFY(!nt::modelpicker::downloadRequest("https://api.example.com", "secret", "1").egress);
        QVERIFY(!nt::modelpicker::downloadRequest("http://localhost:7777", "", "1").egress);
    }

    void catalogQueriesGoThroughRpc() {
        FakeRpc rpc;
        rpc.replies["models.providers"] = QJsonArray{QJsonObject{{"provider", "alpha"}, {"capabilities", QJsonArray{"generate_message"}}}};
        rpc.replies["models.llmByProvider"] = QJsonArray{QJsonObject{{"id", "m1"}, {"name", "Model 1"}, {"supports_tools", true}}};
        rpc.replies["models.rankedKeys"] = QJsonArray{"alpha:m1"};
        rpc.replies["settings.providerCatalog"] = QJsonArray{};
        Host host;
        auto* catalog = host.catalogFor("language_model", {}, {});
        QCOMPARE(host.catalogFor("language_model", {}, {}), catalog);
        host.configure("server/1", rpc.rpc(), {});
        QVERIFY(host.connected());
        QTRY_VERIFY(catalog->loaded() && !host.loading());
        QCOMPARE(catalog->models().size(), 1);
        QCOMPARE(host.rankedKeys(), QStringList{"alpha:m1"});
        QVERIFY(rpc.calls.contains("query models.providers"));
    }

    void queriesAreCachedAndCoalescedAcrossCatalogs() {
        FakeRpc rpc;
        rpc.replies["models.providers"] = QJsonArray{
            QJsonObject{{"provider", "alpha"}, {"capabilities", QJsonArray{"generate_message", "text_to_image", "upscale_image"}}}};
        rpc.replies["models.imageByProvider"] = QJsonArray{
            QJsonObject{{"id", "img-1"}, {"name", "Img 1"}, {"supported_tasks", QJsonArray{"text_to_image", "upscale"}}}};
        rpc.replies["models.rankedKeys"] = QJsonArray{"alpha:img-1"};
        rpc.replies["settings.providerCatalog"] = QJsonArray{};
        rpc.hold = true;

        Host host;
        host.configure("server/1", rpc.rpc(), {});
        // Two different image catalogs created concurrently coalesce onto one RPC per procedure.
        auto* first = host.catalogFor("image_model", {}, {"text_to_image"});
        auto* second = host.catalogFor("image_model", {}, {"upscale"}, "nodetool.image.Upscale");
        QVERIFY(first != second);
        QCOMPARE(rpc.calls.count("query models.providers"), 1);
        QCOMPARE(rpc.held.size(), 1);

        // Complete models.providers -> both catalogs fan out, still coalesced to one RPC each.
        auto providersCompletion = rpc.held.takeFirst();
        providersCompletion.complete(rpc.replies["models.providers"]);
        QTRY_COMPARE(rpc.calls.count("query models.imageByProvider"), 1);
        QCOMPARE(rpc.calls.count("query settings.providerCatalog"), 1);
        QCOMPARE(rpc.calls.count("query models.rankedKeys"), 1);

        // Complete remaining held RPCs.
        rpc.hold = false;
        while (!rpc.held.isEmpty()) {
            const auto index = rpc.calls.size() - rpc.held.size();
            const auto proc = rpc.calls.at(index).mid(QStringLiteral("query ").size());
            rpc.held.takeFirst().complete(rpc.replies[proc]);
        }
        QTRY_VERIFY(first->loaded() && second->loaded() && !host.loading());
        QCOMPARE(first->models().size(), 1);
        QCOMPARE(second->models().size(), 1);

        // A third catalog with another task filter reuses cached providers and models with zero new RPCs.
        const auto callsBeforeThird = rpc.calls.size();
        auto* third = host.catalogFor("image_model", {"alpha"}, {"text_to_image"});
        QVERIFY(third->loaded() && !third->loading());
        QCOMPARE(third->models().size(), 1);
        QCOMPARE(rpc.calls.size(), callsBeforeThird);

        // Explicit refresh clears the cache, sends refresh=true, and populates the canonical cache key.
        rpc.replies["models.imageByProvider"] = QJsonArray{
            QJsonObject{{"id", "img-1"}, {"name", "Img 1"}, {"supported_tasks", QJsonArray{"text_to_image", "upscale"}}},
            QJsonObject{{"id", "img-2"}, {"name", "Img 2"}, {"supported_tasks", QJsonArray{"text_to_image"}}}};
        first->refresh();
        QTRY_VERIFY(first->loaded() && !first->loading() && first->models().size() == 2);
        QCOMPARE(rpc.calls.count("query models.providers"), 2);
        QCOMPARE(rpc.calls.count("query models.imageByProvider"), 2);
        const auto refreshIndex = rpc.calls.lastIndexOf("query models.imageByProvider");
        QVERIFY(refreshIndex >= 0);
        QCOMPARE(rpc.inputs.at(refreshIndex).toObject().value("refresh").toBool(), true);
        // Subsequent catalog reads the refreshed models from cache with zero new RPCs.
        const auto callsAfterRefresh = rpc.calls.size();
        auto* fourth = host.catalogFor("image_model", {"alpha"}, {"upscale"});
        QVERIFY(fourth->loaded() && !fourth->loading());
        QCOMPARE(rpc.calls.size(), callsAfterRefresh);

        // Failed queries are never cached.
        QString err;
        host.query("models.transient", QJsonObject{}, [&](QJsonValue, QString message) { err = message; });
        QTRY_VERIFY(!err.isEmpty());
        rpc.replies["models.transient"] = QJsonArray{"ok"};
        QJsonValue recovered;
        err.clear();
        host.query("models.transient", QJsonObject{}, [&](QJsonValue value, QString message) {
            recovered = value;
            err = message;
        });
        QTRY_VERIFY(recovered.isArray() && recovered.toArray().size() == 1);
        QVERIFY(err.isEmpty());
    }

    void configureDropsRepliesOfTheOldAccount() {
        FakeRpc rpc;
        rpc.hold = true;
        Host host;
        host.configure("server/a", rpc.rpc(), {});
        bool delivered = false;
        host.query("models.recommended", QJsonObject{}, [&](QJsonValue, QString) { delivered = true; });
        QVERIFY(host.loading());
        host.configure("server/b", rpc.rpc(), {});
        QVERIFY(!host.loading());
        for (const auto& completion : rpc.held) completion.complete(QJsonValue(QJsonArray{}));
        QTest::qWait(20);
        QVERIFY(!delivered);
        host.configure({}, rpc.rpc(), {});
        QVERIFY(!host.connected());
    }

    void downloadSocketLifecycle() {
        FakeRpc rpc;
        FakeOpener opener;
        Host host;
        host.configure("server/1", rpc.rpc(), opener.open());
        startDownload(host, "org/repo");
        QCOMPARE(opener.opens, 1);
        QCOMPARE(host.downloads().value("org/repo").toMap().value("status").toString(), QStringLiteral("pending"));
        QVERIFY(opener.socket->sent.isEmpty());
        std::thread([&] { opener.handlers.onOpen(); }).join();
        QTRY_COMPARE(opener.socket->sent.size(), 1);
        const auto command = QJsonDocument::fromJson(opener.socket->sent[0].toUtf8()).object();
        QCOMPARE(command.value("command").toString(), QStringLiteral("start_download"));
        QCOMPARE(command.value("repo_id").toString(), QStringLiteral("org/repo"));
        QCOMPARE(command.value("scope").toString(), QStringLiteral("local"));
        std::thread([&] {
            opener.handlers.onText(R"({"repo_id":"org/repo","status":"progress","downloaded_bytes":5,"total_bytes":10})");
        }).join();
        QTRY_COMPARE(host.downloads().value("org/repo").toMap().value("status").toString(), QStringLiteral("progress"));
        QCOMPARE(host.downloads().value("org/repo").toMap().value("downloaded_bytes").toDouble(), 5.0);
        // A second start of an active repository sends nothing.
        startDownload(host, "org/repo");
        QCOMPARE(opener.socket->sent.size(), 1);
        cancel(host, "org/repo");
        QCOMPARE(opener.socket->sent.size(), 2);
        QCOMPARE(host.downloads().value("org/repo").toMap().value("status").toString(), QStringLiteral("cancelled"));
        // A cancelled row ignores later frames.
        std::thread([&] { opener.handlers.onText(R"({"repo_id":"org/repo","status":"running"})"); }).join();
        QTest::qWait(20);
        QCOMPARE(host.downloads().value("org/repo").toMap().value("status").toString(), QStringLiteral("cancelled"));
        // A new account drops downloads and shuts the socket down.
        auto old = opener.socket;
        host.configure("server/2", rpc.rpc(), opener.open());
        QVERIFY(old->closed);
        QVERIFY(host.downloads().isEmpty());
    }

    void lostSocketFailsPendingDownloads() {
        FakeRpc rpc;
        FakeOpener opener;
        Host host;
        host.configure("server/1", rpc.rpc(), opener.open());
        startDownload(host, "org/a");
        std::thread([&] { opener.handlers.onClose(); }).join();
        QTRY_COMPARE(host.downloads().value("org/a").toMap().value("status").toString(), QStringLiteral("error"));
        // The next download opens a new socket.
        startDownload(host, "org/b");
        QCOMPARE(opener.opens, 2);
    }

    void unreachableWebSocketFailsTheDownload() {
        FakeRpc rpc;
        Host host;
        host.configure("server/1", rpc.rpc(), [](DownloadHandlers handlers) {
            // Port 1 on loopback refuses the connection.
            return nt::modelpicker::openWebSocket(nt::modelpicker::downloadRequest("http://127.0.0.1:1", "t", "1"), std::move(handlers));
        });
        startDownload(host, "org/repo");
        QTRY_COMPARE_WITH_TIMEOUT(host.downloads().value("org/repo").toMap().value("status").toString(), QStringLiteral("error"), 10000);
    }

    void ollamaPullGoesThroughRpc() {
        FakeRpc rpc;
        rpc.replies["models.pullOllamaModel"] = QJsonObject{{"status", "ok"}};
        FakeOpener opener;
        Host host;
        host.configure("server/1", rpc.rpc(), opener.open());
        auto* catalog = host.catalogFor("language_model", {}, {});
        Q_UNUSED(catalog);
        startDownload(host, "llama3", "llama_model");
        QTRY_COMPARE(host.downloads().value("llama3").toMap().value("status").toString(), QStringLiteral("completed"));
        QVERIFY(rpc.calls.contains("mutate models.pullOllamaModel"));
        QCOMPARE(opener.opens, 0);
    }

    void frameOfADroppedSocketIsIgnored() {
        FakeRpc rpc;
        FakeOpener opener;
        Host host;
        host.configure("server/a", rpc.rpc(), opener.open());
        startDownload(host, "org/repo");
        const auto stale = opener.handlers;
        host.configure("server/b", rpc.rpc(), opener.open());
        startDownload(host, "org/repo");
        std::thread([&] { stale.onText(R"({"repo_id":"org/repo","status":"progress","downloaded_bytes":5})"); }).join();
        QTest::qWait(20);
        QCOMPARE(host.downloads().value("org/repo").toMap().value("status").toString(), QStringLiteral("pending"));
    }

    void refusedSendReopensTheSocket() {
        FakeRpc rpc;
        FakeOpener opener;
        Host host;
        host.configure("server/1", rpc.rpc(), opener.open());
        startDownload(host, "org/a");
        std::thread([&] { opener.handlers.onOpen(); }).join();
        QTRY_COMPARE(opener.socket->sent.size(), 1);
        auto old = opener.socket;
        old->refuse = true;
        startDownload(host, "org/b");
        QCOMPARE(opener.opens, 2);
        QVERIFY(old->closed);
        std::thread([&] { opener.handlers.onOpen(); }).join();
        QTRY_COMPARE(opener.socket->sent.size(), 1);
        QCOMPARE(QJsonDocument::fromJson(opener.socket->sent[0].toUtf8()).object().value("repo_id").toString(), QStringLiteral("org/b"));
    }

    void callbackThatDestroysTheHostIsSafe() {
        FakeRpc rpc;
        auto host = std::make_unique<Host>();
        host->configure("server/1", rpc.rpc(), {});
        bool called = false;
        host->query("models.missing", QJsonObject{}, [&](QJsonValue, QString) {
            called = true;
            host.reset();
        });
        QTRY_VERIFY(called);
        QTest::qWait(20);
    }

private:
    // The catalog's download handler, as a picker row click calls it.
    static void startDownload(Host& host, const QString& repo, const QString& type = "hf.text_to_image") {
        auto* catalog = host.catalogFor("hf.text_to_image", {}, {});
        auto target = hfTarget(repo);
        target.insert("model_type", type);
        catalog->downloadHandler().start(repo, QVariantList{target}, type);
    }
    static void cancel(Host& host, const QString& id) {
        host.catalogFor("hf.text_to_image", {}, {})->downloadHandler().cancel(id);
    }
    QTemporaryDir m_settings;
};

QTEST_GUILESS_MAIN(ModelPickerHostTest)
#include "tst_modelpicker_host.moc"
