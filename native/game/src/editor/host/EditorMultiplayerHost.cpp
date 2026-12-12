#include "editor/host/EditorMultiplayerHost.h"
#include "multiplayer/MultiplayerClient.h"
#include "network/Protocol.h"
#include "network/WebSocketTransport.h"
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QPointer>
#include <QProcess>
#include <QUuid>
#include <QVariantMap>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <deque>
#include <limits>
#include <string>
#include <utility>

namespace nodetool::game {
namespace {

constexpr std::size_t kMaxDelayedQueueBytes = 4u * 1024u * 1024u;
constexpr int kServerStartupTimeoutMs = 5000;
constexpr int kProcessGracefulWaitMs = 600;
constexpr int kProcessKillWaitMs = 1500;
constexpr int kPollIntervalMs = 16;

// Deterministic latency, jitter, and replaceable-packet loss shim around WebSocketClientTransport.
// Ownership: owns underlying WebSocketClientTransport uniquely via std::unique_ptr.
// Thread affinity: Qt GUI thread only.
class ImpairedWebSocketTransport final : public net::INetworkTransport {
public:
  explicit ImpairedWebSocketTransport(std::uint64_t seed)
      : inner_(std::make_unique<net::WebSocketClientTransport>()),
        prngState_(seed == 0 ? 0x9E3779B97F4A7C15ULL : seed) {}

  ~ImpairedWebSocketTransport() override {
    if (inner_ && inner_->isConnected(inner_->serverConnectionId())) {
      inner_->disconnect(inner_->serverConnectionId(), net::DisconnectReason::ClientRequested,
                         "editor multiplayer stop");
    }
  }

  ImpairedWebSocketTransport(const ImpairedWebSocketTransport &) = delete;
  ImpairedWebSocketTransport &operator=(const ImpairedWebSocketTransport &) = delete;

  bool connect(std::string_view host, std::uint16_t port, std::uint64_t nowMs) {
    lastNowMs_ = nowMs;
    return inner_->connect(host, port, "/", nowMs);
  }

  net::ConnectionId serverConnectionId() const noexcept { return inner_->serverConnectionId(); }
  const std::string &lastError() const noexcept { return inner_->lastError(); }

  void setProfile(ImpairmentProfile profile) noexcept {
    profile_ = profile;
    spec_ = EditorMultiplayerHost::profileSpec(profile);
  }

  void poll(std::uint64_t nowMs) override {
    lastNowMs_ = nowMs;

    // Flush delayed outbound packets in FIFO order per channel.
    while (!outboundQueue_.empty() && outboundQueue_.front().releaseAtMs <= nowMs) {
      auto item = std::move(outboundQueue_.front());
      outboundQueue_.pop_front();
      outboundQueuedBytes_ -= item.bytes.size();
      if (inner_->isConnected(item.connectionId)) {
        (void)inner_->send(item.connectionId, item.channel, item.bytes);
      }
    }

    inner_->poll(nowMs);
    auto rawEvents = inner_->drainEvents();
    for (auto &ev : rawEvents) {
      if (ev.kind != net::NetworkEventKind::PacketReceived) {
        readyEvents_.push_back(std::move(ev));
        continue;
      }

      if (shouldDropInboundPacket(ev.payload)) {
        continue;
      }

      const std::uint32_t delayMs = sampleOneWayDelayMs();
      if (delayMs == 0) {
        readyEvents_.push_back(std::move(ev));
      } else if (inboundQueuedBytes_ + ev.payload.size() <= kMaxDelayedQueueBytes) {
        std::uint64_t releaseAt = nowMs + delayMs;
        if (!inboundQueue_.empty() && releaseAt < inboundQueue_.back().releaseAtMs) {
          releaseAt = inboundQueue_.back().releaseAtMs;
        }
        inboundQueuedBytes_ += ev.payload.size();
        inboundQueue_.push_back(DelayedEvent{releaseAt, std::move(ev)});
      }
    }

    while (!inboundQueue_.empty() && inboundQueue_.front().releaseAtMs <= nowMs) {
      auto item = std::move(inboundQueue_.front());
      inboundQueue_.pop_front();
      inboundQueuedBytes_ -= item.event.payload.size();
      readyEvents_.push_back(std::move(item.event));
    }
  }

  std::vector<net::NetworkEvent> drainEvents() override {
    std::vector<net::NetworkEvent> out;
    out.swap(readyEvents_);
    return out;
  }

