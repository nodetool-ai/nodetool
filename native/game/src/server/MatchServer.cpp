#include "server/MatchServer.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/Session.h"
#include "document/Document.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <numeric>
#include <sstream>
#include <type_traits>

namespace nodetool::game::server {
namespace {

constexpr std::size_t kMaxTickSamples = 600;
constexpr std::size_t kMaxDocumentFileBytes = std::size_t{16} * 1024 * 1024;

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

std::uint8_t documentDimension(const schema::NativeGameDocument &doc) noexcept {
  return std::holds_alternative<schema::NativeGame2dDocument>(doc) ? 2u : 3u;
}

std::string documentInitialScene(const schema::NativeGameDocument &doc) {
  if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return d3->initialSceneId;
  }
  if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return d2->initialSceneId;
  }
  return {};
}

std::uint64_t splitMix64(std::uint64_t &state) noexcept {
  state += 0x9E3779B97F4A7C15ULL;
  std::uint64_t z = state;
  z = (z ^ (z >> 30u)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27u)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31u);
}

double percentileNearestRank(const std::vector<double> &sorted, double pct) noexcept {
  if (sorted.empty()) {
    return 0.0;
  }
  const std::size_t idx =
      std::min(sorted.size() - 1u,
               static_cast<std::size_t>(std::ceil(static_cast<double>(sorted.size()) * pct)) - 1u);
  return sorted[idx];
}

net::ReplicatedEvent toReplicatedEvent(const schema::NativeGameEvent &ev, std::uint32_t tick,
                                       std::uint16_t ordinal) {
  net::ReplicatedEvent repEv;
  repEv.epoch = 0; // Stamped with active matchEpoch by MatchServer.
  repEv.tick = tick;
  repEv.ordinal = ordinal;
  std::visit(
      [&](const auto &v) {
        using T = std::decay_t<decltype(v)>;
        if constexpr (std::is_same_v<T, schema::NativeGameEventOption0>) {
          repEv.kind = v.sensor ? "trigger" : "contact";
          repEv.entityId = v.a.substr(0, net::kMaxStringBytes);
          repEv.detail = v.b.substr(0, net::kMaxStringBytes);
        } else if constexpr (std::is_same_v<T, schema::NativeGameEventOption1>) {
          repEv.kind = v.kind.substr(0, net::kMaxStringBytes);
          if (v.entityId.has_value()) {
            repEv.entityId = v.entityId->substr(0, net::kMaxStringBytes);
          }
          repEv.detail = v.name.substr(0, net::kMaxStringBytes);
        } else if constexpr (std::is_same_v<T, schema::NativeGameEventOption2>) {
          repEv.kind = v.kind.substr(0, net::kMaxStringBytes);
          repEv.entityId = v.entityId.substr(0, net::kMaxStringBytes);
        } else if constexpr (std::is_same_v<T, schema::NativeGameEventOption3>) {
          repEv.kind = v.kind.substr(0, net::kMaxStringBytes);
          repEv.detail = v.sceneId.substr(0, net::kMaxStringBytes);
        } else {
          repEv.kind = "custom";
        }
      },
      ev);
  return repEv;
}

TickInput toSessionTickInput(const ServerPlayerInput &in, std::uint8_t dimension) {
  TickInput tickInput;
  if (dimension == 2u || in.moveIs2D) {
    schema::NativeGame2dVector mv;
    mv.x = static_cast<double>(in.move[0]);
    mv.y = static_cast<double>(in.move[1]);
    tickInput.move = mv;
  } else {
    tickInput.move = Vec3{static_cast<double>(in.move[0]), static_cast<double>(in.move[1]),
                          static_cast<double>(in.move[2])};
  }
  tickInput.jump = in.jump;
  if (in.look[0] != 0.0f || in.look[1] != 0.0f) {
    schema::NativeGame2dVector lk;
    lk.x = static_cast<double>(in.look[0]);
    lk.y = static_cast<double>(in.look[1]);
    tickInput.look = lk;
  }
  for (const auto &action : in.actions) {
    tickInput.actions[action.name] = action.pressed;
  }
  return tickInput;
}

} // namespace

// --- SessionMatchSimulation ---

SessionMatchSimulation::SessionMatchSimulation(schema::NativeGameDocument document,
                                               std::uint32_t seed,
                                               std::string assetManifestDigestOverride)
    : buildIdentity_(Session::buildIdentity()),
      documentDigest_(sha256OfString(documentText(document, -1))),
      assetManifestDigest_(assetManifestDigestOverride.empty()
                               ? computeAssetManifestDigestFromDoc(document)
                               : std::move(assetManifestDigestOverride)),
      currentSceneId_(documentInitialScene(document)), dimension_(documentDimension(document)) {
  session_ = std::make_unique<Session>(std::move(document), seed);
  const auto insp = session_->inspectTyped();
  currentSceneId_ = insp.sceneId;
  currentTick_ = static_cast<std::uint32_t>(insp.tick);
}

SessionMatchSimulation::~SessionMatchSimulation() = default;

std::string SessionMatchSimulation::buildIdentity() const { return buildIdentity_; }

std::string SessionMatchSimulation::documentDigest() const { return documentDigest_; }

