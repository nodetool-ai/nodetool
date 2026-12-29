#pragma once

#include "nodetool/python_bridge.h"

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <span>
#include <stop_token>
#include <string>
#include <vector>

namespace gr::python {

// Event callbacks invoked by a PythonTransport.
//
// Thread safety contract: NEVER invoked while holding any internal transport
// mutex. A handler may safely call sendFrame() or inspect status, though
// close() must not be called synchronously from inside the transport's own
// reader thread.
struct TransportHandlers {
  std::function<void(std::vector<std::uint8_t> msgpackPayload)> onMessage;
  std::function<void(std::string reason)> onDisconnect;
  std::function<void(std::string text)> onStderr;
};

// Abstract bidirectional MsgPack frame transport to a Python worker.
//
// Thread affinity: thread-safe. sendFrame(), isConnected(),
// recentStderrSummary(), and close() may be called from any thread.
class PythonTransport {
public:
  virtual ~PythonTransport() = default;
  PythonTransport(const PythonTransport&) = delete;
  PythonTransport& operator=(const PythonTransport&) = delete;

  // Opens the transport and blocks until ready (NODETOOL_STDIO_READY or WS open),
  // timeout, stop request, or error. On failure sets `error` (prefixed with
  // `MISSING_RUNTIME:python:` when no local Python worker command is available)
  // and returns false.
  virtual bool start(std::stop_token stop, std::string& error) = 0;

  // Sends one MsgPack-encoded frame. Thread-safe.
  virtual bool sendFrame(std::span<const std::uint8_t> msgpackPayload, std::string& error) = 0;

  // Idempotent teardown. Terminates child process or closes socket and joins
  // background threads cleanly.
  virtual void close() = 0;

  // Returns recent non-empty stderr lines (excluding NODETOOL_STDIO_READY)
  // joined by " | ", or empty string when none.
  virtual std::string recentStderrSummary(std::size_t limit = 12) const = 0;

  virtual bool isConnected() const noexcept = 0;

protected:
  PythonTransport() = default;
};

// Launch candidate resolved for the local stdio transport.
struct LaunchCandidate {
  std::string command;
  std::vector<std::string> args;
  std::string source;
};

// Splits a command string into argv tokens respecting single/double quotes and
// backslash escapes (used for NODETOOL_PYTHON_BRIDGE_CMD / NODETOOL_WORKER_CMD).
[[nodiscard]] std::vector<std::string> splitCommandLine(std::string_view cmd);

// Quotes a single UTF-8 argument for Windows CommandLineToArgvW parsing
// (properly escaping embedded quotes and trailing/preceding backslashes).
[[nodiscard]] std::string quoteWindowsCommandLineArg(std::string_view arg);

// Discovers local Python worker launch candidates in priority order:
// explicit command/args -> NODETOOL_PYTHON_BRIDGE_CMD -> NODETOOL_WORKER_CMD
// -> NODETOOL_PYTHON -> NODETOOL_CONDA_ENV -> active VIRTUAL_ENV ->
// configured NodeTool env (settings.yaml CONDA_ENV / default conda_env) and
// active CONDA_PREFIX (ordered by NODETOOL_HOST) -> managed envs.
[[nodiscard]] std::vector<LaunchCandidate> discoverPythonLaunchCandidates(
    const PythonBridgeOptions& options);

// Creates a stdio subprocess transport.
[[nodiscard]] std::unique_ptr<PythonTransport> createStdioTransport(
    PythonBridgeOptions options,
    TransportHandlers handlers);

// Creates a WebSocket transport (requires GR_HAVE_CURL). Returns nullptr and
// sets `error` when built without WebSocket support.
[[nodiscard]] std::unique_ptr<PythonTransport> createWebSocketTransport(
    PythonBridgeOptions options,
    TransportHandlers handlers,
    std::string& error);

}  // namespace gr::python
