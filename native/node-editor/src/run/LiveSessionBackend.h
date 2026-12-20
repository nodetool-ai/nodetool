#pragma once
// Thin host-side abstraction over gr::LiveSession (realtime design 14.1, 14.2,
// RT-D4, RT-F50). Keeps LiveSessionController and editor UI tests decoupled
// from platform GPU/audio hardware while binding 1:1 to gr::GraphRunner::openLive
// when WP19's <nodetool/live_session.h> is present.
//
// Thread affinity: LiveSessionHandle methods are called on the UI thread except:
// - `onMessage` may arrive on a worker thread.
// - `readLastFrameRgba()` may be called on LiveSessionController's single
//   background readback worker thread (never concurrently with itself or with
//   `~LiveSessionHandle()`, because LiveSessionController joins its readback
//   worker before destroying the handle).
// - `stats()`, `lastCompileReport()`, `waitForRevision()`, and
//   `waitForSlotVersion()` are safe to call from any thread while alive.
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace gr {
class GraphRunner;
}  // namespace gr

namespace nodetool::node_editor {

enum class LiveSurfaceKind {
    None,
    MetalLayer,
    WindowsHwnd,
    XlibWindow,
    XcbWindow,
    WaylandSurface,
};

struct LiveSurfaceTarget {
    LiveSurfaceKind kind = LiveSurfaceKind::None;
    void *handleA = nullptr;     // CAMetalLayer*, HINSTANCE, X11 Display*, xcb_connection_t*, wl_display*
    void *handleB = nullptr;     // HWND, wl_surface*
    std::uint64_t windowId = 0;  // Xlib Window or xcb_window_t
    std::uint32_t width = 0;
    std::uint32_t height = 0;
    double backingScale = 1.0;
    double maxRefreshHz = 60.0;
    bool isFirstSurface = true;

