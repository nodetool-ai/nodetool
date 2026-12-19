#include "nodetool/realtime/analysis.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/offline.h"
#include "nodetool/realtime/plan.h"
#include "nodetool/realtime/render.h"
#include "nodetool/realtime/render_loop.h"
#include "nodetool/realtime/signal_history.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {
using namespace nt::realtime;
using namespace std::chrono_literals;

constexpr double kPi = 3.14159265358979323846;

void require(bool condition, const char* message) {
    if (!condition) { throw std::runtime_error(message); }
}

std::vector<float> makeSineStereo(double freqHz, double amplitude, unsigned sampleRate,
                                  std::uint64_t startFrame, unsigned frames) {
    std::vector<float> planar(static_cast<std::size_t>(frames) * 2u, 0.0f);
    for (unsigned i = 0; i < frames; ++i) {
        const double t = static_cast<double>(startFrame + i) / static_cast<double>(sampleRate);
        const float s = static_cast<float>(amplitude * std::sin(2.0 * kPi * freqHz * t));
        planar[i] = s;
        planar[frames + i] = s;
    }
    return planar;
}

void testTapRingZeroAllocAndDrop() {
#ifndef NT_SANITIZED
    require(nt::testing::countsAnAllocation(), "Allocation counter positive control failed");
#endif

    TapRing ring(4);
    require(ring.capacity() == 4, "TapRing capacity mismatch");
    const auto pcm = makeSineStereo(440.0, 0.5, 48000, 0, 128);

    // Zero allocations during normal pushes AND full-ring drops on audio thread.
#ifndef NT_SANITIZED
    nt::testing::allocations = 0;
    nt::testing::countAllocations = true;
#endif
    for (std::uint64_t q = 0; q < 4; ++q) {
        require(ring.tryPush(q * 128, pcm, 128, 2), "Expected push into available TapRing slot to succeed");
    }
    // Ring is now full: next two pushes must drop and increment droppedQuanta without allocating.
    require(!ring.tryPush(4ull * 128ull, pcm, 128, 2), "Full TapRing must drop quantum");
    require(!ring.tryPush(5ull * 128ull, pcm, 128, 2), "Full TapRing must drop second quantum");
#ifndef NT_SANITIZED
    nt::testing::countAllocations = false;
    require(nt::testing::allocations == 0, "TapRing::tryPush allocated on audio thread");
#endif

    require(ring.pushedQuanta() == 4, "Unexpected pushedQuanta count");
    require(ring.droppedQuanta() == 2, "Full TapRing did not increment droppedQuanta");

    TapQuantum popped{};
    for (std::uint64_t q = 0; q < 4; ++q) {
        require(ring.tryPop(popped), "Expected queued TapQuantum");
        require(popped.streamFrame == q * 128 && popped.frames == 128 && popped.channels == 2,
                "Popped TapQuantum metadata mismatch");
        require(std::abs(popped.pcm[10] - pcm[10]) < 1e-6f, "Popped TapQuantum PCM mismatch");
    }
    require(!ring.tryPop(popped), "Drained TapRing should be empty");
    require(ring.poppedQuanta() == 4, "Unexpected poppedQuanta count");
}

void testSignalHistoryD7hLateAndStale() {
    constexpr std::uint32_t sampleRate = 48000;
    constexpr std::uint32_t windowSize = 128;
    constexpr std::uint32_t hopSize = 128;
    SignalHistory history(windowSize, hopSize, 1);
    SignalReadState state{};

    // Before first window ends (audibleFrame < windowSize): not late, returns 0.
    auto r0 = history.readAt(0, sampleRate, state);
    require(!r0.late && !r0.stale && !r0.hasValue && r0.lanes[0] == 0.0,
            "Frame 0 before first window should not be late or stale");

    // Write entries at frames 128, 256, 384, 512.
    history.writeScalar(128, 0.1);
    history.writeScalar(256, 0.2);
    history.writeScalar(384, 0.3);
    history.writeScalar(512, 0.4);

    // Lookup at audibleFrame = 300: must pick 256 (never extrapolate to 384!).
    auto r1 = history.readAt(300, sampleRate, state);
    require(r1.hasValue && r1.streamFrame == 256 && std::abs(r1.lanes[0] - 0.2) < 1e-12,
            "Lookup must return newest entry at or before audible time without extrapolating");
    require(!r1.late && !r1.stale, "Timely lookup should not be late or stale");

    // Lookup at audibleFrame = 512: exact match 512 -> 0.4.
    auto r2 = history.readAt(512, sampleRate, state);
    require(r2.hasValue && r2.streamFrame == 512 && std::abs(r2.lanes[0] - 0.4) < 1e-12,
            "Exact timestamp lookup mismatch");
    require(!r2.late && !r2.stale, "Exact lookup should not be late or stale");

    // Delayed analysis entry: audibleFrame = 700 expects frame 640, but newest is 512.
    // Must hold previous entry (0.4), increment lateReads, and NOT be stale (< 100 ms).
    auto rLate = history.readAt(700, sampleRate, state);
    require(rLate.hasValue && rLate.streamFrame == 512 && std::abs(rLate.lanes[0] - 0.4) < 1e-12,
            "Delayed analysis read must hold previous entry");
    require(rLate.late && !rLate.stale, "Delayed entry (<100ms) must be late and not stale");
    require(history.stats().lateReads == 1 && history.stats().staleReads == 0,
            "Expected lateReads=1, staleReads=0 after delayed read");

    // Negative control: once the timely entry 640 arrives, reading 700 is NOT late.
    history.writeScalar(640, 0.65);
    auto rRecovered = history.readAt(700, sampleRate, state);
    require(rRecovered.hasValue && rRecovered.streamFrame == 640 && std::abs(rRecovered.lanes[0] - 0.65) < 1e-12,
            "Recovered lookup must observe newly arrived entry");
    require(!rRecovered.late && !rRecovered.stale, "Recovered lookup must not be late or stale");

    // Stale threshold: 100 ms at 48 kHz is 4800 frames.
    // At 640 + 4800 = 5440 (exactly 100 ms): not stale yet.
    auto rAt100ms = history.readAt(640 + 4800, sampleRate, state);
    require(!rAt100ms.stale && std::abs(rAt100ms.lanes[0] - 0.65) < 1e-12,
            "Entry at exactly 100 ms should not be stale");
    // At 640 + 4801 = 5441 (> 100 ms): stale read, holds entry 0.65.
    auto rStale = history.readAt(640 + 4801, sampleRate, state);
    require(rStale.hasValue && rStale.streamFrame == 640 && std::abs(rStale.lanes[0] - 0.65) < 1e-12,
            "Stale read must hold entry");
    require(rStale.stale, "Entry >100 ms old must set stale=true");
    require(history.stats().staleReads == 1, "Expected staleReads=1 for >100 ms entry");

    // Future-only history: never extrapolate into future entries.
    SignalHistory futureOnly(128, 128, 1);
    SignalReadState futureState{};
    futureOnly.writeScalar(1024, 0.99);
    auto rFuture = futureOnly.readAt(512, sampleRate, futureState);
    require(!rFuture.hasValue && rFuture.lanes[0] == 0.0 && rFuture.late,
            "Future-only history must not extrapolate and must count late read");

    // Non-hop-aligned start after live plan swap (windowSize=512, hopSize=256):
    // emissions starting at streamFrame=12928 finish at 13440, 13696, ...
    // Reading between hops (13568) must NOT fire a false late read; missing hop
    // 13696 when reading at 13700 MUST fire a late read.
    SignalHistory swapped(512, 256, 1);
    SignalReadState swappedState{};
    swapped.writeScalar(13440, 0.42);
    auto rBetween = swapped.readAt(13568, sampleRate, swappedState);
    require(rBetween.hasValue && rBetween.streamFrame == 13440 && !rBetween.late && !rBetween.stale,
            "Non-hop-aligned swap read between hops must not trigger false late read");
    auto rMissedHop = swapped.readAt(13700, sampleRate, swappedState);
    require(rMissedHop.hasValue && rMissedHop.streamFrame == 13440 && rMissedHop.late && !rMissedHop.stale,
            "Missed hop after non-hop-aligned swap must count late read");
    swapped.writeScalar(13696, 0.55);
    auto rCaughtUp = swapped.readAt(13700, sampleRate, swappedState);
    require(rCaughtUp.hasValue && rCaughtUp.streamFrame == 13696 && !rCaughtUp.late && !rCaughtUp.stale,
            "Caught-up non-hop-aligned read must not be late");
}

void testAnalysisProcessorAlgorithmsAndZeroAlloc() {
    constexpr std::uint32_t sampleRate = 48000;
    const std::array<AnalysisSpec, 5> specs{{
        {0, "lvl_rms", 0, AnalysisKind::Level, 256, 128, LevelMode::Rms, 0, 24000, 0.15, 0.0, 0, 1, {}, 0},
        {1, "lvl_peak", 0, AnalysisKind::Level, 256, 128, LevelMode::Peak, 0, 24000, 0.15, 0.0, 0, 1, {}, 0},
        {2, "spec_1k", 0, AnalysisKind::Spectrum, 1024, 128, LevelMode::Rms, 700.0, 1300.0, 0.15, 0.0, 0, 1, {}, 0},
        {3, "spec_5k", 0, AnalysisKind::Spectrum, 1024, 128, LevelMode::Rms, 4500.0, 5500.0, 0.15, 0.0, 0, 1, {}, 0},
        {4, "onset", 0, AnalysisKind::Onset, 1024, 128, LevelMode::Rms, 0, 24000, 0.2, 0.0, 0, 1, {}, 0},
    }};
    auto prepared = AnalysisProcessor::prepare(sampleRate, 2, specs);
    require(prepared.processor && prepared.signals && !prepared.error, "AnalysisProcessor::prepare failed");

    // Feed 12 quanta of silence (1536 frames) -> all outputs 0, no onset.
    std::vector<float> silence(256, 0.0f);
    for (std::uint64_t q = 0; q < 12; ++q) {
        prepared.processor->processQuantum(0, q * 128, silence, 128, 2);
    }
    SignalReadState s{};
    require(prepared.signals->get(0)->readAt(1536, sampleRate, s).lanes[0] == 0.0, "Silence RMS must be 0");
    require(prepared.signals->get(4)->readAt(1536, sampleRate, s).lanes[0] == 0.0, "Silence onset must be 0");

    // Feed 20 quanta of 1000 Hz sine (amplitude 0.8) while auditing zero allocations.
    std::vector<std::vector<float>> blocks;
    for (std::uint64_t q = 12; q < 32; ++q) {
        blocks.push_back(makeSineStereo(1000.0, 0.8, sampleRate, q * 128, 128));
    }
#ifndef NT_SANITIZED
    nt::testing::allocations = 0;
    nt::testing::countAllocations = true;
#endif
    for (std::uint64_t i = 0; i < blocks.size(); ++i) {
        const std::uint64_t q = 12 + i;
        prepared.processor->processQuantum(0, q * 128, blocks[i], 128, 2);
    }
#ifndef NT_SANITIZED
    nt::testing::countAllocations = false;
    require(nt::testing::allocations == 0, "AnalysisProcessor::processQuantum allocated heap memory");
#endif

    const std::uint64_t endFrame = 32ull * 128ull; // 4096
    // Level RMS ~ 0.8 / sqrt(2) = 0.5657, Peak ~ 0.8.
    SignalReadState sRms{}, sPeak{}, s1k{}, s5k{}, sOnset{};
    const auto rRms = prepared.signals->get(0)->readAt(endFrame, sampleRate, sRms);
    const auto rPeak = prepared.signals->get(1)->readAt(endFrame, sampleRate, sPeak);
    require(rRms.streamFrame == endFrame && std::abs(rRms.lanes[0] - 0.8 / std::sqrt(2.0)) < 0.03,
            "RMS level mismatch for 1 kHz sine");
    require(rPeak.streamFrame == endFrame && std::abs(rPeak.lanes[0] - 0.8) < 0.02,
            "Peak level mismatch for 1 kHz sine");

    // Spectrum: 1 kHz band must carry energy (~0.5657), 5 kHz band must be near 0.
    const auto r1k = prepared.signals->get(2)->readAt(endFrame, sampleRate, s1k);
    const auto r5k = prepared.signals->get(3)->readAt(endFrame, sampleRate, s5k);
    require(r1k.lanes[0] > 0.45 && r1k.lanes[0] < 0.65, "1 kHz spectrum band energy out of range");
    require(r5k.lanes[0] < 0.02, "5 kHz spectrum band should be near zero for 1 kHz sine");

    // Onset: must have fired (1.0) on transition from silence -> 1 kHz tone, then settled to 0.0.
    // Reuse sOnset sequentially (SignalMode::Pulse consumes intervals per reader state).
    bool sawOnset = false;
    for (std::uint64_t q = 13; q <= 22; ++q) {
        if (prepared.signals->get(4)->readAt(q * 128, sampleRate, sOnset, true).lanes[0] > 0.5) {
            sawOnset = true;
        }
    }
    require(sawOnset, "Expected onset detection trigger at silence->tone transition");
    const auto rSteadyOnset = prepared.signals->get(4)->readAt(endFrame, sampleRate, sOnset, true);
    require(rSteadyOnset.lanes[0] == 0.0, "Steady-state tone should not keep triggering onset");

    // Negative control: switch to 5000 Hz sine -> 5 kHz band rises, 1 kHz band drops.
    for (std::uint64_t q = 32; q < 52; ++q) {
        const auto pcm5k = makeSineStereo(5000.0, 0.8, sampleRate, q * 128, 128);
        prepared.processor->processQuantum(0, q * 128, pcm5k, 128, 2);
    }
    const std::uint64_t end5k = 52ull * 128ull;
    const auto r1kAfter = prepared.signals->get(2)->readAt(end5k, sampleRate, s1k);
    const auto r5kAfter = prepared.signals->get(3)->readAt(end5k, sampleRate, s5k);
    require(r5kAfter.lanes[0] > 0.45 && r1kAfter.lanes[0] < 0.02,
            "Spectrum negative control: 5 kHz tone must flip band energies");
}

