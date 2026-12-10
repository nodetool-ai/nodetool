// The provider tools that the timeline's MCP server forwards (TimelineMcpProxy)
// against the scripted Providers of app-host: a stateful MCP endpoint in the
// test, as the server's /mcp mount is. One case goes through the Providers of
// a remote host to a loopback HTTP stub. No daemon and no sidecar.
#include "mcp/TimelineMcpProxy.h"

#include <nodetool/app_host/services_fake.h>
#include <nodetool/mcp/commands.h>

#include <QElapsedTimer>
#include <QHash>
#include <QHostAddress>
#include <QSignalSpy>
#include <QTcpServer>
#include <QTcpSocket>
#include <QtTest>

#include <chrono>
#include <memory>
#include <optional>
#include <string>
#include <variant>
#include <vector>

namespace {

namespace app = nodetool::app;
using nodetool::mcp::Json;

// The tools the endpoint lists, over two pages: the five forwarded names and
// two others the proxy leaves out.
Json pageOne() {
    return Json::array({
        Json{{"name", "execute_code"}, {"description", "Run code."}, {"inputSchema", {{"type", "object"}}}},
        Json{{"name", "find_model"},
             {"description", "Find a model for a capability."},
             {"inputSchema",
              {{"type", "object"},
               {"properties", {{"capability", {{"type", "string"}}}, {"query", {{"type", "string"}}}}},
               {"required", {"capability"}}}}},
        Json{{"name", "list_providers"}, {"description", "List the providers."}, {"inputSchema", {{"type", "object"}}}},
    });
}

Json pageTwo() {
    return Json::array({
        Json{{"name", "list_models"}, {"description", "List the models."}, {"inputSchema", {{"type", "object"}}}},
        Json{{"name", "generate_text"},
             {"description", "Generate text."},
             {"inputSchema", {{"type", "object"}, {"properties", {{"prompt", {{"type", "string"}}}, {"project", {{"type", "string"}}}}}}}},
        Json{{"name", "upload_asset"}, {"description", "Upload."}, {"inputSchema", {{"type", "object"}}}},
        Json{{"name", "transcribe_audio"}, {"description", "Transcribe audio."}, {"inputSchema", {{"type", "object"}}}},
    });
}

// What the endpoint answers find_model: passed through unchanged.
Json foundModel() {
    return Json{{"content", Json::array({Json{{"type", "text"}, {"text", R"({"ref":{"provider":"fal_ai","id":"flux"}})"}}})},
                {"isError", false}};
}

// A stateful MCP endpoint, as the server's /mcp mount: initialize opens a
// session, and every later request must carry its id. Test thread only.
struct Endpoint {
    struct Seen {
        std::string method;
        std::string sessionId;
        std::string protocolVersion;
        Json params;
    };
    std::vector<Seen> seen;
    int sessions = 0;
    bool loseSessionOnce = false;
    int failStatus = 0;  // nonzero: every request answers this status

    std::string session() const { return "s-" + std::to_string(sessions); }

    static app::McpAnswer json(int status, const Json& body, std::string sessionId = {}) {
        return app::McpAnswer{status, "application/json", std::move(sessionId), body.dump()};
    }