std::string SessionMatchSimulation::assetManifestDigest() const { return assetManifestDigest_; }

std::string SessionMatchSimulation::currentSceneId() const { return currentSceneId_; }

std::uint32_t SessionMatchSimulation::currentTick() const { return currentTick_; }

std::uint8_t SessionMatchSimulation::dimension() const { return dimension_; }

std::string SessionMatchSimulation::findEntityForSlot(std::uint16_t spawnSlot) const {
  const std::string candidate = "player_" + std::to_string(static_cast<unsigned>(spawnSlot) + 1u);
  const auto frame = session_->frameTyped();
  if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    for (const auto &e : f3->entities) {
      if (e.playerSpawn.has_value() && e.playerSpawn->slot == spawnSlot) {
        return e.id;
      }
    }
    for (const auto &e : f3->entities) {
      if (e.id == candidate) {
        return e.id;
      }
    }
    if (spawnSlot == 0) {
      for (const auto &e : f3->entities) {
        if (e.id == "player") {
          return e.id;
        }
      }
    }
  } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    for (const auto &e : f2->entities) {
      if (e.playerSpawn.has_value() && e.playerSpawn->slot == spawnSlot) {
        return e.id;
      }
    }
    for (const auto &e : f2->entities) {
      if (e.id == candidate) {
        return e.id;
      }
    }
    if (spawnSlot == 0) {
      for (const auto &e : f2->entities) {
        if (e.id == "player") {
          return e.id;
        }
      }
    }
  }
  return {};
}

void SessionMatchSimulation::onPlayerJoin(std::uint32_t playerId, std::uint16_t spawnSlot) {
  playerSlots_[playerId] = spawnSlot;
  const std::string entityId = findEntityForSlot(spawnSlot);
  if (!entityId.empty() && !entityOwners_.contains(entityId)) {
    playerEntities_[playerId] = entityId;
    entityOwners_[entityId] = playerId;
  }
}

void SessionMatchSimulation::onPlayerLeave(std::uint32_t playerId) {
  playerSlots_.erase(playerId);
  if (auto it = playerEntities_.find(playerId); it != playerEntities_.end()) {
    entityOwners_.erase(it->second);
    playerEntities_.erase(it);
  }
}

std::string SessionMatchSimulation::controlledEntityForPlayer(std::uint32_t playerId) const {
  if (auto it = playerEntities_.find(playerId); it != playerEntities_.end()) {
    return it->second;
  }
  return {};
}

