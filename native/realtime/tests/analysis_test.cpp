#include "nodetool/realtime/analysis.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/offline.h"
#include "nodetool/realtime/plan.h"
#include "nodetool/realtime/render.h"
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
#include <iostream>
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
        {0, "lvl_rms", 0, AnalysisKind::Level, 256, 128, LevelMode::Rms, 0, 24000, 0.15, 0.0},
        {1, "lvl_peak", 0, AnalysisKind::Level, 256, 128, LevelMode::Peak, 0, 24000, 0.15, 0.0},
        {2, "spec_1k", 0, AnalysisKind::Spectrum, 1024, 128, LevelMode::Rms, 700.0, 1300.0, 0.15, 0.0},
        {3, "spec_5k", 0, AnalysisKind::Spectrum, 1024, 128, LevelMode::Rms, 4500.0, 5500.0, 0.15, 0.0},
        {4, "onset", 0, AnalysisKind::Onset, 1024, 128, LevelMode::Rms, 0, 24000, 0.2, 0.0},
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
    bool sawOnset = false;
    for (std::uint64_t q = 13; q <= 22; ++q) {
        SignalReadState probe{};
        if (prepared.signals->get(4)->readAt(q * 128, sampleRate, probe, false).lanes[0] > 0.5) {
            sawOnset = true;
        }
    }
    require(sawOnset, "Expected onset detection trigger at silence->tone transition");
    const auto rSteadyOnset = prepared.signals->get(4)->readAt(endFrame, sampleRate, sOnset);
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

} // namespace

int main() {
    try {
        testTapRingZeroAllocAndDrop();
        testSignalHistoryD7hLateAndStale();
        testAnalysisProcessorAlgorithmsAndZeroAlloc();
        testPlanLoaderAndControlExecutorSignalRead();
        testLiveSessionTapZeroAllocAndAnalysisThread();
        std::cout << "Realtime analysis, taps and signal history checks passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
