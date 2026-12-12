#include "core/Error.h"
#include "network/InMemoryTransport.h"
#include "network/Protocol.h"
#include "network/WebSocketTransport.h"
#include "server/MatchServer.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool::game;
using namespace nodetool::game::net;
using namespace nodetool::game::server;

namespace {

void require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(std::string("Test assertion failed: ") + message);
  }
}

Packet makeClientPacket(PacketPayload payload, std::uint32_t seq, std::uint32_t epoch = 0,
                        std::uint32_t tick = 0, std::uint16_t flags = kPacketFlagReliable) {
  Packet pkt;
  pkt.header.flags = flags;
  pkt.header.matchEpoch = epoch;
  pkt.header.sequence = seq;
  pkt.header.tick = tick;
  pkt.payload = std::move(payload);
  return pkt;
}

// --- Controllable simulation wrapper for failed-tick and scene-transition tests ---

class ControlledSimulation final : public IServerMatchSimulation {
public:
  explicit ControlledSimulation(std::unique_ptr<IServerMatchSimulation> inner)
      : inner_(std::move(inner)) {}

  bool failNextTick = false;
  bool triggerSceneChangeNextTick = false;
  std::string forcedNextScene = "playground_b";
  std::vector<ServerPlayerInput> lastReceivedInputs;

  std::string buildIdentity() const override { return inner_->buildIdentity(); }
  std::string documentDigest() const override { return inner_->documentDigest(); }
  std::string assetManifestDigest() const override { return inner_->assetManifestDigest(); }
  std::string currentSceneId() const override { return inner_->currentSceneId(); }
  std::uint32_t currentTick() const override { return inner_->currentTick(); }
  std::uint8_t dimension() const override { return inner_->dimension(); }
  void onPlayerJoin(std::uint32_t playerId, std::uint16_t spawnSlot) override {
    inner_->onPlayerJoin(playerId, spawnSlot);
  }
  void onPlayerLeave(std::uint32_t playerId) override { inner_->onPlayerLeave(playerId); }
  std::string controlledEntityForPlayer(std::uint32_t playerId) const override {
    return inner_->controlledEntityForPlayer(playerId);
  }

  ServerTickOutput step(std::span<const ServerPlayerInput> inputs) override {
    lastReceivedInputs.assign(inputs.begin(), inputs.end());
    if (failNextTick) {
      failNextTick = false;
      throw std::runtime_error("Injected simulation fault");
    }
    auto out = inner_->step(inputs);
    if (triggerSceneChangeNextTick) {
      triggerSceneChangeNextTick = false;
      out.sceneChanged = true;
      out.sceneId = forcedNextScene;
    }
    return out;
  }

  ServerTickOutput captureBaseline() const override { return inner_->captureBaseline(); }

private:
  std::unique_ptr<IServerMatchSimulation> inner_;
};

// --- 1. Binary Protocol Exact Byte Fixtures & Round-Trip Tests ---

