#pragma once
// Thread affinity: simulation / host coordinator thread (single owning thread
// drives lifecycle, fixed-step advanceFrame, Session, and Metal presentation;
// input() and audio() are internally mutex-guarded for UIKit and AVAudioSession
// callbacks).

#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include "core/Session.h"
#include "platform/ios/IosAudioSession.h"
#include "platform/ios/IosInputAdapter.h"
#include "platform/ios/IosMetalHost.h"
#include "platform/ios/IosPlatformTypes.h"

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game::platform::ios {

inline constexpr double kFixedStepSeconds = 1.0 / 60.0;
inline constexpr std::size_t kMaxSavePayloadBytes = 16384;
inline constexpr std::size_t kDefaultMaxAssetBytes = 64 * 1024 * 1024;

// --- Bundled Asset Loader ---

// Thread affinity: read-only after construction (thread-safe for concurrent reads
// when backed by immutable bundle files or immutable memory maps).
class IBundledAssetLoader {
public:
  virtual ~IBundledAssetLoader() = default;
  virtual bool exists(std::string_view relativePath) const = 0;
  virtual std::vector<std::uint8_t> readBytes(std::string_view relativePath) const = 0;
  virtual std::string readText(std::string_view relativePath) const = 0;
};

// Validates relative bundle paths (rejects empty paths, absolute paths, "..",
// backslashes, and NUL bytes).
bool isSafeBundleRelativePath(std::string_view relativePath) noexcept;

// Thread affinity: read-only filesystem accessor under an immutable bundle root.
class FilesystemAssetLoader final : public IBundledAssetLoader {
public:
  explicit FilesystemAssetLoader(std::filesystem::path bundleRoot,
                                 std::size_t maxAssetBytes = kDefaultMaxAssetBytes);

  bool exists(std::string_view relativePath) const override;
  std::vector<std::uint8_t> readBytes(std::string_view relativePath) const override;
  std::string readText(std::string_view relativePath) const override;

  const std::filesystem::path &bundleRoot() const noexcept { return bundleRoot_; }

private:
  std::filesystem::path resolveSafePath(std::string_view relativePath) const;

  std::filesystem::path bundleRoot_;
  std::size_t maxAssetBytes_ = kDefaultMaxAssetBytes;
};

// Thread affinity: host thread only (in-memory bundle for deterministic tests).
class MemoryAssetLoader final : public IBundledAssetLoader {
public:
  explicit MemoryAssetLoader(std::size_t maxAssetBytes = kDefaultMaxAssetBytes);

  void addBytes(std::string relativePath, std::vector<std::uint8_t> data);
  void addText(std::string relativePath, std::string text);

  bool exists(std::string_view relativePath) const override;
  std::vector<std::uint8_t> readBytes(std::string_view relativePath) const override;
  std::string readText(std::string_view relativePath) const override;

private:
  std::size_t maxAssetBytes_ = kDefaultMaxAssetBytes;
  std::map<std::string, std::vector<std::uint8_t>, std::less<>> files_;
};

// --- Local Save Storage Adapter ---

// Thread affinity: host thread only (bounded synchronous local slot persistence).
class ISaveStorage {
public:
  virtual ~ISaveStorage() = default;
  virtual void save(std::string_view scope, std::string_view slot,
                    std::string_view payload) = 0;
  virtual std::optional<std::string> load(std::string_view scope,
                                          std::string_view slot) const = 0;
  virtual bool remove(std::string_view scope, std::string_view slot) = 0;
};

bool isValidSaveScope(std::string_view scope) noexcept;
bool isValidSaveSlot(std::string_view slot) noexcept;

// Thread affinity: host thread only (atomic write-temp-rename in app storage dir).
class FilesystemSaveStorage final : public ISaveStorage {
public:
  explicit FilesystemSaveStorage(std::filesystem::path storageRoot,
                                 std::size_t maxPayloadBytes = kMaxSavePayloadBytes);

  void save(std::string_view scope, std::string_view slot, std::string_view payload) override;
  std::optional<std::string> load(std::string_view scope, std::string_view slot) const override;
  bool remove(std::string_view scope, std::string_view slot) override;

  const std::filesystem::path &storageRoot() const noexcept { return storageRoot_; }

private:
  std::filesystem::path slotFilePath(std::string_view scope, std::string_view slot) const;

  std::filesystem::path storageRoot_;
  std::size_t maxPayloadBytes_ = kMaxSavePayloadBytes;
};

// Thread affinity: host thread only (in-memory save store for tests).
class MemorySaveStorage final : public ISaveStorage {
public:
  explicit MemorySaveStorage(std::size_t maxPayloadBytes = kMaxSavePayloadBytes);

  void save(std::string_view scope, std::string_view slot, std::string_view payload) override;
  std::optional<std::string> load(std::string_view scope, std::string_view slot) const override;
  bool remove(std::string_view scope, std::string_view slot) override;

private:
  std::size_t maxPayloadBytes_ = kMaxSavePayloadBytes;
  std::map<std::pair<std::string, std::string>, std::string> slots_;
};

// --- Multiplayer Transport Hook & Host Configuration ---

struct MultiplayerTransportHook {
  std::function<void(const PlayerInputFrame &)> sendInput;
  std::function<void(std::uint32_t matchEpoch)> requestStateResync;
  std::function<void()> onSuspended;
  std::function<void()> onResumed;
};

struct IosPlatformConfig {
  double fixedStepSeconds = kFixedStepSeconds;
  double maxFrameDeltaSeconds = 0.25;
  std::uint32_t maxTicksPerFrame = 4;
  TouchInputConfig inputConfig;
  AudioStreamCallbacks audioCallbacks;
};

struct FrameStepResult {
  std::uint32_t ticksExecuted = 0;
  bool presented = false;
  bool skippedSuspended = false;
  bool awaitingSurfaceRebuild = false;
  bool awaitingMultiplayerResync = false;
  std::uint64_t currentTick = 0;

  bool operator==(const FrameStepResult &) const = default;
};

struct LifecycleStatus {
  bool suspended = false;
  bool documentLoaded = false;
  bool is2D = false;
  bool multiplayerEnabled = false;
  bool needsSurfaceRebuild = false;
  bool needsMultiplayerResync = false;
  bool audioActive = false;
  std::uint64_t suspendCount = 0;
  std::uint64_t resumeCount = 0;
  std::uint64_t multiplayerResyncRequests = 0;
  std::uint64_t totalTicksSimulated = 0;
  double accumulatorSeconds = 0.0;
  std::uint32_t matchEpoch = 1;
  ViewportMetrics viewport;

  bool operator==(const LifecycleStatus &) const = default;
};

// Thread affinity: simulation / host coordinator thread.
class IosPlatformAdapter {
public:
  IosPlatformAdapter(std::unique_ptr<IBundledAssetLoader> assetLoader,
                     std::unique_ptr<ISaveStorage> saveStorage,
                     IosPlatformConfig config = {});
  ~IosPlatformAdapter();

  IosPlatformAdapter(const IosPlatformAdapter &) = delete;
  IosPlatformAdapter &operator=(const IosPlatformAdapter &) = delete;

  // Document loading (offline Session).
  void loadDocument(schema::NativeGameDocument document, std::uint32_t seed = 1);
  void loadDocumentText(std::string_view documentJsonText, std::uint32_t seed = 1);
  void loadBundledDocument(std::string_view relativePath, std::uint32_t seed = 1);
  void unloadDocument();

  // Multiplayer transport hook binding.
  void configureMultiplayer(bool enabled, PlayerId localPlayerId, std::uint32_t matchEpoch,
                            MultiplayerTransportHook hook = {});
  void acknowledgeMultiplayerResync(std::uint32_t matchEpoch);
  void receiveAuthoritativeFrame(schema::NativeFrame frame, std::uint32_t matchEpoch);

  // Lifecycle transitions (UIKit applicationWillResignActive / DidEnterBackground /
  // WillEnterForeground / DidBecomeActive).
  void onSuspend();
  void onResume(bool allowRestoreAudio = true);
  bool rebuildSurface();

  // Viewport, safe-area insets, and orientation updates.
  void updateViewport(const ViewportMetrics &viewport);

  // Advances fixed 60 Hz simulation accumulator (with clamp) and presents if active.
  // While suspended, executes 0 ticks and never accumulates suspended time.
  FrameStepResult advanceFrame(double deltaSeconds);

  // Local save queue helpers.
  void saveSlot(std::string_view scope, std::string_view slot, std::string_view payload);
  std::optional<std::string> loadSlot(std::string_view scope, std::string_view slot) const;
  void queueLoadedSave(LoadedSaveEntry entry);

  // Bundled asset access.
  std::vector<std::uint8_t> loadBundledAsset(std::string_view relativePath) const;

  // Subsystem accessors (non-owning references bounded by adapter lifetime).
  IosInputAdapter &input() noexcept { return input_; }
  const IosInputAdapter &input() const noexcept { return input_; }
  IosAudioSession &audio() noexcept { return audio_; }
  const IosAudioSession &audio() const noexcept { return audio_; }
  IosMetalHost &metal() noexcept { return metal_; }
  const IosMetalHost &metal() const noexcept { return metal_; }

  Session *session() noexcept { return session_.get(); }
  const Session *session() const noexcept { return session_.get(); }
  const std::optional<schema::NativeFrame> &latestFrame() const noexcept { return latestFrame_; }

  LifecycleStatus status() const;

private:
  std::uint64_t currentFrameTick() const noexcept;

  IosPlatformConfig config_;
  std::unique_ptr<IBundledAssetLoader> assetLoader_;
  std::unique_ptr<ISaveStorage> saveStorage_;
  IosInputAdapter input_;
  IosAudioSession audio_;
  IosMetalHost metal_;

  std::unique_ptr<Session> session_;
  std::optional<schema::NativeFrame> latestFrame_;
  std::vector<LoadedSaveEntry> pendingLoadedSaves_;
  bool is2D_ = false;

  bool suspended_ = false;
  double stepAccumulatorSeconds_ = 0.0;
  std::uint64_t suspendCount_ = 0;
  std::uint64_t resumeCount_ = 0;
  std::uint64_t totalTicksSimulated_ = 0;
  ViewportMetrics viewport_;

  bool multiplayerEnabled_ = false;
  PlayerId localPlayerId_ = kNoPlayerId;
  std::uint32_t matchEpoch_ = 1;
  bool needsMultiplayerResync_ = false;
  std::uint64_t multiplayerResyncRequests_ = 0;
  MultiplayerTransportHook transport_;
};

} // namespace nodetool::game::platform::ios
