#include "platform/android/AndroidPlatformAdapter.h"

#include "core/Error.h"
#include "document/Document.h"
#include <algorithm>
#include <cmath>
#include <fstream>
#include <limits>
#include <utility>

#ifdef __ANDROID__
#include <android/asset_manager.h>
#endif

namespace nodetool::game::platform::android {

namespace {

constexpr double kNanosecondsPerSecond = 1'000'000'000.0;

#ifdef __ANDROID__
struct ScopedAAssetDeleter {
  void operator()(AAsset *asset) const noexcept {
    if (asset != nullptr) {
      AAsset_close(asset);
    }
  }
};
using ScopedAAsset = std::unique_ptr<AAsset, ScopedAAssetDeleter>;
#endif

} // namespace

bool isSafeRelativePath(std::string_view relativePath) noexcept {
  if (relativePath.empty() || relativePath.size() > 1024) {
    return false;
  }
  if (relativePath.front() == '/' || relativePath.front() == '\\') {
    return false;
  }
  std::size_t segmentStart = 0;
  for (std::size_t i = 0; i <= relativePath.size(); ++i) {
    if (i < relativePath.size()) {
      const char ch = relativePath[i];
      if (ch == '\0' || ch == '\\' || ch == ':') {
        return false;
      }
      if (ch != '/') {
        continue;
      }
    }
    const std::string_view segment = relativePath.substr(segmentStart, i - segmentStart);
    if (segment.empty() || segment == "." || segment == "..") {
      return false;
    }
    segmentStart = i + 1;
  }
  return true;
}

std::string IAssetReader::readText(std::string_view relativePath, std::size_t maxBytes) const {
  const auto bytes = readBytes(relativePath, maxBytes);
  return std::string(reinterpret_cast<const char *>(bytes.data()), bytes.size());
}

MemoryAssetReader::MemoryAssetReader(std::map<std::string, std::vector<std::uint8_t>> files) {
  for (auto &[key, value] : files) {
    files_.emplace(std::move(key), std::move(value));
  }
}

MemoryAssetReader MemoryAssetReader::fromStrings(std::map<std::string, std::string> textFiles) {
  std::map<std::string, std::vector<std::uint8_t>> raw;
  for (const auto &[key, value] : textFiles) {
    raw.emplace(key, std::vector<std::uint8_t>(value.begin(), value.end()));
  }
  return MemoryAssetReader(std::move(raw));
}

bool MemoryAssetReader::exists(std::string_view relativePath) const {
  if (!isSafeRelativePath(relativePath)) {
    return false;
  }
  return files_.find(relativePath) != files_.end();
}

std::vector<std::uint8_t> MemoryAssetReader::readBytes(std::string_view relativePath,
                                                       std::size_t maxBytes) const {
  if (!isSafeRelativePath(relativePath)) {
    throw Error("invalid_path", "Asset path rejected as unsafe", std::string(relativePath));
  }
  const auto it = files_.find(relativePath);
  if (it == files_.end()) {
    throw Error("asset_not_found", "Bundled asset not found", std::string(relativePath));
  }
  if (it->second.size() > maxBytes) {
    throw Error("resource_limit", "Bundled asset exceeds size budget", std::string(relativePath));
  }
  return it->second;
}

FilesystemAssetReader::FilesystemAssetReader(std::filesystem::path rootDir)
    : rootDir_(std::move(rootDir)) {}

std::filesystem::path FilesystemAssetReader::resolveSafe(std::string_view relativePath) const {
  if (!isSafeRelativePath(relativePath)) {
    throw Error("invalid_path", "Asset path rejected as unsafe", std::string(relativePath));
  }
  return rootDir_ / std::filesystem::path(relativePath);
}

bool FilesystemAssetReader::exists(std::string_view relativePath) const {
  if (!isSafeRelativePath(relativePath)) {
    return false;
  }
  std::error_code ec;
  return std::filesystem::is_regular_file(rootDir_ / std::filesystem::path(relativePath), ec);
}

std::vector<std::uint8_t> FilesystemAssetReader::readBytes(std::string_view relativePath,
                                                           std::size_t maxBytes) const {
  const auto fullPath = resolveSafe(relativePath);
  std::error_code ec;
  if (!std::filesystem::is_regular_file(fullPath, ec)) {
    throw Error("asset_not_found", "Asset file does not exist", std::string(relativePath));
  }
  const auto fileSize = std::filesystem::file_size(fullPath, ec);
  if (ec) {
    throw Error("io_error", "Unable to stat asset file", std::string(relativePath));
  }
  if (fileSize > maxBytes) {
    throw Error("resource_limit", "Asset file exceeds size budget", std::string(relativePath));
  }
  std::ifstream stream(fullPath, std::ios::binary);
  if (!stream) {
    throw Error("io_error", "Unable to open asset file", std::string(relativePath));
  }
  std::vector<std::uint8_t> out(static_cast<std::size_t>(fileSize));
  if (!out.empty()) {
    stream.read(reinterpret_cast<char *>(out.data()), static_cast<std::streamsize>(out.size()));
    if (!stream || static_cast<std::size_t>(stream.gcount()) != out.size()) {
      throw Error("io_error", "Truncated asset read", std::string(relativePath));
    }
  }
  return out;
}

#ifdef __ANDROID__
AndroidAssetManagerReader::AndroidAssetManagerReader(AAssetManager *assetManager) noexcept
    : assetManager_(assetManager) {}

bool AndroidAssetManagerReader::exists(std::string_view relativePath) const {
  if (assetManager_ == nullptr || !isSafeRelativePath(relativePath)) {
    return false;
  }
  const std::string pathStr(relativePath);
  ScopedAAsset asset(AAssetManager_open(assetManager_, pathStr.c_str(), AASSET_MODE_UNKNOWN));
  return asset != nullptr;
}

std::vector<std::uint8_t> AndroidAssetManagerReader::readBytes(std::string_view relativePath,
                                                               std::size_t maxBytes) const {
  if (assetManager_ == nullptr) {
    throw Error("asset_unavailable", "Android AAssetManager is not attached");
  }
  if (!isSafeRelativePath(relativePath)) {
    throw Error("invalid_path", "Asset path rejected as unsafe", std::string(relativePath));
  }
  const std::string pathStr(relativePath);
  ScopedAAsset asset(AAssetManager_open(assetManager_, pathStr.c_str(), AASSET_MODE_BUFFER));
  if (!asset) {
    throw Error("asset_not_found", "Bundled Android asset not found", pathStr);
  }
  const off64_t length = AAsset_getLength64(asset.get());
  if (length < 0 || static_cast<std::uint64_t>(length) > maxBytes) {
    throw Error("resource_limit", "Bundled Android asset exceeds size budget", pathStr);
  }
  std::vector<std::uint8_t> out(static_cast<std::size_t>(length));
  std::size_t offset = 0;
  while (offset < out.size()) {
    const int n = AAsset_read(asset.get(), out.data() + offset, out.size() - offset);
    if (n <= 0) {
      throw Error("io_error", "Short read from Android AAssetManager", pathStr);
    }
    offset += static_cast<std::size_t>(n);
  }
  return out;
}
#endif

AndroidPlatformAdapter::AndroidPlatformAdapter(
    AndroidPlatformConfig config, std::unique_ptr<IAssetReader> assetReader,
    AndroidAudioAdapter::StreamFactory audioStreamFactory,
    AndroidAudioAdapter::FocusRequestCallback audioFocusCallback,
    AndroidGraphicsHost::SurfaceFactory graphicsSurfaceFactory)
    : config_(std::move(config)),
      audio_(config_.audioSampleRate, std::move(audioStreamFactory), std::move(audioFocusCallback)),
      graphics_(config_.gpuCapabilities, std::move(graphicsSurfaceFactory)),
      assetReader_(std::move(assetReader)) {
  if (!std::isfinite(config_.fixedStepSeconds) || config_.fixedStepSeconds <= 0.0) {
    config_.fixedStepSeconds = 1.0 / 60.0;
  }
  if (!std::isfinite(config_.maxFrameDeltaSeconds) || config_.maxFrameDeltaSeconds <= 0.0) {
    config_.maxFrameDeltaSeconds = 0.1;
  }
  if (config_.maxTicksPerFrame == 0) {
    config_.maxTicksPerFrame = 4;
  }
}

AndroidPlatformAdapter::~AndroidPlatformAdapter() { onDestroy(); }

void AndroidPlatformAdapter::loadDocument(schema::NativeGameDocument document) {
  std::optional<schema::NativeGameTouchControls> touchConfig;
  bool docIs2D = false;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document)) {
    touchConfig = doc3d->touchControls;
    docIs2D = false;
  } else if (std::holds_alternative<schema::NativeGame2dDocument>(document)) {
    docIs2D = true;
  }

  auto newSession = std::make_unique<Session>(std::move(document), config_.simulationSeed);
  schema::NativeFrame initialFrame = newSession->frameTyped();
  const auto inspection = newSession->inspectTyped();
  const std::uint32_t epoch = newSession->matchEpoch();

  {
    std::scoped_lock lock(stateMutex_);
    session_ = std::move(newSession);
    is2D_ = docIs2D;
    stepAccumulator_ = 0.0;
    lastFrameTimestampNs_.reset();
    latestFrame_ = initialFrame;
    input_.configureFromDocument(touchConfig);
    input_.clearAll();
    graphics_.clearPendingFrames();
    graphics_.publishFrame(inspection.tick, inspection.generation, epoch, std::move(initialFrame));
    audio_.setPlaybackWanted(true);
  }
}

