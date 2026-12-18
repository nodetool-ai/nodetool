// Implementation of gr::LiveSession (design sections 5.5, 7, 9.2, 9.5, 10.4,
// 11.1, 11.2, 11.3, 14.1, RT-F45, RT-F50).
#include "live_session_internal.h"

#include "host/gpu.h"
#include "host/gpu_device.h"
#include "host/image.h"
#include "host/paths.h"
#include "kernel/actor.h"
#include "kernel/json.h"

#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/live_render.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/render_loop.h"
#include "nodetool/realtime/wgpu_surface_presenter.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace gr {
namespace {

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

constexpr const char* kLog = "live-session";
constexpr const char* kGpuTextureMime = "image/x-gpu-texture";
constexpr auto kStatsEmitInterval = std::chrono::milliseconds(250); // <= 4 Hz (design 14.1)

std::atomic<uint64_t> gNextSessionSeq{1};

std::string makeParamKey(const std::string& nodeId, const std::string& field) {
  std::string key;
  key.reserve(nodeId.size() + 1 + field.size());
  key.append(nodeId);
  key.push_back('\0');
  key.append(field);
  return key;
}

nt::realtime::SurfaceDescriptor toRealtimeSurface(const LiveSurfaceDescriptor& d) noexcept {
  nt::realtime::SurfaceDescriptor out;
  switch (d.kind) {
    case LiveSurfaceKind::MetalLayer: out.kind = nt::realtime::SurfaceKind::MetalLayer; break;
    case LiveSurfaceKind::WindowsHwnd: out.kind = nt::realtime::SurfaceKind::WindowsHwnd; break;
    case LiveSurfaceKind::XlibWindow: out.kind = nt::realtime::SurfaceKind::XlibWindow; break;
    case LiveSurfaceKind::XcbWindow: out.kind = nt::realtime::SurfaceKind::XcbWindow; break;
    case LiveSurfaceKind::WaylandSurface: out.kind = nt::realtime::SurfaceKind::WaylandSurface; break;
    case LiveSurfaceKind::None: out.kind = nt::realtime::SurfaceKind::None; break;
  }
  out.handleA = d.handleA;
  out.handleB = d.handleB;
  out.windowId = d.windowId;
  out.width = d.width;
  out.height = d.height;
  out.isFirstSurface = d.isFirstSurface;
  out.desiredMaxFrameLatency = d.desiredMaxFrameLatency;
  out.acquireTimeout = std::chrono::milliseconds(std::max(1, d.acquireTimeoutMs));
  return out;
}

// Bridges gr::host::gpu::Device's BatchGate to a LiveSession's RenderLoop SubmitGate
// (design 9.2 rules 1-5). Thread-safe; stops accepting before RenderLoop detaches.
class BatchGateAdapter final : public host::gpu::BatchGate {
public:
  // Shared with gr::host::gpu::Device (which stores std::shared_ptr<BatchGate>).
  explicit BatchGateAdapter(std::weak_ptr<nt::realtime::RenderLoop> loop) : loop_(std::move(loop)) {}

  void stopAccepting() noexcept { accepting_.store(false, std::memory_order_release); }

  bool accepting() const override { return accepting_.load(std::memory_order_acquire); }

  bool submitBatch(std::function<void()> unit) override {
    if (!accepting()) return false;
    auto loop = loop_.lock();
    if (!loop) return false;
    return loop->submitBatch(std::move(unit));
  }

  void batchDone() override {
    if (auto loop = loop_.lock()) {
      loop->batchDone();
    }
  }

private:
  std::weak_ptr<nt::realtime::RenderLoop> loop_;
  std::atomic<bool> accepting_{true};
};

// Shared between LiveSession and its in-flight batch runs / scheduled worker
// tasks (design section 7, RT-F50). Required because a batch run or worker task
// on the runner Loop can outlive a cancellation request until Loop drains it.
//
// Thread affinity: thread-safe. `mutex` guards `weakImpl`; `closed` atomic
// allows fast-path checks on worker/batch callbacks.
struct SessionToken {
  std::atomic<bool> closed{false};
  mutable std::mutex mutex;
  std::weak_ptr<LiveSession::Impl> weakImpl;

  void close() {
    closed.store(true, std::memory_order_release);
    std::lock_guard lock(mutex);
    weakImpl.reset();
  }

  std::shared_ptr<LiveSession::Impl> lock() const {
    if (closed.load(std::memory_order_acquire)) return {};
    std::lock_guard guard(mutex);
    if (closed.load(std::memory_order_acquire)) return {};
    return weakImpl.lock();
  }
};

// Reads a local file under allowed HostOptions roots (workspace, readRoots, assetDir).
std::vector<uint8_t> readFileBytes(const std::filesystem::path& path) {
  std::ifstream in(path, std::ios::binary | std::ios::ate);
  if (!in) throw std::runtime_error("Cannot open media file: " + path.string());
  const auto sz = in.tellg();
  if (sz <= 0 || static_cast<uint64_t>(sz) > 256ull * 1024 * 1024) {
    throw std::runtime_error("Invalid media file size: " + path.string());
  }
  std::vector<uint8_t> bytes(static_cast<size_t>(sz));
  in.seekg(0);
  in.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
  if (!in) throw std::runtime_error("Failed reading media file: " + path.string());
  return bytes;
}

std::optional<std::filesystem::path> resolveAssetFile(const std::string& assetDir, const std::string& assetId) {
  if (assetDir.empty() || assetId.empty()) return std::nullopt;
  if (assetId.find("..") != std::string::npos || assetId.find('/') != std::string::npos ||
      assetId.find('\\') != std::string::npos) {
    return std::nullopt;
  }
  const std::filesystem::path dir(assetDir);
  std::error_code ec;
  if (!std::filesystem::is_directory(dir, ec)) return std::nullopt;
  const std::filesystem::path direct = dir / assetId;
  if (std::filesystem::is_regular_file(direct, ec)) return direct;
  const std::string prefix = assetId + ".";
  for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
    if (!entry.is_regular_file(ec)) continue;
    const std::string name = entry.path().filename().string();
    if (name.rfind(prefix, 0) == 0) return entry.path();
  }
  return std::nullopt;
}

std::vector<uint8_t> resolveMediaRefBytes(const Json& ref, const HostOptions& hostOpts) {
  if (ref.is_binary()) {
    const auto& bin = ref.get_binary();
    return std::vector<uint8_t>(bin.begin(), bin.end());
  }
  if (!ref.is_object()) {
    throw std::runtime_error("Media slot value must be an object or binary bytes");
  }
  // 1. Direct binary or base64 data field.
  if (ref.contains("data") && !ref["data"].is_null()) {
    const auto& d = ref["data"];
    if (d.is_binary()) {
      const auto& bin = d.get_binary();
      return std::vector<uint8_t>(bin.begin(), bin.end());
    }
    if (d.is_object() && d.contains("__bytes__") && d["__bytes__"].is_string()) {
      return detail::decodeBase64(d["__bytes__"].get<std::string>());
    }
    if (d.is_string()) {
      const std::string& s = d.get_ref<const std::string&>();
      if (!s.empty()) {
        const auto comma = s.find(',');
        if (s.rfind("data:", 0) == 0 && comma != std::string::npos) {
          return detail::decodeBase64(s.substr(comma + 1));
        }
        return detail::decodeBase64(s);
      }
    }
  }
  // 2. URI (data:, file://, asset://, or local path).
  if (ref.contains("uri") && ref["uri"].is_string()) {
    const std::string& uri = ref["uri"].get_ref<const std::string&>();
    if (!uri.empty()) {
      if (uri.rfind("data:", 0) == 0) {
        const auto comma = uri.find(',');
        if (comma != std::string::npos) return detail::decodeBase64(uri.substr(comma + 1));
      }
      if (uri.rfind("asset://", 0) == 0) {
        const std::string id = uri.substr(8);
        if (auto p = resolveAssetFile(hostOpts.assetDir, id)) return readFileBytes(*p);
        throw std::runtime_error("Asset not found in assetDir: " + uri);
      }
      std::string pathStr = uri;
      if (pathStr.rfind("file://", 0) == 0) {
        pathStr = pathStr.substr(7);
      }
      // Default-deny local file confinement (graph_runner.h HostOptions contract):
      // when no workspace, assetDir, or readRoots are configured, refuse local URIs.
      std::vector<std::filesystem::path> allowedRoots;
      if (!hostOpts.workspaceDir.empty()) allowedRoots.emplace_back(hostOpts.workspaceDir);
      if (!hostOpts.assetDir.empty()) allowedRoots.emplace_back(hostOpts.assetDir);
      for (const auto& r : hostOpts.readRoots) {
        if (!r.empty()) allowedRoots.emplace_back(r);
      }
      if (allowedRoots.empty()) {
        throw std::runtime_error("Local media URI read denied: no allowed read roots configured");
      }
      std::filesystem::path target(pathStr);
      std::error_code ec;
      const auto canon = std::filesystem::weakly_canonical(target, ec);
      if (ec) {
        throw std::runtime_error("Invalid media URI path: " + uri);
      }
      bool ok = false;
      for (const auto& root : allowedRoots) {
        ec.clear();
        const auto canonRoot = std::filesystem::weakly_canonical(root, ec);
        if (ec) continue;
        ec.clear();
        const auto rel = std::filesystem::relative(canon, canonRoot, ec);
        if (!ec && !rel.empty() && *rel.begin() != "..") {
          ok = true;
          break;
        }
      }
      if (!ok) throw std::runtime_error("Media URI is outside allowed read roots: " + uri);
      return readFileBytes(canon);
    }
  }
  // 3. asset_id field.
  if (ref.contains("asset_id") && ref["asset_id"].is_string()) {
    const std::string& id = ref["asset_id"].get_ref<const std::string&>();
    if (auto p = resolveAssetFile(hostOpts.assetDir, id)) return readFileBytes(*p);
    throw std::runtime_error("Asset not found in assetDir: " + id);
  }
  throw std::runtime_error("Media ref has no data, uri, or asset_id");
}

