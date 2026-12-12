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
#include <QVariantList>
#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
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

struct MultiplayerLaunchConfig {
  // Pre-serialized UTF-8 game.json payload supplied by EditorController.
  QByteArray documentBytes;
  // Local player count: must be 2 or 4.
  int playerCount = 2;
  ImpairmentProfile impairment = ImpairmentProfile::None;
  // Optional explicit executable overrides (empty resolves beside editor binary).
  QString serverExecutable;
  QString playerExecutable;
  QStringList playerExtraArguments;
  // When true and playerExecutable is non-empty, spawns one child process per player slot.
  bool spawnPlayerProcesses = false;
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
};

// Host-side orchestrator for local 2-player and 4-player multiplayer sessions launched
// from the game editor.
//
// Ownership:
//   - Owned uniquely by EditorController via std::unique_ptr<EditorMultiplayerHost>.
//   - Owns game-server QProcess, optional player child QProcesses, in-process
//     MultiplayerClient/ImpairedTransport sessions, and its temporary session folder
//     exclusively via std::unique_ptr / RAII.
// Thread affinity:
//   - Qt GUI thread only (driven by QTimer and QProcess signals on the GUI event loop).
// Lifetime:
//   - Destructor invokes stop(), synchronously releasing all child processes, network
//     connections, and temporary files before returning.
class EditorMultiplayerHost final : public QObject {
  Q_OBJECT

public:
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

  bool isRunning() const noexcept { return running_; }
  ImpairmentProfile impairmentProfile() const noexcept { return impairment_; }
  QString impairmentProfileName() const;
  void setImpairmentProfile(ImpairmentProfile profile);
  void setImpairmentProfileName(const QString &name);

  MultiplayerDiagnostics diagnostics() const;
  QVariantList playerDiagnosticsList() const;

  // Submits a local movement/jump input for one connected player slot (for tests/editor probes).
  bool submitPlayerInput(int slotIndex, const std::array<float, 3> &move, bool jump = false);

  // Deterministically simulates a player process crash (sends SIGKILL/kill to a spawned child
  // player process if present, or triggers a fatal player slot fault) to verify full host cleanup.
  bool simulatePlayerCrash(int slotIndex);

  std::size_t activeChildProcessCount() const noexcept;
  std::size_t activeConnectionCount() const noexcept;
  QString lastTempDirectoryPath() const { return lastTempDirPath_; }

signals:
  void stateChanged();
  void diagnosticsUpdated();
  void impairmentProfileChanged();
  void sessionError(const QString &message);
  void playerCrashed(int slotIndex, int exitCode);

private:
  struct PlayerSlot;
  struct ServerReadyInfo {
    std::uint16_t port = 0;
    std::string buildIdentity;
    std::string documentDigest;
    std::string assetManifestDigest;
  };

  void pollTick();
  void refreshDiagnostics(std::uint64_t nowMs);
  void handleServerStdout();
  void handleServerExited(int exitCode, int exitStatus);
  void handlePlayerProcessExited(int slotIndex, int exitCode, int exitStatus);
  void terminateAndWaitProcess(std::unique_ptr<QProcess> &process) noexcept;
  void cleanupAllResources(bool clearError);
  static bool parseReadyLine(const QString &line, ServerReadyInfo &out);
  void parseTelemetryLine(const QString &line);
  static std::uint64_t monotonicNowMs() noexcept;

  QTimer pollTimer_;
  bool running_ = false;
  bool stopping_ = false;
  int requestedPlayers_ = 0;
  ImpairmentProfile impairment_ = ImpairmentProfile::None;
  std::uint16_t loopbackPort_ = 0;
  std::uint32_t serverTelemetryTick_ = 0;
  std::uint64_t serverBytesSent_ = 0;
  std::uint64_t lastPollMs_ = 0;
  QString tempDirPath_;
  QString lastTempDirPath_;
  QString lastError_;
  QByteArray serverStdoutBuffer_;

  std::unique_ptr<QProcess> serverProcess_;
  std::vector<std::unique_ptr<PlayerSlot>> players_;
  MultiplayerDiagnostics cachedDiagnostics_;
};

} // namespace nodetool::game
