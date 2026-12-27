#include "nodetool/python_bridge.h"

#include "nodetool/module_runtime.h"
#include "python_executor.h"
#include "python_transport.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <set>
#include <span>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

namespace gr {
namespace {

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;

constexpr int kMinBridgeProtocolVersion = 1;
constexpr int kBridgeProtocolVersion = 6;
constexpr std::chrono::milliseconds kDefaultStatusTimeout{30000};
constexpr std::chrono::milliseconds kDefaultExecuteTimeout{std::chrono::minutes(12)};
constexpr std::uint64_t kDefaultMaxResultBlobBytes = std::uint64_t{2} << 30U;
constexpr std::size_t kMinPythonBridgePayloadBytes = std::size_t{64} << 20U;
constexpr auto kOrphanedRunPollInterval = std::chrono::milliseconds(250);

struct ResolvedLimits {
  std::chrono::milliseconds statusTimeout = kDefaultStatusTimeout;
  std::chrono::milliseconds executeTimeout = kDefaultExecuteTimeout;
  std::uint64_t maxResultBlobBytes = kDefaultMaxResultBlobBytes;
};

std::string randomUuid() {
  std::array<std::uint8_t, 16> bytes{};
  std::random_device rd;
  for (auto& b : bytes) b = static_cast<std::uint8_t>(rd());
  bytes[6] = static_cast<std::uint8_t>((bytes[6] & 0x0FU) | 0x40U);
  bytes[8] = static_cast<std::uint8_t>((bytes[8] & 0x3FU) | 0x80U);
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(36);
  for (std::size_t i = 0; i < bytes.size(); ++i) {
    if (i == 4 || i == 6 || i == 8 || i == 10) out.push_back('-');
    out.push_back(kHex[bytes[i] >> 4U]);
    out.push_back(kHex[bytes[i] & 0x0FU]);
  }
  return out;
}

std::string getEnvTrimmed(const char* name) {
  const char* raw = std::getenv(name);
  if (!raw) return {};
  std::string s(raw);
  auto isSpace = [](unsigned char c) { return std::isspace(c) != 0; };
  s.erase(s.begin(), std::find_if_not(s.begin(), s.end(), isSpace));
  s.erase(std::find_if_not(s.rbegin(), s.rend(), isSpace).base(), s.end());
  return s;
}

std::optional<std::uint64_t> parseEnvNonNegativeUint64(const char* name) {
  const std::string raw = getEnvTrimmed(name);
  if (raw.empty()) return std::nullopt;
  std::uint64_t parsed = 0;
  const auto [ptr, ec] = std::from_chars(raw.data(), raw.data() + raw.size(), parsed);
  if (ec != std::errc{} || ptr != raw.data() + raw.size()) {
    return std::nullopt;
  }
  return parsed;
}

ResolvedLimits resolveLimits(const PythonBridgeOptions& opts) {
  ResolvedLimits out;
  if (opts.statusTimeout.has_value()) {
    out.statusTimeout = std::max(std::chrono::milliseconds(0), *opts.statusTimeout);
  } else if (const auto envMs = parseEnvNonNegativeUint64("NODETOOL_PYTHON_STATUS_TIMEOUT_MS"); envMs.has_value()) {
    out.statusTimeout = std::chrono::milliseconds(static_cast<std::chrono::milliseconds::rep>(
        std::min<std::uint64_t>(*envMs, static_cast<std::uint64_t>(std::chrono::hours(24).count()) * 3600000ULL)));
  }

  if (opts.executeTimeout.has_value()) {
    out.executeTimeout = std::max(std::chrono::milliseconds(0), *opts.executeTimeout);
  } else if (const auto envMs = parseEnvNonNegativeUint64("NODETOOL_PYTHON_EXECUTE_TIMEOUT_MS"); envMs.has_value()) {
    out.executeTimeout = std::chrono::milliseconds(static_cast<std::chrono::milliseconds::rep>(
        std::min<std::uint64_t>(*envMs, static_cast<std::uint64_t>(std::chrono::hours(24).count()) * 3600000ULL)));
  }

  if (opts.maxResultBlobBytes.has_value()) {
    out.maxResultBlobBytes = *opts.maxResultBlobBytes;
  } else if (const auto envBytes = parseEnvNonNegativeUint64("NODETOOL_PYTHON_MAX_RESULT_BLOB_BYTES");
             envBytes.has_value()) {
    out.maxResultBlobBytes = *envBytes;
  }
  return out;
}

void appendKeyField(std::string& key, std::string_view value) {
  key += std::to_string(value.size());
  key.push_back(':');
  key.append(value);
  key.push_back(';');
}

std::string buildTargetKey(const PythonBridgeOptions& opts) {
  std::string key;
  appendKeyField(key, opts.wsUrl);
  appendKeyField(key, opts.workerToken);
  appendKeyField(key, opts.command);
  appendKeyField(key, std::to_string(opts.args.size()));
  for (const auto& a : opts.args) appendKeyField(key, a);
  appendKeyField(key, std::to_string(opts.extraWorkerArgs.size()));
  for (const auto& a : opts.extraWorkerArgs) appendKeyField(key, a);
  appendKeyField(key, std::to_string(opts.workerEnv.size()));
  for (const auto& [k, v] : opts.workerEnv) {
    appendKeyField(key, k);
    appendKeyField(key, v);
  }
  appendKeyField(key, std::to_string(opts.maxFrameBytes));
  return key;
}

host::ContextResult jsonToContextResult(Json value) {
  std::vector<host::ContextBlob> blobs;
  python::extractContextBlobs(value, blobs);
  return host::ContextResult::value(value.dump(), std::move(blobs));
}

std::map<std::string, std::vector<std::uint8_t>> extractWireBlobs(const Json& data) {
  std::map<std::string, std::vector<std::uint8_t>> out;
  const auto it = data.find("blobs");
  if (it == data.end() || !it->is_object()) return out;
  for (auto bit = it->begin(); bit != it->end(); ++bit) {
    if (python::isForbiddenObjectKey(bit.key())) continue;
    if (bit->is_binary()) {
      out.emplace(bit.key(), bit->get_binary());
    }
  }
  return out;
}

// Normalizes a worker `progress` or `update` frame into the ProcessingMessage
// shape expected by `context.postMessage()` in the guest.
std::optional<Json> normalizeWorkerEvent(std::string_view frameType,
                                         const Json& data,
                                         const std::string& nodeType,
                                         const std::string& nodeId,
                                         const std::string& workflowId) {
  if (!data.is_object()) return std::nullopt;
  if (frameType == "progress") {
    Json ev{
        {"type", "node_progress"},
        {"node_id", nodeId},
        {"progress", data.contains("progress") && data["progress"].is_number() ? data["progress"] : Json(0)},
        {"total", data.contains("total") && data["total"].is_number() ? data["total"] : Json(0)},
    };
    if (!workflowId.empty()) ev["workflow_id"] = workflowId;
    else ev["workflow_id"] = nullptr;
    return ev;
  }
  if (frameType == "update") {
    const std::string updateType = data.value("type", std::string());
    if (updateType == "log_update") {
      std::string severity = data.value("severity", std::string("info"));
      if (severity != "warning" && severity != "error") severity = "info";
      Json ev{
          {"type", "log_update"},
          {"node_id", nodeId},
          {"node_name", (data.contains("node_name") && data["node_name"].is_string())
                            ? data["node_name"].get<std::string>()
                            : nodeType},
          {"content", (data.contains("content") && data["content"].is_string())
                          ? data["content"].get<std::string>()
                          : std::string()},
          {"severity", std::move(severity)},
      };
      if (!workflowId.empty()) ev["workflow_id"] = workflowId;
      else ev["workflow_id"] = nullptr;
      return ev;
    }
    if (updateType == "binary_update") {
      const auto binIt = data.find("binary");
      if (binIt == data.end() || !binIt->is_binary()) return std::nullopt;
      Json ev{
          {"type", "binary_update"},
          {"node_id", nodeId},
          {"output_name", (data.contains("output_name") && data["output_name"].is_string())
                              ? data["output_name"].get<std::string>()
                              : std::string("output")},
          {"binary", *binIt},
      };
      return ev;
    }
  }
  return std::nullopt;
}

class PythonBridgeState;

struct StopCallbackHandler {
  std::weak_ptr<PythonBridgeState> weak;
  std::string key;
  enum class Kind { Request, StreamWaiter };
  Kind kind = Kind::Request;
  void operator()() const noexcept;
};

struct PendingCompletion {
  host::ContextCompletion completion;
  std::optional<std::stop_callback<StopCallbackHandler>> cancelLink;
};

struct BlobTransfer {
  std::uint64_t size = 0;
  std::uint64_t received = 0;
  std::vector<std::uint8_t> buffer;
};

struct StreamQueueItem {
  bool isEvent = false;
  std::size_t bytes = 0;
  host::ContextResult result;
};

struct PendingSyncRpc {
  std::string rpcType;
  std::function<void(bool, Json, std::string)> callback;
};

// Active execute / execute.stream / RPC request routed by `request_id`.
struct PendingRpc {
  enum class Kind { SimpleRpc, Execute, Stream };
  enum class SendState { Sending, Sent };
  Kind kind = Kind::SimpleRpc;
  SendState sendState = SendState::Sending;     // guarded by PythonBridgeState::mutex_
  std::atomic<bool> cancelDeferred{false};      // set when cancel arrives while Sending
  std::string requestId;
  std::string streamId;  // populated for Kind::Stream
  std::string nodeType;
  std::string nodeId;
  std::string workflowId;
  bool isStreamMode = false;
  std::map<std::string, std::string> outputTypes;
  Clock::time_point lastActivity = Clock::now();
  std::chrono::milliseconds timeout{0};

  // Used by SimpleRpc and Execute.
  std::shared_ptr<PendingCompletion> pending;
  // Used by Execute (collected events returned alongside outputs).
  Json collectedEvents = Json::array();

