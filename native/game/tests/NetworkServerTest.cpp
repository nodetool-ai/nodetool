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
  std::uint32_t matchEpoch() const override { return inner_->matchEpoch(); }
  std::optional<std::uint16_t> fixedTickRate() const override { return inner_->fixedTickRate(); }
  std::optional<std::uint16_t> maxPlayersLimit() const override { return inner_->maxPlayersLimit(); }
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

// --- 7. Astra Area 1 Regression Tests (A1-F1, A1-F2, A1-F3, A1-F4, A1-F7, A1-F8, A1-F11) ---

void testAstraArea1ServerAndTransportRegressions() {
  // A1-F1: Same-scene reload must advance matchEpoch, reset handles, and emit SceneTransition + baseline.
  {
    auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
    for (auto &ent : d3.scenes[0].entities) {
      if (ent.id == "player_1") {
        schema::NativeGameBehavior sc;
        sc.id = "same_scene_reload";
        sc.scriptId = "scene_controller";
        sc.props["targetScene"] = schema::OpaqueJson{"\"playground\""};
        sc.omittedFields_.reset();
        ent.behaviors.push_back(std::move(sc));
        ent.omittedFields_.reset(schema::NativeGameEntity::kOmitted_behaviors);
        break;
      }
    }
    auto sim = std::make_unique<SessionMatchSimulation>(doc, 77);
    const std::string buildId = sim->buildIdentity();
    const std::string docDigest = sim->documentDigest();
    const std::string assetDigestVal = sim->assetManifestDigest();

    InMemoryNetworkHub hub;
    MatchServerConfig cfg;
    cfg.maxPlayers = 4;
    MatchServer server(cfg, std::move(sim), hub.server());

    std::uint64_t nowMs = 1000;
    auto c = hub.connectClient(nowMs);
    JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
    require(c->sendToServer(PacketChannel::ReliableOrdered, encodePacket(makeClientPacket(req, 1))),
            "A1-F1 join");
    server.pollNetwork(nowMs);
    c->poll(nowMs);
    (void)c->drainEvents();

    InputFrameMessage reloadIn;
    reloadIn.playerId = 1;
    reloadIn.inputSeq = 1;
    reloadIn.actions = {{"switch_scene", true}};
    require(c->sendToServer(PacketChannel::ReliableOrdered,
                            encodePacket(makeClientPacket(reloadIn, 2, 1, 0))),
            "A1-F1 send switch_scene");

    nowMs += 16;
    const auto st = server.stepOnce(nowMs);
    require(st.succeeded && st.sceneTransitioned && st.matchEpoch == 2u,
            "A1-F1 same-scene reload must set sceneTransitioned and bump matchEpoch to 2");
    require(server.matchEpoch() == 2u, "A1-F1 MatchServer matchEpoch == 2");

    c->poll(nowMs);
    bool gotTransition = false;
    bool gotBaselineEpoch2 = false;
    for (const auto &ev : c->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        require(dec.packet.has_value(), "A1-F1 decode packet");
        if (const auto *tr = std::get_if<SceneTransitionMessage>(&dec.packet->payload)) {
          require(tr->newEpoch == 2u && tr->sceneId == "playground",
                  "A1-F1 SceneTransition carries newEpoch=2 and same sceneId");
          gotTransition = true;
        } else if (const auto *bl = std::get_if<SnapshotBaselineMessage>(&dec.packet->payload)) {
          require(dec.packet->header.matchEpoch == 2u && bl->sceneId == "playground",
                  "A1-F1 forced baseline carries epoch=2");
          gotBaselineEpoch2 = true;
        }
      }
    }
    require(gotTransition && gotBaselineEpoch2,
            "A1-F1 client must receive SceneTransition + forced baseline on same-scene reload");
  }

  // A1-F2: Queued pre-transition inputs are cleared on transition and stale-epoch inputs discarded.
  {
    const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    auto baseSim = std::make_unique<SessionMatchSimulation>(doc, 78);
    const std::string buildId = baseSim->buildIdentity();
    const std::string docDigest = baseSim->documentDigest();
    const std::string assetDigestVal = baseSim->assetManifestDigest();
    auto ctrl = std::make_unique<ControlledSimulation>(std::move(baseSim));
    auto *ctrlPtr = ctrl.get();

    InMemoryNetworkHub hub;
    MatchServerConfig cfg;
    cfg.maxPlayers = 4;
    MatchServer server(cfg, std::move(ctrl), hub.server());

    std::uint64_t nowMs = 2000;
    auto c = hub.connectClient(nowMs);
    JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
    require(c->sendToServer(PacketChannel::ReliableOrdered, encodePacket(makeClientPacket(req, 1))),
            "A1-F2 join");
    server.pollNetwork(nowMs);
    c->poll(nowMs);
    (void)c->drainEvents();

    // Queue 3 epoch-1 inputs before a tick that triggers a scene transition.
    for (std::uint32_t seq = 1; seq <= 3; ++seq) {
      InputFrameMessage in;
      in.playerId = 1;
      in.inputSeq = seq;
      in.move = {1.0f, 0.0f, 0.0f};
      in.inputFlags = kInputFlagJump;
      require(c->sendToServer(PacketChannel::ReliableOrdered,
                              encodePacket(makeClientPacket(in, seq + 1u, 1u, 0u))),
              "A1-F2 queue epoch-1 input");
    }

    ctrlPtr->triggerSceneChangeNextTick = true;
    nowMs += 16;
    const auto st1 = server.stepOnce(nowMs);
    require(st1.succeeded && st1.sceneTransitioned && st1.matchEpoch == 2u,
            "A1-F2 transition tick succeeds");
    require(ctrlPtr->lastReceivedInputs.size() == 1u &&
                ctrlPtr->lastReceivedInputs[0].inputSeq == 1u,
            "A1-F2 tick 1 consumes only seq 1");

    // Next tick must NOT consume stale queued seq 2 or seq 3!
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "A1-F2 post-transition tick");
    require(ctrlPtr->lastReceivedInputs.empty(),
            "A1-F2 queued pre-transition inputs must be cleared on scene transition");

    // Delayed in-flight input tagged with stale epoch 1 must be discarded cleanly.
    InputFrameMessage staleIn;
    staleIn.playerId = 1;
    staleIn.inputSeq = 4;
    staleIn.move = {-1.0f, 0.0f, 0.0f};
    require(c->sendToServer(PacketChannel::ReliableOrdered,
                            encodePacket(makeClientPacket(staleIn, 5u, 1u, 0u))),
            "A1-F2 send stale epoch-1 input");
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "A1-F2 tick after stale epoch-1 input");
    require(ctrlPtr->lastReceivedInputs.empty(),
            "A1-F2 delayed stale-epoch input must be discarded");
    require(c->isConnected(c->connectionId()),
            "A1-F2 discarding stale-epoch input must not disconnect peer");

    // Fresh epoch-2 input must be accepted normally.
    InputFrameMessage freshIn;
    freshIn.playerId = 1;
    freshIn.inputSeq = 5;
    freshIn.move = {0.0f, 0.0f, 1.0f};
    require(c->sendToServer(PacketChannel::ReliableOrdered,
                            encodePacket(makeClientPacket(freshIn, 6u, 2u, 0u))),
            "A1-F2 send fresh epoch-2 input");
    nowMs += 16;
    require(server.stepOnce(nowMs).succeeded, "A1-F2 tick with epoch-2 input");
    require(ctrlPtr->lastReceivedInputs.size() == 1u &&
                ctrlPtr->lastReceivedInputs[0].inputSeq == 5u,
            "A1-F2 fresh epoch-2 input must be applied");
  }

  // A1-F3: Non-60 Hz tickRate must be rejected explicitly for SessionMatchSimulation.
  {
    const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    InMemoryNetworkHub hub;
    bool rejected120 = false;
    try {
      auto sim = std::make_unique<SessionMatchSimulation>(doc, 1);
      MatchServerConfig badCfg;
      badCfg.tickRate = 120;
      badCfg.snapshotRate = 20;
      MatchServer server(badCfg, std::move(sim), hub.server());
    } catch (const Error &err) {
      rejected120 = (err.code == "validation_error");
    }
    require(rejected120, "A1-F3 MatchServer must reject tickRate=120 for SessionMatchSimulation");

    bool rejected30 = false;
    try {
      auto sim = std::make_unique<SessionMatchSimulation>(doc, 1);
      MatchServerConfig badCfg;
      badCfg.tickRate = 30;
      badCfg.snapshotRate = 20;
      MatchServer server(badCfg, std::move(sim), hub.server());
    } catch (const Error &err) {
      rejected30 = (err.code == "validation_error");
    }
    require(rejected30, "A1-F3 MatchServer must reject tickRate=30 for SessionMatchSimulation");
  }

  // A1-F4: Capacity override > Session capacity rejected at startup, and runtime room_full rejects
  // cleanly without leaking roster entries.
  {
    auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
    schema::NativeGameMultiplayerConfig mp;
    mp.enabled = true;
    mp.maxPlayers = 2;
    mp.tickRate = 60;
    mp.snapshotRate = 20;
    mp.omittedFields_.reset();
    d3.multiplayer = mp;

    InMemoryNetworkHub hub;
    bool rejectedCapOverride = false;
    try {
      auto sim = std::make_unique<SessionMatchSimulation>(doc, 1);
      MatchServerConfig badCfg;
      badCfg.maxPlayers = 4; // Exceeds document capacity of 2!
      MatchServer server(badCfg, std::move(sim), hub.server());
    } catch (const Error &err) {
      rejectedCapOverride = (err.code == "validation_error");
    }
    require(rejectedCapOverride,
            "A1-F4 MatchServer must reject maxPlayers exceeding Session capacity");

    // Also test runtime room_full thrown by a custom simulation: must convert to JoinReject(RoomFull)
    // and never mutate MatchServer roster before admission succeeds.
    class RejectSecondJoinSim final : public IServerMatchSimulation {
    public:
      explicit RejectSecondJoinSim(std::unique_ptr<SessionMatchSimulation> inner)
          : inner_(std::move(inner)) {}
      std::string buildIdentity() const override { return inner_->buildIdentity(); }
      std::string documentDigest() const override { return inner_->documentDigest(); }
      std::string assetManifestDigest() const override { return inner_->assetManifestDigest(); }
      std::string currentSceneId() const override { return inner_->currentSceneId(); }
      std::uint32_t currentTick() const override { return inner_->currentTick(); }
      std::uint8_t dimension() const override { return inner_->dimension(); }
      void onPlayerJoin(std::uint32_t playerId, std::uint16_t spawnSlot) override {
        if (admitted_ >= 1u) {
          throw Error("room_full", "Dynamic simulation capacity reached");
        }
        inner_->onPlayerJoin(playerId, spawnSlot);
        admitted_ += 1;
      }
      void onPlayerLeave(std::uint32_t playerId) override { inner_->onPlayerLeave(playerId); }
      std::string controlledEntityForPlayer(std::uint32_t playerId) const override {
        return inner_->controlledEntityForPlayer(playerId);
      }
      ServerTickOutput step(std::span<const ServerPlayerInput> inputs) override {
        return inner_->step(inputs);
      }
      ServerTickOutput captureBaseline() const override { return inner_->captureBaseline(); }

    private:
      std::unique_ptr<SessionMatchSimulation> inner_;
      std::uint32_t admitted_ = 0;
    };

    auto baseSim = std::make_unique<SessionMatchSimulation>(doc, 2);
    const std::string buildId = baseSim->buildIdentity();
    const std::string docDigest = baseSim->documentDigest();
    const std::string assetDigestVal = baseSim->assetManifestDigest();
    auto rejectingSim = std::make_unique<RejectSecondJoinSim>(std::move(baseSim));

    InMemoryNetworkHub dynHub;
    MatchServerConfig dynCfg;
    dynCfg.maxPlayers = 4;
    MatchServer dynServer(dynCfg, std::move(rejectingSim), dynHub.server());

    auto c1 = dynHub.connectClient(100);
    auto c2 = dynHub.connectClient(100);
    JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
    require(c1->sendToServer(PacketChannel::ReliableOrdered, encodePacket(makeClientPacket(req, 1))),
            "A1-F4 c1 join");
    dynServer.pollNetwork(100);
    require(dynServer.joinedPlayerCount() == 1u, "A1-F4 c1 admitted");

    require(c2->sendToServer(PacketChannel::ReliableOrdered, encodePacket(makeClientPacket(req, 1))),
            "A1-F4 c2 join");
    dynServer.pollNetwork(100);
    c2->poll(100);
    bool gotRoomFull = false;
    for (const auto &ev : c2->drainEvents()) {
      if (ev.kind == NetworkEventKind::PacketReceived) {
        const auto dec = decodePacket(ev.payload);
        if (dec.packet.has_value()) {
          if (const auto *rej = std::get_if<JoinRejectMessage>(&dec.packet->payload)) {
            gotRoomFull = (rej->reason == JoinRejectReason::RoomFull);
          }
        }
      }
    }
    require(gotRoomFull, "A1-F4 rejected simulation join must send JoinReject(RoomFull)");
    require(dynServer.joinedPlayerCount() == 1u,
            "A1-F4 failed simulation join must not leak a roster entry");
  }

  // A1-F7: WebSocket snapshot coalescing must append replacement at tail so a new-scene baseline
  // never overtakes an already-queued reliable SceneTransition message.
  {
    TransportLimits limits;
    limits.maxPeerSendQueueBytes = std::size_t{4} * 1024 * 1024;
    limits.maxPeerRecvQueueBytes = std::size_t{4} * 1024 * 1024;
    WebSocketServerTransport srv(limits);
    require(srv.listen("127.0.0.1", 0), "A1-F7 bind server");
    WebSocketClientTransport cli(limits);
    require(cli.connect("127.0.0.1", srv.boundPort(), "/match", 1000), "A1-F7 client connect");

    ConnectionId srvPeerId = kInvalidConnectionId;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (srvPeerId == kInvalidConnectionId || !cli.isConnected(cli.serverConnectionId())) {
      require(std::chrono::steady_clock::now() < deadline, "A1-F7 handshake timeout");
      srv.poll(1000);
      for (const auto &ev : srv.drainEvents()) {
        if (ev.kind == NetworkEventKind::Connected) {
          srvPeerId = ev.connectionId;
        }
      }
      cli.poll(1000);
      (void)cli.drainEvents();
      (void)srv.waitForActivity(5);
    }

    // Saturate the loopback TCP send buffer without polling the client so frames remain queued
    // inside WebSocketServerTransport::Peer::outbound.
    std::uint32_t seq = 1;
    std::vector<std::uint8_t> fillerPayload;
    {
      SnapshotBaselineMessage filler;
      filler.snapshotId = 1;
      filler.serverTick = 1;
      filler.dimension = 3;
      filler.sceneId = "filler";
      for (std::uint32_t i = 0; i < 400; ++i) {
        ReplicatedEntity e;
        e.handle = i + 1u;
        e.generation = 1u;
        e.entityId = "filler_entity_" + std::to_string(i);
        filler.entities.push_back(std::move(e));
      }
      fillerPayload = encodePacket(makeClientPacket(filler, seq, 1u, 1u, kPacketFlagReplaceable));
    }

    // Pump reliable filler frames until TCP write blocks (maxQueueBytes > 0 and outbound non-empty).
    bool backpressured = false;
    for (int i = 0; i < 80; ++i) {
      SnapshotBaselineMessage fillMsg;
      fillMsg.snapshotId = static_cast<std::uint32_t>(i + 1);
      fillMsg.serverTick = static_cast<std::uint32_t>(i + 1);
      fillMsg.dimension = 3;
      fillMsg.sceneId = "filler";
      for (std::uint32_t eIdx = 0; eIdx < 400; ++eIdx) {
        ReplicatedEntity e;
        e.handle = eIdx + 1u;
        e.generation = 1u;
        e.entityId = "filler_entity_" + std::to_string(eIdx);
        fillMsg.entities.push_back(std::move(e));
      }
      const auto bytes = encodePacket(makeClientPacket(fillMsg, seq++, 1u, 1u, kPacketFlagReliable));
      require(srv.send(srvPeerId, PacketChannel::ReliableOrdered, bytes), "A1-F7 fill TCP buffer");
      if (srv.stats().maxPeerQueueBytes > bytes.size() * 2u) {
        backpressured = true;
        break;
      }
    }
    require(backpressured, "A1-F7 must queue outbound frames in WebSocketServerTransport");

    // Enqueue: (1) old-scene ReplaceableState snapshot, (2) ReliableOrdered SceneTransition,
    // (3) new-scene ReplaceableState baseline. Coalescing must drop (1) and place (3) AFTER (2).
    const std::uint64_t coalescedBefore = srv.stats().coalescedSnapshots;
    SnapshotBaselineMessage oldSnap;
    oldSnap.snapshotId = 500;
    oldSnap.serverTick = 50;
    oldSnap.dimension = 3;
    oldSnap.sceneId = "old_scene";
    const std::uint32_t oldSnapSeq = seq++;
    require(srv.send(srvPeerId, PacketChannel::ReplaceableState,
                     encodePacket(makeClientPacket(oldSnap, oldSnapSeq, 1u, 50u,
                                                   kPacketFlagReplaceable))),
            "A1-F7 enqueue old snapshot");

    SceneTransitionMessage trMsg{2u, 51u, "new_scene"};
    const std::uint32_t transitionSeq = seq++;
    require(srv.send(srvPeerId, PacketChannel::ReliableOrdered,
                     encodePacket(makeClientPacket(trMsg, transitionSeq, 2u, 51u,
                                                   kPacketFlagReliable))),
            "A1-F7 enqueue SceneTransition");

    SnapshotBaselineMessage newSnap;
    newSnap.snapshotId = 501;
    newSnap.serverTick = 51;
    newSnap.dimension = 3;
    newSnap.sceneId = "new_scene";
    const std::uint32_t newSnapSeq = seq++;
    require(srv.send(srvPeerId, PacketChannel::ReplaceableState,
                     encodePacket(makeClientPacket(newSnap, newSnapSeq, 2u, 51u,
                                                   kPacketFlagReplaceable))),
            "A1-F7 enqueue new-scene baseline");
    require(srv.stats().coalescedSnapshots > coalescedBefore,
            "A1-F7 new-scene baseline must coalesce superseded unsent old snapshot");

    // Now drain all queued packets on the client and verify strict monotonic sequence order and
    // that SceneTransition arrives strictly BEFORE new-scene baseline!
    std::uint32_t lastSeqSeen = 0;
    bool sawTransition = false;
    bool sawNewBaseline = false;
    bool baselineBeforeTransition = false;
    const auto drainDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!sawNewBaseline) {
      require(std::chrono::steady_clock::now() < drainDeadline, "A1-F7 drain timeout");
      srv.poll(1010);
      cli.poll(1010);
      for (const auto &ev : cli.drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          require(dec.packet.has_value(), "A1-F7 decode drained packet");
          const Packet &dp = *dec.packet;
          require(dp.header.sequence > lastSeqSeen,
                  "A1-F7 packet sequence numbers must remain strictly monotonic after coalescing");
          lastSeqSeen = dp.header.sequence;
          if (std::holds_alternative<SceneTransitionMessage>(dp.payload)) {
            sawTransition = true;
          } else if (const auto *bl = std::get_if<SnapshotBaselineMessage>(&dp.payload);
                     bl != nullptr && bl->sceneId == "new_scene") {
            if (!sawTransition) {
              baselineBeforeTransition = true;
            }
            sawNewBaseline = true;
          }
        }
      }
      if (!sawNewBaseline) {
        (void)cli.waitForActivity(5);
      }
    }
    require(sawTransition && sawNewBaseline && !baselineBeforeTransition,
            "A1-F7 SceneTransition must arrive strictly before coalesced new-scene baseline");
    srv.close();
  }

  // A1-F8: Unexpected TCP EOF without WebSocket close frame maps to TransportError and preserves
  // reconnect grace period on MatchServer.
  {
    const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    auto sim = std::make_unique<SessionMatchSimulation>(doc, 88);
    auto *simPtr = sim.get();
    const std::string buildId = sim->buildIdentity();
    const std::string docDigest = sim->documentDigest();
    const std::string assetDigestVal = sim->assetManifestDigest();

    WebSocketServerTransport srvTransport;
    require(srvTransport.listen("127.0.0.1", 0), "A1-F8 listen");
    const std::uint16_t port = srvTransport.boundPort();

    MatchServerConfig cfg;
    cfg.maxPlayers = 4;
    cfg.reconnectGraceMs = 5000;
    MatchServer server(cfg, std::move(sim), srvTransport);

    auto nowMs = []() -> std::uint64_t {
      return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                            std::chrono::steady_clock::now().time_since_epoch())
                                            .count());
    };

    WebSocketClientTransport cli1;
    require(cli1.connect("127.0.0.1", port, "/match", nowMs()), "A1-F8 connect cli1");
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!cli1.isConnected(cli1.serverConnectionId())) {
      require(std::chrono::steady_clock::now() < deadline, "A1-F8 handshake timeout");
      server.pollNetwork(nowMs());
      cli1.poll(nowMs());
      (void)srvTransport.waitForActivity(5);
    }
    JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
    require(cli1.sendToServer(PacketChannel::ReliableOrdered,
                              encodePacket(makeClientPacket(req, 1))),
            "A1-F8 send join");
    JoinAcceptMessage accept;
    bool gotAccept = false;
    while (!gotAccept) {
      require(std::chrono::steady_clock::now() < deadline, "A1-F8 join timeout");
      server.pollNetwork(nowMs());
      cli1.poll(nowMs());
      for (const auto &ev : cli1.drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          if (dec.packet.has_value()) {
            if (const auto *acc = std::get_if<JoinAcceptMessage>(&dec.packet->payload)) {
              accept = *acc;
              gotAccept = true;
            }
          }
        }
      }
      if (!gotAccept) {
        (void)srvTransport.waitForActivity(5);
      }
    }

    // Abruptly close TCP without sending a WebSocket close frame (simulating network drop/crash).
    cli1.disconnect(cli1.serverConnectionId(), DisconnectReason::TransportError, "abrupt tcp eof");
    while (server.telemetry().activePeers > 0u) {
      require(std::chrono::steady_clock::now() < deadline, "A1-F8 EOF detection timeout");
      server.pollNetwork(nowMs());
      (void)srvTransport.waitForActivity(5);
    }

    const auto telem = server.telemetry();
    require(telem.disconnectReasons.contains(DisconnectReason::TransportError) &&
                telem.disconnectReasons.at(DisconnectReason::TransportError) == 1u,
            "A1-F8 unexpected TCP EOF without close frame must classify as TransportError");
    require(server.joinedPlayerCount() == 1u,
            "A1-F8 player slot must remain reserved in reconnect grace after unexpected TCP EOF");
    require(simPtr->leaveCallbackCount() == 0u,
            "A1-F8 unexpected TCP EOF must not invoke leave callback during grace period");

    // Reconnect using saved token over a new WebSocket connection.
    WebSocketClientTransport cli2;
    require(cli2.connect("127.0.0.1", port, "/match", nowMs()), "A1-F8 reconnect cli2");
    while (!cli2.isConnected(cli2.serverConnectionId())) {
      require(std::chrono::steady_clock::now() < deadline, "A1-F8 reconnect handshake timeout");
      server.pollNetwork(nowMs());
      cli2.poll(nowMs());
      (void)srvTransport.waitForActivity(5);
    }
    JoinRequestMessage resumeReq{kProtocolVersion, buildId, docDigest, assetDigestVal,
                                 accept.playerId, accept.reconnectToken};
    require(cli2.sendToServer(PacketChannel::ReliableOrdered,
                              encodePacket(makeClientPacket(resumeReq, 1))),
            "A1-F8 send resume JoinRequest");
    bool resumed = false;
    while (!resumed) {
      require(std::chrono::steady_clock::now() < deadline, "A1-F8 resume timeout");
      server.pollNetwork(nowMs());
      cli2.poll(nowMs());
      for (const auto &ev : cli2.drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived) {
          const auto dec = decodePacket(ev.payload);
          if (dec.packet.has_value()) {
            if (const auto *acc = std::get_if<JoinAcceptMessage>(&dec.packet->payload)) {
              require(acc->playerId == accept.playerId, "A1-F8 resumed same playerId");
              resumed = true;
            }
          }
        }
      }
      if (!resumed) {
        (void)srvTransport.waitForActivity(5);
      }
    }
    require(server.joinedPlayerCount() == 1u && simPtr->leaveCallbackCount() == 0u,
            "A1-F8 player resumed cleanly with zero leave callbacks");
    srvTransport.close();
  }

  // A1-F11: Fractional snapshot cadence accumulator publishes exact advertised rate over 60 ticks.
  {
    const auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    const std::array<std::uint16_t, 6> rates{20, 24, 30, 31, 40, 60};
    for (std::uint16_t rate : rates) {
      auto sim = std::make_unique<SessionMatchSimulation>(doc, 91);
      const std::string buildId = sim->buildIdentity();
      const std::string docDigest = sim->documentDigest();
      const std::string assetDigestVal = sim->assetManifestDigest();

      InMemoryNetworkHub hub;
      MatchServerConfig cfg;
      cfg.maxPlayers = 2;
      cfg.tickRate = 60;
      cfg.snapshotRate = rate;
      MatchServer server(cfg, std::move(sim), hub.server());

      std::uint64_t nowMs = 1000;
      auto c = hub.connectClient(nowMs);
      JoinRequestMessage req{kProtocolVersion, buildId, docDigest, assetDigestVal, 0, ""};
      require(c->sendToServer(PacketChannel::ReliableOrdered, encodePacket(makeClientPacket(req, 1))),
              "A1-F11 join");
      server.pollNetwork(nowMs);
      c->poll(nowMs);
      (void)c->drainEvents(); // Ignore initial join baseline.

      std::uint32_t published = 0;
      for (int tick = 0; tick < 60; ++tick) {
        nowMs += 16;
        const auto st = server.stepOnce(nowMs);
        require(st.succeeded, "A1-F11 tick succeeded");
        if (st.snapshotPublished) {
          published += 1;
        }
      }
      if (published != rate) {
        throw std::runtime_error("A1-F11 snapshot cadence mismatch for snapshotRate=" +
                                 std::to_string(rate) + ": published=" +
                                 std::to_string(published));
      }
    }
  }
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
    testAstraArea1ServerAndTransportRegressions();
    std::cout << "game-network-tests PASSED (7 suites)\n";
    return 0;
  } catch (const std::exception &ex) {
    std::cerr << "game-network-tests FAILED: " << ex.what() << '\n';
    return 1;
  }
}
