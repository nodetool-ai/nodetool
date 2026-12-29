#include "nodetool/realtime/audio.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/math.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstring>
#include <limits>
#include <stdexcept>

namespace nt::realtime {
namespace {
// Executor-thread-only storage. Cells provide the C ABI alignment and lifetime.
struct alignas(NT_DSP_STATE_ALIGNMENT) Cell { std::byte bytes[NT_DSP_STATE_ALIGNMENT]; };
// Audio thread only after preparation. PCM owns its backing allocation.
struct Buffer { unsigned channels; std::vector<float> pcm; };
// Audio thread only. All pointers borrow stable storage owned by the executor.
struct Node {
    const nt_dsp_kernel* kernel = nullptr;
    nt_dsp_config config{};
    std::shared_ptr<AudioStateBlock> state;
    std::vector<const float*> inputs;
    std::vector<float*> outputs;
    std::vector<unsigned> params;
    std::vector<float> begin;
    std::vector<float> end;
    std::vector<const float*> parameterFrames;
    std::array<const float*, 2> sample{};
    std::uint64_t sampleFrames = 0;
    int bufferSlotIndex = -1;
    nt_dsp_meter meter{};
    float outputPeak = 0.0f;
    float outputRms = 0.0f;
    unsigned eventStart = 0;
    unsigned eventCount = 0;
    bool delayed = false;
};
// Audio thread only, owns a sink's immutable-until-next-quantum output copy.
struct Sink { unsigned buffer; std::vector<float> pcm; };
unsigned channels(const Plan& value) { return value == "mono" ? 1u : 2u; }
enum class Smoothing { none, ramp, onePole };
std::uint32_t seed(std::uint32_t session, std::string_view name) {
    auto hash = session ^ 2166136261u;
    for (unsigned char byte : name) { hash = (hash ^ byte) * 16777619u; }
    return hash;
}
}
// Same exclusive ownership as AudioExecutor. No borrowed preparation data.
struct AudioExecutor::Storage {
    std::vector<Buffer> buffers;
    std::vector<Node> nodes;
    std::vector<Sink> sinks;
    std::vector<AudioBufferSlot> slots;
    std::vector<std::string> bufferSlotIds;
    // Per-buffer-slot stream ring & preallocated planar scratch (A13/S18):
    // popped once per quantum so fan-out sample-player nodes share identical frames.
    std::vector<AudioStreamRing*> slotStreams;
    std::vector<std::vector<float>> slotStreamScratch;
    std::vector<unsigned> parameterSlots;
    unsigned channels = 2;
    std::vector<float> initial;
    // The last rendered value of each param. Linked from the state store when
    // the caller gave one, so a ramp continues across a plan swap.
    std::vector<AudioStateStore::ParamMemory> previous;
    std::vector<float> snapshot;
    std::vector<Smoothing> smoothing;
    std::vector<double> coefficient;
    std::vector<float> parameterFrames;
    std::vector<nt_dsp_event> events;
    std::size_t maxUserEvents = 0;
    unsigned quantum = 128;
    std::uint64_t streamFrame = 0;
    std::size_t linked = 0;
};

AudioStreamRing::AudioStreamRing(unsigned channels, std::size_t capacityFrames)
    : m_channels(std::clamp(channels, 1u, 2u)),
      m_capacity(std::max<std::size_t>(capacityFrames, 256)),
      m_storage(static_cast<std::size_t>(m_channels) * m_capacity, 0.0f) {}

std::size_t AudioStreamRing::pushPlanar(std::span<const float> planar, std::size_t frames) noexcept {
    if (frames == 0 || planar.size() < static_cast<std::size_t>(m_channels) * frames) { return 0; }
    const auto write = m_write.load(std::memory_order_relaxed);
    const auto read = m_read.load(std::memory_order_acquire);
    const auto used = static_cast<std::size_t>(write - read);
    const auto space = m_capacity - used;
    const auto count = std::min(frames, space);
    for (unsigned c = 0; c < m_channels; ++c) {
        const float* src = planar.data() + static_cast<std::size_t>(c) * frames;
        float* dst = m_storage.data() + static_cast<std::size_t>(c) * m_capacity;
        for (std::size_t i = 0; i < count; ++i) {
            dst[(write + i) % m_capacity] = std::isfinite(src[i]) ? src[i] : 0.0f;
        }
    }
    m_write.store(write + count, std::memory_order_release);
    return count;
}

std::size_t AudioStreamRing::popPlanar(std::span<float> outPlanar, std::size_t frames) noexcept {
    if (frames == 0 || outPlanar.size() < static_cast<std::size_t>(m_channels) * frames) { return 0; }
    const auto read = m_read.load(std::memory_order_relaxed);
    const auto write = m_write.load(std::memory_order_acquire);
    const auto avail = static_cast<std::size_t>(write - read);
    const auto count = std::min(frames, avail);
    for (unsigned c = 0; c < m_channels; ++c) {
        const float* src = m_storage.data() + static_cast<std::size_t>(c) * m_capacity;
        float* dst = outPlanar.data() + static_cast<std::size_t>(c) * frames;
        for (std::size_t i = 0; i < count; ++i) {
            dst[i] = src[(read + i) % m_capacity];
        }
        for (std::size_t i = count; i < frames; ++i) {
            dst[i] = 0.0f;
        }
    }
    m_read.store(read + count, std::memory_order_release);
    if (count < frames) { m_underruns.fetch_add(1, std::memory_order_relaxed); }
    return count;
}

std::size_t AudioStreamRing::availableFrames() const noexcept {
    const auto write = m_write.load(std::memory_order_acquire);
    const auto read = m_read.load(std::memory_order_acquire);
    return static_cast<std::size_t>(write - read);
}

AudioStateBlock::AudioStateBlock(std::size_t bytes) : m_cells((bytes + sizeof(Cell) - 1) / sizeof(Cell)) {}

std::shared_ptr<AudioStateBlock> AudioStateStore::acquire(const std::string& key, std::size_t bytes, bool& created) {
    const auto rounded = (bytes + NT_DSP_STATE_ALIGNMENT - 1) / NT_DSP_STATE_ALIGNMENT * NT_DSP_STATE_ALIGNMENT;
    const auto found = m_blocks.find(key);
    created = found == m_blocks.end() || found->second->bytes() != rounded;
    if (!created) { return found->second; }
    auto block = std::make_shared<AudioStateBlock>(bytes);
    m_staged.emplace_back(key, block);
    return block;
}

AudioStateStore::ParamMemory AudioStateStore::acquireParam(const std::string& key, float initial, bool& created) {
    const auto found = m_params.find(key);
    created = found == m_params.end();
    if (!created) { return found->second; }
    auto memory = std::make_shared<float>(initial);
    m_stagedParams.emplace_back(key, memory);
    return memory;
}

void AudioStateStore::commit() {
    for (auto& [key, block] : m_staged) { m_blocks[key] = std::move(block); }
    m_staged.clear();
    for (auto& [key, memory] : m_stagedParams) { m_params[key] = std::move(memory); }
    m_stagedParams.clear();
}

std::size_t AudioStateStore::collect() {
    m_staged.clear();
    m_stagedParams.clear();
    std::erase_if(m_params, [](const auto& entry) { return entry.second.use_count() == 1; });
    return std::erase_if(m_blocks, [](const auto& entry) { return entry.second.use_count() == 1; });
}

void registerAudioKernels(Registry& registry) {
    for (unsigned i = 0; const auto* name = nt_dsp_builtin_name(i); ++i) {
        const auto& kernel = *nt_dsp_builtin(name);
        registry.kernels.insert_or_assign(name, KernelDefinition{
            std::vector<std::string>(kernel.inputs, "session"), std::vector<std::string>(kernel.outputs, "session"),
            std::strcmp(name, BLOCK_DELAY_KERNEL) == 0});
    }
}
AudioExecutor::AudioExecutor(std::unique_ptr<Storage> storage) : storage_(std::move(storage)) {}
AudioExecutor::~AudioExecutor() = default;
std::span<const unsigned> AudioExecutor::parameterSlots() const noexcept { return storage_->parameterSlots; }
std::span<const std::string> AudioExecutor::bufferSlots() const noexcept { return storage_->bufferSlotIds; }
void AudioExecutor::bindBufferSlot(std::size_t slotIndex, std::span<const float* const> planarChannels,
                                   std::uint64_t frames, bool resetCursor) noexcept {
    auto& data = *storage_;
    if (slotIndex >= data.bufferSlotIds.size()) { return; }
    data.slotStreams[slotIndex] = nullptr;
    auto& scratch = data.slotStreamScratch[slotIndex];
    std::fill(scratch.begin(), scratch.end(), 0.0f);
    for (auto& node : data.nodes) {
        if (node.bufferSlotIndex != static_cast<int>(slotIndex)) { continue; }
        node.sample = {};
        if (frames > 0 && planarChannels.size() >= data.channels) {
            for (unsigned c = 0; c < data.channels; ++c) { node.sample[c] = planarChannels[c]; }
            node.sampleFrames = frames;
        } else {
            node.sampleFrames = 0;
        }
        // A14: commit cursor reset directly into the persistent AudioStateBlock
        // on bind so a paused slot replace followed by a plan swap preserves
        // cursor 0 on resume.
        if (resetCursor) { node.kernel->init(node.state->data(), &node.config); }
    }
}
void AudioExecutor::bindStreamSlot(std::size_t slotIndex, AudioStreamRing* stream) noexcept {
    auto& data = *storage_;
    if (slotIndex >= data.bufferSlotIds.size()) { return; }
    if (stream && stream->channels() != data.channels) { stream = nullptr; }
    data.slotStreams[slotIndex] = stream;
    auto& scratch = data.slotStreamScratch[slotIndex];
    std::fill(scratch.begin(), scratch.end(), 0.0f);
    for (auto& node : data.nodes) {
        if (node.bufferSlotIndex != static_cast<int>(slotIndex)) { continue; }
        if (stream) {
            for (unsigned c = 0; c < data.channels; ++c) {
                node.sample[c] = scratch.data() + static_cast<std::size_t>(c) * data.quantum;
            }
            node.sampleFrames = data.quantum;
        } else {
            node.sample = {};
            node.sampleFrames = 0;
        }
    }
}
void AudioExecutor::continueAt(std::uint64_t streamFrame) noexcept { storage_->streamFrame = streamFrame; }
std::size_t AudioExecutor::linkedStates() const noexcept { return storage_->linked; }
std::span<const float> AudioExecutor::sink(unsigned index) const noexcept {
    return index < storage_->sinks.size() ? std::span<const float>(storage_->sinks[index].pcm) : std::span<const float>{};
}
nt_dsp_meter AudioExecutor::meter(unsigned node) const noexcept { return node < storage_->nodes.size() ? storage_->nodes[node].meter : nt_dsp_meter{}; }
std::size_t AudioExecutor::nodeCount() const noexcept { return storage_->nodes.size(); }
std::pair<float, float> AudioExecutor::nodeOutputLevel(std::size_t node) const noexcept {
    if (node >= storage_->nodes.size()) { return {0.0f, 0.0f}; }
    return {storage_->nodes[node].outputPeak, storage_->nodes[node].outputRms};
}
void AudioExecutor::reset() noexcept {
    auto& data = *storage_;
    data.streamFrame = 0;
    for (std::size_t slot = 0; slot < data.initial.size(); ++slot) { *data.previous[slot] = data.initial[slot]; }
    std::copy(data.initial.begin(), data.initial.end(), data.snapshot.begin());
    for (auto& node : data.nodes) {
        node.kernel->init(node.state->data(), &node.config);
        node.meter = {};
        node.outputPeak = 0.0f;
        node.outputRms = 0.0f;
    }
    for (auto& buffer : data.buffers) { std::fill(buffer.pcm.begin(), buffer.pcm.end(), 0.0f); }
    for (auto& sink : data.sinks) { std::fill(sink.pcm.begin(), sink.pcm.end(), 0.0f); }
    for (auto& scratch : data.slotStreamScratch) { std::fill(scratch.begin(), scratch.end(), 0.0f); }
}
AudioQuantumResult AudioExecutor::process(AudioParamSnapshot params, std::span<const AudioEvent> events) noexcept {
    auto& data = *storage_;
    AudioQuantumResult result{false, data.streamFrame};
    if (data.streamFrame > std::numeric_limits<std::uint64_t>::max() - data.quantum || events.size() > data.maxUserEvents) { return result; }
    if (params.valid) {
        if (params.values.size() != data.previous.size()) { return result; }
        for (float value : params.values) { if (!std::isfinite(value)) { return result; } }
    }
    const auto end = data.streamFrame + data.quantum;
    for (std::size_t i = 0; i < events.size(); ++i) {
        const auto& event = events[i];
        if (event.node >= data.nodes.size() || event.type < NT_DSP_RESET || event.type > NT_DSP_SEEK ||
            !std::isfinite(event.value) || (i > 0 && event.streamFrame < events[i - 1].streamFrame)) { return result; }
        const auto& node = data.nodes[event.node];
        if (!(node.kernel->event_mask & (1u << event.type))) { return result; }
        if (event.type == NT_DSP_SEEK && (event.value < 0 || event.value > static_cast<double>(node.sampleFrames) ||
            event.value != std::floor(event.value))) { return result; }
    }
    // No mutation occurs before the whole supplied snapshot/event batch validates.
    if (params.valid) { std::copy(params.values.begin(), params.values.end(), data.snapshot.begin()); }
    // A failed snapshot keeps the previous target, including a one-pole tail.
    for (std::size_t slot = 0; slot < data.snapshot.size(); ++slot) {
        const double start = *data.previous[slot];
        double filtered = start;
        const double target = data.snapshot[slot];
        for (unsigned frame = 0; frame < data.quantum; ++frame) {
            double value = target;
            if (data.smoothing[slot] == Smoothing::ramp) {
                value = start + (target - start) * frame / (data.quantum - 1);
            } else if (data.smoothing[slot] == Smoothing::onePole) {
                filtered = target + (filtered - target) * data.coefficient[slot];
                if (std::abs(filtered) < 1e-30) { filtered = 0; }
                value = filtered;
            }
            data.parameterFrames[slot * data.quantum + frame] = static_cast<float>(std::clamp(value,
                -static_cast<double>(std::numeric_limits<float>::max()), static_cast<double>(std::numeric_limits<float>::max())));
        }
    }
    for (auto& node : data.nodes) {
        const bool isStreamNode = node.bufferSlotIndex >= 0 &&
            data.slotStreams[static_cast<std::size_t>(node.bufferSlotIndex)] != nullptr;
        // Reserve one leading slot to rewind the per-quantum stream cursor via NT_DSP_SEEK
        // without re-initializing persistent transport state (playing/stopped).
        node.eventCount = isStreamNode ? 1u : 0u;
    }
    for (const auto& event : events) {
        if (event.streamFrame >= end) { break; }
        ++data.nodes[event.node].eventCount; ++result.consumedEvents;
        if (event.streamFrame < data.streamFrame) { ++result.lateEvents; }
    }
    unsigned offset = 0;
    for (auto& node : data.nodes) {
        node.eventStart = offset;
        offset += node.eventCount;
        node.eventCount = 0;
        const bool isStreamNode = node.bufferSlotIndex >= 0 &&
            data.slotStreams[static_cast<std::size_t>(node.bufferSlotIndex)] != nullptr;
        if (isStreamNode) {
            data.events[node.eventStart + node.eventCount++] = {0u, NT_DSP_SEEK, 0.0};
        }
    }
    for (std::size_t i = 0; i < result.consumedEvents; ++i) {
        const auto& event = events[i]; auto& node = data.nodes[event.node];
        data.events[node.eventStart + node.eventCount++] = {
            event.streamFrame < data.streamFrame ? 0u : static_cast<unsigned>(event.streamFrame - data.streamFrame), event.type, event.value};
    }
    // A13/S18: pop each bound stream slot ring once per quantum into shared
    // per-slot scratch so fan-out sample-player nodes receive identical frames.
    for (std::size_t slotIdx = 0; slotIdx < data.slotStreams.size(); ++slotIdx) {
        auto* ring = data.slotStreams[slotIdx];
        if (!ring) { continue; }
        auto& scratch = data.slotStreamScratch[slotIdx];
        if (ring->channels() != data.channels) {
            std::fill(scratch.begin(), scratch.end(), 0.0f);
            ++result.streamSlotUnderruns;
            continue;
        }
        const auto got = ring->popPlanar(scratch, data.quantum);
        if (got < data.quantum) { ++result.streamSlotUnderruns; }
    }
    for (auto& node : data.nodes) {
        for (unsigned i = 0; i < node.params.size(); ++i) {
            const auto slot = node.params[i];
            node.begin[i] = data.parameterFrames[slot * data.quantum];
            node.end[i] = data.parameterFrames[(slot + 1) * data.quantum - 1];
        }
        const nt_dsp_event* nodeEvents = data.events.data() + node.eventStart;
        unsigned nodeEventCount = node.eventCount;
        if (node.bufferSlotIndex >= 0 && data.slotStreams[static_cast<std::size_t>(node.bufferSlotIndex)] != nullptr) {
            auto& scratch = data.slotStreamScratch[static_cast<std::size_t>(node.bufferSlotIndex)];
            for (unsigned c = 0; c < data.channels; ++c) {
                node.sample[c] = scratch.data() + static_cast<std::size_t>(c) * data.quantum;
            }
            node.sampleFrames = data.quantum;
        }
        // Delayed kernels (BlockDelay, section 5.3) emit previously captured samples
        // during topological traversal so cycle partners read the delayed quantum first.
        const nt_dsp_args args{node.delayed ? nullptr : node.inputs.data(), node.outputs.data(), node.begin.data(), node.end.data(),
            nodeEvents, nodeEventCount, data.quantum, data.streamFrame,
            node.sample.data(), node.sampleFrames, &node.meter, node.parameterFrames.data()};
        node.kernel->process(node.state->data(), &args);
        float outPeak = 0.0f;
        double outSumSq = 0.0;
        const std::size_t outChannels = node.outputs.size();
        if (outChannels > 0 && data.quantum > 0) {
            for (std::size_t ch = 0; ch < outChannels; ++ch) {
                const float* samples = node.outputs[ch];
                for (unsigned frame = 0; frame < data.quantum; ++frame) {
                    const float s = samples[frame];
                    if (std::isfinite(s)) {
                        const float a = std::abs(s);
                        if (a > outPeak) { outPeak = a; }
                        outSumSq += static_cast<double>(s) * static_cast<double>(s);
                    }
                }
            }
            const double totalSamples = static_cast<double>(outChannels) * static_cast<double>(data.quantum);
            node.outputPeak = outPeak;
            node.outputRms = static_cast<float>(std::sqrt(outSumSq / totalSamples));
        } else {
            node.outputPeak = 0.0f;
            node.outputRms = 0.0f;
        }
    }
    // Capture phase for delayed kernels: all producers have written their outputs for
    // this quantum and buffer liveness holds them untouched until here (RT-F42).
    for (auto& node : data.nodes) {
        if (!node.delayed) { continue; }
        const nt_dsp_args capture{node.inputs.data(), nullptr, node.begin.data(), node.end.data(),
            nullptr, 0, data.quantum, data.streamFrame, node.sample.data(), node.sampleFrames, nullptr, node.parameterFrames.data()};
        node.kernel->process(node.state->data(), &capture);
    }
    for (auto& sink : data.sinks) {
        const auto& source = data.buffers[sink.buffer].pcm;
        for (std::size_t i = 0; i < source.size(); ++i) {
            if (std::isfinite(source[i])) { sink.pcm[i] = source[i]; }
            else { sink.pcm[i] = 0; ++result.nonFiniteSamples; }
        }
    }
    for (std::size_t slot = 0; slot < data.previous.size(); ++slot) { *data.previous[slot] = data.parameterFrames[(slot + 1) * data.quantum - 1]; }
    data.streamFrame = end; result.accepted = true;
    return result;
}

AudioExecutor::Prepared AudioExecutor::prepare(const Plan& plan, std::vector<AudioBufferSlot> slots, AudioPrepareOptions options) {
    std::string current = "$audio";
    const auto failure = [&](std::string reason, std::string detail) -> Prepared { return {nullptr, Diagnostic{current, std::move(reason), std::move(detail)}}; };
    try {
        if (options.maxEvents == 0 || options.maxEvents > 65536 || options.maxBytes > 1024ull * 1024 * 1024) { return failure("budget", "Invalid audio preparation limits"); }
        // Preserve control producers for parameter-reference validation. The host
        // still prepares control instructions and supplies snapshots separately.
        auto projection = plan;
        projection["render"] = {{"passes", Plan::array()}};
        Registry registry; registerAudioKernels(registry); registerControlOperations(registry);
        const auto loaded = loadPlan(projection.dump(), registry);
        if (!loaded.plan) { return {nullptr, loaded.error}; }
        const auto& document = *loaded.plan;
        auto data = std::make_unique<Storage>();
        data->slots = std::move(slots);
        data->quantum = document["session"]["quantum"].get<unsigned>();
        const auto rate = document["session"]["sampleRate"].get<unsigned>();
        const auto layout = channels(document["session"]["channels"]);
        data->channels = layout;
        std::size_t bytes = 0;
        const auto reserve = [&](std::size_t amount) {
            if (amount > options.maxBytes - bytes) { throw std::length_error("Audio storage exceeds budget"); }
            bytes += amount;
        };
        reserve(static_cast<std::size_t>(options.maxEvents) * sizeof(nt_dsp_event));
        data->maxUserEvents = options.maxEvents;
        data->events.resize(options.maxEvents);
        std::unordered_map<std::string, std::size_t> sampleIndices;
        std::unordered_map<std::string, const Plan*> declaredSlots;
        for (const auto& slot : document["slots"]) { declaredSlots.emplace(slot["id"].get<std::string>(), &slot); }
        reserve(data->slots.capacity() * sizeof(AudioBufferSlot));
        for (std::size_t i = 0; i < data->slots.size(); ++i) {
            const auto& slot = data->slots[i]; current = slot.id;
            if (slot.sampleRate != rate || slot.channels != layout || slot.samples.empty() || slot.samples.size() % layout != 0 ||
                !sampleIndices.emplace(slot.id, i).second) { return failure("buffer_slot", "Slot must be unique planar PCM at session rate/layout"); }
            const auto declared = declaredSlots.find(slot.id);
            if (declared == declaredSlots.end() || (*declared->second)["kind"] != "buffer" || channels((*declared->second)["channels"]) != layout) {
                return failure("buffer_slot", "PCM has no matching buffer slot declaration");
            }
            reserve(slot.samples.capacity() * sizeof(float));
        }
        std::unordered_map<unsigned, unsigned> bufferIndices;
        reserve(document["audio"]["buffers"].size() * sizeof(Buffer));
        data->buffers.reserve(document["audio"]["buffers"].size());
        for (const auto& description : document["audio"]["buffers"]) {
            const auto count = channels(description["channels"]);
            reserve(count * data->quantum * sizeof(float));
            bufferIndices.emplace(description["id"].get<unsigned>(), static_cast<unsigned>(data->buffers.size()));
            data->buffers.push_back({count, std::vector<float>(count * data->quantum)});
        }
        std::unordered_set<unsigned> used;
        for (const auto& node : document["audio"]["nodes"]) { for (const auto& slot : node["params"]) { used.insert(slot.get<unsigned>()); } }
        std::unordered_map<unsigned, unsigned> paramIndices;
        data->parameterSlots.reserve(used.size()); data->initial.reserve(used.size());
        data->smoothing.reserve(used.size()); data->coefficient.reserve(used.size()); data->previous.reserve(used.size());
        for (const auto& param : document["params"]) {
            const auto slot = param["slot"].get<unsigned>();
            if (!used.contains(slot)) { continue; }
            current = param["node"].get<std::string>();
            const auto& value = param["value"];
            if (!value.is_number() && !value.is_boolean()) { return failure("parameter", "Audio parameters must be scalar"); }
            const double number = value.is_boolean() ? (value.get<bool>() ? 1.0 : 0.0) : value.get<double>();
            if (std::abs(number) > std::numeric_limits<float>::max()) { return failure("parameter", "Audio parameter exceeds float range"); }
            reserve(sizeof(float) * (3 + data->quantum) + sizeof(unsigned) + sizeof(Smoothing) + sizeof(double));
            paramIndices.emplace(slot, static_cast<unsigned>(data->parameterSlots.size()));
            data->parameterSlots.push_back(slot); data->initial.push_back(static_cast<float>(number));
            // Section 11.3: an equal graph node and field links the memory the
            // running plan smooths from. It is live there and not touched here.
            bool created = true;
            data->previous.push_back(options.states
                ? options.states->acquireParam(Plan::array({param["node"], param["field"]}).dump(), data->initial.back(), created)
                : std::make_shared<float>(data->initial.back()));
            data->smoothing.push_back(param["smooth"] == "ramp" ? Smoothing::ramp : (param["smooth"] == "onePole" ? Smoothing::onePole : Smoothing::none));
            data->coefficient.push_back(param["smooth"] == "onePole" ? math::exponential(-1 / (param["timeConstant"].get<double>() * rate)) : 0);
        }
        data->snapshot = data->initial;
        data->parameterFrames.resize(data->initial.size() * data->quantum);
        std::unordered_map<std::string, const Plan*> nodeDescriptions;
        for (const auto& node : document["audio"]["nodes"]) { nodeDescriptions.emplace(node["node"].get<std::string>(), &node); }
        reserve(document["audio"]["nodes"].size() * sizeof(Node));
        data->nodes.reserve(document["audio"]["nodes"].size());
        std::unordered_map<std::string, std::size_t> bufferSlotIndices;
        std::size_t samplePlayerNodes = 0;
        for (const auto& description : document["audio"]["nodes"]) {
            current = description["node"].get<std::string>();
            const auto name = description["kernel"].get<std::string>();
            Node node; node.kernel = nt_dsp_builtin(name.c_str());
            if (description["stateVersion"] != node.kernel->state_version) { return failure("state_version", "Unsupported DSP state version"); }
            if (description["params"].size() != node.kernel->params) { return failure("parameter", "Kernel parameter count differs"); }
            node.config = {rate, data->quantum, layout, seed(document["session"]["seed"].get<std::uint32_t>(), current), 0};
            if (name == "delay") {
                if (!description.contains("delayFrames")) { return failure("delay", "Delay requires delayFrames"); }
                node.config.delay_frames = description["delayFrames"].get<unsigned>();
            } else if (name == BLOCK_DELAY_KERNEL) {
                if (!description.contains("delayFrames")) { return failure("delay", "BlockDelay requires delayFrames"); }
                const auto frames = description["delayFrames"].get<unsigned>();
                if (frames < data->quantum) { return failure("delay", "BlockDelay requires delayFrames of at least one quantum"); }
                node.config.delay_frames = frames;
                node.delayed = true;
            } else if (description.contains("delayFrames")) { return failure("delay", "Only delay and block-delay accept delayFrames"); }
            if (name == "sample-player") {
                if (!description.contains("bufferSlot")) { return failure("buffer_slot", "Sample player requires bufferSlot"); }
                ++samplePlayerNodes;
                reserve(sizeof(nt_dsp_event));
                const auto slotId = description["bufferSlot"].get<std::string>();
                auto [idxIt, inserted] = bufferSlotIndices.emplace(slotId, data->bufferSlotIds.size());
                if (inserted) {
                    data->bufferSlotIds.push_back(slotId);
                    data->slotStreams.push_back(nullptr);
                    reserve(static_cast<std::size_t>(layout) * data->quantum * sizeof(float));
                    data->slotStreamScratch.emplace_back(static_cast<std::size_t>(layout) * data->quantum, 0.0f);
                }
                node.bufferSlotIndex = static_cast<int>(idxIt->second);
                const auto slot = sampleIndices.find(slotId);
                if (slot == sampleIndices.end()) {
                    if (!options.allowPendingSlots) { return failure("buffer_slot", "Missing prepared PCM"); }
                    node.sampleFrames = 0;
                } else {
                    const auto& source = data->slots[slot->second]; node.sampleFrames = source.samples.size() / layout;
                    for (unsigned c = 0; c < layout; ++c) { node.sample[c] = source.samples.data() + c * node.sampleFrames; }
                }
            } else if (description.contains("bufferSlot")) { return failure("buffer_slot", "Only sample-player accepts bufferSlot"); }
            const auto bytesNeeded = node.kernel->state_size(&node.config);
            reserve((bytesNeeded + sizeof(Cell) - 1) / sizeof(Cell) * sizeof(Cell));
            bool created = true;
            if (options.states) {
                // Section 11.3: the state key. An equal key links the running block.
                const auto key = Plan::array({current, name, node.kernel->state_version, node.config.delay_frames,
                    description.value("bufferSlot", std::string()), rate, data->quantum, layout}).dump();
                node.state = options.states->acquire(key, bytesNeeded, created);
            } else {
                node.state = std::make_shared<AudioStateBlock>(bytesNeeded);
            }
            // A new block is initialized at once, so a later rejection cannot
            // leave an uninitialized block in the store. A linked block is
            // live in the running plan and is not touched here.
            if (created) { node.kernel->init(node.state->data(), &node.config); } else { ++data->linked; }
            reserve((node.kernel->inputs + node.kernel->outputs) * layout * sizeof(float*) + node.kernel->params * (2 * sizeof(float) + sizeof(unsigned) + sizeof(float*)));
            node.inputs.reserve(node.kernel->inputs * layout); node.outputs.reserve(node.kernel->outputs * layout); node.params.reserve(node.kernel->params);
            node.parameterFrames.reserve(node.kernel->params);
            for (const auto& input : description["in"]) {
                const auto& producer = *nodeDescriptions.at(input["node"].get<std::string>());
                const auto& buffer = data->buffers[bufferIndices.at(producer["out"][input["output"].get<unsigned>()].get<unsigned>())];
                for (unsigned c = 0; c < layout; ++c) { node.inputs.push_back(buffer.pcm.data() + c * data->quantum); }
            }
            for (const auto& output : description["out"]) {
                auto& buffer = data->buffers[bufferIndices.at(output.get<unsigned>())];
                for (unsigned c = 0; c < layout; ++c) { node.outputs.push_back(buffer.pcm.data() + c * data->quantum); }
            }
            for (const auto& slot : description["params"]) {
                const auto index = paramIndices.at(slot.get<unsigned>());
                node.params.push_back(index); node.parameterFrames.push_back(data->parameterFrames.data() + index * data->quantum);
            }
            node.begin.resize(node.params.size()); node.end.resize(node.params.size());
            data->nodes.push_back(std::move(node));
        }
        data->events.resize(data->maxUserEvents + samplePlayerNodes);
        data->sinks.reserve(document["audio"]["sinks"].size());
        for (const auto& description : document["audio"]["sinks"]) {
            current = description["node"].get<std::string>();
            const auto buffer = bufferIndices.at(description["buffer"].get<unsigned>());
            reserve(sizeof(Sink) + data->buffers[buffer].pcm.size() * sizeof(float));
            data->sinks.push_back({buffer, std::vector<float>(data->buffers[buffer].pcm.size())});
        }
        return {std::make_unique<AudioExecutor>(std::move(data)), std::nullopt};
    } catch (const Plan::exception& error) { return failure("structure", error.what()); }
    catch (const std::length_error& error) { return failure("budget", error.what()); }
}
}