  bool send(net::ConnectionId connectionId, net::PacketChannel channel,
            std::span<const std::uint8_t> bytes) override {
    if (!inner_->isConnected(connectionId)) {
      return false;
    }
    const std::uint32_t delayMs = sampleOneWayDelayMs();
    if (delayMs == 0 && outboundQueue_.empty()) {
      return inner_->send(connectionId, channel, bytes);
    }
    if (outboundQueuedBytes_ + bytes.size() > kMaxDelayedQueueBytes) {
      return false;
    }
    std::uint64_t releaseAt = lastNowMs_ + delayMs;
    if (!outboundQueue_.empty() && releaseAt < outboundQueue_.back().releaseAtMs) {
      releaseAt = outboundQueue_.back().releaseAtMs;
    }
    outboundQueuedBytes_ += bytes.size();
    outboundQueue_.push_back(DelayedOutbound{
        connectionId, channel, releaseAt, std::vector<std::uint8_t>(bytes.begin(), bytes.end())});
    return true;
  }

  void disconnect(net::ConnectionId connectionId, net::DisconnectReason reason,
                  std::string_view detail = {}) override {
    outboundQueue_.clear();
    outboundQueuedBytes_ = 0;
    inboundQueue_.clear();
    inboundQueuedBytes_ = 0;
    readyEvents_.clear();
    inner_->disconnect(connectionId, reason, detail);
  }

  bool isConnected(net::ConnectionId connectionId) const override {
    return inner_->isConnected(connectionId);
  }

  net::TransportStats stats() const override { return inner_->stats(); }

private:
  struct DelayedOutbound {
    net::ConnectionId connectionId = net::kInvalidConnectionId;
    net::PacketChannel channel = net::PacketChannel::ReliableOrdered;
    std::uint64_t releaseAtMs = 0;
    std::vector<std::uint8_t> bytes;
  };

  struct DelayedEvent {
    std::uint64_t releaseAtMs = 0;
    net::NetworkEvent event;
  };

  std::uint64_t nextRand() noexcept {
    std::uint64_t x = prngState_;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    prngState_ = x;
    return x * 2685821657736338717ULL;
  }

  double nextUnitDouble() noexcept {
    return static_cast<double>(nextRand() >> 11) * (1.0 / 9007199254740992.0);
  }

  std::uint32_t sampleOneWayDelayMs() noexcept {
    const std::uint32_t halfRtt = spec_.targetRttMs / 2u;
    const std::uint32_t halfJitter = spec_.jitterMs / 2u;
    if (halfRtt == 0 && halfJitter == 0) {
      return 0;
    }
    if (halfJitter == 0) {
      return halfRtt;
    }
    const double u = nextUnitDouble() * 2.0 - 1.0;
    const double sampled = static_cast<double>(halfRtt) + u * static_cast<double>(halfJitter);
    return static_cast<std::uint32_t>(std::max(0.0, std::round(sampled)));
  }

  bool shouldDropInboundPacket(const std::vector<std::uint8_t> &bytes) noexcept {
    if (spec_.packetLossPercent <= 0.0 || bytes.size() < net::kHeaderBytes) {
      return false;
    }
    // Only drop replaceable snapshot deltas so control handshakes & pings stay reliable.
    const auto msgType =
        static_cast<std::uint16_t>(bytes[6]) | (static_cast<std::uint16_t>(bytes[7]) << 8);
    if (msgType != static_cast<std::uint16_t>(net::MessageType::SnapshotDelta)) {
      return false;
    }
    return nextUnitDouble() < (spec_.packetLossPercent / 100.0);
  }

