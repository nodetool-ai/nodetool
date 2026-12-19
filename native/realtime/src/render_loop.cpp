#include "nodetool/realtime/render_loop.h"

#include "playback/AudioClockFeed.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <stop_token>
#include <thread>

namespace nt::realtime {
namespace {

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

constexpr std::array<double, 3> kScaleSteps{1.0, 0.75, 0.5};
// Frame interval histogram: 100 us bins up to 204.8 ms for lock-free p99.9.
constexpr std::size_t kIntervalBins = 2048;
constexpr std::uint64_t kIntervalBinNs = 100'000;

double defaultNowSeconds() noexcept {
    return std::chrono::duration<double>(Clock::now().time_since_epoch()).count();
}

} // namespace

bool SurfaceDescriptor::validate(std::string* error) const {
    const auto fail = [error](const char* msg) {
        if (error) { *error = msg; }
        return false;
    };
    if (width == 0 || height == 0 || width > 16384 || height > 16384) {
        return fail("Surface dimensions must be in [1, 16384]");
    }
    if (desiredMaxFrameLatency == 0 || desiredMaxFrameLatency > 3) {
        return fail("Surface desiredMaxFrameLatency must be in [1, 3]");
    }
    if (acquireTimeout.count() <= 0) {
        return fail("Surface acquireTimeout must be positive");
    }
    switch (kind) {
        case SurfaceKind::MetalLayer:
            return handleA != nullptr ? true : fail("Metal surface requires a non-null CAMetalLayer");
        case SurfaceKind::WindowsHwnd:
            return (handleA != nullptr && handleB != nullptr)
                ? true
                : fail("Win32 surface requires non-null HINSTANCE and HWND");
        case SurfaceKind::XlibWindow:
            return (handleA != nullptr && windowId != 0)
                ? true
                : fail("Xlib surface requires a non-null Display and non-zero Window");
        case SurfaceKind::XcbWindow:
            return (handleA != nullptr && windowId != 0 && windowId <= 0xffffffffull)
                ? true
                : fail("XCB surface requires a non-null connection and non-zero 32-bit window");
        case SurfaceKind::WaylandSurface:
            return (handleA != nullptr && handleB != nullptr)
                ? true
                : fail("Wayland surface requires non-null wl_display and wl_surface");
        case SurfaceKind::None:
            return fail("Surface kind cannot be None");
    }
    return fail("Unknown surface kind");
}

AdaptiveScale::AdaptiveScale(AdaptiveScaleConfig config) noexcept : m_config(config) {
    if (m_config.missThreshold == 0) { m_config.missThreshold = 1; }
    if (m_config.windowFrames == 0) { m_config.windowFrames = 1; }
    if (m_config.recoverFrames == 0) { m_config.recoverFrames = 1; }
}

bool AdaptiveScale::observeFrame(bool missed) noexcept {
    if (!m_config.enabled) { return false; }
    if (missed) {
        m_cleanRun = 0;
        ++m_windowMisses;
    } else {
        ++m_cleanRun;
    }
    ++m_windowPos;
    if (m_windowMisses >= m_config.missThreshold) {
        m_windowPos = 0;
        m_windowMisses = 0;
        m_cleanRun = 0;
        if (m_level + 1 < kScaleSteps.size()) {
            ++m_level;
            ++m_stepDowns;
            return true;
        }
        return false;
    }
    if (m_windowPos >= m_config.windowFrames) {
        m_windowPos = 0;
        m_windowMisses = 0;
    }
    if (m_level > 0 && m_cleanRun >= m_config.recoverFrames) {
        --m_level;
        ++m_stepUps;
        m_cleanRun = 0;
        m_windowPos = 0;
        m_windowMisses = 0;
        return true;
    }
    return false;
}

void AdaptiveScale::reset() noexcept {
    m_level = 0;
    m_windowPos = 0;
    m_windowMisses = 0;
    m_cleanRun = 0;
}

double AdaptiveScale::scale() const noexcept {
    return kScaleSteps[m_level];
}

std::pair<std::uint32_t, std::uint32_t> AdaptiveScale::scaledSize(std::uint32_t width,
                                                                  std::uint32_t height) const noexcept {
    const double s = scale();
    const auto sw = static_cast<std::uint32_t>(std::max(1.0, std::round(static_cast<double>(width) * s)));
    const auto sh = static_cast<std::uint32_t>(std::max(1.0, std::round(static_cast<double>(height) * s)));
    return {sw, sh};
}

// Shared across GUI thread, render thread, and poll thread. Owned by RenderLoop
// via shared_ptr; worker threads lock a weak_ptr and are joined before destruction.
struct RenderLoop::Impl {
    std::unique_ptr<RenderTargetBackend> backend;
    RenderLoopConfig config;
    SubmitGate gate;

