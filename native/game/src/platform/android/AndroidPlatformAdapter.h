#pragma once
// Thread affinity: thread-safe. Public lifecycle, input, surface, audio, and
// frame-stepping entry points synchronize via `stateMutex_` (for lifecycle,
// session, and accumulator) while AndroidInputAdapter, AndroidAudioAdapter, and
// AndroidGraphicsHost maintain their own internal locks. Never lock a child
// adapter before acquiring `stateMutex_` to prevent lock-order inversions.

#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include "core/Session.h"
#include "platform/android/AndroidAudioAdapter.h"
#include "platform/android/AndroidGraphicsHost.h"
#include "platform/android/AndroidInputAdapter.h"
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <vector>

#ifdef __ANDROID__
struct AAssetManager;
#endif

namespace nodetool::game::platform::android {

inline constexpr std::size_t kDefaultMaxAssetBytes = std::size_t{64} * 1024 * 1024;

enum class LifecycleState : std::uint8_t {
  Created = 0,
  Started = 1,
  Running = 2,
  Paused = 3,
  Stopped = 4,
  Destroyed = 5,
};

enum class RuntimeMode : std::uint8_t {
  Offline = 0,
  Multiplayer = 1,
};

// Validates a packaged asset or internal storage relative path.
// Rejects empty paths, absolute paths, NUL bytes, backslashes, and `..` segments.
bool isSafeRelativePath(std::string_view relativePath) noexcept;

// Abstract packaged asset reader. Implemented with AAssetManager on Android
// and FilesystemAssetReader / MemoryAssetReader on host.
// Thread affinity: implementations must be thread-safe for concurrent read-only access.
class IAssetReader {
public:
  virtual ~IAssetReader() = default;
  virtual bool exists(std::string_view relativePath) const = 0;
  virtual std::vector<std::uint8_t>
  readBytes(std::string_view relativePath,
            std::size_t maxBytes = kDefaultMaxAssetBytes) const = 0;
  std::string readText(std::string_view relativePath,
                       std::size_t maxBytes = kDefaultMaxAssetBytes) const;
};

// Portable in-memory asset reader for host tests and embedded fixtures.
// Thread affinity: immutable after construction (thread-safe reads).
class MemoryAssetReader final : public IAssetReader {
public:
  explicit MemoryAssetReader(std::map<std::string, std::vector<std::uint8_t>> files);
  static MemoryAssetReader fromStrings(std::map<std::string, std::string> textFiles);

  bool exists(std::string_view relativePath) const override;
  std::vector<std::uint8_t> readBytes(std::string_view relativePath,
                                      std::size_t maxBytes = kDefaultMaxAssetBytes) const override;

private:
  std::map<std::string, std::vector<std::uint8_t>, std::less<>> files_;
};

// Portable filesystem-backed asset reader for host tests and unpacked bundles.
// Thread affinity: immutable root path (thread-safe concurrent reads).
class FilesystemAssetReader final : public IAssetReader {
public:
  explicit FilesystemAssetReader(std::filesystem::path rootDir);

  bool exists(std::string_view relativePath) const override;
  std::vector<std::uint8_t> readBytes(std::string_view relativePath,
                                      std::size_t maxBytes = kDefaultMaxAssetBytes) const override;

private:
  std::filesystem::path resolveSafe(std::string_view relativePath) const;
  std::filesystem::path rootDir_;
};

#ifdef __ANDROID__
// Android APK/AAB packaged asset reader backed by NDK AAssetManager.
// Thread affinity: AAssetManager_open is thread-safe per NDK contract; the
// non-owning AAssetManager* must outlive this reader (pinned via JNI GlobalRef).
class AndroidAssetManagerReader final : public IAssetReader {
public:
  explicit AndroidAssetManagerReader(AAssetManager *assetManager) noexcept;