  // Chunked result blob transfers (v5 chunked-v1).
  std::map<std::string, BlobTransfer> blobTransfers;
  std::map<std::string, std::vector<std::uint8_t>> completedBlobs;
};

// Bounded live stream queue for `python:stream_open` / `python:stream_next`.
struct StreamState {
  std::string streamId;
  std::string requestId;
  std::string nodeType;
  std::string jobId;
  std::weak_ptr<const host::RunTag> runTag;
  bool hasRunTag = false;
  bool isStreamMode = false;
  std::size_t emittedChunks = 0;
  std::size_t queuedBytes = 0;
  bool ended = false;
  bool overflowed = false;
  std::deque<StreamQueueItem> items;
  std::shared_ptr<PendingCompletion> waiter;
};

struct CloseTransportTask {
  std::shared_ptr<python::PythonTransport> transport;
};

struct SendCancelTask {
  std::shared_ptr<python::PythonTransport> transport;
  std::string requestId;
};

using MaintenanceTask = std::variant<CloseTransportTask, SendCancelTask>;

// Persistent Python worker protocol v4/v5 bridge state shared by the nine
// registered `python:*` binary async context operations.
//
// Thread affinity: thread-safe.
// - `shutdownMutex_` serializes terminal `shutdown()` calls (once-only).
// - `connectMutex_` serializes transport startup and discovery so concurrent
//   `python:connect` calls coalesce cleanly and never observe partial metadata.
// - `mutex_` guards connection metadata, `transport_`, `pending_`, `streams_`,
//   and `syncPending_`.
// - `maintenanceMutex_` guards `maintenanceQueue_` consumed by `maintenanceThread_`.
// - `watchdogThread_` (std::jthread) enforces inactivity-reset timeouts and
//   run-scoped stream retirement without blocking on transport writes.
// - `maintenanceThread_` (std::jthread) executes best-effort cancel sends and
//   asynchronous child reaping on unexpected disconnect without blocking the
//   watchdog or joining reader threads from themselves.
// - Callbacks (`ContextCompletion`, `Transport::sendFrame`, `onWorkerError`,
//   file I/O) are NEVER invoked while holding `mutex_`.
class PythonBridgeState final : public std::enable_shared_from_this<PythonBridgeState> {
public:
  PythonBridgeState(PythonBridgeOptions options, python::ExecutorHostConfig hostConfig)
      : baseOptions_(std::move(options)),
        executor_(std::move(hostConfig)) {}

  ~PythonBridgeState() noexcept {
    try {
      shutdown();
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | python-bridge | shutdown failed: %s\n", e.what());
    } catch (...) {
      std::fprintf(stderr, "WARN  | python-bridge | shutdown failed with unknown error\n");
    }
  }

  PythonBridgeState(const PythonBridgeState&) = delete;
  PythonBridgeState& operator=(const PythonBridgeState&) = delete;
  PythonBridgeState(PythonBridgeState&&) = delete;
  PythonBridgeState& operator=(PythonBridgeState&&) = delete;

  void startWatchdog() {
    maintenanceThread_ = std::jthread([this](std::stop_token st) { runMaintenance(st); });
    watchdogThread_ = std::jthread([this](std::stop_token st) { runWatchdog(st); });
  }

  void shutdown() {
    std::lock_guard shutdownLock(shutdownMutex_);
    {
      std::lock_guard lock(mutex_);
      if (shuttingDown_) return;
      shuttingDown_ = true;
    }
    shutdownStop_.request_stop();
    watchdogCv_.notify_all();
    closeTransportAndFailAll("Python bridge closed");

    // Drain any in-flight handleConnect() (already woken by shutdownStop_) so
    // no transport can be spawned or published after shutdown() returns.
    {
      std::lock_guard connectLock(connectMutex_);
      closeTransportAndFailAll("Python bridge closed");
    }

    watchdogThread_.request_stop();
    watchdogCv_.notify_all();
    if (watchdogThread_.joinable() && watchdogThread_.get_id() != std::this_thread::get_id()) {
      watchdogThread_.join();
    }

    maintenanceThread_.request_stop();
    maintenanceCv_.notify_all();
    if (maintenanceThread_.joinable() && maintenanceThread_.get_id() != std::this_thread::get_id()) {
      maintenanceThread_.join();
    }
  }

  // ── 1. python:connect ──────────────────────────────────────────────────

  void handleConnect(host::ContextPayload payload, std::stop_token stop, host::ContextCompletion done) {
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Run cancelled"));
      return;
    }
    const Json req = payload.text.empty() ? Json::object() : Json::parse(payload.text, nullptr, false);
    if (!req.is_object()) {
      done(host::ContextResult::error("python:connect request must be a JSON object"));
      return;
    }

    PythonBridgeOptions opts = resolveConnectOptions(req);
    const ResolvedLimits limits = resolveLimits(opts);
    const std::string targetKey = buildTargetKey(opts);

    // Fast path: only succeeds after discovery and status negotiation completed.
    {
      std::optional<host::ContextResult> cached;
      {
        std::lock_guard lock(mutex_);
        if (shuttingDown_) {
          cached.emplace(host::ContextResult::error("Python bridge closed"));
        } else if (connected_ && transport_ && transport_->isConnected() && connectedTargetKey_ == targetKey) {
          cached.emplace(host::ContextResult::value(Json{
              {"connected", true},
              {"protocolVersion", statusProtocolVersion_},
              {"discoverProtocolVersion", discoverProtocolVersion_},
              {"supportsJobLifecycle", statusProtocolVersion_ >= 4},
              {"nodes", discoveredNodes_},
          }.dump()));
        }
      }
      if (cached) {
        done(std::move(*cached));
        return;
      }
    }

    // Serialize connection establishment across concurrent callers.
    std::optional<host::ContextResult> result;
    {
      std::lock_guard connectLock(connectMutex_);
      {
        std::lock_guard lock(mutex_);
        if (shuttingDown_) {
          result.emplace(host::ContextResult::error("Python bridge closed"));
        } else if (connected_ && transport_ && transport_->isConnected() && connectedTargetKey_ == targetKey) {
          result.emplace(host::ContextResult::value(Json{
              {"connected", true},
              {"protocolVersion", statusProtocolVersion_},
              {"discoverProtocolVersion", discoverProtocolVersion_},
              {"supportsJobLifecycle", statusProtocolVersion_ >= 4},
              {"nodes", discoveredNodes_},
          }.dump()));
        }
      }
      if (!result) {
        // Combine caller stop token with bridge shutdown stop token so shutdown
        // aborts an in-progress connection startup immediately.
        std::stop_source combinedStop;
        std::stop_callback linkCaller(stop, [&combinedStop] { combinedStop.request_stop(); });
        std::stop_callback linkShutdown(shutdownStop_.get_token(), [&combinedStop] { combinedStop.request_stop(); });

        // Tear down any previous connection before opening the new one.
        closeTransportAndFailAll("Python bridge reconnecting");

        std::weak_ptr<PythonBridgeState> weak = weak_from_this();
        // Shared cell holding the raw transport pointer as an opaque identity
        // tag (never dereferenced) so late disconnects from an older transport
        // never tear down a newer connection.
        auto transportId = std::make_shared<std::atomic<const python::PythonTransport*>>(nullptr);
        python::TransportHandlers handlers;
        handlers.onMessage = [weak](std::vector<std::uint8_t> payloadBytes) {
          if (auto self = weak.lock()) {
            self->onTransportMessage(std::move(payloadBytes));
          }
        };
        handlers.onDisconnect = [weak, transportId](std::string reason) {
          if (auto self = weak.lock()) {
            self->onTransportDisconnect(std::move(reason), transportId->load(std::memory_order_acquire));
          }
        };

        std::string error;
        std::shared_ptr<python::PythonTransport> newTransport;
        if (!opts.wsUrl.empty()) {
          auto ws = python::createWebSocketTransport(opts, std::move(handlers), error);
          if (!ws) {
            result.emplace(host::ContextResult::error(error));
          } else {
            newTransport = std::shared_ptr<python::PythonTransport>(std::move(ws));
          }
        } else {
          newTransport = std::shared_ptr<python::PythonTransport>(
              python::createStdioTransport(opts, std::move(handlers)));
        }

        if (newTransport) {
          transportId->store(newTransport.get(), std::memory_order_release);
        }

        if (!result && !newTransport->start(combinedStop.get_token(), error)) {
          newTransport->close();
          result.emplace(host::ContextResult::error(error));
        }

        if (!result) {
          // Install transport for discovery RPCs while keeping `connected_ = false`
          // so concurrent callers wait on `connectMutex_` until discovery completes.
          bool abortedByShutdown = false;
          {
            std::lock_guard lock(mutex_);
            if (shuttingDown_) {
              abortedByShutdown = true;
            } else {
              transport_ = newTransport;
              activeOptions_ = opts;
              activeLimits_ = limits;
              connectedTargetKey_.clear();
              connected_ = false;
              discoverProtocolVersion_ = 0;
              statusProtocolVersion_ = 0;
              discoveredNodes_ = Json::array();
            }
          }
          if (abortedByShutdown) {
            newTransport->close();
            result.emplace(host::ContextResult::error("Python bridge closed"));
          }
        }

        if (!result) {
          // Run `discover` RPC (bounded by resolved statusTimeout).
          Json discoverReply;
          if (!sendSyncRpcOn(newTransport, "discover", Json::object(), limits.statusTimeout,
                             combinedStop.get_token(), discoverReply, error)) {
            closeTransportAndFailAll(error);
            result.emplace(host::ContextResult::error(error));
          } else {
            const int workerVersion =
                (discoverReply.contains("protocol_version") && discoverReply["protocol_version"].is_number_integer())
                    ? discoverReply["protocol_version"].get<int>()
                    : 1;
            if (workerVersion < kMinBridgeProtocolVersion) {
              const std::string msg = "Python worker speaks bridge protocol v" + std::to_string(workerVersion) +
                                      ", below minimum supported v" + std::to_string(kMinBridgeProtocolVersion);
              closeTransportAndFailAll(msg);
              result.emplace(host::ContextResult::error(msg));
            } else {
              if (workerVersion > kBridgeProtocolVersion) {
                std::fprintf(stderr,
                             "WARN  | python-bridge | Worker protocol v%d is newer than native runtime v%d; "
                             "assuming backward compatibility.\n",
                             workerVersion, kBridgeProtocolVersion);
              }
              Json nodes = (discoverReply.contains("nodes") && discoverReply["nodes"].is_array())
                               ? discoverReply["nodes"]
                               : Json::array();

              // Fetch optional `worker.status` (non-fatal if unsupported/timeout).
              // Version-dependent capabilities (v4 job lifecycle / evict, v5
              // chunked-v1) are gated strictly on a confirmed `worker.status`
              // protocol_version, matching packages/runtime/src/python-bridge-base.ts.
              int statusVersion = 0;
              Json statusReply;
              std::string statusErr;
              if (sendSyncRpcOn(newTransport, "worker.status", Json::object(), limits.statusTimeout,
                                combinedStop.get_token(), statusReply, statusErr)) {
                if (statusReply.contains("protocol_version") && statusReply["protocol_version"].is_number_integer()) {
                  statusVersion = statusReply["protocol_version"].get<int>();
                }
              }

              bool publishOk = false;
              bool abortedByShutdown = false;
              {
                std::lock_guard lock(mutex_);
                if (shuttingDown_) {
                  abortedByShutdown = true;
                  if (transport_ == newTransport) {
                    transport_.reset();
                  }
                } else if (transport_ == newTransport && newTransport->isConnected()) {
                  activeOptions_ = opts;
                  activeLimits_ = limits;
                  connectedTargetKey_ = targetKey;
                  discoverProtocolVersion_ = workerVersion;
                  statusProtocolVersion_ = statusVersion;
                  discoveredNodes_ = nodes;
                  connected_ = true;
                  publishOk = true;
                }
              }

              if (abortedByShutdown) {
                newTransport->close();
                result.emplace(host::ContextResult::error("Python bridge closed"));
              } else if (!publishOk) {
                newTransport->close();
                result.emplace(host::ContextResult::error("Python worker disconnected during initialization"));
              } else {
                result.emplace(host::ContextResult::value(Json{
                    {"connected", true},
                    {"protocolVersion", statusVersion},
                    {"discoverProtocolVersion", workerVersion},
                    {"supportsJobLifecycle", statusVersion >= 4},
                    {"nodes", std::move(nodes)},
                }.dump()));
              }
            }
          }
        }
      }
    }
    done(std::move(*result));
  }

