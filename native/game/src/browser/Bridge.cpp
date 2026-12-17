#include "Bridge.h"
#include "BinaryFrame.h"
#include "Model.h"
#include "NativeGameJsonCodec.h"
#include "assets/PreparedAssets.h"
#include "core/Session.h"
#include "document/Document.h"
#include "multiplayer/MultiplayerClient.h"
#include "network/Protocol.h"
#include "network/Transport.h"
#include "service/Dispatcher.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <vector>
#ifdef __EMSCRIPTEN__
#include <emscripten/heap.h>
#ifdef __EMSCRIPTEN_PTHREADS__
#error "The native game browser bridge requires a single-threaded build"
#endif
#endif

namespace {
using namespace nodetool::game;
using namespace nodetool::game::browser;

constexpr std::size_t MaxContexts = 8;
constexpr std::size_t MaxJsonNesting = 128;
constexpr std::size_t MaxRequestIdBytes = 128;
constexpr std::size_t MaxQueuedPackets = 64;
constexpr std::size_t MaxQueuedPacketBytes = std::size_t{256} * 1024;
constexpr std::size_t MaxBandwidthSamples = 512;
constexpr std::size_t MaxPendingTransportEvents = 256;
constexpr std::string_view EmergencyResponse =
    R"({"protocolVersion":1,"requestId":"","status":"error","error":{"code":"resource_limit","message":"Interface memory budget exhausted","path":""}})";
constexpr std::string_view EmergencyBinaryError = "Interface memory budget exhausted";

// Bounded INetworkTransport backed directly by the WASM bridge's ng_push_packet / ng_pop_packet
// queues. Zero sockets, zero native threads, zero SharedArrayBuffer.
// Thread affinity: single-threaded browser/WASM bridge thread only.
// Ownership: owned by Context by value; declared before mpClient so transport outlives client.
class BrowserPacketTransport final : public net::INetworkTransport {
public:
  BrowserPacketTransport() = default;

  net::ConnectionId openConnection(bool clearInbound, bool clearOutbound) {
    if (clearInbound) {
      inboundPackets_.clear();
      inboundPacketBytes_ = 0;
      pendingEvents_.clear();
    }
    if (clearOutbound) {
      outboundPackets_.clear();
      outboundPacketBytes_ = 0;
    }
    connectionId_ = nextConnectionId_++;
    if (connectionId_ == net::kInvalidConnectionId) {
      connectionId_ = nextConnectionId_++;
    }
    connected_ = true;
    stats_.activeConnections = 1;
    pendingEvents_.push_back(
        net::NetworkEvent{net::NetworkEventKind::Connected, connectionId_,
                          net::PacketChannel::ReliableOrdered, {},
                          net::DisconnectReason::ClientRequested, {}});
    return connectionId_;
  }

  void clearQueues() {
    inboundPackets_.clear();
    inboundPacketBytes_ = 0;
    outboundPackets_.clear();
    outboundPacketBytes_ = 0;
    pendingEvents_.clear();
  }

  void notifyDisconnected(net::DisconnectReason reason, std::string_view detail) {
    if (!connected_) {
      return;
    }
    connected_ = false;
    stats_.activeConnections = 0;
    if (pendingEvents_.size() < MaxPendingTransportEvents) {
      pendingEvents_.push_back(
          net::NetworkEvent{net::NetworkEventKind::Disconnected, connectionId_,
                            net::PacketChannel::ReliableOrdered, {}, reason, std::string(detail)});
    }
  }

  void pushInbound(std::span<const std::uint8_t> packet) {
    if (inboundPackets_.size() >= MaxQueuedPackets ||
        packet.size() > MaxQueuedPacketBytes - inboundPacketBytes_) {
      stats_.droppedPackets += 1;
      throw Error("resource_limit", "Inbound packet queue budget exceeded");
    }
    inboundPackets_.emplace_back(packet.begin(), packet.end());
    inboundPacketBytes_ += packet.size();
    stats_.bytesReceived += packet.size();
    stats_.packetsReceived += 1;
    stats_.maxPeerQueueBytes =
        std::max(stats_.maxPeerQueueBytes, std::max(inboundPacketBytes_, outboundPacketBytes_));
    recordBandwidthSample(downstreamWindow_, lastNowMs_, packet.size());
  }

  bool popOutbound(std::vector<std::uint8_t> &out) {
    out.clear();
    if (outboundPackets_.empty()) {
      return false;
    }
    out = std::move(outboundPackets_.front().bytes);
    outboundPacketBytes_ -= out.size();
    outboundPackets_.pop_front();
    return true;
  }

  void poll(std::uint64_t nowMs) override {
    if (nowMs >= lastNowMs_) {
      lastNowMs_ = nowMs;
    }
    pruneBandwidthWindow(downstreamWindow_, lastNowMs_);
    pruneBandwidthWindow(upstreamWindow_, lastNowMs_);
    while (!inboundPackets_.empty() && pendingEvents_.size() < MaxPendingTransportEvents) {
      auto payload = std::move(inboundPackets_.front());
      inboundPacketBytes_ -= payload.size();
      inboundPackets_.pop_front();
      pendingEvents_.push_back(
          net::NetworkEvent{net::NetworkEventKind::PacketReceived, connectionId_,
                            net::PacketChannel::ReliableOrdered, std::move(payload),
                            net::DisconnectReason::ClientRequested, {}});
    }
    stats_.activeConnections = connected_ ? 1u : 0u;
    stats_.maxPeerQueueBytes =
        std::max(stats_.maxPeerQueueBytes, std::max(inboundPacketBytes_, outboundPacketBytes_));
  }

  std::vector<net::NetworkEvent> drainEvents() override {
    std::vector<net::NetworkEvent> out;
    out.swap(pendingEvents_);
    return out;
  }

