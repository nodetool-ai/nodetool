#include "nodetool/realtime/render.h"
#include <algorithm>
#include <cmath>
#include <map>
#include <stdexcept>
#include <tuple>

namespace nt::realtime {
namespace {
constexpr unsigned none = NO_RENDER_TEXTURE;

std::uint64_t hashMix(std::uint64_t hash, std::string_view text) noexcept {
    for (const unsigned char byte : text) { hash = (hash ^ byte) * 1099511628211ull; }
    hash = (hash ^ 0xffu) * 1099511628211ull;
    return hash;
}

// Render thread only after preparation. Input IDs address slots, then passes.
struct Pass {
    std::vector<unsigned> sources;
    std::vector<unsigned> registers;
    std::vector<unsigned> inputs;
    std::vector<std::uint64_t> seen;
    std::vector<std::uint64_t> seenResources;
    std::vector<ControlValue> uniforms;
    std::shared_ptr<RenderRetainedState> retainedState;
    std::uint64_t inputsHash = 0;
    unsigned group = 0;
    unsigned texture = none;
    unsigned lastUse = 0;
    std::uint64_t version = 0;
    bool reachable = false;
    bool valid = false;
    bool syncedFromState = false;
};
// Render thread only. Intrusive lists avoid allocation and stale heap entries.
struct Cell { unsigned owner = none; unsigned previous = none; unsigned next = none; unsigned group = none; };
struct Group {
    RenderTextureSpec spec;
    bool retained = false;
    unsigned head = none;
    unsigned tail = none;
    unsigned peak = 0;
    unsigned total = 0;
    std::vector<unsigned> candidates;
};
bool equal(const ControlValue& a, const ControlValue& b) noexcept {
    return a.width == b.width && std::equal(a.lanes.begin(), a.lanes.begin() + a.width, b.lanes.begin());
}
RenderColorSpace colorSpace(const Plan& value) {
    if (value == "srgb") { return RenderColorSpace::srgb; }
    if (value == "encoded-sdr") { return RenderColorSpace::encodedSdr; }
    return value == "data" ? RenderColorSpace::data : RenderColorSpace::linear;
}
RenderAlphaMode alphaMode(const Plan& value) {
    if (value == "straight") { return RenderAlphaMode::straight; }
    if (value == "opaque") { return RenderAlphaMode::opaque; }
    return RenderAlphaMode::premultiplied;
}
RenderTextureSpec dimensions(const Plan& output, unsigned width, unsigned height,
    const RenderTextureSpec* input = nullptr) {
    RenderTextureSpec result{width, height, output["format"] == "rgba16float" ? RenderFormat::rgba16float : RenderFormat::rgba8unorm};
    const auto& size = output["size"];
    if (size["kind"] == "fixed") { result.width = size["width"]; result.height = size["height"]; }
    if (size["kind"] == "input") {
        if (!input) { throw std::runtime_error("Input-relative dimensions need a bound input"); }
        const double scale = size["scale"];
        const double w = std::floor(input->width * scale), h = std::floor(input->height * scale);
        if (w < 1 || h < 1 || w > 16384 || h > 16384) { throw std::runtime_error("Scaled dimensions exceed texture limits"); }
        result.width = static_cast<unsigned>(w); result.height = static_cast<unsigned>(h);
    }
    return result;
}
}

struct RenderRetainedState::Impl {
    std::uint64_t resourceId = 0;
    // Live cache metadata: render thread only after prepare.
    std::uint64_t version = 0;
    std::uint64_t inputsHash = 0;
    std::vector<std::uint64_t> inputVersions;
    std::vector<std::uint64_t> inputResources;
    std::size_t inputCount = 0;
    std::vector<ControlValue> uniforms;
    std::size_t uniformCount = 0;
    bool valid = false;
    bool populated = false;

