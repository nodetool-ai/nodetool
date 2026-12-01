// WP14 headless checks: the visual clock against a simulated audio clock with
// drift and jitter, the submit gate's bound of one batch unit ahead of a frame,
// SurfaceDescriptor validation, AdaptiveScale, RenderLoop idle/resize/surface
// loss/Wayland timeout/poll-thread/detach lifecycle, and device-lost isolation
// from a live audio session.
#include "nodetool/realtime/bounded_call.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/render_loop.h"
#include "nodetool/realtime/submit_gate.h"
#include "nodetool/realtime/visual_clock.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {
using namespace nt::realtime;

void require(bool condition, const std::string& message) {
    if (!condition) { throw std::runtime_error(message); }
}

// A deterministic uniform value in [-1, 1).
class Noise {
public:
    explicit Noise(std::uint64_t seed) : m_state(seed) {}
    double next() {
        m_state = m_state * 6364136223846793005ull + 1442695040888963407ull;
        return static_cast<double>(m_state >> 11) / static_cast<double>(1ull << 52) - 1.0;
    }

private:
    std::uint64_t m_state;
};

// The simulated session: a 59.94 Hz display reported as 60 Hz, acquire times
// with 0.3 ms jitter, and an audio device whose clock runs 100 ppm fast. The
// position the host predicts for a presentation time jitters by 1.5 ms, as
// interpolation between device callbacks does (F22).
struct Simulation {
    static constexpr double kPeriod = 1.0 / 59.94;
    static constexpr double kMode = 1.0 / 60;
    static constexpr double kDrift = 100e-6;
    static constexpr double kAcquireJitter = 0.0003;
    static constexpr double kAudioJitter = 0.0015;
    Noise acquireNoise{1};
    Noise audioNoise{2};
    double audioOffset = 0; // a device change moves the audio position

    double acquire(std::uint64_t vsync) { return 1.0 + static_cast<double>(vsync) * kPeriod + kAcquireJitter * acquireNoise.next(); }
    double audio(double seconds) const { return (seconds - 1.0) * (1 + kDrift) + audioOffset; }
    double predicted(double seconds) { return audio(seconds) + kAudioJitter * audioNoise.next(); }
};

// Ten minutes of frames. After the period estimate settles, the visual clock
// stays within 1 ms of the true audio position at each presentation, never
// steps, and moves by an even amount each frame while the raw prediction
// jitters. Missed refreshes keep the speed, a device change steps or
// re-anchors, an idle skip re-anchors without counting misses, and a
// non-finite observation leaves the clock unchanged.
void visualClockFollowsDriftingAudio() {
    Simulation sim;
    VisualClock clock(Simulation::kMode);
    constexpr std::uint64_t frames = std::uint64_t{10} * 60 * 60; // 10 min at 60 Hz
    constexpr std::uint64_t settled = 600;
    std::uint64_t vsync = 0;
    double previous = 0;
    double previousRaw = 0;
    double maxError = 0;
    double maxStepDeviation = 0;
    double maxRawStepDeviation = 0;
    for (std::uint64_t frame = 0; frame < frames; ++frame) {
        const double acquire = sim.acquire(vsync);
        const double presentation = clock.presentationTime(acquire);
        const double raw = sim.predicted(presentation);
        const auto tick = clock.tick({acquire, raw});
        require(!tick.rejected, "a finite observation was rejected");
        require(frame == 0 ? tick.anchored : tick.periods == 1, "a consecutive frame did not advance one period");
        if (frame >= settled) {
            maxError = std::max(maxError, std::abs(tick.seconds - sim.audio(presentation)));
            const double expected = Simulation::kPeriod * (1 + Simulation::kDrift);
            maxStepDeviation = std::max(maxStepDeviation, std::abs(tick.seconds - previous - expected));
            maxRawStepDeviation = std::max(maxRawStepDeviation, std::abs(raw - previousRaw - expected));
        }
        previous = tick.seconds;
        previousRaw = raw;
        ++vsync;
    }
    require(std::abs(clock.period() - Simulation::kPeriod) < Simulation::kPeriod * 5e-4,
            "the measured period did not converge: " + std::to_string(clock.period()));
    require(maxError < 0.001, "the visual clock left the audio position by " + std::to_string(maxError * 1000) + " ms");
    require(clock.corrections() == 0 && clock.missedRefreshes() == 0, "a steady run stepped or missed");
    require(maxStepDeviation < maxRawStepDeviation / 10,
            "the visual clock is not smoother than the prediction: " + std::to_string(maxStepDeviation * 1000) + " ms vs " +
                std::to_string(maxRawStepDeviation * 1000) + " ms");

    // A frame that misses two refreshes advances three periods at full speed.
    vsync += 2;
    double acquire = sim.acquire(vsync++);
    auto tick = clock.tick({acquire, sim.predicted(clock.presentationTime(acquire))});
    require(tick.periods == 3 && !tick.corrected && clock.missedRefreshes() == 2, "missed refreshes were not counted");
    require(std::abs(tick.seconds - sim.audio(clock.presentationTime(acquire))) < 0.002, "a miss lost the audio position");

    // A device change without a re-anchor: the error exceeds half a period
    // and is removed in one counted step.
    sim.audioOffset = 0.25;
    acquire = sim.acquire(vsync++);
    tick = clock.tick({acquire, sim.predicted(clock.presentationTime(acquire))});
    require(tick.corrected && clock.corrections() == 1, "a large error was not stepped");
    // A device change with a re-anchor sets the clock to the prediction.
    sim.audioOffset = -0.5;
    clock.reanchor();
    acquire = sim.acquire(vsync++);
    const double anchor = sim.predicted(clock.presentationTime(acquire));
    tick = clock.tick({acquire, anchor});
    require(tick.anchored && tick.seconds == anchor && clock.corrections() == 1, "a re-anchor did not anchor");

    // Idle for two seconds, then the first active frame anchors and counts no misses.
    clock.idle();
    vsync += 120;
    acquire = sim.acquire(vsync++);
    tick = clock.tick({acquire, sim.predicted(clock.presentationTime(acquire))});
    require(tick.anchored && tick.periods == 0 && clock.missedRefreshes() == 2, "an idle skip did not re-anchor");

    const double held = clock.seconds();
    const auto nan = std::numeric_limits<double>::quiet_NaN();
    require(clock.tick({nan, 1}).rejected && clock.tick({acquire + 1, nan}).rejected && clock.tick({acquire, 1}).rejected,
            "an invalid observation was accepted");
    require(clock.seconds() == held, "a rejected observation changed the clock");

    VisualClock offset(1.0 / 60, {0.05, 0.004});
    require(std::abs(offset.presentationTime(2) - (2 + 1.0 / 60 + 0.004)) < 1e-12, "presentation time ignores the offset");
    RefreshEstimator invalid(0);
    require(invalid.period() == 1.0 / 60, "an invalid mode period was used");
}