  bool send(net::ConnectionId connectionId, net::PacketChannel channel,
            std::span<const std::uint8_t> bytes) override {
    if (!connected_ || connectionId != connectionId_ || bytes.empty() ||
        bytes.size() > kBinaryMaxPacketBytes) {
      return false;
    }
    if (channel == net::PacketChannel::ReplaceableState) {
      for (auto it = outboundPackets_.rbegin(); it != outboundPackets_.rend(); ++it) {
        if (it->channel == net::PacketChannel::ReplaceableState) {
          const std::size_t prevSize = it->bytes.size();
          if (bytes.size() > prevSize &&
              (bytes.size() - prevSize) > (MaxQueuedPacketBytes - outboundPacketBytes_)) {
            stats_.droppedPackets += 1;
            return false;
          }
          outboundPacketBytes_ = outboundPacketBytes_ - prevSize + bytes.size();
          it->bytes.assign(bytes.begin(), bytes.end());
          stats_.coalescedSnapshots += 1;
          stats_.bytesSent += bytes.size();
          stats_.packetsSent += 1;
          recordBandwidthSample(upstreamWindow_, lastNowMs_, bytes.size());
          return true;
        }
      }
    }
    if (outboundPackets_.size() >= MaxQueuedPackets ||
        bytes.size() > MaxQueuedPacketBytes - outboundPacketBytes_) {
      stats_.droppedPackets += 1;
      return false;
    }
    outboundPackets_.push_back(
        OutboundPacket{channel, std::vector<std::uint8_t>(bytes.begin(), bytes.end())});
    outboundPacketBytes_ += bytes.size();
    stats_.bytesSent += bytes.size();
    stats_.packetsSent += 1;
    stats_.maxPeerQueueBytes =
        std::max(stats_.maxPeerQueueBytes, std::max(inboundPacketBytes_, outboundPacketBytes_));
    recordBandwidthSample(upstreamWindow_, lastNowMs_, bytes.size());
    return true;
  }

  void disconnect(net::ConnectionId connectionId, net::DisconnectReason reason,
                  std::string_view detail = {}) override {
    if (!connected_ || connectionId != connectionId_) {
      return;
    }
    // Queue a clean Disconnect packet on best-effort basis before closing transport state.
    try {
      net::Packet pkt;
      pkt.header.flags = net::kPacketFlagReliable;
      pkt.payload = net::DisconnectMessage{reason, std::string(detail)};
      const auto encoded = net::encodePacket(pkt);
      if (encoded.size() <= kBinaryMaxPacketBytes &&
          outboundPackets_.size() < MaxQueuedPackets &&
          encoded.size() <= MaxQueuedPacketBytes - outboundPacketBytes_) {
        outboundPackets_.push_back(
            OutboundPacket{net::PacketChannel::ReliableOrdered, encoded});
        outboundPacketBytes_ += encoded.size();
      }
    } catch (...) {
      // Never fail disconnect on optional goodbye packet encoding.
    }
    notifyDisconnected(reason, detail);
  }

  bool isConnected(net::ConnectionId connectionId) const override {
    return connected_ && connectionId == connectionId_;
  }

  net::TransportStats stats() const override { return stats_; }

  bool isTransportOpen() const noexcept { return connected_; }
  net::ConnectionId activeConnectionId() const noexcept { return connectionId_; }
  std::size_t inboundQueueDepth() const noexcept { return inboundPackets_.size(); }
  std::size_t outboundQueueDepth() const noexcept { return outboundPackets_.size(); }

  std::uint64_t downstreamBytesPerSec(std::uint64_t nowMs) const noexcept {
    return windowSumBytes(downstreamWindow_, std::max(nowMs, lastNowMs_));
  }

  std::uint64_t upstreamBytesPerSec(std::uint64_t nowMs) const noexcept {
    return windowSumBytes(upstreamWindow_, std::max(nowMs, lastNowMs_));
  }

private:
  struct OutboundPacket {
    net::PacketChannel channel = net::PacketChannel::ReliableOrdered;
    std::vector<std::uint8_t> bytes;
  };

  struct BandwidthSample {
    std::uint64_t timeMs = 0;
    std::size_t bytes = 0;
  };

  static void recordBandwidthSample(std::deque<BandwidthSample> &window, std::uint64_t nowMs,
                                    std::size_t bytes) {
    window.push_back(BandwidthSample{nowMs, bytes});
    while (window.size() > MaxBandwidthSamples) {
      window.pop_front();
    }
    pruneBandwidthWindow(window, nowMs);
  }

  static void pruneBandwidthWindow(std::deque<BandwidthSample> &window,
                                   std::uint64_t nowMs) noexcept {
    const std::uint64_t cutoff = nowMs > 1000u ? (nowMs - 1000u) : 0u;
    while (!window.empty() && window.front().timeMs < cutoff) {
      window.pop_front();
    }
  }

  static std::uint64_t windowSumBytes(const std::deque<BandwidthSample> &window,
                                      std::uint64_t nowMs) noexcept {
    const std::uint64_t cutoff = nowMs > 1000u ? (nowMs - 1000u) : 0u;
    std::uint64_t total = 0;
    for (const auto &s : window) {
      if (s.timeMs >= cutoff) {
        total += s.bytes;
      }
    }
    return total;
  }

  net::ConnectionId nextConnectionId_ = 1;
  net::ConnectionId connectionId_ = net::kInvalidConnectionId;
  bool connected_ = false;
  std::uint64_t lastNowMs_ = 0;

  std::deque<std::vector<std::uint8_t>> inboundPackets_;
  std::size_t inboundPacketBytes_ = 0;
  std::deque<OutboundPacket> outboundPackets_;
  std::size_t outboundPacketBytes_ = 0;
  std::vector<net::NetworkEvent> pendingEvents_;
  net::TransportStats stats_;
  std::deque<BandwidthSample> downstreamWindow_;
  std::deque<BandwidthSample> upstreamWindow_;
};

// Thread affinity: single-threaded browser/WASM bridge thread only.
// Ownership: owned by `contexts` map (std::unique_ptr<Context>); destroyed in ng_destroy.
// Member declaration order guarantees `mpClient` is destroyed before `mpTransport`.
struct Context {
  Dispatcher dispatcher;
  std::string response;
  bool emergency = false;

  // Binary frame state (reused across ticks to keep allocations bounded).
  std::vector<std::uint8_t> binaryFrame;
  std::uint64_t binaryFrameSeq = 0;
  std::string binaryError;
  bool binaryEmergency = false;

  // Opened validated documents indexed by sessionId for multiplayer digest/collider/visual enrichment.
  std::map<std::string, schema::NativeGameDocument> openedDocuments;