    nodetool::Result<app::McpAnswer> answer(const app::McpRequest& request) {
        const Json message = Json::parse(request.body);
        const std::string method = message.value("method", std::string());
        seen.push_back({method, request.sessionId, request.protocolVersion, message.value("params", Json::object())});
        if (failStatus != 0) return app::McpAnswer{failStatus, "text/plain", {}, "Internal failure"};
        if (method == "initialize") {
            ++sessions;
            return json(200,
                        Json{{"jsonrpc", "2.0"},
                             {"id", message.at("id")},
                             {"result", {{"protocolVersion", "2025-03-26"}, {"capabilities", Json::object()}}}},
                        session());
        }
        if (request.sessionId != session()) return app::McpAnswer{400, "text/plain", {}, "Bad Request: No valid session ID provided"};
        if (method == "notifications/initialized") return app::McpAnswer{202, {}, {}, {}};
        const Json id = message.at("id");
        if (method == "tools/list") {
            const bool first = !message.at("params").contains("cursor");
            Json result{{"tools", first ? pageOne() : pageTwo()}};
            if (first) result["nextCursor"] = "page-2";
            return json(200, Json{{"jsonrpc", "2.0"}, {"id", id}, {"result", result}});
        }
        if (method == "tools/call") {
            if (loseSessionOnce) {
                loseSessionOnce = false;
                ++sessions;
                return app::McpAnswer{404, "text/plain", {}, "Session not found"};
            }
            const std::string name = message.at("params").value("name", std::string());
            if (name == "generate_text") {
                return json(200, Json{{"jsonrpc", "2.0"}, {"id", id}, {"error", {{"code", -32602}, {"message", "Invalid arguments for generate_text"}}}});
            }
            if (name == "list_models") {
                return json(200, Json{{"jsonrpc", "2.0"},
                                      {"id", id},
                                      {"result", {{"content", Json::array({Json{{"type", "text"}, {"text", "No such kind."}}})}, {"isError", true}}}});
            }
            return json(200, Json{{"jsonrpc", "2.0"}, {"id", id}, {"result", foundModel()}});
        }
        return json(200, Json{{"jsonrpc", "2.0"}, {"id", id}, {"error", {{"code", -32601}, {"message", "Method not found"}}}});
    }
};

std::vector<std::string> namesOf(const Json& tools) {
    std::vector<std::string> names;
    for (const auto& tool : tools) names.push_back(tool.value("name", std::string()));
    return names;
}

// The MCP endpoint of a server on loopback, on the test thread: initialize
// opens the session "srv-1", tools/list lists find_model, tools/call answers
// "server". Keeps the head of each request. With `refuse`, every request
// answers 401, as for a token the server does not take.
class ServerStub final : public QObject {
public:
    ServerStub() {
        QObject::connect(&m_server, &QTcpServer::newConnection, this, [this] {
            while (auto* socket = m_server.nextPendingConnection()) {
                socket->setParent(this);
                QObject::connect(socket, &QTcpSocket::readyRead, socket, [this, socket] { read(socket); });
            }
        });
    }
    bool listen() { return m_server.listen(QHostAddress::LocalHost, 0); }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_server.serverPort()); }
    bool refuse = false;
    // Keeps each request and never answers it.
    bool silent = false;
    QList<QByteArray> heads;

private:
    void read(QTcpSocket* socket) {
        QByteArray& buffer = m_buffers[socket];
        buffer += socket->readAll();
        const qsizetype end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const QByteArray head = buffer.left(end).toLower();
        const qsizetype at = head.indexOf("content-length:");
        const qsizetype length = at < 0 ? 0 : head.mid(at + 15, head.indexOf("\r\n", at) - at - 15).trimmed().toLongLong();
        if (buffer.size() < end + 4 + length) return;
        const Json message = Json::parse(buffer.mid(end + 4, length).toStdString(), nullptr, false);
        m_buffers.remove(socket);
        heads.append(head);
        if (silent) return;
        const std::string method = message.is_object() ? message.value("method", std::string()) : std::string();
        QByteArray status = "200 OK";
        QByteArray extra;
        Json body;
        if (refuse) {
            status = "401 Unauthorized";
            body = Json{{"error", "invalid_token"}};
        } else if (method == "notifications/initialized") {
            status = "202 Accepted";
        } else if (method == "initialize") {
            extra = "Mcp-Session-Id: srv-1\r\n";
            body = Json{{"jsonrpc", "2.0"}, {"id", message.at("id")}, {"result", {{"protocolVersion", "2025-06-18"}, {"capabilities", Json::object()}}}};
        } else if (method == "tools/list") {
            body = Json{{"jsonrpc", "2.0"}, {"id", message.at("id")}, {"result", {{"tools", pageOne()}}}};
        } else {
            body = Json{{"jsonrpc", "2.0"},
                        {"id", message.at("id")},
                        {"result", {{"content", Json::array({Json{{"type", "text"}, {"text", "server"}}})}}}};
        }
        const QByteArray text = body.is_null() ? QByteArray() : QByteArray::fromStdString(body.dump());
        socket->write("HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\n" + extra +
                      "Content-Length: " + QByteArray::number(text.size()) + "\r\nConnection: close\r\n\r\n" + text);
        socket->disconnectFromHost();
    }

    QTcpServer m_server;
    QHash<QTcpSocket*, QByteArray> m_buffers;
};

using Reply = std::variant<Json, nodetool::mcp::RpcError>;

std::string textOf(const Json& result) { return result.at("content").at(0).value("text", std::string()); }

}  // namespace

class TestTimelineMcpProxy : public QObject {
    Q_OBJECT

    std::shared_ptr<app::fake::FakeProviders> m_providers;
    std::shared_ptr<Endpoint> m_endpoint;

    std::unique_ptr<nt::mcp::TimelineMcpProxy> makeProxy() {
        return std::make_unique<nt::mcp::TimelineMcpProxy>([providers = m_providers]() -> std::shared_ptr<app::Providers> { return providers; });
    }