ServerTickOutput SessionMatchSimulation::extractFrame(const schema::NativeFrame &frame,
                                                      bool sceneChanged) const {
  ServerTickOutput out;
  out.dimension = dimension_;
  out.sceneChanged = sceneChanged;

  auto resolveHandle = [&](const std::string &entityId) -> net::EntityHandleGen {
    auto it = entityHandles_.find(entityId);
    if (it != entityHandles_.end()) {
      return it->second;
    }
    net::EntityHandleGen hg{nextHandle_++, 1u};
    entityHandles_.emplace(entityId, hg);
    return hg;
  };

  if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    out.tick = static_cast<std::uint32_t>(f3->tick);
    out.score = f3->score;
    out.sceneId = f3->sceneId;
    out.entities.reserve(std::min(f3->entities.size(), net::kMaxEntitiesPerSnapshot));
    for (const auto &e : f3->entities) {
      if (out.entities.size() >= net::kMaxEntitiesPerSnapshot) {
        break;
      }
      net::ReplicatedEntity rep;
      const auto hg = resolveHandle(e.id);
      rep.handle = hg.handle;
      rep.generation = hg.generation;
      if (auto ownerIt = entityOwners_.find(e.id); ownerIt != entityOwners_.end()) {
        rep.ownerPlayerId = ownerIt->second;
      }
      rep.entityId = e.id.substr(0, net::kMaxStringBytes);

      const schema::NativeGameTransform *tr = &e.transform;
      if (auto wtIt = f3->worldTransforms.find(e.id); wtIt != f3->worldTransforms.end()) {
        tr = &wtIt->second;
      }
      rep.position = {static_cast<float>(tr->position[0]), static_cast<float>(tr->position[1]),
                      static_cast<float>(tr->position[2])};
      rep.rotation = {static_cast<float>(tr->rotation[0]), static_cast<float>(tr->rotation[1]),
                      static_cast<float>(tr->rotation[2]), static_cast<float>(tr->rotation[3])};
      rep.scale = {static_cast<float>(tr->scale[0]), static_cast<float>(tr->scale[1]),
                   static_cast<float>(tr->scale[2])};

      if (e.grounded.value_or(false)) {
        rep.entityFlags |= net::kEntityFlagGrounded;
      }
      if (e.velocity.has_value()) {
        rep.entityFlags |= net::kEntityFlagHasVelocity;
        rep.linearVelocity = {static_cast<float>((*e.velocity)[0]),
                              static_cast<float>((*e.velocity)[1]),
                              static_cast<float>((*e.velocity)[2])};
      }
      if (e.visual.has_value()) {
        if (const auto *model = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*e.visual)) {
          if (model->animation.has_value()) {
            rep.entityFlags |= net::kEntityFlagHasAnimation;
            rep.animation = "clip:" + std::to_string(*model->animation);
            rep.animationTime = static_cast<float>(model->animationTime.value_or(0.0));
          }
        }
      }
      out.entities.push_back(std::move(rep));
    }

    std::uint16_t ordinal = 0;
    for (const auto &ev : f3->events) {
      if (out.events.size() >= net::kMaxEventsPerSnapshot) {
        break;
      }
      out.events.push_back(toReplicatedEvent(ev, out.tick, ordinal++));
    }
  } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    out.tick = static_cast<std::uint32_t>(f2->tick);
    out.score = f2->score;
    out.sceneId = f2->sceneId;
    out.entities.reserve(std::min(f2->entities.size(), net::kMaxEntitiesPerSnapshot));
    for (const auto &e : f2->entities) {
      if (out.entities.size() >= net::kMaxEntitiesPerSnapshot) {
        break;
      }
      net::ReplicatedEntity rep;
      const auto hg = resolveHandle(e.id);
      rep.handle = hg.handle;
      rep.generation = hg.generation;
      if (auto ownerIt = entityOwners_.find(e.id); ownerIt != entityOwners_.end()) {
        rep.ownerPlayerId = ownerIt->second;
      }
      rep.entityId = e.id.substr(0, net::kMaxStringBytes);

      const schema::NativeGame2dTransform *tr = &e.transform;
      if (auto wtIt = f2->worldTransforms.find(e.id); wtIt != f2->worldTransforms.end()) {
        tr = &wtIt->second;
      }
      const double halfAngle = tr->rotation * 0.5;
      rep.position = {static_cast<float>(tr->x), static_cast<float>(tr->y), 0.0f};
      rep.rotation = {0.0f, 0.0f, static_cast<float>(std::sin(halfAngle)),
                      static_cast<float>(std::cos(halfAngle))};
      rep.scale = {static_cast<float>(tr->scaleX), static_cast<float>(tr->scaleY), 1.0f};

      if (e.grounded.value_or(false)) {
        rep.entityFlags |= net::kEntityFlagGrounded;
      }
      if (e.velocity.has_value()) {
        rep.entityFlags |= net::kEntityFlagHasVelocity;
        rep.linearVelocity = {static_cast<float>(e.velocity->x), static_cast<float>(e.velocity->y),
                              0.0f};
      }
      if (e.animation.has_value()) {
        rep.entityFlags |= net::kEntityFlagHasAnimation;
        rep.animation = e.animation->substr(0, net::kMaxStringBytes);
        rep.animationTime = static_cast<float>(e.animationTick.value_or(0)) / 60.0f;
      }
      out.entities.push_back(std::move(rep));
    }

    std::uint16_t ordinal = 0;
    for (const auto &ev : f2->events) {
      if (out.events.size() >= net::kMaxEventsPerSnapshot) {
        break;
      }
      out.events.push_back(toReplicatedEvent(ev, out.tick, ordinal++));
    }
  }
  return out;
}

ServerTickOutput SessionMatchSimulation::step(std::span<const ServerPlayerInput> inputs) {
  TickInput tickInput;
  if (!inputs.empty()) {
    tickInput = toSessionTickInput(inputs.front(), dimension_);
  }
  const std::string previousScene = currentSceneId_;
  const schema::NativeFrame frame = session_->stepTyped(tickInput);
  const auto insp = session_->inspectTyped();
  currentTick_ = static_cast<std::uint32_t>(insp.tick);
  const bool sceneChanged = (insp.sceneId != previousScene);
  currentSceneId_ = insp.sceneId;
  return extractFrame(frame, sceneChanged);
}

ServerTickOutput SessionMatchSimulation::captureBaseline() const {
  return extractFrame(session_->frameTyped(), false);
}

// --- MatchServer ---

MatchServer::MatchServer(MatchServerConfig config,
                         std::unique_ptr<IServerMatchSimulation> simulation,
                         net::INetworkTransport &transport)
    : config_(config), simulation_(std::move(simulation)), transport_(transport) {
  if (!simulation_) {
    throw Error("validation_error", "MatchServer requires a non-null simulation");
  }
  config_.maxPlayers = std::clamp<std::uint16_t>(
      config_.maxPlayers, 1u, static_cast<std::uint16_t>(net::kMaxPlayers));
  config_.tickRate = std::clamp<std::uint16_t>(config_.tickRate, 1u, 240u);
  config_.snapshotRate = std::clamp<std::uint16_t>(config_.snapshotRate, 1u, config_.tickRate);
  if (config_.maxInputQueuePerPeer == 0 ||
      config_.maxInputQueuePerPeer > net::kMaxPeerInputQueueDepth) {
    config_.maxInputQueuePerPeer = net::kMaxPeerInputQueueDepth;
  }
  if (config_.maxInputsPerSecondPerPeer == 0 ||
      config_.maxInputsPerSecondPerPeer > net::kMaxInputRatePerSecond) {
    config_.maxInputsPerSecondPerPeer = net::kMaxInputRatePerSecond;
  }
  snapshotIntervalTicks_ =
      std::max<std::uint32_t>(1u, static_cast<std::uint32_t>(config_.tickRate / config_.snapshotRate));
  currentTick_ = simulation_->currentTick();
  tokenPrngState_ ^= static_cast<std::uint64_t>(config_.seed) * 0x9E3779B97F4A7C15ULL;
}

