#include "core/Error.h"
#include "core/Session.h"
#include "multiplayer/ClientPredictor.h"
#include "multiplayer/ClockSync.h"
#include "multiplayer/MultiplayerClient.h"
#include "multiplayer/RemoteInterpolator.h"
#include "network/InMemoryTransport.h"
#include "network/Protocol.h"
#include "network/WebSocketTransport.h"
#include "replication/ReplicationCodec.h"
#include "replication/ServerReplicator.h"
#include "server/MatchServer.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool::game;
using namespace nodetool::game::net;
using namespace nodetool::game::replication;
using namespace nodetool::game::multiplayer;
using namespace nodetool::game::server;

namespace {

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error("Test assertion failed: " + message);
  }
}

void requireWithContext(bool condition, const std::string &message, std::uint32_t inputSeq,
                        std::uint32_t serverTick) {
  if (!condition) {
    std::ostringstream oss;
    oss << "Test assertion failed: " << message << " [inputSeq=" << inputSeq
        << ", serverTick=" << serverTick << "]";
    throw std::runtime_error(oss.str());
  }
}

bool containsBytes(const std::vector<std::uint8_t> &haystack, std::string_view needle) {
  if (needle.empty() || haystack.size() < needle.size()) {
    return false;
  }
  auto it = std::search(haystack.begin(), haystack.end(), needle.begin(), needle.end());
  return it != haystack.end();
}

// Intercepting transport wrapper for testing exact wire byte contents and deterministic packet drops.
// Thread affinity: single test thread only.
class InterceptingClientTransport final : public INetworkTransport {
public:
  explicit InterceptingClientTransport(std::unique_ptr<InMemoryClientTransport> inner)
      : inner_(std::move(inner)) {}

  ConnectionId connectionId() const noexcept { return inner_->connectionId(); }

  int dropNextBaselines = 0;
  std::vector<std::vector<std::uint8_t>> capturedInboundPayloads;
  std::vector<NetworkEvent> injectedEvents;

  void poll(std::uint64_t nowMs) override { inner_->poll(nowMs); }

  std::vector<NetworkEvent> drainEvents() override {
    auto events = inner_->drainEvents();
    std::vector<NetworkEvent> out;
    out.reserve(events.size() + injectedEvents.size());
    for (auto &ev : events) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        capturedInboundPayloads.push_back(ev.payload);
        if (dropNextBaselines > 0) {
          const auto dec = decodePacket(ev.payload);
          if (dec.packet.has_value() &&
              std::holds_alternative<SnapshotBaselineMessage>(dec.packet->payload)) {
            dropNextBaselines -= 1;
            continue; // Simulate dropped baseline in transit.
          }
        }
      }
      out.push_back(std::move(ev));
    }
    for (auto &inj : injectedEvents) {
      out.push_back(std::move(inj));
    }
    injectedEvents.clear();
    return out;
  }

  bool send(ConnectionId connectionId, PacketChannel channel,
            std::span<const std::uint8_t> bytes) override {
    return inner_->send(connectionId, channel, bytes);
  }

  void disconnect(ConnectionId connectionId, DisconnectReason reason,
                  std::string_view detail = {}) override {
    inner_->disconnect(connectionId, reason, detail);
  }

  bool isConnected(ConnectionId connectionId) const override {
    return inner_->isConnected(connectionId);
  }

  TransportStats stats() const override { return inner_->stats(); }

private:
  std::unique_ptr<InMemoryClientTransport> inner_;
};

// Builds an upgraded A4+A8 4-player physics playground document from the baseline fixture:
// - Explicit multiplayer config (4 players, configurable grace seconds)
// - A8 physicsMaterials (wood_crate, bouncy_rubber, smooth_floor)
// - A8 CharacterMotor on all 4 players + playerSpawn slots
// - A8 dynamic hinged door (`door_leaf` dynamic + hinge joint to `door_frame`)
// - Declared replicated properties including Owner-private and All-public fields
// - Optional sound & music Luau script for late-join persistent vs transient verification
schema::NativeGameDocument buildRichPlaygroundDocument(double reconnectGraceSeconds = 30.0,
                                                       bool addSoundAndMusicScript = false) {
  auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
  auto &d3 = std::get<schema::NativeGame3dDocument>(doc);

  schema::NativeGameMultiplayerConfig mp;
  mp.enabled = true;
  mp.maxPlayers = 4;
  mp.tickRate = 60;
  mp.snapshotRate = 20;
  mp.reconnectGraceSeconds = reconnectGraceSeconds;
  mp.omittedFields_.reset();
  d3.multiplayer = mp;

  schema::NativeGamePhysicsMaterial woodMat;
  woodMat.id = "wood_crate";
  woodMat.friction = 0.55;
  woodMat.restitution = 0.1;
  woodMat.omittedFields_.reset();

  schema::NativeGamePhysicsMaterial rubberMat;
  rubberMat.id = "bouncy_rubber";
  rubberMat.friction = 0.4;
  rubberMat.restitution = 0.78;
  rubberMat.omittedFields_.reset();

  d3.physicsMaterials = std::vector<schema::NativeGamePhysicsMaterial>{woodMat, rubberMat};

  schema::NativeGameCharacterMotor motor;
  motor.acceleration = 30.0;
  motor.braking = 35.0;
  motor.airControl = 0.4;
  motor.maxSlopeDegrees = 45.0;
  motor.inheritPlatformVelocity = true;

  auto &primaryScene = d3.scenes[0];
  for (auto &ent : primaryScene.entities) {
    if (ent.id == "crate" && ent.body.has_value()) {
      ent.body->materialId = "wood_crate";
      ent.body->linearDamping = 0.15;
      ent.body->angularDamping = 0.15;
    } else if (ent.id == "sphere" && ent.body.has_value()) {
      ent.body->materialId = "bouncy_rubber";
      ent.body->ccd = true;
      ent.body->angularVelocity = std::array<double, 3>{0.0, 4.0, 2.0};
    } else if (ent.id == "door_leaf" && ent.body.has_value()) {
      ent.body->type = schema::NativeGameBodyType::Dynamic;
      ent.body->mass = 12.0;
      ent.body->linearDamping = 0.05;
      ent.body->angularDamping = 0.1;
      ent.body->angularVelocity = std::array<double, 3>{0.0, 2.5, 0.0};
      // Give 0.10 m hinge clearance from door_frame's right face (-4.85) so the leaf swings freely.
      ent.transform.position[0] = -4.0;
    } else if (ent.id.rfind("player_", 0) == 0 && ent.character.has_value()) {
      const int idx = std::stoi(ent.id.substr(7)) - 1;
      ent.character->motor = motor;
      schema::NativeGamePlayerSpawn sp;
      sp.slot = idx;
      sp.team = (idx % 2 == 0) ? "red" : "blue";
      sp.omittedFields_.reset();
      ent.playerSpawn = sp;

      schema::NativeGameReplication rep;
      rep.replicated = true;
      rep.ownerMode = schema::NativeGameReplicationOwnerMode::Player;
      schema::NativeGameReplicationProperty pubProp;
      pubProp.key = "public_role";
      pubProp.valueType = schema::NativeGameReplicationPropertyValueType::String;
      pubProp.audience = schema::NativeGameReplicationPropertyAudience::All;
      pubProp.omittedFields_.reset();

      schema::NativeGameReplicationProperty privProp;
      privProp.key = "owner_secret";
      privProp.valueType = schema::NativeGameReplicationPropertyValueType::String;
      privProp.audience = schema::NativeGameReplicationPropertyAudience::Owner;
      privProp.omittedFields_.reset();

      rep.properties = std::vector<schema::NativeGameReplicationProperty>{pubProp, privProp};
      ent.replication = rep;

      ent.props["public_role"] = schema::OpaqueJson{"\"runner_" + std::to_string(idx + 1) + "\""};
      ent.props["owner_secret"] =
          schema::OpaqueJson{"\"PRIVATE_KEY_P" + std::to_string(idx + 1) + "\""};
      ent.omittedFields_.reset(schema::NativeGameEntity::kOmitted_props);

      if (idx == 0) {
        schema::NativeGameBehavior sc;
        sc.id = "player_scene_switch";
        sc.scriptId = "scene_controller";
        sc.props["targetScene"] = schema::OpaqueJson{"\"playground_b\""};
        sc.omittedFields_.reset();
        ent.behaviors.push_back(std::move(sc));
        ent.omittedFields_.reset(schema::NativeGameEntity::kOmitted_behaviors);
      }
    }
  }

  // Add A8 hinge joint between door_leaf (entityA) and door_frame (entityB).
  schema::NativeGameJoint3D hinge;
  hinge.id = "door_hinge";
  hinge.kind = "hinge";
  hinge.entityA = "door_leaf";
  hinge.entityB = "door_frame";
  hinge.anchorA = {-0.85, 0.0, 0.0};
  hinge.anchorB = {0.15, 0.0, 0.0};
  hinge.axisA = {0.0, 1.0, 0.0};
  hinge.axisB = {0.0, 1.0, 0.0};
  hinge.minAngle = -1.5707963;
  hinge.maxAngle = 1.5707963;
  hinge.omittedFields_.reset();
  primaryScene.joints = std::vector<schema::NativeGameJoint3D>{hinge};

  // Add player_2..player_4 and playerSpawn to secondary scene too so all 4 players survive transition.
  auto &secondaryScene = d3.scenes[1];
  for (auto &ent : secondaryScene.entities) {
    if (ent.id == "player_1" && ent.character.has_value()) {
      ent.character->motor = motor;
      schema::NativeGamePlayerSpawn sp;
      sp.slot = 0;
      sp.omittedFields_.reset();
      ent.playerSpawn = sp;
    }
  }
  for (int slot = 1; slot < 4; ++slot) {
    schema::NativeGameEntity p;
    p.id = "player_" + std::to_string(slot + 1);
    p.name = "Secondary Player " + std::to_string(slot + 1);
    schema::NativeGameCharacter ch;
    ch.speed = 5.0;
    ch.jumpSpeed = 6.0;
    ch.maxSlopeDegrees = 45.0;
    ch.stepHeight = 0.35;
    ch.motor = motor;
    ch.omittedFields_.reset();
    p.character = ch;

    schema::NativeGameColliderOption0 col;
    col.shape = schema::NativeGameColliderOption0Shape::Capsule;
    col.radius = 0.4;
    col.halfHeight = 0.6;
    col.omittedFields_.reset();
    p.collider = col;

    p.transform.position = {static_cast<double>(slot) * 2.0 - 3.0, 1.1, 2.0};
    p.transform.rotation = {0.0, 0.0, 0.0, 1.0};
    p.transform.scale = {1.0, 1.0, 1.0};
    p.transform.omittedFields_.reset();

    schema::NativeGamePlayerSpawn sp;
    sp.slot = slot;
    sp.omittedFields_.reset();
    p.playerSpawn = sp;
    p.omittedFields_.reset();
    secondaryScene.entities.push_back(std::move(p));
  }

  if (addSoundAndMusicScript) {
    schema::NativeGameScript audioScript;
    audioScript.id = "audio_director";
    audioScript.language = schema::NativeGameScriptLanguage::Luau;
    audioScript.source =
        "return function(ctx)\n"
        "  local cmds = ctx.array()\n"
        "  if ctx.tick == 1 then\n"
        "    table.insert(cmds, { kind = 'audio', assetId = 'theme_bg', volume = 0.8, loop = true, bus = 'music', music = true })\n"
        "    table.insert(cmds, { kind = 'audio', assetId = 'early_boom', volume = 1.0, loop = false, bus = 'sfx', music = false })\n"
        "  end\n"
        "  if ctx.tick == 40 then\n"
        "    table.insert(cmds, { kind = 'audio', assetId = 'late_chime', volume = 1.0, loop = false, bus = 'sfx', music = false })\n"
        "  end\n"
        "  return { state = { tick = ctx.tick }, commands = cmds }\n"
        "end";
    audioScript.stateVersion = 1;
    audioScript.omittedFields_.reset();
    d3.scripts.push_back(std::move(audioScript));

    schema::NativeGameAsset themeAsset;
    themeAsset.id = "theme_bg";
    themeAsset.kind = schema::NativeGameAssetKind::Audio;
    themeAsset.digest = "0000000000000000000000000000000000000000000000000000000000000001";
    themeAsset.path = "audio/theme.ogg";
    themeAsset.size = 1024;
    themeAsset.omittedFields_.reset();

    schema::NativeGameAsset boomAsset = themeAsset;
    boomAsset.id = "early_boom";
    boomAsset.path = "audio/boom.ogg";

    schema::NativeGameAsset chimeAsset = themeAsset;
    chimeAsset.id = "late_chime";
    chimeAsset.path = "audio/chime.ogg";

    d3.assets.push_back(themeAsset);
    d3.assets.push_back(boomAsset);
    d3.assets.push_back(chimeAsset);

    schema::NativeGameEntity audioEnt;
    audioEnt.id = "audio_controller";
    audioEnt.name = "Audio Controller";
    audioEnt.transform.omittedFields_.reset();
    schema::NativeGameBehavior bh;
    bh.id = "director";
    bh.scriptId = "audio_director";
    bh.omittedFields_.reset();
    audioEnt.behaviors.push_back(std::move(bh));
    audioEnt.omittedFields_.reset();
    primaryScene.entities.push_back(std::move(audioEnt));
  }

  return doc;
}

