// Implementation of gr::LiveSession (design sections 5.5, 7, 9.2, 9.5, 10.4,
// 11.1, 11.2, 11.3, 14.1, RT-F45, RT-F50).
#include "live_session_internal.h"

#include "host/gpu.h"
#include "host/gpu_device.h"
#include "host/image.h"
#include "host/paths.h"
#include "kernel/actor.h"
#include "kernel/json.h"

#include "audio/PlaybackDevice.h"
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/live_render.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/render_loop.h"
#include "nodetool/realtime/submit_gate.h"
#include "nodetool/realtime/wgpu_surface_presenter.h"

#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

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
constexpr auto kStatsEmitInterval = std::chrono::milliseconds(255); // <= 4 Hz (design 14.1, strictly >= 250 ms)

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

// Bridges gr::host::gpu::Device's BatchGate to either a RenderLoop SubmitGate
// or a HostTarget SubmitGate (A5, design 9.2 rules 1-5).
class BatchGateAdapter final : public host::gpu::BatchGate {
public:
  explicit BatchGateAdapter(std::weak_ptr<nt::realtime::RenderLoop> loop) : loop_(std::move(loop)) {}
  explicit BatchGateAdapter(std::weak_ptr<nt::realtime::SubmitGate> gate) : directGate_(std::move(gate)) {}

  void stopAccepting() noexcept { accepting_.store(false, std::memory_order_release); }

  bool accepting() const override { return accepting_.load(std::memory_order_acquire); }

  bool submitBatch(std::function<void()> unit) override {
    if (!accepting()) return false;
    if (auto loop = loop_.lock()) {
      return loop->submitBatch(std::move(unit));
    }
    if (auto gate = directGate_.lock()) {
      return gate->submitBatch(std::move(unit));
    }
    return false;
  }

  void batchDone() override {
    if (auto loop = loop_.lock()) {
      loop->batchDone();
      return;
    }
    if (auto gate = directGate_.lock()) {
      gate->batchDone();
    }
  }

private:
  std::weak_ptr<nt::realtime::RenderLoop> loop_;
  std::weak_ptr<nt::realtime::SubmitGate> directGate_;
  std::atomic<bool> accepting_{true};
};

// Shared between LiveSession and its in-flight batch runs / scheduled worker /
// prepare / render callbacks (design section 7, RT-F50, A1/S1). Tracks active
// callbacks via RAII Guard so shutdown() closes admission and drains all
// already-admitted callbacks before tearing down subsystems or delivering
// terminal job_update.
struct SessionToken {
  struct Guard {
    std::shared_ptr<SessionToken> token;
    std::shared_ptr<LiveSession::Impl> impl;

    Guard() = default;
    Guard(std::shared_ptr<SessionToken> t, std::shared_ptr<LiveSession::Impl> i) noexcept
        : token(std::move(t)), impl(std::move(i)) {}
    Guard(const Guard&) = delete;
    Guard& operator=(const Guard&) = delete;
    Guard(Guard&& other) noexcept : token(std::move(other.token)), impl(std::move(other.impl)) {}
    Guard& operator=(Guard&& other) noexcept {
      if (this != &other) {
        release();
        token = std::move(other.token);
        impl = std::move(other.impl);
      }
      return *this;
    }
    ~Guard() { release(); }

    explicit operator bool() const noexcept { return static_cast<bool>(impl); }
    LiveSession::Impl* operator->() const noexcept { return impl.get(); }
    LiveSession::Impl& operator*() const noexcept { return *impl; }

  private:
    void release() noexcept {
      impl.reset();
      if (token) {
        auto t = std::move(token);
        t->releaseOne();
      }
    }
  };

  std::atomic<bool> closed{false};
  mutable std::mutex mutex;
  mutable std::condition_variable cv;
  std::weak_ptr<LiveSession::Impl> weakImpl;
  size_t inFlight = 0;

  void beginClose() {
    std::lock_guard lock(mutex);
    closed.store(true, std::memory_order_release);
    weakImpl.reset();
  }

  void drain() {
    std::unique_lock lock(mutex);
    closed.store(true, std::memory_order_release);
    weakImpl.reset();
    cv.wait(lock, [this] { return inFlight == 0; });
  }

  Guard tryAcquire(const std::shared_ptr<SessionToken>& selfToken) {
    if (closed.load(std::memory_order_acquire)) return {};
    std::lock_guard lock(mutex);
    if (closed.load(std::memory_order_acquire)) return {};
    auto impl = weakImpl.lock();
    if (!impl) return {};
    ++inFlight;
    return Guard(selfToken, std::move(impl));
  }

  void releaseOne() noexcept {
    bool notify = false;
    try {
      std::lock_guard lock(mutex);
      if (inFlight > 0) --inFlight;
      notify = (inFlight == 0 && closed.load(std::memory_order_acquire));
    } catch (...) {
      return;
    }
    if (notify) cv.notify_all();
  }
};

// Dedicated single-thread serialized delivery queue for user `onMessage`
// callbacks (AC2_2/AC2_3/SC2_2, SC1):
// - Background threads (worker, prepare, render) only enqueue non-blockingly
//   and never invoke user callbacks while holding SessionToken::Guard or on
//   threads joined by ~LiveSession().
// - `closeAndDrain()` stops admitting new messages, appends the terminal
//   `completed` message last, and joins the delivery thread (unless called
//   reentrantly from the delivery thread itself) so ZERO callbacks can run
//   after ~LiveSession() returns.
struct MessageDispatcher : std::enable_shared_from_this<MessageDispatcher> {
  std::mutex mutex;
  std::condition_variable cv;
  std::deque<std::string> queue;
  std::function<void(const std::string&)> onMessage;
  bool accepting = true;
  bool started = false;
  uint64_t lastEmittedReportRev = 0; // guarded by mutex (AC3_4)
  // Shared with GraphRunner::Impl::retiredThreads so reapRetiredThreads() can
  // join already-exited delivery threads on subsequent opens (AC4_1/SC4_1).
  std::shared_ptr<std::atomic<bool>> finished = std::make_shared<std::atomic<bool>>(false);
  std::jthread worker;

  void start(std::function<void(const std::string&)> cb) {
    if (!cb) return;
    std::lock_guard lock(mutex);
    if (started || !accepting) return;
    onMessage = std::move(cb);
    started = true;
    auto self = shared_from_this();
    worker = std::jthread([self = std::move(self)]() { self->runLoop(); });
  }

  void runLoop() {
    for (;;) {
      std::string next;
      std::function<void(const std::string&)> cb;
      {
        std::unique_lock lock(mutex);
        cv.wait(lock, [this] { return !queue.empty() || !accepting; });
        if (queue.empty()) {
          if (!accepting) break;
          continue;
        }
        next = std::move(queue.front());
        queue.pop_front();
        cb = onMessage;
      }
      if (!cb) continue;
      try {
        cb(next);
      } catch (const std::exception& e) {
        logLine("WARN", kLog, std::string("live message handler threw: ") + e.what());
      } catch (...) {
        logLine("WARN", kLog, "live message handler threw an unknown exception");
      }
    }
    {
      std::lock_guard lock(mutex);
      onMessage = nullptr;
    }
    finished->store(true, std::memory_order_release);
  }

  void emit(std::string text) {
    {
      std::lock_guard lock(mutex);
      if (!accepting || !started) return;
      queue.push_back(std::move(text));
    }
    cv.notify_one();
  }

  // AC3_4: atomically enforce monotonic compile-report revision order at enqueue time.
  void emitCompileReport(uint64_t revision, std::string text) {
    {
      std::lock_guard lock(mutex);
      if (!accepting || !started) return;
      if (revision < lastEmittedReportRev) return;
      lastEmittedReportRev = revision;
      queue.push_back(std::move(text));
    }
    cv.notify_one();
  }

  // AC3_1/SC3_1 & SC3_3: close admission, enqueue terminal `completed` message
  // last, and join worker on non-reentrant close. On direct reentrant close
  // from inside `onMessage`, clear pending non-terminal messages, append
  // `terminalMsg` so it runs right after the current callback returns, and
  // transfer the thread handle to `host->retireFinishedThread()` (zero detach).
  void closeAndDrain(std::optional<std::string> terminalMsg, detail::LiveRunnerHost* host = nullptr) {
    std::jthread toJoin;
    std::jthread toRetire;
    {
      std::lock_guard lock(mutex);
      if (!accepting) return;
      accepting = false;
      const bool isSelf = worker.joinable() && (std::this_thread::get_id() == worker.get_id());
      if (isSelf) {
        queue.clear();
        if (started && terminalMsg) {
          queue.push_back(std::move(*terminalMsg));
        }
        toRetire = std::move(worker);
      } else {
        if (started && terminalMsg) {
          queue.push_back(std::move(*terminalMsg));
        }
        toJoin = std::move(worker);
      }
    }
    cv.notify_all();
    if (toJoin.joinable()) {
      toJoin.join();
    } else if (toRetire.joinable()) {
      if (host) {
        host->retireFinishedThread(std::move(toRetire), finished);
      } else {
        toRetire.detach();
      }
    }
  }
};

struct PendingMessages {
  struct Entry {
    std::optional<uint64_t> compileReportRev;
    std::string text;
  };
  std::shared_ptr<MessageDispatcher> dispatcher;
  std::vector<Entry> items;

  void push(const Json& msg) {
    items.push_back({std::nullopt, msg.dump(-1, ' ', false, Json::error_handler_t::replace)});
  }

  void pushCompileReport(uint64_t revision, const Json& msg) {
    items.push_back({revision, msg.dump(-1, ' ', false, Json::error_handler_t::replace)});
  }

  void flush() {
    if (!dispatcher) return;
    for (auto& entry : items) {
      if (entry.compileReportRev) {
        dispatcher->emitCompileReport(*entry.compileReportRev, std::move(entry.text));
      } else {
        dispatcher->emit(std::move(entry.text));
      }
    }
    items.clear();
  }
};