MatchServer::~MatchServer() = default;

schema::NativeGameDocument MatchServer::loadDocumentFromFile(std::string_view filePath) {
  std::ifstream input(std::string(filePath), std::ios::binary);
  if (!input) {
    throw Error("io_error", "Cannot open game document file: " + std::string(filePath));
  }
  input.seekg(0, std::ios::end);
  const std::streamoff size = input.tellg();
  if (size <= 0 || static_cast<std::size_t>(size) > kMaxDocumentFileBytes) {
    throw Error("validation_error", "Game document file is empty or exceeds 16 MiB limit");
  }
  input.seekg(0, std::ios::beg);
  std::string text(static_cast<std::size_t>(size), '\0');
  if (!input.read(text.data(), size)) {
    throw Error("io_error", "Failed reading game document file");
  }
  return parseDocumentText(text);
}

std::string MatchServer::computeFileDigest(std::string_view filePath) {
  std::ifstream input(std::string(filePath), std::ios::binary);
  if (!input) {
    throw Error("io_error", "Cannot open file for digest: " + std::string(filePath));
  }
  input.seekg(0, std::ios::end);
  const std::streamoff size = input.tellg();
  if (size < 0 || static_cast<std::size_t>(size) > kMaxDocumentFileBytes) {
    throw Error("validation_error", "Manifest file exceeds 16 MiB limit");
  }
  input.seekg(0, std::ios::beg);
  std::vector<std::uint8_t> bytes(static_cast<std::size_t>(size));
  if (size > 0 && !input.read(reinterpret_cast<char *>(bytes.data()), size)) {
    throw Error("io_error", "Failed reading manifest file");
  }
  return assetDigest(bytes);
}

std::optional<std::uint16_t> MatchServer::allocateSpawnSlot() const noexcept {
  for (std::uint16_t slot = 0; slot < config_.maxPlayers; ++slot) {
    bool used = false;
    for (const auto &[pid, entry] : players_) {
      if (entry.spawnSlot == slot) {
        used = true;
        break;
      }
    }
    if (!used) {
      return slot;
    }
  }
  return std::nullopt;
}

std::string MatchServer::generateReconnectToken(std::uint32_t playerId) {
  const std::uint64_t a = splitMix64(tokenPrngState_);
  const std::uint64_t b = splitMix64(tokenPrngState_);
  char buf[48];
  std::snprintf(buf, sizeof(buf), "p%u-%016llx%016llx", playerId,
                static_cast<unsigned long long>(a), static_cast<unsigned long long>(b));
  return std::string(buf);
}

std::vector<net::ReplicatedPlayer> MatchServer::buildRosterView() const {
  std::vector<net::ReplicatedPlayer> roster;
  roster.reserve(players_.size());
  for (const auto &[pid, entry] : players_) {
    net::ReplicatedPlayer rp;
    rp.playerId = entry.playerId;
    rp.spawnSlot = entry.spawnSlot;
    rp.connectionState = entry.connectionState;
    rp.lastProcessedInputSeq = entry.lastProcessedInputSeq;
    rp.controlledEntityId = simulation_->controlledEntityForPlayer(entry.playerId);
    rp.playerScore = entry.playerScore;
    roster.push_back(std::move(rp));
  }
  return roster;
}

net::SnapshotBaselineMessage MatchServer::buildBaselineMessage(const ServerTickOutput &output,
                                                               std::uint64_t nowMs) {
  net::SnapshotBaselineMessage snap;
  snap.snapshotId = nextSnapshotId_++;
  snap.serverTick = output.tick;
  snap.serverTimeMs = nowMs;
  snap.dimension = output.dimension;
  snap.score = output.score;
  snap.sceneId = output.sceneId;
  snap.roster = buildRosterView();
  snap.entities = output.entities;
  snap.events = output.events;
  for (auto &ev : snap.events) {
    ev.epoch = matchEpoch_;
  }
  return snap;
}

bool MatchServer::sendPacket(PeerSession &peer, net::PacketChannel channel,
                             net::PacketPayload payload, std::uint32_t tick) {
  net::Packet pkt;
  pkt.header.flags = (channel == net::PacketChannel::ReplaceableState)
                         ? net::kPacketFlagReplaceable
                         : net::kPacketFlagReliable;
  pkt.header.matchEpoch = matchEpoch_;
  pkt.header.sequence = peer.nextServerSeq++;
  pkt.header.tick = tick;
  pkt.payload = std::move(payload);
  const auto bytes = net::encodePacket(pkt);
  return transport_.send(peer.connectionId, channel, bytes);
}

void MatchServer::sendJoinRejectAndClose(PeerSession &peer, net::JoinRejectReason reason,
                                         std::string_view message) {
  rejectedJoins_ += 1;
  net::JoinRejectMessage rej;
  rej.reason = reason;
  rej.message = std::string(message.substr(0, net::kMaxStringBytes));
  (void)sendPacket(peer, net::PacketChannel::ReliableOrdered, std::move(rej), currentTick_);
  const net::ConnectionId id = peer.connectionId;
  peers_.erase(id);
  transport_.disconnect(id, net::DisconnectReason::Kicked, message);
}