MultiplayerClientConfig makeClientConfig(const SessionMatchSimulation &sim,
                                         const schema::NativeGame3dDocument &doc) {
  MultiplayerClientConfig cfg;
  cfg.buildIdentity = sim.buildIdentity();
  cfg.documentDigest = sim.documentDigest();
  cfg.assetManifestDigest = sim.assetManifestDigest();
  cfg.pingIntervalMs = 200;
  cfg.baselineRetryIntervalMs = 100;
  cfg.predictor.dimension = 3;
  cfg.predictor.maxSpeed = 5.0;
  cfg.predictor.jumpSpeed = 6.0;
  cfg.predictor.maxSlopeDegrees = 45.0;
  for (const auto &ent : doc.scenes[0].entities) {
    if (ent.id == "player_1" && ent.character.has_value()) {
      cfg.predictor.motorConfig = ent.character->motor;
      break;
    }
  }
  return cfg;
}

// --- 1. A6: Late Join + Persistent Effects vs Historical Transient Sounds + A8 Angular Velocity ---

void testA6LateJoinAndA8PhysicsWiring() {
  const auto doc = buildRichPlaygroundDocument(30.0, /*addSoundAndMusicScript=*/true);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 42);
  auto *simPtr = sim.get();
  const auto clientCfg = makeClientConfig(*sim, d3);

  InMemoryNetworkHub hub;
  MatchServerConfig serverCfg;
  serverCfg.maxPlayers = 4;
  serverCfg.tickRate = 60;
  serverCfg.snapshotRate = 20;
  MatchServer server(serverCfg, std::move(sim), hub.server());

  std::uint64_t nowMs = 1000;
  auto t1 = hub.connectClient(nowMs);
  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  c1.mutablePredictor().setStaticColliders(MultiplayerClient::extractStaticColliders(d3.scenes[0]));
  require(c1.beginJoin(nowMs), "P1 beginJoin");
  server.pollNetwork(nowMs);
  c1.poll(nowMs);
  require(c1.isJoined() && c1.baselinesReceived() == 1u, "P1 joined and got initial baseline");

  const auto *crateStart = c1.worldState().findByEntityId("crate");
  const auto *sphereStart = c1.worldState().findByEntityId("sphere");
  require(crateStart != nullptr && sphereStart != nullptr, "Crate and sphere exist in baseline");
  const float initialCrateX = crateStart->position[0];
  const float initialSphereX = sphereStart->position[0];

  bool p1HeardEarlyBoom = false;
  // Advance 30 ticks while P1 pushes the crate (+X) and the sphere rolls & door swings.
  for (int tick = 0; tick < 30; ++tick) {
    nowMs += 16;
    (void)c1.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    const auto st = server.stepOnce(nowMs);
    require(st.succeeded, "Server step succeeded during P1 crate push: " + st.errorMessage);
    c1.poll(nowMs);
    for (const auto &ev : c1.drainAcceptedEvents()) {
      if (ev.kind == "playAudio" && ev.detail == "early_boom") {
        p1HeardEarlyBoom = true;
      }
    }
  }
  require(p1HeardEarlyBoom, "P1 must hear early_boom transient sound on tick 1");
  require(c1.deltasReceived() > 0u, "P1 must switch to delta snapshots after acknowledging baseline");

  // Verify A8 physics wiring live inside Session -> replicated snapshots:
  // sphere rolled and has non-zero angular velocity; crate moved; hinged door rotated with angular velocity.
  const auto *crateMoved = c1.worldState().findByEntityId("crate");
  const auto *sphereMoved = c1.worldState().findByEntityId("sphere");
  const auto *doorMoved = c1.worldState().findByEntityId("door_leaf");
  require(crateMoved != nullptr && sphereMoved != nullptr && doorMoved != nullptr,
          "Entities present after 30 ticks");
  require(crateMoved->position[0] > initialCrateX + 0.05f,
          "P1 pushing shared crate must move crate on server");
  require(std::fabs(sphereMoved->position[0] - initialSphereX) > 0.05f ||
              sphereMoved->position[1] < sphereStart->position[1] - 0.05f,
          "Rolling sphere must move under gravity/ramp");
  const float doorAngSpeedSq =
      doorMoved->angularVelocity[0] * doorMoved->angularVelocity[0] +
      doorMoved->angularVelocity[1] * doorMoved->angularVelocity[1] +
      doorMoved->angularVelocity[2] * doorMoved->angularVelocity[2];
  const double doorAngleDeg =
      ClientPredictor::quaternionAngleDegrees(doorMoved->rotation, {0.0f, 0.0f, 0.0f, 1.0f});
  const float sphereAngSpeedSq =
      sphereMoved->angularVelocity[0] * sphereMoved->angularVelocity[0] +
      sphereMoved->angularVelocity[1] * sphereMoved->angularVelocity[1] +
      sphereMoved->angularVelocity[2] * sphereMoved->angularVelocity[2];
  require(doorAngleDeg > 5.0,
          "A8 Jolt hinge door must swing open around hinge axis inside Session (doorAngleDeg=" +
              std::to_string(doorAngleDeg) + ", wY=" + std::to_string(doorMoved->angularVelocity[1]) +
              ", sphereWY=" + std::to_string(sphereMoved->angularVelocity[1]) + ")");
  require(((doorMoved->entityFlags & kEntityFlagHasAngularVelocity) != 0u && doorAngSpeedSq > 1e-4f) ||
              ((sphereMoved->entityFlags & kEntityFlagHasAngularVelocity) != 0u &&
               sphereAngSpeedSq > 1e-4f),
          "A8 live angular velocity from Jolt bodies must replicate in snapshots");

  // Player 2 joins LATE after crate moved, sphere rolled, and early_boom already fired!
  auto t2 = hub.connectClient(nowMs);
  MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
  require(c2.beginJoin(nowMs), "P2 late beginJoin");
  server.pollNetwork(nowMs);
  c2.poll(nowMs);
  require(c2.isJoined() && c2.baselinesReceived() == 1u, "P2 late join received fresh baseline");

  // P2 must converge to the moved crate & rolled sphere immediately on baseline.
  const auto *c2Crate = c2.worldState().findByEntityId("crate");
  const auto *c2Sphere = c2.worldState().findByEntityId("sphere");
  require(c2Crate != nullptr && c2Sphere != nullptr, "P2 sees crate and sphere");
  require(ClientPredictor::distanceMeters(c2Crate->position, crateMoved->position) < 0.05,
          "Late joiner crate position must match current authoritative world");
  require(ClientPredictor::distanceMeters(c2Sphere->position, sphereMoved->position) < 0.05,
          "Late joiner sphere position must match current authoritative world");

  // P2 must receive active persistent music ('theme_bg') WITHOUT replaying historical 'early_boom'.
  bool p2HasThemeMusic = false;
  for (const auto &pe : c2.worldState().persistentEffects) {
    if (pe.persistent && pe.kind == "music" && pe.detail == "theme_bg") {
      p2HasThemeMusic = true;
    }
  }
  require(p2HasThemeMusic, "Late joiner must receive current persistent music effect");

  bool p2HeardEarlyBoom = false;
  bool p2HeardLateChime = false;
  for (const auto &ev : c2.drainAcceptedEvents()) {
    if (ev.detail == "early_boom") {
      p2HeardEarlyBoom = true;
    }
  }
  // Run 15 more ticks so tick 40 fires 'late_chime' for BOTH players.
  for (int tick = 0; tick < 15; ++tick) {
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "Post-late-join step succeeded");
    c1.poll(nowMs);
    c2.poll(nowMs);
    for (const auto &ev : c2.drainAcceptedEvents()) {
      if (ev.detail == "early_boom") {
        p2HeardEarlyBoom = true;
      }
      if (ev.kind == "playAudio" && ev.detail == "late_chime") {
        p2HeardLateChime = true;
      }
    }
  }
  require(!p2HeardEarlyBoom, "Late joiner must NOT replay historical transient sound 'early_boom'");
  require(p2HeardLateChime, "Late joiner MUST receive subsequent transient sound 'late_chime'");
  require(simPtr->leaveCallbackCount() == 0u, "Zero leave callbacks for active players");
}

// --- 2. A6: Dropped Baseline Recovery + Private Owner Property Wire Isolation ---