  std::unique_ptr<net::WebSocketClientTransport> inner_;
  ImpairmentProfile profile_ = ImpairmentProfile::None;
  ImpairmentProfileSpec spec_ = EditorMultiplayerHost::profileSpec(ImpairmentProfile::None);
  std::uint64_t prngState_ = 1;
  std::uint64_t lastNowMs_ = 0;
  std::deque<DelayedOutbound> outboundQueue_;
  std::size_t outboundQueuedBytes_ = 0;
  std::deque<DelayedEvent> inboundQueue_;
  std::size_t inboundQueuedBytes_ = 0;
  std::vector<net::NetworkEvent> readyEvents_;
};

QString extractKeyValue(const QString &line, const QString &key) {
  const QString prefix = key + QLatin1Char('=');
  const QStringList tokens = line.split(QLatin1Char(' '), Qt::SkipEmptyParts);
  for (const QString &token : tokens) {
    if (token.startsWith(prefix)) {
      return token.mid(prefix.size());
    }
  }
  return {};
}

} // namespace

struct EditorMultiplayerHost::PlayerSlot {
  int slotIndex = 0;
  std::unique_ptr<ImpairedWebSocketTransport> transport;
  std::unique_ptr<multiplayer::MultiplayerClient> client;
  std::unique_ptr<QProcess> childProcess;
  std::uint64_t prevBytesReceived = 0;
  std::uint64_t prevBandwidthSampleMs = 0;
  double downstreamKibPerSec = 0.0;
};

EditorMultiplayerHost::EditorMultiplayerHost(QObject *parent) : QObject(parent) {
  pollTimer_.setTimerType(Qt::PreciseTimer);
  pollTimer_.setInterval(kPollIntervalMs);
  connect(&pollTimer_, &QTimer::timeout, this, &EditorMultiplayerHost::pollTick);
}

EditorMultiplayerHost::~EditorMultiplayerHost() { stop(); }

ImpairmentProfileSpec EditorMultiplayerHost::profileSpec(ImpairmentProfile profile) noexcept {
  switch (profile) {
  case ImpairmentProfile::None:
    return {ImpairmentProfile::None, "none", "None (0 ms / 0%)", 0, 0, 0.0};
  case ImpairmentProfile::Lan:
    return {ImpairmentProfile::Lan, "lan", "LAN (4 ms / 2 ms / 0%)", 4, 2, 0.0};
  case ImpairmentProfile::Mobile4G:
    return {ImpairmentProfile::Mobile4G, "mobile4g", "Mobile 4G (100 ms / 20 ms / 2%)", 100, 20,
            2.0};
  case ImpairmentProfile::Poor:
    return {ImpairmentProfile::Poor, "poor", "Poor (200 ms / 5%)", 200, 0, 5.0};
  }
  return {ImpairmentProfile::None, "none", "None (0 ms / 0%)", 0, 0, 0.0};
}

ImpairmentProfile EditorMultiplayerHost::parseProfileName(const QString &name) noexcept {
  const QString lower = name.trimmed().toLower();
  if (lower == QLatin1String("lan")) {
    return ImpairmentProfile::Lan;
  }
  if (lower == QLatin1String("mobile4g") || lower == QLatin1String("mobile_4g") ||
      lower == QLatin1String("4g")) {
    return ImpairmentProfile::Mobile4G;
  }
  if (lower == QLatin1String("poor")) {
    return ImpairmentProfile::Poor;
  }
  return ImpairmentProfile::None;
}

QStringList EditorMultiplayerHost::availableProfileNames() {
  return {QStringLiteral("none"), QStringLiteral("lan"), QStringLiteral("mobile4g"),
          QStringLiteral("poor")};
}

QString EditorMultiplayerHost::resolveServerExecutable(const QString &appDir) {
  const QString envOverride = qEnvironmentVariable("NODETOOL_NATIVE_GAME_SERVER").trimmed();
  if (!envOverride.isEmpty()) {
    const QFileInfo envInfo(envOverride);
    if (envInfo.isFile() && envInfo.isExecutable()) {
      return envInfo.absoluteFilePath();
    }
  }
  if (appDir.isEmpty()) {
    return {};
  }
  const QDir base(appDir);
  QStringList candidates;
#ifdef Q_OS_WIN
  candidates << base.filePath(QStringLiteral("game-server.exe"))
             << base.filePath(QStringLiteral("game-server"));
#elif defined(Q_OS_MACOS)
  candidates << base.filePath(QStringLiteral("game-server"))
             << base.filePath(QStringLiteral("../../../game-server"));
#else
  candidates << base.filePath(QStringLiteral("game-server"));
#endif
  for (const QString &candidate : candidates) {
    const QFileInfo info(candidate);
    if (info.isFile() && info.isExecutable()) {
      return info.absoluteFilePath();
    }
  }
  return {};
}

QString EditorMultiplayerHost::impairmentProfileName() const {
  return QString::fromLatin1(profileSpec(impairment_).id);
}

void EditorMultiplayerHost::setImpairmentProfile(ImpairmentProfile profile) {
  if (impairment_ == profile) {
    return;
  }
  impairment_ = profile;
  for (auto &slot : players_) {
    if (slot && slot->transport) {
      slot->transport->setProfile(profile);
    }
  }
  cachedDiagnostics_.impairment = impairment_;
  emit impairmentProfileChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::setImpairmentProfileName(const QString &name) {
  setImpairmentProfile(parseProfileName(name));
}

bool EditorMultiplayerHost::parseReadyLine(const QString &line, ServerReadyInfo &out) {
  if (!line.contains(QStringLiteral("game-server ready"))) {
    return false;
  }
  const QString portStr = extractKeyValue(line, QStringLiteral("port"));
  bool portOk = false;
  const uint parsedPort = portStr.toUInt(&portOk);
  if (!portOk || parsedPort == 0 || parsedPort > 65535u) {
    return false;
  }
  out.port = static_cast<std::uint16_t>(parsedPort);
  out.buildIdentity = extractKeyValue(line, QStringLiteral("build")).toStdString();
  out.documentDigest = extractKeyValue(line, QStringLiteral("documentDigest")).toStdString();
  out.assetManifestDigest =
      extractKeyValue(line, QStringLiteral("assetManifestDigest")).toStdString();
  return !out.buildIdentity.empty() && !out.documentDigest.empty();
}

void EditorMultiplayerHost::parseTelemetryLine(const QString &line) {
  if (!line.startsWith(QStringLiteral("telemetry "))) {
    return;
  }
  bool ok = false;
  const qulonglong tickCount =
      extractKeyValue(line, QStringLiteral("tickCount")).toULongLong(&ok);
  if (ok) {
    serverTelemetryTick_ = static_cast<std::uint32_t>(
        std::min<qulonglong>(tickCount, std::numeric_limits<std::uint32_t>::max()));
  }
  const qulonglong bytesSent =
      extractKeyValue(line, QStringLiteral("bytesSent")).toULongLong(&ok);
  if (ok) {
    serverBytesSent_ = static_cast<std::uint64_t>(bytesSent);
  }
}

std::uint64_t EditorMultiplayerHost::monotonicNowMs() noexcept {
  const auto now = std::chrono::steady_clock::now().time_since_epoch();
  return static_cast<std::uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(now).count());
}

bool EditorMultiplayerHost::launch(const MultiplayerLaunchConfig &config) {
  if (running_) {
    stop();
  }
  lastError_.clear();

  if (config.playerCount != 2 && config.playerCount != 4) {
    lastError_ = QStringLiteral("Local multiplayer supports 2 or 4 players (got %1)")
                     .arg(config.playerCount);
    emit sessionError(lastError_);
    return false;
  }
  if (config.documentBytes.isEmpty()) {
    lastError_ = QStringLiteral("Cannot launch local multiplayer without a game document");
    emit sessionError(lastError_);
    return false;
  }

  const QString serverExe = config.serverExecutable.isEmpty()
                                ? resolveServerExecutable(QCoreApplication::applicationDirPath())
                                : config.serverExecutable;
  if (serverExe.isEmpty() || !QFileInfo::exists(serverExe)) {
    lastError_ = QStringLiteral("Dedicated game-server executable not found");
    emit sessionError(lastError_);
    return false;
  }

  impairment_ = config.impairment;
  emit impairmentProfileChanged();

  // Create isolated temporary directory for this launch session.
  const QString shortId = QUuid::createUuid().toString(QUuid::Id128).left(12);
  tempDirPath_ = QDir(QDir::tempPath())
                     .filePath(QStringLiteral("nodetool-editor-mp-%1").arg(shortId));
  lastTempDirPath_ = tempDirPath_;
  if (!QDir().mkpath(tempDirPath_)) {
    lastError_ = QStringLiteral("Failed to create multiplayer session temp directory");
    tempDirPath_.clear();
    emit sessionError(lastError_);
    return false;
  }

  const QString docPath = QDir(tempDirPath_).filePath(QStringLiteral("game.json"));
  {
    QFile file(docPath);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
      lastError_ = QStringLiteral("Failed to write temporary multiplayer document");
      cleanupAllResources(false);
      emit sessionError(lastError_);
      return false;
    }
    const bool written =
        file.write(config.documentBytes) == config.documentBytes.size() && file.flush();
    file.close();
    if (!written || file.error() != QFileDevice::NoError) {
      lastError_ = QStringLiteral("Failed to flush temporary multiplayer document");
      cleanupAllResources(false);
      emit sessionError(lastError_);
      return false;
    }
  }