void AndroidPlatformAdapter::loadDocumentText(std::string_view documentJsonText) {
  auto doc = parseDocumentText(documentJsonText);
  loadDocument(std::move(doc));
}

void AndroidPlatformAdapter::loadDocumentFromAsset(std::string_view relativeAssetPath) {
  std::shared_ptr<IAssetReader> reader = assetReader();
  if (!reader) {
    throw Error("asset_unavailable", "No asset reader configured on AndroidPlatformAdapter");
  }
  const std::string text = reader->readText(relativeAssetPath);
  loadDocumentText(text);
}

void AndroidPlatformAdapter::setAssetReader(std::unique_ptr<IAssetReader> reader) {
  std::scoped_lock lock(stateMutex_);
  assetReader_ = std::shared_ptr<IAssetReader>(std::move(reader));
}

std::shared_ptr<IAssetReader> AndroidPlatformAdapter::assetReader() const noexcept {
  std::scoped_lock lock(stateMutex_);
  return assetReader_;
}

std::vector<std::uint8_t> AndroidPlatformAdapter::readBundledAsset(std::string_view relativePath,
                                                                   std::size_t maxBytes) const {
  std::shared_ptr<IAssetReader> reader = assetReader();
  if (!reader) {
    throw Error("asset_unavailable", "No asset reader configured on AndroidPlatformAdapter");
  }
  return reader->readBytes(relativePath, maxBytes);
}