void MatchServer::sendProtocolError(PeerSession &peer, net::ProtocolErrorCode code,
                                    std::string_view message, bool disconnectPeer) {
  net::ErrorMessage err;
  err.code = code;
  err.message = std::string(message.substr(0, net::kMaxStringBytes));
  (void)sendPacket(peer, net::PacketChannel::ReliableOrdered, std::move(err), currentTick_);
  if (disconnectPeer) {
    const net::ConnectionId id = peer.connectionId;
    handlePeerDisconnected(id, net::DisconnectReason::ProtocolViolation, 0);
    transport_.disconnect(id, net::DisconnectReason::ProtocolViolation, message);
  }
}

void MatchServer::handleJoinRequest(PeerSession &peer, const net::JoinRequestMessage &req,
                                    std::uint64_t nowMs) {
  if (shuttingDown_) {
    sendJoinRejectAndClose(peer, net::JoinRejectReason::ServerShuttingDown,
                           "Server is shutting down");
    return;
  }
  if (peer.joined) {
    sendProtocolError(peer, net::ProtocolErrorCode::InvalidPayload,
                      "Duplicate JoinRequest on joined connection", true);
    return;
  }
  if (req.clientProtocolVersion != net::kProtocolVersion) {
    sendJoinRejectAndClose(peer, net::JoinRejectReason::ProtocolVersionMismatch,
                           "Unsupported NGMP protocol version");
    return;
  }
  if (req.buildIdentity != simulation_->buildIdentity()) {
    sendJoinRejectAndClose(peer, net::JoinRejectReason::BuildMismatch,
                           "Simulation build identity mismatch");
    return;
  }
  if (req.documentDigest != simulation_->documentDigest()) {
    sendJoinRejectAndClose(peer, net::JoinRejectReason::DocumentDigestMismatch,
                           "Document digest mismatch");
    return;
  }
  if (req.assetManifestDigest != simulation_->assetManifestDigest()) {
    sendJoinRejectAndClose(peer, net::JoinRejectReason::AssetManifestMismatch,
                           "Asset manifest digest mismatch");
    return;
  }

  PlayerRosterEntry *assigned = nullptr;

  // Handle reconnect attempt if requested.
  if (req.requestedPlayerId != 0 || !req.reconnectToken.empty()) {
    auto it = players_.find(req.requestedPlayerId);
    if (it == players_.end() || it->second.reconnectToken != req.reconnectToken ||
        it->second.connectionState != net::PlayerConnectionState::DisconnectedGrace) {
      sendJoinRejectAndClose(peer, net::JoinRejectReason::InvalidReconnectToken,
                             "Invalid or expired reconnect token");
      return;
    }
    it->second.connectionId = peer.connectionId;
    it->second.connectionState = net::PlayerConnectionState::Connected;
    it->second.disconnectDeadlineMs = 0;
    assigned = &it->second;
  } else {
    const auto slot = allocateSpawnSlot();
    if (!slot.has_value()) {
      sendJoinRejectAndClose(peer, net::JoinRejectReason::RoomFull, "Match room is full");
      return;
    }
    PlayerRosterEntry entry;
    entry.playerId = nextPlayerId_++;
    entry.spawnSlot = *slot;
    entry.connectionId = peer.connectionId;
    entry.connectionState = net::PlayerConnectionState::Connected;
    entry.reconnectToken = generateReconnectToken(entry.playerId);
    const auto [it, inserted] = players_.emplace(entry.playerId, std::move(entry));
    (void)inserted;
    assigned = &it->second;
    simulation_->onPlayerJoin(assigned->playerId, assigned->spawnSlot);
  }

  peer.joined = true;
  peer.playerId = assigned->playerId;
  peer.lastReceivedInputSeq = assigned->lastProcessedInputSeq;
  peer.rateWindowStartMs = nowMs;
  peer.inputsInCurrentWindow = 0;

  net::JoinAcceptMessage accept;
  accept.playerId = assigned->playerId;
  accept.spawnSlot = assigned->spawnSlot;
  accept.tickRate = config_.tickRate;
  accept.snapshotRate = config_.snapshotRate;
  accept.maxPlayers = config_.maxPlayers;
  accept.matchEpoch = matchEpoch_;
  accept.serverTick = currentTick_;
  accept.serverTimeMs = nowMs;
  accept.reconnectToken = assigned->reconnectToken;
  accept.sceneId = simulation_->currentSceneId();
  (void)sendPacket(peer, net::PacketChannel::ReliableOrdered, std::move(accept), currentTick_);

  // Immediately deliver an authoritative baseline snapshot upon join.
  const ServerTickOutput baselineOut = simulation_->captureBaseline();
  auto snap = buildBaselineMessage(baselineOut, nowMs);
  (void)sendPacket(peer, net::PacketChannel::ReplaceableState, std::move(snap), baselineOut.tick);
  snapshotsBroadcast_ += 1;
}

