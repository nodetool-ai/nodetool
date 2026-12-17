#include "core/Error.h"
#include "core/Session.h"
#include "document/Document.h"
#include "multiplayer/MultiplayerClient.h"
#include "network/InMemoryTransport.h"
#include "network/Protocol.h"
#include "network/WebSocketTransport.h"
#include "platform/android/AndroidPlatformAdapter.h"
#include "physics/World2D.h"
#include "server/MatchServer.h"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <memory>
#include <numbers>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool::game;
using namespace nodetool::game::net;
using namespace nodetool::game::multiplayer;
using namespace nodetool::game::server;
using namespace nodetool::game::platform::android;

namespace {

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error("MultiplayerPlaygroundTest failed: " + message);
  }
}

double distance3D(const std::array<float, 3> &a, const std::array<double, 3> &b) {
  const double dx = static_cast<double>(a[0]) - b[0];
  const double dy = static_cast<double>(a[1]) - b[1];
  const double dz = static_cast<double>(a[2]) - b[2];
  return std::sqrt(dx * dx + dy * dy + dz * dz);
}

double quatAngleDegrees(const std::array<float, 4> &a, const std::array<double, 4> &b) {
  const double dot = std::clamp(std::abs(static_cast<double>(a[0]) * b[0] +
                                         static_cast<double>(a[1]) * b[1] +
                                         static_cast<double>(a[2]) * b[2] +
                                         static_cast<double>(a[3]) * b[3]),
                                0.0, 1.0);
  return 2.0 * std::acos(dot) * (180.0 / std::numbers::pi);
}

double yawFromQuat(const std::array<double, 4> &q) {
  const double sinyCosp = 2.0 * (q[3] * q[1] + q[0] * q[2]);
  const double cosyCosp = 1.0 - 2.0 * (q[1] * q[1] + q[2] * q[2]);
  return std::atan2(sinyCosp, cosyCosp);
}

std::string findUiText3D(const schema::NativeFrame3D &frame, std::string_view id) {
  if (!frame.ui.has_value()) {
    return {};
  }
  for (const auto &node : frame.ui->nodes) {
    if (const auto *t = std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
      if (t->id == id) {
        return t->text;
      }
    }
  }
  return {};
}

const schema::NativeFrameEntity3D *findFrameEntity3D(const schema::NativeFrame3D &frame,
                                                     std::string_view id) {
  for (const auto &e : frame.entities) {
    if (e.id == id) {
      return &e;
    }
  }
  return nullptr;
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

struct WsClientHarness {
  std::unique_ptr<WebSocketClientTransport> transport;
  std::unique_ptr<MultiplayerClient> client;
  bool joinSent = false;
};

void pumpWsHandshake(MatchServer &server, WebSocketServerTransport &serverTransport,
                     std::vector<WsClientHarness *> &clients, std::uint64_t &nowMs,
                     int maxRounds = 300) {
  for (int round = 0; round < maxRounds; ++round) {
    nowMs += 5;
    server.pollNetwork(nowMs);
    bool allReady = true;
    for (auto *c : clients) {
      if (!c || !c->transport || !c->client) {
        continue;
      }
      c->transport->poll(nowMs);
      if (!c->joinSent && c->transport->isConnected(c->transport->serverConnectionId())) {
        c->joinSent = c->client->beginJoin(nowMs);
      }
      if (c->joinSent) {
        c->client->poll(nowMs, 1.0f / 60.0f);
      }
      if (!c->client->isJoined() || !c->client->presentation().valid) {
        allReady = false;
      }
    }
    server.pollNetwork(nowMs);
    if (allReady) {
      return;
    }
    (void)serverTransport.waitForActivity(2);
  }
}

void pumpWsStep(MatchServer &server, WebSocketServerTransport &serverTransport,
                std::vector<WsClientHarness *> &clients, std::uint64_t &nowMs) {
  nowMs += 17;
  // Drain client->server frames across loopback sockets before stepping.
  for (int i = 0; i < 3; ++i) {
    for (auto *c : clients) {
      if (c && c->transport && c->client) {
        c->client->poll(nowMs, 0.0f);
      }
    }
    server.pollNetwork(nowMs);
    (void)serverTransport.waitForActivity(1);
  }
  const auto status = server.stepOnce(nowMs);
  require(status.succeeded, "MatchServer::stepOnce failed: " + status.errorMessage);
  for (int i = 0; i < 4; ++i) {
    server.pollNetwork(nowMs);
    for (auto *c : clients) {
      if (c && c->transport && c->client) {
        c->client->poll(nowMs, i == 0 ? (1.0f / 60.0f) : 0.0f);
      }
    }
    (void)serverTransport.waitForActivity(1);
  }
}

// --- Scenarios 1, 2, 3, 4: Real loopback WebSocket 4-player match ---
// 1. Four clients join the same MatchServer (plus 5th rejected as RoomFull).
// 2. Independent movement, jumps, per-player cameras, private HUDs, owner-only props.
// 3. Two players cooperatively push the shared physical wood crate.
// 4. Player 3 rides moving platform (inheritPlatformVelocity) & Player 4 opens hinged door.
void testScenarios1To4LoopbackFourPlayerMatch() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);
  require(doc3d.multiplayer.has_value() && doc3d.multiplayer->enabled,
          "Full playground must have multiplayer enabled");
  require(doc3d.physicsMaterials.has_value() && doc3d.physicsMaterials->size() == 3u,
          "Full playground must define ice, rubber, and wood physicsMaterials");
  require(doc3d.touchControls.has_value() && doc3d.touchControls->enabled,
          "Full playground must define touchControls");
  require(doc3d.scenes[0].joints.has_value() && doc3d.scenes[0].joints->size() == 1u,
          "Full playground must define hinge joint");

  WebSocketServerTransport serverTransport;
  require(serverTransport.listen("127.0.0.1", 0),
          "WebSocketServerTransport listen failed: " + serverTransport.lastError());
  const std::uint16_t port = serverTransport.boundPort();
  require(port > 0, "Expected non-zero ephemeral loopback port");

  auto sim = std::make_unique<SessionMatchSimulation>(doc, 101);
  auto *simPtr = sim.get();
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 30000;
  MatchServer server(cfg, std::move(sim), serverTransport);

  const auto clientCfg = makeClientConfig(*simPtr, doc3d);
  std::uint64_t nowMs = 1000;

  // Scenario 1: Connect 4 clients over real loopback WebSocket (handshake each so slots 0..3
  // bind deterministically regardless of kernel TCP accept scheduling).
  std::vector<std::unique_ptr<WsClientHarness>> ownedClients;
  std::vector<WsClientHarness *> clientPtrs;
  for (int i = 0; i < 4; ++i) {
    auto h = std::make_unique<WsClientHarness>();
    h->transport = std::make_unique<WebSocketClientTransport>();
    require(h->transport->connect("127.0.0.1", port, "/", nowMs),
            "Loopback WS connect failed: " + h->transport->lastError());
    h->client = std::make_unique<MultiplayerClient>(clientCfg, *h->transport,
                                                    h->transport->serverConnectionId());
    h->client->mutablePredictor().setStaticColliders(
        MultiplayerClient::extractStaticColliders(doc3d.scenes[0]));
    clientPtrs.push_back(h.get());
    ownedClients.push_back(std::move(h));
    pumpWsHandshake(server, serverTransport, clientPtrs, nowMs);
  }

  require(server.joinedPlayerCount() == 4u, "Scenario 1: expected 4 joined players on server");
  for (int i = 0; i < 4; ++i) {
    require(ownedClients[i]->client->isJoined(), "Scenario 1: client must be joined");
    require(ownedClients[i]->client->presentation().valid,
            "Scenario 1: client must have valid initial baseline");
    require(ownedClients[i]->client->spawnSlot() == static_cast<std::uint16_t>(i),
            "Scenario 1: client spawn slot mismatch");
    require(ownedClients[i]->client->controlledEntityId() ==
                ("player_" + std::to_string(i + 1)),
            "Scenario 1: controlled entity mismatch");
    require(ownedClients[i]->client->presentation().sceneId == "playground",
            "Scenario 1: expected playground scene");

    // Verify owner-only property isolation across all 4 clients.
    const std::string ownSecret = "PRIVATE_P" + std::to_string(i + 1);
    bool sawOwnSecret = false;
    for (const auto &pe : ownedClients[i]->client->presentation().entities) {
      for (const auto &prop : pe.props) {
        if (prop.key == "owner_secret") {
          require(pe.entityId == ownedClients[i]->client->controlledEntityId(),
                  "Scenario 1: leaked another player's owner_secret");
          require(prop.stringValue == ownSecret, "Scenario 1: own secret mismatch");
          sawOwnSecret = true;
        }
      }
    }
    require(sawOwnSecret, "Scenario 1: player did not receive own owner_secret");
  }

  // Verify 5th client is rejected as RoomFull.
  {
    WebSocketClientTransport extraTransport;
    require(extraTransport.connect("127.0.0.1", port, "/", nowMs), "5th WS connect failed");
    MultiplayerClient extraClient(clientCfg, extraTransport, extraTransport.serverConnectionId());
    bool extraJoinSent = false;
    for (int r = 0; r < 150; ++r) {
      nowMs += 5;
      server.pollNetwork(nowMs);
      extraTransport.poll(nowMs);
      if (!extraJoinSent && extraTransport.isConnected(extraTransport.serverConnectionId())) {
        extraJoinSent = extraClient.beginJoin(nowMs);
      }
      if (extraJoinSent) {
        extraClient.poll(nowMs, 1.0f / 60.0f);
      }
      if (extraClient.connectionState() == ClientConnectionState::Rejected) {
        break;
      }
      (void)serverTransport.waitForActivity(2);
    }
    require(extraClient.connectionState() == ClientConnectionState::Rejected,
            "Scenario 1: 5th client must be rejected");
    require(extraClient.rejectReason() == JoinRejectReason::RoomFull,
            "Scenario 1: 5th client reject reason must be RoomFull");
  }

  // Record initial positions of crate, door_leaf, moving_platform, player_3.
  const auto initialFrame = std::get<schema::NativeFrame3D>(simPtr->session().frameTyped());
  const auto *initCrate = findFrameEntity3D(initialFrame, "crate");
  const auto *initDoor = findFrameEntity3D(initialFrame, "door_leaf");
  const auto *initP3 = findFrameEntity3D(initialFrame, "player_3");
  require(initCrate && initDoor && initP3, "Initial entities missing");
  const double crateStartX = initCrate->transform.position[0];
  const double doorStartYaw = yawFromQuat(initDoor->transform.rotation);
  const double p3StartX = initP3->transform.position[0];

  // Scenarios 2, 3, 4 simultaneously over 75 ticks:
  // - P1 pushes crate (+X), jumps on tick 10, triggers interact on tick 12, looks right (+120 px)
  // - P2 moves diagonally into crate (+X, -Z) to co-push crate, jumps on tick 18, triggers
  //   interact twice (ticks 14 & 24), looks left (-180 px)
  // - P3 stands stationary on moving_platform to ride it via inheritPlatformVelocity
  // - P4 walks +Z directly into hinged door_leaf to swing it open against door_frame hinge
  bool p1ObservedAirborne = false;
  bool p2ObservedAirborne = false;
  double maxDoorYawDelta = 0.0;
  double maxP3XDelta = 0.0;

  for (int tick = 0; tick < 75; ++tick) {
    // P1 input: push crate in +X, jump on tick 50, interact on tick 12, look right on tick 65.
    std::vector<ActionInput> p1Acts;
    p1Acts.push_back(ActionInput{"interact", tick == 12});
    (void)ownedClients[0]->client->submitLocalInput(
        tick < 50 ? std::array<float, 3>{1.0f, 0.0f, 0.0f} : std::array<float, 3>{0.0f, 0.0f, 0.0f},
        tick == 65 ? std::array<float, 2>{120.0f, 0.0f} : std::array<float, 2>{0.0f, 0.0f},
        tick == 50, p1Acts, nowMs);

    // P2 input: co-push crate in +X alongside P1, jump on tick 56, interact twice, look left on tick 65.
    std::vector<ActionInput> p2Acts;
    p2Acts.push_back(ActionInput{"interact", tick == 14 || tick == 24});
    (void)ownedClients[1]->client->submitLocalInput(
        tick < 50 ? std::array<float, 3>{1.0f, 0.0f, 0.0f} : std::array<float, 3>{0.0f, 0.0f, 0.0f},
        tick == 65 ? std::array<float, 2>{-180.0f, 30.0f} : std::array<float, 2>{0.0f, 0.0f},
        tick == 56, p2Acts, nowMs);

    // P3 input (rides moving platform with zero movement input!)
    (void)ownedClients[2]->client->submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {},
                                                    nowMs);

    // P4 input (walks +Z into hinged door_leaf at z=-2.0)
    (void)ownedClients[3]->client->submitLocalInput({0.0f, 0.0f, 1.0f}, {0.0f, 0.0f}, false, {},
                                                    nowMs);

    pumpWsStep(server, serverTransport, clientPtrs, nowMs);

    const auto curFrame = std::get<schema::NativeFrame3D>(simPtr->session().frameTyped());
    const auto *p1 = findFrameEntity3D(curFrame, "player_1");
    const auto *p2 = findFrameEntity3D(curFrame, "player_2");
    const auto *p3 = findFrameEntity3D(curFrame, "player_3");
    const auto *door = findFrameEntity3D(curFrame, "door_leaf");
    require(p1 && p2 && p3 && door, "Entities missing during simulation");
    if (p1->transform.position[1] > 1.35) {
      p1ObservedAirborne = true;
    }
    if (p2->transform.position[1] > 1.35) {
      p2ObservedAirborne = true;
    }
    maxP3XDelta = std::max(maxP3XDelta, std::abs(p3->transform.position[0] - p3StartX));
    const double doorYaw = yawFromQuat(door->transform.rotation);
    maxDoorYawDelta = std::max(maxDoorYawDelta, std::abs(doorYaw - doorStartYaw));
    // Hinge angular limits [-pi/2, +pi/2] with small solver margin must hold.
    require(std::abs(doorYaw) <= (std::numbers::pi / 2.0) + 0.12,
            "Scenario 4: hinged door exceeded angular limits");
  }

  // Let final snapshots replicate cleanly.
  for (int i = 0; i < 6; ++i) {
    pumpWsStep(server, serverTransport, clientPtrs, nowMs);
  }

  const auto endFrame = std::get<schema::NativeFrame3D>(simPtr->session().frameTyped());
  const auto *endCrate = findFrameEntity3D(endFrame, "crate");
  require(endCrate != nullptr, "Crate missing at end");
  const double crateDispX = endCrate->transform.position[0] - crateStartX;

  // Scenario 2 assertions: independent jumps, independent per-player cameras, private HUDs.
  require(p1ObservedAirborne && p2ObservedAirborne,
          "Scenario 2: players 1 and 2 must jump independently");
  const auto &roster = simPtr->session().roster();
  require(roster.size() == 4u, "Scenario 2: session roster must have 4 players");
  std::vector<PlayerId> sessionPids;
  for (const auto &[pid, entry] : roster) {
    sessionPids.push_back(pid);
  }
  const auto viewP1 =
      std::get<schema::NativeFrame3D>(simPtr->session().frameForPlayerTyped(sessionPids[0]));
  const auto viewP2 =
      std::get<schema::NativeFrame3D>(simPtr->session().frameForPlayerTyped(sessionPids[1]));
  const auto *cam1 = std::get_if<schema::NativeGameFixedCamera>(&viewP1.camera);
  const auto *cam2 = std::get_if<schema::NativeGameFixedCamera>(&viewP2.camera);
  require(cam1 && cam2, "Scenario 2: per-player cameras must resolve to FixedCamera");
  require(cam1->position != cam2->position || cam1->target != cam2->target,
          "Scenario 2: per-player cameras must differ between P1 and P2");

  // Private HUD overrides must differ between P1 (uses=1) and P2 (uses=2).
  const std::string hud1 = findUiText3D(viewP1, "hud_status");
  const std::string hud2 = findUiText3D(viewP2, "hud_status");
  require(hud1.find("P0") != std::string::npos && hud1.find("uses=1") != std::string::npos,
          "Scenario 2: P1 private HUD mismatch: " + hud1);
  require(hud2.find("P1") != std::string::npos && hud2.find("uses=2") != std::string::npos,
          "Scenario 2: P2 private HUD mismatch: " + hud2);

  // Scenario 3 assertion: cooperative crate push moved crate significantly in +X and replicated.
  require(crateDispX > 0.35,
          "Scenario 3: two players pushing crate must displace it in +X (got " +
              std::to_string(crateDispX) + ")");
  for (int i = 0; i < 4; ++i) {
    const auto *repCrate = ownedClients[i]->client->presentation().findEntity("crate");
    require(repCrate != nullptr, "Scenario 3: client missing replicated crate");
    require(repCrate->position[0] > static_cast<float>(crateStartX + 0.25),
            "Scenario 3: client did not replicate pushed crate motion");
  }

  // Scenario 4 assertions: moving platform carried P3 & P4 swung hinged door open.
  require(maxP3XDelta > 0.45,
          "Scenario 4: player 3 must ride moving platform via inheritPlatformVelocity (delta=" +
              std::to_string(maxP3XDelta) + ")");
  require(maxDoorYawDelta > 0.12,
          "Scenario 4: player 4 must push hinged door open (yawDelta=" +
              std::to_string(maxDoorYawDelta) + ")");

  server.shutdown(nowMs);
}

