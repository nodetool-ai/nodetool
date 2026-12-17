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
#include <algorithm>
#include <chrono>
#include <cmath>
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

void appendBoundedTail(QByteArray &buffer, const QByteArray &chunk, qsizetype maxBytes) {
  if (chunk.isEmpty() || maxBytes <= 0) {
    return;
  }
  if (chunk.size() >= maxBytes) {
    buffer = chunk.right(maxBytes);
    return;
  }
  buffer.append(chunk);
  if (buffer.size() > maxBytes) {
    buffer.remove(0, buffer.size() - maxBytes);
  }
}

void cleanupStagedArtifacts(const QString &tempDirPath, const QString &stagedDocumentPath) noexcept {
  try {
    if (!tempDirPath.isEmpty()) {
      QDir(tempDirPath).removeRecursively();
    } else if (!stagedDocumentPath.isEmpty()) {
      QFile::remove(stagedDocumentPath);
    }
  } catch (...) {
  }
}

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

    // Flush delayed outbound packets in FIFO order.
    outboundQueue_.flushReady(nowMs, [this](DelayedOutbound item) {
      if (inner_->isConnected(item.connectionId)) {
        (void)inner_->send(item.connectionId, item.channel, item.bytes);
      }
    });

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
      if (inboundQueue_.canDeliverImmediately(delayMs)) {
        readyEvents_.push_back(std::move(ev));
      } else {
        const std::size_t payloadSize = ev.payload.size();
        (void)inboundQueue_.enqueue(nowMs, delayMs, payloadSize, std::move(ev),
                                    kMaxDelayedQueueBytes);
      }
    }

    inboundQueue_.flushReady(
        nowMs, [this](net::NetworkEvent ev) { readyEvents_.push_back(std::move(ev)); });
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
    if (outboundQueue_.canDeliverImmediately(delayMs)) {
      return inner_->send(connectionId, channel, bytes);
    }
    return outboundQueue_.enqueue(
        lastNowMs_, delayMs, bytes.size(),
        DelayedOutbound{connectionId, channel, std::vector<std::uint8_t>(bytes.begin(), bytes.end())},
        kMaxDelayedQueueBytes);
  }

  void disconnect(net::ConnectionId connectionId, net::DisconnectReason reason,
                  std::string_view detail = {}) override {
    outboundQueue_.clear();
    inboundQueue_.clear();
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
    std::vector<std::uint8_t> bytes;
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
  MonotonicDelayQueue<DelayedOutbound> outboundQueue_;
  MonotonicDelayQueue<net::NetworkEvent> inboundQueue_;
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

void applyChildEnvironment(QProcess &process, const MultiplayerLaunchConfig &config) {
  if (config.inheritParentEnvironment) {
    process.setProcessEnvironment(QProcessEnvironment(QProcessEnvironment::InheritFromParent));
  } else {
    process.setProcessEnvironment(config.childEnvironment);
  }
}

} // namespace

struct EditorMultiplayerHost::PlayerSlot {
  int slotIndex = 0;
  std::unique_ptr<ImpairedWebSocketTransport> transport;
  std::unique_ptr<multiplayer::MultiplayerClient> client;
  std::unique_ptr<QProcess> childProcess;
  QByteArray stderrTail;
  std::uint64_t prevBytesReceived = 0;
  std::uint64_t prevBandwidthSampleMs = 0;
  double downstreamKibPerSec = 0.0;
};

struct EditorMultiplayerHost::RetiringBatch {
  std::uint64_t id = 0;
  std::vector<std::unique_ptr<QProcess>> processes;
  QString tempDirPath;
  QString stagedDocumentPath;
  // Shared opaque RAII pin keeping staged host-mode asset leases alive until children exit.
  std::shared_ptr<const void> assetPin;
  std::unique_ptr<QTimer> killTimer;
};