void testProtocolByteFixturesAndRoundTrip() {
  // Fixture 1: Ping (36 bytes), checked into native/game/docs/PROTOCOL.md.
  {
    PingMessage ping;
    ping.clientSendMs = 0x0102030405060708ULL;
    const Packet pkt = makeClientPacket(ping, 7u, 1u, 42u, kPacketFlagReliable);
    const auto bytes = encodePacket(pkt);
    const std::vector<std::uint8_t> expected = {
        0x4e, 0x47, 0x4d, 0x50, 0x01, 0x00, 0x0a, 0x00, 0x01, 0x00, 0x00, 0x00,
        0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00,
        0x2a, 0x00, 0x00, 0x00, 0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01};
    require(bytes == expected, "Fixture 1 Ping bytes must match PROTOCOL.md exactly");
    const auto decoded = decodePacket(bytes);
    if (!decoded.packet.has_value()) {
      throw std::runtime_error("Fixture 1 Ping must decode");
    }
    const Packet &dp = *decoded.packet;
    require(dp.header.msgType == MessageType::Ping, "Fixture 1 msgType");
    require(dp.header.payloadLength == 8u, "Fixture 1 payloadLength");
    require(dp.header.matchEpoch == 1u, "Fixture 1 epoch");
    require(dp.header.sequence == 7u, "Fixture 1 sequence");
    require(dp.header.tick == 42u, "Fixture 1 tick");
    require(std::get<PingMessage>(dp.payload) == ping, "Fixture 1 payload equality");
  }

  // Fixture 2: InputFrame (74 bytes), checked into native/game/docs/PROTOCOL.md.
  {
    InputFrameMessage input;
    input.playerId = 1u;
    input.inputSeq = 9u;
    input.move = {1.0f, 0.0f, -0.5f};
    input.look = {0.25f, -0.25f};
    input.inputFlags = kInputFlagJump;
    input.actionsBitmask = 0x00000003u;
    input.actions = {{"interact", true}};
    const Packet pkt = makeClientPacket(input, 15u, 2u, 120u, kPacketFlagReliable);
    const auto bytes = encodePacket(pkt);
    const std::vector<std::uint8_t> expected = {
        0x4e, 0x47, 0x4d, 0x50, 0x01, 0x00, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00,
        0x2e, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x0f, 0x00, 0x00, 0x00,
        0x78, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x80, 0x3f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xbf,
        0x00, 0x00, 0x80, 0x3e, 0x00, 0x00, 0x80, 0xbe, 0x01, 0x03, 0x00, 0x00,
        0x00, 0x01, 0x00, 0x08, 0x00, 0x69, 0x6e, 0x74, 0x65, 0x72, 0x61, 0x63,
        0x74, 0x01};
    require(bytes == expected, "Fixture 2 InputFrame bytes must match PROTOCOL.md exactly");
    const auto decoded = decodePacket(bytes);
    if (!decoded.packet.has_value()) {
      throw std::runtime_error("Fixture 2 InputFrame must decode");
    }
    require(std::get<InputFrameMessage>(decoded.packet->payload) == input,
            "Fixture 2 payload equality");
  }

  // Round-trip all 13 message types.
  auto assertRoundTrip = [](const Packet &pkt, const char *label) {
    const auto bytes = encodePacket(pkt);
    const auto decoded = decodePacket(bytes);
    if (!decoded.packet.has_value()) {
      throw std::runtime_error(label);
    }
    const Packet &dp = *decoded.packet;
    require(dp.payload == pkt.payload, label);
    require(dp.header.matchEpoch == pkt.header.matchEpoch, label);
    require(dp.header.sequence == pkt.header.sequence, label);
    require(dp.header.tick == pkt.header.tick, label);
  };

  assertRoundTrip(makeClientPacket(
                      JoinRequestMessage{kProtocolVersion, "build-1", "doc-sha", "asset-sha", 0, ""},
                      1, 0, 0),
                  "Round-trip JoinRequest");
  assertRoundTrip(
      makeClientPacket(JoinAcceptMessage{1, 0, 60, 20, 4, 1, 10, 5000, "tok-1", "playground"}, 2, 1,
                       10),
      "Round-trip JoinAccept");
  assertRoundTrip(makeClientPacket(JoinRejectMessage{JoinRejectReason::RoomFull, "full"}, 3, 1, 10),
                  "Round-trip JoinReject");
  assertRoundTrip(makeClientPacket(InputAckMessage{1, 42, 100}, 4, 1, 100), "Round-trip InputAck");

  ReplicatedEntity ent;
  ent.handle = 7;
  ent.generation = 2;
  ent.ownerPlayerId = 1;
  ent.entityFlags = static_cast<std::uint8_t>(
      static_cast<unsigned>(kEntityFlagGrounded) | static_cast<unsigned>(kEntityFlagHasVelocity) |
      static_cast<unsigned>(kEntityFlagHasAngularVelocity) |
      static_cast<unsigned>(kEntityFlagHasAnimation));
  ent.entityId = "player_1";
  ent.position = {1.25f, 2.5f, -3.75f};
  ent.rotation = {0.0f, 0.70710678f, 0.0f, 0.70710678f};
  ent.scale = {1.0f, 1.0f, 1.0f};
  ent.linearVelocity = {3.0f, 0.0f, -1.0f};
  ent.angularVelocity = {0.0f, 1.5f, 0.0f};
  ent.animation = "run";
  ent.animationTime = 0.45f;
  ent.props = {
      ReplicatedProp{"armed", ReplicatedPropKind::Bool, true, 0.0, ""},
      ReplicatedProp{"health", ReplicatedPropKind::Number, false, 95.5, ""},
      ReplicatedProp{"team", ReplicatedPropKind::String, false, 0.0, "blue"},
  };

  SnapshotBaselineMessage baseline;
  baseline.snapshotId = 5;
  baseline.serverTick = 60;
  baseline.serverTimeMs = 1000;
  baseline.dimension = 3;
  baseline.score = 12.5;
  baseline.sceneId = "playground";
  baseline.roster = {ReplicatedPlayer{1, 0, PlayerConnectionState::Connected, 12, "player_1", 7.0}};
  baseline.entities = {ent};
  baseline.events = {ReplicatedEvent{1, 60, 0, "score", "player_1", "+1"}};
  assertRoundTrip(makeClientPacket(baseline, 5, 1, 60, kPacketFlagReplaceable),
                  "Round-trip SnapshotBaseline");

  SnapshotDeltaMessage delta;
  delta.snapshotId = 6;
  delta.baselineSnapshotId = 5;
  delta.serverTick = 63;
  delta.serverTimeMs = 1050;
  delta.dimension = 3;
  delta.score = 13.5;
  delta.roster = baseline.roster;
  delta.changedEntities = {ent};
  delta.removedEntities = {EntityHandleGen{99, 1}};
  delta.events = baseline.events;
  assertRoundTrip(makeClientPacket(delta, 6, 1, 63, kPacketFlagReplaceable),
                  "Round-trip SnapshotDelta");

  assertRoundTrip(makeClientPacket(SnapshotAckMessage{5, 1}, 7, 1, 60), "Round-trip SnapshotAck");
  assertRoundTrip(makeClientPacket(SceneTransitionMessage{2, 120, "playground_b"}, 8, 2, 120),
                  "Round-trip SceneTransition");
  assertRoundTrip(makeClientPacket(PongMessage{1000, 1020}, 9, 1, 60), "Round-trip Pong");
  assertRoundTrip(
      makeClientPacket(DisconnectMessage{DisconnectReason::StalledPeer, "slow"}, 10, 1, 60),
      "Round-trip Disconnect");
  assertRoundTrip(
      makeClientPacket(ErrorMessage{ProtocolErrorCode::RateLimited, "too fast"}, 11, 1, 60),
      "Round-trip Error");
}