  bool exists(std::string_view relativePath) const override;
  std::vector<std::uint8_t> readBytes(std::string_view relativePath,
                                      std::size_t maxBytes = kDefaultMaxAssetBytes) const override;

private:
  AAssetManager *assetManager_ = nullptr; // Non-owning; kept alive by caller's JNI GlobalRef.
};
#endif

struct AndroidStoragePaths {
  std::filesystem::path internalFilesDir;
  std::filesystem::path cacheDir;
};

struct MultiplayerTransportHooks {
  // Invoked on each fixed 60 Hz step when running in Multiplayer mode.
  std::function<void(const PlayerInputFrame &)> onLocalInputFrame;
  // Invoked once per frame pump so the client transport can poll sockets & apply snapshots.
  std::function<void(double elapsedSeconds)> onPumpTransport;
  // Invoked when the app pauses/stops so the client halts stale input submission.
  std::function<void()> onSuspended;
  // Invoked when the app resumes and requires a fresh authoritative baseline/state resync.
  std::function<void()> onResyncRequested;
};

struct AndroidPlatformConfig {
  AndroidGpuCapabilities gpuCapabilities{};
  AndroidStoragePaths storagePaths{};
  std::uint32_t audioSampleRate = 48000;
  double fixedStepSeconds = 1.0 / 60.0;
  double maxFrameDeltaSeconds = 0.1;
  std::uint32_t maxTicksPerFrame = 4;
  std::uint32_t simulationSeed = 1;
};

struct StepFrameResult {
  std::uint32_t ticksSimulated = 0;
  double clampedDeltaSeconds = 0.0;
  double remainingAccumulatorSeconds = 0.0;
  PresentOutcome presentOutcome = PresentOutcome::SkippedNoFrame;
  bool suspended = false;
  bool multiplayerResyncPending = false;
};

struct AndroidPlatformSnapshot {
  LifecycleState lifecycle = LifecycleState::Created;
  RuntimeMode mode = RuntimeMode::Offline;
  bool sessionLoaded = false;
  bool is2D = false;
  std::uint64_t simulatedTicks = 0;
  std::uint64_t sessionGeneration = 0;
  std::uint32_t matchEpoch = 1;
  double stepAccumulatorSeconds = 0.0;
  bool multiplayerResyncRequired = false;
  std::uint64_t resumeCount = 0;
  std::uint64_t suspendCount = 0;
  InputAdapterSnapshot input{};
  AndroidAudioState audio{};
  AndroidGraphicsState graphics{};
};

// Thread affinity: thread-safe (synchronized via `stateMutex_` plus child adapter mutexes).
class AndroidPlatformAdapter {
public:
  explicit AndroidPlatformAdapter(
      AndroidPlatformConfig config = {},
      std::unique_ptr<IAssetReader> assetReader = {},
      AndroidAudioAdapter::StreamFactory audioStreamFactory = {},
      AndroidAudioAdapter::FocusRequestCallback audioFocusCallback = {},
      AndroidGraphicsHost::SurfaceFactory graphicsSurfaceFactory = {});
  ~AndroidPlatformAdapter();

  AndroidPlatformAdapter(const AndroidPlatformAdapter &) = delete;
  AndroidPlatformAdapter &operator=(const AndroidPlatformAdapter &) = delete;

  // Document & asset loading (100% JSON-free boundary using Document.h parseDocumentText).
  void loadDocument(schema::NativeGameDocument document);
  void loadDocumentText(std::string_view documentJsonText);
  void loadDocumentFromAsset(std::string_view relativeAssetPath);

  void setAssetReader(std::unique_ptr<IAssetReader> reader);
  // Returns a shared ownership snapshot so callers remain safe if setAssetReader()
  // replaces the reader concurrently on another thread.
  std::shared_ptr<IAssetReader> assetReader() const noexcept;
  std::vector<std::uint8_t> readBundledAsset(std::string_view relativePath,
                                             std::size_t maxBytes = kDefaultMaxAssetBytes) const;

  // Safe internal storage path resolution (rejects traversal outside app sandbox).
  std::filesystem::path resolveInternalFilePath(std::string_view relativePath) const;
  std::filesystem::path resolveCacheFilePath(std::string_view relativePath) const;

  // Offline vs Multiplayer transport hook configuration.
  void setOfflineMode();
  void setMultiplayerMode(PlayerId localPlayerId, MultiplayerTransportHooks hooks);
  bool consumeMultiplayerResyncRequest();

  // Android Activity & SurfaceHolder lifecycle entry points.
  void onStart();
  void onResume(bool audioFocusGranted = true);
  void onPause();
  void onStop();
  void onDestroy();

  bool onSurfaceCreated(NativeWindowHandle window, const SurfaceDescriptor &descriptor);
  bool onSurfaceChanged(const SurfaceDescriptor &descriptor);
  void onSurfaceDestroyed();
  void onSafeAreaChanged(const schema::NativeGameUiFrameInsets &insets,
                         DisplayOrientation orientation);
  bool onSwapchainOutOfDate();
  void onMemoryTrim(int androidTrimLevel);

  // Android input & audio focus pass-through entry points.
  void onTouchEvent(TouchAction action, std::int32_t pointerId, double xPx, double yPx);
  void onKeyEvent(std::int32_t androidKeyCode, bool pressed);
  void onGamepadAxes(const GamepadAxes &axes);
  void onGamepadDisconnected();
  void setActionState(const std::string &action, bool pressed);
  void onAudioFocusChanged(AudioFocusChange change);

  // Fixed-timestep simulation & presentation pump.
  StepFrameResult stepFrame(double deltaSeconds);
  // Choreographer-compatible nanosecond timestamp entry point (immune to suspend clock jumps).
  StepFrameResult stepFrameAtTimestampNs(std::int64_t frameTimeNs);

  // Inspection & child accessors.
  AndroidPlatformSnapshot snapshot() const;
  std::optional<schema::NativeFrame> latestFrame() const;
  std::optional<SessionInspection> inspectSession() const;
  const GraphicsBackendSelection &graphicsBackendSelection() const noexcept {
    return graphics_.backendSelection();
  }