// Opens a confined file relative to its matched confined `rootDir` by walking
// every path component with O_NOFOLLOW + O_DIRECTORY on POSIX (SC5), eliminating
// ancestor symlink TOCTOU races between confinement and open.
std::vector<uint8_t> readConfinedFileBytes(const std::string& rootDir, const std::string& realPath) {
  constexpr uint64_t kMaxMediaBytes = 256ull * 1024 * 1024;
#if !defined(_WIN32)
  struct FdGuard {
    int fd = -1;
    explicit FdGuard(int f) noexcept : fd(f) {}
    FdGuard(const FdGuard&) = delete;
    FdGuard& operator=(const FdGuard&) = delete;
    FdGuard(FdGuard&& o) noexcept : fd(o.fd) { o.fd = -1; }
    FdGuard& operator=(FdGuard&& o) noexcept {
      if (this != &o) {
        if (fd >= 0) ::close(fd);
        fd = o.fd;
        o.fd = -1;
      }
      return *this;
    }
    ~FdGuard() {
      if (fd >= 0) ::close(fd);
    }
  };
  namespace fs = std::filesystem;
  const fs::path rootP(rootDir);
  const fs::path fileP(realPath);
  std::error_code ec;
  const fs::path rel = fs::relative(fileP, rootP, ec);
  if (ec || rel.empty() || rel.is_absolute()) {
    throw std::runtime_error("Confined media path escaped root: " + realPath);
  }
  std::vector<std::string> parts;
  for (const auto& part : rel) {
    const std::string s = part.string();
    if (s.empty() || s == ".") continue;
    if (s == "..") throw std::runtime_error("Confined media path contains parent traversal: " + realPath);
    parts.push_back(s);
  }
  if (parts.empty()) {
    throw std::runtime_error("Confined media path names a directory: " + realPath);
  }
  FdGuard dirFd(::open(rootDir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
  if (dirFd.fd < 0) {
    throw std::runtime_error("Cannot open confined media root directory: " + rootDir);
  }
  for (size_t i = 0; i + 1 < parts.size(); ++i) {
    const int nextFd = ::openat(dirFd.fd, parts[i].c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (nextFd < 0) {
      throw std::runtime_error("Cannot traverse confined media directory (symlink or missing): " + realPath);
    }
    dirFd = FdGuard(nextFd);
  }
  const int rawFd = ::openat(dirFd.fd, parts.back().c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (rawFd < 0) {
    throw std::runtime_error("Cannot open confined media file (refused or missing): " + realPath);
  }
  FdGuard fd(rawFd);
  struct stat st{};
  if (::fstat(fd.fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 ||
      static_cast<uint64_t>(st.st_size) > kMaxMediaBytes) {
    throw std::runtime_error("Invalid media file type or size: " + realPath);
  }
  std::vector<uint8_t> bytes(static_cast<size_t>(st.st_size));
  size_t total = 0;
  while (total < bytes.size()) {
    const ssize_t n = ::read(fd.fd, bytes.data() + total, bytes.size() - total);
    if (n <= 0) throw std::runtime_error("Failed reading media file: " + realPath);
    total += static_cast<size_t>(n);
  }
  return bytes;
#else
  (void)rootDir;
  std::ifstream in(realPath, std::ios::binary | std::ios::ate);
  if (!in) throw std::runtime_error("Cannot open media file: " + realPath);
  const auto sz = in.tellg();
  if (sz <= 0 || static_cast<uint64_t>(sz) > kMaxMediaBytes) {
    throw std::runtime_error("Invalid media file size: " + realPath);
  }
  std::vector<uint8_t> bytes(static_cast<size_t>(sz));
  in.seekg(0);
  in.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
  if (!in) throw std::runtime_error("Failed reading media file: " + realPath);
  return bytes;
#endif
}

struct ConfinedFileMatch {
  std::string rootDir;
  std::string realPath;
};

bool isInsideReservedWorkspace(const std::string& realPath, const std::string& workspaceDir) {
  if (workspaceDir.empty()) return false;
  const auto wsRoots = host::canonicalRoots({{workspaceDir, false}});
  if (wsRoots.empty()) return false;
  const std::string reservedPrefix = wsRoots.front().dir + "/.nodetool";
  return realPath == reservedPrefix ||
         (realPath.size() > reservedPrefix.size() && realPath.rfind(reservedPrefix, 0) == 0 &&
          (realPath[reservedPrefix.size()] == '/' || realPath[reservedPrefix.size()] == '\\'));
}

std::optional<ConfinedFileMatch> resolveConfinedAssetFile(const std::string& assetDir,
                                                          const std::string& workspaceDir,
                                                          const std::string& assetId) {
  if (assetDir.empty() || assetId.empty()) return std::nullopt;
  if (assetId.find("..") != std::string::npos || assetId.find('/') != std::string::npos ||
      assetId.find('\\') != std::string::npos) {
    return std::nullopt;
  }
  auto assetRoots = host::canonicalRoots({{assetDir, false}});
  if (assetRoots.empty()) return std::nullopt;
  if (!workspaceDir.empty()) {
    host::reserveWorkspace(assetRoots, workspaceDir);
  }
  const std::string rootDir = assetRoots.front().dir;
  if (isInsideReservedWorkspace(rootDir, workspaceDir)) return std::nullopt;
  const std::filesystem::path dir(rootDir);
  auto tryConfine = [&](const std::string& candidate) -> std::optional<ConfinedFileMatch> {
    try {
      const auto resolved =
          host::confine(assetRoots, rootDir, candidate, host::Access::Read, "open", /*noSymlinks=*/true);
      if (resolved.exists && !isInsideReservedWorkspace(resolved.real, workspaceDir)) {
        return ConfinedFileMatch{rootDir, resolved.real};
      }
    } catch (const host::FsError&) {
      return std::nullopt;
    }
    return std::nullopt;
  };
  if (auto exact = tryConfine((dir / assetId).string())) return exact;
  std::error_code ec;
  const std::string prefix = assetId + ".";
  for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
    if (ec) break;
    const std::string name = entry.path().filename().string();
    if (name.rfind(prefix, 0) == 0) {
      if (auto matched = tryConfine(entry.path().string())) return matched;
    }
  }
  return std::nullopt;
}

std::string findMatchingRootDir(const std::vector<host::Root>& roots, const std::string& realPath) {
  std::string best;
  for (const auto& r : roots) {
    // SC3_5: delegate canonical root containment to host::isWithin (handles `/`
    // and POSIX directory names containing literal backslashes cleanly).
    if (!r.dir.empty() && host::isWithin(r.dir, realPath) && r.dir.size() > best.size()) {
      best = r.dir;
    }
  }
  return best;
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
        if (auto m = resolveConfinedAssetFile(hostOpts.assetDir, hostOpts.workspaceDir, id)) {
          return readConfinedFileBytes(m->rootDir, m->realPath);
        }
        throw std::runtime_error("Asset not found or denied in assetDir: " + uri);
      }
      std::string pathStr = uri;
      if (pathStr.rfind("file://", 0) == 0) {
        pathStr = pathStr.substr(7);
      }
      // S2 & SC5: route local URI confinement through host/paths.h (default-deny,
      // symlink refusal, `.nodetool/` workspace exclusion, and root-relative openat).
      std::vector<std::pair<std::string, bool>> dirSpecs;
      if (!hostOpts.workspaceDir.empty()) dirSpecs.emplace_back(hostOpts.workspaceDir, false);
      if (!hostOpts.assetDir.empty()) dirSpecs.emplace_back(hostOpts.assetDir, false);
      for (const auto& r : hostOpts.readRoots) {
        if (!r.empty()) dirSpecs.emplace_back(r, false);
      }
      if (dirSpecs.empty()) {
        throw std::runtime_error("Local media URI read denied: no allowed read roots configured");
      }
      auto roots = host::canonicalRoots(dirSpecs);
      if (!hostOpts.workspaceDir.empty()) {
        host::reserveWorkspace(roots, hostOpts.workspaceDir);
      }
      if (roots.empty()) {
        throw std::runtime_error("Local media URI read denied: no valid read roots configured");
      }
      const std::string cwd = roots.front().dir;
      try {
        const auto resolved =
            host::confine(roots, cwd, pathStr, host::Access::Read, "open", /*noSymlinks=*/true);
        if (isInsideReservedWorkspace(resolved.real, hostOpts.workspaceDir)) {
          throw std::runtime_error("Local media URI read denied: inside reserved .nodetool workspace directory");
        }
        const std::string rootDir = findMatchingRootDir(roots, resolved.real);
        if (rootDir.empty()) {
          throw std::runtime_error("Local media URI read denied: outside allowed roots");
        }
        return readConfinedFileBytes(rootDir, resolved.real);
      } catch (const host::FsError& e) {
        throw std::runtime_error(std::string("Local media URI read denied: ") + e.what());
      }
    }
  }
  // 3. asset_id field.
  if (ref.contains("asset_id") && ref["asset_id"].is_string()) {
    const std::string& id = ref["asset_id"].get_ref<const std::string&>();
    if (auto m = resolveConfinedAssetFile(hostOpts.assetDir, hostOpts.workspaceDir, id)) {
      return readConfinedFileBytes(m->rootDir, m->realPath);
    }
    throw std::runtime_error("Asset not found or denied in assetDir: " + id);
  }
  throw std::runtime_error("Media ref has no data, uri, or asset_id");
}

}  // namespace

namespace detail {

std::vector<uint8_t> resolveLiveMediaRefBytes(const std::string& refJson, const HostOptions& hostOpts) {
  return resolveMediaRefBytes(Json::parse(refJson), hostOpts);
}

}  // namespace detail

namespace {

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
  uint64_t sessionSeqId = 0;
  // Per-Device monotonic BatchGate owner ID (AC1/SC6): prevents cross-runner
  // owner collisions on the process-wide shared WGPUDevice.
  uint64_t gpuGateOwnerId = 0;
  std::string sessionId;
  std::string workflowId;
  // Shared with in-flight batch runs & scheduled worker tasks (RT-F50).
  std::shared_ptr<SessionToken> token = std::make_shared<SessionToken>();
  // Shared message dispatcher invoked strictly outside SessionToken::Guard (SC1).
  std::shared_ptr<MessageDispatcher> dispatcher = std::make_shared<MessageDispatcher>();

  // Process-wide shared WebGPU device (optional when GPU is disabled).
  std::shared_ptr<host::gpu::Device> gpuDevice;
  // Immutable catalog configured in openLiveSession() (read-only after open, AC6/SC9).
  std::string configuredCatalogJson;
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
  std::string resolvedCatalogJson; // guarded by renderInitMutex (AC6/SC9)
  std::unique_ptr<nt::realtime::LiveRenderSession> liveRenderStorage;
  std::atomic<nt::realtime::LiveRenderSession*> liveRenderPtr{nullptr};

  nt::realtime::LiveRenderSession* liveRender() const noexcept {
    return liveRenderPtr.load(std::memory_order_acquire);
  }
#endif