bool parseParamValueJson(const std::string& valueJson, std::vector<double>& lanes) {
  Json parsed = Json::parse(valueJson, nullptr, false);
  if (parsed.is_discarded()) return false;
  lanes.clear();
  if (parsed.is_number()) {
    const double v = parsed.get<double>();
    if (!std::isfinite(v)) return false;
    lanes.push_back(v);
    return true;
  }
  if (parsed.is_boolean()) {
    lanes.push_back(parsed.get<bool>() ? 1.0 : 0.0);
    return true;
  }
  if (parsed.is_array() && !parsed.empty() && parsed.size() <= 4) {
    for (const auto& item : parsed) {
      if (!item.is_number()) return false;
      const double v = item.get<double>();
      if (!std::isfinite(v)) return false;
      lanes.push_back(v);
    }
    return true;
  }
  return false;
}

}  // namespace

// Shared between LiveSession, SessionToken (via weak_ptr), and internal hooks.
// Every mutable field names its owning thread or guarding mutex (native rule 9).
struct LiveSession::Impl {
  detail::LiveRunnerHost& host;
  LiveOptions options;
  std::string sessionId;
  std::string workflowId;
  // Shared with in-flight batch runs & scheduled worker tasks (RT-F50).
  std::shared_ptr<SessionToken> token = std::make_shared<SessionToken>();

  // Process-wide shared WebGPU device (optional when GPU is disabled).
  std::shared_ptr<host::gpu::Device> gpuDevice;
  std::string catalogJson;
  nt::realtime::Registry registry;

  // Audio session & single prepare thread (design section 7).
  std::unique_ptr<nt::realtime::LiveSession> audioSession;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  // Live GPU render executor (created when GPU device + shader catalog are available).
  // Owned solely by `liveRenderStorage` (written once before hooks/threads start or
  // lazily on the prepare thread under `renderInitMutex`, destroyed in `shutdown()`
  // only after render & prepare threads have joined). Readers on render/prepare/host
  // threads acquire-load `liveRenderPtr` lock-free.
  mutable std::mutex renderInitMutex;
  std::unique_ptr<nt::realtime::LiveRenderSession> liveRenderStorage;
  std::atomic<nt::realtime::LiveRenderSession*> liveRenderPtr{nullptr};

  nt::realtime::LiveRenderSession* liveRender() const noexcept {
    return liveRenderPtr.load(std::memory_order_acquire);
  }
#endif

  // Guarded by renderLoopMutex: RenderLoop + BatchGateAdapter.
  // Shared ownership with BatchGateAdapter via weak_ptr only; cleared on detachSurface().
  mutable std::mutex renderLoopMutex;
  std::shared_ptr<nt::realtime::RenderLoop> renderLoop;
  std::shared_ptr<BatchGateAdapter> batchGateAdapter;
  std::atomic<bool> surfaceAttached{false};
  std::atomic<bool> gpuDeviceLost{false};

  // Protected by stateMutex: compiler state, param slot lookup, batch tracking,
  // slot versions, and message emission serialization.
  mutable std::mutex stateMutex;
  mutable std::condition_variable stateCv;
  uint64_t nextRevision = 1;
  uint64_t activeCompileRevision = 0;
  Json paramAllocation = Json::object();
  bool hasAllocation = false;
  std::unordered_map<std::string, uint32_t> paramSlotMap;
  std::unordered_map<std::string, std::vector<double>> pendingHostParams;
  std::unordered_map<std::string, std::string> lastBatchRegionHashes;
  std::unordered_map<std::string, std::string> inFlightBatchJobByRegion;
  std::unordered_set<std::string> allActiveBatchJobs;
  uint64_t nextBatchJobSeq = 1;
  std::unordered_map<std::string, uint64_t> slotVersions;
  // Stream slot rings created for "stream" batch outputs (design 10.4).
  // Shared between prepare/batch producer and AudioExecutor consumer.
  std::unordered_map<std::string, std::shared_ptr<nt::realtime::AudioStreamRing>> streamSlots;
  LiveCompileReport lastReport;

  // Counters (atomic for lock-free stats snapshots).
  std::atomic<uint64_t> batchRunsStarted{0};
  std::atomic<uint64_t> batchRunsCompleted{0};
  std::atomic<uint64_t> batchRunsFailed{0};
  std::atomic<uint64_t> batchRunsInFlight{0};
  std::atomic<uint64_t> slotUpdatesPublished{0};
  std::atomic<bool> renderPlanActive{false};
  std::atomic<uint64_t> compiledRevision{0};
  std::atomic<uint64_t> expectedRenderRevision{0};
  std::atomic<uint64_t> latestPublishedRevision{0};

  std::atomic<bool> runningEmitted{false};
  // Message emission (serialized by messageMutex; stats throttled <= 4 Hz on prepare thread).
  mutable std::mutex messageMutex;
  std::function<void(const std::string&)> onMessage;
  bool messagesEnabled = true;
  // Prepare thread only.
  bool hasStatsEmitBaseline = false;
  Clock::time_point lastStatsEmit = Clock::now();

  bool registered = false;

  Impl(detail::LiveRunnerHost& h, LiveOptions opts)
      : host(h),
        options(std::move(opts)),
        sessionId(options.sessionId.empty()
                      ? ("live-" + std::to_string(gNextSessionSeq.fetch_add(1, std::memory_order_relaxed)))
                      : options.sessionId),
        workflowId(options.workflowId),
        onMessage(options.onMessage) {}

  void emitMessage(const Json& msg) {
    std::function<void(const std::string&)> cb;
    {
      std::lock_guard lock(messageMutex);
      if (!messagesEnabled || !onMessage) return;
      cb = onMessage;
    }
    try {
      cb(msg.dump(-1, ' ', false, Json::error_handler_t::replace));
    } catch (const std::exception& e) {
      logLine("WARN", kLog, std::string("live message handler threw: ") + e.what());
    } catch (...) {
      logLine("WARN", kLog, "live message handler threw an unknown exception");
    }
  }

