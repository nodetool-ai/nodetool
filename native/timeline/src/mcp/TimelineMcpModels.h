#pragma once

#include "nodetool/mcp/code.h"

#include <QObject>

#include <functional>
#include <memory>
#include <string>

namespace nodetool::app {
class Services;
}

namespace nt::mcp {

// The model discovery tools of the timeline's MCP server: list_providers,
// find_model and list_models. They read the host's provider and model catalog
// and the known credit of each provider (nodetool::app::Providers of
// services.h), which a local host serves through
// the provider sidecar and a remote host through its server. Names, arguments
// and result fields follow the Node tools of the same names
// (packages/agents/src/capabilities/models.specs.ts and models.ts). A result's
// `ref` {type, provider, id, name} is what the generate tools take as `model`.
//
// UI thread only. Each Providers Op completes on a network thread and is
// delivered on the UI thread through a receiver of this QObject. Replies that
// arrive after it is destroyed are dropped, and its destructor cancels the
// requests in flight.
class TimelineMcpModels : public QObject {
    Q_OBJECT
public:
    // The catalog of the open host, or null when none is open. UI thread.
    using ServicesGetter = std::function<std::shared_ptr<const nodetool::app::Services>()>;

    explicit TimelineMcpModels(ServicesGetter services, QObject* parent = nullptr);
    ~TimelineMcpModels() override;

    // The MCP tool objects, annotations included.
    static nodetool::mcp::Json directTools();
    // True for a name of directTools().
    static bool handles(const std::string& name);

    // Runs one tool and answers a CallToolResult through `done`, on the UI thread.
    void callDirect(const std::string& name, nodetool::mcp::Json arguments, nodetool::mcp::ToolProvider::CallDone done);

private:
    ServicesGetter m_services;
    struct State;
    std::unique_ptr<State> m_state;
};

}  // namespace nt::mcp
