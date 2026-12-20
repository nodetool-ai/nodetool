#include "audio_wasm.h"
#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/plan.h"
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace {

using nt::realtime::AudioBufferSlot;
using nt::realtime::AudioEvent;
using nt::realtime::AudioExecutor;
using nt::realtime::AudioPrepareOptions;
using nt::realtime::AudioStateStore;
using nt::realtime::ControlDomain;
using nt::realtime::ControlExecutor;
using nt::realtime::Plan;
using nt::realtime::Registry;

struct ControlBinding {
    uint32_t paramIndex = 0;
    uint32_t controlRegister = 0;
};

struct SlotLookup {
    uint32_t slotId = 0;
    uint32_t denseIndex = 0;
};

// Prepared outside quantum execution, exclusively owned by the engine handle.
struct PreparedAudioPlan {
    std::unique_ptr<AudioExecutor> audio;
    std::unique_ptr<ControlExecutor> audioControl;
    uint32_t sampleRate = 44100;
    uint32_t quantum = 128;
    uint32_t channels = 2;
    uint32_t width = 1;
    uint32_t height = 1;
    uint32_t sinkCount = 0;
    int32_t playbackSinkIndex = -1;
    std::vector<uint8_t> sinkIsDevice;
    uint32_t nodeCount = 0;
    std::vector<uint32_t> paramSlotIds;
    std::vector<SlotLookup> slotLookup;
    std::vector<float> initialParams;
    std::vector<float> paramValues;
    std::vector<ControlBinding> controlBindings;
    std::vector<AudioEvent> pendingEvents;
    uint32_t maxEvents = 4096;
};

std::string formatDiagnostic(const std::optional<nt::realtime::Diagnostic>& error) {
    if (!error) { return "Unknown plan error"; }
    return error->node + " [" + error->reason + "]: " + error->detail;
}

} // namespace

struct nt_rt_audio_engine {
    AudioStateStore stateStore;
    std::vector<AudioBufferSlot> stagedSlots;
    std::unique_ptr<PreparedAudioPlan> active;
    std::string lastError;
    double beatsPerSecond = 2.0;
    uint64_t quantumIndex = 0;
    uint64_t streamFrame = 0;
    uint32_t nonFiniteCount = 0;
    uint32_t lateEventCount = 0;
    uint32_t droppedEventCount = 0;
};

