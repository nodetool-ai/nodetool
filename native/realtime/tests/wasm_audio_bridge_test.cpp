#include "../wasm/audio_wasm.h"
#include "nodetool/realtime/dsp.h"
#include "nodetool/realtime/plan.h"
#include "audio/SanitizerBuild.h"
#ifndef NT_SANITIZED
#include "audio/TestAllocationCounter.h"
#endif
#include <cmath>
#include <cstring>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
using nt::realtime::Plan;

struct EngineDeleter {
    void operator()(nt_rt_audio_engine* ptr) const noexcept { nt_rt_audio_destroy(ptr); }
};
using EnginePtr = std::unique_ptr<nt_rt_audio_engine, EngineDeleter>;

void require(bool condition, const char* message) {
    if (!condition) { throw std::runtime_error(message); }
}

Plan makeOscillatorGainPlan(float frequency, float gain, unsigned sampleRate = 48000) {
    return {
        {"schemaVersion", 1}, {"revision", 1},
        {"session", {{"sampleRate", sampleRate}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 7}}},
        {"params", {
            {{"slot", 10}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", frequency}},
            {{"slot", 11}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 1.0}},
            {{"slot", 20}, {"node", "gain"}, {"field", "gain"}, {"smooth", "ramp"}, {"sync", "audio"}, {"value", gain}}
        }},
        {"slots", Plan::array()},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}, {{"id", 1}, {"channels", "stereo"}}}},
            {"nodes", {
                {{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {10, 11}}},
                {{"node", "gain"}, {"kernel", "gain"}, {"stateVersion", 1}, {"in", {{{"node", "osc"}, {"output", 0}}}}, {"out", {1}}, {"params", {20}}}
            }},
            {"sinks", {{{"node", "out"}, {"buffer", 1}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}}}
        }}
    };
}

} // namespace