// --- Scenario 5: Late-joining client receives current world state without historical transient sounds ---
void testScenario5LateJoinNoHistoricalSoundReplay() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);

  InMemoryNetworkHub hub;
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 202);
  auto *simPtr = sim.get();
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 30000;
  MatchServer server(cfg, std::move(sim), hub.server());
  const auto clientCfg = makeClientConfig(*simPtr, doc3d);

  std::uint64_t nowMs = 1000;
  auto t1 = hub.connectClient(nowMs);
  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  require(c1.beginJoin(nowMs), "C1 join failed");
  for (int i = 0; i < 4; ++i) {
    nowMs += 10;
    server.pollNetwork(nowMs);
    c1.poll(nowMs);
  }
  require(c1.isJoined(), "C1 must be joined");

  // Run 25 ticks: tick 1 fires persistent `arena_theme` + transient `match_horn_early`,
  // and P1 pushes `crate` forward.
  for (int tick = 0; tick < 25; ++tick) {
    nowMs += 17;
    (void)c1.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    require(server.stepOnce(nowMs).succeeded, "Server step failed");
    c1.poll(nowMs);
  }
  const auto c1Events = c1.drainAcceptedEvents();
  bool c1SawEarlyHorn = false;
  for (const auto &ev : c1Events) {
    if (ev.detail.find("match_horn_early") != std::string::npos) {
      c1SawEarlyHorn = true;
    }
  }
  require(c1SawEarlyHorn, "Scenario 5: early client should have received match_horn_early");

  // Late-joining Client 2 joins at tick 25 (P1 stops moving so remote interpolation converges cleanly).
  auto t2 = hub.connectClient(nowMs);
  MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
  require(c2.beginJoin(nowMs), "C2 late join failed");
  for (int i = 0; i < 12; ++i) {
    nowMs += 17;
    (void)c1.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    require(server.stepOnce(nowMs).succeeded, "Server step during late join failed");
    c1.poll(nowMs);
    c2.poll(nowMs);
  }
  require(c2.isJoined() && c2.presentation().valid, "Scenario 5: late joiner must receive baseline");

  // Verify persistent music IS present on late joiner.
  bool c2HasPersistentTheme = false;
  for (const auto &eff : c2.presentation().persistentEffects) {
    if (eff.detail.find("arena_theme") != std::string::npos) {
      c2HasPersistentTheme = true;
    }
  }
  require(c2HasPersistentTheme,
          "Scenario 5: late joiner must receive active persistent music (arena_theme)");

  // Verify historical transient `match_horn_early` was NOT replayed to late joiner!
  const auto c2InitialEvents = c2.drainAcceptedEvents();
  for (const auto &ev : c2InitialEvents) {
    require(ev.detail.find("match_horn_early") == std::string::npos,
            "Scenario 5: late joiner must NOT replay historical transient sound match_horn_early");
  }

  // Verify late joiner sees the current moved world state for `player_1` and `crate`.
  const auto srvFrame = std::get<schema::NativeFrame3D>(simPtr->session().frameTyped());
  const auto *srvP1 = findFrameEntity3D(srvFrame, "player_1");
  const auto *srvCrate = findFrameEntity3D(srvFrame, "crate");
  const auto *repP1 = c2.presentation().findEntity("player_1");
  const auto *repCrate = c2.presentation().findEntity("crate");
  require(srvP1 && srvCrate && repP1 && repCrate, "Scenario 5: entities missing on late joiner");
  require(srvP1->transform.position[0] > 0.5 &&
              distance3D(repP1->position, srvP1->transform.position) < 0.25,
          "Scenario 5: late joiner must receive current moved position of player_1");
  require(distance3D(repCrate->position, srvCrate->transform.position) < 0.25,
          "Scenario 5: late joiner must receive current moved position of crate");

  // Advance past tick 40 -> live transient `checkpoint_chime` MUST be delivered to late joiner.
  bool c2SawLiveChime = false;
  for (int i = 0; i < 20; ++i) {
    nowMs += 17;
    require(server.stepOnce(nowMs).succeeded, "Server step to tick 40 failed");
    c1.poll(nowMs);
    c2.poll(nowMs);
    for (const auto &ev : c2.drainAcceptedEvents()) {
      if (ev.detail.find("checkpoint_chime") != std::string::npos) {
        c2SawLiveChime = true;
      }
    }
  }
  require(c2SawLiveChime, "Scenario 5: late joiner must receive live transient checkpoint_chime");
}