EditorMultiplayerHost::EditorMultiplayerHost(QObject *parent) : QObject(parent) {
  pollTimer_.setTimerType(Qt::PreciseTimer);
  pollTimer_.setInterval(kPollIntervalMs);
  connect(&pollTimer_, &QTimer::timeout, this, &EditorMultiplayerHost::pollTick);

  startupTimeoutTimer_.setSingleShot(true);
  startupTimeoutTimer_.setInterval(kServerStartupTimeoutMs);
  connect(&startupTimeoutTimer_, &QTimer::timeout, this,
          &EditorMultiplayerHost::handleServerStartupTimeout);
}

EditorMultiplayerHost::~EditorMultiplayerHost() {
  retireCurrentSessionAsync(true);
  finalizeRetiringSynchronously();
}

bool EditorMultiplayerHost::hasActiveResources() const noexcept {
  return lifecycleState_ != SessionLifecycleState::Idle || serverProcess_ != nullptr ||
         !players_.empty() || !tempDirPath_.isEmpty() || !stagedDocumentPath_.isEmpty() ||
         !retiringBatches_.empty();
}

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
  activeLaunchConfig_.impairment = profile;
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
  const qulonglong activePlayers =
      extractKeyValue(line, QStringLiteral("activePlayers")).toULongLong(&ok);
  if (ok) {
    serverActivePlayers_ = static_cast<std::uint32_t>(
        std::min<qulonglong>(activePlayers, std::numeric_limits<std::uint32_t>::max()));
  }
  const qulonglong activePeers =
      extractKeyValue(line, QStringLiteral("activePeers")).toULongLong(&ok);
  if (ok) {
    serverActivePeers_ = static_cast<std::uint32_t>(
        std::min<qulonglong>(activePeers, std::numeric_limits<std::uint32_t>::max()));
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
  if (lifecycleState_ != SessionLifecycleState::Idle || serverProcess_ || !players_.empty() ||
      !tempDirPath_.isEmpty() || !stagedDocumentPath_.isEmpty()) {
    retireCurrentSessionAsync(true);
  }
  lastError_.clear();

  if (config.playerCount != 2 && config.playerCount != 4) {
    lastError_ = QStringLiteral("Local multiplayer supports 2 or 4 players (got %1)")
                     .arg(config.playerCount);
    cachedDiagnostics_.lastError = lastError_;
    emit sessionError(lastError_);
    return false;
  }
  if (config.documentBytes.isEmpty()) {
    lastError_ = QStringLiteral("Cannot launch local multiplayer without a game document");
    cachedDiagnostics_.lastError = lastError_;
    emit sessionError(lastError_);
    return false;
  }

  const QString serverExe = config.serverExecutable.isEmpty()
                                ? resolveServerExecutable(QCoreApplication::applicationDirPath())
                                : config.serverExecutable;
  if (serverExe.isEmpty() || !QFileInfo::exists(serverExe)) {
    lastError_ = QStringLiteral("Dedicated game-server executable not found");
    cachedDiagnostics_.lastError = lastError_;
    emit sessionError(lastError_);
    return false;
  }

  if (impairment_ != config.impairment) {
    impairment_ = config.impairment;
    emit impairmentProfileChanged();
  }

  struct RollbackGuard {
    EditorMultiplayerHost *host = nullptr;
    bool armed = true;
    void disarm() noexcept { armed = false; }
    ~RollbackGuard() {
      if (armed && host) {
        try {
          host->retireCurrentSessionAsync(false);
        } catch (...) {
        }
      }
    }
  };
  RollbackGuard rollback{this};

  const QString shortId = QUuid::createUuid().toString(QUuid::Id128).left(12);
  QString docPath;
  if (!config.assetRootDirectory.isEmpty()) {
    // Stage temporary document beside document-relative assets and retain assetPin
    // until all child processes exit (matches single-player external player staging).
    if (!QDir().mkpath(config.assetRootDirectory)) {
      lastError_ = QStringLiteral("Failed to create multiplayer asset staging directory");
      rollback.disarm();
      retireCurrentSessionAsync(false);
      emit sessionError(lastError_);
      return false;
    }
    workingDir_ = config.assetRootDirectory;
    docPath = QDir(workingDir_).filePath(QStringLiteral(".nodetool-mp-%1.json").arg(shortId));
    stagedDocumentPath_ = docPath;
    lastStagedDocPath_ = docPath;
    assetPin_ = config.assetPin;
  } else {
    // No asset root: create an isolated temporary directory for this session.
    tempDirPath_ =
        QDir(QDir::tempPath()).filePath(QStringLiteral("nodetool-editor-mp-%1").arg(shortId));
    lastTempDirPath_ = tempDirPath_;
    if (!QDir().mkpath(tempDirPath_)) {
      lastError_ = QStringLiteral("Failed to create multiplayer session temp directory");
      tempDirPath_.clear();
      rollback.disarm();
      retireCurrentSessionAsync(false);
      emit sessionError(lastError_);
      return false;
    }
    workingDir_ = tempDirPath_;
    docPath = QDir(tempDirPath_).filePath(QStringLiteral("game.json"));
    stagedDocumentPath_ = docPath;
    lastStagedDocPath_ = docPath;
    assetPin_ = config.assetPin;
  }

  {
    QFile file(docPath);
    const QIODevice::OpenMode mode =
        tempDirPath_.isEmpty() ? (QIODevice::WriteOnly | QIODevice::NewOnly)
                               : (QIODevice::WriteOnly | QIODevice::Truncate);
    if (!file.open(mode)) {
      lastError_ = QStringLiteral("Failed to write temporary multiplayer document");
      rollback.disarm();
      retireCurrentSessionAsync(false);
      emit sessionError(lastError_);
      return false;
    }
    const bool written =
        file.write(config.documentBytes) == config.documentBytes.size() && file.flush();
    file.close();
    if (!written || file.error() != QFileDevice::NoError) {
      lastError_ = QStringLiteral("Failed to flush temporary multiplayer document");
      rollback.disarm();
      retireCurrentSessionAsync(false);
      emit sessionError(lastError_);
      return false;
    }
  }

  activeLaunchConfig_ = config;
  activeLaunchConfig_.serverExecutable = serverExe;
  externalPlayerMode_ = config.spawnPlayerProcesses && !config.playerExecutable.isEmpty();
  requestedPlayers_ = config.playerCount;
  loopbackPort_ = 0;
  serverTelemetryTick_ = 0;
  serverActivePlayers_ = 0;
  serverActivePeers_ = 0;
  serverBytesSent_ = 0;
  prevServerBytesSent_ = 0;
  prevServerBandwidthSampleMs_ = monotonicNowMs();
  externalDownstreamKibPerSec_ = 0.0;
  serverStdoutBuffer_.clear();
  serverStderrTail_.clear();

  // Spawn dedicated game-server asynchronously on loopback ephemeral port (--port 0).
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
  applyChildEnvironment(*serverProcess_, config);
  serverProcess_->setWorkingDirectory(workingDir_);

  connect(serverProcess_.get(), &QProcess::readyReadStandardOutput, this,
          [self = QPointer<EditorMultiplayerHost>(this)]() {
            if (self) {
              self->handleServerStdout();
            }
          });
  connect(serverProcess_.get(), &QProcess::readyReadStandardError, this,
          [self = QPointer<EditorMultiplayerHost>(this)]() {
            if (self) {
              self->handleServerStderr();
            }
          });
  connect(serverProcess_.get(), &QProcess::errorOccurred, this,
          [self = QPointer<EditorMultiplayerHost>(this)](QProcess::ProcessError) {
            if (self) {
              self->handleServerError();
            }
          });
  connect(serverProcess_.get(), &QProcess::finished, this,
          [self = QPointer<EditorMultiplayerHost>(this)](int code, QProcess::ExitStatus status) {
            if (self) {
              self->handleServerExited(code, static_cast<int>(status));
            }
          });

  lifecycleState_ = SessionLifecycleState::Starting;
  startupTimeoutTimer_.start();
  serverProcess_->start();
  rollback.disarm();

  (void)refreshDiagnostics(monotonicNowMs());
  emit stateChanged();
  emit diagnosticsUpdated();
  return true;
}

