#pragma once

#include "nodetool/mcp/server.h"

#include <QObject>

#include <chrono>
#include <functional>
#include <memory>
#include <string>
#include <string_view>

namespace nodetool::app {
class Providers;
}

namespace nt::mcp {

// The provider tools of the timeline's MCP server, forwarded to the MCP
// endpoint of the open project's host: find_model, list_providers,
// list_models, generate_text and transcribe_audio. One implementation answers
// them, the server's (packages/agents/src/capabilities), on the provider
// sidecar of a local project (packages/sidecar/src/mcp.ts) or on the server
// of a remote one (packages/websocket/src/mcp-server.ts).
//
// The proxy holds no tool logic. The descriptions and schemas come from the
// endpoint's tools/list, the endpoint checks the arguments, and each result
// and protocol error passes through unchanged. The proxy only opens the MCP
// session, drops the routing arguments `project` and `timeline_id` that the
// relay and the app read, and turns an endpoint that cannot answer into an
// error result that says so.
//
// UI thread only. Each answer of the endpoint completes on a network thread
// and is delivered on the UI thread through a receiver of this QObject.
// Answers that arrive after it is destroyed are dropped, and its destructor
// cancels the requests in flight.
class TimelineMcpProxy : public QObject {
    Q_OBJECT
public:
    using Json = nodetool::mcp::Json;
    // The provider group of the open project's host (AppHost::services()),
    // or null when no project is open. UI thread.
    using ProvidersGetter = std::function<std::shared_ptr<nodetool::app::Providers>()>;

    explicit TimelineMcpProxy(ProvidersGetter providers, QObject* parent = nullptr);
    ~TimelineMcpProxy() override;

    // True for a name the proxy forwards.
    static bool handles(std::string_view name);

    // The endpoint's tool objects of the forwarded names, in its order, as
    // last listed or restored. Empty before either.
    const Json& tools() const;
    // Takes the tools an earlier run listed (the tools cache), until the
    // endpoint lists them again. Keeps only the forwarded names.
    void restore(const Json& tools);
    // Lists the endpoint's tools when the endpoint answers without a process
    // start and its list was not read yet. toolsChanged follows a list that
    // changed tools().
    void refreshIfReady();
    // Lists the endpoint's tools now, and starts the endpoint when it does
    // not run. `then` runs once on the UI thread, when the list arrived or
    // failed or after `wait`, whichever is first, while the proxy lives. With
    // no project open, it runs at once.
    void listNow(std::chrono::milliseconds wait, std::function<void()> then);
    // Forwards one tools/call and answers through `done`, on the UI thread.
    void callTool(const std::string& name, Json arguments, nodetool::mcp::ToolProvider::CallDone done);

signals:
    void toolsChanged();

private:
    struct State;
    std::unique_ptr<State> m_state;
};

}  // namespace nt::mcp
