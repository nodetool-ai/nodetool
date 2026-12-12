#pragma once
// Thread affinity: Qt GUI thread only.
// Lives strictly under src/editor/host/ so all process spawning (QProcess),
// loopback sockets, and temporary directories remain isolated behind the editor I/O seam.
// Strictly JSON-free (receives pre-serialized document bytes from EditorController).

#include <QByteArray>
#include <QObject>
#include <QProcessEnvironment>
#include <QString>
#include <QStringList>
#include <QTimer>
#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <utility>
#include <vector>

class QProcess;

namespace nodetool::game {

enum class ImpairmentProfile : std::uint8_t {
  None = 0,
  Lan = 1,
  Mobile4G = 2,
  Poor = 3,
};

struct ImpairmentProfileSpec {
  ImpairmentProfile profile = ImpairmentProfile::None;
  const char *id = "none";
  const char *label = "None (0 ms / 0%)";
  std::uint32_t targetRttMs = 0;
  std::uint32_t jitterMs = 0;
  double packetLossPercent = 0.0;
};

// Monotonic FIFO packet delay queue shared by outbound and inbound impairment paths.
// Guarantees that lowering impairment (e.g. Poor -> None) never allows newer packets
// to bypass already-delayed packets on the same stream.
template <typename T> class MonotonicDelayQueue {
public:
  [[nodiscard]] bool empty() const noexcept { return items_.empty(); }
  [[nodiscard]] std::size_t size() const noexcept { return items_.size(); }
  [[nodiscard]] std::size_t queuedBytes() const noexcept { return queuedBytes_; }

  [[nodiscard]] bool canDeliverImmediately(std::uint32_t delayMs) const noexcept {
    return delayMs == 0 && items_.empty();
  }

  bool enqueue(std::uint64_t nowMs, std::uint32_t delayMs, std::size_t bytes, T item,
               std::size_t maxBytes) {
    if (bytes > maxBytes || queuedBytes_ > maxBytes - bytes) {
      return false;
    }
    std::uint64_t releaseAt = nowMs + delayMs;
    if (!items_.empty() && releaseAt < items_.back().releaseAtMs) {
      releaseAt = items_.back().releaseAtMs;
    }
    queuedBytes_ += bytes;
    items_.push_back(Entry{releaseAt, bytes, std::move(item)});
    return true;
  }

  template <typename Fn> void flushReady(std::uint64_t nowMs, Fn &&onReady) {
    while (!items_.empty() && items_.front().releaseAtMs <= nowMs) {
      auto entry = std::move(items_.front());
      items_.pop_front();
      queuedBytes_ -= entry.bytes;
      onReady(std::move(entry.item));
    }
  }

  void clear() noexcept {
    items_.clear();
    queuedBytes_ = 0;
  }

private:
  struct Entry {
    std::uint64_t releaseAtMs = 0;
    std::size_t bytes = 0;
    T item;
  };

  std::deque<Entry> items_;
  std::size_t queuedBytes_ = 0;
};

struct MultiplayerLaunchConfig {
  // Pre-serialized UTF-8 game.json payload supplied by EditorController.
  QByteArray documentBytes;
  // Optional directory containing document-relative assets (e.g. stage_->pinnedRoot()).
  // When non-empty, the staged multiplayer document is written beside those assets so
  // game-server and external players resolve relative asset paths identically to single-player.
  QString assetRootDirectory;
  // Shared opaque RAII pin from GameAssetStage keeping staged host-mode asset leases
  // valid until all child processes exit (matches D30 of host-interface-native.md).
  std::shared_ptr<const void> assetPin;
  // Local player count: must be 2 or 4.
  int playerCount = 2;
  ImpairmentProfile impairment = ImpairmentProfile::None;
  // Optional explicit executable overrides (empty resolves beside editor binary).
  QString serverExecutable;
  QString playerExecutable;
  QStringList playerExtraArguments;
  // When true and playerExecutable is non-empty, spawns one child process per player slot
  // instead of in-process MultiplayerClient connections.
  bool spawnPlayerProcesses = false;
  // When false (default), childEnvironment is applied unconditionally even when empty,
  // preventing accidental inheritance of parent process secrets.
  bool inheritParentEnvironment = false;
  // Sanitized environment for child processes (no API keys or secrets).
  QProcessEnvironment childEnvironment;
  std::uint32_t seed = 1;
};

struct PlayerSessionDiagnostics {
  int slotIndex = 0;
  std::uint32_t playerId = 0;
  std::uint16_t spawnSlot = 0;
  QString controlledEntityId;
  bool connected = false;
  bool joined = false;
  std::uint32_t authoritativeTick = 0;
  double rttMs = 0.0;
  double downstreamKibPerSec = 0.0;
  double lastCorrectionMeters = 0.0;
  double maxCorrectionMeters = 0.0;
  std::uint64_t bytesReceived = 0;
  qint64 childPid = 0;

