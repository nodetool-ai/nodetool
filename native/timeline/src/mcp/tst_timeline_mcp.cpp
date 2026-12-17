// The timeline's MCP server end to end: an MCP client speaks to the built
// nodetool-mcp-relay over its stdio, the relay reaches TimelineMcpHost in this
// process over its endpoint, and the host runs the guest's commands on a real
// TimelineChatHost. The test thread is the UI thread: each wait runs its
// event loop, so the host answers meanwhile.
#include "mcp/TimelineMcpHost.h"

#include "aiassist/AgentBridge.h"
#include "aiassist/AssistantCommands.h"
#include "chat/TimelineChatHost.h"
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"

#include "nodetool/mcp/local.h"

#include <nodetool/app_host/services_fake.h>

#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QUndoCommand>
#include <QUndoStack>
#include <QUuid>
#include <QtTest>

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

using namespace std::chrono_literals;

namespace {

const QString kBusy = QStringLiteral("Another agent call is running in NodeTool Timeline; retry in a few seconds.");

// An MCP client over the relay's stdio. Test thread only.
class RelayClient {
public:
    explicit RelayClient(const QString& app) {
        m_process.setProgram(QStringLiteral(NT_MCP_RELAY));
        m_process.setArguments({QStringLiteral("--app"), app, QStringLiteral("--title"), QStringLiteral("NodeTool Timeline")});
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
    RelayClient(const RelayClient&) = delete;
    RelayClient& operator=(const RelayClient&) = delete;
    RelayClient(RelayClient&&) = delete;
    RelayClient& operator=(RelayClient&&) = delete;

    bool start() {
        if (!m_process.waitForStarted(5000)) return false;
        const QJsonObject init = call(1000, QStringLiteral("initialize"), {{"protocolVersion", "2025-06-18"}});
        m_process.write(R"({"jsonrpc":"2.0","method":"notifications/initialized"})" "\n");
        return init.contains(QStringLiteral("result"));
    }
    void send(int id, const QString& method, const QJsonObject& params = {}) {
        const QJsonObject message{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}};
        m_process.write(QJsonDocument(message).toJson(QJsonDocument::Compact) + '\n');
    }
    void sendCode(int id, const QString& code) {
        send(id, QStringLiteral("tools/call"), {{"name", "execute_code"}, {"arguments", QJsonObject{{"code", code}}}});
    }
    // The answer to `id`, or an empty object after the timeout.
    QJsonObject await(int id, int timeoutMs = 20000) {
        QElapsedTimer timer;
        timer.start();
        while (timer.elapsed() < timeoutMs) {
            if (auto found = take(id)) return *found;
            QCoreApplication::processEvents(QEventLoop::AllEvents, 10);
            m_process.waitForReadyRead(5);
        }
        return {};
    }
    QJsonObject call(int id, const QString& method, const QJsonObject& params = {}) {
        send(id, method, params);
        return await(id);
    }
    QJsonObject code(int id, const QString& text) {
        sendCode(id, text);
        return await(id);
    }
    // True when a notification with `method` arrived within the timeout.
    bool awaitNotification(const QString& method, int timeoutMs = 10000) {
        QElapsedTimer timer;
        timer.start();
        while (timer.elapsed() < timeoutMs) {
            take(-1);
            if (m_notifications.removeOne(method)) return true;
            QCoreApplication::processEvents(QEventLoop::AllEvents, 10);
            m_process.waitForReadyRead(5);
        }
        return false;
    }

private:
    std::optional<QJsonObject> take(int id) {
        m_buffer += m_process.readAllStandardOutput();
        for (qsizetype end = m_buffer.indexOf('\n'); end >= 0; end = m_buffer.indexOf('\n')) {
            const auto document = QJsonDocument::fromJson(m_buffer.left(end));
            m_buffer.remove(0, end + 1);
            if (!document.isObject()) continue;
            if (document.object().contains(QStringLiteral("id"))) {
                m_answers.append(document.object());
            } else {
                m_notifications.append(document.object().value(QStringLiteral("method")).toString());
            }
        }
        for (qsizetype i = 0; i < m_answers.size(); ++i) {
            if (m_answers[i].value(QStringLiteral("id")).toInt() == id) return m_answers.takeAt(i);
        }
        return std::nullopt;
    }

