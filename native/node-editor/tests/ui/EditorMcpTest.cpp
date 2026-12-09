// The node editor's MCP server end to end: an MCP client speaks to the built
// nodetool-mcp-relay over stdio, the relay reaches EditorMcpHost in this
// process over its local endpoint, and the host runs workflow.* commands and
// run_workflow against a real EditorWindow.
#include "mcp/EditorMcpHost.h"
#include "ui/EditorWindow.h"

#include "nodetool/mcp/local.h"

#include <QElapsedTimer>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QQuickItem>
#include <QQuickWidget>
#include <QTcpServer>
#include <QTcpSocket>
#include <QUndoCommand>
#include <QUndoStack>
#include <QUuid>
#include <QWebSocket>
#include <QWebSocketServer>
#include <QtTest>

#include <chrono>
#include <filesystem>
#include <memory>
#include <optional>

using namespace std::chrono_literals;

namespace {

// An MCP client over the relay's stdio. Test thread only.
class RelayClient {
public:
    explicit RelayClient(const QString &app) {
        m_process.setProgram(QStringLiteral(NT_MCP_RELAY));
        m_process.setArguments({QStringLiteral("--app"), app, QStringLiteral("--title"),
                                QStringLiteral("NodeTool Node Editor"), QStringLiteral("--no-sidecar")});
        m_process.setProcessChannelMode(QProcess::ForwardedErrorChannel);
        m_process.start();
    }
    ~RelayClient() {
        m_process.closeWriteChannel();
        if (!m_process.waitForFinished(5000)) {
            m_process.kill();
            m_process.waitForFinished(2000);
        }
    }
    RelayClient(const RelayClient &) = delete;
    RelayClient &operator=(const RelayClient &) = delete;

    bool start() {
        if (!m_process.waitForStarted(5000)) {
            return false;
        }
        const QJsonObject init = call(1000, QStringLiteral("initialize"), {{"protocolVersion", "2025-06-18"}});
        m_process.write(R"({"jsonrpc":"2.0","method":"notifications/initialized"})" "\n");
        return init.contains(QStringLiteral("result"));
    }

    void send(int id, const QString &method, const QJsonObject &params = {}) {
        const QJsonObject message{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}};
        m_process.write(QJsonDocument(message).toJson(QJsonDocument::Compact) + '\n');
    }

    void sendCode(int id, const QString &code, const QJsonObject &extraArgs = {}) {
        QJsonObject args = extraArgs;
        args.insert(QStringLiteral("code"), code);
        send(id, QStringLiteral("tools/call"), {{"name", "execute_code"}, {"arguments", args}});
    }

    QJsonObject await(int id, int timeoutMs = 20000) {
        QElapsedTimer timer;
        timer.start();
        while (timer.elapsed() < timeoutMs) {
            if (auto found = take(id)) {
                return *found;
            }
            QCoreApplication::processEvents(QEventLoop::AllEvents, 10);
            m_process.waitForReadyRead(5);
        }
        return {};
    }

    QJsonObject call(int id, const QString &method, const QJsonObject &params = {}) {
        send(id, method, params);
        return await(id);
    }

    QJsonObject code(int id, const QString &text, const QJsonObject &extraArgs = {}) {
        sendCode(id, text, extraArgs);
        return await(id);
    }

private:
    std::optional<QJsonObject> take(int id) {
        m_buffer += m_process.readAllStandardOutput();
        for (qsizetype end = m_buffer.indexOf('\n'); end >= 0; end = m_buffer.indexOf('\n')) {
            const auto document = QJsonDocument::fromJson(m_buffer.left(end));
            m_buffer.remove(0, end + 1);
            if (!document.isObject()) {
                continue;
            }
            if (document.object().contains(QStringLiteral("id"))) {
                m_answers.append(document.object());
            }
        }
        for (qsizetype i = 0; i < m_answers.size(); ++i) {
            if (m_answers[i].value(QStringLiteral("id")).toInt() == id) {
                return m_answers.takeAt(i);
            }
        }
        return std::nullopt;
    }

