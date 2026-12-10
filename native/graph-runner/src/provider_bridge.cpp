#include "nodetool/provider_bridge.h"

#ifdef GR_HAVE_CURL
#include <nodetool/core/result.h>
#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>
#endif

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace gr {
namespace {

#ifdef GR_HAVE_CURL
using Json = nlohmann::json;

constexpr std::uint64_t kMaxProviderPayloadBytes = std::uint64_t{64} << 20U;
constexpr auto kConnectTimeout = std::chrono::seconds(10);
constexpr auto kShutdownTimeout = std::chrono::seconds(2);

std::string toWsUrl(std::string_view baseUrl) {
  while (!baseUrl.empty() && baseUrl.back() == '/') {
    baseUrl.remove_suffix(1);
  }
  std::string out;
  if (baseUrl.starts_with("https://")) {
    out = "wss://" + std::string(baseUrl.substr(8));
  } else if (baseUrl.starts_with("http://")) {
    out = "ws://" + std::string(baseUrl.substr(7));
  } else {
    out = std::string(baseUrl);
  }
  out += "/ws";
  return out;
}

nodetool::Bytes packMsgPack(const Json& frame) {
  const std::vector<std::uint8_t> packed = Json::to_msgpack(frame);
  std::vector<std::byte> bytes(packed.size());
  for (std::size_t i = 0; i < packed.size(); ++i) {
    bytes[i] = static_cast<std::byte>(packed[i]);
  }
  return nodetool::Bytes(std::move(bytes));
}

// Replaces `{"__blob__": idx}` markers (with optional `__buffer__`/`__typed__`
// tags) with native MsgPack binary values (`Json::binary_t`). Plain wire-ref
// maps such as `{"__file__": "..."}` and `{"__asset__": "..."}` are left
// untouched. Iterative walk.
void attachBlobsForMsgPack(Json& root, const std::vector<host::ContextBlob>& blobs) {
  if (blobs.empty()) return;
  std::vector<Json*> stack{&root};
  while (!stack.empty()) {
    Json* cur = stack.back();
    stack.pop_back();
    if (cur->is_object()) {
      const auto blobIt = cur->find("__blob__");
      if (blobIt != cur->end() && blobIt->is_number_integer() && cur->size() <= 2) {
        const auto idx = blobIt->get<std::int64_t>();
        if (idx >= 0 && static_cast<std::size_t>(idx) < blobs.size()) {
          *cur = Json::binary(blobs[static_cast<std::size_t>(idx)]);
          continue;
        }
      }
      for (auto it = cur->begin(); it != cur->end(); ++it) {
        if (it->is_structured()) stack.push_back(&*it);
      }
    } else if (cur->is_array()) {
      for (Json& item : *cur) {
        if (item.is_structured()) stack.push_back(&item);
      }
    }
  }
}

// Extracts MsgPack binary values (`Json::binary_t`) into `blobs` and replaces
// each with `{"__blob__": idx}` so QuickJS restores raw Uint8Arrays without base64.
// Plain wire-ref maps such as `{"__file__": "..."}` and `{"__asset__": "..."}`
// are preserved untouched.
void extractBlobsFromMsgPack(Json& root, std::vector<host::ContextBlob>& blobs) {
  std::vector<Json*> stack{&root};
  while (!stack.empty()) {
    Json* cur = stack.back();
    stack.pop_back();
    if (cur->is_binary()) {
      const std::size_t idx = blobs.size();
      blobs.push_back(std::move(cur->get_binary()));
      *cur = Json{{"__blob__", idx}};
    } else if (cur->is_object()) {
      for (auto it = cur->begin(); it != cur->end(); ++it) {
        if (it->is_structured() || it->is_binary()) stack.push_back(&*it);
      }
    } else if (cur->is_array()) {
      for (Json& item : *cur) {
        if (item.is_structured() || item.is_binary()) stack.push_back(&item);
      }
    }
  }
}

host::ContextResult jsonToContextResult(Json value) {
  std::vector<host::ContextBlob> blobs;
  extractBlobsFromMsgPack(value, blobs);
  return host::ContextResult::value(value.dump(), std::move(blobs));
}

// Normalizes optional `scratchDir` on `provider_open` / `provider_call`
// requests so it is forwarded cleanly as a top-level non-empty string field.
void normalizeScratchDir(Json& parsed) {
  std::string scratchDir;
  if (const auto topIt = parsed.find("scratchDir"); topIt != parsed.end()) {
    if (topIt->is_string()) {
      scratchDir = topIt->get<std::string>();
    }
    parsed.erase(topIt);
  }
  if (const auto argsIt = parsed.find("args"); argsIt != parsed.end() && argsIt->is_object()) {
    if (const auto argScratchIt = argsIt->find("scratchDir"); argScratchIt != argsIt->end()) {
      if (scratchDir.empty() && argScratchIt->is_string()) {
        scratchDir = argScratchIt->get<std::string>();
      }
      argsIt->erase(argScratchIt);
    }
  }
  if (!scratchDir.empty()) {
    parsed["scratchDir"] = std::move(scratchDir);
  }
}

class BridgeState;

struct CancelCallback {
  std::weak_ptr<BridgeState> weak;
  std::string key;
  bool isStream = false;
  void operator()() const noexcept;
};

// Per-request state tying a ContextCompletion to an optional stop callback.
// Thread-safe: `done` is settled at most once under `BridgeState::mutex` or via
// move-out before invoking the completion outside locks.
struct PendingCall {
  host::ContextCompletion completion;
  std::optional<std::stop_callback<CancelCallback>> cancelLink;
};

struct StreamQueue {
  std::deque<host::ContextResult> items;
  bool ended = false;
  std::shared_ptr<PendingCall> waiter;
};

// Persistent, lazily-connected binary MsgPack WebSocket client to `/ws` on the
// local provider sidecar.
//
// Thread-safe: `mutex` guards connection state, `outbound`, `pending`, and
// `streams`. Never holds `mutex` while settling completions or calling
// `WebSocket::sendBinary`/`shutdown`.
// Ownership: shared by the four registered `binaryAsyncOperations` callbacks;
// WebSocket handlers and stop callbacks hold only `std::weak_ptr<BridgeState>`.
class BridgeState final : public std::enable_shared_from_this<BridgeState> {
public:
  explicit BridgeState(SidecarEndpointResolver resolve) : resolver_(std::move(resolve)) {}

  ~BridgeState() {
    nodetool::net::WebSocket closing;
    {
      std::lock_guard lock(mutex_);
      closing = std::move(ws_);
      connected_ = false;
      connecting_ = false;
      outbound_.clear();
    }
    if (closing) {
      (void)closing.shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
    }
  }

  BridgeState(const BridgeState&) = delete;
  BridgeState& operator=(const BridgeState&) = delete;
  BridgeState(BridgeState&&) = delete;
  BridgeState& operator=(BridgeState&&) = delete;

  void sendOpenOrCall(std::string command, host::ContextPayload payload, std::stop_token stop,
                      host::ContextCompletion done) {
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Run cancelled"));
      return;
    }
    Json parsed = Json::parse(payload.text, nullptr, false);
    if (!parsed.is_object()) {
      done(host::ContextResult::error("Provider bridge request must be a JSON object"));
      return;
    }
    attachBlobsForMsgPack(parsed, payload.blobs);
    normalizeScratchDir(parsed);
    const std::string reqId = std::to_string(++nextId_);
    parsed["command"] = std::move(command);
    parsed["id"] = reqId;
    nodetool::Bytes frame = packMsgPack(parsed);

    auto pending = std::make_shared<PendingCall>();
    pending->completion = std::move(done);
    pending->cancelLink.emplace(stop, CancelCallback{weak_from_this(), reqId, false});
    std::shared_ptr<PendingCall> cancelled;
    {
      std::lock_guard lock(mutex_);
      if (stop.stop_requested()) {
        cancelled = std::move(pending);
      } else {
        pending_.emplace(reqId, std::move(pending));
      }
    }
    if (cancelled) {
      cancelled->cancelLink.reset();
      if (cancelled->completion) cancelled->completion(host::ContextResult::error("Run cancelled"));
      return;
    }
    enqueueOrConnect(std::move(frame), stop);
  }

  void pullNext(host::ContextPayload payload, std::stop_token stop, host::ContextCompletion done) {
    if (stop.stop_requested()) {
      done(host::ContextResult::error("Run cancelled"));
      return;
    }
    const Json parsed = Json::parse(payload.text, nullptr, false);
    const std::string cursor =
        parsed.is_object() && parsed.contains("cursor") && parsed["cursor"].is_string()
            ? parsed["cursor"].get<std::string>()
            : std::string();
    if (cursor.empty()) {
      done(host::ContextResult::error("cursor is required"));
      return;
    }

    std::optional<host::ContextResult> ready;
    {
      std::lock_guard lock(mutex_);
      auto& stream = streams_[cursor];
      if (!stream.items.empty()) {
        ready.emplace(std::move(stream.items.front()));
        stream.items.pop_front();
        if (stream.ended && stream.items.empty()) {
          streams_.erase(cursor);
        }
      } else if (stream.ended) {
        ready.emplace(host::ContextResult::value("{\"done\":true}"));
        streams_.erase(cursor);
      } else {
        auto waiter = std::make_shared<PendingCall>();
        waiter->completion = std::move(done);
        waiter->cancelLink.emplace(stop, CancelCallback{weak_from_this(), cursor, true});
        stream.waiter = std::move(waiter);
        return;
      }
    }
    done(std::move(*ready));
  }

  void closeStream(host::ContextPayload payload, host::ContextCompletion done) {
    const Json parsed = Json::parse(payload.text, nullptr, false);
    const std::string cursor =
        parsed.is_object() && parsed.contains("cursor") && parsed["cursor"].is_string()
            ? parsed["cursor"].get<std::string>()
            : std::string();
    std::shared_ptr<PendingCall> abandonedWaiter;
    bool connected = false;
    {
      std::lock_guard lock(mutex_);
      if (const auto it = streams_.find(cursor); it != streams_.end()) {
        abandonedWaiter = std::move(it->second.waiter);
        streams_.erase(it);
      }
      connected = connected_ && static_cast<bool>(ws_);
    }
    if (abandonedWaiter) {
      abandonedWaiter->cancelLink.reset();
      if (abandonedWaiter->completion) abandonedWaiter->completion(host::ContextResult::value("{\"done\":true}"));
    }
    if (!cursor.empty() && connected) {
      const Json closeFrame{{"command", "provider_close"}, {"cursor", cursor}};
      (void)sendIfConnected(packMsgPack(closeFrame));
    }
    done(host::ContextResult::value("null"));
  }

private:
  void enqueueOrConnect(nodetool::Bytes frame, std::stop_token stop) {
    std::optional<nodetool::Bytes> immediate;
    bool startResolve = false;
    {
      std::lock_guard lock(mutex_);
      if (connected_ && ws_) {
        immediate.emplace(std::move(frame));
      } else {
        outbound_.push_back(std::move(frame));
        if (!connecting_) {
          connecting_ = true;
          startResolve = true;
        }
      }
    }
    if (immediate) {
      if (!sendIfConnected(std::move(*immediate))) {
        failAll("Provider sidecar WebSocket closed before sending frame");
      }
      return;
    }
    if (!startResolve) return;

    const std::weak_ptr<BridgeState> weak = weak_from_this();
    resolver_(stop, [weak](bool ok, SidecarEndpoint endpoint, std::string error) {
      auto self = weak.lock();
      if (!self) return;
      if (!ok || endpoint.baseUrl.empty()) {
        self->failAll(error.empty() ? std::string("Provider sidecar is unavailable") : std::move(error));
        return;
      }
      self->openSocket(std::move(endpoint));
    });
  }

  bool sendIfConnected(nodetool::Bytes frame) {
    std::lock_guard lock(mutex_);
    if (!connected_ || !ws_) return false;
    const auto res = ws_.sendBinary(frame);
    return static_cast<bool>(res);
  }

  void openSocket(SidecarEndpoint endpoint) {
    nodetool::net::WsRequest req;
    req.url = toWsUrl(endpoint.baseUrl);
    if (!endpoint.token.empty()) {
      req.headers.push_back({"Authorization", "Bearer " + endpoint.token});
    }
    req.useSystemProxy = false;
    req.connectTimeout = kConnectTimeout;
    req.maxMessageBytes = static_cast<std::size_t>(kMaxProviderPayloadBytes);
    req.maxSendQueueBytes = static_cast<std::size_t>(kMaxProviderPayloadBytes);
    req.egress = nodetool::net::EgressPolicy::loopbackOnly({"/ws"});

    const std::weak_ptr<BridgeState> weak = weak_from_this();
    nodetool::net::WsHandlers handlers;
    handlers.onOpen = [weak](const nodetool::net::ResponseHead&) {
      if (auto self = weak.lock()) self->onSocketOpen();
    };
    handlers.onMessage = [weak](nodetool::net::WsMessage message) {
      if (auto self = weak.lock()) self->onSocketMessage(std::move(message));
    };
    handlers.onClose = [weak](std::uint16_t, std::string reason) {
      if (auto self = weak.lock()) {
        self->failAll(reason.empty() ? std::string("Provider sidecar WebSocket closed") : std::move(reason));
      }
    };
    handlers.onError = [weak](nodetool::Error error) {
      if (auto self = weak.lock()) {
        self->failAll(error.message.empty() ? std::string("Provider sidecar WebSocket error") : std::move(error.message));
      }
    };

    nodetool::net::WebSocket oldWs;
    {
      std::lock_guard lock(mutex_);
      oldWs = std::move(ws_);
      ws_ = nodetool::net::WebSocket::connect(std::move(req), std::move(handlers));
    }
    if (oldWs) (void)oldWs.shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
  }

  void onSocketOpen() {
    std::deque<nodetool::Bytes> queued;
    {
      std::lock_guard lock(mutex_);
      connected_ = true;
      connecting_ = false;
      queued.swap(outbound_);
    }
    for (auto& frame : queued) {
      if (!sendIfConnected(std::move(frame))) {
        failAll("Provider sidecar WebSocket closed while flushing queued requests");
        return;
      }
    }
  }

  void onSocketMessage(nodetool::net::WsMessage message) {
    Json frame;
    try {
      const auto view = message.payload.view();
      if (message.kind == nodetool::net::WsFrameKind::Binary) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): MsgPack byte view
        const auto* data = reinterpret_cast<const std::uint8_t*>(view.data());
        frame = Json::from_msgpack(data, data + view.size());
      } else {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 text view
        const auto* data = reinterpret_cast<const char*>(view.data());
        frame = Json::parse(data, data + view.size());
      }
    } catch (const std::exception& e) {
      failAll(std::string("Invalid provider sidecar WebSocket frame: ") + e.what());
      return;
    }
    if (!frame.is_object()) return;
    const std::string type = frame.value("type", std::string());

    if (type == "ping") {
      Json pong{{"type", "pong"}};
      if (frame.contains("ts")) pong["ts"] = frame["ts"];
      (void)sendIfConnected(packMsgPack(pong));
      return;
    }
    if (type == "provider_reply") {
      const std::string id = frame.value("id", std::string());
      std::shared_ptr<PendingCall> pending;
      {
        std::lock_guard lock(mutex_);
        const auto it = pending_.find(id);
        if (it == pending_.end()) return;
        pending = std::move(it->second);
        pending_.erase(it);
      }
      pending->cancelLink.reset();
      if (!pending->completion) return;
      if (frame.value("ok", false)) {
        Json val = frame.contains("value") ? std::move(frame["value"]) : Json(nullptr);
        pending->completion(jsonToContextResult(std::move(val)));
      } else {
        pending->completion(host::ContextResult::error(
            frame.value("error", std::string("Provider sidecar call failed"))));
      }
      return;
    }
    if (type == "provider_chunk" || type == "provider_end" || type == "provider_error") {
      const std::string cursor = frame.value("cursor", std::string());
      if (cursor.empty()) return;
      host::ContextResult item = host::ContextResult::value("{\"done\":true}");
      bool terminal = true;
      if (type == "provider_chunk") {
        terminal = false;
        Json envelope{{"done", false}, {"value", frame.contains("value") ? std::move(frame["value"]) : Json(nullptr)}};
        item = jsonToContextResult(std::move(envelope));
      } else if (type == "provider_error") {
        item = host::ContextResult::error(frame.value("error", std::string("Provider stream failed")));
      }

      std::shared_ptr<PendingCall> waiter;
      std::optional<host::ContextResult> deliver;
      {
        std::lock_guard lock(mutex_);
        auto& stream = streams_[cursor];
        if (terminal) stream.ended = true;
        if (stream.waiter) {
          waiter = std::move(stream.waiter);
          deliver.emplace(std::move(item));
          if (terminal && stream.items.empty()) streams_.erase(cursor);
        } else {
          stream.items.push_back(std::move(item));
        }
      }
      if (waiter && deliver) {
        waiter->cancelLink.reset();
        if (waiter->completion) waiter->completion(std::move(*deliver));
      }
    }
  }

  friend struct CancelCallback;

  void cancelPendingCall(const std::string& reqId) noexcept {
    try {
      std::shared_ptr<PendingCall> pending;
      {
        std::lock_guard lock(mutex_);
        const auto it = pending_.find(reqId);
        if (it == pending_.end()) return;
        pending = std::move(it->second);
        pending_.erase(it);
      }
      (void)sendIfConnected(packMsgPack(Json{{"command", "provider_cancel"}, {"id", reqId}}));
      if (pending && pending->completion) {
        pending->completion(host::ContextResult::error("Run cancelled"));
      }
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | provider-bridge | cancel failed: %s\n", e.what());
    }
  }

  void cancelStreamWaiter(const std::string& cursor) noexcept {
    try {
      std::shared_ptr<PendingCall> waiter;
      {
        std::lock_guard lock(mutex_);
        const auto it = streams_.find(cursor);
        if (it == streams_.end() || !it->second.waiter) return;
        waiter = std::move(it->second.waiter);
      }
      if (waiter && waiter->completion) {
        waiter->completion(host::ContextResult::error("Run cancelled"));
      }
    } catch (const std::exception& e) {
      std::fprintf(stderr, "WARN  | provider-bridge | stream cancel failed: %s\n", e.what());
    }
  }

  void failAll(std::string reason) {
    std::vector<std::shared_ptr<PendingCall>> toFail;
    nodetool::net::WebSocket oldWs;
    {
      std::lock_guard lock(mutex_);
      connected_ = false;
      connecting_ = false;
      outbound_.clear();
      oldWs = std::move(ws_);
      for (auto& [_, pending] : pending_) toFail.push_back(std::move(pending));
      pending_.clear();
      for (auto it = streams_.begin(); it != streams_.end();) {
        it->second.ended = true;
        if (it->second.waiter) {
          toFail.push_back(std::move(it->second.waiter));
          it = streams_.erase(it);
        } else {
          it->second.items.push_back(host::ContextResult::error(reason));
          ++it;
        }
      }
    }
    if (oldWs) (void)oldWs.shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
    for (auto& pending : toFail) {
      if (!pending) continue;
      pending->cancelLink.reset();
      if (pending->completion) pending->completion(host::ContextResult::error(reason));
    }
  }

  SidecarEndpointResolver resolver_;
  std::atomic<std::uint64_t> nextId_{0};
  std::mutex mutex_;
  nodetool::net::WebSocket ws_;                            // guarded by mutex_
  bool connected_ = false;                                 // guarded by mutex_
  bool connecting_ = false;                                // guarded by mutex_
  std::deque<nodetool::Bytes> outbound_;                   // guarded by mutex_
  std::map<std::string, std::shared_ptr<PendingCall>> pending_;  // guarded by mutex_
  std::map<std::string, StreamQueue> streams_;             // guarded by mutex_
};

