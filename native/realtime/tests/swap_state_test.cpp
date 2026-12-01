// Section 15 swap state test: an edit off the audio path gives the same bytes
// as no edit, an edit on the path leaves no step above the sink's offset ramp,
// stateful control ops link and hand over cleanly across render/audio domains
// (RT-F47), retained render outputs and feedback pairs follow their graph node
// (section 11.3), and concurrent swaps at one swap per tick stay TSan-clean.
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/continuity.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/live.h"
#include "nodetool/realtime/params.h"
#include "nodetool/realtime/render.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {
using namespace nt::realtime;
constexpr std::size_t kQuantum = 128;
void require(bool condition, const std::string& message) { if (!condition) { throw std::runtime_error(message); } }

Plan base() {
    return {{"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "mono"}, {"width", 64}, {"height", 64}, {"seed", 17}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}};
}
unsigned add(Plan& plan, const std::string& name, const char* kernel, const std::vector<std::string>& inputs, const std::vector<float>& values) {
    const auto id = static_cast<unsigned>(plan["audio"]["nodes"].size());
    Plan in = Plan::array(), params = Plan::array();
    for (const auto& source : inputs) { in.push_back({{"node", source}, {"output", 0}}); }
    for (const float value : values) {
        const auto slot = static_cast<unsigned>(plan["params"].size());
        params.push_back(slot);
        plan["params"].push_back({{"slot", slot}, {"node", name}, {"field", "p" + std::to_string(slot)}, {"smooth", "none"}, {"sync", "audio"}, {"value", value}});
    }
    plan["audio"]["buffers"].push_back({{"id", id}, {"channels", "mono"}});
    plan["audio"]["nodes"].push_back({{"node", name}, {"kernel", kernel}, {"stateVersion", 1}, {"in", in}, {"out", {id}}, {"params", params}});
    return id;
}
void sink(Plan& plan, unsigned buffer, const char* kind, const char* hash, const char* name = "output") {
    plan["audio"]["sinks"].push_back({{"node", name}, {"buffer", buffer}, {"kind", kind}, {"subgraphHash", hash}});
}

// Plan A: an oscillator into a delay into the device sink.
Plan planA() {
    auto plan = base();
    add(plan, "osc", "oscillator", {}, {440, 0.5f});
    const auto delay = add(plan, "delay", "delay", {"osc"}, {0.5f, 1});
    plan["audio"]["nodes"][delay]["delayFrames"] = 37;
    sink(plan, delay, "device", "aaaa0001");
    return plan;
}

// One thread plays the live session's audio render thread and its prepare
// thread: `take` prepares the new plan against the state store, destroys the
// old plan, collects the store and continues the stream.
class Stream {
public:
    explicit Stream(bool linked = true) : m_linked(linked) {}

    void take(const Plan& plan) {
        AudioPrepareOptions options;
        options.states = m_linked ? &m_states : nullptr;
        auto prepared = AudioExecutor::prepare(plan, {}, options);
        if (!prepared.executor) {
            m_states.discard();
            const auto error = prepared.error.value_or(Diagnostic{});
            throw std::runtime_error(error.node + "/" + error.reason);
        }
        m_states.commit();
        prepared.executor->continueAt(m_frame);
        m_running = std::move(prepared.executor);
        m_states.collect();
        m_sinks.clear();
        const auto& sinks = plan["audio"]["sinks"];
        for (unsigned i = 0; i < sinks.size(); ++i) {
            if (sinks[i]["kind"] != "device") { continue; }
            m_sinks.push_back({i, continuityHash(sinks[i]["node"].get<std::string>()), continuityHash(sinks[i]["subgraphHash"].get<std::string>())});
        }
        m_continuity.beginPlan();
    }

    void run(std::size_t quanta, std::vector<float>& out, std::span<const AudioEvent> events = {}) {
        for (std::size_t q = 0; q < quanta; ++q) {
            require(m_running->process({}, events).accepted, "quantum rejected");
            std::array<float, kQuantum> mix{};
            for (const auto& entry : m_sinks) {
                std::array<float, kQuantum> left{}, right{};
                const auto pcm = m_running->sink(entry.index);
                std::copy_n(pcm.begin(), kQuantum, left.begin());
                right = left;
                const std::array<std::span<float>, 2> planar{left, right};
                m_continuity.apply(entry.node, entry.subgraph, planar);
                for (std::size_t i = 0; i < kQuantum; ++i) { mix[i] += left[i]; }
            }
            m_continuity.endQuantum();
            out.insert(out.end(), mix.begin(), mix.end());
            m_frame += kQuantum;
        }
    }

    const AudioExecutor& running() const { return *m_running; }
    const AudioStateStore& states() const { return m_states; }
    const SinkContinuity& continuity() const { return m_continuity; }

private:
    struct DeviceSink { unsigned index; std::uint64_t node; std::uint64_t subgraph; };
    bool m_linked;
    AudioStateStore m_states;
    SinkContinuity m_continuity;
    std::unique_ptr<AudioExecutor> m_running;
    std::vector<DeviceSink> m_sinks;
    std::uint64_t m_frame = 0;
};

std::vector<float> reference(const Plan& plan, std::size_t quanta) {
    Stream stream;
    std::vector<float> out;
    stream.take(plan);
    stream.run(quanta, out);
    return out;
}

void editOffTheAudioPathKeepsBytes() {
    const auto a = planA();
    auto b = a;
    b["revision"] = 2;
    // The edit: a second oscillator feeding a tap. The device sink's subgraph is unchanged.
    const auto extra = add(b, "lfo", "oscillator", {}, {3, 1});
    sink(b, extra, "tap", "bbbb0001", "scope");
    const auto expected = reference(a, 24);

    Stream stream;
    std::vector<float> out;
    stream.take(a);
    stream.run(9, out);
    stream.take(b);
    require(stream.running().linkedStates() == 2, "the oscillator and the delay link their state");
    stream.run(15, out);
    require(out.size() == expected.size(), "sample count");
    require(std::memcmp(out.data(), expected.data(), out.size() * sizeof(float)) == 0, "an edit off the audio path changed the output bytes");
    require(stream.continuity().ramps() == 0, "no ramp runs for an unchanged subgraphHash");

    // The same swap without the state store restarts the oscillator and
    // clears the delay line, so the test detects unlinked state.
    Stream unlinked(false);
    std::vector<float> fresh;
    unlinked.take(a);
    unlinked.run(9, fresh);
    unlinked.take(b);
    unlinked.run(15, fresh);
    require(std::memcmp(fresh.data(), expected.data(), fresh.size() * sizeof(float)) != 0, "fresh state must differ from linked state");
}

double maxStep(const std::vector<float>& samples, std::size_t from, std::size_t to) {
    double step = 0;
    for (std::size_t i = from + 1; i < to; ++i) { step = std::max(step, std::abs(static_cast<double>(samples[i]) - samples[i - 1])); }
    return step;
}

Plan planWithGain(const char* hash) {
    auto plan = base();
    plan["revision"] = 2;
    add(plan, "osc", "oscillator", {}, {440, 0.5f});
    const auto delay = add(plan, "delay", "delay", {"osc"}, {0.5f, 1});
    plan["audio"]["nodes"][delay]["delayFrames"] = 37;
    const auto gain = add(plan, "trim", "gain", {"delay"}, {0.25f});
    sink(plan, gain, "device", hash);
    return plan;
}

void editOnTheAudioPathRamps() {
    constexpr std::size_t swapQuantum = 9;
    const std::size_t at = swapQuantum * kQuantum;
    const std::size_t settled = at + SinkContinuity::kRampFrames;
    // The same edit with an unchanged subgraphHash runs no ramp: the new
    // plan's own output.
    Stream plain;
    std::vector<float> expected;
    plain.take(planA());
    plain.run(swapQuantum, expected);
    plain.take(planWithGain("aaaa0001"));
    plain.run(6, expected);

    Stream stream;
    std::vector<float> out;
    stream.take(planA());
    stream.run(swapQuantum, out);
    stream.take(planWithGain("aaaa0002"));
    stream.run(6, out);
    require(stream.continuity().ramps() == 1, "the changed subgraphHash runs one ramp");

    const double predicted = 2.0 * out[at - 1] - out[at - 2];
    require(std::abs(out[at] - predicted) < 1e-6, "the first sample after the swap continues the prior slope");
    // No step above the ramp: across the swap, no sample-to-sample change
    // exceeds the wave's own slope plus the ramp's decay per frame.
    const double steady = maxStep(out, at - 4 * kQuantum, at);
    const double offset = std::abs(predicted - expected[at]);
    require(maxStep(out, at - 1, settled + 1) <= steady + offset / (SinkContinuity::kRampFrames - 1) + 1e-6, "a step above the ramp at the swap");
    require(std::memcmp(out.data() + settled, expected.data() + settled, (out.size() - settled) * sizeof(float)) == 0, "the ramp ends after 256 frames");
    // Without the ramp the same edit steps by the full offset.
    require(offset > 0.05 && std::abs(expected[at] - expected[at - 1]) > 2 * steady, "the edit without a ramp must step");
}

// Section 11.3 for smoothed params: the ramp and one-pole memory follows the
// param across a swap. The plan value is 1.0 and the host wrote 0.2, so a new
// executor that starts its memory at the plan value jumps to five times the
// level in the first quantum after an edit elsewhere in the graph.
void smoothingMemoryFollowsTheParam() {
    const auto tone = [](const char* smooth) {
        auto plan = base();
        add(plan, "tone", "oscillator", {}, {12000, 1.0f});
        plan["params"][1]["smooth"] = smooth;
        if (std::string_view(smooth) == "onePole") { plan["params"][1]["timeConstant"] = 0.05; }
        sink(plan, 0, "device", "aaaa0001");
        return plan;
    };
    const std::array<float, 2> host{12000.0f, 0.2f};
    const auto prepare = [](const Plan& plan, AudioStateStore* store) {
        AudioPrepareOptions options;
        options.states = store;
        auto prepared = AudioExecutor::prepare(plan, {}, options);
        require(prepared.executor != nullptr, "the tone plan was rejected");
        if (store) { store->commit(); }
        return std::move(prepared.executor);
    };
    const auto render = [&host](AudioExecutor& executor, std::size_t quanta, std::vector<float>& out) {
        for (std::size_t q = 0; q < quanta; ++q) {
            require(executor.process({host, true}).accepted, "quantum rejected");
            const auto pcm = executor.sink(0);
            out.insert(out.end(), pcm.begin(), pcm.end());
        }
    };
    for (const char* smooth : {"ramp", "onePole"}) {
        // Three quanta leave the one-pole filter far from its target.
        constexpr std::size_t before = 3, after = 4;
        std::vector<float> expected;
        const auto unswapped = prepare(tone(smooth), nullptr);
        render(*unswapped, before + after, expected);

        AudioStateStore store;
        std::vector<float> out;
        auto running = prepare(tone(smooth), &store);
        render(*running, before, out);
        auto edited = tone(smooth);
        edited["revision"] = 2;
        auto next = prepare(edited, &store);
        require(next->linkedStates() == 1, "the oscillator links");
        next->continueAt(before * kQuantum);
        running = std::move(next);
        store.collect();
        render(*running, after, out);
        float peak = 0.0f;
        for (std::size_t i = before * kQuantum; i < (before + 1) * kQuantum; ++i) { peak = std::max(peak, std::abs(out[i])); }
        const float bound = std::string_view(smooth) == "ramp" ? 0.21f : 0.95f;
        require(peak <= bound, std::string(smooth) + ": the first quantum after the swap peaks at " + std::to_string(peak));
        require(out.size() == expected.size() && std::memcmp(out.data(), expected.data(), out.size() * sizeof(float)) == 0,
                std::string(smooth) + ": a swap that kept the param changed the smoothed output");
        require(store.size() == 1, "smoothing memory is not counted as a DSP state block");

        // A rejected plan leaves the running plan's memory alone, and a
        // param the plan dropped gives up its memory with the plan.
        auto broken = tone(smooth);
        broken["audio"]["nodes"][0]["stateVersion"] = 99;
        AudioPrepareOptions options;
        options.states = &store;
        require(!AudioExecutor::prepare(broken, {}, options).executor, "the broken plan was accepted");
        store.discard();
        std::vector<float> tail, expectedTail;
        render(*running, 1, tail);
        render(*unswapped, 1, expectedTail);
        require(tail == expectedTail, std::string(smooth) + ": a rejected plan moved the smoothing memory");
        running.reset();
        store.collect();
        auto fresh = prepare(tone(smooth), &store);
        std::vector<float> restarted;
        render(*fresh, 1, restarted);
        float start = 0.0f;
        for (std::size_t i = 0; i < 8; ++i) { start = std::max(start, std::abs(restarted[i])); }
        require(start > 0.5f, std::string(smooth) + ": a new param did not start at the plan value");
    }
}

void stateKeyAndCollection() {
    Stream stream;
    std::vector<float> out;
    stream.take(planA());
    require(stream.states().size() == 2, "two stateful nodes");
    stream.run(2, out);
    auto longer = planA();
    longer["audio"]["nodes"][1]["delayFrames"] = 64; // structural param
    stream.take(longer);
    require(stream.running().linkedStates() == 1, "a changed structural param starts from cleared state");
    require(stream.states().size() == 2, "the old delay block went with the old plan");
    auto renamed = planA();
    renamed["audio"]["nodes"][0]["node"] = "osc2";
    renamed["audio"]["nodes"][1]["in"][0]["node"] = "osc2";
    stream.take(renamed);
    require(stream.running().linkedStates() == 0, "another graph node is another key");
    auto small = base();
    sink(small, add(small, "osc2", "oscillator", {}, {440, 0.5f}), "device", "aaaa0003");
    stream.take(small);
    require(stream.running().linkedStates() == 1 && stream.states().size() == 1, "a removed node's block is collected");
}

void eventsFollowTheStream() {
    Stream stream;
    std::vector<float> out;
    auto plan = base();
    sink(plan, add(plan, "osc", "oscillator", {}, {12000, 0.5f}), "device", "aaaa0001");
    stream.take(plan);
    stream.run(5, out);
    plan["revision"] = 2;
    stream.take(plan);
    // Stream frame 5 * 128 + 3: a reset in this quantum, not 5 quanta later.
    const std::array<AudioEvent, 1> reset{{{5 * kQuantum + 3, 0, NT_DSP_RESET}}};
    stream.run(1, out, reset);
    require(out[5 * kQuantum + 3] == 0.0f, "the new plan continues the session's stream frame");
}

void continuityTable() {
    SinkContinuity table;
    std::array<float, kQuantum> left{}, right{};
    const std::array<std::span<float>, 2> planar{left, right};
    for (std::uint64_t node = 0; node < SinkContinuity::kCapacity; ++node) { require(table.apply(node, 1, planar), "within capacity"); }
    require(!table.apply(99, 1, planar), "a full table refuses another sink");
    table.endQuantum();
    table.beginPlan();
    require(table.apply(3, 1, planar), "a sink of the new plan");
    table.endQuantum();
    require(table.size() == 1, "the sinks the new plan dropped are removed");

    // The ramp spans two quanta and decays to zero.
    std::fill(left.begin(), left.end(), 1.0f); right = left;
    table.apply(3, 1, planar);
    table.endQuantum();
    table.beginPlan();
    std::fill(left.begin(), left.end(), 0.0f); right = left;
    table.apply(3, 2, planar);
    table.endQuantum();
    require(left[0] == 1.0f && left[127] > 0.0f, "first quantum of the ramp");
    std::fill(left.begin(), left.end(), 0.0f); right = left;
    table.apply(3, 2, planar);
    table.endQuantum();
    require(left[0] > 0.0f && left[127] == 0.0f, "the ramp reaches zero on frame 256");
}

// The first quantum after a swap that removed a sink compacts the table on
// the audio render thread, in place and in order.
void continuityCompactionDoesNotAllocate() {
    SinkContinuity table;
    std::array<float, kQuantum> left{}, right{};
    const std::array<std::span<float>, 2> planar{left, right};
    for (std::uint64_t node = 1; node <= 4; ++node) {
        std::fill(left.begin(), left.end(), static_cast<float>(node)); right = left;
        table.apply(node, 7, planar);
    }
    table.endQuantum();
    table.beginPlan();
    // The new plan dropped sink 2 and changed the subgraph of sinks 3 and 4.
    const auto first = [&](std::uint64_t node, std::uint64_t subgraph) {
        std::fill(left.begin(), left.end(), 0.0f); right = left;
        table.apply(node, subgraph, planar);
        return left[0];
    };
#ifndef NT_SANITIZED
    require(nt::testing::countsAnAllocation(), "the allocation counter counts (control)");
    nt::testing::allocations = 0;
    nt::testing::countAllocations = true;
#endif
    const float one = first(1, 7), three = first(3, 8), four = first(4, 8);
    table.endQuantum();
#ifndef NT_SANITIZED
    nt::testing::countAllocations = false;
    require(nt::testing::allocations == 0,
            "the swap quantum that removed a sink allocated: " + std::to_string(nt::testing::allocations));
#endif
    require(table.size() == 3 && table.ramps() == 2, "the removed sink left the table");
    require(one == 0.0f && three == 3.0f && four == 4.0f, "each kept sink ramps from its own history");
    // The kept sinks stay in the table with their own state after compaction.
    table.beginPlan();
    // Each first sample continues that sink's own decaying ramp (2 * last - beforeLast).
    const float weight = 127.0f / 255.0f;
    require(first(1, 9) == 0.0f && std::abs(first(3, 9) - 3.0f * weight) < 1e-5f &&
                std::abs(first(4, 9) - 4.0f * weight) < 1e-5f, "kept sinks keep their history");
    table.endQuantum();
    require(table.size() == 3, "no sink was lost or duplicated");
}

// Helpers for stateful control & render follow-rule tests (section 11.3, RT-F47).
Plan controlPlan(const char* domain, unsigned sampleRate = 48000, const char* dampNode = "c_damp",
                 const char* opName = "damp", double target = 1.0, double tau = 0.2, bool withIntegrator = true) {
    Plan plan = {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", sampleRate}, {"quantum", 128}, {"channels", "mono"}, {"width", 64}, {"height", 64}, {"seed", 17}}},
        {"params", Plan::array()}, {"slots", Plan::array()},
        {"control", {
            {"registers", 8},
            {"ops", Plan::array({
                {{"node", "k_target"}, {"op", "constant"}, {"domain", domain}, {"out", 0}, {"in", Plan::array()}, {"values", {target}}},
                {{"node", "k_tau"}, {"op", "constant"}, {"domain", domain}, {"out", 1}, {"in", Plan::array()}, {"values", {tau}}},
                {{"node", "k_gain"}, {"op", "constant"}, {"domain", domain}, {"out", 5}, {"in", Plan::array()}, {"values", {2.0}}},
            })},
            {"stateful", Plan::array({
                {{"node", dampNode}, {"op", opName}, {"stateVersion", 1}, {"domain", domain}, {"out", 2},
                 {"in", std::string_view(opName) == "integrator" ? Plan::array({0}) : Plan::array({0, 1})}, {"values", Plan::array()}},
            })},
        }},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}},
    };
    plan["control"]["ops"].push_back(
        {{"node", "scaled"}, {"op", "multiply"}, {"domain", domain}, {"out", 6}, {"in", {2, 5}}, {"values", Plan::array()}});
    if (withIntegrator) {
        plan["control"]["ops"].push_back(
            {{"node", "k_rate"}, {"op", "constant"}, {"domain", domain}, {"out", 3}, {"in", Plan::array()}, {"values", {3.5}}});
        plan["control"]["stateful"].push_back(
            {{"node", "c_int"}, {"op", "integrator"}, {"stateVersion", 1}, {"domain", domain}, {"out", 4}, {"in", {3}}, {"values", Plan::array()}});
    }
    return plan;
}