    std::atomic<bool> playing{true};
    std::atomic<bool> hasVolatile{true};
    std::atomic<bool> dirty{true};
    std::atomic<bool> exposed{false};
    std::atomic<bool> reanchorRequested{false};
    std::atomic<bool> resetControlRequested{false};
    std::atomic<bool> latencyOffsetChanged{false};
    std::atomic<double> pendingLatencyOffset{0.0};
    std::atomic<std::uint64_t> pendingResize{0}; // (width << 32) | height

    // Prepare/poll thread only mutex serializing controlDomain publishPlan & drain
    // so retired RenderControlBundles are destroyed off the render thread (S4).
    // Never taken by the render thread.
    std::mutex controlHostMutex;
    live::Domain<RenderControlBundle> controlDomain{0, true};

    std::atomic<std::uint64_t> pollCycles{0};
    std::atomic<bool> detached{false};
    std::atomic<bool> deviceLostFlag{false};

    mutable std::mutex wakeMutex;
    std::condition_variable wakeCv;
    bool wakeSignal = false;
    bool stopRequested = false;

    mutable std::mutex lostMutex;
    std::string lostReason;

    playback::SeqLock<RenderStats> statsLock;
    std::array<std::atomic<std::uint32_t>, kIntervalBins> intervalHistogram{};

    std::jthread pollThread;
    std::jthread renderThread;

    Impl(std::unique_ptr<RenderTargetBackend> target, RenderLoopConfig cfg)
        : backend(std::move(target)),
          config(std::move(cfg)),
          gate(config.submitGateCapacity) {
        playing.store(config.startPlaying, std::memory_order_relaxed);
        hasVolatile.store(config.hasVolatilePass, std::memory_order_relaxed);
        pendingLatencyOffset.store(config.visualClock.latencyOffsetSeconds, std::memory_order_relaxed);
    }

    void wake() {
        {
            const std::lock_guard lock(wakeMutex);
            wakeSignal = true;
        }
        wakeCv.notify_all();
    }

    double nowSec() const {
        return config.nowSeconds ? config.nowSeconds() : defaultNowSeconds();
    }

    void recordDeviceLost(const std::string& reason) {
        if (deviceLostFlag.exchange(true, std::memory_order_acq_rel)) {
            return;
        }
        {
            const std::lock_guard lock(lostMutex);
            lostReason = reason.empty() ? "GPU device lost" : reason;
        }
        if (config.onDeviceLost) {
            config.onDeviceLost(reason.empty() ? "GPU device lost" : reason);
        }
    }

    void pollLoop(const std::stop_token& stop) {
        const auto sleepDur = config.pollInterval.count() > 0 ? config.pollInterval : 500us;
        while (!stop.stop_requested()) {
            backend->poll();
            // Batch units the device finished are destroyed here, never on
            // the render thread (design 9.2 rule 2).
            // Once the render thread has left its loop (a device loss or a
            // detach) no queued unit can run: they are destroyed here too, so
            // their submitters learn that.
            if (detached.load(std::memory_order_acquire)) { gate.discardQueued(); }
            else { gate.collectSpent(); }
            {
                const std::lock_guard lock(controlHostMutex);
                controlDomain.drain();
            }
            pollCycles.fetch_add(1, std::memory_order_relaxed);
            if (backend->deviceLost()) {
                recordDeviceLost(backend->deviceLostReason());
                wake();
            }
            std::this_thread::sleep_for(sleepDur);
        }
    }