// --- 2. Protocol Negative & Fuzz Validation Tests ---

void testProtocolNegativeValidation() {
  // Truncated header.
  require(!decodePacket(std::vector<std::uint8_t>(10, 0)).ok(), "Reject <28B header");

  const auto validPing = encodePacket(makeClientPacket(PingMessage{1234}, 1, 1, 1));

  // Bad magic.
  {
    auto bad = validPing;
    bad[0] = 'X';
    const auto res = decodePacket(bad);
    require(!res.ok() && res.errorCode == ProtocolErrorCode::BadHeader, "Reject bad magic");
  }

  // Unsupported version.
  {
    auto bad = validPing;
    bad[4] = 2;
    const auto res = decodePacket(bad);
    require(!res.ok() && res.errorCode == ProtocolErrorCode::UnsupportedVersion,
            "Reject unsupported version");
  }

  // Unknown message type.
  {
    auto bad = validPing;
    bad[6] = 99;
    require(!decodePacket(bad).ok(), "Reject unknown msgType");
  }

  // Non-zero reserved field.
  {
    auto bad = validPing;
    bad[10] = 1;
    require(!decodePacket(bad).ok(), "Reject non-zero reserved");
  }

  // Unknown flags.
  {
    auto bad = validPing;
    bad[8] = 0x80;
    require(!decodePacket(bad).ok(), "Reject unknown flags");
  }

  // Trailing garbage byte (payloadLength mismatch).
  {
    auto bad = validPing;
    bad.push_back(0xAA);
    require(!decodePacket(bad).ok(), "Reject trailing garbage");
  }

  // Truncated payload.
  {
    auto bad = validPing;
    bad.pop_back();
    require(!decodePacket(bad).ok(), "Reject truncated payload");
  }

  // Oversized buffer.
  {
    std::vector<std::uint8_t> huge(kMaxPacketBytes + 1, 0);
    require(!decodePacket(huge).ok(), "Reject >kMaxPacketBytes");
  }

  // NaN and Inf floats in InputFrame wire bytes.
  {
    InputFrameMessage in;
    in.playerId = 1;
    in.inputSeq = 1;
    auto bytes = encodePacket(makeClientPacket(in, 1, 1, 1));
    // move[0] sits at offset 28 + 8 = 36.
    const std::uint32_t nanBits = 0x7FC00000u;
    std::memcpy(bytes.data() + 36, &nanBits, 4);
    require(!decodePacket(bytes).ok(), "Reject NaN float in InputFrame");

    const std::uint32_t infBits = 0x7F800000u;
    std::memcpy(bytes.data() + 36, &infBits, 4);
    require(!decodePacket(bytes).ok(), "Reject +Inf float in InputFrame");
  }

  // Encoder rejects NaN float and over-budget string.
  {
    bool threwNan = false;
    try {
      InputFrameMessage bad;
      bad.move[0] = std::numeric_limits<float>::quiet_NaN();
      (void)encodePacket(makeClientPacket(bad, 1, 1, 1));
    } catch (const Error &) {
      threwNan = true;
    }
    require(threwNan, "Encoder must reject NaN");

    bool threwLong = false;
    try {
      DisconnectMessage bad;
      bad.message.assign(kMaxStringBytes + 1, 'a');
      (void)encodePacket(makeClientPacket(bad, 1, 1, 1));
    } catch (const Error &) {
      threwLong = true;
    }
    require(threwLong, "Encoder must reject >kMaxStringBytes");
  }

  // Invalid enum values on wire.
  {
    auto bytes = encodePacket(
        makeClientPacket(JoinRejectMessage{JoinRejectReason::RoomFull, "x"}, 1, 1, 1));
    bytes[28] = 99;
    require(!decodePacket(bytes).ok(), "Reject invalid JoinRejectReason enum");
  }
}

// --- 3. In-Memory MatchServer Tests ---

