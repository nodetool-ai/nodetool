// EditorRpc and EditorHost against the window tests' loopback fake (risk R2 of
// docs/plans/native-apps/node-editor-migration.md): the same fake that
// answers Qt's client must answer the session's libcurl client.
#include "host/EditorHost.h"
#include "host/EditorRpc.h"
#include "properties/ResourcePickerController.h"
#include "../ui/FakeRunServer.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/net/egress.h>
#include <nodetool/qt/receiver.h>

#include <QTcpServer>
#include <QThread>
#include <atomic>
#include <QTcpSocket>

#include <QElapsedTimer>
#include <QFile>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QTest>

#include <memory>
#include <optional>

using nodetool::node_editor::EditorHost;
using nodetool::node_editor::EditorRpc;

namespace {

// Waits on the test thread for `op`, while the fake answers on the same thread.
template <class T> nodetool::Result<T> await(QObject *context, nodetool::Op<T> op, int timeoutMs = 10000) {
    auto receiver = nodetool::qt::Receiver::create(context);
    std::optional<nodetool::Result<T>> out;
    auto task = std::move(op).then(receiver, [&out](nodetool::Result<T> result) { out.emplace(std::move(result)); });
    QElapsedTimer timer;
    timer.start();
    while (!out && timer.elapsed() < timeoutMs) {
        QCoreApplication::processEvents(QEventLoop::AllEvents, 20);
    }
    if (!out) {
        return nodetool::Error{nodetool::Errc::Timeout, "test wait timed out", {}};
    }
    return std::move(*out);
}

std::shared_ptr<EditorHost> openHost(QObject *context, const QUrl &url, const QString &token = {}) {
    auto opened = await(context, EditorHost::openAsync({url, token, QStringLiteral("1")}));
    if (!opened) {
        qWarning("open failed: %s", opened.error().message.c_str());
        return {};
    }
    return std::move(opened).value();
}

// Answers every connection with `reply` and keeps the request bytes.
class RawServer final : public QObject {
public:
    explicit RawServer(QByteArray reply) : m_reply(std::move(reply)) {
        connect(&m_server, &QTcpServer::newConnection, this, [this] {
            while (auto *socket = m_server.nextPendingConnection()) {
                ++connections;
                connect(socket, &QTcpSocket::readyRead, socket, [this, socket] {
                    received += socket->readAll();
                    if (received.contains("\r\n\r\n")) {
                        socket->write(m_reply);
                        socket->disconnectFromHost();
                    }
                });
            }
        });
        m_server.listen(QHostAddress::LocalHost);
    }
    QUrl url(const QString &scheme = QStringLiteral("http")) const {
        return QUrl(QStringLiteral("%1://127.0.0.1:%2/file.json").arg(scheme).arg(m_server.serverPort()));
    }
    QByteArray received;
    int connections = 0;

private:
    QTcpServer m_server;
    QByteArray m_reply;
};

QByteArray httpReply(const QByteArray &status, const QByteArray &body, const QByteArray &extra = {}) {
    return "HTTP/1.1 " + status + "\r\nContent-Length: " + QByteArray::number(body.size()) + "\r\n" + extra +
           "Connection: close\r\n\r\n" + body;
}

} // namespace