extern "C" {

nt_rt_audio_engine* nt_rt_audio_create(void) {
    return std::make_unique<nt_rt_audio_engine>().release();
}

void nt_rt_audio_destroy(nt_rt_audio_engine* engine) {
    std::unique_ptr<nt_rt_audio_engine> owned(engine);
}

void nt_rt_audio_clear_slots(nt_rt_audio_engine* engine) {
    if (!engine) { return; }
    engine->stagedSlots.clear();
}

uint32_t nt_rt_audio_stage_slot(
    nt_rt_audio_engine* engine,
    const char* id,
    uint32_t id_len,
    uint32_t sample_rate,
    uint32_t channels,
    const float* planar_pcm,
    uint32_t sample_count) {
    if (!engine) { return 0; }
    if (!id || id_len == 0 || !planar_pcm || sample_count == 0) {
        engine->lastError = "buffer_slot: id and non-empty PCM are required";
        return 0;
    }
    if ((sample_rate != 44100u && sample_rate != 48000u) || (channels != 1u && channels != 2u) ||
        (sample_count % channels != 0u)) {
        engine->lastError = "buffer_slot: unsupported sample rate, channels, or sample count";
        return 0;
    }
    std::string slotId(id, id_len);
    std::erase_if(engine->stagedSlots, [&](const AudioBufferSlot& slot) { return slot.id == slotId; });
    AudioBufferSlot slot;
    slot.id = std::move(slotId);
    slot.sampleRate = sample_rate;
    slot.channels = channels;
    slot.samples.assign(planar_pcm, planar_pcm + sample_count);
    engine->stagedSlots.push_back(std::move(slot));
    engine->lastError.clear();
    return 1;
}

uint32_t nt_rt_audio_load_plan(
    nt_rt_audio_engine* engine,
    const char* plan_json,
    uint32_t json_len) {
    if (!engine) { return 0; }
    if (!plan_json || json_len == 0) {
        engine->lastError = "$audio [structure]: Empty plan JSON";
        return 0;
    }
    if (json_len > 64u * 1024u * 1024u) {
        engine->lastError = "$audio [structure]: Plan JSON exceeds 64 MiB";
        return 0;
    }
    try {
        // A rejected earlier load can leave staged state blocks. They must not commit with this plan.
        engine->stateStore.discard();
        auto parsed = Plan::parse(std::string_view(plan_json, json_len));
        if (!parsed.is_object()) {
            engine->lastError = "$audio [structure]: Plan root must be a JSON object";
            return 0;
        }
        // Project away render passes so full audio+render IR loads without a GPU catalog.
        parsed["render"] = {{"passes", Plan::array()}};

        Registry registry;
        nt::realtime::registerControlOperations(registry);
        nt::realtime::registerAudioKernels(registry);
        const auto loaded = nt::realtime::loadPlan(parsed.dump(), registry);
        if (!loaded.plan) {
            engine->lastError = formatDiagnostic(loaded.error);
            return 0;
        }
        const auto& plan = *loaded.plan;
        // A7/S9: browser AudioWorklet WASM does not yet wire a live analysis
        // worker / SignalHistory handoff; reject live analysis plans explicitly.
        if (plan.contains("analysis") && !plan["analysis"].empty()) {
            engine->lastError = "$analysis [unsupported]: Live audio analysis is not yet supported in the browser AudioWorklet backend";
            return 0;
        }
        auto candidate = std::make_unique<PreparedAudioPlan>();
        candidate->sampleRate = plan["session"]["sampleRate"].get<uint32_t>();
        candidate->quantum = plan["session"]["quantum"].get<uint32_t>();
        candidate->channels = plan["session"]["channels"] == "mono" ? 1u : 2u;
        candidate->width = plan["session"]["width"].get<uint32_t>();
        candidate->height = plan["session"]["height"].get<uint32_t>();
        const auto& sinksJson = plan["audio"]["sinks"];
        candidate->sinkCount = static_cast<uint32_t>(sinksJson.size());
        candidate->sinkIsDevice.reserve(sinksJson.size());
        for (uint32_t i = 0; i < candidate->sinkCount; ++i) {
            const bool isDev = sinksJson[i]["kind"] == "device";
            candidate->sinkIsDevice.push_back(isDev ? 1u : 0u);
            if (isDev && candidate->playbackSinkIndex < 0) {
                candidate->playbackSinkIndex = static_cast<int32_t>(i);
            }
        }
        candidate->nodeCount = static_cast<uint32_t>(plan["audio"]["nodes"].size());

        // Retain staged slots for subsequent reloads by passing a copy to prepare.
        std::vector<AudioBufferSlot> slotsCopy;
        slotsCopy.reserve(engine->stagedSlots.size());
        for (const auto& declared : plan["slots"]) {
            if (declared["kind"] != "buffer") { continue; }
            const auto slotId = declared["id"].get<std::string>();
            const auto found = std::find_if(engine->stagedSlots.begin(), engine->stagedSlots.end(),
                [&](const AudioBufferSlot& item) { return item.id == slotId; });
            if (found != engine->stagedSlots.end()) {
                slotsCopy.push_back(*found);
            }
        }

        AudioPrepareOptions options;
        options.maxEvents = candidate->maxEvents;
        options.states = &engine->stateStore;
        auto preparedAudio = AudioExecutor::prepare(plan, std::move(slotsCopy), options);
        if (!preparedAudio.executor) {
            engine->lastError = formatDiagnostic(preparedAudio.error);
            return 0;
        }
        auto preparedControl = ControlExecutor::prepare(plan, ControlDomain::audio);
        if (!preparedControl.executor) {
            engine->lastError = formatDiagnostic(preparedControl.error);
            return 0;
        }

        std::unordered_map<uint32_t, const Plan*> paramMap;
        for (const auto& parameter : plan["params"]) {
            const auto slot = parameter["slot"].get<uint32_t>();
            paramMap.emplace(slot, &parameter);
            if (parameter.contains("audioControl") &&
                preparedControl.executor->registers()[parameter["audioControl"].get<uint32_t>()].width != 1u) {
                engine->lastError = parameter["node"].get<std::string>() +
                    " [control_width]: Audio parameters require scalar control registers";
                return 0;
            }
        }

        const auto slots = preparedAudio.executor->parameterSlots();
        candidate->paramSlotIds.reserve(slots.size());
        candidate->slotLookup.reserve(slots.size());
        candidate->initialParams.reserve(slots.size());
        for (uint32_t i = 0; i < static_cast<uint32_t>(slots.size()); ++i) {
            const uint32_t slotId = slots[i];
            const auto& parameter = *paramMap.at(slotId);
            candidate->paramSlotIds.push_back(slotId);
            candidate->slotLookup.push_back({slotId, i});
            if (parameter.contains("audioControl")) {
                candidate->controlBindings.push_back({i, parameter["audioControl"].get<uint32_t>()});
            }
            const auto& value = parameter["value"];
            candidate->initialParams.push_back(
                value.is_boolean() ? (value.get<bool>() ? 1.0f : 0.0f) : value.get<float>());
        }
        std::sort(candidate->slotLookup.begin(), candidate->slotLookup.end(),
            [](const SlotLookup& a, const SlotLookup& b) { return a.slotId < b.slotId; });
        candidate->paramValues = candidate->initialParams;
        candidate->pendingEvents.reserve(candidate->maxEvents);

        candidate->audio = std::move(preparedAudio.executor);
        candidate->audioControl = std::move(preparedControl.executor);
        if (engine->active &&
            engine->active->sampleRate == candidate->sampleRate &&
            engine->active->quantum == candidate->quantum &&
            engine->active->channels == candidate->channels) {
            candidate->audio->continueAt(engine->streamFrame);
            candidate->audioControl->continueAt(engine->streamFrame);
        } else {
            engine->quantumIndex = 0;
            engine->streamFrame = 0;
        }
        // The accepted plan's new blocks become the blocks that later plans link.
        engine->stateStore.commit();
        engine->active = std::move(candidate);
        engine->stateStore.collect();
        engine->lastError.clear();
        return 1;
    } catch (const std::exception& error) {
        engine->lastError = std::string("$audio [structure]: ") + error.what();
        return 0;
    }
}

const char* nt_rt_audio_last_error(const nt_rt_audio_engine* engine) {
    return engine ? engine->lastError.c_str() : "Null engine";
}

void nt_rt_audio_reset(nt_rt_audio_engine* engine) {
    if (!engine) { return; }
    engine->quantumIndex = 0;
    engine->streamFrame = 0;
    engine->nonFiniteCount = 0;
    engine->lateEventCount = 0;
    engine->droppedEventCount = 0;
    if (engine->active) {
        engine->active->audio->reset();
        engine->active->audioControl->reset();
        engine->active->paramValues = engine->active->initialParams;
        engine->active->pendingEvents.clear();
    }
}

void nt_rt_audio_set_tempo(nt_rt_audio_engine* engine, double beats_per_second) {
    if (!engine || !std::isfinite(beats_per_second) || beats_per_second <= 0.0) { return; }
    engine->beatsPerSecond = beats_per_second;
}

uint32_t nt_rt_audio_has_plan(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? 1u : 0u;
}

uint32_t nt_rt_audio_sample_rate(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? engine->active->sampleRate : 0u;
}

uint32_t nt_rt_audio_quantum(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? engine->active->quantum : 0u;
}

uint32_t nt_rt_audio_channels(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? engine->active->channels : 0u;
}

uint32_t nt_rt_audio_sink_count(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? engine->active->sinkCount : 0u;
}

int32_t nt_rt_audio_playback_sink_index(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? engine->active->playbackSinkIndex : -1;
}

uint32_t nt_rt_audio_sink_is_device(const nt_rt_audio_engine* engine, uint32_t sink_index) {
    if (!engine || !engine->active || sink_index >= engine->active->sinkIsDevice.size()) { return 0u; }
    return engine->active->sinkIsDevice[sink_index];
}

uint32_t nt_rt_audio_node_count(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? engine->active->nodeCount : 0u;
}

uint32_t nt_rt_audio_param_count(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? static_cast<uint32_t>(engine->active->paramSlotIds.size()) : 0u;
}

const uint32_t* nt_rt_audio_param_slot_ids(const nt_rt_audio_engine* engine) {
    if (!engine || !engine->active || engine->active->paramSlotIds.empty()) { return nullptr; }
    return engine->active->paramSlotIds.data();
}

float* nt_rt_audio_param_buffer(nt_rt_audio_engine* engine) {
    if (!engine || !engine->active || engine->active->paramValues.empty()) { return nullptr; }
    return engine->active->paramValues.data();
}

uint32_t nt_rt_audio_set_param_by_index(nt_rt_audio_engine* engine, uint32_t index, float value) {
    if (!engine || !engine->active || !std::isfinite(value)) { return 0u; }
    if (index >= engine->active->paramValues.size()) { return 0u; }
    engine->active->paramValues[index] = value;
    return 1u;
}

uint32_t nt_rt_audio_set_param_by_slot(nt_rt_audio_engine* engine, uint32_t slot_id, float value) {
    if (!engine || !engine->active || !std::isfinite(value)) { return 0u; }
    const auto& table = engine->active->slotLookup;
    const auto it = std::lower_bound(table.begin(), table.end(), slot_id,
        [](const SlotLookup& entry, uint32_t target) { return entry.slotId < target; });
    if (it == table.end() || it->slotId != slot_id) { return 0u; }
    engine->active->paramValues[it->denseIndex] = value;
    return 1u;
}

uint32_t nt_rt_audio_push_event(
    nt_rt_audio_engine* engine,
    uint32_t node,
    uint32_t type,
    double stream_frame,
    double value) {
    if (!engine || !engine->active) { return 0u; }
    auto& queue = engine->active->pendingEvents;
    if (queue.size() >= engine->active->maxEvents ||
        !std::isfinite(stream_frame) || stream_frame < 0.0 || stream_frame >= 9007199254740992.0 ||
        !std::isfinite(value)) {
        ++engine->droppedEventCount;
        return 0u;
    }
    const auto frame = static_cast<uint64_t>(stream_frame);
    // Keep queue sorted by streamFrame without allocating; equal frames keep arrival order.
    AudioEvent entry{frame, node, type, value};
    queue.push_back(entry);
    std::size_t i = queue.size() - 1;
    while (i > 0 && queue[i - 1].streamFrame > queue[i].streamFrame) {
        std::swap(queue[i - 1], queue[i]);
        --i;
    }
    return 1u;
}

uint32_t nt_rt_audio_process_quantum(nt_rt_audio_engine* engine, uint32_t valid_snapshot) {
    if (!engine || !engine->active) { return 0u; }
    auto& plan = *engine->active;
    const double dt = static_cast<double>(plan.quantum) / static_cast<double>(plan.sampleRate);
    const double seconds = static_cast<double>((engine->quantumIndex + 1u) * plan.quantum) /
        static_cast<double>(plan.sampleRate);
    const double beats = seconds * engine->beatsPerSecond;

    const auto controlResult = plan.audioControl->tick(
        {seconds, beats, dt, engine->beatsPerSecond, engine->quantumIndex + 1u, plan.width, plan.height});
    if (!controlResult.accepted) { return 0u; }

    const auto registers = plan.audioControl->registers();
    for (const auto& binding : plan.controlBindings) {
        const double raw = registers[binding.controlRegister].lanes[0];
        if (!std::isfinite(raw) || std::abs(raw) > static_cast<double>(std::numeric_limits<float>::max())) {
            return 0u;
        }
        plan.paramValues[binding.paramIndex] = static_cast<float>(raw);
    }

    auto result = plan.audio->process(
        {plan.paramValues, valid_snapshot != 0u},
        plan.pendingEvents);
    if (!result.accepted) {
        // Drop an invalid event batch so playback does not stall (matches live_session.cpp).
        if (!plan.pendingEvents.empty()) {
            engine->droppedEventCount += static_cast<uint32_t>(plan.pendingEvents.size());
            plan.pendingEvents.clear();
            result = plan.audio->process({plan.paramValues, valid_snapshot != 0u}, {});
        }
        if (!result.accepted) { return 0u; }
    }

    if (result.consumedEvents > 0) {
        plan.pendingEvents.erase(
            plan.pendingEvents.begin(),
            plan.pendingEvents.begin() + static_cast<std::ptrdiff_t>(result.consumedEvents));
    }
    engine->nonFiniteCount += static_cast<uint32_t>(result.nonFiniteSamples);
    engine->lateEventCount += static_cast<uint32_t>(result.lateEvents);
    ++engine->quantumIndex;
    engine->streamFrame += plan.quantum;
    return 1u;
}

const float* nt_rt_audio_sink_ptr(const nt_rt_audio_engine* engine, uint32_t sink_index) {
    if (!engine || !engine->active) { return nullptr; }
    const auto span = engine->active->audio->sink(sink_index);
    return span.empty() ? nullptr : span.data();
}

float nt_rt_audio_meter_peak(const nt_rt_audio_engine* engine, uint32_t node_index, uint32_t channel) {
    if (!engine || !engine->active || channel >= 2u) { return 0.0f; }
    return engine->active->audio->meter(node_index).peak[channel];
}

float nt_rt_audio_meter_rms(const nt_rt_audio_engine* engine, uint32_t node_index, uint32_t channel) {
    if (!engine || !engine->active || channel >= 2u) { return 0.0f; }
    return engine->active->audio->meter(node_index).rms[channel];
}

double nt_rt_audio_stream_frame(const nt_rt_audio_engine* engine) {
    return engine ? static_cast<double>(engine->streamFrame) : 0.0;
}

uint32_t nt_rt_audio_non_finite_count(const nt_rt_audio_engine* engine) {
    return engine ? engine->nonFiniteCount : 0u;
}

uint32_t nt_rt_audio_late_event_count(const nt_rt_audio_engine* engine) {
    return engine ? engine->lateEventCount : 0u;
}

uint32_t nt_rt_audio_dropped_event_count(const nt_rt_audio_engine* engine) {
    return engine ? engine->droppedEventCount : 0u;
}

uint32_t nt_rt_audio_linked_states(const nt_rt_audio_engine* engine) {
    return (engine && engine->active) ? static_cast<uint32_t>(engine->active->audio->linkedStates()) : 0u;
}

} // extern "C"