void testPlanLoaderAndControlExecutorSignalRead() {
    Registry registry;
    registerControlOperations(registry);
    registerAudioKernels(registry);

    Plan plan = {
        {"schemaVersion", 1},
        {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}}
        }},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 2},
            {"ops", {
                {{"node", "lvl"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {0}}},
                {{"node", "gain"}, {"op", "constant"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {2.0}}}
            }},
            {"stateful", Plan::array()}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {
                {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}},
                {{"node", "lvl"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}
            }}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "lvl"}, {"tap", 1}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}, {"mode", "rms"}}
        }}
    };

    auto loaded = loadPlan(plan.dump(), registry);
    require(loaded.plan && !loaded.error, "Valid analysis plan rejected by loadPlan");

    // Negative loader checks.
    {
        auto badDomain = plan;
        badDomain["control"]["ops"][0]["domain"] = "audio";
        auto res = loadPlan(badDomain.dump(), registry);
        require(!res.plan && res.error && res.error->reason == "signal_domain",
                "signal.read in audio domain must be rejected");
    }
    {
        auto badSignal = plan;
        badSignal["control"]["ops"][0]["values"] = {99};
        auto res = loadPlan(badSignal.dump(), registry);
        require(!res.plan && res.error && res.error->reason == "missing_signal",
                "Undeclared signal id must be rejected");
    }
    {
        auto badTap = plan;
        badTap["analysis"][0]["tap"] = 0; // index 0 is kind="device", not "tap"
        auto res = loadPlan(badTap.dump(), registry);
        require(!res.plan && res.error && res.error->reason == "analysis_tap",
                "Analysis referencing device sink instead of tap sink must be rejected");
    }

    // ControlExecutor tick with SignalHistoryBank: timely, late, and stale.
    auto exec = ControlExecutor::prepare(*loaded.plan, ControlDomain::render);
    require(exec.executor && !exec.error, "ControlExecutor::prepare failed for signal.read");

    SignalHistoryBank bank;
    auto& hist = bank.create(0, 128, 128, 1);
    hist.writeScalar(128, 0.35);

    auto t1 = exec.executor->tick({128.0 / 48000.0, 0.0, 0.0, 2.0, 1, 4, 4}, &bank);
    require(t1.accepted && t1.lateReads == 0 && t1.staleReads == 0, "Timely signal.read tick failed");
    require(std::abs(exec.executor->registers()[0].lanes[0] - 0.35) < 1e-12, "Timely signal.read value mismatch");

    // Delayed tick at frame 512 (entry 512 missing, newest is 128 -> 384 frames = 8 ms old): late, not stale, holds 0.35.
    auto tLate = exec.executor->tick({512.0 / 48000.0, 0.0, 0.0, 2.0, 2, 4, 4}, &bank);
    require(tLate.accepted && tLate.lateReads == 1 && tLate.staleReads == 0,
            "Delayed signal.read tick must report lateReads=1, staleReads=0");
    require(std::abs(exec.executor->registers()[0].lanes[0] - 0.35) < 1e-12,
            "Delayed signal.read must hold previous entry");

    // Stale tick at 128 + 5000 = 5128 frames (104.2 ms old): stale, holds 0.35.
    auto tStale = exec.executor->tick({5128.0 / 48000.0, 0.0, 0.0, 2.0, 3, 4, 4}, &bank);
    require(tStale.accepted && tStale.staleReads == 1,
            "Stale (>100ms) signal.read tick must report staleReads=1");
    require(std::abs(exec.executor->registers()[0].lanes[0] - 0.35) < 1e-12,
            "Stale signal.read must hold previous entry");

    // RenderSchedule::prepare must accept valid signal.read + analysis and fail
    // closed on undeclared signalId, invalid values, audio domain, bad tap, and
    // renderConstant targeting a signal.read register.
    Registry renderReg;
    renderReg.modules["test.solid@1"] = ModuleDefinition{{}, 1, false, "premultiplied", true};
    auto renderPlan = plan;
    renderPlan["render"]["passes"] = {{
        {"node", "solid"},
        {"module", "test.solid@1"},
        {"inputs", Plan::object()},
        {"uniforms", {0}},
        {"retention", "volatile"},
        {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "srgb"}, {"alpha", "premultiplied"}}}
    }};
    renderPlan["render"]["present"] = {{"source", "solid"}, {"colorSpace", "srgb"}};
    {
        auto okSched = RenderSchedule::prepare(renderPlan, renderReg);
        require(okSched.schedule && !okSched.error, "RenderSchedule::prepare rejected valid analysis plan");
    }
    {
        auto badId = renderPlan;
        badId["control"]["ops"][0]["values"] = {99};
        auto res = RenderSchedule::prepare(badId, renderReg);
        require(!res.schedule && res.error && res.error->reason == "missing_signal",
                "RenderSchedule::prepare must reject undeclared signalId");
    }
    {
        auto badWidth = renderPlan;
        badWidth["control"]["ops"][0]["values"] = {0, -2};
        auto res = RenderSchedule::prepare(badWidth, renderReg);
        require(!res.schedule && res.error && res.error->reason == "control_values",
                "RenderSchedule::prepare must reject negative/invalid signal.read width");
    }
    {
        auto emptyVals = renderPlan;
        emptyVals["control"]["ops"][0]["values"] = Plan::array();
        auto res = RenderSchedule::prepare(emptyVals, renderReg);
        require(!res.schedule && res.error && res.error->reason == "control_values",
                "RenderSchedule::prepare must reject empty signal.read values");
    }
    {
        auto badDomain = renderPlan;
        badDomain["control"]["ops"][0]["domain"] = "audio";
        auto res = RenderSchedule::prepare(badDomain, renderReg);
        require(!res.schedule && res.error && res.error->reason == "signal_domain",
                "RenderSchedule::prepare must reject audio-domain signal.read");
    }
    {
        auto badTap = renderPlan;
        badTap["analysis"][0]["tap"] = 0; // device sink, not tap
        auto res = RenderSchedule::prepare(badTap, renderReg);
        require(!res.schedule && res.error && res.error->reason == "analysis_tap",
                "RenderSchedule::prepare must reject non-tap analysis sink");
    }
    {
        auto badConstParam = renderPlan;
        badConstParam["params"].push_back({
            {"slot", 2},
            {"node", "lvl"},
            {"field", "level"},
            {"smooth", "none"},
            {"sync", "immediate"},
            {"value", 0.5},
            {"renderConstant", 0}
        });
        auto res = RenderSchedule::prepare(badConstParam, renderReg);
        require(!res.schedule && res.error && res.error->reason == "register",
                "RenderSchedule::prepare must reject renderConstant targeting a signal.read register");
    }
}

void testLiveSessionTapZeroAllocAndAnalysisThread() {
    struct AudioHookState {
        std::atomic<std::uint64_t> quanta{0};
        std::atomic<std::uint64_t> allocs{0};
    } hookState;

    LiveAudioThreadHooks hooks{};
    hooks.user = &hookState;
    hooks.loopEnter = [](void*) {
#ifndef NT_SANITIZED
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
    };
    hooks.quantumStart = [](void* user, std::uint64_t) {
        auto& st = *static_cast<AudioHookState*>(user);
        st.quanta.fetch_add(1, std::memory_order_relaxed);
    };
    hooks.loopExit = [](void* user) {
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        auto& st = *static_cast<AudioHookState*>(user);
        st.allocs.store(nt::testing::allocations, std::memory_order_release);
#else
        (void)user;
#endif
    };

    LiveConfig config;
    config.sampleRate = 48000;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error, hooks);
    require(session != nullptr, "LiveSession::open failed");

    // Post-filter audio (500 Hz sine -> 1500 Hz lowpass) -> device sink + tap sink -> Level & Spectrum.
    const Plan plan = {
        {"schemaVersion", 1},
        {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 7}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 500}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.8}},
            {{"slot", 2}, {"node", "lp"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1500}},
            {{"slot", 3}, {"node", "lp"}, {"field", "q"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.7071}},
            {{"slot", 4}, {"node", "lp"}, {"field", "gain_db"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0}}
        }},
        {"slots", Plan::array()},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}, {{"id", 1}, {"channels", "stereo"}}}},
            {"nodes", {
                {{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}},
                {{"node", "lp"}, {"kernel", "biquad.lowpass"}, {"stateVersion", 1}, {"in", {{{"node", "osc"}, {"output", 0}}}}, {"out", {1}}, {"params", {2, 3, 4}}}
            }},
            {"sinks", {
                {{"node", "out"}, {"buffer", 1}, {"kind", "device"}, {"subgraphHash", "1234abcd"}},
                {{"node", "lvl"}, {"buffer", 1}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}
            }}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "lvl"}, {"tap", 1}, {"kind", "level"}, {"windowSize", 256}, {"hopSize", 128}, {"mode", "rms"}},
            {{"id", 1}, {"node", "spec"}, {"tap", 1}, {"kind", "spectrum"}, {"windowSize", 1024}, {"hopSize", 128}, {"bandLowHz", 300}, {"bandHighHz", 700}}
        }}
    };

    session->update(plan.dump());
    require(session->waitForRevision(1, 3000ms), "LiveSession did not take analysis plan");

    // Wait for analysis thread to produce entries from tap quanta.
    const auto deadline = std::chrono::steady_clock::now() + 3000ms;
    while (std::chrono::steady_clock::now() < deadline) {
        const auto s = session->stats();
        if (s.tapQuantaWritten >= 16 && s.analysisEntriesWritten >= 10) { break; }
        std::this_thread::sleep_for(5ms);
    }
    const auto liveStats = session->stats();
    require(liveStats.tapQuantaWritten >= 16, "LiveSession did not push tap quanta");
    require(liveStats.tapQuantaDropped == 0, "Unexpected tap drops under light load");
    require(liveStats.analysisEntriesWritten >= 10, "AnalysisThread did not write signal history entries");

    const auto bank = session->signalHistory();
    require(bank != nullptr && bank->get(0) != nullptr && bank->get(1) != nullptr,
            "LiveSession signalHistory bank missing expected channels");
    SignalReadState sLvl{}, sSpec{};
    const auto rLvl = bank->get(0)->readAt(liveStats.streamFrame, 48000, sLvl, false);
    const auto rSpec = bank->get(1)->readAt(liveStats.streamFrame, 48000, sSpec, false);
    require(rLvl.hasValue && rLvl.lanes[0] > 0.35 && rLvl.lanes[0] < 0.7,
            "Live post-filter RMS level out of expected range");
    require(rSpec.hasValue && rSpec.lanes[0] > 0.35 && rSpec.lanes[0] < 0.7,
            "Live 500 Hz spectrum band energy out of expected range");

    session.reset();
    require(hookState.quanta.load(std::memory_order_acquire) > 0, "Audio thread rendered no quanta");
    require(hookState.allocs.load(std::memory_order_acquire) == 0,
            "Audio render thread allocated while pushing tap quanta");
}

// A1/S1: LiveSession must accept compiled mixed audio+render+analysis plans (like offline-tap.json).
void testLiveSessionCompiledMixedPlanA1() {
    std::ifstream stream(std::filesystem::path(NT_FIXTURES) / "offline-tap.json", std::ios::binary);
    require(bool(stream), "A1: missing offline-tap.json fixture");
    const std::string json{std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>()};

    LiveConfig config;
    config.sampleRate = 48000;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error);
    require(session != nullptr, "A1: LiveSession::open failed");

    session->update(json);
    const bool accepted = session->waitForRevision(1, 2000ms);
    const auto rej = session->lastRejection();
    require(accepted && !rej.has_value(),
            rej ? ("A1: LiveSession rejected mixed plan: " + rej->node + "/" + rej->reason + ": " + rej->detail).c_str()
                : "A1: LiveSession timed out on compiled mixed plan");
}

// A4/S3: Unrelated plan update must preserve unchanged 4096-sample FFT analysis state across swaps.
void testUnrelatedSwapPreservesAnalysisStateA4() {
    LiveConfig config;
    config.sampleRate = 48000;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error);
    require(session != nullptr, "A4: LiveSession::open failed");

    Plan plan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 7}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 500}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.8}}
        }},
        {"slots", Plan::array()},
        {"control", {{"registers", 1}, {"ops", {
            {{"node", "unrelated"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}}
        }}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {
                {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}},
                {{"node", "spec"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}
            }}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "spec"}, {"tap", 1}, {"kind", "spectrum"}, {"windowSize", 4096}, {"hopSize", 128}, {"bandLowHz", 300}, {"bandHighHz", 700}}
        }}
    };
    session->update(plan.dump());
    require(session->waitForRevision(1, 3000ms), "A4: rev 1 not applied");
    const auto dl1 = std::chrono::steady_clock::now() + 3000ms;
    while (std::chrono::steady_clock::now() < dl1) {
        if (const auto b = session->signalHistory(); b && b->get(0) && b->get(0)->stats().writes >= 3) { break; }
        std::this_thread::sleep_for(5ms);
    }
    const auto bank1 = session->signalHistory();
    require(bank1 && bank1->get(0) && bank1->get(0)->stats().writes >= 3, "A4: rev 1 produced no 4096-FFT entries");
    const auto* histBefore = bank1->get(0);

    // Unrelated render constant change -> revision 2.
    const auto writesBefore = histBefore->stats().writes;
    plan["revision"] = 2;
    plan["control"]["ops"][0]["values"] = {2.0};
    session->update(plan.dump());
    require(session->waitForRevision(2, 3000ms), "A4: rev 2 not applied");
    // SC11: Wait for AnalysisThread to actually activate revision 2 (distinct bank)
    // and continue writing entries on the preserved 4096-FFT channel without reset.
    const auto dl2 = std::chrono::steady_clock::now() + 3000ms;
    while (std::chrono::steady_clock::now() < dl2) {
        const auto b = session->signalHistory();
        if (session->activeAnalysisRevision() == 2 && b && b.get() != bank1.get() &&
            b->get(0) == histBefore && histBefore->stats().writes > writesBefore + 2) {
            break;
        }
        std::this_thread::sleep_for(5ms);
    }
    const auto bank2 = session->signalHistory();
    require(session->activeAnalysisRevision() == 2, "SC11/A4: AnalysisThread did not activate rev 2");
    require(bank2 && bank2.get() != bank1.get(), "SC11/A4: rev 2 must activate a distinct SignalHistoryBank");
    require(bank2->get(0) == histBefore,
            "A4: unrelated swap destroyed and recreated unchanged 4096-FFT SignalHistory instead of preserving state");
    require(histBefore->stats().writes > writesBefore + 2,
            "SC11/A4: preserved 4096-FFT channel did not continue writing entries after rev 2 swap");
    require(session->stats().linkedAnalysisStates >= 1,
            "A4: expected linkedAnalysisStates >= 1 after unrelated swap");
}