  // Guarded by renderLoopMutex: RenderLoop + HostTarget SubmitGate + BatchGateAdapter.
  // Shared ownership with BatchGateAdapter via weak_ptr only; cleared on detachSurface().
  mutable std::mutex renderLoopMutex;
  std::shared_ptr<nt::realtime::RenderLoop> renderLoop;
  std::shared_ptr<nt::realtime::SubmitGate> hostSubmitGate;
  std::shared_ptr<BatchGateAdapter> batchGateAdapter;
  // Managed completion poller for PresentTargetKind::HostTarget (AC5/SC4).
  // Joined in shutdown() before token->drain() / audioSession.reset().
  std::jthread hostPollThread;
  std::atomic<bool> surfaceAttached{false};
  std::atomic<bool> gpuDeviceLost{false};

  // Protected by stateMutex: compiler state, param slot lookup, batch tracking,
  // slot versions, and stream-slot producer generations.
  struct PendingHostParam {
    uint64_t seq = 0;
    std::vector<double> lanes;
  };
  mutable std::mutex stateMutex;
  mutable std::condition_variable stateCv;
  uint64_t nextRevision = 1;
  uint64_t activeCompileRevision = 0;
  // AC2_4/SC2_5: tracks newest report revision separately from activeCompileRevision
  // so an older successful compile finishing late never overwrites a newer failure report.
  uint64_t latestReportRevision = 0;
  uint64_t nextParamWriteSeq = 1;
  // AC3_3/SC4_3: serialize compile -> prepare so each candidate snapshots only
  // `committedParamAllocation` (never an unvalidated candidate's working slots).
  // Rejected edits leave `committedParamAllocation` untouched and reclaim their
  // transient slot IDs immediately for any subsequent or pipelined edit.
  struct PendingCompile {
    uint64_t revision = 0;
    std::string graphJson;
  };
  Json committedParamAllocation = Json::object();
  bool hasCommittedAllocation = false;
  bool compileInFlight = false;
  std::deque<PendingCompile> pendingCompiles;
  std::unordered_map<std::string, uint32_t> paramSlotMap;
  std::unordered_map<std::string, std::vector<std::string>> committedOutputHandles;
  std::unordered_map<std::string, PendingHostParam> pendingHostParams;
  std::unordered_map<uint32_t, uint64_t> lastAppliedSlotSeq;
  std::unordered_map<std::string, std::string> lastBatchRegionHashes;
  std::unordered_map<std::string, std::string> inFlightBatchJobByRegion;
  std::unordered_set<std::string> allActiveBatchJobs;
  // Per-batch-job cancellation flags checked by streaming chunk retries (SC11).
  std::unordered_map<std::string, std::shared_ptr<std::atomic<bool>>> batchJobCancelled;
  uint64_t nextBatchJobSeq = 1;
  std::unordered_map<std::string, uint64_t> slotVersions;
  // Fresh stream ring per (slotId, batchJobId) producer generation (AC9).
  std::unordered_map<std::string, std::shared_ptr<nt::realtime::AudioStreamRing>> streamSlotByJob;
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
  // Prepare thread only.
  bool hasStatsEmitBaseline = false;
  Clock::time_point lastStatsEmit = Clock::now();

  bool registered = false;

  Impl(detail::LiveRunnerHost& h, LiveOptions opts)
      : host(h),
        options(std::move(opts)),
        sessionSeqId(h.nextLiveSessionSeq()),
        sessionId(options.sessionId.empty() ? ("live-" + std::to_string(sessionSeqId)) : options.sessionId),
        workflowId(options.workflowId) {
    // AC3_2/SC3_2: do NOT start dispatcher->worker here; openLiveSession()
    // starts it ONLY after all fallible initialization succeeds so failed opens
    // never leak a waiting thread or user callback captures.
  }

