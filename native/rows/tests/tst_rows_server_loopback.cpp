// Server Rows against a loopback server answering in the NodeTool tRPC wire format.
#include <nodetool/rows/server.h>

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
#include <QUrlQuery>

#include <condition_variable>
#include <future>
#include <iostream>
#include <mutex>
#include <string>
#include <vector>

using namespace nodetool;
using namespace nodetool::rows;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {

std::string textOf(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

struct Answer {
    int status;
    QByteArray body;
};

Answer route(const QByteArray& path, const QJsonObject& input) {
    if (path == "/trpc/assets.get") {
        const auto id = input.value("id").toString();
        if (id == "a1") return {200, R"({"result":{"data":{"id":"a1","name":"one.png"}}})"};
        if (id == "a2") return {200, R"({"result":{"data":{"id":"a2","name":"two.png"}}})"};
        if (id == "unauth") {
            return {401, R"({"error":{"message":"Unauthorized","data":{"code":"UNAUTHORIZED","httpStatus":401}}})"};
        }
        return {404, R"({"error":{"message":"Asset not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/assets.list") {
        if (input.value("cursor").toString() == "c1") {
            return {200, R"({"result":{"data":{"assets":[{"id":"a2","name":"two.png"}]}}})"};
        }
        if (input.value("project_id").toString() == "p1") {
            return {200, R"({"result":{"data":{"assets":[{"id":"a1","name":"one.png"}],"next_cursor":"c1"}}})"};
        }
        return {200, R"({"result":{"data":{"assets":[{"id":"a1"},{"id":"a2"}]}}})"};
    }
    if (path == "/trpc/workflows.get") {
        if (input.value("id").toString() == "w1") {
            return {200, R"({"result":{"data":{"id":"w1","name":"Flow"}}})"};
        }
        return {404, R"({"error":{"message":"Workflow not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/timeline.get") {
        return {200, R"({"result":{"data":{"id":"t1","fps":24}}})"};
    }
    return {404, R"({"error":{"message":"Not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
}

// Its own thread owns every socket. The test owns and joins this thread.
class RouterServer final : public QThread {
public:
    explicit RouterServer(bool stall = false) : m_stall(stall) {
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
                        const auto end = buffer->indexOf("\r\n\r\n");
                        if (end < 0) return;
                        const auto firstLine = buffer->left(end).split('\n').value(0).trimmed();
                        const auto target = QUrl(QString::fromLatin1(firstLine.split(' ').value(1)));
                        const auto path = target.path().toLatin1();
                        const auto rawInput = QUrlQuery(target).queryItemValue("input", QUrl::FullyDecoded);
                        const auto input = QJsonDocument::fromJson(rawInput.toUtf8()).object();
                        {
                            std::lock_guard lock(m_mutex);
                            m_last = input;
                        }
                        if (m_stall) return;  // leave socket open to test shutdown cancellation
                        const auto answer = route(path, input);
                        peer->write("HTTP/1.1 " + QByteArray::number(answer.status) +
                                    " Answer\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                                    QByteArray::number(answer.body.size()) + "\r\n\r\n" + answer.body);
                        peer->disconnectFromHost();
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
    const bool m_stall;
    mutable std::mutex m_mutex;
    std::condition_variable m_cv;
    bool m_stopping = false;
    bool m_finished = false;
    QJsonObject m_last;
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
        reply(server::Response{200, {{"content-type", "application/json"}},
                               R"({"result":{"data":{"id":"a1","name":"scripted.png"}}})", true});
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
            return server::Authorization{"tok-rows", [] { return false; }};
        };
        options.transport = std::move(transport);
        RowGrants grants;
        grants.readRows = {Kind::Asset};
        auto opened = server::open(std::move(options), grants);
        CHECK(opened);
        auto rows = std::move(opened).value();
        auto res = rows->get(Kind::Asset, "a1").wait();
        CHECK(res && textOf(res.value()).find("scripted.png") != std::string::npos);
        CHECK(raw->last().headers.at("authorization") == "Bearer tok-rows");
        CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        return;
    }

    RouterServer router(name == "shutdown");
    server::ServerOptions options;
    options.baseUrl = router.base();
    RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {Kind::Asset, Kind::Workflow, Kind::Timeline};
    grants.readDocuments = {DocumentKind::Workflow, DocumentKind::Timeline};
    auto opened = server::open(std::move(options), grants);
    CHECK(opened);
    auto rows = std::move(opened).value();
    CHECK(rows->backend() == "server");
    CHECK(rows->instanceId().size() == 32);

    if (name == "get") {
        auto one = rows->get(Kind::Asset, "a1").wait();
        CHECK(one && textOf(one.value()).find("one.png") != std::string::npos);
        auto missing = rows->get(Kind::Asset, "none").wait();
        CHECK(missing && textOf(missing.value()) == "null");
    } else if (name == "getmany") {
        const std::vector<std::string> ids = {"a2", "missing", "a1"};
        auto many = rows->getMany(Kind::Asset, ids).wait();
        CHECK(many);
        const std::string body = textOf(many.value());
        CHECK(body.find("two.png") != std::string::npos && body.find("one.png") != std::string::npos);
        CHECK(body.find("two.png") < body.find("one.png"));
    } else if (name == "list") {
        auto listed = rows->list(Kind::Asset, R"({"project_id":"p1"})").wait();
        CHECK(listed && textOf(listed.value()).find("one.png") != std::string::npos);
        CHECK(router.last().value("project_id").toString() == "p1");
    } else if (name == "listpage") {
        ListOptions opts;
        opts.projectId = "p1";
        opts.limit = 1;
        auto p1 = rows->listPage(Kind::Asset, opts).wait();
        CHECK(p1 && p1.value().hasMore && p1.value().nextCursor == "c1");
        CHECK(textOf(p1.value().body).find("one.png") != std::string::npos);
        opts.cursor = p1.value().nextCursor;
        auto p2 = rows->listPage(Kind::Asset, opts).wait();
        CHECK(p2 && !p2.value().hasMore && p2.value().nextCursor.empty());
        CHECK(textOf(p2.value().body).find("two.png") != std::string::npos);
    } else if (name == "document") {
        auto wf = rows->loadDocument(DocumentKind::Workflow, "w1").wait();
        CHECK(wf && textOf(wf.value()).find("Flow") != std::string::npos);
        auto tl = rows->loadDocument(DocumentKind::Timeline, "t1").wait();
        CHECK(tl && textOf(tl.value()).find("24") != std::string::npos);
        auto missing = rows->loadDocument(DocumentKind::Workflow, "none").wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
    } else if (name == "grants") {
        rows->setProject("proj-2");
        CHECK(rows->grants().projectId == "proj-2");
        auto deniedRow = rows->list(Kind::Job, "{}").wait();
        CHECK(!deniedRow && deniedRow.error().code == Errc::NotGranted);
        auto deniedDoc = rows->loadDocument(DocumentKind::Script, "s1").wait();
        CHECK(!deniedDoc && deniedDoc.error().code == Errc::NotGranted);
    } else if (name == "errors") {
        auto unauth = rows->get(Kind::Asset, "unauth").wait();
        CHECK(!unauth && unauth.error().code == Errc::Unauthorized);
    } else if (name == "shutdown") {
        auto op = rows->get(Kind::Asset, "a1");
        std::this_thread::sleep_for(std::chrono::milliseconds(30));
        CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        auto res = std::move(op).wait();
        CHECK(!res && res.error().code == Errc::Cancelled);
        return;
    } else {
        throw std::runtime_error("unknown case");
    }
    CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    try {
        CHECK(argc == 2);
        run(argv[1]);
        std::cout << "PASS rows_server_loopback_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