  // Bounded multiplayer transport and portable MultiplayerClient (A9).
  BrowserPacketTransport mpTransport;
  std::vector<std::uint8_t> poppedPacket;
  std::unique_ptr<multiplayer::MultiplayerClient> mpClient;
  std::string mpSessionId;
  std::string mpActiveSceneId;

  Context() {
    response.reserve(4096);
    binaryFrame.reserve(4096);
  }
};

std::map<std::uint32_t, std::unique_ptr<Context>> contexts;
std::uint32_t nextHandle = 1;
bool dispatching = false;

// Thread affinity: stack-local RAII reentrancy guard on the single bridge thread.
struct DispatchGuard {
  DispatchGuard() noexcept { dispatching = true; }
  ~DispatchGuard() { dispatching = false; }
  DispatchGuard(const DispatchGuard &) = delete;
  DispatchGuard &operator=(const DispatchGuard &) = delete;
};

void validateBufferBounds(const void *buffer, std::uint32_t length, std::uint32_t maxBytes) {
  if (!buffer || length == 0 || length > maxBytes) {
    throw Error("resource_limit", "Request length exceeds interface limits");
  }
#ifdef __EMSCRIPTEN__
  const auto pointer = reinterpret_cast<std::uintptr_t>(buffer);
  const auto heapBytes = emscripten_get_heap_size();
  if (pointer > heapBytes || length > heapBytes - pointer) {
    throw Error("protocol_error", "Request points outside interface memory");
  }
#endif
}

std::uint64_t validateTimestampMs(double nowMs) {
  if (!std::isfinite(nowMs) || nowMs < 0.0 || nowMs > 9007199254740991.0) {
    throw Error("validation_error", "Timestamp nowMs must be a finite non-negative number");
  }
  return static_cast<std::uint64_t>(nowMs);
}

float validateDeltaTime(double dtSeconds) {
  if (!std::isfinite(dtSeconds) || dtSeconds < 0.0 || dtSeconds > 1.0) {
    throw Error("validation_error", "Delta time must be finite and within [0, 1] seconds");
  }
  return static_cast<float>(dtSeconds);
}

void validateJsonNesting(std::string_view payload) {
  std::size_t depth = 0;
  bool quoted = false;
  bool escaped = false;
  for (const char value : payload) {
    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (value == '\\') {
        escaped = true;
      } else if (value == '"') {
        quoted = false;
      }
    } else if (value == '"') {
      quoted = true;
    } else if (value == '{' || value == '[') {
      if (++depth > MaxJsonNesting) {
        throw Error("resource_limit", "JSON nesting exceeds interface limits");
      }
    } else if ((value == '}' || value == ']') && depth > 0) {
      --depth;
    }
  }
}

Json decodeRequestEnvelope(std::string_view payload, std::string &requestId) {
  validateJsonNesting(payload);
  auto envelope = Json::parse(payload);
  if (!envelope.is_object()) {
    throw Error("protocol_error", "Request must be an object");
  }
  if (envelope.contains("requestId") && envelope["requestId"].is_string()) {
    requestId = envelope["requestId"].get<std::string>();
  }
  if (requestId.empty() || requestId.size() > MaxRequestIdBytes ||
      envelope.value("protocolVersion", 0) != 1) {
    throw Error("protocol_error",
                "Expected protocolVersion 1 and bounded requestId");
  }
  return envelope;
}

Json encodeOkResponse(const std::string &requestId, Json result) {
  return Json{{"protocolVersion", 1},
              {"requestId", requestId},
              {"status", "ok"},
              {"result", std::move(result)}};
}

Json encodeErrorResponse(const std::string &requestId, const Error &error) {
  auto response = failure(requestId, error.code, error.what(), error.path);
  if (error.hasDetails()) {
    response["error"]["details"] = Json::parse(error.details.raw);
  }
  return response;
}

void recordBinaryError(Context &context, std::string_view message) noexcept {
  context.binaryFrame.clear();
  try {
    context.binaryError.assign(message.data(), message.size());
    context.binaryEmergency = false;
  } catch (...) {
    context.binaryError.clear();
    context.binaryEmergency = true;
  }
}

std::string sha256OfString(std::string_view text) {
  std::vector<std::uint8_t> bytes(text.begin(), text.end());
  return assetDigest(bytes);
}

std::string computeAssetManifestDigestFromDoc(const schema::NativeGameDocument &doc) {
  return std::visit(
      [](const auto &typed) -> std::string {
        using T = std::decay_t<decltype(typed)>;
        if constexpr (std::is_same_v<T, schema::NativeGame3dDocument> ||
                      std::is_same_v<T, schema::NativeGame2dDocument>) {
          if (typed.assets.empty()) {
            return sha256OfString("[]");
          }
          std::vector<std::string> lines;
          lines.reserve(typed.assets.size());
          for (const auto &asset : typed.assets) {
            std::string entry = asset.id;
            entry.push_back('|');
            entry.append(asset.path);
            entry.push_back('|');
            entry.append(asset.digest);
            entry.push_back('|');
            entry.append(std::to_string(asset.size));
            lines.push_back(std::move(entry));
          }
          std::sort(lines.begin(), lines.end());
          std::string canonical;
          for (const auto &line : lines) {
            canonical.append(line);
            canonical.push_back('\n');
          }
          return sha256OfString(canonical);
        }
        return sha256OfString("[]");
      },
      doc);
}

const schema::NativeGameScene *findScene3D(const schema::NativeGame3dDocument &doc,
                                           std::string_view sceneId) {
  for (const auto &scene : doc.scenes) {
    if (scene.id == sceneId) {
      return &scene;
    }
  }
  if (!doc.scenes.empty()) {
    return &doc.scenes.front();
  }
  return nullptr;
}

const schema::NativeGame2dScene *findScene2D(const schema::NativeGame2dDocument &doc,
                                             std::string_view sceneId) {
  for (const auto &scene : doc.scenes) {
    if (scene.id == sceneId) {
      return &scene;
    }
  }
  if (!doc.scenes.empty()) {
    return &doc.scenes.front();
  }
  return nullptr;
}