void testA6DroppedBaselineAndOwnerVisibility() {
  const auto doc = buildRichPlaygroundDocument(30.0, false);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 7);
  const auto clientCfg = makeClientConfig(*sim, d3);

  InMemoryNetworkHub hub;
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  MatchServer server(cfg, std::move(sim), hub.server());

  std::uint64_t nowMs = 2000;
  auto rawT1 = hub.connectClient(nowMs);
  auto t1 = std::make_unique<InterceptingClientTransport>(std::move(rawT1));
  // Drop the very first SnapshotBaseline sent to Client 1 on join!
  t1->dropNextBaselines = 1;

  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  require(c1.beginJoin(nowMs), "C1 join");
  server.pollNetwork(nowMs);
  c1.poll(nowMs);
  require(c1.isJoined(), "C1 received JoinAccept");
  require(c1.baselinesReceived() == 0u, "Initial baseline was dropped in transit");

  // Client 1 requests a fresh baseline via SnapshotAck{0} and recovers cleanly, then switches to deltas.
  for (int i = 0; i < 15; ++i) {
    nowMs += 50;
    (void)server.stepOnce(nowMs);
    c1.poll(nowMs);
  }
  require(c1.baselineRequestsSent() >= 1u, "Client must send baseline request when baseline dropped");
  require(c1.baselinesReceived() >= 1u, "Client must recover with fresh baseline");
  require(c1.deltasReceived() >= 1u, "Client must transition to deltas after baseline recovery");

  // Join Client 2 and verify audience: Owner private property isolation in BOTH baseline & delta wire bytes!
  auto rawT2 = hub.connectClient(nowMs);
  auto t2 = std::make_unique<InterceptingClientTransport>(std::move(rawT2));
  MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
  require(c2.beginJoin(nowMs), "C2 join");
  server.pollNetwork(nowMs);
  c2.poll(nowMs);

  for (int i = 0; i < 12; ++i) {
    nowMs += 16;
    (void)c1.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    (void)c2.submitLocalInput({-1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    require(server.stepOnce(nowMs).succeeded, "Step with P1 & P2");
    c1.poll(nowMs);
    c2.poll(nowMs);
  }

  // Verify P1 sees its own private prop, P2 sees its own private prop, and NEITHER sees the other's!
  const auto *c1Self = c1.worldState().findByEntityId("player_1");
  const auto *c1Other = c1.worldState().findByEntityId("player_2");
  const auto *c2Self = c2.worldState().findByEntityId("player_2");
  const auto *c2Other = c2.worldState().findByEntityId("player_1");
  require(c1Self != nullptr && c1Other != nullptr && c2Self != nullptr && c2Other != nullptr,
          "Both players visible in both worlds");

  auto hasProp = [](const ReplicatedEntity &e, std::string_view key, std::string_view expectedVal) {
    for (const auto &p : e.props) {
      if (p.key == key && p.kind == ReplicatedPropKind::String && p.stringValue == expectedVal) {
        return true;
      }
    }
    return false;
  };
  require(hasProp(*c1Self, "owner_secret", "PRIVATE_KEY_P1"), "P1 receives its own Owner prop");
  require(hasProp(*c1Self, "public_role", "runner_1"), "P1 receives its own All prop");
  require(hasProp(*c1Other, "public_role", "runner_2"), "P1 receives P2 All prop");
  require(!hasProp(*c1Other, "owner_secret", "PRIVATE_KEY_P2"), "P1 must NOT see P2 Owner prop");

  require(hasProp(*c2Self, "owner_secret", "PRIVATE_KEY_P2"), "P2 receives its own Owner prop");
  require(!hasProp(*c2Other, "owner_secret", "PRIVATE_KEY_P1"), "P2 must NOT see P1 Owner prop");

  // Strict wire-byte audit: PRIVATE_KEY_P1 must NEVER appear in ANY packet sent to Client 2,
  // and PRIVATE_KEY_P2 must NEVER appear in ANY packet sent to Client 1!
  for (const auto &wire : t2->capturedInboundPayloads) {
    require(!containsBytes(wire, "PRIVATE_KEY_P1"),
            "P1 private owner property leaked into P2 wire stream!");
  }
  for (const auto &wire : t1->capturedInboundPayloads) {
    require(!containsBytes(wire, "PRIVATE_KEY_P2"),
            "P2 private owner property leaked into P1 wire stream!");
  }
}

// --- 3. A6: Handle Reuse, Stale Generation Rejection & Delayed Prior-Scene Update Rejection ---

void testA6HandleReuseStaleGenAndSceneTransition() {
  // Part A: Direct ServerReplicator + ReplicationCodec handle reuse & stale generation test.
  {
    ServerReplicator rep;
    rep.onSceneTransition(1, 0);
    rep.registerPeer(10, 1, 0);

    AuthoritativeWorldState w1;
    w1.matchEpoch = 1;
    w1.serverTick = 1;
    w1.sceneId = "playground";
    AuthoritativeEntityState boxA;
    boxA.entityId = "temp_crate_a";
    boxA.position = {1.0f, 1.0f, 1.0f};
    w1.entities.push_back(boxA);
    rep.updateWorldState(w1);

    auto basePkt = rep.buildSnapshotForPeer(10, 100);
    require(basePkt.has_value() && basePkt->isBaseline, "Initial baseline emitted");
    const auto &baseMsg = std::get<SnapshotBaselineMessage>(basePkt->payload);
    require(baseMsg.entities.size() == 1u, "1 entity in baseline");
    const std::uint32_t handle1 = baseMsg.entities[0].handle;
    const std::uint32_t gen1 = baseMsg.entities[0].generation;
    require(gen1 == 1u, "Initial handle generation is 1");

    ClientWorldState clientState;
    EventDeduplicator dedup;
    auto res1 = applyBaselineSnapshot(clientState, 1, baseMsg, dedup);
    require(res1.status == SnapshotApplyStatus::Applied, "Baseline applied");
    rep.onSnapshotAck(10, baseMsg.snapshotId, 1);

    // Despawn temp_crate_a.
    AuthoritativeWorldState w2 = w1;
    w2.serverTick = 2;
    w2.entities.clear();
    rep.updateWorldState(w2);
    auto deltaDespawn = rep.buildSnapshotForPeer(10, 150);
    require(deltaDespawn.has_value() && !deltaDespawn->isBaseline, "Delta emitted for despawn");
    const auto &dDespawnMsg = std::get<SnapshotDeltaMessage>(deltaDespawn->payload);
    require(dDespawnMsg.removedEntities.size() == 1u &&
                dDespawnMsg.removedEntities[0].handle == handle1 &&
                dDespawnMsg.removedEntities[0].generation == gen1,
            "Despawn delta carries exact (handle, generation)");
    auto res2 = applyDeltaSnapshot(clientState, 1, dDespawnMsg, dedup);
    require(res2.status == SnapshotApplyStatus::Applied && clientState.entitiesByHandle.empty(),
            "Client despawned entity cleanly");
    rep.onSnapshotAck(10, dDespawnMsg.snapshotId, 1);

    // Spawn temp_crate_b -> must REUSE handle1 with generation == gen1 + 1!
    AuthoritativeWorldState w3 = w1;
    w3.serverTick = 3;
    AuthoritativeEntityState boxB;
    boxB.entityId = "temp_crate_b";
    boxB.position = {5.0f, 2.0f, 3.0f};
    w3.entities = {boxB};
    rep.updateWorldState(w3);
    auto deltaSpawn = rep.buildSnapshotForPeer(10, 200);
    require(deltaSpawn.has_value() && !deltaSpawn->isBaseline, "Delta emitted for recycled handle spawn");
    const auto &dSpawnMsg = std::get<SnapshotDeltaMessage>(deltaSpawn->payload);
    require(dSpawnMsg.changedEntities.size() == 1u &&
                dSpawnMsg.changedEntities[0].handle == handle1 &&
                dSpawnMsg.changedEntities[0].generation == gen1 + 1u,
            "Handle must be reused with incremented generation");
    auto res3 = applyDeltaSnapshot(clientState, 1, dSpawnMsg, dedup);
    require(res3.status == SnapshotApplyStatus::Applied, "New generation spawn applied");

    // Inject a forged delta targeting STALE generation 1 (both a transform edit AND a despawn).
    SnapshotDeltaMessage staleGenDelta;
    staleGenDelta.snapshotId = dSpawnMsg.snapshotId + 1u;
    staleGenDelta.baselineSnapshotId = dSpawnMsg.snapshotId;
    staleGenDelta.serverTick = 4;
    staleGenDelta.serverTimeMs = 250;
    staleGenDelta.dimension = 3;
    ReplicatedEntityDelta staleEdit;
    staleEdit.handle = handle1;
    staleEdit.generation = gen1; // STALE generation!
    staleEdit.changedMask = kDeltaMaskTransform;
    staleEdit.position = {999.0f, 999.0f, 999.0f};
    staleGenDelta.entityDeltas.push_back(staleEdit);
    staleGenDelta.removedEntities.push_back(EntityHandleGen{handle1, gen1}); // STALE despawn!

    auto resStale = applyDeltaSnapshot(clientState, 1, staleGenDelta, dedup);
    require(resStale.status == SnapshotApplyStatus::Applied, "Delta container processed");
    require(resStale.staleGenerationsIgnored == 2u,
            "Both stale generation despawn and edit must be ignored");
    const auto *liveB = clientState.findByEntityId("temp_crate_b");
    require(liveB != nullptr && liveB->generation == gen1 + 1u &&
                ClientPredictor::distanceMeters(liveB->position, {5.0f, 2.0f, 3.0f}) < 1e-4,
            "Live entity with gen 2 must remain uncorrupted by stale gen 1 updates");
  }

  // Part B: Scene transition + delayed prior-scene update rejected cleanly by MultiplayerClient.
  {
    const auto doc = buildRichPlaygroundDocument(30.0, false);
    const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
    auto sim = std::make_unique<SessionMatchSimulation>(doc, 9);
    const auto clientCfg = makeClientConfig(*sim, d3);

    InMemoryNetworkHub hub;
    MatchServerConfig cfg;
    cfg.maxPlayers = 4;
    MatchServer server(cfg, std::move(sim), hub.server());

    std::uint64_t nowMs = 3000;
    auto rawT = hub.connectClient(nowMs);
    auto t = std::make_unique<InterceptingClientTransport>(std::move(rawT));
    MultiplayerClient client(clientCfg, *t, t->connectionId());
    require(client.beginJoin(nowMs), "Join before scene transition");
    server.pollNetwork(nowMs);
    client.poll(nowMs);
    require(client.matchEpoch() == 1u && client.worldState().sceneId == "playground",
            "Client starts in epoch 1 playground");

    // Capture a valid epoch-1 packet to replay later as a delayed prior-scene update.
    std::vector<std::uint8_t> oldEpochPacket;
    for (const auto &raw : t->capturedInboundPayloads) {
      const auto dec = decodePacket(raw);
      if (dec.packet.has_value() && dec.packet->header.matchEpoch == 1u &&
          std::holds_alternative<SnapshotBaselineMessage>(dec.packet->payload)) {
        oldEpochPacket = raw;
      }
    }
    require(!oldEpochPacket.empty(), "Captured epoch-1 snapshot packet");

    // Trigger scene transition via switch_scene action on player 1.
    nowMs += 16;
    (void)client.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false,
                                  {ActionInput{"switch_scene", true}}, nowMs);
    for (int i = 0; i < 6; ++i) {
      nowMs += 16;
      require(server.stepOnce(nowMs).succeeded, "Tick through scene transition");
      client.poll(nowMs);
    }
    require(client.matchEpoch() == 2u && client.worldState().sceneId == "playground_b",
            "Client transitioned cleanly to epoch 2 playground_b");
    require(client.sceneTransitionsReceived() == 1u, "Client observed 1 SceneTransition");

    // Inject the delayed epoch-1 baseline packet AFTER transitioning to epoch 2!
    const std::uint64_t rejectedBefore = client.stalePacketsRejected();
    NetworkEvent delayed;
    delayed.kind = NetworkEventKind::PacketReceived;
    delayed.connectionId = t->connectionId();
    delayed.channel = PacketChannel::ReplaceableState;
    delayed.payload = oldEpochPacket;
    t->injectedEvents.push_back(std::move(delayed));

    nowMs += 16;
    client.poll(nowMs);
    require(client.stalePacketsRejected() > rejectedBefore,
            "Delayed prior-scene packet must be rejected");
    require(client.matchEpoch() == 2u && client.worldState().sceneId == "playground_b",
            "World state must stay cleanly in epoch 2 playground_b");
  }
}

