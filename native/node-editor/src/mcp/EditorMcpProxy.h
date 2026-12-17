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

namespace nodetool::node_editor::mcp {

// Forwards the provider tools (find_model, list_providers, list_models,
// generate_text, transcribe_audio) to the MCP endpoint of the active
// AppHost's Providers service (remote server or local provider sidecar).
//
// UI thread only. Network completions bounce onto the UI thread through a
// nodetool::qt::Receiver owned by m_state; answers arriving after destruction
// are dropped and the destructor cancels pending tasks.
class EditorMcpProxy : public QObject {
    Q_OBJECT
public:
    using Json = nodetool::mcp::Json;
    using ProvidersGetter = std::function<std::shared_ptr<nodetool::app::Providers>()>;

    explicit EditorMcpProxy(ProvidersGetter providers, QObject *parent = nullptr);
    ~EditorMcpProxy() override;
    EditorMcpProxy(const EditorMcpProxy &) = delete;
    EditorMcpProxy &operator=(const EditorMcpProxy &) = delete;

    static bool handles(std::string_view name);

    const Json &tools() const;
    void restore(const Json &tools);
    void refreshIfReady();
    void listNow(std::chrono::milliseconds wait, std::function<void()> then);
    void callTool(const std::string &name, Json arguments, nodetool::mcp::ToolProvider::CallDone done);

signals:
    void toolsChanged();

private:
    struct State;
    std::unique_ptr<State> m_state;
};

}  // namespace nodetool::node_editor::mcp