void configurePredictorForDocumentScene(multiplayer::MultiplayerClient &client,
                                        const schema::NativeGameDocument &doc,
                                        std::string_view sceneId) {
  auto cfg = client.predictor().config();
  if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    cfg.dimension = 3;
    if (d3->gravity.has_value()) {
      cfg.gravity = *d3->gravity;
    }
    const auto *scene = findScene3D(*d3, sceneId.empty() ? d3->initialSceneId : sceneId);
    if (scene != nullptr) {
      if (scene->gravity.has_value()) {
        cfg.gravity = *scene->gravity;
      }
      for (const auto &ent : scene->entities) {
        if (ent.character.has_value()) {
          cfg.maxSpeed = ent.character->speed;
          cfg.jumpSpeed = ent.character->jumpSpeed;
          cfg.motorConfig = ent.character->motor;
          if (ent.character->motor.has_value() &&
              ent.character->motor->maxSlopeDegrees.has_value()) {
            cfg.maxSlopeDegrees = *ent.character->motor->maxSlopeDegrees;
          }
          break;
        }
      }
      client.mutablePredictor().setConfig(cfg);
      client.mutablePredictor().setStaticColliders(
          multiplayer::MultiplayerClient::extractStaticColliders(*scene));
      return;
    }
  } else if (std::holds_alternative<schema::NativeGame2dDocument>(doc)) {
    cfg.dimension = 2;
  }
  client.mutablePredictor().setConfig(cfg);
}

std::optional<schema::NativeFrameEntity3DVisual>
convertAuthoredVisual3D(const std::optional<schema::NativeGameVisual> &visual,
                        const std::string &animationName, float animationTime) {
  if (!visual.has_value()) {
    return std::nullopt;
  }
  return std::visit(
      [&](const auto &v) -> std::optional<schema::NativeFrameEntity3DVisual> {
        using T = std::decay_t<decltype(v)>;
        if constexpr (std::is_same_v<T, schema::NativeGameVisualPrimitive>) {
          return schema::NativeFrameEntity3DVisual{v};
        } else if constexpr (std::is_same_v<T, schema::NativeGameVisualModel>) {
          schema::NativeFrameEntity3DVisualModel out;
          out.kind = v.kind;
          out.assetId = v.assetId;
          out.cameraRelative = v.cameraRelative;
          out.castShadow = v.castShadow;
          out.receiveShadow = v.receiveShadow;
          if (!animationName.empty() || animationTime > 0.0f) {
            out.animationTime = static_cast<double>(animationTime);
          }
          out.omittedFields_.reset();
          return schema::NativeFrameEntity3DVisual{std::move(out)};
        } else {
          return schema::NativeFrameEntity3DVisual{v};
        }
      },
      *visual);
}

schema::OpaqueJson replicatedPropToOpaqueJson(const net::ReplicatedProp &prop) {
  switch (prop.kind) {
  case net::ReplicatedPropKind::Bool:
    return schema::OpaqueJson{prop.boolValue ? "true" : "false"};
  case net::ReplicatedPropKind::Number:
    return schema::OpaqueJson{Json(prop.numberValue).dump()};
  case net::ReplicatedPropKind::String:
    return schema::OpaqueJson{Json(prop.stringValue).dump()};
  }
  return schema::OpaqueJson{"null"};
}