  // Spawn dedicated game-server on loopback ephemeral port (--port 0).
  serverProcess_ = std::make_unique<QProcess>();
  serverProcess_->setProgram(serverExe);
  serverProcess_->setArguments({
      QStringLiteral("--document"),
      docPath,
      QStringLiteral("--host"),
      QStringLiteral("127.0.0.1"),
      QStringLiteral("--port"),
      QStringLiteral("0"),
      QStringLiteral("--max-players"),
      QString::number(config.playerCount),
      QStringLiteral("--seed"),
      QString::number(config.seed),
      QStringLiteral("--telemetry-interval-ms"),
      QStringLiteral("250"),
  });
  if (!config.childEnvironment.isEmpty()) {
    serverProcess_->setProcessEnvironment(config.childEnvironment);
  }
  serverProcess_->setWorkingDirectory(tempDirPath_);

  serverProcess_->start();
  if (!serverProcess_->waitForStarted(2000)) {
    lastError_ = QStringLiteral("Failed to start game-server: %1")
                     .arg(serverProcess_->errorString());
    cleanupAllResources(false);
    emit sessionError(lastError_);
    return false;
  }

  // Wait for game-server to print its bound ephemeral loopback port and digests.
  ServerReadyInfo readyInfo;
  bool readyFound = false;
  const std::uint64_t deadlineMs = monotonicNowMs() + kServerStartupTimeoutMs;
  serverStdoutBuffer_.clear();