std::filesystem::path
AndroidPlatformAdapter::resolveInternalFilePath(std::string_view relativePath) const {
  if (!isSafeRelativePath(relativePath)) {
    throw Error("invalid_path", "Internal storage path rejected as unsafe",
                std::string(relativePath));
  }
  if (config_.storagePaths.internalFilesDir.empty()) {
    throw Error("storage_unconfigured", "Internal files directory is not configured");
  }
  return config_.storagePaths.internalFilesDir / std::filesystem::path(relativePath);
}

std::filesystem::path
AndroidPlatformAdapter::resolveCacheFilePath(std::string_view relativePath) const {
  if (!isSafeRelativePath(relativePath)) {
    throw Error("invalid_path", "Cache path rejected as unsafe", std::string(relativePath));
  }
  if (config_.storagePaths.cacheDir.empty()) {
    throw Error("storage_unconfigured", "Cache directory is not configured");
  }
  return config_.storagePaths.cacheDir / std::filesystem::path(relativePath);
}

void AndroidPlatformAdapter::waitForOtherThreadDispatchLocked(std::unique_lock<std::mutex> &lock) {
  const auto selfId = std::this_thread::get_id();
  dispatchCv_.wait(lock, [&]() {
    return activeDispatchDepth_ == 0 || dispatchThreadId_ == selfId;
  });
}