// --- Scenario 6: Disconnect & reconnect within grace period (1 roster entry, fresh baseline) ---
void testScenario6DisconnectAndReconnectWithinGrace() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);

  TransportLimits wsLimits;
  wsLimits.keepalivePingIntervalMs = 50;
  wsLimits.keepaliveTimeoutMs = 150;
  WebSocketServerTransport serverTransport(wsLimits);
  require(serverTransport.listen("127.0.0.1", 0), "WS listen failed");
  const std::uint16_t port = serverTransport.boundPort();

  auto sim = std::make_unique<SessionMatchSimulation>(doc, 303);
  auto *simPtr = sim.get();
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 30000;
  MatchServer server(cfg, std::move(sim), serverTransport);
  const auto clientCfg = makeClientConfig(*simPtr, doc3d);

  std::uint64_t nowMs = 2000;
  WsClientHarness h1;
  h1.transport = std::make_unique<WebSocketClientTransport>();
  require(h1.transport->connect("127.0.0.1", port, "/", nowMs), "H1 WS connect failed");
  h1.client = std::make_unique<MultiplayerClient>(clientCfg, *h1.transport,
                                                  h1.transport->serverConnectionId());

  WsClientHarness h2;
  h2.transport = std::make_unique<WebSocketClientTransport>();
  require(h2.transport->connect("127.0.0.1", port, "/", nowMs), "H2 WS connect failed");
  h2.client = std::make_unique<MultiplayerClient>(clientCfg, *h2.transport,
                                                  h2.transport->serverConnectionId());

  std::vector<WsClientHarness *> both = {&h1, &h2};
  pumpWsHandshake(server, serverTransport, both, nowMs);
  require(server.joinedPlayerCount() == 2u, "Scenario 6: expected 2 joined players");

  const std::uint32_t origPid = h2.client->playerId();
  const std::uint16_t origSlot = h2.client->spawnSlot();
  const std::string origEntity = h2.client->controlledEntityId();
  const std::uint64_t baselinesBefore = h2.client->baselinesReceived();

  // Client 2 goes silent (dropped mobile/Wi-Fi link without FIN) -> server triggers keepalive
  // Timeout and places Client 2 in DisconnectedGrace for reconnectGraceMs (30s).
  h2.client->suspend(nowMs);
  for (int i = 0; i < 20; ++i) {
    nowMs += 20;
    server.pollNetwork(nowMs);
    (void)serverTransport.waitForActivity(1);
  }
  h2.transport.reset();

  // Advance server 20 ticks while Client 2 is disconnected (still well within 30s grace window).
  std::vector<WsClientHarness *> onlyH1 = {&h1};
  for (int tick = 0; tick < 20; ++tick) {
    (void)h1.client->submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    pumpWsStep(server, serverTransport, onlyH1, nowMs);
  }
  require(server.joinedPlayerCount() == 2u,
          "Scenario 6: disconnected player slot must remain reserved in grace window");

  // Reconnect Client 2 on a brand-new loopback WebSocket using stored reconnectToken.
  auto newTransport = std::make_unique<WebSocketClientTransport>();
  require(newTransport->connect("127.0.0.1", port, "/", nowMs), "H2 reconnect WS failed");
  for (int i = 0; i < 100; ++i) {
    nowMs += 5;
    server.pollNetwork(nowMs);
    newTransport->poll(nowMs);
    if (newTransport->isConnected(newTransport->serverConnectionId())) {
      break;
    }
    (void)serverTransport.waitForActivity(2);
  }
  require(newTransport->isConnected(newTransport->serverConnectionId()),
          "Scenario 6: reconnect socket did not open");
  require(h2.client->resumeWithTransport(*newTransport, newTransport->serverConnectionId(), nowMs),
          "Scenario 6: resumeWithTransport failed");
  h2.transport = std::move(newTransport);
  h2.joinSent = true;

  for (int i = 0; i < 40; ++i) {
    pumpWsStep(server, serverTransport, both, nowMs);
    if (h2.client->isJoined() && h2.client->baselinesReceived() > baselinesBefore) {
      break;
    }
  }

  require(h2.client->isJoined(), "Scenario 6: reconnected client must be Joined");
  require(h2.client->playerId() == origPid, "Scenario 6: playerId must be preserved on reconnect");
  require(h2.client->spawnSlot() == origSlot, "Scenario 6: spawnSlot must be preserved");
  require(h2.client->controlledEntityId() == origEntity,
          "Scenario 6: controlledEntityId must be preserved");
  require(h2.client->baselinesReceived() > baselinesBefore,
          "Scenario 6: reconnected client must receive fresh baseline");
  require(server.joinedPlayerCount() == 2u,
          "Scenario 6: roster must contain strictly 1 entry per player (no duplicate)");
  require(simPtr->session().roster().size() == 2u,
          "Scenario 6: Session roster must contain strictly 2 entries");

  // Verify Luau `onPlayerResume` ran on reconnect via shared banner update (`resumes=1`).
  const auto postResumeFrame = std::get<schema::NativeFrame3D>(simPtr->session().frameTyped());
  const std::string banner = findUiText3D(postResumeFrame, "hud_title");
  require(banner.find("resumes=1") != std::string::npos,
          "Scenario 6: expected Luau onPlayerResume banner update, got: " + banner);

  server.shutdown(nowMs);
}