// Deterministic: frames and batch units interleave so that never more than
// one batch submission sits between two frames, and a unit is not submitted
// before the device reported the one before as done.
void gateKeepsOneBatchAhead() {
    SubmitGate gate(8);
    std::vector<char> log;
    for (int i = 0; i < 6; ++i) {
        require(gate.submitBatch([&log] { log.push_back('B'); }), "a unit was refused");
    }
    for (int frame = 0; frame < 20; ++frame) {
        gate.submitFrame([&log] { log.push_back('F'); });
        gate.afterFrame();
        if (frame % 3 == 2) { gate.batchDone(); } // the device is slower than one frame
    }
    std::string sequence(log.begin(), log.end());
    require(sequence.find("BB") == std::string::npos, "two batch units were submitted between frames: " + sequence);
    std::string expected;
    for (int i = 0; i < 6; ++i) { expected += "FBFF"; }
    expected += "FF";
    require(sequence == expected,
            "a unit was submitted before the one before it was done: " + sequence);
    const auto stats = gate.stats();
    require(stats.maxBatchesAheadOfFrame == 1 && stats.batches == 6 && stats.frames == 20, "unexpected gate stats");

    SubmitGate small(1);
    SubmitGate::Unit first = [] {};
    SubmitGate::Unit second = [] {};
    require(small.trySubmitBatch(first) && !small.trySubmitBatch(second) && second, "a full gate took a unit or consumed it");
    small.close();
    require(!small.submitBatch([] {}), "a closed gate took a unit");

    // Re-entrant completion: wgpu-native's wgpuQueueSubmit can fire a finished
    // work-done callback synchronously on the render thread during submitFrame.
    SubmitGate reentrant(2);
    require(reentrant.submitBatch([] {}), "reentrant batch was refused");
    reentrant.submitFrame([] {});
    require(reentrant.afterFrame() && reentrant.batchInFlight(), "reentrant batch did not start");
    reentrant.submitFrame([&reentrant] { reentrant.batchDone(); });
    require(!reentrant.batchInFlight() && reentrant.stats().completed == 1,
            "reentrant batchDone during submitFrame did not complete cleanly");
}

// Threads: four batch threads queue 2,000 units, the render thread submits
// frames and units, and a completion thread reports each unit as done. No two
// units are ever in flight, no frame has more than one unit before it, and the
// render thread allocates nothing for a unit (counted in unsanitized builds).
void gateUnderThreads() {
    SubmitGate gate(16);
    constexpr int producers = 4;
    constexpr int perProducer = 500;
    std::atomic<int> running{0};
    std::atomic<int> ran{0};
    std::atomic<bool> overlap{false};
    std::atomic<bool> stop{false};
    std::atomic<std::size_t> renderAllocations{0};
    std::atomic<bool> counterWorks{false};
    std::thread render([&] {
#ifndef NT_SANITIZED
        counterWorks = nt::testing::countsAnAllocation();
        nt::testing::allocations = 0;
#endif
        while (!stop.load()) {
            gate.submitFrame([] {});
#ifndef NT_SANITIZED
            nt::testing::countAllocations = true;
#endif
            gate.afterFrame();
#ifndef NT_SANITIZED
            nt::testing::countAllocations = false;
#endif
            std::this_thread::yield();
        }
#ifndef NT_SANITIZED
        renderAllocations = nt::testing::allocations;
#endif
    });
    std::thread completer([&] {
        while (!stop.load()) {
            if (gate.batchInFlight() && running.load() == 0) { gate.batchDone(); }
            gate.collectSpent(); // the poll thread's part
            std::this_thread::yield();
        }
    });
    std::vector<std::thread> batch;
    for (int p = 0; p < producers; ++p) {
        batch.emplace_back([&] {
            for (int i = 0; i < perProducer; ++i) {
                std::vector<int> payload(64, i); // the unit's allocation happens here
                gate.submitBatch([&, payload = std::move(payload)] {
                    if (running.fetch_add(1) != 0 || gate.stats().batches != static_cast<std::uint64_t>(ran.load()) + 1) {
                        overlap = true;
                    }
                    ran.fetch_add(payload.empty() ? 0 : 1);
                    running.fetch_sub(1);
                });
            }
        });
    }
    for (auto& thread : batch) { thread.join(); }
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    while (ran.load() < producers * perProducer && std::chrono::steady_clock::now() < deadline) { std::this_thread::yield(); }
    stop = true;
    render.join();
    completer.join();
    gate.batchDone();
    const auto stats = gate.stats();
    require(ran.load() == producers * perProducer, "not every unit ran: " + std::to_string(ran.load()));
    require(!overlap.load(), "a unit ran while another was in flight");
    require(stats.maxBatchesAheadOfFrame == 1, "a frame had more than one unit before it");
#ifndef NT_SANITIZED
    // Sanitized builds own the allocator, so the count runs in unsanitized builds only.
    require(counterWorks.load(), "the allocation counter does not count on the render thread");
#endif
    require(renderAllocations.load() == 0, "the render thread allocated for a unit: " + std::to_string(renderAllocations.load()));
}