void AndroidPlatformAdapter::beginMultiplayerDispatchLocked() noexcept {
  if (activeDispatchDepth_ == 0) {
    dispatchThreadId_ = std::this_thread::get_id();
  }
  ++activeDispatchDepth_;
}

void AndroidPlatformAdapter::endMultiplayerDispatch() noexcept {
  std::scoped_lock lock(stateMutex_);
  if (activeDispatchDepth_ > 0) {
    --activeDispatchDepth_;
    if (activeDispatchDepth_ == 0) {
      dispatchThreadId_ = std::thread::id{};
      dispatchCv_.notify_all();
    }
  }
}

bool AndroidPlatformAdapter::isDispatchGenerationValid(std::uint64_t generation) const {
  std::scoped_lock lock(stateMutex_);
  return lifecycle_ == LifecycleState::Running && mode_ == RuntimeMode::Multiplayer &&
         transportGeneration_ == generation;
}

void AndroidPlatformAdapter::setOfflineMode() {
  std::unique_lock lock(stateMutex_);
  mode_ = RuntimeMode::Offline;
  localPlayerId_ = kNoPlayerId;
  ++transportGeneration_;
  multiplayerResyncRequired_ = false;
  stepAccumulator_ = 0.0;
  lastFrameTimestampNs_.reset();
  waitForOtherThreadDispatchLocked(lock);
  multiplayerHooks_ = MultiplayerTransportHooks{};
}

void AndroidPlatformAdapter::setMultiplayerMode(PlayerId localPlayerId,
                                                MultiplayerTransportHooks hooks) {
  std::unique_lock lock(stateMutex_);
  ++transportGeneration_;
  waitForOtherThreadDispatchLocked(lock);
  mode_ = RuntimeMode::Multiplayer;
  localPlayerId_ = localPlayerId;
  multiplayerHooks_ = std::move(hooks);
  multiplayerResyncRequired_ = false;
  input_.resetSequence(1);
  stepAccumulator_ = 0.0;
  lastFrameTimestampNs_.reset();
}

bool AndroidPlatformAdapter::consumeMultiplayerResyncRequest() {
  std::scoped_lock lock(stateMutex_);
  const bool wasRequired = multiplayerResyncRequired_;
  multiplayerResyncRequired_ = false;
  return wasRequired;
}

void AndroidPlatformAdapter::onStart() {
  std::scoped_lock lock(stateMutex_);
  if (lifecycle_ == LifecycleState::Destroyed) {
    return;
  }
  // Preserve suspendedSinceLastResume_ across Stopped -> Started -> Resumed so a full
  // Android background cycle still triggers multiplayer resync in onResume().
  lifecycle_ = LifecycleState::Started;
}

void AndroidPlatformAdapter::onResume(bool audioFocusGranted) {
  std::function<void()> resyncCallback;
  bool enteredDispatch = false;
  {
    std::unique_lock lock(stateMutex_);
    if (lifecycle_ == LifecycleState::Destroyed) {
      return;
    }
    const bool wasSuspended = suspendedSinceLastResume_ ||
                              lifecycle_ == LifecycleState::Paused ||
                              lifecycle_ == LifecycleState::Stopped;
    suspendedSinceLastResume_ = false;
    lifecycle_ = LifecycleState::Running;
    // Never carry any residual or suspended time across resume.
    stepAccumulator_ = 0.0;
    lastFrameTimestampNs_.reset();
    ++resumeCount_;

    graphics_.onResume();
    audio_.onResume(audioFocusGranted);

    const std::uint64_t resumeGeneration = transportGeneration_;
    if (mode_ == RuntimeMode::Multiplayer && wasSuspended) {
      multiplayerResyncRequired_ = true;
      resyncCallback = multiplayerHooks_.onResyncRequested;
    }
    if (resyncCallback) {
      waitForOtherThreadDispatchLocked(lock);
      if (lifecycle_ == LifecycleState::Running && mode_ == RuntimeMode::Multiplayer &&
          transportGeneration_ == resumeGeneration) {
        beginMultiplayerDispatchLocked();
        enteredDispatch = true;
      } else {
        resyncCallback = {};
      }
    }
  }
  DispatchScopeGuard guard(*this, enteredDispatch);
  if (resyncCallback) {
    resyncCallback();
  }
}