    Impl(std::uint64_t id, std::size_t inputCap, std::size_t uniformCap)
        : resourceId(id), inputVersions(inputCap, 0), inputResources(inputCap, 0), uniforms(uniformCap) {}
};

RenderRetainedState::RenderRetainedState(std::uint64_t resourceId, std::size_t inputCapacity, std::size_t uniformCapacity)
    : m_impl(std::make_unique<Impl>(resourceId, inputCapacity, uniformCapacity)) {}
RenderRetainedState::~RenderRetainedState() = default;
std::uint64_t RenderRetainedState::resourceId() const noexcept { return m_impl->resourceId; }
bool RenderRetainedState::valid() const noexcept { return m_impl->valid; }
std::uint64_t RenderRetainedState::version() const noexcept { return m_impl->version; }

RenderFeedbackState::RenderFeedbackState(std::uint64_t resourceA, std::uint64_t resourceB)
    : m_resourceIds{resourceA, resourceB} {}
RenderFeedbackState::~RenderFeedbackState() = default;
std::array<std::uint64_t, 2> RenderFeedbackState::resourceIds() const noexcept { return m_resourceIds; }
std::uint64_t RenderFeedbackState::readResourceId() const noexcept { return m_resourceIds[m_front]; }
std::uint64_t RenderFeedbackState::writeResourceId() const noexcept { return m_resourceIds[1u - m_front]; }
unsigned RenderFeedbackState::frontIndex() const noexcept { return m_front; }
bool RenderFeedbackState::initialized() const noexcept { return m_initialized; }
std::uint64_t RenderFeedbackState::advances() const noexcept { return m_advances; }
void RenderFeedbackState::advance() noexcept {
    m_initialized = true;
    m_front ^= 1u;
    ++m_advances;
}
void RenderFeedbackState::invalidate() noexcept {
    m_initialized = false;
    m_front = 0;
}

std::string RenderStateStore::encodeKey(const RenderPassKey& key) {
    const char* format = key.output.format == RenderFormat::rgba16float ? "rgba16float" : "rgba8unorm";
    const char* cs = "linear";
    if (key.colorSpace == RenderColorSpace::srgb) { cs = "srgb"; }
    else if (key.colorSpace == RenderColorSpace::encodedSdr) { cs = "encoded-sdr"; }
    else if (key.colorSpace == RenderColorSpace::data) { cs = "data"; }
    const char* alpha = "premultiplied";
    if (key.alpha == RenderAlphaMode::straight) { alpha = "straight"; }
    else if (key.alpha == RenderAlphaMode::opaque) { alpha = "opaque"; }
    return Plan::array({key.node, key.module, format, cs, alpha, key.output.width, key.output.height}).dump();
}

bool RenderStateStore::hasRetained(const RenderPassKey& key) const {
    return m_retained.contains(encodeKey(key));
}

std::shared_ptr<RenderRetainedState> RenderStateStore::acquireRetained(
    const RenderPassKey& key, std::size_t inputCount, std::size_t uniformCount, bool& created) {
    auto& entry = m_retained[encodeKey(key)];
    if (entry && entry->m_impl->inputVersions.size() >= inputCount && entry->m_impl->uniforms.size() >= uniformCount) {
        created = false;
        return entry;
    }
    created = true;
    entry = std::make_shared<RenderRetainedState>(m_nextResourceId++, inputCount, uniformCount);
    return entry;
}

std::shared_ptr<RenderFeedbackState> RenderStateStore::acquireFeedback(const RenderPassKey& key, bool& created) {
    auto& entry = m_feedback[encodeKey(key)];
    if (entry) {
        created = false;
        return entry;
    }
    created = true;
    const auto a = m_nextResourceId++;
    const auto b = m_nextResourceId++;
    entry = std::make_shared<RenderFeedbackState>(a, b);
    return entry;
}

std::size_t RenderStateStore::collect(std::vector<std::uint64_t>* reclaimedResourceIds) {
    std::size_t removed = 0;
    for (auto it = m_retained.begin(); it != m_retained.end();) {
        if (it->second.use_count() == 1) {
            if (reclaimedResourceIds) { reclaimedResourceIds->push_back(it->second->resourceId()); }
            it = m_retained.erase(it);
            ++removed;
        } else {
            ++it;
        }
    }
    for (auto it = m_feedback.begin(); it != m_feedback.end();) {
        if (it->second.use_count() == 1) {
            if (reclaimedResourceIds) {
                const auto ids = it->second->resourceIds();
                reclaimedResourceIds->push_back(ids[0]);
                reclaimedResourceIds->push_back(ids[1]);
            }
            it = m_feedback.erase(it);
            ++removed;
        } else {
            ++it;
        }
    }
    return removed;
}

// Exclusive render-thread ownership after preparation. No retained JSON data.
struct RenderSchedule::Storage {
    std::vector<RenderSlotSpec> slots;
    std::vector<RenderPassSpec> specs;
    std::vector<RenderTextureSpec> textures;
    std::vector<std::uint64_t> textureIds;
    std::vector<Pass> passes;
    std::vector<Group> groups;
    std::vector<Cell> cells;
    std::vector<std::vector<unsigned>> releaseAt;
    std::vector<std::uint64_t> slotVersions;
    std::vector<RenderCommand> commands;
    std::size_t bytes = 0;
    std::size_t linkedRetained = 0;
    unsigned source = none;
    unsigned registerCount = 0;
    RenderColorSpace presentation = RenderColorSpace::linear;
    bool volatileWork = false;
    bool first = true;
    bool pending = false;