    // The answer of one forwarded call, after the event loop delivered it.
    // An RpcError that says so when no answer came in 5 s.
    Reply call(nt::mcp::TimelineMcpProxy& proxy, const std::string& name, Json arguments) {
        auto reply = std::make_shared<std::optional<Reply>>();
        proxy.callTool(name, std::move(arguments), [reply](Reply answer) { *reply = std::move(answer); });
        if (!QTest::qWaitFor([&reply] { return reply->has_value(); }, 5000)) {
            return nodetool::mcp::RpcError{0, "The proxy did not answer " + name + " in 5 s."};
        }
        return std::move(*reply).value_or(Reply{});
    }

private slots:
    void init() {
        m_providers = std::make_shared<app::fake::FakeProviders>();
        m_endpoint = std::make_shared<Endpoint>();
        m_providers->setMcp([endpoint = m_endpoint](const app::McpRequest& request) { return endpoint->answer(request); });
    }

    // The names, descriptions and schemas come from the endpoint's
    // tools/list, every page of it. The proxy opens the session first and
    // sends its id and protocol version with each later message.
    void listsTheEndpointsToolsOfTheForwardedNames() {
        auto proxy = makeProxy();
        QSignalSpy changed(proxy.get(), &nt::mcp::TimelineMcpProxy::toolsChanged);
        proxy->refreshIfReady();
        QTRY_COMPARE(changed.count(), 1);
        QCOMPARE(namesOf(proxy->tools()),
                 (std::vector<std::string>{"find_model", "list_providers", "list_models", "generate_text", "transcribe_audio"}));
        QCOMPARE(proxy->tools().at(0), pageOne().at(1));
        QCOMPARE(proxy->tools().at(3), pageTwo().at(1));

        const auto& seen = m_endpoint->seen;
        QCOMPARE(seen.size(), std::size_t{4});
        QCOMPARE(seen[0].method, std::string("initialize"));
        QVERIFY(seen[0].sessionId.empty());
        QCOMPARE(seen[1].method, std::string("notifications/initialized"));
        QCOMPARE(seen[1].sessionId, std::string("s-1"));
        QCOMPARE(seen[1].protocolVersion, std::string("2025-03-26"));
        QCOMPARE(seen[2].method, std::string("tools/list"));
        QCOMPARE(seen[3].params.value("cursor", std::string()), std::string("page-2"));

        // The list of this endpoint is read once.
        proxy->refreshIfReady();
        QTest::qWait(50);
        QCOMPARE(m_endpoint->seen.size(), std::size_t{4});
    }

    // A host that has not started its sidecar is not asked: the list waits
    // for the first call that starts it (sidecar.md, rule R3).
    void waitsForAnEndpointThatIsNotReady() {
        m_providers->setReady(false);
        auto proxy = makeProxy();
        proxy->refreshIfReady();
        QTest::qWait(50);
        QVERIFY(m_providers->calls().empty());

        // The first call starts it, and the list follows.
        QVERIFY(std::holds_alternative<Json>(call(*proxy, "find_model", Json{{"capability", "text_to_image"}})));
        QTRY_COMPARE(proxy->tools().size(), std::size_t{5});
    }

    // An agent lists the tools before any list was read: listNow starts an
    // endpoint that is not running and calls back once its list arrived.
    // With no project open, it calls back at once.
    void listNowStartsTheEndpointAndWaitsForItsList() {
        m_providers->setReady(false);
        auto proxy = makeProxy();
        QSignalSpy changed(proxy.get(), &nt::mcp::TimelineMcpProxy::toolsChanged);
        std::optional<std::size_t> listed;
        proxy->listNow(std::chrono::seconds(10), [&listed, &proxy] { listed = proxy->tools().size(); });
        QVERIFY(!listed.has_value());
        QTRY_VERIFY(listed.has_value());
        QCOMPARE(listed.value_or(0), std::size_t{5});
        QCOMPARE(changed.count(), 1);

        nt::mcp::TimelineMcpProxy closed([]() -> std::shared_ptr<app::Providers> { return nullptr; });
        bool answered = false;
        closed.listNow(std::chrono::seconds(10), [&answered] { answered = true; });
        QVERIFY(answered);
    }