void AndroidPlatformAdapter::onPause() {
  std::function<void()> suspendCallback;
  bool enteredDispatch = false;
  {
    std::unique_lock lock(stateMutex_);
    if (lifecycle_ == LifecycleState::Destroyed) {
      return;
    }
    const bool alreadySuspended =
        lifecycle_ == LifecycleState::Paused || lifecycle_ == LifecycleState::Stopped;
    lifecycle_ = LifecycleState::Paused;
    suspendedSinceLastResume_ = true;
    ++transportGeneration_;
    // Immediately clear all input, pause offline time, release audio focus, and stop presenting.
    input_.clearAll();
    stepAccumulator_ = 0.0;
    lastFrameTimestampNs_.reset();
    audio_.onSuspend();
    graphics_.onSuspend();
    if (!alreadySuspended) {
      ++suspendCount_;
      if (mode_ == RuntimeMode::Multiplayer) {
        suspendCallback = multiplayerHooks_.onSuspended;
      }
    }
    waitForOtherThreadDispatchLocked(lock);
    if (lifecycle_ == LifecycleState::Destroyed) {
      suspendCallback = {};
    } else if (suspendCallback) {
      beginMultiplayerDispatchLocked();
      enteredDispatch = true;
    }
  }
  DispatchScopeGuard guard(*this, enteredDispatch);
  if (suspendCallback) {
    suspendCallback();
  }
}

void AndroidPlatformAdapter::onStop() {
  std::function<void()> suspendCallback;
  bool enteredDispatch = false;
  {
    std::unique_lock lock(stateMutex_);
    if (lifecycle_ == LifecycleState::Destroyed) {
      return;
    }
    const bool alreadySuspended =
        lifecycle_ == LifecycleState::Paused || lifecycle_ == LifecycleState::Stopped;
    lifecycle_ = LifecycleState::Stopped;
    suspendedSinceLastResume_ = true;
    ++transportGeneration_;
    input_.clearAll();
    stepAccumulator_ = 0.0;
    lastFrameTimestampNs_.reset();
    audio_.onSuspend();
    graphics_.onSuspend();
    if (!alreadySuspended) {
      ++suspendCount_;
      if (mode_ == RuntimeMode::Multiplayer) {
        suspendCallback = multiplayerHooks_.onSuspended;
      }
    }
    waitForOtherThreadDispatchLocked(lock);
    if (lifecycle_ == LifecycleState::Destroyed) {
      suspendCallback = {};
    } else if (suspendCallback) {
      beginMultiplayerDispatchLocked();
      enteredDispatch = true;
    }
  }
  DispatchScopeGuard guard(*this, enteredDispatch);
  if (suspendCallback) {
    suspendCallback();
  }
}

void AndroidPlatformAdapter::onDestroy() {
  std::unique_lock lock(stateMutex_);
  if (lifecycle_ == LifecycleState::Destroyed) {
    return;
  }
  lifecycle_ = LifecycleState::Destroyed;
  suspendedSinceLastResume_ = false;
  ++transportGeneration_;
  input_.clearAll();
  stepAccumulator_ = 0.0;
  lastFrameTimestampNs_.reset();
  audio_.onSuspend();
  graphics_.onSurfaceDestroyed();
  waitForOtherThreadDispatchLocked(lock);
  multiplayerHooks_ = MultiplayerTransportHooks{};
  session_.reset();
  latestFrame_.reset();
}

void AndroidPlatformAdapter::updateInputViewportLocked(const SurfaceDescriptor &descriptor) {
  ViewportLayout layout;
  layout.widthPx = descriptor.widthPx;
  layout.heightPx = descriptor.heightPx;
  layout.density = descriptor.density;
  layout.safeArea = descriptor.safeArea;
  input_.setViewport(layout);
}