schema::NativeFrame buildEnrichedMultiplayerFrame(Context &context) {
  auto &client = *context.mpClient;
  auto frame = client.buildNativeFrame();
  const auto &pres = client.presentation();

  const schema::NativeGameDocument *doc = nullptr;
  if (!context.mpSessionId.empty()) {
    if (const auto it = context.openedDocuments.find(context.mpSessionId);
        it != context.openedDocuments.end()) {
      doc = &it->second;
    }
  }

  // Refresh static colliders automatically when the server transitions scenes.
  if (doc != nullptr && !pres.sceneId.empty() && pres.sceneId != context.mpActiveSceneId) {
    configurePredictorForDocumentScene(client, *doc, pres.sceneId);
    context.mpActiveSceneId = pres.sceneId;
  }

  // Drain deduplicated transient gameplay events for renderer/audio consumption.
  const auto transientEvents = client.drainAcceptedEvents();
  auto appendEvents = [&](std::vector<schema::NativeGameEvent> &outEvents) {
    for (const auto &ev : transientEvents) {
      schema::NativeGameEventOption1 emitted;
      emitted.kind = "emit";
      emitted.name = ev.kind.empty() ? "custom" : ev.kind;
      if (!ev.entityId.empty()) {
        emitted.entityId = ev.entityId;
      }
      if (!ev.detail.empty()) {
        emitted.data = schema::OpaqueJson{Json(ev.detail).dump()};
      }
      emitted.omittedFields_.reset();
      outEvents.emplace_back(std::move(emitted));
    }
  };

  // Map replicated props by entityId for quick attachment.
  std::map<std::string_view, const multiplayer::PresentationEntity *> presById;
  for (const auto &pe : pres.entities) {
    presById.emplace(pe.entityId, &pe);
  }

  if (auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    appendEvents(f3->events);
    f3->health = 100.0;
    if (doc != nullptr) {
      if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(doc)) {
        f3->presentation = d3->presentation;
        f3->hud = d3->hud;
        const auto *scene = findScene3D(*d3, f3->sceneId);
        if (scene != nullptr) {
          f3->environment = scene->environment;
          std::map<std::string_view, const schema::NativeGameEntity *> authoredById;
          for (std::size_t idx = 0; idx < scene->entities.size(); ++idx) {
            authoredById.emplace(scene->entities[idx].id, &scene->entities[idx]);
            f3->authoredOrder.emplace(scene->entities[idx].id, static_cast<std::int64_t>(idx));
          }
          for (auto &fe : f3->entities) {
            const auto peIt = presById.find(fe.id);
            if (const auto it = authoredById.find(fe.id); it != authoredById.end()) {
              const auto &ae = *it->second;
              fe.name = ae.name;
              fe.parentId = ae.parentId;
              fe.body = ae.body;
              fe.collider = ae.collider;
              fe.character = ae.character;
              fe.gameplay = ae.gameplay;
              fe.visual = convertAuthoredVisual3D(
                  ae.visual, peIt != presById.end() ? peIt->second->animation : std::string{},
                  peIt != presById.end() ? peIt->second->animationTime : 0.0f);
              fe.camera3d = ae.camera3d;
              fe.animator3d = ae.animator3d;
              fe.light3d = ae.light3d;
              fe.decal3d = ae.decal3d;
              fe.particles = ae.particles;
              fe.playerSpawn = ae.playerSpawn;
              fe.replication = ae.replication;
              fe.props = ae.props;
              fe.assetIds = ae.assetIds;
            }
            if (peIt != presById.end()) {
              for (const auto &rp : peIt->second->props) {
                fe.props[rp.key] = replicatedPropToOpaqueJson(rp);
              }
            }
            fe.omittedFields_.reset();
          }
        }
        // Populate 3D camera from document camera or controlled player position.
        if (d3->camera.has_value()) {
          if (const auto *fixed = std::get_if<schema::NativeGameFixedCamera>(&*d3->camera)) {
            f3->camera = *fixed;
          } else if (const auto *fp =
                         std::get_if<schema::NativeGameFirstPersonCamera>(&*d3->camera)) {
            schema::NativeGameFixedCamera resolved;
            resolved.fov = fp->fov;
            resolved.near = fp->near;
            resolved.far = fp->far;
            const auto *target = pres.findEntity(
                !pres.controlledEntityId.empty() ? pres.controlledEntityId : fp->targetId);
            if (target != nullptr) {
              resolved.position = {static_cast<double>(target->position[0]) + fp->offset[0],
                                   static_cast<double>(target->position[1]) + fp->offset[1],
                                   static_cast<double>(target->position[2]) + fp->offset[2]};
              resolved.target = {resolved.position[0] + std::sin(fp->yaw) * std::cos(fp->pitch),
                                 resolved.position[1] + std::sin(fp->pitch),
                                 resolved.position[2] - std::cos(fp->yaw) * std::cos(fp->pitch)};
            }
            resolved.omittedFields_.reset();
            f3->camera = resolved;
          }
        } else {
          schema::NativeGameFixedCamera fallback;
          if (const auto *controlled = pres.findEntity(pres.controlledEntityId)) {
            fallback.target = {static_cast<double>(controlled->position[0]),
                               static_cast<double>(controlled->position[1]) + 1.0,
                               static_cast<double>(controlled->position[2])};
            fallback.position = {fallback.target[0], fallback.target[1] + 5.0,
                                 fallback.target[2] + 9.0};
          }
          fallback.omittedFields_.reset();
          f3->camera = fallback;
        }
      }
    }
    f3->omittedFields_.reset();
  } else if (auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    appendEvents(f2->events);
    f2->health = 100.0;
    f2->camera.zoom = 1.0;
    f2->camera.width = 16.0;
    f2->camera.height = 9.0;
    f2->camera.omittedFields_.reset();
    if (doc != nullptr) {
      if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(doc)) {
        f2->hud = d2->hud;
        f2->backgrounds = d2->backgrounds;
        if (d2->lighting.has_value()) {
          f2->lighting = *d2->lighting;
        }
        if (d2->camera2d.has_value()) {
          f2->camera.zoom = d2->camera2d->zoom;
          f2->camera.width = d2->camera2d->width;
          f2->camera.height = d2->camera2d->height;
        }
        const auto *scene = findScene2D(*d2, f2->sceneId);
        if (scene != nullptr) {
          if (scene->lighting.has_value()) {
            f2->lighting = *scene->lighting;
          }
          if (scene->backgrounds.has_value()) {
            f2->backgrounds = *scene->backgrounds;
          }
          std::map<std::string_view, const schema::NativeGame2dEntity *> authoredById;
          for (std::size_t idx = 0; idx < scene->entities.size(); ++idx) {
            authoredById.emplace(scene->entities[idx].id, &scene->entities[idx]);
            f2->authoredOrder.emplace(scene->entities[idx].id, static_cast<std::int64_t>(idx));
          }
          for (auto &fe : f2->entities) {
            const auto peIt = presById.find(fe.id);
            if (const auto it = authoredById.find(fe.id); it != authoredById.end()) {
              const auto &ae = *it->second;
              fe.name = ae.name;
              fe.parentId = ae.parentId;
              fe.body2d = ae.body2d;
              fe.collider2d = ae.collider2d;
              fe.sprite = ae.sprite;
              fe.animator = ae.animator;
              fe.tilemap = ae.tilemap;
              fe.camera2d = ae.camera2d;
              fe.light2d = ae.light2d;
              fe.gameplay = ae.gameplay;
              fe.playerSpawn = ae.playerSpawn;
              fe.replication = ae.replication;
              fe.props = ae.props;
              fe.assetIds = ae.assetIds;
            }
            if (peIt != presById.end()) {
              for (const auto &rp : peIt->second->props) {
                fe.props[rp.key] = replicatedPropToOpaqueJson(rp);
              }
            }
            fe.omittedFields_.reset();
          }
        }
        if (const auto *controlled = pres.findEntity(pres.controlledEntityId)) {
          f2->camera.x = static_cast<double>(controlled->position[0]);
          f2->camera.y = static_cast<double>(controlled->position[1]);
        }
      }
    }
    f2->omittedFields_.reset();
  }

  return frame;
}

void encodeMultiplayerFrameIfValid(Context &context) {
  if (!context.mpClient || !context.mpClient->presentation().valid) {
    context.binaryFrame.clear();
    return;
  }
  const auto frame = buildEnrichedMultiplayerFrame(context);
  const std::uint64_t nextSeq = context.binaryFrameSeq + 1u;
  encodeBinaryFrame(frame, nextSeq, context.binaryFrame);
  context.binaryFrameSeq = nextSeq;
}

std::string_view connectionStateName(multiplayer::ClientConnectionState state) noexcept {
  switch (state) {
  case multiplayer::ClientConnectionState::Disconnected:
    return "disconnected";
  case multiplayer::ClientConnectionState::Joining:
    return "joining";
  case multiplayer::ClientConnectionState::Joined:
    return "joined";
  case multiplayer::ClientConnectionState::Suspended:
    return "suspended";
  case multiplayer::ClientConnectionState::Rejected:
    return "rejected";
  }
  return "disconnected";
}

net::DisconnectReason disconnectReasonFromCode(std::uint32_t code) noexcept {
  switch (code) {
  case 1:
    return net::DisconnectReason::ClientRequested;
  case 2:
    return net::DisconnectReason::ServerShutdown;
  case 3:
    return net::DisconnectReason::StalledPeer;
  case 4:
    return net::DisconnectReason::ProtocolViolation;
  case 5:
    return net::DisconnectReason::RateLimitExceeded;
  case 6:
    return net::DisconnectReason::Timeout;
  case 7:
    return net::DisconnectReason::Kicked;
  default:
    return net::DisconnectReason::TransportError;
  }
}

