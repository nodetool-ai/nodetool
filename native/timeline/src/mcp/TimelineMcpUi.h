#pragma once

#include "nodetool/mcp/local.h"
#include "nodetool/mcp/server.h"

#include <QElapsedTimer>
#include <QObject>
#include <QString>
#include <QTimer>

#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace nt::mcp {

// The UI remote control of the timeline's MCP server, for a harness that
// drives the app headless (native/timeline/scripts/ui-drive.mjs): ui_tree,
// ui_screenshot, ui_click, ui_type, ui_key, ui_scroll, ui_get, ui_set,
// ui_invoke and ui_wait over the visible QQuickWindows of this process. It is
// on only when NT_UI_CONTROL is "1".
//
// UI thread only. The MCP session calls callTool on the UI thread:
// LocalSessions posts each message from its IO thread to the UI thread, where
// the session and this provider run. Input goes to the window through
// QWindowSystemInterface with synchronous delivery, as a platform plugin
// delivers it. ui_wait polls with m_poll on the UI thread and answers later.
// A wait that is still open when this object is destroyed gets no answer: its
// session is closed by then.
class TimelineMcpUi : public QObject, public nodetool::mcp::ToolProvider {
    Q_OBJECT
public:
    // True when NT_UI_CONTROL is "1".
    static bool enabled();
    // The MCP app name of a process with UI control: `app` + "ui". The relay
    // of the normal app (--app timeline) then never routes a call to this
    // process, and the tools cache of the normal app stays as it is.
    static QString appName(const QString& app);
    // The MCP tool objects of the ui_* tools.
    static const nodetool::mcp::Json& tools();
    static bool handles(const std::string& name);

    explicit TimelineMcpUi(QObject* parent = nullptr);
    ~TimelineMcpUi() override;
    TimelineMcpUi(const TimelineMcpUi&) = delete;
    TimelineMcpUi& operator=(const TimelineMcpUi&) = delete;
    TimelineMcpUi(TimelineMcpUi&&) = delete;
    TimelineMcpUi& operator=(TimelineMcpUi&&) = delete;

    void listTools(ToolsDone done) override;
    void callTool(const std::string& name, nodetool::mcp::Json arguments, CallDone done) override;

private:
    struct Wait;
    void wait(const nodetool::mcp::Json& arguments, CallDone done);
    void poll();
    // The time of the next synthesized event, in ms, always later than the last.
    unsigned long nextTimestamp(unsigned long gap = 1);

    std::vector<std::unique_ptr<Wait>> m_waits;
    // Runs while a wait is open.
    QTimer m_poll;
    QElapsedTimer m_clock;
    unsigned long m_lastTimestamp = 0;
};

// Serves the ui_* tools alone on the MCP endpoint of appName(app) before the
// editor's TimelineMcpHost exists, so a harness can drive the startup
// Timelines window. main.cpp destroys it just before it creates the host,
// which then serves the same endpoint with every tool.
//
// UI thread only. The endpoint's IO thread hands each event to the UI thread
// through post, a queued call on this object. m_sessions owns that thread and
// is destroyed first, in the member destructors, so no thread posts to a dead
// object, and ~QObject drops the calls still queued.
class TimelineMcpUiServer : public QObject {
    Q_OBJECT
public:
    // Null when UI control is off or the endpoint does not listen (logged).
    static std::unique_ptr<TimelineMcpUiServer> startIfEnabled(const QString& app);

    // Listens at once on the endpoint of `app`, the MCP app name as it is.
    explicit TimelineMcpUiServer(const QString& app, QObject* parent = nullptr);
    ~TimelineMcpUiServer() override;
    TimelineMcpUiServer(const TimelineMcpUiServer&) = delete;
    TimelineMcpUiServer& operator=(const TimelineMcpUiServer&) = delete;
    TimelineMcpUiServer(TimelineMcpUiServer&&) = delete;
    TimelineMcpUiServer& operator=(TimelineMcpUiServer&&) = delete;

    bool listening() const { return m_sessions != nullptr; }

private:
    void post(std::function<void()> task);

    // Borrowed by m_sessions, so declared before it.
    TimelineMcpUi m_ui;
    std::unique_ptr<nodetool::mcp::AppPresence> m_presence;
    // Owns the endpoint's IO thread and one session per connection. Declared
    // last, so it is destroyed first.
    std::unique_ptr<nodetool::mcp::LocalSessions> m_sessions;
};

}  // namespace nt::mcp
