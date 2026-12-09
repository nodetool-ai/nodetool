#include "mcp/EditorMcpHost.h"

#include "host/EditorHost.h"
#include "mcp/EditorMcpJson.h"
#include "ui/EditorWindow.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/app_host/services.h>

#include <QCoreApplication>
#include <QDateTime>
#include <QDebug>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonObject>
#include <QMetaObject>
#include <QPointer>
#include <QRegularExpression>
#include <QUndoCommand>
#include <QUndoStack>

#include <array>
#include <chrono>
#include <exception>
#include <span>
#include <string_view>
#include <utility>

namespace nodetool::node_editor::mcp {

namespace {

namespace core = nodetool::mcp;
using nodetool::mcp::Json;

constexpr std::string_view kToolPrefix = "ui_";
constexpr const char *kAppTitle = "NodeTool Node Editor";
constexpr const char *kRunWorkflowTool = "run_workflow";
constexpr std::chrono::seconds kFirstListWait{10};
constexpr std::array<std::string_view, 2> kBinding{"project", "workflow_id"};

std::string textField(const Json &object, const char *key) {
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

Json refusal(const std::string &message) { return Json{{"ok", false}, {"error", message}}; }

bool idMatches(const QString &wanted, const QString &candidate) {
    if (wanted.isEmpty() || candidate.isEmpty()) {
        return false;
    }
    if (wanted == candidate) {
        return true;
    }
    static const QRegularExpression kShortHex(QStringLiteral("^[0-9a-f]{12}$"));
    static const QRegularExpression kFullHex(QStringLiteral("^[0-9a-f]{32}$"));
    return kShortHex.match(wanted).hasMatch() && kFullHex.match(candidate).hasMatch() && candidate.startsWith(wanted);
}

std::optional<core::CommandHints> classifyWorkflowTool(std::string_view tool) {
    if (tool == "ui_get_graph" || tool == "ui_search_nodes" || tool == "ui_search_models" ||
        tool == "ui_focus_nodes" || tool == "ui_paste") {
        return core::CommandHints{true, false, false};
    }
    if (tool == "ui_add_node" || tool == "ui_connect_nodes" || tool == "ui_move_node" ||
        tool == "ui_set_node_title" || tool == "ui_open_workflow" || tool == "ui_open_document" ||
        tool == "ui_new_workflow" || tool == "ui_switch_tab" || tool == "ui_copy") {
        return core::CommandHints{false, false, false};
    }
    if (tool == "ui_update_node_data" || tool == "ui_delete_node" || tool == "ui_delete_edge" ||
        tool == "ui_apply_graph_patch" || tool == "ui_undo") {
        return core::CommandHints{false, true, false};
    }
    return std::nullopt;
}

Json directRunWorkflowTool() {
    Json schema{
        {"type", "object"},
        {"properties",
         {{"workflow_id", {{"type", "string"}, {"description", "Workflow ID to run. Defaults to the open workflow."}}},
          {"params", {{"type", "object"}, {"description", "Optional input parameters for the workflow."}}},
          {"wait", {{"type", "boolean"}, {"description", "Wait for the run to complete before returning."}}},
          {"timeout_seconds", {{"type", "integer"}, {"description", "Max wait seconds when wait is true (1-1800)."}}}}},
        {"additionalProperties", false}};
    std::string description = "Run the open workflow in NodeTool Node Editor.";
    for (const auto &entryVal : EditorWindow::agentToolManifest()) {
        const auto entry = entryVal.toObject();
        if (entry[QStringLiteral("name")].toString() != QLatin1String("ui_run_workflow")) {
            continue;
        }
        const Json raw = mcpJson(entry);
        if (const auto d = raw.find("description"); d != raw.end() && d->is_string() && !d->get_ref<const std::string &>().empty()) {
            description = d->get<std::string>();
        }
        if (const auto p = raw.find("parameters"); p != raw.end() && p->is_object()) {
            schema = *p;
            schema["type"] = "object";
            // workflow_id defaults to the bound workflow tab.
            if (auto req = schema.find("required"); req != schema.end() && req->is_array()) {
                Json kept = Json::array();
                for (const auto &item : *req) {
                    if (!item.is_string() || item.get_ref<const std::string &>() != "workflow_id") {
                        kept.push_back(item);
                    }
                }
                *req = std::move(kept);
            }
        }
        break;
    }
    return Json{
        {"name", kRunWorkflowTool},
        {"title", "Run workflow"},
        {"description", description},
        {"inputSchema", schema},
        {"annotations",
         {{"title", "Run workflow"},
          {"readOnlyHint", false},
          {"destructiveHint", false},
          {"idempotentHint", false},
          {"openWorldHint", true}}},
    };
}

}  // namespace

// UI thread only. Owned by EditorMcpHost, destroyed after m_sessions.
class EditorMcpHost::ServedTools final : public core::ToolProvider {
public:
    explicit ServedTools(EditorMcpHost &host) : m_host(host) {}