void surfaceDescriptorValidation() {
    int dummyA = 1;
    int dummyB = 2;
    std::string err;

    require(SurfaceDescriptor::metal(&dummyA, 1920, 1080, true).validate(&err), "valid metal descriptor rejected: " + err);
    require(SurfaceDescriptor::win32(&dummyA, &dummyB, 1280, 720, false).validate(&err), "valid win32 descriptor rejected: " + err);
    require(SurfaceDescriptor::xlib(&dummyA, 42, 800, 600, true).validate(&err), "valid xlib descriptor rejected: " + err);
    require(SurfaceDescriptor::xcb(&dummyA, 7, 800, 600, false).validate(&err), "valid xcb descriptor rejected: " + err);
    require(SurfaceDescriptor::wayland(&dummyA, &dummyB, 1920, 1080, true).validate(&err), "valid wayland descriptor rejected: " + err);

    SurfaceDescriptor empty;
    require(!empty.validate(&err), "SurfaceKind::None should fail");
    require(!SurfaceDescriptor::metal(nullptr, 100, 100).validate(&err), "null metal layer should fail");
    require(!SurfaceDescriptor::win32(&dummyA, nullptr, 100, 100).validate(&err), "null HWND should fail");
    require(!SurfaceDescriptor::xlib(&dummyA, 0, 100, 100).validate(&err), "zero Xlib window should fail");
    require(!SurfaceDescriptor::xcb(&dummyA, 0, 100, 100).validate(&err), "zero XCB window should fail");
    require(!SurfaceDescriptor::wayland(&dummyA, nullptr, 100, 100).validate(&err), "null wl_surface should fail");
    require(!SurfaceDescriptor::metal(&dummyA, 0, 100).validate(&err), "zero width should fail");
    require(!SurfaceDescriptor::metal(&dummyA, 100, 0).validate(&err), "zero height should fail");

    auto badLatency = SurfaceDescriptor::metal(&dummyA, 100, 100);
    badLatency.desiredMaxFrameLatency = 0;
    require(!badLatency.validate(&err), "latency 0 should fail");
    badLatency.desiredMaxFrameLatency = 4;
    require(!badLatency.validate(&err), "latency 4 should fail");

    auto badTimeout = SurfaceDescriptor::wayland(&dummyA, &dummyB, 100, 100);
    badTimeout.acquireTimeout = std::chrono::milliseconds{0};
    require(!badTimeout.validate(&err), "non-positive acquireTimeout should fail");
}

void adaptiveScaleStepsDownAndRecovers() {
    AdaptiveScaleConfig cfg;
    cfg.enabled = true;
    cfg.missThreshold = 3;
    cfg.windowFrames = 10;
    cfg.recoverFrames = 15;
    AdaptiveScale s(cfg);
    require(s.scale() == 1.0, "initial scale must be 1.0");

    // Sporadic misses below threshold do not step down.
    require(!s.observeFrame(true), "1st miss should not step down");
    require(!s.observeFrame(false), "clean frame should not step down");
    require(!s.observeFrame(true), "2nd miss should not step down");
    for (int i = 0; i < 8; ++i) { require(!s.observeFrame(false), "clean frame should not change scale"); }
    require(s.scale() == 1.0 && s.stepDowns() == 0, "sporadic misses should not step down");

    // Sustained misses step 1.0 -> 0.75 -> 0.5.
    require(!s.observeFrame(true), "1st sustained miss should not step down yet");
    require(!s.observeFrame(true), "2nd sustained miss should not step down yet");
    require(s.observeFrame(true), "3rd miss in window should step down to 0.75");
    require(std::abs(s.scale() - 0.75) < 1e-9 && s.stepDowns() == 1, "expected scale 0.75");
    const auto sz75 = s.scaledSize(1920, 1080);
    require(sz75.first == 1440 && sz75.second == 810, "unexpected 0.75 scaled size");

    require(!s.observeFrame(true), "1st miss at 0.75 should not step down yet");
    require(!s.observeFrame(true), "2nd miss at 0.75 should not step down yet");
    require(s.observeFrame(true), "3rd miss at 0.75 should step down to 0.5");
    require(std::abs(s.scale() - 0.5) < 1e-9 && s.stepDowns() == 2, "expected scale 0.5");
    const auto sz50 = s.scaledSize(1, 1);
    require(sz50.first == 1 && sz50.second == 1, "scaled size must clamp to at least 1x1");

    // Further misses clamp at 0.5.
    for (int i = 0; i < 6; ++i) { require(!s.observeFrame(true), "scale should clamp at 0.5"); }
    require(std::abs(s.scale() - 0.5) < 1e-9 && s.stepDowns() == 2, "scale should clamp at 0.5");

    // Recover 0.5 -> 0.75 -> 1.0 after consecutive clean frames.
    for (int i = 0; i < 14; ++i) { require(!s.observeFrame(false), "should not step up before recoverFrames"); }
    require(s.observeFrame(false), "15th clean frame should step up to 0.75");
    require(std::abs(s.scale() - 0.75) < 1e-9 && s.stepUps() == 1, "expected recovery to 0.75");
    for (int i = 0; i < 14; ++i) { require(!s.observeFrame(false), "should not step up to 1.0 early"); }
    require(s.observeFrame(false), "next 15 clean frames should step up to 1.0");
    require(std::abs(s.scale() - 1.0) < 1e-9 && s.stepUps() == 2, "expected recovery to 1.0");

    // Disabled config never steps down.
    AdaptiveScaleConfig offCfg = cfg;
    offCfg.enabled = false;
    AdaptiveScale off(offCfg);
    for (int i = 0; i < 30; ++i) { require(!off.observeFrame(true), "disabled scale should never change"); }
    require(off.scale() == 1.0, "disabled AdaptiveScale must remain 1.0");
}