TickContext tickAtQuantum(std::uint64_t quantumIndex, unsigned sampleRate = 48000) {
    const double seconds = static_cast<double>(quantumIndex * kQuantum) / static_cast<double>(sampleRate);
    return {seconds, seconds * 2.0, static_cast<double>(kQuantum) / static_cast<double>(sampleRate), 2.0, quantumIndex, 64, 64};
}

void controlStateKeyAndSameDomainSwap() {
    // Reference: uninterrupted 30 quanta in render domain.
    const auto plan1 = controlPlan("render");
    auto ref = ControlExecutor::prepare(plan1, ControlDomain::render).executor;
    require(ref != nullptr, "reference control plan prepared");
    for (std::uint64_t q = 1; q <= 30; ++q) {
        require(ref->tick(tickAtQuantum(q)).accepted, "reference tick accepted");
    }
    const double refDamp = ref->registers()[2].lanes[0];
    const double refScaled = ref->registers()[6].lanes[0];
    const double refInt = ref->registers()[4].lanes[0];

    // Same-domain swap at quantum 12 with ControlStateStore: bit-identical output.
    ControlStateStore store;
    auto first = ControlExecutor::prepare(plan1, ControlDomain::render, {&store}).executor;
    require(first != nullptr && first->linkedStates() == 0 && store.size() == 2, "first plan creates two control state blocks");
    for (std::uint64_t q = 1; q <= 12; ++q) {
        require(first->tick(tickAtQuantum(q)).accepted, "first plan tick accepted");
    }
    const double dampAt12 = first->registers()[2].lanes[0];
    const double scaledAt12 = first->registers()[6].lanes[0];

    auto plan2 = plan1;
    plan2["revision"] = 2;
    auto second = ControlExecutor::prepare(plan2, ControlDomain::render, {&store}).executor;
    require(second != nullptr && second->linkedStates() == 2 && second->handedOverStates() == 0,
            "same-domain swap links both stateful control ops");
    first.reset();
    require(store.collect() == 0 && store.size() == 2, "linked blocks stay alive after old plan retires");
    second->continueAt(12 * kQuantum);
    // Same-quantum tick (count == 0): registers immediately carry linked output, never 0.
    require(second->tick(tickAtQuantum(12)).accepted, "same-quantum tick accepted");
    require(second->registers()[2].lanes[0] == dampAt12 && second->registers()[6].lanes[0] == scaledAt12,
            "same-quantum swap preserves stateful output and downstream analytic ops");
    for (std::uint64_t q = 13; q <= 30; ++q) {
        require(second->tick(tickAtQuantum(q)).accepted, "second plan tick accepted");
    }
    require(second->registers()[2].lanes[0] == refDamp && second->registers()[6].lanes[0] == refScaled &&
            second->registers()[4].lanes[0] == refInt,
            "same-domain control swap must match uninterrupted run bit-for-bit");

    // Positive control: without ControlStateStore, fresh state diverges.
    auto unlinked = ControlExecutor::prepare(plan2, ControlDomain::render).executor;
    unlinked->continueAt(12 * kQuantum);
    for (std::uint64_t q = 13; q <= 30; ++q) {
        require(unlinked->tick(tickAtQuantum(q)).accepted, "unlinked tick accepted");
    }
    require(unlinked->registers()[2].lanes[0] != refDamp && unlinked->registers()[4].lanes[0] != refInt,
            "unlinked swap must diverge from linked state");

    // State key invalidation: node rename, op change, sampleRate change, and rejected plan safety.
    auto bad = plan2;
    bad["control"]["stateful"][0]["stateVersion"] = 99;
    require(!ControlExecutor::prepare(bad, ControlDomain::render, {&store}).executor, "invalid stateVersion rejected");
    require(store.size() == 2, "rejected plan does not mutate ControlStateStore");

    auto renamed = controlPlan("render", 48000, "c_damp_renamed", "damp", 1.0, 0.2, false);
    auto execRenamed = ControlExecutor::prepare(renamed, ControlDomain::render, {&store}).executor;
    require(execRenamed && execRenamed->linkedStates() == 0, "renamed node starts from fresh state");
    second.reset();
    require(store.collect() == 2 && store.size() == 1, "retired blocks are collected");

    auto changedOp = controlPlan("render", 48000, "c_damp_renamed", "integrator", 1.0, 0.2, false);
    auto execChangedOp = ControlExecutor::prepare(changedOp, ControlDomain::render, {&store}).executor;
    require(execChangedOp && execChangedOp->linkedStates() == 0, "changed op id starts from fresh state");

    auto changedRate = controlPlan("render", 44100, "c_damp_renamed", "integrator", 1.0, 0.2, false);
    auto execChangedRate = ControlExecutor::prepare(changedRate, ControlDomain::render, {&store}).executor;
    require(execChangedRate && execChangedRate->linkedStates() == 0, "changed sample rate starts from fresh state");

    execRenamed.reset();
    execChangedOp.reset();
    execChangedRate.reset();
    require(store.collect() == 3 && store.size() == 0, "all control blocks collected when last plan drops");
}