void testInMemoryMatchServerLifecycleAndIsolation() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
  auto baseSim = std::make_unique<SessionMatchSimulation>(doc, 42);
  const std::string buildId = baseSim->buildIdentity();
  const std::string docDigest = baseSim->documentDigest();
  const std::string assetDigestVal = baseSim->assetManifestDigest();

  auto controlledSim = std::make_unique<ControlledSimulation>(std::move(baseSim));
  auto *controlledPtr = controlledSim.get();

  TransportLimits limits;
  limits.stallDisconnectThresholdMs = 200;
  limits.maxPeerSendQueueBytes = std::size_t{64} * 1024u;
  InMemoryNetworkHub hub(limits);

  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  MatchServer server(cfg, std::move(controlledSim), hub.server());

  std::uint64_t nowMs = 1000;

  // Helper to send JoinRequest from a client and drain its JoinAccept/JoinReject.
  auto sendJoin = [&](InMemoryClientTransport &client, const std::string &bId,
                      const std::string &dDig, const std::string &aDig,
                      std::uint16_t protoVer = kProtocolVersion) {
    JoinRequestMessage req;
    req.clientProtocolVersion = protoVer;
    req.buildIdentity = bId;
    req.documentDigest = dDig;
    req.assetManifestDigest = aDig;
    const auto bytes = encodePacket(makeClientPacket(req, 1));
    require(client.sendToServer(PacketChannel::ReliableOrdered, bytes), "Client send JoinRequest");
  };

  // A. Incompatible joins rejected visibly.
  {
    auto badProto = hub.connectClient(nowMs);
    sendJoin(*badProto, buildId, docDigest, assetDigestVal, 99);
    server.pollNetwork(nowMs);
    badProto->poll(nowMs);
    bool gotReject = false;
    for (const auto &ev : badProto->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        require(dec.packet.has_value(), "Decode JoinReject badProto");
        if (const auto *rej = std::get_if<JoinRejectMessage>(&dec.packet.value().payload)) {
          require(rej->reason == JoinRejectReason::ProtocolVersionMismatch,
                  "Expected ProtocolVersionMismatch");
          gotReject = true;
        }
      }
    }
    require(gotReject, "Must receive JoinReject for protocol mismatch");

    auto badDoc = hub.connectClient(nowMs);
    sendJoin(*badDoc, buildId, "0000deadbeef", assetDigestVal);
    server.pollNetwork(nowMs);
    badDoc->poll(nowMs);
    bool gotDocReject = false;
    for (const auto &ev : badDoc->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        if (dec.packet.has_value()) {
          if (const auto *rej = std::get_if<JoinRejectMessage>(&dec.packet->payload)) {
            require(rej->reason == JoinRejectReason::DocumentDigestMismatch,
                    "Expected DocumentDigestMismatch");
            gotDocReject = true;
          }
        }
      }
    }
    require(gotDocReject, "Must receive JoinReject for document digest mismatch");
    require(server.joinedPlayerCount() == 0, "Rejected clients must not enter roster");
  }

  // B. 4 clients join successfully, 5th client rejected as RoomFull.
  std::vector<std::unique_ptr<InMemoryClientTransport>> clients;
  std::vector<JoinAcceptMessage> accepts;
  for (int i = 0; i < 4; ++i) {
    auto c = hub.connectClient(nowMs);
    sendJoin(*c, buildId, docDigest, assetDigestVal);
    server.pollNetwork(nowMs);
    c->poll(nowMs);
    bool gotAccept = false;
    bool gotBaseline = false;
    for (const auto &ev : c->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        require(dec.packet.has_value(), "Decode server join response");
        if (const auto *acc = std::get_if<JoinAcceptMessage>(&dec.packet.value().payload)) {
          require(acc->spawnSlot == static_cast<std::uint16_t>(i), "Sequential spawn slots 0..3");
          accepts.push_back(*acc);
          gotAccept = true;
        } else if (const auto *snap =
                       std::get_if<SnapshotBaselineMessage>(&dec.packet.value().payload)) {
          require(snap->dimension == 3u, "Playground is 3D");
          require(snap->sceneId == "playground", "Playground scene ID");
          require(snap->entities.size() >= 10u, "Playground entities replicated");
          gotBaseline = true;
        }
      }
    }
    require(gotAccept && gotBaseline, "Joined client must receive JoinAccept + SnapshotBaseline");
    clients.push_back(std::move(c));
  }
  require(server.joinedPlayerCount() == 4, "4 players in room");

  // 5th player rejected with RoomFull.
  {
    auto fifth = hub.connectClient(nowMs);
    sendJoin(*fifth, buildId, docDigest, assetDigestVal);
    server.pollNetwork(nowMs);
    fifth->poll(nowMs);
    bool gotFull = false;
    for (const auto &ev : fifth->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        if (dec.packet.has_value()) {
          if (const auto *rej = std::get_if<JoinRejectMessage>(&dec.packet->payload)) {
            require(rej->reason == JoinRejectReason::RoomFull, "5th client must get RoomFull");
            gotFull = true;
          }
        }
      }
    }
    require(gotFull, "5th client must receive JoinReject(RoomFull)");
    require(!fifth->isConnected(fifth->connectionId()), "5th client disconnected");
    require(server.joinedPlayerCount() == 4, "Room remains at 4 players");
  }

  // C. Exchange inputs and verify InputAck + 20 Hz snapshot cadence (every 3 ticks).
  {
    InputFrameMessage in0;
    in0.playerId = accepts[0].playerId;
    in0.inputSeq = 1;
    in0.move = {1.0f, 0.0f, 0.0f};
    require(clients[0]->sendToServer(PacketChannel::ReliableOrdered,
                                     encodePacket(makeClientPacket(in0, 2, 1, 0))),
            "Send input 1");

    // Duplicate/stale input sequence rejected with Error without disconnecting.
    require(clients[0]->sendToServer(PacketChannel::ReliableOrdered,
                                     encodePacket(makeClientPacket(in0, 3, 1, 0))),
            "Send duplicate input");

    int snapshotsReceived = 0;
    bool ackReceived = false;
    bool staleErrReceived = false;
    for (int t = 0; t < 6; ++t) {
      nowMs += 16;
      const auto step = server.stepOnce(nowMs);
      require(step.succeeded, "Normal tick must succeed");
      clients[0]->poll(nowMs);
      for (const auto &ev : clients[0]->drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          require(dec.packet.has_value(), "Decode tick packet");
          const Packet &dp = dec.packet.value();
          if (const auto *ack = std::get_if<InputAckMessage>(&dp.payload)) {
            if (ack->ackedInputSeq == 1u) {
              ackReceived = true;
            }
          } else if (std::holds_alternative<SnapshotBaselineMessage>(dp.payload)) {
            snapshotsReceived += 1;
          } else if (const auto *err = std::get_if<ErrorMessage>(&dp.payload)) {
            if (err->code == ProtocolErrorCode::InvalidPayload) {
              staleErrReceived = true;
            }
          }
        }
      }
    }
    require(ackReceived, "Client 0 received InputAck for seq 1");
    require(staleErrReceived, "Client 0 received InvalidPayload error for duplicate seq");
    require(snapshotsReceived == 2, "6 ticks at 60/20 Hz publishes exactly 2 snapshots");
  }

  // D. Failed tick publishes ZERO snapshots, ZERO InputAcks, ZERO events.
  {
    // Drain all clients first.
    for (auto &c : clients) {
      c->poll(nowMs);
      (void)c->drainEvents();
    }

    // Queue a valid input for client 0 and force simulation to throw on the next tick.
    InputFrameMessage inFail;
    inFail.playerId = accepts[0].playerId;
    inFail.inputSeq = 2;
    inFail.move = {0.0f, 0.0f, 1.0f};
    require(clients[0]->sendToServer(PacketChannel::ReliableOrdered,
                                     encodePacket(makeClientPacket(inFail, 4, 1, 6))),
            "Send input before failed tick");

    controlledPtr->failNextTick = true;
    nowMs += 16;
    const auto failed = server.stepOnce(nowMs);
    require(!failed.succeeded, "Injected fault must fail tick");
    require(!failed.snapshotPublished, "Failed tick must not publish snapshot");

    for (auto &c : clients) {
      c->poll(nowMs);
      const auto evs = c->drainEvents();
      require(evs.empty(), "Failed tick must publish zero packets/events to every client");
    }
    require(server.telemetry().failedTicks == 1u, "Telemetry must count failedTicks");
  }

  // E. Scene transition increments matchEpoch and notifies all clients.
  {
    controlledPtr->triggerSceneChangeNextTick = true;
    nowMs += 16;
    const auto st = server.stepOnce(nowMs);
    require(st.succeeded && st.sceneTransitioned && st.matchEpoch == 2u,
            "Scene transition must bump matchEpoch to 2");
    clients[0]->poll(nowMs);
    bool gotTransition = false;
    bool gotNewBaseline = false;
    for (const auto &ev : clients[0]->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        require(dec.packet.has_value(), "Decode transition packet");
        const Packet &dp = dec.packet.value();
        if (const auto *tr = std::get_if<SceneTransitionMessage>(&dp.payload)) {
          require(tr->newEpoch == 2u && tr->sceneId == "playground_b", "SceneTransition fields");
          gotTransition = true;
        } else if (const auto *snap = std::get_if<SnapshotBaselineMessage>(&dp.payload)) {
          require(dp.header.matchEpoch == 2u && snap->sceneId == "playground_b",
                  "Post-transition baseline has epoch 2");
          gotNewBaseline = true;
        }
      }
    }
    require(gotTransition && gotNewBaseline, "Client receives SceneTransition + new baseline");
  }

  // F. Stalled client is coalesced, isolated, and evicted without delaying healthy client.
  {
    hub.setPeerStalled(clients[1]->connectionId(), true, nowMs);
    int healthySnapshots = 0;
    bool stalledDisconnected = false;

    for (int t = 0; t < 25; ++t) {
      nowMs += 16;
      const auto st = server.stepOnce(nowMs);
      require(st.succeeded, "Server continues ticking normally during peer stall");

      clients[0]->poll(nowMs);
      for (const auto &ev : clients[0]->drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          if (dec.packet.has_value() &&
              std::holds_alternative<SnapshotBaselineMessage>(dec.packet->payload)) {
            healthySnapshots += 1;
          }
        }
      }

      clients[1]->poll(nowMs);
      for (const auto &ev : clients[1]->drainEvents()) {
        if (ev.kind == NetworkEventKind::Disconnected &&
            ev.disconnectReason == DisconnectReason::StalledPeer) {
          stalledDisconnected = true;
        }
      }
    }

    require(healthySnapshots >= 7, "Healthy client receives snapshots uninterrupted");
    require(stalledDisconnected, "Stalled client must be evicted with DisconnectReason::StalledPeer");
    require(hub.server().stats().coalescedSnapshots > 0u,
            "Stalled client snapshots must coalesce before eviction");
    require(clients[0]->isConnected(clients[0]->connectionId()), "Healthy client stays connected");
    require(!clients[1]->isConnected(clients[1]->connectionId()), "Stalled client disconnected");
  }

  // G. Invalid player impersonation disconnects offending client.
  {
    InputFrameMessage spoof;
    spoof.playerId = accepts[0].playerId; // Client 2 attempting to spoof Client 0!
    spoof.inputSeq = 1;
    require(clients[2]->sendToServer(PacketChannel::ReliableOrdered,
                                     encodePacket(makeClientPacket(spoof, 2, 2, 30))),
            "Send spoofed input");
    nowMs += 16;
    server.pollNetwork(nowMs);
    clients[2]->poll(nowMs);
    bool gotAuthErr = false;
    for (const auto &ev : clients[2]->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        if (dec.packet.has_value()) {
          if (const auto *err = std::get_if<ErrorMessage>(&dec.packet->payload)) {
            if (err->code == ProtocolErrorCode::UnauthorizedPlayer) {
              gotAuthErr = true;
            }
          }
        }
      }
    }
    require(gotAuthErr, "Spoofed playerId must trigger UnauthorizedPlayer error");
    require(!clients[2]->isConnected(clients[2]->connectionId()),
            "Spoofing client must be disconnected");
  }

  // H. Telemetry contains operational metrics and ZERO private reconnect tokens.
  {
    const auto telem = server.telemetry();
    require(telem.tickCount > 25, "Telemetry tracks tickCount");
    require(telem.failedTicks == 1u, "Telemetry tracks failedTicks");
    require(telem.rejectedJoins >= 3u, "Telemetry tracks rejectedJoins");
    require(telem.disconnectReasons.contains(DisconnectReason::StalledPeer),
            "Telemetry tracks StalledPeer disconnects");
    const std::string line = server.formatTelemetryLine();
    require(line.find("tickCount=") != std::string::npos, "Telemetry line formatted");
    for (const auto &acc : accepts) {
      require(line.find(acc.reconnectToken) == std::string::npos,
              "Telemetry must never leak private reconnect tokens");
    }
  }
}