struct FakeBackendState {
    std::mutex mutex;
    std::deque<AcquireStatus> scriptedAcquires;
    std::deque<double> scriptedStepSeconds;
    std::uint32_t lastConfigWidth = 0;
    std::uint32_t lastConfigHeight = 0;
    int configureCount = 0;
    int unconfigureCount = 0;
    int acquireCount = 0;
    int renderCount = 0;
    int presentCount = 0;
    int abandonCount = 0;
    int failSubmits = 0; // the next renderAndSubmit calls that fail
    int surfaceChangedFrames = 0;
    double lastRenderScale = 1.0;
    double clockSeconds = 1.0;
    double defaultStepSeconds = 0.004;
    std::chrono::microseconds acquireSleep{500};
    std::atomic<std::uint64_t> pollCalls{0};
    std::atomic<bool> pollOnRenderThread{false};
    std::atomic<bool> deviceLost{false};
    std::string lostReason;
    std::thread::id renderThreadId;
    bool hasRenderThreadId = false;
    std::thread::id pollThreadId;
    bool hasPollThreadId = false;
};

// Thread affinity: configure/acquire/renderAndSubmit/present/unconfigure on
// RenderLoop's render thread; poll() on RenderLoop's prepare/poll thread.
class FakeRenderBackend final : public RenderTargetBackend {
public:
    explicit FakeRenderBackend(std::shared_ptr<FakeBackendState> state) : m_state(std::move(state)) {}

    bool configure(std::uint32_t width, std::uint32_t height, std::string*) override {
        const std::lock_guard lock(m_state->mutex);
        m_state->lastConfigWidth = width;
        m_state->lastConfigHeight = height;
        ++m_state->configureCount;
        return true;
    }

    AcquireStatus acquire(std::chrono::milliseconds) override {
        std::chrono::microseconds sleepFor{0};
        AcquireStatus status = AcquireStatus::Optimal;
        {
            const std::lock_guard lock(m_state->mutex);
            recordRenderThreadLocked();
            ++m_state->acquireCount;
            sleepFor = m_state->acquireSleep;
            double step = m_state->defaultStepSeconds;
            if (!m_state->scriptedStepSeconds.empty()) {
                step = m_state->scriptedStepSeconds.front();
                m_state->scriptedStepSeconds.pop_front();
            }
            m_state->clockSeconds += step;
            if (!m_state->scriptedAcquires.empty()) {
                status = m_state->scriptedAcquires.front();
                m_state->scriptedAcquires.pop_front();
            }
            if (status == AcquireStatus::DeviceLost) {
                m_state->deviceLost.store(true, std::memory_order_release);
                if (m_state->lostReason.empty()) { m_state->lostReason = "injected device lost"; }
            }
        }
        if (sleepFor.count() > 0) { std::this_thread::sleep_for(sleepFor); }
        return status;
    }

    bool renderAndSubmit(const RenderFrameContext& frame) override {
        const std::lock_guard lock(m_state->mutex);
        recordRenderThreadLocked();
        ++m_state->renderCount;
        m_state->lastRenderScale = frame.renderScale;
        if (frame.surfaceChanged) { ++m_state->surfaceChangedFrames; }
        if (m_state->failSubmits > 0) {
            --m_state->failSubmits;
            return false;
        }
        return true;
    }

    void abandonFrame() override {
        const std::lock_guard lock(m_state->mutex);
        recordRenderThreadLocked();
        ++m_state->abandonCount;
    }

    void present() override {
        const std::lock_guard lock(m_state->mutex);
        recordRenderThreadLocked();
        ++m_state->presentCount;
    }

    void unconfigure() override {
        const std::lock_guard lock(m_state->mutex);
        recordRenderThreadLocked();
        ++m_state->unconfigureCount;
    }

    void poll() override {
        m_state->pollCalls.fetch_add(1, std::memory_order_relaxed);
        const std::lock_guard lock(m_state->mutex);
        m_state->pollThreadId = std::this_thread::get_id();
        m_state->hasPollThreadId = true;
        if (m_state->hasRenderThreadId && m_state->pollThreadId == m_state->renderThreadId) {
            m_state->pollOnRenderThread.store(true, std::memory_order_release);
        }
    }

    bool deviceLost() const override { return m_state->deviceLost.load(std::memory_order_acquire); }

