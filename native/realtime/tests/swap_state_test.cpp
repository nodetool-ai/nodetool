// Section 15 swap state test: an edit off the audio path gives the same bytes
// as no edit, and an edit on the path leaves no step above the sink's offset
// ramp. The stream below drives plans the way the live session's audio render
// thread does, on one thread, so every sample is deterministic.
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/continuity.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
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
        eventsFollowTheStream();
        continuityTable();
        rejectedPlanKeepsRunningState();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    std::cout << "swap state tests passed\n";
    return 0;
}