void cacheOpenedDocumentOnDispatch(Context &context, const Json &envelope, const Json &result) {
  if (result.value("status", std::string{}) != "ok") {
    return;
  }
  const auto operation = envelope.value("operation", std::string{});
  const auto sessionId = envelope.value("sessionId", std::string{});
  if (sessionId.empty()) {
    return;
  }
  if (operation == "close") {
    context.openedDocuments.erase(sessionId);
    return;
  }
  if ((operation == "open" || operation == "reload" || operation == "transaction" ||
       operation == "undo" || operation == "redo") &&
      result.contains("result") && result["result"].is_object() &&
      result["result"].contains("document")) {
    try {
      context.openedDocuments[sessionId] = validateDocumentTyped(result["result"]["document"]);
    } catch (...) {
      // Document was already validated by Dispatcher; never fail dispatch on optional cache mirror.
    }
  }
}

} // namespace

extern "C" {
std::uint32_t ng_create() {
  if (dispatching) {
    return 0;
  }
  try {
    if (contexts.size() >= MaxContexts || nextHandle == 0) {
      return 0;
    }
    auto context = std::make_unique<Context>();
    const auto handle = nextHandle++;
    contexts.emplace(handle, std::move(context));
    return handle;
  } catch (...) {
    return 0;
  }
}

int ng_dispatch(std::uint32_t handle, const char *request,
                std::uint32_t length) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.emergency = false;
  std::string requestId;
  const auto reject = [&](const auto &makeResponse) noexcept {
    try {
      context.response = makeResponse().dump();
    } catch (...) {
      context.emergency = true;
    }
  };
  try {
    validateBufferBounds(request, length, MaxRequestBytes);
    const auto envelope =
        decodeRequestEnvelope(std::string_view(request, length), requestId);
    const auto operation = envelope.value("operation", std::string{});
    auto result =
        operation == "prepareModel"
            ? encodeOkResponse(requestId, prepareBrowserModel(envelope))
            : context.dispatcher.dispatch(envelope);
    const bool ok = result.at("status") == "ok";
    auto response = result.dump();
    if (response.size() > MaxRequestBytes) {
      throw Error("resource_limit", "Response exceeds interface limits");
    }
    if (ok) {
      cacheOpenedDocumentOnDispatch(context, envelope, result);
    }
    context.response = std::move(response);
    return ok ? 0 : 1;
  } catch (const Error &error) {
    reject([&] { return encodeErrorResponse(requestId, error); });
  } catch (const Json::exception &) {
    reject([&] {
      return failure(requestId, "protocol_error",
                     "Malformed UTF-8 JSON request payload");
    });
  } catch (const std::bad_alloc &) {
    context.emergency = true;
  } catch (const std::exception &) {
    reject([&] {
      return failure(requestId, "worker_error",
                     "Native browser operation failed");
    });
  } catch (...) {
    reject([&] {
      return failure(requestId, "worker_error",
                     "Native browser operation failed");
    });
  }
  return 1;
}

const char *ng_response_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  return found == contexts.end()
             ? nullptr
             : (found->second->emergency ? EmergencyResponse.data()
                                         : found->second->response.data());
}

std::uint32_t ng_response_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  return found == contexts.end()
             ? 0
             : static_cast<std::uint32_t>(found->second->emergency
                                              ? EmergencyResponse.size()
                                              : found->second->response.size());
}

int ng_step_binary(std::uint32_t handle, const std::uint8_t *input,
                   std::uint32_t inputBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    validateBufferBounds(input, inputBytes,
                         static_cast<std::uint32_t>(kBinaryMaxInputBytes));
    const auto decoded =
        decodeBinaryTickInput(std::span<const std::uint8_t>(input, inputBytes));
    const auto frame =
        context.dispatcher.stepSessionTyped(decoded.sessionId, decoded.input);
    const std::uint64_t nextSeq = context.binaryFrameSeq + 1u;
    encodeBinaryFrame(frame, nextSeq, context.binaryFrame);
    context.binaryFrameSeq = nextSeq;
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Native binary step failed");
  }
  return 1;
}

int ng_frame_binary(std::uint32_t handle, const char *sessionId,
                    std::uint32_t sessionIdBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    validateBufferBounds(sessionId, sessionIdBytes, 128u);
    const std::string sid(sessionId, sessionIdBytes);
    const auto frame = context.dispatcher.frameSessionTyped(sid);
    const std::uint64_t nextSeq = context.binaryFrameSeq + 1u;
    encodeBinaryFrame(frame, nextSeq, context.binaryFrame);
    context.binaryFrameSeq = nextSeq;
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Native binary frame export failed");
  }
  return 1;
}

const std::uint8_t *ng_binary_frame_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end() || found->second->binaryFrame.empty()) {
    return nullptr;
  }
  return found->second->binaryFrame.data();
}

std::uint32_t ng_binary_frame_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  return static_cast<std::uint32_t>(found->second->binaryFrame.size());
}

std::uint32_t ng_binary_frame_seq(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  return static_cast<std::uint32_t>(found->second->binaryFrameSeq);
}

const char *ng_binary_error_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return nullptr;
  }
  if (found->second->binaryEmergency) {
    return EmergencyBinaryError.data();
  }
  return found->second->binaryError.empty() ? nullptr
                                            : found->second->binaryError.data();
}

std::uint32_t ng_binary_error_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  if (found->second->binaryEmergency) {
    return static_cast<std::uint32_t>(EmergencyBinaryError.size());
  }
  return static_cast<std::uint32_t>(found->second->binaryError.size());
}

int ng_push_packet(std::uint32_t handle, const std::uint8_t *packet,
                   std::uint32_t packetBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    validateBufferBounds(packet, packetBytes,
                         static_cast<std::uint32_t>(kBinaryMaxPacketBytes));
    context.mpTransport.pushInbound(std::span<const std::uint8_t>(packet, packetBytes));
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Inbound packet enqueue failed");
  }
  return 1;
}

int ng_pop_packet(std::uint32_t handle) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  return context.mpTransport.popOutbound(context.poppedPacket) ? 1 : 0;
}