    std::string deviceLostReason() const override {
        const std::lock_guard lock(m_state->mutex);
        return m_state->lostReason;
    }

private:
    void recordRenderThreadLocked() {
        m_state->renderThreadId = std::this_thread::get_id();
        m_state->hasRenderThreadId = true;
    }

    std::shared_ptr<FakeBackendState> m_state;
};

template <typename Predicate>
bool waitUntil(Predicate&& pred, std::chrono::milliseconds timeout = std::chrono::milliseconds{3000}) {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    while (std::chrono::steady_clock::now() < deadline) {
        if (pred()) { return true; }
        std::this_thread::sleep_for(std::chrono::milliseconds{2});
    }
    return pred();
}

void renderLoopIdleResizeSurfaceLossAndPollThread() {
    auto state = std::make_shared<FakeBackendState>();
    state->defaultStepSeconds = 1.0 / 60.0;
    state->acquireSleep = std::chrono::microseconds{500};

    RenderLoopConfig cfg;
    cfg.modePeriodSeconds = 1.0 / 60.0;
    cfg.width = 640;
    cfg.height = 480;
    cfg.startPlaying = false;
    cfg.hasVolatilePass = false;
    cfg.pollInterval = std::chrono::microseconds{500};
    cfg.nowSeconds = [state] {
        const std::lock_guard lock(state->mutex);
        return state->clockSeconds;
    };

    std::string err;
    auto loop = RenderLoop::open(std::make_unique<FakeRenderBackend>(state), cfg, &err);
    require(loop != nullptr, "RenderLoop::open failed: " + err);

    // 1) Idle detection (design 9.4 / F51): open draws the initial frame once,
    // then paused + no volatile pass skips frames without calling acquire(),
    // while still draining queued batch units.
    require(waitUntil([&] { return loop->stats().idleSkips >= 5; }), "idle loop did not record idle skips");
    {
        const auto s = loop->stats();
        require(s.framesRendered == 1, "idle loop should render only the initial attach frame");
        const std::lock_guard lock(state->mutex);
        require(state->acquireCount == 1, "idle loop should not call acquire() while idle");
    }

    // Batch unit drains even while idle.
    std::atomic<int> idleBatchesRan{0};
    require(loop->submitBatch([&] {
        idleBatchesRan.fetch_add(1, std::memory_order_relaxed);
        // The render thread publishes stats after the unit returns, so a reader can see the unit run first.
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        loop->batchDone();
    }), "submitBatch rejected while idle");
    require(waitUntil([&] { return idleBatchesRan.load() == 1; }), "batch unit did not drain while idle");
    require(waitUntil([&] { return loop->stats().batchUnitsCompleted >= 1; }), "completed batch count did not advance while idle");

    // 2) Dirty single-frame render while paused, then back to idle.
    loop->markDirty();
    require(waitUntil([&] { return loop->stats().framesRendered >= 2; }), "markDirty did not render a frame");
    const std::uint64_t skipsAfterDirty = loop->stats().idleSkips;
    require(waitUntil([&] { return loop->stats().idleSkips > skipsAfterDirty + 2; }),
            "loop did not return to idle after dirty frame");
    require(loop->stats().framesRendered == 2, "paused dirty render drew more than one frame");

    // 3) Play with no volatile pass renders one frame and stays idle (F51).
    loop->play();
    require(waitUntil([&] { return loop->stats().framesRendered >= 3; }), "play() did not draw initial play frame");
    const std::uint64_t skipsAfterStaticPlay = loop->stats().idleSkips;
    require(waitUntil([&] { return loop->stats().idleSkips > skipsAfterStaticPlay + 2; }),
            "static graph (hasVolatilePass=false) should stay idle while playing");
    require(loop->stats().framesRendered == 3, "static graph should not re-render without changes");

    // 4) Enabling a volatile pass renders continuously and re-anchors cleanly (0 misses).
    loop->setHasVolatilePass(true);
    require(waitUntil([&] { return loop->stats().framesRendered >= 12; }), "volatile play did not render frames");
    require(loop->stats().missedRefreshes == 0, "resuming from idle should not count missed refreshes");

    // 5) Resize triggers reconfigure on render thread and marks surfaceChanged.
    loop->resizeSurface(1280, 720);
    require(waitUntil([&] {
        const std::lock_guard lock(state->mutex);
        return state->lastConfigWidth == 1280 && state->lastConfigHeight == 720 && state->surfaceChangedFrames >= 1;
    }), "resizeSurface did not reconfigure surface");
    require(loop->stats().surfaceReconfigures >= 1, "resize did not increment surfaceReconfigures");

    // 5) Surface loss (Outdated, Lost), Occluded, and Wayland Timeout (RT-R1).
    const std::uint64_t reconfigsBefore = loop->stats().surfaceReconfigures;
    {
        const std::lock_guard lock(state->mutex);
        state->scriptedAcquires.push_back(AcquireStatus::Outdated);
        state->scriptedAcquires.push_back(AcquireStatus::Lost);
        state->scriptedAcquires.push_back(AcquireStatus::Occluded);
        state->scriptedAcquires.push_back(AcquireStatus::Timeout);
        state->scriptedAcquires.push_back(AcquireStatus::Optimal);
    }
    require(waitUntil([&] {
        const auto s = loop->stats();
        return s.surfaceReconfigures >= reconfigsBefore + 2 && s.occludedFrames >= 1 && s.acquireTimeouts >= 1;
    }), "surface loss / occluded / timeout statuses were not handled");

    // 6) Prepare/poll thread invariant (design 9.2 rule 5).
    require(waitUntil([&] { return state->pollCalls.load() >= 5; }), "poll thread did not call poll()");
    require(!state->pollOnRenderThread.load(), "poll() ran on the render thread");
    {
        const std::lock_guard lock(state->mutex);
        require(state->hasRenderThreadId && state->hasPollThreadId && state->pollThreadId != state->renderThreadId,
                "poll thread and render thread must be distinct");
    }

    // 7) A failed submit returns the acquired target before the next acquire.
    int presentsBefore = 0;
    {
        const std::lock_guard lock(state->mutex);
        state->failSubmits = 1;
        presentsBefore = state->presentCount;
    }
    loop->markDirty();
    require(waitUntil([&] {
        const std::lock_guard lock(state->mutex);
        return state->abandonCount == 1 && state->presentCount > presentsBefore;
    }), "a failed submit did not abandon its frame before the next one");

    // 8) Detach surface (design section 7): unconfigures before returning.
    loop->detachSurface();
    require(loop->stats().detached, "detachSurface did not mark loop detached");
    {
        const std::lock_guard lock(state->mutex);
        require(state->unconfigureCount == 1, "detachSurface did not call unconfigure() before returning");
    }
}