  while (!readyFound && monotonicNowMs() < deadlineMs) {
    if (serverProcess_->state() == QProcess::NotRunning) {
      const QString stderrText =
          QString::fromUtf8(serverProcess_->readAllStandardError()).trimmed();
      lastError_ = stderrText.isEmpty()
                       ? QStringLiteral("game-server exited prematurely during startup")
                       : QStringLiteral("game-server failed to start: %1").arg(stderrText);
      cleanupAllResources(false);
      emit sessionError(lastError_);
      return false;
    }
    (void)serverProcess_->waitForReadyRead(50);
    serverStdoutBuffer_.append(serverProcess_->readAllStandardOutput());
    int newlineIdx = serverStdoutBuffer_.indexOf('\n');
    while (newlineIdx >= 0) {
      const QString line = QString::fromUtf8(serverStdoutBuffer_.left(newlineIdx)).trimmed();
      serverStdoutBuffer_.remove(0, newlineIdx + 1);
      if (parseReadyLine(line, readyInfo)) {
        readyFound = true;
        break;
      }
      newlineIdx = serverStdoutBuffer_.indexOf('\n');
    }
  }

  if (!readyFound) {
    lastError_ = QStringLiteral("Timed out waiting for game-server ready banner on loopback");
    cleanupAllResources(false);
    emit sessionError(lastError_);
    return false;
  }

  loopbackPort_ = readyInfo.port;
  requestedPlayers_ = config.playerCount;
  serverTelemetryTick_ = 0;
  serverBytesSent_ = 0;

  // Connect live server stdout & exit signals using QPointer guard.
  connect(serverProcess_.get(), &QProcess::readyReadStandardOutput, this,
          [self = QPointer<EditorMultiplayerHost>(this)]() {
            if (self) {
              self->handleServerStdout();
            }
          });
  connect(serverProcess_.get(), &QProcess::finished, this,
          [self = QPointer<EditorMultiplayerHost>(this)](int code, QProcess::ExitStatus status) {
            if (self) {
              self->handleServerExited(code, static_cast<int>(status));
            }
          });

  const std::uint64_t nowMs = monotonicNowMs();
  lastPollMs_ = nowMs;