    void remove(unsigned groupId, unsigned cell) noexcept {
        auto& group = groups[groupId]; auto& item = cells[cell];
        if (item.previous == none) { group.head = item.next; } else { cells[item.previous].next = item.next; }
        if (item.next == none) { group.tail = item.previous; } else { cells[item.next].previous = item.previous; }
        item.previous = none; item.next = none;
    }
    void append(unsigned groupId, unsigned cell) noexcept {
        auto& group = groups[groupId]; auto& item = cells[cell];
        item.group = groupId;
        item.previous = group.tail; item.next = none;
        if (group.tail == none) { group.head = cell; } else { cells[group.tail].next = cell; }
        group.tail = cell;
    }
};
std::size_t RenderTextureSpec::bytes() const noexcept { return static_cast<std::size_t>(width) * height * (format == RenderFormat::rgba16float ? 8 : 4); }
RenderSchedule::RenderSchedule(std::unique_ptr<Storage> storage) : storage_(std::move(storage)) {}
RenderSchedule::~RenderSchedule() = default;
std::span<const RenderSlotSpec> RenderSchedule::slots() const noexcept { return storage_->slots; }
std::span<const RenderPassSpec> RenderSchedule::passes() const noexcept { return storage_->specs; }
std::span<const RenderTextureSpec> RenderSchedule::textures() const noexcept { return storage_->textures; }
std::span<const std::uint64_t> RenderSchedule::textureIds() const noexcept { return storage_->textureIds; }
std::size_t RenderSchedule::linkedRetainedOutputs() const noexcept { return storage_->linkedRetained; }
std::span<const unsigned> RenderSchedule::outputCandidates(unsigned index) const noexcept {
    if (index >= storage_->passes.size() || !storage_->passes[index].reachable) { return {}; }
    const auto& pass = storage_->passes[index];
    return storage_->specs[index].retained ? std::span<const unsigned>(storage_->groups[pass.group].candidates) : std::span<const unsigned>(&pass.texture, 1);
}
std::size_t RenderSchedule::textureBytes() const noexcept { return storage_->bytes; }
RenderColorSpace RenderSchedule::presentationColorSpace() const noexcept { return storage_->presentation; }

RenderFramePlan RenderSchedule::beginFrame(const RenderFrameInput& input) noexcept {
    auto& data = *storage_;
    if (data.pending || input.registers.size() != data.registerCount || input.slotVersions.size() != data.slots.size()) { return {}; }
    // Validate the complete snapshot before changing cache metadata.
    bool work = data.first || input.targetChanged || (input.running && data.volatileWork);
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        const auto& pass = data.passes[i];
        if (!pass.reachable) { continue; }
        for (unsigned j = 0; j < pass.registers.size(); ++j) {
            const auto& value = input.registers[pass.registers[j]];
            if (value.width < 1 || value.width > 4) { return {}; }
            for (unsigned lane = 0; lane < value.width; ++lane) { if (!std::isfinite(value.lanes[lane])) { return {}; } }
            work = work || !equal(value, pass.uniforms[j]);
        }
        if (pass.version == std::numeric_limits<std::uint64_t>::max()) { return {}; }
    }
    work = work || !std::equal(input.slotVersions.begin(), input.slotVersions.end(), data.slotVersions.begin());
    if (!work || data.source == none) { return {true, false, none, 0, {}}; }
    std::copy(input.slotVersions.begin(), input.slotVersions.end(), data.slotVersions.begin());
    data.commands.clear();
    std::size_t evictions = 0;
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        auto& pass = data.passes[i];
        if (!pass.reachable) { continue; }
        const bool retained = data.specs[i].retained;
        // Section 11.3: on the first frame of a swapped schedule, adopt cached
        // metadata from the linked RenderRetainedState on the render thread.
        // Always continue pass.version from st.version so a dirty linked pass
        // bumps to st.version + 1 and never collides with a downstream pass's
        // cached input version.
        if (retained && pass.retainedState && !pass.syncedFromState) {
            const auto& st = *pass.retainedState->m_impl;
            pass.version = st.version;
            if (st.valid && st.populated && st.inputsHash == pass.inputsHash &&
                st.inputCount == pass.sources.size() && st.uniformCount == pass.registers.size() &&
                pass.texture != none) {
                pass.valid = true;
                std::copy_n(st.inputVersions.begin(), st.inputCount, pass.seen.begin());
                std::copy_n(st.inputResources.begin(), st.inputCount, pass.seenResources.begin());
                std::copy_n(st.uniforms.begin(), st.uniformCount, pass.uniforms.begin());
            } else {
                pass.valid = false;
            }
            pass.syncedFromState = true;
        }
        bool dirty = !retained || !pass.valid;
        for (unsigned j = 0; j < pass.sources.size(); ++j) {
            const auto source = pass.sources[j];
            const bool slot = source < data.slots.size();
            const auto version = slot ? data.slotVersions[source] : data.passes[source - data.slots.size()].version;
            const std::uint64_t resourceId = (!slot && data.passes[source - data.slots.size()].retainedState)
                ? data.passes[source - data.slots.size()].retainedState->resourceId()
                : 0;
            dirty = dirty || version != pass.seen[j] || resourceId != pass.seenResources[j];
            pass.seen[j] = version;
            pass.seenResources[j] = resourceId;
            pass.inputs[j] = slot ? source : data.passes[source - data.slots.size()].texture;
        }
        for (unsigned j = 0; j < pass.registers.size(); ++j) {
            const auto& value = input.registers[pass.registers[j]];
            dirty = dirty || !equal(value, pass.uniforms[j]); pass.uniforms[j] = value;
        }
        if (retained) {
            if (pass.texture == none) {
                const auto cell = data.groups[pass.group].head;
                // Preparation guarantees enough cells for simultaneously live outputs.
                if (cell == none) { completeFrame(false); return {}; }
                auto& owner = data.cells[cell].owner;
                if (owner != none) {
                    data.passes[owner].texture = none;
                    data.passes[owner].valid = false;
                    if (data.passes[owner].retainedState) {
                        data.passes[owner].retainedState->m_impl->valid = false;
                    }
                    ++evictions;
                }
                owner = i; pass.texture = cell; dirty = true;
                if (pass.retainedState) {
                    data.textureIds[cell] = pass.retainedState->resourceId();
                }
            }
            // Pin through the final consumer, keeping live inputs out of LRU.
            data.remove(pass.group, pass.texture);
        }
        if (dirty) {
            ++pass.version; pass.valid = retained;
            if (retained && pass.retainedState) {
                auto& st = *pass.retainedState->m_impl;
                st.version = pass.version;
                st.inputsHash = pass.inputsHash;
                st.inputCount = pass.sources.size();
                std::copy_n(pass.seen.begin(), st.inputCount, st.inputVersions.begin());
                std::copy_n(pass.seenResources.begin(), st.inputCount, st.inputResources.begin());
                st.uniformCount = pass.registers.size();
                std::copy_n(pass.uniforms.begin(), st.uniformCount, st.uniforms.begin());
                st.populated = true;
                st.valid = true;
            }
            data.commands.push_back({i, pass.texture, pass.inputs, pass.uniforms});
        }
        for (auto released : data.releaseAt[i]) {
            auto& previous = data.passes[released];
            if (data.specs[released].retained) { data.append(previous.group, previous.texture); }
        }
    }
    const auto source = data.source < data.slots.size() ? data.source : data.passes[data.source - data.slots.size()].texture;
    for (auto released : data.releaseAt[data.passes.size()]) {
        auto& pass = data.passes[released];
        if (data.specs[released].retained) { data.append(pass.group, pass.texture); }
    }
    data.pending = true;
    return {true, true, source, evictions, data.commands};
}
void RenderSchedule::completeFrame(bool success) noexcept {
    auto& data = *storage_;
    if (success && !data.pending) { return; }
    if (!success) {
        for (auto& pass : data.passes) {
            pass.valid = false;
            pass.syncedFromState = false;
            if (pass.retainedState) { pass.retainedState->m_impl->valid = false; }
        }
        // Rebuild only metadata after a rejected backend frame, without allocation.
        for (auto& group : data.groups) { group.head = none; group.tail = none; }
        for (unsigned i = 0; i < data.cells.size(); ++i) {
            if (data.cells[i].group != none) { data.append(data.cells[i].group, i); }
        }
    }
    data.first = !success; data.pending = false;
}