    QProcess m_process;
    QByteArray m_buffer;
    QList<QJsonObject> m_answers;
    QStringList m_notifications;
};

const QStringList& forwardedTools() {
    static const QStringList names{"find_model", "list_providers", "list_models", "generate_text", "transcribe_audio"};
    return names;
}

// The MCP endpoint of a host's providers: it lists the forwarded tools as
// "The server's <name>.", and answers each call "found" after it keeps the
// call's params in `calls`.
std::function<nodetool::Result<nodetool::app::McpAnswer>(const nodetool::app::McpRequest&)> scriptedEndpoint(
    std::shared_ptr<std::vector<nodetool::mcp::Json>> calls) {
    return [calls = std::move(calls)](const nodetool::app::McpRequest& request) -> nodetool::Result<nodetool::app::McpAnswer> {
        using nodetool::mcp::Json;
        const Json message = Json::parse(request.body);
        const std::string method = message.value("method", std::string());
        if (method == "notifications/initialized") return nodetool::app::McpAnswer{202, {}, {}, {}};
        Json result = Json::object();
        if (method == "initialize") {
            result = Json{{"protocolVersion", "2025-06-18"}, {"capabilities", Json::object()}};
        } else if (method == "tools/list") {
            result["tools"] = Json::array();
            for (const QString& name : forwardedTools()) {
                result["tools"].push_back(Json{{"name", name.toStdString()},
                                               {"description", "The server's " + name.toStdString() + "."},
                                               {"inputSchema", {{"type", "object"}, {"properties", {{"capability", {{"type", "string"}}}}}}}});
            }
        } else if (method == "tools/call") {
            calls->push_back(message.at("params"));
            result = Json{{"content", Json::array({Json{{"type", "text"}, {"text", "found"}}})}};
        }
        return nodetool::app::McpAnswer{200, "application/json", {}, Json{{"jsonrpc", "2.0"}, {"id", message.at("id")}, {"result", result}}.dump()};
    };
}

QStringList toolNames(const QJsonObject& answer) {
    QStringList names;
    for (const auto& tool : answer.value("result").toObject().value("tools").toArray()) names.append(tool.toObject().value("name").toString());
    return names;
}

QJsonArray content(const QJsonObject& answer) { return answer.value("result").toObject().value("content").toArray(); }
QString text(const QJsonObject& answer) { return content(answer).at(0).toObject().value("text").toString(); }
bool isError(const QJsonObject& answer) { return answer.value("result").toObject().value("isError").toBool(); }
// The last block of every execute_code result: {target, edits}.
QJsonObject targetBlock(const QJsonObject& answer) {
    const auto blocks = content(answer);
    return QJsonDocument::fromJson(blocks.at(blocks.size() - 1).toObject().value("text").toString().toUtf8()).object();
}

// One timeline window: its model, its chat host and the MCP host. The
// dispatch runs the chat host's tools, and holds the reply of capture_frame
// as a command that answers later. Test thread only.
class Window {
public:
    explicit Window(const QString& app, nt::mcp::TimelineMcpStore::Services services = {}) : chatHost(model, clock) {
        model.setTimeline(nt::Timeline{});
        nodetool::mcp::CodeLimits limits;
        limits.deadline = 3s;
        limits.stopGrace = 300ms;
        host = std::make_unique<nt::mcp::TimelineMcpHost>(
            app, model,
            [this](const QString& tool, const QVariantMap& args, std::function<void(QVariantMap)> reply) {
                if (tool == QStringLiteral("ui_timeline_capture_frame")) {
                    held.push_back(std::move(reply));
                    return;
                }
                reply(chatHost.execute(tool, args));
            },
            [] { return nt::mcp::TimelineMcpHost::ProjectInfo{QStringLiteral("p-test"), QStringLiteral("Test Project")}; },
            std::move(services), limits);
    }
    QString timelineId() const { return chatHost.context().value(QStringLiteral("timeline_id")).toString(); }

    TimelineModel model;
    PlaybackClock clock;
    nt::chat::TimelineChatHost chatHost;
    std::vector<std::function<void(QVariantMap)>> held;
    // Declared last: destroyed first, while the model it borrows lives.
    std::unique_ptr<nt::mcp::TimelineMcpHost> host;
};

}  // namespace

class TestTimelineMcp : public QObject {
    Q_OBJECT
    QString m_app;

private slots:
    void initTestCase() {
        m_app = QStringLiteral("tst-timeline-mcp-") + QUuid::createUuid().toString(QUuid::Id128).left(8);
        QVERIFY2(QFileInfo(QStringLiteral(NT_MCP_RELAY)).isExecutable(), NT_MCP_RELAY);
    }
    void cleanupTestCase() {
        if (auto folder = nodetool::mcp::privateFolder(false)) {
            std::error_code error;
            std::filesystem::remove(folder.value() / (m_app.toStdString() + ".tools.json"), error);
        }
    }