  bool operator==(const PlayerSessionDiagnostics &) const = default;
};

struct MultiplayerDiagnostics {
  bool running = false;
  int requestedPlayers = 0;
  int connectedPlayers = 0;
  std::uint16_t loopbackPort = 0;
  qint64 serverPid = 0;
  std::uint32_t authoritativeTick = 0;
  std::uint32_t matchEpoch = 0;
  double avgRttMs = 0.0;
  double totalDownstreamKibPerSec = 0.0;
  double lastCorrectionMeters = 0.0;
  double maxCorrectionMeters = 0.0;
  ImpairmentProfile impairment = ImpairmentProfile::None;
  QString tempDirectory;
  QString lastError;
  std::vector<PlayerSessionDiagnostics> players;

  bool operator==(const MultiplayerDiagnostics &) const = default;
};

// Host-side orchestrator for local 2-player and 4-player multiplayer sessions launched
// from the game editor.
//
// Ownership:
//   - Owned uniquely by EditorController via std::unique_ptr<EditorMultiplayerHost>.
//   - Owns game-server QProcess, optional player child QProcesses, in-process
//     MultiplayerClient/ImpairedTransport sessions, retiring process batches, and
//     temporary session files/folders exclusively via std::unique_ptr / RAII.
// Thread affinity:
//   - Qt GUI thread only (driven asynchronously by QTimer and QProcess signals on
//     the GUI event loop without blocking waits).
// Lifetime:
//   - Destructor invokes stop() followed by a bounded parallel synchronous cleanup
//     fallback so no child processes or temporary files outlive the host.
class EditorMultiplayerHost final : public QObject {
  Q_OBJECT

public:
  static constexpr qsizetype kMaxServerStdoutBufferBytes = 64 * 1024;
  static constexpr qsizetype kMaxDiagnosticTailBytes = 16 * 1024;

  explicit EditorMultiplayerHost(QObject *parent = nullptr);
  ~EditorMultiplayerHost() override;

  EditorMultiplayerHost(const EditorMultiplayerHost &) = delete;
  EditorMultiplayerHost &operator=(const EditorMultiplayerHost &) = delete;

  static ImpairmentProfileSpec profileSpec(ImpairmentProfile profile) noexcept;
  static ImpairmentProfile parseProfileName(const QString &name) noexcept;
  static QStringList availableProfileNames();
  static QString resolveServerExecutable(const QString &appDir);

  bool launch(const MultiplayerLaunchConfig &config);
  void stop();

  [[nodiscard]] bool isRunning() const noexcept {
    return lifecycleState_ == SessionLifecycleState::Starting ||
           lifecycleState_ == SessionLifecycleState::Running;
  }
  [[nodiscard]] bool isStarting() const noexcept {
    return lifecycleState_ == SessionLifecycleState::Starting;
  }
  [[nodiscard]] bool hasActiveResources() const noexcept;
  [[nodiscard]] ImpairmentProfile impairmentProfile() const noexcept { return impairment_; }
  [[nodiscard]] QString impairmentProfileName() const;
  void setImpairmentProfile(ImpairmentProfile profile);
  void setImpairmentProfileName(const QString &name);

  // Returns a const reference to the GUI-thread diagnostics snapshot without copying.
  [[nodiscard]] const MultiplayerDiagnostics &diagnostics() const noexcept {
    return cachedDiagnostics_;
  }

  // Submits a local movement/jump input for one connected player slot (for tests/editor probes).
  bool submitPlayerInput(int slotIndex, const std::array<float, 3> &move, bool jump = false);

