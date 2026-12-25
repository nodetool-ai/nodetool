// WP12 live session core checks: the handoffs and retire queues of section
// 11.4 under load, slot values shared by two domains, and a session on the
// null device with plan swaps, a rejected plan, underruns and a device change.
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/continuity.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/live.h"
#include "nodetool/realtime/live_session.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <thread>

namespace {
using namespace std::chrono_literals;
using namespace nt::realtime;

void require(bool condition, const std::string& message) {
    if (!condition) { throw std::runtime_error(message); }
}

// Counts live instances, so a test can prove every object was destroyed and
// on which thread.
struct Counted final : live::Retirable {
    static inline std::atomic<int> alive{0};
    static inline std::atomic<int> destroyedOffPrepare{0};
    static inline std::atomic<std::thread::id> prepare{};
    std::uint64_t revision;
    explicit Counted(std::uint64_t r) : revision(r) { alive.fetch_add(1); }
    Counted(const Counted&) = delete;
    Counted& operator=(const Counted&) = delete;
    Counted(Counted&&) = delete;
    Counted& operator=(Counted&&) = delete;
    ~Counted() override {
        alive.fetch_sub(1);
        if (std::this_thread::get_id() != prepare.load()) { destroyedOffPrepare.fetch_add(1); }
    }
};

// Many plan and slot swaps against a realtime thread that takes at a fixed
// cadence. The retire queue (capacity maxSlots + 3) carries far more objects
// than its capacity without a deferred take, and only the prepare thread
// destroys them.
void domainSwapsUnderLoad() {
    constexpr std::size_t maxSlots = 2;
    constexpr int swaps = 20000;
    Counted::prepare = std::this_thread::get_id();
    std::uint64_t retired = 0;
    {
        live::Domain<Counted> domain(maxSlots);
        std::atomic<bool> stop{false};
        std::atomic<std::uint64_t> taken{0};
        std::atomic<std::uint64_t> seen{0};
        std::thread realtime([&] {
            std::uint64_t last = 0;
            while (!stop.load(std::memory_order_acquire)) {
                if (domain.takePending()) { taken.fetch_add(1, std::memory_order_relaxed); }
                if (const auto* plan = domain.plan()) {
                    require(plan->revision >= last, "plan revisions run in publication order");
                    last = plan->revision;
                    seen.store(last, std::memory_order_relaxed);
                }
                for (std::size_t i = 0; i < maxSlots; ++i) {
                    if (const auto* slot = domain.slot(i)) { (void)slot->value().samples.size(); }
                }
            }
        });
        for (int i = 1; i <= swaps; ++i) {
            domain.publishPlan(std::make_unique<Counted>(i));
            auto value = std::make_shared<const live::SlotValue>(live::SlotValue{"pcm", static_cast<std::uint64_t>(i), {0.0f, 1.0f}, 0, 1, {}});
            domain.publishSlot(static_cast<std::size_t>(i) % maxSlots, std::move(value));
            if (i % 64 == 0) { std::this_thread::yield(); }
        }
        const auto deadline = std::chrono::steady_clock::now() + 5s;
        while (seen.load() != swaps && std::chrono::steady_clock::now() < deadline) { std::this_thread::sleep_for(1ms); }
        stop.store(true, std::memory_order_release);
        realtime.join();
        require(seen.load() == swaps, "the realtime thread reaches the newest plan");
        require(domain.deferredTakes() == 0, "section 11.4: the retire queue never lacks room");
        domain.reclaim();
        retired = domain.retiredTotal();
        require(retired > domain.retireCapacity() * 10, "the retire queue carried many times its capacity: " + std::to_string(retired));
        require(taken.load() > domain.retireCapacity(), "the realtime thread took more plans than the queue holds");
    }
    require(Counted::alive.load() == 0, "every plan is destroyed");
    require(Counted::destroyedOffPrepare.load() == 0, "only the prepare thread destroys plans");
}

// A full retire queue refuses a push and leaves the object with the caller.
// This is the positive control for the room check behind deferredTakes.
void fullRetireQueueRefuses() {
    live::RetireQueue queue(2);
    std::unique_ptr<live::Retirable> a = std::make_unique<Counted>(10);
    std::unique_ptr<live::Retirable> b = std::make_unique<Counted>(11);
    std::unique_ptr<live::Retirable> c = std::make_unique<Counted>(12);
    require(queue.push(a) && queue.push(b), "the queue accepts its capacity");
    require(!queue.hasRoom() && !queue.push(c) && c, "a full queue refuses and leaves the object with the caller");
    require(queue.drain() == 2 && queue.hasRoom(), "drain frees the queue");
    c.reset();
    require(Counted::alive.load() == 0, "all queue objects destroyed");
}

// A slot value read by both domains has one reference per domain, and the
// prepare thread drops the last one.
void slotValueSharedByTwoDomains() {
    Counted::prepare = std::this_thread::get_id();
    live::Domain<Counted> render(1);
    live::Domain<Counted> audio(1);
    std::weak_ptr<const live::SlotValue> first;
    std::atomic<bool> stop{false};
    std::atomic<long> maxRefs{0};
    const auto consume = [&](live::Domain<Counted>& domain) {
        while (!stop.load(std::memory_order_acquire)) {
            domain.takePending();
            if (const auto* slot = domain.slot(0)) {
                const long refs = slot->useCount();
                long seen = maxRefs.load();
                while (refs > seen && !maxRefs.compare_exchange_weak(seen, refs)) {}
            }
        }
    };
    std::thread renderThread(consume, std::ref(render));
    std::thread audioThread(consume, std::ref(audio));
    for (int i = 0; i < 5000; ++i) {
        auto value = std::make_shared<const live::SlotValue>(live::SlotValue{"pcm", static_cast<std::uint64_t>(i), {}, 0, 1, {}});
        if (i == 0) { first = value; }
        render.publishSlot(0, value);
        audio.publishSlot(0, std::move(value));
    }
    std::this_thread::sleep_for(20ms);
    stop.store(true);
    renderThread.join();
    audioThread.join();
    require(maxRefs.load() <= 2, "a slot value has at most one reference per domain");
    require(render.slot(0) && audio.slot(0) && render.slot(0)->value().version == 4999 &&
                audio.slot(0)->value().version == 4999, "both domains hold the newest value");
    require(render.slot(0)->useCount() == 2, "the newest value is referenced by both domains");
    render.reclaim();
    audio.reclaim();
    require(first.expired(), "the prepare thread released the first value");
}

std::string tonePlan(std::uint64_t revision, double gain, double frequency = 440, const char* sync = "audio",
                     unsigned gainSlot = 1, const char* subgraphHash = "00000001") {
    nlohmann::json plan = {
        {"schemaVersion", 1}, {"revision", revision},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
        {"params", nlohmann::json::array({
            {{"slot", 0}, {"node", "tone"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", frequency}},
            {{"slot", gainSlot}, {"node", "tone"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", sync}, {"value", gain}}})},
        {"slots", nlohmann::json::array()},
        {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
        {"render", {{"passes", nlohmann::json::array()}}},
        {"audio", {
            {"buffers", nlohmann::json::array({{{"id", 0}, {"channels", "stereo"}}})},
            {"nodes", nlohmann::json::array({{{"node", "tone"}, {"kernel", "oscillator"}, {"stateVersion", 1},
                {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {0, gainSlot}}}})},
            {"sinks", nlohmann::json::array({{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", subgraphHash}}})}}}};
    return plan.dump();
}

struct AudioThreadProbe {
    std::atomic<bool> entered{false};
    std::atomic<bool> counterWorks{false};
    std::atomic<std::int64_t> allocations{-1};
};

void sessionOnNullDevice() {
    AudioThreadProbe probe;
    LiveAudioThreadHooks hooks;
    hooks.user = &probe;
    hooks.loopEnter = [](void* user) {
#ifndef NT_SANITIZED
        // The counter is per thread, so its control runs on the audio thread.
        static_cast<AudioThreadProbe*>(user)->counterWorks.store(nt::testing::countsAnAllocation());
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        static_cast<AudioThreadProbe*>(user)->entered.store(true);
    };
    hooks.loopExit = [](void* user) {
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        static_cast<AudioThreadProbe*>(user)->allocations.store(static_cast<std::int64_t>(nt::testing::allocations));
#else
        static_cast<AudioThreadProbe*>(user)->allocations.store(0);
        static_cast<AudioThreadProbe*>(user)->counterWorks.store(true);
#endif
    };

    std::string error;
    LiveConfig bad;
    bad.sampleRate = 22050;
    require(!LiveSession::open(bad, &error) && !error.empty(), "an unsupported session rate is rejected");

    LiveConfig config;
    config.sampleRate = 48000;
    config.requestRealtimeClass = true;
    {
        auto session = LiveSession::open(config, &error, hooks);
        require(session != nullptr, "the session opens on the null device: " + error);
        require(probe.entered.load(), "the audio render thread runs");
        auto stats = session->stats();
        require(stats.realtimeRequested, "the realtime class is requested");
        // Linux grants SCHED_FIFO only with CAP_SYS_NICE: either answer is valid,
        // and the stats report it.
        std::cout << "realtime class granted: " << (stats.realtimeGranted ? "yes" : "no") << '\n';
        require(stats.leadFrames >= std::int64_t{8} * 128 || stats.callbackFrames == 0, "the ring lead is at least 8 quanta");

        session->update(tonePlan(1, 0.25));
        require(session->waitForRevision(1, 2s), "the first plan runs");
        session->update("{\"schemaVersion\": 1}");
        {
            const auto dl = std::chrono::steady_clock::now() + 2s;
            while (session->stats().rejectedPlans < 1 && std::chrono::steady_clock::now() < dl) {
                std::this_thread::sleep_for(1ms);
            }
        }
        auto mismatch = nlohmann::json::parse(tonePlan(2, 0.25));
        mismatch["session"]["sampleRate"] = 44100;
        session->update(mismatch.dump());
        {
            const auto dl = std::chrono::steady_clock::now() + 2s;
            while (session->stats().rejectedPlans < 2 && std::chrono::steady_clock::now() < dl) {
                std::this_thread::sleep_for(1ms);
            }
        }
        // Many swaps, faster than the audio thread takes them.
        for (std::uint64_t revision = 3; revision <= 400; ++revision) {
            session->update(tonePlan(revision, revision % 2 ? 0.2 : 0.3, 220 + static_cast<double>(revision)));
        }
        require(session->waitForRevision(400, 5s), "the newest plan runs after many swaps");
        stats = session->stats();
        require(stats.rejectedPlans == 2, "both invalid plans are rejected");
        const auto rejection = session->lastRejection();
        require(rejection && rejection->reason == "session", "the last rejection names the session mismatch");
        require(stats.planRevision == 400, "a rejected plan leaves the active plan running");
        require(stats.publishedPlans + stats.coalescedPlans == 399, "every valid plan is published or coalesced");
        require(stats.planSwaps + stats.unconsumedPlans == stats.publishedPlans, "each published plan is taken or replaced unconsumed");
        require(stats.deferredTakes == 0, "the retire queue never lacked room");
        // Section 11.3: every swap linked the tone's state, the store holds
        // one block, and an unchanged subgraphHash never ran a ramp.
        require(stats.linkedStates == 1 && stats.stateBlocks == 1, "the oscillator's state follows it across swaps");
        require(stats.sinkRamps == 0, "an unchanged subgraphHash runs no ramp");
        session->update(tonePlan(401, 0.3, 621, "audio", 1, "00000002"));
        require(session->waitForRevision(401, 2s), "the edited plan runs");
        require(session->stats().sinkRamps == 1, "a changed subgraphHash runs one ramp");
        auto crowded = nlohmann::json::parse(tonePlan(402, 0.3));
        for (unsigned i = 1; i <= SinkContinuity::kCapacity; ++i) {
            crowded["audio"]["sinks"].push_back({{"node", "out" + std::to_string(i)}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00000001"}});
        }
        session->update(crowded.dump());
        const auto limitDeadline = std::chrono::steady_clock::now() + 2s;
        while (session->stats().rejectedPlans < 3 && std::chrono::steady_clock::now() < limitDeadline) { std::this_thread::sleep_for(1ms); }
        const auto limited = session->lastRejection();
        require(limited && limited->reason == "sink_limit" && limited->node == "out16", "too many device sinks are rejected");
        stats = session->stats();
        require(stats.planRevision == 401, "the rejected plan leaves the edited plan running");

        // Stateful control op in the audio domain: state links across swaps
        // and continues at streamFrame with zero control rejections.
        auto statefulCtrl = [&](std::uint64_t rev, double target) {
            auto doc = nlohmann::json::parse(tonePlan(rev, 0.25, 440, "audio", 1, "00000002"));
            doc["control"] = {
                {"registers", 3},
                {"ops", nlohmann::json::array({
                    {{"node", "k_t"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", nlohmann::json::array()}, {"values", {target}}},
                    {{"node", "k_tau"}, {"op", "constant"}, {"domain", "audio"}, {"out", 1}, {"in", nlohmann::json::array()}, {"values", {0.1}}},
                })},
                {"stateful", nlohmann::json::array({
                    {{"node", "c_env"}, {"op", "damp"}, {"stateVersion", 1}, {"domain", "audio"}, {"out", 2}, {"in", {0, 1}}, {"values", nlohmann::json::array()}},
                })},
            };
            doc["params"][1]["audioControl"] = 2;
            return doc.dump();
        };
        session->update(statefulCtrl(403, 0.2));
        require(session->waitForRevision(403, 2s), "first stateful control plan runs");
        session->update(statefulCtrl(404, 0.3));
        require(session->waitForRevision(404, 2s), "second stateful control plan links and continues cleanly");
        stats = session->stats();
        require(stats.controlStateBlocks == 1 && stats.linkedControlStates == 1,
                "audio-domain stateful control op links across swaps");
        require(stats.controlRejections == 0, "stateful control swap continues at streamFrame without rejection");

        // Device change: the ring is flushed and the clock gets a new generation.
        const auto generation = stats.clockGeneration;
        session->simulateDeviceChangeForTest();
        const auto deadline = std::chrono::steady_clock::now() + 2s;
        while (session->stats().clockGeneration == generation && std::chrono::steady_clock::now() < deadline) {
            std::this_thread::sleep_for(1ms);
        }
        stats = session->stats();
        require(stats.clockGeneration == generation + 1 && stats.deviceChanges == 1, "a device change starts a new clock generation");
        require(stats.flushedFrames > 0, "a device change flushes the ring");
        require(stats.underruns >= 1 && stats.missingFrames > 0, "the flushed ring underruns once");
        require(stats.leadFrames > std::int64_t{8} * 128, "an underrun raises the ring lead");
        std::this_thread::sleep_for(200ms);
        stats = session->stats();
        require(stats.callbackFrames > 9600, "the device keeps playing after the change");
        require(stats.nonFiniteSamples == 0 && stats.controlRejections == 0, "the tone renders cleanly");
    }
    require(probe.counterWorks.load(), "the allocation counter counts on the audio render thread (control)");
    require(probe.allocations.load() == 0,
            "the audio render thread allocates nothing: " + std::to_string(probe.allocations.load()));
}
} // namespace

// WP13 on the null device: plan values enter the param table, a host write
// of a synced param reaches the audio-applied table with its quantum, the
// applied plan state names the running revision, a plan slot outside the
// table is rejected, and an event the plan cannot take is dropped without
// stopping the sound.
void sessionParamsAndEvents() {
    LiveConfig config;
    config.sampleRate = 48000;
    config.maxParams = 4;
    std::string error;
    auto session = LiveSession::open(config, &error);
    require(session != nullptr, "open failed: " + error);
    session->update(tonePlan(1, 0.25, 440, "synced"));
    require(session->waitForRevision(1, 5s), "the synced plan never ran");
    ParamValue frequency;
    require(session->params().tryLoad(0, frequency) && frequency.lanes[0] == 440, "plan values did not enter the table");
    AppliedPlans plans;
    require(session->audioApplied().tryLoadPlans(plans) && plans.recent[0].planRevision == 1,
            "the applied plan state does not name the running revision");

    const double gain[] = {0.5};
    require(session->setParam(1, gain), "a param write failed");
    require(!session->setParam(4, gain), "a write outside the table succeeded");
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    AppliedParam applied;
    while (std::chrono::steady_clock::now() < deadline &&
           !(session->audioApplied().tryLoadParam(1, applied) && applied.lanes[0] == 0.5)) {
        std::this_thread::sleep_for(1ms);
    }
    require(applied.lanes[0] == 0.5 && applied.revision != 0 && applied.streamFrame > 0,
            "the synced write did not reach the audio-applied table");
    require(applied.streamFrame % 128 == 0, "the applied stream frame is not a quantum start");

    // An edit that keeps the plan's own value (0.25) must not undo the host
    // write (0.5): the table compares against the earlier plan, not itself.
    ParamValue before;
    require(session->params().tryLoad(1, before), "param read failed");
    session->update(tonePlan(2, 0.25, 440, "synced"));
    require(session->waitForRevision(2, 5s), "the second plan never ran");
    ParamValue after;
    require(session->params().tryLoad(1, after) && after.revision == before.revision && after.lanes[0] == 0.5,
            "a plan with an unchanged value replaced the host write");
    // A plan that changes the value replaces the host write.
    session->update(tonePlan(3, 0.75, 440, "synced"));
    require(session->waitForRevision(3, 5s), "the third plan never ran");
    require(session->params().tryLoad(1, after) && after.lanes[0] == 0.75 && after.revision > before.revision,
            "a plan with a changed value did not enter the table");

    session->update(tonePlan(4, 0.25, 440, "synced", 4));
    const auto rejectDeadline = std::chrono::steady_clock::now() + 5s;
    while (session->stats().rejectedPlans == 0 && std::chrono::steady_clock::now() < rejectDeadline) {
        std::this_thread::sleep_for(1ms);
    }
    const auto rejection = session->lastRejection();
    require(rejection && rejection->reason == "param_slot", "a slot outside the table was not rejected");

    const auto quanta = session->stats().quanta;
    require(session->sendEvent({0, 999, 0, 0}), "the event was not queued");
    const auto eventDeadline = std::chrono::steady_clock::now() + 5s;
    while (session->stats().rejectedEvents == 0 && std::chrono::steady_clock::now() < eventDeadline) {
        std::this_thread::sleep_for(1ms);
    }
    std::this_thread::sleep_for(50ms);
    const auto stats = session->stats();
    require(stats.rejectedEvents == 1 && stats.quanta > quanta + 4, "a rejected event stopped the sound");
    require(stats.syncedParamsApplied >= 1 && stats.paramReadFailures == 0, "unexpected param counters");

    // A value the audio plan cannot take must not stop the sound. The table
    // refuses a non-finite lane. A finite double outside the float range is
    // a valid table value, and the audio plan keeps the value of the quantum
    // before and counts it.
    const double notANumber[] = {std::nan("")};
    const double infinite[] = {std::numeric_limits<double>::infinity()};
    require(!session->setParam(1, notANumber) && !session->setParam(1, infinite), "a non-finite param write succeeded");
    ParamValue kept;
    require(session->params().tryLoad(1, kept) && kept.lanes[0] == 0.75, "a refused write replaced the value");
    const double huge[] = {1e300};
    require(session->setParam(1, huge), "a finite param write failed");
    const auto hugeDeadline = std::chrono::steady_clock::now() + 5s;
    while (session->stats().nonFiniteSamples == 0 && std::chrono::steady_clock::now() < hugeDeadline) {
        std::this_thread::sleep_for(1ms);
    }
    require(session->sendEvent({0, 0, 1, 0}), "the reset event was not queued");
    std::this_thread::sleep_for(50ms);
    const auto afterHuge = session->stats();
    require(afterHuge.nonFiniteSamples > 0, "an out-of-range param value was not counted");
    require(afterHuge.rejectedEvents == 1, "an out-of-range param value made the plan reject a valid event");
}

void sessionPredictAudioSecondsAndMissingDeviceName() {
    LiveConfig config;
    config.backend = nt::audio::PlaybackDevice::Backend::Null;
    config.sampleRate = 48000;
    config.periodFrames = 256;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error);
    require(session != nullptr, "null session failed: " + error);
    session->update(tonePlan(1, 0.25));
    require(session->waitForRevision(1, 5s), "plan did not start");
    std::this_thread::sleep_for(40ms);
    const double nowSec = std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
    const double t0 = session->predictAudioSeconds(nowSec);
    const double t1 = session->predictAudioSeconds(nowSec + 0.05);
    require(t1 > t0 + 0.04, "predictAudioSeconds did not interpolate forward with presentation time");

    LiveConfig badDevice = config;
    badDevice.backend = nt::audio::PlaybackDevice::Backend::System;
    badDevice.deviceName = "nonexistent-nodetool-audio-device-wp15";
    error.clear();
    auto rejected = LiveSession::open(badDevice, &error);
    require(rejected == nullptr && !error.empty(), "missing requested audio device must fail instead of falling back");
}

// F12: the audible clock follows the stream frames the device plays. An
// audio render thread that stalls makes the device play silence. The clock
// must not count that silence, or the picture leads the sound afterwards.
struct StallProbe {
    std::atomic<bool> stalled{false};
};

void sessionClockIgnoresUnderrunSilence() {
    StallProbe probe;
    LiveAudioThreadHooks hooks;
    hooks.user = &probe;
    hooks.quantumStart = [](void* user, std::uint64_t streamFrame) {
        auto& self = *static_cast<StallProbe*>(user);
        if (streamFrame >= 48000 / 4 && !self.stalled.exchange(true)) { std::this_thread::sleep_for(150ms); }
    };
    LiveConfig config;
    config.sampleRate = 48000;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error, hooks);
    require(session != nullptr, "null session failed: " + error);
    session->update(tonePlan(1, 0.25));
    require(session->waitForRevision(1, 5s), "plan did not start");
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (session->stats().missingFrames <= 48000 / 20 && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(1ms);
    }
    require(session->stats().missingFrames > 48000 / 20, "the stall did not cause an underrun of 50 ms");
    std::this_thread::sleep_for(100ms); // the render thread refills its lead
    const double nowSec = std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
    const double audible = session->predictAudioSeconds(nowSec);
    const double rendered = static_cast<double>(session->stats().streamFrame) / 48000.0;
    // The device cannot play a frame the render thread has not written yet.
    require(audible <= rendered + 0.005, "the clock counts underrun silence: audible " + std::to_string(audible) +
                                             " s is ahead of the rendered " + std::to_string(rendered) + " s");
    require(audible > rendered - 0.25, "the clock fell behind the rendered audio");
}

template <typename Predicate>
bool waitUntil(Predicate&& done, std::chrono::milliseconds timeout = 5s) {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    while (std::chrono::steady_clock::now() < deadline) {
        if (done()) { return true; }
        std::this_thread::sleep_for(1ms);
    }
    return done();
}

double steadySeconds() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// A reroute to a device with another output latency moves the clock anchor
// by the difference. An anchor that keeps the first device's latency leaves
// the picture ahead of the sound for the rest of the session.
void sessionRerouteReadsTheNewLatency() {
    LiveConfig config;
    config.sampleRate = 48000;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error);
    require(session != nullptr, "null session failed: " + error);
    session->update(tonePlan(1, 0.25));
    require(session->waitForRevision(1, 5s), "plan did not start");
    std::this_thread::sleep_for(60ms);
    const auto behind = [&session] {
        const double audible = session->predictAudioSeconds(steadySeconds());
        return static_cast<double>(session->stats().streamFrame) / 48000.0 - audible;
    };
    const double before = behind();
    require(before < 0.25, "the null device is unexpectedly late: " + std::to_string(before));
    const auto generation = session->stats().clockGeneration;
    session->simulateDeviceChangeForTest(0.5);
    require(waitUntil([&] { return session->stats().clockGeneration == generation + 1; }), "the reroute started no clock generation");
    std::this_thread::sleep_for(60ms);
    const double after = behind();
    require(after > before + 0.4 && after < before + 0.6,
            "the clock anchor kept the old output latency: " + std::to_string(before) + " s, then " + std::to_string(after) + " s");
}

// A device that stops on its own (a suspend, an unplugged named device) stops
// draining the ring. The session reports that no device runs, keeps taking
// plans and synced params so the picture can follow them at once, holds the
// audible clock, and continues under a new clock generation on a restart.
void sessionFollowsADeviceThatStops() {
    LiveConfig config;
    config.sampleRate = 48000;
    config.maxParams = 4;
    config.requestRealtimeClass = false;
    std::string error;
    auto session = LiveSession::open(config, &error);
    require(session != nullptr, "null session failed: " + error);
    session->update(tonePlan(1, 0.25, 440, "synced"));
    require(session->waitForRevision(1, 5s), "plan did not start");
    require(session->audioApplied().deviceRunning(), "an open session reports no running device");

    require(session->stopDeviceForTest(), "the device did not stop");
    require(waitUntil([&] { return !session->audioApplied().deviceRunning(); }), "a stopped device still counts as running");
    std::this_thread::sleep_for(50ms); // the audio render thread fills the ring to its lead
    const auto stopped = session->stats();

    session->update(tonePlan(2, 0.25, 440, "synced"));
    require(session->waitForRevision(2, 2s), "a plan published while the device is stopped never reached the audio domain");
    AppliedPlans plans;
    require(session->audioApplied().tryLoadPlans(plans) && plans.recent[0].planRevision == 2,
            "the applied plan state does not name the plan taken while stopped");
    const double gain[] = {0.5};
    require(session->setParam(1, gain), "a param write failed");
    AppliedParam applied;
    require(waitUntil([&] { return session->audioApplied().tryLoadParam(1, applied) && applied.lanes[0] == 0.5; }, 2s),
            "a synced write made while the device is stopped never reached the audio-applied table");

    std::this_thread::sleep_for(200ms);
    const auto later = session->stats();
    require(later.streamFrame == stopped.streamFrame && later.callbackFrames == stopped.callbackFrames,
            "a stopped device kept consuming audio");
    const double rendered = static_cast<double>(later.streamFrame) / 48000.0;
    require(session->predictAudioSeconds(steadySeconds() + 10.0) <= rendered,
            "the audible clock ran past the rendered audio while the device is stopped");

    require(session->startDeviceForTest(), "the device did not restart");
    require(waitUntil([&] { return session->audioApplied().deviceRunning(); }), "a restarted device does not count as running");
    require(waitUntil([&] { return session->stats().clockGeneration == stopped.clockGeneration + 1; }),
            "a restart started no clock generation");
    require(waitUntil([&] { return session->stats().streamFrame > later.streamFrame + 4800; }), "the sound did not continue after the restart");
    require(session->stats().flushedFrames > stopped.flushedFrames, "a restart did not drop the frames from before the stop");
    session->update(tonePlan(3, 0.25, 440, "synced"));
    require(session->waitForRevision(3, 5s), "a plan after the restart never ran");
    require(session->stats().nonFiniteSamples == 0 && session->stats().controlRejections == 0, "the tone renders cleanly");
}

// WP19 F5: verify zero heap allocations on the audio render thread across all
// WP19 realtime audio paths: AudioStreamRing::popPlanar (populated + underrun),
// AudioExecutor::bindBufferSlot / bindStreamSlot / process, ControlExecutor::setConstant,
// and live LiveSession pending->ready buffer slot swap, audioConstant param write,
// and stream slot playback/underrun.
void wp19AudioThreadZeroAllocations() {
    auto samplePlayerPlan = [](std::uint64_t revision, double gain) {
        nlohmann::json plan = {
            {"schemaVersion", 1}, {"revision", revision},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
            {"params", nlohmann::json::array({
                {{"slot", 0}, {"node", "gain_ctrl"}, {"field", "value"}, {"smooth", "none"}, {"sync", "audio"}, {"value", gain}, {"audioConstant", 0}},
                {{"slot", 1}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", gain}, {"audioControl", 0}},
            })},
            {"slots", nlohmann::json::array({
                {{"id", "slot0"}, {"kind", "buffer"}, {"source", "batch"}, {"channels", "stereo"}},
            })},
            {"control", {
                {"registers", 1},
                {"ops", nlohmann::json::array({
                    {{"node", "gain_ctrl"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", nlohmann::json::array()}, {"values", {gain}}},
                })},
                {"stateful", nlohmann::json::array()},
            }},
            {"render", {{"passes", nlohmann::json::array()}}},
            {"audio", {
                {"buffers", nlohmann::json::array({{{"id", 0}, {"channels", "stereo"}}})},
                {"nodes", nlohmann::json::array({
                    {{"node", "player"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"bufferSlot", "slot0"},
                     {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {1}}},
                })},
                {"sinks", nlohmann::json::array({
                    {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00000010"}},
                })},
            }},
        };
        return plan.dump();
    };

    // 1. Direct synchronous zero-allocation check of every WP19 audio-thread primitive.
    {
        Registry registry;
        registerControlOperations(registry);
        registerAudioKernels(registry);
        const auto loaded = loadPlan(samplePlayerPlan(1, 0.5), registry);
        require(loaded.plan != nullptr, "wp19 sample-player plan failed to load");
        AudioPrepareOptions opts;
        opts.allowPendingSlots = true;
        auto preparedAudio = AudioExecutor::prepare(*loaded.plan, {}, opts);
        require(preparedAudio.executor != nullptr, "wp19 AudioExecutor::prepare failed");
        auto preparedControl = ControlExecutor::prepare(*loaded.plan, ControlDomain::audio);
        require(preparedControl.executor != nullptr, "wp19 ControlExecutor::prepare failed");

        AudioStreamRing ring(2, 512);
        std::vector<float> pushBuf(std::size_t{2} * 128, 0.5f);
        std::vector<float> popBuf(std::size_t{2} * 128, 0.0f);
        require(ring.pushPlanar(pushBuf, 128) == 128, "pushPlanar failed");

        std::vector<float> slotPcm(std::size_t{2} * 256, 0.25f);
        const float* planarPtrs[2] = {slotPcm.data(), slotPcm.data() + 256};
        const float snapVals[1] = {0.75f};

#ifndef NT_SANITIZED
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        const std::size_t got1 = ring.popPlanar(popBuf, 128);
        const std::size_t got2 = ring.popPlanar(popBuf, 128); // empty underrun
        const bool setOk = preparedControl.executor->setConstant(0, ControlValue{{0.75, 0.0, 0.0, 0.0}, 1});
        const auto tickRes = preparedControl.executor->tick({0.01, 0.02, 128.0 / 48000.0, 2.0, 1, 64, 64});
        preparedAudio.executor->bindBufferSlot(0, planarPtrs, 256, true);
        const auto q1 = preparedAudio.executor->process({snapVals, true});
        preparedAudio.executor->bindStreamSlot(0, &ring);
        const auto q2 = preparedAudio.executor->process({snapVals, true});
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        const std::size_t directAllocs = nt::testing::allocations;
        require(directAllocs == 0, "WP19 direct audio primitives allocated: " + std::to_string(directAllocs));
#endif
        require(got1 == 128 && got2 == 0 && ring.underruns() >= 1, "AudioStreamRing pop/underrun semantics failed");
        require(setOk && tickRes.accepted && q1.accepted && q2.accepted, "WP19 direct audio/control execution failed");
    }

    // 2. Full LiveSession audio-render-thread zero-allocation check across
    //    pending->ready buffer slot swap, audioConstant setParam, and stream slot underrun.
    AudioThreadProbe probe;
    LiveAudioThreadHooks hooks;
    hooks.user = &probe;
    hooks.loopEnter = [](void* user) {
#ifndef NT_SANITIZED
        static_cast<AudioThreadProbe*>(user)->counterWorks.store(nt::testing::countsAnAllocation());
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        static_cast<AudioThreadProbe*>(user)->entered.store(true);
    };
    hooks.loopExit = [](void* user) {
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        static_cast<AudioThreadProbe*>(user)->allocations.store(static_cast<std::int64_t>(nt::testing::allocations));
#else
        static_cast<AudioThreadProbe*>(user)->allocations.store(0);
        static_cast<AudioThreadProbe*>(user)->counterWorks.store(true);
#endif
    };

    LiveConfig config;
    config.sampleRate = 48000;
    config.maxParams = 8;
    config.requestRealtimeClass = false;
    std::string error;
    {
        auto session = LiveSession::open(config, &error, hooks);
        require(session != nullptr, "WP19 zero-alloc session open failed: " + error);
        require(probe.entered.load(), "audio render thread never entered");

        session->update(samplePlayerPlan(1, 0.25));
        require(session->waitForRevision(1, 5s), "sample-player plan never activated");

        // Publish immutable buffer slot (pending -> ready swap on audio thread).
        constexpr std::size_t frames = 24000;
        std::vector<float> planar(2 * frames, 0.5f);
        session->publishBufferSlot("slot0", 2, std::move(planar));
        require(waitUntil([&] { return session->stats().lastAudioRms > 0.05f; }, 2s),
                "buffer slot never produced audible RMS");

        // Update audioConstant param while running and verify RMS rises.
        const float rmsBefore = session->stats().lastAudioRms;
        const double highGain[] = {0.9};
        require(session->setParam(0, highGain), "audioConstant setParam failed");
        require(waitUntil([&] { return session->stats().lastAudioRms > rmsBefore * 2.0f; }, 2s),
                "audioConstant setParam did not raise RMS");

        // Swap to stream slot ring, push 256 frames, let ring play and drain to underrun.
        auto stream = std::make_shared<AudioStreamRing>(2, 1024);
        std::vector<float> chunk(std::size_t{2} * 256, 0.4f);
        require(stream->pushPlanar(chunk, 256) == 256, "stream pushPlanar failed");
        stream->markEos();
        session->publishStreamSlot("slot0", stream);
        require(waitUntil([&] { return session->stats().streamSlotUnderruns > 0; }, 2s),
                "stream slot never drained/counted underrun on audio thread");
    }
    require(probe.counterWorks.load(), "allocation counter positive control failed on audio render thread");
    require(probe.allocations.load() == 0,
            "WP19 live audio thread allocated: " + std::to_string(probe.allocations.load()));
}

// WP19 Astra+Sol regressions (A2/S4, A10/S15, A13/S18, A14, A16/S16, A21):
// 1. Out-of-range RenderParamApplier slot bounds check (A2/S4).
// 2. Pause & reset clock coherence + clockGeneration bump (A10/S15, A21).
// 3. Stream slot fan-out to 2 sample-players shares identical frames (A13/S18).
// 4. Paused buffer slot replacement + plan swap preserves cursor=0 reset (A14).
// 5. Audio slot index recycling across > maxSlots distinct slot IDs (A16/S16).
void wp19AstraSolRegressions() {
    // 1. A2/S4: RenderParamApplier bounds check on out-of-range slot.
    {
        ParamTable table(4);
        AudioAppliedTable applied(4);
        RenderParamApplier applier(table, applied);
        const std::array<ParamRead, 1> oob{{{9999u, SyncPolicy::immediate}}};
        const RenderClockView clk{0, 0, true};
        require(applier.beginFrame(oob, clk) == 0, "OOB slot must not report change");
        require(applier.failedReads() == 1, "OOB slot must count failed read");
        require(applier.value(9999u).revision == 0, "OOB value() must return empty ParamValue");
    }

    // 2. A13/S18: Fan-out stream slot consumed by 2 sample-players pops ONCE per quantum.
    {
        nlohmann::json fanoutPlan = {
            {"schemaVersion", 1}, {"revision", 1},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
            {"params", nlohmann::json::array({
                {{"slot", 0}, {"node", "p1"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
                {{"slot", 1}, {"node", "p2"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
            })},
            {"slots", nlohmann::json::array({
                {{"id", "s0"}, {"kind", "buffer"}, {"source", "batch"}, {"channels", "stereo"}},
            })},
            {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
            {"render", {{"passes", nlohmann::json::array()}}},
            {"audio", {
                {"buffers", nlohmann::json::array({
                    {{"id", 0}, {"channels", "stereo"}},
                    {{"id", 1}, {"channels", "stereo"}},
                })},
                {"nodes", nlohmann::json::array({
                    {{"node", "p1"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"bufferSlot", "s0"},
                     {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {0}}},
                    {{"node", "p2"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"bufferSlot", "s0"},
                     {"in", nlohmann::json::array()}, {"out", {1}}, {"params", {1}}},
                })},
                {"sinks", nlohmann::json::array({
                    {{"node", "out1"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00000011"}},
                    {{"node", "out2"}, {"buffer", 1}, {"kind", "device"}, {"subgraphHash", "00000012"}},
                })},
            }},
        };
        Registry reg;
        registerControlOperations(reg);
        registerAudioKernels(reg);
        const auto loaded = loadPlan(fanoutPlan.dump(), reg);
        require(loaded.plan != nullptr, "A13 fan-out plan failed to load");
        AudioPrepareOptions opts;
        opts.allowPendingSlots = true;
        auto prepared = AudioExecutor::prepare(*loaded.plan, {}, opts);
        require(prepared.executor != nullptr, "A13 AudioExecutor::prepare failed");

        AudioStreamRing ring(2, 512);
        std::vector<float> q1(std::size_t{2} * 128);
        std::vector<float> q2(std::size_t{2} * 128);
        for (std::size_t i = 0; i < 128; ++i) {
            q1[i] = 0.25f;
            q1[128 + i] = 0.25f;
            q2[i] = 0.75f;
            q2[128 + i] = 0.75f;
        }
        require(ring.pushPlanar(q1, 128) == 128 && ring.pushPlanar(q2, 128) == 128, "A13 pushPlanar failed");
        prepared.executor->bindStreamSlot(0, &ring);
        require(prepared.executor->process().accepted, "A13 quantum 1 failed");
        for (std::size_t i = 0; i < 256; ++i) {
            require(std::abs(prepared.executor->sink(0)[i] - 0.25f) < 1e-5f, "A13 sink 0 mismatch on q1");
            require(std::abs(prepared.executor->sink(1)[i] - 0.25f) < 1e-5f, "A13 sink 1 mismatch on q1 (double pop!)");
        }
        require(prepared.executor->process().accepted, "A13 quantum 2 failed");
        for (std::size_t i = 0; i < 256; ++i) {
            require(std::abs(prepared.executor->sink(0)[i] - 0.75f) < 1e-5f, "A13 sink 0 mismatch on q2");
            require(std::abs(prepared.executor->sink(1)[i] - 0.75f) < 1e-5f, "A13 sink 1 mismatch on q2 (double pop!)");
        }
    }

    // 3. A14: Paused buffer slot replace followed by plan swap preserves cursor=0 reset on resume.
    {
        auto makeRampPlan = [](std::uint64_t rev, double gain) {
            nlohmann::json plan = {
                {"schemaVersion", 1}, {"revision", rev},
                {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
                {"params", nlohmann::json::array({
                    {{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", gain}},
                })},
                {"slots", nlohmann::json::array({
                    {{"id", "buf0"}, {"kind", "buffer"}, {"source", "batch"}, {"channels", "stereo"}},
                })},
                {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
                {"render", {{"passes", nlohmann::json::array()}}},
                {"audio", {
                    {"buffers", nlohmann::json::array({{{"id", 0}, {"channels", "stereo"}}})},
                    {"nodes", nlohmann::json::array({
                        {{"node", "player"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"bufferSlot", "buf0"},
                         {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {0}}},
                    })},
                    {"sinks", nlohmann::json::array({
                        {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00000020"}},
                    })},
                }},
            };
            return plan.dump();
        };
        LiveConfig cfg;
        cfg.sampleRate = 48000;
        cfg.requestRealtimeClass = false;
        std::string err;
        auto session = LiveSession::open(cfg, &err);
        require(session != nullptr, "A14 session open failed: " + err);
        session->update(makeRampPlan(1, 1.0));
        require(session->waitForRevision(1, 5s), "A14 rev 1 never activated");

        // Publish a short 4800-frame (100ms) buffer (0.5 constant) and play it past its end so cursor sits at 4800 (silence).
        std::vector<float> bufA(std::size_t{2} * 4800, 0.5f);
        session->publishBufferSlot("buf0", 2, std::move(bufA));
        require(waitUntil([&] { return session->stats().lastAudioRms > 0.1f; }, 2s), "A14 bufA never played");
        require(waitUntil([&] { return session->stats().lastAudioRms < 0.01f; }, 2s),
                "A14 bufA never reached end-of-buffer silence");

        // Pause, publish a NEW 24000-frame buffer (0.6 constant), THEN swap to plan rev 2 while paused!
        session->pause();
        require(waitUntil([&] { return !session->stats().playing; }, 2s), "A14 pause never observed");
        std::vector<float> bufB(std::size_t{2} * 24000, 0.6f);
        session->publishBufferSlot("buf0", 2, std::move(bufB));
        std::this_thread::sleep_for(30ms);
        session->update(makeRampPlan(2, 1.0));
        require(session->waitForRevision(2, 5s), "A14 rev 2 swap while paused never activated");

        // A10/S15: verify audible clock stays frozen while paused, then resets cleanly on reset().
        const double pausedSecA = session->predictAudioSeconds(steadySeconds());
        std::this_thread::sleep_for(40ms);
        const double pausedSecB = session->predictAudioSeconds(steadySeconds());
        require(std::abs(pausedSecB - pausedSecA) < 0.005, "A10/S15: audible clock advanced while paused");

        // Resume -> bufB MUST start from cursor 0 (producing ~0.6 RMS, NOT stuck at cursor 512!).
        session->play();
        require(waitUntil([&] { return session->stats().lastAudioRms > 0.3f; }, 2s),
                "A14: cursor reset was lost across paused buffer replace + plan swap");

        // A10/S15: reset() zeroes streamFrame & audible clock and bumps clockGeneration.
        const auto genBeforeReset = session->stats().clockGeneration;
        const auto frameBeforeReset = session->stats().streamFrame;
        require(frameBeforeReset > 0, "A10/S15: expected streamFrame > 0 before reset");
        session->reset();
        require(waitUntil([&] { return session->stats().clockGeneration > genBeforeReset; }, 2s),
                "A10/S15: reset() did not bump clockGeneration");
        const auto clkAfterReset = session->renderClockView(steadySeconds());
        require(clkAfterReset.clockGeneration > genBeforeReset, "A21/A10: renderClockView missed reset generation");
    }

    // 4. A16/S16: Slot index recycling across > maxSlots distinct slot IDs.
    {
        LiveConfig cfg;
        cfg.sampleRate = 48000;
        cfg.maxSlots = 4;
        cfg.requestRealtimeClass = false;
        std::string err;
        auto session = LiveSession::open(cfg, &err);
        require(session != nullptr, "A16 session open failed: " + err);
        for (std::uint64_t rev = 1; rev <= 8; ++rev) {
            const std::string sid = "slot_" + std::to_string(rev);
            nlohmann::json plan = {
                {"schemaVersion", 1}, {"revision", rev},
                {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
                {"params", nlohmann::json::array({
                    {{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
                })},
                {"slots", nlohmann::json::array({
                    {{"id", sid}, {"kind", "buffer"}, {"source", "batch"}, {"channels", "stereo"}},
                })},
                {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
                {"render", {{"passes", nlohmann::json::array()}}},
                {"audio", {
                    {"buffers", nlohmann::json::array({{{"id", 0}, {"channels", "stereo"}}})},
                    {"nodes", nlohmann::json::array({
                        {{"node", "player"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"bufferSlot", sid},
                         {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {0}}},
                    })},
                    {"sinks", nlohmann::json::array({
                        {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00000030"}},
                    })},
                }},
            };
            session->update(plan.dump());
            require(session->waitForRevision(rev, 5s), "A16 rev never activated: " + std::to_string(rev));
            std::vector<float> pcm(std::size_t{2} * 24000, 0.5f);
            session->publishBufferSlot(sid, 2, std::move(pcm));
            if (rev == 8) {
                require(waitUntil([&] { return session->stats().lastAudioRms > 0.2f; }, 2s),
                        "A16: recycled slot 8 never played audio (slots exhausted at maxSlots=4)");
            }
        }
    }

    // 5. AC7/SC7: Candidate plan introducing 2 new slots with maxSlots=2 must NOT alias
    //    both slots onto index 0, and a 3-slot candidate must reject cleanly with slot_limit.
    {
        LiveConfig cfg;
        cfg.sampleRate = 48000;
        cfg.maxSlots = 2;
        cfg.requestRealtimeClass = false;
        std::string err;
        auto session = LiveSession::open(cfg, &err);
        require(session != nullptr, "AC7 session open failed: " + err);
        auto makeMultiSlotPlan = [](std::uint64_t rev, const std::vector<std::string>& sids) {
            nlohmann::json params = nlohmann::json::array();
            nlohmann::json slots = nlohmann::json::array();
            nlohmann::json buffers = nlohmann::json::array();
            nlohmann::json nodes = nlohmann::json::array();
            nlohmann::json sinks = nlohmann::json::array();
            for (std::size_t i = 0; i < sids.size(); ++i) {
                params.push_back({{"slot", i}, {"node", "p" + std::to_string(i)}, {"field", "gain"},
                                  {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}});
                slots.push_back({{"id", sids[i]}, {"kind", "buffer"}, {"source", "batch"}, {"channels", "stereo"}});
                buffers.push_back({{"id", i}, {"channels", "stereo"}});
                nodes.push_back({{"node", "p" + std::to_string(i)}, {"kernel", "sample-player"}, {"stateVersion", 1},
                                 {"bufferSlot", sids[i]}, {"in", nlohmann::json::array()}, {"out", {i}}, {"params", {i}}});
                sinks.push_back({{"node", "out" + std::to_string(i)}, {"buffer", i}, {"kind", "device"},
                                 {"subgraphHash", "0000004" + std::to_string(i)}});
            }
            nlohmann::json plan = {
                {"schemaVersion", 1}, {"revision", rev},
                {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
                {"params", std::move(params)},
                {"slots", std::move(slots)},
                {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
                {"render", {{"passes", nlohmann::json::array()}}},
                {"audio", {{"buffers", std::move(buffers)}, {"nodes", std::move(nodes)}, {"sinks", std::move(sinks)}}},
            };
            return plan.dump();
        };
        // AC2_5: Rev 1 occupies ONLY slot `a` (leaving 1 slot free out of maxSlots=2).
        // Rev 2 introduces TWO brand-new slots (`c`, `d`): `c` takes the free slot, and
        // `d` must fail `slot_limit` without recycling `c`, keeping Rev 1 active!
        session->update(makeMultiSlotPlan(1, {"a"}));
        require(session->waitForRevision(1, 5s), "AC7 rev 1 failed");
        session->update(makeMultiSlotPlan(2, {"c", "d"}));
        require(waitUntil([&] { return session->stats().rejectedPlans >= 1; }, 2s),
                "AC2_5/AC7: candidate requiring 2 new slots with only 1 free must reject instead of recycling c");
        const auto rej = session->lastRejection();
        require(rej.has_value() && rej->reason == "slot_limit",
                "AC2_5/AC7: expected slot_limit diagnostic on slot exhaustion");
        require(session->stats().planRevision == 1, "AC2_5/AC7: rejected candidate must keep rev 1 active");
    }

    // 6. AC8/SC10 & AC2_6/SC2_8 & AC3_5/SC3_6: Capture actual null-device callback
    //    output frames and verify ALL 128 stereo frames (both L & R) of the initial
    //    impulse survive BOTH reset() and pause()->play() without being discarded.
    {
        struct CaptureCtx {
            std::atomic<bool> arm{false};
            std::atomic<std::uint64_t> impulseFrames{0};
            std::atomic<float> maxAbs{0.0f};
        } cap;
        LiveAudioThreadHooks hooks;
        hooks.user = &cap;
        hooks.deviceCallbackSamples = [](void* u, const float* interleaved, std::uint32_t frames) {
            auto* c = static_cast<CaptureCtx*>(u);
            if (!c->arm.load(std::memory_order_acquire)) { return; }
            std::uint64_t stereoHits = 0;
            float peak = 0.0f;
            for (std::uint32_t f = 0; f < frames; ++f) {
                const auto base = static_cast<std::size_t>(f) * 2;
                const float l = std::abs(interleaved[base]);
                const float r = std::abs(interleaved[base + 1]);
                peak = std::max(peak, std::max(l, r));
                if (l > 0.5f && r > 0.5f) { ++stereoHits; }
            }
            if (stereoHits > 0) {
                // Publish maxAbs BEFORE release-updating impulseFrames (SC3_6).
                float prev = c->maxAbs.load(std::memory_order_relaxed);
                while (peak > prev && !c->maxAbs.compare_exchange_weak(prev, peak, std::memory_order_relaxed)) {}
                c->impulseFrames.fetch_add(stereoHits, std::memory_order_release);
            }
        };
        LiveConfig cfg;
        cfg.sampleRate = 48000;
        cfg.requestRealtimeClass = false;
        std::string err;
        auto session = LiveSession::open(cfg, &err, hooks);
        require(session != nullptr, "AC8 session open failed: " + err);
        nlohmann::json plan = {
            {"schemaVersion", 1}, {"revision", 1},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
            {"params", nlohmann::json::array({
                {{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
            })},
            {"slots", nlohmann::json::array({
                {{"id", "imp"}, {"kind", "buffer"}, {"source", "batch"}, {"channels", "stereo"}},
            })},
            {"control", {{"registers", 0}, {"ops", nlohmann::json::array()}, {"stateful", nlohmann::json::array()}}},
            {"render", {{"passes", nlohmann::json::array()}}},
            {"audio", {
                {"buffers", nlohmann::json::array({{{"id", 0}, {"channels", "stereo"}}})},
                {"nodes", nlohmann::json::array({
                    {{"node", "player"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"bufferSlot", "imp"},
                     {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {0}}},
                })},
                {"sinks", nlohmann::json::array({
                    {{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "00000050"}},
                })},
            }},
        };
        session->update(plan.dump());
        require(session->waitForRevision(1, 5s), "AC8 rev 1 failed");
        auto makeImpulseBuf = []() {
            std::vector<float> buf(std::size_t{2} * 4800, 0.0f);
            for (std::size_t i = 0; i < 128; ++i) {
                buf[i] = 0.8f;
                buf[4800 + i] = 0.8f;
            }
            return buf;
        };
        session->publishBufferSlot("imp", 2, makeImpulseBuf());
        require(waitUntil([&] { return session->stats().streamFrame >= 9600; }, 2s), "AC8 initial run did not advance");

        // Part A: reset() must deliver ALL 128 stereo frames of the impulse to the device callback.
        cap.impulseFrames.store(0, std::memory_order_relaxed);
        cap.maxAbs.store(0.0f, std::memory_order_relaxed);
        cap.arm.store(true, std::memory_order_release);
        const auto genBeforeReset = session->stats().clockGeneration;
        session->reset();
        require(waitUntil([&] { return session->stats().clockGeneration > genBeforeReset; }, 2s),
                "AC2_6/AC8 reset did not advance clockGeneration");
        require(waitUntil([&] { return cap.impulseFrames.load(std::memory_order_acquire) >= 128; }, 2s),
                "AC3_5/SC2_8: device callback lost initial 128 stereo impulse frames after reset()");
        require(cap.maxAbs.load(std::memory_order_relaxed) > 0.7f, "AC3_5: impulse amplitude corrupted after reset");

        // Part B: pause() -> replace buffer (wait for prepare-thread publication barrier, SC3_6) -> play()
        //         must deliver ALL 128 stereo frames of the impulse to the device callback.
        cap.arm.store(false, std::memory_order_release);
        session->pause();
        require(waitUntil([&] { return !session->stats().playing; }, 2s), "AC2_6 pause never observed");
        session->publishBufferSlot("imp", 2, makeImpulseBuf());
        auto slotAck = std::make_shared<std::atomic<bool>>(false);
        session->postPrepareWork([slotAck]() { slotAck->store(true, std::memory_order_release); });
        require(waitUntil([&] { return slotAck->load(std::memory_order_acquire); }, 2s),
                "SC3_6: paused buffer slot publication barrier did not complete");
        // Wait one audio render quantum so bindSlots() binds the new slot version while paused.
        const auto quantaAfterAck = session->stats().quanta;
        require(waitUntil([&] { return session->stats().quanta > quantaAfterAck + 2; }, 2s),
                "SC3_6: audio thread did not bind paused replacement buffer");
        cap.impulseFrames.store(0, std::memory_order_relaxed);
        cap.maxAbs.store(0.0f, std::memory_order_relaxed);
        cap.arm.store(true, std::memory_order_release);
        const auto genBeforeResume = session->stats().clockGeneration;
        session->play();
        require(waitUntil([&] { return session->stats().clockGeneration > genBeforeResume; }, 2s),
                "AC2_6/AC8 resume did not advance clockGeneration");
        require(waitUntil([&] { return cap.impulseFrames.load(std::memory_order_acquire) >= 128; }, 2s),
                "AC3_5/SC2_8: device callback lost initial 128 stereo impulse frames after pause()->play()");
        require(cap.maxAbs.load(std::memory_order_relaxed) > 0.7f, "AC3_5: impulse amplitude corrupted after resume");
    }
}

void wireTelemetryReportsLiveValuesWithZeroAudioAllocations() {
    struct Probe {
        std::atomic<std::uint64_t> allocations{0};
        std::atomic<bool> counterWorks{false};
    } probe;
    LiveAudioThreadHooks hooks;
    hooks.user = &probe;
    hooks.loopEnter = [](void* user) {
        auto& p = *static_cast<Probe*>(user);
#ifndef NT_SANITIZED
        p.counterWorks.store(nt::testing::countsAnAllocation(), std::memory_order_relaxed);
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#else
        p.counterWorks.store(true, std::memory_order_relaxed);
#endif
    };
    hooks.loopExit = [](void* user) {
        auto& p = *static_cast<Probe*>(user);
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        p.allocations.store(static_cast<std::uint64_t>(nt::testing::allocations), std::memory_order_relaxed);
#else
        p.allocations.store(0, std::memory_order_relaxed);
#endif
    };

    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.maxSlots = 4;
    cfg.maxParams = 32;
    cfg.requestRealtimeClass = false;
    {
        std::string err;
        auto session = LiveSession::open(cfg, &err, hooks);
        require(session != nullptr, "wire telemetry session open failed: " + err);

        nlohmann::json plan = {
            {"schemaVersion", 1}, {"revision", 1},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
            {"params", nlohmann::json::array({
                {{"slot", 0}, {"node", "mini_kbd"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440.0}, {"audioConstant", 0}},
                {{"slot", 1}, {"node", "mini_kbd"}, {"field", "gate"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}, {"audioConstant", 1}},
                {{"slot", 2}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440.0}, {"audioControl", 0}},
                {{"slot", 3}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.6}},
                {{"slot", 4}, {"node", "vca"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}, {"audioControl", 1}},
            })},
            {"slots", nlohmann::json::array()},
            {"control", {
                {"registers", 3},
                {"ops", nlohmann::json::array({
                    {{"node", "@output:mini_kbd:frequency"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", nlohmann::json::array()}, {"values", {440.0}}},
                    {{"node", "@output:mini_kbd:gate"}, {"op", "constant"}, {"domain", "audio"}, {"out", 1}, {"in", nlohmann::json::array()}, {"values", {1.0}}},
                })},
                {"stateful", nlohmann::json::array({
                    {{"node", "lfo"}, {"op", "oscillator"}, {"domain", "audio"}, {"out", 2}, {"in", {1}}, {"values", nlohmann::json::array()}, {"stateVersion", 1}},
                })},
            }},
            {"render", {{"passes", nlohmann::json::array()}}},
            {"audio", {
                {"buffers", nlohmann::json::array({
                    {{"id", 0}, {"channels", "stereo"}},
                    {{"id", 1}, {"channels", "stereo"}},
                })},
                {"nodes", nlohmann::json::array({
                    {{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1},
                     {"in", nlohmann::json::array()}, {"out", {0}}, {"params", {2, 3}}},
                    {{"node", "vca"}, {"kernel", "gain"}, {"stateVersion", 1},
                     {"in", nlohmann::json::array({{{"node", "osc"}, {"output", 0}}})}, {"out", {1}}, {"params", {4}}},
                })},
                {"sinks", nlohmann::json::array({
                    {{"node", "out"}, {"buffer", 1}, {"kind", "device"}, {"subgraphHash", "00000099"}},
                })},
            }},
        };

        session->update(plan.dump());
        require(session->waitForRevision(1, 5s), "wire telemetry plan rev 1 did not activate");

        auto findSample = [&](const std::string& node, const std::string& handle, WireValueKind kind)
            -> std::optional<WireTelemetrySample> {
            for (const auto& s : session->wireValues()) {
                if (s.sourceNodeId == node && s.sourceHandle == handle && s.kind == kind) { return s; }
            }
            return std::nullopt;
        };

        require(waitUntil([&] {
            const auto freq = findSample("mini_kbd", "frequency", WireValueKind::Control);
            const auto gate = findSample("mini_kbd", "gate", WireValueKind::Control);
            const auto lfo = findSample("lfo", "", WireValueKind::Control);
            const auto osc = findSample("osc", "", WireValueKind::Audio);
            const auto vca = findSample("vca", "", WireValueKind::Audio);
            return freq && std::abs(freq->value - 440.0f) < 1e-2f &&
                   gate && std::abs(gate->value - 1.0f) < 1e-2f &&
                   lfo.has_value() &&
                   osc && osc->peak > 0.2f && osc->rms > 0.1f &&
                   vca && vca->peak > 0.2f && vca->rms > 0.1f;
        }, 2s), "wireValues() did not report live control + audio peak/RMS telemetry");

        // Live setParam updates control wire value immediately on the audio thread.
        const double newFreq[] = {880.0};
        require(session->setParam(0, newFreq), "wire telemetry setParam failed");
        require(waitUntil([&] {
            const auto freq = findSample("mini_kbd", "frequency", WireValueKind::Control);
            return freq && std::abs(freq->value - 880.0f) < 1e-2f;
        }, 2s), "wireValues() did not reflect live setParam update");
    }
    require(probe.counterWorks.load(), "allocation counter positive control failed in wire telemetry test");
    require(probe.allocations.load() == 0,
            "wire telemetry caused audio-thread allocations: " + std::to_string(probe.allocations.load()));
}

// Thread-safe (lock-free atomics only): shared via std::shared_ptr between the
// test thread and queued prepare-thread callbacks because callbacks may still
// execute or unwind during test failure and teardown, so unique stack ownership
// is impossible (native rules 1, 9, 12).
struct PrepareGateState {
    std::atomic<bool> enteredGate{false};
    std::atomic<bool> releaseGate{false};
    std::atomic<bool> enteredMidBarrier{false};
    std::atomic<bool> releaseMidBarrier{false};
    std::atomic<bool> afterAllDone{false};
};

// Test thread only. Releases every gate in PrepareGateState on scope exit so
// an assertion failure never stalls LiveSession teardown (native rules 9, 13).
class ScopedGateRelease {
public:
    explicit ScopedGateRelease(std::shared_ptr<PrepareGateState> state) noexcept
        : m_state(std::move(state)) {}
    ~ScopedGateRelease() {
        if (m_state) {
            m_state->releaseGate.store(true, std::memory_order_release);
            m_state->releaseMidBarrier.store(true, std::memory_order_release);
        }
    }
    ScopedGateRelease(const ScopedGateRelease&) = delete;
    ScopedGateRelease& operator=(const ScopedGateRelease&) = delete;

private:
    std::shared_ptr<PrepareGateState> m_state;
};

// SVC-LOCK-6: Rapid LiveSession::update() bursts coalesce consecutive pending
// plans so prepareTasks stays bounded at O(1) while preserving FIFO ordering
// with postPrepareWork / slot publications and always activating the latest plan.
void sessionUpdateCoalescesSupersededPlans() {
    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.requestRealtimeClass = false;
    std::string err;
    auto session = LiveSession::open(cfg, &err);
    require(session != nullptr, "coalesce test session open failed: " + err);

    session->update(tonePlan(1, 0.25));
    require(session->waitForRevision(1, 2s), "coalesce test rev 1 never activated");

    // Hold the prepare thread on a gate while enqueueing 500 consecutive updates.
    auto gate = std::make_shared<PrepareGateState>();
    ScopedGateRelease releaseOnExit(gate);
    session->postPrepareWork([gate]() {
        gate->enteredGate.store(true, std::memory_order_release);
        const auto dl = std::chrono::steady_clock::now() + 5s;
        while (!gate->releaseGate.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < dl) {
            std::this_thread::sleep_for(1ms);
        }
    });
    require(waitUntil([&] { return gate->enteredGate.load(std::memory_order_acquire); }, 2s),
            "prepare thread never entered coalesce test gate");

    for (std::uint64_t rev = 2; rev <= 501; ++rev) {
        session->update(tonePlan(rev, 0.25, 220.0 + static_cast<double>(rev)));
    }
    // Enqueue a barrier AFTER the burst; holding the prepare thread inside it
    // lets the test thread verify that the coalesced update published BEFORE the
    // barrier ran without capturing any raw session pointer (native rule 12).
    session->postPrepareWork([gate]() {
        gate->enteredMidBarrier.store(true, std::memory_order_release);
        const auto dl = std::chrono::steady_clock::now() + 5s;
        while (!gate->releaseMidBarrier.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < dl) {
            std::this_thread::sleep_for(1ms);
        }
    });

    gate->releaseGate.store(true, std::memory_order_release);
    require(waitUntil([&] { return gate->enteredMidBarrier.load(std::memory_order_acquire); }, 5s),
            "postPrepareWork barrier did not run after coalesced update");
    require(session->stats().publishedPlans == 2,
            "coalesced rev 501 did not publish before postPrepareWork barrier, got " +
                std::to_string(session->stats().publishedPlans));
    gate->releaseMidBarrier.store(true, std::memory_order_release);

    require(session->waitForRevision(501, 5s), "coalesced rev 501 never activated");
    const auto st = session->stats();
    require(st.planRevision == 501, "expected final rev 501 after coalesced burst");
    require(st.coalescedPlans == 499,
            "expected 499 coalesced plans from 500-update burst, got " + std::to_string(st.coalescedPlans));
    require(st.publishedPlans == 2,
            "expected only 2 published plans (rev 1 + rev 501), got " + std::to_string(st.publishedPlans));
}

// ASTRA-R2-SVC-3: Plan coalescing must NOT cross intervening postPrepareWork
// callbacks or slot publications. Verifies both:
// 1. rev 2 (valid) -> postPrepareWork -> invalid rev 3 publishes rev 2 BEFORE
//    the callback runs, then rejects invalid rev 3 while keeping rev 2 active.
// 2. rev 4 -> publishBufferSlot -> rev 5 -> rev 6 preserves rev 4 across the
//    slot publication boundary while still coalescing adjacent rev 5 -> rev 6.
void sessionPlanCoalescingRespectsFifoBoundaries() {
    LiveConfig cfg;
    cfg.sampleRate = 48000;
    cfg.requestRealtimeClass = false;
    std::string err;
    auto session = LiveSession::open(cfg, &err);
    require(session != nullptr, "FIFO boundary test session open failed: " + err);

    session->update(tonePlan(1, 0.25, 220.0));
    require(session->waitForRevision(1, 2s), "FIFO boundary test rev 1 never activated");

    // Part 1: rev 2 (valid) -> postPrepareWork -> invalid rev 3.
    {
        auto gate = std::make_shared<PrepareGateState>();
        ScopedGateRelease releaseOnExit(gate);
        session->postPrepareWork([gate]() {
            gate->enteredGate.store(true, std::memory_order_release);
            const auto dl = std::chrono::steady_clock::now() + 5s;
            while (!gate->releaseGate.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < dl) {
                std::this_thread::sleep_for(1ms);
            }
        });
        require(waitUntil([&] { return gate->enteredGate.load(std::memory_order_acquire); }, 2s),
                "prepare thread never entered FIFO boundary gate 1");

        session->update(tonePlan(2, 0.25, 330.0));
        session->postPrepareWork([gate]() {
            gate->enteredMidBarrier.store(true, std::memory_order_release);
            const auto dl = std::chrono::steady_clock::now() + 5s;
            while (!gate->releaseMidBarrier.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < dl) {
                std::this_thread::sleep_for(1ms);
            }
        });
        // Invalid rev 3 (wrong sampleRate / invalid JSON structure) queued AFTER postPrepareWork.
        session->update(R"({"schemaVersion":1,"revision":3,"session":{"sampleRate":99999}})");
        session->postPrepareWork([gate]() {
            gate->afterAllDone.store(true, std::memory_order_release);
        });

        gate->releaseGate.store(true, std::memory_order_release);
        require(waitUntil([&] { return gate->enteredMidBarrier.load(std::memory_order_acquire); }, 5s),
                "prepare thread never reached mid-barrier between rev 2 and invalid rev 3");

        // While paused INSIDE the intervening postPrepareWork callback:
        // rev 2 MUST already be published and invalid rev 3 MUST NOT have run yet.
        const auto midStats = session->stats();
        require(midStats.publishedPlans == 2,
                "FIFO violation: rev 2 was skipped or coalesced across postPrepareWork (publishedPlans=" +
                    std::to_string(midStats.publishedPlans) + ")");
        require(midStats.rejectedPlans == 0,
                "FIFO violation: invalid rev 3 ran before mid-barrier (rejectedPlans=" +
                    std::to_string(midStats.rejectedPlans) + ")");
        require(midStats.coalescedPlans == 0,
                "FIFO violation: invalid rev 3 coalesced with rev 2 across postPrepareWork");
        require(session->waitForRevision(2, 2s),
                "FIFO violation: audio thread did not activate rev 2 before mid-barrier");

        gate->releaseMidBarrier.store(true, std::memory_order_release);
        require(waitUntil([&] { return gate->afterAllDone.load(std::memory_order_acquire); }, 5s),
                "prepare thread did not finish after mid-barrier");

        const auto endStats = session->stats();
        require(endStats.publishedPlans == 2, "expected publishedPlans == 2 after invalid rev 3");
        require(endStats.rejectedPlans == 1,
                "expected invalid rev 3 to be rejected after mid-barrier, got " +
                    std::to_string(endStats.rejectedPlans));
        require(endStats.planRevision == 2,
                "expected active rev 2 to survive invalid rev 3 rejection, got " +
                    std::to_string(endStats.planRevision));
        require(session->lastRejection().has_value(), "expected lastRejection diagnostic for invalid rev 3");
    }

    // Part 2: publishBufferSlot acts as a FIFO boundary while adjacent updates still coalesce.
    {
        auto gate = std::make_shared<PrepareGateState>();
        ScopedGateRelease releaseOnExit(gate);
        session->postPrepareWork([gate]() {
            gate->enteredGate.store(true, std::memory_order_release);
            const auto dl = std::chrono::steady_clock::now() + 5s;
            while (!gate->releaseGate.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < dl) {
                std::this_thread::sleep_for(1ms);
            }
        });
        require(waitUntil([&] { return gate->enteredGate.load(std::memory_order_acquire); }, 2s),
                "prepare thread never entered FIFO boundary gate 2");

        session->update(tonePlan(4, 0.25, 440.0));
        session->publishBufferSlot("pcm_boundary", 2, {0.0f, 0.0f, 0.0f, 0.0f});
        session->update(tonePlan(5, 0.25, 550.0));
        session->update(tonePlan(6, 0.25, 660.0));
        session->postPrepareWork([gate]() {
            gate->afterAllDone.store(true, std::memory_order_release);
        });

        gate->releaseGate.store(true, std::memory_order_release);
        require(waitUntil([&] { return gate->afterAllDone.load(std::memory_order_acquire); }, 5s),
                "prepare thread did not drain slot-boundary queue");
        require(session->waitForRevision(6, 5s), "rev 6 did not activate after slot boundary");

        const auto st = session->stats();
        require(st.publishedPlans == 4,
                "expected 4 published plans (rev 1, 2, 4, 6), got " + std::to_string(st.publishedPlans));
        require(st.coalescedPlans == 1,
                "expected only adjacent rev 5 -> rev 6 to coalesce (1), got " + std::to_string(st.coalescedPlans));
        require(st.planRevision == 6, "expected active rev 6 after slot-boundary sequence");
    }
}

int main() {
    try {
#ifndef NT_SANITIZED
        require(nt::testing::countsAnAllocation(), "the allocation counter counts (control)");
#endif
        domainSwapsUnderLoad();
        fullRetireQueueRefuses();
        slotValueSharedByTwoDomains();
        sessionOnNullDevice();
        sessionUpdateCoalescesSupersededPlans();
        sessionPlanCoalescingRespectsFifoBoundaries();
        sessionParamsAndEvents();
        sessionPredictAudioSecondsAndMissingDeviceName();
        sessionClockIgnoresUnderrunSilence();
        sessionRerouteReadsTheNewLatency();
        sessionFollowsADeviceThatStops();
        wp19AudioThreadZeroAllocations();
        wp19AstraSolRegressions();
        wireTelemetryReportsLiveValuesWithZeroAudioAllocations();
        std::cout << "realtime-live: all checks passed\n";
        return 0;
    } catch (const std::exception& failure) {
        std::cerr << "FAIL: " << failure.what() << '\n';
        return 1;
    }
}