    bool hasWork() const noexcept {
        const bool isPlaying = playing.load(std::memory_order_acquire);
        const bool volatilePass = hasVolatile.load(std::memory_order_acquire);
        if ((isPlaying && volatilePass) ||
            dirty.load(std::memory_order_acquire) ||
            exposed.load(std::memory_order_acquire) ||
            pendingResize.load(std::memory_order_acquire) != 0) {
            return true;
        }
        if (config.hasPendingWork) {
            try {
                return config.hasPendingWork();
            } catch (...) {
                return false;
            }
        }
        return false;
    }

    // Render thread only: builds the lock-free StagedSwapClock directly from
    // AudioAppliedTable (including atomic clockGeneration, AC4/SC3, AC5).
    live::StagedSwapClock buildSwapClock(double streamSec, std::uint64_t& clockGenOut) const noexcept {
        live::StagedSwapClock swapClock;
        if (config.audioApplied) {
            AppliedPlans appliedPlans{};
            config.audioApplied->tryLoadPlans(appliedPlans);
            const double rawFrame = streamSec * static_cast<double>(config.audioSampleRate);
            const std::uint64_t audibleFrame = (std::isfinite(rawFrame) && rawFrame > 0.0)
                ? static_cast<std::uint64_t>(std::floor(rawFrame + 1e-6))
                : 0;
            clockGenOut = config.audioApplied->clockGeneration();
            swapClock = stagedSwapClock(
                appliedPlans,
                RenderClockView{audibleFrame, clockGenOut, config.audioApplied->deviceRunning()});
        } else {
            clockGenOut = 0;
            swapClock.swapNow = true;
        }
        return swapClock;
    }

    void publishStats(RenderStats& current, const VisualClock& clock, const AdaptiveScale& scale,
                      std::uint64_t intervalCount, std::uint64_t intervalTotalNs, std::uint64_t intervalMaxNs) {
        const auto gs = gate.stats();
        current.missedRefreshes = clock.missedRefreshes();
        current.visualClockCorrections = clock.corrections();
        current.measuredRefreshPeriodNs = static_cast<std::uint64_t>(std::max(0.0, clock.period() * 1e9));
        current.renderScale = scale.scale();
        current.scaleStepDowns = scale.stepDowns();
        current.scaleStepUps = scale.stepUps();
        current.batchUnitsSubmitted = gs.batches;
        current.batchUnitsCompleted = gs.completed;
        current.maxBatchesAheadOfFrame = gs.maxBatchesAheadOfFrame;
        current.pollCycles = pollCycles.load(std::memory_order_relaxed);
        current.frameIntervalMeanNs = intervalCount == 0 ? 0 : intervalTotalNs / intervalCount;
        current.frameIntervalMaxNs = intervalMaxNs;
        current.running = playing.load(std::memory_order_acquire) && !deviceLostFlag.load(std::memory_order_acquire);
        current.deviceLost = deviceLostFlag.load(std::memory_order_acquire);
        current.detached = detached.load(std::memory_order_acquire);
        statsLock.store(current);
    }