// --- 4. Impairment Simulator Determinism Test ---

void testImpairmentDeterminism() {
  auto runTrace = [](std::uint64_t seed) {
    NetworkImpairmentConfig imp;
    imp.seed = seed;
    imp.baseLatencyMs = 40;
    imp.jitterMs = 20;
    imp.replaceableDropProbability = 0.25;
    imp.reorderProbability = 0.40;
    imp.reorderExtraDelayMs = 35;

    InMemoryNetworkHub hub(TransportLimits{}, imp);
    hub.setTraceEnabled(true);
    auto client = hub.connectClient(0);
    std::uint64_t t = 0;

    std::vector<std::uint32_t> deliveredOrder;
    for (std::uint32_t i = 1; i <= 120; ++i) {
      t += 10;
      const auto pkt = encodePacket(makeClientPacket(PingMessage{i}, i, 1, i));
      const PacketChannel ch =
          (i % 4u == 0u) ? PacketChannel::ReliableOrdered : PacketChannel::ReplaceableState;
      (void)hub.server().send(client->connectionId(), ch, pkt);
      hub.server().poll(t);
      client->poll(t);
      for (const auto &ev : client->drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          if (dec.packet.has_value()) {
            deliveredOrder.push_back(
                static_cast<std::uint32_t>(std::get<PingMessage>(dec.packet->payload).clientSendMs));
          }
        }
      }
    }
    // Flush remaining in-flight packets.
    t += 500;
    client->poll(t);
    for (const auto &ev : client->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        if (dec.ok()) {
          deliveredOrder.push_back(
              static_cast<std::uint32_t>(std::get<PingMessage>(dec.packet->payload).clientSendMs));
        }
      }
    }
    return std::make_pair(hub.trace(), deliveredOrder);
  };

  const auto [traceA, orderA] = runTrace(0xCAFEBABE12345678ULL);
  const auto [traceB, orderB] = runTrace(0xCAFEBABE12345678ULL);
  const auto [traceC, orderC] = runTrace(0xDEADBEEF87654321ULL);

  require(!traceA.empty(), "Impairment trace recorded");
  require(traceA == traceB, "Identical seed must produce identical impairment trace");
  require(orderA == orderB, "Identical seed must produce identical delivery order");
  require(traceA != traceC, "Different seed must produce different impairment trace");

  const bool hadDrop =
      std::any_of(traceA.begin(), traceA.end(), [](const auto &e) { return e.dropped; });
  require(hadDrop, "Impairment simulator must drop packets under 25% drop probability");
}