void EditorMultiplayerHost::completeStartup(const ServerReadyInfo &readyInfo) {
  if (lifecycleState_ != SessionLifecycleState::Starting || stopping_) {
    return;
  }
  startupTimeoutTimer_.stop();

  struct RollbackGuard {
    EditorMultiplayerHost *host = nullptr;
    bool armed = true;
    void disarm() noexcept { armed = false; }
    ~RollbackGuard() {
      if (armed && host) {
        try {
          host->retireCurrentSessionAsync(false);
        } catch (...) {
        }
      }
    }
  };
  RollbackGuard rollback{this};

  loopbackPort_ = readyInfo.port;
  const std::uint64_t nowMs = monotonicNowMs();
  lastPollMs_ = nowMs;
  prevServerBandwidthSampleMs_ = nowMs;

  players_.clear();
  players_.reserve(static_cast<std::size_t>(requestedPlayers_));

  for (int i = 0; i < requestedPlayers_; ++i) {
    auto slot = std::make_unique<PlayerSlot>();
    slot->slotIndex = i;
    slot->prevBandwidthSampleMs = nowMs;

    if (externalPlayerMode_) {
      // External player mode: spawn ONLY the external child process (no duplicate in-process
      // client competing for the server's --max-players slots).
      auto childProc = std::make_unique<QProcess>();
      childProc->setProgram(activeLaunchConfig_.playerExecutable);
      QStringList args = activeLaunchConfig_.playerExtraArguments;
      if (args.isEmpty()) {
        args << stagedDocumentPath_ << QStringLiteral("--server")
             << QStringLiteral("ws://127.0.0.1:%1").arg(loopbackPort_);
      }
      childProc->setArguments(args);
      applyChildEnvironment(*childProc, activeLaunchConfig_);
      childProc->setWorkingDirectory(workingDir_);

      QPointer<QProcess> procPtr(childProc.get());
      connect(childProc.get(), &QProcess::readyReadStandardOutput, this,
              [self = QPointer<EditorMultiplayerHost>(this), procPtr]() {
                if (self && procPtr) {
                  (void)procPtr->readAllStandardOutput();
                }
              });
      connect(childProc.get(), &QProcess::readyReadStandardError, this,
              [self = QPointer<EditorMultiplayerHost>(this), i, procPtr]() {
                if (!self || !procPtr) {
                  return;
                }
                const QByteArray chunk = procPtr->readAllStandardError();
                if (i >= 0 && static_cast<std::size_t>(i) < self->players_.size() &&
                    self->players_[static_cast<std::size_t>(i)]) {
                  appendBoundedTail(self->players_[static_cast<std::size_t>(i)]->stderrTail, chunk,
                                    kMaxDiagnosticTailBytes);
                }
              });
      connect(childProc.get(), &QProcess::errorOccurred, this,
              [self = QPointer<EditorMultiplayerHost>(this), i](QProcess::ProcessError) {
                if (self) {
                  self->handlePlayerProcessError(i);
                }
              });
      connect(childProc.get(), &QProcess::finished, this,
              [self = QPointer<EditorMultiplayerHost>(this), i](int code,
                                                                QProcess::ExitStatus status) {
                if (self) {
                  self->handlePlayerProcessExited(i, code, static_cast<int>(status));
                }
              });

      slot->childProcess = std::move(childProc);
      players_.push_back(std::move(slot));
    } else {
      // In-process client mode: one ImpairedWebSocketTransport + MultiplayerClient per slot.
      slot->transport = std::make_unique<ImpairedWebSocketTransport>(
          static_cast<std::uint64_t>(activeLaunchConfig_.seed) * 1315423911ULL +
          static_cast<std::uint64_t>(i + 1));
      slot->transport->setProfile(impairment_);
      if (!slot->transport->connect("127.0.0.1", loopbackPort_, nowMs)) {
        const QString err = QStringLiteral("Player %1 failed to connect to loopback port %2: %3")
                                .arg(i + 1)
                                .arg(loopbackPort_)
                                .arg(QString::fromStdString(slot->transport->lastError()));
        rollback.disarm();
        failActiveSession(err);
        return;
      }

      multiplayer::MultiplayerClientConfig clientCfg;
      clientCfg.buildIdentity = readyInfo.buildIdentity;
      clientCfg.documentDigest = readyInfo.documentDigest;
      clientCfg.assetManifestDigest = readyInfo.assetManifestDigest;
      clientCfg.pingIntervalMs = 200;
      clientCfg.baselineRetryIntervalMs = 150;

      slot->client = std::make_unique<multiplayer::MultiplayerClient>(
          std::move(clientCfg), *slot->transport, slot->transport->serverConnectionId());
      players_.push_back(std::move(slot));
    }
  }

  lifecycleState_ = SessionLifecycleState::Running;
  rollback.disarm();

  if (externalPlayerMode_) {
    for (std::size_t idx = 0; idx < players_.size(); ++idx) {
      if (lifecycleState_ != SessionLifecycleState::Running || stopping_) {
        return;
      }
      if (players_[idx] && players_[idx]->childProcess) {
        players_[idx]->childProcess->start();
      }
    }
    if (lifecycleState_ != SessionLifecycleState::Running || stopping_) {
      return;
    }
  }

  (void)refreshDiagnostics(nowMs);
  pollTimer_.start();
  emit sessionStarted(requestedPlayers_, static_cast<int>(loopbackPort_));
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::stop() {
  if (lifecycleState_ == SessionLifecycleState::Idle && !serverProcess_ && players_.empty() &&
      tempDirPath_.isEmpty() && stagedDocumentPath_.isEmpty()) {
    return;
  }
  retireCurrentSessionAsync(true);
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::pollTick() {
  if (lifecycleState_ != SessionLifecycleState::Running || stopping_) {
    return;
  }
  const std::uint64_t nowMs = monotonicNowMs();
  const float renderDt =
      lastPollMs_ > 0 && nowMs > lastPollMs_
          ? std::clamp(static_cast<float>(nowMs - lastPollMs_) / 1000.0f, 0.001f, 0.1f)
          : (1.0f / 60.0f);
  lastPollMs_ = nowMs;

  if (!externalPlayerMode_) {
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
  }

  if (refreshDiagnostics(nowMs)) {
    emit diagnosticsUpdated();
  }
}

bool EditorMultiplayerHost::refreshDiagnostics(std::uint64_t nowMs) {
  MultiplayerDiagnostics diag;
  diag.running = isRunning();
  diag.requestedPlayers = requestedPlayers_;
  diag.loopbackPort = loopbackPort_;
  diag.serverPid = serverProcess_ ? serverProcess_->processId() : 0;
  diag.impairment = impairment_;
  diag.tempDirectory = !tempDirPath_.isEmpty() ? tempDirPath_ : workingDir_;
  diag.lastError = lastError_;
  diag.authoritativeTick = serverTelemetryTick_;

  double rttSum = 0.0;
  int rttCount = 0;
  double totalKib = 0.0;
  double maxCorr = 0.0;
  double lastCorr = 0.0;

  if (externalPlayerMode_) {
    if (nowMs >= prevServerBandwidthSampleMs_ + 250u) {
      const double elapsedSec =
          static_cast<double>(nowMs - prevServerBandwidthSampleMs_) / 1000.0;
      const std::uint64_t deltaBytes =
          serverBytesSent_ >= prevServerBytesSent_ ? (serverBytesSent_ - prevServerBytesSent_) : 0u;
      const double instKib = (static_cast<double>(deltaBytes) / 1024.0) / elapsedSec;
      externalDownstreamKibPerSec_ = externalDownstreamKibPerSec_ > 0.0
                                         ? (externalDownstreamKibPerSec_ * 0.6 + instKib * 0.4)
                                         : instKib;
      prevServerBytesSent_ = serverBytesSent_;
      prevServerBandwidthSampleMs_ = nowMs;
    }
    totalKib = externalDownstreamKibPerSec_;
    diag.connectedPlayers = std::min<int>(requestedPlayers_, static_cast<int>(serverActivePlayers_));
  }

  diag.players.reserve(players_.size());
  for (auto &slot : players_) {
    if (!slot) {
      continue;
    }
    PlayerSessionDiagnostics p;
    p.slotIndex = slot->slotIndex;
    p.childPid = slot->childProcess ? slot->childProcess->processId() : 0;
    if (externalPlayerMode_) {
      p.connected = slot->childProcess && slot->childProcess->state() != QProcess::NotRunning;
      p.joined = slot->slotIndex < diag.connectedPlayers;
      p.authoritativeTick = serverTelemetryTick_;
    } else if (slot->transport && slot->client) {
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
  if (diag == cachedDiagnostics_) {
    return false;
  }
  cachedDiagnostics_ = std::move(diag);
  return true;
}

bool EditorMultiplayerHost::submitPlayerInput(int slotIndex, const std::array<float, 3> &move,
                                              bool jump) {
  if (lifecycleState_ != SessionLifecycleState::Running || slotIndex < 0 ||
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
  if (lifecycleState_ != SessionLifecycleState::Running || slotIndex < 0 ||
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
  for (const auto &batch : retiringBatches_) {
    if (!batch) {
      continue;
    }
    for (const auto &proc : batch->processes) {
      if (proc && proc->state() != QProcess::NotRunning) {
        count += 1;
      }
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
    if (lifecycleState_ == SessionLifecycleState::Starting) {
      ServerReadyInfo readyInfo;
      if (parseReadyLine(line, readyInfo)) {
        completeStartup(readyInfo);
        if (lifecycleState_ != SessionLifecycleState::Running) {
          return;
        }
      }
    } else if (lifecycleState_ == SessionLifecycleState::Running) {
      parseTelemetryLine(line);
    }
    newlineIdx = serverStdoutBuffer_.indexOf('\n');
  }
  // Enforce a hard upper bound on unterminated stdout lines.
  if (serverStdoutBuffer_.size() > kMaxServerStdoutBufferBytes) {
    serverStdoutBuffer_.remove(0, serverStdoutBuffer_.size() - kMaxServerStdoutBufferBytes);
  }
}

void EditorMultiplayerHost::handleServerStderr() {
  if (!serverProcess_) {
    return;
  }
  appendBoundedTail(serverStderrTail_, serverProcess_->readAllStandardError(),
                    kMaxDiagnosticTailBytes);
}

void EditorMultiplayerHost::handleServerError() {
  if (stopping_ || !serverProcess_) {
    return;
  }
  if (serverProcess_->error() == QProcess::FailedToStart) {
    failActiveSession(
        QStringLiteral("Failed to start game-server: %1").arg(serverProcess_->errorString()));
  }
}

void EditorMultiplayerHost::handleServerStartupTimeout() {
  if (stopping_ || lifecycleState_ != SessionLifecycleState::Starting) {
    return;
  }
  failActiveSession(
      QStringLiteral("Timed out waiting for game-server ready banner on loopback"));
}

void EditorMultiplayerHost::handleServerExited(int exitCode, int exitStatus) {
  if (stopping_ || lifecycleState_ == SessionLifecycleState::Idle) {
    return;
  }
  if (serverProcess_) {
    appendBoundedTail(serverStderrTail_, serverProcess_->readAllStandardError(),
                      kMaxDiagnosticTailBytes);
  }
  if (lifecycleState_ == SessionLifecycleState::Starting) {
    const QString stderrText = QString::fromUtf8(serverStderrTail_).trimmed();
    const QString msg =
        stderrText.isEmpty()
            ? QStringLiteral("game-server exited prematurely during startup (code %1)").arg(exitCode)
            : QStringLiteral("game-server failed to start: %1").arg(stderrText.left(300));
    failActiveSession(msg);
    return;
  }
  const bool crashed = exitStatus == static_cast<int>(QProcess::CrashExit);
  const QString msg =
      crashed ? QStringLiteral("Local game-server crashed unexpectedly (code %1)").arg(exitCode)
              : QStringLiteral("Local game-server exited unexpectedly (code %1)").arg(exitCode);
  failActiveSession(msg);
}

void EditorMultiplayerHost::handlePlayerProcessError(int slotIndex) {
  if (stopping_ || lifecycleState_ == SessionLifecycleState::Idle) {
    return;
  }
  if (slotIndex < 0 || static_cast<std::size_t>(slotIndex) >= players_.size()) {
    return;
  }
  const auto &slot = players_[static_cast<std::size_t>(slotIndex)];
  if (!slot || !slot->childProcess) {
    return;
  }
  if (slot->childProcess->error() == QProcess::FailedToStart) {
    failActiveSession(QStringLiteral("Failed to launch local player process %1: %2")
                          .arg(slotIndex + 1)
                          .arg(slot->childProcess->errorString()));
  }
}

void EditorMultiplayerHost::handlePlayerProcessExited(int slotIndex, int exitCode, int exitStatus) {
  if (stopping_ || lifecycleState_ != SessionLifecycleState::Running) {
    return;
  }
  const bool crashed = exitStatus == static_cast<int>(QProcess::CrashExit) || exitCode != 0;
  if (!crashed) {
    return;
  }
  lastError_ = QStringLiteral("Local player %1 crashed (code %2); stopping multiplayer session")
                   .arg(slotIndex + 1)
                   .arg(exitCode);
  retireCurrentSessionAsync(false);
  emit playerCrashed(slotIndex, exitCode);
  emit sessionError(lastError_);
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::failActiveSession(const QString &message) {
  lastError_ = message;
  retireCurrentSessionAsync(false);
  emit sessionError(lastError_);
  emit stateChanged();
  emit diagnosticsUpdated();
}

void EditorMultiplayerHost::retireCurrentSessionAsync(bool clearError) {
  stopping_ = true;
  pollTimer_.stop();
  startupTimeoutTimer_.stop();

  auto batch = std::make_unique<RetiringBatch>();
  batch->id = nextRetiringBatchId_++;
  batch->tempDirPath = std::move(tempDirPath_);
  batch->stagedDocumentPath = std::move(stagedDocumentPath_);
  batch->assetPin = std::move(assetPin_);
  tempDirPath_.clear();
  stagedDocumentPath_.clear();
  workingDir_.clear();

  // 1. Disconnect and destroy all in-process clients immediately, and gather child processes.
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
    if (slot->childProcess) {
      slot->childProcess->disconnect(this);
      batch->processes.push_back(std::move(slot->childProcess));
    }
  }
  players_.clear();

  if (serverProcess_) {
    serverProcess_->disconnect(this);
    batch->processes.push_back(std::move(serverProcess_));
  }
  serverStdoutBuffer_.clear();
  serverStderrTail_.clear();

  // 2. Initiate parallel graceful termination for all live child processes together.
  bool anyRunning = false;
  const std::uint64_t batchId = batch->id;
  for (auto &proc : batch->processes) {
    if (!proc) {
      continue;
    }
    if (proc->state() == QProcess::NotRunning) {
      continue;
    }
    anyRunning = true;
    QPointer<QProcess> procPtr(proc.get());
    connect(proc.get(), &QProcess::readyReadStandardOutput, this, [procPtr]() {
      if (procPtr) {
        (void)procPtr->readAllStandardOutput();
      }
    });
    connect(proc.get(), &QProcess::readyReadStandardError, this, [procPtr]() {
      if (procPtr) {
        (void)procPtr->readAllStandardError();
      }
    });
    connect(proc.get(), &QProcess::finished, this,
            [self = QPointer<EditorMultiplayerHost>(this), batchId](int, QProcess::ExitStatus) {
              if (self) {
                self->checkRetiringBatchComplete(batchId);
              }
            });
    proc->terminate();
  }

  if (!anyRunning) {
    batch->processes.clear();
    cleanupStagedArtifacts(batch->tempDirPath, batch->stagedDocumentPath);
    batch->assetPin.reset();
  } else {
    batch->killTimer = std::make_unique<QTimer>();
    batch->killTimer->setSingleShot(true);
    batch->killTimer->setInterval(kProcessGracefulWaitMs);
    connect(batch->killTimer.get(), &QTimer::timeout, this,
            [self = QPointer<EditorMultiplayerHost>(this), batchId]() {
              if (self) {
                self->killRetiringBatch(batchId);
              }
            });
    batch->killTimer->start();
    retiringBatches_.push_back(std::move(batch));
  }

  lifecycleState_ = SessionLifecycleState::Idle;
  externalPlayerMode_ = false;
  requestedPlayers_ = 0;
  loopbackPort_ = 0;
  serverTelemetryTick_ = 0;
  serverActivePlayers_ = 0;
  serverActivePeers_ = 0;
  serverBytesSent_ = 0;
  prevServerBytesSent_ = 0;
  externalDownstreamKibPerSec_ = 0.0;
  activeLaunchConfig_ = MultiplayerLaunchConfig{};
  if (clearError) {
    lastError_.clear();
  }

  cachedDiagnostics_ = MultiplayerDiagnostics{};
  cachedDiagnostics_.impairment = impairment_;
  cachedDiagnostics_.lastError = lastError_;
  stopping_ = false;
}

void EditorMultiplayerHost::checkRetiringBatchComplete(std::uint64_t batchId) {
  auto it = std::find_if(retiringBatches_.begin(), retiringBatches_.end(),
                         [batchId](const auto &b) { return b && b->id == batchId; });
  if (it == retiringBatches_.end()) {
    return;
  }
  auto &batch = **it;
  const bool anyStillRunning =
      std::any_of(batch.processes.begin(), batch.processes.end(),
                  [](const auto &proc) { return proc && proc->state() != QProcess::NotRunning; });
  if (anyStillRunning) {
    return;
  }
  if (batch.killTimer) {
    batch.killTimer->stop();
  }
  for (auto &proc : batch.processes) {
    if (proc) {
      proc->disconnect(this);
    }
  }
  batch.processes.clear();
  cleanupStagedArtifacts(batch.tempDirPath, batch.stagedDocumentPath);
  batch.assetPin.reset();
  retiringBatches_.erase(it);
}

void EditorMultiplayerHost::killRetiringBatch(std::uint64_t batchId) {
  auto it = std::find_if(retiringBatches_.begin(), retiringBatches_.end(),
                         [batchId](const auto &b) { return b && b->id == batchId; });
  if (it == retiringBatches_.end()) {
    return;
  }
  auto &batch = **it;
  for (auto &proc : batch.processes) {
    if (proc && proc->state() != QProcess::NotRunning) {
      proc->kill();
    }
  }
  checkRetiringBatchComplete(batchId);
}

void EditorMultiplayerHost::finalizeRetiringSynchronously() noexcept {
  if (retiringBatches_.empty()) {
    return;
  }
  // Bounded parallel synchronous fallback used ONLY during destruction.
  std::vector<QProcess *> live;
  for (auto &batch : retiringBatches_) {
    if (!batch) {
      continue;
    }
    if (batch->killTimer) {
      batch->killTimer->stop();
    }
    for (auto &proc : batch->processes) {
      if (!proc) {
        continue;
      }
      proc->disconnect(this);
      if (proc->state() != QProcess::NotRunning) {
        proc->terminate();
        live.push_back(proc.get());
      }
    }
  }

  auto waitAllUntil = [](std::vector<QProcess *> &procs, int budgetMs) {
    const std::uint64_t deadline = monotonicNowMs() + static_cast<std::uint64_t>(budgetMs);
    while (!procs.empty()) {
      const std::uint64_t now = monotonicNowMs();
      if (now >= deadline) {
        break;
      }
      const int remaining = static_cast<int>(std::min<std::uint64_t>(50u, deadline - now));
      for (auto it = procs.begin(); it != procs.end();) {
        if ((*it)->state() == QProcess::NotRunning || (*it)->waitForFinished(remaining)) {
          it = procs.erase(it);
        } else {
          ++it;
        }
      }
    }
  };

  waitAllUntil(live, kProcessGracefulWaitMs);
  for (auto *proc : live) {
    if (proc->state() != QProcess::NotRunning) {
      proc->kill();
    }
  }
  waitAllUntil(live, kProcessKillWaitMs);

  for (auto &batch : retiringBatches_) {
    if (!batch) {
      continue;
    }
    batch->processes.clear();
    cleanupStagedArtifacts(batch->tempDirPath, batch->stagedDocumentPath);
    batch->assetPin.reset();
  }
  retiringBatches_.clear();
}

} // namespace nodetool::game
