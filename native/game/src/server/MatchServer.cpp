#include "server/MatchServer.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/Session.h"
#include "document/Document.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <numeric>
#include <set>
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

std::uint16_t documentMaxPlayersLimit(const schema::NativeGameDocument &doc) noexcept {
  const std::optional<schema::NativeGameMultiplayerConfig> *mp = nullptr;
  if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    mp = &d3->multiplayer;
  } else if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    mp = &d2->multiplayer;
  }
  if (mp != nullptr && mp->has_value()) {
    return static_cast<std::uint16_t>(
        std::clamp<std::int64_t>((*mp)->maxPlayers, 1, static_cast<std::int64_t>(net::kMaxPlayers)));
  }
  return 4u;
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

// Strict JSON-free scalar parser for declared OpaqueJson entity property values.
std::optional<net::ReplicatedProp>
parseDeclaredProp(const schema::NativeGameReplicationProperty &decl,
                  const schema::OpaqueJson &rawVal) {
  std::string_view s = rawVal.raw;
  while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\n' || s.front() == '\r')) {
    s.remove_prefix(1);
  }
  while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\n' || s.back() == '\r')) {
    s.remove_suffix(1);
  }
  if (s.empty() || s == "null") {
    return std::nullopt;
  }

  net::ReplicatedProp out;
  out.key = decl.key.substr(0, net::kMaxStringBytes);

  switch (decl.valueType) {
  case schema::NativeGameReplicationPropertyValueType::Bool:
    out.kind = net::ReplicatedPropKind::Bool;
    if (s == "true") {
      out.boolValue = true;
      return out;
    }
    if (s == "false") {
      out.boolValue = false;
      return out;
    }
    return std::nullopt;

  case schema::NativeGameReplicationPropertyValueType::Number: {
    out.kind = net::ReplicatedPropKind::Number;
    std::string tmp(s);
    char *end = nullptr;
    const double val = std::strtod(tmp.c_str(), &end);
    if (end == tmp.c_str() || *end != '\0' || !std::isfinite(val)) {
      return std::nullopt;
    }
    out.numberValue = val;
    return out;
  }

  case schema::NativeGameReplicationPropertyValueType::String: {
    out.kind = net::ReplicatedPropKind::String;
    if (s.size() < 2 || s.front() != '"' || s.back() != '"') {
      return std::nullopt;
    }
    std::string unescaped;
    unescaped.reserve(s.size() - 2);
    for (std::size_t i = 1; i + 1 < s.size(); ++i) {
      if (s[i] == '\\' && i + 2 < s.size()) {
        ++i;
        switch (s[i]) {
        case '"':
          unescaped.push_back('"');
          break;
        case '\\':
          unescaped.push_back('\\');
          break;
        case '/':
          unescaped.push_back('/');
          break;
        case 'n':
          unescaped.push_back('\n');
          break;
        case 'r':
          unescaped.push_back('\r');
          break;
        case 't':
          unescaped.push_back('\t');
          break;
        default:
          unescaped.push_back(s[i]);
          break;
        }
      } else {
        unescaped.push_back(s[i]);
      }
    }
    std::size_t maxLen = net::kMaxStringBytes;
    if (decl.maxBytes.has_value() && *decl.maxBytes > 0) {
      maxLen = std::min<std::size_t>(maxLen, static_cast<std::size_t>(*decl.maxBytes));
    }
    out.stringValue = unescaped.substr(0, maxLen);
    return out;
  }
  }
  return std::nullopt;
}

const ScriptValue *field(const ScriptValue *value, std::string_view key) {
  if (!value || !value->isObject()) {
    return nullptr;
  }
  const auto &fields = std::get<ScriptObject>(value->data);
  const auto it = fields.find(key);
  return it == fields.end() ? nullptr : &it->second;
}

std::vector<replication::AuthoritativeProp>
extractDeclaredProps(const std::optional<schema::NativeGameReplication> &repSpec,
                     const std::map<std::string, schema::OpaqueJson> &props,
                     const ScriptValue *published) {
  std::vector<replication::AuthoritativeProp> out;
  if (!repSpec.has_value() || !repSpec->properties.has_value()) {
    return out;
  }
  for (const auto &decl : *repSpec->properties) {
    if (out.size() >= net::kMaxEntityProps) {
      break;
    }
    replication::AuthoritativeProp ap;
    const auto *value = field(published, decl.key);
    if (decl.valueType == schema::NativeGameReplicationPropertyValueType::Number && value &&
        value->isNumber() && std::isfinite(value->asDouble())) {
      ap.prop.key = decl.key.substr(0, net::kMaxStringBytes);
      ap.prop.kind = net::ReplicatedPropKind::Number;
      ap.prop.numberValue = value->asDouble();
    } else {
      const auto it = props.find(decl.key);
      if (it == props.end()) {
        continue;
      }
      auto parsed = parseDeclaredProp(decl, it->second);
      if (!parsed) {
        continue;
      }
      ap.prop = std::move(*parsed);
    }
    ap.audience = (decl.audience == schema::NativeGameReplicationPropertyAudience::Owner)
                      ? replication::PropAudience::Owner
                      : replication::PropAudience::All;
    out.push_back(std::move(ap));
  }
  return out;
}