void MatchServer::handleInputFrame(PeerSession &peer, const net::InputFrameMessage &input,
                                   std::uint64_t nowMs) {
  if (!peer.joined) {
    sendProtocolError(peer, net::ProtocolErrorCode::UnauthorizedPlayer,
                      "InputFrame sent before JoinAccept", true);
    return;
  }
  if (input.playerId != peer.playerId) {
    sendProtocolError(peer, net::ProtocolErrorCode::UnauthorizedPlayer,
                      "InputFrame playerId does not match assigned player", true);
    return;
  }
  if (input.inputSeq == 0 || input.inputSeq <= peer.lastReceivedInputSeq) {
    // Reject duplicate or stale sequences explicitly without mutating state.
    sendProtocolError(peer, net::ProtocolErrorCode::InvalidPayload,
                      "Stale or duplicate inputSeq rejected", false);
    return;
  }

  // Sliding 1-second rate window per peer.
  if (nowMs >= peer.rateWindowStartMs + 1000u) {
    peer.rateWindowStartMs = nowMs;
    peer.inputsInCurrentWindow = 0;
  }
  peer.inputsInCurrentWindow += 1;
  if (peer.inputsInCurrentWindow > config_.maxInputsPerSecondPerPeer) {
    sendProtocolError(peer, net::ProtocolErrorCode::RateLimited,
                      "Input rate limit exceeded", false);
    return;
  }

  peer.lastReceivedInputSeq = input.inputSeq;

  ServerPlayerInput queued;
  queued.playerId = input.playerId;
  queued.inputSeq = input.inputSeq;
  queued.move = input.move;
  queued.look = input.look;
  queued.jump = (input.inputFlags & net::kInputFlagJump) != 0;
  queued.moveIs2D = (input.inputFlags & net::kInputFlagMoveIs2D) != 0;
  queued.actionsBitmask = input.actionsBitmask;
  queued.actions = input.actions;

  if (peer.inputQueue.size() >= config_.maxInputQueuePerPeer) {
    // Bounded queue: drop oldest unapplied input so memory stays strictly capped.
    peer.inputQueue.pop_front();
  }
  peer.inputQueue.push_back(std::move(queued));
}

void MatchServer::handlePacket(PeerSession &peer, const net::Packet &packet,
                               std::uint64_t nowMs) {
  std::visit(
      [&](const auto &msg) {
        using T = std::decay_t<decltype(msg)>;
        if constexpr (std::is_same_v<T, net::JoinRequestMessage>) {
          handleJoinRequest(peer, msg, nowMs);
        } else if constexpr (std::is_same_v<T, net::InputFrameMessage>) {
          handleInputFrame(peer, msg, nowMs);
        } else if constexpr (std::is_same_v<T, net::SnapshotAckMessage>) {
          if (peer.joined && msg.matchEpoch == matchEpoch_) {
            peer.lastAckedSnapshotId = std::max(peer.lastAckedSnapshotId, msg.snapshotId);
          }
        } else if constexpr (std::is_same_v<T, net::PingMessage>) {
          net::PongMessage pong;
          pong.clientSendMs = msg.clientSendMs;
          pong.serverTimeMs = nowMs;
          (void)sendPacket(peer, net::PacketChannel::ReliableOrdered, std::move(pong),
                           currentTick_);
        } else if constexpr (std::is_same_v<T, net::DisconnectMessage>) {
          const net::ConnectionId id = peer.connectionId;
          handlePeerDisconnected(id, msg.reason, nowMs);
          transport_.disconnect(id, msg.reason, msg.message);
        } else {
          sendProtocolError(peer, net::ProtocolErrorCode::InvalidPayload,
                            "Client sent server-only message type", true);
        }
      },
      packet.payload);
}

void MatchServer::handlePeerDisconnected(net::ConnectionId connectionId,
                                         net::DisconnectReason reason, std::uint64_t nowMs) {
  auto peerIt = peers_.find(connectionId);
  if (peerIt == peers_.end()) {
    return;
  }
  disconnectReasons_[reason] += 1;
  const bool wasJoined = peerIt->second.joined;
  const std::uint32_t playerId = peerIt->second.playerId;
  peers_.erase(peerIt);

  if (!wasJoined) {
    return;
  }
  auto playerIt = players_.find(playerId);
  if (playerIt == players_.end()) {
    return;
  }

  const bool allowReconnectGrace =
      !shuttingDown_ && config_.reconnectGraceMs > 0 &&
      (reason == net::DisconnectReason::Timeout || reason == net::DisconnectReason::TransportError);

  if (allowReconnectGrace) {
    playerIt->second.connectionId = net::kInvalidConnectionId;
    playerIt->second.connectionState = net::PlayerConnectionState::DisconnectedGrace;
    playerIt->second.disconnectDeadlineMs = nowMs + config_.reconnectGraceMs;
  } else {
    players_.erase(playerIt);
    simulation_->onPlayerLeave(playerId);
  }
}