  // ── 2 & 3. python:job_start / python:job_end ───────────────────────────

  void handleJobBoundary(std::string rpcType,
                         host::ContextPayload payload,
                         std::stop_token stop,
                         host::ContextCompletion done) {
    const Json req = payload.text.empty() ? Json::object() : Json::parse(payload.text, nullptr, false);
    if (!req.is_object() || !req.contains("jobId") || !req["jobId"].is_string()) {
      done(host::ContextResult::error(rpcType + " requires string jobId"));
      return;
    }
    const std::string jobId = req["jobId"].get<std::string>();

    if (rpcType == "job.end") {
      // Retire any streams associated with this run or jobId before delivering
      // `job.end`, even if the guest was cancelled between stream pulls.
      retireStreamsForRun(done.run(), jobId);
    }

    bool supported = false;
    std::chrono::milliseconds timeout{5000};
    {
      std::lock_guard lock(mutex_);
      supported = !shuttingDown_ && connected_ && transport_ && statusProtocolVersion_ >= 4;
      timeout = activeLimits_.statusTimeout.count() > 0
                    ? std::min(activeLimits_.statusTimeout, std::chrono::milliseconds(10000))
                    : std::chrono::milliseconds(0);
    }
    if (!supported) {
      done(host::ContextResult::value("{\"ok\":true}"));
      return;
    }

    Json data{{"job_id", jobId}};
    if (req.contains("workflowId") && req["workflowId"].is_string() && !req["workflowId"].get<std::string>().empty()) {
      data["workflow_id"] = req["workflowId"].get<std::string>();
    }
    if (req.contains("userId") && req["userId"].is_string() && !req["userId"].get<std::string>().empty()) {
      data["user_id"] = req["userId"].get<std::string>();
    }
    if (req.contains("reason") && req["reason"].is_string() && !req["reason"].get<std::string>().empty()) {
      data["reason"] = req["reason"].get<std::string>();
    }

    Json reply;
    std::string error;
    if (!sendSyncRpc(rpcType, std::move(data), timeout, stop, reply, error)) {
      std::fprintf(stderr, "WARN  | python-bridge | %s failed: %s\n", rpcType.c_str(), error.c_str());
    }
    done(host::ContextResult::value("{\"ok\":true}"));
  }

  // ── 4. python:execute ──────────────────────────────────────────────────

  void handleExecute(host::ContextPayload payload, std::stop_token stop, host::ContextCompletion done) {
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Run cancelled"));
      return;
    }
    const Json req = Json::parse(payload.text, nullptr, false);
    if (!req.is_object() || !req.contains("nodeType") || !req["nodeType"].is_string()) {
      done(host::ContextResult::error("python:execute requires string nodeType"));
      return;
    }

    std::shared_ptr<python::PythonTransport> transport;
    int statusVersion = 0;
    std::chrono::milliseconds executeTimeout{0};
    {
      std::lock_guard lock(mutex_);
      if (shuttingDown_ || !connected_ || !transport_) {
        done(host::ContextResult::error("Not connected to Python worker"));
        return;
      }
      transport = transport_;
      statusVersion = statusProtocolVersion_;
      executeTimeout = activeLimits_.executeTimeout;
    }

    const std::string nodeType = req["nodeType"].get<std::string>();
    const std::string nodeId = req.contains("nodeId") && req["nodeId"].is_string() ? req["nodeId"].get<std::string>() : std::string();
    const std::string workflowId =
        req.contains("workflowId") && req["workflowId"].is_string() ? req["workflowId"].get<std::string>() : std::string();

    std::vector<std::string> requiredSettings;
    if (req.contains("requiredSettings") && req["requiredSettings"].is_array()) {
      for (const auto& s : req["requiredSettings"]) {
        if (s.is_string()) requiredSettings.push_back(s.get<std::string>());
      }
    }
    std::map<std::string, std::string> outputTypes;
    if (req.contains("outputTypes") && req["outputTypes"].is_object()) {
      for (auto it = req["outputTypes"].begin(); it != req["outputTypes"].end(); ++it) {
        if (it->is_string()) outputTypes.emplace(it.key(), it->get<std::string>());
      }
    }