// A2/S2: Live RenderLoop consumes LiveSession::signalHistoryForRevision at predicted audible
// time, delivers evaluated controlRegisters to the render backend, and reports late/stale stats.
void testLiveRenderLoopConsumesSignalHistoryA2() {
    std::ifstream stream(std::filesystem::path(NT_FIXTURES) / "offline-tap.json", std::ios::binary);
    require(bool(stream), "A2: missing offline-tap.json fixture");
    const std::string json{std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>()};
    const auto plan = Plan::parse(json);

    LiveConfig liveCfg;
    liveCfg.sampleRate = 48000;
    liveCfg.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(liveCfg, &error);
    require(session != nullptr, "A2: LiveSession::open failed");
    session->update(json);
    require(session->waitForRevision(1, 3000ms), "A2: LiveSession did not activate offline-tap.json");

    // Wait for analysis thread to start writing entries (>100ms tone onset).
    const auto dl1 = std::chrono::steady_clock::now() + 3000ms;
    while (std::chrono::steady_clock::now() < dl1) {
        const auto st = session->stats();
        if (st.streamFrame >= 9600 && st.analysisEntriesWritten >= 40) { break; }
        std::this_thread::sleep_for(5ms);
    }
    const auto rev1Bank = session->signalHistoryForRevision(1);
    require(rev1Bank != nullptr, "A2: missing revision-1 SignalHistoryBank");

    auto preparedCtrl = ControlExecutor::prepare(plan, ControlDomain::render);
    require(preparedCtrl.executor != nullptr, "A2: ControlExecutor::prepare failed");

    struct Observed {
        std::atomic<double> maxObservedLevel{0.0};
        std::atomic<std::uint64_t> framesWithRegs{0};
        std::atomic<std::uint64_t> lastControlRev{0};
    };
    Observed obs;

    struct HeadlessBackend final : public RenderTargetBackend {
        Observed& obs;
        explicit HeadlessBackend(Observed& o) : obs(o) {}
        bool configure(std::uint32_t, std::uint32_t, std::string*) override { return true; }
        AcquireStatus acquire(std::chrono::milliseconds) override {
            std::this_thread::sleep_for(4ms);
            return AcquireStatus::Optimal;
        }
        bool renderAndSubmit(const RenderFrameContext& frame) override {
            if (frame.controlRegisters.size() >= 3) {
                obs.framesWithRegs.fetch_add(1, std::memory_order_relaxed);
                obs.lastControlRev.store(frame.controlRevision, std::memory_order_relaxed);
                const double lvl = frame.controlRegisters[2].lanes[0];
                double prev = obs.maxObservedLevel.load(std::memory_order_relaxed);
                while (lvl > prev && !obs.maxObservedLevel.compare_exchange_weak(prev, lvl, std::memory_order_relaxed)) {}
            }
            return true;
        }
        void present() override {}
        void unconfigure() override {}
        void poll() override {}
        bool deviceLost() const override { return false; }
        std::string deviceLostReason() const override { return {}; }
    };

    auto backend = std::make_unique<HeadlessBackend>(obs);
    RenderLoopConfig loopCfg;
    loopCfg.width = 4;
    loopCfg.height = 4;
    loopCfg.modePeriodSeconds = 1.0 / 60.0;
    loopCfg.audioSampleRate = 48000;
    loopCfg.audioApplied = &session->audioApplied();
    loopCfg.predictAudioSeconds = [s = session.get()](double presSec) {
        return s->predictAudioSeconds(presSec);
    };
    auto loop = RenderLoop::open(std::move(backend), std::move(loopCfg), &error);
    require(loop != nullptr, "A2: RenderLoop::open failed");

    auto ctrlBundle = std::make_unique<RenderControlBundle>();
    ctrlBundle->revision = 1;
    ctrlBundle->synced = true;
    ctrlBundle->executor = std::move(preparedCtrl.executor);
    ctrlBundle->signals = rev1Bank;
    loop->setControlBundle(std::move(ctrlBundle));

    const auto dl2 = std::chrono::steady_clock::now() + 3000ms;
    while (std::chrono::steady_clock::now() < dl2) {
        if (obs.framesWithRegs.load(std::memory_order_relaxed) >= 4 &&
            obs.maxObservedLevel.load(std::memory_order_relaxed) > 0.35) {
            break;
        }
        std::this_thread::sleep_for(5ms);
    }
    const auto rStats = loop->stats();
    loop->detachSurface();
    loop.reset();
    session.reset();

    require(obs.framesWithRegs.load() >= 4, "A2/S2: RenderLoop never delivered controlRegisters");
    require(obs.lastControlRev.load() == 1 && rStats.controlRevision == 1,
            "A2/S2: RenderLoop controlRevision mismatch");
    require(obs.maxObservedLevel.load() > 0.35,
            "A2/S2: RenderLoop did not read live post-filter Level from SignalHistoryBank");
}

// A3/S3 & S4: Staged bundle must not displace activeSignals() until activateRevision() is called,
// must drain remaining quanta from prior ring before switching, and must retain prior bank lookup.
void testStagedBundleActivationAndRetentionA3S4() {
    AnalysisSpec s1;
    s1.id = 0; s1.node = "lvl1"; s1.tapSinkIndex = 0; s1.kind = AnalysisKind::Level; s1.windowSize = 128; s1.hopSize = 128;
    AnalysisSpec s2;
    s2.id = 0; s2.node = "lvl2"; s2.tapSinkIndex = 0; s2.kind = AnalysisKind::Level; s2.windowSize = 128; s2.hopSize = 128;

    auto p1 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&s1, 1));
    auto p2 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&s2, 1));
    auto ring1 = std::make_shared<TapRing>(16);
    auto ring2 = std::make_shared<TapRing>(16);
    auto bank1 = p1.signals;
    auto bank2 = p2.signals;

    auto b1 = std::make_unique<AnalysisBundle>();
    b1->revision = 1; b1->processor = std::move(p1.processor); b1->signals = bank1; b1->taps.push_back({0, ring1});
    auto b2 = std::make_unique<AnalysisBundle>();
    b2->revision = 2; b2->processor = std::move(p2.processor); b2->signals = bank2; b2->taps.push_back({0, ring2});

    AnalysisThread worker(std::chrono::microseconds(200));
    worker.stageBundle(1, std::move(b1));
    std::this_thread::sleep_for(5ms);
    // Before activateRevision(1), activeSignals() must still be null and activeRevision() == 0!
    require(worker.activeRevision() == 0 && worker.activeSignals() == nullptr,
            "A3/S3: staged rev 1 became visible before audio activated revision 1");
    require(worker.signalHistoryForRevision(1) == bank1,
            "A3/S3: signalHistoryForRevision(1) did not expose staged bank");

    worker.activateRevision(1);
    const auto dl1 = std::chrono::steady_clock::now() + 1000ms;
    while (std::chrono::steady_clock::now() < dl1 && worker.activeRevision() < 1) {
        std::this_thread::sleep_for(2ms);
    }
    require(worker.activeRevision() == 1 && worker.activeSignals() == bank1,
            "A3/S3: worker did not activate rev 1");

    // Stage rev 2 while rev 1 is still running: activeSignals() must STAY bank1!
    worker.stageBundle(2, std::move(b2));
    std::this_thread::sleep_for(5ms);
    require(worker.activeRevision() == 1 && worker.activeSignals() == bank1,
            "A3/S3: staging rev 2 prematurely displaced active rev 1 SignalHistoryBank");

    // Push a final quantum into ring1 right before switching to rev 2; worker must drain it!
    const std::vector<float> pcm1(256, 0.4f);
    const std::vector<float> pcm2(256, 0.8f);
    require(ring1->tryPush(0, pcm1, 128, 2), "A3: ring1 push failed");
    require(ring2->tryPush(128, pcm2, 128, 2), "A3: ring2 push failed");
    worker.activateRevision(2);

    const auto dl2 = std::chrono::steady_clock::now() + 1000ms;
    while (std::chrono::steady_clock::now() < dl2) {
        if (worker.activeRevision() == 2 && bank1->get(0)->stats().writes >= 1 && bank2->get(0)->stats().writes >= 1) {
            break;
        }
        std::this_thread::sleep_for(2ms);
    }
    require(worker.activeRevision() == 2 && worker.activeSignals() == bank2,
            "A3/S3: worker did not activate rev 2");
    require(bank1->get(0)->stats().writes >= 1,
            "A3/S3: worker abandoned rev 1 ring quanta instead of draining before switching to rev 2");
    require(bank2->get(0)->stats().writes >= 1,
            "A3/S3: worker did not process rev 2 ring quanta");
    require(worker.signalHistoryForRevision(1) == bank1,
            "A3/S3: rev 1 bank was lost before render retired it");
}

// A9: Shared stateful audio+render control (kind="control") executes once in audio domain
// and publishes identical curve to render via SignalHistory in both offline and live modes.
void testSharedStatefulControlSignalA9() {
    const Plan plan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}, {"audioControl", 2}},
            {{"slot", 2}, {"node", "shared_damp"}, {"field", "target"}, {"smooth", "none"}, {"sync", "synced"}, {"value", 0.8}, {"audioConstant", 0}},
            {{"slot", 3}, {"node", "shared_damp"}, {"field", "time"}, {"smooth", "none"}, {"sync", "synced"}, {"value", 0.02}, {"audioConstant", 1}}
        }},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 3},
            {"ops", {
                {{"node", "@u0"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Plan::array()}, {"values", {0.8}}},
                {{"node", "@u1"}, {"op", "constant"}, {"domain", "audio"}, {"out", 1}, {"in", Plan::array()}, {"values", {0.02}}},
                {{"node", "shared_damp"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {0}}}
            }},
            {"stateful", {
                {{"node", "shared_damp"}, {"op", "damp"}, {"domain", "audio"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}, {"stateVersion", 1}}
            }}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}}}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "shared_damp"}, {"kind", "control"}, {"register", 2}, {"width", 1}}
        }}
    };

    // Offline execution verifies control signal writes and zero late/stale reads.
    const auto tmpDir = std::filesystem::temp_directory_path() /
        ("nt-a9-ctrl-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    const auto offRes = runOffline(plan.dump(), OfflineOptions{"0.1", "60", tmpDir, "", {}, true});
    const auto manifestPath = tmpDir / "manifest.json";
    std::string manifestText;
    if (std::ifstream ms(manifestPath, std::ios::binary); ms) {
        manifestText.assign(std::istreambuf_iterator<char>(ms), std::istreambuf_iterator<char>());
    }
    std::error_code ignored;
    std::filesystem::remove_all(tmpDir, ignored);
    require(!offRes.error, "A9: offline run with kind='control' failed");
    const auto manifest = Plan::parse(manifestText);
    require(manifest.at("analysisEntries").get<std::uint64_t>() >= 30, "A9: offline control signal wrote no entries");
    require(manifest.at("analysisLateReads").get<std::uint64_t>() == 0, "A9: unexpected late reads offline");

    // Live execution verifies audio thread publishes damp curve directly to SignalHistory with zero alloc.
    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.requestRealtimeClass = false;
    std::string err;
    auto session = LiveSession::open(cfg, &err);
    require(session != nullptr, "A9: LiveSession::open failed");
    session->update(plan.dump());
    require(session->waitForRevision(1, 3000ms), "A9: LiveSession did not take control-signal plan");
    const auto dl = std::chrono::steady_clock::now() + 2000ms;
    while (std::chrono::steady_clock::now() < dl) {
        if (const auto b = session->signalHistory(); b && b->get(0) && b->get(0)->stats().writes >= 16) { break; }
        std::this_thread::sleep_for(5ms);
    }
    const auto bank = session->signalHistory();
    require(bank && bank->get(0) && bank->get(0)->stats().writes >= 16,
            "A9: LiveSession did not publish shared stateful control signal");
    SignalReadState st{};
    const auto r = bank->get(0)->readAt(session->stats().streamFrame, 48000, st, false);
    require(r.hasValue && r.lanes[0] > 0.5 && r.lanes[0] <= 0.81,
            "A9: shared damp control signal value out of expected range");
}

// A5/S6: Dropped tap quanta must invalidate crossing windows and suppress false onset while keeping hop grid aligned.
void testDroppedQuantumGapHandlingA5() {
    AnalysisSpec levelSpec;
    levelSpec.id = 0;
    levelSpec.node = "lvl";
    levelSpec.tapSinkIndex = 0;
    levelSpec.kind = AnalysisKind::Level;
    levelSpec.windowSize = 512;
    levelSpec.hopSize = 256;
    levelSpec.mode = LevelMode::Rms;

    AnalysisSpec onsetSpec;
    onsetSpec.id = 1;
    onsetSpec.node = "ons";
    onsetSpec.tapSinkIndex = 0;
    onsetSpec.kind = AnalysisKind::Onset;
    onsetSpec.windowSize = 512;
    onsetSpec.hopSize = 256;
    onsetSpec.threshold = 0.05;

    const std::array<AnalysisSpec, 2> specs{levelSpec, onsetSpec};
    auto prepared = AnalysisProcessor::prepare(48000, 2, specs);
    require(prepared.processor != nullptr, "A5: prepare failed");
    auto* lvlHist = prepared.signals->get(0);
    auto* onsHist = prepared.signals->get(1);

    // Feed 4 contiguous silent quanta (0..512) -> emits at 512.
    const std::vector<float> silence(256, 0.0f);
    for (std::uint64_t q = 0; q < 4; ++q) {
        prepared.processor->processQuantum(0, q * 128, silence, 128, 2);
    }
    require(lvlHist->stats().writes == 1, "A5: expected first emission at frame 512");

    // Now drop quantum 4 (frame 512..640) and jump straight to quantum 5 (frame 640..768) with loud sine!
    // Old code spliced silence + sine and emitted immediately at frame 768 (AND triggered false onset!).
    const auto writesBefore = lvlHist->stats().writes;
    const auto loud5 = makeSineStereo(500.0, 0.8, 48000, 640, 128);
    const auto w5 = prepared.processor->processQuantum(0, 640, loud5, 128, 2);
    require(w5 == 0 && lvlHist->stats().writes == writesBefore,
            "A5: dropped quantum was spliced into window and emitted invalid entry at frame 768");

    // Feed 3 more contiguous quanta (768, 896, 1024 -> end 1152 = 4 contiguous quanta = 512 samples).
    // Note 1152 is NOT on hop grid 512 + k*256 (512, 768, 1024, 1280), so emission waits for 1280!
    for (std::uint64_t f : {768ull, 896ull, 1024ull}) {
        const auto pcm = makeSineStereo(500.0, 0.8, 48000, f, 128);
        prepared.processor->processQuantum(0, f, pcm, 128, 2);
    }
    require(lvlHist->stats().writes == writesBefore,
            "A5: post-gap emission drifted off hop grid (emitted at 1152 instead of 1280)");

    const auto pcm1152 = makeSineStereo(500.0, 0.8, 48000, 1152, 128);
    prepared.processor->processQuantum(0, 1152, pcm1152, 128, 2);
    require(lvlHist->stats().writes == writesBefore + 1, "A5: did not resume on hop grid at 1280");
    SignalReadState onsState{};
    const auto onsRes = onsHist->readAt(1280, 48000, onsState, false);
    require(onsRes.hasValue && onsRes.streamFrame == 1280 && onsRes.lanes[0] == 0.0,
            "A5: post-gap recovery emitted false onset across gap");
}