// --- 4. A6: Reconnect Grace Window (Resume Inside Window vs Expiry Beyond Window) ---

void testA6ReconnectGraceWindow() {
  // Configure a 1.0-second grace window (60 ticks / 1000 ms) for crisp testing.
  const auto doc = buildRichPlaygroundDocument(/*reconnectGraceSeconds=*/1.0, false);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 13);
  auto *simPtr = sim.get();
  const auto clientCfg = makeClientConfig(*sim, d3);

  InMemoryNetworkHub hub;
  MatchServerConfig cfg;
  cfg.maxPlayers = 2;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 1000;
  MatchServer server(cfg, std::move(sim), hub.server());

  std::uint64_t nowMs = 5000;
  auto t1 = hub.connectClient(nowMs);
  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  require(c1.beginJoin(nowMs), "C1 initial join");
  server.pollNetwork(nowMs);
  c1.poll(nowMs);
  require(c1.isJoined() && c1.playerId() == 1u, "C1 joined as player 1");
  const std::string savedToken = c1.reconnectToken();
  require(!savedToken.empty(), "Server issued reconnectToken");

  // Move C1 briefly, then suspend/disconnect with Timeout (enters grace window).
  for (int i = 0; i < 6; ++i) {
    nowMs += 16;
    (void)c1.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    require(server.stepOnce(nowMs).succeeded, "Pre-suspend step");
    c1.poll(nowMs);
  }
  const auto posBeforeSuspend = c1.worldState().findByEntityId("player_1")->position;
  c1.suspend(nowMs, DisconnectReason::Timeout);
  server.pollNetwork(nowMs);
  require(server.joinedPlayerCount() == 1u, "Slot reserved during grace window");
  require(simPtr->leaveCallbackCount() == 0u, "Zero leave callbacks while in grace window");

  // Step 20 ticks (320 ms < 1000 ms grace window): input must be neutralized while disconnected.
  for (int i = 0; i < 20; ++i) {
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "Step during grace window");
  }
  require(simPtr->leaveCallbackCount() == 0u, "Still zero leave callbacks inside grace window");

  // Reconnect within grace window on a new connection using reconnectToken!
  auto t1Reconn = hub.connectClient(nowMs);
  require(c1.resumeWithTransport(*t1Reconn, t1Reconn->connectionId(), nowMs),
          "Resume with reconnectToken");
  server.pollNetwork(nowMs);
  c1.poll(nowMs);
  require(c1.isJoined() && c1.playerId() == 1u, "Resumed as same player 1");
  require(c1.worldState().roster.size() == 1u, "Resume must produce strictly 1 roster entry");
  require(c1.baselinesReceived() >= 2u, "Resume must deliver fresh SnapshotBaseline");
  require(simPtr->leaveCallbackCount() == 0u, "Resume inside window must fire 0 leave callbacks");
  const auto posAfterResume = c1.worldState().findByEntityId("player_1")->position;
  require(std::fabs(posAfterResume[0] - posBeforeSuspend[0]) < 0.6f,
          "Player input was neutralized during absence");

  // Now suspend AGAIN and advance BEYOND the 1000 ms / 60-tick grace window!
  c1.suspend(nowMs, DisconnectReason::TransportError);
  server.pollNetwork(nowMs);
  for (int i = 0; i < 70; ++i) {
    nowMs += 20; // +1400 ms > 1000 ms AND +70 ticks > 60 ticks
    require(server.stepOnce(nowMs).succeeded, "Step past grace window");
  }
  require(server.joinedPlayerCount() == 0u, "Expired player removed and slot freed");
  require(simPtr->leaveCallbackCount() == 1u, "Expiry must fire strictly 1 onPlayerLeave callback");

  // Stale reconnect token must now be rejected with InvalidReconnectToken.
  auto t1Expired = hub.connectClient(nowMs);
  require(c1.resumeWithTransport(*t1Expired, t1Expired->connectionId(), nowMs),
          "Attempt reconnect with expired token");
  server.pollNetwork(nowMs);
  c1.poll(nowMs);
  require(c1.connectionState() == ClientConnectionState::Rejected &&
              c1.rejectReason() == JoinRejectReason::InvalidReconnectToken,
          "Expired reconnect token must be rejected cleanly");

  // Fresh player can now claim slot 0 immediately.
  auto tNew = hub.connectClient(nowMs);
  MultiplayerClient cNew(clientCfg, *tNew, tNew->connectionId());
  require(cNew.beginJoin(nowMs), "New player joins freed slot");
  server.pollNetwork(nowMs);
  cNew.poll(nowMs);
  require(cNew.isJoined() && cNew.spawnSlot() == 0u, "Freed slot 0 reassigned cleanly");
}

// --- 5. A7: ClientPredictor & RemoteInterpolator Unit Contract Tests ---