    const Json inputs = req.contains("inputs") && req["inputs"].is_object() ? req["inputs"] : Json::object();
    python::PreparedExecution prepared =
        executor_.prepareExecution(nodeType, inputs, payload.blobs, requiredSettings, stop);
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Python node \"" + nodeType + "\" was cancelled."));
      return;
    }

    const std::string requestId = randomUuid();
    Json wireData = buildExecuteData(req, nodeType, std::move(prepared), statusVersion, /*isStream=*/false);

    auto pending = std::make_shared<PendingCompletion>();
    pending->completion = std::move(done);
    pending->cancelLink.emplace(stop, StopCallbackHandler{weak_from_this(), requestId, StopCallbackHandler::Kind::Request});

    auto rpc = std::make_shared<PendingRpc>();
    rpc->kind = PendingRpc::Kind::Execute;
    rpc->sendState = PendingRpc::SendState::Sending;
    rpc->requestId = requestId;
    rpc->nodeType = nodeType;
    rpc->nodeId = nodeId;
    rpc->workflowId = workflowId;
    rpc->outputTypes = std::move(outputTypes);
    rpc->lastActivity = Clock::now();
    rpc->timeout = executeTimeout;
    rpc->pending = pending;

    std::shared_ptr<PendingCompletion> cancelled;
    std::string preSendError;
    {
      std::lock_guard lock(mutex_);
      if (stop.stop_requested()) {
        cancelled = std::move(pending);
        preSendError = "Python node \"" + nodeType + "\" was cancelled.";
      } else if (shuttingDown_ || !connected_ || transport_ != transport) {
        cancelled = std::move(pending);
        preSendError = "Not connected to Python worker";
      } else {
        pending_.emplace(requestId, rpc);
        ++watchdogEpoch_;
      }
    }
    if (cancelled) {
      cancelled->cancelLink.reset();
      if (cancelled->completion) {
        cancelled->completion(host::ContextResult::error(std::move(preSendError)));
      }
      return;
    }
    watchdogCv_.notify_all();

    // If cancellation already raced before sendWireFrame began, skip sending
    // execute entirely (cancel was deferred and will not be sent either).
    if (rpc->cancelDeferred.load(std::memory_order_acquire)) {
      return;
    }

    std::string sendError;
    const bool sent = sendWireFrame(transport, "execute", requestId, wireData, sendError);

    std::shared_ptr<PendingRpc> failedRpc;
    bool needDeferredCancel = false;
    {
      std::lock_guard lock(mutex_);
      if (!sent) {
        if (const auto it = pending_.find(requestId); it != pending_.end()) {
          failedRpc = std::move(it->second);
          pending_.erase(it);
        }
      } else {
        rpc->sendState = PendingRpc::SendState::Sent;
        needDeferredCancel = rpc->cancelDeferred.load(std::memory_order_acquire);
      }
    }
    if (failedRpc && failedRpc->pending) {
      failedRpc->pending->cancelLink.reset();
      if (failedRpc->pending->completion) {
        failedRpc->pending->completion(host::ContextResult::error(sendError));
      }
    } else if (needDeferredCancel) {
      enqueueCancel(transport, requestId);
    }
  }

  // ── 5. python:stream_open ──────────────────────────────────────────────

  void handleStreamOpen(host::ContextPayload payload, std::stop_token stop, host::ContextCompletion done) {
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Run cancelled"));
      return;
    }
    const Json req = Json::parse(payload.text, nullptr, false);
    if (!req.is_object() || !req.contains("nodeType") || !req["nodeType"].is_string()) {
      done(host::ContextResult::error("python:stream_open requires string nodeType"));
      return;
    }
    const std::string mode = req.value("mode", std::string("execute"));
    if (mode != "execute" && mode != "stream") {
      done(host::ContextResult::error("python:stream_open mode must be 'execute' or 'stream'"));
      return;
    }
    const bool isStreamMode = (mode == "stream");

    std::shared_ptr<python::PythonTransport> transport;
    int statusVersion = 0;
    std::chrono::milliseconds executeTimeout{0};
    {
      std::lock_guard lock(mutex_);
      if (shuttingDown_ || !connected_ || !transport_) {
        done(host::ContextResult::error("Not connected to Python worker"));
        return;
      }
      transport = transport_;
      statusVersion = statusProtocolVersion_;
      executeTimeout = activeLimits_.executeTimeout;
    }

    const std::string nodeType = req["nodeType"].get<std::string>();
    const std::string nodeId = req.contains("nodeId") && req["nodeId"].is_string() ? req["nodeId"].get<std::string>() : std::string();
    const std::string workflowId =
        req.contains("workflowId") && req["workflowId"].is_string() ? req["workflowId"].get<std::string>() : std::string();
    const host::RunIdentity runIdentity = done.run();
    std::string jobId =
        req.contains("jobId") && req["jobId"].is_string() ? req["jobId"].get<std::string>() : std::string();
    if (jobId.empty() && runIdentity) {
      jobId = runIdentity->jobId;
    }

    std::vector<std::string> requiredSettings;
    if (req.contains("requiredSettings") && req["requiredSettings"].is_array()) {
      for (const auto& s : req["requiredSettings"]) {
        if (s.is_string()) requiredSettings.push_back(s.get<std::string>());
      }
    }
    std::map<std::string, std::string> outputTypes;
    if (req.contains("outputTypes") && req["outputTypes"].is_object()) {
      for (auto it = req["outputTypes"].begin(); it != req["outputTypes"].end(); ++it) {
        if (it->is_string()) outputTypes.emplace(it.key(), it->get<std::string>());
      }
    }

    const Json inputs = req.contains("inputs") && req["inputs"].is_object() ? req["inputs"] : Json::object();
    python::PreparedExecution prepared =
        executor_.prepareExecution(nodeType, inputs, payload.blobs, requiredSettings, stop);
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Run cancelled"));
      return;
    }

    const std::string requestId = randomUuid();
    const std::string streamId = "py-stream-" + std::to_string(++nextStreamSeq_);
    Json wireData = buildExecuteData(req, nodeType, std::move(prepared), statusVersion, isStreamMode);

    auto rpc = std::make_shared<PendingRpc>();
    rpc->kind = PendingRpc::Kind::Stream;
    rpc->sendState = PendingRpc::SendState::Sending;
    rpc->requestId = requestId;
    rpc->streamId = streamId;
    rpc->nodeType = nodeType;
    rpc->nodeId = nodeId;
    rpc->workflowId = workflowId;
    rpc->isStreamMode = isStreamMode;
    rpc->outputTypes = std::move(outputTypes);
    rpc->lastActivity = Clock::now();
    rpc->timeout = executeTimeout;

    auto stream = std::make_shared<StreamState>();
    stream->streamId = streamId;
    stream->requestId = requestId;
    stream->nodeType = nodeType;
    stream->jobId = std::move(jobId);
    if (runIdentity && runIdentity->account != nullptr) {
      // Only real GraphRunner runs carry an admission RunAccount whose
      // RunIdentity lives for the full duration of the graph run.
      stream->runTag = runIdentity;
      stream->hasRunTag = true;
    }
    stream->isStreamMode = isStreamMode;

    {
      std::lock_guard lock(mutex_);
      if (stop.stop_requested()) {
        done(host::ContextResult::error("Run cancelled"));
        return;
      }
      if (shuttingDown_ || !connected_ || transport_ != transport) {
        done(host::ContextResult::error("Not connected to Python worker"));
        return;
      }
      pending_.emplace(requestId, rpc);
      streams_.emplace(streamId, stream);
      ++watchdogEpoch_;
    }
    watchdogCv_.notify_all();

    if (rpc->cancelDeferred.load(std::memory_order_acquire) || stop.stop_requested()) {
      {
        std::lock_guard lock(mutex_);
        pending_.erase(requestId);
        streams_.erase(streamId);
      }
      done(host::ContextResult::error("Run cancelled"));
      return;
    }

    std::string sendError;
    const std::string wireType = isStreamMode ? "execute.stream" : "execute";
    const bool sent = sendWireFrame(transport, wireType, requestId, wireData, sendError);

    bool needDeferredCancel = false;
    bool cancelledAfterSend = false;
    {
      std::lock_guard lock(mutex_);
      if (!sent) {
        pending_.erase(requestId);
        streams_.erase(streamId);
      } else {
        rpc->sendState = PendingRpc::SendState::Sent;
        if (rpc->cancelDeferred.load(std::memory_order_acquire) || stop.stop_requested()) {
          pending_.erase(requestId);
          streams_.erase(streamId);
          needDeferredCancel = true;
          cancelledAfterSend = true;
        }
      }
    }
    if (!sent) {
      done(host::ContextResult::error(sendError));
      return;
    }
    if (cancelledAfterSend) {
      if (needDeferredCancel) enqueueCancel(transport, requestId);
      done(host::ContextResult::error("Run cancelled"));
      return;
    }

    done(host::ContextResult::value(Json{{"streamId", streamId}}.dump()));
  }

  // ── 6. python:stream_next ──────────────────────────────────────────────

  void handleStreamNext(host::ContextPayload payload, std::stop_token stop, host::ContextCompletion done) {
    const Json req = Json::parse(payload.text, nullptr, false);
    const std::string streamId =
        (req.is_object() && req.contains("streamId") && req["streamId"].is_string())
            ? req["streamId"].get<std::string>()
            : std::string();
    if (streamId.empty()) {
      done(host::ContextResult::error("python:stream_next requires string streamId"));
      return;
    }
    if (stop.stop_requested()) {
      cancelStreamAndNotifyWorker(streamId);
      done(host::ContextResult::error("Run cancelled"));
      return;
    }

    auto waiter = std::make_shared<PendingCompletion>();
    waiter->completion = std::move(done);
    // Construct stop_callback outside `mutex_` so a synchronous stop callback
    // cannot deadlock by re-entering `mutex_`.
    waiter->cancelLink.emplace(stop, StopCallbackHandler{weak_from_this(), streamId,
                                                         StopCallbackHandler::Kind::StreamWaiter});

    std::optional<host::ContextResult> immediate;
    bool cancelledBeforeWait = false;
    {
      std::lock_guard lock(mutex_);
      if (stop.stop_requested()) {
        cancelledBeforeWait = true;
      } else {
        const auto it = streams_.find(streamId);
        if (it == streams_.end()) {
          immediate.emplace(host::ContextResult::value("{\"kind\":\"done\"}"));
        } else {
          auto& stream = *it->second;
          if (!stream.items.empty()) {
            const std::size_t itemBytes = stream.items.front().bytes;
            stream.queuedBytes = (stream.queuedBytes >= itemBytes) ? (stream.queuedBytes - itemBytes) : 0;
            immediate.emplace(std::move(stream.items.front().result));
            stream.items.pop_front();
            if (stream.ended && stream.items.empty()) {
              streams_.erase(it);
            }
          } else if (stream.ended) {
            immediate.emplace(host::ContextResult::value("{\"kind\":\"done\"}"));
            streams_.erase(it);
          } else {
            stream.waiter = std::move(waiter);
            return;
          }
        }
      }
    }
    waiter->cancelLink.reset();
    if (cancelledBeforeWait) {
      cancelStreamAndNotifyWorker(streamId);
      if (waiter->completion) waiter->completion(host::ContextResult::error("Run cancelled"));
      return;
    }
    if (immediate && waiter->completion) {
      waiter->completion(std::move(*immediate));
    }
  }

  // ── 7. python:stream_close ─────────────────────────────────────────────

  void handleStreamClose(host::ContextPayload payload, host::ContextCompletion done) {
    const Json req = Json::parse(payload.text, nullptr, false);
    const std::string streamId =
        (req.is_object() && req.contains("streamId") && req["streamId"].is_string())
            ? req["streamId"].get<std::string>()
            : std::string();

    std::shared_ptr<PendingCompletion> abandonedWaiter;
    std::string cancelRequestId;
    std::shared_ptr<python::PythonTransport> transport;
    {
      std::lock_guard lock(mutex_);
      if (const auto it = streams_.find(streamId); it != streams_.end()) {
        auto& stream = *it->second;
        abandonedWaiter = std::move(stream.waiter);
        if (!stream.ended) {
          cancelRequestId = detachPendingForCancelLocked(stream.requestId);
        }
        streams_.erase(it);
      }
      transport = transport_;
    }

    if (abandonedWaiter) {
      abandonedWaiter->cancelLink.reset();
      if (abandonedWaiter->completion) {
        abandonedWaiter->completion(host::ContextResult::value("{\"kind\":\"done\"}"));
      }
    }
    if (!cancelRequestId.empty() && transport) {
      enqueueCancel(transport, cancelRequestId);
    }
    done(host::ContextResult::value("{\"ok\":true}"));
  }

  // ── 8. python:evict ────────────────────────────────────────────────────

  void handleEvict(host::ContextPayload payload, std::stop_token stop, host::ContextCompletion done) {
    const Json req = payload.text.empty() ? Json::object() : Json::parse(payload.text, nullptr, false);
    if (!req.is_object()) {
      done(host::ContextResult::error("python:evict request must be a JSON object"));
      return;
    }

    bool supported = false;
    std::chrono::milliseconds timeout{30000};
    {
      std::lock_guard lock(mutex_);
      supported = !shuttingDown_ && connected_ && transport_ && statusProtocolVersion_ >= 4;
      timeout = activeLimits_.statusTimeout;
    }
    if (!supported) {
      done(host::ContextResult::value("{\"evicted\":[]}"));
      return;
    }

    Json data = Json::object();
    if (req.contains("node_ids") && req["node_ids"].is_array()) data["node_ids"] = req["node_ids"];
    if (req.contains("job_id") && req["job_id"].is_string()) data["job_id"] = req["job_id"];
    if (req.contains("target_vram_gb") && req["target_vram_gb"].is_number()) {
      data["target_vram_gb"] = req["target_vram_gb"];
    }

    Json reply;
    std::string error;
    if (!sendSyncRpc("models.evict", std::move(data), timeout, stop, reply, error)) {
      done(host::ContextResult::error(error));
      return;
    }

    Json out{{"evicted", Json::array()}};
    if (reply.is_object()) {
      if (reply.contains("evicted") && reply["evicted"].is_array()) {
        out["evicted"] = reply["evicted"];
      }
      if (reply.contains("freed_vram_gb") && reply["freed_vram_gb"].is_number()) {
        out["freed_vram_gb"] = reply["freed_vram_gb"];
      }
    }
    done(host::ContextResult::value(out.dump()));
  }

  // ── 9. python:close ────────────────────────────────────────────────────

  void handleClose(host::ContextCompletion done) {
    closeTransportAndFailAll("Python bridge closed");
    done(host::ContextResult::value("{\"ok\":true}"));
  }

