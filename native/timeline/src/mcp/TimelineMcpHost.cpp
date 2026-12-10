#include "mcp/TimelineMcpHost.h"

#include "aiassist/AgentBridge.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/AssistantCommands.h"
#include "chat/TimelineChatHost.h"
#include "mcp/TimelineMcpJson.h"
#include "model/TimelineModel.h"
#include "server/TimelineHost.h"

#include <nodetool/app_host/app_host.h>

#include <QCoreApplication>
#include <QDateTime>
#include <QDebug>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonObject>
#include <QPointer>
#include <QUndoCommand>
#include <QUndoStack>

#include <array>
#include <chrono>
#include <exception>
#include <span>
#include <string_view>
#include <utility>

namespace nt::mcp {

namespace {

using nodetool::mcp::Json;
namespace core = nodetool::mcp;

constexpr std::string_view kTimelinePrefix = "ui_timeline_";
// How long an agent's tools/list waits for the first list of the provider
// tools, the provider sidecar's start included. After it, the list goes
// without them, and notifications/tools/list_changed follows their list.
constexpr std::chrono::seconds kFirstListWait{10};
constexpr const char* kAppTitle = "NodeTool Timeline";
// The arguments of a direct tool that bind() reads: every tool but the ui_* ones takes them.
constexpr std::array<std::string_view, 2> kBinding{"project", "timeline_id"};

// The text of a string field, or empty for a missing or other value.
std::string textField(const Json& object, const char* key) {
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

Json refusal(const std::string& message) { return Json{{"ok", false}, {"error", message}}; }

// The hints of a ui_timeline_* tool, by the verb its name starts with.
std::optional<core::CommandHints> classifyTimeline(std::string_view tool) {
    std::string_view name = tool;
    if (name.starts_with(kTimelinePrefix)) name.remove_prefix(kTimelinePrefix.size());
    for (const std::string_view verb : {"get_", "list_", "read_", "capture_"}) {
        if (name.starts_with(verb)) return core::CommandHints{true, false, false};
    }
    // Moves the playhead or adds an item: nothing is removed or replaced.
    if (name == "seek" || name.starts_with("add_")) return core::CommandHints{false, false, false};
    return core::CommandHints{false, true, false};
}

// The provider group of the open project's host, or the one `services` names.
TimelineMcpProxy::ProvidersGetter providersOf(const TimelineMcpStore::Services& services) {
    return [host = services.host, providers = services.providers]() -> std::shared_ptr<nodetool::app::Providers> {
        std::shared_ptr<const nodetool::app::Services> catalog;
        if (providers) {
            catalog = providers();
        } else if (const auto open = host ? host() : nullptr) {
            catalog = open->appHost()->services();
        }
        return catalog ? catalog->providers() : nullptr;
    };
}

}  // namespace

// The tools of the app's sessions: CodeTools, then the provider tools the
// proxy forwards. UI thread only, the host's: LocalSessions calls it there.
// Borrows the host, which owns it and destroys it after the sessions.
class TimelineMcpHost::ServedTools final : public core::ToolProvider {
public:
    explicit ServedTools(TimelineMcpHost& host) : m_host(host) {}