void CancelCallback::operator()() const noexcept {
  if (auto self = weak.lock()) {
    if (isStream) {
      self->cancelStreamWaiter(key);
    } else {
      self->cancelPendingCall(key);
    }
  }
}
#endif

}  // namespace

bool installSidecarProviderBridge(HostOptions& options, SidecarEndpointResolver resolver) {
#ifdef GR_HAVE_CURL
  if (!resolver) return false;
  static constexpr const char* kOperations[] = {
      "provider:*:open",
      "provider:*:next",
      "provider:*:close",
      "provider:*:call",
  };
  for (const char* name : kOperations) {
    if (options.context.operations.contains(name) || options.context.asyncOperations.contains(name) ||
        options.context.binaryAsyncOperations.contains(name)) {
      throw std::invalid_argument(std::string("Context operation '") + name + "' is already granted");
    }
  }
  options.context.maxPayloadBytes =
      std::max<size_t>(options.context.maxPayloadBytes, static_cast<size_t>(kMaxProviderPayloadBytes));
  // Shared by the four binary async operations registered on options.context.
  auto state = std::make_shared<BridgeState>(std::move(resolver));
  options.context.binaryAsyncOperations["provider:*:open"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->sendOpenOrCall("provider_open", std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["provider:*:next"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->pullNext(std::move(req), stop, std::move(done));
      };
  options.context.binaryAsyncOperations["provider:*:close"] =
      [state](host::ContextPayload req, std::stop_token, host::ContextCompletion done) {
        state->closeStream(std::move(req), std::move(done));
      };
  options.context.binaryAsyncOperations["provider:*:call"] =
      [state](host::ContextPayload req, std::stop_token stop, host::ContextCompletion done) {
        state->sendOpenOrCall("provider_call", std::move(req), stop, std::move(done));
      };
  return true;
#else
  (void)options;
  (void)resolver;
  return false;
#endif
}

}  // namespace gr