// A6/S5: Fair bounded tap draining must not starve tap 1 or block shutdown when tap 0 is flooded.
void testFairBoundedDrainingA6() {
    AnalysisSpec s0;
    s0.id = 0; s0.node = "t0"; s0.tapSinkIndex = 0; s0.kind = AnalysisKind::Spectrum;
    s0.windowSize = 4096; s0.hopSize = 128; s0.bandLowHz = 100.0; s0.bandHighHz = 1000.0;
    AnalysisSpec s1;
    s1.id = 1; s1.node = "t1"; s1.tapSinkIndex = 1; s1.kind = AnalysisKind::Level;
    s1.windowSize = 128; s1.hopSize = 128;
    const std::array<AnalysisSpec, 2> specs{s0, s1};
    auto prepared = AnalysisProcessor::prepare(48000, 2, specs);
    require(prepared.processor != nullptr, "A6: prepare failed");
    auto ring0 = std::make_shared<TapRing>(64);
    auto ring1 = std::make_shared<TapRing>(64);
    auto bank = prepared.signals;

    auto bundle = std::make_unique<AnalysisBundle>();
    bundle->processor = std::move(prepared.processor);
    bundle->signals = bank;
    bundle->taps.push_back({0, ring0});
    bundle->taps.push_back({1, ring1});

    AnalysisThread thread(std::chrono::microseconds(100));
    thread.setBundle(std::move(bundle));

    std::atomic<bool> stopFlood{false};
    const std::vector<float> pcm(256, 0.5f);
    // Flood heavy 4096-FFT tap 0 continuously from a tight loop; push 8 quanta to tap 1.
    std::jthread flooder([&] {
        std::uint64_t frame = 0;
        while (!stopFlood.load(std::memory_order_relaxed)) {
            if (ring0->tryPush(frame, pcm, 128, 2)) { frame += 128; }
        }
    });
    std::this_thread::sleep_for(10ms);
    for (std::uint64_t q = 0; q < 8; ++q) {
        ring1->tryPush(q * 128, pcm, 128, 2);
    }
    const auto dl = std::chrono::steady_clock::now() + 250ms;
    while (std::chrono::steady_clock::now() < dl) {
        if (bank->get(1)->stats().writes >= 8) { break; }
        std::this_thread::sleep_for(2ms);
    }
    const auto t1Writes = bank->get(1)->stats().writes;
    stopFlood.store(true, std::memory_order_relaxed);
    flooder.join();
    require(t1Writes >= 8, "A6/S5: flooding tap 0 starved tap 1");
}

// A10/S14: Warm-up epoch after live swap (no false lateReads before first due frame).
void testSignalHistoryWarmupA10() {
    AnalysisSpec spec;
    spec.id = 0; spec.node = "lvl"; spec.tapSinkIndex = 0;
    spec.kind = AnalysisKind::Level; spec.windowSize = 512; spec.hopSize = 128;
    const std::array<AnalysisSpec, 1> specs{spec};
    auto prepared = AnalysisProcessor::prepare(48000, 2, specs);
    require(prepared.processor != nullptr, "A10: prepare failed");
    auto* hist = prepared.signals->get(0);
    const std::vector<float> pcm(256, 0.5f);
    // Feed first quantum at 12928 (window not complete yet: needs 4 quanta -> 13440).
    prepared.processor->processQuantum(0, 12928, pcm, 128, 2);
    SignalReadState state{};
    const auto beforeFirstDue = hist->readAt(13056, 48000, state, true);
    require(!beforeFirstDue.late && hist->stats().lateReads == 0,
            "A10/S14: warm-up read before first due frame (13056 < 13440) falsely incremented lateReads");
    const auto atFirstDue = hist->readAt(13440, 48000, state, true);
    require(atFirstDue.late && hist->stats().lateReads == 1,
            "A10/S14: missing entry at first due frame (13440) must increment lateReads");
}

// S15: Rewind safety (never return future entry from SignalReadState).
void testSignalHistoryRewindS15() {
    SignalHistory hRewind(128, 128, 1);
    hRewind.writeScalar(1024, 0.77);
    SignalReadState rState{};
    const auto at1024 = hRewind.readAt(1024, 48000, rState, false);
    require(at1024.hasValue && std::abs(at1024.lanes[0] - 0.77) < 1e-9, "S15: initial read at 1024 failed");
    const auto rewound = hRewind.readAt(512, 48000, rState, false);
    require(!rewound.hasValue && rewound.lanes[0] == 0.0,
            "S15: rewind to 512 leaked future entry from 1024 via SignalReadState");
}

// A11/S12: Stereo downmix with FLT_MAX must not overflow to Inf/NaN or poison smoothing/FFT.
void testNumericSafetyFltMaxA11() {
    AnalysisSpec specSpec;
    specSpec.id = 0; specSpec.node = "spec"; specSpec.tapSinkIndex = 0;
    specSpec.kind = AnalysisKind::Spectrum; specSpec.windowSize = 128; specSpec.hopSize = 128;
    specSpec.bandLowHz = 0.0; specSpec.bandHighHz = 24000.0; specSpec.smoothing = 0.5;
    const std::array<AnalysisSpec, 1> specs{specSpec};
    auto prepared = AnalysisProcessor::prepare(48000, 2, specs);
    require(prepared.processor != nullptr, "A11: prepare failed");

    const std::vector<float> huge(256, std::numeric_limits<float>::max());
    prepared.processor->processQuantum(0, 0, huge, 128, 2);
    SignalReadState st{};
    const auto r0 = prepared.signals->get(0)->readAt(128, 48000, st, false);
    require(r0.hasValue && std::isfinite(r0.lanes[0]), "A11/S12: FLT_MAX stereo downmix produced non-finite output");

    // Subsequent normal quantum must remain finite (smoothing not poisoned with NaN).
    const auto normal = makeSineStereo(1000.0, 0.5, 48000, 128, 128);
    prepared.processor->processQuantum(0, 128, normal, 128, 2);
    const auto r1 = prepared.signals->get(0)->readAt(256, 48000, st, false);
    require(r1.hasValue && std::isfinite(r1.lanes[0]), "A11/S12: smoothing remained poisoned after FLT_MAX quantum");
}

// A12/S13: Public AnalysisProcessor::prepare must validate NaN bands and out-of-range IDs.
void testPublicPrepareValidationA12() {
    AnalysisSpec nanBand;
    nanBand.id = 0; nanBand.node = "spec"; nanBand.tapSinkIndex = 0;
    nanBand.kind = AnalysisKind::Spectrum; nanBand.windowSize = 128; nanBand.hopSize = 128;
    nanBand.bandLowHz = std::numeric_limits<double>::quiet_NaN();
    nanBand.bandHighHz = 2000.0;
    const std::array<AnalysisSpec, 1> s1{nanBand};
    const auto r1 = AnalysisProcessor::prepare(48000, 2, s1);
    require(!r1.processor && r1.error.has_value(), "A12/S13: AnalysisProcessor::prepare accepted NaN bandLowHz");

    AnalysisSpec hugeId;
    hugeId.id = 200000; hugeId.node = "lvl"; hugeId.tapSinkIndex = 0;
    hugeId.kind = AnalysisKind::Level; hugeId.windowSize = 128; hugeId.hopSize = 128;
    const std::array<AnalysisSpec, 1> s2{hugeId};
    const auto r2 = AnalysisProcessor::prepare(48000, 2, s2);
    require(!r2.processor && r2.error.has_value(), "A12/S13: AnalysisProcessor::prepare accepted id > 99999");
}

// A13/S10/S11 & A14: RenderSchedule::prepare must reject invalid analysis & huge float registers;
// signal.read width must match scalar analysis producer.
void testRenderScheduleAndSignalWidthA13A14() {
    Registry reg;
    registerControlOperations(reg);
    registerAudioKernels(reg);
    reg.modules.emplace("sources.solid@1", ModuleDefinition{{}, 1, false, "premultiplied", false});

    const Plan base = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 2},
            {"ops", {
                {{"node", "c0"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0, 0.0, 0.0, 1.0}}},
                {{"node", "lvl"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {0}}}
            }},
            {"stateful", Plan::array()}
        }},
        {"render", {
            {"passes", {{
                {"node", "solid"}, {"module", "sources.solid@1"}, {"inputs", Plan::object()},
                {"uniforms", {0}}, {"retention", "retained"},
                {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "encoded-sdr"}, {"alpha", "premultiplied"}}}
            }}},
            {"present", {{"source", "solid"}, {"colorSpace", "srgb"}}}
        }},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", Plan::array()}}}},
            {"sinks", {{{"node", "lvl"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}}}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "lvl"}, {"tap", 0}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}, {"mode", "rms"}}
        }}
    };

    // A13/S10: RenderSchedule::prepare must reject invalid analysis windowSize / kind / duplicate node.
    Plan badWin = base;
    badWin["analysis"][0]["windowSize"] = 100;
    require(!RenderSchedule::prepare(badWin, reg).schedule,
            "A13/S10: RenderSchedule::prepare accepted invalid analysis windowSize=100");

    Plan badKind = base;
    badKind["analysis"][0]["kind"] = "bogus";
    require(!RenderSchedule::prepare(badKind, reg).schedule,
            "A13/S10: RenderSchedule::prepare accepted unknown analysis kind");

    Plan dupNode = base;
    dupNode["analysis"].push_back(
        {{"id", 1}, {"node", "lvl"}, {"tap", 0}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}});
    require(!RenderSchedule::prepare(dupNode, reg).schedule,
            "A13/S10: RenderSchedule::prepare accepted duplicate analysis node");

    // S11: huge float out / renderConstant must fail cleanly without float->unsigned UB.
    Plan hugeOut = base;
    hugeOut["control"]["ops"][1]["out"] = 1e100;
    require(!RenderSchedule::prepare(hugeOut, reg).schedule,
            "S11: RenderSchedule::prepare accepted signal.read out=1e100");
    Plan hugeParam = base;
    hugeParam["params"] = {
        {{"slot", 0}, {"node", "c0"}, {"field", "v"}, {"smooth", "none"}, {"sync", "immediate"}, {"value", 1.0}, {"renderConstant", 4294967296.0}}
    };
    require(!RenderSchedule::prepare(hugeParam, reg).schedule,
            "S11: RenderSchedule::prepare accepted renderConstant=4294967296");
}

// A14: signal.read width must match declared analysis producer width.
void testSignalWidthMatchA14() {
    Registry reg;
    registerControlOperations(reg);
    registerAudioKernels(reg);
    reg.modules.emplace("sources.solid@1", ModuleDefinition{{}, 1, false, "premultiplied", false});

    const Plan badWidth = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}}
        }},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 2},
            {"ops", {
                {{"node", "c0"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0, 0.0, 0.0, 1.0}}},
                {{"node", "lvl"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {0, 4}}}
            }},
            {"stateful", Plan::array()}
        }},
        {"render", {
            {"passes", {{
                {"node", "solid"}, {"module", "sources.solid@1"}, {"inputs", Plan::object()},
                {"uniforms", {0}}, {"retention", "retained"},
                {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "encoded-sdr"}, {"alpha", "premultiplied"}}}
            }}},
            {"present", {{"source", "solid"}, {"colorSpace", "srgb"}}}
        }},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {{{"node", "lvl"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}}}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "lvl"}, {"tap", 0}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}, {"mode", "rms"}}
        }}
    };
    const auto loadRes = loadPlan(badWidth.dump(), reg);
    require(!loadRes.plan && loadRes.error && loadRes.error->reason == "signal_width",
            "A14: loadPlan accepted width-4 signal.read on scalar level analysis");
    const auto ctrlRes = ControlExecutor::prepare(badWidth, ControlDomain::render);
    require(!ctrlRes.executor && ctrlRes.error && ctrlRes.error->reason == "signal_width",
            "A14: ControlExecutor::prepare accepted width-4 signal.read on scalar level analysis");
    const auto rendRes = RenderSchedule::prepare(badWidth, reg);
    require(!rendRes.schedule && rendRes.error && rendRes.error->reason == "signal_width",
            "A14: RenderSchedule::prepare accepted width-4 signal.read on scalar level analysis");
}