void controlDomainHandOverRenderAndAudio() {
    // Reference: uninterrupted 45 quanta.
    const auto renderPlan = controlPlan("render");
    const auto audioPlan = controlPlan("audio");
    auto ref = ControlExecutor::prepare(renderPlan, ControlDomain::render).executor;
    for (std::uint64_t q = 1; q <= 45; ++q) {
        require(ref->tick(tickAtQuantum(q)).accepted, "ref tick accepted");
    }
    const double refDamp = ref->registers()[2].lanes[0];
    const double refInt = ref->registers()[4].lanes[0];

    // 1. Round-trip exact boundary handover: Render (1..15) -> Audio (16..30) -> Render (31..45).
    ControlStateStore store;
    auto r1 = ControlExecutor::prepare(renderPlan, ControlDomain::render, {&store}).executor;
    for (std::uint64_t q = 1; q <= 15; ++q) {
        require(r1->tick(tickAtQuantum(q)).accepted, "render phase 1 tick");
    }
    auto a2 = ControlExecutor::prepare(audioPlan, ControlDomain::audio, {&store}).executor;
    require(a2 && a2->linkedStates() == 2 && a2->handedOverStates() == 2,
            "render->audio handover links both stateful control ops");
    a2->continueAt(15 * kQuantum);
    for (std::uint64_t q = 16; q <= 30; ++q) {
        require(a2->tick(tickAtQuantum(q)).accepted, "audio phase 2 tick");
    }
    // Old render plan retires and is collected while audio holds the new blocks.
    r1.reset();
    store.collect();
    require(store.size() == 2, "audio domain blocks remain after render plan retires");

    auto r3 = ControlExecutor::prepare(renderPlan, ControlDomain::render, {&store}).executor;
    require(r3 && r3->linkedStates() == 2 && r3->handedOverStates() == 2,
            "audio->render handover links both stateful control ops");
    r3->continueAt(30 * kQuantum);
    // Exact boundary frame at quantum 30 must not double-step and must expose audio's output.
    const double dampAt30 = a2->registers()[2].lanes[0];
    const auto atBoundary = r3->tick(tickAtQuantum(30));
    require(atBoundary.accepted && atBoundary.steps == 0, "no double step at audio->render handover boundary");
    require(r3->registers()[2].lanes[0] == dampAt30, "handover exposes exact state on boundary frame");
    a2.reset();
    for (std::uint64_t q = 31; q <= 45; ++q) {
        require(r3->tick(tickAtQuantum(q)).accepted, "render phase 3 tick");
    }
    require(r3->registers()[2].lanes[0] == refDamp && r3->registers()[4].lanes[0] == refInt,
            "render->audio->render round-trip handover must be bit-identical to uninterrupted run");
    r3.reset();
    require(store.collect() == 2 && store.size() == 0, "all handed-over blocks collected");

    // 2. Render -> Audio handover with ring-lead offset: render at quantum 20,
    // audio takes over at quantum 36 (16-quantum ring lead) and catches up smoothly.
    ControlStateStore leadStore;
    auto rLead = ControlExecutor::prepare(renderPlan, ControlDomain::render, {&leadStore}).executor;
    for (std::uint64_t q = 1; q <= 20; ++q) {
        require(rLead->tick(tickAtQuantum(q)).accepted, "lead render tick");
    }
    auto aLead = ControlExecutor::prepare(audioPlan, ControlDomain::audio, {&leadStore}).executor;
    require(aLead && aLead->handedOverStates() == 2, "ring-lead handover prepared");
    aLead->continueAt(36 * kQuantum);
    for (std::uint64_t q = 37; q <= 45; ++q) {
        require(aLead->tick(tickAtQuantum(q)).accepted, "lead audio tick");
    }
    require(aLead->registers()[2].lanes[0] == refDamp && aLead->registers()[4].lanes[0] == refInt,
            "ring-lead render->audio catch-up matches uninterrupted reference");
    rLead.reset();
    aLead.reset();
    require(leadStore.collect() == 2 && leadStore.size() == 0, "lead store cleaned");
}