// --- Scenario 7: Mobile client (AndroidPlatformAdapter + iOS lifecycle + MultiplayerClient) ---
// Suspends & resumes cleanly: clears input, zero local time catch-up, rebuilds surface, requests
// fresh baseline, keeps same slot & single roster entry.
void testScenario7MobileSuspendAndResume() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);

  InMemoryNetworkHub hub;
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 404);
  auto *simPtr = sim.get();
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 30000;
  MatchServer server(cfg, std::move(sim), hub.server());
  const auto clientCfg = makeClientConfig(*simPtr, doc3d);

  std::uint64_t nowMs = 3000;
  auto tMobile = hub.connectClient(nowMs);
  MultiplayerClient mobileClient(clientCfg, *tMobile, tMobile->connectionId());
  mobileClient.mutablePredictor().setStaticColliders(
      MultiplayerClient::extractStaticColliders(doc3d.scenes[0]));
  require(mobileClient.beginJoin(nowMs), "Mobile client beginJoin failed");
  for (int i = 0; i < 4; ++i) {
    nowMs += 17;
    require(server.stepOnce(nowMs).succeeded, "Server step during mobile join failed");
    mobileClient.poll(nowMs);
  }
  require(mobileClient.isJoined(), "Scenario 7: mobile client must be joined");
  const std::uint32_t origPid = mobileClient.playerId();
  const std::uint16_t origSlot = mobileClient.spawnSlot();

  // Wire real AndroidPlatformAdapter in Multiplayer mode with hooks into MultiplayerClient.
  AndroidPlatformConfig androidCfg;
  androidCfg.gpuCapabilities.vulkanLoaderAvailable = true;
  androidCfg.gpuCapabilities.vulkanSwapchainSupported = true;
  AndroidPlatformAdapter mobileHost(androidCfg);
  mobileHost.loadDocument(doc);

  int hookSuspends = 0;
  int hookResyncs = 0;
  int hookInputsSent = 0;

  MultiplayerTransportHooks hooks;
  hooks.onLocalInputFrame = [&](const PlayerInputFrame &frame) {
    std::array<float, 3> mv{0.0f, 0.0f, 0.0f};
    if (frame.input.move.has_value()) {
      if (const auto *v3 = std::get_if<Vec3>(&*frame.input.move)) {
        mv = {static_cast<float>((*v3)[0]), static_cast<float>((*v3)[1]),
              static_cast<float>((*v3)[2])};
      }
    }
    std::array<float, 2> lk{0.0f, 0.0f};
    if (frame.input.look.has_value()) {
      lk = {static_cast<float>(frame.input.look->x), static_cast<float>(frame.input.look->y)};
    }
    std::vector<ActionInput> acts;
    for (const auto &[k, v] : frame.input.actions) {
      acts.push_back(ActionInput{k, v});
    }
    if (mobileClient.submitLocalInput(mv, lk, frame.input.jump, acts, nowMs) != 0u) {
      ++hookInputsSent;
    }
  };
  hooks.onPumpTransport = [&](double dt) {
    mobileClient.poll(nowMs, static_cast<float>(dt));
  };
  hooks.onSuspended = [&]() {
    ++hookSuspends;
    mobileClient.suspend(nowMs);
  };
  hooks.onResyncRequested = [&]() {
    ++hookResyncs;
    (void)mobileClient.resume(nowMs);
  };

  mobileHost.setMultiplayerMode(origPid, std::move(hooks));
  mobileHost.onStart();
  mobileHost.onResume();
  SurfaceDescriptor surf1{};
  surf1.widthPx = 1080;
  surf1.heightPx = 1920;
  surf1.density = 3.0;
  int dummyWindow1 = 1001;
  int dummyWindow2 = 2002;
  auto noopReleaser = [](void *) noexcept {};
  require(mobileHost.onSurfaceCreated(NativeWindowHandle{&dummyWindow1, noopReleaser}, surf1),
          "Scenario 7: mobile initial surface creation failed");

  // Hold touch movement + action while active and pump several frames.
  mobileHost.setActionState("right", true);
  mobileHost.setActionState("jump", true);
  for (int f = 0; f < 6; ++f) {
    nowMs += 17;
    (void)mobileHost.stepFrame(1.0 / 60.0);
    require(server.stepOnce(nowMs).succeeded, "Server step while mobile active failed");
    mobileClient.poll(nowMs);
  }
  require(hookInputsSent > 0, "Scenario 7: mobile adapter must forward inputs to MultiplayerClient");

  const std::uint64_t baselinesBeforeSuspend = mobileClient.baselinesReceived();
  const std::uint64_t requestsBeforeSuspend = mobileClient.baselineRequestsSent();
  const int inputsBeforeSuspend = hookInputsSent;

  // Background mobile app: onPause -> onStop -> onSurfaceDestroyed.
  mobileHost.onPause();
  mobileHost.onStop();
  mobileHost.onSurfaceDestroyed();

  const auto suspendedSnap = mobileHost.snapshot();
  require(hookSuspends >= 1, "Scenario 7: onSuspended hook must fire");
  require(mobileClient.isSuspended(), "Scenario 7: MultiplayerClient must be Suspended");
  require(suspendedSnap.input.activeTouchPointers == 0u,
          "Scenario 7: active touches must clear on suspend");
  require(!suspendedSnap.graphics.surfaceReady,
          "Scenario 7: graphics surface must be released on suspend");

  // Simulate 5 seconds elapsing while suspended (server keeps ticking online; client must NOT
  // locally catch up 300 ticks or emit stale held inputs!).
  const auto suspendedStep = mobileHost.stepFrame(5.0);
  require(suspendedStep.suspended && suspendedStep.ticksSimulated == 0u,
          "Scenario 7: mobile client must execute 0 ticks (no local time catch-up) while suspended");
  require(hookInputsSent == inputsBeforeSuspend,
          "Scenario 7: zero stale inputs may be sent while suspended");
  for (int i = 0; i < 30; ++i) {
    nowMs += 17;
    require(server.stepOnce(nowMs).succeeded, "Server step while mobile suspended failed");
  }

  // Resume mobile app + rebuild surface with a new native window handle.
  mobileHost.onResume();
  SurfaceDescriptor surf2{};
  surf2.widthPx = 1920;
  surf2.heightPx = 1080;
  surf2.density = 3.0;
  require(mobileHost.onSurfaceCreated(NativeWindowHandle{&dummyWindow2, noopReleaser}, surf2),
          "Scenario 7: mobile surface rebuild on resume failed");
  require(mobileHost.snapshot().graphics.surfaceReady,
          "Scenario 7: graphics surface must be ready after rebuild");
  require(hookResyncs >= 1, "Scenario 7: onResyncRequested hook must fire on resume");
  require(mobileClient.baselineRequestsSent() > requestsBeforeSuspend,
          "Scenario 7: mobile resume must request a fresh baseline");

  // Pump server & client until fresh baseline arrives.
  for (int i = 0; i < 10; ++i) {
    nowMs += 17;
    (void)mobileHost.stepFrame(1.0 / 60.0);
    require(server.stepOnce(nowMs).succeeded, "Server step after mobile resume failed");
    mobileClient.poll(nowMs);
  }
  require(mobileClient.isJoined(), "Scenario 7: mobile client must return to Joined state");
  require(mobileClient.baselinesReceived() > baselinesBeforeSuspend,
          "Scenario 7: mobile client must receive fresh baseline after resume");
  require(mobileClient.playerId() == origPid && mobileClient.spawnSlot() == origSlot,
          "Scenario 7: mobile client must keep its original playerId and slot");
  require(server.joinedPlayerCount() == 1u,
          "Scenario 7: server roster must keep strictly 1 entry for mobile client");
}

// --- Scenario 8: Scene changes (playground -> playground_b) while one client is disconnected ---
void testScenario8SceneTransitionWhileDisconnected() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);

  InMemoryNetworkHub hub;
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 505);
  auto *simPtr = sim.get();
  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  cfg.reconnectGraceMs = 30000;
  MatchServer server(cfg, std::move(sim), hub.server());
  const auto clientCfg = makeClientConfig(*simPtr, doc3d);

  std::uint64_t nowMs = 4000;
  auto t1 = hub.connectClient(nowMs);
  auto t2 = hub.connectClient(nowMs);
  MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
  MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
  require(c1.beginJoin(nowMs) && c2.beginJoin(nowMs), "Scenario 8: initial joins failed");
  for (int i = 0; i < 6; ++i) {
    nowMs += 17;
    require(server.stepOnce(nowMs).succeeded, "Initial step failed");
    c1.poll(nowMs);
    c2.poll(nowMs);
  }
  require(c1.isJoined() && c2.isJoined(), "Scenario 8: both clients must be joined");
  const std::uint32_t initialEpoch = server.matchEpoch();
  const std::uint32_t c2Pid = c2.playerId();
  const std::uint16_t c2Slot = c2.spawnSlot();

  // Client 2 experiences a network disconnect while in `playground`.
  c2.suspend(nowMs, DisconnectReason::TransportError);
  server.pollNetwork(nowMs);
  t2.reset();

  // Client 1 triggers `switch_scene` -> Luau transitions `playground` -> `playground_b`!
  bool transitioned = false;
  for (int i = 0; i < 15; ++i) {
    nowMs += 17;
    std::vector<ActionInput> acts{ActionInput{"switch_scene", i == 1}};
    (void)c1.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, acts, nowMs);
    const auto st = server.stepOnce(nowMs);
    require(st.succeeded, "Server step during transition failed");
    if (st.sceneTransitioned) {
      transitioned = true;
    }
    c1.poll(nowMs);
  }
  require(transitioned, "Scenario 8: server must transition from playground to playground_b");
  require(server.matchEpoch() > initialEpoch, "Scenario 8: matchEpoch must increment on transition");
  require(simPtr->currentSceneId() == "playground_b",
          "Scenario 8: active server scene must be playground_b");
  require(c1.presentation().sceneId == "playground_b" && c1.matchEpoch() == server.matchEpoch(),
          "Scenario 8: connected client must transition cleanly to playground_b");

  // Client 2 reconnects after scene transition -> receives new epoch & playground_b baseline!
  auto t2Reconnect = hub.connectClient(nowMs);
  require(c2.resumeWithTransport(*t2Reconnect, t2Reconnect->connectionId(), nowMs),
          "Scenario 8: C2 reconnect after transition failed");
  for (int i = 0; i < 10; ++i) {
    nowMs += 17;
    require(server.stepOnce(nowMs).succeeded, "Server step after C2 reconnect failed");
    c1.poll(nowMs);
    c2.poll(nowMs);
  }
  require(c2.isJoined(), "Scenario 8: C2 must be Joined after reconnect");
  require(c2.playerId() == c2Pid && c2.spawnSlot() == c2Slot,
          "Scenario 8: C2 must keep same playerId and slot across offline scene transition");
  require(c2.matchEpoch() == server.matchEpoch(),
          "Scenario 8: C2 must adopt new matchEpoch after transition");
  require(c2.presentation().sceneId == "playground_b",
          "Scenario 8: C2 must receive playground_b baseline");
  require(c2.presentation().findEntity("crate_b") != nullptr,
          "Scenario 8: C2 must see playground_b entity crate_b");
  require(c2.presentation().findEntity("moving_platform") == nullptr,
          "Scenario 8: C2 must NOT retain stale entities from prior scene playground");
}