    QProcess m_process;
    QByteArray m_buffer;
    QList<QJsonObject> m_answers;
};

QJsonArray content(const QJsonObject &answer) { return answer.value("result").toObject().value("content").toArray(); }
QString text(const QJsonObject &answer) { return content(answer).at(0).toObject().value("text").toString(); }
bool isError(const QJsonObject &answer) { return answer.value("result").toObject().value("isError").toBool(); }

QJsonObject targetBlock(const QJsonObject &answer) {
    const auto blocks = content(answer);
    return QJsonDocument::fromJson(blocks.at(blocks.size() - 1).toObject().value("text").toString().toUtf8()).object();
}

QJsonArray fixtureCatalog() {
    return {QJsonObject{
        {"node_type", "fixture.Text"},
        {"title", "Text"},
        {"namespace", "fixture"},
        {"supports_dynamic_inputs", true},
        {"properties",
         QJsonArray{QJsonObject{{"name", "text"}, {"default", ""}, {"type", QJsonObject{{"type", "str"}}}}}},
        {"outputs", QJsonArray{QJsonObject{{"name", "out"}, {"type", QJsonObject{{"type", "str"}}}}}}}};
}

// Minimal HTTP + WebSocket test server for WorkflowSession::connectToServer.
class FakeWorkflowServer : public QObject {
public:
    QTcpServer http;
    QWebSocketServer websocket{QStringLiteral("editor-mcp-test"), QWebSocketServer::NonSecureMode};

    FakeWorkflowServer() {
        connect(&http, &QTcpServer::newConnection, this, [this] {
            while (http.hasPendingConnections()) {
                auto *socket = http.nextPendingConnection();
                connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
                    const auto pending = socket->peek(socket->bytesAvailable());
                    const auto headerEnd = pending.indexOf("\r\n\r\n");
                    if (headerEnd < 0) {
                        return;
                    }
                    if (pending.toLower().contains("upgrade: websocket")) {
                        QObject::disconnect(socket, nullptr, this, nullptr);
                        websocket.handleConnection(socket);
                        return;
                    }
                    socket->readAll();
                    const QByteArray body = R"({"result":{"data":{}}})";
                    socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " +
                                  QByteArray::number(body.size()) + "\r\n\r\n" + body);
                    socket->disconnectFromHost();
                });
            }
        });
        connect(&websocket, &QWebSocketServer::newConnection, this, [this] {
            auto *socket = websocket.nextPendingConnection();
            connect(socket, &QWebSocket::textMessageReceived, this, [](const QString &) {});
        });
    }

    bool listen() { return http.listen(QHostAddress::LocalHost, 0); }
    QUrl url() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(http.serverPort())); }
};

struct TestHarness {
    nodetool::EditorWindow window;
    // Declared after window so the MCP host is destroyed before the window.
    std::unique_ptr<nodetool::node_editor::mcp::EditorMcpHost> host;

    explicit TestHarness(const QString &app, const QString &workflowId = QStringLiteral("11111111111111111111111111111111"))
        : window(nullptr, {.cloudAccount = false}) {
        window.setCatalog(fixtureCatalog());
        const auto loaded = window.document()->load(
            {{"id", workflowId},
             {"name", "Test Workflow"},
             {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}});
        if (!loaded.ok) {
            qFatal("Failed to load test workflow: %s", qPrintable(loaded.error));
        }
        nodetool::mcp::CodeLimits limits;
        limits.deadline = 3s;
        limits.stopGrace = 300ms;
        host = std::make_unique<nodetool::node_editor::mcp::EditorMcpHost>(app, window, limits);
    }
};

}  // namespace

class EditorMcpTest final : public QObject {
    Q_OBJECT
    QString m_app;

private slots:
    void initTestCase() {
        m_app = QStringLiteral("tst-node-editor-mcp-") + QUuid::createUuid().toString(QUuid::Id128).left(8);
        QVERIFY2(QFileInfo(QStringLiteral(NT_MCP_RELAY)).isExecutable(), NT_MCP_RELAY);
    }

