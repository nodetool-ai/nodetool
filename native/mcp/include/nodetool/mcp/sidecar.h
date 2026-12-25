#pragma once

#include "nodetool/mcp/relay.h"

#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <thread>

namespace nodetool::mcp {

// Whether `name` is one of the five provider tools the local provider sidecar
// serves directly without an open app window: find_model, list_providers,
// list_models, generate_text, transcribe_audio.
bool isSidecarProviderTool(std::string_view name) noexcept;

// Default NodeTool data folder: NODETOOL_DATA_DIR, else $XDG_DATA_HOME/nodetool
// (when absolute) or ~/.local/share/nodetool on POSIX, %APPDATA%\nodetool on Windows.
std::filesystem::path defaultDataDir();

// Configuration for SidecarTools. Value. Empty fields resolve from environment
// variables and standard paths beside the relay executable.
struct SidecarConfig {
    std::filesystem::path dataDir;
    std::filesystem::path sidecarScript;
    std::filesystem::path nodeBinary;
    std::filesystem::path daemonBinary;
    std::filesystem::path logPath;
    // Optional pre-running endpoint (e.g. tests): skips child process launch.
    std::string endpointUrl;
    std::string token;
    // Optional thread factory for ProcessReaper (e.g. tests injecting startup
    // failures without global state). Empty: spawns a regular std::thread.
    std::function<std::thread(std::function<void()>)> reaperThreadFactory;
};

// Serves the five provider tools through the local provider sidecar when no app
// window is open, while delegating app tools and resources to CachedTools.
//
// Relay thread calls listTools, callTool, resources and readResource. Process
// supervision and HTTP requests run on an internal worker Lane and invoke
// callbacks from those worker threads (AppLinks bounces them onto the relay
// thread). Destroying SidecarTools cancels active requests, joins all workers,
// and stops the sidecar child process.
class SidecarTools final : public ToolProvider {
public:
    SidecarTools(CachedTools fallback, SidecarConfig config = {}, std::string unavailable = {});
    ~SidecarTools() override;
    SidecarTools(const SidecarTools&) = delete;
    SidecarTools& operator=(const SidecarTools&) = delete;

    void listTools(ToolsDone done) override;
    void callTool(const std::string& name, Json arguments, CallDone done) override;
    Json resources() const override;
    Json readResource(const std::string& uri) const override;

private:
    struct State;
    std::unique_ptr<State> m_state;
};

}  // namespace nodetool::mcp