int main() {
    try {
    EnginePtr engine(nt_rt_audio_create());
    require(engine != nullptr, "create failed");
    require(nt_rt_audio_has_plan(engine.get()) == 0u, "initial has_plan must be 0");

    // Negative control: invalid JSON is rejected with diagnostic.
    const std::string bad = "{not json";
    require(nt_rt_audio_load_plan(engine.get(), bad.data(), static_cast<uint32_t>(bad.size())) == 0u,
        "invalid JSON must fail");
    require(std::strlen(nt_rt_audio_last_error(engine.get())) > 0, "error message expected");

    // Load valid plan with sparse parameter slots (10, 11, 20).
    const auto planText = makeOscillatorGainPlan(440.0f, 0.5f).dump();
    require(nt_rt_audio_load_plan(engine.get(), planText.data(), static_cast<uint32_t>(planText.size())) == 1u,
        nt_rt_audio_last_error(engine.get()));
    require(nt_rt_audio_has_plan(engine.get()) == 1u, "has_plan must be 1");
    require(nt_rt_audio_sample_rate(engine.get()) == 48000u, "sample rate mismatch");
    require(nt_rt_audio_quantum(engine.get()) == 128u, "quantum mismatch");
    require(nt_rt_audio_channels(engine.get()) == 2u, "channels mismatch");
    require(nt_rt_audio_sink_count(engine.get()) == 1u, "sink count mismatch");
    require(nt_rt_audio_param_count(engine.get()) == 3u, "param count mismatch");

    const uint32_t* slotIds = nt_rt_audio_param_slot_ids(engine.get());
    require(slotIds != nullptr && slotIds[0] == 10u && slotIds[1] == 11u && slotIds[2] == 20u,
        "sparse parameter slot order mismatch");

    // Invalid reload must preserve the active plan.
    require(nt_rt_audio_load_plan(engine.get(), bad.data(), static_cast<uint32_t>(bad.size())) == 0u,
        "bad reload must fail");
    require(nt_rt_audio_has_plan(engine.get()) == 1u, "active plan must remain intact after failed reload");

    // Verify zero heap allocations during quantum hot path (with positive control).
    {
#ifndef NT_SANITIZED
        require(nt::testing::countsAnAllocation(), "allocation counter positive control failed");
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
#endif
        require(nt_rt_audio_set_param_by_slot(engine.get(), 20u, 0.25f) == 1u, "set param by slot failed");
        require(nt_rt_audio_set_param_by_slot(engine.get(), 999u, 0.25f) == 0u, "unknown slot must fail");
        require(nt_rt_audio_push_event(engine.get(), 0u, NT_DSP_RESET, 64.0, 0.0) == 1u, "push event failed");
        for (int q = 0; q < 8; ++q) {
            require(nt_rt_audio_process_quantum(engine.get(), 1u) == 1u, "process_quantum failed");
            const float* pcm = nt_rt_audio_sink_ptr(engine.get(), 0u);
            require(pcm != nullptr, "sink ptr must be non-null");
            for (unsigned i = 0; i < 256u; ++i) {
                require(std::isfinite(pcm[i]), "non-finite sample");
            }
        }
#ifndef NT_SANITIZED
        nt::testing::countAllocations = false;
        require(nt::testing::allocations == 0u, "audio quantum hot path must allocate zero bytes");
#endif
    }

    require(nt_rt_audio_stream_frame(engine.get()) == 1024.0, "stream frame should advance by 8 * 128");

    // Verify state continuity across plan reload (state store links matching keys).
    const auto reloadText = makeOscillatorGainPlan(440.0f, 0.5f).dump();
    require(nt_rt_audio_load_plan(engine.get(), reloadText.data(), static_cast<uint32_t>(reloadText.size())) == 1u,
        "reload failed");
    require(nt_rt_audio_linked_states(engine.get()) == 2u, "both nodes should link existing state blocks");
    require(nt_rt_audio_stream_frame(engine.get()) == 1024.0, "reload must preserve stream frame");

    // Hot-swapping to a plan with stateful audio controls after advancing streamFrame
    // must continue the control executor at streamFrame instead of rejecting every tick (F18).
    Plan statefulControlPlan = makeOscillatorGainPlan(440.0f, 0.5f);
    statefulControlPlan["revision"] = 2;
    statefulControlPlan["control"] = {
        {"registers", 2},
        {"ops", {
            {{"node", "ctl_const"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0}}}
        }},
        {"stateful", {
            {{"node", "ctl_int"}, {"op", "integrator"}, {"domain", "audio"}, {"out", 1}, {"in", {0}}, {"values", Plan::array()}, {"stateVersion", 1}}
        }}
    };
    statefulControlPlan["params"][2]["audioControl"] = 1;
    const auto statefulText = statefulControlPlan.dump();
    require(nt_rt_audio_load_plan(engine.get(), statefulText.data(), static_cast<uint32_t>(statefulText.size())) == 1u,
        nt_rt_audio_last_error(engine.get()));
    require(nt_rt_audio_stream_frame(engine.get()) == 1024.0, "stateful hot-swap must preserve stream frame");
    require(nt_rt_audio_process_quantum(engine.get(), 1u) == 1u,
        "process_quantum must succeed after hot-swapping to stateful audio control plan");
    require(nt_rt_audio_process_quantum(engine.get(), 1u) == 1u,
        "subsequent process_quantum must succeed after stateful hot-swap");
    require(nt_rt_audio_stream_frame(engine.get()) == 1280.0, "stream frame should advance after stateful hot-swap");

    // Verify staged buffer slot for sample-player.
    std::vector<float> slotSamples(256, 0.75f);
    require(nt_rt_audio_stage_slot(engine.get(), "slot_pcm", 8u, 48000u, 2u, slotSamples.data(), 256u) == 1u,
        "stage_slot failed");
    Plan playerPlan = {
        {"schemaVersion", 1}, {"revision", 2},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
        {"params", {{{"slot", 0}, {"node", "player"}, {"field", "gain"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.5}}}},
        {"slots", {{{"id", "slot_pcm"}, {"kind", "buffer"}, {"source", "asset"}, {"channels", "stereo"}}}},
        {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
        {"render", {{"passes", Plan::array()}}},
        {"audio", {
            {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
            {"nodes", {{{"node", "player"}, {"kernel", "sample-player"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0}}, {"bufferSlot", "slot_pcm"}}}},
            {"sinks", {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "5678ef01"}}}}
        }}
    };
    const auto playerText = playerPlan.dump();
    require(nt_rt_audio_load_plan(engine.get(), playerText.data(), static_cast<uint32_t>(playerText.size())) == 1u,
        nt_rt_audio_last_error(engine.get()));
    require(nt_rt_audio_process_quantum(engine.get(), 1u) == 1u, "player quantum failed");
    const float* playerOut = nt_rt_audio_sink_ptr(engine.get(), 0u);
    require(playerOut != nullptr && std::abs(playerOut[0] - 0.375f) < 1e-6f, "sample-player output mismatch");

    // A7/S9: browser AudioWorklet WASM must explicitly reject live analysis plans with unsupported.
    Plan analysisPlan = makeOscillatorGainPlan(440.0f, 0.5f);
    analysisPlan["revision"] = 3;
    analysisPlan["audio"]["sinks"].push_back(
        {{"node", "lvl"}, {"buffer", 1}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}});
    analysisPlan["analysis"] = {
        {{"id", 0}, {"node", "lvl"}, {"tap", 1}, {"kind", "level"}, {"windowSize", 128}, {"hopSize", 128}, {"mode", "rms"}}
    };
    const auto analysisText = analysisPlan.dump();
    require(nt_rt_audio_load_plan(engine.get(), analysisText.data(), static_cast<uint32_t>(analysisText.size())) == 0u,
        "A7/S9: browser audio WASM must reject unsupported live analysis plans");
    require(std::string(nt_rt_audio_last_error(engine.get())).find("unsupported") != std::string::npos,
        "A7/S9: rejection must report unsupported");

    // A8/S8: playback sink selection finds kind=="device" and returns -1 when only tap sinks exist.
    require(nt_rt_audio_playback_sink_index(engine.get()) == 0,
        "A8/S8: active device sink plan must report playback sink 0");
    require(nt_rt_audio_sink_is_device(engine.get(), 0u) == 1u,
        "A8/S8: sink 0 must be reported as device");

    Plan tapOnlyPlan = makeOscillatorGainPlan(440.0f, 0.5f);
    tapOnlyPlan["revision"] = 4;
    tapOnlyPlan["audio"]["sinks"] = {
        {{"node", "tap0"}, {"buffer", 1}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}}
    };
    const auto tapOnlyText = tapOnlyPlan.dump();
    require(nt_rt_audio_load_plan(engine.get(), tapOnlyText.data(), static_cast<uint32_t>(tapOnlyText.size())) == 1u,
        nt_rt_audio_last_error(engine.get()));
    require(nt_rt_audio_playback_sink_index(engine.get()) == -1,
        "A8/S8: tap-only plan must report playback sink -1 (silence)");
    require(nt_rt_audio_sink_is_device(engine.get(), 0u) == 0u,
        "A8/S8: tap sink must not be reported as device");

    Plan tapThenDevicePlan = makeOscillatorGainPlan(440.0f, 0.5f);
    tapThenDevicePlan["revision"] = 5;
    tapThenDevicePlan["audio"]["sinks"] = {
        {{"node", "tap0"}, {"buffer", 1}, {"kind", "tap"}, {"subgraphHash", "1234abcd"}},
        {{"node", "dev1"}, {"buffer", 1}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}
    };
    const auto tapDevText = tapThenDevicePlan.dump();
    require(nt_rt_audio_load_plan(engine.get(), tapDevText.data(), static_cast<uint32_t>(tapDevText.size())) == 1u,
        nt_rt_audio_last_error(engine.get()));
    require(nt_rt_audio_playback_sink_index(engine.get()) == 1,
        "A8/S8: [tap, device] plan must select sink 1 for playback");
    require(nt_rt_audio_sink_is_device(engine.get(), 0u) == 0u &&
            nt_rt_audio_sink_is_device(engine.get(), 1u) == 1u,
        "A8/S8: sink device flags mismatch");

    std::cout << "realtime-wasm-audio-bridge: ok\n";
    return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
