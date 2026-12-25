#pragma once

#include "nodetool/mcp/commands.h"
#include "nodetool/mcp/local.h"
#include "nodetool/mcp/server.h"

#include <chrono>
#include <filesystem>
#include <string>

// The stdio side of an app's MCP server, run by the nodetool-mcp-relay
// helper. An MCP client starts the relay as a stdio server. The relay answers
// initialize, ping and the resources itself from a local provider. It passes
// each tools/list and tools/call to one running app process, chosen from the
// app records by the call's optional `project` argument or the focus, over
// that process's endpoint, and passes the process's
// notifications/tools/list_changed on to the client. While no app runs, the
// local provider answers the list and the call. It also answers the list when
// no app can be chosen or the app gives no list. Qt-free.
namespace nodetool::mcp {

// The relay's own answers: the tools cache an app wrote, else execute_code
// alone, and for each call an error result that says what to open. Relay
// thread only.
class CachedTools : public ToolProvider {
public:
    // `unavailable`: when not empty, the text of each call's error, such as
    // a folder the relay cannot read.
    CachedTools(std::filesystem::path dir, std::string app, CodeSurface surface, std::string unavailable = {});
    void listTools(ToolsDone done) override;
    void callTool(const std::string& name, Json arguments, CallDone done) override;
    Json resources() const override;
    Json readResource(const std::string& uri) const override;

private:
    std::filesystem::path m_dir;
    std::string m_app;
    CodeSurface m_surface;
    std::string m_unavailable;
};

// Immutable after runRelay starts.
struct RelayOptions {
    // The private folder of the app records. Empty: no app can be found.
    std::filesystem::path dir;
    // The app records' name, such as "timeline", and its title for messages.
    std::string app;
    std::string appTitle;
    ServerInfo info;
    // Lists the resources, and lists the tools and answers a call when no
    // app can be asked. Borrowed: it outlives runRelay. Never null.
    ToolProvider* local = nullptr;
    // C runtime file descriptors of the client's messages and of the answers.
    int input = 0;
    int output = 1;
    // Optional POSIX file descriptor that becomes readable on a stop signal
    // (such as a SIGTERM/SIGINT self-pipe). Below 0: unused.
    int stopFd = -1;
    // Maximum idle time allowed while stdout is backpressured before failing.
    // Values <= 0 are clamped to 1 ms; arbitrarily large values (including
    // milliseconds::max()) are supported without steady-clock overflow.
    // Measures gaps between kernel-observable write progress (POSIX: write(2)
    // accepting bytes once PIPE_BUF is free; Windows: completion of a bounded
    // WriteFile pipe chunk capped at 64 B and adapting down to 16 B).
    std::chrono::milliseconds stdoutStallTimeout = std::chrono::seconds(10);
    // Maximum idle time allowed while draining stdout after stdin closes.
    // Same clamping, overflow safety, and minimum observable progress contract
    // as stdoutStallTimeout (on Windows pipes >= 64 B / eofStdoutStallTimeout;
    // on POSIX pipes >= PIPE_BUF / eofStdoutStallTimeout).
    std::chrono::milliseconds eofStdoutStallTimeout = std::chrono::milliseconds(250);
};

// Runs until the input ends or stopFd triggers, then returns 0. Returns 1 when
// answers cannot be written, unsent response bytes are discarded on shutdown,
// or the wait fails.
//
// Runs on the calling thread, with one more thread that reads the input and
// hands each line over through a queue and a wake pipe. The input thread is
// always cancelled and joined before runRelay returns.
int runRelay(const RelayOptions& options);

#if defined(NODETOOL_MCP_TEST_HOOKS)
// Test-only observation/synchronization hooks compiled exclusively into
// test targets (never linked into nodetool-mcp-relay). Value struct;
// callbacks must be thread-safe (`onInboxUpdated` runs on the stdin reader
// thread, `beforePopInbox` runs on the relay thread).
struct RelayTestHooks {
    std::function<void(std::size_t queuedBytes, std::size_t queuedLines)> onInboxUpdated;
    std::function<void()> beforePopInbox;
};

int runRelayForTest(const RelayOptions& options, const RelayTestHooks* hooks);
#endif

}  // namespace nodetool::mcp