bool AndroidPlatformAdapter::onSurfaceCreated(NativeWindowHandle window,
                                              const SurfaceDescriptor &descriptor) {
  std::scoped_lock lock(stateMutex_);
  updateInputViewportLocked(descriptor);
  return graphics_.onSurfaceCreated(std::move(window), descriptor);
}

bool AndroidPlatformAdapter::onSurfaceChanged(const SurfaceDescriptor &descriptor) {
  std::scoped_lock lock(stateMutex_);
  updateInputViewportLocked(descriptor);
  return graphics_.onSurfaceChanged(descriptor);
}

void AndroidPlatformAdapter::onSurfaceDestroyed() {
  std::scoped_lock lock(stateMutex_);
  // Clear held touches and pending frames immediately when the native surface disappears.
  input_.clearAll();
  stepAccumulator_ = 0.0;
  lastFrameTimestampNs_.reset();
  graphics_.onSurfaceDestroyed();
}

void AndroidPlatformAdapter::onSafeAreaChanged(const schema::NativeGameUiFrameInsets &insets,
                                               DisplayOrientation orientation) {
  std::scoped_lock lock(stateMutex_);
  graphics_.onSafeAreaChanged(insets, orientation);
  const auto gState = graphics_.state();
  updateInputViewportLocked(gState.descriptor);
}

bool AndroidPlatformAdapter::onSwapchainOutOfDate() {
  std::scoped_lock lock(stateMutex_);
  return graphics_.onSwapchainOutOfDate();
}

void AndroidPlatformAdapter::onMemoryTrim(int androidTrimLevel) {
  std::scoped_lock lock(stateMutex_);
  (void)androidTrimLevel;
  ++memoryTrimCount_;
  graphics_.clearPendingFrames();
}

void AndroidPlatformAdapter::onTouchEvent(TouchAction action, std::int32_t pointerId, double xPx,
                                          double yPx) {
  input_.onTouchEvent(action, pointerId, xPx, yPx);
}

void AndroidPlatformAdapter::onKeyEvent(std::int32_t androidKeyCode, bool pressed) {
  input_.onKeyEvent(androidKeyCode, pressed);
}

void AndroidPlatformAdapter::onGamepadAxes(const GamepadAxes &axes) {
  input_.onGamepadAxes(axes);
}

void AndroidPlatformAdapter::onGamepadDisconnected() {
  input_.onGamepadDisconnected();
}

void AndroidPlatformAdapter::setActionState(const std::string &action, bool pressed) {
  input_.setActionState(action, pressed);
}

void AndroidPlatformAdapter::onAudioFocusChanged(AudioFocusChange change) {
  audio_.onAudioFocusChanged(change);
}

void AndroidPlatformAdapter::dispatchMultiplayerOutsideLock(PendingMultiplayerDispatch &dispatch) {
  if (dispatch.onPumpTransport) {
    if (!isDispatchGenerationValid(dispatch.generation)) {
      return;
    }
    dispatch.onPumpTransport(dispatch.pumpDeltaSeconds);
  }
  if (dispatch.onLocalInputFrame) {
    for (const auto &frame : dispatch.outboundFrames) {
      if (!isDispatchGenerationValid(dispatch.generation)) {
        return;
      }
      dispatch.onLocalInputFrame(frame);
    }
  }
}

