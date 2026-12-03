// Server Documents against a loopback server that answers in the tRPC router's
// wire format, including /ready HMAC-SHA256 instance proof on the same connection.
#include <nodetool/documents/server.h>

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QHostAddress>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMessageAuthenticationCode>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>

#include <atomic>
#include <condition_variable>
#include <cstring>
#include <future>
#include <iostream>
#include <mutex>
#include <string>

using namespace nodetool;
using namespace nodetool::documents;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {

constexpr std::string_view kMutation = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr std::string_view kReplayed = "cccccccccccccccccccccccccccccccc";
constexpr std::string_view kSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

struct SampleDoc {
    std::string raw;
};

Bytes json(const char* text) {
    const auto view = std::as_bytes(std::span(text, std::strlen(text)));
    return Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

std::string textOf(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

} // namespace

template<> struct nodetool::documents::DocumentCodec<SampleDoc> {
    static constexpr DocumentKind kind = DocumentKind::Timeline;
    static Result<SampleDoc> decode(std::span<const std::byte> data) {
        return SampleDoc{std::string(reinterpret_cast<const char*>(data.data()), data.size())};
    }
    static Result<Bytes> encode(const SampleDoc& doc) {
        const auto view = std::as_bytes(std::span(doc.raw));
        return Bytes(std::vector<std::byte>(view.begin(), view.end()));
    }
};

namespace {

struct Answer {
    int status;
    QByteArray body;
};

Answer route(const QByteArray& method, const QByteArray& path, const QJsonObject& input) {
    if (method == "GET" && path == "/trpc/timeline.get") {
        if (input.value("id").toString() == "gone") {
            return {404,
                    R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}})"};
        }
        return {200,
                R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:00.000Z","schemaVersion":2,"fps":30}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.create") {
        return {200,
                R"({"result":{"data":{"id":"new-t","projectId":"p","updatedAt":"2026-12-03T10:00:00.000Z","schemaVersion":1,"name":"Created"}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.delete") {
        return {200, R"({"result":{"data":{"deleted":true}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.update") {
        if (input.value("id").toString() == "gone") {
            return {404,
                    R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404,"path":"timeline.update","apiCode":"NOT_FOUND","zodError":null}}})"};
        }
        if (input.value("id").toString() == "extra") {
            return {400,
                    R"({"error":{"message":"The document has fields the schema does not declare: document.clips[0].extra. Nothing was saved.","code":-32600,"data":{"code":"BAD_REQUEST","httpStatus":400,"path":"timeline.update","apiCode":"UNKNOWN_FIELDS","zodError":null,"unknownFields":["document.clips[0].extra","document.tempo.swing"]}}})"};
        }
        if (input.value("baseUpdatedAt").toString() == "stale") {
            return {409,
                    R"({"error":{"message":"Timeline has been modified since last load","code":-32009,"data":{"code":"CONFLICT","httpStatus":409,"path":"timeline.update","apiCode":"ALREADY_EXISTS","zodError":null,"currentUpdatedAt":"2026-12-03T10:00:02.000Z"}}})"};
        }
        if (input.value("mutationId").toString().toStdString() == kReplayed) {
            return {200,
                    R"({"result":{"data":{"id":"t","projectId":"p2","updatedAt":"2026-12-03T10:00:01.000Z","schemaVersion":3,"replayed":true}}})"};
        }
        return {200, R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:03.000Z"}}})"};
    }
    return {404, "{}"};
}

// Its own thread owns every socket. The test owns and joins this thread.
class RouterServer final : public QThread {
public:
    explicit RouterServer(std::string instanceSecret = {}) : m_secret(std::move(instanceSecret)) {
        auto ready = m_ready.get_future();
        start();
        m_port = ready.get();
        if (!m_port) {
            wait();
            throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        }
    }
    RouterServer(const RouterServer&) = delete;
    RouterServer& operator=(const RouterServer&) = delete;
    ~RouterServer() override {
        {
            std::lock_guard lock(m_mutex);
            m_stopping = true;
        }
        requestInterruption();
        {
            std::unique_lock lock(m_mutex);
            m_cv.wait(lock, [this] { return m_finished; });
        }
        wait();
    }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    QJsonObject last() const {
        std::lock_guard lock(m_mutex);
        return m_last;
    }
    int postCount() const {
        std::lock_guard lock(m_mutex);
        return m_posts;
    }

    void run() override {
        {
            QTcpServer server;
            QTimer stop;
            QObject::connect(&stop, &QTimer::timeout, &server, [this] {
                bool quitNow = false;
                {
                    std::lock_guard lock(m_mutex);
                    quitNow = m_stopping;
                }
                if (quitNow || QThread::currentThread()->isInterruptionRequested()) {
                    QThread::currentThread()->quit();
                }
            });
            stop.start(1);
            QObject::connect(&server, &QTcpServer::newConnection, &server, [this, &server] {
                while (auto* socket = server.nextPendingConnection()) {
                    QPointer<QTcpSocket> peer(socket);
                    auto buffer = std::make_shared<QByteArray>();
                    QObject::connect(socket, &QTcpSocket::readyRead, &server, [this, peer, buffer] {
                        if (!peer) return;
                        buffer->append(peer->readAll());
                        for (;;) {
                            const auto end = buffer->indexOf("\r\n\r\n");
                            if (end < 0) return;
                            const auto head = buffer->left(end);
                            const auto lines = head.split('\n');
                            const auto parts = lines.value(0).trimmed().split(' ');
                            const auto method = parts.value(0);
                            const auto target = QUrl(QString::fromLatin1(parts.value(1)));
                            qsizetype length = 0;
                            QByteArray nonce;
                            for (const auto& line : lines) {
                                const auto trimmed = line.trimmed();
                                if (trimmed.toLower().startsWith("content-length:")) {
                                    length = trimmed.mid(15).trimmed().toLongLong();
                                } else if (trimmed.toLower().startsWith("x-nodetool-instance-nonce:")) {
                                    nonce = trimmed.mid(26).trimmed();
                                }
                            }
                            if (buffer->size() < end + 4 + length) return;
                            const auto body = buffer->mid(end + 4, length);
                            buffer->remove(0, end + 4 + length);

                            const auto path = target.path().toLatin1();
                            if (method == "GET" && path == "/ready") {
                                QByteArray extra;
                                if (!m_secret.empty() && !nonce.isEmpty()) {
                                    const auto proof = QMessageAuthenticationCode::hash(
                                                           nonce, QByteArray::fromStdString(m_secret),
                                                           QCryptographicHash::Sha256)
                                                           .toHex();
                                    extra = "x-nodetool-instance-proof: " + proof + "\r\n";
                                }
                                const QByteArray payload = R"({"status":"ok"})";
                                peer->write("HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Type: application/json\r\n" +
                                            extra + "Content-Length: " + QByteArray::number(payload.size()) + "\r\n\r\n" +
                                            payload);
                                continue;
                            }

                            QJsonObject input;
                            if (method == "POST") {
                                input = QJsonDocument::fromJson(body).object();
                                std::lock_guard lock(m_mutex);
                                m_last = input;
                                ++m_posts;
                            } else {
                                const auto rawInput = QUrlQuery(target).queryItemValue("input", QUrl::FullyDecoded);
                                input = QJsonDocument::fromJson(rawInput.toUtf8()).object();
                                std::lock_guard lock(m_mutex);
                                m_last = input;
                            }
                            const auto answer = route(method, path, input);
                            peer->write("HTTP/1.1 " + QByteArray::number(answer.status) +
                                        " Answer\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                                        QByteArray::number(answer.body.size()) + "\r\n\r\n" + answer.body);
                            peer->disconnectFromHost();
                            return;
                        }
                    });
                    QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
                }
            });
            if (!server.listen(QHostAddress::LocalHost, 0)) {
                m_ready.set_value(0);
                return;
            }
            m_ready.set_value(server.serverPort());
            exec();
        }
        {
            std::lock_guard lock(m_mutex);
            m_finished = true;
        }
        m_cv.notify_all();
    }

private:
    const std::string m_secret;
    mutable std::mutex m_mutex;
    std::condition_variable m_cv;
    bool m_stopping = false;
    bool m_finished = false;
    QJsonObject m_last;
    int m_posts = 0;
    std::promise<unsigned> m_ready;
    unsigned m_port = 0;
};

// Socket-free scripted Transport for protocol unit test.
class ScriptedTransport final : public server::Transport {
public:
    void send(server::Request request, server::Reply reply, std::stop_token) override {
        {
            std::lock_guard lock(m_mutex);
            m_last = request;
        }
        reply(server::Response{
            200,
            {{"content-type", "application/json"}},
            R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:05.000Z","schemaVersion":4}}})",
            true});
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
    server::Request last() const {
        std::lock_guard lock(m_mutex);
        return m_last;
    }

private:
    mutable std::mutex m_mutex;
    server::Request m_last;
};

void run(const std::string& name) {
    if (name == "transport") {
        auto transport = std::make_unique<ScriptedTransport>();
        auto* raw = transport.get();
        server::ServerOptions options;
        options.baseUrl = "https://api.example.test";
        options.accountKey = "acct-1";
        options.authorizer = [](std::stop_token) -> Result<server::Authorization> {
            return server::Authorization{"tok-123", [] { return false; }};
        };
        options.transport = std::move(transport);
        DocumentGrants grants;
        grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
        auto opened = server::open(std::move(options), grants);
        CHECK(opened);
        auto docs = std::move(opened).value();
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:05.000Z" &&
              loaded.value().revision.schemaVersion == 4);
        CHECK(raw->last().headers.at("authorization") == "Bearer tok-123");
        CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        return;
    }

    const bool useIdentity = (name == "identity" || name == "identity-wrong");
    RouterServer router(name == "identity" ? std::string(kSecret) : std::string("wrong-secret"));
    server::ServerOptions options;
    options.baseUrl = router.base();
    if (useIdentity) options.expectedInstance = std::string(kSecret);
    DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
    auto opened = server::open(std::move(options), grants);
    CHECK(opened);
    auto docs = std::move(opened).value();
    CHECK(docs->backend() == "server");
    CHECK(docs->instanceId().size() == 32);

    auto save = [&](std::string id, std::string_view mutation, std::string base) {
        return docs
            ->save({DocumentKind::Timeline, std::move(id), std::string(mutation), {std::move(base), 0},
                    json(R"({"document":{"clips":[]},"fps":30})"), {}})
            .wait();
    };

    if (name == "conflict") {
        auto result = save("t", kMutation, "stale");
        CHECK(!result);
        CHECK(result.error().code == Errc::Conflict);
        CHECK(result.error().subject == "2026-12-03T10:00:02.000Z");
    } else if (name == "notfound") {
        auto result = save("gone", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::NotFound);
    } else if (name == "unknownfields") {
        auto result = save("extra", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::Invalid);
        CHECK(result.error().subject == "document.clips[0].extra,document.tempo.swing");
        CHECK((result.error().unknownFields ==
               std::vector<std::string>{"document.clips[0].extra", "document.tempo.swing"}));
    } else if (name == "replayed") {
        auto result = save("t", kReplayed, "r0");
        CHECK(result);
        CHECK(result.value().replayed);
        CHECK(result.value().revision.updatedAt == "2026-12-03T10:00:01.000Z" &&
              result.value().revision.schemaVersion == 3);
        CHECK(result.value().projectId == "p2");
    } else if (name == "wire") {
        auto result = save("t", kMutation, "r0");
        CHECK(result && !result.value().replayed);
        const auto sent = router.last();
        CHECK(sent.value("id").toString() == "t");
        CHECK(sent.value("mutationId").toString().toStdString() == kMutation);
        CHECK(sent.value("baseUpdatedAt").toString() == "r0");
        CHECK(sent.value("editingInstance").toString().toStdString() == docs->instanceId());
        CHECK(sent.value("fps").toInt() == 30 && sent.value("document").isObject());
    } else if (name == "crud") {
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z" &&
              loaded.value().revision.schemaVersion == 2);
        CHECK(textOf(loaded.value().body).find("\"fps\":30") != std::string::npos);
        auto missing = docs->load(DocumentKind::Timeline, "gone").wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto created = docs->create(DocumentKind::Timeline, json(R"({"name":"Created"})")).wait();
        CHECK(created && created.value().id == "new-t");
        auto removed = docs->remove(DocumentKind::Timeline, "new-t").wait();
        CHECK(removed.has_value());
    } else if (name == "codec") {
        auto loaded = docs->loadAs<SampleDoc>("t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z");
        auto saved =
            docs->saveAs<SampleDoc>("t", std::string(kMutation), loaded.value().revision, SampleDoc{R"({"fps":60})"})
                .wait();
        CHECK(saved && saved.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
    } else if (name == "grants") {
        docs->setProject("proj-1");
        CHECK(docs->grants().projectId == "proj-1");
        auto deniedLoad = docs->load(DocumentKind::Workflow, "w1").wait();
        CHECK(!deniedLoad && deniedLoad.error().code == Errc::NotGranted);
        auto deniedSave =
            docs->save({DocumentKind::Workflow, "w1", std::string(kMutation), {"r0", 0}, json("{}"), {}}).wait();
        CHECK(!deniedSave && deniedSave.error().code == Errc::NotGranted);
    } else if (name == "identity") {
        auto result = save("t", kMutation, "r0");
        CHECK(result && result.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
        CHECK(router.postCount() == 1);
    } else if (name == "identity-wrong") {
        auto result = save("t", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::WrongServer);
        CHECK(router.postCount() == 0);
    } else {
        throw std::runtime_error("unknown case");
    }
    CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    try {
        CHECK(argc == 2);
        run(argv[1]);
        std::cout << "PASS documents_server_loopback_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
