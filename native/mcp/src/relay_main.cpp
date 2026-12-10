// nodetool-mcp-relay: the stdio MCP server that an MCP client starts. It
// relays each tool call to a running app process of the same user, and
// serves the five provider tools through the local provider sidecar while
// no app runs. Ships beside the app, in Contents/Helpers on macOS, so a
// client config names a stable path.
//
//   nodetool-mcp-relay [--app timeline] [--title "NodeTool Timeline"] [--data-dir DIR] [--no-sidecar]
#include "nodetool/mcp/relay.h"
#if defined(NODETOOL_MCP_HAS_SIDECAR)
#include "nodetool/mcp/sidecar.h"
#endif

#include <cstdio>
#include <exception>
#include <string>
#include <string_view>
#include <vector>

int main(int argc, char** argv) try {
    namespace mcp = nodetool::mcp;
    namespace transport = nodetool::daemon::transport;
    namespace wire = nodetool::daemon::wire;
    transport::useUtf8Paths();
    const std::vector<std::string> args = transport::utf8Arguments(argc, argv);
    std::string app = "timeline";
    std::string title = "NodeTool Timeline";
    std::filesystem::path dataDir;
    bool useSidecar = true;
    for (std::size_t i = 1; i < args.size(); ++i) {
        if (args[i] == "--app" && i + 1 < args.size()) {
            app = args[++i];
        } else if (args[i] == "--title" && i + 1 < args.size()) {
            title = args[++i];
        } else if (args[i] == "--data-dir" && i + 1 < args.size()) {
            dataDir = wire::pathFromUtf8(args[++i]);
        } else if (args[i] == "--no-sidecar") {
            useSidecar = false;
        } else if (args[i] == "--help") {
            std::fputs("nodetool-mcp-relay [--app timeline] [--title \"NodeTool Timeline\"] [--data-dir DIR] [--no-sidecar]\n", stdout);
            return 0;
        } else {
            std::fprintf(stderr, "nodetool-mcp-relay: unknown argument %s\n", args[i].c_str());
            return 2;
        }
    }
    // A missing folder means no app ran yet: the relay then answers on its
    // own. Any other failure, such as a sandbox that hides the user's
    // runtime folder, gets its own answer.
    auto folder = mcp::privateFolder(false);
    const std::filesystem::path dir = folder ? folder.value() : std::filesystem::path();
    std::string unavailable;
    if (!folder && folder.error().code != nodetool::Errc::NotFound) {
        unavailable = "The relay cannot read the folder of " + title + ": " + folder.error().message +
                      ". A sandbox can block it: run this MCP server outside the client's sandbox.";
    }
    const mcp::CodeSurface surface =
        app == "node-editor"
            ? mcp::CodeSurface{"workflow", title, "nodetool-" + app, "workflow_id", "workflow"}
            : mcp::CodeSurface{app, title, "nodetool-" + app};
    mcp::RelayOptions options;
    options.dir = dir;
    options.app = app;
    options.appTitle = title;
    options.info = {"nodetool-" + app, NODETOOL_MCP_VERSION,
                    "Call execute_code with `return await " + surface.primary + ".help()` first to see what the app can do."};
#if defined(NODETOOL_MCP_HAS_SIDECAR)
    if (useSidecar) {
        mcp::SidecarConfig sidecar;
        sidecar.dataDir = std::move(dataDir);
        mcp::SidecarTools local(mcp::CachedTools(dir, app, surface, unavailable), std::move(sidecar), unavailable);
        options.local = &local;
        return mcp::runRelay(options);
    }
#else
    (void)dataDir;
    (void)useSidecar;
#endif
    mcp::CachedTools local(dir, app, surface, unavailable);
    options.local = &local;
    return mcp::runRelay(options);
} catch (const std::exception& error) {
    std::fprintf(stderr, "nodetool-mcp-relay: %s\n", error.what());
    return 1;
} catch (...) {
    std::fputs("nodetool-mcp-relay: failed\n", stderr);
    return 1;
}