net::ReplicatedEvent toReplicatedEvent(const schema::NativeGameEvent &ev, std::uint32_t tick,
                                       std::uint16_t ordinal) {
  net::ReplicatedEvent repEv;
  repEv.epoch = 0; // Stamped with active matchEpoch by ServerReplicator.
  repEv.tick = tick;
  repEv.ordinal = ordinal;
  repEv.persistent = false;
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

std::optional<net::ReplicatedEvent>
toReplicatedPresentationEvent(const schema::NativePresentationEvent &ev, std::uint32_t tick,
                              std::uint16_t ordinal, bool persistent) {
  net::ReplicatedEvent repEv;
  repEv.epoch = 0;
  repEv.tick = tick;
  repEv.ordinal = ordinal;
  repEv.persistent = persistent;
  bool valid = false;
  std::visit(
      [&](const auto &v) {
        using T = std::decay_t<decltype(v)>;
        if constexpr (std::is_same_v<T, schema::NativePresentationEventOption1>) {
          repEv.kind = v.music ? "music" : "playAudio";
          if (v.entityId.has_value()) {
            repEv.entityId = v.entityId->substr(0, net::kMaxStringBytes);
          }
          repEv.detail = v.assetId.substr(0, net::kMaxStringBytes);
          valid = true;
        } else if constexpr (std::is_same_v<T, schema::NativePresentationEventOption2>) {
          repEv.kind = "stopAudio";
          if (v.entityId.has_value()) {
            repEv.entityId = v.entityId->substr(0, net::kMaxStringBytes);
          }
          repEv.detail = v.voiceId.substr(0, net::kMaxStringBytes);
          valid = true;
        }
      },
      ev);
  if (!valid) {
    return std::nullopt;
  }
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
      currentSceneId_(documentInitialScene(document)), dimension_(documentDimension(document)),
      maxPlayersLimit_(documentMaxPlayersLimit(document)) {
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

std::uint32_t SessionMatchSimulation::matchEpoch() const { return session_->matchEpoch(); }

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

void SessionMatchSimulation::bindFallbackSlotEntities() {
  for (const auto &[serverPid, sessionPid] : serverToSessionPlayer_) {
    const auto &roster = session_->roster();
    const auto rIt = roster.find(sessionPid);
    if (rIt == roster.end() || !rIt->second.controlledEntityId.empty()) {
      continue;
    }
    const auto slotIt = playerSlots_.find(serverPid);
    if (slotIt == playerSlots_.end()) {
      continue;
    }
    const std::string fallback = findEntityForSlot(slotIt->second);
    if (!fallback.empty() && !session_->ownerOfEntity(fallback).has_value()) {
      session_->setEntityOwner(fallback, sessionPid);
    }
  }
}

void SessionMatchSimulation::onPlayerJoin(std::uint32_t playerId, std::uint16_t spawnSlot) {
  const PlayerId sessionPid = session_->joinPlayer(static_cast<std::uint32_t>(spawnSlot));
  playerSlots_[playerId] = spawnSlot;
  serverToSessionPlayer_[playerId] = sessionPid;
  sessionToServerPlayer_[sessionPid] = playerId;

  const auto &roster = session_->roster();
  const auto rIt = roster.find(sessionPid);
  if (rIt != roster.end() && rIt->second.controlledEntityId.empty()) {
    const std::string fallback = findEntityForSlot(spawnSlot);
    if (!fallback.empty() && !session_->ownerOfEntity(fallback).has_value()) {
      session_->setEntityOwner(fallback, sessionPid);
    }
  }
}

void SessionMatchSimulation::onPlayerDisconnect(std::uint32_t playerId) {
  const auto it = serverToSessionPlayer_.find(playerId);
  if (it == serverToSessionPlayer_.end()) {
    return;
  }
  const PlayerId sessionPid = it->second;
  if (session_->roster().contains(sessionPid)) {
    session_->disconnectPlayer(sessionPid);
  }
}

void SessionMatchSimulation::onPlayerResume(std::uint32_t playerId) {
  const auto it = serverToSessionPlayer_.find(playerId);
  if (it == serverToSessionPlayer_.end()) {
    return;
  }
  const PlayerId sessionPid = it->second;
  const auto &roster = session_->roster();
  const auto rIt = roster.find(sessionPid);
  if (rIt != roster.end() && rIt->second.connectionState == PlayerConnectionState::DisconnectedGrace) {
    session_->resumePlayer(sessionPid);
  }
}

std::vector<std::uint32_t> SessionMatchSimulation::expireDisconnectedPlayers() {
  const auto expiredSessionIds = session_->expireDisconnectedPlayers();
  std::vector<std::uint32_t> expiredServerIds;
  expiredServerIds.reserve(expiredSessionIds.size());
  for (PlayerId sessionPid : expiredSessionIds) {
    const auto it = sessionToServerPlayer_.find(sessionPid);
    if (it != sessionToServerPlayer_.end()) {
      const std::uint32_t serverPid = it->second;
      expiredServerIds.push_back(serverPid);
      playerSlots_.erase(serverPid);
      serverToSessionPlayer_.erase(serverPid);
      sessionToServerPlayer_.erase(it);
      leaveCallbackCount_ += 1;
    }
  }
  return expiredServerIds;
}

void SessionMatchSimulation::onPlayerLeave(std::uint32_t playerId) {
  const auto it = serverToSessionPlayer_.find(playerId);
  if (it == serverToSessionPlayer_.end()) {
    playerSlots_.erase(playerId);
    return;
  }
  const PlayerId sessionPid = it->second;
  playerSlots_.erase(playerId);
  serverToSessionPlayer_.erase(it);
  sessionToServerPlayer_.erase(sessionPid);
  leaveCallbackCount_ += 1;

  if (!session_->roster().contains(sessionPid)) {
    return;
  }

  // First try tick-based natural expiration if already past grace deadline.
  (void)session_->expireDisconnectedPlayers();
  if (!session_->roster().contains(sessionPid)) {
    return;
  }

  // Forced clean leave or wall-clock expiry ahead of tick counter: remove player from Session
  // roster cleanly so the slot is freed immediately and Luau receives one Leave event.
  SessionSnapshot snap = session_->snapshotTyped();
  if (const auto rIt = snap.roster.find(sessionPid); rIt != snap.roster.end()) {
    PlayerLifecycleEvent leaveEv{
        PlayerLifecycleEventKind::Leave,
        rIt->second.playerId,
        rIt->second.spawnSlot,
        rIt->second.controlledEntityId,
        rIt->second.team,
    };
    snap.roster.erase(rIt);
    for (auto ownIt = snap.entityOwners.begin(); ownIt != snap.entityOwners.end();) {
      if (ownIt->second == sessionPid) {
        ownIt = snap.entityOwners.erase(ownIt);
      } else {
        ++ownIt;
      }
    }
    snap.pendingPlayerEvents.push_back(std::move(leaveEv));
    session_->restoreTyped(snap);
  }
}

std::string SessionMatchSimulation::controlledEntityForPlayer(std::uint32_t playerId) const {
  const auto it = serverToSessionPlayer_.find(playerId);
  if (it == serverToSessionPlayer_.end()) {
    return {};
  }
  const auto &roster = session_->roster();
  const auto rIt = roster.find(it->second);
  if (rIt == roster.end()) {
    return {};
  }
  return rIt->second.controlledEntityId;
}

double SessionMatchSimulation::scoreForPlayer(std::uint32_t playerId) const {
  const auto it = serverToSessionPlayer_.find(playerId);
  if (it == serverToSessionPlayer_.end()) {
    return 0.0;
  }
  const auto &roster = session_->roster();
  const auto rIt = roster.find(it->second);
  if (rIt == roster.end()) {
    return 0.0;
  }
  return rIt->second.playerScore;
}

ServerTickOutput SessionMatchSimulation::extractFrame(const schema::NativeFrame &frame,
                                                      bool sceneChanged) const {
  ServerTickOutput out;
  out.dimension = dimension_;
  out.sceneChanged = sceneChanged;
  // A match director can publish dynamic numbers by entity ID. Only declared
  // properties cross the wire, with the same audience as authored values.
  const auto director = session_->behaviorState("match", "replication");
  const auto *published = field(director.get(), "replicated");

  auto resolveOwnerServerId = [&](std::string_view entityId) -> std::uint32_t {
    const auto sessionOwner = session_->ownerOfEntity(entityId);
    if (!sessionOwner.has_value()) {
      return 0u;
    }
    const auto it = sessionToServerPlayer_.find(*sessionOwner);
    return (it != sessionToServerPlayer_.end()) ? it->second : 0u;
  };

  if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    out.tick = static_cast<std::uint32_t>(f3->tick);
    out.score = f3->score;
    out.sceneId = f3->sceneId;

    // Collect moving kinematic platforms so grounded characters can publish their platform velocity.
    struct KinematicPlatform {
      std::array<float, 3> pos;
      std::array<float, 3> halfExtents;
      std::array<float, 3> vel;
    };
    std::vector<KinematicPlatform> platforms;
    for (const auto &e : f3->entities) {
      if (e.body.has_value() && e.body->type == schema::NativeGameBodyType::Kinematic &&
          e.velocity.has_value() && e.collider.has_value()) {
        if (const auto *box = std::get_if<schema::NativeGameColliderOption0>(&*e.collider);
            box && box->shape == schema::NativeGameColliderOption0Shape::Box) {
          const schema::NativeGameTransform *tr = &e.transform;
          if (auto wtIt = f3->worldTransforms.find(e.id); wtIt != f3->worldTransforms.end()) {
            tr = &wtIt->second;
          }
          platforms.push_back(KinematicPlatform{
              {static_cast<float>(tr->position[0]), static_cast<float>(tr->position[1]),
               static_cast<float>(tr->position[2])},
              {static_cast<float>(box->halfExtents[0]), static_cast<float>(box->halfExtents[1]),
               static_cast<float>(box->halfExtents[2])},
              {static_cast<float>((*e.velocity)[0]), static_cast<float>((*e.velocity)[1]),
               static_cast<float>((*e.velocity)[2])},
          });
        }
      }
    }

    out.authoritativeEntities.reserve(std::min(f3->entities.size(), net::kMaxEntitiesPerSnapshot));
    for (const auto &e : f3->entities) {
      if (out.authoritativeEntities.size() >= net::kMaxEntitiesPerSnapshot) {
        break;
      }
      if (e.replication.has_value() && e.replication->replicated.has_value() &&
          !*e.replication->replicated) {
        continue;
      }

      replication::AuthoritativeEntityState rep;
      rep.ownerPlayerId = resolveOwnerServerId(e.id);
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

      const bool grounded = e.grounded.value_or(false);
      if (grounded) {
        rep.entityFlags |= net::kEntityFlagGrounded;
      }
      float linSpeedSq = 0.0f;
      if (e.velocity.has_value()) {
        rep.entityFlags |= net::kEntityFlagHasVelocity;
        rep.linearVelocity = {static_cast<float>((*e.velocity)[0]),
                              static_cast<float>((*e.velocity)[1]),
                              static_cast<float>((*e.velocity)[2])};
        linSpeedSq = rep.linearVelocity[0] * rep.linearVelocity[0] +
                     rep.linearVelocity[1] * rep.linearVelocity[1] +
                     rep.linearVelocity[2] * rep.linearVelocity[2];
      }
      float angSpeedSq = 0.0f;
      if (e.body.has_value() && e.body->type != schema::NativeGameBodyType::Static) {
        const auto liveAngVel = session_->angularVelocityTyped(e.id);
        const auto &angVel = liveAngVel.has_value() ? liveAngVel : e.body->angularVelocity;
        if (angVel.has_value()) {
          rep.angularVelocity = {static_cast<float>((*angVel)[0]),
                                 static_cast<float>((*angVel)[1]),
                                 static_cast<float>((*angVel)[2])};
          angSpeedSq = rep.angularVelocity[0] * rep.angularVelocity[0] +
                       rep.angularVelocity[1] * rep.angularVelocity[1] +
                       rep.angularVelocity[2] * rep.angularVelocity[2];
          if (angSpeedSq > 1e-10f) {
            rep.entityFlags |= net::kEntityFlagHasAngularVelocity;
          }
        }
      }
      if (e.body.has_value() && e.body->type == schema::NativeGameBodyType::Dynamic &&
          linSpeedSq < 1e-6f && angSpeedSq < 1e-6f) {
        rep.entityFlags |= net::kEntityFlagSleeping;
      }

      if (e.character.has_value()) {
        rep.entityFlags |= net::kEntityFlagHasMotorState;
        if (grounded) {
          for (const auto &plat : platforms) {
            const float dx = std::fabs(rep.position[0] - plat.pos[0]);
            const float dz = std::fabs(rep.position[2] - plat.pos[2]);
            const float topY = plat.pos[1] + plat.halfExtents[1];
            if (dx <= plat.halfExtents[0] + 0.5f && dz <= plat.halfExtents[2] + 0.5f &&
                rep.position[1] >= topY - 0.25f && rep.position[1] <= topY + 2.0f) {
              rep.platformVelocity = plat.vel;
              break;
            }
          }
        }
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

      rep.props = extractDeclaredProps(e.replication, e.props, field(published, e.id));
      out.authoritativeEntities.push_back(std::move(rep));
    }

    std::uint16_t ordinal = 0;
    for (const auto &ev : f3->events) {
      if (out.events.size() >= replication::ServerReplicator::kMaxBufferedEventsPerTick) {
        break;
      }
      out.events.push_back(toReplicatedEvent(ev, out.tick, ordinal++));
    }
    for (const auto &pe : f3->presentationEvents) {
      if (out.events.size() >= replication::ServerReplicator::kMaxBufferedEventsPerTick) {
        break;
      }
      if (auto repEv = toReplicatedPresentationEvent(pe, out.tick, ordinal++, false);
          repEv.has_value()) {
        out.events.push_back(std::move(*repEv));
      }
    }
    std::uint16_t musicOrd = 0;
    for (const auto &m : f3->music) {
      if (out.persistentEffects.size() >= net::kMaxEventsPerSnapshot) {
        break;
      }
      if (auto repEv = toReplicatedPresentationEvent(m, out.tick, musicOrd++, true);
          repEv.has_value()) {
        out.persistentEffects.push_back(std::move(*repEv));
      }
    }
  } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    out.tick = static_cast<std::uint32_t>(f2->tick);
    out.score = f2->score;
    out.sceneId = f2->sceneId;
    out.authoritativeEntities.reserve(std::min(f2->entities.size(), net::kMaxEntitiesPerSnapshot));
    for (const auto &e : f2->entities) {
      if (out.authoritativeEntities.size() >= net::kMaxEntitiesPerSnapshot) {
        break;
      }
      if (e.replication.has_value() && e.replication->replicated.has_value() &&
          !*e.replication->replicated) {
        continue;
      }
      replication::AuthoritativeEntityState rep;
      rep.ownerPlayerId = resolveOwnerServerId(e.id);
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
      rep.props = extractDeclaredProps(e.replication, e.props, field(published, e.id));
      out.authoritativeEntities.push_back(std::move(rep));
    }

    std::uint16_t ordinal = 0;
    for (const auto &ev : f2->events) {
      if (out.events.size() >= replication::ServerReplicator::kMaxBufferedEventsPerTick) {
        break;
      }
      out.events.push_back(toReplicatedEvent(ev, out.tick, ordinal++));
    }
    for (const auto &pe : f2->presentationEvents) {
      if (out.events.size() >= replication::ServerReplicator::kMaxBufferedEventsPerTick) {
        break;
      }
      if (auto repEv = toReplicatedPresentationEvent(pe, out.tick, ordinal++, false);
          repEv.has_value()) {
        out.events.push_back(std::move(*repEv));
      }
    }
    std::uint16_t musicOrd = 0;
    for (const auto &m : f2->music) {
      if (out.persistentEffects.size() >= net::kMaxEventsPerSnapshot) {
        break;
      }
      if (auto repEv = toReplicatedPresentationEvent(m, out.tick, musicOrd++, true);
          repEv.has_value()) {
        out.persistentEffects.push_back(std::move(*repEv));
      }
    }
  }
  return out;
}

ServerTickOutput SessionMatchSimulation::step(std::span<const ServerPlayerInput> inputs) {
  MultiplayerTickInput multi;
  multi.headlessServerMode = true;
  multi.players.reserve(inputs.size());
  for (const auto &in : inputs) {
    const auto it = serverToSessionPlayer_.find(in.playerId);
    if (it == serverToSessionPlayer_.end()) {
      continue;
    }
    PlayerInputFrame pf;
    pf.playerId = it->second;
    pf.sequence = in.inputSeq;
    pf.input = toSessionTickInput(in, dimension_);
    multi.players.push_back(std::move(pf));
  }

  const std::uint32_t previousEpoch = session_->matchEpoch();
  const std::string previousScene = currentSceneId_;
  const schema::NativeFrame frame = session_->stepMultiplayerTyped(multi);
  const auto insp = session_->inspectTyped();
  currentTick_ = static_cast<std::uint32_t>(insp.tick);
  const bool sceneChanged =
      (session_->matchEpoch() != previousEpoch) || (insp.sceneId != previousScene);
  currentSceneId_ = insp.sceneId;
  if (sceneChanged) {
    bindFallbackSlotEntities();
  }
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
  if (config_.maxPlayers < 1u ||
      config_.maxPlayers > static_cast<std::uint16_t>(net::kMaxPlayers)) {
    throw Error("validation_error",
                "MatchServerConfig::maxPlayers must be between 1 and " +
                    std::to_string(net::kMaxPlayers));
  }
  if (const auto simMaxPlayers = simulation_->maxPlayersLimit();
      simMaxPlayers.has_value() && config_.maxPlayers > *simMaxPlayers) {
    throw Error("validation_error",
                "MatchServerConfig::maxPlayers (" + std::to_string(config_.maxPlayers) +
                    ") exceeds simulation player capacity (" + std::to_string(*simMaxPlayers) +
                    ")");
  }
  if (config_.tickRate < 1u || config_.tickRate > 240u) {
    throw Error("validation_error", "MatchServerConfig::tickRate must be between 1 and 240 Hz");
  }
  if (const auto fixedRate = simulation_->fixedTickRate();
      fixedRate.has_value() && config_.tickRate != *fixedRate) {
    throw Error("validation_error",
                "MatchServerConfig::tickRate (" + std::to_string(config_.tickRate) +
                    " Hz) does not match simulation fixed tick rate (" +
                    std::to_string(*fixedRate) + " Hz)");
  }
  if (config_.snapshotRate < 1u || config_.snapshotRate > config_.tickRate) {
    throw Error("validation_error",
                "MatchServerConfig::snapshotRate (" + std::to_string(config_.snapshotRate) +
                    " Hz) must be between 1 and tickRate (" + std::to_string(config_.tickRate) +
                    " Hz)");
  }
  if (config_.maxInputQueuePerPeer == 0 ||
      config_.maxInputQueuePerPeer > net::kMaxPeerInputQueueDepth) {
    config_.maxInputQueuePerPeer = net::kMaxPeerInputQueueDepth;
  }
  if (config_.maxInputsPerSecondPerPeer == 0 ||
      config_.maxInputsPerSecondPerPeer > net::kMaxInputRatePerSecond) {
    config_.maxInputsPerSecondPerPeer = net::kMaxInputRatePerSecond;
  }
  snapshotAccumulator_ = 0;
  currentTick_ = simulation_->currentTick();
  matchEpoch_ = std::max<std::uint32_t>(1u, simulation_->matchEpoch());
  replicator_.onSceneTransition(matchEpoch_, currentTick_);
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
      (void)pid;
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
    (void)pid;
    net::ReplicatedPlayer rp;
    rp.playerId = entry.playerId;
    rp.spawnSlot = entry.spawnSlot;
    rp.connectionState = entry.connectionState;
    rp.lastProcessedInputSeq = entry.lastProcessedInputSeq;
    rp.controlledEntityId = simulation_->controlledEntityForPlayer(entry.playerId);
    rp.playerScore = entry.playerScore + simulation_->scoreForPlayer(entry.playerId);
    roster.push_back(std::move(rp));
  }
  return roster;
}

replication::AuthoritativeWorldState
MatchServer::buildAuthoritativeWorld(const ServerTickOutput &output, std::uint64_t nowMs) const {
  replication::AuthoritativeWorldState world;
  world.matchEpoch = matchEpoch_;
  world.serverTick = output.tick;
  world.serverTimeMs = nowMs;
  world.dimension = output.dimension;
  world.score = output.score;
  world.sceneId = output.sceneId;
  world.roster = buildRosterView();
  world.transientEvents = output.events;
  world.persistentEffects = output.persistentEffects;

  if (!output.authoritativeEntities.empty()) {
    world.entities = output.authoritativeEntities;
  } else {
    // Compatibility bridge for custom IServerMatchSimulation implementations that populate
    // ServerTickOutput::entities directly.
    world.entities.reserve(output.entities.size());
    for (const auto &ent : output.entities) {
      replication::AuthoritativeEntityState ae;
      ae.handle = ent.handle;
      ae.generation = ent.generation;
      ae.ownerPlayerId = ent.ownerPlayerId;
      ae.entityFlags = ent.entityFlags;
      ae.entityId = ent.entityId;
      ae.position = ent.position;
      ae.rotation = ent.rotation;
      ae.scale = ent.scale;
      ae.linearVelocity = ent.linearVelocity;
      ae.angularVelocity = ent.angularVelocity;
      ae.platformVelocity = ent.platformVelocity;
      ae.animation = ent.animation;
      ae.animationTime = ent.animationTime;
      ae.props.reserve(ent.props.size());
      for (const auto &p : ent.props) {
        ae.props.push_back(replication::AuthoritativeProp{p, replication::PropAudience::All});
      }
      world.entities.push_back(std::move(ae));
    }
  }
  return world;
}

bool MatchServer::sendPacket(PeerSession &peer, net::PacketChannel channel,
                             net::PacketPayload payload, std::uint32_t tick,
                             std::size_t *outWireBytes) {
  net::Packet pkt;
  pkt.header.flags = (channel == net::PacketChannel::ReplaceableState)
                         ? net::kPacketFlagReplaceable
                         : net::kPacketFlagReliable;
  pkt.header.matchEpoch = matchEpoch_;
  pkt.header.sequence = peer.nextServerSeq++;
  pkt.header.tick = tick;
  pkt.payload = std::move(payload);
  const auto bytes = net::encodePacket(pkt);
  if (outWireBytes != nullptr) {
    *outWireBytes = bytes.size();
  }
  return transport_.send(peer.connectionId, channel, bytes);
}

bool MatchServer::sendPeerSnapshot(PeerSession &peer, std::uint64_t nowMs) {
  auto snapPkt = replicator_.buildSnapshotForPeer(peer.connectionId, nowMs);
  if (!snapPkt.has_value()) {
    return false;
  }
  std::size_t wireBytes = 0;
  const bool sent = sendPacket(peer, net::PacketChannel::ReplaceableState,
                               std::move(snapPkt->payload), snapPkt->serverTick, &wireBytes);
  if (sent) {
    replicator_.recordEncodedBytes(peer.connectionId, snapPkt->isBaseline, wireBytes);
  }
  return sent;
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
    try {
      simulation_->onPlayerResume(it->second.playerId);
    } catch (const std::exception &ex) {
      sendJoinRejectAndClose(peer, net::JoinRejectReason::InvalidReconnectToken, ex.what());
      return;
    } catch (...) {
      sendJoinRejectAndClose(peer, net::JoinRejectReason::InvalidReconnectToken,
                             "Failed to resume player in simulation");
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
    const std::uint32_t candidatePlayerId = nextPlayerId_;
    try {
      simulation_->onPlayerJoin(candidatePlayerId, *slot);
    } catch (const Error &err) {
      const auto rejectReason = (err.code == "room_full") ? net::JoinRejectReason::RoomFull
                                                          : net::JoinRejectReason::InvalidRequest;
      sendJoinRejectAndClose(peer, rejectReason, err.what());
      return;
    } catch (const std::exception &ex) {
      sendJoinRejectAndClose(peer, net::JoinRejectReason::InvalidRequest, ex.what());
      return;
    } catch (...) {
      sendJoinRejectAndClose(peer, net::JoinRejectReason::InvalidRequest,
                             "Simulation rejected player join");
      return;
    }
    nextPlayerId_ += 1;
    PlayerRosterEntry entry;
    entry.playerId = candidatePlayerId;
    entry.spawnSlot = *slot;
    entry.connectionId = peer.connectionId;
    entry.connectionState = net::PlayerConnectionState::Connected;
    entry.reconnectToken = generateReconnectToken(entry.playerId);
    const auto [it, inserted] = players_.emplace(entry.playerId, std::move(entry));
    (void)inserted;
    assigned = &it->second;
  }

  peer.joined = true;
  peer.playerId = assigned->playerId;
  peer.lastReceivedInputSeq = assigned->lastProcessedInputSeq;
  peer.rateWindowStartMs = nowMs;
  peer.inputsInCurrentWindow = 0;

  replicator_.registerPeer(peer.connectionId, assigned->playerId, currentTick_);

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

  // Immediately deliver an authoritative recipient-filtered baseline snapshot upon join/resume.
  const ServerTickOutput baselineOut = simulation_->captureBaseline();
  replicator_.updateWorldState(buildAuthoritativeWorld(baselineOut, nowMs));
  if (sendPeerSnapshot(peer, nowMs)) {
    snapshotsBroadcast_ += 1;
  }
}

void MatchServer::handleInputFrame(PeerSession &peer, std::uint32_t packetEpoch,
                                   const net::InputFrameMessage &input, std::uint64_t nowMs) {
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

  // Discard inputs recorded for a prior scene/match epoch without applying them to the new scene.
  if (packetEpoch != 0u && packetEpoch < matchEpoch_) {
    return;
  }

  if (input.inputSeq == 0 || input.inputSeq <= peer.lastReceivedInputSeq) {
    // Reject duplicate or stale sequences explicitly without mutating state.
    sendProtocolError(peer, net::ProtocolErrorCode::InvalidPayload,
                      "Stale or duplicate inputSeq rejected", false);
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
  const std::uint32_t effectiveEpoch = (packetEpoch != 0u) ? packetEpoch : matchEpoch_;
  peer.inputQueue.push_back(QueuedInput{effectiveEpoch, std::move(queued)});
}

void MatchServer::handlePacket(PeerSession &peer, const net::Packet &packet,
                               std::uint64_t nowMs) {
  std::visit(
      [&](const auto &msg) {
        using T = std::decay_t<decltype(msg)>;
        if constexpr (std::is_same_v<T, net::JoinRequestMessage>) {
          handleJoinRequest(peer, msg, nowMs);
        } else if constexpr (std::is_same_v<T, net::InputFrameMessage>) {
          handleInputFrame(peer, packet.header.matchEpoch, msg, nowMs);
        } else if constexpr (std::is_same_v<T, net::SnapshotAckMessage>) {
          if (peer.joined) {
            if (msg.snapshotId == 0u) {
              replicator_.requestBaselineForPeer(peer.connectionId);
              const ServerTickOutput baselineOut = simulation_->captureBaseline();
              replicator_.updateWorldState(buildAuthoritativeWorld(baselineOut, nowMs));
              if (sendPeerSnapshot(peer, nowMs)) {
                snapshotsBroadcast_ += 1;
              }
            } else {
              replicator_.onSnapshotAck(peer.connectionId, msg.snapshotId, msg.matchEpoch);
              if (msg.matchEpoch == matchEpoch_) {
                peer.lastAckedSnapshotId = std::max(peer.lastAckedSnapshotId, msg.snapshotId);
              }
            }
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
  replicator_.removePeer(connectionId);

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
    simulation_->onPlayerDisconnect(playerId);
  } else {
    players_.erase(playerIt);
    simulation_->onPlayerLeave(playerId);
  }
}

void MatchServer::expireDisconnectedPlayers(std::uint64_t nowMs) {
  std::set<std::uint32_t> expiredBySim;
  for (std::uint32_t pid : simulation_->expireDisconnectedPlayers()) {
    expiredBySim.insert(pid);
    players_.erase(pid);
  }

  std::vector<std::uint32_t> expiredByClock;
  for (const auto &[pid, entry] : players_) {
    if (entry.connectionState == net::PlayerConnectionState::DisconnectedGrace &&
        nowMs >= entry.disconnectDeadlineMs && !expiredBySim.contains(pid)) {
      expiredByClock.push_back(pid);
    }
  }
  for (std::uint32_t pid : expiredByClock) {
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

  // Drain at most one current-epoch input per active player, deterministically ordered by playerId.
  std::vector<ServerPlayerInput> tickInputs;
  tickInputs.reserve(players_.size());
  for (auto &[pid, entry] : players_) {
    (void)pid;
    if (entry.connectionState != net::PlayerConnectionState::Connected) {
      continue;
    }
    auto peerIt = peers_.find(entry.connectionId);
    if (peerIt != peers_.end()) {
      auto &queue = peerIt->second.inputQueue;
      while (!queue.empty() && queue.front().matchEpoch < matchEpoch_) {
        queue.pop_front();
      }
      if (!queue.empty()) {
        tickInputs.push_back(std::move(queue.front().input));
        queue.pop_front();
      }
    }
  }

  TickStepStatus status;
  status.matchEpoch = matchEpoch_;
  status.tick = currentTick_;

  const std::uint32_t simEpochBefore = simulation_->matchEpoch();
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

  // Handle scene transition (including same-scene reloads via epoch change) by incrementing
  // matchEpoch, clearing queued pre-transition inputs, discarding prior delta baselines, and
  // sending reliable SceneTransition + fresh SnapshotBaseline to all joined peers.
  const bool sceneTransitioned =
      tickOut.sceneChanged || (simulation_->matchEpoch() != simEpochBefore);
  if (sceneTransitioned) {
    matchEpoch_ = std::max(matchEpoch_ + 1u, simulation_->matchEpoch());
    status.sceneTransitioned = true;
    status.matchEpoch = matchEpoch_;
    replicator_.onSceneTransition(matchEpoch_, currentTick_);

    std::vector<net::ConnectionId> joinedConns;
    for (auto &[cid, p] : peers_) {
      p.inputQueue.clear();
      if (p.joined) {
        joinedConns.push_back(cid);
      }
    }
    for (net::ConnectionId cid : joinedConns) {
      auto peerIt = peers_.find(cid);
      if (peerIt == peers_.end()) {
        continue;
      }
      peerIt->second.lastAckedSnapshotId = 0;
      net::SceneTransitionMessage tr;
      tr.newEpoch = matchEpoch_;
      tr.serverTick = currentTick_;
      tr.sceneId = tickOut.sceneId;
      (void)sendPacket(peerIt->second, net::PacketChannel::ReliableOrdered, std::move(tr),
                       currentTick_);
    }
  }

  // Update authoritative replication state on every committed tick so transient events and
  // handle reuse/generations stay exact across all ticks between snapshots.
  replicator_.updateWorldState(buildAuthoritativeWorld(tickOut, nowMs));

  bool shouldBroadcastSnapshot = false;
  if (sceneTransitioned) {
    shouldBroadcastSnapshot = true;
    snapshotAccumulator_ = 0;
  } else {
    snapshotAccumulator_ += static_cast<std::uint32_t>(config_.snapshotRate);
    if (snapshotAccumulator_ >= static_cast<std::uint32_t>(config_.tickRate)) {
      snapshotAccumulator_ -= static_cast<std::uint32_t>(config_.tickRate);
      shouldBroadcastSnapshot = true;
    }
  }
  if (shouldBroadcastSnapshot) {
    std::vector<net::ConnectionId> joinedConns;
    joinedConns.reserve(peers_.size());
    for (const auto &[cid, p] : peers_) {
      if (p.joined) {
        joinedConns.push_back(cid);
      }
    }
    bool sentAny = false;
    for (net::ConnectionId cid : joinedConns) {
      auto peerIt = peers_.find(cid);
      if (peerIt == peers_.end()) {
        continue;
      }
      if (sendPeerSnapshot(peerIt->second, nowMs)) {
        sentAny = true;
      }
    }
    if (sentAny) {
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
    (void)p;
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
  t.replication = replicator_.totalBandwidth();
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
      << " snapshotsBroadcast=" << t.snapshotsBroadcast
      << " baselinePkts=" << t.replication.baselinePackets
      << " deltaPkts=" << t.replication.deltaPackets
      << " rejectedJoins=" << t.rejectedJoins;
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