    void listTools(ToolsDone done) override {
        TimelineMcpProxy& proxy = *m_host.m_proxy;
        if (!proxy.tools().empty()) {
            proxy.refreshIfReady();
            answer(std::move(done));
            return;
        }
        // No provider tool is known, not even from the cache of an earlier
        // run, and the agent lists now: start the endpoint and wait for its list.
        // NOLINTNEXTLINE(bugprone-exception-escape): the closure's implicit move moves a QPointer and a std::function, which do not throw
        proxy.listNow(kFirstListWait, [host = QPointer<TimelineMcpHost>(&m_host), done = std::move(done)]() mutable {
            if (host) host->m_served->answer(std::move(done));
        });
    }
    // The tools of m_tools, then the forwarded ones.
    void answer(ToolsDone done) {
        const Json forwarded = m_host.m_proxy->tools();
        // NOLINTNEXTLINE(bugprone-exception-escape): the closure's implicit move moves a Json and a std::function, which do not throw
        m_host.m_tools->listTools([forwarded, done = std::move(done)](std::variant<Json, core::RpcError> listed) {
            if (auto* tools = std::get_if<Json>(&listed)) {
                for (const auto& tool : forwarded) tools->push_back(tool);
            }
            done(std::move(listed));
        });
    }
    void callTool(const std::string& name, Json arguments, CallDone done) override {
        m_host.m_proxy->refreshIfReady();
        if (TimelineMcpProxy::handles(name)) {
            m_host.callProxied(name, std::move(arguments), std::move(done));
            return;
        }
        m_host.m_tools->callTool(name, std::move(arguments), std::move(done));
    }
    Json resources() const override { return m_host.m_tools->resources(); }
    Json readResource(const std::string& uri) const override { return m_host.m_tools->readResource(uri); }

private:
    TimelineMcpHost& m_host;
};

const QStringList& TimelineMcpHost::paidTools() {
    // AssistantSession sends these to a provider or the Director, and the
    // music assistant to the music provider. set_clip_binding regenerates
    // with `regenerate: true`, so it stays out whole. Immutable.
    static const QStringList tools{
        QStringLiteral("ui_timeline_generate_clip"),      QStringLiteral("ui_timeline_generatively_edit_clip"),
        QStringLiteral("ui_timeline_generate_from_beats"), QStringLiteral("ui_timeline_plan_beats"),
        QStringLiteral("ui_timeline_set_clip_binding"),   QStringLiteral("ui_timeline_music_generate"),
        QStringLiteral("ui_timeline_music_regenerate"),   QStringLiteral("ui_timeline_music_add_instrument"),
    };
    return tools;
}

core::CommandCatalog TimelineMcpHost::buildCatalog() {
    // The list the chat panel advertises (main.cpp): the assistant tools, the
    // chat host's tools without its second get_state, and the editor commands.
    QJsonArray manifest = nt::aiassist::assistantTools();
    for (const auto& tool : nt::chat::TimelineChatHost::tools()) {
        if (tool.toMap().value(QStringLiteral("name")) != QStringLiteral("ui_timeline_get_state")) {
            manifest.append(QJsonObject::fromVariantMap(tool.toMap()));
        }
    }
    for (const auto& tool : nt::aiassist::AssistantCommands::tools()) manifest.append(QJsonObject::fromVariantMap(tool.toMap()));
    QJsonArray kept;
    for (const auto& entry : std::as_const(manifest)) {
        if (!paidTools().contains(entry.toObject().value(QStringLiteral("name")).toString())) kept.append(entry);
    }
    core::CommandCatalog catalog;
    catalog.add("timeline", mcpJson(kept), kTimelinePrefix, classifyTimeline, "timeline_id");
    TimelineMcpStore::addTo(catalog);
    return catalog;
}

TimelineMcpHost::TimelineMcpHost(const QString& app, TimelineModel& model, Dispatch dispatch, ProjectInfoGetter projectInfo,
                                 TimelineMcpStore::Services services, core::CodeLimits limits, QObject* parent)
    : QObject(parent),
      m_app(TimelineMcpUi::appName(app).toStdString()),
      m_model(model),
      m_dispatch(std::move(dispatch)),
      m_projectInfo(std::move(projectInfo)),
      m_limits(limits),
      m_surface{"timeline", kAppTitle, "nodetool-" + m_app},
      m_catalog(buildCatalog()),
      m_proxy(std::make_unique<TimelineMcpProxy>(providersOf(services))),
      m_store(std::move(services)),
      // The generation tools are a member: they call back only while they live.
      m_generate(TimelineMcpGenerate::Services{
          [this](const QString& tool, const QVariantMap& args, std::function<void(QVariantMap)> reply) {
              runTimelineTool(tool, args, std::move(reply));
          },
          [this](const std::string& generationId, std::function<void(Json)> done) { readGeneration(generationId, std::move(done)); }}) {
    try {
        m_runner = std::make_unique<core::CodeRunner>(
            m_catalog, m_surface,
            [this](const core::Command& command, Json arguments, const Json& target, const core::CodeRunner::Reply& reply) {
                dispatchCommand(command, std::move(arguments), target, reply);
            },
            [this](core::CodeRunner::Task task) { post(std::move(task)); }, m_limits);
    } catch (const std::exception& error) {
        qWarning().noquote() << "MCP: the code runner did not start:" << error.what();
    }
    core::CodeTools::Hooks hooks;
    hooks.begin = [this](const Json& arguments) { return beginCall(arguments); };
    hooks.end = [this](const Json&) { endCall(); };
    Json direct = TimelineMcpStore::directTools();
    for (const auto& tool : TimelineMcpGenerate::directTools()) direct.push_back(tool);
    if (TimelineMcpUi::enabled()) {
        m_ui = std::make_unique<TimelineMcpUi>();
        for (const auto& tool : TimelineMcpUi::tools()) direct.push_back(tool);
    }
    for (const auto& tool : direct) m_directSchemas[tool.value("name", std::string())] = tool.value("inputSchema", Json::object());
    m_tools = std::make_unique<core::CodeTools>(
        m_catalog, m_surface, m_limits, m_runner.get(), std::move(direct),
        [this](const std::string& name, Json arguments, core::ToolProvider::CallDone done) { callDirect(name, std::move(arguments), std::move(done)); },
        "NodeTool Timeline could not start its code runner. Restart the app, then retry.", std::move(hooks));
    m_served = std::make_unique<ServedTools>(*this);
    connect(m_proxy.get(), &TimelineMcpProxy::toolsChanged, this, &TimelineMcpHost::forwardedToolsChanged);

    connect(&m_model, &TimelineModel::documentReplaced, this, [this] {
        // The new document cleared the undo stack, the call's macro with it.
        if (m_call && m_runner) m_runner->cancel("The open timeline changed in NodeTool Timeline");
        refreshPresence();
    });
    connect(&m_model, &TimelineModel::projectIdChanged, this, &TimelineMcpHost::refreshPresence);
    // Another project can have another endpoint, with tools of its own.
    connect(&m_model, &TimelineModel::projectIdChanged, m_proxy.get(), &TimelineMcpProxy::refreshIfReady);
    if (auto* gui = qobject_cast<QGuiApplication*>(QCoreApplication::instance())) {
        connect(gui, &QGuiApplication::applicationStateChanged, this, &TimelineMcpHost::refreshPresence);
        connect(gui, &QGuiApplication::focusWindowChanged, this, &TimelineMcpHost::refreshPresence);
    }
    listen();
}

TimelineMcpHost::~TimelineMcpHost() {
    // A call whose result never arrived still holds its undo macro. No
    // signal here: the editor may already tear down.
    if (m_call && m_call->macroOpen) {
        disconnect(m_undoWatch);
        closeMacro(m_call->undoIndex);
    }
    m_call.reset();
}

void TimelineMcpHost::post(std::function<void()> task) {
    // Called from the worker and the IO thread. Safe: invokeMethod only posts
    // an event, and the threads that call it are joined in the destructors
    // of m_sessions and m_runner, which run before ~QObject. ~QObject then
    // removes the events still queued for this object.
    QMetaObject::invokeMethod(this, std::move(task), Qt::QueuedConnection);
}

void TimelineMcpHost::listen() {
    auto folder = core::privateFolder(true);
    if (!folder) {
        qWarning().noquote() << "MCP: no private folder, so no agent can reach this window:" << QString::fromStdString(folder.error().message);
        return;
    }
    m_dir = folder.value();
    // The forwarded tools of the last run stay listed until the endpoint lists them again.
    if (const Json previous = core::readToolsCache(m_dir, m_app); previous.is_object()) {
        m_proxy->restore(previous.value("proxied", Json::array()));
    }
    saveToolsCache();
    const std::string instance = core::processInstance(m_app);
    const core::Endpoint endpoint = core::endpointIn(m_dir, instance);
    auto sessions = std::make_unique<core::LocalSessions>(
        core::ServerInfo{"nodetool-" + m_app, QCoreApplication::applicationVersion().toStdString(),
                         "Call execute_code with `return await timeline.help()` first to see what the app can do.", true},
        *m_served, [this](std::function<void()> task) { post(std::move(task)); });
    if (auto listened = sessions->listen(endpoint); !listened) {
        qWarning().noquote() << "MCP: the endpoint does not listen:" << QString::fromStdString(listened.error().message);
        return;
    }
    m_sessions = std::move(sessions);
    m_presence = std::make_unique<core::AppPresence>(m_dir, instance, endpoint);
    refreshPresence();
    m_proxy->refreshIfReady();
}

void TimelineMcpHost::forwardedToolsChanged() {
    // The cache first: a relay that cannot ask this process lists it.
    saveToolsCache();
    if (m_sessions) m_sessions->notifyToolsChanged();
}

void TimelineMcpHost::saveToolsCache() {
    if (m_dir.empty()) return;
    Json cache = m_tools->cache();
    for (const auto& tool : m_proxy->tools()) cache["tools"].push_back(tool);
    cache["proxied"] = m_proxy->tools();
    if (auto cached = core::writeToolsCache(m_dir, m_app, cache); !cached) {
        qWarning().noquote() << "MCP: the tools cache was not written:" << QString::fromStdString(cached.error().message);
    }
}

QString TimelineMcpHost::openTimelineId() const {
    const auto id = m_model.timeline().document().idOr();
    return id.isEmpty() ? QStringLiteral("native-local:%1").arg(m_model.documentGeneration()) : id;
}

TimelineMcpHost::ProjectInfo TimelineMcpHost::project() const {
    ProjectInfo info = m_projectInfo ? m_projectInfo() : ProjectInfo{};
    if (info.id.isEmpty()) info.id = m_model.projectId();
    return info;
}

void TimelineMcpHost::refreshPresence() {
    if (!m_presence) return;
    // One window per process: a focus window means the editor has the focus.
    const bool focused = qobject_cast<QGuiApplication*>(QCoreApplication::instance()) != nullptr &&
                         QGuiApplication::applicationState() == Qt::ApplicationActive && QGuiApplication::focusWindow() != nullptr;
    const bool wasFocused = m_presenceInfo.is_object() && m_presenceInfo.value("focused", false);
    if (focused && !wasFocused) m_focusedAtMs = QDateTime::currentMSecsSinceEpoch();
    const ProjectInfo info = project();
    Json timelines = Json::array();
    if (m_model.hasDocument()) timelines.push_back(openTimelineId().toStdString());
    Json record{{"project_id", info.id.toStdString()},
                {"project_name", info.name.toStdString()},
                {"timeline_ids", std::move(timelines)},
                {"focused", focused},
                {"focused_at_ms", m_focusedAtMs}};
    if (record == m_presenceInfo) return;
    if (auto written = m_presence->update(record); !written) {
        qWarning().noquote() << "MCP: the app record was not written:" << QString::fromStdString(written.error().message);
        return;
    }
    m_presenceInfo = std::move(record);
}

std::variant<Json, std::string> TimelineMcpHost::bind(const Json& arguments) const {
    if (!m_model.hasDocument()) return std::string("No timeline is open in NodeTool Timeline. Open one, then retry.");
    const QString open = openTimelineId();
    const ProjectInfo info = project();
    const std::string openText = open.toStdString() + (m_model.name().isEmpty() ? std::string() : " (" + m_model.name().toStdString() + ")");
    if (const auto given = arguments.find("timeline_id"); given != arguments.end() && !given->is_null()) {
        const std::string wanted = given->is_string() ? given->get<std::string>() : core::dumpJson(*given);
        if (!given->is_string() || !nt::aiassist::resolveId(QString::fromStdString(wanted), {open})) {
            return "Timeline " + wanted + " is not open in NodeTool Timeline. The open timeline is " + openText + ".";
        }
    }
    if (const std::string wanted = textField(arguments, "project"); !wanted.empty()) {
        const QString text = QString::fromStdString(wanted);
        const bool matches = (!info.id.isEmpty() && nt::aiassist::resolveId(text, {info.id})) || (!info.name.isEmpty() && text == info.name);
        if (!matches) {
            const std::string openProject = info.name.isEmpty() && info.id.isEmpty() ? std::string("no project")
                                            : "project " + (info.name.isEmpty() ? info.id : info.name).toStdString();
            return "Project " + wanted + " is not open in this NodeTool Timeline window. It has " + openProject + " open.";
        }
    }
    return Json{{"project", info.id.toStdString()}, {"project_name", info.name.toStdString()}, {"timeline_id", open.toStdString()}};
}

std::variant<Json, std::string> TimelineMcpHost::beginCall(const Json& arguments) {
    // CodeTools refuses a second call before it binds one, so this guards
    // only the macro of the running call.
    if (m_call) return std::string("Another agent call is running in NodeTool Timeline; retry in a few seconds.");
    auto bound = bind(arguments);
    if (std::holds_alternative<std::string>(bound)) return bound;
    auto* stack = m_model.undoStack();
    m_call = Call{QString::fromStdString(textField(std::get<Json>(bound), "timeline_id")), stack->index(), true};
    // One macro holds every edit of the call, so one undo reverts the script.
    // While it is open, QUndoStack refuses undo, redo and setIndex, and
    // canUndo() is false: every user undo path (the Undo buttons, the undo
    // key action, Edit > Undo) does nothing.
    stack->beginMacro(QStringLiteral("Agent edit"));
    // Only clear() moves the undo index while the macro is open, and it
    // removes the macro with the rest of the history.
    m_undoWatch = connect(stack, &QUndoStack::indexChanged, this, [this] {
        if (m_call) m_call->macroOpen = false;
    });
    emit callRunningChanged();
    return bound;
}

void TimelineMcpHost::endCall() {
    if (!m_call) return;
    const Call call = *std::exchange(m_call, std::nullopt);
    disconnect(m_undoWatch);
    if (call.macroOpen) closeMacro(call.undoIndex);
    emit callRunningChanged();
}

void TimelineMcpHost::closeMacro(int undoIndex) {
    auto* stack = m_model.undoStack();
    stack->endMacro();
    if (stack->index() != undoIndex + 1 || stack->count() != undoIndex + 1) return;
    // QUndoStack exposes commands as const, but owns the mutable command (D10).
    auto* macro = const_cast<QUndoCommand*>(stack->command(undoIndex));
    if (macro->childCount() == 0) {
        // A call without an edit leaves no undo entry: undo deletes an obsolete command.
        macro->setObsolete(true);
        stack->undo();
        return;
    }
    // One document command in place of the macro, as foldUndoEntries does,
    // so settlement and a history rebase find a plain entry.
    const QJsonObject after = m_model.documentObject();  // json-boundary: the folded edit takes the whole document
    stack->setIndex(undoIndex);
    if (m_model.applyEdit(QStringLiteral("assistant.foldedCommand"), {{QStringLiteral("document"), after}}) == 0) {
        stack->redo();
        return;
    }
    const_cast<QUndoCommand*>(stack->command(stack->index() - 1))->setText(QStringLiteral("Agent edit"));
}

void TimelineMcpHost::stop() {
    if (m_runner && m_call) m_runner->cancel("The user pressed Stop in NodeTool Timeline");
}

void TimelineMcpHost::dispatchCommand(const core::Command& command, Json arguments, const Json& target,
                                      const core::CodeRunner::Reply& reply) {
    if (command.object != "timeline") {
        if (!m_store.dispatch(command, std::move(arguments), target, reply)) {
            reply(refusal("NodeTool Timeline has no command " + command.object + "." + command.name + "."));
        }
        return;
    }
    if (command.tool == "ui_timeline_run_command") {
        const std::string id = textField(arguments, "command");
        if (id == "undo" || id == "redo") {
            reply(refusal("Undo and redo do not run inside execute_code: the whole call is one undo step. "
                          "Return, and the user can undo the call in the app."));
            return;
        }
    }
    QVariantMap args = variantMap(arguments);
    args.insert(QStringLiteral("timeline_id"), QString::fromStdString(textField(target, "timeline_id")));
    runTimelineTool(QString::fromStdString(command.tool), std::move(args), [reply](const QVariantMap& result) { reply(mcpJson(result)); });
}

void TimelineMcpHost::runTimelineTool(const QString& tool, QVariantMap args, std::function<void(QVariantMap)> reply) {
    const QString open = openTimelineId();
    QString wanted = args.value(QStringLiteral("timeline_id")).toString();
    if (wanted.isEmpty()) wanted = open;
    if (!m_model.hasDocument() || !nt::aiassist::resolveId(wanted, {open})) {
        reply(variantMap(refusal("The timeline this call bound is no longer open in NodeTool Timeline. Retry to use the open one.")));
        return;
    }
    args.insert(QStringLiteral("timeline_id"), open);
    if (!m_dispatch) {
        reply(variantMap(refusal("NodeTool Timeline cannot run its commands yet.")));
        return;
    }
    m_dispatch(tool, args, std::move(reply));
}

void TimelineMcpHost::readGeneration(const std::string& generationId, std::function<void(Json)> done) {
    const core::Command* command = m_catalog.find("generations", "get");
    if (command == nullptr) {
        done(refusal("NodeTool Timeline cannot read generation records."));
        return;
    }
    auto bound = bind(Json::object());
    const Json target = std::holds_alternative<Json>(bound) ? std::get<Json>(bound) : Json::object();
    const std::string key = command->positional.empty() ? std::string("generation_id") : command->positional;
    if (!m_store.dispatch(*command, Json{{key, generationId}}, target, done)) {
        done(refusal("NodeTool Timeline cannot read generation records."));
    }
}

void TimelineMcpHost::callProxied(const std::string& name, Json arguments, core::ToolProvider::CallDone done) {
    // The endpoint checks the arguments. A project or timeline_id that names
    // another window refuses here, as for the other tools; with no open
    // timeline there is nothing to compare.
    if (arguments.is_object() && m_model.hasDocument()) {
        if (const auto bound = bind(arguments); std::holds_alternative<std::string>(bound)) {
            done(core::errorResult(std::get<std::string>(bound)));
            return;
        }
    }
    m_proxy->callTool(name, std::move(arguments), std::move(done));
}

void TimelineMcpHost::callDirect(const std::string& name, Json arguments, core::ToolProvider::CallDone done) {
    const bool uiTool = m_ui && TimelineMcpUi::handles(name);
    // The one argument check of the direct tools, as the code runner's is of
    // the guest commands.
    const auto schema = m_directSchemas.find(name);
    auto conformed = core::conformArguments(name, schema != m_directSchemas.end() ? *schema : Json::object(), std::move(arguments),
                                            uiTool ? std::span<const std::string_view>() : std::span<const std::string_view>(kBinding));
    if (const auto* refused = std::get_if<std::string>(&conformed)) {
        done(core::errorResult(*refused));
        return;
    }
    arguments = std::get<Json>(std::move(conformed));
    // The ui_* tools work on the windows and need no open timeline.
    if (uiTool) {
        m_ui->callTool(name, std::move(arguments), std::move(done));
        return;
    }
    // The binding of execute_code, without the undo macro and the busy check.
    auto bound = bind(arguments);
    if (const auto* text = std::get_if<std::string>(&bound)) {
        done(core::errorResult(*text));
        return;
    }
    const Json target = std::get<Json>(std::move(bound));
    if (TimelineMcpGenerate::handles(name)) {
        m_generate.callDirect(name, std::move(arguments), target, std::move(done));
    } else {
        m_store.callDirect(name, std::move(arguments), target, std::move(done));
    }
}

}  // namespace nt::mcp