    // An endpoint that does not answer: the caller goes on after the wait,
    // without the list.
    void listNowGivesUpAfterTheWait() {
        ServerStub http;
        http.silent = true;
        QVERIFY(http.listen());
        const auto services = app::serverServices(http.base(), "mcp-token");
        QVERIFY(services != nullptr);
        nt::mcp::TimelineMcpProxy proxy([services]() -> std::shared_ptr<app::Providers> { return services->providers(); });
        QElapsedTimer timer;
        timer.start();
        bool answered = false;
        proxy.listNow(std::chrono::milliseconds(300), [&answered] { answered = true; });
        QVERIFY(!answered);
        QTRY_VERIFY_WITH_TIMEOUT(answered, 5000);
        QVERIFY2(timer.elapsed() >= 250, qPrintable(QString::number(timer.elapsed())));
        QVERIFY(proxy.tools().empty());
        QCOMPARE(http.heads.size(), 1);
    }

    // Each result and protocol error passes through unchanged. The routing
    // arguments go only where the endpoint's schema declares them.
    void forwardsCallsAndPassesTheAnswersThrough() {
        auto proxy = makeProxy();
        proxy->refreshIfReady();
        QTRY_COMPARE(proxy->tools().size(), std::size_t{5});

        auto reply = call(*proxy, "find_model", Json{{"capability", "text_to_image"}, {"project", "Film"}, {"timeline_id", "t-1"}});
        QVERIFY(std::holds_alternative<Json>(reply));
        QCOMPARE(std::get<Json>(reply), foundModel());
        QCOMPARE(m_endpoint->seen.back().params, (Json{{"name", "find_model"}, {"arguments", {{"capability", "text_to_image"}}}}));

        reply = call(*proxy, "generate_text", Json{{"prompt", "Hi."}, {"project", "Film"}, {"timeline_id", "t-1"}});
        QVERIFY(std::holds_alternative<nodetool::mcp::RpcError>(reply));
        QCOMPARE(std::get<nodetool::mcp::RpcError>(reply).code, -32602);
        QCOMPARE(std::get<nodetool::mcp::RpcError>(reply).message, std::string("Invalid arguments for generate_text"));
        // generate_text of this endpoint declares `project`, so it goes along.
        QCOMPARE(m_endpoint->seen.back().params.at("arguments"), (Json{{"prompt", "Hi."}, {"project", "Film"}}));

        reply = call(*proxy, "list_models", Json::object());
        QVERIFY(std::get<Json>(reply).value("isError", false));
        QCOMPARE(textOf(std::get<Json>(reply)), std::string("No such kind."));
    }

    // A stateful endpoint that restarted answers 404 for the old session: the
    // call goes once more in a new session.
    void reopensALostSession() {
        auto proxy = makeProxy();
        QVERIFY(std::holds_alternative<Json>(call(*proxy, "find_model", Json{{"capability", "text_to_image"}})));
        m_endpoint->loseSessionOnce = true;
        const auto reply = call(*proxy, "find_model", Json{{"capability", "text_to_image"}});
        QCOMPARE(std::get<Json>(reply), foundModel());
        QCOMPARE(m_endpoint->sessions, 3);
    }

    // An endpoint that cannot answer gives an error result that names the
    // tool and the reason.
    void reportsAnEndpointThatCannotAnswer() {
        nt::mcp::TimelineMcpProxy closed([]() -> std::shared_ptr<app::Providers> { return nullptr; });
        auto reply = call(closed, "list_providers", Json::object());
        QVERIFY(std::get<Json>(reply).value("isError", false));
        QCOMPARE(textOf(std::get<Json>(reply)),
                 std::string("list_providers did not reach NodeTool's provider tools: No project is open in NodeTool Timeline. Open one, then retry."));

        m_providers->failNext("mcp", nodetool::Error{nodetool::Errc::SidecarFailed, "The provider sidecar did not start.", "/tmp/sidecar.log"});
        auto proxy = makeProxy();
        reply = call(*proxy, "find_model", Json::object());
        QCOMPARE(textOf(std::get<Json>(reply)), std::string("find_model did not reach NodeTool's provider tools: The provider sidecar did not "
                                                             "start. The sidecar log is at /tmp/sidecar.log."));

        m_endpoint->failStatus = 500;
        reply = call(*proxy, "find_model", Json::object());
        QCOMPARE(textOf(std::get<Json>(reply)),
                 std::string("find_model did not reach NodeTool's provider tools: the endpoint answered HTTP 500: Internal failure"));
    }