Registry renderFollowRegistry() {
    Registry reg;
    reg.modules.emplace("solid", ModuleDefinition{{}, 1});
    reg.modules.emplace("alt_solid", ModuleDefinition{{}, 1});
    reg.modules.emplace("copy", ModuleDefinition{{{"src", {"linear", "premultiplied", {}}}}, 1});
    return reg;
}

Plan renderFollowPlan(std::uint64_t rev, unsigned width = 4, unsigned height = 4,
                      const char* aModule = "solid", const char* aFormat = "rgba8unorm",
                      const char* aColorSpace = "linear", const char* bSource = "a") {
    Plan plan = {
        {"schemaVersion", 1}, {"revision", rev},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", width}, {"height", height}, {"seed", 1}}},
        {"params", Plan::array()},
        {"slots", Plan::array({
            {{"id", "s0"}, {"kind", "texture"}, {"source", "asset"},
             {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}},
        })},
        {"control", {{"registers", 3}, {"ops", Plan::array({
            {{"node", "u0"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}},
            {{"node", "u1"}, {"op", "constant"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {2.0}}},
            {{"node", "u2"}, {"op", "constant"}, {"domain", "render"}, {"out", 2}, {"in", Plan::array()}, {"values", {3.0}}},
        })}, {"stateful", Plan::array()}}},
        {"render", {
            {"passes", Plan::array({
                {{"node", "a"}, {"module", aModule}, {"inputs", Plan::object()}, {"uniforms", {0}}, {"retention", "retained"},
                 {"output", {{"format", aFormat}, {"size", {{"kind", "session"}}}, {"colorSpace", aColorSpace}, {"alpha", "premultiplied"}}}},
                {{"node", "b"}, {"module", "copy"}, {"inputs", {{"src", bSource}}}, {"uniforms", {1}}, {"retention", "retained"},
                 {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}},
                {{"node", "c"}, {"module", "copy"}, {"inputs", {{"src", "b"}}}, {"uniforms", {2}}, {"retention", "retained"},
                 {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}},
            })},
            {"present", {{"source", "c"}, {"colorSpace", "linear"}}},
        }},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}},
    };
    return plan;
}