    bool valid() const noexcept {
        return kind != LiveSurfaceKind::None && width > 0 && height > 0 && handleA != nullptr;
    }
};

enum class LiveAudioMode {
    Null,
    System,
};

struct LiveAudioDeviceInfo {
    std::string name;
    bool isDefault = false;
    unsigned defaultSampleRate = 0;
    unsigned channels = 0;
    bool operator==(const LiveAudioDeviceInfo &) const = default;
};

using AudioDeviceEnumerator = std::function<std::vector<LiveAudioDeviceInfo>(std::string *error)>;

// Enumerates available OS playback devices via gr::listLiveAudioOutputDevices().
// Safe to call from any non-realtime thread.
std::vector<LiveAudioDeviceInfo> listGraphRunnerAudioOutputDevices(std::string *error = nullptr);

struct LiveSessionOpenOptions {
    std::string sessionId;
    std::string workflowId;
    LiveSurfaceTarget surface;
    int sampleRate = 44100;
    LiveAudioMode audio = LiveAudioMode::System;
    std::string audioDeviceName;
    int width = 1920;
    int height = 1080;
    std::uint32_t seed = 1;
    std::size_t textureBudgetBytes = 512ULL << 20U;
    bool startPlaying = true;
    bool adaptiveQuality = true;
    bool useDisplayFrameRate = true;
    double fixedFps = 60.0;
    std::function<void(const std::string &message)> onMessage;
};

struct LiveStoppedNodeInfo {
    std::string nodeId;
    std::string reason;
    std::string detail;
};

struct LiveParamBindingSnapshot {
    std::string nodeId;
    std::string field;
};

enum class LiveWireValueKind : std::uint8_t {
    Control = 0,
    Audio = 1,
};

struct LiveWireValueSnapshot {
    std::string sourceNodeId;
    std::string sourceHandle;
    LiveWireValueKind kind = LiveWireValueKind::Control;
    float value = 0.0f;
    float peak = 0.0f;
    float rms = 0.0f;
    bool operator==(const LiveWireValueSnapshot &) const = default;
};

struct LiveCompileReportSnapshot {
    std::uint64_t revision = 0;
    bool ok = false;
    std::vector<std::string> liveNodeIds;
    std::vector<LiveStoppedNodeInfo> stoppedNodes;
    std::vector<LiveStoppedNodeInfo> diagnostics;
    std::vector<std::string> batchRegionIds;
    std::vector<LiveParamBindingSnapshot> writableParams;
};

struct LiveSessionStatsSnapshot {
    std::uint64_t planRevision = 0;
    std::uint64_t planSwaps = 0;
    std::uint64_t publishedPlans = 0;
    std::uint64_t rejectedPlans = 0;
    bool playing = false;
    bool audioDeviceRunning = false;
    bool gpuDeviceLost = false;
    bool surfaceAttached = false;
    std::uint64_t quanta = 0;
    std::uint64_t streamFrame = 0;
    std::uint64_t underruns = 0;
    std::uint64_t syncedParamsApplied = 0;
    std::uint64_t sinkRamps = 0;
    std::uint64_t stateBlocks = 0;
    std::uint64_t linkedStates = 0;
    std::uint64_t controlStateBlocks = 0;
    std::uint64_t linkedControlStates = 0;
    double lastAudioPeak = 0.0;
    double lastAudioRms = 0.0;
    std::uint64_t framesRendered = 0;
    std::uint64_t idleSkips = 0;
    std::uint64_t missedRefreshes = 0;
    double renderScale = 1.0;
    std::uint64_t linkedRetainedOutputs = 0;
    std::uint64_t batchRunsStarted = 0;
    std::uint64_t batchRunsCompleted = 0;
    std::uint64_t batchRunsFailed = 0;
    std::uint64_t batchRunsInFlight = 0;
    std::uint64_t slotUpdatesPublished = 0;
    std::uint64_t sessionTextureBytes = 0;
    std::uint64_t streamSlotUnderruns = 0;
};

// Abstract handle to one open live session.
// Owned by LiveSessionController (shared briefly with its single offscreen
// ReadbackWorker during an active readLastFrameRgba() call; the worker is
// joined in close() before releasing the handle so destruction always occurs on
// the UI thread and BEFORE GraphRunner, RT-F50).
class LiveSessionHandle {
public:
    virtual ~LiveSessionHandle() = default;
    virtual void update(std::string graphJson) = 0;
    virtual void setParam(std::string nodeId, std::string field, std::string valueJson) = 0;
    virtual void play() = 0;
    virtual void pause() = 0;
    virtual void reset() = 0;
    virtual bool attachSurface(const LiveSurfaceTarget &surface, std::string *error = nullptr) = 0;
    virtual void resizeSurface(int width, int height) = 0;
    virtual void detachSurface() = 0;
    virtual LiveSessionStatsSnapshot stats() const = 0;
    virtual std::vector<LiveWireValueSnapshot> wireValues() const { return {}; }
    virtual LiveCompileReportSnapshot lastCompileReport() const = 0;
    virtual bool waitForRevision(std::uint64_t revision, int timeoutMs) const = 0;
    virtual bool waitForSlotVersion(const std::string &slotId, std::uint64_t minVersion, int timeoutMs) const = 0;
    // Safe to call from LiveSessionController's single background readback thread.
    // `timeoutMs` bounds blocking wait so teardown does not stall the GUI thread.
    virtual bool readLastFrameRgba(std::vector<std::uint8_t> &outRgba, std::uint32_t &outWidth,
                                   std::uint32_t &outHeight, int timeoutMs = 200) const = 0;
};

using LiveSessionFactory = std::function<std::unique_ptr<LiveSessionHandle>(
    const std::shared_ptr<gr::GraphRunner> &runner,
    const LiveSessionOpenOptions &options,
    std::string *error)>;

// Opens a real gr::LiveSession through gr::GraphRunner::openLive when WP19 is
// compiled in, or returns nullptr with an explanatory error otherwise.
std::unique_ptr<LiveSessionHandle> openGraphRunnerLiveSession(
    const std::shared_ptr<gr::GraphRunner> &runner,
    const LiveSessionOpenOptions &options,
    std::string *error = nullptr);

}  // namespace nodetool::node_editor