// --- Scenario 9: Network impairment recovery (100ms/20ms/2% & 200ms/5%) ---
void testScenario9NetworkImpairmentRecovery() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(doc);

  auto runImpairmentProfile = [&](std::uint32_t oneWayMs, std::uint32_t jitterMs,
                                  double dropProb, const char *label) {
    NetworkImpairmentConfig imp;
    imp.seed = 9001 + oneWayMs;
    imp.baseLatencyMs = oneWayMs;
    imp.jitterMs = jitterMs;
    imp.replaceableDropProbability = dropProb;
    imp.reorderProbability = 0.05;
    imp.reorderExtraDelayMs = 15;

    InMemoryNetworkHub hub({}, imp);
    auto sim = std::make_unique<SessionMatchSimulation>(doc, 606);
    auto *simPtr = sim.get();
    MatchServerConfig cfg;
    cfg.maxPlayers = 4;
    cfg.tickRate = 60;
    cfg.snapshotRate = 20;
    cfg.reconnectGraceMs = 30000;
    MatchServer server(cfg, std::move(sim), hub.server());
    const auto clientCfg = makeClientConfig(*simPtr, doc3d);

    std::uint64_t nowMs = 5000;
    auto t1 = hub.connectClient(nowMs);
    auto t2 = hub.connectClient(nowMs);
    MultiplayerClient c1(clientCfg, *t1, t1->connectionId());
    MultiplayerClient c2(clientCfg, *t2, t2->connectionId());
    const auto colliders = MultiplayerClient::extractStaticColliders(doc3d.scenes[0]);
    c1.mutablePredictor().setStaticColliders(colliders);
    c2.mutablePredictor().setStaticColliders(colliders);

    require(c1.beginJoin(nowMs) && c2.beginJoin(nowMs),
            std::string("Scenario 9 (") + label + "): beginJoin failed");
    for (int i = 0; i < 60; ++i) {
      nowMs += 17;
      require(server.stepOnce(nowMs).succeeded, "Join step failed");
      c1.poll(nowMs);
      c2.poll(nowMs);
      if (c1.isJoined() && c2.isJoined() && c1.presentation().valid && c2.presentation().valid) {
        break;
      }
    }
    require(c1.isJoined() && c2.isJoined(),
            std::string("Scenario 9 (") + label + "): clients failed to join under impairment");

    // Settle on floor for 10 ticks so character is grounded, then verify local prediction shows
    // immediate motion on the very next rendered frame (0 ms local latency).
    for (int i = 0; i < 10; ++i) {
      nowMs += 17;
      require(server.stepOnce(nowMs).succeeded, "Settle step failed");
      c1.poll(nowMs);
      c2.poll(nowMs);
    }
    const auto *beforeMove = c1.presentation().findEntity("player_1");
    require(beforeMove != nullptr, "player_1 missing before move");
    const float startZ = beforeMove->position[2];
    (void)c1.submitLocalInput({0.0f, 0.0f, 1.0f}, {0.0f, 0.0f}, false, {}, nowMs);
    c1.poll(nowMs, 1.0f / 60.0f);
    const auto *nextFrameMove = c1.presentation().findEntity("player_1");
    require(nextFrameMove != nullptr && std::abs(nextFrameMove->position[2] - startZ) > 0.002f,
            std::string("Scenario 9 (") + label +
                "): local prediction must show motion on the next rendered frame (dz=" +
                std::to_string(nextFrameMove ? (nextFrameMove->position[2] - startZ) : 0.0f) + ")");

    // Move for 45 ticks under impairment, verifying bounded queues and zero duplicate events.
    std::set<std::string> seenEventIds;
    std::size_t maxQueueBytesObserved = 0;
    for (int tick = 0; tick < 45; ++tick) {
      nowMs += 17;
      (void)c1.submitLocalInput({0.0f, 0.0f, 1.0f}, {0.0f, 0.0f}, false, {}, nowMs);
      (void)c2.submitLocalInput({-1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
      require(server.stepOnce(nowMs).succeeded, "Impaired step failed");
      c1.poll(nowMs);
      c2.poll(nowMs);
      maxQueueBytesObserved = std::max(maxQueueBytesObserved,
                                       hub.serverOutboundQueueBytes(t1->connectionId()));
      maxQueueBytesObserved = std::max(maxQueueBytesObserved,
                                       hub.serverOutboundQueueBytes(t2->connectionId()));
      for (const auto &ev : c1.drainAcceptedEvents()) {
        const std::string key = std::to_string(ev.epoch) + ":" + std::to_string(ev.tick) + ":" +
                                std::to_string(ev.ordinal);
        require(seenEventIds.insert(key).second,
                std::string("Scenario 9 (") + label + "): duplicate event accepted: " + key);
      }
    }
    require(maxQueueBytesObserved <= kMaxPeerSendQueueBytes,
            std::string("Scenario 9 (") + label + "): outbound queue exceeded bound");

    // Stop moving and recover delivery for 1 second (60 ticks) -> assert convergence <= 5 cm & <= 2 deg.
    NetworkImpairmentConfig recoveredImp = imp;
    recoveredImp.replaceableDropProbability = 0.0;
    hub.setImpairment(recoveredImp, false);
    for (int tick = 0; tick < 60; ++tick) {
      nowMs += 17;
      (void)c1.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
      (void)c2.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, nowMs);
      require(server.stepOnce(nowMs).succeeded, "Recovery step failed");
      c1.poll(nowMs);
      c2.poll(nowMs);
    }

    const auto srvFrame = std::get<schema::NativeFrame3D>(simPtr->session().frameTyped());
    const auto *srvP1 = findFrameEntity3D(srvFrame, "player_1");
    const auto *srvP2 = findFrameEntity3D(srvFrame, "player_2");
    const auto *repP1 = c1.presentation().findEntity("player_1");
    const auto *repP2OnC1 = c1.presentation().findEntity("player_2");
    require(srvP1 && srvP2 && repP1 && repP2OnC1, "Entities missing after impairment recovery");

    const double errLocalPos = distance3D(repP1->position, srvP1->transform.position);
    const double errLocalRot = quatAngleDegrees(repP1->rotation, srvP1->transform.rotation);
    const double errRemotePos = distance3D(repP2OnC1->position, srvP2->transform.position);
    const double errRemoteRot = quatAngleDegrees(repP2OnC1->rotation, srvP2->transform.rotation);

    require(errLocalPos <= 0.05 && errLocalRot <= 2.0,
            std::string("Scenario 9 (") + label +
                "): local player failed 5 cm / 2 deg convergence (posErr=" +
                std::to_string(errLocalPos) + "m, rotErr=" + std::to_string(errLocalRot) + "deg)");
    require(errRemotePos <= 0.05 && errRemoteRot <= 2.0,
            std::string("Scenario 9 (") + label +
                "): remote player failed 5 cm / 2 deg convergence (posErr=" +
                std::to_string(errRemotePos) + "m, rotErr=" + std::to_string(errRemoteRot) + "deg)");
  };

  // Profile A: 100 ms RTT (50 ms one-way), 20 ms jitter, 2% loss.
  runImpairmentProfile(50, 20, 0.02, "100ms-RTT/20ms-jitter/2%-loss");
  // Profile B: 200 ms RTT (100 ms one-way), 20 ms jitter, 5% loss.
  runImpairmentProfile(100, 20, 0.05, "200ms-RTT/20ms-jitter/5%-loss");
}

// --- Scenario 10: Exact same multiplayer-playground-full.json runs offline in local mode ---
void testScenario10OfflineSinglePlayerModeAndBaselineIntact() {
  const auto fullDoc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FULL_FIXTURE);
  Session offlineSession(fullDoc, 707);

  const auto startFrame = std::get<schema::NativeFrame3D>(offlineSession.frameTyped());
  const auto *startP1 = findFrameEntity3D(startFrame, "player_1");
  const auto *startCrate = findFrameEntity3D(startFrame, "crate");
  require(startP1 && startCrate, "Scenario 10: initial entities missing in offline mode");
  const double startCrateX = startCrate->transform.position[0];

  // Offline local single-player uses stepTyped() with zero network transport.
  for (int tick = 0; tick < 50; ++tick) {
    TickInput in;
    in.move = Vec3{1.0, 0.0, 0.0};
    in.jump = (tick == 40);
    in.actions["interact"] = (tick == 20);
    (void)offlineSession.stepTyped(in);
  }
  const auto midFrame = std::get<schema::NativeFrame3D>(offlineSession.frameTyped());
  const auto *midCrate = findFrameEntity3D(midFrame, "crate");
  require(midCrate && midCrate->transform.position[0] > startCrateX + 0.15,
          "Scenario 10: offline single-player must push shared crate locally");

  // Checkpoint + restore bit-for-bit continuation determinism in offline mode (including
  // persistent music metadata/volume/entityId, physics bodies, hinges, and character motors).
  auto clearFrameGeneration = [](schema::NativeFrame3D &frame) { frame.generation = 0; };
  const auto checkpoint = offlineSession.snapshotTyped();
  require(!checkpoint.music.empty(),
          "Scenario 10: multiplayer-playground-full must retain active persistent music in snapshot");
  std::vector<schema::NativeFrame3D> controlFrames;
  controlFrames.reserve(30);
  for (int i = 0; i < 30; ++i) {
    auto f = std::get<schema::NativeFrame3D>(offlineSession.stepTyped({}));
    clearFrameGeneration(f);
    controlFrames.push_back(std::move(f));
  }
  offlineSession.restoreTyped(checkpoint);
  for (int i = 0; i < 30; ++i) {
    auto resumed = std::get<schema::NativeFrame3D>(offlineSession.stepTyped({}));
    clearFrameGeneration(resumed);
    require(resumed == controlFrames[static_cast<std::size_t>(i)],
            "Scenario 10: offline snapshot/restore continuation diverged from control at offset " +
                std::to_string(i));
  }
  // Verify a second snapshot/restore after generation incremented still matches bit-for-bit.
  offlineSession.restoreTyped(checkpoint);
  const auto checkpointGen2 = offlineSession.snapshotTyped();
  offlineSession.restoreTyped(checkpointGen2);
  auto resumedGen3 = std::get<schema::NativeFrame3D>(offlineSession.stepTyped({}));
  clearFrameGeneration(resumedGen3);
  require(resumedGen3 == controlFrames[0],
          "Scenario 10: repeated snapshot/restore across generations must preserve exact frame");

  // Offline scene transition to playground_b via switch_scene action.
  TickInput switchIn;
  switchIn.actions["switch_scene"] = true;
  (void)offlineSession.stepTyped(switchIn);
  (void)offlineSession.stepTyped({});
  const auto transitioned = std::get<schema::NativeFrame3D>(offlineSession.frameTyped());
  require(transitioned.sceneId == "playground_b",
          "Scenario 10: offline single-player must transition cleanly to playground_b");

  // Confirm original A1 baseline fixture `multiplayer-playground.json` remains intact & valid,
  // exposing live angularVelocity via Session::angularVelocityTyped without mutating authored
  // NativeFrameEntity3D::body->angularVelocity.
  const auto baselineDoc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_BASELINE_FIXTURE);
  Session baselineSession(baselineDoc, 42);
  schema::NativeFrame3D baseFrame;
  for (int tick = 0; tick < 30; ++tick) {
    baseFrame = std::get<schema::NativeFrame3D>(baselineSession.stepTyped({}));
  }
  require(baseFrame.sceneId == "playground" && !baseFrame.entities.empty(),
          "Scenario 10: original A1 baseline fixture must remain untouched and runnable");
  const auto *baseSphere = findFrameEntity3D(baseFrame, "sphere");
  require(baseSphere != nullptr && baseSphere->body.has_value(),
          "Scenario 10: baseline sphere body missing");
  require(!baseSphere->body->angularVelocity.has_value(),
          "Scenario 10: legacy NativeFrame3D body must not inject live angularVelocity when omitted");
  const auto liveSphereSpin = baselineSession.angularVelocityTyped("sphere");
  require(liveSphereSpin.has_value(),
          "Scenario 10: Session::angularVelocityTyped must expose live dynamic body spin");
  const double spinMagSq = (*liveSphereSpin)[0] * (*liveSphereSpin)[0] +
                           (*liveSphereSpin)[1] * (*liveSphereSpin)[1] +
                           (*liveSphereSpin)[2] * (*liveSphereSpin)[2];
  require(spinMagSq > 1e-4,
          "Scenario 10: rolling baseline sphere must report non-zero live angular velocity");
}