  AndroidInputAdapter &input() noexcept { return input_; }
  AndroidAudioAdapter &audio() noexcept { return audio_; }
  AndroidGraphicsHost &graphics() noexcept { return graphics_; }

private:
  struct PendingMultiplayerDispatch {
    std::uint64_t generation = 0;
    std::function<void(double)> onPumpTransport;
    double pumpDeltaSeconds = 0.0;
    std::function<void(const PlayerInputFrame &)> onLocalInputFrame;
    std::vector<PlayerInputFrame> outboundFrames;

    bool hasCallbacks() const noexcept {
      return static_cast<bool>(onPumpTransport) ||
             (static_cast<bool>(onLocalInputFrame) && !outboundFrames.empty());
    }
  };

  class DispatchScopeGuard {
  public:
    DispatchScopeGuard(AndroidPlatformAdapter &self, bool active) noexcept
        : self_(self), active_(active) {}
    ~DispatchScopeGuard() {
      if (active_) {
        self_.endMultiplayerDispatch();
      }
    }
    DispatchScopeGuard(const DispatchScopeGuard &) = delete;
    DispatchScopeGuard &operator=(const DispatchScopeGuard &) = delete;

  private:
    AndroidPlatformAdapter &self_;
    bool active_ = false;
  };

  void waitForOtherThreadDispatchLocked(std::unique_lock<std::mutex> &lock);
  void beginMultiplayerDispatchLocked() noexcept;
  void endMultiplayerDispatch() noexcept;
  bool isDispatchGenerationValid(std::uint64_t generation) const;
  void dispatchMultiplayerOutsideLock(PendingMultiplayerDispatch &dispatch);
  void updateInputViewportLocked(const SurfaceDescriptor &descriptor);
  StepFrameResult stepFrameLocked(double deltaSeconds, PendingMultiplayerDispatch &dispatch);

  AndroidPlatformConfig config_;
  AndroidInputAdapter input_;
  AndroidAudioAdapter audio_;
  AndroidGraphicsHost graphics_;

  mutable std::mutex stateMutex_; // Guards lifecycle, session, accumulator, hooks, dispatch state, and assetReader_.
  std::condition_variable dispatchCv_;
  std::size_t activeDispatchDepth_ = 0;
  std::thread::id dispatchThreadId_{};
  std::uint64_t transportGeneration_ = 0;
  // std::shared_ptr is required so callers holding a snapshot from assetReader() or executing
  // asset I/O outside stateMutex_ remain valid if setAssetReader() swaps the reader concurrently.
  std::shared_ptr<IAssetReader> assetReader_;
  LifecycleState lifecycle_ = LifecycleState::Created;
  RuntimeMode mode_ = RuntimeMode::Offline;
  PlayerId localPlayerId_ = kNoPlayerId;
  MultiplayerTransportHooks multiplayerHooks_{};
  bool suspendedSinceLastResume_ = false;
  bool multiplayerResyncRequired_ = false;

  std::unique_ptr<Session> session_;
  bool is2D_ = false;
  std::optional<schema::NativeFrame> latestFrame_;

  double stepAccumulator_ = 0.0;
  std::optional<std::int64_t> lastFrameTimestampNs_;
  std::uint64_t simulatedTicks_ = 0;
  std::uint64_t resumeCount_ = 0;
  std::uint64_t suspendCount_ = 0;
  std::uint64_t memoryTrimCount_ = 0;
};

// Explicit RAII ownership handle registry for JNI (and host tests).
// Zero naked `new`/`delete`; validates handles and prevents UAF if Kotlin
// invokes a method concurrently with or after nativeDestroy.
// Thread affinity: thread-safe (synchronized via `mutex_`).
class AndroidHostRegistry {
public:
  static constexpr std::size_t kMaxHosts = 16;

  AndroidHostRegistry() = default;
  ~AndroidHostRegistry() = default;

  AndroidHostRegistry(const AndroidHostRegistry &) = delete;
  AndroidHostRegistry &operator=(const AndroidHostRegistry &) = delete;

  // Inserts ownership of `adapter` and returns a non-zero opaque handle, or 0 if full/null.
  std::int64_t registerHost(std::unique_ptr<AndroidPlatformAdapter> adapter);

  // std::shared_ptr is required here so an in-flight JNI call on the UI or render
  // thread keeps the host alive if nativeDestroy removes it concurrently on another thread.
  std::shared_ptr<AndroidPlatformAdapter> acquire(std::int64_t handle) const;

  bool destroy(std::int64_t handle);
  void clearAll();
  std::size_t size() const;

private:
  mutable std::mutex mutex_; // Guards handles_ and nextHandle_.
  std::unordered_map<std::int64_t, std::shared_ptr<AndroidPlatformAdapter>> handles_;
  std::int64_t nextHandle_ = 1;
};

} // namespace nodetool::game::platform::android
