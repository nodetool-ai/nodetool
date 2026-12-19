#pragma once
// Live render loop, surface description, adaptive render scale, prepare-thread
// device polling, and device-lost isolation (realtime design 8 D7c-D7f, 9.2,
// 9.3, 9.4, 9.7, 17, RT-R1, RT-R2, RT-F44, RT-F51).
#include "control.h"
#include "live.h"
#include "params.h"
#include "signal_history.h"
#include "submit_gate.h"
#include "visual_clock.h"

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <span>
#include <string>

namespace nt::realtime {

// Native window surface descriptions matching webgpu.h (design 9.2, RT-R1).
// Non-owning handles: the host owns the window and must call detachSurface()
// before destroying it (design section 7).
enum class SurfaceKind {
    None,
    MetalLayer,
    WindowsHwnd,
    XlibWindow,
    XcbWindow,
    WaylandSurface,
};

struct SurfaceDescriptor {
    SurfaceKind kind = SurfaceKind::None;
    void* handleA = nullptr;     // CAMetalLayer*, HINSTANCE, X11 Display*, xcb_connection_t*, wl_display*
    void* handleB = nullptr;     // HWND, wl_surface* (unused for Metal/X11/XCB)
    std::uint64_t windowId = 0;  // Xlib Window or xcb_window_t
    std::uint32_t width = 1920;
    std::uint32_t height = 1080;
    // Design 9.2 / F23: first surface paces with Fifo; later surfaces use Mailbox.
    bool isFirstSurface = true;
    // wgpu-native WGPUSurfaceConfigurationExtras::desiredMaximumFrameLatency (1..3).
    std::uint32_t desiredMaxFrameLatency = 1;
    // RT-R1: bounded acquire timeout on Wayland so an occluded Fifo surface cannot hang.
    std::chrono::milliseconds acquireTimeout{100};

    static SurfaceDescriptor metal(void* metalLayer, std::uint32_t w, std::uint32_t h, bool first = true) noexcept {
        SurfaceDescriptor d;
        d.kind = SurfaceKind::MetalLayer;
        d.handleA = metalLayer;
        d.width = w;
        d.height = h;
        d.isFirstSurface = first;
        return d;
    }
    static SurfaceDescriptor win32(void* hinstance, void* hwnd, std::uint32_t w, std::uint32_t h, bool first = true) noexcept {
        SurfaceDescriptor d;
        d.kind = SurfaceKind::WindowsHwnd;
        d.handleA = hinstance;
        d.handleB = hwnd;
        d.width = w;
        d.height = h;
        d.isFirstSurface = first;
        return d;
    }
    static SurfaceDescriptor xlib(void* display, std::uint64_t window, std::uint32_t w, std::uint32_t h, bool first = true) noexcept {
        SurfaceDescriptor d;
        d.kind = SurfaceKind::XlibWindow;
        d.handleA = display;
        d.windowId = window;
        d.width = w;
        d.height = h;
        d.isFirstSurface = first;
        return d;
    }
    static SurfaceDescriptor xcb(void* connection, std::uint32_t window, std::uint32_t w, std::uint32_t h, bool first = true) noexcept {
        SurfaceDescriptor d;
        d.kind = SurfaceKind::XcbWindow;
        d.handleA = connection;
        d.windowId = window;
        d.width = w;
        d.height = h;
        d.isFirstSurface = first;
        return d;
    }
    static SurfaceDescriptor wayland(void* display, void* surface, std::uint32_t w, std::uint32_t h, bool first = true) noexcept {
        SurfaceDescriptor d;
        d.kind = SurfaceKind::WaylandSurface;
        d.handleA = display;
        d.handleB = surface;
        d.width = w;
        d.height = h;
        d.isFirstSurface = first;
        return d;
    }

    bool validate(std::string* error = nullptr) const;
};

// Design 9.7: adaptive quality mode lowers render scale 1.0 -> 0.75 -> 0.5
// when misses persist, and raises it again after a period with headroom.
// Render thread only.
struct AdaptiveScaleConfig {
    bool enabled = true;
    std::uint32_t missThreshold = 3;  // misses inside windowFrames to step down
    std::uint32_t windowFrames = 30;  // sliding window length in rendered frames
    std::uint32_t recoverFrames = 120; // consecutive clean frames to step back up
};

class AdaptiveScale {
public:
    explicit AdaptiveScale(AdaptiveScaleConfig config = {}) noexcept;