void renderLoopAdaptiveScaleUnderMisses() {
    auto state = std::make_shared<FakeBackendState>();
    state->defaultStepSeconds = 1.0 / 60.0;
    state->acquireSleep = std::chrono::microseconds{200};

    // Prime 5 normal frames, then 4 missed refreshes (3x period jumps), then
    // 20 clean frames so adaptive scale steps down to 0.75 and recovers to 1.0.
    for (int i = 0; i < 5; ++i) { state->scriptedStepSeconds.push_back(1.0 / 60.0); }
    for (int i = 0; i < 4; ++i) { state->scriptedStepSeconds.push_back(3.0 / 60.0); }

    RenderLoopConfig cfg;
    cfg.modePeriodSeconds = 1.0 / 60.0;
    cfg.width = 1920;
    cfg.height = 1080;
    cfg.adaptiveScale.enabled = true;
    cfg.adaptiveScale.missThreshold = 3;
    cfg.adaptiveScale.windowFrames = 10;
    cfg.adaptiveScale.recoverFrames = 15;
    cfg.nowSeconds = [state] {
        const std::lock_guard lock(state->mutex);
        return state->clockSeconds;
    };

    std::string err;
    auto loop = RenderLoop::open(std::make_unique<FakeRenderBackend>(state), cfg, &err);
    require(loop != nullptr, "RenderLoop::open failed: " + err);

    require(waitUntil([&] {
        const auto s = loop->stats();
        return s.scaleStepDowns >= 1 && s.scaleStepUps >= 1 && std::abs(s.renderScale - 1.0) < 1e-9;
    }), "adaptive render scale did not step down and recover");
    require(loop->stats().missedRefreshes >= 6, "expected missed refreshes during injected stall");
    loop->detachSurface();
}