  Json makeNodeErrorJson(const std::string& nodeId, const std::string& detail) const {
    return Json{
        {"type", "node_update"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
        {"node_id", nodeId},
        {"status", "error"},
        {"error", detail},
    };
  }

  Json makeCompileReportJson(const LiveCompileReport& report) const {
    Json stopped = Json::array();
    for (const auto& s : report.stoppedNodes) {
      stopped.push_back({{"node_id", s.nodeId}, {"reason", s.reason}, {"detail", s.detail}});
    }
    Json diags = Json::array();
    for (const auto& d : report.diagnostics) {
      diags.push_back({{"node_id", d.nodeId}, {"reason", d.reason}, {"detail", d.detail}});
    }
    Json writable = Json::array();
    for (const auto& w : report.writableParams) {
      writable.push_back({{"node_id", w.nodeId}, {"field", w.field}});
    }
    return Json{
        {"type", "live_compile_report"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
        {"revision", report.revision},
        {"ok", report.ok},
        {"live_nodes", report.liveNodeIds},
        {"stopped_nodes", std::move(stopped)},
        {"diagnostics", std::move(diags)},
        {"batch_regions", report.batchRegionIds},
        {"writable_params", std::move(writable)},
    };
  }

  void queueStatsIfDue(PendingMessages& out) {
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
    out.push(Json{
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
    // WP20 SC6: preserve current live transport state across attachSurface() restarts.
    loopCfg.startPlaying = audioSession ? audioSession->playing() : options.startPlaying;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    const auto* lr = liveRender();
    loopCfg.hasVolatilePass = lr ? lr->hasVolatilePass() : false;
#else
    loopCfg.hasVolatilePass = false;
#endif
    auto weakToken = std::weak_ptr<SessionToken>(token);
    loopCfg.predictAudioSeconds = [weakToken](double presentationSeconds) -> double {
      if (auto tok = weakToken.lock()) {
        if (auto guard = tok->tryAcquire(tok)) {
          if (guard->audioSession) return guard->audioSession->predictAudioSeconds(presentationSeconds);
        }
      }
      return 0.0;
    };
    loopCfg.onDeviceLost = [weakToken](const std::string& reason) {
      PendingMessages pending;
      {
        if (auto tok = weakToken.lock()) {
          if (auto guard = tok->tryAcquire(tok)) {
            guard->gpuDeviceLost.store(true, std::memory_order_release);
            pending.dispatcher = guard->dispatcher;
            pending.push(guard->makeNodeErrorJson("$gpu", reason));
          }
        }
      }
      pending.flush();
    };
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    // Checked lock-free on the render thread so staged dual-plan swaps and
    // synced param updates keep RenderLoop ticking until their audible frame.
    loopCfg.hasPendingWork = [weakToken]() -> bool {
      if (auto tok = weakToken.lock()) {
        if (auto guard = tok->tryAcquire(tok)) {
          if (const auto* lr = guard->liveRender()) return lr->hasPendingSync();
        }
      }
      return false;
    };
#endif

    auto loop = nt::realtime::RenderLoop::open(std::move(backend), std::move(loopCfg), error);
    if (!loop) return false;

    std::shared_ptr<nt::realtime::RenderLoop> sharedLoop(std::move(loop));
    auto adapter = std::make_shared<BatchGateAdapter>(sharedLoop);
    if (gpuDevice && !gpuDevice->tryAttachBatchGate(gpuGateOwnerId, adapter)) {
      adapter->stopAccepting();
      sharedLoop->detachSurface();
      if (error) *error = "Another live GPU session is already active on this WebGPU device";
      return false;
    }
    {
      std::lock_guard lock(renderLoopMutex);
      renderLoop = std::move(sharedLoop);
      batchGateAdapter = std::move(adapter);
    }
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    if (auto* lr = liveRender()) lr->setExternalPollerActive(true);
#endif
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
    if (gpuDevice) gpuDevice->detachBatchGateFor(gpuGateOwnerId);
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    if (auto* lr = liveRender()) lr->setExternalPollerActive(false);
#endif
    if (oldLoop) {
      // Design section 7: detachSurface unconfigures the swapchain and joins
      // the render & poll threads before returning.
      oldLoop->detachSurface();
      oldLoop.reset();
    }
    surfaceAttached.store(false, std::memory_order_release);
  }

  // Ensures LiveRenderSession is initialized once we have a shader catalog JSON.
  // Returns false and populates `errorOut` on failure (A15/S13, AC6/SC9).
  bool ensureRenderSessionOnPrepare(const std::string& maybeCatalog, std::string* errorOut = nullptr) {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    if (liveRender()) return true;
    if (!gpuDevice || !audioSession) {
      if (errorOut) *errorOut = "GPU device or audio session is unavailable for live render";
      return false;
    }
    std::lock_guard initLock(renderInitMutex);
    if (liveRenderStorage) return true;
    const std::string& cat = !resolvedCatalogJson.empty()
                                 ? resolvedCatalogJson
                                 : (!configuredCatalogJson.empty() ? configuredCatalogJson : maybeCatalog);
    if (cat.empty()) {
      if (errorOut) *errorOut = "No GPU shader catalog available for live render session";
      return false;
    }
    std::string catErr;
    if (!nt::realtime::populateRegistryFromShaderCatalog(cat, registry, &catErr)) {
      if (errorOut) *errorOut = "Invalid shader catalog: " + catErr;
      return false;
    }
    nt::realtime::registerFeedbackModules(registry);
    resolvedCatalogJson = cat;

    const auto nativeCtx = gpuDevice->nativeContext();
    if (!nativeCtx.valid()) {
      if (errorOut) *errorOut = "Shared WebGPU native context is unavailable";
      return false;
    }
    nt::realtime::LiveRenderConfig rcfg;
    rcfg.sharedDevice.instance = nativeCtx.instance;
    rcfg.sharedDevice.adapter = nativeCtx.adapter;
    rcfg.sharedDevice.device = nativeCtx.device;
    rcfg.sharedDevice.queue = nativeCtx.queue;
    rcfg.catalogJson = resolvedCatalogJson;
    rcfg.maxSlots = 32;
    rcfg.textureBudgetBytes = options.textureBudgetBytes;

    // AC2/SC2 & A5: route sharedWhite init through RenderLoop or HostTarget SubmitGate
    // via a weak_ptr (aliasing shared_ptr for RenderLoop's owned SubmitGate).
    std::shared_ptr<nt::realtime::RenderLoop> loopRef;
    std::shared_ptr<nt::realtime::SubmitGate> hostGateRef;
    {
      std::lock_guard lock(renderLoopMutex);
      loopRef = renderLoop;
      hostGateRef = hostSubmitGate;
    }
    std::shared_ptr<nt::realtime::SubmitGate> initGateKeepAlive;
    if (loopRef) {
      initGateKeepAlive = std::shared_ptr<nt::realtime::SubmitGate>(loopRef, &loopRef->submitGate());
      rcfg.initGate = initGateKeepAlive;
    } else if (hostGateRef) {
      initGateKeepAlive = hostGateRef;
      rcfg.initGate = initGateKeepAlive;
    }

    auto weakToken = std::weak_ptr<SessionToken>(token);
    std::string err;
    auto created = nt::realtime::LiveRenderSession::create(
        rcfg, audioSession->params(), audioSession->audioApplied(),
        [weakToken](double presentationSeconds) -> nt::realtime::RenderClockView {
          if (auto tok = weakToken.lock()) {
            if (auto guard = tok->tryAcquire(tok)) {
              if (guard->audioSession) return guard->audioSession->renderClockView(presentationSeconds);
            }
          }
          return {};
        },
        &err);
    if (!created) {
      if (errorOut) *errorOut = err.empty() ? "Failed to initialize LiveRenderSession" : err;
      return false;
    }
    if (loopRef || hostGateRef) {
      created->setExternalPollerActive(true);
    }
    liveRenderStorage = std::move(created);
    liveRenderPtr.store(liveRenderStorage.get(), std::memory_order_release);
    return true;
#else
    (void)maybeCatalog;
    if (errorOut) *errorOut = "GPU support is disabled in this build";
    return false;
#endif
  }

  // Invoked on the runner worker thread by SlotWriteExecutor (design 5.5).
  void handleSlotWriteOnWorker(js::Engine& engine,
                               const std::string& batchJobId,
                               const std::shared_ptr<std::atomic<bool>>& batchCancelled,
                               const std::string& slotId,
                               const std::string& kind,
                               const Json& value,
                               bool isStreamChunk,
                               bool eos,
                               PendingMessages& pendingOut) {
    if (token->closed.load(std::memory_order_acquire) || !audioSession) return;
    if (batchCancelled && batchCancelled->load(std::memory_order_acquire)) return;

    // 1. In-process GPU texture (image/x-gpu-texture): MUST detach on the worker
    //    thread BEFORE releaseRunResources runs at job end (design 5.5 rule 2).
    if (kind == "texture" && value.is_object() &&
        value.value("mimeType", std::string()) == kGpuTextureMime &&
        value.contains("texture") && value["texture"].is_object() &&
        value["texture"].contains("gpu") && value["texture"]["gpu"].is_number()) {
      const uint64_t texId = static_cast<uint64_t>(value["texture"]["gpu"].get<double>());
      auto detached = host::gpuDetachTexture(engine, texId);
      if (!detached) {
        pendingOut.push(makeNodeErrorJson(slotId, "Failed to detach batch GPU texture handle " + std::to_string(texId)));
        return;
      }
      std::string cat = host::gpuCatalogJson(engine);
      auto tok = token;
      auto slotCopy = slotId;
      audioSession->postPrepareWork(
          [tok = std::move(tok), slotId = std::move(slotCopy), det = std::move(*detached), cat = std::move(cat)]() mutable {
            PendingMessages pending;
            {
              auto guard = tok->tryAcquire(tok);
              if (!guard) return;
              pending.dispatcher = guard->dispatcher;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
              std::string initErr;
              if (!guard->ensureRenderSessionOnPrepare(cat, &initErr)) {
                pending.push(guard->makeNodeErrorJson(slotId, initErr));
              } else if (auto* lr = guard->liveRender()) {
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
                  pending.push(guard->makeNodeErrorJson(slotId, err));
                } else {
                  guard->recordSlotPublished(slotId, ver);
                }
              }
#else
              (void)slotId; (void)det; (void)cat;
#endif
            }
            pending.flush();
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
        PendingMessages pending;
        {
          const Json& ref = *refPtr;
          auto guard = tok->tryAcquire(tok);
          if (!guard) return;
          pending.dispatcher = guard->dispatcher;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
          std::string initErr;
          if (!guard->ensureRenderSessionOnPrepare(cat, &initErr)) {
            pending.push(guard->makeNodeErrorJson(slotId, initErr));
          } else if (auto* lr = guard->liveRender()) {
            try {
              const auto bytes = resolveMediaRefBytes(ref, guard->host.hostOptions());
              auto img = host::decodeImage(bytes.data(), bytes.size());
              host::gpu::premultiply(img.pixels.data(), size_t(img.width) * img.height);

              std::shared_ptr<nt::realtime::RenderLoop> loopRef;
              std::shared_ptr<nt::realtime::SubmitGate> hostGateRef;
              {
                std::lock_guard lock(guard->renderLoopMutex);
                loopRef = guard->renderLoop;
                hostGateRef = guard->hostSubmitGate;
              }
              uint64_t ver = 0;
              std::string err;
              if (!lr->publishUploadedTextureSlot(slotId, img.pixels, img.width, img.height, loopRef, &ver, &err,
                                                  hostGateRef)) {
                pending.push(guard->makeNodeErrorJson(slotId, err));
              } else {
                guard->recordSlotPublished(slotId, ver);
              }
            } catch (const std::exception& e) {
              pending.push(guard->makeNodeErrorJson(slotId, std::string("Image slot prepare failed: ") + e.what()));
            }
          }
#else
          (void)slotId; (void)ref; (void)cat;
#endif
        }
        pending.flush();
      });
      return;
    }

    // 3. Stream slot (design 10.4): fresh ring per producer generation (AC9),
    //    published immediately on prepare thread BEFORE bounded retry (SC11),
    //    checking both session close and per-batch cancellation.
    if (kind == "stream" || isStreamChunk) {
      auto tok = token;
      auto slotCopy = slotId;
      std::string genKey = slotId + "\n" + batchJobId;
      auto chunkPtr = std::make_shared<Json>(value);
      audioSession->postPrepareWork([tok = std::move(tok), slotId = std::move(slotCopy), genKey = std::move(genKey),
                                     batchCancelled, chunkPtr = std::move(chunkPtr), eos]() {
        PendingMessages pending;
        {
          const Json& chunk = *chunkPtr;
          auto guard = tok->tryAcquire(tok);
          if (!guard || !guard->audioSession) return;
          pending.dispatcher = guard->dispatcher;
          auto isCancelled = [&]() {
            return tok->closed.load(std::memory_order_acquire) ||
                   (batchCancelled && batchCancelled->load(std::memory_order_acquire));
          };
          if (isCancelled()) return;

          std::shared_ptr<nt::realtime::AudioStreamRing> ring;
          bool created = false;
          {
            std::lock_guard lock(guard->stateMutex);
            auto& entry = guard->streamSlotByJob[genKey];
            if (!entry) {
              // 2 seconds of stereo buffer capacity in the stream ring.
              entry = std::make_shared<nt::realtime::AudioStreamRing>(
                  2u, static_cast<size_t>(guard->options.sampleRate) * 2u);
              created = true;
            }
            ring = entry;
          }
          // SC11: publish immediately on the prepare thread BEFORE pushing/retrying
          // so the audio thread begins draining right away on the first chunk.
          if (created) {
            guard->audioSession->publishStreamSlotOnPrepareThread(slotId, ring);
          }
          if (eos && chunk.is_null()) {
            if (!isCancelled() && ring->droppedFrames() == 0) {
              ring->markEos();
            }
            {
              std::lock_guard lock(guard->stateMutex);
              guard->streamSlotByJob.erase(genKey);
            }
            guard->recordSlotPublished(slotId, 1);
          } else {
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
                const auto bytes = resolveMediaRefBytes(chunk, guard->host.hostOptions());
                planar = detail::decodeAudioToPlanarFloat32(bytes.data(), bytes.size(),
                                                            static_cast<unsigned>(guard->options.sampleRate), 2u);
              }
              const size_t totalFrames = planar.size() / 2u;
              bool lostFrames = false;
              if (totalFrames > 0) {
                // A12/S19 & SC11: bounded backpressure retry checking session close & batch cancel.
                size_t written = 0;
                std::vector<float> sliceBuf;
                const auto deadline = Clock::now() + 2s;
                while (written < totalFrames && !isCancelled()) {
                  const size_t remaining = totalFrames - written;
                  size_t pushed = 0;
                  if (written == 0) {
                    pushed = ring->pushPlanar(planar, remaining);
                  } else {
                    sliceBuf.resize(remaining * 2u);
                    std::memcpy(sliceBuf.data(), planar.data() + written, remaining * sizeof(float));
                    std::memcpy(sliceBuf.data() + remaining, planar.data() + totalFrames + written,
                                remaining * sizeof(float));
                    pushed = ring->pushPlanar(sliceBuf, remaining);
                  }
                  written += pushed;
                  if (written >= totalFrames) break;
                  if (Clock::now() >= deadline) {
                    const size_t dropped = totalFrames - written;
                    ring->recordDropped(dropped);
                    lostFrames = true;
                    pending.push(guard->makeNodeErrorJson(slotId, "Stream slot ring overflow: dropped " +
                                                                      std::to_string(dropped) + " audio frames"));
                    break;
                  }
                  std::this_thread::sleep_for(1ms);
                }
                if (written < totalFrames && !lostFrames) {
                  ring->recordDropped(totalFrames - written);
                  lostFrames = true;
                }
              }
              if (eos) {
                if (!lostFrames && !isCancelled() && ring->droppedFrames() == 0) ring->markEos();
                std::lock_guard lock(guard->stateMutex);
                guard->streamSlotByJob.erase(genKey);
              }
              guard->recordSlotPublished(slotId, 1);
            } catch (const std::exception& e) {
              pending.push(guard->makeNodeErrorJson(slotId, std::string("Stream slot chunk decode failed: ") + e.what()));
            }
          }
        }
        pending.flush();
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
      PendingMessages pending;
      {
        const Json& ref = *refPtr;
        auto guard = tok->tryAcquire(tok);
        if (!guard || !guard->audioSession) return;
        pending.dispatcher = guard->dispatcher;
        try {
          std::vector<float> planar;
          if (ref.is_object() && ref.contains("samples") && ref["samples"].is_array()) {
            const auto& arr = ref["samples"];
            const unsigned srcCh = ref.value("channels", 1u);
            const size_t frames = srcCh > 0 ? arr.size() / srcCh : 0;
            if (frames == 0) {
              throw std::runtime_error("Audio buffer slot produced zero frames");
            }
            planar.resize(frames * 2u, 0.0f);
            for (size_t f = 0; f < frames; ++f) {
              const float l = arr[f * srcCh].get<float>();
              const float r = srcCh >= 2 ? arr[f * srcCh + 1].get<float>() : l;
              planar[f] = std::isfinite(l) ? l : 0.0f;
              planar[frames + f] = std::isfinite(r) ? r : 0.0f;
            }
          } else {
            const auto bytes = resolveMediaRefBytes(ref, guard->host.hostOptions());
            planar = detail::decodeAudioToPlanarFloat32(bytes.data(), bytes.size(),
                                                        static_cast<unsigned>(guard->options.sampleRate), 2u);
          }
          if (planar.empty()) {
            throw std::runtime_error("Decoded audio buffer is empty");
          }
          guard->audioSession->publishBufferSlot(slotId, 2u, std::move(planar));
          guard->recordSlotPublished(slotId, 1);
        } catch (const std::exception& e) {
          pending.push(guard->makeNodeErrorJson(slotId, std::string("Audio slot decode failed: ") + e.what()));
        }
      }
      pending.flush();
    });
  }

  void failWorkerCompile(uint64_t revision,
                         const std::string& nodeId,
                         const std::string& reason,
                         const std::string& detail,
                         PendingMessages& pendingOut) {
    pendingOut.push(makeNodeErrorJson(nodeId, reason + ": " + detail));
    LiveCompileReport failedReport;
    failedReport.revision = revision;
    failedReport.ok = false;
    failedReport.diagnostics.push_back({nodeId, reason, detail});
    bool emitReport = false;
    {
      std::lock_guard lock(stateMutex);
      if (failedReport.revision >= latestReportRevision) {
        latestReportRevision = failedReport.revision;
        lastReport = failedReport;
        emitReport = true;
      }
    }
    stateCv.notify_all();
    if (emitReport) pendingOut.pushCompileReport(failedReport.revision, makeCompileReportJson(failedReport));
  }

  // Section 5.5 rule 1 (RT-F45): schedule compiler call on worker Loop between
  // actor steps rather than queuing behind finite batch jobs.
  void scheduleCompileOnWorker(uint64_t rev, std::string graphJson) {
    auto tok = token;
    const bool scheduled = host.scheduleWorkerTask(
        [tok = std::move(tok), rev, graph = std::move(graphJson)](js::Engine* engine, Guest* guest) {
          PendingMessages pending;
          {
            auto guard = tok->tryAcquire(tok);
            if (!guard) return;
            pending.dispatcher = guard->dispatcher;
            if (!engine || !guest) {
              guard->failWorkerCompile(rev, "$compiler", "runner_unavailable",
                                       "GraphRunner guest context is unavailable", pending);
              guard->finishCompileAndDispatchNext();
            } else {
              guard->compileOnWorker(*engine, *guest, rev, graph, pending);
            }
          }
          pending.flush();
        });
    if (!scheduled) {
      std::lock_guard lock(stateMutex);
      compileInFlight = false;
      pendingCompiles.clear();
    }
  }

  // AC3_3/SC4_3: advance the serialized compile -> prepare pipeline once the
  // active candidate has committed or been discarded.
  void finishCompileAndDispatchNext() {
    uint64_t nextRev = 0;
    std::string nextGraph;
    bool dispatchNext = false;
    {
      std::lock_guard lock(stateMutex);
      if (token->closed.load(std::memory_order_acquire) || pendingCompiles.empty()) {
        compileInFlight = false;
        pendingCompiles.clear();
        return;
      }
      nextRev = pendingCompiles.front().revision;
      nextGraph = std::move(pendingCompiles.front().graphJson);
      pendingCompiles.pop_front();
      dispatchNext = true;
    }
    if (dispatchNext) {
      scheduleCompileOnWorker(nextRev, std::move(nextGraph));
    }
  }

  // Executes WP16's TypeScript compiler on the worker Loop between actor steps (RT-F45).
  void compileOnWorker(js::Engine& engine,
                       Guest& guest,
                       uint64_t revision,
                       const std::string& graphJson,
                       PendingMessages& pendingOut) {
    bool handedToPrepare = false;
    try {
      handedToPrepare = compileOnWorkerInner(engine, guest, revision, graphJson, pendingOut);
    } catch (const std::exception& e) {
      pendingOut.push(makeNodeErrorJson("$compiler", std::string("Realtime plan parse failed: ") + e.what()));
    } catch (...) {
      pendingOut.push(makeNodeErrorJson("$compiler", "Realtime plan parse threw an unknown exception"));
    }
    if (!handedToPrepare) {
      finishCompileAndDispatchNext();
    }
  }

  bool compileOnWorkerInner(js::Engine& engine,
                            Guest& guest,
                            uint64_t revision,
                            const std::string& graphJson,
                            PendingMessages& pendingOut) {
    if (token->closed.load(std::memory_order_acquire)) return false;

    Json graph;
    try {
      graph = Json::parse(graphJson);
    } catch (const std::exception& e) {
      pendingOut.push(makeNodeErrorJson("$graph", std::string("Invalid graph JSON: ") + e.what()));
      return false;
    }

    std::unordered_map<std::string, std::vector<std::string>> outputHandlesByNode;
    if (graph.is_object() && graph.contains("edges") && graph["edges"].is_array()) {
      for (const auto& e : graph["edges"]) {
        if (!e.is_object()) continue;
        const std::string src = e.value("source", std::string());
        const std::string srcHandle = e.value("sourceHandle", std::string());
        if (src.empty() || srcHandle.empty()) continue;
        auto& handles = outputHandlesByNode[src];
        if (std::find(handles.begin(), handles.end(), srcHandle) == handles.end()) {
          handles.push_back(srcHandle);
        }
      }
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
      if (hasCommittedAllocation) req["allocation"] = committedParamAllocation;
    }
    if (!options.extraDescriptorsJson.empty()) {
      Json extra = Json::parse(options.extraDescriptorsJson, nullptr, false);
      if (extra.is_object()) req["descriptors"] = std::move(extra);
    }

    Json result;
    try {
      js::Value fn = guest.api("compileRealtime");
      if (!engine.isFunction(fn)) {
        pendingOut.push(makeNodeErrorJson("$compiler", "Guest bundle does not define __nodetool.compileRealtime"));
        return false;
      }
      js::Value out = engine.call(fn, engine.undefined(), {engine.string(req.dump())});
      result = Json::parse(engine.toString(out));
    } catch (const std::exception& e) {
      pendingOut.push(makeNodeErrorJson("$compiler", std::string("Realtime compiler threw: ") + e.what()));
      return false;
    }

    if (token->closed.load(std::memory_order_acquire)) return false;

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
          pendingOut.push(makeNodeErrorJson(diag.nodeId, diag.reason + ": " + diag.detail));
          report.diagnostics.push_back(std::move(diag));
        }
      }
      bool emitReport = false;
      {
        std::lock_guard lock(stateMutex);
        if (report.revision >= latestReportRevision) {
          latestReportRevision = report.revision;
          lastReport = report;
          emitReport = true;
        }
      }
      stateCv.notify_all();
      if (emitReport) pendingOut.pushCompileReport(report.revision, makeCompileReportJson(report));
      return false;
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

    // Build candidate param slot map, writableParams (excluding control-driven
    // params, SC8), and batch region descriptors WITHOUT mutating live session
    // routing or batch state until cross-domain prepare succeeds (SC8).
    const Json& plan = result.at("plan");
    struct CandidateBatchRegion {
      std::string id;
      std::string inputHash;
      std::string graphJson;
    };
    struct CandidateCommit {
      uint64_t revision = 0;
      Json plan;
      std::string planText;
      bool hasAllocation = false;
      Json allocation;
      std::unordered_map<std::string, uint32_t> paramSlotMap;
      std::unordered_map<std::string, std::vector<std::string>> outputHandlesByNode;
      std::vector<CandidateBatchRegion> batchRegions;
      LiveCompileReport report;
      bool hasRender = false;
      bool syncedDualPlan = false;
      std::string catFromGuest;
    };
    auto cand = std::make_shared<CandidateCommit>();
    cand->revision = revision;
    cand->plan = plan;
    cand->planText = plan.dump();
    cand->outputHandlesByNode = std::move(outputHandlesByNode);
    if (result.contains("allocation") && result["allocation"].is_object()) {
      cand->hasAllocation = true;
      cand->allocation = result["allocation"];
    }
    for (const auto& p : plan.at("params")) {
      const auto slot = p.at("slot").get<uint32_t>();
      const std::string nodeId = p.at("node").get<std::string>();
      const std::string field = p.at("field").get<std::string>();
      // SC8: control-driven params (`audioControl` / `renderControl`) ignore host
      // writes; exclude them from `writableParams` and `paramSlotMap`.
      const bool controlDriven = p.contains("audioControl") || p.contains("renderControl");
      if (controlDriven) continue;
      const std::string key = makeParamKey(nodeId, field);
      cand->paramSlotMap[key] = slot;
      if (!nodeId.empty() && !field.empty()) {
        report.writableParams.push_back({nodeId, field});
      }
    }
    if (result.contains("batchRegions") && result["batchRegions"].is_array()) {
      for (const auto& region : result["batchRegions"]) {
        const std::string regionId = region.at("id").get<std::string>();
        const std::string inputHash = region.at("inputHash").get<std::string>();
        report.batchRegionIds.push_back(regionId);
        cand->batchRegions.push_back({regionId, inputHash, region.at("graph").dump()});
      }
    }
    cand->report = std::move(report);
    cand->hasRender = plan.contains("render") && plan["render"].contains("present");
    const bool hasAudio =
        (plan.contains("audio") && !plan["audio"]["nodes"].empty()) ||
        (plan.contains("analysis") && !plan["analysis"].empty());
    cand->syncedDualPlan = cand->hasRender && hasAudio;

    // A15/S13 & AC6/SC9: fetch bundled shader catalog directly from guest
    // independent of gpu.init (read-only configuredCatalogJson check avoids any
    // race with prepare-thread resolvedCatalogJson).
    cand->catFromGuest = host::gpuCatalogJson(engine);
    if (cand->catFromGuest.empty() && configuredCatalogJson.empty()) {
      try {
        js::Value catFn = guest.api("gpuCatalogJson");
        if (engine.isFunction(catFn)) {
          js::Value catVal = engine.call(catFn, engine.undefined(), {});
          if (engine.isString(catVal)) cand->catFromGuest = engine.toString(catVal);
        }
      } catch (...) {
        cand->catFromGuest.clear();
      }
    }

    // Hand candidate to the single prepare thread for atomic cross-domain
    // validation, commit of routing/batch state, and param replay (A8/S6, SC8, SC12).
    if (!audioSession) return false;
    auto tok = token;
    audioSession->postPrepareWork([tok = std::move(tok), cand = std::move(cand)]() {
      PendingMessages pending;
      {
        auto guard = tok->tryAcquire(tok);
        if (guard) {
          do {
            if (!guard->audioSession) break;
            pending.dispatcher = guard->dispatcher;

            auto failCandidate = [&](const std::string& nodeId, const std::string& reason,
                                     const std::string& detail) {
              pending.push(guard->makeNodeErrorJson(nodeId, reason + ": " + detail));
              LiveCompileReport failedReport;
              failedReport.revision = cand->revision;
              failedReport.ok = false;
              failedReport.diagnostics.push_back({nodeId, reason, detail});
              bool emitReport = false;
              {
                // SC8, AC2_4/SC2_5 & AC3_3/SC4_3: surface candidate error only if
                // revision >= latestReportRevision and leave committedParamAllocation
                // and active routing untouched.
                std::lock_guard lock(guard->stateMutex);
                if (failedReport.revision >= guard->latestReportRevision) {
                  guard->latestReportRevision = failedReport.revision;
                  guard->lastReport = failedReport;
                  emitReport = true;
                }
              }
              guard->stateCv.notify_all();
              if (emitReport) {
                pending.pushCompileReport(failedReport.revision, guard->makeCompileReportJson(failedReport));
              }
            };

          // Step A: Stage & validate audio plan without mutating ParamTable or publishing.
          nt::realtime::Diagnostic audioDiag;
          if (!guard->audioSession->preparePlanOnPrepareThread(cand->planText, &audioDiag)) {
            guard->audioSession->discardPreparedPlanOnPrepareThread(audioDiag);
            failCandidate(audioDiag.node, audioDiag.reason, audioDiag.detail);
            break;
          }

          // Step B: Stage & validate render plan (including empty no-op plan when
          //         render.present was removed on mixed -> audio-only edit, A9/S7).
#ifdef NODETOOL_GRAPH_RUNNER_GPU
          nt::realtime::LiveRenderSession* lr = guard->liveRender();
          if (cand->hasRender && !lr) {
            std::string initErr;
            if (!guard->ensureRenderSessionOnPrepare(cand->catFromGuest, &initErr)) {
              guard->audioSession->discardPreparedPlanOnPrepareThread(
                  nt::realtime::Diagnostic{"$render", "init", initErr});
              failCandidate("$render", "init", initErr);
              break;
            }
            lr = guard->liveRender();
          }
          bool renderPrepared = false;
          if (lr) {
            nt::realtime::Diagnostic renderDiag;
            if (!lr->preparePlan(cand->plan, guard->registry, guard->audioSession->controlStateStore(),
                                 cand->syncedDualPlan, &renderDiag,
                                 guard->audioSession->stagedSignalsOnPrepareThread())) {
              lr->discardPreparedPlan();
              guard->audioSession->discardPreparedPlanOnPrepareThread(renderDiag);
              failCandidate(renderDiag.node, renderDiag.reason, renderDiag.detail);
              break;
            }
            renderPrepared = true;
          } else if (cand->hasRender) {
            const std::string err = "Live render session is unavailable";
            guard->audioSession->discardPreparedPlanOnPrepareThread(
                nt::realtime::Diagnostic{"$render", "init", err});
            failCandidate("$render", "init", err);
            break;
          }
#endif

          // Step C: Both domains validated! Commit routing, batch diffs, and host
          //         param overrides atomically under stateMutex inside beforePublish
          //         (SC8, SC12) BEFORE publishing the new plan to audio/render.
          std::vector<std::pair<std::string, std::string>> dirtyRegions;
          std::vector<std::string> jobsToCancel;
          if (cand->hasRender) {
            guard->expectedRenderRevision.store(cand->revision, std::memory_order_release);
          }
          bool emitAcceptedReport = false;
          guard->audioSession->commitPreparedPlanOnPrepareThread([&]() {
            std::lock_guard lock(guard->stateMutex);
            if (cand->hasAllocation) {
              guard->committedParamAllocation = cand->allocation;
              guard->hasCommittedAllocation = true;
            }
            guard->paramSlotMap = cand->paramSlotMap;
            guard->committedOutputHandles = cand->outputHandlesByNode;
            for (const auto& [key, slot] : guard->paramSlotMap) {
              auto pend = guard->pendingHostParams.find(key);
              if (pend != guard->pendingHostParams.end()) {
                auto& lastSeq = guard->lastAppliedSlotSeq[slot];
                if (pend->second.seq >= lastSeq) {
                  lastSeq = pend->second.seq;
                  (void)guard->audioSession->setParam(slot, pend->second.lanes);
                }
              }
            }
            std::unordered_set<std::string> currentRegions;
            for (const auto& reg : cand->batchRegions) {
              currentRegions.insert(reg.id);
              auto prevHash = guard->lastBatchRegionHashes.find(reg.id);
              if (prevHash == guard->lastBatchRegionHashes.end() || prevHash->second != reg.inputHash) {
                guard->lastBatchRegionHashes[reg.id] = reg.inputHash;
                auto oldJob = guard->inFlightBatchJobByRegion.find(reg.id);
                if (oldJob != guard->inFlightBatchJobByRegion.end()) {
                  jobsToCancel.push_back(oldJob->second);
                  if (auto cIt = guard->batchJobCancelled.find(oldJob->second); cIt != guard->batchJobCancelled.end()) {
                    cIt->second->store(true, std::memory_order_release);
                  }
                  guard->inFlightBatchJobByRegion.erase(oldJob);
                }
                dirtyRegions.emplace_back(reg.id, reg.graphJson);
              }
            }
            for (auto it = guard->inFlightBatchJobByRegion.begin(); it != guard->inFlightBatchJobByRegion.end();) {
              if (!currentRegions.contains(it->first)) {
                jobsToCancel.push_back(it->second);
                if (auto cIt = guard->batchJobCancelled.find(it->second); cIt != guard->batchJobCancelled.end()) {
                  cIt->second->store(true, std::memory_order_release);
                }
                guard->lastBatchRegionHashes.erase(it->first);
                it = guard->inFlightBatchJobByRegion.erase(it);
              } else {
                ++it;
              }
            }
            guard->activeCompileRevision = cand->revision;
            if (cand->revision >= guard->latestReportRevision) {
              guard->latestReportRevision = cand->revision;
              guard->lastReport = cand->report;
              emitAcceptedReport = true;
            }
          });
          guard->compiledRevision.store(cand->revision, std::memory_order_release);
#ifdef NODETOOL_GRAPH_RUNNER_GPU
          if (renderPrepared && lr) {
            lr->commitPreparedPlan();
            guard->renderPlanActive.store(cand->hasRender, std::memory_order_release);
            {
              std::lock_guard lock(guard->renderLoopMutex);
              if (guard->renderLoop) {
                guard->renderLoop->setHasVolatilePass(lr->hasVolatilePass());
                guard->renderLoop->markDirty();
              }
            }
          }
#endif
          guard->latestPublishedRevision.store(cand->revision, std::memory_order_release);
          guard->stateCv.notify_all();
          if (emitAcceptedReport) pending.pushCompileReport(cand->revision, guard->makeCompileReportJson(cand->report));

          // Cancel superseded batch jobs and submit newly dirtied batch subgraphs
          // only after the plan has committed (SC8).
          for (const auto& oldJobId : jobsToCancel) {
            (void)guard->host.cancelBatchJob(oldJobId);
          }
          for (auto& [regionId, regionGraphJson] : dirtyRegions) {
            guard->submitBatchRegion(regionId, std::move(regionGraphJson));
          }
          } while (false);
          // AC3_3/SC4_3: active candidate has either committed or failed;
          // dispatch the next queued update (if any) outside stateMutex.
          guard->finishCompileAndDispatchNext();
        }
      }
      pending.flush();
    });
    return true;
  }