    // Returns true when the active scale changed.
    bool observeFrame(bool missed) noexcept;
    void reset() noexcept;

    double scale() const noexcept;
    std::pair<std::uint32_t, std::uint32_t> scaledSize(std::uint32_t width, std::uint32_t height) const noexcept;
    std::uint64_t stepDowns() const noexcept { return m_stepDowns; }
    std::uint64_t stepUps() const noexcept { return m_stepUps; }

private:
    AdaptiveScaleConfig m_config;
    std::size_t m_level = 0; // 0 -> 1.0, 1 -> 0.75, 2 -> 0.5
    std::uint32_t m_windowPos = 0;
    std::uint32_t m_windowMisses = 0;
    std::uint32_t m_cleanRun = 0;
    std::uint64_t m_stepDowns = 0;
    std::uint64_t m_stepUps = 0;
};

enum class AcquireStatus {
    Optimal,
    Suboptimal,
    Outdated,
    Lost,
    Occluded,
    Timeout,
    DeviceLost,
    Error,
};

struct RenderFrameContext {
    double streamSeconds = 0.0;
    double dtSeconds = 0.0;
    double acquireSeconds = 0.0;
    double presentationSeconds = 0.0;
    double renderScale = 1.0;
    std::uint32_t surfaceWidth = 0;
    std::uint32_t surfaceHeight = 0;
    std::uint32_t scaledWidth = 0;
    std::uint32_t scaledHeight = 0;
    std::uint64_t frameIndex = 0;
    bool running = false;
    bool surfaceChanged = false;
    // Live render-domain control evaluation at predicted audible time (WP22, D7h).
    std::uint64_t controlRevision = 0;
    std::span<const ControlValue> controlRegisters{};
    std::uint64_t signalLateReads = 0;
    std::uint64_t signalStaleReads = 0;
};

// Render-domain control executor + revision-matched SignalHistoryBank handed from
// the prepare/host thread to RenderLoop via live::Domain (design 5.4, 11.2, 11.4).
// Shared ownership of `signals` keeps the prior bank alive until RenderLoop retires
// this bundle off the render thread.
struct RenderControlBundle final : public live::Retirable {
    std::uint64_t revision = 0;
    bool synced = false;
    std::unique_ptr<ControlExecutor> executor;
    std::shared_ptr<const SignalHistoryBank> signals;
};

// Abstract target backend owned exclusively by RenderLoop.
// Thread affinity: configure(), acquire(), renderAndSubmit(), present(), and
// unconfigure() run on the render thread only. poll() runs on the prepare/poll
// thread only (design 9.2 rule 5). deviceLost() and deviceLostReason() are
// thread-safe.
class RenderTargetBackend {
public:
    virtual ~RenderTargetBackend() = default;
    virtual bool configure(std::uint32_t width, std::uint32_t height, std::string* error) = 0;
    virtual AcquireStatus acquire(std::chrono::milliseconds timeout) = 0;
    virtual bool renderAndSubmit(const RenderFrameContext& frame) = 0;
    virtual void present() = 0;
    // Render thread: renderAndSubmit failed after a successful acquire. The
    // backend returns the acquired target so the next acquire starts clean.
    virtual void abandonFrame() {}
    virtual void unconfigure() = 0;
    virtual void poll() = 0;
    virtual bool deviceLost() const = 0;
    virtual std::string deviceLostReason() const = 0;
};

struct RenderLoopConfig {
    double modePeriodSeconds = 1.0 / 60.0;
    VisualClockOptions visualClock;
    AdaptiveScaleConfig adaptiveScale;
    std::uint32_t width = 1920;
    std::uint32_t height = 1080;
    std::size_t submitGateCapacity = 8;
    std::chrono::milliseconds acquireTimeout{100};
    std::chrono::microseconds pollInterval{500};
    bool startPlaying = true;
    bool hasVolatilePass = true;
    // Optional audio-clock predictor: given a monotonic presentation time (seconds),
    // returns the predicted audible audio stream position (seconds) (D7b, D7e).
    // When unset, RenderLoop uses elapsed monotonic time.
    std::function<double(double)> predictAudioSeconds;
    // Optional monotonic clock source (seconds) for deterministic headless tests.
    std::function<double()> nowSeconds;
    // Optional callback invoked once if the GPU device is lost (design 17).
    std::function<void(const std::string&)> onDeviceLost;
    // Optional lock-free predicate checked on the render thread: returns true
    // while staged dual-plan swaps or synced params await their audible time.
    std::function<bool()> hasPendingWork;
    // Optional live audio-applied table + sample rate for staged synced control swaps (D7g).
    // Clock generation is read lock-free directly from `audioApplied->clockGeneration()`.
    // Borrowed; must outlive RenderLoop when set.
    const AudioAppliedTable* audioApplied = nullptr;
    std::uint32_t audioSampleRate = 48000;
};

// Snapshot published by the render thread through a seqlock.
struct RenderStats {
    std::uint64_t framesRendered = 0;
    std::uint64_t idleSkips = 0;
    std::uint64_t missedRefreshes = 0;
    std::uint64_t visualClockCorrections = 0;
    std::uint64_t occludedFrames = 0;
    std::uint64_t acquireTimeouts = 0;
    std::uint64_t surfaceReconfigures = 0;
    std::uint64_t scaleStepDowns = 0;
    std::uint64_t scaleStepUps = 0;
    std::uint64_t batchUnitsSubmitted = 0;
    std::uint64_t batchUnitsCompleted = 0;
    std::uint64_t maxBatchesAheadOfFrame = 0;
    std::uint64_t pollCycles = 0;
    std::uint64_t frameIntervalMeanNs = 0;
    std::uint64_t frameIntervalMaxNs = 0;
    std::uint64_t frameIntervalP999Ns = 0;
    std::uint64_t measuredRefreshPeriodNs = 0;
    std::uint64_t signalLateReads = 0;
    std::uint64_t signalStaleReads = 0;
    std::uint64_t controlRevision = 0;
    double renderScale = 1.0;
    bool running = false;
    bool deviceLost = false;
    bool detached = false;
};

// Owns the render thread, the prepare/poll thread, the target backend,
// VisualClock, AdaptiveScale, and SubmitGate (design 7, 9.2-9.4, 9.7, 17).
//
// Thread affinity:
// - Host GUI thread: open(), play(), pause(), reset(), markDirty(),
//   setHasVolatilePass(), resizeSurface(), exposeSurface(), detachSurface(),
//   and destructor.
// - Batch threads (e.g. graph-runner GPU host): submitBatch(), trySubmitBatch(),
//   batchDone(), submitGate().
// - Any thread: stats(), deviceLostReason().
// - Render thread (internal): acquires, updates VisualClock/AdaptiveScale,
//   runs SubmitGate::submitFrame + present + SubmitGate::afterFrame.
// - Poll thread (internal): sole caller of backend->poll() (design 9.2 rule 5).
class RenderLoop {
    struct Impl;
    struct Key { explicit Key() = default; };

public:
    static std::unique_ptr<RenderLoop> open(std::unique_ptr<RenderTargetBackend> backend,
                                            RenderLoopConfig config,
                                            std::string* error = nullptr);
    RenderLoop(Key, std::shared_ptr<Impl> impl);
    ~RenderLoop();
    RenderLoop(const RenderLoop&) = delete;
    RenderLoop& operator=(const RenderLoop&) = delete;

