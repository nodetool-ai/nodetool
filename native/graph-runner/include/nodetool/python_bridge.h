#pragma once

#include "nodetool/graph_runner.h"

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace gr {

// Structured error reported by a Python worker frame (`type == "error"`).
// Keeps the diagnostic traceback separate from the user-visible error message.
struct PythonWorkerError {
  std::string requestId;
  std::string nodeType;
  std::string nodeId;
  std::string rpcType;
  std::string message;
  std::string traceback;
};

// Configuration for the native C++ Python worker bridge (`python:*` host ops).
//
// Thread affinity: plain value type copied when installPythonBridge() is called.
struct PythonBridgeOptions {
  // Optional remote WebSocket worker URL (ws:// or wss://). When non-empty,
  // the WebSocket transport is used instead of spawning a local stdio worker.
  std::string wsUrl;
  // Shared-secret bearer token sent as `Authorization: Bearer <token>` on
  // WebSocket handshakes. Never written to logs.
  std::string workerToken;
  // Optional explicit local worker command or Python executable path.
  std::string command;
  // Optional explicit argv passed to `command` (excluding argv[0]). When empty
  // and `command` points to a Python interpreter, `-m nodetool.worker --stdio`
  // is appended automatically.
  std::vector<std::string> args;
  // Extra flags appended after `--stdio` when launching a Python worker module.
  std::vector<std::string> extraWorkerArgs;
  // Maximum wire frame size in bytes (default 256 MiB, mirrored by
  // NODETOOL_BRIDGE_MAX_FRAME_SIZE).
  std::size_t maxFrameBytes = std::size_t{256} << 20U;
  // Max time to wait for worker startup (`NODETOOL_STDIO_READY` or WS open).
  std::chrono::milliseconds startupTimeout{20000};
  // Max time to wait for `discover` and `worker.status` RPCs (0 disables).
  // When unset, resolves from NODETOOL_PYTHON_STATUS_TIMEOUT_MS (default 30s).
  std::optional<std::chrono::milliseconds> statusTimeout;
  // Inactivity timeout for `execute` / `execute.stream` RPCs (0 disables).
  // Reset on every progress, update, chunk, or blob transfer frame.
  // When unset, resolves from NODETOOL_PYTHON_EXECUTE_TIMEOUT_MS (default 12m).
  std::optional<std::chrono::milliseconds> executeTimeout;
  // Maximum byte size for a single chunked result blob (v5 chunked-v1).
  // When unset, resolves from NODETOOL_PYTHON_MAX_RESULT_BLOB_BYTES (default 2 GiB).
  std::optional<std::uint64_t> maxResultBlobBytes;
  // Bounded item capacity of each stream's delivery queue (`python:stream_open`).
  std::size_t maxStreamQueueItems = 256;
  // Bounded retained byte capacity of each stream's delivery queue.
  std::size_t maxStreamQueueBytes = std::size_t{64} << 20U;
  // Extra environment variables merged into a spawned local worker.
  std::map<std::string, std::string> workerEnv;
  // Optional diagnostic callback invoked (outside internal bridge locks)
  // whenever a worker returns an error frame, preserving `traceback` separately
  // from the user-visible error message.
  std::function<void(const PythonWorkerError&)> onWorkerError;
};

// Registers the nine binary asynchronous Python worker context operations on
// `options.context.binaryAsyncOperations`:
//   python:connect, python:job_start, python:job_end, python:execute,
//   python:stream_open, python:stream_next, python:stream_close,
//   python:evict, python:close.
//
// Snapshots `options` fields needed by PythonNodeExecutor (workspaceDir,
// readRoots, assetDir, packageAssetsDir, packageMediaCacheDir, secrets,
// assetLocalPath, context.userId), so call after populating those fields.
//
// If `onShutdown` is non-null, writes a thread-safe idempotent teardown hook
// that closes any active transport and stops background threads immediately
// (useful before fast-exit shutdown paths).
//
// Throws std::invalid_argument if any `python:*` op is already granted.
bool installPythonBridge(HostOptions& options,
                         PythonBridgeOptions bridgeOptions = {},
                         std::function<void()>* onShutdown = nullptr);

}  // namespace gr