  // Connect N local player sessions (with selected impairment profile) and optional child processes.
  players_.clear();
  players_.reserve(static_cast<std::size_t>(config.playerCount));
  for (int i = 0; i < config.playerCount; ++i) {
    auto slot = std::make_unique<PlayerSlot>();
    slot->slotIndex = i;
    slot->prevBandwidthSampleMs = nowMs;
    slot->transport = std::make_unique<ImpairedWebSocketTransport>(
        static_cast<std::uint64_t>(config.seed) * 1315423911ULL + static_cast<std::uint64_t>(i + 1));
    slot->transport->setProfile(impairment_);
    if (!slot->transport->connect("127.0.0.1", loopbackPort_, nowMs)) {
      lastError_ = QStringLiteral("Player %1 failed to connect to loopback port %2: %3")
                       .arg(i + 1)
                       .arg(loopbackPort_)
                       .arg(QString::fromStdString(slot->transport->lastError()));
      cleanupAllResources(false);
      emit sessionError(lastError_);
      return false;
    }

    multiplayer::MultiplayerClientConfig clientCfg;
    clientCfg.buildIdentity = readyInfo.buildIdentity;
    clientCfg.documentDigest = readyInfo.documentDigest;
    clientCfg.assetManifestDigest = readyInfo.assetManifestDigest;
    clientCfg.pingIntervalMs = 200;
    clientCfg.baselineRetryIntervalMs = 150;

    slot->client = std::make_unique<multiplayer::MultiplayerClient>(
        std::move(clientCfg), *slot->transport, slot->transport->serverConnectionId());

    if (config.spawnPlayerProcesses && !config.playerExecutable.isEmpty()) {
      auto childProc = std::make_unique<QProcess>();
      childProc->setProgram(config.playerExecutable);
      QStringList args = config.playerExtraArguments;
      if (args.isEmpty()) {
        args << docPath << QStringLiteral("--server")
             << QStringLiteral("ws://127.0.0.1:%1").arg(loopbackPort_);
      }
      childProc->setArguments(args);
      if (!config.childEnvironment.isEmpty()) {
        childProc->setProcessEnvironment(config.childEnvironment);
      }
      childProc->setWorkingDirectory(tempDirPath_);
      connect(childProc.get(), &QProcess::finished, this,
              [self = QPointer<EditorMultiplayerHost>(this), i](int code,
                                                                QProcess::ExitStatus status) {
                if (self) {
                  self->handlePlayerProcessExited(i, code, static_cast<int>(status));
                }
              });
      childProc->start();
      if (!childProc->waitForStarted(2000)) {
        lastError_ = QStringLiteral("Failed to launch local player process %1: %2")
                         .arg(i + 1)
                         .arg(childProc->errorString());
        cleanupAllResources(false);
        emit sessionError(lastError_);
        return false;
      }
      slot->childProcess = std::move(childProc);
    }

    players_.push_back(std::move(slot));
  }

  running_ = true;
  refreshDiagnostics(nowMs);
  pollTimer_.start();
  emit stateChanged();
  emit diagnosticsUpdated();
  return true;
}