    void listTools(ToolsDone done) override {
        EditorMcpProxy &proxy = *m_host.m_proxy;
        if (!proxy.tools().empty()) {
            proxy.refreshIfReady();
            answer(std::move(done));
            return;
        }
        proxy.listNow(kFirstListWait, [host = QPointer<EditorMcpHost>(&m_host), done = std::move(done)]() mutable {
            if (host) {
                host->m_served->answer(std::move(done));
            }
        });
    }

    void callTool(const std::string &name, Json arguments, CallDone done) override {
        if (EditorMcpProxy::handles(name)) {
            m_host.callProxied(name, std::move(arguments), std::move(done));
            return;
        }
        m_host.m_tools->callTool(name, std::move(arguments), std::move(done));
    }

    Json resources() const override { return m_host.m_tools->resources(); }
    Json readResource(const std::string &uri) const override { return m_host.m_tools->readResource(uri); }

private:
    void answer(ToolsDone done) const {
        const Json forwarded = m_host.m_proxy->tools();
        m_host.m_tools->listTools([forwarded, done = std::move(done)](std::variant<Json, core::RpcError> listed) mutable {
            if (auto *tools = std::get_if<Json>(&listed)) {
                for (const auto &tool : forwarded) {
                    tools->push_back(tool);
                }
            }
            done(std::move(listed));
        });
    }