void renderRetainedAndFeedbackFollowRule() {
    const auto reg = renderFollowRegistry();
    RenderStateStore store;
    std::array<ControlValue, 3> regs{{{{1.0, 0, 0, 0}, 1}, {{2.0, 0, 0, 0}, 1}, {{3.0, 0, 0, 0}, 1}}};
    std::array<std::uint64_t, 1> slots{0};

    // Rev 1: initial build populates a, b, c.
    auto s1 = RenderSchedule::prepare(renderFollowPlan(1), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s1 && s1->linkedRetainedOutputs() == 0 && store.retainedCount() == 3, "rev 1 creates 3 retained entries");
    auto f1 = s1->beginFrame({regs, slots, false, false});
    require(f1.accepted && f1.present && f1.commands.size() == 3, "rev 1 renders all 3 passes");
    const std::uint64_t aId = s1->textureIds()[f1.commands[0].output];
    const std::uint64_t bId = s1->textureIds()[f1.commands[1].output];
    const std::uint64_t cId = s1->textureIds()[f1.commands[2].output];
    require(aId != 0 && bId != 0 && cId != 0 && aId != bId && bId != cId, "distinct persistent resource IDs assigned");
    s1->completeFrame(true);

    // Rev 2: unchanged render chain swaps in -> 0 passes re-render, cached IDs follow.
    auto s2 = RenderSchedule::prepare(renderFollowPlan(2), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s2 && s2->linkedRetainedOutputs() == 3, "rev 2 links all 3 retained outputs");
    s1.reset();
    require(store.collect() == 0 && store.retainedCount() == 3, "linked retained states survive old plan retirement");
    auto f2 = s2->beginFrame({regs, slots, false, false});
    require(f2.accepted && f2.present && f2.commands.empty(), "unchanged retained chain executes zero passes after swap");
    require(s2->textureIds()[f2.source] == cId, "present source keeps cached resource ID");
    s2->completeFrame(true);
    // Second paused frame with unchanged inputs does no work.
    auto f2Idle = s2->beginFrame({regs, slots, false, false});
    require(f2Idle.accepted && !f2Idle.present && f2Idle.commands.empty(), "paused swapped schedule stays idle");

    // Rev 3: only pass `c`'s uniform changes -> `a` and `b` stay clean (skipped), only `c` renders.
    auto s3 = RenderSchedule::prepare(renderFollowPlan(3), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s3 && s3->linkedRetainedOutputs() == 3, "rev 3 links all 3 retained outputs");
    s2.reset();
    regs[2].lanes[0] = 9.0;
    auto f3 = s3->beginFrame({regs, slots, false, false});
    require(f3.accepted && f3.present && f3.commands.size() == 1 && f3.commands[0].pass == 2,
            "only pass c rerenders when only c's uniform changed");
    require(s3->textureIds()[f3.commands[0].inputs[0]] == bId, "pass c reads b's persistent cached texture");
    s3->completeFrame(true);

    // Rev 4: `a`'s module changes -> `a` starts dirty with a new resourceId, and `b` + `c` detect it and rerender!
    auto s4 = RenderSchedule::prepare(renderFollowPlan(4, 4, 4, "alt_solid"), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s4 && s4->linkedRetainedOutputs() == 2, "changed module creates new entry for a, links b and c");
    s3.reset();
    std::vector<std::uint64_t> reclaimed;
    require(store.collect(&reclaimed) == 1 && reclaimed.size() == 1 && reclaimed[0] == aId,
            "old pass a resource ID is collected after retirement");
    auto f4 = s4->beginFrame({regs, slots, false, false});
    require(f4.accepted && f4.present && f4.commands.size() == 3,
            "module change on a dirties a and propagates to downstream b and c");
    const std::uint64_t aIdNew = s4->textureIds()[f4.commands[0].output];
    require(aIdNew != 0 && aIdNew != aId, "pass a received a fresh resource ID");
    s4->completeFrame(true);

    // Rev 5: output contract change (format rgba16float) and size change (8x8) start dirty.
    auto s5 = RenderSchedule::prepare(renderFollowPlan(5, 4, 4, "alt_solid", "rgba16float"), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s5 && s5->linkedRetainedOutputs() == 2, "format change breaks state key for a");
    s4.reset();
    store.collect();
    auto f5 = s5->beginFrame({regs, slots, false, false});
    require(f5.accepted && f5.commands.size() == 3, "format change dirties a and descendants");
    s5->completeFrame(true);

    auto s6 = RenderSchedule::prepare(renderFollowPlan(6, 8, 8, "alt_solid", "rgba16float"), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s6 && s6->linkedRetainedOutputs() == 0, "session resize breaks state key for all session-sized passes");
    s5.reset();
    store.collect();
    auto f6 = s6->beginFrame({regs, slots, false, false});
    require(f6.accepted && f6.commands.size() == 3, "resized passes all start dirty");
    s6->completeFrame(true);

    // Rev 7: reconnecting b's input from `a` to `s0` dirties b and c even though b's key matched.
    auto s7 = RenderSchedule::prepare(renderFollowPlan(7, 8, 8, "alt_solid", "rgba16float", "linear", "s0"), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    require(s7 && s7->linkedRetainedOutputs() == 2, "only reachable passes b and c are linked");
    s6.reset();
    store.collect();
    auto f7 = s7->beginFrame({regs, slots, false, false});
    require(f7.accepted && f7.commands.size() == 2 && f7.commands[0].pass == 1 && f7.commands[1].pass == 2,
            "rewired input dirties b and c");
    s7->completeFrame(false);

    // Rev 8 after failed frame: invalidated state forces rerender.
    auto s8 = RenderSchedule::prepare(renderFollowPlan(8, 8, 8, "alt_solid", "rgba16float", "linear", "s0"), reg, {512ull * 1024 * 1024, 0, &store}).schedule;
    s7.reset();
    auto f8 = s8->beginFrame({regs, slots, false, false});
    require(f8.accepted && f8.commands.size() == 2, "failed frame invalidates retained state across swap");
    s8->completeFrame(true);

    // Rejected schedule does not mutate RenderStateStore.
    const auto beforeReject = store.size();
    require(!RenderSchedule::prepare(renderFollowPlan(9, 8, 8), reg, {1, 0, &store}).schedule, "tiny budget rejected");
    require(store.size() == beforeReject, "rejected schedule leaves RenderStateStore unchanged");

    s8.reset();
    require(store.collect() == 2 && store.retainedCount() == 0, "all retained entries collected");

    // Feedback pair follow rule (section 11.3, last paragraph).
    const RenderPassKey fbKey{"fb1", "feedback/delay@1", {16, 16, RenderFormat::rgba16float}, RenderColorSpace::linear, RenderAlphaMode::premultiplied};
    bool created = false;
    auto fb1 = store.acquireFeedback(fbKey, created);
    require(created && fb1->resourceIds()[0] != fb1->resourceIds()[1] && !fb1->initialized(), "new feedback pair allocates 2 IDs");
    const auto fbIds = fb1->resourceIds();
    fb1->advance();
    fb1->advance();
    fb1->advance();
    require(fb1->initialized() && fb1->frontIndex() == 1 && fb1->advances() == 3, "feedback pair swaps front/back");
    require(fb1->readResourceId() == fbIds[1] && fb1->writeResourceId() == fbIds[0], "feedback read/write pair tracks front");

    auto fb2 = store.acquireFeedback(fbKey, created);
    require(!created && fb2 == fb1 && fb2->advances() == 3 && fb2->frontIndex() == 1,
            "equal feedback key links the exact same feedback pair across plan swap");

    // Any change to module, format, colorSpace, alpha or size creates a fresh pair.
    RenderPassKey fbDiff = fbKey; fbDiff.output.format = RenderFormat::rgba8unorm;
    auto fb3 = store.acquireFeedback(fbDiff, created);
    require(created && fb3 != fb1 && !fb3->initialized(), "format change breaks feedback pair follow key");
    RenderPassKey fbResized = fbKey; fbResized.output.width = 32;
    auto fb4 = store.acquireFeedback(fbResized, created);
    require(created && fb4 != fb1, "size change breaks feedback pair follow key");

    fb1.reset(); fb2.reset(); fb3.reset(); fb4.reset();
    reclaimed.clear();
    require(store.collect(&reclaimed) == 3 && reclaimed.size() == 6 && store.size() == 0,
            "collecting 3 feedback pairs reclaims all 6 texture resource IDs");
}

// Exit evidence: TSan clean under one swap per tick across prepare, audio, and
// render threads with audio state linking, sink ramps, cross-domain stateful
// control hand-overs (D7g), and retained render follow rule.
struct ConcurrentAudioPlan final : live::Retirable {
    std::uint64_t revision = 0;
    std::unique_ptr<AudioExecutor> audio;
    std::unique_ptr<ControlExecutor> control;
    std::uint64_t sinkNode = 0;
    std::uint64_t sinkSubgraph = 0;
    bool hasAudio = true;
};

struct ConcurrentRenderPlan final : live::Retirable {
    std::uint64_t revision = 0;
    bool synced = true;
    std::unique_ptr<ControlExecutor> control;
    std::unique_ptr<RenderSchedule> schedule;
};

void tsanOneSwapPerTick() {
    using namespace std::chrono_literals;
    constexpr std::uint64_t totalSwaps = 160;
    const auto reg = renderFollowRegistry();

    live::Domain<ConcurrentAudioPlan> audioDomain(2, false);
    live::Domain<ConcurrentRenderPlan> renderDomain(2, true);
    AudioAppliedTable applied(4);
    applied.setDeviceRunning(true);

    std::atomic<std::uint64_t> audioTicks{0};
    std::atomic<std::uint64_t> renderTicks{0};
    std::atomic<std::uint64_t> audibleFrame{0};
    std::atomic<bool> stop{false};
    std::atomic<bool> failed{false};

    std::thread audioThread([&] {
        SinkContinuity continuity;
        std::uint64_t streamFrame = 0;
        std::array<float, kQuantum> left{}, right{};
        const std::array<std::span<float>, 2> planar{left, right};
        while (!stop.load(std::memory_order_acquire)) {
            if (audioDomain.takePending()) {
                auto* plan = audioDomain.plan();
                plan->control->continueAt(streamFrame);
                if (plan->hasAudio) {
                    plan->audio->continueAt(streamFrame);
                    continuity.beginPlan();
                }
                applied.storePlan({plan->revision, streamFrame, 1});
            }
            if (auto* plan = audioDomain.plan()) {
                const auto qIndex = streamFrame / kQuantum + 1;
                if (!plan->control->tick(tickAtQuantum(qIndex)).accepted) { failed.store(true); }
                if (plan->hasAudio) {
                    if (!plan->audio->process().accepted) { failed.store(true); }
                    const auto pcm = plan->audio->sink(0);
                    std::copy_n(pcm.begin(), kQuantum, left.begin());
                    right = left;
                    continuity.apply(plan->sinkNode, plan->sinkSubgraph, planar);
                    continuity.endQuantum();
                }
                streamFrame += kQuantum;
                // Simulate ring lead of 4 quanta behind the producer.
                const auto audible = streamFrame > 4 * kQuantum ? streamFrame - 4 * kQuantum : 0;
                audibleFrame.store(audible, std::memory_order_release);
                audioTicks.fetch_add(1, std::memory_order_release);
            }
            std::this_thread::yield();
        }
    });

    std::thread renderThread([&] {
        std::array<std::uint64_t, 1> slots{0};
        std::uint64_t lastAudioFrame = 0;
        while (!stop.load(std::memory_order_acquire)) {
            const auto audible = audibleFrame.load(std::memory_order_acquire);
            lastAudioFrame = std::max(lastAudioFrame, audible);
            AppliedPlans recent;
            applied.tryLoadPlans(recent);
            const RenderClockView clockView{lastAudioFrame, 1, applied.deviceRunning()};
            const auto swapClock = stagedSwapClock(recent, clockView);
            if (renderDomain.takePendingStaged(swapClock)) {
                auto* plan = renderDomain.plan();
                plan->control->continueAt(lastAudioFrame);
            }
            if (auto* plan = renderDomain.plan()) {
                const double seconds = static_cast<double>(lastAudioFrame) / 48000.0;
                const TickContext ctx{seconds, seconds * 2.0, 1.0 / 60.0, 2.0, renderTicks.load() + 1, 4, 4};
                if (!plan->control->tick(ctx).accepted) { failed.store(true); }
                const auto frame = plan->schedule->beginFrame({plan->control->registers(), slots, true, false});
                if (!frame.accepted) { failed.store(true); }
                if (frame.present) { plan->schedule->completeFrame(true); }
                renderTicks.fetch_add(1, std::memory_order_release);
            }
            std::this_thread::yield();
        }
    });

    // Prepare thread owns all three state stores and publishes one swap per tick.
    AudioStateStore audioStates;
    ControlStateStore controlStates;
    RenderStateStore renderStates;

    std::uint64_t lastObservedTick = 0;
    for (std::uint64_t rev = 1; rev <= totalSwaps; ++rev) {
        audioDomain.drain();
        renderDomain.drain();
        audioStates.collect();
        controlStates.collect();
        renderStates.collect();

        // Alternate stateful control between audio and render domains every 4 swaps,
        // and vary audio subgraphHash + render size to exercise all state stores.
        const bool controlInAudio = ((rev / 4) % 2) == 0;
        const char* ctrlDomain = controlInAudio ? "audio" : "render";

        Plan audioDoc = base();
        audioDoc["revision"] = rev;
        const auto osc = add(audioDoc, "osc", "oscillator", {}, {440.0f, 0.25f});
        const char* hash = (rev % 7 == 0) ? "aaaa0002" : "aaaa0001";
        sink(audioDoc, osc, "device", hash);
        if (controlInAudio) {
            audioDoc["control"] = controlPlan("audio")["control"];
        }
        auto aPlan = std::make_unique<ConcurrentAudioPlan>();
        aPlan->revision = rev;
        aPlan->hasAudio = true;
        aPlan->sinkNode = continuityHash("output");
        aPlan->sinkSubgraph = continuityHash(hash);
        auto prepAudio = AudioExecutor::prepare(audioDoc, {}, {std::size_t{64} * 1024 * 1024, 256, &audioStates});
        auto prepAudioCtrl = ControlExecutor::prepare(audioDoc, ControlDomain::audio, {&controlStates});
        require(prepAudio.executor && prepAudioCtrl.executor, "concurrent audio plan prepared");
        audioStates.commit();
        aPlan->audio = std::move(prepAudio.executor);
        aPlan->control = std::move(prepAudioCtrl.executor);

        const unsigned dim = (rev % 16 == 0) ? 8u : 4u;
        Plan renderDoc = renderFollowPlan(rev, dim, dim);
        if (!controlInAudio) {
            renderDoc["control"] = {
                {"registers", 3},
                {"ops", Plan::array({
                    {{"node", "k0"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}},
                    {{"node", "k1"}, {"op", "constant"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {0.2}}},
                })},
                {"stateful", Plan::array({
                    {{"node", "c_damp"}, {"op", "damp"}, {"stateVersion", 1}, {"domain", "render"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}},
                })},
            };
        }
        (void)ctrlDomain;
        auto rPlan = std::make_unique<ConcurrentRenderPlan>();
        rPlan->revision = rev;
        rPlan->synced = true;
        auto prepRenderCtrl = ControlExecutor::prepare(renderDoc, ControlDomain::render, {&controlStates});
        auto prepRenderSched = RenderSchedule::prepare(renderDoc, reg, {512ull * 1024 * 1024, 0, &renderStates});
        require(prepRenderCtrl.executor && prepRenderSched.schedule, "concurrent render plan prepared");
        rPlan->control = std::move(prepRenderCtrl.executor);
        rPlan->schedule = std::move(prepRenderSched.schedule);

        audioDomain.publishPlan(std::move(aPlan));
        renderDomain.publishPlan(std::move(rPlan));

        // Pace to at least one audio tick per swap (1 swap per tick).
        const auto deadline = std::chrono::steady_clock::now() + 2s;
        while (audioTicks.load(std::memory_order_acquire) <= lastObservedTick &&
               std::chrono::steady_clock::now() < deadline) {
            std::this_thread::yield();
        }
        lastObservedTick = audioTicks.load(std::memory_order_acquire);
    }

    // Let render catch up briefly, then stop both realtime threads cleanly.
    const auto settleDeadline = std::chrono::steady_clock::now() + 500ms;
    while (renderTicks.load(std::memory_order_acquire) < 10 && std::chrono::steady_clock::now() < settleDeadline) {
        std::this_thread::sleep_for(1ms);
    }
    stop.store(true, std::memory_order_release);
    audioThread.join();
    renderThread.join();

    audioDomain.reclaim();
    renderDomain.reclaim();
    audioStates.collect();
    controlStates.collect();
    renderStates.collect();

    require(!failed.load(), "concurrent 1-swap-per-tick execution had a rejected tick or frame");
    require(audioTicks.load() >= totalSwaps, "audio thread ran across all swaps");
    require(renderTicks.load() > 0, "render thread ran across swaps");
    require(audioDomain.deferredTakes() == 0 && renderDomain.deferredTakes() == 0,
            "retire queues never overflowed under 1 swap per tick");
    require(audioStates.size() == 0 && controlStates.size() == 0 && renderStates.size() == 0,
            "all state stores are empty after reclaim and collect");
}
} // namespace