    void catalogHasNoPaidCommand() {
        // The lists the catalog starts from hold the paid commands.
        QStringList offered;
        for (const auto& tool : nt::aiassist::assistantTools()) offered.append(tool.toObject().value("name").toString());
        for (const auto& tool : nt::aiassist::AssistantCommands::tools()) offered.append(tool.toMap().value("name").toString());
        QVERIFY(offered.contains("ui_timeline_generate_clip"));
        QVERIFY(offered.contains("ui_timeline_music_generate"));
        const auto catalog = nt::mcp::TimelineMcpHost::buildCatalog();
        for (const auto& command : catalog.commands()) {
            QVERIFY2(!nt::mcp::TimelineMcpHost::paidTools().contains(QString::fromStdString(command.tool)), command.tool.c_str());
            QVERIFY2(!command.hints.openWorld, command.tool.c_str());
            QVERIFY2(command.object != "timeline" || command.classified, command.tool.c_str());
        }
        QVERIFY(!catalog.anyOpenWorld());
        const auto* state = catalog.find("timeline", "get_state");
        QVERIFY(state != nullptr && state->hints.readOnly);
        QVERIFY(!state->parameters.at("properties").contains("timeline_id"));
        const auto* marker = catalog.find("timeline", "add_marker");
        QVERIFY(marker != nullptr && !marker->hints.readOnly);
        QVERIFY(catalog.find("timeline", "run_command") != nullptr);
    }

    void relayListsTheToolsAndTheRecordNamesTheTimeline() {
        Window window(m_app);
        QVERIFY(window.host->listening());
        const auto folder = nodetool::mcp::privateFolder(false);
        QVERIFY(static_cast<bool>(folder));
        const auto apps = nodetool::mcp::listApps(folder.value(), m_app.toStdString());
        QCOMPARE(apps.size(), std::size_t{1});
        QCOMPARE(QString::fromStdString(apps.front().info.at("timeline_ids").at(0).get<std::string>()), window.timelineId());
        QCOMPARE(QString::fromStdString(apps.front().info.at("project_name").get<std::string>()), QStringLiteral("Test Project"));
        RelayClient client(m_app);
        QVERIFY(client.start());
        const auto tools = client.call(2, "tools/list").value("result").toObject().value("tools").toArray();
        QVERIFY(!tools.isEmpty());
        const auto code = tools.at(0).toObject();
        QCOMPARE(code.value("name").toString(), QStringLiteral("execute_code"));
        QCOMPARE(code.value("annotations").toObject().value("openWorldHint").toBool(true), false);
    }