private:
  friend struct StopCallbackHandler;

  PythonBridgeOptions resolveConnectOptions(const Json& req) const {
    PythonBridgeOptions opts = baseOptions_;
    const bool reqHasCommand = req.contains("command") && req["command"].is_string() && !req["command"].get<std::string>().empty();
    const bool reqHasWsUrl = req.contains("wsUrl") && req["wsUrl"].is_string() && !req["wsUrl"].get<std::string>().empty();

    if (reqHasWsUrl) {
      opts.wsUrl = req["wsUrl"].get<std::string>();
    }
    if (req.contains("workerToken") && req["workerToken"].is_string()) {
      opts.workerToken = req["workerToken"].get<std::string>();
    }
    if (reqHasCommand) {
      opts.command = req["command"].get<std::string>();
      opts.wsUrl.clear();  // Explicit stdio command takes precedence over default wsUrl.
    }
    if (req.contains("args") && req["args"].is_array()) {
      opts.args.clear();
      for (const auto& a : req["args"]) {
        if (a.is_string()) opts.args.push_back(a.get<std::string>());
      }
    }

    // Fall back to ambient env vars only when neither request nor options set
    // an explicit command or wsUrl.
    if (opts.wsUrl.empty() && opts.command.empty()) {
      if (const std::string envUrl = getEnvTrimmed("NODETOOL_WORKER_URL"); !envUrl.empty()) {
        opts.wsUrl = envUrl;
      }
    }
    if (opts.workerToken.empty()) {
      if (const std::string envToken = getEnvTrimmed("NODETOOL_WORKER_TOKEN"); !envToken.empty()) {
        opts.workerToken = envToken;
      }
    }
    return opts;
  }

  static Json buildExecuteData(const Json& req,
                               const std::string& nodeType,
                               python::PreparedExecution prepared,
                               int statusProtocolVersion,
                               bool isStream) {
    Json data{
        {"node_type", nodeType},
        {"fields", std::move(prepared.fields)},
        {"secrets", std::move(prepared.secrets)},
        {"blobs", std::move(prepared.blobs)},
    };
    if (req.contains("nodeId") && req["nodeId"].is_string() && !req["nodeId"].get<std::string>().empty()) {
      data["node_id"] = req["nodeId"].get<std::string>();
    }
    if (req.contains("jobId") && req["jobId"].is_string() && !req["jobId"].get<std::string>().empty()) {
      data["job_id"] = req["jobId"].get<std::string>();
    }
    if (req.contains("workflowId") && req["workflowId"].is_string() && !req["workflowId"].get<std::string>().empty()) {
      data["workflow_id"] = req["workflowId"].get<std::string>();
    }
    if (req.contains("userId") && req["userId"].is_string() && !req["userId"].get<std::string>().empty()) {
      data["user_id"] = req["userId"].get<std::string>();
    }
    if (req.contains("requiresVramGb") && req["requiresVramGb"].is_number()) {
      data["requires_vram_gb"] = req["requiresVramGb"];
    }
    if (!isStream && statusProtocolVersion >= 5) {
      data["blob_transfer"] = "chunked-v1";
    }
    return data;
  }

  static bool sendWireFrame(const std::shared_ptr<python::PythonTransport>& transport,
                            const std::string& type,
                            const std::string& requestId,
                            const Json& data,
                            std::string& error) {
    if (!transport) {
      error = "Not connected to Python worker";
      return false;
    }
    const Json frame{
        {"type", type},
        {"request_id", requestId},
        {"data", data},
    };
    const std::vector<std::uint8_t> packed = Json::to_msgpack(frame);
    return transport->sendFrame(packed, error);
  }

  static void sendCancelBestEffort(const std::shared_ptr<python::PythonTransport>& transport,
                                   const std::string& requestId) noexcept {
    if (!transport) return;
    try {
      std::string ignored;
      (void)sendWireFrame(transport, "cancel", requestId, Json::object(), ignored);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | python-bridge | cancel send failed: %s\n", e.what());
    } catch (...) {
      std::fprintf(stderr, "WARN  | python-bridge | cancel send failed with unknown error\n");
    }
  }

  void enqueueCancel(std::shared_ptr<python::PythonTransport> transport, std::string requestId) {
    if (!transport || requestId.empty()) return;
    {
      std::lock_guard lock(maintenanceMutex_);
      maintenanceQueue_.emplace_back(SendCancelTask{std::move(transport), std::move(requestId)});
    }
    maintenanceCv_.notify_all();
  }

  void enqueueCloseTransport(std::shared_ptr<python::PythonTransport> transport) {
    if (!transport) return;
    {
      std::lock_guard lock(maintenanceMutex_);
      maintenanceQueue_.emplace_back(CloseTransportTask{std::move(transport)});
    }
    maintenanceCv_.notify_all();
  }

  // Must be called under `mutex_`. Removes `requestId` from `pending_` and
  // either defers cancellation (when the execute frame is still in flight) or
  // returns `requestId` so the caller can send `cancel` strictly after execute.
  std::string detachPendingForCancelLocked(const std::string& requestId) {
    const auto it = pending_.find(requestId);
    if (it == pending_.end()) return {};
    auto rpc = std::move(it->second);
    pending_.erase(it);
    if (rpc->sendState == PendingRpc::SendState::Sending) {
      rpc->cancelDeferred.store(true, std::memory_order_release);
      return {};
    }
    return requestId;
  }

  void reportWorkerError(const PythonWorkerError& err) const noexcept {
    try {
      if (!err.traceback.empty()) {
        std::fprintf(stderr, "WARN  | python-bridge | worker error (%s): %s\n%s\n",
                     !err.nodeType.empty() ? err.nodeType.c_str() : err.rpcType.c_str(),
                     err.message.c_str(), err.traceback.c_str());
      }
      if (baseOptions_.onWorkerError) {
        baseOptions_.onWorkerError(err);
      }
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | python-bridge | onWorkerError callback threw: %s\n", e.what());
    } catch (...) {
      std::fprintf(stderr, "WARN  | python-bridge | onWorkerError callback threw unknown error\n");
    }
  }

  // Synchronous RPC helper for `discover`, `worker.status`, `job.start`,
  // `job.end`, and `models.evict` (called from the I/O lane).
  bool sendSyncRpc(const std::string& rpcType,
                   Json data,
                   std::chrono::milliseconds timeout,
                   std::stop_token stop,
                   Json& outReply,
                   std::string& outError) {
    std::shared_ptr<python::PythonTransport> transport;
    {
      std::lock_guard lock(mutex_);
      if (shuttingDown_ || !connected_ || !transport_) {
        outError = "Not connected to Python worker";
        return false;
      }
      transport = transport_;
    }
    return sendSyncRpcOn(transport, rpcType, std::move(data), timeout, stop, outReply, outError);
  }

  bool sendSyncRpcOn(const std::shared_ptr<python::PythonTransport>& transport,
                     const std::string& rpcType,
                     Json data,
                     std::chrono::milliseconds timeout,
                     std::stop_token stop,
                     Json& outReply,
                     std::string& outError) {
    if (!transport) {
      outError = "Not connected to Python worker";
      return false;
    }
    struct SyncWait {
      std::mutex mutex;
      std::condition_variable_any cv;
      bool done = false;
      bool ok = false;
      Json value;
      std::string error;
    };
    auto waitState = std::make_shared<SyncWait>();
    const std::string requestId = randomUuid();

    {
      std::lock_guard lock(mutex_);
      if (shuttingDown_ || transport_ != transport) {
        outError = "Not connected to Python worker";
        return false;
      }
      syncPending_.emplace(requestId, PendingSyncRpc{
                                          rpcType,
                                          [waitState](bool ok, Json val, std::string err) {
                                            {
                                              std::lock_guard l(waitState->mutex);
                                              waitState->ok = ok;
                                              waitState->value = std::move(val);
                                              waitState->error = std::move(err);
                                              waitState->done = true;
                                            }
                                            waitState->cv.notify_all();
                                          },
                                      });
    }

    if (!sendWireFrame(transport, rpcType, requestId, data, outError)) {
      std::lock_guard lock(mutex_);
      syncPending_.erase(requestId);
      return false;
    }

    std::unique_lock l(waitState->mutex);
    const bool completed =
        timeout.count() > 0
            ? waitState->cv.wait_until(l, stop, Clock::now() + timeout, [&] { return waitState->done; })
            : waitState->cv.wait(l, stop, [&] { return waitState->done; });

    if (!waitState->done) {
      {
        std::lock_guard lock(mutex_);
        syncPending_.erase(requestId);
      }
      if (stop.stop_requested()) {
        outError = "Cancelled while waiting for Python worker " + rpcType;
      } else if (!completed) {
        outError = "Python worker " + rpcType + " timed out after " + std::to_string(timeout.count()) + "ms.";
      }
      return false;
    }
    if (!waitState->ok) {
      outError = waitState->error;
      return false;
    }
    outReply = std::move(waitState->value);
    return true;
  }

  // ── Inbound frame dispatcher (runs on transport reader thread) ─────────

  void onTransportMessage(std::vector<std::uint8_t> payloadBytes) {
    Json frame;
    try {
      frame = Json::from_msgpack(payloadBytes);
    } catch (const std::exception& e) {
      onTransportDisconnect(std::string("Failed to decode MsgPack frame from Python worker: ") + e.what(), nullptr);
      return;
    }
    if (!frame.is_object()) return;
    const std::string type = frame.value("type", std::string());
    const std::string requestId =
        (frame.contains("request_id") && frame["request_id"].is_string())
            ? frame["request_id"].get<std::string>()
            : std::string();
    if (requestId.empty()) return;
    const Json data = frame.contains("data") ? std::move(frame["data"]) : Json::object();

    // 1. Check synchronous RPCs (`discover`, `worker.status`, `job.*`, `models.evict`).
    if (type == "discover" || type == "result" || type == "error") {
      std::optional<PendingSyncRpc> syncRpc;
      {
        std::lock_guard lock(mutex_);
        if (const auto it = syncPending_.find(requestId); it != syncPending_.end()) {
          syncRpc.emplace(std::move(it->second));
          syncPending_.erase(it);
        }
      }
      if (syncRpc) {
        if (type == "error") {
          const std::string msg =
              (data.is_object() && data.contains("error") && data["error"].is_string())
                  ? data["error"].get<std::string>()
                  : std::string("Python worker RPC failed");
          const std::string traceback =
              (data.is_object() && data.contains("traceback") && data["traceback"].is_string())
                  ? data["traceback"].get<std::string>()
                  : std::string();
          reportWorkerError(PythonWorkerError{
              requestId,
              /*nodeType=*/{},
              /*nodeId=*/{},
              syncRpc->rpcType,
              msg,
              traceback,
          });
          if (syncRpc->callback) syncRpc->callback(false, Json(), msg);
        } else {
          if (syncRpc->callback) syncRpc->callback(true, data, {});
        }
        return;
      }
    }

    // 2. Chunked blob frames (accept both canonical `blob.*` and `blob_*` aliases).
    if (type == "blob.start" || type == "blob_start") {
      handleBlobStart(requestId, data);
      return;
    }
    if (type == "blob.chunk" || type == "blob_chunk") {
      handleBlobChunk(requestId, data);
      return;
    }
    if (type == "blob.end" || type == "blob_end") {
      handleBlobEnd(requestId, data);
      return;
    }

    // 3. Progress / update events.
    if (type == "progress" || type == "update") {
      handleProgressOrUpdate(requestId, type, data);
      return;
    }

    // 4. Streaming chunk frame.
    if (type == "chunk") {
      handleStreamChunk(requestId, data);
      return;
    }

    // 5. Terminal result frame.
    if (type == "result") {
      handleResultFrame(requestId, data);
      return;
    }

    // 6. Terminal error frame.
    if (type == "error") {
      const std::string errMsg =
          (data.is_object() && data.contains("error") && data["error"].is_string())
              ? data["error"].get<std::string>()
              : std::string("Python node execution failed");
      const std::string traceback =
          (data.is_object() && data.contains("traceback") && data["traceback"].is_string())
              ? data["traceback"].get<std::string>()
              : std::string();
      std::string nodeType;
      std::string nodeId;
      {
        std::lock_guard lock(mutex_);
        if (const auto it = pending_.find(requestId); it != pending_.end()) {
          nodeType = it->second->nodeType;
          nodeId = it->second->nodeId;
        }
      }
      reportWorkerError(PythonWorkerError{
          requestId,
          std::move(nodeType),
          std::move(nodeId),
          "execute",
          errMsg,
          traceback,
      });
      failSingleRequest(requestId, errMsg, /*sendCancel=*/false);
    }
  }

  void handleBlobStart(const std::string& requestId, const Json& data) {
    if (!data.is_object() || !data.contains("name") || !data["name"].is_string() ||
        !data.contains("size") || (!data["size"].is_number_integer() && !data["size"].is_number_unsigned())) {
      return;
    }
    const std::string name = data["name"].get<std::string>();
    if (name.empty() || python::isForbiddenObjectKey(name)) {
      failSingleRequest(requestId, "Python worker declared invalid blob name", /*sendCancel=*/true);
      return;
    }
    if (data["size"].is_number_integer() && data["size"].get<std::int64_t>() < 0) {
      failSingleRequest(requestId, "Python worker declared negative blob size for \"" + name + "\"", true);
      return;
    }
    const std::uint64_t size = data["size"].get<std::uint64_t>();

    std::string failure;
    {
      std::lock_guard lock(mutex_);
      const auto it = pending_.find(requestId);
      if (it == pending_.end()) return;
      auto& rpc = *it->second;
      rpc.lastActivity = Clock::now();
      if (size > activeLimits_.maxResultBlobBytes) {
        failure = "Python worker declared invalid blob size " + std::to_string(size) + " for \"" + name + "\"";
      } else if (rpc.blobTransfers.contains(name) || rpc.completedBlobs.contains(name)) {
        failure = "Python worker started duplicate blob \"" + name + "\"";
      } else {
        BlobTransfer tr;
        tr.size = size;
        tr.received = 0;
        tr.buffer.reserve(static_cast<std::size_t>(std::min<std::uint64_t>(size, std::uint64_t{64} << 20U)));
        rpc.blobTransfers.emplace(name, std::move(tr));
      }
    }
    if (!failure.empty()) {
      failSingleRequest(requestId, std::move(failure), /*sendCancel=*/true);
    }
  }

  void handleBlobChunk(const std::string& requestId, const Json& data) {
    if (!data.is_object() || !data.contains("name") || !data["name"].is_string() ||
        !data.contains("offset") || (!data["offset"].is_number_integer() && !data["offset"].is_number_unsigned())) {
      return;
    }
    const auto bytesIt = data.contains("bytes") ? data.find("bytes") : data.find("data");
    if (bytesIt == data.end() || !bytesIt->is_binary()) return;
    if (data["offset"].is_number_integer() && data["offset"].get<std::int64_t>() < 0) {
      failSingleRequest(requestId, "Python worker sent negative blob chunk offset", true);
      return;
    }

    const std::string name = data["name"].get<std::string>();
    const std::uint64_t offset = data["offset"].get<std::uint64_t>();
    const auto& chunk = bytesIt->get_binary();

    std::string failure;
    {
      std::lock_guard lock(mutex_);
      const auto it = pending_.find(requestId);
      if (it == pending_.end()) return;
      auto& rpc = *it->second;
      rpc.lastActivity = Clock::now();
      const auto trIt = rpc.blobTransfers.find(name);
      if (trIt == rpc.blobTransfers.end() || offset != trIt->second.received ||
          offset + chunk.size() > trIt->second.size) {
        failure = "Python worker sent an out-of-order or oversized chunk for blob \"" + name + "\"";
      } else {
        trIt->second.buffer.insert(trIt->second.buffer.end(), chunk.begin(), chunk.end());
        trIt->second.received += chunk.size();
      }
    }
    if (!failure.empty()) {
      failSingleRequest(requestId, std::move(failure), /*sendCancel=*/true);
    }
  }

  void handleBlobEnd(const std::string& requestId, const Json& data) {
    if (!data.is_object() || !data.contains("name") || !data["name"].is_string() ||
        !data.contains("size") || (!data["size"].is_number_integer() && !data["size"].is_number_unsigned())) {
      return;
    }
    const std::string name = data["name"].get<std::string>();
    if (data["size"].is_number_integer() && data["size"].get<std::int64_t>() < 0) {
      failSingleRequest(requestId, "Python worker truncated blob \"" + name + "\"", /*sendCancel=*/true);
      return;
    }
    if (!data.contains("sha256") || !data["sha256"].is_string()) {
      failSingleRequest(requestId,
                        "Python worker blob \"" + name + "\" is missing required sha256 digest",
                        /*sendCancel=*/true);
      return;
    }
    const std::string expectedSha = data["sha256"].get<std::string>();
    if (expectedSha.empty()) {
      failSingleRequest(requestId,
                        "Python worker blob \"" + name + "\" failed SHA-256 verification (empty digest)",
                        /*sendCancel=*/true);
      return;
    }
    const std::uint64_t declaredSize = data["size"].get<std::uint64_t>();

    std::vector<std::uint8_t> completedBytes;
    std::string failure;
    {
      std::lock_guard lock(mutex_);
      const auto it = pending_.find(requestId);
      if (it == pending_.end()) return;
      auto& rpc = *it->second;
      rpc.lastActivity = Clock::now();
      const auto trIt = rpc.blobTransfers.find(name);
      if (trIt == rpc.blobTransfers.end() || declaredSize != trIt->second.size ||
          trIt->second.received != trIt->second.size) {
        failure = "Python worker truncated blob \"" + name + "\"";
      } else {
        completedBytes = std::move(trIt->second.buffer);
        rpc.blobTransfers.erase(trIt);
      }
    }
    if (!failure.empty()) {
      failSingleRequest(requestId, std::move(failure), /*sendCancel=*/true);
      return;
    }

    // Verify SHA-256 outside mutex before accepting the blob.
    const std::string actualSha = moduleBytecodeHash(completedBytes);
    if (actualSha != expectedSha) {
      failSingleRequest(requestId, "Python worker blob \"" + name + "\" failed SHA-256 verification", true);
      return;
    }

    std::lock_guard lock(mutex_);
    if (const auto it = pending_.find(requestId); it != pending_.end()) {
      it->second->completedBlobs.emplace(name, std::move(completedBytes));
    }
  }

  void handleProgressOrUpdate(const std::string& requestId, const std::string& frameType, const Json& data) {
    std::string nodeType;
    std::string nodeId;
    std::string workflowId;
    std::string streamId;
    PendingRpc::Kind kind = PendingRpc::Kind::SimpleRpc;
    bool runExpired = false;
    {
      std::lock_guard lock(mutex_);
      const auto it = pending_.find(requestId);
      if (it == pending_.end()) return;
      auto& rpc = *it->second;
      rpc.lastActivity = Clock::now();
      kind = rpc.kind;
      nodeType = rpc.nodeType;
      nodeId = rpc.nodeId;
      workflowId = rpc.workflowId;
      streamId = rpc.streamId;
      if (kind == PendingRpc::Kind::Stream) {
        if (const auto sIt = streams_.find(streamId);
            sIt != streams_.end() && sIt->second->hasRunTag && sIt->second->runTag.expired()) {
          runExpired = true;
        }
      }
    }
    if (runExpired) {
      cancelStreamAndNotifyWorker(streamId);
      return;
    }

    auto event = normalizeWorkerEvent(frameType, data, nodeType, nodeId, workflowId);
    if (!event) return;

    if (kind == PendingRpc::Kind::Execute) {
      std::lock_guard lock(mutex_);
      if (const auto it = pending_.find(requestId); it != pending_.end()) {
        it->second->collectedEvents.push_back(std::move(*event));
      }
      return;
    }

    if (kind == PendingRpc::Kind::Stream) {
      Json envelope{{"kind", "event"}, {"event", std::move(*event)}};
      host::ContextResult res = jsonToContextResult(std::move(envelope));
      const std::size_t bytes = res.totalBytes();
      pushStreamItem(streamId, StreamQueueItem{/*isEvent=*/true, bytes, std::move(res)}, /*markEnded=*/false);
    }
  }

  void handleStreamChunk(const std::string& requestId, const Json& data) {
    std::string streamId;
    std::map<std::string, std::string> outputTypes;
    std::map<std::string, std::vector<std::uint8_t>> chunkedBlobs;
    bool runExpired = false;
    {
      std::lock_guard lock(mutex_);
      const auto it = pending_.find(requestId);
      if (it == pending_.end() || it->second->kind != PendingRpc::Kind::Stream) return;
      auto& rpc = *it->second;
      rpc.lastActivity = Clock::now();
      streamId = rpc.streamId;
      if (const auto sIt = streams_.find(streamId);
          sIt != streams_.end() && sIt->second->hasRunTag && sIt->second->runTag.expired()) {
        runExpired = true;
      } else {
        outputTypes = rpc.outputTypes;
        chunkedBlobs.swap(rpc.completedBlobs);
      }
    }
    if (runExpired) {
      cancelStreamAndNotifyWorker(streamId);
      return;
    }

    auto blobs = extractWireBlobs(data);
    for (auto& [k, v] : chunkedBlobs) {
      blobs[k] = std::move(v);
    }
    const Json rawOutputs = (data.is_object() && data.contains("outputs")) ? data["outputs"] : Json::object();

    // Materialize outputs (disk writes) outside mutex.
    python::MaterializedOutputs materialized;
    try {
      materialized = executor_.materializeOutputs(rawOutputs, blobs, outputTypes);
    } catch (const std::exception& e) {
      failSingleRequest(requestId, std::string("Failed to materialize Python stream chunk: ") + e.what(), true);
      return;
    }

    Json envelope{{"kind", "chunk"}, {"outputs", std::move(materialized.outputs)}};
    host::ContextResult item = host::ContextResult::value(envelope.dump(), std::move(materialized.blobs));
    const std::size_t bytes = item.totalBytes();

    {
      std::lock_guard lock(mutex_);
      if (const auto sIt = streams_.find(streamId); sIt != streams_.end()) {
        sIt->second->emittedChunks += 1;
      }
    }
    pushStreamItem(streamId, StreamQueueItem{/*isEvent=*/false, bytes, std::move(item)}, /*markEnded=*/false);
  }

  void handleResultFrame(const std::string& requestId, const Json& data) {
    std::shared_ptr<PendingRpc> rpc;
    {
      std::lock_guard lock(mutex_);
      const auto it = pending_.find(requestId);
      if (it == pending_.end()) return;
      rpc = std::move(it->second);
      pending_.erase(it);
    }

    if (!rpc->blobTransfers.empty()) {
      const std::string err = "Python worker ended the result before all blob transfers completed";
      if (rpc->kind == PendingRpc::Kind::Execute && rpc->pending) {
        rpc->pending->cancelLink.reset();
        if (rpc->pending->completion) rpc->pending->completion(host::ContextResult::error(err));
      } else if (rpc->kind == PendingRpc::Kind::Stream) {
        host::ContextResult errRes = host::ContextResult::error(err);
        const std::size_t errBytes = errRes.totalBytes();
        pushStreamItem(rpc->streamId, StreamQueueItem{false, errBytes, std::move(errRes)}, /*markEnded=*/true);
      }
      return;
    }

    auto blobs = extractWireBlobs(data);
    for (auto& [k, v] : rpc->completedBlobs) {
      blobs[k] = std::move(v);
    }
    const Json rawOutputs = (data.is_object() && data.contains("outputs")) ? data["outputs"] : Json::object();

    // Materialize outputs outside mutex.
    python::MaterializedOutputs materialized;
    try {
      materialized = executor_.materializeOutputs(rawOutputs, blobs, rpc->outputTypes);
    } catch (const std::exception& e) {
      const std::string err = std::string("Failed to materialize Python outputs: ") + e.what();
      if (rpc->kind == PendingRpc::Kind::Execute && rpc->pending) {
        rpc->pending->cancelLink.reset();
        if (rpc->pending->completion) rpc->pending->completion(host::ContextResult::error(err));
      } else if (rpc->kind == PendingRpc::Kind::Stream) {
        host::ContextResult errRes = host::ContextResult::error(err);
        const std::size_t errBytes = errRes.totalBytes();
        pushStreamItem(rpc->streamId, StreamQueueItem{false, errBytes, std::move(errRes)}, /*markEnded=*/true);
      }
      return;
    }

    if (rpc->kind == PendingRpc::Kind::Execute) {
      Json events = std::move(rpc->collectedEvents);
      // Extract any binary_update blobs into the same ContextResult::blobs vector.
      python::extractContextBlobs(events, materialized.blobs);
      Json resp{
          {"outputs", std::move(materialized.outputs)},
          {"events", std::move(events)},
      };
      host::ContextResult res = host::ContextResult::value(resp.dump(), std::move(materialized.blobs));
      if (rpc->pending) {
        rpc->pending->cancelLink.reset();
        if (rpc->pending->completion) {
          rpc->pending->completion(std::move(res));
        }
      }
      return;
    }

    if (rpc->kind == PendingRpc::Kind::Stream) {
      bool shouldEmitResult = !rpc->isStreamMode;
      if (rpc->isStreamMode) {
        std::lock_guard lock(mutex_);
        if (const auto sIt = streams_.find(rpc->streamId); sIt != streams_.end()) {
          shouldEmitResult = (sIt->second->emittedChunks == 0);
        }
      }
      if (shouldEmitResult) {
        Json envelope{{"kind", "result"}, {"outputs", std::move(materialized.outputs)}};
        host::ContextResult item = host::ContextResult::value(envelope.dump(), std::move(materialized.blobs));
        const std::size_t bytes = item.totalBytes();
        pushStreamItem(rpc->streamId, StreamQueueItem{/*isEvent=*/false, bytes, std::move(item)}, /*markEnded=*/true);
      } else {
        endStream(rpc->streamId);
      }
    }
  }

  static bool evictOldestEventLocked(StreamState& stream) noexcept {
    for (auto qIt = stream.items.begin(); qIt != stream.items.end(); ++qIt) {
      if (qIt->isEvent) {
        stream.queuedBytes = (stream.queuedBytes >= qIt->bytes) ? (stream.queuedBytes - qIt->bytes) : 0;
        stream.items.erase(qIt);
        return true;
      }
    }
    return false;
  }

  void pushStreamItem(const std::string& streamId, StreamQueueItem item, bool markEnded) {
    std::shared_ptr<PendingCompletion> waiter;
    std::optional<host::ContextResult> deliver;
    std::string cancelRequestId;
    std::shared_ptr<python::PythonTransport> transport;
    {
      std::lock_guard lock(mutex_);
      const auto it = streams_.find(streamId);
      if (it == streams_.end()) return;
      auto& stream = *it->second;
      if (stream.overflowed) return;
      if (item.bytes == 0) item.bytes = item.result.totalBytes();
      if (markEnded) stream.ended = true;

      if (stream.waiter) {
        waiter = std::move(stream.waiter);
        deliver.emplace(std::move(item.result));
        if (stream.ended && stream.items.empty()) {
          streams_.erase(it);
        }
      } else {
        const std::size_t maxItems = std::max<std::size_t>(1, activeOptions_.maxStreamQueueItems);
        const std::size_t maxBytes = std::max<std::size_t>(1, activeOptions_.maxStreamQueueBytes);

        // Evict disposable events first to make room within both item and byte caps.
        while (stream.items.size() >= maxItems || stream.queuedBytes + item.bytes > maxBytes) {
          if (!evictOldestEventLocked(stream)) break;
        }

        const bool fits = (stream.items.size() < maxItems) && (stream.queuedBytes + item.bytes <= maxBytes);
        if (fits) {
          stream.queuedBytes += item.bytes;
          stream.items.push_back(std::move(item));
        } else if (item.isEvent) {
          // Queue is full of non-disposable items or event exceeds byte cap:
          // drop this disposable progress/update event without overflowing.
        } else if (markEnded && !item.result.ok) {
          // Terminal error must still surface while strictly respecting maxItems.
          stream.items.clear();
          stream.queuedBytes = item.bytes;
          stream.items.push_back(std::move(item));
        } else {
          // Non-disposable chunk or result exceeded capacity: fail stream with
          // an explicit overflow error and cancel the worker request.
          stream.items.clear();
          stream.queuedBytes = 0;
          stream.ended = true;
          stream.overflowed = true;
          cancelRequestId = detachPendingForCancelLocked(stream.requestId);
          transport = transport_;
          host::ContextResult overflowErr = host::ContextResult::error(
              "Python stream \"" + stream.nodeType + "\" exceeded queue capacity (" +
              std::to_string(maxItems) + " items, " + std::to_string(maxBytes) + " bytes).");
          const std::size_t errBytes = overflowErr.totalBytes();
          stream.queuedBytes = errBytes;
          stream.items.push_back(StreamQueueItem{/*isEvent=*/false, errBytes, std::move(overflowErr)});
        }
      }
    }
    if (waiter && deliver) {
      waiter->cancelLink.reset();
      if (waiter->completion) waiter->completion(std::move(*deliver));
    }
    if (!cancelRequestId.empty() && transport) {
      enqueueCancel(std::move(transport), std::move(cancelRequestId));
    }
  }

  void endStream(const std::string& streamId) {
    std::shared_ptr<PendingCompletion> waiter;
    {
      std::lock_guard lock(mutex_);
      const auto it = streams_.find(streamId);
      if (it == streams_.end()) return;
      auto& stream = *it->second;
      stream.ended = true;
      if (stream.waiter) {
        waiter = std::move(stream.waiter);
        if (stream.items.empty()) {
          streams_.erase(it);
        }
      }
    }
    if (waiter) {
      waiter->cancelLink.reset();
      if (waiter->completion) {
        waiter->completion(host::ContextResult::value("{\"kind\":\"done\"}"));
      }
    }
  }

  void failSingleRequest(const std::string& requestId, std::string error, bool sendCancel) {
    std::shared_ptr<PendingRpc> rpc;
    std::shared_ptr<python::PythonTransport> transport;
    std::string cancelRequestId;
    {
      std::lock_guard lock(mutex_);
      if (const auto it = pending_.find(requestId); it != pending_.end()) {
        rpc = std::move(it->second);
        pending_.erase(it);
        if (sendCancel) {
          if (rpc->sendState == PendingRpc::SendState::Sending) {
            rpc->cancelDeferred.store(true, std::memory_order_release);
          } else {
            cancelRequestId = requestId;
          }
        }
      }
      transport = transport_;
    }

    // Complete the request BEFORE dispatching any best-effort cancel so a
    // blocked stdin write cannot delay timeout or error completion.
    if (rpc) {
      if (rpc->kind == PendingRpc::Kind::Execute && rpc->pending) {
        rpc->pending->cancelLink.reset();
        if (rpc->pending->completion) {
          rpc->pending->completion(host::ContextResult::error(std::move(error)));
        }
      } else if (rpc->kind == PendingRpc::Kind::Stream) {
        host::ContextResult errRes = host::ContextResult::error(std::move(error));
        const std::size_t errBytes = errRes.totalBytes();
        pushStreamItem(rpc->streamId, StreamQueueItem{false, errBytes, std::move(errRes)}, /*markEnded=*/true);
      }
    }
    if (!cancelRequestId.empty() && transport) {
      enqueueCancel(std::move(transport), std::move(cancelRequestId));
    }
  }

  // Invoked from std::stop_callback: NEVER calls cancelLink.reset() on itself.
  void cancelPendingRequestFromStop(const std::string& requestId) noexcept {
    try {
      std::shared_ptr<PendingRpc> rpc;
      std::shared_ptr<python::PythonTransport> transport;
      std::string cancelRequestId;
      {
        std::lock_guard lock(mutex_);
        if (const auto it = pending_.find(requestId); it != pending_.end()) {
          rpc = std::move(it->second);
          pending_.erase(it);
          if (rpc->sendState == PendingRpc::SendState::Sending) {
            rpc->cancelDeferred.store(true, std::memory_order_release);
          } else {
            cancelRequestId = requestId;
          }
        }
        transport = transport_;
      }
      if (rpc && rpc->pending && rpc->pending->completion) {
        rpc->pending->completion(
            host::ContextResult::error("Python node \"" + rpc->nodeType + "\" was cancelled."));
      }
      if (!cancelRequestId.empty() && transport) {
        enqueueCancel(std::move(transport), std::move(cancelRequestId));
      }
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | python-bridge | cancel callback failed: %s\n", e.what());
    } catch (...) {
      std::fprintf(stderr, "WARN  | python-bridge | cancel callback failed with unknown error\n");
    }
  }

  // Invoked from std::stop_callback on stream_next: NEVER calls cancelLink.reset().
  void cancelStreamWaiterFromStop(const std::string& streamId) noexcept {
    try {
      std::shared_ptr<PendingCompletion> waiter;
      std::string cancelRequestId;
      std::shared_ptr<python::PythonTransport> transport;
      {
        std::lock_guard lock(mutex_);
        if (const auto it = streams_.find(streamId); it != streams_.end()) {
          auto& stream = *it->second;
          waiter = std::move(stream.waiter);
          if (!stream.ended) {
            cancelRequestId = detachPendingForCancelLocked(stream.requestId);
          }
          streams_.erase(it);
        }
        transport = transport_;
      }
      if (waiter && waiter->completion) {
        waiter->completion(host::ContextResult::error("Run cancelled"));
      }
      if (!cancelRequestId.empty() && transport) {
        enqueueCancel(std::move(transport), std::move(cancelRequestId));
      }
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | python-bridge | stream cancel failed: %s\n", e.what());
    } catch (...) {
      std::fprintf(stderr, "WARN  | python-bridge | stream cancel failed with unknown error\n");
    }
  }

  void cancelStreamAndNotifyWorker(const std::string& streamId) {
    std::string cancelRequestId;
    std::shared_ptr<python::PythonTransport> transport;
    {
      std::lock_guard lock(mutex_);
      if (const auto it = streams_.find(streamId); it != streams_.end()) {
        if (!it->second->ended) {
          cancelRequestId = detachPendingForCancelLocked(it->second->requestId);
        }
        streams_.erase(it);
      }
      transport = transport_;
    }
    if (!cancelRequestId.empty() && transport) {
      enqueueCancel(std::move(transport), std::move(cancelRequestId));
    }
  }

  void retireStreamsForRun(const host::RunIdentity& runIdentity, const std::string& jobId) {
    std::vector<std::shared_ptr<PendingCompletion>> abandonedWaiters;
    std::vector<std::string> cancelIds;
    std::shared_ptr<python::PythonTransport> transport;
    {
      std::lock_guard lock(mutex_);
      transport = transport_;
      for (auto it = streams_.begin(); it != streams_.end();) {
        auto& stream = *it->second;
        bool match = false;
        if (stream.hasRunTag) {
          const auto locked = stream.runTag.lock();
          if (!locked || (runIdentity && runIdentity->account != nullptr && locked == runIdentity)) {
            match = true;
          }
        }
        if (!match && !jobId.empty() && stream.jobId == jobId) {
          match = true;
        }
        if (match) {
          if (stream.waiter) abandonedWaiters.push_back(std::move(stream.waiter));
          if (!stream.ended) {
            if (auto cid = detachPendingForCancelLocked(stream.requestId); !cid.empty()) {
              cancelIds.push_back(std::move(cid));
            }
          }
          it = streams_.erase(it);
        } else {
          ++it;
        }
      }
    }
    for (auto& waiter : abandonedWaiters) {
      if (!waiter) continue;
      waiter->cancelLink.reset();
      if (waiter->completion) waiter->completion(host::ContextResult::value("{\"kind\":\"done\"}"));
    }
    if (transport) {
      for (auto& cid : cancelIds) {
        enqueueCancel(transport, std::move(cid));
      }
    }
  }

  void onTransportDisconnect(std::string reason, const python::PythonTransport* sourceTransport) {
    std::shared_ptr<python::PythonTransport> deadTransport;
    std::vector<PendingSyncRpc> syncToFail;
    std::vector<std::shared_ptr<PendingCompletion>> toFail;
    {
      std::lock_guard lock(mutex_);
      if (sourceTransport != nullptr && transport_.get() != sourceTransport) {
        return;
      }
      deadTransport = std::move(transport_);
      connected_ = false;
      connectedTargetKey_.clear();
      for (auto& [_, rpc] : syncPending_) syncToFail.push_back(std::move(rpc));
      syncPending_.clear();
      for (auto& [_, rpc] : pending_) {
        if (rpc->kind == PendingRpc::Kind::Execute && rpc->pending) {
          toFail.push_back(std::move(rpc->pending));
        }
      }
      pending_.clear();
      const std::size_t maxItems = std::max<std::size_t>(1, activeOptions_.maxStreamQueueItems);
      for (auto it = streams_.begin(); it != streams_.end();) {
        auto& stream = *it->second;
        stream.ended = true;
        if (stream.waiter) {
          toFail.push_back(std::move(stream.waiter));
          it = streams_.erase(it);
        } else if (stream.overflowed) {
          ++it;
        } else {
          host::ContextResult errRes = host::ContextResult::error(reason);
          const std::size_t errBytes = errRes.totalBytes();
          while (stream.items.size() >= maxItems) {
            if (!evictOldestEventLocked(stream)) {
              stream.items.clear();
              stream.queuedBytes = 0;
              break;
            }
          }
          stream.queuedBytes += errBytes;
          stream.items.push_back(StreamQueueItem{false, errBytes, std::move(errRes)});
          ++it;
        }
      }
    }
    // Reap unexpected worker exits asynchronously on maintenanceThread_ so we
    // never leave zombie processes or leaked pipes AND never join the stdout
    // reader thread from itself.
    if (deadTransport) {
      enqueueCloseTransport(std::move(deadTransport));
    }
    for (auto& rpc : syncToFail) {
      if (rpc.callback) rpc.callback(false, Json(), reason);
    }
    for (auto& p : toFail) {
      if (!p) continue;
      p->cancelLink.reset();
      if (p->completion) p->completion(host::ContextResult::error(reason));
    }
  }

  void closeTransportAndFailAll(const std::string& reason) {
    std::shared_ptr<python::PythonTransport> closing;
    {
      std::lock_guard lock(mutex_);
      closing = std::move(transport_);
      connected_ = false;
      connectedTargetKey_.clear();
    }
    if (closing) {
      closing->close();
    }
    onTransportDisconnect(reason, nullptr);
  }

  void runMaintenance(std::stop_token st) {
    for (;;) {
      MaintenanceTask task;
      {
        std::unique_lock lock(maintenanceMutex_);
        maintenanceCv_.wait(lock, st, [this] { return !maintenanceQueue_.empty(); });
        if (maintenanceQueue_.empty()) {
          if (st.stop_requested()) break;
          continue;
        }
        task = std::move(maintenanceQueue_.front());
        maintenanceQueue_.pop_front();
      }
      if (auto* closeTask = std::get_if<CloseTransportTask>(&task)) {
        if (closeTask->transport) {
          closeTask->transport->close();
        }
      } else if (auto* cancelTask = std::get_if<SendCancelTask>(&task)) {
        if (!st.stop_requested() && cancelTask->transport) {
          sendCancelBestEffort(cancelTask->transport, cancelTask->requestId);
        }
      }
    }
  }

  void runWatchdog(std::stop_token st) {
    std::unique_lock lock(mutex_);
    while (!st.stop_requested()) {
      const auto now = Clock::now();
      std::optional<Clock::time_point> earliest;
      std::vector<std::pair<std::string, std::string>> timedOut;
      std::vector<std::string> expiredStreams;
      bool hasRunScopedStream = false;
      std::shared_ptr<python::PythonTransport> transport = transport_;

      for (const auto& [reqId, rpc] : pending_) {
        if (rpc->timeout.count() <= 0) continue;
        const auto deadline = rpc->lastActivity + rpc->timeout;
        if (now >= deadline) {
          timedOut.emplace_back(reqId, rpc->nodeType);
        } else if (!earliest || deadline < *earliest) {
          earliest = deadline;
        }
      }

      for (const auto& [streamId, stream] : streams_) {
        if (!stream->hasRunTag) continue;
        if (stream->runTag.expired()) {
          expiredStreams.push_back(streamId);
        } else {
          hasRunScopedStream = true;
        }
      }

      if (!timedOut.empty() || !expiredStreams.empty()) {
        lock.unlock();
        if (!timedOut.empty()) {
          const std::string stderrHint = transport ? transport->recentStderrSummary(4) : std::string();
          for (const auto& [reqId, nodeType] : timedOut) {
            std::string msg = "Python node \"" + nodeType + "\" timed out waiting for the worker.";
            if (!stderrHint.empty()) msg += " Recent stderr: " + stderrHint;
            failSingleRequest(reqId, std::move(msg), /*sendCancel=*/true);
          }
        }
        for (const auto& streamId : expiredStreams) {
          cancelStreamAndNotifyWorker(streamId);
        }
        lock.lock();
        continue;
      }

      if (hasRunScopedStream) {
        const auto pollAt = now + kOrphanedRunPollInterval;
        if (!earliest || pollAt < *earliest) earliest = pollAt;
      }

      const std::uint64_t observedEpoch = watchdogEpoch_;
      if (earliest) {
        watchdogCv_.wait_until(lock, st, *earliest, [this, observedEpoch] {
          return watchdogEpoch_ != observedEpoch;
        });
      } else {
        watchdogCv_.wait(lock, st, [this, observedEpoch] {
          if (watchdogEpoch_ != observedEpoch) return true;
          for (const auto& [_, rpc] : pending_) {
            if (rpc->timeout.count() > 0) return true;
          }
          for (const auto& [_, stream] : streams_) {
            if (stream->hasRunTag) return true;
          }
          return false;
        });
      }
    }
  }

  const PythonBridgeOptions baseOptions_;
  const python::PythonNodeExecutor executor_;
  std::atomic<std::uint64_t> nextStreamSeq_{0};
  std::stop_source shutdownStop_;

  std::mutex shutdownMutex_;  // serializes shutdown()
  std::mutex connectMutex_;   // serializes handleConnect()
  std::mutex mutex_;
  std::condition_variable_any watchdogCv_;
  bool shuttingDown_ = false;                                         // guarded by mutex_
  std::uint64_t watchdogEpoch_ = 0;                                   // guarded by mutex_
  PythonBridgeOptions activeOptions_;                                 // guarded by mutex_
  ResolvedLimits activeLimits_;                                       // guarded by mutex_
  std::shared_ptr<python::PythonTransport> transport_;                // guarded by mutex_
  bool connected_ = false;                                            // guarded by mutex_
  std::string connectedTargetKey_;                                    // guarded by mutex_
  int discoverProtocolVersion_ = 0;                                   // guarded by mutex_
  int statusProtocolVersion_ = 0;                                     // guarded by mutex_
  Json discoveredNodes_ = Json::array();                              // guarded by mutex_
  std::map<std::string, PendingSyncRpc> syncPending_;                 // guarded by mutex_
  std::map<std::string, std::shared_ptr<PendingRpc>> pending_;        // guarded by mutex_
  std::map<std::string, std::shared_ptr<StreamState>> streams_;       // guarded by mutex_

  std::mutex maintenanceMutex_;
  std::condition_variable_any maintenanceCv_;
  std::deque<MaintenanceTask> maintenanceQueue_;                      // guarded by maintenanceMutex_

  std::jthread watchdogThread_;
  std::jthread maintenanceThread_;
};