// A16/S7: Onset pulse must be observed on exactly 1 frame at 30, 60, and 120 Hz across arbitrary phases.
void testOnsetIntervalAcrossFrameRatesA16() {
    AnalysisSpec ons;
    ons.id = 0; ons.node = "ons"; ons.tapSinkIndex = 0;
    ons.kind = AnalysisKind::Onset; ons.windowSize = 512; ons.hopSize = 128; ons.threshold = 0.05;
    const std::array<AnalysisSpec, 1> specs{ons};
    auto prepared = AnalysisProcessor::prepare(48000, 2, specs);
    require(prepared.processor != nullptr, "A16: prepare failed");

    const std::vector<float> silence(256, 0.0f);
    // 10 silent quanta, then steady 1 kHz tone for 40 quanta (single onset around quantum 10).
    for (std::uint64_t q = 0; q < 50; ++q) {
        const auto pcm = q < 10 ? silence : makeSineStereo(1000.0, 0.9, 48000, q * 128, 128);
        prepared.processor->processQuantum(0, q * 128, pcm, 128, 2);
    }
    const auto* hist = prepared.signals->get(0);
    for (const double fps : {30.0, 60.0, 120.0}) {
        for (const double phase : {0.0, 0.25, 0.5, 0.75}) {
            SignalReadState st{};
            int triggers = 0;
            const int totalFrames = static_cast<int>(std::ceil(50.0 * 128.0 / 48000.0 * fps));
            for (int f = 0; f <= totalFrames; ++f) {
                const double sec = (static_cast<double>(f) + phase) / fps;
                const auto frame = static_cast<std::uint64_t>(std::floor(sec * 48000.0));
                const auto r = hist->readAt(frame, 48000, st, true);
                if (r.hasValue && r.lanes[0] > 0.5) { ++triggers; }
            }
            require(triggers == 1,
                    "A16/S7: single onset must trigger on exactly 1 video frame across 30/60/120 Hz and all phases");
        }
    }
}

// S16: Spectrum bin selection must reject DC bin 0 for [100, 200] Hz and not expand sub-bin bands.
void testSpectrumBinSelectionS16() {
    // 48 kHz / 128-FFT -> binHz = 375 Hz -> no bin center in [100, 200] Hz (bin 0 = 0 Hz, bin 1 = 375 Hz).
    AnalysisSpec subBin;
    subBin.id = 0; subBin.node = "s128"; subBin.tapSinkIndex = 0;
    subBin.kind = AnalysisKind::Spectrum; subBin.windowSize = 128; subBin.hopSize = 128;
    subBin.bandLowHz = 100.0; subBin.bandHighHz = 200.0;
    const std::array<AnalysisSpec, 1> specs128{subBin};
    auto p128 = AnalysisProcessor::prepare(48000, 2, specs128);
    require(p128.processor != nullptr, "S16: prepare 128 failed");
    const std::vector<float> dc(256, 1.0f);
    p128.processor->processQuantum(0, 0, dc, 128, 2);
    SignalReadState st{};
    const auto r128 = p128.signals->get(0)->readAt(128, 48000, st, false);
    require(r128.hasValue && r128.lanes[0] < 1e-6,
            "S16: [100, 200] Hz band at 48k/128-FFT falsely included DC bin 0");
}

// AC1/SC1: Revision 0 and reused revision must both activate cleanly on LiveSession + AnalysisThread.
void testRevisionZeroAndReusedRevisionAC1() {
    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.requestRealtimeClass = false;
    std::string err;
    auto session = LiveSession::open(cfg, &err);
    require(session != nullptr, "AC1: open failed");

    Plan p0 = {
        {"schemaVersion", 1}, {"revision", 0},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 500}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}}
        }},
        {"slots", Plan::array()},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {
                {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}},
                {{"node", "lvl"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}
            }}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "lvl"}, {"tap", 1}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}, {"mode", "rms"}}
        }}
    };
    session->update(p0.dump());
    const auto dl = std::chrono::steady_clock::now() + 800ms;
    while (std::chrono::steady_clock::now() < dl) {
        if (session->stats().analysisEntriesWritten >= 4) { break; }
        std::this_thread::sleep_for(5ms);
    }
    require(session->stats().analysisEntriesWritten >= 4,
            "AC1/SC1: plan with legal revision 0 never activated AnalysisThread");
}

// AC2/SC2: Rapid intermediate taken revisions must all drain in order without losing quanta.
void testOrderedIntermediateDrainingAC2() {
    AnalysisSpec s1;
    s1.id = 0; s1.node = "lvl1"; s1.tapSinkIndex = 0; s1.kind = AnalysisKind::Level; s1.windowSize = 128; s1.hopSize = 128;
    AnalysisSpec s2 = s1; s2.node = "lvl2";
    AnalysisSpec s3 = s1; s3.node = "lvl3";

    auto p1 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&s1, 1));
    auto p2 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&s2, 1));
    auto p3 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&s3, 1));
    auto r1 = std::make_shared<TapRing>(16);
    auto r2 = std::make_shared<TapRing>(16);
    auto r3 = std::make_shared<TapRing>(16);
    auto bank1 = p1.signals;
    auto bank2 = p2.signals;
    auto bank3 = p3.signals;

    auto b1 = std::make_unique<AnalysisBundle>();
    b1->revision = 1; b1->processor = std::move(p1.processor); b1->signals = bank1; b1->taps.push_back({0, r1});
    auto b2 = std::make_unique<AnalysisBundle>();
    b2->revision = 2; b2->processor = std::move(p2.processor); b2->signals = bank2; b2->taps.push_back({0, r2});
    auto b3 = std::make_unique<AnalysisBundle>();
    b3->revision = 3; b3->processor = std::move(p3.processor); b3->signals = bank3; b3->taps.push_back({0, r3});

    AnalysisThread worker(std::chrono::milliseconds(50));
    const std::vector<float> pcm(256, 0.5f);
    worker.stageBundle(1, std::move(b1));
    worker.stageBundle(2, std::move(b2));
    worker.stageBundle(3, std::move(b3));
    // Simulate rapid audio swaps: audio takes 1 (pushes q0), takes 2 (pushes q1), takes 3 (pushes q2)
    // before the worker wakes from its 50ms sleep.
    r1->tryPush(0, pcm, 128, 2);
    worker.activateRevision(1);
    r2->tryPush(128, pcm, 128, 2);
    worker.activateRevision(2);
    r3->tryPush(256, pcm, 128, 2);
    worker.activateRevision(3);

    const auto dl = std::chrono::steady_clock::now() + 800ms;
    while (std::chrono::steady_clock::now() < dl) {
        if (bank3->get(0)->stats().writes >= 1) { break; }
        std::this_thread::sleep_for(5ms);
    }
    require(bank1->get(0)->stats().writes >= 1 && bank2->get(0)->stats().writes >= 1 && bank3->get(0)->stats().writes >= 1,
            "AC2/SC2: coalesced activation dropped intermediate taken bundle(s) and their rendered quanta");
}

// SC4: Idle RenderLoop (no volatile pass) must wake and activate a synced RenderControlBundle once audio crosses its boundary.
void testIdleRenderLoopSyncedBundleSC4() {
    AudioAppliedTable applied(4);
    applied.setDeviceRunning(true);
    applied.storePlan({1, 0, 0});
    applied.storePlan({2, 4800, 0}); // rev 2 due at 0.1s (4800 frames)

    std::atomic<double> audioSec{0.02}; // initially 960 frames (< 4800)
    std::atomic<std::uint64_t> lastRev{0};
    struct IdleBackend final : public RenderTargetBackend {
        std::atomic<std::uint64_t>& rev;
        explicit IdleBackend(std::atomic<std::uint64_t>& r) : rev(r) {}
        bool configure(std::uint32_t, std::uint32_t, std::string*) override { return true; }
        AcquireStatus acquire(std::chrono::milliseconds) override { return AcquireStatus::Optimal; }
        bool renderAndSubmit(const RenderFrameContext& frame) override {
            rev.store(frame.controlRevision, std::memory_order_release);
            return true;
        }
        void present() override {}
        void unconfigure() override {}
        void poll() override {}
        bool deviceLost() const override { return false; }
        std::string deviceLostReason() const override { return {}; }
    };

    const Plan ctrlPlan = {
        {"schemaVersion", 1}, {"revision", 2},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {{"registers", 1}, {"ops", {{{"node", "c"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {7.0}}}}}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
    };
    auto exec = ControlExecutor::prepare(ctrlPlan, ControlDomain::render);
    require(exec.executor != nullptr, "SC4: ControlExecutor::prepare failed");

    RenderLoopConfig cfg;
    cfg.width = 4; cfg.height = 4;
    cfg.startPlaying = false;
    cfg.hasVolatilePass = false; // IDLE loop!
    cfg.audioSampleRate = 48000;
    cfg.audioApplied = &applied;
    cfg.predictAudioSeconds = [&audioSec](double) { return audioSec.load(std::memory_order_acquire); };
    std::string err;
    auto loop = RenderLoop::open(std::make_unique<IdleBackend>(lastRev), std::move(cfg), &err);
    require(loop != nullptr, "SC4: RenderLoop::open failed");

    auto bundle = std::make_unique<RenderControlBundle>();
    bundle->revision = 2;
    bundle->synced = true;
    bundle->executor = std::move(exec.executor);
    loop->setControlBundle(std::move(bundle));

    // Wait for initial dirty frame at audioSec=0.02s (rev 2 not due yet -> dirty cleared).
    std::this_thread::sleep_for(40ms);
    require(lastRev.load(std::memory_order_acquire) == 0, "SC4: rev 2 activated prematurely before streamFrame 4800");

    // Now advance audio clock past 0.1s (4800 frames) WITHOUT calling markDirty().
    audioSec.store(0.15, std::memory_order_release);
    const auto dl = std::chrono::steady_clock::now() + 500ms;
    while (std::chrono::steady_clock::now() < dl && lastRev.load(std::memory_order_acquire) != 2) {
        std::this_thread::sleep_for(5ms);
    }
    const auto observed = lastRev.load(std::memory_order_acquire);
    loop->detachSurface();
    loop.reset();
    require(observed == 2, "SC4: idle RenderLoop stranded synced RenderControlBundle after clearing dirty");
}

// AC6/SC5: Backward VisualClock correction must reposition control/signals and not submit stale future registers.
void testBackwardClockCorrectionAC6() {
    auto bank = std::make_shared<SignalHistoryBank>();
    auto& hist = bank->create(0, 128, 128, 1);
    hist.writeScalar(960, 0.2);   // 0.02 s
    hist.writeScalar(4800, 0.9);  // 0.10 s

    const Plan ctrlPlan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {{"registers", 1}, {"ops", {{{"node", "s"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {0}}}}}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", {{{"id", 0}, {"channels", "stereo"}}}}, {"nodes", Plan::array()}, {"sinks", {{{"node", "s"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "abcd"}}}}}},
        {"analysis", {{{"id", 0}, {"node", "s"}, {"tap", 0}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}}}}
    };
    auto exec = ControlExecutor::prepare(ctrlPlan, ControlDomain::render);
    require(exec.executor != nullptr, "AC6: prepare failed");

    std::atomic<double> predSec{0.10};
    std::atomic<double> lastVal{-1.0};
    std::atomic<std::uint64_t> frames{0};
    struct BackBackend final : public RenderTargetBackend {
        std::atomic<double>& val;
        std::atomic<std::uint64_t>& count;
        BackBackend(std::atomic<double>& v, std::atomic<std::uint64_t>& c) : val(v), count(c) {}
        bool configure(std::uint32_t, std::uint32_t, std::string*) override { return true; }
        AcquireStatus acquire(std::chrono::milliseconds) override {
            std::this_thread::sleep_for(4ms);
            return AcquireStatus::Optimal;
        }
        bool renderAndSubmit(const RenderFrameContext& frame) override {
            if (!frame.controlRegisters.empty()) {
                val.store(frame.controlRegisters[0].lanes[0], std::memory_order_release);
                count.fetch_add(1, std::memory_order_release);
            }
            return true;
        }
        void present() override {}
        void unconfigure() override {}
        void poll() override {}
        bool deviceLost() const override { return false; }
        std::string deviceLostReason() const override { return {}; }
    };

    RenderLoopConfig cfg;
    cfg.width = 4; cfg.height = 4;
    cfg.audioSampleRate = 48000;
    cfg.predictAudioSeconds = [&predSec](double) { return predSec.load(std::memory_order_acquire); };
    std::string err;
    auto loop = RenderLoop::open(std::make_unique<BackBackend>(lastVal, frames), std::move(cfg), &err);
    require(loop != nullptr, "AC6: RenderLoop::open failed");

    auto bundle = std::make_unique<RenderControlBundle>();
    bundle->revision = 1;
    bundle->executor = std::move(exec.executor);
    bundle->signals = bank;
    loop->setControlBundle(std::move(bundle));

    const auto dl1 = std::chrono::steady_clock::now() + 500ms;
    while (std::chrono::steady_clock::now() < dl1 && lastVal.load(std::memory_order_acquire) < 0.85) {
        std::this_thread::sleep_for(4ms);
    }
    require(std::abs(lastVal.load() - 0.9) < 1e-6, "AC6: initial read at 0.10s failed");

    // Jump VisualClock backward to 0.02s (> half refresh period -> correction).
    predSec.store(0.02, std::memory_order_release);
    const auto fBefore = frames.load(std::memory_order_acquire);
    const auto dl2 = std::chrono::steady_clock::now() + 500ms;
    while (std::chrono::steady_clock::now() < dl2 && frames.load(std::memory_order_acquire) < fBefore + 3) {
        std::this_thread::sleep_for(4ms);
    }
    const double afterJump = lastVal.load(std::memory_order_acquire);
    loop->detachSurface();
    loop.reset();
    require(std::abs(afterJump - 0.2) < 1e-6,
            "AC6/SC5: backward clock correction leaked stale future register (0.9) instead of repositioning to 0.2");
}

