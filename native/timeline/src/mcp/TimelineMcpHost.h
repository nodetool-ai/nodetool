#pragma once

#include "mcp/TimelineMcpGenerate.h"
#include "mcp/TimelineMcpProxy.h"
#include "mcp/TimelineMcpStore.h"
#include "mcp/TimelineMcpUi.h"

#include "nodetool/mcp/code.h"
#include "nodetool/mcp/commands.h"
#include "nodetool/mcp/local.h"

#include <QMetaObject>
#include <QObject>
#include <QString>
#include <QVariantMap>

#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <variant>

class TimelineModel;

namespace nt::mcp {

// The timeline's MCP server: execute_code over the editor's commands, the
// store namespaces, the direct tools and the provider tools it forwards to
// the host's MCP endpoint (TimelineMcpProxy), served on this process's local
// endpoint for nodetool-mcp-relay (docs: the timeline's MCP server design).
//
// UI thread only. The code runner's worker thread and the endpoint's IO
// thread hand work to the UI thread through Post, a queued call on this
// object. The members that own those threads (m_sessions, m_runner) are
// destroyed in this class's member destructors, which join the threads,
// before the QObject base, so no thread posts to a dead object, and
// ~QObject drops the calls still queued for it.
class TimelineMcpHost : public QObject {
    Q_OBJECT
    // True while an execute_code call runs. The editor shows its notice then.
    Q_PROPERTY(bool callRunning READ callRunning NOTIFY callRunningChanged)
public:
    // Runs one ui_timeline_* command and replies once, now or later, on the
    // UI thread. `args` carries the bound timeline_id.
    using Dispatch = std::function<void(const QString& tool, const QVariantMap& args, std::function<void(QVariantMap)> reply)>;
    // The open timeline's project. Empty fields: unknown. Value.
    struct ProjectInfo {
        QString id;
        QString name;
    };
    using ProjectInfoGetter = std::function<ProjectInfo()>;

    // `app` names the records and the endpoint ("timeline"; a test passes a
    // unique name). With NT_UI_CONTROL=1 the name gets the suffix "ui" and
    // the server also lists the ui_* tools (TimelineMcpUi). Borrows `model`,
    // which must outlive the host. Listens at once: a failure logs and leaves
    // the app working.
    TimelineMcpHost(const QString& app, TimelineModel& model, Dispatch dispatch, ProjectInfoGetter projectInfo,
                    TimelineMcpStore::Services services, nodetool::mcp::CodeLimits limits = {}, QObject* parent = nullptr);
    ~TimelineMcpHost() override;
    TimelineMcpHost(const TimelineMcpHost&) = delete;
    TimelineMcpHost& operator=(const TimelineMcpHost&) = delete;
    TimelineMcpHost(TimelineMcpHost&&) = delete;
    TimelineMcpHost& operator=(TimelineMcpHost&&) = delete;

    // The guest objects of execute_code: `timeline` from the assistant tools
    // without the paid and provider commands, then the store namespaces.
    static nodetool::mcp::CommandCatalog buildCatalog();
    // The ui_timeline_* commands that spend credits or call a provider, which
    // the catalog leaves out.
    static const QStringList& paidTools();

    bool callRunning() const { return m_call.has_value(); }
    // True when the endpoint listens and the record is written.
    bool listening() const { return m_sessions != nullptr && m_presence != nullptr; }
    nodetool::mcp::CodeTools* tools() const { return m_tools.get(); }
    const nodetool::mcp::CommandCatalog& catalog() const { return m_catalog; }

    // Stops the running execute_code call, as the notice's Stop button does.
    Q_INVOKABLE void stop();
    // Writes the record again: the project, the open timeline and the focus.
    void refreshPresence();

signals:
    void callRunningChanged();

private:
    // The call bound at its start, from its `project` and `timeline_id`
    // arguments or the open timeline: {project, project_name, timeline_id}.
    std::variant<nodetool::mcp::Json, std::string> bind(const nodetool::mcp::Json& arguments) const;
    std::variant<nodetool::mcp::Json, std::string> beginCall(const nodetool::mcp::Json& arguments);
    void endCall();
    // Ends the call's macro and puts one document command in its place.
    void closeMacro(int undoIndex);
    // Runs a task later on the UI thread. Thread-safe.
    void post(std::function<void()> task);
    ProjectInfo project() const;
    void dispatchCommand(const nodetool::mcp::Command& command, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                         const nodetool::mcp::CodeRunner::Reply& reply);
    void callDirect(const std::string& name, nodetool::mcp::Json arguments, nodetool::mcp::ToolProvider::CallDone done);
    // Forwards one provider tool after the check that a given project and timeline are this window's.
    void callProxied(const std::string& name, nodetool::mcp::Json arguments, nodetool::mcp::ToolProvider::CallDone done);
    // Writes <app>.tools.json: the tools of m_tools, then the forwarded ones,
    // which the next start restores from its "proxied" list.
    void saveToolsCache();
    // The forwarded tools changed: saves the cache, then tells the client of
    // each session (notifications/tools/list_changed).
    void forwardedToolsChanged();
    // Runs a ui_timeline_* command for the generation tools, paid ones included.
    void runTimelineTool(const QString& tool, QVariantMap args, std::function<void(QVariantMap)> reply);
    void readGeneration(const std::string& generationId, std::function<void(nodetool::mcp::Json)> done);
    QString openTimelineId() const;
    void listen();

    // One running execute_code call. Value.
    struct Call {
        QString timelineId;
        // The undo index before the call's macro, and whether that macro is
        // still open: clear() of the undo stack, on a document change or a
        // read-only switch, removes it.
        int undoIndex = 0;
        bool macroOpen = false;
    };

    std::string m_app;
    TimelineModel& m_model;
    Dispatch m_dispatch;
    ProjectInfoGetter m_projectInfo;
    nodetool::mcp::CodeLimits m_limits;
    nodetool::mcp::CodeSurface m_surface;
    // Borrowed by m_tools, so declared before it.
    const nodetool::mcp::CommandCatalog m_catalog;
    // The forwarded provider tools. Declared before m_store, whose Services
    // it reads before they move there.
    std::unique_ptr<TimelineMcpProxy> m_proxy;
    TimelineMcpStore m_store;
    TimelineMcpGenerate m_generate;
    // The ui_* tools. Null unless NT_UI_CONTROL is "1".
    std::unique_ptr<TimelineMcpUi> m_ui;
    // The inputSchema of each direct tool by its name, for the argument check.
    nodetool::mcp::Json m_directSchemas = nodetool::mcp::Json::object();
    std::optional<Call> m_call;
    QMetaObject::Connection m_undoWatch;
    std::filesystem::path m_dir;
    nodetool::mcp::Json m_presenceInfo;
    std::int64_t m_focusedAtMs = 0;
    // Owns the worker thread. Null when the thread could not start: then
    // execute_code answers an error. Destroyed after m_tools and m_sessions,
    // which borrow it, and before the QObject base.
    std::unique_ptr<nodetool::mcp::CodeRunner> m_runner;
    std::unique_ptr<nodetool::mcp::CodeTools> m_tools;
    // The tools the sessions serve: m_tools and the forwarded ones. Borrowed
    // by m_sessions, so declared before it.
    class ServedTools;
    std::unique_ptr<ServedTools> m_served;
    std::unique_ptr<nodetool::mcp::AppPresence> m_presence;
    // Owns the endpoint's IO thread and one session per connection. Declared
    // last, so it is destroyed first.
    std::unique_ptr<nodetool::mcp::LocalSessions> m_sessions;
};

}  // namespace nt::mcp