  void submitBatchRegion(const std::string& regionId, std::string regionGraphJson) {
    if (token->closed.load(std::memory_order_acquire)) return;
    std::string jobId;
    auto batchCancelled = std::make_shared<std::atomic<bool>>(false);
    {
      std::lock_guard lock(stateMutex);
      jobId = sessionId + ":batch:" + std::to_string(nextBatchJobSeq++);
      inFlightBatchJobByRegion[regionId] = jobId;
      allActiveBatchJobs.insert(jobId);
      batchJobCancelled[jobId] = batchCancelled;
    }
    batchRunsStarted.fetch_add(1, std::memory_order_relaxed);
    batchRunsInFlight.fetch_add(1, std::memory_order_relaxed);

    auto tok = token;
    auto jobForSw = jobId;
    SlotWriteHandler swHandler = [tok, jobForSw = std::move(jobForSw), batchCancelled](
                                     js::Engine& activeEngine, const std::string& slotId, const std::string& kind,
                                     const Json& value, bool isStreamChunk, bool eos) {
      PendingMessages pending;
      {
        auto guard = tok->tryAcquire(tok);
        if (!guard) return;
        pending.dispatcher = guard->dispatcher;
        guard->handleSlotWriteOnWorker(activeEngine, jobForSw, batchCancelled, slotId, kind, value, isStreamChunk, eos,
                                       pending);
      }
      pending.flush();
    };

    auto regionCopy = regionId;
    auto jobCopy = jobId;
    GraphRunner::MessageHandler msgHandler = [tok = std::move(tok), regionId = std::move(regionCopy),
                                              jobId = std::move(jobCopy), batchCancelled = std::move(batchCancelled)](
                                                 const std::string& msgStr, bool last) {
      PendingMessages pending;
      {
        auto guard = tok->tryAcquire(tok);
        if (!guard) return;
        pending.dispatcher = guard->dispatcher;
        Json msg = Json::parse(msgStr, nullptr, false);
        if (msg.is_object()) {
          const std::string type = msg.value("type", std::string());
          if (type == "node_update" && msg.value("status", std::string()) == "error") {
            pending.push(guard->makeNodeErrorJson(msg.value("node_id", std::string("$batch")),
                                                  msg.value("error", std::string("Batch node failed"))));
          } else if (type == "job_update") {
            const std::string status = msg.value("status", std::string());
            if (status == "failed") {
              pending.push(guard->makeNodeErrorJson("$batch:" + regionId,
                                                    msg.value("error", std::string("Batch region failed"))));
            }
          }
        }
        if (last) {
          const std::string status = msg.is_object() ? msg.value("status", std::string()) : std::string();
          if (status == "completed") guard->batchRunsCompleted.fetch_add(1, std::memory_order_relaxed);
          else if (status == "failed") guard->batchRunsFailed.fetch_add(1, std::memory_order_relaxed);
          else batchCancelled->store(true, std::memory_order_release);
          const auto prev = guard->batchRunsInFlight.fetch_sub(1, std::memory_order_relaxed);
          if (prev == 0) guard->batchRunsInFlight.store(0, std::memory_order_relaxed);
          {
            std::lock_guard lock(guard->stateMutex);
            guard->allActiveBatchJobs.erase(jobId);
            guard->batchJobCancelled.erase(jobId);
            auto it = guard->inFlightBatchJobByRegion.find(regionId);
            if (it != guard->inFlightBatchJobByRegion.end() && it->second == jobId) {
              guard->inFlightBatchJobByRegion.erase(it);
            }
          }
          // AC2_1/SC2_3: enqueue producer stream ring cleanup onto the prepare
          // queue strictly BEHIND all already-queued chunk/EOS tasks for this job.
          if (guard->audioSession) {
            auto cleanupTok = tok;
            std::string suffix = "\n" + jobId;
            guard->audioSession->postPrepareWork(
                [cleanupTok = std::move(cleanupTok), suffix = std::move(suffix)]() {
                  auto g = cleanupTok->tryAcquire(cleanupTok);
                  if (!g) return;
                  std::lock_guard lock(g->stateMutex);
                  for (auto sIt = g->streamSlotByJob.begin(); sIt != g->streamSlotByJob.end();) {
                    if (sIt->first.size() >= suffix.size() &&
                        sIt->first.compare(sIt->first.size() - suffix.size(), suffix.size(), suffix) == 0) {
                      sIt = g->streamSlotByJob.erase(sIt);
                    } else {
                      ++sIt;
                    }
                  }
                });
          }
          guard->stateCv.notify_all();
        }
      }
      pending.flush();
    };

    host.submitBatchJob(std::move(jobId), workflowId, std::move(regionGraphJson), std::move(swHandler),
                        std::move(msgHandler));
  }