std::string minimalAudioPlan(std::uint64_t revision) {
    nlohmann::json plan = {
        {"schemaVersion", 1}, {"revision", revision},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
        {"params", nlohmann::json::array({
            {{"slot", 0}, {"node", "tone"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 220.0}},
            {{"slot", 1}, {"node", "tone"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.2}}})},
        {"slots", nlohmann::json::array()},
        {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
        {"render", {{"passes", nlohmann::json::array()}}},
        {"audio", {
            {"buffers", nlohmann::json::array({{{"id", 0}, {"channels", "stereo"}}})},
            {"nodes", nlohmann::json::array({{{"node", "tone"}, {"kernel", "oscillator"}, {"stateVersion", 1},
                {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {0, 1}}}})},
            {"sinks", nlohmann::json::array({{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00001401"}}})}}}};
    return plan.dump();
}

// Design section 17: GPU device loss stops rendering and reports the error,
// while the live audio session continues rendering without underruns.
void renderLoopDeviceLostIsolatesFromLiveAudio() {
    LiveConfig audioCfg;
    audioCfg.backend = nt::audio::PlaybackDevice::Backend::Null;
    audioCfg.sampleRate = 48000;
    audioCfg.periodFrames = 256;
    audioCfg.requestRealtimeClass = false;
    std::string err;
    auto audioSession = LiveSession::open(audioCfg, &err);
    require(audioSession != nullptr, "LiveSession::open(Null) failed: " + err);
    audioSession->update(minimalAudioPlan(1));
    require(audioSession->waitForRevision(1, std::chrono::milliseconds{2000}), "audio plan revision 1 did not publish");

    auto state = std::make_shared<FakeBackendState>();
    state->defaultStepSeconds = 1.0 / 60.0;
    state->acquireSleep = std::chrono::microseconds{500};

    std::atomic<int> deviceLostCallbacks{0};
    std::mutex lostMsgMutex;
    std::string callbackReason;

    RenderLoopConfig renderCfg;
    renderCfg.modePeriodSeconds = 1.0 / 60.0;
    renderCfg.width = 640;
    renderCfg.height = 360;
    renderCfg.predictAudioSeconds = [&audioSession](double) {
        const auto s = audioSession->stats();
        return static_cast<double>(s.streamFrame) / 48000.0;
    };
    renderCfg.onDeviceLost = [&](const std::string& reason) {
        {
            const std::lock_guard lock(lostMsgMutex);
            callbackReason = reason;
        }
        deviceLostCallbacks.fetch_add(1, std::memory_order_release);
    };

    auto loop = RenderLoop::open(std::make_unique<FakeRenderBackend>(state), renderCfg, &err);
    require(loop != nullptr, "RenderLoop::open failed: " + err);
    require(waitUntil([&] { return loop->stats().framesRendered >= 5; }), "render loop did not start");

    // Trigger GPU device loss.
    {
        const std::lock_guard lock(state->mutex);
        state->lostReason = "simulated GPU reset";
        state->scriptedAcquires.push_back(AcquireStatus::DeviceLost);
    }
    require(waitUntil([&] { return deviceLostCallbacks.load(std::memory_order_acquire) == 1 && loop->stats().deviceLost; }),
            "device lost callback or stats did not fire");
    require(loop->deviceLostReason().find("simulated GPU reset") != std::string::npos,
            "deviceLostReason did not propagate");
    {
        const std::lock_guard lock(lostMsgMutex);
        require(callbackReason.find("simulated GPU reset") != std::string::npos,
                "onDeviceLost callback received wrong reason");
    }

    // Picture stays stopped while audio continues advancing with 0 underruns.
    const std::uint64_t framesAfterLoss = loop->stats().framesRendered;
    const std::uint64_t audioQuantaBefore = audioSession->stats().quanta;
    std::this_thread::sleep_for(std::chrono::milliseconds{80});
    const auto audioAfter = audioSession->stats();
    require(loop->stats().framesRendered == framesAfterLoss, "render loop kept drawing after device loss");
    require(audioAfter.quanta > audioQuantaBefore + 5, "audio session stopped after GPU device loss");
    require(audioAfter.underruns == 0, "audio session suffered underruns during GPU device loss");
    loop->detachSurface();
}

void renderLoopSubmitGatePacingMatchesWp01() {
    auto state = std::make_shared<FakeBackendState>();
    state->defaultStepSeconds = 1.0 / 120.0;
    state->acquireSleep = std::chrono::microseconds{1000};

    RenderLoopConfig cfg;
    cfg.modePeriodSeconds = 1.0 / 120.0;
    cfg.width = 640;
    cfg.height = 360;
    cfg.submitGateCapacity = 8;

    std::string err;
    auto loop = RenderLoop::open(std::make_unique<FakeRenderBackend>(state), cfg, &err);
    require(loop != nullptr, "RenderLoop::open failed: " + err);

    constexpr int kBatches = 24;
    std::atomic<int> executed{0};
    std::thread batchWorker([&] {
        for (int i = 0; i < kBatches; ++i) {
            const bool accepted = loop->submitBatch([&] {
                executed.fetch_add(1, std::memory_order_relaxed);
                loop->batchDone();
            });
            require(accepted, "submitBatch rejected while loop running");
        }
    });
    batchWorker.join();
    // Stats are published after a unit returns, so wait for the published count too.
    require(waitUntil([&] {
        const auto published = loop->stats();
        return executed.load() == kBatches && published.framesRendered >= 24 && published.batchUnitsCompleted == kBatches;
    }), "batches did not drain under RenderLoop");
    const auto s = loop->stats();
    require(s.maxBatchesAheadOfFrame <= 1, "RenderLoop allowed more than 1 batch ahead of a frame");
    require(s.batchUnitsCompleted == kBatches, "unexpected completed batch count");
    loop->detachSurface();
}

} // namespace

// The render thread never destroys a batch unit, whichever thread reports it
// done: not when batchDone runs inside the frame's submit or inside the unit,
// and not when two units finish before any collect.
struct DestroyedOn {
    explicit DestroyedOn(std::atomic<std::thread::id>& where) : m_where(where) {}
    ~DestroyedOn() { m_where = std::this_thread::get_id(); }
    DestroyedOn(const DestroyedOn&) = delete;
    DestroyedOn& operator=(const DestroyedOn&) = delete;

private:
    std::atomic<std::thread::id>& m_where;
};

void gateFreesOffTheRenderThread() {
    SubmitGate gate(4);
    std::array<std::atomic<std::thread::id>, 3> where{};
    gate.submitBatch([token = std::make_shared<DestroyedOn>(where[0])] {});
    // This unit reports itself done before afterFrame stores it.
    gate.submitBatch([&gate, token = std::make_shared<DestroyedOn>(where[1])] { gate.batchDone(); });
    gate.submitBatch([token = std::make_shared<DestroyedOn>(where[2])] {});
    std::thread render([&] {
        // 1: the device reports the unit done inside the next frame's submit.
        gate.submitFrame([] {});
        gate.afterFrame();
        gate.submitFrame([&] { gate.batchDone(); });
        // 2: the unit finishes before afterFrame stores it.
        gate.afterFrame();
        // 3: a third unit finishes before any collect, on the render thread too.
        gate.submitFrame([] {});
        gate.afterFrame();
        gate.batchDone();
    });
    render.join();
    require(gate.stats().completed == 3, "three units completed");
    for (const auto& entry : where) {
        require(entry.load() == std::thread::id{}, "the render thread destroyed a batch unit");
    }
    require(gate.spentUnits() == 3, "finished units wait for a collect");
    require(gate.collectSpent() == 3 && gate.spentUnits() == 0, "the collect destroyed the spent units");
    for (const auto& entry : where) {
        require(entry.load() == std::this_thread::get_id(), "a spent unit was not destroyed by the collecting thread");
    }

    // Units that never ran are destroyed by discardQueued after the render thread stops.
    SubmitGate closing(4);
    std::atomic<std::thread::id> queued{};
    closing.submitBatch([token = std::make_shared<DestroyedOn>(queued)] {});
    closing.close();
    require(closing.discardQueued() == 1 && queued.load() == std::this_thread::get_id(), "a queued unit outlived discardQueued");
}

// RT-R1: a call that blocks (an occluded Wayland surface) times out, a late
// result is handed out by the next try, waitIdle discards a stale result, and
// dropping the helper while its call blocks returns at once. The late result
// of a dropped helper is discarded on the helper thread.
// After a device loss the render thread runs no more units. The gate must
// refuse new ones and destroy the queued ones, or a batch thread waits for
// room that never comes and a queued submitter never learns its unit is gone.
void renderLoopDeviceLossClosesTheGate() {
    auto state = std::make_shared<FakeBackendState>();
    RenderLoopConfig config;
    config.modePeriodSeconds = 1.0 / 60.0;
    config.width = 64;
    config.height = 64;
    config.submitGateCapacity = 2;
    std::string err;
    auto loop = RenderLoop::open(std::make_unique<FakeRenderBackend>(state), config, &err);
    require(loop != nullptr, "RenderLoop::open failed: " + err);

    // The first unit stays in flight (the device never reports it done), so
    // the second one stays queued.
    std::atomic<bool> firstRan{false};
    std::atomic<std::thread::id> queuedDestroyedOn{};
    require(loop->submitBatch([&firstRan] { firstRan.store(true, std::memory_order_release); }), "the first unit was refused");
    require(waitUntil([&] { return firstRan.load(std::memory_order_acquire); }), "the first unit never ran");
    require(loop->submitBatch([token = std::make_shared<DestroyedOn>(queuedDestroyedOn)] {}), "the second unit was refused");

    {
        const std::lock_guard lock(state->mutex);
        state->lostReason = "simulated GPU reset";
    }
    state->deviceLost.store(true, std::memory_order_release);
    require(waitUntil([&] { const auto stats = loop->stats(); return stats.deviceLost && stats.detached; }),
            "the render thread did not stop on device loss");

    SubmitGate::Unit late = [] {};
    require(!loop->trySubmitBatch(late), "the gate took a unit after the render thread stopped");
    require(!loop->submitBatch([] {}), "a blocking submit was accepted after the render thread stopped");
    require(waitUntil([&] { return queuedDestroyedOn.load() != std::thread::id{}; }),
            "a unit queued before the device loss was never destroyed");
    {
        const std::lock_guard lock(state->mutex);
        require(state->hasRenderThreadId && queuedDestroyedOn.load() != state->renderThreadId,
                "the render thread destroyed a batch unit");
    }
    loop->detachSurface();
}

void boundedCallNeverWaitsForABlockedCall() {
    struct Gate {
        std::mutex mutex;
        std::condition_variable cv;
        bool open = false;
        void wait() {
            std::unique_lock lock(mutex);
            cv.wait(lock, [this] { return open; });
            open = false;
        }
        void release() {
            {
                const std::lock_guard lock(mutex);
                open = true;
            }
            cv.notify_all();
        }
    };
    auto gate = std::make_shared<Gate>();
    auto discarded = std::make_shared<std::atomic<int>>(0);
    auto calls = std::make_shared<std::atomic<int>>(0);
    auto owned = std::make_unique<BoundedCall<int>>([gate, calls] { gate->wait(); return ++*calls; },
                                                    [discarded](int&) { ++*discarded; });
    auto& call = *owned;
    int out = 0;
    require(!call.tryRun(std::chrono::milliseconds{20}, out) && call.busy(), "a blocked call did not time out");
    gate->release();
    require(waitUntil([&] { return !call.busy(); }), "the released call did not return");
    require(call.tryRun(std::chrono::milliseconds{0}, out) && out == 1, "the late result was not handed out");
    gate->release();
    require(call.tryRun(std::chrono::milliseconds{1000}, out) && out == 2, "a second call did not run");
    // A result nobody took is discarded by waitIdle.
    require(!call.tryRun(std::chrono::milliseconds{5}, out), "a blocked call returned");
    gate->release();
    require(call.waitIdle(std::chrono::milliseconds{1000}) && discarded->load() == 1, "waitIdle kept a stale result");
    // Dropping the helper while its call blocks returns at once.
    require(!call.tryRun(std::chrono::milliseconds{5}, out) && call.busy(), "a blocked call returned");
    const auto dropping = std::chrono::steady_clock::now();
    owned.reset();
    require(std::chrono::steady_clock::now() - dropping < std::chrono::milliseconds{50}, "dropping the helper waited");
    gate->release();
    require(waitUntil([&] { return discarded->load() == 2; }), "the late result of a dropped helper was not discarded");
}

int main() {
    try {
        visualClockFollowsDriftingAudio();
        gateKeepsOneBatchAhead();
        gateUnderThreads();
        gateFreesOffTheRenderThread();
        boundedCallNeverWaitsForABlockedCall();
        surfaceDescriptorValidation();
        adaptiveScaleStepsDownAndRecovers();
        renderLoopIdleResizeSurfaceLossAndPollThread();
        renderLoopAdaptiveScaleUnderMisses();
        renderLoopDeviceLostIsolatesFromLiveAudio();
        renderLoopDeviceLossClosesTheGate();
        renderLoopSubmitGatePacingMatchesWp01();
    } catch (const std::exception& error) {
        std::cerr << "FAIL: " << error.what() << '\n';
        return 1;
    }
    std::cout << "realtime render loop tests passed\n";
    return 0;
}