    // A remote project: the proxy reaches the server's own MCP endpoint
    // through the Providers of the host's server session, POST /mcp with the
    // session's bearer token, and keeps the server's session id. A refused
    // token is sent once more, then the call says so.
    void remoteProjectUsesTheServersMcp() {
        ServerStub http;
        QVERIFY(http.listen());
        const auto services = app::serverServices(http.base(), "mcp-token");
        QVERIFY(services != nullptr);
        nt::mcp::TimelineMcpProxy proxy([services]() -> std::shared_ptr<app::Providers> { return services->providers(); });
        proxy.refreshIfReady();
        QTRY_COMPARE_WITH_TIMEOUT(namesOf(proxy.tools()), (std::vector<std::string>{"find_model", "list_providers"}), 10000);
        auto reply = call(proxy, "find_model", Json{{"capability", "text_to_image"}});
        QCOMPARE(textOf(std::get<Json>(reply)), std::string("server"));

        QCOMPARE(http.heads.size(), 4);
        for (const QByteArray& head : std::as_const(http.heads)) {
            QVERIFY2(head.startsWith("post /mcp http/1.1"), head.constData());
            QVERIFY2(head.contains("authorization: bearer mcp-token"), head.constData());
            QVERIFY2(head.contains("accept: application/json, text/event-stream"), head.constData());
        }
        QVERIFY(!http.heads.first().contains("mcp-session-id"));
        for (qsizetype i = 1; i < http.heads.size(); ++i) {
            QVERIFY2(http.heads.at(i).contains("mcp-session-id: srv-1"), http.heads.at(i).constData());
            QVERIFY2(http.heads.at(i).contains("mcp-protocol-version: 2025-06-18"), http.heads.at(i).constData());
        }

        http.refuse = true;
        reply = call(proxy, "find_model", Json{{"capability", "text_to_image"}});
        QCOMPARE(textOf(std::get<Json>(reply)), std::string("find_model did not reach NodeTool's provider tools: The endpoint refused the token."));
        QCOMPARE(http.heads.size(), 6);
    }

    // The tools of an earlier run stay listed until the endpoint lists again.
    // Only the forwarded names are kept.
    void restoresTheForwardedNamesOfAnEarlierList() {
        auto proxy = makeProxy();
        Json earlier = pageOne();
        proxy->restore(earlier);
        QCOMPARE(namesOf(proxy->tools()), (std::vector<std::string>{"find_model", "list_providers"}));
        QVERIFY(nt::mcp::TimelineMcpProxy::handles("transcribe_audio"));
        QVERIFY(!nt::mcp::TimelineMcpProxy::handles("execute_code"));
    }

    // F16: Malformed JSON tool entries (null/non-string name, non-object entries)
    // in cached restore or endpoint tools/list responses must not throw.
    void ignoresMalformedToolEntriesWithoutThrowing() {
        auto proxy = makeProxy();
        const Json malformedCache = Json::array({
            nullptr,
            42,
            Json{{"name", nullptr}},
            Json{{"name", 123}},
            Json{{"name", "find_model"}, {"description", "Valid"}, {"inputSchema", {{"type", "object"}}}},
        });
        proxy->restore(malformedCache);
        QCOMPARE(namesOf(proxy->tools()), (std::vector<std::string>{"find_model"}));

        m_providers->setMcp([](const app::McpRequest& request) -> nodetool::Result<app::McpAnswer> {
            const Json msg = Json::parse(request.body);
            const std::string method = msg.value("method", std::string());
            if (method == "initialize") {
                return Endpoint::json(200, Json{{"jsonrpc", "2.0"}, {"id", msg.at("id")}, {"result", nullptr}}, "s-bad");
            }
            if (method == "notifications/initialized") {
                return app::McpAnswer{202, {}, {}, {}};
            }
            if (method == "tools/list") {
                const Json tools = Json::array({
                    nullptr,
                    Json{{"name", nullptr}},
                    Json{{"name", 99}},
                    Json{{"name", "list_providers"}, {"inputSchema", {{"type", "object"}}}},
                });
                return Endpoint::json(200, Json{{"jsonrpc", "2.0"}, {"id", msg.at("id")}, {"result", {{"tools", tools}}}});
            }
            return Endpoint::json(200, Json{{"jsonrpc", "2.0"}, {"id", msg.at("id")}, {"result", Json::object()}});
        });
        QSignalSpy changed(proxy.get(), &nt::mcp::TimelineMcpProxy::toolsChanged);
        proxy->refreshIfReady();
        QTRY_COMPARE(changed.count(), 1);
        QCOMPARE(namesOf(proxy->tools()), (std::vector<std::string>{"list_providers"}));
    }
};

QTEST_MAIN(TestTimelineMcpProxy)
#include "tst_timeline_mcp_proxy.moc"