void testA7PredictorAndInterpolatorContracts() {
  // Part A: ClientPredictor immediate prediction, replay, epoch boundary, teleport, ownership,
  // and history exhaustion.
  {
    ClientPredictorConfig pcfg;
    pcfg.maxHistoryEntries = 16; // Small window to exercise history exhaustion cleanly
    pcfg.maxSpeed = 5.0;
    pcfg.jumpSpeed = 6.0;
    pcfg.teleportSnapThresholdMeters = 1.5f;
    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 30.0;
    motor.braking = 35.0;
    motor.airControl = 0.4;
    motor.maxSlopeDegrees = 45.0;
    motor.inheritPlatformVelocity = true;
    pcfg.motorConfig = motor;

    ClientPredictor pred(pcfg);
    StaticColliderBox floor;
    floor.entityId = "floor";
    floor.position = {0.0f, -0.5f, 0.0f};
    floor.halfExtents = {25.0f, 0.5f, 25.0f};
    pred.setStaticColliders({floor});
    pred.resetToAuthoritative(1, 100, {0.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                              {0.0f, 0.0f, 0.0f}, true);

    const float startX = pred.renderPosition()[0];
    // 1. Immediate 0 ms local motion on next frame.
    pred.predictLocalStep(1, 1, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    require(pred.renderPosition()[0] > startX, "Immediate 0 ms local motion on next frame");

    // Predict 4 more ticks (seqs 2..5).
    for (std::uint32_t seq = 2; seq <= 5; ++seq) {
      pred.predictLocalStep(1, seq, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    }

    // 2. Small authoritative correction smooths visually without snapping and replays seqs 3..5.
    const auto authPosSmallErr = std::array<float, 3>{pred.simPosition()[0] - 0.15f, 1.0f, 0.0f};
    const auto outSmall = pred.reconcile(1, 100, 2, authPosSmallErr, {0.0f, 0.0f, 0.0f, 1.0f},
                                         pred.simVelocity(), true, {0.0f, 0.0f, 0.0f}, false);
    require(!outSmall.snapped, "Small correction must smooth instead of snapping");
    require(outSmall.replayedCount == 3u, "Must replay remaining unacknowledged inputs (seqs 3..5)");
    pred.decayVisualCorrection(0.1f);

    // 3. Teleport (> 1.5 m) snaps immediately.
    const auto outTele = pred.reconcile(1, 100, 5, {10.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                                        {0.0f, 0.0f, 0.0f}, true, {0.0f, 0.0f, 0.0f}, false);
    require(outTele.snapped && ClientPredictor::distanceMeters(pred.renderPosition(),
                                                               {10.0f, 1.0f, 0.0f}) < 1e-4,
            "Teleport must snap render position immediately");

    // 4. Ownership change snaps immediately.
    pred.predictLocalStep(1, 6, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    const auto outOwner = pred.reconcile(1, 101, 6, {10.2f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                                         {0.0f, 0.0f, 0.0f}, true, {0.0f, 0.0f, 0.0f}, true);
    require(outOwner.snapped && pred.historySize() == 0u,
            "Ownership change must snap immediately and clear history");

    // 5. History exhaustion (> 16 entries evicted) snaps immediately.
    for (std::uint32_t seq = 7; seq <= 35; ++seq) {
      pred.predictLocalStep(1, seq, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    }
    require(pred.historySize() == 16u, "History strictly bounded to maxHistoryEntries");
    const auto outExhaust = pred.reconcile(1, 101, 10, {12.0f, 1.0f, 0.0f},
                                           {0.0f, 0.0f, 0.0f, 1.0f}, {0.0f, 0.0f, 0.0f}, true,
                                           {0.0f, 0.0f, 0.0f}, false);
    require(outExhaust.snapped && outExhaust.historyExhausted,
            "History exhaustion must snap immediately and report historyExhausted");

    // 6. Epoch boundary stops replay immediately.
    pred.predictLocalStep(1, 36, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    pred.predictLocalStep(1, 37, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    const auto outEpoch = pred.reconcile(2, 101, 35, {0.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                                         {0.0f, 0.0f, 0.0f}, true, {0.0f, 0.0f, 0.0f}, false);
    require(outEpoch.snapped && outEpoch.epochBoundaryStoppedReplay && outEpoch.replayedCount == 0u,
            "Epoch boundary must stop replay and snap");
  }

  // Part B: RemoteInterpolator 2-interval delay (100 ms), slerp, capped extrapolation (50 ms),
  // underrun tracking, stale freeze, and epoch reset.
  {
    RemoteInterpolatorConfig icfg;
    icfg.snapshotRateHz = 20; // 50 ms interval -> 100 ms interp delay, 50 ms max extrap
    icfg.staleFreezeMs = 300.0;
    RemoteInterpolator interp(icfg);
    require(std::fabs(interp.interpolationDelayMs() - 100.0) < 1e-6, "2 intervals = 100 ms at 20 Hz");
    require(std::fabs(interp.maxExtrapolationMs() - 50.0) < 1e-6, "1 interval = 50 ms at 20 Hz");

    ReplicatedEntity e;
    e.handle = 5;
    e.generation = 1;
    e.entityId = "crate";
    e.position = {0.0f, 0.0f, 0.0f};
    e.rotation = {0.0f, 0.0f, 0.0f, 1.0f};
    e.linearVelocity = {2.0f, 0.0f, 0.0f};
    require(interp.pushSample(1, 1000, e), "Push t=1000");

    e.position = {1.0f, 0.0f, 0.0f};
    // 90 deg around Y: sin(45)=0.70710678, cos(45)=0.70710678
    e.rotation = {0.0f, 0.70710678f, 0.0f, 0.70710678f};
    require(interp.pushSample(1, 1050, e), "Push t=1050");

    // At estimatedServerTime = 1125 ms -> renderTime = 1025 ms (exact midpoint between 1000 & 1050).
    const auto mid = interp.sample(5, 1125.0);
    require(mid.has_value() && !mid->extrapolated, "Midpoint interpolated");
    require(std::fabs(mid->position[0] - 0.5f) < 1e-4f, "Linear position midpoint == 0.5");
    const double midAngleDeg =
        ClientPredictor::quaternionAngleDegrees(mid->rotation, {0.0f, 0.0f, 0.0f, 1.0f});
    require(std::fabs(midAngleDeg - 45.0) < 0.2, "Slerp rotation midpoint == 45 deg");

    // At estimatedServerTime = 1250 ms -> renderTime = 1150 ms (100 ms past newest 1050 ms):
    // extrapolation must be CAPPED at 50 ms -> pos.x == 1.0 + 2.0 * 0.05 = 1.10 m!
    const auto extrap = interp.sample(5, 1250.0);
    require(extrap.has_value() && extrap->extrapolated && !extrap->frozenStale,
            "Extrapolated past newest sample");
    require(std::fabs(extrap->position[0] - 1.10f) < 1e-4f,
            "Extrapolation strictly capped at 1 snapshot interval (50 ms)");
    require(interp.underrunCount() == 1u, "Underrun counter incremented");

    // At estimatedServerTime = 1600 ms -> renderTime = 1500 ms (450 ms > 300 ms stale threshold):
    const auto stale = interp.sample(5, 1600.0);
    require(stale.has_value() && stale->frozenStale && interp.needsBaselineRequest(),
            "Stale history must freeze and flag baseline request");

    // Epoch change clears all history cleanly.
    interp.setEpoch(2);
    require(interp.trackedEntityCount() == 0u && !interp.needsBaselineRequest(),
            "Epoch change clears RemoteInterpolator history");
  }
}

// --- 6. A7 / A11 Impairment Recovery (100 ms RTT, 20 ms jitter, 2% state loss) ---

struct ImpairmentReport {
  double finalPosErrorCm = 0.0;
  double finalRotErrorDeg = 0.0;
  double maxCorrectionMeters = 0.0;
  double p95CorrectionMeters = 0.0;
  std::uint64_t underruns = 0;
};

ImpairmentReport testA7ImpairmentRecovery() {
  const auto doc = buildRichPlaygroundDocument(30.0, false);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 101);
  const auto clientCfg = makeClientConfig(*sim, d3);

  NetworkImpairmentConfig imp;
  imp.seed = 0xA700112233445566ULL;
  imp.baseLatencyMs = 50; // 50 ms one-way => 100 ms RTT
  imp.jitterMs = 20;
  imp.replaceableDropProbability = 0.02; // 2% simulated state loss
  imp.reliableDropProbability = 0.0;

  InMemoryNetworkHub hub(TransportLimits{}, imp);
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  MatchServer server(cfg, std::move(sim), hub.server());

  std::uint64_t nowMs = 1000;
  auto t1 = hub.connectClient(nowMs);
  auto t2 = hub.connectClient(nowMs);
  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
  const auto colliders = MultiplayerClient::extractStaticColliders(d3.scenes[0]);
  c1.mutablePredictor().setStaticColliders(colliders);
  c2.mutablePredictor().setStaticColliders(colliders);

  require(c1.beginJoin(nowMs) && c2.beginJoin(nowMs), "Impairment recovery join");
  // Pump handshake + clock sync under 100 ms RTT.
  for (int i = 0; i < 40; ++i) {
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "Handshake tick");
    c1.poll(nowMs);
    c2.poll(nowMs);
  }
  require(c1.isJoined() && c2.isJoined() && c1.worldState().hasBaseline &&
              c2.worldState().hasBaseline,
          "Both clients joined and received baseline under 100 ms RTT");
  require(c1.clockSync().sampleCount() >= 1u, "ClockSync obtained Pong sample");

  // Verify local motion is visible on the VERY NEXT FRAME (0 ms local latency) under 100 ms RTT!
  const float xBefore = c1.presentation().findEntity("player_1")->position[0];
  nowMs += 16;
  const std::uint32_t firstMoveSeq =
      c1.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
  const float xNextFrame = c1.presentation().findEntity("player_1")->position[0];
  requireWithContext(xNextFrame > xBefore + 0.001f,
                     "Local motion must appear on the very next rendered frame under 100 ms RTT",
                     firstMoveSeq, server.currentTick());

  // Move Player 1 for 90 ticks (1.5 seconds) and Player 2 for 90 ticks under 100ms RTT / 20ms jitter / 2% loss.
  std::uint32_t lastSeq1 = firstMoveSeq;
  for (int tick = 0; tick < 90; ++tick) {
    nowMs += 16;
    const float dirX = (tick < 45) ? 1.0f : 0.0f;
    const float dirZ = (tick >= 45) ? 1.0f : 0.0f;
    lastSeq1 = c1.submitLocalInput({dirX, 0.0f, dirZ}, {0.0f, 0.0f}, false, {}, nowMs);
    (void)c2.submitLocalInput({0.0f, 0.0f, -1.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    requireWithContext(server.stepOnce(nowMs).succeeded, "Impaired movement tick", lastSeq1,
                       server.currentTick());
    c1.poll(nowMs);
    c2.poll(nowMs);
  }

  // Stop motion and recover delivery cleanly (0% loss for recovery window, keep 100 ms RTT + 20 ms jitter).
  imp.replaceableDropProbability = 0.0;
  hub.setImpairment(imp, false);
  for (int tick = 0; tick < 60; ++tick) { // 60 * 16.67ms = 1.0 second recovery window!
    nowMs += 17;
    lastSeq1 = c1.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    (void)c2.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    requireWithContext(server.stepOnce(nowMs).succeeded, "Recovery tick", lastSeq1,
                       server.currentTick());
    c1.poll(nowMs, 1.0f / 60.0f);
    c2.poll(nowMs, 1.0f / 60.0f);
  }

  // Compare client presentation pose vs authoritative server pose after 1 second.
  const auto &authWorld = server.replicator().latestWorld();
  const AuthoritativeEntityState *authP1 = nullptr;
  const AuthoritativeEntityState *authP2 = nullptr;
  for (const auto &ae : authWorld.entities) {
    if (ae.entityId == "player_1") {
      authP1 = &ae;
    } else if (ae.entityId == "player_2") {
      authP2 = &ae;
    }
  }
  requireWithContext(authP1 != nullptr && authP2 != nullptr, "Authoritative P1 & P2 exist",
                     lastSeq1, server.currentTick());

  const auto *c1ViewP1 = c1.presentation().findEntity("player_1");
  const auto *c1ViewP2 = c1.presentation().findEntity("player_2");
  requireWithContext(c1ViewP1 != nullptr && c1ViewP2 != nullptr, "C1 presentation has P1 & P2",
                     lastSeq1, server.currentTick());

  const double localPosErrM = ClientPredictor::distanceMeters(c1ViewP1->position, authP1->position);
  const double localRotErrDeg =
      ClientPredictor::quaternionAngleDegrees(c1ViewP1->rotation, authP1->rotation);
  const double remotePosErrM = ClientPredictor::distanceMeters(c1ViewP2->position, authP2->position);
  const double remoteRotErrDeg =
      ClientPredictor::quaternionAngleDegrees(c1ViewP2->rotation, authP2->rotation);

  const double maxPosErrM = std::max(localPosErrM, remotePosErrM);
  const double maxRotErrDeg = std::max(localRotErrDeg, remoteRotErrDeg);

  requireWithContext(maxPosErrM <= 0.05,
                     "Convergence position error must be <= 5 cm (actual=" +
                         std::to_string(maxPosErrM * 100.0) + " cm)",
                     lastSeq1, server.currentTick());
  requireWithContext(maxRotErrDeg <= 2.0,
                     "Convergence rotation error must be <= 2 deg (actual=" +
                         std::to_string(maxRotErrDeg) + " deg)",
                     lastSeq1, server.currentTick());

  const auto pm = c1.predictor().metrics();
  ImpairmentReport report;
  report.finalPosErrorCm = maxPosErrM * 100.0;
  report.finalRotErrorDeg = maxRotErrDeg;
  report.maxCorrectionMeters = pm.maxCorrectionMeters;
  report.p95CorrectionMeters = pm.p95CorrectionMeters;
  report.underruns = c1.interpolator().underrunCount();
  return report;
}

// --- 7. A7 / A11 Impairment Stress (200 ms RTT, 5% simulated state loss) ---

void testA7ImpairmentStress() {
  const auto doc = buildRichPlaygroundDocument(30.0, /*addSoundAndMusicScript=*/true);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 202);
  const auto clientCfg = makeClientConfig(*sim, d3);

  NetworkImpairmentConfig imp;
  imp.seed = 0x57E5500099887766ULL;
  imp.baseLatencyMs = 100; // 100 ms one-way => 200 ms RTT
  imp.jitterMs = 25;
  imp.replaceableDropProbability = 0.05; // 5% simulated state loss
  imp.reorderProbability = 0.15;
  imp.reorderExtraDelayMs = 20;

  InMemoryNetworkHub hub(TransportLimits{}, imp);
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  MatchServer server(cfg, std::move(sim), hub.server());

  std::uint64_t nowMs = 1000;
  auto t1 = hub.connectClient(nowMs);
  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  c1.mutablePredictor().setStaticColliders(MultiplayerClient::extractStaticColliders(d3.scenes[0]));
  require(c1.beginJoin(nowMs), "Stress client join");

  std::set<EventKey> seenGameplayEvents;
  std::uint32_t lastSeq = 0;

  for (int tick = 0; tick < 180; ++tick) {
    nowMs += 16;
    if (c1.isJoined()) {
      const float moveX = (tick % 60 < 30) ? 1.0f : -1.0f;
      lastSeq = c1.submitLocalInput({moveX, 0.0f, 0.0f}, {0.0f, 0.0f}, (tick % 45 == 0), {}, nowMs);
    }
    requireWithContext(server.stepOnce(nowMs).succeeded, "Stress server tick", lastSeq,
                       server.currentTick());
    c1.poll(nowMs);

    // Bounded queues invariant.
    requireWithContext(c1.predictor().historySize() <= clientCfg.predictor.maxHistoryEntries,
                       "Prediction history strictly bounded under stress", lastSeq,
                       server.currentTick());
    requireWithContext(server.telemetry().maxQueueBytes <= kMaxPeerSendQueueBytes,
                       "Server send queue strictly bounded under stress", lastSeq,
                       server.currentTick());

    // Zero duplicate gameplay events invariant!
    for (const auto &ev : c1.drainAcceptedEvents()) {
      if (!ev.persistent) {
        const EventKey key{ev.epoch, ev.tick, ev.ordinal};
        requireWithContext(!seenGameplayEvents.contains(key),
                           "Duplicate gameplay event delivered under 5% loss/reordering!", lastSeq,
                           server.currentTick());
        seenGameplayEvents.insert(key);
      }
    }
  }

  // Trigger clean recovery by explicit baseline request under stress!
  const std::uint64_t baselinesBefore = c1.baselinesReceived();
  require(c1.requestFreshBaseline(nowMs + 500), "Request baseline recovery under stress");
  nowMs += 500;
  for (int tick = 0; tick < 40; ++tick) {
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "Post-stress baseline recovery tick");
    c1.poll(nowMs);
  }
  requireWithContext(c1.baselinesReceived() > baselinesBefore,
                     "Stress client must recover via fresh baseline", lastSeq, server.currentTick());
}

// --- 8. Real Loopback WebSocket Delivery Stall Test (TCP/WS Retransmission Delay vs App Loss) ---

void testWebSocketDeliveryStallDistinction() {
  const auto doc = buildRichPlaygroundDocument(30.0, false);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 303);
  const auto clientCfg = makeClientConfig(*sim, d3);

  WebSocketServerTransport serverTransport;
  require(serverTransport.listen("127.0.0.1", 0), "Bind loopback WebSocket server");
  const std::uint16_t port = serverTransport.boundPort();

  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  MatchServer server(cfg, std::move(sim), serverTransport);

  auto nowWallMs = []() -> std::uint64_t {
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                          std::chrono::steady_clock::now().time_since_epoch())
                                          .count());
  };

  WebSocketClientTransport wsClient;
  require(wsClient.connect("127.0.0.1", port, "/match", nowWallMs()), "WS connect");
  MultiplayerClient client(clientCfg, wsClient, wsClient.serverConnectionId());
  client.mutablePredictor().setStaticColliders(
      MultiplayerClient::extractStaticColliders(d3.scenes[0]));

  auto waitUntil = [&](auto pred, bool stepServer, const char *errMsg) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!pred()) {
      require(std::chrono::steady_clock::now() < deadline, errMsg);
      const std::uint64_t t = nowWallMs();
      if (stepServer) {
        require(server.stepOnce(t).succeeded, "WS server tick");
      } else {
        server.pollNetwork(t);
      }
      client.poll(t);
      if (!pred()) {
        (void)serverTransport.waitForActivity(5);
      }
    }
  };

  waitUntil([&]() { return wsClient.isConnected(wsClient.serverConnectionId()); }, false,
            "WS handshake timed out");
  require(client.beginJoin(nowWallMs()), "WS beginJoin");
  waitUntil([&]() { return client.isJoined() && client.baselinesReceived() >= 1u; }, true,
            "WS join + baseline timed out");

  // Wait until client acks baseline and receives at least one delta over real loopback WebSocket.
  waitUntil([&]() { return client.deltasReceived() >= 2u; }, true, "WS initial deltas timed out");

  // Simulate a real TCP/WebSocket delivery stall (client temporarily stops polling socket reads
  // while server ticks 24 frames = 8 snapshot intervals & sends reliable + replaceable packets).
  const std::uint32_t tickBeforeStall = client.worldState().serverTick;
  const std::uint64_t baselineReqsBefore = client.baselineRequestsSent();
  for (int i = 0; i < 24; ++i) {
    require(server.stepOnce(nowWallMs()).succeeded, "Server steps during WS client stall");
    (void)serverTransport.waitForActivity(2);
  }

  // Resume client polling: TCP/WebSocket delivers queued reliable/ordered stream in order
  // (distinguishing TCP/WS delivery delay from application-layer packet loss — zero missing-baseline
  // errors caused by out-of-order drops!).
  waitUntil([&]() { return client.worldState().serverTick > tickBeforeStall + 18u; }, true,
            "WS client failed to catch up after delivery stall");

  require(client.isJoined() && wsClient.isConnected(wsClient.serverConnectionId()),
          "WS client stayed connected and caught up cleanly after delivery stall");
  require(client.baselineRequestsSent() == baselineReqsBefore,
          "Ordered WebSocket delivery stall must not trigger spurious missing-baseline resets");

  server.shutdown(nowWallMs());
  serverTransport.close();
}

// --- 9. 4-Player Physics Playground Integration + 20 Hz Bandwidth Measurement ---

struct BandwidthReport {
  double avgBaselineBytes = 0.0;
  double avgDeltaBytes = 0.0;
  double avgDownstreamKiBPerSecPerClient = 0.0;
  std::uint64_t deltaPackets = 0;
  std::uint64_t baselinePackets = 0;
};

BandwidthReport testFourPlayerPlaygroundAndBandwidth() {
  const auto doc = buildRichPlaygroundDocument(30.0, false);
  const auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 404);
  const auto clientCfg = makeClientConfig(*sim, d3);

  InMemoryNetworkHub hub;
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 30000;
  MatchServer server(cfg, std::move(sim), hub.server());

  std::uint64_t nowMs = 10000;
  const auto colliders = MultiplayerClient::extractStaticColliders(d3.scenes[0]);

  std::vector<std::unique_ptr<InMemoryClientTransport>> transports;
  std::vector<std::unique_ptr<MultiplayerClient>> clients;
  for (int i = 0; i < 4; ++i) {
    auto tr = hub.connectClient(nowMs);
    auto cl = std::make_unique<MultiplayerClient>(clientCfg, *tr, tr->connectionId());
    cl->mutablePredictor().setStaticColliders(colliders);
    require(cl->beginJoin(nowMs), "4P client join");
    transports.push_back(std::move(tr));
    clients.push_back(std::move(cl));
  }
  server.pollNetwork(nowMs);
  for (auto &cl : clients) {
    cl->poll(nowMs);
    require(cl->isJoined() && cl->baselinesReceived() == 1u, "All 4 players joined with baseline");
  }
  // Deliver initial SnapshotAcks to server so steady-state delta measurement begins immediately.
  server.pollNetwork(nowMs);

  // Run 3 seconds (180 ticks at 60 Hz => 60 snapshots at 20 Hz per client) of active 4-player play:
  // - P1 pushes shared crate (+X)
  // - P2 moves toward crate (+X, -Z)
  // - P3 rides moving_platform
  // - P4 pushes toward hinged door_leaf
  const std::uint64_t measureStartBytes = server.replicator().totalBandwidth().totalBytes();
  constexpr int kMeasureTicks = 180;
  float maxAbsP3X = 0.0f;
  float maxAbsPlatX = 0.0f;
  for (int tick = 0; tick < kMeasureTicks; ++tick) {
    nowMs += 16;
    (void)clients[0]->submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    (void)clients[1]->submitLocalInput({0.8f, 0.0f, -0.6f}, {0.0f, 0.0f}, false, {}, nowMs);
    (void)clients[2]->submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    (void)clients[3]->submitLocalInput({-0.6f, 0.0f, 0.8f}, {0.0f, 0.0f}, false, {}, nowMs);
    require(server.stepOnce(nowMs).succeeded, "4P playground step");
    for (auto &cl : clients) {
      cl->poll(nowMs);
    }
    if (const auto *p3Cur = clients[2]->worldState().findByEntityId("player_3")) {
      maxAbsP3X = std::max(maxAbsP3X, std::fabs(p3Cur->position[0]));
    }
    if (const auto *plCur = clients[2]->worldState().findByEntityId("moving_platform")) {
      maxAbsPlatX = std::max(maxAbsPlatX, std::fabs(plCur->position[0]));
    }
  }
  const std::uint64_t measureEndBytes = server.replicator().totalBandwidth().totalBytes();
  const double durationSec = static_cast<double>(kMeasureTicks) / 60.0; // 3.0 seconds
  const double totalKiBPerSec =
      (static_cast<double>(measureEndBytes - measureStartBytes) / durationSec) / 1024.0;
  const double avgKiBPerSecPerClient = totalKiBPerSec / 4.0;

  // Verify A11 network budget (< 100 KiB/s per client at 20 Hz)!
  require(avgKiBPerSecPerClient > 0.0 && avgKiBPerSecPerClient < 100.0,
          "20 Hz downstream bandwidth per client must be < 100 KiB/s (actual=" +
              std::to_string(avgKiBPerSecPerClient) + " KiB/s)");

  // Verify every client received deltas and can build an immutable NativeFrame3D presentation view!
  for (int i = 0; i < 4; ++i) {
    require(clients[i]->deltasReceived() >= 50u, "Every client receives steady 20 Hz deltas");
    const auto nativeFrame = clients[i]->buildNativeFrame();
    require(std::holds_alternative<schema::NativeFrame3D>(nativeFrame),
            "MultiplayerClient produces NativeFrame3D");
    const auto &f3 = std::get<schema::NativeFrame3D>(nativeFrame);
    require(f3.sceneId == "playground" && f3.entities.size() >= 10u,
            "NativeFrame3D contains replicated scene entities");
  }

  // Verify Player 3 (on moving_platform) moved horizontally with the kinematic platform!
  const auto *p3Ent = clients[2]->worldState().findByEntityId("player_3");
  require(p3Ent != nullptr && maxAbsP3X > 0.05f,
          "Player 3 must ride moving_platform with inherited platform velocity (maxAbsP3X=" +
              std::to_string(maxAbsP3X) + ", maxAbsPlatX=" + std::to_string(maxAbsPlatX) +
              ", finalP3X=" + std::to_string(p3Ent ? p3Ent->position[0] : 0.0f) + ")");

  // Scene transition while Player 2 is suspended/disconnected!
  clients[1]->suspend(nowMs, DisconnectReason::Timeout);
  server.pollNetwork(nowMs);
  nowMs += 16;
  (void)clients[0]->submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false,
                                     {ActionInput{"switch_scene", true}}, nowMs);
  for (int i = 0; i < 6; ++i) {
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "Scene transition while P2 suspended");
    clients[0]->poll(nowMs);
    clients[2]->poll(nowMs);
    clients[3]->poll(nowMs);
  }
  require(server.matchEpoch() == 2u, "Server transitioned to epoch 2");
  require(clients[0]->worldState().sceneId == "playground_b" &&
              clients[2]->worldState().sceneId == "playground_b" &&
              clients[3]->worldState().sceneId == "playground_b",
          "Connected clients transitioned to playground_b");

  // Player 2 reconnects within grace window and immediately receives epoch-2 baseline for playground_b!
  auto t2Reconn = hub.connectClient(nowMs);
  require(clients[1]->resumeWithTransport(*t2Reconn, t2Reconn->connectionId(), nowMs),
          "P2 reconnects after scene transition");
  server.pollNetwork(nowMs);
  clients[1]->poll(nowMs);
  require(clients[1]->isJoined() && clients[1]->matchEpoch() == 2u &&
              clients[1]->worldState().sceneId == "playground_b",
          "Reconnected P2 receives fresh epoch-2 baseline for playground_b");
  require(clients[1]->worldState().roster.size() == 4u,
          "Roster retains exactly 4 unique players with no duplicate entries");

  const auto bw = server.replicator().totalBandwidth();
  BandwidthReport report;
  report.avgBaselineBytes = bw.averageBaselineBytes();
  report.avgDeltaBytes = bw.averageDeltaBytes();
  report.avgDownstreamKiBPerSecPerClient = avgKiBPerSecPerClient;
  report.deltaPackets = bw.deltaPackets;
  report.baselinePackets = bw.baselinePackets;
  return report;
}