    void renderLoop(const std::stop_token& stop) {
        VisualClock visualClock(config.modePeriodSeconds, config.visualClock);
        AdaptiveScale adaptiveScale(config.adaptiveScale);
        std::uint32_t width = config.width;
        std::uint32_t height = config.height;
        const double startSec = nowSec();
        double lastAcquireSec = -1.0;
        double lastStreamSec = 0.0;
        bool hasLastStreamSec = false;
        double lastControlSeconds = -1.0;
        std::uint64_t lastControlClockGen = 0;
        std::uint64_t intervalCount = 0;
        std::uint64_t intervalTotalNs = 0;
        std::uint64_t intervalMaxNs = 0;
        RenderStats st;
        publishStats(st, visualClock, adaptiveScale, intervalCount, intervalTotalNs, intervalMaxNs);

        while (!stop.stop_requested()) {
            if (deviceLostFlag.load(std::memory_order_acquire) || backend->deviceLost()) {
                recordDeviceLost(backend->deviceLostReason());
                break;
            }
            if (latencyOffsetChanged.exchange(false, std::memory_order_acq_rel)) {
                visualClock.setLatencyOffset(pendingLatencyOffset.load(std::memory_order_acquire));
            }
            if (reanchorRequested.exchange(false, std::memory_order_acq_rel)) {
                visualClock.reanchor();
                lastAcquireSec = -1.0;
            }

            // Step 1 (design 9.3, 9.4, F51, SC4): Check for work before acquiring a target.
            if (!hasWork()) {
                // SC4: While paused/idle, keep evaluating staged synced control
                // swaps against predicted audible time so a staged revision is
                // never stranded after dirty was cleared on an earlier frame.
                if (controlDomain.hasPendingPlan() || controlDomain.stagedPlans() > 0) {
                    const double now = nowSec();
                    const double presSec = visualClock.presentationTime(now);
                    const double predSec = config.predictAudioSeconds
                        ? config.predictAudioSeconds(presSec)
                        : std::max(0.0, presSec - startSec);
                    std::uint64_t idleClockGen = 0;
                    const auto idleSwapClock = buildSwapClock(predSec, idleClockGen);
                    if (controlDomain.takePendingStaged(idleSwapClock)) {
                        lastControlSeconds = -1.0;
                        dirty.store(true, std::memory_order_release);
                        continue;
                    }
                }
                visualClock.idle();
                lastAcquireSec = -1.0;
                ++st.idleSkips;
                // Keep batch uploads moving even while paused (design 9.2 rule 2).
                gate.afterFrame();
                publishStats(st, visualClock, adaptiveScale, intervalCount, intervalTotalNs, intervalMaxNs);

                double waitSec = std::clamp(visualClock.period(), 0.002, 0.05);
                if (controlDomain.stagedPlans() > 0) {
                    waitSec = std::min(waitSec, 0.002);
                }
                const auto idleWait = std::chrono::duration<double>(waitSec);
                std::unique_lock lock(wakeMutex);
                wakeCv.wait_for(lock, idleWait, [this, &stop] {
                    return stop.stop_requested() || stopRequested || wakeSignal || hasWork();
                });
                wakeSignal = false;
                continue;
            }

            // Apply pending resize at the frame boundary (design 9.4).
            bool surfaceChanged = exposed.exchange(false, std::memory_order_acq_rel);
            const std::uint64_t packedResize = pendingResize.exchange(0, std::memory_order_acq_rel);
            if (packedResize != 0) {
                width = static_cast<std::uint32_t>(packedResize >> 32u);
                height = static_cast<std::uint32_t>(packedResize & 0xffffffffu);
                std::string cfgErr;
                if (!backend->configure(width, height, &cfgErr)) {
                    if (backend->deviceLost()) {
                        recordDeviceLost(backend->deviceLostReason());
                        break;
                    }
                    recordDeviceLost(cfgErr.empty() ? "Surface reconfigure failed on resize" : cfgErr);
                    break;
                }
                ++st.surfaceReconfigures;
                surfaceChanged = true;
                visualClock.idle();
                lastAcquireSec = -1.0;
            }

            // Step 2 (design 9.3): Acquire the target (paced by Fifo on first surface).
            const AcquireStatus acq = backend->acquire(config.acquireTimeout);
            if (acq == AcquireStatus::DeviceLost) {
                recordDeviceLost(backend->deviceLostReason());
                break;
            }
            if (acq == AcquireStatus::Occluded || acq == AcquireStatus::Timeout) {
                if (acq == AcquireStatus::Occluded) { ++st.occludedFrames; }
                else { ++st.acquireTimeouts; }
                visualClock.idle();
                lastAcquireSec = -1.0;
                gate.afterFrame();
                publishStats(st, visualClock, adaptiveScale, intervalCount, intervalTotalNs, intervalMaxNs);
                std::this_thread::sleep_for(4ms);
                continue;
            }
            if (acq == AcquireStatus::Outdated || acq == AcquireStatus::Lost) {
                std::string cfgErr;
                if (!backend->configure(width, height, &cfgErr)) {
                    recordDeviceLost(backend->deviceLost() ? backend->deviceLostReason() : cfgErr);
                    break;
                }
                ++st.surfaceReconfigures;
                dirty.store(true, std::memory_order_release);
                visualClock.idle();
                lastAcquireSec = -1.0;
                publishStats(st, visualClock, adaptiveScale, intervalCount, intervalTotalNs, intervalMaxNs);
                continue;
            }
            if (acq == AcquireStatus::Error) {
                if (backend->deviceLost()) {
                    recordDeviceLost(backend->deviceLostReason());
                    break;
                }
                visualClock.idle();
                lastAcquireSec = -1.0;
                std::this_thread::sleep_for(2ms);
                continue;
            }

            // Step 3 (design 9.3): Read the clock immediately after acquire.
            const double acquireSec = nowSec();
            const double presentationSec = visualClock.presentationTime(acquireSec);
            const double predictedStreamSec = config.predictAudioSeconds
                ? config.predictAudioSeconds(presentationSec)
                : std::max(0.0, presentationSec - startSec);
            const VisualTick tick = visualClock.tick({acquireSec, predictedStreamSec});

            if (lastAcquireSec >= 0.0 && acquireSec >= lastAcquireSec) {
                const auto dtNs = static_cast<std::uint64_t>((acquireSec - lastAcquireSec) * 1e9);
                ++intervalCount;
                intervalTotalNs += dtNs;
                intervalMaxNs = std::max(intervalMaxNs, dtNs);
                intervalHistogram[std::min<std::size_t>(dtNs / kIntervalBinNs, kIntervalBins - 1)]
                    .fetch_add(1, std::memory_order_relaxed);
            }
            lastAcquireSec = acquireSec;

            // Design 9.7: adaptive render scale reacts to persistent missed refreshes.
            const bool missed = !tick.anchored && tick.periods > 1;
            if (adaptiveScale.observeFrame(missed)) {
                surfaceChanged = true;
            }

            const auto [scaledW, scaledH] = adaptiveScale.scaledSize(width, height);
            const double dtSec = hasLastStreamSec ? std::max(0.0, tick.seconds - lastStreamSec) : visualClock.period();
            lastStreamSec = tick.seconds;
            hasLastStreamSec = true;

            // AC4/SC3, AC5, AC6/SC5, AC9/SC8: take staged render control bundle
            // lock-free using AudioAppliedTable's atomic clockGeneration, evaluate
            // signal.read against the bundle's revision-pinned SignalHistoryBank
            // without mutex/refcount churn, reposition on backward clock jump or
            // generation change, and defer pulse cursor commit until submit succeeds.
            std::uint64_t clockGen = 0;
            const auto swapClock = buildSwapClock(tick.seconds, clockGen);
            if (controlDomain.takePendingStaged(swapClock)) {
                lastControlSeconds = -1.0;
            }

            std::uint64_t controlRev = 0;
            std::span<const ControlValue> controlRegs{};
            std::uint64_t frameLateReads = 0;
            std::uint64_t frameStaleReads = 0;
            bool ctrlAccepted = false;
            auto* ctrl = controlDomain.plan();
            if (ctrl && ctrl->executor) {
                if (resetControlRequested.exchange(false, std::memory_order_acq_rel)) {
                    ctrl->executor->reset();
                    lastControlSeconds = -1.0;
                }
                const double evalSec = std::max(0.0, tick.seconds);
                if ((lastControlSeconds >= 0.0 && evalSec < lastControlSeconds) ||
                    (lastControlSeconds >= 0.0 && clockGen != lastControlClockGen)) {
                    ctrl->executor->reposition(evalSec);
                }
                const SignalHistoryBank* bankPtr = ctrl->signals.get();
                const TickContext ctrlTick{
                    evalSec,
                    evalSec * 2.0,
                    dtSec,
                    2.0,
                    st.framesRendered,
                    scaledW,
                    scaledH,
                };
                const auto ctrlRes = ctrl->executor->tick(ctrlTick, bankPtr, true, false);
                if (ctrlRes.accepted) {
                    ctrlAccepted = true;
                    controlRev = ctrl->revision;
                    controlRegs = ctrl->executor->registers();
                    frameLateReads = ctrlRes.lateReads;
                    frameStaleReads = ctrlRes.staleReads;
                    lastControlSeconds = evalSec;
                    lastControlClockGen = clockGen;
                }
            } else {
                resetControlRequested.store(false, std::memory_order_release);
                lastControlSeconds = -1.0;
            }

            dirty.store(false, std::memory_order_release);
            const RenderFrameContext frameCtx{
                tick.seconds,
                dtSec,
                acquireSec,
                presentationSec,
                adaptiveScale.scale(),
                width,
                height,
                scaledW,
                scaledH,
                st.framesRendered,
                playing.load(std::memory_order_acquire),
                surfaceChanged,
                controlRev,
                controlRegs,
                frameLateReads,
                frameStaleReads,
            };

            // Step 6 (design 9.2 rules 1-2): submit the frame first through SubmitGate.
            bool submitted = false;
            gate.submitFrame([&]() {
                submitted = backend->renderAndSubmit(frameCtx);
            });
            if (!submitted) {
                if (backend->deviceLost()) {
                    recordDeviceLost(backend->deviceLostReason());
                    break;
                }
                backend->abandonFrame();
                dirty.store(true, std::memory_order_release);
                visualClock.idle();
                lastAcquireSec = -1.0;
                continue;
            }

            // AC9/SC8: commit presentation signal-read cursors and stats ONLY after
            // frame submission succeeds so an abandoned frame never consumes an onset.
            if (ctrl && ctrl->executor && ctrlAccepted) {
                ctrl->executor->commitSignalReads();
                st.signalLateReads += frameLateReads;
                st.signalStaleReads += frameStaleReads;
                st.controlRevision = controlRev;
            }

            // Step 7: Present.
            backend->present();
            ++st.framesRendered;

            // Design 9.2 rule 2: after present, submit at most one queued batch unit.
            gate.afterFrame();

            // Step 8: Publish stats.
            publishStats(st, visualClock, adaptiveScale, intervalCount, intervalTotalNs, intervalMaxNs);
        }

        // No frame follows, so no batch unit can run: refuse new units and
        // wake the batch threads that wait for room. A device loss leaves
        // through here without detachSurface.
        gate.close();
        // Design section 7: render thread releases/unconfigures the swapchain before exit.
        backend->unconfigure();
        detached.store(true, std::memory_order_release);
        publishStats(st, visualClock, adaptiveScale, intervalCount, intervalTotalNs, intervalMaxNs);
    }
};

RenderLoop::RenderLoop(Key, std::shared_ptr<Impl> impl) : m_impl(std::move(impl)) {}

std::unique_ptr<RenderLoop> RenderLoop::open(std::unique_ptr<RenderTargetBackend> backend,
                                             RenderLoopConfig config,
                                             std::string* error) {
    const auto fail = [error](const std::string& msg) {
        if (error) { *error = msg; }
        return std::unique_ptr<RenderLoop>{};
    };
    if (!backend) { return fail("RenderTargetBackend cannot be null"); }
    if (config.width == 0 || config.height == 0 || config.width > 16384 || config.height > 16384) {
        return fail("RenderLoop dimensions must be in [1, 16384]");
    }
    std::string cfgErr;
    if (!backend->configure(config.width, config.height, &cfgErr)) {
        return fail(cfgErr.empty() ? "Initial surface configuration failed" : cfgErr);
    }
    auto impl = std::make_shared<Impl>(std::move(backend), std::move(config));
    const std::weak_ptr<Impl> weak = impl;
    impl->pollThread = std::jthread([weak](const std::stop_token& st) {
        if (const auto self = weak.lock()) { self->pollLoop(st); }
    });
    impl->renderThread = std::jthread([weak](const std::stop_token& st) {
        if (const auto self = weak.lock()) { self->renderLoop(st); }
    });
    return std::make_unique<RenderLoop>(Key{}, std::move(impl));
}

RenderLoop::~RenderLoop() {
    detachSurface();
}

void RenderLoop::play() {
    m_impl->playing.store(true, std::memory_order_release);
    m_impl->reanchorRequested.store(true, std::memory_order_release);
    m_impl->dirty.store(true, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::pause() {
    m_impl->playing.store(false, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::reset() {
    m_impl->reanchorRequested.store(true, std::memory_order_release);
    m_impl->resetControlRequested.store(true, std::memory_order_release);
    m_impl->dirty.store(true, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::markDirty() {
    m_impl->dirty.store(true, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::setHasVolatilePass(bool hasVolatile) {
    m_impl->hasVolatile.store(hasVolatile, std::memory_order_release);
    if (hasVolatile) { m_impl->wake(); }
}

void RenderLoop::resizeSurface(std::uint32_t width, std::uint32_t height) {
    if (width == 0 || height == 0 || width > 16384 || height > 16384) { return; }
    const std::uint64_t packed = (static_cast<std::uint64_t>(width) << 32u) | height;
    m_impl->pendingResize.store(packed, std::memory_order_release);
    m_impl->dirty.store(true, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::exposeSurface() {
    m_impl->exposed.store(true, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::setLatencyOffset(double seconds) {
    m_impl->pendingLatencyOffset.store(seconds, std::memory_order_release);
    m_impl->latencyOffsetChanged.store(true, std::memory_order_release);
}

void RenderLoop::setControlBundle(std::unique_ptr<RenderControlBundle> bundle) {
    if (!m_impl) { return; }
    {
        const std::lock_guard lock(m_impl->controlHostMutex);
        m_impl->controlDomain.publishPlan(std::move(bundle));
    }
    m_impl->dirty.store(true, std::memory_order_release);
    m_impl->wake();
}

void RenderLoop::detachSurface() {
    if (!m_impl) { return; }
    m_impl->gate.close();
    {
        const std::lock_guard lock(m_impl->wakeMutex);
        m_impl->stopRequested = true;
    }
    m_impl->renderThread.request_stop();
    m_impl->wakeCv.notify_all();
    if (m_impl->renderThread.joinable()) {
        m_impl->renderThread.join();
    }
    // Units that never ran are destroyed now, so their submitters learn that
    // they will not run instead of waiting for the loop's destruction.
    m_impl->gate.discardQueued();
    m_impl->pollThread.request_stop();
    if (m_impl->pollThread.joinable()) {
        m_impl->pollThread.join();
    }
    // Both render and poll threads are joined: reclaim all remaining control
    // bundles and revision-pinned SignalHistoryBanks safely.
    {
        const std::lock_guard lock(m_impl->controlHostMutex);
        m_impl->controlDomain.reclaim();
    }
}

bool RenderLoop::submitBatch(SubmitGate::Unit unit) {
    const bool ok = m_impl->gate.submitBatch(std::move(unit));
    if (ok) { m_impl->wake(); }
    return ok;
}

bool RenderLoop::trySubmitBatch(SubmitGate::Unit& unit) {
    const bool ok = m_impl->gate.trySubmitBatch(unit);
    if (ok) { m_impl->wake(); }
    return ok;
}

void RenderLoop::batchDone() {
    m_impl->gate.batchDone();
}

SubmitGate& RenderLoop::submitGate() {
    return m_impl->gate;
}

RenderStats RenderLoop::stats() const {
    RenderStats out = m_impl->statsLock.load();
    std::array<std::uint64_t, kIntervalBins> counts{};
    std::uint64_t total = 0;
    for (std::size_t i = 0; i < kIntervalBins; ++i) {
        counts[i] = m_impl->intervalHistogram[i].load(std::memory_order_relaxed);
        total += counts[i];
    }
    if (total > 0) {
        const auto target = total - total / 1000;
        std::uint64_t seen = 0;
        for (std::size_t i = 0; i < kIntervalBins; ++i) {
            seen += counts[i];
            if (seen >= target) {
                out.frameIntervalP999Ns = (i + 1 == kIntervalBins) ? out.frameIntervalMaxNs : (i + 1) * kIntervalBinNs;
                break;
            }
        }
    }
    return out;
}

std::string RenderLoop::deviceLostReason() const {
    const std::lock_guard lock(m_impl->lostMutex);
    return m_impl->lostReason;
}

} // namespace nt::realtime