    void oneUndoRevertsTheWholeScript() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        auto* stack = window.model.undoStack();
        const int before = stack->count();
        const auto answer = client.code(2, "const state = await timeline.get_state();\n"
                                           "await timeline.add_marker({ timeMs: 100, label: 'a' });\n"
                                           "await timeline.add_marker({ timeMs: 200, label: 'b' });\n"
                                           "return { before: (state.markers || []).length, id: state.timeline_id };");
        QVERIFY2(!answer.isEmpty() && !isError(answer), qPrintable(QJsonDocument(answer).toJson()));
        const auto returned = QJsonDocument::fromJson(text(answer).toUtf8()).object();
        QCOMPARE(returned.value("before").toInt(-1), 0);
        QCOMPARE(returned.value("id").toString(), window.timelineId());
        QCOMPARE(targetBlock(answer).value("edits").toInt(), 2);
        QCOMPARE(targetBlock(answer).value("target").toObject().value("timeline_id").toString(), window.timelineId());
        QCOMPARE(window.model.markers().size(), 2);
        QVERIFY(!window.host->callRunning());
        // One plain entry, not a macro.
        QCOMPARE(stack->count(), before + 1);
        QCOMPARE(stack->command(stack->index() - 1)->childCount(), 0);
        stack->undo();
        QCOMPARE(window.model.markers().size(), 0);
        stack->redo();
        QCOMPARE(window.model.markers().size(), 2);
        // A call that edits nothing leaves no undo entry.
        const auto read = client.code(3, "return (await timeline.get_state()).markers.length;");
        QCOMPARE(text(read), QStringLiteral("2"));
        QCOMPARE(stack->count(), before + 1);
        // Undo inside the script would undo the script itself.
        const auto undo = client.code(4, "return await timeline.run_command({ command: 'undo' });");
        QVERIFY(isError(undo));
        QVERIFY2(text(undo).contains("one undo step"), qPrintable(text(undo)));
    }

    void theDeadlineStopsTheCodeAndClosesTheMacro() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        auto* stack = window.model.undoStack();
        const auto answer = client.code(2, "await timeline.add_marker({ timeMs: 9 });\nwhile (true) {}");
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("ran past the limit") && text(answer).contains("1 edit landed"), qPrintable(text(answer)));
        QVERIFY(!window.host->callRunning());
        QCOMPARE(window.model.markers().size(), 1);
        QVERIFY(stack->canUndo());
        stack->undo();
        QCOMPARE(window.model.markers().size(), 0);
        // The runner takes the next call.
        QCOMPARE(text(client.code(3, "return 'next';")), QStringLiteral("\"next\""));
    }

    void aThrownErrorIsAnErrorResult() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        const auto answer = client.code(2, "throw new Error('the guest gave up');");
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("the guest gave up"), qPrintable(text(answer)));
        QVERIFY(!window.host->callRunning());
    }

    void stopEndsTheWaitOnADeferredCommand() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        auto* stack = window.model.undoStack();
        client.sendCode(2, "await timeline.add_marker({ timeMs: 7 });\nawait timeline.capture_frame({ atMs: 0 });\nreturn 'never';");
        QTRY_VERIFY_WITH_TIMEOUT(!window.held.empty(), 20000);
        QVERIFY(window.host->callRunning());
        QCOMPARE(window.model.markers().size(), 1);
        // User undo is blocked while the call runs.
        QVERIFY(!stack->canUndo());
        stack->undo();
        QCOMPARE(window.model.markers().size(), 1);
        window.host->stop();
        const auto answer = client.await(2);
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("The user pressed Stop in NodeTool Timeline") && text(answer).contains("1 edit landed"),
                 qPrintable(text(answer)));
        QVERIFY(!window.host->callRunning());
        stack->undo();
        QCOMPARE(window.model.markers().size(), 0);
        // A reply after the stop changes nothing.
        window.held.front()({{"ok", true}});
        QCOMPARE(text(client.code(3, "return 1;")), QStringLiteral("1"));
    }

    void aSecondCallIsBusy() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        client.sendCode(2, "await timeline.capture_frame({ atMs: 0 });\nreturn 'first';");
        QTRY_VERIFY_WITH_TIMEOUT(!window.held.empty(), 20000);
        const auto second = client.code(3, "return 'second';");
        QVERIFY(isError(second));
        QCOMPARE(text(second), kBusy);
        window.held.front()({{"ok", true}, {"frames", QVariantList{}}});
        const auto first = client.await(2);
        QVERIFY(!isError(first));
        QCOMPARE(text(first), QStringLiteral("\"first\""));
    }

    void aTimelineThatIsNotOpenIsRefused() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        const auto answer = client.call(
            2, "tools/call", {{"name", "execute_code"}, {"arguments", QJsonObject{{"code", "return 1;"}, {"timeline_id", "0123456789ab"}}}});
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("is not open"), qPrintable(text(answer)));
        QVERIFY(!window.host->callRunning());
    }

    void unknownArgumentsAreRefusedAndBothSpellingsWork() {
        Window window(m_app);
        RelayClient client(m_app);
        QVERIFY(client.start());
        // A guest command: the wrong key throws before the command runs.
        auto answer = client.code(2, "return await timeline.capture_frame({ timeMs: 2000 });");
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("timeline.capture_frame does not take timeMs. Its arguments: at_ms, width. Did you mean at_ms?"),
                 qPrintable(text(answer)));
        QVERIFY(window.held.empty());
        // snake_case reaches the camelCase name of the assistant's schema, and help shows snake_case.
        answer = client.code(3, "await timeline.add_marker({ time_ms: 300, label: 'snake' });\n"
                                "return Object.keys(timeline.help('add_marker').parameters.properties);");
        QVERIFY2(!isError(answer), qPrintable(text(answer)));
        QVERIFY2(text(answer).contains("\"time_ms\"") && !text(answer).contains("timeMs"), qPrintable(text(answer)));
        QCOMPARE(window.model.markers().size(), 1);
        QCOMPARE(window.model.markers().front().toMap().value("timeMs").toDouble(), 300.0);

        // A direct tool refuses the same way.
        const auto direct = [&client](int id, const char* name, const QJsonObject& arguments) {
            return client.call(id, "tools/call", {{"name", name}, {"arguments", arguments}});
        };
        answer = direct(4, "view_image", {{"timeMs", 1}});
        QVERIFY(isError(answer));
        QCOMPARE(text(answer), QStringLiteral("view_image does not take timeMs. Its arguments: asset_id, time. Did you mean time?"));
        // The arguments the binding reads pass: the check let the call reach the store.
        answer = direct(5, "view_image", {{"time", 1}, {"project", "Test Project"}, {"timeline_id", window.timelineId()}});
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("cannot capture a timeline frame"), qPrintable(text(answer)));
        // A forwarded provider tool takes the endpoint's own check. With no project open, it says so.
        answer = direct(6, "find_model", {{"capability", "text_to_image"}, {"provider", "fal_ai"}});
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains("No project is open in NodeTool Timeline"), qPrintable(text(answer)));
    }

    // `nodetool mcp install --timeline` clients list the tools through the
    // relay, which reads the tools cache. The provider tools that the host's
    // MCP endpoint lists are in it with the endpoint's own schemas, under
    // their own names, and a call through the relay reaches the endpoint.
    void relayListsAndCallsTheForwardedProviderTools() {
        const QStringList forwarded = forwardedTools();
        auto providers = std::make_shared<nodetool::app::fake::FakeProviders>();
        auto calls = std::make_shared<std::vector<nodetool::mcp::Json>>();
        providers->setMcp(scriptedEndpoint(calls));
        nt::mcp::TimelineMcpStore::Services services;
        services.providers = [providers] { return nodetool::app::fake::services(providers); };
        Window window(m_app, std::move(services));
        RelayClient client(m_app);
        QVERIFY(client.start());
        QJsonArray tools;
        const auto listed = [&client, &tools, &forwarded](int id) {
            tools = client.call(id, "tools/list").value("result").toObject().value("tools").toArray();
            QStringList names;
            for (const auto& tool : std::as_const(tools)) names.append(tool.toObject().value("name").toString());
            return std::ranges::all_of(forwarded, [&names](const QString& name) { return names.contains(name); });
        };
        int id = 2;
        QTRY_VERIFY_WITH_TIMEOUT(listed(id++), 10000);
        for (const auto& tool : std::as_const(tools)) {
            const QJsonObject object = tool.toObject();
            if (!forwarded.contains(object.value("name").toString())) continue;
            QCOMPARE(object.value("description").toString(), QStringLiteral("The server's %1.").arg(object.value("name").toString()));
        }
        const auto answer = client.call(100, "tools/call", {{"name", "find_model"}, {"arguments", QJsonObject{{"capability", "text_to_image"}}}});
        QVERIFY2(!isError(answer), qPrintable(text(answer)));
        QCOMPARE(text(answer), QStringLiteral("found"));
        QCOMPARE(calls->size(), std::size_t{1});
        QCOMPARE(calls->front().at("arguments"), (nodetool::mcp::Json{{"capability", "text_to_image"}}));
    }

    // An agent's first tools/list, with no list of an earlier run and a host
    // whose endpoint does not run: the relay asks the app, the app starts the
    // endpoint and waits for its list, and the relay passes the app's
    // notifications/tools/list_changed on. Opening the host starts nothing.
    void firstListWaitsForTheEndpointAndTellsTheClient() {
        // A name of its own, as short as m_app: a socket path has a length limit.
        const QString app = QStringLiteral("tst-mcp-first-") + QUuid::createUuid().toString(QUuid::Id128).left(8);
        struct ToolsCacheCleanup {
            explicit ToolsCacheCleanup(const QString& appName) {
                if (auto folder = nodetool::mcp::privateFolder(false)) {
                    path = folder.value() / (appName.toStdString() + ".tools.json");
                }
            }
            ~ToolsCacheCleanup() noexcept {
                if (!path.empty()) {
                    std::error_code error;
                    std::filesystem::remove(path, error);
                }
            }
            ToolsCacheCleanup(const ToolsCacheCleanup&) = delete;
            ToolsCacheCleanup& operator=(const ToolsCacheCleanup&) = delete;
            std::filesystem::path path;
        };
        const ToolsCacheCleanup cleanup(app);
        auto providers = std::make_shared<nodetool::app::fake::FakeProviders>();
        providers->setReady(false);
        providers->setMcp(scriptedEndpoint(std::make_shared<std::vector<nodetool::mcp::Json>>()));
        nt::mcp::TimelineMcpStore::Services services;
        services.providers = [providers] { return nodetool::app::fake::services(providers); };
        {
            Window window(app, std::move(services));
            QTest::qWait(50);
            QVERIFY(providers->calls().empty());

            RelayClient client(app);
            QVERIFY(client.start());
            const QStringList names = toolNames(client.call(2, "tools/list"));
            for (const QString& name : forwardedTools()) QVERIFY2(names.contains(name), qPrintable(names.join(", ")));
            QVERIFY(client.awaitNotification(QStringLiteral("notifications/tools/list_changed")));
        }
    }
};

QTEST_MAIN(TestTimelineMcp)
#include "tst_timeline_mcp.moc"
