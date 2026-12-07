#pragma once

#include "nodetool/mcp/code.h"

#include <QObject>
#include <QPointer>

#include <functional>
#include <memory>
#include <string>

namespace nodetool::app {
class Services;
}

namespace nt::server {
class TimelineHost;
}

namespace nt::mcp {

class TimelineMcpModels;

// The execute_code guest namespaces that read and write the local store
// (assets, generations, entities, storyboards) and the direct tools that code
// text cannot carry (upload_asset, view_image, await_generation), with the
// model discovery tools of TimelineMcpModels (list_providers, find_model,
// list_models). Their argument and result shapes follow the Node tools of
// the same names (packages/agents/src/capabilities/*.specs.ts,
// packages/websocket/src/mcp-agent-tools.ts).
//
// UI thread only. Store calls run as nodetool::Op continuations or on worker
// threads, and every reply and `done` is delivered on the UI thread through
// this QObject. Replies that arrive after it is destroyed are dropped.
class TimelineMcpStore : public QObject {
    Q_OBJECT
public:
    // What the store borrows from the app. Value.
    struct Services {
        // The open project's host, or null. UI thread.
        std::function<std::shared_ptr<nt::server::TimelineHost>()> host;
        // A frame of the open timeline as a JPEG data URL, through the
        // existing capture_frame command: `done` gets {ok, frames:[{dataUrl, ...}]}
        // or {ok:false, error}. UI thread.
        std::function<void(double atMs, std::function<void(nodetool::mcp::Json reply)> done)> captureFrame;
        // The provider and model catalog of the model tools, or null. Unset:
        // the catalog of host() (AppHost::services()). UI thread.
        std::function<std::shared_ptr<const nodetool::app::Services>()> providers = {};
    };

    explicit TimelineMcpStore(Services services, QObject* parent = nullptr);
    ~TimelineMcpStore() override;

    // Adds the objects assets, generations, entities and storyboards.
    static void addTo(nodetool::mcp::CommandCatalog& catalog);
    // The MCP tool objects of upload_asset, view_image, await_generation and the model tools.
    static nodetool::mcp::Json directTools();

    // Runs one command of those objects against the call's target
    // ({project, project_name, timeline_id}). False: the command is not one
    // of them, and `reply` was not called.
    bool dispatch(const nodetool::mcp::Command& command, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                  const nodetool::mcp::CodeRunner::Reply& reply);
    // Runs one direct tool and answers a CallToolResult through `done`.
    void callDirect(const std::string& name, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                    nodetool::mcp::ToolProvider::CallDone done);

private:
    Services m_services;
    struct State;
    std::unique_ptr<State> m_state;
    // The model tools. Unparented: this store owns them.
    std::unique_ptr<TimelineMcpModels> m_models;
};

}  // namespace nt::mcp
