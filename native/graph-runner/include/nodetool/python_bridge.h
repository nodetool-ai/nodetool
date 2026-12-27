#pragma once

#include "nodetool/graph_runner.h"

#include <chrono>
#include <cstddef>
#include <functional>
#include <map>
#include <string>
#include <vector>

namespace gr {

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
  // Max time to wait for `discover` and `worker.status` RPCs.
  std::chrono::milliseconds statusTimeout{30000};
  // Inactivity timeout for `execute` / `execute.stream` RPCs (0 disables).
  // Reset on every progress, update, chunk, or blob transfer frame.
  std::chrono::milliseconds executeTimeout{std::chrono::minutes(12)};
  // Bounded capacity of each stream's delivery queue (`python:stream_open`).
  std::size_t maxStreamQueueItems = 256;
  // Extra environment variables merged into a spawned local worker.
  std::map<std::string, std::string> workerEnv;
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