    EditorMcpHost &m_host;
};

core::CommandCatalog EditorMcpHost::buildCatalog() {
    QJsonArray filtered;
    for (const auto &entry : EditorWindow::agentToolManifest()) {
        if (entry.toObject()[QStringLiteral("name")].toString() == QLatin1String("ui_run_workflow")) {
            continue;
        }
        filtered.append(entry);
    }
    core::CommandCatalog catalog;
    catalog.add("workflow", mcpJson(filtered), kToolPrefix, classifyWorkflowTool, "workflow_id");
    return catalog;
}

EditorMcpHost::EditorMcpHost(const QString &app, EditorWindow &window, core::CodeLimits limits, QObject *parent)
    : QObject(parent),
      m_app(app.toStdString()),
      m_window(window),
      m_limits(limits),
      m_surface{"workflow", kAppTitle, "nodetool-node-editor", "workflow_id", "workflow"},
      m_catalog(buildCatalog()),
      m_proxy(std::make_unique<EditorMcpProxy>(
          [windowPtr = QPointer<EditorWindow>(&window)]() -> std::shared_ptr<nodetool::app::Providers> {
              if (!windowPtr) {
                  return nullptr;
              }
              auto *active = windowPtr->activeEditor();
              const auto editorHost = active ? active->currentHost() : windowPtr->currentHost();
              if (!editorHost) {
                  return nullptr;
              }
              const auto services = editorHost->app().services();
              return services ? services->providers() : nullptr;
          },
          this)) {
    const auto postToUi = [this](std::function<void()> task) { post(std::move(task)); };
    try {
        m_runner = std::make_unique<core::CodeRunner>(
            m_catalog, m_surface,
            [this](const core::Command &command, Json arguments, const Json &target, core::CodeRunner::Reply reply) {
                dispatchCommand(command, std::move(arguments), target, reply);
            },
            postToUi, m_limits);
    } catch (const std::exception &error) {
        qWarning().noquote() << "MCP: code runner thread did not start:" << error.what();
    }

    Json directTools = Json::array();
    Json runTool = directRunWorkflowTool();
    m_directSchemas[kRunWorkflowTool] = runTool.value("inputSchema", Json::object());
    directTools.push_back(std::move(runTool));

    core::CodeTools::Hooks hooks;
    hooks.begin = [this](const Json &arguments) { return beginCall(arguments); };
    hooks.end = [this](const Json &) { endCall(); };
    m_tools = std::make_unique<core::CodeTools>(
        m_catalog, m_surface, m_limits, m_runner.get(), std::move(directTools),
        [this](const std::string &name, Json arguments, core::ToolProvider::CallDone done) {
            callDirect(name, std::move(arguments), std::move(done));
        },
        "NodeTool Node Editor could not start its code runner. Restart the app, then retry.", std::move(hooks));
    m_served = std::make_unique<ServedTools>(*this);

    connect(m_proxy.get(), &EditorMcpProxy::toolsChanged, this, &EditorMcpHost::forwardedToolsChanged);
    connect(&m_window, &EditorWindow::tabsChanged, this, &EditorMcpHost::refreshPresence);
    connect(&m_window, &EditorWindow::panelChanged, this, &EditorMcpHost::refreshPresence);
    connect(&m_window, &EditorWindow::localHostOpened, this, [this](const std::shared_ptr<node_editor::EditorHost> &) {
        if (m_proxy) { m_proxy->refreshIfReady(); }
    });
    if (auto *gui = qobject_cast<QGuiApplication *>(QCoreApplication::instance())) {
        connect(gui, &QGuiApplication::applicationStateChanged, this, [this](Qt::ApplicationState) { refreshPresence(); });
        connect(gui, &QGuiApplication::focusWindowChanged, this, [this](QWindow *) { refreshPresence(); });
    }
    listen();
}

EditorMcpHost::~EditorMcpHost() {
    if (m_call) {
        m_window.setAgentEditing(false);
    }
    // Join sessions IO thread, remove presence, then join QuickJS worker thread before ~QObject.
    m_sessions.reset();
    m_presence.reset();
    m_served.reset();
    m_tools.reset();
    m_runner.reset();
}

void EditorMcpHost::post(std::function<void()> task) {
    QMetaObject::invokeMethod(this, [task = std::move(task)]() mutable { task(); }, Qt::QueuedConnection);
}

void EditorMcpHost::listen() {
    auto folder = core::privateFolder(true);
    if (!folder) {
        qWarning().noquote() << "MCP: endpoint folder unavailable:" << QString::fromStdString(folder.error().message);
        return;
    }
    m_dir = folder.value();
    if (const Json cached = core::readToolsCache(m_dir, m_app); cached.is_object()) {
        if (const auto proxied = cached.find("proxied"); proxied != cached.end() && proxied->is_array()) {
            m_proxy->restore(*proxied);
        }
    }
    const std::string instance = core::processInstance(m_app);
    const core::Endpoint endpoint = core::endpointIn(m_dir, instance);
    const core::ServerInfo info{
        "nodetool-node-editor",
        QCoreApplication::applicationVersion().isEmpty() ? std::string("0.1.0") : QCoreApplication::applicationVersion().toStdString(),
        "Controls the running NodeTool Node Editor through execute_code (workflow.*), run_workflow, and provider tools.",
        true};
    auto sessions = std::make_unique<core::LocalSessions>(
        info, *m_served, [this](std::function<void()> task) { post(std::move(task)); });
    if (auto listened = sessions->listen(endpoint); !listened) {
        qWarning().noquote() << "MCP: endpoint did not listen:" << QString::fromStdString(listened.error().message);
        return;
    }
    m_sessions = std::move(sessions);
    m_presence = std::make_unique<core::AppPresence>(m_dir, instance, endpoint);
    refreshPresence();
    saveToolsCache();
    m_proxy->refreshIfReady();
}

void EditorMcpHost::saveToolsCache() {
    if (m_dir.empty() || !m_tools) {
        return;
    }
    Json cache = m_tools->cache();
    if (m_proxy && !m_proxy->tools().empty()) {
        cache["proxied"] = m_proxy->tools();
        if (auto tools = cache.find("tools"); tools != cache.end() && tools->is_array()) {
            for (const auto &tool : m_proxy->tools()) {
                tools->push_back(tool);
            }
        }
    }
    if (auto written = core::writeToolsCache(m_dir, m_app, cache); !written) {
        qWarning().noquote() << "MCP: tools cache not written:" << QString::fromStdString(written.error().message);
    }
}

void EditorMcpHost::forwardedToolsChanged() {
    saveToolsCache();
    if (m_sessions) {
        m_sessions->notifyToolsChanged();
    }
}

EditorMcpHost::ProjectInfo EditorMcpHost::project() const {
    return {m_window.activeProject(), m_window.projectName()};
}

void EditorMcpHost::refreshPresence() {
    if (!m_presence) {
        return;
    }
    const bool focused = qobject_cast<QGuiApplication *>(QCoreApplication::instance()) != nullptr &&
                         QGuiApplication::applicationState() == Qt::ApplicationActive &&
                         QGuiApplication::focusWindow() != nullptr;
    const bool wasFocused = m_presenceInfo.is_object() && m_presenceInfo.value("focused", false);
    if (focused && !wasFocused) {
        m_focusedAtMs = QDateTime::currentMSecsSinceEpoch();
    }
    const ProjectInfo info = project();
    Json workflows = Json::array();
    for (const auto &id : m_window.openWorkflowIds()) {
        workflows.push_back(id.toStdString());
    }
    const QString activeId = m_window.workflowId();
    Json record{{"project_id", info.id.toStdString()},
                {"project_name", info.name.toStdString()},
                {"workflow_ids", std::move(workflows)},
                {"active_workflow_id", activeId.toStdString()},
                {"focused", focused},
                {"focused_at_ms", m_focusedAtMs}};
    if (record == m_presenceInfo) {
        return;
    }
    if (auto written = m_presence->update(record); !written) {
        qWarning().noquote() << "MCP: the app record was not written:" << QString::fromStdString(written.error().message);
        return;
    }
    m_presenceInfo = std::move(record);
}

std::variant<Json, std::string> EditorMcpHost::bind(const Json &arguments) const {
    auto *active = m_window.activeEditor();
    if (!active) {
        return std::string("No workflow tab is open in NodeTool Node Editor.");
    }
    const ProjectInfo info = project();
    if (const std::string wantedProject = textField(arguments, "project"); !wantedProject.empty()) {
        const QString text = QString::fromStdString(wantedProject);
        const bool isPersonalOpen = info.id.isEmpty() && info.name.compare(QLatin1String("Personal"), Qt::CaseInsensitive) == 0;
        const bool personalAlias = isPersonalOpen && (text == QLatin1String("default") || text.startsWith(QLatin1String("personal:")));
        const bool matches = idMatches(text, info.id) || (!info.name.isEmpty() && text == info.name) || personalAlias;
        if (!matches) {
            const std::string openProject = info.name.isEmpty() && info.id.isEmpty()
                                                ? std::string("no project")
                                                : "project " + (info.name.isEmpty() ? info.id : info.name).toStdString();
            return "Project " + wantedProject + " is not open in this NodeTool Node Editor window. It has " + openProject + " open.";
        }
    }
    QString boundWorkflowId = active->workflowId();
    if (const auto given = arguments.find("workflow_id"); given != arguments.end() && !given->is_null()) {
        const std::string wanted = given->is_string() ? given->get<std::string>() : core::dumpJson(*given);
        auto *tab = given->is_string() ? m_window.tabForWorkflow(QString::fromStdString(wanted)) : nullptr;
        if (!tab) {
            return "Workflow " + wanted + " is not open in NodeTool Node Editor. The active workflow is " +
                   boundWorkflowId.toStdString() + ".";
        }
        boundWorkflowId = tab->workflowId();
    }
    return Json{{"project", info.id.toStdString()},
                {"project_name", info.name.toStdString()},
                {"workflow_id", boundWorkflowId.toStdString()}};
}

std::variant<Json, std::string> EditorMcpHost::beginCall(const Json &arguments) {
    if (m_call) {
        return std::string("Another agent call is running in NodeTool Node Editor; retry in a few seconds.");
    }
    auto bound = bind(arguments);
    if (std::holds_alternative<std::string>(bound)) {
        return bound;
    }
    const QString wfId = QString::fromStdString(textField(std::get<Json>(bound), "workflow_id"));
    auto *tab = m_window.tabForWorkflow(wfId);
    if (!tab || !tab->document()) {
        return std::string("No workflow document is open in NodeTool Node Editor.");
    }
    auto *stack = tab->document()->undoStack();
    m_call = Call{QPointer<EditorWindow>(tab), wfId, stack->index(), true};
    stack->beginMacro(QStringLiteral("Agent edit"));
    m_undoWatch = connect(stack, &QUndoStack::indexChanged, this, [this] {
        if (m_call) {
            m_call->macroOpen = false;
        }
    });
    m_window.setAgentEditing(true, [self = QPointer<EditorMcpHost>(this)] {
        if (self) {
            self->stop();
        }
    });
    emit callRunningChanged();
    return bound;
}

void EditorMcpHost::endCall() {
    auto taken = std::exchange(m_call, std::nullopt);
    if (!taken) {
        return;
    }
    const Call call = std::move(*taken);
    disconnect(m_undoWatch);
    if (call.macroOpen && call.tab && call.tab->document()) {
        closeMacro(*call.tab, call.undoIndex);
    }
    m_window.setAgentEditing(false);
    refreshPresence();
    emit callRunningChanged();
}

void EditorMcpHost::closeMacro(EditorWindow &tab, int undoIndex) {
    auto *stack = tab.document()->undoStack();
    stack->endMacro();
    if (stack->index() != undoIndex + 1 || stack->count() != undoIndex + 1) {
        return;
    }
    auto *macro = const_cast<QUndoCommand *>(stack->command(undoIndex));
    if (macro->childCount() == 0) {
        macro->setObsolete(true);
        stack->undo();
    }
}

void EditorMcpHost::stop() {
    if (m_runner && m_call) {
        m_runner->cancel("The user pressed Stop in NodeTool Node Editor");
    }
}

void EditorMcpHost::dispatchCommand(const core::Command &command, Json arguments, const Json &target,
                                    const core::CodeRunner::Reply &reply) {
    if (command.object != "workflow") {
        reply(refusal("NodeTool Node Editor has no command " + command.object + "." + command.name + "."));
        return;
    }
    if (command.tool == "ui_undo") {
        reply(refusal("Undo does not run inside execute_code: the whole call is one undo step. "
                      "Return, and the user can undo the call in the app."));
        return;
    }
    QJsonObject args = qJsonObject(arguments);
    if (!args.contains(QStringLiteral("workflow_id"))) {
        const std::string boundId = textField(target, "workflow_id");
        if (!boundId.empty()) {
            args.insert(QStringLiteral("workflow_id"), QString::fromStdString(boundId));
        }
    }
    m_window.dispatchAgentTool(QString::fromStdString(command.tool), args, [reply](const QJsonObject &result) {
        reply(mcpJson(result));
    });
}

void EditorMcpHost::callDirect(const std::string &name, Json arguments, core::ToolProvider::CallDone done) {
    const auto schema = m_directSchemas.find(name);
    auto conformed = core::conformArguments(name, schema != m_directSchemas.end() ? *schema : Json::object(),
                                            std::move(arguments), std::span<const std::string_view>(kBinding));
    if (const auto *refused = std::get_if<std::string>(&conformed)) {
        done(core::errorResult(*refused));
        return;
    }
    arguments = std::get<Json>(std::move(conformed));
    auto bound = bind(arguments);
    if (const auto *text = std::get_if<std::string>(&bound)) {
        done(core::errorResult(*text));
        return;
    }
    if (name == kRunWorkflowTool) {
        QJsonObject args = qJsonObject(arguments);
        args.remove(QStringLiteral("project"));
        if (!args.contains(QStringLiteral("workflow_id")) || args[QStringLiteral("workflow_id")].toString().isEmpty()) {
            const QString activeId = QString::fromStdString(textField(std::get<Json>(bound), "workflow_id"));
            if (!activeId.isEmpty()) {
                args.insert(QStringLiteral("workflow_id"), activeId);
            } else {
                args.remove(QStringLiteral("workflow_id"));
            }
        }
        m_window.dispatchAgentTool(QStringLiteral("ui_run_workflow"), args, [done = std::move(done)](const QJsonObject &result) mutable {
            const Json json = mcpJson(result);
            if (json.is_object() && json.contains("ok") && json["ok"].is_boolean() && !json["ok"].get<bool>()) {
                done(core::errorResult(json.value("error", std::string("Workflow run failed."))));
                return;
            }
            done(core::jsonResult(json));
        });
        return;
    }
    done(core::errorResult("Unknown tool: " + name));
}

void EditorMcpHost::callProxied(const std::string &name, Json arguments, core::ToolProvider::CallDone done) {
    if (arguments.is_object() && m_window.activeEditor()) {
        if (const auto bound = bind(arguments); std::holds_alternative<std::string>(bound)) {
            done(core::errorResult(std::get<std::string>(bound)));
            return;
        }
    }
    m_proxy->callTool(name, std::move(arguments), std::move(done));
}

}  // namespace nodetool::node_editor::mcp