// --- 5. Real Loopback WebSocket Multi-Client Integration Test ---

void testLoopbackWebSocketMultiClient() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 7);
  const std::string buildId = sim->buildIdentity();
  const std::string docDigest = sim->documentDigest();
  const std::string assetDigestVal = sim->assetManifestDigest();

  WebSocketServerTransport serverTransport;
  require(serverTransport.listen("127.0.0.1", 0), "WebSocket server must bind 127.0.0.1:0");
  const std::uint16_t port = serverTransport.boundPort();
  require(port > 0, "Ephemeral boundPort must be non-zero");

  MatchServerConfig cfg;
  cfg.maxPlayers = 4;
  cfg.tickRate = 60;
  cfg.snapshotRate = 20;
  MatchServer server(cfg, std::move(sim), serverTransport);

  auto nowMs = []() -> std::uint64_t {
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                          std::chrono::steady_clock::now().time_since_epoch())
                                          .count());
  };

  struct ClientState {
    std::unique_ptr<WebSocketClientTransport> transport;
    bool connected = false;
    bool joined = false;
    bool rejected = false;
    bool disconnected = false;
    JoinAcceptMessage accept;
    JoinRejectReason rejectReason = JoinRejectReason::InvalidRequest;
    DisconnectReason disconnectReason = DisconnectReason::ClientRequested;
    std::uint32_t lastAckedSeq = 0;
    int snapshotsReceived = 0;
    bool pongReceived = false;
  };

  std::vector<ClientState> clients(5);
  for (auto &c : clients) {
    c.transport = std::make_unique<WebSocketClientTransport>();
  }

  auto pumpAll = [&](std::size_t activeCount, bool stepServerTick) {
    const std::uint64_t t = nowMs();
    if (stepServerTick) {
      const auto step = server.stepOnce(t);
      require(step.succeeded, "Loopback MatchServer tick must succeed");
    } else {
      server.pollNetwork(t);
    }
    for (std::size_t i = 0; i < activeCount; ++i) {
      auto &c = clients[i];
      c.transport->poll(t);
      for (const auto &ev : c.transport->drainEvents()) {
        if (ev.kind == NetworkEventKind::Connected) {
          c.connected = true;
        } else if (ev.kind == NetworkEventKind::Disconnected) {
          c.disconnected = true;
          c.disconnectReason = ev.disconnectReason;
        } else if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          require(dec.packet.has_value(), "Decode loopback WebSocket NGMP packet");
          const Packet &dp = dec.packet.value();
          if (const auto *acc = std::get_if<JoinAcceptMessage>(&dp.payload)) {
            c.joined = true;
            c.accept = *acc;
          } else if (const auto *rej = std::get_if<JoinRejectMessage>(&dp.payload)) {
            c.rejected = true;
            c.rejectReason = rej->reason;
          } else if (const auto *ack = std::get_if<InputAckMessage>(&dp.payload)) {
            c.lastAckedSeq = std::max(c.lastAckedSeq, ack->ackedInputSeq);
          } else if (std::holds_alternative<SnapshotBaselineMessage>(dp.payload)) {
            c.snapshotsReceived += 1;
          } else if (std::holds_alternative<PongMessage>(dp.payload)) {
            c.pongReceived = true;
          }
        }
      }
    }
  };

  // Event-driven wait helper using socket ::poll() readiness (no blind sleep synchronization).
  auto waitUntil = [&](auto predicate, std::size_t activeCount, bool stepTicks,
                       const char *failureMessage) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!predicate()) {
      require(std::chrono::steady_clock::now() < deadline, failureMessage);
      pumpAll(activeCount, stepTicks);
      if (!predicate()) {
        (void)serverTransport.waitForActivity(5);
      }
    }
  };

  // Connect clients 0 and 1 over real loopback TCP/WebSocket.
  require(clients[0].transport->connect("127.0.0.1", port, "/match", nowMs()),
          "Client 0 connect");
  require(clients[1].transport->connect("127.0.0.1", port, "/match", nowMs()),
          "Client 1 connect");

  waitUntil([&]() { return clients[0].connected && clients[1].connected; }, 2, false,
            "Clients 0 & 1 WebSocket handshake timed out");

  // Send JoinRequest from clients 0 and 1.
  for (std::size_t i = 0; i < 2; ++i) {
    JoinRequestMessage req;
    req.clientProtocolVersion = kProtocolVersion;
    req.buildIdentity = buildId;
    req.documentDigest = docDigest;
    req.assetManifestDigest = assetDigestVal;
    require(clients[i].transport->sendToServer(PacketChannel::ReliableOrdered,
                                               encodePacket(makeClientPacket(req, 1))),
            "Send loopback JoinRequest");
  }

  waitUntil(
      [&]() {
        return clients[0].joined && clients[1].joined && clients[0].snapshotsReceived >= 1 &&
               clients[1].snapshotsReceived >= 1;
      },
      2, false, "Clients 0 & 1 JoinAccept + initial baseline timed out");

  require(clients[0].accept.playerId != clients[1].accept.playerId, "Distinct player IDs");
  require(clients[0].accept.spawnSlot != clients[1].accept.spawnSlot, "Distinct spawn slots");

  // Exchange inputs + Ping/Pong over loopback and verify authoritative snapshots arrive.
  for (std::size_t i = 0; i < 2; ++i) {
    InputFrameMessage in;
    in.playerId = clients[i].accept.playerId;
    in.inputSeq = 1;
    in.move = {i == 0 ? 1.0f : -1.0f, 0.0f, 0.0f};
    in.inputFlags = (i == 0) ? kInputFlagJump : 0;
    require(clients[i].transport->sendToServer(
                PacketChannel::ReliableOrdered,
                encodePacket(makeClientPacket(in, 2, clients[i].accept.matchEpoch, 0))),
            "Send loopback InputFrame");
    require(clients[i].transport->sendToServer(
                PacketChannel::ReliableOrdered,
                encodePacket(makeClientPacket(PingMessage{12345}, 3, clients[i].accept.matchEpoch,
                                              0))),
            "Send loopback Ping");
  }

  waitUntil(
      [&]() {
        return clients[0].lastAckedSeq >= 1 && clients[1].lastAckedSeq >= 1 &&
               clients[0].pongReceived && clients[1].pongReceived &&
               clients[0].snapshotsReceived >= 3 && clients[1].snapshotsReceived >= 3;
      },
      2, true, "Clients 0 & 1 input ack / pong / authoritative snapshots timed out");

  // Fill slots 2 and 3, then verify 5th client is rejected as RoomFull over WebSocket.
  for (std::size_t i = 2; i < 4; ++i) {
    require(clients[i].transport->connect("127.0.0.1", port, "/match", nowMs()),
            "Connect client 2/3");
  }
  waitUntil([&]() { return clients[2].connected && clients[3].connected; }, 4, false,
            "Clients 2 & 3 handshake timed out");
  for (std::size_t i = 2; i < 4; ++i) {
    JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
    require(clients[i].transport->sendToServer(PacketChannel::ReliableOrdered,
                                               encodePacket(makeClientPacket(req, 1))),
            "Send JoinRequest 2/3");
  }
  waitUntil([&]() { return clients[2].joined && clients[3].joined; }, 4, false,
            "Clients 2 & 3 join timed out");
  require(server.joinedPlayerCount() == 4u, "4 clients joined over loopback WebSocket");

  // 5th client connects and is rejected cleanly.
  require(clients[4].transport->connect("127.0.0.1", port, "/match", nowMs()),
          "Connect 5th client");
  waitUntil([&]() { return clients[4].connected; }, 5, false, "5th client handshake timed out");
  {
    JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
    require(clients[4].transport->sendToServer(PacketChannel::ReliableOrdered,
                                               encodePacket(makeClientPacket(req, 1))),
            "Send 5th JoinRequest");
  }
  waitUntil([&]() { return clients[4].rejected && clients[4].disconnected; }, 5, false,
            "5th client RoomFull rejection timed out");
  require(clients[4].rejectReason == JoinRejectReason::RoomFull,
          "5th loopback client must receive RoomFull");

  // Clean disconnect of client 3 frees its slot.
  clients[3].transport->disconnect(clients[3].transport->serverConnectionId(),
                                   DisconnectReason::ClientRequested, "bye");
  waitUntil([&]() { return server.joinedPlayerCount() == 3u; }, 5, false,
            "Client 3 clean disconnect not observed by server");

  // Graceful server shutdown disconnects remaining clients.
  server.shutdown(nowMs());
  waitUntil([&]() { return clients[0].disconnected && clients[1].disconnected; }, 4, false,
            "Server shutdown disconnect not observed by clients");
  serverTransport.close();
}