const std::uint8_t *ng_packet_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end() || found->second->poppedPacket.empty()) {
    return nullptr;
  }
  return found->second->poppedPacket.data();
}

std::uint32_t ng_packet_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  return static_cast<std::uint32_t>(found->second->poppedPacket.size());
}

int ng_mp_connect(std::uint32_t handle, const char *configJson,
                  std::uint32_t configBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  context.binaryFrame.clear();
  try {
    validateBufferBounds(configJson, configBytes, 65536u);
    const std::string_view payload(configJson, configBytes);
    validateJsonNesting(payload);
    const auto cfgJson = Json::parse(payload);
    if (!cfgJson.is_object()) {
      throw Error("validation_error", "Multiplayer connect config must be a JSON object");
    }

    const std::string sessionId = cfgJson.value("sessionId", std::string{});
    const std::uint64_t nowMs = validateTimestampMs(cfgJson.value("nowMs", 0.0));

    multiplayer::MultiplayerClientConfig mpConfig;
    mpConfig.buildIdentity = cfgJson.value("buildIdentity", std::string{});
    mpConfig.documentDigest = cfgJson.value("documentDigest", std::string{});
    mpConfig.assetManifestDigest = cfgJson.value("assetManifestDigest", std::string{});
    if (cfgJson.contains("pingIntervalMs")) {
      const auto v = cfgJson.at("pingIntervalMs").get<std::uint32_t>();
      if (v < 50u || v > 60000u) {
        throw Error("validation_error", "pingIntervalMs out of bounds");
      }
      mpConfig.pingIntervalMs = v;
    }
    if (cfgJson.contains("baselineRetryIntervalMs")) {
      const auto v = cfgJson.at("baselineRetryIntervalMs").get<std::uint32_t>();
      if (v < 50u || v > 30000u) {
        throw Error("validation_error", "baselineRetryIntervalMs out of bounds");
      }
      mpConfig.baselineRetryIntervalMs = v;
    }

    const schema::NativeGameDocument *openedDoc = nullptr;
    if (!sessionId.empty()) {
      if (const auto docIt = context.openedDocuments.find(sessionId);
          docIt != context.openedDocuments.end()) {
        openedDoc = &docIt->second;
      }
    }

    if (mpConfig.buildIdentity.empty()) {
      mpConfig.buildIdentity = std::string(Session::buildIdentity());
    }
    if (openedDoc != nullptr) {
      if (mpConfig.documentDigest.empty()) {
        mpConfig.documentDigest = sha256OfString(documentText(*openedDoc, -1));
      }
      if (mpConfig.assetManifestDigest.empty()) {
        mpConfig.assetManifestDigest = computeAssetManifestDigestFromDoc(*openedDoc);
      }
    }
    if (mpConfig.documentDigest.empty() || mpConfig.assetManifestDigest.empty()) {
      throw Error("validation_error",
                  "Multiplayer connect requires an opened sessionId or explicit documentDigest and assetManifestDigest");
    }

    const auto connId = context.mpTransport.openConnection(/*clearInbound=*/true,
                                                           /*clearOutbound=*/true);
    context.mpClient = std::make_unique<multiplayer::MultiplayerClient>(
        std::move(mpConfig), context.mpTransport, connId);
    context.mpSessionId = sessionId;
    context.mpActiveSceneId.clear();

    if (openedDoc != nullptr) {
      configurePredictorForDocumentScene(*context.mpClient, *openedDoc, {});
      if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(openedDoc)) {
        context.mpActiveSceneId = d3->initialSceneId;
      } else if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(openedDoc)) {
        context.mpActiveSceneId = d2->initialSceneId;
      }
    }

    if (!context.mpClient->beginJoin(nowMs)) {
      throw Error("worker_error", "Failed to enqueue initial NGMP JoinRequest packet");
    }
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const Json::exception &) {
    recordBinaryError(context, "Malformed JSON in multiplayer connect config");
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer connect failed");
  }
  return 1;
}

int ng_mp_disconnect(std::uint32_t handle, std::uint32_t reasonCode) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    const auto reason = disconnectReasonFromCode(reasonCode);
    context.mpTransport.notifyDisconnected(reason, "browser_transport_closed");
    if (reason == net::DisconnectReason::ClientRequested) {
      context.mpClient.reset();
      context.mpSessionId.clear();
      context.mpActiveSceneId.clear();
      context.mpTransport.clearQueues();
    }
    return 0;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer disconnect failed");
  }
  return 1;
}

int ng_mp_poll(std::uint32_t handle, double nowMs, double renderDt) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    if (!context.mpClient) {
      throw Error("unavailable_capability", "Multiplayer client is not connected");
    }
    const std::uint64_t nowU64 = validateTimestampMs(nowMs);
    const float dt = validateDeltaTime(renderDt);
    context.mpClient->poll(nowU64, dt);
    encodeMultiplayerFrameIfValid(context);
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer poll failed");
  }
  return 1;
}

int ng_mp_submit_input(std::uint32_t handle, const std::uint8_t *input,
                       std::uint32_t inputBytes, double nowMs, double fixedDt) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    if (!context.mpClient) {
      throw Error("unavailable_capability", "Multiplayer client is not connected");
    }
    validateBufferBounds(input, inputBytes,
                         static_cast<std::uint32_t>(kBinaryMaxInputBytes));
    const std::uint64_t nowU64 = validateTimestampMs(nowMs);
    const float dt = validateDeltaTime(fixedDt);
    const auto decoded =
        decodeBinaryTickInput(std::span<const std::uint8_t>(input, inputBytes));

    std::array<float, 3> move{0.0f, 0.0f, 0.0f};
    if (decoded.input.move.has_value()) {
      if (const auto *v3 = std::get_if<Vec3>(&*decoded.input.move)) {
        move = {static_cast<float>((*v3)[0]), static_cast<float>((*v3)[1]),
                static_cast<float>((*v3)[2])};
      } else if (const auto *v2 =
                     std::get_if<schema::NativeGame2dVector>(&*decoded.input.move)) {
        move = {static_cast<float>(v2->x), static_cast<float>(v2->y), 0.0f};
      }
    }
    std::array<float, 2> look{0.0f, 0.0f};
    if (decoded.input.look.has_value()) {
      look = {static_cast<float>(decoded.input.look->x),
              static_cast<float>(decoded.input.look->y)};
    }
    const bool jump = decoded.input.jump;
    std::vector<net::ActionInput> actions;
    actions.reserve(std::min<std::size_t>(decoded.input.actions.size(), net::kMaxActionsPerInput));
    for (const auto &[name, pressed] : decoded.input.actions) {
      if (actions.size() >= net::kMaxActionsPerInput) {
        break;
      }
      actions.push_back(net::ActionInput{name.substr(0, net::kMaxStringBytes), pressed});
    }

    (void)context.mpClient->submitLocalInput(move, look, jump, actions, nowU64, dt);
    encodeMultiplayerFrameIfValid(context);
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer input submission failed");
  }
  return 1;
}