// --- 10. Astra Area 1 Replication Regression Tests (A1-F5, A1-F6, A1-F9, A1-F10) ---

void testAstraArea1ReplicationRegressions() {
  // A1-F5: Stale acks older than the 16-snapshot window or predating a baseline reset must be
  // ignored without wiping newer in-flight snapshots.
  {
    ServerReplicator rep;
    rep.onSceneTransition(1, 0);
    rep.registerPeer(10, 1, 0);

    AuthoritativeWorldState world;
    world.matchEpoch = 1;
    world.sceneId = "playground";
    AuthoritativeEntityState ent;
    ent.entityId = "crate";
    ent.position = {1.0f, 0.0f, 0.0f};
    world.entities = {ent};

    std::vector<std::uint32_t> sentIds;
    for (std::uint32_t i = 1; i <= 20; ++i) {
      world.serverTick = i;
      world.entities[0].position[0] = static_cast<float>(i);
      rep.updateWorldState(world);
      auto pkt = rep.buildSnapshotForPeer(10, i * 16);
      require(pkt.has_value() && pkt->isBaseline, "A1-F5 unacked snapshots stay baselines");
      sentIds.push_back(pkt->snapshotId);
    }
    // Snapshots 1..4 were evicted from the 16-entry window; [5..20] remain in flight.
    rep.onSnapshotAck(10, sentIds[0], 1); // Stale ack for evicted snapshot 1.
    const auto bwAfterStale = rep.peerBandwidth(10);
    require(bwAfterStale.has_value() && bwAfterStale->baselineResets == 0u &&
                bwAfterStale->staleAcksIgnored == 1u,
            "A1-F5 evicted ack must be ignored as stale without calling requestBaselineForPeer");

    // Acknowledging retained snapshot 5 must succeed and immediately transition to deltas!
    rep.onSnapshotAck(10, sentIds[4], 1);
    require(rep.peerHasAckedBaseline(10) && rep.peerAckedSnapshotId(10) == sentIds[4],
            "A1-F5 retained snapshot 5 must still be intact and acknowledge cleanly");

    world.serverTick = 21;
    world.entities[0].position[0] = 21.0f;
    rep.updateWorldState(world);
    auto deltaPkt = rep.buildSnapshotForPeer(10, 21 * 16);
    require(deltaPkt.has_value() && !deltaPkt->isBaseline,
            "A1-F5 peer must immediately switch to delta snapshots after acknowledging retained snapshot");

    // Recovery boundary: explicit baseline reset (snapshotId == 0) must not be invalidated by
    // late acks predating that reset.
    const std::uint32_t preResetSnapId = deltaPkt->snapshotId;
    rep.onSnapshotAck(10, 0, 1); // Explicit baseline reset.
    world.serverTick = 22;
    rep.updateWorldState(world);
    auto recoveryBaseline = rep.buildSnapshotForPeer(10, 22 * 16);
    require(recoveryBaseline.has_value() && recoveryBaseline->isBaseline,
            "A1-F5 explicit reset produces fresh recovery baseline");

    const std::uint64_t resetsBefore = rep.peerBandwidth(10)->baselineResets;
    rep.onSnapshotAck(10, preResetSnapId, 1); // Late ack predating recovery boundary!
    require(rep.peerBandwidth(10)->baselineResets == resetsBefore,
            "A1-F5 late ack predating reset must not trigger another baseline reset");
    rep.onSnapshotAck(10, recoveryBaseline->snapshotId, 1);
    require(rep.peerHasAckedBaseline(10) &&
                rep.peerAckedSnapshotId(10) == recoveryBaseline->snapshotId,
            "A1-F5 recovery baseline must acknowledge cleanly");
  }

  // A1-F6: Sub-1e-5 float increments and sub-1e-9 numeric prop increments must have zero cumulative drift.
  {
    ServerReplicator rep;
    rep.onSceneTransition(1, 0);
    rep.registerPeer(20, 1, 0);

    AuthoritativeWorldState world;
    world.matchEpoch = 1;
    world.serverTick = 1;
    world.sceneId = "drift_scene";
    AuthoritativeEntityState ent;
    ent.entityId = "crawler";
    ent.position = {0.0f, 0.0f, 0.0f};
    AuthoritativeProp chargeProp;
    chargeProp.prop.key = "charge";
    chargeProp.prop.kind = ReplicatedPropKind::Number;
    chargeProp.prop.numberValue = 0.0;
    ent.props.push_back(chargeProp);
    world.entities = {ent};
    rep.updateWorldState(world);

    ClientWorldState clientState;
    EventDeduplicator dedup;
    auto basePkt = rep.buildSnapshotForPeer(20, 100);
    require(basePkt.has_value() && basePkt->isBaseline, "A1-F6 initial baseline");
    const auto &baseMsg = std::get<SnapshotBaselineMessage>(basePkt->payload);
    require(applyBaselineSnapshot(clientState, 1, baseMsg, dedup).status ==
                SnapshotApplyStatus::Applied,
            "A1-F6 apply baseline");
    rep.onSnapshotAck(20, baseMsg.snapshotId, 1);

    constexpr int kSteps = 4000;
    for (int step = 1; step <= kSteps; ++step) {
      world.serverTick = static_cast<std::uint32_t>(step + 1);
      world.entities[0].position[0] = static_cast<float>(step) * 5e-6f;
      world.entities[0].props[0].prop.numberValue = static_cast<double>(step) * 5e-10;
      rep.updateWorldState(world);

      auto pkt = rep.buildSnapshotForPeer(20, static_cast<std::uint64_t>(step) * 16 + 100);
      require(pkt.has_value() && !pkt->isBaseline, "A1-F6 delta emitted");
      const auto &deltaMsg = std::get<SnapshotDeltaMessage>(pkt->payload);
      require(applyDeltaSnapshot(clientState, 1, deltaMsg, dedup).status ==
                  SnapshotApplyStatus::Applied,
              "A1-F6 apply delta");
      rep.onSnapshotAck(20, deltaMsg.snapshotId, 1);
    }

    const auto *clientEnt = clientState.findByEntityId("crawler");
    require(clientEnt != nullptr && clientEnt->props.size() == 1u, "A1-F6 entity exists on client");
    const float posErr = std::fabs(clientEnt->position[0] - world.entities[0].position[0]);
    const double propErr =
        std::fabs(clientEnt->props[0].numberValue - world.entities[0].props[0].prop.numberValue);
    require(posErr <= 1e-5f,
            "A1-F6 client position must track authoritative position with zero cumulative drift (err=" +
                std::to_string(posErr) + ", clientX=" + std::to_string(clientEnt->position[0]) +
                ", authX=" + std::to_string(world.entities[0].position[0]) + ")");
    require(propErr <= 1e-9,
            "A1-F6 client numeric prop must track authoritative value with zero cumulative drift (err=" +
                std::to_string(propErr) + ")");
  }

  // A1-F9: Overflow transient events (> 256 per snapshot) must carry over into subsequent snapshots
  // without being skipped when the first snapshot is acknowledged.
  {
    ServerReplicator rep;
    rep.onSceneTransition(1, 0);
    rep.registerPeer(30, 1, 0);

    AuthoritativeWorldState world;
    world.matchEpoch = 1;
    world.serverTick = 100;
    world.sceneId = "events_scene";
    rep.updateWorldState(world);

    ClientWorldState clientState;
    EventDeduplicator dedup;
    auto basePkt = rep.buildSnapshotForPeer(30, 100);
    const auto &baseMsg = std::get<SnapshotBaselineMessage>(basePkt->payload);
    require(applyBaselineSnapshot(clientState, 1, baseMsg, dedup).status ==
                SnapshotApplyStatus::Applied,
            "A1-F9 baseline applied");
    rep.onSnapshotAck(30, baseMsg.snapshotId, 1);

    // Tick 101: 180 transient events (ordinals 0..179).
    world.serverTick = 101;
    world.transientEvents.clear();
    for (std::uint16_t ord = 0; ord < 180; ++ord) {
      world.transientEvents.push_back(
          ReplicatedEvent{1, 101, ord, "hit", "e1", "t101_" + std::to_string(ord), false});
    }
    rep.updateWorldState(world);

    // Tick 102: 120 transient events (ordinals 0..119) -> 300 total events queued!
    world.serverTick = 102;
    world.transientEvents.clear();
    for (std::uint16_t ord = 0; ord < 120; ++ord) {
      world.transientEvents.push_back(
          ReplicatedEvent{1, 102, ord, "hit", "e2", "t102_" + std::to_string(ord), false});
    }
    rep.updateWorldState(world);

    std::set<EventKey> receivedKeys;
    // Delta 1 at tick 102 carries first 256 events (180 from tick 101 + 76 from tick 102).
    auto d1Pkt = rep.buildSnapshotForPeer(30, 150);
    require(d1Pkt.has_value() && !d1Pkt->isBaseline, "A1-F9 delta 1 emitted");
    const auto &d1Msg = std::get<SnapshotDeltaMessage>(d1Pkt->payload);
    require(d1Msg.events.size() == kMaxEventsPerSnapshot, "A1-F9 delta 1 fills 256-event cap");
    auto res1 = applyDeltaSnapshot(clientState, 1, d1Msg, dedup);
    require(res1.status == SnapshotApplyStatus::Applied &&
                res1.acceptedEvents.size() == kMaxEventsPerSnapshot,
            "A1-F9 delta 1 applies 256 events");
    for (const auto &ev : res1.acceptedEvents) {
      require(receivedKeys.insert(EventKey{ev.epoch, ev.tick, ev.ordinal}).second,
              "A1-F9 no duplicate event in delta 1");
    }
    rep.onSnapshotAck(30, d1Msg.snapshotId, 1);

    // Tick 103 adds 10 more events; Delta 2 MUST still deliver the remaining 44 events from tick 102
    // plus the 10 new events from tick 103 (54 total)!
    world.serverTick = 103;
    world.transientEvents.clear();
    for (std::uint16_t ord = 0; ord < 10; ++ord) {
      world.transientEvents.push_back(
          ReplicatedEvent{1, 103, ord, "hit", "e3", "t103_" + std::to_string(ord), false});
    }
    rep.updateWorldState(world);

    auto d2Pkt = rep.buildSnapshotForPeer(30, 200);
    require(d2Pkt.has_value() && !d2Pkt->isBaseline, "A1-F9 delta 2 emitted");
    const auto &d2Msg = std::get<SnapshotDeltaMessage>(d2Pkt->payload);
    require(d2Msg.events.size() == 54u,
            "A1-F9 delta 2 must carry 44 overflow events from tick 102 + 10 events from tick 103 (got=" +
                std::to_string(d2Msg.events.size()) + ")");
    auto res2 = applyDeltaSnapshot(clientState, 1, d2Msg, dedup);
    require(res2.status == SnapshotApplyStatus::Applied && res2.acceptedEvents.size() == 54u,
            "A1-F9 delta 2 applies all 54 remaining events");
    for (const auto &ev : res2.acceptedEvents) {
      require(receivedKeys.insert(EventKey{ev.epoch, ev.tick, ev.ordinal}).second,
              "A1-F9 no duplicate event in delta 2");
    }
    rep.onSnapshotAck(30, d2Msg.snapshotId, 1);
    require(receivedKeys.size() == 310u,
            "A1-F9 all 310 transient events delivered with zero drops and zero duplicates");
  }

  // A1-F10: Persistent effect additions and removals synchronize through deltas and match fresh
  // baselines (both wire codec + end-to-end Session/MatchServer music start & stop).
  {
    // Wire rejection of persistentRemoved=true without persistent=true.
    {
      bool threwInvalid = false;
      try {
        SnapshotDeltaMessage badDelta;
        badDelta.snapshotId = 2;
        badDelta.baselineSnapshotId = 1;
        badDelta.dimension = 3;
        ReplicatedEvent badEv;
        badEv.epoch = 1;
        badEv.tick = 2;
        badEv.kind = "music";
        badEv.detail = "theme_a";
        badEv.persistent = false;
        badEv.persistentRemoved = true;
        badDelta.events.push_back(badEv);
        Packet pkt;
        pkt.header.flags = kPacketFlagReplaceable;
        pkt.header.matchEpoch = 1;
        pkt.header.sequence = 1;
        pkt.header.tick = 2;
        pkt.payload = badDelta;
        (void)encodePacket(pkt);
      } catch (const Error &) {
        threwInvalid = true;
      }
      require(threwInvalid, "A1-F10 encoder must reject persistentRemoved without persistent");
    }

    // End-to-end Session + MatchServer + MultiplayerClient: music starts AFTER baseline ack,
    // then stops via stopAudio. Connected P1 and late-joining P2/P3 must hold identical state.
    auto doc = buildRichPlaygroundDocument(30.0, /*addSoundAndMusicScript=*/false);
    auto &d3 = std::get<schema::NativeGame3dDocument>(doc);

    schema::NativeGameScript musicScript;
    musicScript.id = "music_toggle";
    musicScript.language = schema::NativeGameScriptLanguage::Luau;
    musicScript.source =
        "return function(ctx)\n"
        "  local cmds = ctx.array()\n"
        "  if ctx.tick == 6 then\n"
        "    table.insert(cmds, { kind = 'audio', id = 'boss_voice', assetId = 'boss_theme', volume = 0.8, loop = true, bus = 'music', music = true })\n"
        "  end\n"
        "  if ctx.tick == 20 then\n"
        "    table.insert(cmds, { kind = 'stopAudio', voiceId = 'boss_voice' })\n"
        "  end\n"
        "  return { state = { tick = ctx.tick }, commands = cmds }\n"
        "end";
    musicScript.stateVersion = 1;
    musicScript.omittedFields_.reset();
    d3.scripts.push_back(std::move(musicScript));

    schema::NativeGameAsset bossTheme;
    bossTheme.id = "boss_theme";
    bossTheme.kind = schema::NativeGameAssetKind::Audio;
    bossTheme.digest = "0000000000000000000000000000000000000000000000000000000000000002";
    bossTheme.path = "audio/boss.ogg";
    bossTheme.size = 1024;
    bossTheme.omittedFields_.reset();
    d3.assets.push_back(bossTheme);

    schema::NativeGameEntity musicEnt;
    musicEnt.id = "music_ctrl";
    musicEnt.name = "Music Controller";
    musicEnt.transform.omittedFields_.reset();
    schema::NativeGameBehavior bh;
    bh.id = "toggle";
    bh.scriptId = "music_toggle";
    bh.omittedFields_.reset();
    musicEnt.behaviors.push_back(std::move(bh));
    musicEnt.omittedFields_.reset();
    d3.scenes[0].entities.push_back(std::move(musicEnt));

    auto sim = std::make_unique<SessionMatchSimulation>(doc, 55);
    const auto clientCfg = makeClientConfig(*sim, d3);

    InMemoryNetworkHub hub;
    MatchServerConfig cfg;
    cfg.maxPlayers = 4;
    cfg.tickRate = 60;
    cfg.snapshotRate = 20;
    MatchServer server(cfg, std::move(sim), hub.server());

    std::uint64_t nowMs = 1000;
    auto t1 = hub.connectClient(nowMs);
    MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
    require(c1.beginJoin(nowMs), "A1-F10 P1 join");
    server.pollNetwork(nowMs);
    c1.poll(nowMs);
    server.pollNetwork(nowMs); // Deliver P1 baseline ack so P1 is now in delta mode!
    require(c1.worldState().persistentEffects.empty(),
            "A1-F10 initial baseline has no persistent music");

    // Run through tick 12: music starts on tick 6 while P1 is receiving deltas!
    for (int i = 0; i < 12; ++i) {
      nowMs += 16;
      require(server.stepOnce(nowMs).succeeded, "A1-F10 pre-stop tick");
      c1.poll(nowMs);
    }
    require(c1.deltasReceived() > 0u, "A1-F10 P1 received deltas");
    require(c1.baselinesReceived() == 1u, "A1-F10 P1 synced persistent music via delta");

    auto hasMusic = [](const ClientWorldState &ws, std::string_view detail) {
      return std::any_of(ws.persistentEffects.begin(), ws.persistentEffects.end(),
                         [&](const ReplicatedEvent &pe) {
                           return pe.persistent && !pe.persistentRemoved && pe.kind == "music" &&
                                  pe.detail == detail;
                         });
    };
    require(hasMusic(c1.worldState(), "boss_theme"),
            "A1-F10 connected P1 must receive started persistent music via delta");

    // Late joiner P2 gets fresh baseline with boss_theme active; matches P1!
    auto t2 = hub.connectClient(nowMs);
    MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
    require(c2.beginJoin(nowMs), "A1-F10 P2 join");
    server.pollNetwork(nowMs);
    c2.poll(nowMs);
    server.pollNetwork(nowMs);
    require(hasMusic(c2.worldState(), "boss_theme"),
            "A1-F10 late-joining P2 baseline has active boss_theme");

    // Run through tick 27: stopAudio stops boss_theme on tick 20!
    for (int i = 0; i < 15; ++i) {
      nowMs += 16;
      require(server.stepOnce(nowMs).succeeded, "A1-F10 post-stop tick");
      c1.poll(nowMs);
      c2.poll(nowMs);
    }
    require(!hasMusic(c1.worldState(), "boss_theme") && c1.worldState().persistentEffects.empty(),
            "A1-F10 connected P1 must remove stopped persistent music via delta");
    require(!hasMusic(c2.worldState(), "boss_theme") && c2.worldState().persistentEffects.empty(),
            "A1-F10 connected P2 must remove stopped persistent music via delta");

    // Late joiner P3 gets fresh baseline with empty persistentEffects; matches P1 & P2!
    auto t3 = hub.connectClient(nowMs);
    MultiplayerClient c3(clientCfg, *t3, t3->connectionId());
    require(c3.beginJoin(nowMs), "A1-F10 P3 join");
    server.pollNetwork(nowMs);
    c3.poll(nowMs);
    require(c3.worldState().persistentEffects.empty(),
            "A1-F10 late-joining P3 baseline matches connected clients with empty persistentEffects");
  }
}

} // namespace