  void emitNodeError(const std::string& nodeId, const std::string& detail) {
    emitMessage(Json{
        {"type", "node_update"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
        {"node_id", nodeId},
        {"status", "error"},
        {"error", detail},
    });
  }

  void emitStatsIfDue() {
    if (!runningEmitted.load(std::memory_order_acquire)) return;
    const auto now = Clock::now();
    if (!hasStatsEmitBaseline) {
      lastStatsEmit = now;
      hasStatsEmitBaseline = true;
      return;
    }
    if (now - lastStatsEmit < kStatsEmitInterval) return;
    lastStatsEmit = now;
    const LiveStats s = collectStats();
    emitMessage(Json{
        {"type", "live_stats"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
        {"stats",
         {{"plan_revision", s.planRevision},
          {"plan_swaps", s.planSwaps},
          {"playing", s.playing},
          {"quanta", s.quanta},
          {"stream_frame", s.streamFrame},
          {"underruns", s.underruns},
          {"synced_params_applied", s.syncedParamsApplied},
          {"frames_rendered", s.framesRendered},
          {"missed_refreshes", s.missedRefreshes},
          {"render_scale", s.renderScale},
          {"batch_runs_in_flight", s.batchRunsInFlight},
          {"batch_runs_completed", s.batchRunsCompleted},
          {"slot_updates_published", s.slotUpdatesPublished},
          {"session_texture_bytes", s.sessionTextureBytes},
          {"stream_slot_underruns", s.streamSlotUnderruns}}},
    });
  }

  LiveStats collectStats() const {
    LiveStats out;
    if (audioSession) {
      const auto a = audioSession->stats();
      out.planRevision = a.planRevision;
      out.planSwaps = a.planSwaps;
      out.publishedPlans = a.publishedPlans;
      out.rejectedPlans = a.rejectedPlans;
      out.playing = a.playing;
      out.audioDeviceRunning = audioSession->audioApplied().deviceRunning();
      out.quanta = a.quanta;
      out.streamFrame = a.streamFrame;
      out.underruns = a.underruns;
      out.syncedParamsApplied = a.syncedParamsApplied;
      out.sinkRamps = a.sinkRamps;
      out.stateBlocks = a.stateBlocks;
      out.linkedStates = a.linkedStates;
      out.controlStateBlocks = a.controlStateBlocks;
      out.linkedControlStates = a.linkedControlStates;
      out.renderMeanNs = a.renderMeanNs;
      out.renderMaxNs = a.renderMaxNs;
      out.renderP999Ns = a.renderP999Ns;
      out.lastAudioPeak = a.lastAudioPeak;
      out.lastAudioRms = a.lastAudioRms;
      out.streamSlotUnderruns = a.streamSlotUnderruns;
    }
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    if (auto* lr = liveRender()) {
      const auto r = lr->stats();
      out.linkedRetainedOutputs = r.linkedRetainedOutputs;
      out.sessionTextureBytes = r.sessionTextureBytes;
      if (r.activeRevision > out.planRevision) out.planRevision = r.activeRevision;
    }
#endif
    {
      std::lock_guard lock(renderLoopMutex);
      if (renderLoop) {
        const auto rl = renderLoop->stats();
        out.framesRendered = rl.framesRendered;
        out.idleSkips = rl.idleSkips;
        out.missedRefreshes = rl.missedRefreshes;
        out.frameIntervalMeanNs = rl.frameIntervalMeanNs;
        out.frameIntervalMaxNs = rl.frameIntervalMaxNs;
        out.renderScale = rl.renderScale;
        if (rl.deviceLost) out.gpuDeviceLost = true;
      }
    }
    out.surfaceAttached = surfaceAttached.load(std::memory_order_acquire);
    if (gpuDeviceLost.load(std::memory_order_acquire)) out.gpuDeviceLost = true;
    out.batchRunsStarted = batchRunsStarted.load(std::memory_order_relaxed);
    out.batchRunsCompleted = batchRunsCompleted.load(std::memory_order_relaxed);
    out.batchRunsFailed = batchRunsFailed.load(std::memory_order_relaxed);
    out.batchRunsInFlight = batchRunsInFlight.load(std::memory_order_relaxed);
    out.slotUpdatesPublished = slotUpdatesPublished.load(std::memory_order_relaxed);
    return out;
  }

  void markRenderDirty() {
    std::lock_guard lock(renderLoopMutex);
    if (renderLoop) renderLoop->markDirty();
  }

  void recordSlotPublished(const std::string& slotId, uint64_t version) {
    slotUpdatesPublished.fetch_add(1, std::memory_order_relaxed);
    {
      std::lock_guard lock(stateMutex);
      auto& current = slotVersions[slotId];
      current = std::max(current + 1, version);
    }
    stateCv.notify_all();
    markRenderDirty();
  }

  // Starts (or replaces) the RenderLoop for a native surface or headless texture backend.
  bool startRenderLoop(std::unique_ptr<nt::realtime::RenderTargetBackend> backend,
                       uint32_t width,
                       uint32_t height,
                       bool isNativeSurface,
                       std::string* error) {
    stopRenderLoop();

    nt::realtime::RenderLoopConfig loopCfg;
    loopCfg.width = std::max<uint32_t>(width, 1);
    loopCfg.height = std::max<uint32_t>(height, 1);
    loopCfg.modePeriodSeconds =
        (!options.frameRate.display && options.frameRate.fps > 0.0) ? (1.0 / options.frameRate.fps) : (1.0 / 60.0);
    loopCfg.adaptiveScale.enabled = options.adaptiveQuality;
    loopCfg.startPlaying = options.startPlaying;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    const auto* lr = liveRender();
    loopCfg.hasVolatilePass = lr ? lr->hasVolatilePass() : false;
#else
    loopCfg.hasVolatilePass = false;
#endif
    auto weakToken = std::weak_ptr<SessionToken>(token);
    loopCfg.predictAudioSeconds = [weakToken](double presentationSeconds) -> double {
      if (auto tok = weakToken.lock()) {
        if (auto self = tok->lock()) {
          if (self->audioSession) return self->audioSession->predictAudioSeconds(presentationSeconds);
        }
      }
      return 0.0;
    };
    loopCfg.onDeviceLost = [weakToken](const std::string& reason) {
      if (auto tok = weakToken.lock()) {
        if (auto self = tok->lock()) {
          self->gpuDeviceLost.store(true, std::memory_order_release);
          self->emitNodeError("$gpu", reason);
        }
      }
    };
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    // Checked lock-free on the render thread so staged dual-plan swaps and
    // synced param updates keep RenderLoop ticking until their audible frame.
    loopCfg.hasPendingWork = [weakToken]() -> bool {
      if (auto tok = weakToken.lock()) {
        if (auto self = tok->lock()) {
          if (const auto* lr = self->liveRender()) return lr->hasPendingSync();
        }
      }
      return false;
    };
#endif

    auto loop = nt::realtime::RenderLoop::open(std::move(backend), std::move(loopCfg), error);
    if (!loop) return false;

    std::shared_ptr<nt::realtime::RenderLoop> sharedLoop(std::move(loop));
    auto adapter = std::make_shared<BatchGateAdapter>(sharedLoop);
    {
      std::lock_guard lock(renderLoopMutex);
      renderLoop = std::move(sharedLoop);
      batchGateAdapter = adapter;
    }
    if (gpuDevice) {
      gpuDevice->attachBatchGate(std::move(adapter));
    }
    surfaceAttached.store(isNativeSurface, std::memory_order_release);
    return true;
  }

  void stopRenderLoop() {
    std::shared_ptr<nt::realtime::RenderLoop> oldLoop;
    std::shared_ptr<BatchGateAdapter> oldAdapter;
    {
      std::lock_guard lock(renderLoopMutex);
      oldAdapter = std::move(batchGateAdapter);
      oldLoop = std::move(renderLoop);
    }
    if (oldAdapter) oldAdapter->stopAccepting();
    if (gpuDevice) gpuDevice->detachBatchGate();
    if (oldLoop) {
      // Design section 7: detachSurface unconfigures the swapchain and joins
      // the render & poll threads before returning.
      oldLoop->detachSurface();
      oldLoop.reset();
    }
    surfaceAttached.store(false, std::memory_order_release);
  }

  // Ensures LiveRenderSession is initialized once we have a shader catalog JSON.
  void ensureRenderSessionOnPrepare(const std::string& maybeCatalog) {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    if (liveRender() || !gpuDevice || !audioSession) return;
    std::lock_guard initLock(renderInitMutex);
    if (liveRenderStorage) return;
    const std::string& cat = !catalogJson.empty() ? catalogJson : maybeCatalog;
    if (cat.empty()) return;
    catalogJson = cat;
    (void)nt::realtime::populateRegistryFromShaderCatalog(catalogJson, registry);

    const auto nativeCtx = gpuDevice->nativeContext();
    if (!nativeCtx.valid()) return;
    nt::realtime::LiveRenderConfig rcfg;
    rcfg.sharedDevice.instance = nativeCtx.instance;
    rcfg.sharedDevice.adapter = nativeCtx.adapter;
    rcfg.sharedDevice.device = nativeCtx.device;
    rcfg.sharedDevice.queue = nativeCtx.queue;
    rcfg.catalogJson = catalogJson;
    rcfg.maxSlots = 32;
    rcfg.textureBudgetBytes = options.textureBudgetBytes;

    auto weakToken = std::weak_ptr<SessionToken>(token);
    std::string err;
    auto created = nt::realtime::LiveRenderSession::create(
        rcfg, audioSession->params(), audioSession->audioApplied(),
        [weakToken](double presentationSeconds) -> nt::realtime::RenderClockView {
          if (auto tok = weakToken.lock()) {
            if (auto self = tok->lock()) {
              if (self->audioSession) return self->audioSession->renderClockView(presentationSeconds);
            }
          }
          return {};
        },
        &err);
    if (!created) {
      if (!err.empty()) emitNodeError("$render", err);
      return;
    }
    liveRenderStorage = std::move(created);
    liveRenderPtr.store(liveRenderStorage.get(), std::memory_order_release);
#else
    (void)maybeCatalog;
#endif
  }

  // Invoked on the runner worker thread by SlotWriteExecutor (design 5.5).
  void handleSlotWriteOnWorker(js::Engine& engine,
                               const std::string& slotId,
                               const std::string& kind,
                               const Json& value,
                               bool isStreamChunk,
                               bool eos) {
    if (token->closed.load(std::memory_order_acquire) || !audioSession) return;

    // 1. In-process GPU texture (image/x-gpu-texture): MUST detach on the worker
    //    thread BEFORE releaseRunResources runs at job end (design 5.5 rule 2).
    if (kind == "texture" && value.is_object() &&
        value.value("mimeType", std::string()) == kGpuTextureMime &&
        value.contains("texture") && value["texture"].is_object() &&
        value["texture"].contains("gpu") && value["texture"]["gpu"].is_number()) {
      const uint64_t texId = static_cast<uint64_t>(value["texture"]["gpu"].get<double>());
      auto detached = host::gpuDetachTexture(engine, texId);
      if (!detached) {
        emitNodeError(slotId, "Failed to detach batch GPU texture handle " + std::to_string(texId));
        return;
      }
      std::string cat = host::gpuCatalogJson(engine);
      auto tok = token;
      auto slotCopy = slotId;
      audioSession->postPrepareWork(
          [tok = std::move(tok), slotId = std::move(slotCopy), det = std::move(*detached), cat = std::move(cat)]() mutable {
            auto self = tok->lock();
            if (!self) return;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
            self->ensureRenderSessionOnPrepare(cat);
            auto* lr = self->liveRender();
            if (!lr) return;
            nt::realtime::LiveGpuTextureHandle handle;
            handle.texture = std::move(det.texture);
            handle.width = det.width;
            handle.height = det.height;
            handle.format = det.format;
            handle.bytes = det.bytes;
            handle.straightAlpha = det.straightAlpha;
            uint64_t ver = 0;
            std::string err;
            if (!lr->publishDetachedTextureSlot(slotId, std::move(handle), &ver, &err)) {
              self->emitNodeError(slotId, err);
              return;
            }
            self->recordSlotPublished(slotId, ver);
#else
            (void)slotId; (void)det; (void)cat;
#endif
          });
      return;
    }

    // 2. Encoded image ref (data, uri, asset_id) -> decode & upload premultiplied
    //    on the prepare thread through SubmitGate (design 5.5 rule 3).
    if (kind == "texture") {
      auto tok = token;
      std::string cat = host::gpuCatalogJson(engine);
      auto slotCopy = slotId;
      auto refPtr = std::make_shared<Json>(value);
      audioSession->postPrepareWork([tok = std::move(tok), slotId = std::move(slotCopy), refPtr = std::move(refPtr),
                                     cat = std::move(cat)]() {
        const Json& ref = *refPtr;
        auto self = tok->lock();
        if (!self) return;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
        self->ensureRenderSessionOnPrepare(cat);
        auto* lr = self->liveRender();
        if (!lr) return;
        try {
          const auto bytes = resolveMediaRefBytes(ref, self->host.hostOptions());
          auto img = host::decodeImage(bytes.data(), bytes.size());
          host::gpu::premultiply(img.pixels.data(), size_t(img.width) * img.height);

          std::shared_ptr<nt::realtime::RenderLoop> loopRef;
          {
            std::lock_guard lock(self->renderLoopMutex);
            loopRef = self->renderLoop;
          }
          uint64_t ver = 0;
          std::string err;
          if (!lr->publishUploadedTextureSlot(slotId, img.pixels, img.width, img.height, loopRef, &ver, &err)) {
            self->emitNodeError(slotId, err);
            return;
          }
          self->recordSlotPublished(slotId, ver);
        } catch (const std::exception& e) {
          self->emitNodeError(slotId, std::string("Image slot prepare failed: ") + e.what());
        }
#else
        (void)slotId; (void)ref; (void)cat;
#endif
      });
      return;
    }

    // 3. Stream slot (design 10.4): chunked audio pushed into SPSC AudioStreamRing.
    if (kind == "stream" || isStreamChunk) {
      auto tok = token;
      auto slotCopy = slotId;
      auto chunkPtr = std::make_shared<Json>(value);
      audioSession->postPrepareWork([tok = std::move(tok), slotId = std::move(slotCopy),
                                     chunkPtr = std::move(chunkPtr), eos]() {
        const Json& chunk = *chunkPtr;
        auto self = tok->lock();
        if (!self || !self->audioSession) return;
        std::shared_ptr<nt::realtime::AudioStreamRing> ring;
        bool created = false;
        {
          std::lock_guard lock(self->stateMutex);
          auto& entry = self->streamSlots[slotId];
          if (!entry) {
            // 2 seconds of stereo buffer capacity in the stream ring.
            entry = std::make_shared<nt::realtime::AudioStreamRing>(2u, static_cast<size_t>(self->options.sampleRate) * 2u);
            created = true;
          }
          ring = entry;
        }
        if (created) {
          self->audioSession->publishStreamSlot(slotId, ring);
        }
        if (eos && chunk.is_null()) {
          ring->markEos();
          self->recordSlotPublished(slotId, 1);
          return;
        }
        try {
          std::vector<float> planar;
          if (chunk.is_object() && chunk.contains("samples") && chunk["samples"].is_array()) {
            const auto& arr = chunk["samples"];
            const unsigned srcCh = chunk.value("channels", 1u);
            const size_t frames = srcCh > 0 ? arr.size() / srcCh : 0;
            planar.resize(frames * 2, 0.0f);
            for (size_t f = 0; f < frames; ++f) {
              const float l = arr[f * srcCh].get<float>();
              const float r = srcCh >= 2 ? arr[f * srcCh + 1].get<float>() : l;
              planar[f] = std::isfinite(l) ? l : 0.0f;
              planar[frames + f] = std::isfinite(r) ? r : 0.0f;
            }
          } else {
            const auto bytes = resolveMediaRefBytes(chunk, self->host.hostOptions());
            planar = detail::decodeAudioToPlanarFloat32(bytes.data(), bytes.size(),
                                                        static_cast<unsigned>(self->options.sampleRate), 2u);
          }
          const size_t frames = planar.size() / 2u;
          if (frames > 0) {
            (void)ring->pushPlanar(planar, frames);
          }
          if (eos) ring->markEos();
          self->recordSlotPublished(slotId, 1);
        } catch (const std::exception& e) {
          self->emitNodeError(slotId, std::string("Stream slot chunk decode failed: ") + e.what());
        }
      });
      return;
    }

    // 4. Buffer slot (design 5.5 rule 3 & 10.4): decode & resample to planar float32
    //    at session.sampleRate on prepare thread, then publish immutable slot value.
    auto tok = token;
    auto slotCopy = slotId;
    auto refPtr = std::make_shared<Json>(value);
    audioSession->postPrepareWork([tok = std::move(tok), slotId = std::move(slotCopy),
                                   refPtr = std::move(refPtr)]() {
      const Json& ref = *refPtr;
      auto self = tok->lock();
      if (!self || !self->audioSession) return;
      try {
        std::vector<float> planar;
        if (ref.is_object() && ref.contains("samples") && ref["samples"].is_array()) {
          const auto& arr = ref["samples"];
          const unsigned srcCh = ref.value("channels", 1u);
          const size_t frames = srcCh > 0 ? arr.size() / srcCh : 0;
          planar.resize(frames * 2u, 0.0f);
          for (size_t f = 0; f < frames; ++f) {
            const float l = arr[f * srcCh].get<float>();
            const float r = srcCh >= 2 ? arr[f * srcCh + 1].get<float>() : l;
            planar[f] = std::isfinite(l) ? l : 0.0f;
            planar[frames + f] = std::isfinite(r) ? r : 0.0f;
          }
        } else {
          const auto bytes = resolveMediaRefBytes(ref, self->host.hostOptions());
          planar = detail::decodeAudioToPlanarFloat32(bytes.data(), bytes.size(),
                                                      static_cast<unsigned>(self->options.sampleRate), 2u);
        }
        self->audioSession->publishBufferSlot(slotId, 2u, std::move(planar));
        self->recordSlotPublished(slotId, 1);
      } catch (const std::exception& e) {
        self->emitNodeError(slotId, std::string("Audio slot decode failed: ") + e.what());
      }
    });
  }

  // Executes WP16's TypeScript compiler on the worker Loop between actor steps (RT-F45).
  void compileOnWorker(js::Engine& engine, Guest& guest, uint64_t revision, const std::string& graphJson) {
    if (token->closed.load(std::memory_order_acquire)) return;

    Json graph;
    try {
      graph = Json::parse(graphJson);
    } catch (const std::exception& e) {
      emitNodeError("$graph", std::string("Invalid graph JSON: ") + e.what());
      return;
    }

    Json req = Json::object();
    req["graph"] = std::move(graph);
    req["revision"] = revision;
    req["session"] = {
        {"sampleRate", options.sampleRate},
        {"quantum", 128},
        {"channels", "stereo"},
        {"width", std::max(1, options.width)},
        {"height", std::max(1, options.height)},
        {"seed", options.seed},
    };
    {
      std::lock_guard lock(stateMutex);
      if (hasAllocation) req["allocation"] = paramAllocation;
    }
    if (!options.extraDescriptorsJson.empty()) {
      Json extra = Json::parse(options.extraDescriptorsJson, nullptr, false);
      if (extra.is_object()) req["descriptors"] = std::move(extra);
    }

    Json result;
    try {
      js::Value fn = guest.api("compileRealtime");
      if (!engine.isFunction(fn)) {
        emitNodeError("$compiler", "Guest bundle does not define __nodetool.compileRealtime");
        return;
      }
      js::Value out = engine.call(fn, engine.undefined(), {engine.string(req.dump())});
      result = Json::parse(engine.toString(out));
    } catch (const std::exception& e) {
      emitNodeError("$compiler", std::string("Realtime compiler threw: ") + e.what());
      return;
    }

    if (token->closed.load(std::memory_order_acquire)) return;

    LiveCompileReport report;
    report.revision = revision;
    report.ok = result.value("status", std::string()) == "ok";

    if (!report.ok) {
      if (result.contains("diagnostics") && result["diagnostics"].is_array()) {
        for (const auto& d : result["diagnostics"]) {
          LiveStoppedNode diag{
              d.value("node", std::string("$plan")),
              d.value("reason", std::string("compile_error")),
              d.value("detail", std::string("Compile failed")),
          };
          emitNodeError(diag.nodeId, diag.reason + ": " + diag.detail);
          report.diagnostics.push_back(std::move(diag));
        }
      }
      {
        std::lock_guard lock(stateMutex);
        lastReport = report;
      }
      stateCv.notify_all();
      emitCompileReport(report);
      return;
    }

    // Parse compiler report (WP16 contract #8/#9).
    if (result.contains("report") && result["report"].is_object()) {
      const auto& rep = result["report"];
      if (rep.contains("liveNodes") && rep["liveNodes"].is_array()) {
        for (const auto& ln : rep["liveNodes"]) {
          if (ln.is_string()) report.liveNodeIds.push_back(ln.get<std::string>());
          else if (ln.is_object() && ln.contains("node")) report.liveNodeIds.push_back(ln["node"].get<std::string>());
        }
      }
      if (rep.contains("stoppedNodes") && rep["stoppedNodes"].is_array()) {
        for (const auto& sn : rep["stoppedNodes"]) {
          if (!sn.is_object()) continue;
          report.stoppedNodes.push_back({
              sn.value("node", std::string()),
              sn.value("reason", std::string("no_live_descriptor")),
              sn.value("detail", std::string()),
          });
        }
      }
    }
    if (result.contains("warnings") && result["warnings"].is_array()) {
      for (const auto& w : result["warnings"]) {
        if (!w.is_object()) continue;
        report.diagnostics.push_back({
            w.value("node", std::string()),
            w.value("reason", std::string()),
            w.value("detail", std::string()),
        });
      }
    }

    // Collect dirty batch regions and persist allocation + param slot mapping.
    const Json& plan = result.at("plan");
    std::vector<std::pair<std::string, Json>> dirtyRegions;
    std::vector<std::string> jobsToCancel;
    std::vector<std::pair<uint32_t, std::vector<double>>> paramsToReplay;
    {
      std::lock_guard lock(stateMutex);
      if (result.contains("allocation") && result["allocation"].is_object()) {
        paramAllocation = result["allocation"];
        hasAllocation = true;
      }
      for (const auto& p : plan.at("params")) {
        const auto slot = p.at("slot").get<uint32_t>();
        const std::string key = makeParamKey(p.at("node").get<std::string>(), p.at("field").get<std::string>());
        paramSlotMap[key] = slot;
        auto pend = pendingHostParams.find(key);
        if (pend != pendingHostParams.end()) {
          paramsToReplay.emplace_back(slot, pend->second);
        }
      }
      if (result.contains("batchRegions") && result["batchRegions"].is_array()) {
        std::unordered_set<std::string> currentRegions;
        for (const auto& region : result["batchRegions"]) {
          const std::string regionId = region.at("id").get<std::string>();
          const std::string inputHash = region.at("inputHash").get<std::string>();
          report.batchRegionIds.push_back(regionId);
          currentRegions.insert(regionId);
          auto prevHash = lastBatchRegionHashes.find(regionId);
          if (prevHash == lastBatchRegionHashes.end() || prevHash->second != inputHash) {
            lastBatchRegionHashes[regionId] = inputHash;
            auto oldJob = inFlightBatchJobByRegion.find(regionId);
            if (oldJob != inFlightBatchJobByRegion.end()) {
              jobsToCancel.push_back(oldJob->second);
              inFlightBatchJobByRegion.erase(oldJob);
            }
            dirtyRegions.emplace_back(regionId, region.at("graph"));
          }
        }
        // Cancel any in-flight batch regions removed by this edit.
        for (auto it = inFlightBatchJobByRegion.begin(); it != inFlightBatchJobByRegion.end();) {
          if (!currentRegions.contains(it->first)) {
            jobsToCancel.push_back(it->second);
            lastBatchRegionHashes.erase(it->first);
            it = inFlightBatchJobByRegion.erase(it);
          } else {
            ++it;
          }
        }
      }
      activeCompileRevision = revision;
      lastReport = report;
    }
    emitCompileReport(report);

    // 1. Hand compiled plan to the prepare thread (audio + render on the SAME prepare thread).
    const std::string planText = plan.dump();
    const bool hasRender = plan.contains("render") && plan["render"].contains("present");
    const bool hasAudio = plan.contains("audio") && !plan["audio"]["nodes"].empty();
    const bool syncedDualPlan = hasRender && hasAudio;
    const std::string catFromEngine = host::gpuCatalogJson(engine);

    if (audioSession) {
      if (hasRender) {
        expectedRenderRevision.store(revision, std::memory_order_release);
      }
      const uint64_t rejectedBefore = audioSession->stats().rejectedPlans;
      audioSession->update(planText);
      compiledRevision.store(revision, std::memory_order_release);
      // Replay any host setParam calls that arrived before slot mapping existed.
      for (const auto& [slot, lanes] : paramsToReplay) {
        (void)audioSession->setParam(slot, lanes);
      }
      if (hasRender) {
        auto tok = token;
        auto planPtr = std::make_shared<Json>(plan);
        std::string catCopy = catFromEngine;
        audioSession->postPrepareWork([tok = std::move(tok), planPtr = std::move(planPtr), syncedDualPlan,
                                       catFromEngine = std::move(catCopy), revision, rejectedBefore]() {
          const Json& plan = *planPtr;
          auto self = tok->lock();
          if (!self || !self->audioSession) return;
          if (self->audioSession->stats().rejectedPlans > rejectedBefore) {
            if (auto rej = self->audioSession->lastRejection()) {
              self->emitNodeError(rej->node, rej->reason + ": " + rej->detail);
            }
          }
#ifdef NODETOOL_GRAPH_RUNNER_GPU
          self->ensureRenderSessionOnPrepare(catFromEngine);
          auto* lr = self->liveRender();
          if (!lr) return;
          nt::realtime::Diagnostic diag;
          if (!lr->prepareAndPublishPlan(plan, self->registry, self->audioSession->controlStateStore(),
                                         syncedDualPlan, &diag)) {
            self->emitNodeError(diag.node, diag.reason + ": " + diag.detail);
            return;
          }
          self->renderPlanActive.store(true, std::memory_order_release);
          self->latestPublishedRevision.store(revision, std::memory_order_release);
          {
            std::lock_guard lock(self->renderLoopMutex);
            if (self->renderLoop) {
              self->renderLoop->setHasVolatilePass(lr->hasVolatilePass());
              self->renderLoop->markDirty();
            }
          }
          self->stateCv.notify_all();
#else
          (void)plan; (void)syncedDualPlan; (void)catFromEngine;
          self->latestPublishedRevision.store(revision, std::memory_order_release);
          self->stateCv.notify_all();
#endif
        });
      } else {
        latestPublishedRevision.store(revision, std::memory_order_release);
        stateCv.notify_all();
      }
    }

    // 2. Cancel superseded batch jobs and submit newly dirtied batch subgraphs.
    for (const auto& oldJobId : jobsToCancel) {
      (void)host.cancelBatchJob(oldJobId);
    }
    for (auto& [regionId, regionGraph] : dirtyRegions) {
      submitBatchRegion(regionId, regionGraph.dump());
    }
  }

  void submitBatchRegion(const std::string& regionId, std::string regionGraphJson) {
    if (token->closed.load(std::memory_order_acquire)) return;
    std::string jobId;
    {
      std::lock_guard lock(stateMutex);
      jobId = sessionId + ":batch:" + std::to_string(nextBatchJobSeq++);
      inFlightBatchJobByRegion[regionId] = jobId;
      allActiveBatchJobs.insert(jobId);
    }
    batchRunsStarted.fetch_add(1, std::memory_order_relaxed);
    batchRunsInFlight.fetch_add(1, std::memory_order_relaxed);

    auto tok = token;
    SlotWriteHandler swHandler = [tok](js::Engine& activeEngine, const std::string& slotId, const std::string& kind,
                                       const Json& value, bool isStreamChunk, bool eos) {
      auto self = tok->lock();
      if (!self) return;
      self->handleSlotWriteOnWorker(activeEngine, slotId, kind, value, isStreamChunk, eos);
    };

    auto regionCopy = regionId;
    auto jobCopy = jobId;
    GraphRunner::MessageHandler msgHandler = [tok = std::move(tok), regionId = std::move(regionCopy),
                                              jobId = std::move(jobCopy)](const std::string& msgStr, bool last) {
      auto self = tok->lock();
      if (!self) return;
      Json msg = Json::parse(msgStr, nullptr, false);
      if (msg.is_object()) {
        const std::string type = msg.value("type", std::string());
        if (type == "node_update" && msg.value("status", std::string()) == "error") {
          self->emitNodeError(msg.value("node_id", std::string("$batch")),
                              msg.value("error", std::string("Batch node failed")));
        } else if (type == "job_update") {
          const std::string status = msg.value("status", std::string());
          if (status == "failed") {
            self->emitNodeError("$batch:" + regionId, msg.value("error", std::string("Batch region failed")));
          }
        }
      }
      if (last) {
        const std::string status = msg.is_object() ? msg.value("status", std::string()) : std::string();
        if (status == "completed") self->batchRunsCompleted.fetch_add(1, std::memory_order_relaxed);
        else if (status == "failed") self->batchRunsFailed.fetch_add(1, std::memory_order_relaxed);
        const auto prev = self->batchRunsInFlight.fetch_sub(1, std::memory_order_relaxed);
        if (prev == 0) self->batchRunsInFlight.store(0, std::memory_order_relaxed);
        {
          std::lock_guard lock(self->stateMutex);
          self->allActiveBatchJobs.erase(jobId);
          auto it = self->inFlightBatchJobByRegion.find(regionId);
          if (it != self->inFlightBatchJobByRegion.end() && it->second == jobId) {
            self->inFlightBatchJobByRegion.erase(it);
          }
        }
        self->stateCv.notify_all();
      }
    };

    host.submitBatchJob(std::move(jobId), workflowId, std::move(regionGraphJson), std::move(swHandler),
                        std::move(msgHandler));
  }

  void emitCompileReport(const LiveCompileReport& report) {
    Json stopped = Json::array();
    for (const auto& s : report.stoppedNodes) {
      stopped.push_back({{"node_id", s.nodeId}, {"reason", s.reason}, {"detail", s.detail}});
    }
    Json diags = Json::array();
    for (const auto& d : report.diagnostics) {
      diags.push_back({{"node_id", d.nodeId}, {"reason", d.reason}, {"detail", d.detail}});
    }
    emitMessage(Json{
        {"type", "live_compile_report"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
        {"revision", report.revision},
        {"ok", report.ok},
        {"live_nodes", report.liveNodeIds},
        {"stopped_nodes", std::move(stopped)},
        {"diagnostics", std::move(diags)},
        {"batch_regions", report.batchRegionIds},
    });
  }

  // Section 7 clean teardown order:
  // 1. Mark SessionToken closed (in-flight worker/batch callbacks drop results).
  // 2. Cancel in-flight batch runs on GraphRunner.
  // 3. Stop audio device & join audio render thread.
  // 4. Stop & join render thread (detachSurface unconfigures swapchain + detaches BatchGate).
  // 5. Stop & join prepare thread (drains retire queues, reclaims audio & render plans/state).
  // 6. Destroy render session and unregister from GraphRunner.
  void shutdown() {
    // Step 1: Close SessionToken first so no worker/batch callback touches Impl from here on.
    token->close();

    // Step 2: Cancel all in-flight batch jobs on GraphRunner.
    std::vector<std::string> jobsToCancel;
    {
      std::lock_guard lock(stateMutex);
      jobsToCancel.assign(allActiveBatchJobs.begin(), allActiveBatchJobs.end());
      allActiveBatchJobs.clear();
      inFlightBatchJobByRegion.clear();
    }
    for (const auto& jid : jobsToCancel) {
      (void)host.cancelBatchJob(jid);
    }

    // Step 3: Stop audio device and join audio render thread (section 7).
    if (audioSession) {
      audioSession->stopAudio();
    }

    // Step 4: Detach BatchGate and join render + poll threads (section 7).
    stopRenderLoop();

    // Step 5: Stop and join prepare thread; onPrepareShutdown reclaims liveRender
    // before audioSession reclaims its plans & ControlStateStore.
    audioSession.reset();

    // Step 6: Destroy render session & emit terminal job_update.
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    liveRenderPtr.store(nullptr, std::memory_order_release);
    liveRenderStorage.reset();
#endif
    emitMessage(Json{
        {"type", "job_update"},
        {"status", "completed"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
    });
    {
      std::lock_guard lock(messageMutex);
      messagesEnabled = false;
      onMessage = nullptr;
    }
    if (registered) {
      registered = false;
      host.unregisterLiveSession();
    }
  }
};

// ---------------------------------------------------------------------------
// LiveSession public methods
// ---------------------------------------------------------------------------

LiveSession::LiveSession(std::shared_ptr<Impl> impl) : m_impl(std::move(impl)) {}

LiveSession::~LiveSession() {
  if (m_impl) {
    try {
      m_impl->shutdown();
    } catch (...) {
      std::fputs("WARN | live-session | LiveSession shutdown threw\n", stderr);
    }
    m_impl.reset();
  }
}

void LiveSession::update(std::string graphJson) {
  if (!m_impl || m_impl->token->closed.load(std::memory_order_acquire)) return;
  uint64_t rev = 0;
  {
    std::lock_guard lock(m_impl->stateMutex);
    rev = m_impl->nextRevision++;
  }
  auto tok = m_impl->token;
  // Section 5.5 rule 1 (RT-F45): schedule compiler call on worker Loop between
  // actor steps rather than queuing behind finite batch jobs.
  m_impl->host.scheduleWorkerTask([tok, rev, graph = std::move(graphJson)](js::Engine& engine, Guest& guest) {
    auto self = tok->lock();
    if (!self) return;
    self->compileOnWorker(engine, guest, rev, graph);
  });
}

void LiveSession::setParam(std::string nodeId, std::string field, std::string valueJson) {
  if (!m_impl || m_impl->token->closed.load(std::memory_order_acquire)) return;
  std::vector<double> lanes;
  if (!parseParamValueJson(valueJson, lanes)) return;
  const std::string key = makeParamKey(nodeId, field);
  std::optional<uint32_t> slot;
  {
    std::lock_guard lock(m_impl->stateMutex);
    m_impl->pendingHostParams[key] = lanes;
    auto it = m_impl->paramSlotMap.find(key);
    if (it != m_impl->paramSlotMap.end()) slot = it->second;
  }
  if (slot && m_impl->audioSession) {
    (void)m_impl->audioSession->setParam(*slot, lanes);
    m_impl->markRenderDirty();
  }
}

void LiveSession::play() {
  if (!m_impl) return;
  if (m_impl->audioSession) m_impl->audioSession->play();
  std::lock_guard lock(m_impl->renderLoopMutex);
  if (m_impl->renderLoop) m_impl->renderLoop->play();
}

void LiveSession::pause() {
  if (!m_impl) return;
  if (m_impl->audioSession) m_impl->audioSession->pause();
  std::lock_guard lock(m_impl->renderLoopMutex);
  if (m_impl->renderLoop) m_impl->renderLoop->pause();
}

void LiveSession::reset() {
  if (!m_impl) return;
  if (m_impl->audioSession) m_impl->audioSession->reset();
  std::lock_guard lock(m_impl->renderLoopMutex);
  if (m_impl->renderLoop) m_impl->renderLoop->reset();
}

bool LiveSession::attachSurface(LiveSurfaceDescriptor surface, std::string* error) {
  if (!m_impl) {
    if (error) *error = "LiveSession is closed";
    return false;
  }
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  if (!m_impl->gpuDevice) {
    if (error) *error = "GPU device is unavailable for surface attachment";
    return false;
  }
  const auto nativeCtx = m_impl->gpuDevice->nativeContext();
  if (!nativeCtx.valid()) {
    if (error) *error = "Shared WebGPU native context is unavailable";
    return false;
  }
  nt::realtime::WgpuSharedDeviceContext sharedCtx;
  sharedCtx.instance = nativeCtx.instance;
  sharedCtx.adapter = nativeCtx.adapter;
  sharedCtx.device = nativeCtx.device;
  sharedCtx.queue = nativeCtx.queue;

  auto weakToken = std::weak_ptr<SessionToken>(m_impl->token);
  nt::realtime::WgpuFrameDrawCallback drawCb =
      [weakToken](void* dev, void* queue, void* view, uint32_t fmt, const nt::realtime::RenderFrameContext& ctx) {
        if (auto tok = weakToken.lock()) {
          if (auto self = tok->lock()) {
            if (auto* lr = self->liveRender()) return lr->renderFrame(dev, queue, view, fmt, ctx);
          }
        }
        return true;
      };

  const auto rtDesc = toRealtimeSurface(surface);
  auto presenter = nt::realtime::WgpuSurfacePresenter::open(sharedCtx, rtDesc, std::move(drawCb), error);
  if (!presenter) return false;
  return m_impl->startRenderLoop(std::move(presenter), surface.width, surface.height, true, error);
#else
  (void)surface;
  if (error) *error = "GPU support is disabled in this build";
  return false;
#endif
}

void LiveSession::resizeSurface(int width, int height) {
  if (!m_impl || width <= 0 || height <= 0) return;
  std::lock_guard lock(m_impl->renderLoopMutex);
  if (m_impl->renderLoop) {
    m_impl->renderLoop->resizeSurface(static_cast<uint32_t>(width), static_cast<uint32_t>(height));
  }
}

void LiveSession::detachSurface() {
  if (!m_impl) return;
  m_impl->stopRenderLoop();
}

void LiveSession::renderFrame(HostFrame frame) {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  auto* lr = m_impl ? m_impl->liveRender() : nullptr;
  if (!m_impl || !lr || !m_impl->gpuDevice) return;
  const auto nativeCtx = m_impl->gpuDevice->nativeContext();
  if (!nativeCtx.valid() || !frame.textureView) return;
  nt::realtime::RenderFrameContext ctx;
  ctx.presentationSeconds = frame.presentationSeconds;
  ctx.streamSeconds = m_impl->audioSession ? m_impl->audioSession->predictAudioSeconds(frame.presentationSeconds) : 0.0;
  ctx.dtSeconds = 1.0 / 60.0;
  ctx.surfaceWidth = frame.width > 0 ? frame.width : static_cast<uint32_t>(std::max(1, m_impl->options.width));
  ctx.surfaceHeight = frame.height > 0 ? frame.height : static_cast<uint32_t>(std::max(1, m_impl->options.height));
  ctx.scaledWidth = ctx.surfaceWidth;
  ctx.scaledHeight = ctx.surfaceHeight;
  ctx.running = m_impl->audioSession ? m_impl->audioSession->playing() : true;
  ctx.surfaceChanged = false;
  const uint32_t fmt = frame.surfaceFormat != 0 ? frame.surfaceFormat : 23u; // WGPUTextureFormat_RGBA8Unorm
  (void)lr->renderFrame(nativeCtx.device, nativeCtx.queue, frame.textureView, fmt, ctx);
#else
  (void)frame;
#endif
}

LiveStats LiveSession::stats() const { return m_impl ? m_impl->collectStats() : LiveStats{}; }

LiveCompileReport LiveSession::lastCompileReport() const {
  if (!m_impl) return {};
  std::lock_guard lock(m_impl->stateMutex);
  return m_impl->lastReport;
}

bool LiveSession::waitForRevision(uint64_t revision, int timeoutMs) const {
  if (!m_impl || !m_impl->audioSession) return false;
  const auto deadline = Clock::now() + std::chrono::milliseconds(std::max(0, timeoutMs));
  while (Clock::now() < deadline) {
    const bool compiled = m_impl->compiledRevision.load(std::memory_order_acquire) >= revision;
    const auto a = m_impl->audioSession->stats();
    const bool audioReady = compiled && a.planRevision >= revision;
    bool renderReady = true;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    const bool expectsRender = m_impl->expectedRenderRevision.load(std::memory_order_acquire) >= revision;
    if (expectsRender) {
      if (const auto* lr = m_impl->liveRender()) {
        const auto r = lr->stats();
        renderReady = r.activeRevision >= revision;
      } else {
        renderReady = false;
      }
    }
#endif
    if (audioReady && renderReady) return true;
    std::this_thread::sleep_for(2ms);
  }
  return false;
}

bool LiveSession::waitForSlotVersion(const std::string& slotId, uint64_t minVersion, int timeoutMs) const {
  if (!m_impl) return false;
  std::unique_lock lock(m_impl->stateMutex);
  return m_impl->stateCv.wait_for(lock, std::chrono::milliseconds(std::max(0, timeoutMs)), [&] {
    auto it = m_impl->slotVersions.find(slotId);
    return it != m_impl->slotVersions.end() && it->second >= minVersion;
  });
}

bool LiveSession::readLastFrameRgba(std::vector<uint8_t>& outRgba, uint32_t& outWidth, uint32_t& outHeight) const {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  const auto* lr = m_impl ? m_impl->liveRender() : nullptr;
  if (!m_impl || !lr) return false;
  return lr->readLastFrameRgba(
      outRgba, outWidth, outHeight, std::chrono::milliseconds(3000), [impl = m_impl]() { impl->markRenderDirty(); });
#else
  (void)outRgba; (void)outWidth; (void)outHeight;
  return false;
#endif
}

namespace detail {

std::unique_ptr<LiveSession> openLiveSession(LiveRunnerHost& host, LiveOptions options, std::string* error) {
  const auto fail = [error](const std::string& msg) {
    if (error) *error = msg;
    return std::unique_ptr<LiveSession>{};
  };
  if (options.sampleRate != 44100 && options.sampleRate != 48000) {
    return fail("LiveOptions::sampleRate must be 44100 or 48000");
  }
  if (options.width <= 0 || options.height <= 0 || options.width > 16384 || options.height > 16384) {
    return fail("LiveOptions width and height must be in [1, 16384]");
  }
  if (!options.frameRate.display && (!std::isfinite(options.frameRate.fps) || options.frameRate.fps <= 0.0)) {
    return fail("LiveOptions fixed frameRate.fps must be positive");
  }

  auto impl = std::make_shared<LiveSession::Impl>(host, std::move(options));
  {
    std::lock_guard lock(impl->token->mutex);
    impl->token->weakImpl = impl;
  }

  // Load optional shader catalog JSON (either inline JSON or file path).
  if (!impl->options.shaderCatalogJson.empty()) {
    const std::string& src = impl->options.shaderCatalogJson;
    if (src.front() == '{') {
      impl->catalogJson = src;
    } else {
      std::ifstream in(src, std::ios::binary);
      if (!in) return fail("Cannot read shader catalog file: " + src);
      impl->catalogJson.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    }
    std::string catErr;
    if (!nt::realtime::populateRegistryFromShaderCatalog(impl->catalogJson, impl->registry, &catErr)) {
      return fail("Invalid shader catalog: " + catErr);
    }
  }

  // Acquire the shared process-wide WebGPU device if GPU is enabled or a surface is requested.
  const bool wantGpu =
      host.hostOptions().gpu.enabled || impl->options.target.kind == PresentTargetKind::Surface ||
      !impl->catalogJson.empty();
  if (wantGpu) {
    GpuOptions gpuOpts = host.hostOptions().gpu;
    gpuOpts.enabled = true;
    std::string gpuErr;
    impl->gpuDevice = host::gpu::Device::acquire(gpuOpts, gpuErr);
    if (!impl->gpuDevice && impl->options.target.kind == PresentTargetKind::Surface) {
      return fail("Cannot acquire shared GPU device for surface: " + gpuErr);
    }
  }

  // Open nt::realtime::LiveSession (owns audio device, audio render thread, and the single prepare thread).
  nt::realtime::LiveConfig audioCfg;
  audioCfg.backend = impl->options.audio == AudioBackend::System ? nt::audio::PlaybackDevice::Backend::System
                                                                 : nt::audio::PlaybackDevice::Backend::Null;
  audioCfg.deviceName = impl->options.audioDeviceName;
  audioCfg.sampleRate = static_cast<unsigned>(impl->options.sampleRate);
  audioCfg.maxSlots = 32;
  audioCfg.maxParams = 4096;
  audioCfg.startPlaying = impl->options.startPlaying;
  audioCfg.registry = impl->registry;
  std::string audioErr;
  impl->audioSession = nt::realtime::LiveSession::open(audioCfg, &audioErr);
  if (!impl->audioSession) {
    return fail("Failed to open realtime audio session: " + audioErr);
  }

  auto weakToken = std::weak_ptr<SessionToken>(impl->token);

#ifdef NODETOOL_GRAPH_RUNNER_GPU
  // Create LiveRenderSession BEFORE registering prepare hooks so prepareThread
  // sees the initialized render session with release-acquire ordering.
  if (impl->gpuDevice && !impl->catalogJson.empty()) {
    const auto nativeCtx = impl->gpuDevice->nativeContext();
    if (nativeCtx.valid()) {
      nt::realtime::LiveRenderConfig rcfg;
      rcfg.sharedDevice.instance = nativeCtx.instance;
      rcfg.sharedDevice.adapter = nativeCtx.adapter;
      rcfg.sharedDevice.device = nativeCtx.device;
      rcfg.sharedDevice.queue = nativeCtx.queue;
      rcfg.catalogJson = impl->catalogJson;
      rcfg.maxSlots = 32;
      rcfg.textureBudgetBytes = impl->options.textureBudgetBytes;

      std::string rerr;
      auto created = nt::realtime::LiveRenderSession::create(
          rcfg, impl->audioSession->params(), impl->audioSession->audioApplied(),
          [weakToken](double presentationSeconds) -> nt::realtime::RenderClockView {
            if (auto tok = weakToken.lock()) {
              if (auto self = tok->lock()) {
                if (self->audioSession) return self->audioSession->renderClockView(presentationSeconds);
              }
            }
            return {};
          },
          &rerr);
      if (!created && impl->options.target.kind == PresentTargetKind::Surface) {
        impl->audioSession.reset();
        return fail("Failed to initialize live render session: " + rerr);
      }
      if (created) {
        impl->liveRenderStorage = std::move(created);
        impl->liveRenderPtr.store(impl->liveRenderStorage.get(), std::memory_order_release);
      }
    }
  }
#endif

  // Register prepare-thread cycle hook (retire queue drain + <= 4 Hz stats emission)
  // and shutdown hook (reclaims render plans/textures on prepare thread before exit).
  std::weak_ptr<LiveSession::Impl> weakImpl = impl;
  impl->audioSession->setPrepareHooks(
      [weakToken]() {
        if (auto tok = weakToken.lock()) {
          if (auto self = tok->lock()) {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
            if (auto* lr = self->liveRender()) (void)lr->drainRetired();
#endif
            self->emitStatsIfDue();
          }
        }
      },
      [weakImpl]() {
        if (auto self = weakImpl.lock()) {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
          if (auto* lr = self->liveRender()) lr->reclaimAll();
#endif
        }
      });

#ifdef NODETOOL_GRAPH_RUNNER_GPU
  // Open RenderLoop for Surface or Texture target (HostTarget drives renderFrame externally).
  if (impl->gpuDevice && impl->options.target.kind != PresentTargetKind::HostTarget) {
    const auto nativeCtx = impl->gpuDevice->nativeContext();
    if (nativeCtx.valid()) {
      nt::realtime::WgpuSharedDeviceContext sharedCtx;
      sharedCtx.instance = nativeCtx.instance;
      sharedCtx.adapter = nativeCtx.adapter;
      sharedCtx.device = nativeCtx.device;
      sharedCtx.queue = nativeCtx.queue;

      nt::realtime::WgpuFrameDrawCallback drawCb =
          [weakToken](void* dev, void* queue, void* view, uint32_t fmt, const nt::realtime::RenderFrameContext& ctx) {
            if (auto tok = weakToken.lock()) {
              if (auto self = tok->lock()) {
                if (auto* lr = self->liveRender()) return lr->renderFrame(dev, queue, view, fmt, ctx);
              }
            }
            return true;
          };

      std::unique_ptr<nt::realtime::RenderTargetBackend> backend;
      std::string backendErr;
      if (impl->options.target.kind == PresentTargetKind::Surface) {
        const auto rtDesc = toRealtimeSurface(impl->options.target.surface);
        backend = nt::realtime::WgpuSurfacePresenter::open(sharedCtx, rtDesc, std::move(drawCb), &backendErr);
        if (!backend) {
          impl->audioSession.reset();
          return fail("Failed to open WgpuSurfacePresenter: " + backendErr);
        }
        if (!impl->startRenderLoop(std::move(backend), impl->options.target.surface.width,
                                   impl->options.target.surface.height, true, &backendErr)) {
          impl->audioSession.reset();
          return fail("Failed to open RenderLoop: " + backendErr);
        }
      } else {
        const double period = (!impl->options.frameRate.display && impl->options.frameRate.fps > 0.0)
                                  ? (1.0 / impl->options.frameRate.fps)
                                  : (1.0 / 60.0);
        backend = nt::realtime::WgpuHeadlessBackend::open(
            sharedCtx, static_cast<uint32_t>(impl->options.width), static_cast<uint32_t>(impl->options.height), period,
            std::move(drawCb), &backendErr);
        if (backend) {
          (void)impl->startRenderLoop(std::move(backend), static_cast<uint32_t>(impl->options.width),
                                      static_cast<uint32_t>(impl->options.height), false, &backendErr);
        }
      }
    }
  }
#endif

  host.registerLiveSession();
  impl->registered = true;

  // Section 14.1: emit initial job_update running message before live_stats can fire.
  impl->emitMessage(Json{
      {"type", "job_update"},
      {"status", "running"},
      {"job_id", impl->sessionId},
      {"workflow_id", impl->workflowId},
  });
  impl->runningEmitted.store(true, std::memory_order_release);

  return std::make_unique<LiveSession>(std::move(impl));
}

}  // namespace detail
}  // namespace gr