    void cleanupTestCase() {
        if (auto folder = nodetool::mcp::privateFolder(false)) {
            std::error_code error;
            std::filesystem::remove(folder.value() / (m_app.toStdString() + ".tools.json"), error);
        }
    }

    void catalogExcludesRunWorkflowAndClassifiesAll() {
        const auto catalog = nodetool::node_editor::mcp::EditorMcpHost::buildCatalog();
        QCOMPARE(catalog.commands().size(), std::size_t{19});
        QVERIFY(catalog.unclassified().empty());
        QVERIFY(!catalog.anyOpenWorld());
        QVERIFY(catalog.find("workflow", "run_workflow") == nullptr);

        const auto *getGraph = catalog.find("workflow", "get_graph");
        QVERIFY(getGraph != nullptr);
        if (!getGraph) { return; }
        QVERIFY(getGraph->hints.readOnly);
        QVERIFY(!getGraph->parameters.at("properties").contains("workflow_id"));

        const auto *addNode = catalog.find("workflow", "add_node");
        QVERIFY(addNode != nullptr);
        if (!addNode) { return; }
        QVERIFY(!addNode->hints.readOnly);
    }

    void relayListsToolsAndResourcesAndRecordsPresence() {
        const QString wfId = QStringLiteral("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        TestHarness harness(m_app, wfId);
        QVERIFY(harness.host->listening());

        const auto folder = nodetool::mcp::privateFolder(false);
        QVERIFY(static_cast<bool>(folder));
        const auto apps = nodetool::mcp::listApps(folder.value(), m_app.toStdString());
        QCOMPARE(apps.size(), std::size_t{1});
        QCOMPARE(QString::fromStdString(apps.front().info.at("active_workflow_id").get<std::string>()), wfId);
        QCOMPARE(QString::fromStdString(apps.front().info.at("workflow_ids").at(0).get<std::string>()), wfId);

        RelayClient client(m_app);
        QVERIFY(client.start());

        const auto tools = client.call(2, QStringLiteral("tools/list")).value("result").toObject().value("tools").toArray();
        QVERIFY(tools.size() >= 2);
        QJsonObject executeCode;
        QJsonObject runWorkflow;
        for (const auto &entry : tools) {
            const auto obj = entry.toObject();
            if (obj.value("name").toString() == QLatin1String("execute_code")) {
                executeCode = obj;
            } else if (obj.value("name").toString() == QLatin1String("run_workflow")) {
                runWorkflow = obj;
            }
        }
        QVERIFY(!executeCode.isEmpty());
        QCOMPARE(executeCode.value("annotations").toObject().value("openWorldHint").toBool(true), false);
        QVERIFY(executeCode.value("inputSchema").toObject().value("properties").toObject().contains("workflow_id"));

        QVERIFY(!runWorkflow.isEmpty());
        QCOMPARE(runWorkflow.value("annotations").toObject().value("openWorldHint").toBool(false), true);

        const auto resources =
            client.call(3, QStringLiteral("resources/list")).value("result").toObject().value("resources").toArray();
        QCOMPARE(resources.size(), 1);
        QCOMPARE(resources.at(0).toObject().value("uri").toString(), QStringLiteral("nodetool-node-editor://commands"));

        const auto doc = client.call(4, QStringLiteral("resources/read"),
                                     {{"uri", QStringLiteral("nodetool-node-editor://commands")}});
        const auto contents = doc.value("result").toObject().value("contents").toArray();
        QCOMPARE(contents.size(), 1);
        const QString commandDoc = contents.at(0).toObject().value("text").toString();
        QVERIFY(commandDoc.contains(QStringLiteral("workflow.add_node")));
        QVERIFY(commandDoc.contains(QStringLiteral("workflow.get_graph")));
        QVERIFY(!commandDoc.contains(QStringLiteral("workflow.run_workflow")));
    }

    void oneUndoRevertsTheWholeScript() {
        const QString wfId = QStringLiteral("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
        TestHarness harness(m_app, wfId);
        RelayClient client(m_app);
        QVERIFY(client.start());

        auto *stack = harness.window.document()->undoStack();
        const int before = stack->count();

        const auto answer = client.code(
            2,
            QStringLiteral("const initial = await workflow.get_graph();\n"
                           "await workflow.add_node({ id: 'n1', type: 'fixture.Text', position: { x: 0, y: 0 } });\n"
                           "await workflow.add_node({ id: 'n2', type: 'fixture.Text', position: { x: 200, y: 0 } });\n"
                           "await workflow.connect_nodes({ source_node_id: 'n1', source_handle: 'out', target_node_id: 'n2', target_handle: 'text' });\n"
                           "return { initialNodes: initial.nodes.length, afterNodes: (await workflow.get_graph()).nodes.length };"));
        QVERIFY2(!answer.isEmpty() && !isError(answer), qPrintable(QJsonDocument(answer).toJson()));

        const auto returned = QJsonDocument::fromJson(text(answer).toUtf8()).object();
        QCOMPARE(returned.value("initialNodes").toInt(-1), 0);
        QCOMPARE(returned.value("afterNodes").toInt(-1), 2);
        QCOMPARE(targetBlock(answer).value("edits").toInt(), 3);
        QCOMPARE(targetBlock(answer).value("target").toObject().value("workflow_id").toString(), wfId);
        QCOMPARE(harness.window.document()->nodeCount(), 2);
        QCOMPARE(harness.window.document()->edges().size(), 1);
        QVERIFY(!harness.host->callRunning());

        // All 3 edits share a single undo step.
        QCOMPARE(stack->count(), before + 1);
        stack->undo();
        QCOMPARE(harness.window.document()->nodeCount(), 0);
        QCOMPARE(harness.window.document()->edges().size(), 0);
        stack->redo();
        QCOMPARE(harness.window.document()->nodeCount(), 2);
        QCOMPARE(harness.window.document()->edges().size(), 1);

        // Read-only script adds no undo entry.
        const auto read = client.code(3, QStringLiteral("return (await workflow.get_graph()).nodes.length;"));
        QVERIFY(!isError(read));
        QCOMPARE(text(read), QStringLiteral("2"));
        QCOMPARE(stack->count(), before + 1);

        // workflow.undo() is refused inside execute_code.
        const auto undo = client.code(4, QStringLiteral("return await workflow.undo();"));
        QVERIFY(isError(undo));
        QVERIFY2(text(undo).contains(QStringLiteral("one undo step")), qPrintable(text(undo)));
    }

    void workflowIdBindingAndPrefix() {
        const QString firstId = QStringLiteral("111111111111aaaaaaaaaaaaaaaaaaaa");
        const QString secondId = QStringLiteral("222222222222bbbbbbbbbbbbbbbbbbbb");
        TestHarness harness(m_app, firstId);
        harness.window.newTab();
        harness.window.setCatalog(fixtureCatalog());
        QVERIFY(harness.window.document()->load(
            {{"id", secondId},
             {"name", "Second Workflow"},
             {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}}));
        QCOMPARE(harness.window.workflowId(), secondId);

        RelayClient client(m_app);
        QVERIFY(client.start());

        // Edit the background first tab using its 12-character hex prefix.
        const auto bg = client.code(
            2,
            QStringLiteral("await workflow.add_node({ id: 'bg1', type: 'fixture.Text', position: { x: 0, y: 0 } });\n"
                           "return (await workflow.get_graph()).nodes.length;"),
            {{"workflow_id", firstId.left(12)}});
        QVERIFY2(!bg.isEmpty() && !isError(bg), qPrintable(QJsonDocument(bg).toJson()));
        QCOMPARE(text(bg), QStringLiteral("1"));
        QCOMPARE(targetBlock(bg).value("target").toObject().value("workflow_id").toString(), firstId);

        // Active second tab stayed untouched; background first tab has the node.
        QCOMPARE(harness.window.document()->nodeCount(), 0);
        auto *firstTab = harness.window.tabForWorkflow(firstId);
        QVERIFY(firstTab != nullptr);
        QCOMPARE(firstTab->document()->nodeCount(), 1);

        // Unknown workflow_id is refused.
        const auto missing = client.code(3, QStringLiteral("return await workflow.get_graph();"),
                                         {{"workflow_id", QStringLiteral("99999999999999999999999999999999")}});
        QVERIFY(isError(missing));
        QVERIFY2(text(missing).contains(QStringLiteral("not open")), qPrintable(text(missing)));
    }

    void deadlineClosesMacroAndBannerShowsDuringCall() {
        TestHarness harness(m_app);
        harness.window.resize(1200, 800);
        harness.window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&harness.window));

        RelayClient client(m_app);
        QVERIFY(client.start());

        auto *stack = harness.window.document()->undoStack();
        const auto answer = client.code(
            2,
            QStringLiteral("await workflow.add_node({ id: 'n1', type: 'fixture.Text', position: { x: 0, y: 0 } });\n"
                           "while (true) {}"));
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains(QStringLiteral("ran past the limit")) &&
                     text(answer).contains(QStringLiteral("1 edit landed")),
                 qPrintable(text(answer)));
        QVERIFY(!harness.host->callRunning());
        QCOMPARE(harness.window.document()->nodeCount(), 1);
        QVERIFY(stack->canUndo());
        stack->undo();
        QCOMPARE(harness.window.document()->nodeCount(), 0);

