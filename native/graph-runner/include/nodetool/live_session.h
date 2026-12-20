// Public realtime LiveSession API of GraphRunner (design sections 5.5, 7,
// 9.5, 10.4, 11.1, 14.1, RT-F45, RT-F50).
//
// Exposes only standard C++ types (no Qt, QuickJS, nlohmann::json, or webgpu.h).
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace gr {

namespace detail {
struct LiveSessionTestAccess;
}  // namespace detail

// Native window surface kinds matching webgpu.h / nt::realtime::SurfaceKind.
// Non-owning handles: the host owns the window and MUST call detachSurface()
// before destroying the window (design section 7).
enum class LiveSurfaceKind {
  None,
  MetalLayer,
  WindowsHwnd,
  XlibWindow,
  XcbWindow,
  WaylandSurface,
};

struct LiveSurfaceDescriptor {
  LiveSurfaceKind kind = LiveSurfaceKind::None;
  void* handleA = nullptr;    // CAMetalLayer*, HINSTANCE, X11 Display*, xcb_connection_t*, wl_display*
  void* handleB = nullptr;    // HWND, wl_surface* (unused for Metal/X11/XCB)
  uint64_t windowId = 0;      // Xlib Window or xcb_window_t
  uint32_t width = 1920;
  uint32_t height = 1080;
  bool isFirstSurface = true;
  uint32_t desiredMaxFrameLatency = 1;
  int acquireTimeoutMs = 100;

  static LiveSurfaceDescriptor metal(void* metalLayer, uint32_t w, uint32_t h, bool first = true) noexcept {
    LiveSurfaceDescriptor d;
    d.kind = LiveSurfaceKind::MetalLayer;
    d.handleA = metalLayer;
    d.width = w;
    d.height = h;
    d.isFirstSurface = first;
    return d;
  }
  static LiveSurfaceDescriptor win32(void* hinstance, void* hwnd, uint32_t w, uint32_t h, bool first = true) noexcept {
    LiveSurfaceDescriptor d;
    d.kind = LiveSurfaceKind::WindowsHwnd;
    d.handleA = hinstance;
    d.handleB = hwnd;
    d.width = w;
    d.height = h;
    d.isFirstSurface = first;
    return d;
  }
  static LiveSurfaceDescriptor xlib(void* display, uint64_t window, uint32_t w, uint32_t h, bool first = true) noexcept {
    LiveSurfaceDescriptor d;
    d.kind = LiveSurfaceKind::XlibWindow;
    d.handleA = display;
    d.windowId = window;
    d.width = w;
    d.height = h;
    d.isFirstSurface = first;
    return d;
  }
  static LiveSurfaceDescriptor xcb(void* connection, uint32_t window, uint32_t w, uint32_t h, bool first = true) noexcept {
    LiveSurfaceDescriptor d;
    d.kind = LiveSurfaceKind::XcbWindow;
    d.handleA = connection;
    d.windowId = window;
    d.width = w;
    d.height = h;
    d.isFirstSurface = first;
    return d;
  }
  static LiveSurfaceDescriptor wayland(void* display, void* surface, uint32_t w, uint32_t h, bool first = true) noexcept {
    LiveSurfaceDescriptor d;
    d.kind = LiveSurfaceKind::WaylandSurface;
    d.handleA = display;
    d.handleB = surface;
    d.width = w;
    d.height = h;
    d.isFirstSurface = first;
    return d;
  }
};

enum class PresentTargetKind {
  Texture,     // Headless / offscreen texture (no native window surface)
  Surface,     // Native window surface (Metal, Win32, Xlib, XCB, Wayland)
  HostTarget,  // Host-owned render thread drives renderFrame(HostFrame)
};

struct PresentTarget {
  PresentTargetKind kind = PresentTargetKind::Texture;
  LiveSurfaceDescriptor surface;

  static PresentTarget texture() noexcept { return {}; }
  static PresentTarget fromSurface(LiveSurfaceDescriptor desc) noexcept {
    PresentTarget t;
    t.kind = PresentTargetKind::Surface;
    t.surface = desc;
    return t;
  }
  static PresentTarget hostTarget() noexcept {
    PresentTarget t;
    t.kind = PresentTargetKind::HostTarget;
    return t;
  }
};

enum class AudioBackend {
  Null,
  System,
};

struct LiveAudioDeviceInfo {
  std::string name;
  bool isDefault = false;
  unsigned defaultSampleRate = 0;
  unsigned channels = 0;
};

// Enumerates available OS audio output devices for AudioBackend::System.
// Safe to call from any non-realtime thread.
std::vector<LiveAudioDeviceInfo> listLiveAudioOutputDevices(std::string* error = nullptr);

struct FrameRate {
  bool display = true;  // true: pace from display refresh; false: fixed fps
  double fps = 60.0;

  static FrameRate fromDisplay() noexcept { return {true, 60.0}; }
  static FrameRate fixed(double rate) noexcept { return {false, rate}; }
};

// Borrowed target texture view for one host-driven frame (PresentTargetKind::HostTarget, D14).
struct HostFrame {
  void* textureView = nullptr;       // WGPUTextureView borrowed for the duration of renderFrame()
  uint32_t surfaceFormat = 0;        // WGPUTextureFormat (0 = default RGBA8Unorm)
  uint32_t width = 0;
  uint32_t height = 0;
  double presentationSeconds = 0.0;  // steady_clock monotonic presentation time
};

struct LiveOptions {
  std::string sessionId;             // Optional job_id used in ProcessingMessage (auto-generated if empty)
  std::string workflowId;            // workflow_id used in ProcessingMessage
  PresentTarget target;              // surface, host target, or empty: offscreen texture
  int sampleRate = 44100;            // 44100 or 48000
  AudioBackend audio = AudioBackend::Null;
  std::string audioDeviceName;       // Optional substring match when audio == AudioBackend::System
  FrameRate frameRate;               // display or fixed rate
  int width = 1920;
  int height = 1080;
  uint32_t seed = 1;
  size_t textureBudgetBytes = size_t{512} * 1024 * 1024;
  bool startPlaying = true;
  bool adaptiveQuality = true;
  // Optional path or raw JSON of the format-1 GPU shader catalog. When empty,
  // the session loads the guest bundle's catalog or defaults to audio-only if
  // GPU is unavailable.
  std::string shaderCatalogJson;
  // Optional JSON object mapping node types to extra/override LiveDescriptors
  // (merged with descriptors discovered from registered guest node classes).
  std::string extraDescriptorsJson;
  // Optional ProcessingMessage handler (same JSON wire format as GraphRunner::submit):
  // receives job_update (status: "running", terminal "completed"), node_update
  // (per-node errors), live_compile_report, and live_stats at <= 4 Hz.
  // Threading and lifetime contract:
  // - Invoked serially on a dedicated delivery thread.
  // - On normal external teardown (~LiveSession() called off the delivery thread),
  //   ~LiveSession() drains queued messages including terminal "completed" and
  //   joins the delivery thread before returning (zero callbacks fire afterwards).
  // - On reentrant teardown (~LiveSession() called from inside onMessage), pending
  //   non-terminal messages are dropped and terminal "completed" is delivered
  //   immediately after the current callback returns; captures held by onMessage
  //   must remain valid through that terminal "completed" callback.
  // - Hosts MUST NOT block synchronously inside onMessage waiting on the thread
  //   that destroys LiveSession (e.g., Qt hosts marshal via Qt::QueuedConnection),
  //   and MUST NEVER destroy GraphRunner from inside onMessage (consistent with
  //   GraphRunner::worker_).
  std::function<void(const std::string& message)> onMessage;
};

struct LiveStoppedNode {
  std::string nodeId;
  std::string reason;
  std::string detail;
};

struct LiveParamBinding {
  std::string nodeId;
  std::string field;
};

enum class LiveWireKind {
  Control,
  Audio,
};

struct LiveWireValue {
  std::string sourceNodeId;
  std::string sourceHandle;
  LiveWireKind kind = LiveWireKind::Control;
  float value = 0.0f;
  float peak = 0.0f;
  float rms = 0.0f;
};

struct LiveCompileReport {
  uint64_t revision = 0;
  bool ok = false;
  std::vector<std::string> liveNodeIds;
  std::vector<LiveStoppedNode> stoppedNodes;
  std::vector<LiveStoppedNode> diagnostics;
  std::vector<std::string> batchRegionIds;
  // Confirmed host-writable (nodeId, field) parameter bindings from the
  // compiled plan's `params` table. Only listed pairs accept live setParam().
  std::vector<LiveParamBinding> writableParams;
};

// Thread-safe snapshot of session counters (audio, render, batch, slots).
struct LiveStats {
  // Session / transport
  uint64_t planRevision = 0;
  uint64_t planSwaps = 0;
  uint64_t publishedPlans = 0;
  uint64_t rejectedPlans = 0;
  bool playing = false;
  bool audioDeviceRunning = false;
  bool gpuDeviceLost = false;
  bool surfaceAttached = false;
  // Audio domain
  uint64_t quanta = 0;
  uint64_t streamFrame = 0;
  uint64_t underruns = 0;
  uint64_t syncedParamsApplied = 0;
  uint64_t sinkRamps = 0;
  uint64_t stateBlocks = 0;
  uint64_t linkedStates = 0;
  uint64_t controlStateBlocks = 0;
  uint64_t linkedControlStates = 0;
  uint64_t renderMeanNs = 0;
  uint64_t renderMaxNs = 0;
  uint64_t renderP999Ns = 0;
  float lastAudioPeak = 0.0f;
  float lastAudioRms = 0.0f;
  // Render domain
  uint64_t framesRendered = 0;
  uint64_t idleSkips = 0;
  uint64_t missedRefreshes = 0;
  uint64_t frameIntervalMeanNs = 0;
  uint64_t frameIntervalMaxNs = 0;
  double renderScale = 1.0;
  uint64_t linkedRetainedOutputs = 0;
  // Batch / slots
  uint64_t batchRunsStarted = 0;
  uint64_t batchRunsCompleted = 0;
  uint64_t batchRunsFailed = 0;
  uint64_t batchRunsInFlight = 0;
  uint64_t slotUpdatesPublished = 0;
  uint64_t sessionTextureBytes = 0;
  uint64_t streamSlotUnderruns = 0;
};

// Owned by the host via std::unique_ptr<LiveSession>.
// GraphRunner MUST outlive every LiveSession it opens and must be destroyed on
// its owner thread, never from inside LiveOptions::onMessage (design section 7,
// RT-F50).
//
// Thread affinity:
// - Host GUI thread: update(), setParam(), play(), pause(), reset(),
//   attachSurface(), resizeSurface(), detachSurface(), and ~LiveSession().
// - Host render thread: renderFrame() (HostTarget only).
// - Any thread: stats(), wireValues(), lastCompileReport(), waitForRevision(),
//   waitForSlotVersion(), readLastFrameRgba().
class LiveSession {
public:
  struct Impl;

  explicit LiveSession(std::shared_ptr<Impl> impl);
  ~LiveSession();
  LiveSession(const LiveSession&) = delete;
  LiveSession& operator=(const LiveSession&) = delete;

  // Host GUI thread:
  // Schedules compilation of `graphJson` on the runner worker Loop between
  // actor steps (RT-F45), swaps the compiled live plan, and triggers batch
  // region runs for any dirty batch subgraphs.
  void update(std::string graphJson);
  // Writes a live parameter value (JSON number, boolean, or 2..4 number array)
  // into the session's param table for `(nodeId, field)`.
  void setParam(std::string nodeId, std::string field, std::string valueJson);
  void play();
  void pause();
  void reset();
  bool attachSurface(LiveSurfaceDescriptor surface, std::string* error = nullptr);
  void resizeSurface(int width, int height);
  // Stops the render loop and unconfigures the swapchain before returning so
  // the host can safely destroy its native window (design section 7).
  void detachSurface();

  // Host render thread (PresentTargetKind::HostTarget only):
  void renderFrame(HostFrame frame);

  // Any thread:
  LiveStats stats() const;
  std::vector<LiveWireValue> wireValues() const;
  LiveCompileReport lastCompileReport() const;
  bool waitForRevision(uint64_t revision, int timeoutMs) const;
  bool waitForSlotVersion(const std::string& slotId, uint64_t minVersion, int timeoutMs) const;
  bool readLastFrameRgba(std::vector<uint8_t>& outRgba,
                         uint32_t& outWidth,
                         uint32_t& outHeight,
                         int timeoutMs = 3000) const;

private:
  friend struct detail::LiveSessionTestAccess;
  // Shared with SessionToken / worker / prepare callbacks via weak_ptr (native rule 12).
  // ~LiveSession() closes the token, cancels batch runs, stops audio, joins
  // audio, render and prepare threads in order before releasing m_impl.
  std::shared_ptr<Impl> m_impl;
};

}  // namespace gr