void MatchServer::expireDisconnectedPlayers(std::uint64_t nowMs) {
  std::vector<std::uint32_t> expired;
  for (const auto &[pid, entry] : players_) {
    if (entry.connectionState == net::PlayerConnectionState::DisconnectedGrace &&
        nowMs >= entry.disconnectDeadlineMs) {
      expired.push_back(pid);
    }
  }
  for (std::uint32_t pid : expired) {
    players_.erase(pid);
    simulation_->onPlayerLeave(pid);
  }
}

void MatchServer::handleNetworkEvent(const net::NetworkEvent &ev, std::uint64_t nowMs) {
  switch (ev.kind) {
  case net::NetworkEventKind::Connected: {
    PeerSession peer;
    peer.connectionId = ev.connectionId;
    peer.rateWindowStartMs = nowMs;
    peers_.emplace(ev.connectionId, std::move(peer));
    break;
  }
  case net::NetworkEventKind::Disconnected:
    handlePeerDisconnected(ev.connectionId, ev.disconnectReason, nowMs);
    break;
  case net::NetworkEventKind::PacketReceived: {
    auto it = peers_.find(ev.connectionId);
    if (it == peers_.end()) {
      break;
    }
    const net::DecodeResult decoded = net::decodePacket(ev.payload);
    if (!decoded.packet.has_value()) {
      sendProtocolError(it->second, decoded.errorCode, decoded.errorMessage, true);
      break;
    }
    handlePacket(it->second, *decoded.packet, nowMs);
    break;
  }
  case net::NetworkEventKind::BackpressureWarning:
    break;
  }
}

void MatchServer::pollNetwork(std::uint64_t nowMs) {
  transport_.poll(nowMs);
  const auto events = transport_.drainEvents();
  for (const auto &ev : events) {
    handleNetworkEvent(ev, nowMs);
  }
  expireDisconnectedPlayers(nowMs);
}

void MatchServer::recordTickDuration(double tickMs) {
  tickCount_ += 1;
  tickSumMs_ += tickMs;
  tickMaxMs_ = std::max(tickMaxMs_, tickMs);
  const double tickBudgetMs = 1000.0 / static_cast<double>(config_.tickRate);
  if (tickMs > tickBudgetMs) {
    overloadTicks_ += 1;
  }
  if (recentTickMs_.size() >= kMaxTickSamples) {
    recentTickMs_.pop_front();
  }
  recentTickMs_.push_back(tickMs);
}

TickStepStatus MatchServer::stepOnce(std::uint64_t nowMs) {
  using Clock = std::chrono::steady_clock;
  const auto startTime = Clock::now();

  pollNetwork(nowMs);

  // Drain at most one input per active player, deterministically ordered by playerId.
  std::vector<ServerPlayerInput> tickInputs;
  tickInputs.reserve(players_.size());
  for (auto &[pid, entry] : players_) {
    if (entry.connectionState != net::PlayerConnectionState::Connected) {
      continue;
    }
    auto peerIt = peers_.find(entry.connectionId);
    if (peerIt != peers_.end() && !peerIt->second.inputQueue.empty()) {
      tickInputs.push_back(std::move(peerIt->second.inputQueue.front()));
      peerIt->second.inputQueue.pop_front();
    }
  }

  TickStepStatus status;
  status.matchEpoch = matchEpoch_;
  status.tick = currentTick_;

  ServerTickOutput tickOut;
  try {
    tickOut = simulation_->step(tickInputs);
  } catch (const std::exception &ex) {
    const double ms = std::chrono::duration<double, std::milli>(Clock::now() - startTime).count();
    failedTicks_ += 1;
    recordTickDuration(ms);
    status.succeeded = false;
    status.snapshotPublished = false;
    status.tickMs = ms;
    status.errorMessage = ex.what();
    // Critical contract: a failed tick publishes NOTHING (no snapshots, no acks, no events).
    return status;
  } catch (...) {
    const double ms = std::chrono::duration<double, std::milli>(Clock::now() - startTime).count();
    failedTicks_ += 1;
    recordTickDuration(ms);
    status.succeeded = false;
    status.snapshotPublished = false;
    status.tickMs = ms;
    status.errorMessage = "Unknown simulation error";
    return status;
  }

  currentTick_ = tickOut.tick;
  status.tick = currentTick_;

  // Acknowledge processed inputs on committed tick.
  for (const auto &in : tickInputs) {
    auto playerIt = players_.find(in.playerId);
    if (playerIt == players_.end()) {
      continue;
    }
    playerIt->second.lastProcessedInputSeq = in.inputSeq;
    auto peerIt = peers_.find(playerIt->second.connectionId);
    if (peerIt != peers_.end() && peerIt->second.joined) {
      net::InputAckMessage ack;
      ack.playerId = in.playerId;
      ack.ackedInputSeq = in.inputSeq;
      ack.serverTick = currentTick_;
      (void)sendPacket(peerIt->second, net::PacketChannel::ReliableOrdered, std::move(ack),
                       currentTick_);
    }
  }

  // Handle scene transition by incrementing matchEpoch and sending reliable transition + baseline.
  if (tickOut.sceneChanged) {
    matchEpoch_ += 1;
    status.sceneTransitioned = true;
    status.matchEpoch = matchEpoch_;

    std::vector<net::ConnectionId> joinedConns;
    for (const auto &[cid, p] : peers_) {
      if (p.joined) {
        joinedConns.push_back(cid);
      }
    }
    for (net::ConnectionId cid : joinedConns) {
      auto peerIt = peers_.find(cid);
      if (peerIt == peers_.end()) {
        continue;
      }
      net::SceneTransitionMessage tr;
      tr.newEpoch = matchEpoch_;
      tr.serverTick = currentTick_;
      tr.sceneId = tickOut.sceneId;
      (void)sendPacket(peerIt->second, net::PacketChannel::ReliableOrdered, std::move(tr),
                       currentTick_);
    }
  }

  ticksSinceSnapshot_ += 1;
  const bool shouldBroadcastSnapshot =
      tickOut.sceneChanged || ticksSinceSnapshot_ >= snapshotIntervalTicks_;
  if (shouldBroadcastSnapshot) {
    ticksSinceSnapshot_ = 0;
    const net::SnapshotBaselineMessage baseline = buildBaselineMessage(tickOut, nowMs);
    std::vector<net::ConnectionId> joinedConns;
    joinedConns.reserve(peers_.size());
    for (const auto &[cid, p] : peers_) {
      if (p.joined) {
        joinedConns.push_back(cid);
      }
    }
    for (net::ConnectionId cid : joinedConns) {
      auto peerIt = peers_.find(cid);
      if (peerIt == peers_.end()) {
        continue;
      }
      (void)sendPacket(peerIt->second, net::PacketChannel::ReplaceableState, baseline,
                       currentTick_);
    }
    if (!joinedConns.empty()) {
      snapshotsBroadcast_ += 1;
      status.snapshotPublished = true;
    }
  }

  const double ms = std::chrono::duration<double, std::milli>(Clock::now() - startTime).count();
  recordTickDuration(ms);
  status.tickMs = ms;
  return status;
}