  // Section 7 clean teardown order (A1/S1, AC5/SC4, SC1, RT-F50):
  // 1. Close SessionToken admission (no new worker/batch/prepare/render callbacks enter).
  // 2. Mark and cancel all in-flight batch runs on GraphRunner.
  // 3. Stop audio device & join audio render thread.
  // 4. Stop & join render thread / HostTarget poller (detaching BatchGate & closing gate).
  // 5. Drain all already-admitted SessionToken callbacks before destroying subsystems.
  // 6. Stop & join prepare thread (reclaims audio & render plans/state), destroy render
  //    session, emit terminal job_update, close dispatcher, and unregister from GraphRunner.
  void shutdown() {
    // Step 1: Prevent new callbacks from entering Impl.
    token->beginClose();

    // Step 2: Mark & cancel all in-flight batch jobs on GraphRunner and drop pending compiles.
    std::vector<std::string> jobsToCancel;
    {
      std::lock_guard lock(stateMutex);
      compileInFlight = false;
      pendingCompiles.clear();
      for (auto& [_, flag] : batchJobCancelled) {
        if (flag) flag->store(true, std::memory_order_release);
      }
      batchJobCancelled.clear();
      streamSlotByJob.clear();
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

    // Step 4: Detach BatchGate (RenderLoop or HostTarget) and stop queued gate work.
    // SC2_4: for HostTarget, close + discardQueued on hostSubmitGate first, while
    // keeping `hostPollThread` running through token->drain() and audioSession.reset()
    // so already-submitted GPU uploads receive their work-done callbacks immediately.
    stopRenderLoop();
    {
      std::shared_ptr<nt::realtime::SubmitGate> oldHostGate;
      {
        std::lock_guard lock(renderLoopMutex);
        oldHostGate = std::move(hostSubmitGate);
      }
      if (oldHostGate) {
        oldHostGate->close();
        (void)oldHostGate->discardQueued();
      }
    }

    // Step 5 (A1/S1): Drain all already-admitted worker/prepare/render callbacks
    // before tearing down audioSession/liveRender or emitting terminal job_update.
    token->drain();

    // Step 6: Stop and join prepare thread; onPrepareShutdown reclaims liveRender
    // before audioSession reclaims its plans & ControlStateStore.
    audioSession.reset();

    // Step 6b (SC2_4): Now that no GPU uploads or prepare tasks remain, join the
    // HostTarget completion poller thread cleanly before destroying liveRender.
    if (hostPollThread.joinable()) {
      hostPollThread.request_stop();
      hostPollThread.join();
    }

    // Step 7: Destroy render session & sequence terminal job_update through the
    // dedicated MessageDispatcher, joining it so ZERO callbacks fire after return (AC2_2/SC2_2).
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    liveRenderPtr.store(nullptr, std::memory_order_release);
    liveRenderStorage.reset();
#endif
    const Json terminalMsg{
        {"type", "job_update"},
        {"status", "completed"},
        {"job_id", sessionId},
        {"workflow_id", workflowId},
    };
    dispatcher->closeAndDrain(terminalMsg.dump(-1, ' ', false, Json::error_handler_t::replace), &host);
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
  std::string toDispatch;
  bool dispatchNow = false;
  {
    std::lock_guard lock(m_impl->stateMutex);
    rev = m_impl->nextRevision++;
    if (!m_impl->compileInFlight) {
      m_impl->compileInFlight = true;
      toDispatch = std::move(graphJson);
      dispatchNow = true;
    } else {
      m_impl->pendingCompiles.push_back({rev, std::move(graphJson)});
    }
  }
  if (dispatchNow) {
    m_impl->scheduleCompileOnWorker(rev, std::move(toDispatch));
  }
}

void LiveSession::setParam(std::string nodeId, std::string field, std::string valueJson) {
  if (!m_impl || m_impl->token->closed.load(std::memory_order_acquire)) return;
  std::vector<double> lanes;
  if (!parseParamValueJson(valueJson, lanes)) return;
  const std::string key = makeParamKey(nodeId, field);
  bool wroteParam = false;
  {
    // SC12: hold stateMutex across sequence update AND ParamTable SeqLock write
    // so concurrent prepare-thread replays cannot reorder or clobber a newer write.
    std::lock_guard lock(m_impl->stateMutex);
    const uint64_t seq = m_impl->nextParamWriteSeq++;
    m_impl->pendingHostParams[key] = {seq, lanes};
    auto it = m_impl->paramSlotMap.find(key);
    if (it != m_impl->paramSlotMap.end()) {
      const uint32_t slot = it->second;
      m_impl->lastAppliedSlotSeq[slot] = seq;
      if (m_impl->audioSession) {
        (void)m_impl->audioSession->setParam(slot, lanes);
        wroteParam = true;
      }
    }
  }
  if (wroteParam) {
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
          if (auto guard = tok->tryAcquire(tok)) {
            if (auto* lr = guard->liveRender()) return lr->renderFrame(dev, queue, view, fmt, ctx);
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
  if (!m_impl) return;
  std::shared_ptr<nt::realtime::SubmitGate> gate;
  {
    std::lock_guard lock(m_impl->renderLoopMutex);
    gate = m_impl->hostSubmitGate;
  }
  auto* lr = m_impl->liveRender();
  if (!lr || !m_impl->gpuDevice || !frame.textureView) {
    // AC5/SC4: service HostTarget's SubmitGate even before a render plan or
    // LiveRenderSession is active so queued GPU init/batch units never stall.
    if (gate) (void)gate->afterFrame();
    return;
  }
  const auto nativeCtx = m_impl->gpuDevice->nativeContext();
  if (!nativeCtx.valid()) {
    if (gate) (void)gate->afterFrame();
    return;
  }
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
  // A18/S14: pass surfaceFormat verbatim (0 resolves inside LiveRenderSession
  // to the named WGPUTextureFormat_RGBA8Unorm constant).
  const uint32_t fmt = frame.surfaceFormat;
  // A5 & AC5/SC4: serialize HostTarget frames and batch/media uploads through SubmitGate.
  if (gate) {
    gate->submitFrame([&]() { (void)lr->renderFrame(nativeCtx.device, nativeCtx.queue, frame.textureView, fmt, ctx); });
    (void)gate->afterFrame();
  } else {
    (void)lr->renderFrame(nativeCtx.device, nativeCtx.queue, frame.textureView, fmt, ctx);
  }
#else
  (void)frame;
#endif
}

LiveStats LiveSession::stats() const { return m_impl ? m_impl->collectStats() : LiveStats{}; }

std::vector<LiveWireValue> LiveSession::wireValues() const {
  if (!m_impl || m_impl->token->closed.load(std::memory_order_acquire) || !m_impl->audioSession) {
    return {};
  }
  std::unordered_map<std::string, std::vector<std::string>> outputHandles;
  {
    std::lock_guard lock(m_impl->stateMutex);
    outputHandles = m_impl->committedOutputHandles;
  }

  std::vector<LiveWireValue> out;
  std::unordered_set<std::string> seen;

  auto emitResolved = [&](const std::vector<nt::realtime::WireTelemetrySample>& samples) {
    for (const auto& s : samples) {
      if (s.sourceNodeId.empty()) continue;
      const LiveWireKind kind =
          s.kind == nt::realtime::WireValueKind::Audio ? LiveWireKind::Audio : LiveWireKind::Control;
      auto pushOne = [&](const std::string& handle) {
        std::string key;
        key.reserve(s.sourceNodeId.size() + 2 + handle.size());
        key.append(s.sourceNodeId);
        key.push_back('\0');
        key.append(handle);
        key.push_back(kind == LiveWireKind::Audio ? 'A' : 'C');
        if (!seen.insert(key).second) return;
        LiveWireValue v;
        v.sourceNodeId = s.sourceNodeId;
        v.sourceHandle = handle;
        v.kind = kind;
        v.value = s.value;
        v.peak = s.peak;
        v.rms = s.rms;
        out.push_back(std::move(v));
      };
      if (!s.sourceHandle.empty()) {
        pushOne(s.sourceHandle);
      } else {
        const auto it = outputHandles.find(s.sourceNodeId);
        if (it != outputHandles.end() && !it->second.empty()) {
          for (const auto& h : it->second) {
            pushOne(h);
          }
        } else {
          pushOne(kind == LiveWireKind::Audio ? std::string("chunk") : std::string("output"));
        }
      }
    }
  };

  emitResolved(m_impl->audioSession->wireValues());
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  if (const auto* lr = m_impl->liveRender()) {
    emitResolved(lr->wireValues());
  }
#endif
  return out;
}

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

bool LiveSession::readLastFrameRgba(std::vector<uint8_t>& outRgba,
                                    uint32_t& outWidth,
                                    uint32_t& outHeight,
                                    int timeoutMs) const {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  const auto* lr = m_impl ? m_impl->liveRender() : nullptr;
  if (!m_impl || !lr) return false;
  const int clampedMs = std::max(1, timeoutMs);
  return lr->readLastFrameRgba(
      outRgba, outWidth, outHeight, std::chrono::milliseconds(clampedMs), [impl = m_impl]() { impl->markRenderDirty(); });
#else
  (void)outRgba; (void)outWidth; (void)outHeight; (void)timeoutMs;
  return false;
#endif
}

namespace detail {

std::optional<uint32_t> LiveSessionTestAccess::paramSlot(const LiveSession& session,
                                                         const std::string& nodeId,
                                                         const std::string& field) {
  if (!session.m_impl) return std::nullopt;
  std::lock_guard lock(session.m_impl->stateMutex);
  const auto it = session.m_impl->paramSlotMap.find(makeParamKey(nodeId, field));
  if (it == session.m_impl->paramSlotMap.end()) return std::nullopt;
  return it->second;
}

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
      impl->configuredCatalogJson = src;
    } else {
      std::ifstream in(src, std::ios::binary);
      if (!in) return fail("Cannot read shader catalog file: " + src);
      impl->configuredCatalogJson.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    }
    std::string catErr;
    if (!nt::realtime::populateRegistryFromShaderCatalog(impl->configuredCatalogJson, impl->registry, &catErr)) {
      return fail("Invalid shader catalog: " + catErr);
    }
    nt::realtime::registerFeedbackModules(impl->registry);
#ifdef NODETOOL_GRAPH_RUNNER_GPU
    impl->resolvedCatalogJson = impl->configuredCatalogJson;
#endif
  }

  // Acquire the shared process-wide WebGPU device if GPU is enabled or a surface is requested.
  const bool wantGpu =
      host.hostOptions().gpu.enabled || impl->options.target.kind == PresentTargetKind::Surface ||
      !impl->configuredCatalogJson.empty();
  if (wantGpu) {
    GpuOptions gpuOpts = host.hostOptions().gpu;
    gpuOpts.enabled = true;
    std::string gpuErr;
    impl->gpuDevice = host::gpu::Device::acquire(gpuOpts, gpuErr);
    if (!impl->gpuDevice && impl->options.target.kind == PresentTargetKind::Surface) {
      return fail("Cannot acquire shared GPU device for surface: " + gpuErr);
    }
    if (impl->gpuDevice) {
      // AC1/SC6: allocate a Device-scoped monotonic BatchGate owner ID so
      // concurrent runners sharing this process-wide Device never collide.
      impl->gpuGateOwnerId = impl->gpuDevice->allocateBatchGateOwnerId();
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

  // Register prepare-thread cycle hook (retire queue drain + <= 4 Hz stats emission
  // via serialized MessageDispatcher, AC2_2/SC2_2) and shutdown hook.
  std::weak_ptr<LiveSession::Impl> weakImpl = impl;
  impl->audioSession->setPrepareHooks(
      [weakToken]() {
        PendingMessages pending;
        {
          if (auto tok = weakToken.lock()) {
            if (auto guard = tok->tryAcquire(tok)) {
              pending.dispatcher = guard->dispatcher;
#ifdef NODETOOL_GRAPH_RUNNER_GPU
              if (auto* lr = guard->liveRender()) (void)lr->drainRetired();
#endif
              guard->queueStatsIfDue(pending);
            }
          }
        }
        pending.flush();
      },
      [weakImpl]() {
        if (auto self = weakImpl.lock()) {
#ifdef NODETOOL_GRAPH_RUNNER_GPU
          if (auto* lr = self->liveRender()) lr->reclaimAll();
#endif
        }
      });

#ifdef NODETOOL_GRAPH_RUNNER_GPU
  auto cleanupFailedOpen = [&]() {
    impl->stopRenderLoop();
    {
      std::shared_ptr<nt::realtime::SubmitGate> oldGate;
      {
        std::lock_guard lock(impl->renderLoopMutex);
        oldGate = std::move(impl->hostSubmitGate);
      }
      if (oldGate) {
        oldGate->close();
        (void)oldGate->discardQueued();
      }
    }
    impl->audioSession.reset();
    if (impl->hostPollThread.joinable()) {
      impl->hostPollThread.request_stop();
      impl->hostPollThread.join();
    }
    impl->liveRenderPtr.store(nullptr, std::memory_order_release);
    impl->liveRenderStorage.reset();
    impl->dispatcher->closeAndDrain(std::nullopt);
  };

  // SC2_4: attach BatchGate (RenderLoop or HostTarget SubmitGate + managed poller)
  // BEFORE creating LiveRenderSession so duplicate sessions are rejected before
  // touching WebGPU queues and sharedWhite upload is serialized on the gate.
  if (impl->gpuDevice && impl->options.target.kind == PresentTargetKind::HostTarget) {
    auto gate = std::make_shared<nt::realtime::SubmitGate>(64u);
    auto adapter = std::make_shared<BatchGateAdapter>(gate);
    if (!impl->gpuDevice->tryAttachBatchGate(impl->gpuGateOwnerId, adapter)) {
      gate->close();
      (void)gate->discardQueued();
      cleanupFailedOpen();
      return fail("Another live GPU session is already active on this WebGPU device");
    }
    {
      std::lock_guard lock(impl->renderLoopMutex);
      impl->hostSubmitGate = std::move(gate);
      impl->batchGateAdapter = std::move(adapter);
    }
    std::weak_ptr<host::gpu::Device> weakDev = impl->gpuDevice;
    impl->hostPollThread = std::jthread([weakDev](const std::stop_token& stop) {
      while (!stop.stop_requested()) {
        if (auto dev = weakDev.lock()) {
          dev->pollEvents();
        } else {
          break;
        }
        std::this_thread::sleep_for(2ms);
      }
    });
  } else if (impl->gpuDevice && impl->options.target.kind != PresentTargetKind::HostTarget) {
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
              if (auto guard = tok->tryAcquire(tok)) {
                if (auto* lr = guard->liveRender()) return lr->renderFrame(dev, queue, view, fmt, ctx);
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
          cleanupFailedOpen();
          return fail("Failed to open WgpuSurfacePresenter: " + backendErr);
        }
        if (!impl->startRenderLoop(std::move(backend), impl->options.target.surface.width,
                                   impl->options.target.surface.height, true, &backendErr)) {
          cleanupFailedOpen();
          return fail("Failed to open RenderLoop: " + backendErr);
        }
      } else {
        const double period = (!impl->options.frameRate.display && impl->options.frameRate.fps > 0.0)
                                  ? (1.0 / impl->options.frameRate.fps)
                                  : (1.0 / 60.0);
        backend = nt::realtime::WgpuHeadlessBackend::open(
            sharedCtx, static_cast<uint32_t>(impl->options.width), static_cast<uint32_t>(impl->options.height), period,
            std::move(drawCb), &backendErr);
        if (!backend) {
          cleanupFailedOpen();
          return fail("Failed to open WgpuHeadlessBackend: " + backendErr);
        }
        if (!impl->startRenderLoop(std::move(backend), static_cast<uint32_t>(impl->options.width),
                                   static_cast<uint32_t>(impl->options.height), false, &backendErr)) {
          cleanupFailedOpen();
          return fail("Failed to open RenderLoop: " + backendErr);
        }
      }
    }
  }

  // Create LiveRenderSession if a shader catalog was provided up front,
  // serializing sharedWhite initialization through the already-attached gate.
  if (impl->gpuDevice && !impl->configuredCatalogJson.empty()) {
    const auto nativeCtx = impl->gpuDevice->nativeContext();
    if (nativeCtx.valid()) {
      nt::realtime::LiveRenderConfig rcfg;
      rcfg.sharedDevice.instance = nativeCtx.instance;
      rcfg.sharedDevice.adapter = nativeCtx.adapter;
      rcfg.sharedDevice.device = nativeCtx.device;
      rcfg.sharedDevice.queue = nativeCtx.queue;
      rcfg.catalogJson = impl->configuredCatalogJson;
      rcfg.maxSlots = 32;
      rcfg.textureBudgetBytes = impl->options.textureBudgetBytes;

      std::shared_ptr<nt::realtime::RenderLoop> loopRef;
      std::shared_ptr<nt::realtime::SubmitGate> hostGateRef;
      {
        std::lock_guard lock(impl->renderLoopMutex);
        loopRef = impl->renderLoop;
        hostGateRef = impl->hostSubmitGate;
      }
      std::shared_ptr<nt::realtime::SubmitGate> initGateKeepAlive;
      if (loopRef) {
        initGateKeepAlive = std::shared_ptr<nt::realtime::SubmitGate>(loopRef, &loopRef->submitGate());
        rcfg.initGate = initGateKeepAlive;
        rcfg.externalPollerActive = true;
      } else if (hostGateRef) {
        rcfg.externalPollerActive = true;
      }

      std::string rerr;
      std::unique_ptr<nt::realtime::LiveRenderSession> created;
      auto doCreate = [&]() {
        created = nt::realtime::LiveRenderSession::create(
            rcfg, impl->audioSession->params(), impl->audioSession->audioApplied(),
            [weakToken](double presentationSeconds) -> nt::realtime::RenderClockView {
              if (auto tok = weakToken.lock()) {
                if (auto guard = tok->tryAcquire(tok)) {
                  if (guard->audioSession) return guard->audioSession->renderClockView(presentationSeconds);
                }
              }
              return {};
            },
            &rerr);
      };
      if (hostGateRef) {
        hostGateRef->submitFrame(doCreate);
      } else {
        doCreate();
      }
      if (!created && impl->options.target.kind == PresentTargetKind::Surface) {
        cleanupFailedOpen();
        return fail("Failed to initialize live render session: " + rerr);
      }
      if (created) {
        impl->liveRenderStorage = std::move(created);
        impl->liveRenderPtr.store(impl->liveRenderStorage.get(), std::memory_order_release);
      }
    }
  }
#endif

  host.registerLiveSession();
  impl->registered = true;

  // AC3_2/SC3_2: start MessageDispatcher ONLY after all fallible initialization
  // succeeds so failed openLive() never leaks a waiting thread or user captures.
  if (impl->options.onMessage) {
    impl->dispatcher->start(impl->options.onMessage);
  }

  // Section 14.1: emit initial job_update running message before live_stats can fire.
  const Json runningMsg{
      {"type", "job_update"},
      {"status", "running"},
      {"job_id", impl->sessionId},
      {"workflow_id", impl->workflowId},
  };
  impl->dispatcher->emit(runningMsg.dump(-1, ' ', false, Json::error_handler_t::replace));
  impl->runningEmitted.store(true, std::memory_order_release);

  return std::make_unique<LiveSession>(std::move(impl));
}

}  // namespace detail

std::vector<LiveAudioDeviceInfo> listLiveAudioOutputDevices(std::string* error) {
  const auto devices = nt::audio::listPlaybackDevices(error);
  std::vector<LiveAudioDeviceInfo> result;
  result.reserve(devices.size());
  for (const auto& device : devices) {
    LiveAudioDeviceInfo info;
    info.name = device.name;
    info.isDefault = device.isDefault;
    info.defaultSampleRate = device.defaultSampleRate;
    info.channels = device.channels;
    result.push_back(std::move(info));
  }
  return result;
}

}  // namespace gr
