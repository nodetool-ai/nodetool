#include "nodetool/realtime/render.h"
#include "plan_analysis.h"
#include "nodetool/realtime/feedback.h"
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
    std::shared_ptr<RenderFeedbackState> feedbackState;
    std::array<unsigned, 2> feedbackTextures{none, none};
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
unsigned RenderFeedbackState::pausedReadIndex() const noexcept { return m_initialized ? m_lastRead : m_front; }
bool RenderFeedbackState::initialized() const noexcept { return m_initialized; }
bool RenderFeedbackState::needsReset() const noexcept { return m_needsReset; }
std::uint64_t RenderFeedbackState::advances() const noexcept { return m_advances; }
void RenderFeedbackState::advance() noexcept {
    m_lastRead = m_front;
    m_initialized = true;
    m_needsReset = false;
    m_front ^= 1u;
    ++m_advances;
}
void RenderFeedbackState::invalidate() noexcept {
    m_initialized = false;
    m_needsReset = true;
    m_front = 0;
    m_lastRead = 0;
}
void RenderFeedbackState::markCleared() noexcept {
    if (!m_needsReset) { return; }
    m_initialized = false;
    m_needsReset = false;
    m_front = 0;
    m_lastRead = 0;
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

template <typename T>
void reserveGeometric(std::vector<T>& vec, std::size_t extra) {
    if (extra == 0) { return; }
    const std::size_t maxCap = vec.max_size();
    if (extra > maxCap - vec.size()) {
        throw std::length_error("RenderStateStore reservation exceeds vector max_size");
    }
    const std::size_t needed = vec.size() + extra;
    if (vec.capacity() < needed) {
        const std::size_t cap = vec.capacity();
        const std::size_t doubled = cap <= maxCap / 2 ? cap * 2 : maxCap;
        vec.reserve(std::max(needed, doubled));
    }
}

std::shared_ptr<RenderFeedbackState> RenderStateStore::acquireFeedback(const RenderPassKey& key, bool& created) {
    auto encoded = encodeKey(key);
    auto found = m_feedback.find(key.node);
    if (found != m_feedback.end() && found->second.encodedKey == encoded) {
        created = false;
        return found->second.state;
    }
    const auto a = m_nextResourceId;
    const auto b = m_nextResourceId + 1;
    auto state = std::make_shared<RenderFeedbackState>(a, b);
    ActiveFeedback replacement{std::move(encoded), state};
    if (found != m_feedback.end()) {
        // Pre-reserve geometrically before mutating so a throwing reserve leaves store unchanged
        // and repeated replacements stay amortized O(1).
        reserveGeometric(m_retiredFeedback, 1);
        m_retiredFeedback.push_back(std::move(found->second.state));
        found->second = std::move(replacement);
    } else {
        m_feedback.emplace(key.node, std::move(replacement));
    }
    m_nextResourceId += 2;
    created = true;
    return state;
}

void RenderStateStore::stageFeedbackPlan(
    std::span<const RenderPassKey> keys,
    std::vector<std::shared_ptr<RenderFeedbackState>>& outStates,
    std::size_t& linkedCount) {
    // Build the entire candidate staging map locally first for strong exception safety.
    std::unordered_map<std::string, ActiveFeedback> nextStaged;
    nextStaged.reserve(keys.size());
    std::vector<std::shared_ptr<RenderFeedbackState>> resolved;
    resolved.reserve(keys.size());
    std::size_t linked = 0;
    std::uint64_t nextId = m_nextResourceId;
    for (const auto& key : keys) {
        const auto encoded = encodeKey(key);
        const auto found = m_feedback.find(key.node);
        if (found != m_feedback.end() && found->second.encodedKey == encoded) {
            resolved.push_back(found->second.state);
            nextStaged.insert_or_assign(key.node, ActiveFeedback{encoded, found->second.state});
            ++linked;
        } else {
            auto state = std::make_shared<RenderFeedbackState>(nextId, nextId + 1);
            nextId += 2;
            resolved.push_back(state);
            nextStaged.insert_or_assign(key.node, ActiveFeedback{encoded, std::move(state)});
        }
    }
    if (m_hasStagedFeedback) {
        reserveGeometric(m_retiredFeedback, m_stagedFeedback.size());
    }
    // No-throw commit point: replace any prior uncommitted staging atomically.
    if (m_hasStagedFeedback) {
        for (auto& [node, staged] : m_stagedFeedback) {
            const auto active = m_feedback.find(node);
            if (active == m_feedback.end() || active->second.state != staged.state) {
                m_retiredFeedback.push_back(std::move(staged.state));
            }
        }
    }
    m_stagedFeedback = std::move(nextStaged);
    m_hasStagedFeedback = true;
    m_nextResourceId = nextId;
    outStates = std::move(resolved);
    linkedCount = linked;
}

void RenderStateStore::commit() {
    if (!m_hasStagedFeedback) { return; }
    // Pre-reserve retirement capacity geometrically before moving pointers out of m_feedback.
    reserveGeometric(m_retiredFeedback, m_feedback.size());
    for (auto& [node, active] : m_feedback) {
        const auto next = m_stagedFeedback.find(node);
        if (next == m_stagedFeedback.end() || next->second.state != active.state) {
            m_retiredFeedback.push_back(std::move(active.state));
        }
    }
    m_feedback = std::move(m_stagedFeedback);
    m_stagedFeedback.clear();
    m_hasStagedFeedback = false;
}

void RenderStateStore::discard() {
    if (!m_hasStagedFeedback) { return; }
    // Pre-reserve retirement capacity geometrically before moving pointers out of m_stagedFeedback.
    reserveGeometric(m_retiredFeedback, m_stagedFeedback.size());
    for (auto& [node, staged] : m_stagedFeedback) {
        const auto active = m_feedback.find(node);
        if (active == m_feedback.end() || active->second.state != staged.state) {
            m_retiredFeedback.push_back(std::move(staged.state));
        }
    }
    m_stagedFeedback.clear();
    m_hasStagedFeedback = false;
}

std::size_t RenderStateStore::collect(std::vector<std::uint64_t>* reclaimedResourceIds) {
    // Do NOT discard pending uncommitted staging here: a candidate schedule
    // awaiting activation must remain committable across intervening collect() calls.
    if (reclaimedResourceIds) {
        std::size_t pendingIds = 0;
        for (const auto& [_, entry] : m_retained) {
            if (entry.use_count() == 1) { ++pendingIds; }
        }
        for (const auto& [_, active] : m_feedback) {
            if (active.state.use_count() == 1) { pendingIds += 2; }
        }
        for (const auto& entry : m_retiredFeedback) {
            if (entry.use_count() == 1) { pendingIds += 2; }
        }
        reserveGeometric(*reclaimedResourceIds, pendingIds);
    }
    // No-throw compaction & reclamation below (all capacity pre-reserved).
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
        if (it->second.state.use_count() == 1) {
            if (reclaimedResourceIds) {
                const auto ids = it->second.state->resourceIds();
                reclaimedResourceIds->push_back(ids[0]);
                reclaimedResourceIds->push_back(ids[1]);
            }
            it = m_feedback.erase(it);
            ++removed;
        } else {
            ++it;
        }
    }
    std::size_t write = 0;
    for (std::size_t read = 0; read < m_retiredFeedback.size(); ++read) {
        auto& entry = m_retiredFeedback[read];
        if (entry.use_count() == 1) {
            if (reclaimedResourceIds) {
                const auto ids = entry->resourceIds();
                reclaimedResourceIds->push_back(ids[0]);
                reclaimedResourceIds->push_back(ids[1]);
            }
            ++removed;
        } else {
            if (write != read) {
                m_retiredFeedback[write] = std::move(entry);
            }
            ++write;
        }
    }
    m_retiredFeedback.resize(write);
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
    std::size_t linkedFeedback = 0;
    unsigned source = none;
    unsigned registerCount = 0;
    RenderColorSpace presentation = RenderColorSpace::linear;
    bool volatileWork = false;
    bool first = true;
    bool pending = false;
    bool pendingAdvanceFeedback = false;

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
std::size_t RenderSchedule::linkedFeedbackPairs() const noexcept { return storage_->linkedFeedback; }
std::span<const unsigned> RenderSchedule::outputCandidates(unsigned index) const noexcept {
    if (index >= storage_->passes.size() || !storage_->passes[index].reachable) { return {}; }
    const auto& pass = storage_->passes[index];
    if (storage_->specs[index].feedback) { return std::span<const unsigned>(pass.feedbackTextures.data(), 2); }
    return storage_->specs[index].retained ? std::span<const unsigned>(storage_->groups[pass.group].candidates) : std::span<const unsigned>(&pass.texture, 1);
}
std::size_t RenderSchedule::textureBytes() const noexcept { return storage_->bytes; }
RenderColorSpace RenderSchedule::presentationColorSpace() const noexcept { return storage_->presentation; }

RenderFramePlan RenderSchedule::beginFrame(const RenderFrameInput& input) noexcept {
    auto& data = *storage_;
    if (data.pending || input.registers.size() != data.registerCount || input.slotVersions.size() != data.slots.size()) { return {}; }
    // After a post-submit failure or device loss, refuse to read potentially
    // overwritten feedback textures until the backend re-clears/recreates them.
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        const auto& pass = data.passes[i];
        if (pass.reachable && data.specs[i].feedback && pass.feedbackState && pass.feedbackState->needsReset()) {
            return {};
        }
    }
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
    // Feedback pairs expose their previous-frame read texture before regular passes
    // run, so cyclic consumers read frame N-1 without hazard (sections 9.4, 9.5).
    // While paused, read the texture that produced the last presented frame so
    // paused redraws/edits reproduce the same picture at the paused time (§9.4).
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        auto& pass = data.passes[i];
        if (!pass.reachable || !data.specs[i].feedback) { continue; }
        const unsigned readIndex = input.running
            ? pass.feedbackState->frontIndex()
            : pass.feedbackState->pausedReadIndex();
        const std::uint64_t advances = pass.feedbackState->advances();
        const std::uint64_t readGeneration = (!input.running && advances > 0) ? (advances - 1) : advances;
        pass.texture = pass.feedbackTextures[readIndex];
        pass.version = readGeneration + 1;
    }
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        auto& pass = data.passes[i];
        if (!pass.reachable || data.specs[i].feedback) { continue; }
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
            std::uint64_t resourceId = 0;
            if (!slot) {
                const auto& srcPass = data.passes[source - data.slots.size()];
                if (srcPass.retainedState) {
                    resourceId = srcPass.retainedState->resourceId();
                } else if (srcPass.feedbackState && srcPass.texture != none && srcPass.texture < data.textureIds.size()) {
                    resourceId = data.textureIds[srcPass.texture];
                }
            }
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
                if (cell == none) { completeFrame(RenderFrameOutcome::failedBeforeSubmit); return {}; }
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
    // Capture feedback inputs into each pair's write texture while transport runs;
    // hold textures without writing or swapping while paused (sections 9.4, 9.5).
    data.pendingAdvanceFeedback = false;
    if (input.running) {
        for (unsigned i = 0; i < data.passes.size(); ++i) {
            auto& pass = data.passes[i];
            if (!pass.reachable || !data.specs[i].feedback) { continue; }
            for (unsigned j = 0; j < pass.sources.size(); ++j) {
                const auto src = pass.sources[j];
                pass.inputs[j] = src < data.slots.size() ? src : data.passes[src - data.slots.size()].texture;
            }
            for (unsigned j = 0; j < pass.registers.size(); ++j) {
                pass.uniforms[j] = input.registers[pass.registers[j]];
            }
            const unsigned writeTex = pass.feedbackTextures[1u - pass.feedbackState->frontIndex()];
            data.commands.push_back({i, writeTex, pass.inputs, pass.uniforms});
            data.pendingAdvanceFeedback = true;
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
void RenderSchedule::completeFrame(RenderFrameOutcome outcome) noexcept {
    auto& data = *storage_;
    const bool success = outcome == RenderFrameOutcome::succeeded;
    if (success && !data.pending) { return; }
    if (success) {
        if (data.pendingAdvanceFeedback) {
            for (unsigned i = 0; i < data.passes.size(); ++i) {
                if (data.passes[i].reachable && data.specs[i].feedback) {
                    data.passes[i].feedbackState->advance();
                }
            }
        }
    } else {
        for (unsigned i = 0; i < data.passes.size(); ++i) {
            auto& pass = data.passes[i];
            pass.valid = false;
            pass.syncedFromState = false;
            if (pass.retainedState) { pass.retainedState->m_impl->valid = false; }
            // Pre-submit failures performed no GPU capture writes: preserve committed
            // front/paused read indices for clean retry or paused redraw (§9.4, §9.5).
            // Post-submit failures may have overwritten the capture target (which aliases
            // pausedReadIndex): invalidate and latch needsReset until re-cleared.
            if (outcome == RenderFrameOutcome::failedAfterSubmit && pass.reachable &&
                data.specs[i].feedback && pass.feedbackState) {
                pass.feedbackState->invalidate();
            }
        }
        // Rebuild only metadata after a rejected backend frame, without allocation.
        for (auto& group : data.groups) { group.head = none; group.tail = none; }
        for (unsigned i = 0; i < data.cells.size(); ++i) {
            if (data.cells[i].group != none) { data.append(data.cells[i].group, i); }
        }
    }
    data.pendingAdvanceFeedback = false;
    data.first = !success; data.pending = false;
}
void RenderSchedule::completeFrame(bool success) noexcept {
    completeFrame(success ? RenderFrameOutcome::succeeded : RenderFrameOutcome::failedAfterSubmit);
}
void RenderSchedule::acknowledgeFeedbackReset() noexcept {
    auto& data = *storage_;
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        if (data.passes[i].reachable && data.specs[i].feedback && data.passes[i].feedbackState &&
            data.passes[i].feedbackState->needsReset()) {
            data.passes[i].feedbackState->markCleared();
        }
    }
}
bool RenderSchedule::needsFeedbackReset() const noexcept {
    const auto& data = *storage_;
    for (unsigned i = 0; i < data.passes.size(); ++i) {
        if (data.passes[i].reachable && data.specs[i].feedback && data.passes[i].feedbackState &&
            data.passes[i].feedbackState->needsReset()) {
            return true;
        }
    }
    return false;
}

RenderSchedule::Prepared RenderSchedule::prepare(const Plan& plan, const Registry& registry, RenderOptions options) {
    std::string current = "$render";
    const auto failure = [&](std::string reason, std::string detail) -> Prepared { return {nullptr, Diagnostic{current, std::move(reason), std::move(detail)}}; };
    try {
        auto projection = plan;
        // Audio taps and analysis live outside the render schedule projection.
        // Run the canonical plan-loader analysis validator fail-closed before
        // stripping audio/analysis so invalid signal specs cannot be masked (A13/S10/S11/A14).
        detail::ValidatedAnalysisInfo analysisInfo;
        if (const auto analysisError = detail::validatePlanAnalysis(projection, nullptr, &analysisInfo)) {
            return {nullptr, analysisError};
        }
        if (projection.contains("analysis")) {
            if (projection.contains("control") && projection["control"].is_object() &&
                projection["control"].contains("ops") && projection["control"]["ops"].is_array()) {
                for (auto& op : projection["control"]["ops"]) {
                    if (!op.is_object() || op.value("op", std::string()) != "signal.read") { continue; }
                    std::uint32_t width = 1;
                    if (op["values"].size() == 2) {
                        detail::readBoundedUint(op["values"][1], 1, 4, width);
                    }
                    op["op"] = "constant";
                    op["values"] = Plan::array();
                    for (std::uint32_t lane = 0; lane < width; ++lane) { op["values"].push_back(0.0); }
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
        // Pass 1: register all pass identities so delayed feedback edges can reference later passes.
        for (std::size_t idx = 0; idx < descriptions.size(); ++idx) {
            const auto& description = descriptions[idx];
            current = description["node"].get<std::string>();
            const auto module = description["module"].get<std::string>();
            const bool isFeedback = isFeedbackModule(registry, module);
            const bool isRetained = description["retention"] == "retained";
            if (isFeedback && isRetained) { return failure("retention", "Feedback passes must be volatile"); }
            Pass pass; pass.lastUse = static_cast<unsigned>(idx);
            pass.inputsHash = 14695981039346656037ull;
            RenderPassSpec spec; spec.node = current; spec.module = module;
            spec.retained = isRetained; spec.feedback = isFeedback;
            spec.colorSpace = colorSpace(description["output"]["colorSpace"]);
            spec.premultiplied = description["output"]["alpha"] == "premultiplied";
            for (const auto& reg : description["uniforms"]) { pass.registers.push_back(reg.get<unsigned>()); }
            spec.uniformCount = static_cast<unsigned>(pass.registers.size());
            pass.uniforms.resize(pass.registers.size());
            sources.emplace(current, static_cast<unsigned>(data->slots.size()) + static_cast<unsigned>(idx));
            data->passes.push_back(std::move(pass)); data->specs.push_back(std::move(spec));
        }
        // Pass 2: resolve pass inputs and validate retention contracts.
        for (std::size_t idx = 0; idx < descriptions.size(); ++idx) {
            const auto& description = descriptions[idx];
            auto& pass = data->passes[idx];
            auto& spec = data->specs[idx];
            current = spec.node;
            for (auto input = description["inputs"].begin(); input != description["inputs"].end(); ++input) {
                const auto sourceName = input.value().get<std::string>();
                const auto source = sources.at(sourceName);
                pass.inputsHash = hashMix(pass.inputsHash, input.key());
                pass.inputsHash = hashMix(pass.inputsHash, sourceName);
                pass.sources.push_back(source); spec.inputs.push_back(input.key());
                if (source >= data->slots.size()) {
                    const auto producer = source - static_cast<unsigned>(data->slots.size());
                    if (spec.retained && !data->specs[producer].retained) {
                        return failure("retention", "A volatile input requires volatile downstream passes");
                    }
                }
            }
            pass.inputs.resize(pass.sources.size());
            pass.seen.resize(pass.sources.size());
            pass.seenResources.resize(pass.sources.size());
        }
        // Pass 3: resolve dimensions iteratively via Kahn's order on input-relative size dependencies.
        std::vector<std::vector<std::size_t>> sizeDependents(descriptions.size());
        std::vector<std::size_t> sizeIndegree(descriptions.size(), 0);
        std::vector<std::size_t> sizeQueue;
        sizeQueue.reserve(descriptions.size());
        for (std::size_t idx = 0; idx < descriptions.size(); ++idx) {
            const auto& size = descriptions[idx]["output"]["size"];
            if (size["kind"] == "input") {
                const auto sourceName = descriptions[idx]["inputs"][size["input"].get<std::string>()].get<std::string>();
                const auto source = sources.at(sourceName);
                if (source >= data->slots.size()) {
                    const auto producer = source - data->slots.size();
                    sizeDependents[producer].push_back(idx);
                    sizeIndegree[idx] = 1;
                    continue;
                }
            }
            sizeQueue.push_back(idx);
        }
        std::size_t resolvedSizes = 0;
        for (std::size_t cursor = 0; cursor < sizeQueue.size(); ++cursor) {
            const auto idx = sizeQueue[cursor];
            const auto& description = descriptions[idx];
            current = data->specs[idx].node;
            const RenderTextureSpec* relative = nullptr;
            const auto& size = description["output"]["size"];
            if (size["kind"] == "input") {
                const auto sourceName = description["inputs"][size["input"].get<std::string>()].get<std::string>();
                const auto source = sources.at(sourceName);
                relative = source < data->slots.size() ? &data->slots[source].texture
                                                       : &data->specs[source - data->slots.size()].output;
            }
            data->specs[idx].output = dimensions(description["output"], width, height, relative);
            ++resolvedSizes;
            for (const auto dependent : sizeDependents[idx]) {
                if (--sizeIndegree[dependent] == 0) { sizeQueue.push_back(dependent); }
            }
        }
        if (resolvedSizes != descriptions.size()) {
            for (std::size_t idx = 0; idx < descriptions.size(); ++idx) {
                if (sizeIndegree[idx] != 0) { current = data->specs[idx].node; break; }
            }
            return failure("size", "Circular input-relative dimensions");
        }
        for (std::size_t idx = 0; idx < descriptions.size(); ++idx) {
            const auto& spec = data->specs[idx];
            auto& pass = data->passes[idx];
            passKeys.push_back({spec.node, spec.module, spec.output, spec.colorSpace, alphaMode(descriptions[idx]["output"]["alpha"])});
            if (spec.feedback) { continue; }
            const auto key = std::tuple{spec.output.width, spec.output.height, spec.output.format, spec.retained};
            const auto [group, inserted] = groups.emplace(key, static_cast<unsigned>(data->groups.size()));
            if (inserted) {
                Group entry;
                entry.spec = spec.output;
                entry.retained = spec.retained;
                data->groups.push_back(std::move(entry));
            }
            pass.group = group->second;
        }
        data->releaseAt.resize(data->passes.size() + 1);
        std::vector<unsigned> worklist;
        if (document["render"].contains("present")) {
            data->presentation = colorSpace(document["render"]["present"]["colorSpace"]);
            data->source = sources.at(document["render"]["present"]["source"].get<std::string>());
            if (data->source >= data->slots.size()) {
                const auto root = static_cast<unsigned>(data->source - data->slots.size());
                auto& pass = data->passes[root];
                pass.reachable = true; pass.lastUse = static_cast<unsigned>(data->passes.size());
                worklist.push_back(root);
            }
        }
        // Iterative upstream reachability walk supports delayed feedback cycles without recursion.
        while (!worklist.empty()) {
            const auto consumer = worklist.back(); worklist.pop_back();
            const bool delayed = data->specs[consumer].feedback;
            for (auto source : data->passes[consumer].sources) {
                if (source < data->slots.size()) { continue; }
                const auto producer = static_cast<unsigned>(source - data->slots.size());
                auto& prodPass = data->passes[producer];
                const auto useAt = delayed ? static_cast<unsigned>(data->passes.size()) : consumer;
                prodPass.lastUse = std::max(prodPass.lastUse, useAt);
                if (!prodPass.reachable) {
                    prodPass.reachable = true;
                    worklist.push_back(producer);
                }
            }
        }
        std::vector<unsigned> live(data->groups.size());
        std::vector<std::vector<unsigned>> free(data->groups.size());
        for (unsigned i = 0; i < data->passes.size(); ++i) {
            auto& pass = data->passes[i];
            if (!pass.reachable) { continue; }
            if (data->specs[i].feedback) {
                // Section 9.4/9.5: each reachable feedback node owns a dedicated
                // ping-pong texture pair counted against the session texture budget.
                current = data->specs[i].node;
                data->volatileWork = true;
                pass.feedbackTextures = {allocate(data->specs[i].output), allocate(data->specs[i].output)};
                continue;
            }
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
        // Stage feedback pairs atomically as the final step before returning so
        // any earlier failure or exception cannot leave partial staging committable (§11.3).
        std::vector<unsigned> feedbackPassIndices;
        std::vector<RenderPassKey> feedbackPassKeys;
        for (unsigned i = 0; i < data->passes.size(); ++i) {
            if (!data->passes[i].reachable || !data->specs[i].feedback) { continue; }
            feedbackPassIndices.push_back(i);
            feedbackPassKeys.push_back(passKeys[i]);
        }
        // Pre-allocate the RenderSchedule wrapper before staging feedback so no
        // throwing operation can run after stageFeedbackPlan() installs staging (§11.3).
        auto* storage = data.get();
        auto schedule = std::make_unique<RenderSchedule>(std::move(data));
        if (options.states) {
            std::vector<std::shared_ptr<RenderFeedbackState>> stagedStates;
            std::size_t linked = 0;
            options.states->stageFeedbackPlan(feedbackPassKeys, stagedStates, linked);
            storage->linkedFeedback = linked;
            for (std::size_t k = 0; k < feedbackPassIndices.size(); ++k) {
                auto& pass = storage->passes[feedbackPassIndices[k]];
                pass.feedbackState = std::move(stagedStates[k]);
                const auto ids = pass.feedbackState->resourceIds();
                storage->textureIds[pass.feedbackTextures[0]] = ids[0];
                storage->textureIds[pass.feedbackTextures[1]] = ids[1];
            }
        } else {
            for (unsigned passIdx : feedbackPassIndices) {
                storage->passes[passIdx].feedbackState = std::make_shared<RenderFeedbackState>(0, 0);
            }
        }
        return {std::move(schedule), std::nullopt};
    } catch (const Plan::exception& error) { return failure("structure", error.what()); }
    catch (const std::length_error& error) { return failure("budget", error.what()); }
    catch (const std::exception& error) { return failure("render_plan", error.what()); }
}
}