// AC8/SC6: LiveSession::setParam on an audioConstant param feeding a shared stateful control
// must update both the audio thread and published SignalHistory.
void testLiveSetParamUpdatesSharedControlAC8() {
    const Plan plan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}, {"audioControl", 2}},
            {{"slot", 2}, {"node", "shared_damp"}, {"field", "target"}, {"smooth", "none"}, {"sync", "synced"}, {"value", 0.2}, {"audioConstant", 0}},
            {{"slot", 3}, {"node", "shared_damp"}, {"field", "time"}, {"smooth", "none"}, {"sync", "synced"}, {"value", 0.005}, {"audioConstant", 1}}
        }},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 3},
            {"ops", {
                {{"node", "@u0"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Plan::array()}, {"values", {0.2}}},
                {{"node", "@u1"}, {"op", "constant"}, {"domain", "audio"}, {"out", 1}, {"in", Plan::array()}, {"values", {0.005}}},
                {{"node", "shared_damp"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {0}}}
            }},
            {"stateful", {
                {{"node", "shared_damp"}, {"op", "damp"}, {"domain", "audio"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}, {"stateVersion", 1}}
            }}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}}}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "shared_damp"}, {"kind", "control"}, {"register", 2}, {"width", 1}}
        }}
    };

    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.requestRealtimeClass = false;
    std::string err;
    auto session = LiveSession::open(cfg, &err);
    require(session != nullptr, "AC8: LiveSession::open failed");
    session->update(plan.dump());
    require(session->waitForRevision(1, 2000ms), "AC8: rev 1 not applied");

    const auto dl1 = std::chrono::steady_clock::now() + 1000ms;
    while (std::chrono::steady_clock::now() < dl1) {
        if (const auto b = session->signalHistory(); b && b->get(0) && b->get(0)->stats().writes >= 12) { break; }
        std::this_thread::sleep_for(5ms);
    }
    const auto bank = session->signalHistory();
    require(bank && bank->get(0), "AC8: missing bank");
    SignalReadState st{};
    const auto before = bank->get(0)->readAt(session->stats().streamFrame, 48000, st, false);
    require(before.hasValue && before.lanes[0] > 0.15 && before.lanes[0] < 0.25, "AC8: initial damp did not settle near 0.2");

    // Live param edit on slot 2 (audioConstant target) -> 0.9!
    const std::array<double, 1> nextTarget{0.9};
    require(session->setParam(2, nextTarget), "AC8: setParam failed");
    const auto dl2 = std::chrono::steady_clock::now() + 1000ms;
    double latest = 0.0;
    while (std::chrono::steady_clock::now() < dl2) {
        const auto cur = bank->get(0)->readAt(session->stats().streamFrame, 48000, st, false);
        if (cur.hasValue) { latest = cur.lanes[0]; }
        if (latest > 0.75) { break; }
        std::this_thread::sleep_for(5ms);
    }
    require(latest > 0.75, "AC8/SC6: LiveSession::setParam did not update audioConstant feeding shared stateful control");
}

// AC9/SC8: Pulse duplicate timestamps, stateful step cursor independence, and failed-frame non-consumption.
void testPulseCursorEdgeCasesAC9() {
    // 1. Duplicate timestamps: two entries with the same streamFrame (0.0 then 1.0) must not skip the 1.0.
    SignalHistory pulse(128, 128, 1, 64, SignalMode::Pulse);
    pulse.writeScalar(256, 0.0);
    SignalReadState st{};
    const auto r1 = pulse.readAt(256, 48000, st, true);
    require(r1.hasValue && r1.lanes[0] == 0.0, "AC9: initial pulse read failed");
    pulse.writeScalar(256, 1.0); // same streamFrame, higher monotonic seq
    const auto r2 = pulse.readAt(384, 48000, st, true);
    require(r2.hasValue && r2.lanes[0] > 0.5,
            "AC9/SC8: Pulse mode skipped new entry with duplicate streamFrame");

    // 2. Downstream stateful counter fed by Pulse onset must count EXACTLY 1 regardless of 30 Hz vs 120 Hz.
    const Plan counterPlan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {
            {"registers", 3},
            {"ops", {
                {{"node", "ons"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {0}}},
                {{"node", "zero"}, {"op", "constant"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {0.0}}}
            }},
            {"stateful", {
                {{"node", "cnt"}, {"op", "counter"}, {"domain", "render"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}, {"stateVersion", 1}}
            }}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", {{{"id", 0}, {"channels", "stereo"}}}}, {"nodes", Plan::array()}, {"sinks", {{{"node", "ons"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "abcd"}}}}}},
        {"analysis", {{{"id", 0}, {"node", "ons"}, {"tap", 0}, {"kind", "onset"}, {"windowSize", 128}, {"hopSize", 128}}}}
    };
    SignalHistoryBank bank;
    auto& onsHist = bank.create(0, 128, 128, 1, 512, SignalMode::Pulse);
    for (std::uint64_t q = 1; q <= 40; ++q) {
        onsHist.writeScalar(q * 128, q == 10 ? 1.0 : 0.0);
    }
    auto runAtFps = [&](double fps) {
        auto ex = ControlExecutor::prepare(counterPlan, ControlDomain::render);
        require(ex.executor != nullptr, "AC9: counter prepare failed");
        const int frames = static_cast<int>(std::floor(40.0 * 128.0 / 48000.0 * fps));
        for (int f = 1; f <= frames; ++f) {
            const double sec = static_cast<double>(f) / fps;
            ex.executor->tick({sec, sec * 2.0, 1.0 / fps, 2.0, static_cast<std::uint64_t>(f), 4, 4}, &bank, true);
        }
        return ex.executor->registers()[2].lanes[0];
    };
    const double count30 = runAtFps(30.0);
    const double count120 = runAtFps(120.0);
    require(count30 == 1.0 && count120 == 1.0,
            "AC9/SC8: downstream stateful counter diverged across 30 Hz vs 120 Hz due to shared pulse cursor");

    // 3. Pulse ring overflow (!found) must NOT repeat a held 1.0 trigger.
    SignalHistory smallPulse(128, 128, 1, 4, SignalMode::Pulse);
    smallPulse.writeScalar(128, 1.0);
    SignalReadState ovfState{};
    const auto p1 = smallPulse.readAt(128, 48000, ovfState, true);
    require(p1.hasValue && p1.lanes[0] > 0.5, "AC9: initial smallPulse read failed");
    // Overwrite ring completely with future timestamps > 256 so readAt(256) finds no entry <= 256.
    for (std::uint64_t i = 0; i < 6; ++i) {
        smallPulse.writeScalar(1000u + i * 128u, 0.0);
    }
    const auto p2 = smallPulse.readAt(256, 48000, ovfState, true);
    require(p2.lanes[0] == 0.0, "AC9/SC8: Pulse mode repeated held 1.0 after ring overflow fallback");

    // 4. Failed RenderLoop::renderAndSubmit must NOT consume a Pulse onset.
    auto failBank = std::make_shared<SignalHistoryBank>();
    auto& failPulse = failBank->create(0, 128, 128, 1, 64, SignalMode::Pulse);
    failPulse.writeScalar(256, 1.0);
    const Plan pulseReadPlan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {{"registers", 1}, {"ops", {{{"node", "ons"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {0}}}}}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", {{{"id", 0}, {"channels", "stereo"}}}}, {"nodes", Plan::array()}, {"sinks", {{{"node", "ons"}, {"buffer", 0}, {"kind", "tap"}, {"subgraphHash", "abcd"}}}}}},
        {"analysis", {{{"id", 0}, {"node", "ons"}, {"tap", 0}, {"kind", "onset"}, {"windowSize", 128}, {"hopSize", 128}}}}
    };
    auto failExec = ControlExecutor::prepare(pulseReadPlan, ControlDomain::render);
    require(failExec.executor != nullptr, "AC9: failExec prepare failed");
    struct FailOnceObs {
        std::atomic<int> attempts{0};
        std::atomic<double> acceptedPulse{-1.0};
    };
    FailOnceObs fobs;
    struct FailOnceBackend final : public RenderTargetBackend {
        FailOnceObs& obs;
        explicit FailOnceBackend(FailOnceObs& o) : obs(o) {}
        bool configure(std::uint32_t, std::uint32_t, std::string*) override { return true; }
        AcquireStatus acquire(std::chrono::milliseconds) override {
            std::this_thread::sleep_for(3ms);
            return AcquireStatus::Optimal;
        }
        bool renderAndSubmit(const RenderFrameContext& frame) override {
            if (frame.controlRegisters.empty()) { return true; }
            const int n = obs.attempts.fetch_add(1, std::memory_order_acq_rel);
            if (n == 0) { return false; } // First frame fails!
            if (n == 1) {
                obs.acceptedPulse.store(frame.controlRegisters[0].lanes[0], std::memory_order_release);
            }
            return true;
        }
        void present() override {}
        void unconfigure() override {}
        void poll() override {}
        bool deviceLost() const override { return false; }
        std::string deviceLostReason() const override { return {}; }
    };
    RenderLoopConfig failCfg;
    failCfg.width = 4; failCfg.height = 4;
    failCfg.audioSampleRate = 48000;
    failCfg.predictAudioSeconds = [](double) { return 0.01; }; // 480 frames >= 256
    std::string failErr;
    auto failLoop = RenderLoop::open(std::make_unique<FailOnceBackend>(fobs), std::move(failCfg), &failErr);
    require(failLoop != nullptr, "AC9: RenderLoop::open failed");
    auto failBundle = std::make_unique<RenderControlBundle>();
    failBundle->revision = 1;
    failBundle->executor = std::move(failExec.executor);
    failBundle->signals = failBank;
    failLoop->setControlBundle(std::move(failBundle));
    const auto failDl = std::chrono::steady_clock::now() + 500ms;
    while (std::chrono::steady_clock::now() < failDl && fobs.attempts.load(std::memory_order_acquire) < 2) {
        std::this_thread::sleep_for(4ms);
    }
    failLoop->detachSurface();
    failLoop.reset();
    require(fobs.acceptedPulse.load(std::memory_order_acquire) > 0.5,
            "AC9/SC8: failed renderAndSubmit consumed Pulse onset before frame succeeded");

    // 5. kind="control" state key must distinguish producer op changes (damp vs integrate).
    AnalysisStateStore ctrlStore;
    Plan ctrlKeyPlan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {
            {"registers", 3},
            {"ops", {
                {{"node", "t"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}},
                {{"node", "k"}, {"op", "constant"}, {"domain", "audio"}, {"out", 1}, {"in", Plan::array()}, {"values", {0.1}}}
            }},
            {"stateful", {
                {{"node", "shared_op"}, {"op", "damp"}, {"domain", "audio"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}, {"stateVersion", 1}}
            }}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}},
        {"analysis", {{{"id", 0}, {"node", "shared_op"}, {"kind", "control"}, {"register", 2}, {"width", 1}}}}
    };
    AnalysisPrepareOptions opts;
    opts.states = &ctrlStore;
    auto prepA = AnalysisProcessor::prepare(ctrlKeyPlan, opts);
    require(prepA.processor != nullptr, "AC9: prepA failed");
    ctrlStore.commit();
    const auto* histA = prepA.signals->get(0);

    // Change producer op from damp -> integrator on same node/id/width -> must NOT reuse histA!
    ctrlKeyPlan["control"]["stateful"][0]["op"] = "integrator";
    ctrlKeyPlan["control"]["stateful"][0]["in"] = {0};
    auto prepB = AnalysisProcessor::prepare(ctrlKeyPlan, opts);
    require(prepB.processor != nullptr, "AC9: prepB failed");
    ctrlStore.commit();
    require(prepB.signals->get(0) != histA,
            "AC9/SC8: kind='control' reused SignalHistory across producer op change (damp -> integrator)");
}

