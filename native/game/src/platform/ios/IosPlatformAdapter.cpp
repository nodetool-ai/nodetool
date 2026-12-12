#include "platform/ios/IosPlatformAdapter.h"

#include "core/Error.h"
#include "document/Document.h"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <iterator>
#include <utility>

namespace nodetool::game::platform::ios {
namespace {

bool isAsciiAlnum(char ch) noexcept {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
}

} // namespace

bool isSafeBundleRelativePath(std::string_view relativePath) noexcept {
  if (relativePath.empty() || relativePath.size() > 512) {
    return false;
  }
  if (relativePath.front() == '/' || relativePath.front() == '\\') {
    return false;
  }
  std::size_t start = 0;
  while (start < relativePath.size()) {
    std::size_t slash = relativePath.find('/', start);
    if (slash == std::string_view::npos) {
      slash = relativePath.size();
    }
    const std::string_view segment = relativePath.substr(start, slash - start);
    if (segment.empty() || segment == "." || segment == "..") {
      return false;
    }
    for (char ch : segment) {
      if (ch == '\0' || ch == '\\' || ch == ':') {
        return false;
      }
    }
    if (slash == relativePath.size()) {
      break;
    }
    start = slash + 1;
  }
  return true;
}

bool isValidSaveScope(std::string_view scope) noexcept {
  return scope == "progress" || scope == "settings";
}

bool isValidSaveSlot(std::string_view slot) noexcept {
  if (slot.empty() || slot.size() > 64) {
    return false;
  }
  if (slot == "." || slot == "..") {
    return false;
  }
  for (char ch : slot) {
    if (!isAsciiAlnum(ch) && ch != '_' && ch != '-' && ch != '.') {
      return false;
    }
  }
  return true;
}

// --- FilesystemAssetLoader ---

FilesystemAssetLoader::FilesystemAssetLoader(std::filesystem::path bundleRoot,
                                             std::size_t maxAssetBytes)
    : bundleRoot_(std::move(bundleRoot)), maxAssetBytes_(maxAssetBytes) {}

std::filesystem::path
FilesystemAssetLoader::resolveSafePath(std::string_view relativePath) const {
  if (!isSafeBundleRelativePath(relativePath)) {
    throw Error("validation_error", "Invalid bundled asset path", std::string(relativePath));
  }
  return bundleRoot_ / std::filesystem::path(relativePath);
}

bool FilesystemAssetLoader::exists(std::string_view relativePath) const {
  if (!isSafeBundleRelativePath(relativePath)) {
    return false;
  }
  std::error_code ec;
  return std::filesystem::is_regular_file(bundleRoot_ / std::filesystem::path(relativePath), ec);
}

std::vector<std::uint8_t> FilesystemAssetLoader::readBytes(std::string_view relativePath) const {
  const std::filesystem::path fullPath = resolveSafePath(relativePath);
  std::error_code ec;
  if (!std::filesystem::is_regular_file(fullPath, ec)) {
    throw Error("not_found", "Bundled asset not found", std::string(relativePath));
  }
  const std::uintmax_t fileSize = std::filesystem::file_size(fullPath, ec);
  if (ec) {
    throw Error("io_error", "Failed to stat bundled asset", std::string(relativePath));
  }
  if (fileSize > maxAssetBytes_) {
    throw Error("resource_limit", "Bundled asset exceeds size limit", std::string(relativePath));
  }
  std::ifstream input(fullPath, std::ios::binary);
  if (!input.is_open()) {
    throw Error("io_error", "Failed to open bundled asset", std::string(relativePath));
  }
  std::vector<std::uint8_t> bytes(static_cast<std::size_t>(fileSize));
  if (fileSize > 0) {
    input.read(reinterpret_cast<char *>(bytes.data()), static_cast<std::streamsize>(fileSize));
    if (!input) {
      throw Error("io_error", "Failed to read bundled asset", std::string(relativePath));
    }
  }
  return bytes;
}

std::string FilesystemAssetLoader::readText(std::string_view relativePath) const {
  const std::vector<std::uint8_t> bytes = readBytes(relativePath);
  return std::string(reinterpret_cast<const char *>(bytes.data()), bytes.size());
}

// --- MemoryAssetLoader ---

MemoryAssetLoader::MemoryAssetLoader(std::size_t maxAssetBytes)
    : maxAssetBytes_(maxAssetBytes) {}

void MemoryAssetLoader::addBytes(std::string relativePath, std::vector<std::uint8_t> data) {
  if (!isSafeBundleRelativePath(relativePath)) {
    throw Error("validation_error", "Invalid bundled asset path", relativePath);
  }
  if (data.size() > maxAssetBytes_) {
    throw Error("resource_limit", "Bundled asset exceeds size limit", relativePath);
  }
  files_[std::move(relativePath)] = std::move(data);
}

void MemoryAssetLoader::addText(std::string relativePath, std::string text) {
  std::vector<std::uint8_t> bytes(text.begin(), text.end());
  addBytes(std::move(relativePath), std::move(bytes));
}

bool MemoryAssetLoader::exists(std::string_view relativePath) const {
  if (!isSafeBundleRelativePath(relativePath)) {
    return false;
  }
  return files_.find(relativePath) != files_.end();
}

std::vector<std::uint8_t> MemoryAssetLoader::readBytes(std::string_view relativePath) const {
  if (!isSafeBundleRelativePath(relativePath)) {
    throw Error("validation_error", "Invalid bundled asset path", std::string(relativePath));
  }
  const auto it = files_.find(relativePath);
  if (it == files_.end()) {
    throw Error("not_found", "Bundled asset not found", std::string(relativePath));
  }
  return it->second;
}

std::string MemoryAssetLoader::readText(std::string_view relativePath) const {
  const std::vector<std::uint8_t> bytes = readBytes(relativePath);
  return std::string(reinterpret_cast<const char *>(bytes.data()), bytes.size());
}

// --- FilesystemSaveStorage ---

FilesystemSaveStorage::FilesystemSaveStorage(std::filesystem::path storageRoot,
                                             std::size_t maxPayloadBytes)
    : storageRoot_(std::move(storageRoot)), maxPayloadBytes_(maxPayloadBytes) {}

std::filesystem::path FilesystemSaveStorage::slotFilePath(std::string_view scope,
                                                          std::string_view slot) const {
  if (!isValidSaveScope(scope)) {
    throw Error("validation_error", "Invalid save scope", std::string(scope));
  }
  if (!isValidSaveSlot(slot)) {
    throw Error("validation_error", "Invalid save slot", std::string(slot));
  }
  return storageRoot_ / std::string(scope) / (std::string(slot) + ".save");
}

void FilesystemSaveStorage::save(std::string_view scope, std::string_view slot,
                                 std::string_view payload) {
  if (payload.size() > maxPayloadBytes_) {
    throw Error("resource_limit", "Save payload exceeds 16 KiB limit", std::string(slot));
  }
  const std::filesystem::path finalPath = slotFilePath(scope, slot);
  std::error_code ec;
  std::filesystem::create_directories(finalPath.parent_path(), ec);
  if (ec) {
    throw Error("io_error", "Failed to create save directory", finalPath.parent_path().string());
  }
  const std::filesystem::path tempPath = finalPath.string() + ".tmp";
  {
    std::ofstream output(tempPath, std::ios::binary | std::ios::trunc);
    if (!output.is_open()) {
      throw Error("io_error", "Failed to open temporary save file", tempPath.string());
    }
    output.write(payload.data(), static_cast<std::streamsize>(payload.size()));
    output.flush();
    if (!output) {
      throw Error("io_error", "Failed to write temporary save file", tempPath.string());
    }
  }
  std::filesystem::rename(tempPath, finalPath, ec);
  if (ec) {
    std::filesystem::remove(tempPath, ec);
    throw Error("io_error", "Failed to commit save file atomically", finalPath.string());
  }
}

std::optional<std::string> FilesystemSaveStorage::load(std::string_view scope,
                                                       std::string_view slot) const {
  const std::filesystem::path finalPath = slotFilePath(scope, slot);
  std::error_code ec;
  if (!std::filesystem::is_regular_file(finalPath, ec)) {
    return std::nullopt;
  }
  const std::uintmax_t fileSize = std::filesystem::file_size(finalPath, ec);
  if (ec || fileSize > maxPayloadBytes_) {
    throw Error("resource_limit", "Stored save payload exceeds size limit", std::string(slot));
  }
  std::ifstream input(finalPath, std::ios::binary);
  if (!input.is_open()) {
    throw Error("io_error", "Failed to open save file", finalPath.string());
  }
  std::string content(static_cast<std::size_t>(fileSize), '\0');
  if (fileSize > 0) {
    input.read(content.data(), static_cast<std::streamsize>(fileSize));
    if (!input) {
      throw Error("io_error", "Failed to read save file", finalPath.string());
    }
  }
  return content;
}

bool FilesystemSaveStorage::remove(std::string_view scope, std::string_view slot) {
  const std::filesystem::path finalPath = slotFilePath(scope, slot);
  std::error_code ec;
  return std::filesystem::remove(finalPath, ec);
}

// --- MemorySaveStorage ---

MemorySaveStorage::MemorySaveStorage(std::size_t maxPayloadBytes)
    : maxPayloadBytes_(maxPayloadBytes) {}

void MemorySaveStorage::save(std::string_view scope, std::string_view slot,
                             std::string_view payload) {
  if (!isValidSaveScope(scope)) {
    throw Error("validation_error", "Invalid save scope", std::string(scope));
  }
  if (!isValidSaveSlot(slot)) {
    throw Error("validation_error", "Invalid save slot", std::string(slot));
  }
  if (payload.size() > maxPayloadBytes_) {
    throw Error("resource_limit", "Save payload exceeds 16 KiB limit", std::string(slot));
  }
  slots_[{std::string(scope), std::string(slot)}] = std::string(payload);
}

std::optional<std::string> MemorySaveStorage::load(std::string_view scope,
                                                   std::string_view slot) const {
  if (!isValidSaveScope(scope)) {
    throw Error("validation_error", "Invalid save scope", std::string(scope));
  }
  if (!isValidSaveSlot(slot)) {
    throw Error("validation_error", "Invalid save slot", std::string(slot));
  }
  const auto it = slots_.find({std::string(scope), std::string(slot)});
  if (it == slots_.end()) {
    return std::nullopt;
  }
  return it->second;
}

bool MemorySaveStorage::remove(std::string_view scope, std::string_view slot) {
  if (!isValidSaveScope(scope)) {
    throw Error("validation_error", "Invalid save scope", std::string(scope));
  }
  if (!isValidSaveSlot(slot)) {
    throw Error("validation_error", "Invalid save slot", std::string(slot));
  }
  return slots_.erase({std::string(scope), std::string(slot)}) > 0;
}

// --- IosPlatformAdapter ---

IosPlatformAdapter::IosPlatformAdapter(std::unique_ptr<IBundledAssetLoader> assetLoader,
                                       std::unique_ptr<ISaveStorage> saveStorage,
                                       IosPlatformConfig config)
    : config_(std::move(config)),
      assetLoader_(std::move(assetLoader)),
      saveStorage_(std::move(saveStorage)),
      input_(config_.inputConfig),
      audio_(config_.audioCallbacks) {
  if (!assetLoader_) {
    assetLoader_ = std::make_unique<MemoryAssetLoader>();
  }
  if (!saveStorage_) {
    saveStorage_ = std::make_unique<MemorySaveStorage>();
  }
  if (config_.fixedStepSeconds <= 0.0 || !std::isfinite(config_.fixedStepSeconds)) {
    config_.fixedStepSeconds = kFixedStepSeconds;
  }
  if (config_.maxFrameDeltaSeconds <= 0.0 || !std::isfinite(config_.maxFrameDeltaSeconds)) {
    config_.maxFrameDeltaSeconds = 0.25;
  }
  if (config_.maxTicksPerFrame == 0) {
    config_.maxTicksPerFrame = 4;
  }
  input_.setViewport(viewport_);
}

IosPlatformAdapter::~IosPlatformAdapter() {
  audio_.detachSystemNotifications();
  metal_.detachMetalLayer();
}

void IosPlatformAdapter::loadDocument(schema::NativeGameDocument document, std::uint32_t seed) {
  is2D_ = std::holds_alternative<schema::NativeGame2dDocument>(document);
  auto nextSession = std::make_unique<Session>(std::move(document), seed);
  schema::NativeFrame initialFrame = nextSession->frameTyped();
  session_ = std::move(nextSession);
  latestFrame_ = std::move(initialFrame);
  stepAccumulatorSeconds_ = 0.0;
  pendingLoadedSaves_.clear();
  input_.resetAll();
  input_.resetSequence(0);
}

void IosPlatformAdapter::loadDocumentText(std::string_view documentJsonText, std::uint32_t seed) {
  schema::NativeGameDocument doc = parseDocumentText(documentJsonText);
  loadDocument(std::move(doc), seed);
}

void IosPlatformAdapter::loadBundledDocument(std::string_view relativePath, std::uint32_t seed) {
  const std::string text = assetLoader_->readText(relativePath);
  loadDocumentText(text, seed);
}

void IosPlatformAdapter::unloadDocument() {
  session_.reset();
  latestFrame_.reset();
  pendingLoadedSaves_.clear();
  stepAccumulatorSeconds_ = 0.0;
  input_.resetAll();
}

void IosPlatformAdapter::configureMultiplayer(bool enabled, PlayerId localPlayerId,
                                              std::uint32_t matchEpoch,
                                              MultiplayerTransportHook hook) {
  multiplayerEnabled_ = enabled;
  localPlayerId_ = localPlayerId;
  matchEpoch_ = matchEpoch;
  transport_ = std::move(hook);
  needsMultiplayerResync_ = false;
  input_.resetSequence(0);
}

void IosPlatformAdapter::acknowledgeMultiplayerResync(std::uint32_t matchEpoch) {
  if (matchEpoch < matchEpoch_) {
    // Ignore delayed acknowledgements from older epochs so matchEpoch_ never rolls backward.
    return;
  }
  if (matchEpoch > matchEpoch_) {
    latestFrame_.reset();
    input_.resetAll();
    matchEpoch_ = matchEpoch;
  }
  needsMultiplayerResync_ = false;
}

void IosPlatformAdapter::receiveAuthoritativeFrame(schema::NativeFrame frame,
                                                   std::uint32_t matchEpoch) {
  if (matchEpoch < matchEpoch_) {
    // Discard stale prior-epoch frames.
    return;
  }
  if (matchEpoch > matchEpoch_) {
    matchEpoch_ = matchEpoch;
    input_.resetAll();
  }
  latestFrame_ = std::move(frame);
  needsMultiplayerResync_ = false;
}

void IosPlatformAdapter::onSuspend() {
  // Always ensure controls remain neutral and offline accumulator stays zero.
  input_.resetAll();
  stepAccumulatorSeconds_ = 0.0;
  if (suspended_) {
    // Idempotent across paired UIKit WillResignActive + DidEnterBackground callbacks.
    return;
  }
  suspended_ = true;
  ++suspendCount_;
  // Release audio focus and halt Metal presentation immediately.
  audio_.onSuspend();
  metal_.onSuspend();
  if (multiplayerEnabled_ && transport_.onSuspended) {
    transport_.onSuspended();
  }
}

void IosPlatformAdapter::onResume(bool allowRestoreAudio) {
  if (!suspended_) {
    // Idempotent on cold-start or repeated DidBecomeActive notifications.
    return;
  }
  suspended_ = false;
  ++resumeCount_;
  // Never catch up suspended wall-clock intervals locally.
  stepAccumulatorSeconds_ = 0.0;
  // Mark GPU surface rebuild needed before presenting any frame.
  metal_.onResume();
  // Restore audio focus when permitted and not externally interrupted.
  audio_.onResume(allowRestoreAudio);
  if (multiplayerEnabled_) {
    needsMultiplayerResync_ = true;
    ++multiplayerResyncRequests_;
    if (transport_.onResumed) {
      transport_.onResumed();
    }
    if (transport_.requestStateResync) {
      transport_.requestStateResync(matchEpoch_);
    }
  }
}

bool IosPlatformAdapter::rebuildSurface() {
  return metal_.rebuildSurfaceIfNeeded();
}

void IosPlatformAdapter::updateViewport(const ViewportMetrics &viewport) {
  viewport_ = viewport;
  input_.setViewport(viewport);
  metal_.updateViewport(viewport);
}

std::uint64_t IosPlatformAdapter::currentFrameTick() const noexcept {
  if (latestFrame_.has_value()) {
    if (const auto *f3d = std::get_if<schema::NativeFrame3D>(&*latestFrame_)) {
      return f3d->tick >= 0 ? static_cast<std::uint64_t>(f3d->tick) : 0;
    }
    if (const auto *f2d = std::get_if<schema::NativeFrame2D>(&*latestFrame_)) {
      return f2d->tick >= 0 ? static_cast<std::uint64_t>(f2d->tick) : 0;
    }
  }
  if (session_) {
    return session_->inspectTyped().tick;
  }
  return 0;
}

FrameStepResult IosPlatformAdapter::advanceFrame(double deltaSeconds) {
  FrameStepResult result;
  if (suspended_) {
    // Strictly pause offline time and halt presentation while suspended.
    stepAccumulatorSeconds_ = 0.0;
    metal_.presentFrame(currentFrameTick());
    result.skippedSuspended = true;
    result.awaitingSurfaceRebuild = metal_.state().surfaceRebuildRequired;
    result.awaitingMultiplayerResync = needsMultiplayerResync_;
    result.currentTick = currentFrameTick();
    return result;
  }

  double clampedDelta = 0.0;
  if (std::isfinite(deltaSeconds) && deltaSeconds > 0.0) {
    clampedDelta = std::min(deltaSeconds, config_.maxFrameDeltaSeconds);
  }
  stepAccumulatorSeconds_ += clampedDelta;

  std::uint32_t ticks = 0;
  while (stepAccumulatorSeconds_ + 1e-9 >= config_.fixedStepSeconds &&
         ticks < config_.maxTicksPerFrame) {
    stepAccumulatorSeconds_ = std::max(0.0, stepAccumulatorSeconds_ - config_.fixedStepSeconds);

    if (multiplayerEnabled_) {
      if (!needsMultiplayerResync_) {
        PlayerInputFrame frame = input_.consumePlayerInputFrame(localPlayerId_, is2D_);
        if (transport_.sendInput) {
          transport_.sendInput(frame);
        }
        ++ticks;
        ++totalTicksSimulated_;
      } else {
        // Drop input while awaiting a fresh authoritative baseline after resume.
        (void)input_.consumeTickInput(is2D_);
        break;
      }
    } else if (session_) {
      TickInput tickInput = input_.consumeTickInput(is2D_);
      if (!pendingLoadedSaves_.empty()) {
        tickInput.loaded = std::move(pendingLoadedSaves_);
        pendingLoadedSaves_.clear();
      }
      latestFrame_ = session_->stepTyped(tickInput);
      ++ticks;
      ++totalTicksSimulated_;
    } else {
      break;
    }
  }

  // Clamp residual accumulator if we hit maxTicksPerFrame so backlog cannot grow unbounded.
  if (ticks >= config_.maxTicksPerFrame && stepAccumulatorSeconds_ >= config_.fixedStepSeconds) {
    stepAccumulatorSeconds_ = std::fmod(stepAccumulatorSeconds_, config_.fixedStepSeconds);
  }

  result.ticksExecuted = ticks;
  result.currentTick = currentFrameTick();
  result.awaitingSurfaceRebuild = metal_.state().surfaceRebuildRequired;
  result.awaitingMultiplayerResync = needsMultiplayerResync_;

  if (!needsMultiplayerResync_) {
    result.presented = metal_.presentFrame(result.currentTick);
  } else {
    result.presented = false;
  }
  return result;
}

void IosPlatformAdapter::saveSlot(std::string_view scope, std::string_view slot,
                                  std::string_view payload) {
  saveStorage_->save(scope, slot, payload);
}

std::optional<std::string> IosPlatformAdapter::loadSlot(std::string_view scope,
                                                        std::string_view slot) const {
  return saveStorage_->load(scope, slot);
}

void IosPlatformAdapter::queueLoadedSave(LoadedSaveEntry entry) {
  pendingLoadedSaves_.push_back(std::move(entry));
}

std::vector<std::uint8_t>
IosPlatformAdapter::loadBundledAsset(std::string_view relativePath) const {
  return assetLoader_->readBytes(relativePath);
}

LifecycleStatus IosPlatformAdapter::status() const {
  const MetalSurfaceState metalState = metal_.state();
  return LifecycleStatus{
      .suspended = suspended_,
      .documentLoaded = session_ != nullptr,
      .is2D = is2D_,
      .multiplayerEnabled = multiplayerEnabled_,
      .needsSurfaceRebuild = metalState.surfaceRebuildRequired,
      .needsMultiplayerResync = needsMultiplayerResync_,
      .audioActive = audio_.isAudioActive(),
      .suspendCount = suspendCount_,
      .resumeCount = resumeCount_,
      .multiplayerResyncRequests = multiplayerResyncRequests_,
      .totalTicksSimulated = totalTicksSimulated_,
      .accumulatorSeconds = stepAccumulatorSeconds_,
      .matchEpoch = matchEpoch_,
      .viewport = viewport_,
  };
}

} // namespace nodetool::game::platform::ios