class EditorRpcTest final : public QObject {
    Q_OBJECT

private slots:
    void aJobStartedOnAHostWorkerRunsInline() {
        // A host dropped on a worker thread shuts down there, never touching the application object.
        std::atomic<bool> inline_ = false;
        std::atomic<bool> done = false;
        nodetool::app::detail::runOffUiThread([&] {
            const auto outer = QThread::currentThread();
            nodetool::app::detail::runOffUiThread([&] { inline_ = QThread::currentThread() == outer; });
            done = true;
        });
        QTRY_VERIFY(done.load());
        QVERIFY(inline_.load());
    }
    void multipartFilenameDropsHeaderBreakers() {
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("a\r\nX-Evil: 1\"\\b.png")),
                 QByteArray("aX-Evil: 1b.png"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("\r\n")), QByteArray("upload"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("photo.png")), QByteArray("photo.png"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("a\tb\x01" "c\x7f.png")), QByteArray("abc.png"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral(".")), QByteArray("upload"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("..")), QByteArray("upload"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("   ")), QByteArray("upload"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QString()), QByteArray("upload"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("clip \u00e9.png")), QStringLiteral("clip \u00e9.png").toUtf8());
        // The trimmed name is sent, and names of only dots and spaces fall back.
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("  a.png  ")), QByteArray("a.png"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral(". .. .")), QByteArray("upload"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("...")), QByteArray("upload"));
        // An embedded NUL, C1 controls and bidi overrides are dropped.
        QString nul = QStringLiteral("a.png");
        nul.insert(1, QChar(0));
        QCOMPARE(nodetool::node_editor::multipartFilename(nul), QByteArray("a.png"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("a\u0085b\u009f.png")), QByteArray("ab.png"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("x\u202egnp.exe")), QByteArray("xgnp.exe"));
        QCOMPARE(nodetool::node_editor::multipartFilename(QStringLiteral("\u202a\u202d\u2066\u2069b.png")), QByteArray("b.png"));
    }

    void fetchExternalRefusesBadUrls() {
        FakeRunServer server;
        auto host = openHost(this, server.url());
        QVERIFY(host);
        for (const auto &url : {QStringLiteral("http://example.com/a"), QStringLiteral("ftp://example.com/a"),
                                QStringLiteral("https://user:pw@example.com/a"), QStringLiteral("/api/a")}) {
            auto result = await(this, host->rpc().fetchExternal(url, 1024));
            QVERIFY2(!result && result.error().code == nodetool::Errc::Invalid, qPrintable(url));
        }
    }

    void fetchExternalRefusesPrivateAddresses() {
        // The session is loopback with a token, so its own policy would allow 127.0.0.1.
        FakeRunServer server;
        auto host = openHost(this, server.url(), QStringLiteral("secret-token"));
        QVERIFY(host);
        RawServer raw(httpReply("200 OK", "{}"));
        const QStringList urls{raw.url(QStringLiteral("https")).toString(),
                               QStringLiteral("https://localhost:%1/a").arg(raw.url().port()),
                               QStringLiteral("https://169.254.169.254/latest/meta-data"),
                               QStringLiteral("https://10.0.0.1/a"), QStringLiteral("https://[::1]/a")};
        for (const auto &url : urls) {
            auto result = await(this, host->rpc().fetchExternal(url, 1024));
            QVERIFY2(!result && result.error().code == nodetool::Errc::NotGranted, qPrintable(url));
        }
        QCOMPARE(raw.connections, 0);
    }

    void fetchExternalSendsNoCredentials() {
        FakeRunServer server;
        auto host = openHost(this, server.url(), QStringLiteral("secret-token"));
        QVERIFY(host);
        RawServer raw(httpReply("200 OK", "{\"ok\":true}"));
        auto result = await(this, host->rpc().fetchExternalWith(raw.url(), 1024, nodetool::net::EgressPolicy::loopbackOnly()));
        QVERIFY2(result.has_value(), result ? "" : result.error().message.c_str());
        QCOMPARE(result.value(), QByteArray("{\"ok\":true}"));
        const auto request = raw.received.toLower();
        QVERIFY(!request.contains("authorization"));
        QVERIFY(!request.contains("secret-token"));
        QVERIFY(!request.contains("x-user-id"));
        QVERIFY(!request.contains("cookie"));
    }

    void fetchExternalRefusesRedirectsAndLargeBodies() {
        FakeRunServer server;
        auto host = openHost(this, server.url());
        QVERIFY(host);
        // The Location names a live second server, so a followed redirect would reach it.
        RawServer target(httpReply("200 OK", "{}"));
        RawServer redirect(httpReply("302 Found", "", "Location: " + target.url().toString().toUtf8() + "\r\n"));
        auto moved = await(this, host->rpc().fetchExternalWith(redirect.url(), 1024, nodetool::net::EgressPolicy::loopbackOnly()));
        QVERIFY(!moved);
        QCOMPARE(redirect.connections, 1);
        QCOMPARE(target.connections, 0);
        auto unpoliced = await(this, host->rpc().fetchExternalWith(target.url(), 1024, nullptr));
        QVERIFY(!unpoliced && unpoliced.error().code == nodetool::Errc::Invalid);
        QCOMPARE(target.connections, 0);
        for (const qsizetype limit : {qsizetype(0), qsizetype(-1)}) {
            auto unlimited = await(this, host->rpc().fetchExternalWith(target.url(), limit, nodetool::net::EgressPolicy::loopbackOnly()));
            QVERIFY(!unlimited && unlimited.error().code == nodetool::Errc::Invalid);
        }
        QCOMPARE(target.connections, 0);
        RawServer large(httpReply("200 OK", QByteArray(4096, 'x')));
        auto big = await(this, host->rpc().fetchExternalWith(large.url(), 1024, nodetool::net::EgressPolicy::loopbackOnly()));
        QVERIFY(!big);
    }

    void queryReturnsTrpcData() {
        FakeRunServer server;
        server.secrets = QJsonArray{QJsonObject{{"key", "OPENAI_API_KEY"}}};
        auto host = openHost(this, server.url());
        QVERIFY(host);
        auto result = await(this, host->rpc().query("settings.secrets.list", QJsonObject{{"limit", 5}}));
        QVERIFY2(result.has_value(), result ? "" : result.error().message.c_str());
        QCOMPARE(result.value().toObject()["secrets"].toArray().first().toObject()["key"].toString(),
                 QStringLiteral("OPENAI_API_KEY"));
    }

    void restGetAndPost() {
        FakeRunServer server;
        server.metadata = QJsonArray{QJsonObject{{"node_type", "nodetool.text.Concat"}}};
        server.preflight = QJsonObject{{"ok", true}};
        auto host = openHost(this, server.url(), QStringLiteral("secret-token"));
        QVERIFY(host);

        auto metadata = await(this, host->rpc().rest("GET", "/api/nodes/metadata"));
        QVERIFY2(metadata.has_value(), metadata ? "" : metadata.error().message.c_str());
        QCOMPARE(QJsonDocument::fromJson(metadata.value()).object()["nodes"].toArray().size(), 1);

        const QJsonObject body{{"graph", QJsonObject{{"nodes", QJsonArray{}}}}};
        auto preflight = await(this, host->rpc().rest("POST", "/api/sdk/v1/preflight",
                                                      QJsonDocument(body).toJson(QJsonDocument::Compact)));
        QVERIFY2(preflight.has_value(), preflight ? "" : preflight.error().message.c_str());
        QCOMPARE(QJsonDocument::fromJson(preflight.value()).object()["ok"].toBool(), true);
        QCOMPARE(server.preflights.size(), 1);
        QCOMPARE(server.preflights.first(), body);
    }

    void largePostDoesNotStall() {
        // libcurl sends Expect: 100-continue for a large body; the fake answers it.
        FakeRunServer server;
        auto host = openHost(this, server.url());
        QVERIFY(host);
        QJsonObject body{{"pad", QString(qsizetype{64} * 1024, QLatin1Char('x'))}};
        QElapsedTimer timer;
        timer.start();
        auto preflight = await(this, host->rpc().rest("POST", "/api/sdk/v1/preflight",
                                                      QJsonDocument(body).toJson(QJsonDocument::Compact)));
        QVERIFY2(preflight.has_value(), preflight ? "" : preflight.error().message.c_str());
        QCOMPARE(server.preflights.size(), 1);
        QVERIFY2(timer.elapsed() < 900, qPrintable(QString::number(timer.elapsed())));
    }

    void uploadSendsMultipart() {
        FakeRunServer server;
        auto host = openHost(this, server.url());
        QVERIFY(host);
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto path = dir.filePath("clip.png");
        QFile file(path);
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write("png-bytes");
        file.close();
        auto uploaded = await(this, host->rpc().upload("/api/assets", path, QJsonObject{{"name", "clip.png"}}));
        QVERIFY2(uploaded.has_value(), uploaded ? "" : uploaded.error().message.c_str());
        QCOMPARE(server.assetPosts.size(), 1);
        const QByteArray disposition = "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.png\"\r\n";
        QVERIFY2(server.assetPosts.first().contains(disposition), server.assetPosts.first().left(400).constData());
        QVERIFY(server.assetPosts.first().contains("png-bytes"));

        // A file larger than one transfer buffer streams whole, byte for byte.
        const auto bigPath = dir.filePath("big.bin");
        QByteArray big(3 * 1024 * 1024 + 7, '\0');
        for (int i = 0; i < big.size(); ++i) { big[i] = static_cast<char>((static_cast<unsigned>(i) * 31U) & 0xFFU); }
        QFile bigFile(bigPath);
        QVERIFY(bigFile.open(QIODevice::WriteOnly));
        bigFile.write(big);
        bigFile.close();
        auto streamed = await(this, host->rpc().upload("/api/assets", bigPath, QJsonObject{{"name", "big.bin"}}));
        QVERIFY2(streamed.has_value(), streamed ? "" : streamed.error().message.c_str());
        QCOMPARE(server.assetPosts.size(), 2);
        QVERIFY(server.assetPosts.last().contains("\r\n\r\n" + big + "\r\n--nodetool-"));
        QVERIFY(server.assetPosts.last().endsWith("--\r\n"));

        auto missing = await(this, host->rpc().upload("/api/assets", dir.filePath("none.png"), {}));
        QVERIFY(!missing.has_value());
        QCOMPARE(missing.error().code, nodetool::Errc::NotFound);
    }

    // The resource picker's REST branch posts the folder fields as a JSON body through the host.
    void resourcePickerCreatesFolderThroughHost() {
        FakeRunServer server;
        server.assetReply = QJsonObject{{"id", "folder-1"}};
        auto host = openHost(this, server.url());
        QVERIFY(host);
        nodetool::node_editor::ResourcePickerController controller;
        controller.setHost(host);
        QSignalSpy created(&controller, &nodetool::node_editor::ResourcePickerController::folderCreated);
        QSignalSpy failed(&controller, &nodetool::node_editor::ResourcePickerController::failed);
        controller.createFolder("f", "parent-1", "Renders");
        QTRY_COMPARE_WITH_TIMEOUT(created.count() + failed.count(), 1, 10000);
        QCOMPARE(created.count(), 1);
        QCOMPARE(server.assetPosts.size(), 1);
        const auto body = QJsonDocument::fromJson(server.assetPosts.first()).object();
        QCOMPARE(body["parent_id"].toString(), QString("parent-1"));
        QCOMPARE(body["content_type"].toString(), QString("folder"));
        QCOMPARE(body["name"].toString(), QString("Renders"));
    }

    void errorsMapToNodetoolErrors() {
        FakeRunServer server;
        server.workflow = QJsonObject{{"id", "wf-1"}};
        server.saveStatus = 409;
        auto host = openHost(this, server.url());
        QVERIFY(host);
        auto conflict = await(this, host->rpc().mutate("workflows.autosave", QJsonObject{{"id", "wf-1"}}));
        QVERIFY(!conflict.has_value());
        // The fake answers 409 with the tRPC CONFLICT code, as the server does.
        QCOMPARE(conflict.error().code, nodetool::Errc::Conflict);
        QCOMPARE(server.saves, 1);

        auto badInput = await(this, host->rpc().query("workflows.get", QJsonValue(3)));
        QVERIFY(!badInput.has_value());
        QCOMPARE(badInput.error().code, nodetool::Errc::Invalid);

        auto badMethod = await(this, host->rpc().rest("DELETE", "/api/workflows/wf-1"));
        QVERIFY(!badMethod.has_value());
        QCOMPARE(badMethod.error().code, nodetool::Errc::Unsupported);

        QCOMPARE(EditorRpc::httpError(404, {}).code, nodetool::Errc::NotFound);
        QCOMPARE(EditorRpc::httpError(401, {}).code, nodetool::Errc::Unauthorized);
        QVERIFY(EditorRpc::httpError(503, {}).retryable);
    }

    void revokeFailsLaterCalls() {
        FakeRunServer server;
        auto host = openHost(this, server.url(), QStringLiteral("secret-token"));
        QVERIFY(host);
        QVERIFY(!host->revoked());
        host->revoke();
        QVERIFY(host->revoked());
        auto query = await(this, host->rpc().query("settings.secrets.list"));
        QVERIFY(!query.has_value());
        QCOMPARE(query.error().code, nodetool::Errc::SignedOut);
        auto rest = await(this, host->rpc().rest("GET", "/api/nodes/metadata"));
        QVERIFY(!rest.has_value());
        QCOMPARE(rest.error().code, nodetool::Errc::SignedOut);
    }

    void droppingHostDoesNotBlockCaller() {
        FakeRunServer server;
        auto host = openHost(this, server.url());
        QVERIFY(host);
        QVERIFY(host->matches(server.url(), {}, QStringLiteral("1")));
        std::weak_ptr<EditorHost> weak = host;
        auto session = host->session();
        QVERIFY(session);
        session.reset();
        QElapsedTimer timer;
        timer.start();
        host.reset();
        // The deleter hands the shutdown to a helper thread.
        QVERIFY(timer.elapsed() < 50);
        QVERIFY(weak.expired());
    }

    void openRejectsInvalidUrl() {
        auto opened = await(this, EditorHost::openAsync({QUrl(QStringLiteral("not a url")), {}, {}}));
        QVERIFY(!opened.has_value());
    }
};

QTEST_GUILESS_MAIN(EditorRpcTest)
#include "EditorRpcTest.moc"