int main() {
  try {
    testA6LateJoinAndA8PhysicsWiring();
    testA6DroppedBaselineAndOwnerVisibility();
    testA6HandleReuseStaleGenAndSceneTransition();
    testA6ReconnectGraceWindow();
    testA7PredictorAndInterpolatorContracts();
    const auto impReport = testA7ImpairmentRecovery();
    testA7ImpairmentStress();
    testWebSocketDeliveryStallDistinction();
    const auto bwReport = testFourPlayerPlaygroundAndBandwidth();
    testAstraArea1ReplicationRegressions();

    std::cout << std::fixed << std::setprecision(3);
    std::cout << "game-replication-tests PASSED (10 suites)\n";
    std::cout << "  A11 Impairment Recovery (100ms RTT, 20ms jitter, 2% loss): "
              << "finalPosErr=" << impReport.finalPosErrorCm << " cm (target <=5 cm), "
              << "finalRotErr=" << impReport.finalRotErrorDeg << " deg (target <=2 deg), "
              << "maxCorr=" << impReport.maxCorrectionMeters << " m, "
              << "p95Corr=" << impReport.p95CorrectionMeters << " m, "
              << "underruns=" << impReport.underruns << "\n";
    std::cout << "  A11 Bandwidth (4-player playground @ 20 Hz): "
              << "avgDownstream=" << bwReport.avgDownstreamKiBPerSecPerClient
              << " KiB/s per client (target <100 KiB/s), "
              << "avgBaseline=" << bwReport.avgBaselineBytes << " B, "
              << "avgDelta=" << bwReport.avgDeltaBytes << " B, "
              << "baselines=" << bwReport.baselinePackets
              << ", deltas=" << bwReport.deltaPackets << "\n";
    return 0;
  } catch (const std::exception &ex) {
    std::cerr << "game-replication-tests FAILED: " << ex.what() << '\n';
    return 1;
  }
}