  // Deterministically simulates a player process crash (sends SIGKILL/kill to a spawned child
  // player process if present, or triggers a fatal player slot fault) to verify full host cleanup.
  bool simulatePlayerCrash(int slotIndex);

  [[nodiscard]] std::size_t activeChildProcessCount() const noexcept;
  [[nodiscard]] std::size_t activeConnectionCount() const noexcept;
  [[nodiscard]] QString lastTempDirectoryPath() const { return lastTempDirPath_; }
  [[nodiscard]] QString lastStagedDocumentPath() const { return lastStagedDocPath_; }
  [[nodiscard]] qsizetype serverStdoutBufferSize() const noexcept {
    return serverStdoutBuffer_.size();
  }
  [[nodiscard]] qsizetype serverStderrTailSize() const noexcept {
    return serverStderrTail_.size();
  }

signals:
  void stateChanged();
  void sessionStarted(int playerCount, int loopbackPort);
  void diagnosticsUpdated();
  void impairmentProfileChanged();
  void sessionError(const QString &message);
  void playerCrashed(int slotIndex, int exitCode);

private:
  enum class SessionLifecycleState : std::uint8_t {
    Idle = 0,
    Starting = 1,
    Running = 2,
  };

  struct PlayerSlot;
  struct RetiringBatch;
  struct ServerReadyInfo {
    std::uint16_t port = 0;
    std::string buildIdentity;
    std::string documentDigest;
    std::string assetManifestDigest;
  };

  void pollTick();
  bool refreshDiagnostics(std::uint64_t nowMs);
  void handleServerStdout();
  void handleServerStderr();
  void handleServerError();
  void handleServerStartupTimeout();
  void completeStartup(const ServerReadyInfo &readyInfo);
  void handleServerExited(int exitCode, int exitStatus);
  void handlePlayerProcessError(int slotIndex);
  void handlePlayerProcessExited(int slotIndex, int exitCode, int exitStatus);
  void retireCurrentSessionAsync(bool clearError);
  void checkRetiringBatchComplete(std::uint64_t batchId);
  void killRetiringBatch(std::uint64_t batchId);
  void finalizeRetiringSynchronously() noexcept;
  void failActiveSession(const QString &message);
  static bool parseReadyLine(const QString &line, ServerReadyInfo &out);
  void parseTelemetryLine(const QString &line);
  static std::uint64_t monotonicNowMs() noexcept;

  QTimer pollTimer_;
  QTimer startupTimeoutTimer_;
  SessionLifecycleState lifecycleState_ = SessionLifecycleState::Idle;
  bool stopping_ = false;
  bool externalPlayerMode_ = false;
  int requestedPlayers_ = 0;
  ImpairmentProfile impairment_ = ImpairmentProfile::None;
  std::uint16_t loopbackPort_ = 0;
  std::uint32_t serverTelemetryTick_ = 0;
  std::uint32_t serverActivePlayers_ = 0;
  std::uint32_t serverActivePeers_ = 0;
  std::uint64_t serverBytesSent_ = 0;
  std::uint64_t prevServerBytesSent_ = 0;
  std::uint64_t prevServerBandwidthSampleMs_ = 0;
  double externalDownstreamKibPerSec_ = 0.0;
  std::uint64_t lastPollMs_ = 0;
  QString tempDirPath_;
  QString stagedDocumentPath_;
  QString workingDir_;
  QString lastTempDirPath_;
  QString lastStagedDocPath_;
  QString lastError_;
  QByteArray serverStdoutBuffer_;
  QByteArray serverStderrTail_;
  // Shared opaque RAII pin from GameAssetStage keeping staged host-mode asset leases alive.
  std::shared_ptr<const void> assetPin_;
  MultiplayerLaunchConfig activeLaunchConfig_;

  std::unique_ptr<QProcess> serverProcess_;
  std::vector<std::unique_ptr<PlayerSlot>> players_;
  std::uint64_t nextRetiringBatchId_ = 1;
  std::vector<std::unique_ptr<RetiringBatch>> retiringBatches_;
  MultiplayerDiagnostics cachedDiagnostics_;
};

} // namespace nodetool::game