// A plan rejected after it acquired a block of another size for a key must
// not replace the block the running plan uses: the next accepted plan links
// the running block and continues its state.
void rejectedPlanKeepsRunningState() {
    AudioStateStore store;
    bool created = false;
    const auto running = store.acquire("node", 64, created);
    require(created, "the first acquire creates a block");
    store.commit();
    const auto staged = store.acquire("node", 128, created);
    require(created && staged != running, "a block of another size is new");
    store.discard();
    store.collect();
    const auto linked = store.acquire("node", 64, created);
    require(!created && linked == running, "a rejected plan replaced the running block");
    store.commit();
    store.acquire("node", 128, created);
    store.commit();
    require(store.acquire("node", 128, created) != running && !created, "an accepted plan replaces the block");
}

int main() {
    try {
        editOffTheAudioPathKeepsBytes();
        editOnTheAudioPathRamps();
        stateKeyAndCollection();
        smoothingMemoryFollowsTheParam();
        eventsFollowTheStream();
        continuityTable();
        continuityCompactionDoesNotAllocate();
        rejectedPlanKeepsRunningState();
        controlStateKeyAndSameDomainSwap();
        controlDomainHandOverRenderAndAudio();
        renderRetainedAndFeedbackFollowRule();
        tsanOneSwapPerTick();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    std::cout << "swap state tests passed\n";
    return 0;
}