StepFrameResult AndroidPlatformAdapter::stepFrameLocked(double deltaSeconds,
                                                        PendingMultiplayerDispatch &dispatch) {
  StepFrameResult result;
  result.multiplayerResyncPending = multiplayerResyncRequired_;

  if (lifecycle_ != LifecycleState::Running) {
    // Strictly pause offline time and presentation while suspended; never accumulate time.
    result.suspended = true;
    result.presentOutcome = PresentOutcome::SkippedSuspended;
    result.remainingAccumulatorSeconds = 0.0;
    stepAccumulator_ = 0.0;
    return result;
  }

  double clampedDt = 0.0;
  if (std::isfinite(deltaSeconds) && deltaSeconds > 0.0) {
    clampedDt = std::min(deltaSeconds, config_.maxFrameDeltaSeconds);
  }
  result.clampedDeltaSeconds = clampedDt;

  if (mode_ == RuntimeMode::Multiplayer) {
    dispatch.onPumpTransport = multiplayerHooks_.onPumpTransport;
    dispatch.pumpDeltaSeconds = clampedDt;
    dispatch.onLocalInputFrame = multiplayerHooks_.onLocalInputFrame;
  }

  stepAccumulator_ += clampedDt;
  std::uint32_t ticks = 0;

  while (stepAccumulator_ + 1e-9 >= config_.fixedStepSeconds && ticks < config_.maxTicksPerFrame) {
    stepAccumulator_ = std::max(0.0, stepAccumulator_ - config_.fixedStepSeconds);

    if (mode_ == RuntimeMode::Offline) {
      if (session_) {
        const TickInput tickInput = input_.consumeTickInput(is2D_);
        schema::NativeFrame frame = session_->stepTyped(tickInput);
        const auto inspection = session_->inspectTyped();
        const std::uint32_t epoch = session_->matchEpoch();
        latestFrame_ = frame;
        graphics_.publishFrame(inspection.tick, inspection.generation, epoch, std::move(frame));
        ++simulatedTicks_;
        ++ticks;
      } else {
        break;
      }
    } else {
      const PlayerInputFrame playerInput = input_.consumePlayerInputFrame(localPlayerId_, is2D_);
      if (dispatch.onLocalInputFrame) {
        dispatch.outboundFrames.push_back(playerInput);
      }
      ++simulatedTicks_;
      ++ticks;
    }
  }

  // If we hit the tick cap, drop excess residual time rather than letting backlog grow unbounded.
  if (ticks >= config_.maxTicksPerFrame && stepAccumulator_ > config_.fixedStepSeconds) {
    stepAccumulator_ = 0.0;
  }

  result.ticksSimulated = ticks;
  result.remainingAccumulatorSeconds = stepAccumulator_;
  result.presentOutcome = graphics_.presentLatestFrame();
  result.multiplayerResyncPending = multiplayerResyncRequired_;
  return result;
}

StepFrameResult AndroidPlatformAdapter::stepFrame(double deltaSeconds) {
  PendingMultiplayerDispatch dispatch;
  StepFrameResult result;
  bool enteredDispatch = false;
  {
    std::unique_lock lock(stateMutex_);
    if (lifecycle_ == LifecycleState::Running && mode_ == RuntimeMode::Multiplayer) {
      waitForOtherThreadDispatchLocked(lock);
    }
    result = stepFrameLocked(deltaSeconds, dispatch);
    if (dispatch.hasCallbacks()) {
      dispatch.generation = transportGeneration_;
      beginMultiplayerDispatchLocked();
      enteredDispatch = true;
    }
  }
  DispatchScopeGuard guard(*this, enteredDispatch);
  if (enteredDispatch) {
    dispatchMultiplayerOutsideLock(dispatch);
  }
  return result;
}

StepFrameResult AndroidPlatformAdapter::stepFrameAtTimestampNs(std::int64_t frameTimeNs) {
  PendingMultiplayerDispatch dispatch;
  StepFrameResult result;
  bool enteredDispatch = false;
  {
    std::unique_lock lock(stateMutex_);
    if (lifecycle_ == LifecycleState::Running && mode_ == RuntimeMode::Multiplayer) {
      waitForOtherThreadDispatchLocked(lock);
    }
    if (lifecycle_ != LifecycleState::Running) {
      lastFrameTimestampNs_.reset();
      result = stepFrameLocked(0.0, dispatch);
    } else if (!lastFrameTimestampNs_.has_value()) {
      lastFrameTimestampNs_ = frameTimeNs;
      // First Choreographer callback after start/resume establishes the baseline timestamp
      // without synthesizing a large delta across the suspended interval.
      result = stepFrameLocked(0.0, dispatch);
    } else {
      const std::int64_t diffNs = frameTimeNs - *lastFrameTimestampNs_;
      lastFrameTimestampNs_ = frameTimeNs;
      const double deltaSeconds =
          diffNs > 0 ? static_cast<double>(diffNs) / kNanosecondsPerSecond : 0.0;
      result = stepFrameLocked(deltaSeconds, dispatch);
    }
    if (dispatch.hasCallbacks()) {
      dispatch.generation = transportGeneration_;
      beginMultiplayerDispatchLocked();
      enteredDispatch = true;
    }
  }
  DispatchScopeGuard guard(*this, enteredDispatch);
  if (enteredDispatch) {
    dispatchMultiplayerOutsideLock(dispatch);
  }
  return result;
}