    // Host GUI thread controls.
    void play();
    void pause();
    void reset();
    void markDirty();
    void setHasVolatilePass(bool hasVolatile);
    void resizeSurface(std::uint32_t width, std::uint32_t height);
    void exposeSurface();
    void setLatencyOffset(double seconds);
    // Prepare/host thread: installs a render-domain ControlExecutor and its
    // revision-matched SignalHistoryBank (design 5.4, 11.2, 11.4, A2/S2/S4).
    // Retired bundles are reclaimed off the render thread.
    void setControlBundle(std::unique_ptr<RenderControlBundle> bundle);

    // Design section 7: stops the render loop and releases/unconfigures the
    // surface swapchain before returning so the host can destroy its window.
    void detachSurface();

    // Thread-safe batch submission interface (design 9.2 rules 1-2).
    bool submitBatch(SubmitGate::Unit unit);
    bool trySubmitBatch(SubmitGate::Unit& unit);
    void batchDone();
    SubmitGate& submitGate();

    // Thread-safe observability.
    RenderStats stats() const;
    std::string deviceLostReason() const;

private:
    // Shared with the render and poll threads via weak_ptr (native rule 12).
    // detachSurface() / destructor join both threads before releasing Impl.
    std::shared_ptr<Impl> m_impl;
};

} // namespace nt::realtime
