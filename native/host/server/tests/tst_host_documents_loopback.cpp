// Server Documents against a loopback server that answers in the tRPC router's
// wire format: a conflict names currentUpdatedAt, a gone row is NOT_FOUND, and
// a repeated mutation id answers replayed.
#include <nodetool/host/server.h>

#include <QCoreApplication>
#include <QHostAddress>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <QUrl>

#include <filesystem>
#include <future>
#include <iostream>
#include <mutex>
#include <cstring>
#include <random>

using namespace nodetool::host;
namespace fs = std::filesystem;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {
constexpr std::string_view kMutation = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr std::string_view kReplayed = "cccccccccccccccccccccccccccccccc";

struct Answer { int status; QByteArray body; };
// The router's answer for one save input.
Answer route(const QByteArray& path, const QJsonObject& input) {
    if (path != "/trpc/timeline.update") return {404, "{}"};
    if (input.value("id").toString() == "gone")
        return {404, R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404,"path":"timeline.update","apiCode":"NOT_FOUND","zodError":null}}})"};
    if (input.value("id").toString() == "extra")
        return {400, R"({"error":{"message":"The document has fields the schema does not declare: document.clips[0].extra. Nothing was saved.","code":-32600,"data":{"code":"BAD_REQUEST","httpStatus":400,"path":"timeline.update","apiCode":"UNKNOWN_FIELDS","zodError":null,"unknownFields":["document.clips[0].extra","document.tempo.swing"]}}})"};
    if (input.value("baseUpdatedAt").toString() == "stale")
        return {409, R"({"error":{"message":"Timeline has been modified since last load","code":-32009,"data":{"code":"CONFLICT","httpStatus":409,"path":"timeline.update","apiCode":"ALREADY_EXISTS","zodError":null,"currentUpdatedAt":"2026-12-03T10:00:02.000Z"}}})"};
    if (input.value("mutationId").toString().toStdString() == kReplayed)
        return {200, R"({"result":{"data":{"id":"t","projectId":"p2","updatedAt":"2026-12-03T10:00:01.000Z","schemaVersion":3,"replayed":true}}})"};
    return {200, R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:03.000Z"}}})"};
}

// Its own thread owns every socket. The test owns and joins this thread.
class RouterServer final : public QThread {
public:
    RouterServer() {
        auto ready = m_ready.get_future();
        start();
        m_port = ready.get();
        if (!m_port) { wait(); throw std::runtime_error("LOOPBACK_UNAVAILABLE"); }
    }
    RouterServer(const RouterServer&) = delete;
    RouterServer& operator=(const RouterServer&) = delete;
    ~RouterServer() override { requestInterruption(); wait(); }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    QJsonObject last() const { std::lock_guard lock(m_mutex); return m_last; }
    void run() override {
        QTcpServer server;
        QTimer stop;
        QObject::connect(&stop, &QTimer::timeout, &server, [] {
            if (QThread::currentThread()->isInterruptionRequested()) QThread::currentThread()->quit();
        });
        stop.start(1);
        QObject::connect(&server, &QTcpServer::newConnection, &server, [this, &server] {
            while (auto* socket = server.nextPendingConnection()) {
                QPointer<QTcpSocket> peer(socket);
                // The read handler accumulates one request across reads.
                auto buffer = std::make_shared<QByteArray>();
                QObject::connect(socket, &QTcpSocket::readyRead, &server, [this, peer, buffer] {
                    if (!peer) return;
                    buffer->append(peer->readAll());
                    const auto end = buffer->indexOf("\r\n\r\n");
                    if (end < 0) return;
                    qsizetype length = 0;
                    for (const auto& line : buffer->left(end).split('\n'))
                        if (line.toLower().startsWith("content-length:")) length = line.mid(15).trimmed().toLongLong();
                    if (buffer->size() < end + 4 + length) return;
                    const auto path = QUrl(QString::fromLatin1(buffer->left(end).split(' ').value(1))).path().toLatin1();
                    const auto input = QJsonDocument::fromJson(buffer->mid(end + 4, length)).object();
                    { std::lock_guard lock(m_mutex); m_last = input; }
                    const auto answer = route(path, input);
                    peer->write("HTTP/1.1 " + QByteArray::number(answer.status) + " Answer\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                                QByteArray::number(answer.body.size()) + "\r\n\r\n" + answer.body);
                    peer->disconnectFromHost();
                });
                QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
            }
        });
        if (!server.listen(QHostAddress::LocalHost, 0)) { m_ready.set_value(0); return; }
        m_ready.set_value(server.serverPort());
        exec();
    }
private:
    mutable std::mutex m_mutex;  // guards m_last
    QJsonObject m_last;
    std::promise<unsigned> m_ready;
    unsigned m_port = 0;
};

Bytes json(const char* text) {
    const auto view = std::as_bytes(std::span(text, std::strlen(text)));
    return Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

void run(const std::string& name) {
    RouterServer router;
    const auto root = fs::temp_directory_path() / ("host-documents-" + std::to_string(std::random_device{}()));
    server::ServerOptions options;
    options.baseUrl = router.base();
    options.cacheRoot = root;
    options.sharedFolders = {root / "none"};
    Grants grants;
    grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
    auto opened = server::open(std::move(options), grants);
    CHECK(opened);
    auto host = std::move(opened).value();
    auto save = [&](std::string id, std::string_view mutation, std::string base) {
        return host->documents().save({DocumentKind::Timeline, std::move(id), std::string(mutation), {std::move(base), 0},
                                       json(R"({"document":{"clips":[]},"fps":30})"), {}}).wait();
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
        CHECK((result.error().unknownFields == std::vector<std::string>{"document.clips[0].extra", "document.tempo.swing"}));
    } else if (name == "replayed") {
        auto result = save("t", kReplayed, "r0");
        CHECK(result);
        CHECK(result.value().replayed);
        CHECK(result.value().revision.updatedAt == "2026-12-03T10:00:01.000Z" && result.value().revision.schemaVersion == 3);
        CHECK(result.value().projectId == "p2");
    } else if (name == "wire") {
        auto result = save("t", kMutation, "r0");
        CHECK(result && !result.value().replayed);
        const auto sent = router.last();
        CHECK(sent.value("id").toString() == "t");
        CHECK(sent.value("mutationId").toString().toStdString() == kMutation);
        CHECK(sent.value("baseUpdatedAt").toString() == "r0");
        CHECK(sent.value("editingInstance").toString().toStdString() == host->instanceId());
        CHECK(sent.value("fps").toInt() == 30 && sent.value("document").isObject());
    } else throw std::runtime_error("unknown case");
    (void)host->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
    host.reset();
    fs::remove_all(root);
}
}

int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    try { CHECK(argc == 2); run(argv[1]); std::cout << "PASS host_documents_loopback_" << argv[1] << '\n'; return 0; }
    catch (const std::exception& error) { std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n'; return 1; }
}