// AC1 (reused revision), AC2/AC3 (20-swap retention), AC5 (post-flush synced swap), AC10/SC7 (deferred arming).
void testRound2EdgeCasesAC1AC3AC5AC10() {
    // 1. AC1: Reused revision number (rev 1 -> rev 1) activates cleanly via distinct monotonic tokens.
    {
        AnalysisThread thread(200us);
        AnalysisSpec spec;
        spec.id = 0; spec.node = "lvl"; spec.tapSinkIndex = 0; spec.kind = AnalysisKind::Level;
        spec.windowSize = 128; spec.hopSize = 128;
        auto prep1 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&spec, 1));
        auto prep2 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&spec, 1));
        auto r1 = std::make_shared<TapRing>();
        auto r2 = std::make_shared<TapRing>();
        auto b1 = std::make_unique<AnalysisBundle>();
        b1->revision = 1; b1->processor = std::move(prep1.processor); b1->signals = prep1.signals; b1->taps = {{0, r1}};
        auto b2 = std::make_unique<AnalysisBundle>();
        b2->revision = 1; b2->processor = std::move(prep2.processor); b2->signals = prep2.signals; b2->taps = {{0, r2}};
        const auto tok1 = thread.stageBundle(1, std::move(b1));
        const auto tok2 = thread.stageBundle(1, std::move(b2));
        require(tok1 >= 1 && tok2 > tok1, "AC1: stageBundle must return unique monotonic tokens");
        thread.activateToken(tok1);
        const auto dl1 = std::chrono::steady_clock::now() + 500ms;
        while (std::chrono::steady_clock::now() < dl1 && thread.activeToken() != tok1) { std::this_thread::sleep_for(2ms); }
        require(thread.activeToken() == tok1, "AC1: tok1 did not activate");
        thread.activateToken(tok2);
        const auto dl2 = std::chrono::steady_clock::now() + 500ms;
        while (std::chrono::steady_clock::now() < dl2 && thread.activeToken() != tok2) { std::this_thread::sleep_for(2ms); }
        require(thread.activeToken() == tok2 && thread.activeSignals().get() == prep2.signals.get(),
                "AC1: reused revision 1 did not activate second bundle");
    }

    // 2. AC2/AC3: 20 swaps while render holds rev 1's bank -> no fixed-16 eviction!
    {
        AnalysisThread thread(200us);
        AnalysisSpec spec;
        spec.id = 0; spec.node = "lvl"; spec.tapSinkIndex = 0; spec.kind = AnalysisKind::Level;
        spec.windowSize = 128; spec.hopSize = 128;
        std::shared_ptr<const SignalHistoryBank> heldRev1;
        std::uint64_t lastTok = 0;
        for (std::uint64_t rev = 1; rev <= 20; ++rev) {
            auto prep = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&spec, 1));
            if (rev == 1) { heldRev1 = prep.signals; }
            auto b = std::make_unique<AnalysisBundle>();
            b->revision = rev; b->processor = std::move(prep.processor); b->signals = prep.signals;
            lastTok = thread.stageBundle(rev, std::move(b));
            thread.activateToken(lastTok);
        }
        const auto dl = std::chrono::steady_clock::now() + 1000ms;
        while (std::chrono::steady_clock::now() < dl && thread.activeToken() != lastTok) { std::this_thread::sleep_for(2ms); }
        require(thread.activeToken() == lastTok, "AC2/AC3: 20th bundle did not activate");
        require(thread.signalHistoryForRevision(1).get() == heldRev1.get(),
                "AC2/AC3: rev 1 bank was evicted despite render holding a live reference");
    }

    // 3. AC5: Post-flush (clockGeneration == 1) synced swap must wait for streamFrame 4800, not swap immediately.
    {
        AudioAppliedTable applied(4);
        applied.setDeviceRunning(true);
        applied.setClockGeneration(1); // Post-flush generation 1!
        applied.storePlan({2, 4800, 1});
        std::atomic<double> audioSec{0.02}; // 960 < 4800
        std::atomic<std::uint64_t> lastRev{0};
        struct GenBackend final : public RenderTargetBackend {
            std::atomic<std::uint64_t>& rev;
            explicit GenBackend(std::atomic<std::uint64_t>& r) : rev(r) {}
            bool configure(std::uint32_t, std::uint32_t, std::string*) override { return true; }
            AcquireStatus acquire(std::chrono::milliseconds) override { std::this_thread::sleep_for(3ms); return AcquireStatus::Optimal; }
            bool renderAndSubmit(const RenderFrameContext& frame) override {
                rev.store(frame.controlRevision, std::memory_order_release);
                return true;
            }
            void present() override {}
            void unconfigure() override {}
            void poll() override {}
            bool deviceLost() const override { return false; }
            std::string deviceLostReason() const override { return {}; }
        };
        const Plan p = {
            {"schemaVersion", 1}, {"revision", 2},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
            {"params", Plan::array()}, {"slots", Plan::array()},
            {"control", {{"registers", 1}, {"ops", {{{"node", "c"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}}}}, {"stateful", Plan::array()}}},
            {"render", {{"passes", Plan::array()}}},
            {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
        };
        auto exec = ControlExecutor::prepare(p, ControlDomain::render);
        RenderLoopConfig cfg;
        cfg.width = 4; cfg.height = 4;
        cfg.audioSampleRate = 48000;
        cfg.audioApplied = &applied;
        cfg.predictAudioSeconds = [&audioSec](double) { return audioSec.load(std::memory_order_acquire); };
        std::string err;
        auto loop = RenderLoop::open(std::make_unique<GenBackend>(lastRev), std::move(cfg), &err);
        require(loop != nullptr, "AC5: RenderLoop::open failed");
        auto bundle = std::make_unique<RenderControlBundle>();
        bundle->revision = 2; bundle->synced = true; bundle->executor = std::move(exec.executor);
        loop->setControlBundle(std::move(bundle));
        std::this_thread::sleep_for(40ms);
        require(lastRev.load(std::memory_order_acquire) == 0,
                "AC5: post-flush synced rev 2 swapped prematurely because clockGeneration did not match applied table");
        audioSec.store(0.15, std::memory_order_release); // 7200 >= 4800
        const auto dl = std::chrono::steady_clock::now() + 500ms;
        while (std::chrono::steady_clock::now() < dl && lastRev.load(std::memory_order_acquire) != 2) {
            std::this_thread::sleep_for(4ms);
        }
        const auto got = lastRev.load(std::memory_order_acquire);
        loop->detachSurface();
        loop.reset();
        require(got == 2, "AC5: post-flush synced rev 2 did not activate once audibleFrame >= 4800");
    }

    // 4. AC10/SC7: Deferred arming avoids premature lateReads before activation, and preserves
    //    existing firstDueFrame across a swap during 4096-FFT warm-up (quantum 31, writeCount == 0).
    {
        AnalysisSpec fftSpec;
        fftSpec.id = 0; fftSpec.node = "spec"; fftSpec.tapSinkIndex = 0;
        fftSpec.kind = AnalysisKind::Spectrum; fftSpec.windowSize = 4096; fftSpec.hopSize = 128;
        fftSpec.bandLowHz = 200.0; fftSpec.bandHighHz = 1000.0;
        AnalysisPrepareOptions opts;
        opts.deferArmUntilActivation = true;
        auto prep = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&fftSpec, 1), opts);
        require(prep.processor != nullptr && prep.signals && prep.signals->get(0), "AC10: prepare failed");
        auto* h = prep.signals->get(0);
        require(!h->isArmed(), "AC10: deferred-arm channel should start unarmed");
        SignalReadState st{};
        const auto early = h->readAt(13056, 48000, st, true);
        require(!early.late, "AC10/SC7: unactivated live channel reported false lateRead");

        // Activate at streamFrame 0 -> firstDueFrame becomes 4096.
        prep.signals->armEpochOnce(0);
        require(h->isArmed() && h->firstDueFrame() == 4096, "AC10: armEpochOnce(0) did not set firstDueFrame=4096");
        // Swap at quantum 31 (frame 3968, writeCount still 0) -> armEpochOnce(3968) MUST NOT postpone deadline!
        prep.signals->armEpochOnce(3968);
        require(h->firstDueFrame() == 4096,
                "AC10/SC7: armEpochOnce postponed firstDueFrame during 4096-FFT warm-up swap");
        // At audibleFrame 4096 with no write yet, it MUST report late == true!
        const auto due = h->readAt(4096, 48000, st, true);
        require(due.late, "AC10/SC7: armed channel at firstDueFrame 4096 did not report lateRead");
    }
}

// AC11/SC9 & SC10: Standalone prepare validators must reject invalid kind="control" audio register/width,
// undeclared signal.read without analysis key, and invalid AnalysisKind / LevelMode enums.
void testStandaloneValidatorsAndEnumsAC11SC10() {
    Registry reg;
    registerControlOperations(reg);
    registerAudioKernels(reg);
    reg.modules.emplace("sources.solid@1", ModuleDefinition{{}, 1, false, "premultiplied", false});

    // AC11: RenderSchedule::prepare must reject kind="control" pointing at nonexistent audio register.
    const Plan badCtrlReg = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {
            {"registers", 2},
            {"ops", {
                {{"node", "c0"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0, 0.0, 0.0, 1.0}}},
                {{"node", "d"}, {"op", "signal.read"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {0}}}
            }},
            {"stateful", Plan::array()}
        }},
        {"render", {
            {"passes", {{
                {"node", "solid"}, {"module", "sources.solid@1"}, {"inputs", Plan::object()},
                {"uniforms", {0}}, {"retention", "retained"},
                {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "encoded-sdr"}, {"alpha", "premultiplied"}}}
            }}},
            {"present", {{"source", "solid"}, {"colorSpace", "srgb"}}}
        }},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}},
        {"analysis", {{{"id", 0}, {"node", "d"}, {"kind", "control"}, {"register", 99}, {"width", 1}}}}
    };
    require(!RenderSchedule::prepare(badCtrlReg, reg).schedule,
            "AC11/SC9: RenderSchedule::prepare accepted kind='control' with missing audio register 99");

    // AC11: wrong width on kind="control" rejected in RenderSchedule, AnalysisProcessor, and ControlExecutor.
    Plan badCtrlWidth = badCtrlReg;
    badCtrlWidth["control"]["ops"].push_back({{"node", "a0"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0, 2.0}}});
    badCtrlWidth["analysis"][0]["register"] = 0;
    badCtrlWidth["analysis"][0]["width"] = 1; // mismatch: audio reg 0 is width 2!
    require(!RenderSchedule::prepare(badCtrlWidth, reg).schedule,
            "AC11/SC9: RenderSchedule::prepare accepted mismatched kind='control' width");
    require(!AnalysisProcessor::prepare(badCtrlWidth).processor,
            "AC11/SC9: AnalysisProcessor::prepare accepted mismatched kind='control' width");
    require(!ControlExecutor::prepare(badCtrlWidth, ControlDomain::render).executor,
            "AC11/SC9: ControlExecutor::prepare accepted mismatched kind='control' width");

    // AC11: ControlExecutor::prepare must reject signal.read when plan has NO analysis section.
    Plan noAnalysis = badCtrlReg;
    noAnalysis.erase("analysis");
    require(!ControlExecutor::prepare(noAnalysis, ControlDomain::render).executor,
            "AC11/SC9: ControlExecutor::prepare accepted signal.read with missing analysis key");

    // SC10: Invalid enum values passed to AnalysisProcessor::prepare must be rejected.
    AnalysisSpec badKindSpec;
    badKindSpec.id = 0; badKindSpec.node = "bad"; badKindSpec.tapSinkIndex = 0;
    badKindSpec.kind = static_cast<AnalysisKind>(99); // NOLINT(clang-analyzer-optin.core.EnumCastOutOfRange)
    badKindSpec.windowSize = 128; badKindSpec.hopSize = 128;
    require(!AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&badKindSpec, 1)).processor,
            "SC10: AnalysisProcessor::prepare accepted unknown AnalysisKind enum (99)");

    AnalysisSpec badModeSpec;
    badModeSpec.id = 0; badModeSpec.node = "badm"; badModeSpec.tapSinkIndex = 0;
    badModeSpec.kind = AnalysisKind::Level;
    badModeSpec.mode = static_cast<LevelMode>(99); // NOLINT(clang-analyzer-optin.core.EnumCastOutOfRange)
    badModeSpec.windowSize = 128; badModeSpec.hopSize = 128;
    require(!AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&badModeSpec, 1)).processor,
            "SC10: AnalysisProcessor::prepare accepted unknown LevelMode enum (99)");
}

// AC2_4/SC2_4: ControlExecutor::reposition() must reset stateful blocks so an integrator
// does not freeze at its stale future value after a backward jump.
void testRepositionResetsStatefulIntegratorAC2_4() {
    const Plan integPlan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {
            {"registers", 2},
            {"ops", {
                {{"node", "one"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}}
            }},
            {"stateful", {
                {{"node", "acc"}, {"op", "integrator"}, {"domain", "render"}, {"out", 1}, {"in", {0}}, {"values", Plan::array()}, {"stateVersion", 1}}
            }}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
    };
    auto ex = ControlExecutor::prepare(integPlan, ControlDomain::render);
    require(ex.executor != nullptr, "AC2_4: prepare failed");
    // Advance in 0.1s increments to 0.5s (integrator reaches ~0.5).
    for (int i = 1; i <= 5; ++i) {
        const double t = i * 0.1;
        require(ex.executor->tick({t, t * 2.0, 0.1, 2.0, static_cast<std::uint64_t>(i), 4, 4}).accepted,
                "AC2_4: forward tick failed");
    }
    const double beforeJump = ex.executor->registers()[1].lanes[0];
    require(beforeJump > 0.45 && beforeJump < 0.55, "AC2_4: integrator did not reach ~0.5");

    // Backward reposition to 0.1s, then advance to 0.15s: must integrate ~0.05, NOT stay frozen at ~0.5!
    ex.executor->reposition(0.1);
    require(ex.executor->tick({0.1, 0.2, 0.016, 2.0, 6, 4, 4}).accepted, "AC2_4: repositioned tick at 0.1 failed");
    const double atAnchor = ex.executor->registers()[1].lanes[0];
    require(atAnchor < 0.02, "AC2_4/SC2_4: reposition leaked stale future integrator state");
    require(ex.executor->tick({0.15, 0.3, 0.05, 2.0, 7, 4, 4}).accepted, "AC2_4: tick at 0.15 failed");
    const double afterStep = ex.executor->registers()[1].lanes[0];
    require(afterStep > 0.03 && afterStep < 0.08,
            "AC2_4/SC2_4: reposition froze integrator block.completed instead of stepping from 0.1 to 0.15");

    // AC3_2: Exact quantum boundary 3456.0 / 48000.0 (quantum 27, where 0.072*48000/128 rounds
    // down to 26.999999999999996 without +1 ULP) must execute 0 steps and 0 accumulated state at anchor.
    constexpr double kBoundary27 = 3456.0 / 48000.0;
    ex.executor->reposition(kBoundary27);
    const auto boundaryRes = ex.executor->tick({kBoundary27, kBoundary27 * 2.0, 0.016, 2.0, 8, 4, 4});
    require(boundaryRes.accepted && boundaryRes.steps == 0 && ex.executor->registers()[1].lanes[0] == 0.0,
            "AC3_2: reposition() truncated 3456/48000 below +1 ULP boundary and executed an extra integrator step");
}

// AC2_6/SC2_5 & SC2_7: minFrame must stay enforced after hasRead, and reset() must not suppress pulses.
void testSignalHistoryAnchorAndResetAC2_6SC2_7() {
    // 1. AC2_6/SC2_5: delayed pre-anchor write after an in-range read must NOT fire.
    {
        SignalHistory pulse(128, 128, 1, 64, SignalMode::Pulse);
        SignalReadState st{};
        SignalHistory::anchorReader(st, 500);
        pulse.writeScalar(512, 0.0);
        const auto r1 = pulse.readAt(512, 48000, st, true);
        require(r1.hasValue && r1.lanes[0] == 0.0, "AC2_6: initial read at 512 failed");
        // Delayed pre-anchor onset arrives after hasRead became true.
        pulse.writeScalar(400, 1.0);
        const auto r2 = pulse.readAt(640, 48000, st, true);
        require(r2.lanes[0] == 0.0,
                "AC2_6/SC2_5: delayed pre-anchor onset fired because minFrame was gated by !hasRead");
    }

    // 2. SC2_7: reset() must not restart seq below existing reader lastSeq and suppress post-reset pulses.
    {
        SignalHistory pulse(128, 128, 1, 64, SignalMode::Pulse);
        SignalReadState st{};
        for (std::uint64_t q = 1; q <= 10; ++q) {
            pulse.writeScalar(q * 128, 0.0);
        }
        const auto r1 = pulse.readAt(1280, 48000, st, true);
        require(r1.hasValue && r1.lanes[0] == 0.0, "SC2_7: pre-reset read failed");
        pulse.reset();
        require(pulse.stats().writes == 0, "SC2_7: stats().writes should report 0 immediately after reset()");
        pulse.writeScalar(128, 1.0);
        const auto r2 = pulse.readAt(128, 48000, st, true);
        require(r2.hasValue && r2.lanes[0] > 0.5,
                "SC2_7: SignalHistory::reset() restarted seq at 1 and suppressed post-reset pulse");
    }
}