AndroidPlatformSnapshot AndroidPlatformAdapter::snapshot() const {
  std::scoped_lock lock(stateMutex_);
  AndroidPlatformSnapshot out;
  out.lifecycle = lifecycle_;
  out.mode = mode_;
  out.sessionLoaded = session_ != nullptr;
  out.is2D = is2D_;
  out.simulatedTicks = simulatedTicks_;
  if (session_) {
    out.sessionGeneration = session_->generation();
    out.matchEpoch = session_->matchEpoch();
  }
  out.stepAccumulatorSeconds = stepAccumulator_;
  out.multiplayerResyncRequired = multiplayerResyncRequired_;
  out.resumeCount = resumeCount_;
  out.suspendCount = suspendCount_;
  out.input = input_.snapshot();
  out.audio = audio_.state();
  out.graphics = graphics_.state();
  return out;
}

std::optional<schema::NativeFrame> AndroidPlatformAdapter::latestFrame() const {
  std::scoped_lock lock(stateMutex_);
  return latestFrame_;
}

std::optional<SessionInspection> AndroidPlatformAdapter::inspectSession() const {
  std::scoped_lock lock(stateMutex_);
  if (!session_) {
    return std::nullopt;
  }
  return session_->inspectTyped();
}

std::int64_t
AndroidHostRegistry::registerHost(std::unique_ptr<AndroidPlatformAdapter> adapter) {
  if (!adapter) {
    return 0;
  }
  std::scoped_lock lock(mutex_);
  if (handles_.size() >= kMaxHosts) {
    return 0;
  }
  const std::int64_t handle = nextHandle_++;
  if (nextHandle_ <= 0) {
    nextHandle_ = 1;
  }
  // Convert unique_ptr into shared_ptr inside the registry (see header comment for rationale).
  std::shared_ptr<AndroidPlatformAdapter> shared(std::move(adapter));
  handles_.emplace(handle, std::move(shared));
  return handle;
}

std::shared_ptr<AndroidPlatformAdapter> AndroidHostRegistry::acquire(std::int64_t handle) const {
  if (handle <= 0) {
    return nullptr;
  }
  std::scoped_lock lock(mutex_);
  const auto it = handles_.find(handle);
  if (it == handles_.end()) {
    return nullptr;
  }
  return it->second;
}

bool AndroidHostRegistry::destroy(std::int64_t handle) {
  std::shared_ptr<AndroidPlatformAdapter> removed;
  {
    std::scoped_lock lock(mutex_);
    const auto it = handles_.find(handle);
    if (it == handles_.end()) {
      return false;
    }
    removed = std::move(it->second);
    handles_.erase(it);
  }
  if (removed) {
    removed->onDestroy();
  }
  return true;
}

void AndroidHostRegistry::clearAll() {
  std::vector<std::shared_ptr<AndroidPlatformAdapter>> toDestroy;
  {
    std::scoped_lock lock(mutex_);
    toDestroy.reserve(handles_.size());
    for (auto &[id, ptr] : handles_) {
      (void)id;
      toDestroy.push_back(std::move(ptr));
    }
    handles_.clear();
  }
  for (auto &host : toDestroy) {
    if (host) {
      host->onDestroy();
    }
  }
}

std::size_t AndroidHostRegistry::size() const {
  std::scoped_lock lock(mutex_);
  return handles_.size();
}

} // namespace nodetool::game::platform::android