int ng_mp_suspend(std::uint32_t handle, double nowMs,
                  std::uint32_t disconnectTransport) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    if (!context.mpClient) {
      throw Error("unavailable_capability", "Multiplayer client is not connected");
    }
    const std::uint64_t nowU64 = validateTimestampMs(nowMs);
    context.mpClient->suspend(nowU64, disconnectTransport != 0u
                                          ? std::optional(net::DisconnectReason::TransportError)
                                          : std::nullopt);
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer suspend failed");
  }
  return 1;
}

int ng_mp_resume(std::uint32_t handle, double nowMs,
                 std::uint32_t transportReconnected) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    if (!context.mpClient) {
      throw Error("unavailable_capability", "Multiplayer client is not connected");
    }
    const std::uint64_t nowU64 = validateTimestampMs(nowMs);
    if (transportReconnected != 0u) {
      const auto newConnId =
          context.mpTransport.openConnection(/*clearInbound=*/true, /*clearOutbound=*/true);
      if (!context.mpClient->resumeWithTransport(context.mpTransport, newConnId, nowU64)) {
        throw Error("worker_error", "Failed to enqueue NGMP reconnect JoinRequest packet");
      }
    } else {
      (void)context.mpClient->resume(nowU64);
    }
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer resume failed");
  }
  return 1;
}

int ng_mp_diagnostics(std::uint32_t handle, double nowMs) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.emergency = false;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    const std::uint64_t nowU64 = validateTimestampMs(nowMs);
    const auto transportStats = context.mpTransport.stats();
    if (!context.mpClient) {
      Json diag{{"active", false},
                {"connected", false},
                {"connectionState", "disconnected"},
                {"playerId", 0},
                {"spawnSlot", 0},
                {"matchEpoch", 0},
                {"serverTick", 0},
                {"snapshotId", 0},
                {"sceneId", ""},
                {"controlledEntityId", ""},
                {"rttMs", 0.0},
                {"jitterMs", 0.0},
                {"correctionMeters", 0.0},
                {"maxCorrectionMeters", 0.0},
                {"p95CorrectionMeters", 0.0},
                {"downstreamBytesPerSec", context.mpTransport.downstreamBytesPerSec(nowU64)},
                {"upstreamBytesPerSec", context.mpTransport.upstreamBytesPerSec(nowU64)},
                {"bytesReceived", transportStats.bytesReceived},
                {"bytesSent", transportStats.bytesSent},
                {"packetsReceived", transportStats.packetsReceived},
                {"packetsSent", transportStats.packetsSent},
                {"baselinesReceived", 0},
                {"deltasReceived", 0},
                {"baselineRequestsSent", 0},
                {"lastInputSeqSent", 0},
                {"lastAckedInputSeq", 0},
                {"inboundQueueDepth", context.mpTransport.inboundQueueDepth()},
                {"outboundQueueDepth", context.mpTransport.outboundQueueDepth()},
                {"rejectReason", nullptr},
                {"lastError", ""}};
      context.response = diag.dump();
      return 0;
    }

    const auto &client = *context.mpClient;
    const auto &pres = client.presentation();
    const auto predMetrics = client.predictor().metrics();
    const auto state = client.connectionState();
    const bool connected = (state == multiplayer::ClientConnectionState::Joined) &&
                           context.mpTransport.isTransportOpen();
    Json rejectVal = nullptr;
    if (client.rejectReason().has_value()) {
      rejectVal = std::string(net::joinRejectReasonName(*client.rejectReason()));
    }
    Json diag{{"active", true},
              {"connected", connected},
              {"connectionState", std::string(connectionStateName(state))},
              {"playerId", client.playerId()},
              {"spawnSlot", client.spawnSlot()},
              {"matchEpoch", client.matchEpoch()},
              {"serverTick", pres.serverTick},
              {"snapshotId", pres.snapshotId},
              {"sceneId", pres.sceneId},
              {"controlledEntityId", client.controlledEntityId()},
              {"rttMs", client.clockSync().rttMs()},
              {"jitterMs", client.clockSync().jitterMs()},
              {"correctionMeters", predMetrics.lastCorrectionMeters},
              {"maxCorrectionMeters", predMetrics.maxCorrectionMeters},
              {"p95CorrectionMeters", predMetrics.p95CorrectionMeters},
              {"downstreamBytesPerSec", context.mpTransport.downstreamBytesPerSec(nowU64)},
              {"upstreamBytesPerSec", context.mpTransport.upstreamBytesPerSec(nowU64)},
              {"bytesReceived", transportStats.bytesReceived},
              {"bytesSent", transportStats.bytesSent},
              {"packetsReceived", transportStats.packetsReceived},
              {"packetsSent", transportStats.packetsSent},
              {"baselinesReceived", client.baselinesReceived()},
              {"deltasReceived", client.deltasReceived()},
              {"baselineRequestsSent", client.baselineRequestsSent()},
              {"lastInputSeqSent", client.lastInputSeqSent()},
              {"lastAckedInputSeq", client.lastAckedInputSeq()},
              {"inboundQueueDepth", context.mpTransport.inboundQueueDepth()},
              {"outboundQueueDepth", context.mpTransport.outboundQueueDepth()},
              {"rejectReason", std::move(rejectVal)},
              {"lastError", client.lastErrorMessage()}};
    context.response = diag.dump();
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.emergency = true;
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Multiplayer diagnostics failed");
  }
  return 1;
}

void ng_destroy(std::uint32_t handle) {
  if (!dispatching) {
    contexts.erase(handle);
  }
}
}