void StopCallbackHandler::operator()() const noexcept {
  if (auto self = weak.lock()) {
    if (kind == Kind::StreamWaiter) {
      self->cancelStreamWaiterFromStop(key);
    } else {
      self->cancelPendingRequestFromStop(key);
    }
  }
}

}  // namespace

bool installPythonBridge(HostOptions& options,
                         PythonBridgeOptions bridgeOptions,
                         std::function<void()>* onShutdown) {
  static constexpr std::array<const char*, 9> kOps = {
      "python:connect",
      "python:job_start",
      "python:job_end",
      "python:execute",
      "python:stream_open",
      "python:stream_next",
      "python:stream_close",
      "python:evict",
      "python:close",
  };
  for (const char* name : kOps) {
    if (options.context.operations.contains(name) ||
        options.context.asyncOperations.contains(name) ||
        options.context.binaryAsyncOperations.contains(name)) {
      throw std::invalid_argument(std::string("Context operation '") + name + "' is already granted");
    }
  }

  options.context.maxPayloadBytes =
      std::max<std::size_t>(options.context.maxPayloadBytes, kMinPythonBridgePayloadBytes);

  python::ExecutorHostConfig hostConfig;
  hostConfig.workspaceDir = options.workspaceDir;
  hostConfig.readRoots = options.readRoots;
  hostConfig.assetDir = options.assetDir;
  hostConfig.packageAssetsDir = options.packageAssetsDir;
  hostConfig.packageMediaCacheDir = options.packageMediaCacheDir;
  hostConfig.userId = options.context.userId;
  hostConfig.secrets = options.secrets;
  hostConfig.assetLocalPath = options.assetLocalPath;

  // Shared by the nine registered binary async operations and optional shutdown hook.
  auto state = std::make_shared<PythonBridgeState>(std::move(bridgeOptions), std::move(hostConfig));
  state->startWatchdog();

  options.context.binaryAsyncOperations["python:connect"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleConnect(std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:job_start"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleJobBoundary("job.start", std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:job_end"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleJobBoundary("job.end", std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:execute"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleExecute(std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:stream_open"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleStreamOpen(std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:stream_next"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleStreamNext(std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:stream_close"] =
      [state](host::ContextPayload req, std::stop_token, host::ContextCompletion done) {
        state->handleStreamClose(std::move(req), std::move(done));
      };
  options.context.binaryAsyncOperations["python:evict"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->handleEvict(std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["python:close"] =
      [state](host::ContextPayload, std::stop_token, host::ContextCompletion done) {
        state->handleClose(std::move(done));
      };

  if (onShutdown != nullptr) {
    std::weak_ptr<PythonBridgeState> weak = state;
    *onShutdown = [weak]() {
      if (auto s = weak.lock()) s->shutdown();
    };
  }
  return true;
}

}  // namespace gr