// Minimal deterministic loopback transport for packet-ordering unit scenarios (A2-F10..F17).
class DirectInjectTransport final : public INetworkTransport {
public:
  ConnectionId connId = 1;
  std::vector<NetworkEvent> inbound;

  void pushPacket(const Packet &pkt, PacketChannel channel = PacketChannel::ReliableOrdered) {
    NetworkEvent ev;
    ev.kind = NetworkEventKind::PacketReceived;
    ev.connectionId = connId;
    ev.channel = channel;
    ev.payload = encodePacket(pkt);
    inbound.push_back(std::move(ev));
  }

  void poll(std::uint64_t) override {}
  std::vector<NetworkEvent> drainEvents() override {
    std::vector<NetworkEvent> out;
    out.swap(inbound);
    return out;
  }
  bool send(ConnectionId, PacketChannel, std::span<const std::uint8_t>) override { return true; }
  void disconnect(ConnectionId, DisconnectReason, std::string_view = {}) override {}
  bool isConnected(ConnectionId id) const override { return id == connId; }
  TransportStats stats() const override { return {}; }
};

void testAstraArea2PredictionAndEventRegressions() {
  auto makeJoinAccept = [](std::uint32_t playerId, std::uint32_t epoch, std::uint64_t timeMs) {
    JoinAcceptMessage ja;
    ja.playerId = playerId;
    ja.spawnSlot = 0;
    ja.tickRate = 60;
    ja.snapshotRate = 20;
    ja.maxPlayers = 4;
    ja.matchEpoch = epoch;
    ja.serverTick = 1;
    ja.serverTimeMs = timeMs;
    ja.reconnectToken = "tok";
    return ja;
  };
  auto makeRosterPlayer = [](std::uint32_t playerId, std::string controlledId,
                             std::uint32_t lastSeq = 0) {
    ReplicatedPlayer rp;
    rp.playerId = playerId;
    rp.spawnSlot = 0;
    rp.connectionState = net::PlayerConnectionState::Connected;
    rp.lastProcessedInputSeq = lastSeq;
    rp.controlledEntityId = std::move(controlledId);
    return rp;
  };
  auto makeSceneTransition = [](std::uint32_t newEpoch, std::uint32_t tick, std::string sceneId) {
    SceneTransitionMessage st;
    st.newEpoch = newEpoch;
    st.serverTick = tick;
    st.sceneId = std::move(sceneId);
    return st;
  };

  // A2-F10: Newer standalone InputAck(12) must not discard unapplied inputs 11..12
  // when reconciling an older SnapshotDelta(lastProcessedInputSeq = 10).
  {
    DirectInjectTransport tr;
    MultiplayerClientConfig cfg;
    cfg.predictor.dimension = 3;
    cfg.predictor.maxSpeed = 5.0;
    cfg.predictor.jumpSpeed = 6.0;
    cfg.predictor.gravity = {0.0, 0.0, 0.0};
    MultiplayerClient client(cfg, tr, tr.connId);

    StaticColliderBox floor;
    floor.entityId = "floor";
    floor.position = {0.0f, -0.5f, 0.0f};
    floor.halfExtents = {50.0f, 0.5f, 50.0f};
    client.mutablePredictor().setStaticColliders({floor});

    Packet joinPkt;
    joinPkt.header.matchEpoch = 1;
    joinPkt.header.sequence = 1;
    JoinAcceptMessage ja;
    ja.playerId = 1;
    ja.spawnSlot = 0;
    ja.tickRate = 60;
    ja.snapshotRate = 20;
    ja.matchEpoch = 1;
    ja.serverTimeMs = 1000;
    joinPkt.payload = ja;
    tr.pushPacket(joinPkt);

    Packet basePkt;
    basePkt.header.matchEpoch = 1;
    basePkt.header.sequence = 2;
    SnapshotBaselineMessage base;
    base.snapshotId = 1;
    base.serverTick = 1;
    base.serverTimeMs = 1000;
    base.dimension = 3;
    base.sceneId = "arena";
    ReplicatedPlayer rp;
    rp.playerId = 1;
    rp.spawnSlot = 0;
    rp.controlledEntityId = "hero";
    rp.lastProcessedInputSeq = 0;
    base.roster.push_back(rp);
    ReplicatedEntity hero;
    hero.handle = 1;
    hero.generation = 1;
    hero.entityId = "hero";
    hero.ownerPlayerId = 1;
    hero.entityFlags = kEntityFlagGrounded;
    hero.position = {0.0f, 1.0f, 0.0f};
    base.entities.push_back(hero);
    basePkt.payload = base;
    tr.pushPacket(basePkt);
    client.poll(1000);
    require(client.predictor().initialized(), "A2-F10: predictor initialized on baseline");

    // Submit 12 forward inputs (seq 1..12).
    for (int i = 0; i < 12; ++i) {
      const auto seq = client.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {},
                                               1016u + static_cast<std::uint64_t>(i * 16));
      require(seq == static_cast<std::uint32_t>(i + 1), "A2-F10: sequential input seq");
    }

    // Deliver standalone InputAck(12) BEFORE SnapshotDelta(lastProcessedInputSeq = 10).
    Packet ackPkt;
    ackPkt.header.matchEpoch = 1;
    ackPkt.header.sequence = 3;
    ackPkt.payload = InputAckMessage{1u, 12u};
    tr.pushPacket(ackPkt);
    client.poll(1200);
    require(client.lastAckedInputSeq() == 12u, "A2-F10: transport ack tracks latest InputAck");

    const float authXAt10 = 10.0f * 5.0f * (1.0f / 60.0f);
    Packet deltaPkt;
    deltaPkt.header.matchEpoch = 1;
    deltaPkt.header.sequence = 4;
    SnapshotDeltaMessage delta;
    delta.snapshotId = 2;
    delta.baselineSnapshotId = 1;
    delta.serverTick = 11;
    delta.serverTimeMs = 1200;
    delta.dimension = 3;
    rp.lastProcessedInputSeq = 10;
    delta.roster.push_back(rp);
    ReplicatedEntityDelta heroDelta;
    heroDelta.handle = 1;
    heroDelta.generation = 1;
    heroDelta.changedMask = kDeltaMaskTransform | kDeltaMaskFlagsAndMotor;
    heroDelta.position = {authXAt10, 1.0f, 0.0f};
    heroDelta.rotation = {0.0f, 0.0f, 0.0f, 1.0f};
    heroDelta.entityFlags = kEntityFlagGrounded;
    delta.entityDeltas.push_back(heroDelta);
    deltaPkt.payload = delta;
    tr.pushPacket(deltaPkt);
    client.poll(1216);

    // Inputs 11 and 12 MUST still be replayed on top of authXAt10 (expected x = 12 * 5 / 60 = 1.0).
    const float expectedX = 12.0f * 5.0f * (1.0f / 60.0f);
    require(client.predictor().historySize() == 2u,
            "A2-F10: inputs 11..12 must remain in history after snapshot acknowledging 10");
    require(std::fabs(client.predictor().simPosition()[0] - expectedX) < 1e-3f,
            "A2-F10: reconciled position must replay inputs 11..12 instead of snapping to state 10");
  }

  // A2-F11: Prediction invalidates cleanly on ownership loss, scene transition, and generation reuse.
  {
    DirectInjectTransport tr;
    MultiplayerClientConfig cfg;
    cfg.predictor.dimension = 3;
    cfg.predictor.maxSpeed = 5.0;
    cfg.predictor.gravity = {0.0, 0.0, 0.0};
    MultiplayerClient client(cfg, tr, tr.connId);

    Packet joinPkt;
    joinPkt.header.matchEpoch = 1;
    joinPkt.header.sequence = 1;
    joinPkt.payload = makeJoinAccept(1, 1, 1000);
    tr.pushPacket(joinPkt);

    Packet basePkt;
    basePkt.header.matchEpoch = 1;
    basePkt.header.sequence = 2;
    SnapshotBaselineMessage base;
    base.snapshotId = 1;
    base.serverTick = 1;
    base.serverTimeMs = 1000;
    base.dimension = 3;
    base.sceneId = "s1";
    base.roster.push_back(makeRosterPlayer(1, "hero", 0));
    ReplicatedEntity hero;
    hero.handle = 1;
    hero.generation = 1;
    hero.entityId = "hero";
    hero.ownerPlayerId = 1;
    hero.entityFlags = kEntityFlagGrounded;
    hero.position = {1.0f, 1.0f, 0.0f};
    base.entities.push_back(hero);
    basePkt.payload = base;
    tr.pushPacket(basePkt);
    client.poll(1000);
    require(client.predictor().initialized(), "A2-F11: initialized with controlled entity");

    (void)client.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, 1016);
    require(client.predictor().historySize() == 1u, "A2-F11: predicted local step");

    // Ownership loss: controlledEntityId becomes empty.
    Packet losePkt;
    losePkt.header.matchEpoch = 1;
    losePkt.header.sequence = 3;
    SnapshotDeltaMessage loseDelta;
    loseDelta.snapshotId = 2;
    loseDelta.baselineSnapshotId = 1;
    loseDelta.serverTick = 2;
    loseDelta.serverTimeMs = 1032;
    loseDelta.dimension = 3;
    loseDelta.roster.push_back(makeRosterPlayer(1, "", 0));
    losePkt.payload = loseDelta;
    tr.pushPacket(losePkt);
    client.poll(1032);
    require(!client.predictor().initialized() && client.predictor().historySize() == 0u,
            "A2-F11: ownership loss must invalidate predictor completely");

    // Input submitted while unowned must NOT predict or enqueue history.
    (void)client.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, 1048);
    require(!client.predictor().initialized() && client.predictor().historySize() == 0u,
            "A2-F11: local input while unowned must not run prediction");

    // Regain control of the SAME entity -> cleanly resets without replaying old history.
    Packet regainPkt;
    regainPkt.header.matchEpoch = 1;
    regainPkt.header.sequence = 4;
    SnapshotDeltaMessage regainDelta;
    regainDelta.snapshotId = 3;
    regainDelta.baselineSnapshotId = 2;
    regainDelta.serverTick = 3;
    regainDelta.serverTimeMs = 1064;
    regainDelta.dimension = 3;
    regainDelta.roster.push_back(makeRosterPlayer(1, "hero", 0));
    regainPkt.payload = regainDelta;
    tr.pushPacket(regainPkt);
    client.poll(1064);
    require(client.predictor().initialized() && client.predictor().historySize() == 0u &&
                std::fabs(client.predictor().simPosition()[0] - 1.0f) < 1e-4f,
            "A2-F11: regaining control resets cleanly to authoritative pose");

    // Scene transition -> submit input BEFORE new baseline arrives -> must stay invalidated.
    Packet transPkt;
    transPkt.header.matchEpoch = 2;
    transPkt.header.sequence = 5;
    transPkt.payload = makeSceneTransition(2u, 4u, "s2");
    tr.pushPacket(transPkt);
    client.poll(1080);
    require(!client.predictor().initialized(), "A2-F11: scene transition invalidates predictor");
    (void)client.submitLocalInput({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, 1096);
    require(!client.predictor().initialized() && client.predictor().historySize() == 0u,
            "A2-F11: pre-baseline input after scene transition must not mutate predictor epoch");

    // Generation bump on reused handle snaps cleanly in ClientPredictor::reconcile.
    ClientPredictor genPred;
    genPred.resetToAuthoritative(2, 1, {0.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                                 {0.0f, 0.0f, 0.0f}, true, {0.0f, 0.0f, 0.0f}, /*gen=*/1);
    genPred.predictLocalStep(2, 1, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    const auto genOut =
        genPred.reconcile(2, 1, 0, {5.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                          {0.0f, 0.0f, 0.0f}, true, {0.0f, 0.0f, 0.0f}, false, /*gen=*/2);
    require(genOut.snapped && genPred.historySize() == 0u &&
                genPred.trackedEntityGeneration() == 2u,
            "A2-F11: reused handle with incremented generation must snap and clear history");
  }

  // A2-F12: Stationary grounded capsule retains support across frames and never misses jump edge.
  {
    ClientPredictorConfig pcfg;
    pcfg.dimension = 3;
    pcfg.capsuleRadius = 0.4f;
    pcfg.capsuleHalfHeight = 0.6f; // combined half-height + radius = 1.0
    pcfg.maxSpeed = 5.0;
    pcfg.jumpSpeed = 6.0;
    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 20.0;
    motor.braking = 25.0;
    pcfg.motorConfig = motor;

    ClientPredictor pred(pcfg);
    StaticColliderBox floor;
    floor.entityId = "floor";
    floor.position = {0.0f, -0.5f, 0.0f};
    floor.halfExtents = {25.0f, 0.5f, 25.0f}; // top at Y = 0.0
    pred.setStaticColliders({floor});
    pred.resetToAuthoritative(1, 1, {0.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                              {0.0f, 0.0f, 0.0f}, true);

    for (std::uint32_t seq = 1; seq <= 5; ++seq) {
      pred.predictLocalStep(1, seq, {0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
      require(pred.simGrounded(),
              "A2-F12: stationary character at Y=1.0 on floor top Y=0.0 must remain grounded");
    }
    pred.predictLocalStep(1, 6, {0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, true, 1.0f / 60.0f);
    require(pred.simVelocity()[1] > 5.5f && pred.simPosition()[1] > 1.05f,
            "A2-F12: jump edge after stationary frames must launch upward immediately");
  }

  // A2-F13: 2D ClientPredictor shares exact movement equations with authoritative World2D.
  {
    // Case 1: Zero gravity, move = (1, 0) at 60 Hz -> displacement == 1/60 (NOT 5/60).
    RuntimeEntity2D actor;
    actor.authored.id = "p2d";
    actor.authored.transform.x = 0.0;
    actor.authored.transform.y = 0.0;
    schema::NativeGame2dEntityBody2d b2;
    b2.type = schema::NativeGame2dEntityBody2dType::Kinematic;
    b2.gravityScale = 0.5;
    b2.omittedFields_.reset();
    actor.authored.body2d = b2;

    std::vector<RuntimeEntity2D> ents{actor};
    World2D worldZeroG(ents, {0.0, 0.0}, 60.0);
    std::map<std::string, MovementIntent> intents;
    intents["p2d"].move = schema::NativeGame2dVector{1.0, 0.0};
    worldZeroG.stepTyped(intents);
    const auto authZero =
        std::get<schema::NativeGame2dTransform>(worldZeroG.entitiesTyped()[0].transform);

    ClientPredictorConfig cfgZero;
    cfgZero.dimension = 2;
    cfgZero.maxSpeed = 5.0; // must NOT multiply 2D move vector
    cfgZero.gravity = {0.0, 0.0, 0.0};
    cfgZero.gravityScale2D = 0.5;
    ClientPredictor predZero(cfgZero);
    predZero.resetToAuthoritative(1, 1, {0.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                                  {0.0f, 0.0f, 0.0f}, false);
    predZero.predictLocalStep(1, 1, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    require(std::fabs(predZero.simPosition()[0] - static_cast<float>(authZero.x)) < 1e-5f,
            "A2-F13: 2D zero-gravity predicted displacement must equal authoritative 1/60");

    // Case 2: Non-zero gravity + body gravityScale + vertical move component.
    World2D worldGrav(ents, {0.0, -9.81}, 60.0);
    intents["p2d"].move = schema::NativeGame2dVector{2.0, 3.0};
    worldGrav.stepTyped(intents);
    const auto authGravState = worldGrav.entitiesTyped()[0];
    const auto authGravTf = std::get<schema::NativeGame2dTransform>(authGravState.transform);
    const auto authGravVel = std::get<schema::NativeGame2dVector>(*authGravState.velocity);

    ClientPredictorConfig cfgGrav = cfgZero;
    cfgGrav.gravity = {0.0, -9.81, 0.0};
    cfgGrav.gravityScale2D = 0.5;
    ClientPredictor predGrav(cfgGrav);
    predGrav.resetToAuthoritative(1, 1, {0.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                                  {0.0f, 0.0f, 0.0f}, false);
    predGrav.predictLocalStep(1, 1, {2.0f, 3.0f, 0.0f}, {0.0f, 0.0f}, true, 1.0f / 60.0f);
    require(std::fabs(predGrav.simPosition()[0] - static_cast<float>(authGravTf.x)) < 1e-5f &&
                std::fabs(predGrav.simPosition()[1] - static_cast<float>(authGravTf.y)) < 1e-5f &&
                std::fabs(predGrav.simVelocity()[1] - static_cast<float>(authGravVel.y)) < 1e-5f,
            "A2-F13: 2D gravity-scaled prediction must match World2D exactly");
  }

  // A2-F14: Legacy 3D character (no motorConfig) stops horizontal motion immediately on airborne release.
  {
    ClientPredictorConfig legCfg;
    legCfg.dimension = 3;
    legCfg.maxSpeed = 5.0;
    legCfg.jumpSpeed = 6.0;
    legCfg.motorConfig.reset(); // legacy path!
    ClientPredictor pred(legCfg);
    StaticColliderBox floor;
    floor.entityId = "floor";
    floor.position = {0.0f, -0.5f, 0.0f};
    floor.halfExtents = {25.0f, 0.5f, 25.0f};
    pred.setStaticColliders({floor});
    pred.resetToAuthoritative(1, 1, {0.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                              {0.0f, 0.0f, 0.0f}, true);

    // Tick 1: jump while moving +X.
    pred.predictLocalStep(1, 1, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, true, 1.0f / 60.0f);
    require(!pred.simGrounded() && pred.simVelocity()[0] > 4.5f,
            "A2-F14: legacy character airborne with horizontal velocity");
    // Tick 2: release movement while still airborne -> horizontal velocity must drop to 0 immediately.
    pred.predictLocalStep(1, 2, {0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    require(std::fabs(pred.simVelocity()[0]) < 1e-5f &&
                std::fabs(pred.simVelocity()[2]) < 1e-5f,
            "A2-F14: legacy 3D airborne input release must zero horizontal velocity immediately");
  }

  // A2-F15: Collider extraction includes collider-only floors, uses real kinematic metadata
  // (e.g. "lift") with rotation/dimensions, and never turns colliderless "platform_label" solid.
  {
    schema::NativeGameScene scene;
    scene.id = "geom_scene";

    // 1. Collider-only static floor (NO body component!).
    schema::NativeGameEntity floorEnt;
    floorEnt.id = "bare_floor";
    floorEnt.transform.position = {0.0, -0.5, 0.0};
    schema::NativeGameColliderOption0 floorCol;
    floorCol.shape = schema::NativeGameColliderOption0Shape::Box;
    floorCol.halfExtents = {10.0, 0.5, 10.0};
    floorCol.omittedFields_.reset();
    floorEnt.collider = floorCol;
    scene.entities.push_back(floorEnt);

    // 2. Kinematic collider named "lift" (does NOT contain "platform"!) with custom dimensions.
    schema::NativeGameEntity liftEnt;
    liftEnt.id = "lift";
    liftEnt.transform.position = {0.0, 0.0, 0.0};
    schema::NativeGameBody liftBody;
    liftBody.type = schema::NativeGameBodyType::Kinematic;
    liftEnt.body = liftBody;
    schema::NativeGameColliderOption0 liftCol;
    liftCol.shape = schema::NativeGameColliderOption0Shape::Box;
    liftCol.halfExtents = {2.5, 0.2, 2.5};
    liftCol.omittedFields_.reset();
    liftEnt.collider = liftCol;
    scene.entities.push_back(liftEnt);

    // 3. Visual-only entity named "platform_label" (NO collider!).
    schema::NativeGameEntity labelEnt;
    labelEnt.id = "platform_label";
    labelEnt.transform.position = {0.0, 1.0, 0.0};
    scene.entities.push_back(labelEnt);

    const auto extracted = MultiplayerClient::extractStaticColliders(scene);
    bool foundFloor = false;
    bool foundLift = false;
    bool foundLabel = false;
    for (const auto &b : extracted) {
      if (b.entityId == "bare_floor" && !b.isKinematic) {
        foundFloor = true;
      } else if (b.entityId == "lift" && b.isKinematic &&
                 std::fabs(b.halfExtents[0] - 2.5f) < 1e-4f) {
        foundLift = true;
      } else if (b.entityId == "platform_label") {
        foundLabel = true;
      }
    }
    require(foundFloor, "A2-F15: collider-only floor without body must be extracted as static");
    require(foundLift, "A2-F15: kinematic 'lift' collider must be extracted with real halfExtents");
    require(!foundLabel, "A2-F15: colliderless 'platform_label' must never become a collider");

    // Verify MultiplayerClient inherits moving platform velocity from 'lift' and ignores 'platform_label'.
    DirectInjectTransport tr;
    MultiplayerClientConfig cfg;
    cfg.predictor.dimension = 3;
    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 20.0;
    motor.braking = 25.0;
    motor.inheritPlatformVelocity = true;
    cfg.predictor.motorConfig = motor;
    MultiplayerClient client(cfg, tr, tr.connId);
    client.mutablePredictor().setStaticColliders(extracted);

    Packet jp;
    jp.header.matchEpoch = 1;
    jp.header.sequence = 1;
    jp.payload = makeJoinAccept(1, 1, 1000);
    tr.pushPacket(jp);

    Packet bp;
    bp.header.matchEpoch = 1;
    bp.header.sequence = 2;
    SnapshotBaselineMessage base;
    base.snapshotId = 1;
    base.serverTick = 1;
    base.serverTimeMs = 1000;
    base.dimension = 3;
    base.sceneId = "geom_scene";
    base.roster.push_back(makeRosterPlayer(1, "hero", 0));

    ReplicatedEntity hero;
    hero.handle = 1;
    hero.generation = 1;
    hero.entityId = "hero";
    hero.ownerPlayerId = 1;
    hero.entityFlags = kEntityFlagGrounded;
    hero.position = {2.0f, 1.2f, 0.0f}; // standing on 'lift' at x=2.0 (outside hardcoded 1.5!)
    base.entities.push_back(hero);

    ReplicatedEntity lift;
    lift.handle = 2;
    lift.generation = 1;
    lift.entityId = "lift";
    lift.entityFlags = kEntityFlagHasVelocity;
    lift.position = {0.0f, 0.0f, 0.0f};
    lift.linearVelocity = {3.0f, 0.0f, 0.0f};
    base.entities.push_back(lift);

    ReplicatedEntity label;
    label.handle = 3;
    label.generation = 1;
    label.entityId = "platform_label";
    label.position = {2.0f, 1.2f, 0.0f};
    label.linearVelocity = {-99.0f, 0.0f, 0.0f};
    base.entities.push_back(label);

    bp.payload = base;
    tr.pushPacket(bp);
    client.poll(1000);
    (void)client.submitLocalInput({0.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, {}, 1016);
    require(client.predictor().simGrounded() &&
                std::fabs(client.predictor().simPlatformVelocity()[0] - 3.0f) < 1e-4f,
            "A2-F15: rider at x=2.0 on 2.5m-wide 'lift' must inherit lift velocity (+3.0)");
  }

  // A2-F16: History exhaustion triggers even when authority acknowledges sequence 0.
  {
    ClientPredictorConfig pcfg;
    pcfg.maxHistoryEntries = 2;
    ClientPredictor pred(pcfg);
    pred.resetToAuthoritative(1, 1, {0.0f, 1.0f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f},
                              {0.0f, 0.0f, 0.0f}, true);
    // Submit 1, 2, 3 -> evicts seq 1 (droppedUpToSeq_ = 1).
    pred.predictLocalStep(1, 1, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, true, 1.0f / 60.0f);
    pred.predictLocalStep(1, 2, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    pred.predictLocalStep(1, 3, {1.0f, 0.0f, 0.0f}, {0.0f, 0.0f}, false, 1.0f / 60.0f);
    const auto out =
        pred.reconcile(1, 1, /*lastProcessedInputSeq=*/0u, {0.0f, 1.0f, 0.0f},
                       {0.0f, 0.0f, 0.0f, 1.0f}, {0.0f, 0.0f, 0.0f}, true,
                       {0.0f, 0.0f, 0.0f}, false);
    require(out.historyExhausted && out.snapped && pred.metrics().historyExhaustionCount == 1u,
            "A2-F16: evicted input 1 with ack=0 must trigger history exhaustion recovery");
  }

  // A2-F17: Accepted transient events stay bounded by count & bytes and clear on scene transition.
  {
    DirectInjectTransport tr;
    MultiplayerClientConfig cfg;
    cfg.maxPendingEvents = 4;
    cfg.maxPendingEventBytes = 160;
    MultiplayerClient client(cfg, tr, tr.connId);

    Packet jp;
    jp.header.matchEpoch = 1;
    jp.header.sequence = 1;
    jp.payload = makeJoinAccept(1, 1, 1000);
    tr.pushPacket(jp);

    Packet bp;
    bp.header.matchEpoch = 1;
    bp.header.sequence = 2;
    SnapshotBaselineMessage base;
    base.snapshotId = 1;
    base.serverTick = 1;
    base.serverTimeMs = 1000;
    base.dimension = 3;
    base.sceneId = "s1";
    bp.payload = base;
    tr.pushPacket(bp);
    client.poll(1000);

    // Deliver 10 unique transient events across deltas without draining.
    for (std::uint32_t i = 0; i < 10; ++i) {
      Packet dp;
      dp.header.matchEpoch = 1;
      dp.header.sequence = 3u + i;
      SnapshotDeltaMessage d;
      d.snapshotId = 2u + i;
      d.baselineSnapshotId = 1u + i;
      d.serverTick = 2u + i;
      d.serverTimeMs = 1050u + i * 50u;
      d.dimension = 3;
      ReplicatedEvent ev;
      ev.epoch = 1;
      ev.tick = 2u + i;
      ev.ordinal = 0;
      ev.kind = "playAudio";
      ev.entityId = "sfx";
      ev.detail = "boom_" + std::to_string(i);
      ev.persistent = false;
      d.events.push_back(ev);
      dp.payload = d;
      tr.pushPacket(dp);
    }
    client.poll(1600);
    require(client.pendingAcceptedEventCount() <= cfg.maxPendingEvents &&
                client.pendingAcceptedEventBytes() <= cfg.maxPendingEventBytes &&
                client.droppedAcceptedEvents() >= 6u,
            "A2-F17: acceptedEvents_ must stay strictly bounded by count and payload bytes");
    const auto drained = client.drainAcceptedEvents();
    require(!drained.empty() && drained.back().detail == "boom_9" &&
                client.pendingAcceptedEventCount() == 0u &&
                client.pendingAcceptedEventBytes() == 0u,
            "A2-F17: drop-oldest overflow retains newest events and drain resets queue");

    // Queue an event, then transition scenes -> prior-scene events must be cleared.
    Packet dp2;
    dp2.header.matchEpoch = 1;
    dp2.header.sequence = 20;
    SnapshotDeltaMessage d2;
    d2.snapshotId = 12;
    d2.baselineSnapshotId = 11;
    d2.serverTick = 20;
    d2.serverTimeMs = 1700;
    d2.dimension = 3;
    d2.events.push_back(ReplicatedEvent{1, 20, 0, "playAudio", "sfx", "stale_scene1", false});
    dp2.payload = d2;
    tr.pushPacket(dp2);
    client.poll(1700);
    require(client.pendingAcceptedEventCount() == 1u, "A2-F17: event queued before transition");

    Packet tp;
    tp.header.matchEpoch = 2;
    tp.header.sequence = 21;
    tp.payload = makeSceneTransition(2u, 21u, "s2");
    tr.pushPacket(tp);
    client.poll(1720);
    require(client.pendingAcceptedEventCount() == 0u && client.drainAcceptedEvents().empty(),
            "A2-F17: scene transition must clear prior-scene pending transient events");
  }
}

} // namespace

int main() {
  try {
    testScenarios1To4LoopbackFourPlayerMatch();
    std::cout << "[PASS] Scenarios 1-4: 4-player loopback WS join, independent move/jump/camera/HUD, "
                 "co-op crate push, moving platform ride & hinged door\n";

    testScenario5LateJoinNoHistoricalSoundReplay();
    std::cout << "[PASS] Scenario 5: late-joining client gets current state + persistent music "
                 "without replaying historical transient sounds\n";

    testScenario6DisconnectAndReconnectWithinGrace();
    std::cout << "[PASS] Scenario 6: disconnect & reconnect within grace period (1 roster entry, "
                 "fresh baseline, Luau onPlayerResume)\n";

    testScenario7MobileSuspendAndResume();
    std::cout << "[PASS] Scenario 7: mobile AndroidPlatformAdapter + MultiplayerClient suspend/resume "
                 "(clears input, 0 local catch-up, surface rebuild, fresh baseline, keeps slot)\n";

    testScenario8SceneTransitionWhileDisconnected();
    std::cout << "[PASS] Scenario 8: scene transition playground -> playground_b while client "
                 "disconnected -> reconnects to new epoch & scene cleanly\n";

    testScenario9NetworkImpairmentRecovery();
    std::cout << "[PASS] Scenario 9: recovery under 100ms/20ms/2% and 200ms/5% impairment "
                 "(0ms local prediction, bounded queues, <=5cm/<=2deg convergence)\n";

    testScenario10OfflineSinglePlayerModeAndBaselineIntact();
    std::cout << "[PASS] Scenario 10: multiplayer-playground-full.json runs offline in local mode "
                 "(with checkpoint/restore & scene transition) and A1 baseline intact\n";

    testAstraArea2PredictionAndEventRegressions();
    std::cout << "[PASS] Astra Area 2 regressions (A2-F10..A2-F17): ack/snapshot decoupling, "
                 "ownership/epoch invalidation, stationary ground/jump, 2D & legacy 3D parity, "
                 "metadata colliders, seq-0 exhaustion, bounded event lifetime\n";

    std::cout << "MultiplayerPlaygroundTest: ALL 10 Integration Demonstration scenarios PASSED.\n";
    return 0;
  } catch (const std::exception &err) {
    std::cerr << "MultiplayerPlaygroundTest FAILED: " << err.what() << '\n';
    return 1;
  }
}