void MatchServer::shutdown(std::uint64_t nowMs) {
  shuttingDown_ = true;
  std::vector<net::ConnectionId> conns;
  conns.reserve(peers_.size());
  for (const auto &[cid, p] : peers_) {
    conns.push_back(cid);
  }
  for (net::ConnectionId cid : conns) {
    auto it = peers_.find(cid);
    if (it != peers_.end()) {
      net::DisconnectMessage msg;
      msg.reason = net::DisconnectReason::ServerShutdown;
      msg.message = "Server shutting down";
      (void)sendPacket(it->second, net::PacketChannel::ReliableOrdered, std::move(msg),
                       currentTick_);
      handlePeerDisconnected(cid, net::DisconnectReason::ServerShutdown, nowMs);
      transport_.disconnect(cid, net::DisconnectReason::ServerShutdown, "Server shutting down");
    }
  }
}

MatchServerTelemetry MatchServer::telemetry() const {
  MatchServerTelemetry t;
  t.tickCount = tickCount_;
  t.failedTicks = failedTicks_;
  t.overloadTicks = overloadTicks_;
  t.tickMaxMs = tickMaxMs_;
  if (tickCount_ > 0) {
    t.tickAvgMs = tickSumMs_ / static_cast<double>(tickCount_);
  }
  if (!recentTickMs_.empty()) {
    std::vector<double> sorted(recentTickMs_.begin(), recentTickMs_.end());
    std::sort(sorted.begin(), sorted.end());
    t.tickP95Ms = percentileNearestRank(sorted, 0.95);
    t.tickP99Ms = percentileNearestRank(sorted, 0.99);
  }
  const auto netStats = transport_.stats();
  t.activePeers = peers_.size();
  t.activePlayers = players_.size();
  t.maxQueueBytes = netStats.maxPeerQueueBytes;
  t.bytesSent = netStats.bytesSent;
  t.bytesReceived = netStats.bytesReceived;
  t.snapshotsBroadcast = snapshotsBroadcast_;
  t.rejectedJoins = rejectedJoins_;
  t.disconnectReasons = disconnectReasons_;
  return t;
}

std::string MatchServer::formatTelemetryLine() const {
  const auto t = telemetry();
  std::ostringstream oss;
  oss << std::fixed << std::setprecision(3);
  oss << "telemetry tickCount=" << t.tickCount << " failedTicks=" << t.failedTicks
      << " overloadTicks=" << t.overloadTicks << " tickAvgMs=" << t.tickAvgMs
      << " tickP95Ms=" << t.tickP95Ms << " tickP99Ms=" << t.tickP99Ms
      << " tickMaxMs=" << t.tickMaxMs << " activePeers=" << t.activePeers
      << " activePlayers=" << t.activePlayers << " maxQueueBytes=" << t.maxQueueBytes
      << " bytesSent=" << t.bytesSent << " bytesReceived=" << t.bytesReceived
      << " snapshotsBroadcast=" << t.snapshotsBroadcast << " rejectedJoins=" << t.rejectedJoins;
  if (!t.disconnectReasons.empty()) {
    oss << " disconnectReasons=";
    bool first = true;
    for (const auto &[reason, count] : t.disconnectReasons) {
      if (!first) {
        oss << ',';
      }
      first = false;
      oss << net::disconnectReasonName(reason) << ':' << count;
    }
  }
  return oss.str();
}

} // namespace nodetool::game::server