RenderSchedule::Prepared RenderSchedule::prepare(const Plan& plan, const Registry& registry, RenderOptions options) {
    std::string current = "$render";
    const auto failure = [&](std::string reason, std::string detail) -> Prepared { return {nullptr, Diagnostic{current, std::move(reason), std::move(detail)}}; };
    try {
        auto projection = plan;
        // Audio taps and analysis live outside the render schedule projection.
        // Validate analysis and signal.read invariants fail-closed before
        // stripping audio/analysis so invalid signal specs cannot be masked.
        if (projection.contains("analysis")) {
            if (!projection["analysis"].is_array()) { return failure("structure", "/analysis"); }
            const auto& sinks = (plan.contains("audio") && plan["audio"].is_object() &&
                                 plan["audio"].contains("sinks") && plan["audio"]["sinks"].is_array())
                                    ? plan["audio"]["sinks"]
                                    : Plan::array();
            std::unordered_set<unsigned> analysisIds;
            for (const auto& entry : projection["analysis"]) {
                if (!entry.is_object() || !entry.contains("id") || !entry["id"].is_number() ||
                    !entry.contains("tap") || !entry["tap"].is_number() ||
                    !entry.contains("node") || !entry["node"].is_string()) {
                    return failure("structure", "/analysis");
                }
                current = entry["node"].get<std::string>();
                const double rawId = entry["id"].get<double>();
                const double rawTap = entry["tap"].get<double>();
                if (!std::isfinite(rawId) || rawId < 0 || rawId > 99999 || std::floor(rawId) != rawId ||
                    !std::isfinite(rawTap) || rawTap < 0 || rawTap > 99999 || std::floor(rawTap) != rawTap) {
                    return failure("structure", "/analysis");
                }
                if (!analysisIds.insert(static_cast<unsigned>(rawId)).second) {
                    return failure("duplicate_analysis", "Duplicate analysis id");
                }
                const auto tapIdx = static_cast<std::size_t>(rawTap);
                if (tapIdx >= sinks.size() || !sinks[tapIdx].is_object() ||
                    sinks[tapIdx].value("kind", std::string()) != "tap") {
                    return failure("analysis_tap", "Analysis tap must reference an audio tap sink");
                }
            }
            std::unordered_set<unsigned> signalReadRegisters;
            if (projection.contains("control") && projection["control"].is_object() &&
                projection["control"].contains("ops") && projection["control"]["ops"].is_array()) {
                for (auto& op : projection["control"]["ops"]) {
                    if (!op.is_object() || op.value("op", std::string()) != "signal.read") { continue; }
                    current = op.contains("node") && op["node"].is_string() ? op["node"].get<std::string>() : "$control";
                    if (!op.contains("domain") || op["domain"] != "render") {
                        return failure("signal_domain", "signal.read is only valid in the render domain");
                    }
                    if (!op.contains("in") || !op["in"].is_array() || !op["in"].empty()) {
                        return failure("control_arity", "signal.read takes no register inputs");
                    }
                    if (!op.contains("values") || !op["values"].is_array() ||
                        (op["values"].size() != 1 && op["values"].size() != 2)) {
                        return failure("control_values", "signal.read requires [signalId] or [signalId, width]");
                    }
                    if (!op["values"][0].is_number()) { return failure("control_values", "Invalid signal id"); }
                    const double rawId = op["values"][0].get<double>();
                    if (!std::isfinite(rawId) || rawId < 0 || rawId > 99999 || std::floor(rawId) != rawId) {
                        return failure("control_values", "Invalid signal id");
                    }
                    if (!analysisIds.contains(static_cast<unsigned>(rawId))) {
                        return failure("missing_signal", "signal.read references an undeclared analysis signal");
                    }
                    unsigned width = 1;
                    if (op["values"].size() == 2) {
                        if (!op["values"][1].is_number()) { return failure("control_values", "Invalid signal width"); }
                        const double rawWidth = op["values"][1].get<double>();
                        if (!std::isfinite(rawWidth) || rawWidth < 1 || rawWidth > 4 || std::floor(rawWidth) != rawWidth) {
                            return failure("control_values", "Invalid signal width");
                        }
                        width = static_cast<unsigned>(rawWidth);
                    }
                    if (op.contains("out") && op["out"].is_number()) {
                        const double rawOut = op["out"].get<double>();
                        if (std::isfinite(rawOut) && rawOut >= 0 && std::floor(rawOut) == rawOut) {
                            signalReadRegisters.insert(static_cast<unsigned>(rawOut));
                        }
                    }
                    op["op"] = "constant";
                    op["values"] = Plan::array();
                    for (unsigned lane = 0; lane < width; ++lane) { op["values"].push_back(0.0); }
                }
            }
            if (projection.contains("params") && projection["params"].is_array()) {
                for (const auto& param : projection["params"]) {
                    if (!param.is_object() || !param.contains("renderConstant") || !param["renderConstant"].is_number()) {
                        continue;
                    }
                    const double rawReg = param["renderConstant"].get<double>();
                    if (std::isfinite(rawReg) && rawReg >= 0 && std::floor(rawReg) == rawReg &&
                        signalReadRegisters.contains(static_cast<unsigned>(rawReg))) {
                        current = param.contains("node") && param["node"].is_string()
                                      ? param["node"].get<std::string>()
                                      : "$params";
                        return failure("register", "Parameter register must have a constant producer");
                    }
                }
            }
            projection.erase("analysis");
        }
        projection["audio"] = {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}};
        Registry renderRegistry = registry; registerControlOperations(renderRegistry);
        const auto loaded = loadPlan(projection.dump(), renderRegistry);
        if (!loaded.plan) { return {nullptr, loaded.error}; }
        const auto& document = *loaded.plan;
        auto data = std::make_unique<Storage>();
        const unsigned width = document["session"]["width"], height = document["session"]["height"];
        data->registerCount = document["control"]["registers"];
        if (options.reservedTextureBytes > options.textureBudget) { return failure("budget", "Reserved textures exceed session budget"); }
        data->bytes = options.reservedTextureBytes;
        const auto allocate = [&](const RenderTextureSpec& spec) {
            if (spec.bytes() > options.textureBudget - data->bytes) { throw std::length_error("Live textures exceed session budget"); }
            data->bytes += spec.bytes(); data->textures.push_back(spec); data->cells.emplace_back();
            return static_cast<unsigned>(data->textures.size() - 1);
        };
        std::unordered_map<std::string, unsigned> sources;
        for (const auto& slot : document["slots"]) {
            if (slot["kind"] != "texture") { continue; }
            current = slot["id"].get<std::string>();
            const auto spec = dimensions(slot["output"], width, height);
            sources.emplace(current, static_cast<unsigned>(data->slots.size()));
            data->slots.push_back({current, spec, colorSpace(slot["output"]["colorSpace"]), slot["output"]["alpha"] == "premultiplied"}); allocate(spec);
        }
        data->slotVersions.resize(data->slots.size());
        const auto& descriptions = document["render"]["passes"];
        data->passes.reserve(descriptions.size()); data->specs.reserve(descriptions.size());
        std::vector<RenderPassKey> passKeys;
        passKeys.reserve(descriptions.size());
        std::map<std::tuple<unsigned, unsigned, RenderFormat, bool>, unsigned> groups;
        for (const auto& description : descriptions) {
            current = description["node"].get<std::string>();
            const auto module = description["module"].get<std::string>();
            if (registry.modules.at(module).delayedInputs) { return failure("feedback", "Feedback passes require WP23"); }
            const auto index = static_cast<unsigned>(data->passes.size());
            Pass pass; pass.lastUse = index;
            pass.inputsHash = 14695981039346656037ull;
            RenderPassSpec spec; spec.node = current; spec.module = module; spec.retained = description["retention"] == "retained";
            const RenderTextureSpec* relative = nullptr;
            for (auto input = description["inputs"].begin(); input != description["inputs"].end(); ++input) {
                const auto sourceName = input.value().get<std::string>();
                const auto source = sources.at(sourceName);
                pass.inputsHash = hashMix(pass.inputsHash, input.key());
                pass.inputsHash = hashMix(pass.inputsHash, sourceName);
                pass.sources.push_back(source); spec.inputs.push_back(input.key());
                const RenderTextureSpec* texture = nullptr;
                if (source < data->slots.size()) { texture = &data->slots[source].texture; }
                else {
                    const auto producer = source - static_cast<unsigned>(data->slots.size());
                    texture = &data->specs[producer].output;
                    if (spec.retained && !data->specs[producer].retained) { return failure("retention", "A volatile input requires volatile downstream passes"); }
                }
                const auto& size = description["output"]["size"];
                if (size["kind"] == "input" && size["input"] == input.key()) { relative = texture; }
            }
            spec.output = dimensions(description["output"], width, height, relative);
            spec.colorSpace = colorSpace(description["output"]["colorSpace"]);
            spec.premultiplied = description["output"]["alpha"] == "premultiplied";
            for (const auto& reg : description["uniforms"]) { pass.registers.push_back(reg.get<unsigned>()); }
            spec.uniformCount = static_cast<unsigned>(pass.registers.size());
            pass.uniforms.resize(pass.registers.size()); pass.inputs.resize(pass.sources.size());
            pass.seen.resize(pass.sources.size()); pass.seenResources.resize(pass.sources.size());
            const auto key = std::tuple{spec.output.width, spec.output.height, spec.output.format, spec.retained};
            const auto [group, inserted] = groups.emplace(key, static_cast<unsigned>(data->groups.size()));
            if (inserted) {
                Group entry;
                entry.spec = spec.output;
                entry.retained = spec.retained;
                data->groups.push_back(std::move(entry));
            }
            pass.group = group->second;
            sources.emplace(current, static_cast<unsigned>(data->slots.size()) + index);
            passKeys.push_back({current, module, spec.output, spec.colorSpace, alphaMode(description["output"]["alpha"])});
            data->passes.push_back(std::move(pass)); data->specs.push_back(std::move(spec));
        }
        data->releaseAt.resize(data->passes.size() + 1);
        if (document["render"].contains("present")) {
            data->presentation = colorSpace(document["render"]["present"]["colorSpace"]);
            data->source = sources.at(document["render"]["present"]["source"].get<std::string>());
            if (data->source >= data->slots.size()) {
                auto& pass = data->passes[data->source - data->slots.size()];
                pass.reachable = true; pass.lastUse = static_cast<unsigned>(data->passes.size());
            }
        }
        // Reverse topological walk prunes passes outside the present chain.
        for (std::size_t i = data->passes.size(); i-- > 0;) {
            const auto& pass = data->passes[i];
            if (!pass.reachable) { continue; }
            for (auto source : pass.sources) {
                if (source < data->slots.size()) { continue; }
                auto& producer = data->passes[source - data->slots.size()];
                producer.reachable = true; producer.lastUse = std::max(producer.lastUse, static_cast<unsigned>(i));
            }
        }
        std::vector<unsigned> live(data->groups.size());
        std::vector<std::vector<unsigned>> free(data->groups.size());
        for (unsigned i = 0; i < data->passes.size(); ++i) {
            auto& pass = data->passes[i];
            if (!pass.reachable) { continue; }
            auto& group = data->groups[pass.group]; ++group.total;
            group.peak = std::max(group.peak, ++live[pass.group]);
            data->releaseAt[pass.lastUse].push_back(i);
            if (!group.retained) {
                data->volatileWork = true;
                if (free[pass.group].empty()) { pass.texture = allocate(group.spec); }
                else { pass.texture = free[pass.group].back(); free[pass.group].pop_back(); }
            }
            for (auto released : data->releaseAt[i]) {
                const auto& previous = data->passes[released]; --live[previous.group];
                if (!data->groups[previous.group].retained) { free[previous.group].push_back(previous.texture); }
            }
        }
        for (unsigned i = 0; i < data->groups.size(); ++i) {
            const auto& group = data->groups[i];
            if (!group.retained) { continue; }
            for (unsigned count = 0; count < group.peak; ++count) { data->append(i, allocate(group.spec)); }
        }
        // Spare budget preserves more retained outputs between frames. Mandatory
        // live sets are allocated first so an early cache cannot starve a chain.
        for (unsigned i = 0; i < data->groups.size(); ++i) {
            const auto& group = data->groups[i];
            if (!group.retained) { continue; }
            for (unsigned count = group.peak; count < group.total && group.spec.bytes() <= options.textureBudget - data->bytes; ++count) {
                data->append(i, allocate(group.spec));
            }
        }
        data->commands.reserve(data->passes.size());
        for (unsigned i = 0; i < data->cells.size(); ++i) {
            if (data->cells[i].group != none) { data->groups[data->cells[i].group].candidates.push_back(i); }
        }
        data->textureIds.assign(data->textures.size(), 0);
        // Link retained states only after all validation and budget checks succeed
        // so a rejected schedule never mutates RenderStateStore (section 11.3).
        if (options.states) {
            std::vector<bool> wasLinked(data->passes.size(), false);
            for (unsigned i = 0; i < data->passes.size(); ++i) {
                auto& pass = data->passes[i];
                if (!pass.reachable || !data->specs[i].retained) { continue; }
                bool created = true;
                pass.retainedState = options.states->acquireRetained(
                    passKeys[i], pass.sources.size(), pass.registers.size(), created);
                if (!created) {
                    wasLinked[i] = true;
                    ++data->linkedRetained;
                }
            }
            // Bind dedicated retained cells (preferring linked passes first when
            // budget caps the group below group.total) so linked passes keep
            // their cached output across the swap without re-rendering.
            std::vector<std::size_t> nextCandidate(data->groups.size(), 0);
            for (int passPhase = 0; passPhase < 2; ++passPhase) {
                const bool wantLinked = (passPhase == 0);
                for (unsigned i = 0; i < data->passes.size(); ++i) {
                    auto& pass = data->passes[i];
                    if (!pass.reachable || !data->specs[i].retained || wasLinked[i] != wantLinked) { continue; }
                    auto& idx = nextCandidate[pass.group];
                    const auto& candidates = data->groups[pass.group].candidates;
                    if (idx >= candidates.size()) { continue; }
                    const unsigned cell = candidates[idx++];
                    pass.texture = cell;
                    data->cells[cell].owner = i;
                    data->textureIds[cell] = pass.retainedState->resourceId();
                }
            }
        }
        return {std::make_unique<RenderSchedule>(std::move(data)), std::nullopt};
    } catch (const Plan::exception& error) { return failure("structure", error.what()); }
    catch (const std::length_error& error) { return failure("budget", error.what()); }
    catch (const std::exception& error) { return failure("render_plan", error.what()); }
}
}