        // Next call still succeeds; verify stop() cancels an active loop.
        client.sendCode(3, QStringLiteral("while (true) {}"));
        QTRY_VERIFY(harness.host->callRunning());
        harness.host->stop();
        const auto stopped = client.await(3);
        QVERIFY(isError(stopped));
        QVERIFY2(text(stopped).contains(QStringLiteral("Stop")), qPrintable(text(stopped)));
        QVERIFY(!harness.host->callRunning());

        // Runner recovers for a subsequent call.
        const auto next = client.code(4, QStringLiteral("return 'ok';"));
        QVERIFY(!isError(next));
        QCOMPARE(text(next), QStringLiteral("\"ok\""));
    }

    void directRunWorkflowTool() {
        const QString wfId = QStringLiteral("cccccccccccccccccccccccccccccccc");
        TestHarness harness(m_app, wfId);
        RelayClient client(m_app);
        QVERIFY(client.start());

        // Disconnected editor refuses run_workflow cleanly.
        const auto offline = client.call(2, QStringLiteral("tools/call"),
                                         {{"name", "run_workflow"}, {"arguments", QJsonObject{}}});
        QVERIFY(isError(offline));

        // Connected editor submits the run and returns its job_id.
        FakeWorkflowServer server;
        QVERIFY(server.listen());
        harness.window.session()->connectToServer(server.url(), {}, QStringLiteral("fixture-user"));
        QTRY_VERIFY(harness.window.session()->connected());

        const auto started = client.call(
            3, QStringLiteral("tools/call"),
            {{"name", "run_workflow"}, {"arguments", QJsonObject{{"params", QJsonObject{{"prompt", "hello"}}}}}});
        QVERIFY2(!started.isEmpty() && !isError(started), qPrintable(QJsonDocument(started).toJson()));
        const auto payload = QJsonDocument::fromJson(text(started).toUtf8()).object();
        QVERIFY(payload.value("ok").toBool());
        QCOMPARE(payload.value("workflow_id").toString(), wfId);
        QVERIFY(!payload.value("job_id").toString().isEmpty());
    }
};

QTEST_MAIN(EditorMcpTest)
#include "EditorMcpTest.moc"