// --- 6. 2D Fixture Smoke Test ---

void test2DMatchServer() {
  const auto doc = MatchServer::loadDocumentFromFile(GAME_ARENA2D_FIXTURE);
  auto sim = std::make_unique<SessionMatchSimulation>(doc, 11);
  const std::string buildId = sim->buildIdentity();
  const std::string docDigest = sim->documentDigest();
  const std::string assetDigestVal = sim->assetManifestDigest();

  InMemoryNetworkHub hub;
  MatchServerConfig cfg;
  cfg.maxPlayers = 2;
  MatchServer server(cfg, std::move(sim), hub.server());

  auto c = hub.connectClient(100);
  JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
  require(c->sendToServer(PacketChannel::ReliableOrdered, encodePacket(makeClientPacket(req, 1))),
          "Send 2D join");
  server.pollNetwork(100);
  c->poll(100);
  bool got2DBaseline = false;
  for (const auto &ev : c->drainEvents()) {
    if (ev.kind == NetworkEventKind::PacketReceived) {
      const auto dec = decodePacket(ev.payload);
      if (dec.packet.has_value()) {
        if (const auto *snap = std::get_if<SnapshotBaselineMessage>(&dec.packet->payload)) {
          require(snap->dimension == 2u, "2D arena snapshot dimension must be 2");
          require(snap->sceneId == "arena", "2D arena sceneId");
          got2DBaseline = true;
        }
      }
    }
  }
  require(got2DBaseline, "2D match server must emit 2D baseline snapshot");
}

} // namespace

int main() {
  try {
    testProtocolByteFixturesAndRoundTrip();
    testProtocolNegativeValidation();
    testInMemoryMatchServerLifecycleAndIsolation();
    testImpairmentDeterminism();
    testLoopbackWebSocketMultiClient();
    test2DMatchServer();
    std::cout << "game-network-tests PASSED (6 suites)\n";
    return 0;
  } catch (const std::exception &ex) {
    std::cerr << "game-network-tests FAILED: " << ex.what() << '\n';
    return 1;
  }
}