void EditorMultiplayerHost::stop() {
  if (!running_ && !serverProcess_ && players_.empty() && tempDirPath_.isEmpty()) {
    return;
  }
  cleanupAllResources(true);
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::pollTick() {
  if (!running_ || stopping_) {
    return;
  }
  const std::uint64_t nowMs = monotonicNowMs();
  const float renderDt =
      lastPollMs_ > 0 && nowMs > lastPollMs_
          ? std::clamp(static_cast<float>(nowMs - lastPollMs_) / 1000.0f, 0.001f, 0.1f)
          : (1.0f / 60.0f);
  lastPollMs_ = nowMs;

  for (auto &slot : players_) {
    if (!slot || !slot->transport || !slot->client) {
      continue;
    }
    if (slot->client->connectionState() == multiplayer::ClientConnectionState::Disconnected &&
        slot->transport->isConnected(slot->transport->serverConnectionId())) {
      (void)slot->client->beginJoin(nowMs);
    }
    slot->client->poll(nowMs, renderDt);
  }

  refreshDiagnostics(nowMs);
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::refreshDiagnostics(std::uint64_t nowMs) {
  MultiplayerDiagnostics diag;
  diag.running = running_;
  diag.requestedPlayers = requestedPlayers_;
  diag.loopbackPort = loopbackPort_;
  diag.serverPid = serverProcess_ ? serverProcess_->processId() : 0;
  diag.impairment = impairment_;
  diag.tempDirectory = tempDirPath_;
  diag.lastError = lastError_;
  diag.authoritativeTick = serverTelemetryTick_;

  double rttSum = 0.0;
  int rttCount = 0;
  double totalKib = 0.0;
  double maxCorr = 0.0;
  double lastCorr = 0.0;

  diag.players.reserve(players_.size());
  for (auto &slot : players_) {
    if (!slot) {
      continue;
    }
    PlayerSessionDiagnostics p;
    p.slotIndex = slot->slotIndex;
    p.childPid = slot->childProcess ? slot->childProcess->processId() : 0;
    if (slot->transport && slot->client) {
      p.connected = slot->transport->isConnected(slot->transport->serverConnectionId());
      p.joined = slot->client->isJoined();
      p.playerId = slot->client->playerId();
      p.spawnSlot = slot->client->spawnSlot();
      p.controlledEntityId = QString::fromStdString(slot->client->controlledEntityId());
      const auto &pres = slot->client->presentation();
      p.authoritativeTick = pres.serverTick;
      if (pres.serverTick > diag.authoritativeTick) {
        diag.authoritativeTick = pres.serverTick;
      }
      if (slot->client->matchEpoch() > diag.matchEpoch) {
        diag.matchEpoch = slot->client->matchEpoch();
      }
      if (slot->client->clockSync().hasSync()) {
        p.rttMs = slot->client->clockSync().rttMs();
        rttSum += p.rttMs;
        rttCount += 1;
      }
      const auto tStats = slot->transport->stats();
      p.bytesReceived = tStats.bytesReceived;
      if (nowMs >= slot->prevBandwidthSampleMs + 250u) {
        const double elapsedSec =
            static_cast<double>(nowMs - slot->prevBandwidthSampleMs) / 1000.0;
        const std::uint64_t deltaBytes =
            tStats.bytesReceived >= slot->prevBytesReceived
                ? (tStats.bytesReceived - slot->prevBytesReceived)
                : 0u;
        const double instKib = (static_cast<double>(deltaBytes) / 1024.0) / elapsedSec;
        slot->downstreamKibPerSec =
            slot->downstreamKibPerSec > 0.0 ? (slot->downstreamKibPerSec * 0.6 + instKib * 0.4)
                                            : instKib;
        slot->prevBytesReceived = tStats.bytesReceived;
        slot->prevBandwidthSampleMs = nowMs;
      }
      p.downstreamKibPerSec = slot->downstreamKibPerSec;
      totalKib += p.downstreamKibPerSec;

      const auto predMetrics = slot->client->predictor().metrics();
      p.lastCorrectionMeters = predMetrics.lastCorrectionMeters;
      p.maxCorrectionMeters = predMetrics.maxCorrectionMeters;
      lastCorr = std::max(lastCorr, p.lastCorrectionMeters);
      maxCorr = std::max(maxCorr, p.maxCorrectionMeters);

      if (p.joined) {
        diag.connectedPlayers += 1;
      }
    }
    diag.players.push_back(std::move(p));
  }

  diag.avgRttMs = rttCount > 0 ? (rttSum / static_cast<double>(rttCount)) : 0.0;
  diag.totalDownstreamKibPerSec = totalKib;
  diag.lastCorrectionMeters = lastCorr;
  diag.maxCorrectionMeters = maxCorr;
  cachedDiagnostics_ = std::move(diag);
}

MultiplayerDiagnostics EditorMultiplayerHost::diagnostics() const { return cachedDiagnostics_; }

QVariantList EditorMultiplayerHost::playerDiagnosticsList() const {
  QVariantList list;
  list.reserve(static_cast<qsizetype>(cachedDiagnostics_.players.size()));
  for (const auto &p : cachedDiagnostics_.players) {
    QVariantMap row;
    row.insert(QStringLiteral("slotIndex"), p.slotIndex);
    row.insert(QStringLiteral("playerId"), static_cast<qulonglong>(p.playerId));
    row.insert(QStringLiteral("spawnSlot"), static_cast<int>(p.spawnSlot));
    row.insert(QStringLiteral("controlledEntityId"), p.controlledEntityId);
    row.insert(QStringLiteral("connected"), p.connected);
    row.insert(QStringLiteral("joined"), p.joined);
    row.insert(QStringLiteral("authoritativeTick"), static_cast<qulonglong>(p.authoritativeTick));
    row.insert(QStringLiteral("rttMs"), p.rttMs);
    row.insert(QStringLiteral("downstreamKibPerSec"), p.downstreamKibPerSec);
    row.insert(QStringLiteral("lastCorrectionMeters"), p.lastCorrectionMeters);
    row.insert(QStringLiteral("maxCorrectionMeters"), p.maxCorrectionMeters);
    row.insert(QStringLiteral("bytesReceived"), static_cast<qulonglong>(p.bytesReceived));
    row.insert(QStringLiteral("childPid"), p.childPid);
    list.push_back(std::move(row));
  }
  return list;
}

bool EditorMultiplayerHost::submitPlayerInput(int slotIndex, const std::array<float, 3> &move,
                                              bool jump) {
  if (!running_ || slotIndex < 0 ||
      static_cast<std::size_t>(slotIndex) >= players_.size()) {
    return false;
  }
  auto &slot = players_[static_cast<std::size_t>(slotIndex)];
  if (!slot || !slot->client || !slot->client->isJoined()) {
    return false;
  }
  return slot->client->submitLocalInput(move, {0.0f, 0.0f}, jump, {}, monotonicNowMs()) != 0u;
}

bool EditorMultiplayerHost::simulatePlayerCrash(int slotIndex) {
  if (!running_ || slotIndex < 0 ||
      static_cast<std::size_t>(slotIndex) >= players_.size()) {
    return false;
  }
  auto &slot = players_[static_cast<std::size_t>(slotIndex)];
  if (!slot) {
    return false;
  }
  if (slot->childProcess && slot->childProcess->state() != QProcess::NotRunning) {
    slot->childProcess->kill();
    return true;
  }
  handlePlayerProcessExited(slotIndex, -1, static_cast<int>(QProcess::CrashExit));
  return true;
}

std::size_t EditorMultiplayerHost::activeChildProcessCount() const noexcept {
  std::size_t count = 0;
  if (serverProcess_ && serverProcess_->state() != QProcess::NotRunning) {
    count += 1;
  }
  for (const auto &slot : players_) {
    if (slot && slot->childProcess && slot->childProcess->state() != QProcess::NotRunning) {
      count += 1;
    }
  }
  return count;
}

std::size_t EditorMultiplayerHost::activeConnectionCount() const noexcept {
  std::size_t count = 0;
  for (const auto &slot : players_) {
    if (slot && slot->transport &&
        slot->transport->isConnected(slot->transport->serverConnectionId())) {
      count += 1;
    }
  }
  return count;
}

void EditorMultiplayerHost::handleServerStdout() {
  if (!serverProcess_) {
    return;
  }
  serverStdoutBuffer_.append(serverProcess_->readAllStandardOutput());
  int newlineIdx = serverStdoutBuffer_.indexOf('\n');
  while (newlineIdx >= 0) {
    const QString line = QString::fromUtf8(serverStdoutBuffer_.left(newlineIdx)).trimmed();
    serverStdoutBuffer_.remove(0, newlineIdx + 1);
    parseTelemetryLine(line);
    newlineIdx = serverStdoutBuffer_.indexOf('\n');
  }
}

void EditorMultiplayerHost::handleServerExited(int exitCode, int exitStatus) {
  if (stopping_ || !running_) {
    return;
  }
  const bool crashed = exitStatus == static_cast<int>(QProcess::CrashExit);
  lastError_ = crashed
                   ? QStringLiteral("Local game-server crashed unexpectedly (code %1)").arg(exitCode)
                   : QStringLiteral("Local game-server exited unexpectedly (code %1)").arg(exitCode);
  cleanupAllResources(false);
  emit sessionError(lastError_);
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::handlePlayerProcessExited(int slotIndex, int exitCode, int exitStatus) {
  if (stopping_ || !running_) {
    return;
  }
  const bool crashed = exitStatus == static_cast<int>(QProcess::CrashExit) || exitCode != 0;
  if (!crashed) {
    return;
  }
  lastError_ = QStringLiteral("Local player %1 crashed (code %2); stopping multiplayer session")
                   .arg(slotIndex + 1)
                   .arg(exitCode);
  cleanupAllResources(false);
  emit playerCrashed(slotIndex, exitCode);
  emit sessionError(lastError_);
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::terminateAndWaitProcess(std::unique_ptr<QProcess> &process) noexcept {
  if (!process) {
    return;
  }
  process->disconnect(this);
  if (process->state() != QProcess::NotRunning) {
    process->terminate();
    if (!process->waitForFinished(kProcessGracefulWaitMs)) {
      process->kill();
      (void)process->waitForFinished(kProcessKillWaitMs);
    }
  }
  process.reset();
}

void EditorMultiplayerHost::cleanupAllResources(bool clearError) {
  stopping_ = true;
  pollTimer_.stop();

  // 1. Disconnect and destroy all client sessions and child player processes.
  for (auto &slot : players_) {
    if (!slot) {
      continue;
    }
    if (slot->transport && slot->transport->isConnected(slot->transport->serverConnectionId())) {
      slot->transport->disconnect(slot->transport->serverConnectionId(),
                                  net::DisconnectReason::ClientRequested, "editor stop");
    }
    slot->client.reset();
    slot->transport.reset();
    terminateAndWaitProcess(slot->childProcess);
  }
  players_.clear();

  // 2. Terminate and reap dedicated game-server child process.
  terminateAndWaitProcess(serverProcess_);
  serverStdoutBuffer_.clear();

  // 3. Remove session temporary directory and staged game.json cleanly.
  if (!tempDirPath_.isEmpty()) {
    QDir(tempDirPath_).removeRecursively();
    tempDirPath_.clear();
  }

  running_ = false;
  requestedPlayers_ = 0;
  loopbackPort_ = 0;
  serverTelemetryTick_ = 0;
  serverBytesSent_ = 0;
  if (clearError) {
    lastError_.clear();
  }

  cachedDiagnostics_ = MultiplayerDiagnostics{};
  cachedDiagnostics_.impairment = impairment_;
  cachedDiagnostics_.lastError = lastError_;
  stopping_ = false;
}

} // namespace nodetool::game
