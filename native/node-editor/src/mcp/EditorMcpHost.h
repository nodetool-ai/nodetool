#pragma once

#include "mcp/EditorMcpProxy.h"

#include "nodetool/mcp/code.h"
#include "nodetool/mcp/commands.h"
#include "nodetool/mcp/local.h"

#include <QObject>
#include <QPointer>
#include <QString>

#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <variant>

namespace nodetool {
class EditorWindow;
}

namespace nodetool::node_editor::mcp {

// The node editor's MCP server: execute_code over the editor's workflow
// commands (`workflow.*`), the direct `run_workflow` tool, and the provider
// tools forwarded via EditorMcpProxy, served on this process's local endpoint
// for nodetool-mcp-relay (mirroring TimelineMcpHost).
//
// UI thread only. The code runner's worker thread and the endpoint's IO thread
// hand work to the UI thread through post(), a queued call on this QObject.
// Members that own those threads (m_sessions, m_runner) are destroyed before
// the QObject base so no thread posts to a dead object.
class EditorMcpHost : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool callRunning READ callRunning NOTIFY callRunningChanged)
public:
    // `app` names the records and the endpoint ("node-editor"; a test passes a
    // unique name). Borrows `window`, which must outlive this host.
    EditorMcpHost(const QString &app, nodetool::EditorWindow &window,
                  nodetool::mcp::CodeLimits limits = {}, QObject *parent = nullptr);
    ~EditorMcpHost() override;
    EditorMcpHost(const EditorMcpHost &) = delete;
    EditorMcpHost &operator=(const EditorMcpHost &) = delete;
    EditorMcpHost(EditorMcpHost &&) = delete;
    EditorMcpHost &operator=(EditorMcpHost &&) = delete;

    // Builds the `workflow.*` guest command catalog from EditorWindow::agentToolManifest(),
    // omitting `ui_run_workflow` (which is served as the direct `run_workflow` tool).
    static nodetool::mcp::CommandCatalog buildCatalog();

    bool callRunning() const { return m_call.has_value(); }
    bool listening() const { return m_sessions != nullptr && m_presence != nullptr; }
    nodetool::mcp::CodeTools *tools() const { return m_tools.get(); }
    const nodetool::mcp::CommandCatalog &catalog() const { return m_catalog; }

    Q_INVOKABLE void stop();
    void refreshPresence();

signals:
    void callRunningChanged();

private:
    struct ProjectInfo {
        QString id;
        QString name;
    };

    std::variant<nodetool::mcp::Json, std::string> bind(const nodetool::mcp::Json &arguments) const;
    std::variant<nodetool::mcp::Json, std::string> beginCall(const nodetool::mcp::Json &arguments);
    void endCall();
    void closeMacro(nodetool::EditorWindow &tab, int undoIndex);
    void post(std::function<void()> task);
    ProjectInfo project() const;
    void dispatchCommand(const nodetool::mcp::Command &command, nodetool::mcp::Json arguments,
                         const nodetool::mcp::Json &target, const nodetool::mcp::CodeRunner::Reply &reply);
    void callDirect(const std::string &name, nodetool::mcp::Json arguments,
                    nodetool::mcp::ToolProvider::CallDone done);
    void callProxied(const std::string &name, nodetool::mcp::Json arguments,
                     nodetool::mcp::ToolProvider::CallDone done);
    void saveToolsCache();
    void forwardedToolsChanged();
    void listen();

    struct Call {
        QPointer<nodetool::EditorWindow> tab;
        QString workflowId;
        int undoIndex = 0;
        bool macroOpen = false;
    };

    std::string m_app;
    nodetool::EditorWindow &m_window;
    nodetool::mcp::CodeLimits m_limits;
    nodetool::mcp::CodeSurface m_surface;
    // Borrowed by m_tools, so declared before it.
    const nodetool::mcp::CommandCatalog m_catalog;
    std::unique_ptr<EditorMcpProxy> m_proxy;
    nodetool::mcp::Json m_directSchemas = nodetool::mcp::Json::object();
    std::optional<Call> m_call;
    QMetaObject::Connection m_undoWatch;
    std::filesystem::path m_dir;
    nodetool::mcp::Json m_presenceInfo;
    std::int64_t m_focusedAtMs = 0;
    // Owns the QuickJS worker thread. Destroyed after m_tools and m_sessions,
    // which borrow it, and before the QObject base.
    std::unique_ptr<nodetool::mcp::CodeRunner> m_runner;
    std::unique_ptr<nodetool::mcp::CodeTools> m_tools;
    class ServedTools;
    std::unique_ptr<ServedTools> m_served;
    std::unique_ptr<nodetool::mcp::AppPresence> m_presence;
    // Owns the endpoint IO thread and one Session per connection. Declared
    // last so it is destroyed first.
    std::unique_ptr<nodetool::mcp::LocalSessions> m_sessions;
};

}  // namespace nodetool::node_editor::mcp