// AC2_7: LiveSession::setParam with mismatched width on an audioConstant slot must preserve prior value.
void testAudioConstantWidthMismatchAC2_7() {
    const Plan plan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
        {"params", {
            {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440.0}},
            {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.1}},
            {{"slot", 2}, {"node", "shared_damp"}, {"field", "target"}, {"smooth", "none"}, {"sync", "synced"}, {"value", 0.2}, {"audioConstant", 0}},
            {{"slot", 3}, {"node", "shared_damp"}, {"field", "time"}, {"smooth", "none"}, {"sync", "synced"}, {"value", 0.005}, {"audioConstant", 1}}
        }},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 3},
            {"ops", {
                {{"node", "shared_damp"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Plan::array()}, {"values", {0.2}}},
                {{"node", "shared_damp"}, {"op", "constant"}, {"domain", "audio"}, {"out", 1}, {"in", Plan::array()}, {"values", {0.005}}}
            }},
            {"stateful", {
                {{"node", "shared_damp"}, {"op", "damp"}, {"domain", "audio"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}, {"stateVersion", 1}}
            }}
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
            {"sinks", {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "abcd1234"}}}}
        }},
        {"analysis", {
            {{"id", 0}, {"node", "shared_damp"}, {"kind", "control"}, {"register", 2}, {"width", 1}}
        }}
    };
    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.requestRealtimeClass = false;
    std::string err;
    auto session = LiveSession::open(cfg, &err);
    require(session != nullptr, "AC2_7: LiveSession::open failed");
    session->update(plan.dump());
    require(session->waitForRevision(1, 2000ms), "AC2_7: rev 1 not applied");
    const auto dl1 = std::chrono::steady_clock::now() + 1500ms;
    std::shared_ptr<const SignalHistoryBank> bank;
    while (std::chrono::steady_clock::now() < dl1) {
        bank = session->signalHistoryForRevision(1);
        if (bank && bank->get(0) && bank->get(0)->stats().writes >= 10) { break; }
        std::this_thread::sleep_for(5ms);
    }
    require(bank && bank->get(0) && bank->get(0)->stats().writes >= 10, "AC2_7: no writes");

    // Write a mismatched width-2 vector into scalar audioConstant slot 2 -> MUST be ignored, keeping ~0.2!
    const std::array<double, 2> badVec{0.95, 0.5};
    require(session->setParam(2, badVec), "AC2_7: setParam write failed");
    std::this_thread::sleep_for(80ms);
    SignalReadState st{};
    const auto cur = bank->get(0)->readAt(session->stats().streamFrame, 48000, st, false);
    require(cur.hasValue && cur.lanes[0] < 0.35,
            "AC2_7: mismatched vector setParam silently truncated into scalar audioConstant register");
}

// AC2_1/SC2_1 (activation queue saturation), AC2_2/SC2_2 (displaced staged cancellation),
// AC2_3/SC2_3 (single authoritative clockGeneration), AC2_5/SC2_6 (concurrent wrap pulse scan),
// and AC2_8 (activeSignals visible before token/revision release).
void testRound3QueueCancelWrapAndVisibility() {
    // 1. AC2_1/SC2_1 & SC3_1: Deterministic ActivationQueue saturation & recovery
    //    (worker constructed paused via startWorker=false; zero sleep races).
    {
        AnalysisThread thread(200us, 2, /*startWorker=*/false);
        AnalysisSpec spec;
        spec.id = 0; spec.node = "lvl"; spec.tapSinkIndex = 0; spec.kind = AnalysisKind::Level;
        spec.windowSize = 128; spec.hopSize = 128;
        auto makeBundle = [&](std::uint64_t rev) {
            auto prep = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&spec, 1));
            auto b = std::make_unique<AnalysisBundle>();
            b->revision = rev; b->processor = std::move(prep.processor); b->signals = prep.signals;
            return b;
        };
        const auto t1 = thread.stageBundle(1, makeBundle(1));
        const auto t2 = thread.stageBundle(2, makeBundle(2));
        const auto t3 = thread.stageBundle(3, makeBundle(3));
        require(thread.canActivate(), "AC2_1: empty queue should have room");
        require(thread.activateToken(t1), "AC2_1: push 1 should succeed");
        require(thread.activateToken(t2), "AC2_1: push 2 should succeed");
        require(!thread.canActivate(), "AC2_1: full queue (cap 2) must report canActivate()==false");
        require(!thread.activateToken(t3), "AC2_1: push 3 on full queue must fail");
        // Now start worker -> drains t1 & t2 deterministically, then push deferred t3.
        thread.start();
        const auto dl1 = std::chrono::steady_clock::now() + 1000ms;
        while (std::chrono::steady_clock::now() < dl1 && !thread.canActivate()) {
            std::this_thread::sleep_for(2ms);
        }
        require(thread.canActivate(), "AC2_1: queue never recovered room");
        require(thread.activateToken(t3), "AC2_1: deferred push 3 failed after drain");
        const auto dl2 = std::chrono::steady_clock::now() + 1000ms;
        while (std::chrono::steady_clock::now() < dl2 && thread.activeToken() != t3) {
            std::this_thread::sleep_for(2ms);
        }
        require(thread.activeToken() == t3 && thread.activeRevision() == 3,
                "AC2_1/SC2_1: deferred token t3 never activated cleanly");
    }

    // 2. AC2_2/SC2_2: Displaced untaken staged bundle is cancelled & destroyed immediately.
    {
        AnalysisThread thread(200us);
        AnalysisSpec spec;
        spec.id = 0; spec.node = "lvl"; spec.tapSinkIndex = 0; spec.kind = AnalysisKind::Level;
        spec.windowSize = 128; spec.hopSize = 128;
        auto prep1 = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&spec, 1));
        const std::weak_ptr<SignalHistoryBank> weakBank1 = prep1.signals;
        auto b1 = std::make_unique<AnalysisBundle>();
        b1->revision = 1; b1->processor = std::move(prep1.processor); b1->signals = std::move(prep1.signals);
        const auto t1 = thread.stageBundle(1, std::move(b1));
        require(thread.stagedCount() == 1 && !weakBank1.expired(), "AC2_2: staged bundle should be alive");
        require(thread.cancelStagedToken(t1), "AC2_2: cancelStagedToken(t1) returned false");
        require(thread.stagedCount() == 0 && weakBank1.expired(),
                "AC2_2/SC2_2: cancelled staged bundle was not removed and destroyed immediately");
    }

    // 3. AC2_3/SC2_3: Single authoritative clockGeneration on AudioAppliedTable matches LiveSession after reroute.
    {
        LiveConfig cfg;
        cfg.sampleRate = 48000;
        cfg.requestRealtimeClass = false;
        std::string err;
        auto session = LiveSession::open(cfg, &err);
        require(session != nullptr, "AC2_3: LiveSession::open failed");
        require(session->clockGeneration() == session->audioApplied().clockGeneration(),
                "AC2_3: initial clockGeneration mismatch");
        session->simulateDeviceChangeForTest();
        const auto dl = std::chrono::steady_clock::now() + 1000ms;
        while (std::chrono::steady_clock::now() < dl && session->clockGeneration() == 0) {
            std::this_thread::sleep_for(5ms);
        }
        require(session->clockGeneration() >= 1 &&
                session->clockGeneration() == session->audioApplied().clockGeneration(),
                "AC2_3/SC2_3: clockGeneration diverged from AudioAppliedTable after flush");
    }

    // 4. AC2_5/SC2_6 & AC3_3: Concurrent circular-buffer wrap stress on Pulse SignalHistory
    //    must never double-deliver an onset across strictly advancing audible frames.
    {
        constexpr std::uint64_t kTotalQuanta = 4000;
        constexpr std::uint64_t kOnsetStride = 50;
        constexpr std::uint64_t kMaxTrueOnsets = kTotalQuanta / kOnsetStride;
        SignalHistory pulse(128, 128, 1, 8, SignalMode::Pulse); // tiny ring (8 slots) forces rapid wrap
        std::atomic<bool> readerReady{false};
        std::atomic<bool> done{false};
        std::atomic<std::uint64_t> readsDuringWrite{0};
        std::thread writer([&]() {
            while (!readerReady.load(std::memory_order_acquire)) { std::this_thread::yield(); }
            for (std::uint64_t q = 1; q <= kTotalQuanta; ++q) {
                pulse.writeScalar(q * 128, (q % kOnsetStride == 0) ? 1.0 : 0.0);
                // Pacing handshake every 500 writes guarantees true concurrent read-during-write overlap.
                if (q % 500 == 0 && q < kTotalQuanta) {
                    const std::uint64_t minReads = q / 500;
                    while (readsDuringWrite.load(std::memory_order_acquire) < minReads) {
                        std::this_thread::yield();
                    }
                } else if (q % 16 == 0) {
                    std::this_thread::yield();
                }
            }
            done.store(true, std::memory_order_release);
        });
        SignalReadState st{};
        std::uint64_t lastFrame = 0;
        std::uint64_t ones = 0;
        readerReady.store(true, std::memory_order_release);
        while (!done.load(std::memory_order_acquire) || lastFrame < kTotalQuanta * 128) {
            const std::uint64_t curWrites = pulse.stats().writes;
            const std::uint64_t target = curWrites * 128;
            if (target > lastFrame) {
                const bool writerActive = !done.load(std::memory_order_acquire);
                lastFrame = target;
                const auto r = pulse.readAt(target, 48000, st, true);
                if (writerActive) {
                    readsDuringWrite.fetch_add(1, std::memory_order_release);
                }
                if (r.hasValue && r.lanes[0] > 0.5) { ++ones; }
            } else {
                std::this_thread::yield();
            }
        }
        writer.join();
        require(readsDuringWrite.load(std::memory_order_acquire) >= 4,
                "AC3_3: concurrent wrap stress did not observe >= 4 advancing reads during active writes");
        require(ones <= kMaxTrueOnsets,
                "AC2_5/SC2_6: concurrent wrap double-delivered onset pulses across advancing audible frames");
    }

    // 5. AC2_8: Observing activeToken() == tokN must already see bankN in activeSignals().
    {
        AnalysisThread thread(100us);
        AnalysisSpec spec;
        spec.id = 0; spec.node = "lvl"; spec.tapSinkIndex = 0; spec.kind = AnalysisKind::Level;
        spec.windowSize = 128; spec.hopSize = 128;
        for (std::uint64_t i = 1; i <= 25; ++i) {
            auto prep = AnalysisProcessor::prepare(48000, 2, std::span<const AnalysisSpec>(&spec, 1));
            const auto* expectedPtr = prep.signals.get();
            auto b = std::make_unique<AnalysisBundle>();
            b->revision = i; b->processor = std::move(prep.processor); b->signals = prep.signals;
            const auto tok = thread.stageBundle(i, std::move(b));
            thread.activateToken(tok);
            const auto dl = std::chrono::steady_clock::now() + 500ms;
            while (std::chrono::steady_clock::now() < dl && thread.activeToken() != tok) {}
            require(thread.activeToken() == tok, "AC2_8: token did not activate");
            require(thread.activeSignals().get() == expectedPtr,
                    "AC2_8: activeSignals() lagged behind activeToken() release");
        }
    }
}

} // namespace

int main() {
    const std::pair<const char*, void (*)()> tests[] = {
        {"testTapRingZeroAllocAndDrop", testTapRingZeroAllocAndDrop},
        {"testSignalHistoryD7hLateAndStale", testSignalHistoryD7hLateAndStale},
        {"testAnalysisProcessorAlgorithmsAndZeroAlloc", testAnalysisProcessorAlgorithmsAndZeroAlloc},
        {"testPlanLoaderAndControlExecutorSignalRead", testPlanLoaderAndControlExecutorSignalRead},
        {"testLiveSessionTapZeroAllocAndAnalysisThread", testLiveSessionTapZeroAllocAndAnalysisThread},
        {"testLiveSessionCompiledMixedPlanA1", testLiveSessionCompiledMixedPlanA1},
        {"testLiveRenderLoopConsumesSignalHistoryA2", testLiveRenderLoopConsumesSignalHistoryA2},
        {"testStagedBundleActivationAndRetentionA3S4", testStagedBundleActivationAndRetentionA3S4},
        {"testUnrelatedSwapPreservesAnalysisStateA4", testUnrelatedSwapPreservesAnalysisStateA4},
        {"testSharedStatefulControlSignalA9", testSharedStatefulControlSignalA9},
        {"testDroppedQuantumGapHandlingA5", testDroppedQuantumGapHandlingA5},
        {"testFairBoundedDrainingA6", testFairBoundedDrainingA6},
        {"testSignalHistoryWarmupA10", testSignalHistoryWarmupA10},
        {"testSignalHistoryRewindS15", testSignalHistoryRewindS15},
        {"testNumericSafetyFltMaxA11", testNumericSafetyFltMaxA11},
        {"testPublicPrepareValidationA12", testPublicPrepareValidationA12},
        {"testRenderScheduleAndSignalWidthA13A14", testRenderScheduleAndSignalWidthA13A14},
        {"testSignalWidthMatchA14", testSignalWidthMatchA14},
        {"testOnsetIntervalAcrossFrameRatesA16", testOnsetIntervalAcrossFrameRatesA16},
        {"testSpectrumBinSelectionS16", testSpectrumBinSelectionS16},
        {"testRevisionZeroAndReusedRevisionAC1", testRevisionZeroAndReusedRevisionAC1},
        {"testOrderedIntermediateDrainingAC2", testOrderedIntermediateDrainingAC2},
        {"testIdleRenderLoopSyncedBundleSC4", testIdleRenderLoopSyncedBundleSC4},
        {"testBackwardClockCorrectionAC6", testBackwardClockCorrectionAC6},
        {"testLiveSetParamUpdatesSharedControlAC8", testLiveSetParamUpdatesSharedControlAC8},
        {"testPulseCursorEdgeCasesAC9", testPulseCursorEdgeCasesAC9},
        {"testRound2EdgeCasesAC1AC3AC5AC10", testRound2EdgeCasesAC1AC3AC5AC10},
        {"testStandaloneValidatorsAndEnumsAC11SC10", testStandaloneValidatorsAndEnumsAC11SC10},
        {"testRepositionResetsStatefulIntegratorAC2_4", testRepositionResetsStatefulIntegratorAC2_4},
        {"testSignalHistoryAnchorAndResetAC2_6SC2_7", testSignalHistoryAnchorAndResetAC2_6SC2_7},
        {"testAudioConstantWidthMismatchAC2_7", testAudioConstantWidthMismatchAC2_7},
        {"testRound3QueueCancelWrapAndVisibility", testRound3QueueCancelWrapAndVisibility},
    };
    int failed = 0;
    for (const auto& [name, fn] : tests) {
        try {
            fn();
        } catch (const std::exception& error) {
            std::cerr << "FAIL [" << name << "]: " << error.what() << '\n';
            ++failed;
        }
    }
    if (failed > 0) {
        std::cerr << failed << " test(s) failed\n";
        return 1;
    }
    std::cout << "Realtime analysis, taps and signal history checks passed\n";
    return 0;
}
