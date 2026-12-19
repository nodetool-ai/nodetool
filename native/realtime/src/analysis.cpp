#include "nodetool/realtime/analysis.h"
#include "nodetool/realtime/math.h"
#include "plan_analysis.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <deque>
#include <limits>
#include <set>
#include <unordered_set>
#ifndef __EMSCRIPTEN__
#include <mutex>
#include <stop_token>
#include <thread>
#endif

namespace nt::realtime {
namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr std::uint32_t kQuantumFrames = 128;
#ifndef __EMSCRIPTEN__
constexpr std::size_t kMaxQuantaPerTapPerPass = 4;
constexpr std::uint64_t kRevisionActivationFlag = std::uint64_t{1} << 63u;
#endif

std::size_t nextPowerOfTwo(std::size_t value) noexcept {
    std::size_t power = 1;
    while (power < value && power < (std::size_t{1} << 20u)) { power <<= 1u; }
    return power;
}

bool isValidWindowSize(std::uint32_t n) noexcept {
    return n == 128 || n == 256 || n == 512 || n == 1024 || n == 2048 || n == 4096;
}

std::string encodeChannelKey(const AnalysisSpec& spec, std::uint32_t sampleRate, std::uint32_t channels) {
    const char* kind = "level";
    if (spec.kind == AnalysisKind::Spectrum) { kind = "spectrum"; }
    else if (spec.kind == AnalysisKind::Onset) { kind = "onset"; }
    const char* mode = spec.mode == LevelMode::Peak ? "peak" : "rms";
    return Plan::array({
        spec.node,
        kind,
        spec.windowSize,
        spec.hopSize,
        mode,
        spec.bandLowHz,
        spec.bandHighHz,
        spec.threshold,
        spec.smoothing,
        sampleRate,
        channels
    }).dump();
}

std::string encodeControlSignalKey(const AnalysisSpec& spec, std::uint32_t sampleRate) {
    return Plan::array({
        "control",
        spec.node,
        spec.controlOp,
        spec.controlStateVersion,
        spec.width,
        sampleRate
    }).dump();
}

// Deterministic iterative radix-2 Cooley-Tukey FFT using precomputed twiddle
// tables and bit-reversal indices (zero runtime allocations, RT-N6).
void runRadix2Fft(std::vector<double>& re,
                  std::vector<double>& im,
                  const std::vector<std::uint32_t>& bitRev,
                  const std::vector<double>& cosTable,
                  const std::vector<double>& sinTable) noexcept {
    const std::size_t n = re.size();
    for (std::size_t i = 0; i < n; ++i) {
        const std::size_t j = bitRev[i];
        if (i < j) {
            std::swap(re[i], re[j]);
            std::swap(im[i], im[j]);
        }
    }
    for (std::size_t len = 2; len <= n; len <<= 1u) {
        const std::size_t half = len >> 1u;
        const std::size_t step = n / len;
        for (std::size_t i = 0; i < n; i += len) {
            for (std::size_t j = 0; j < half; ++j) {
                const std::size_t tw = j * step;
                const double wr = cosTable[tw];
                const double wi = sinTable[tw];
                const std::size_t u = i + j;
                const std::size_t v = u + half;
                const double tr = wr * re[v] - wi * im[v];
                const double ti = wr * im[v] + wi * re[v];
                re[v] = re[u] - tr;
                im[v] = im[u] - ti;
                re[u] += tr;
                im[u] += ti;
            }
        }
    }
}

std::optional<Diagnostic> validateSpecCanonical(std::uint32_t sampleRate,
                                                const AnalysisSpec& spec) {
    const std::string nodeName = spec.node.empty() ? "$analysis" : spec.node;
    if (spec.id > detail::kMaxAnalysisId) {
        return Diagnostic{nodeName, "analysis", "Analysis signal id exceeds maximum (99999)"};
    }
    // SC10: exhaustively validate AnalysisKind and LevelMode enums.
    switch (spec.kind) {
        case AnalysisKind::Level:
        case AnalysisKind::Spectrum:
        case AnalysisKind::Onset:
        case AnalysisKind::Control:
            break;
        default:
            return Diagnostic{nodeName, "analysis", "Unknown analysis kind"};
    }
    if (spec.kind == AnalysisKind::Control) {
        if (spec.controlRegister > detail::kMaxAnalysisId) {
            return Diagnostic{nodeName, "analysis", "Control signal register exceeds maximum (99999)"};
        }
        if (spec.width < 1u || spec.width > 4u) {
            return Diagnostic{nodeName, "analysis", "Control signal width must be in [1, 4]"};
        }
        return std::nullopt;
    }
    if (spec.kind == AnalysisKind::Level) {
        switch (spec.mode) {
            case LevelMode::Rms:
            case LevelMode::Peak:
                break;
            default:
                return Diagnostic{nodeName, "analysis", "Unknown level mode"};
        }
    }
    if (spec.tapSinkIndex > detail::kMaxAnalysisId) {
        return Diagnostic{nodeName, "analysis_tap", "Analysis tap index exceeds maximum (99999)"};
    }
    if (spec.width != 1u) {
        return Diagnostic{nodeName, "analysis", "Tap analysis signals are scalar (width 1)"};
    }
    if (!isValidWindowSize(spec.windowSize)) {
        return Diagnostic{nodeName, "analysis", "Window size must be a power of 2 between 128 and 4096"};
    }
    if (spec.hopSize == 0 || spec.hopSize % kQuantumFrames != 0 || spec.hopSize > spec.windowSize) {
        return Diagnostic{nodeName, "analysis", "Hop size must be a multiple of 128 and <= windowSize"};
    }
    if (!std::isfinite(spec.smoothing) || spec.smoothing < 0.0 || spec.smoothing > 0.9999) {
        return Diagnostic{nodeName, "analysis", "Smoothing must be finite and in [0, 0.9999]"};
    }
    if (spec.kind == AnalysisKind::Spectrum) {
        const double nyquist = static_cast<double>(sampleRate) * 0.5;
        if (!std::isfinite(spec.bandLowHz) || !std::isfinite(spec.bandHighHz) ||
            spec.bandLowHz < 0.0 || spec.bandLowHz > nyquist ||
            spec.bandHighHz <= 0.0 || spec.bandHighHz > nyquist ||
            spec.bandLowHz >= spec.bandHighHz) {
            return Diagnostic{nodeName, "analysis", "Spectrum band must satisfy 0 <= bandLowHz < bandHighHz <= Nyquist"};
        }
    }
    if (spec.kind == AnalysisKind::Onset) {
        if (!std::isfinite(spec.threshold) || spec.threshold < 0.0 || spec.threshold > 100.0) {
            return Diagnostic{nodeName, "analysis", "Onset threshold must be finite and in [0, 100]"};
        }
    }
    return std::nullopt;
}
} // namespace

// Shared persistent analysis state for one tap-backed channel (level/spectrum/onset).
// Immutable configuration + `history` shared_ptr are set once at construction.
// Runtime sample rings, FFT scratch, gap tracking, and smoothing are mutated
// exclusively by the single analysis thread (live) or host thread (offline).
struct AnalysisChannelBlock {
    AnalysisKind kind = AnalysisKind::Level;
    std::uint32_t windowSize = 128;
    std::uint32_t hopSize = 128;
    LevelMode mode = LevelMode::Rms;
    double threshold = 0.15;
    double smoothing = 0.0;
    std::shared_ptr<SignalHistory> history;

    // Circular sample history in double precision so stereo downmix of large
    // finite float32 samples cannot overflow to Inf/NaN (A11/S12).
    std::vector<double> monoRing;
    std::vector<double> ch0Ring;
    std::vector<double> ch1Ring;
    std::uint32_t ringPos = 0;
    std::uint32_t validSamples = 0;
    bool hasExpectedFrame = false;
    std::uint64_t expectedNextFrame = 0;
    std::uint64_t epochStartFrame = 0;
    double smoothedValue = 0.0;
    bool hasSmoothed = false;
    bool inOnset = false;

    // Preallocated FFT tables and scratch (Spectrum & Onset).
    std::vector<double> window;
    double windowEnergy = 1.0;
    std::vector<std::uint32_t> bitRev;
    std::vector<double> cosTable;
    std::vector<double> sinTable;
    std::vector<double> fftRe;
    std::vector<double> fftIm;
    std::vector<float> magSpectrum;
    std::vector<double> prevMag;
    bool hasPrevMag = false;
    std::uint32_t binLow = 0;
    std::uint32_t binHigh = 0;
    bool hasBins = true;
};

namespace {
std::shared_ptr<AnalysisChannelBlock> createChannelBlock(const AnalysisSpec& spec,
                                                         std::uint32_t sampleRate,
                                                         std::uint32_t /*channels*/,
                                                         bool initiallyArmed) {
    auto block = std::make_shared<AnalysisChannelBlock>();
    block->kind = spec.kind;
    block->windowSize = spec.windowSize;
    block->hopSize = spec.hopSize;
    block->mode = spec.mode;
    block->threshold = spec.threshold;
    block->smoothing = spec.smoothing;
    const SignalMode sigMode = (spec.kind == AnalysisKind::Onset) ? SignalMode::Pulse : SignalMode::Sample;
    block->history = std::make_shared<SignalHistory>(
        spec.windowSize, spec.hopSize, 1u, SignalHistory::kDefaultCapacity, sigMode, initiallyArmed);

    const std::size_t n = spec.windowSize;
    if (spec.kind == AnalysisKind::Level) {
        block->ch0Ring.assign(n, 0.0);
        block->ch1Ring.assign(n, 0.0);
    } else {
        block->monoRing.assign(n, 0.0);
        block->window.resize(n);
        double energy = 0.0;
        for (std::size_t i = 0; i < n; ++i) {
            const double angle = 2.0 * kPi * static_cast<double>(i) / static_cast<double>(n - 1);
            // cos(x) = sin(x + pi/2) via deterministic project sine (RT-N6).
            const double w = 0.5 * (1.0 - math::sine(angle + kPi * 0.5));
            block->window[i] = w;
            energy += w * w;
        }
        block->windowEnergy = energy > 0.0 ? energy : 1.0;

        block->bitRev.resize(n);
        unsigned bits = 0;
        for (std::size_t tmp = n; tmp > 1; tmp >>= 1u) { ++bits; }
        for (std::size_t i = 0; i < n; ++i) {
            std::uint32_t rev = 0;
            for (unsigned b = 0; b < bits; ++b) {
                if ((i & (std::size_t{1} << b)) != 0) {
                    rev |= (1u << (bits - 1u - b));
                }
            }
            block->bitRev[i] = rev;
        }
        block->cosTable.resize(n / 2);
        block->sinTable.resize(n / 2);
        for (std::size_t i = 0; i < n / 2; ++i) {
            const double theta = -2.0 * kPi * static_cast<double>(i) / static_cast<double>(n);
            block->cosTable[i] = math::sine(theta + kPi * 0.5);
            block->sinTable[i] = math::sine(theta);
        }
        block->fftRe.assign(n, 0.0);
        block->fftIm.assign(n, 0.0);
        const std::size_t bins = n / 2 + 1;
        block->magSpectrum.assign(bins, 0.0f);
        block->prevMag.assign(bins, 0.0);

        // S16: select FFT bins whose bin center k * (sampleRate / N) lies inside [lowHz, highHz].
        // Strictly reject DC bin 0 whenever bandLowHz > 0, and return zero power when no bin center
        // falls inside a sub-bin band.
        const double nyquist = static_cast<double>(sampleRate) * 0.5;
        const double lowHz = std::clamp(spec.bandLowHz, 0.0, nyquist);
        const double highHz = std::clamp(spec.bandHighHz, lowHz, nyquist);
        const double binHz = static_cast<double>(sampleRate) / static_cast<double>(n);
        std::size_t kLow = 0;
        if (lowHz > 0.0) {
            const double rawLow = std::ceil(lowHz / binHz - 1e-9);
            kLow = rawLow <= 1.0 ? 1u : static_cast<std::size_t>(rawLow);
        }
        const double rawHigh = std::floor(highHz / binHz + 1e-9);
        const std::size_t kHigh = rawHigh < 0.0
            ? 0u
            : std::min<std::size_t>(bins - 1, static_cast<std::size_t>(rawHigh));
        if (kLow < bins && kLow <= kHigh && !(lowHz > 0.0 && kHigh == 0)) {
            block->binLow = static_cast<std::uint32_t>(kLow);
            block->binHigh = static_cast<std::uint32_t>(kHigh);
            block->hasBins = true;
        } else {
            block->binLow = 0;
            block->binHigh = 0;
            block->hasBins = false;
        }
    }
    return block;
}
} // namespace

std::shared_ptr<AnalysisChannelBlock> AnalysisStateStore::acquire(
    const std::string& key,
    bool& created,
    std::shared_ptr<AnalysisChannelBlock> (*factory)(const AnalysisSpec&, std::uint32_t, std::uint32_t, bool),
    const AnalysisSpec& spec,
    std::uint32_t sampleRate,
    std::uint32_t channels,
    bool initiallyArmed) {
    if (const auto it = m_committed.find(key); it != m_committed.end()) {
        created = false;
        return it->second;
    }
    created = true;
    auto block = factory(spec, sampleRate, channels, initiallyArmed);
    m_staged[key] = block;
    return block;
}

std::shared_ptr<SignalHistory> AnalysisStateStore::acquireControl(const std::string& key,
                                                                  std::uint32_t width,
                                                                  bool initiallyArmed,
                                                                  bool& created) {
    if (const auto it = m_committedControls.find(key); it != m_committedControls.end()) {
        created = false;
        return it->second;
    }
    created = true;
    auto hist = std::make_shared<SignalHistory>(
        0u, kQuantumFrames, width, SignalHistory::kDefaultCapacity, SignalMode::Sample, initiallyArmed);
    m_stagedControls[key] = hist;
    return hist;
}

void AnalysisStateStore::commit() {
    for (auto& [key, block] : m_staged) {
        m_committed[key] = std::move(block);
    }
    m_staged.clear();
    for (auto& [key, hist] : m_stagedControls) {
        m_committedControls[key] = std::move(hist);
    }
    m_stagedControls.clear();
}

void AnalysisStateStore::discard() {
    m_staged.clear();
    m_stagedControls.clear();
}

std::size_t AnalysisStateStore::collect() {
    std::size_t removed = 0;
    for (auto it = m_committed.begin(); it != m_committed.end();) {
        if (it->second.use_count() == 1) {
            it = m_committed.erase(it);
            ++removed;
        } else {
            ++it;
        }
    }
    for (auto it = m_committedControls.begin(); it != m_committedControls.end();) {
        if (it->second.use_count() == 1) {
            it = m_committedControls.erase(it);
            ++removed;
        } else {
            ++it;
        }
    }
    return removed;
}

TapRing::TapRing(std::size_t capacity)
    : m_capacity(nextPowerOfTwo(std::max<std::size_t>(capacity, 2))),
      m_mask(m_capacity - 1),
      m_slots(m_capacity) {}

bool TapRing::tryPush(std::uint64_t streamFrame,
                      std::span<const float> planarPcm,
                      std::uint32_t frames,
                      std::uint32_t channels) noexcept {
    if (frames == 0 || frames > TapQuantum::kMaxFrames ||
        channels == 0 || channels > TapQuantum::kMaxChannels ||
        planarPcm.size() < static_cast<std::size_t>(frames) * channels) {
        m_dropped.fetch_add(1, std::memory_order_relaxed);
        return false;
    }
    const std::uint64_t head = m_head.load(std::memory_order_relaxed);
    const std::uint64_t tail = m_tail.load(std::memory_order_acquire);
    if (head - tail >= m_capacity) {
        m_dropped.fetch_add(1, std::memory_order_relaxed);
        return false;
    }
    auto& slot = m_slots[static_cast<std::size_t>(head & m_mask)];
    slot.streamFrame = streamFrame;
    slot.frames = frames;
    slot.channels = channels;
    const std::size_t count = static_cast<std::size_t>(frames) * channels;
    std::memcpy(slot.pcm.data(), planarPcm.data(), count * sizeof(float));
    m_head.store(head + 1, std::memory_order_release);
    m_pushed.fetch_add(1, std::memory_order_relaxed);
    return true;
}

bool TapRing::tryPop(TapQuantum& out) noexcept {
    const std::uint64_t tail = m_tail.load(std::memory_order_relaxed);
    const std::uint64_t head = m_head.load(std::memory_order_acquire);
    if (tail == head) { return false; }
    out = m_slots[static_cast<std::size_t>(tail & m_mask)];
    m_tail.store(tail + 1, std::memory_order_release);
    m_popped.fetch_add(1, std::memory_order_relaxed);
    return true;
}

struct AnalysisProcessor::ChannelBinding {
    std::uint32_t tapSinkIndex = 0;
    // Shared with AnalysisStateStore so unchanged channels survive swaps.
    // Runtime fields inside `block` are mutated exclusively by the active
    // AnalysisThread (live) or host thread (offline).
    std::shared_ptr<AnalysisChannelBlock> block;
};

AnalysisProcessor::AnalysisProcessor(std::vector<ChannelBinding> channelsState,
                                     std::shared_ptr<SignalHistoryBank> signals)
    : m_analysis(std::move(channelsState)),
      m_signals(std::move(signals)) {}

AnalysisProcessor::~AnalysisProcessor() = default;

std::size_t AnalysisProcessor::channelCount() const noexcept { return m_analysis.size(); }

std::span<const float> AnalysisProcessor::latestSpectrum(std::size_t index) const noexcept {
    if (index >= m_analysis.size() || !m_analysis[index].block) { return {}; }
    return m_analysis[index].block->magSpectrum;
}

void AnalysisProcessor::reset() noexcept {
    for (auto& binding : m_analysis) {
        auto& ch = *binding.block;
        std::fill(ch.monoRing.begin(), ch.monoRing.end(), 0.0);
        std::fill(ch.ch0Ring.begin(), ch.ch0Ring.end(), 0.0);
        std::fill(ch.ch1Ring.begin(), ch.ch1Ring.end(), 0.0);
        ch.ringPos = 0;
        ch.validSamples = 0;
        ch.hasExpectedFrame = false;
        ch.expectedNextFrame = 0;
        ch.epochStartFrame = 0;
        ch.smoothedValue = 0.0;
        ch.hasSmoothed = false;
        ch.inOnset = false;
        std::fill(ch.magSpectrum.begin(), ch.magSpectrum.end(), 0.0f);
        std::fill(ch.prevMag.begin(), ch.prevMag.end(), 0.0);
        ch.hasPrevMag = false;
        if (ch.history) { ch.history->reset(); }
    }
}

AnalysisProcessor::Prepared AnalysisProcessor::prepare(std::uint32_t sampleRate,
                                                       std::uint32_t channels,
                                                       std::span<const AnalysisSpec> specs,
                                                       AnalysisPrepareOptions options) {
    Prepared result;
    if ((sampleRate != 44100 && sampleRate != 48000) || (channels != 1 && channels != 2)) {
        result.error = Diagnostic{"$analysis", "session", "Unsupported sample rate or channel layout"};
        return result;
    }
    if (specs.size() > detail::kMaxAnalysisItems) {
        result.error = Diagnostic{"$analysis", "limit", "Too many analysis entries (max 10000)"};
        return result;
    }

    // Validate EVERY spec before acquiring or mutating AnalysisStateStore (fail-closed).
    std::unordered_set<std::uint32_t> seenIds;
    std::unordered_set<std::string> seenNodes;
    for (const auto& spec : specs) {
        const std::string nodeName = spec.node.empty() ? "$analysis" : spec.node;
        if (!seenIds.insert(spec.id).second) {
            result.error = Diagnostic{nodeName, "duplicate_analysis", "Duplicate analysis signal id"};
            return result;
        }
        if (!spec.node.empty() && !seenNodes.insert(spec.node).second) {
            result.error = Diagnostic{nodeName, "duplicate_analysis", "Duplicate analysis node"};
            return result;
        }
        if (const auto err = validateSpecCanonical(sampleRate, spec)) {
            result.error = err;
            return result;
        }
    }

    auto bank = std::make_shared<SignalHistoryBank>();
    std::vector<ChannelBinding> state;
    state.reserve(specs.size());
    std::set<std::uint32_t> uniqueTaps;
    std::size_t linked = 0;

    const bool initiallyArmed = !options.deferArmUntilActivation;
    for (const auto& spec : specs) {
        if (spec.kind == AnalysisKind::Control) {
            std::shared_ptr<SignalHistory> hist;
            if (options.states && !spec.node.empty()) {
                bool created = true;
                hist = options.states->acquireControl(
                    encodeControlSignalKey(spec, sampleRate), spec.width, initiallyArmed, created);
                if (!created) { ++linked; }
            } else {
                hist = std::make_shared<SignalHistory>(
                    0u, kQuantumFrames, spec.width, SignalHistory::kDefaultCapacity, SignalMode::Sample, initiallyArmed);
            }
            if (!bank->attach(spec.id, hist)) {
                result.error = Diagnostic{spec.node.empty() ? "$analysis" : spec.node, "analysis", "Failed to attach control signal"};
                return result;
            }
            result.controlSignals.push_back({spec.id, spec.controlRegister, spec.width, std::move(hist)});
            continue;
        }

        uniqueTaps.insert(spec.tapSinkIndex);
        std::shared_ptr<AnalysisChannelBlock> block;
        if (options.states && !spec.node.empty()) {
            bool created = true;
            block = options.states->acquire(
                encodeChannelKey(spec, sampleRate, channels),
                created,
                &createChannelBlock,
                spec,
                sampleRate,
                channels,
                initiallyArmed);
            if (!created) { ++linked; }
        } else {
            block = createChannelBlock(spec, sampleRate, channels, initiallyArmed);
        }
        if (!bank->attach(spec.id, block->history)) {
            result.error = Diagnostic{spec.node.empty() ? "$analysis" : spec.node, "analysis", "Failed to attach analysis signal"};
            return result;
        }
        state.push_back({spec.tapSinkIndex, std::move(block)});
    }

    result.tapSinkIndices.assign(uniqueTaps.begin(), uniqueTaps.end());
    result.linkedChannels = linked;
    result.signals = bank;
    result.processor = std::make_unique<AnalysisProcessor>(std::move(state), std::move(bank));
    return result;
}

AnalysisProcessor::Prepared AnalysisProcessor::prepare(const Plan& plan, AnalysisPrepareOptions options) {
    Prepared result;
    try {
        if (const auto err = detail::validatePlanAnalysis(plan)) {
            result.error = err;
            return result;
        }
        const auto rate = plan.at("session").at("sampleRate").get<std::uint32_t>();
        const auto channels = plan.at("session").at("channels") == "mono" ? 1u : 2u;
        std::vector<AnalysisSpec> specs;
        if (plan.contains("analysis")) {
            // SC2_8: build register -> (op, stateVersion) lookup once in O(M) instead of
            // rescanning plan["control"] for every control-kind analysis entry.
            struct ControlProducerMeta {
                std::string op;
                std::uint32_t stateVersion = 0;
            };
            std::unordered_map<std::uint32_t, ControlProducerMeta> audioControlProducers;
            if (plan.contains("control") && plan["control"].is_object()) {
                for (const auto* list : {"stateful", "ops"}) {
                    if (!plan["control"].contains(list) || !plan["control"][list].is_array()) { continue; }
                    for (const auto& op : plan["control"][list]) {
                        if (op.is_object() && op.value("domain", std::string()) == "audio" &&
                            op.contains("out") && op["out"].is_number_integer()) {
                            const auto outReg = op["out"].get<std::uint32_t>();
                            audioControlProducers.try_emplace(
                                outReg,
                                ControlProducerMeta{op.value("op", std::string()), op.value("stateVersion", 0u)});
                        }
                    }
                }
            }
            const auto& arr = plan.at("analysis");
            specs.reserve(arr.size());
            for (const auto& item : arr) {
                AnalysisSpec spec;
                spec.id = item.at("id").get<std::uint32_t>();
                spec.node = item.at("node").get<std::string>();
                const auto kind = item.at("kind").get<std::string>();
                if (kind == "control") {
                    spec.kind = AnalysisKind::Control;
                    spec.controlRegister = item.at("register").get<std::uint32_t>();
                    spec.width = item.value("width", 1u);
                    // AC9/SC8c: include producer op + stateVersion in control signal state key.
                    if (const auto it = audioControlProducers.find(spec.controlRegister);
                        it != audioControlProducers.end()) {
                        spec.controlOp = it->second.op;
                        spec.controlStateVersion = it->second.stateVersion;
                    }
                    specs.push_back(std::move(spec));
                    continue;
                }
                spec.tapSinkIndex = item.at("tap").get<std::uint32_t>();
                spec.width = item.value("width", 1u);
                if (kind == "level") { spec.kind = AnalysisKind::Level; }
                else if (kind == "spectrum") { spec.kind = AnalysisKind::Spectrum; }
                else if (kind == "onset") { spec.kind = AnalysisKind::Onset; }
                else {
                    result.error = Diagnostic{spec.node, "analysis", "Unknown analysis kind"};
                    return result;
                }
                spec.windowSize = item.at("windowSize").get<std::uint32_t>();
                spec.hopSize = item.value("hopSize", kQuantumFrames);
                if (item.contains("mode")) {
                    spec.mode = item.at("mode") == "peak" ? LevelMode::Peak : LevelMode::Rms;
                }
                spec.bandLowHz = item.value("bandLowHz", 0.0);
                spec.bandHighHz = item.value("bandHighHz", static_cast<double>(rate) * 0.5);
                spec.threshold = item.value("threshold", 0.15);
                spec.smoothing = item.value("smoothing", 0.0);
                specs.push_back(std::move(spec));
            }
        }
        return prepare(rate, channels, specs, options);
    } catch (const Plan::exception& error) {
        result.error = Diagnostic{"$analysis", "structure", error.what()};
        return result;
    }
}

std::uint64_t AnalysisProcessor::processQuantum(std::uint32_t tapSinkIndex,
                                                std::uint64_t streamFrame,
                                                std::span<const float> planarPcm,
                                                std::uint32_t frames,
                                                std::uint32_t channels) noexcept {
    if (frames == 0 || channels == 0 || planarPcm.size() < static_cast<std::size_t>(frames) * channels) {
        return 0;
    }
    const std::uint64_t windowEndFrame = streamFrame + frames;
    std::uint64_t entriesWritten = 0;

    for (auto& binding : m_analysis) {
        if (binding.tapSinkIndex != tapSinkIndex || !binding.block) { continue; }
        auto& ch = *binding.block;
        const std::uint32_t n = ch.windowSize;

        // A5/S6: detect dropped quanta / discontinuities so non-contiguous samples
        // are never spliced into one analysis window and hop grid stays phase-aligned.
        if (!ch.hasExpectedFrame) {
            ch.hasExpectedFrame = true;
            ch.epochStartFrame = streamFrame;
            ch.expectedNextFrame = streamFrame;
            if (ch.history) {
                // AC10/SC7: arm once if not already armed on live activation;
                // preserves deadline for live channels armed on takePlan().
                if (!ch.history->isArmed()) {
                    ch.history->armEpochOnce(streamFrame);
                } else if (ch.history->stats().writes == 0 && streamFrame > 0 &&
                           ch.history->firstDueFrame() == n) {
                    // Standalone non-live caller starting at nonzero streamFrame.
                    ch.history->setFirstDueFrame(streamFrame + n);
                }
            }
        } else if (streamFrame != ch.expectedNextFrame) {
            std::fill(ch.monoRing.begin(), ch.monoRing.end(), 0.0);
            std::fill(ch.ch0Ring.begin(), ch.ch0Ring.end(), 0.0);
            std::fill(ch.ch1Ring.begin(), ch.ch1Ring.end(), 0.0);
            ch.ringPos = 0;
            ch.validSamples = 0;
            ch.hasPrevMag = false;
            ch.inOnset = false;
            std::fill(ch.prevMag.begin(), ch.prevMag.end(), 0.0);
            if (streamFrame < ch.epochStartFrame) {
                ch.epochStartFrame = streamFrame;
                if (ch.history) {
                    ch.history->setFirstDueFrame(streamFrame + n);
                }
            }
        }
        ch.expectedNextFrame = windowEndFrame;

        const float* c0 = planarPcm.data();
        const float* c1 = channels > 1 ? planarPcm.data() + frames : c0;

        if (ch.kind == AnalysisKind::Level) {
            for (std::uint32_t f = 0; f < frames; ++f) {
                const double s0 = std::isfinite(c0[f]) ? static_cast<double>(c0[f]) : 0.0;
                const double s1 = std::isfinite(c1[f]) ? static_cast<double>(c1[f]) : 0.0;
                ch.ch0Ring[ch.ringPos] = s0;
                ch.ch1Ring[ch.ringPos] = s1;
                ch.ringPos = (ch.ringPos + 1u) % n;
            }
        } else {
            for (std::uint32_t f = 0; f < frames; ++f) {
                const double s0 = std::isfinite(c0[f]) ? static_cast<double>(c0[f]) : 0.0;
                const double s1 = std::isfinite(c1[f]) ? static_cast<double>(c1[f]) : 0.0;
                // A11/S12: downmix in double (halving before adding) so large finite
                // float32 samples cannot overflow to Inf and poison FFT/smoothing.
                ch.monoRing[ch.ringPos] = channels > 1 ? (0.5 * s0 + 0.5 * s1) : s0;
                ch.ringPos = (ch.ringPos + 1u) % n;
            }
        }

        ch.validSamples = std::min<std::uint32_t>(n, ch.validSamples + frames);
        if (ch.validSamples < n) { continue; }

        // Emit only on the hop grid anchored at epochStartFrame + windowSize.
        const std::uint64_t firstDue = ch.epochStartFrame + n;
        if (windowEndFrame < firstDue || ((windowEndFrame - firstDue) % ch.hopSize) != 0) {
            continue;
        }

        double rawValue = 0.0;
        if (ch.kind == AnalysisKind::Level) {
            if (ch.mode == LevelMode::Peak) {
                double peak = 0.0;
                for (std::uint32_t i = 0; i < n; ++i) {
                    peak = std::max(peak, std::abs(ch.ch0Ring[i]));
                    if (channels > 1) {
                        peak = std::max(peak, std::abs(ch.ch1Ring[i]));
                    }
                }
                rawValue = peak;
            } else {
                double sumSq = 0.0;
                for (std::uint32_t i = 0; i < n; ++i) {
                    const double a = ch.ch0Ring[i];
                    sumSq += a * a;
                    if (channels > 1) {
                        const double b = ch.ch1Ring[i];
                        sumSq += b * b;
                    }
                }
                const double denom = static_cast<double>(n) * static_cast<double>(channels);
                rawValue = std::sqrt(sumSq / denom);
            }
        } else {
            // Unwrap circular buffer oldest -> newest and apply Hann window.
            for (std::uint32_t i = 0; i < n; ++i) {
                const std::uint32_t idx = (ch.ringPos + i) % n;
                ch.fftRe[i] = ch.monoRing[idx] * ch.window[i];
                ch.fftIm[i] = 0.0;
            }
            runRadix2Fft(ch.fftRe, ch.fftIm, ch.bitRev, ch.cosTable, ch.sinTable);

            const std::size_t bins = n / 2 + 1;
            const double norm = 1.0 / std::sqrt(static_cast<double>(n) * ch.windowEnergy);
            constexpr double kMaxFloat = static_cast<double>(std::numeric_limits<float>::max());
            if (ch.kind == AnalysisKind::Spectrum) {
                double bandPower = 0.0;
                for (std::size_t k = 0; k < bins; ++k) {
                    const double magSq = ch.fftRe[k] * ch.fftRe[k] + ch.fftIm[k] * ch.fftIm[k];
                    const double weight = (k == 0 || k == bins - 1) ? 1.0 : 2.0;
                    const double mag = std::isfinite(magSq) ? (std::sqrt(magSq * weight) * norm) : 0.0;
                    ch.magSpectrum[k] = static_cast<float>(std::min(mag, kMaxFloat));
                    if (ch.hasBins && k >= ch.binLow && k <= ch.binHigh && std::isfinite(magSq)) {
                        bandPower += magSq * weight;
                    }
                }
                rawValue = (ch.hasBins && std::isfinite(bandPower)) ? (std::sqrt(bandPower) * norm) : 0.0;
            } else {
                // Half-wave rectified spectral flux onset detection.
                double flux = 0.0;
                for (std::size_t k = 0; k < bins; ++k) {
                    const double magSq = ch.fftRe[k] * ch.fftRe[k] + ch.fftIm[k] * ch.fftIm[k];
                    const double weight = (k == 0 || k == bins - 1) ? 1.0 : 2.0;
                    const double mag = std::isfinite(magSq) ? (std::sqrt(magSq * weight) * norm) : 0.0;
                    ch.magSpectrum[k] = static_cast<float>(std::min(mag, kMaxFloat));
                    if (ch.hasPrevMag) {
                        const double diff = mag - ch.prevMag[k];
                        if (diff > 0.0) { flux += diff; }
                    }
                    ch.prevMag[k] = mag;
                }
                ch.hasPrevMag = true;
                if (!std::isfinite(flux)) { flux = 0.0; }
                if (!ch.inOnset && flux > ch.threshold) {
                    rawValue = 1.0;
                    ch.inOnset = true;
                } else {
                    rawValue = 0.0;
                    if (flux <= ch.threshold * 0.5) { ch.inOnset = false; }
                }
            }
        }

        // A11/S12: never let a non-finite value poison smoothing state or SignalHistory.
        if (!std::isfinite(rawValue)) { rawValue = 0.0; }
        double outValue = rawValue;
        if (ch.smoothing > 0.0 && ch.hasSmoothed && std::isfinite(ch.smoothedValue)) {
            outValue = ch.smoothing * ch.smoothedValue + (1.0 - ch.smoothing) * rawValue;
        }
        if (!std::isfinite(outValue)) { outValue = 0.0; }
        ch.smoothedValue = outValue;
        ch.hasSmoothed = true;

        if (ch.history) {
            ch.history->writeScalar(windowEndFrame, outValue);
            ++entriesWritten;
        }
    }
    return entriesWritten;
}

#ifndef __EMSCRIPTEN__
// Preallocated lock-free SPSC queue carrying audio-thread activation tokens
// in exact stream order (AC1/SC1, AC2/SC2, AC2_1/SC2_1). Zero alloc, zero lock on producer.
class ActivationQueue {
public:
    explicit ActivationQueue(std::size_t capacity = AnalysisThread::kDefaultActivationQueueCapacity)
        : m_capacity(nextPowerOfTwo(std::max<std::size_t>(capacity, 2))),
          m_mask(m_capacity - 1),
          m_slots(m_capacity, 0) {}

    bool hasRoom() const noexcept {
        const std::uint64_t head = m_head.load(std::memory_order_relaxed);
        const std::uint64_t tail = m_tail.load(std::memory_order_acquire);
        return (head - tail) < m_capacity;
    }
    bool tryPush(std::uint64_t entry) noexcept {
        const std::uint64_t head = m_head.load(std::memory_order_relaxed);
        const std::uint64_t tail = m_tail.load(std::memory_order_acquire);
        if (head - tail >= m_capacity) { return false; }
        m_slots[static_cast<std::size_t>(head & m_mask)] = entry;
        m_head.store(head + 1, std::memory_order_release);
        return true;
    }
    bool tryPop(std::uint64_t& out) noexcept {
        const std::uint64_t tail = m_tail.load(std::memory_order_relaxed);
        const std::uint64_t head = m_head.load(std::memory_order_acquire);
        if (tail == head) { return false; }
        out = m_slots[static_cast<std::size_t>(tail & m_mask)];
        m_tail.store(tail + 1, std::memory_order_release);
        return true;
    }
    bool empty() const noexcept {
        return m_tail.load(std::memory_order_relaxed) == m_head.load(std::memory_order_acquire);
    }

private:
    std::size_t m_capacity;
    std::size_t m_mask;
    std::vector<std::uint64_t> m_slots;
    alignas(64) std::atomic<std::uint64_t> m_head{0};
    alignas(64) std::atomic<std::uint64_t> m_tail{0};
};

struct AnalysisThread::Impl {
    explicit Impl(std::chrono::microseconds sleep, std::size_t activationCapacity)
        : idleSleep(sleep), activations(activationCapacity) {}
    struct StagedEntry {
        std::uint64_t token = 0;
        std::uint64_t revision = 0;
        std::unique_ptr<AnalysisBundle> bundle;
    };
    struct WeakBankEntry {
        std::uint64_t token = 0;
        std::uint64_t revision = 0;
        std::weak_ptr<const SignalHistoryBank> bank;
    };

    std::chrono::microseconds idleSleep{500};

    // Guards staged/immediate queues only. Never holds bundle destruction (S4).
    mutable std::mutex queueMutex;
    std::uint64_t nextToken = 1;
    std::deque<StagedEntry> stagedQueue;
    std::unique_ptr<AnalysisBundle> immediateBundle;
    bool hasImmediate = false;

    // Lightweight lock guarding only weak_ptr lookup and activeSignalsPtr copy.
    // Live banks stay alive via AudioPlan, AnalysisBundle, and RenderControlBundle
    // ownership and are never evicted by fixed count (AC2/AC3/SC2, S4).
    mutable std::mutex bankMutex;
    std::shared_ptr<const SignalHistoryBank> activeSignalsPtr;
    std::vector<WeakBankEntry> liveBanks;

    // Lock-free SPSC activation queue written by the audio render thread at
    // quantum boundaries via activateToken()/activateRevision() (AC1/AC2/SC1/SC2).
    ActivationQueue activations;
    std::atomic<std::uint64_t> currentToken{0};
    std::atomic<std::uint64_t> currentRevision{0};

    std::atomic<std::uint64_t> quantaProcessed{0};
    std::atomic<std::uint64_t> entriesWritten{0};
    std::atomic<std::uint64_t> planSwaps{0};

    std::jthread worker;

    void recordLiveBank(std::uint64_t token,
                        std::uint64_t rev,
                        std::shared_ptr<const SignalHistoryBank> bank,
                        bool setActive) {
        std::shared_ptr<const SignalHistoryBank> oldActive;
        {
            const std::lock_guard lock(bankMutex);
            std::erase_if(liveBanks, [](const WeakBankEntry& e) { return e.bank.expired(); });
            if (bank) {
                liveBanks.push_back({token, rev, bank});
            }
            if (setActive) {
                oldActive = std::move(activeSignalsPtr);
                activeSignalsPtr = std::move(bank);
            }
        }
        oldActive.reset();
    }

    void publishActiveBank(std::shared_ptr<const SignalHistoryBank> bank) {
        std::shared_ptr<const SignalHistoryBank> old;
        {
            const std::lock_guard lock(bankMutex);
            old = std::move(activeSignalsPtr);
            activeSignalsPtr = std::move(bank);
        }
        old.reset();
    }

    // Drains remaining quanta from a retiring bundle's tap rings, bounded strictly
    // by each ring's capacity so an active/misbehaving producer can never cause
    // unbounded spinning (AC1/SC1).
    void drainRetiringRings(AnalysisBundle& bundle, const std::stop_token& stop) noexcept {
        if (!bundle.processor) { return; }
        TapQuantum quantum;
        for (const auto& binding : bundle.taps) {
            if (!binding.ring) { continue; }
            const std::size_t budget = binding.ring->capacity();
            for (std::size_t popped = 0; popped < budget && !stop.stop_requested(); ++popped) {
                if (!binding.ring->tryPop(quantum)) { break; }
                const auto count = static_cast<std::size_t>(quantum.frames) * quantum.channels;
                const auto written = bundle.processor->processQuantum(
                    binding.sinkIndex,
                    quantum.streamFrame,
                    std::span<const float>(quantum.pcm.data(), count),
                    quantum.frames,
                    quantum.channels);
                quantaProcessed.fetch_add(1, std::memory_order_relaxed);
                entriesWritten.fetch_add(written, std::memory_order_relaxed);
            }
        }
    }

    void loop(const std::stop_token& stop) {
        std::unique_ptr<AnalysisBundle> active;
        TapQuantum quantum;
        std::size_t rrCursor = 0;

        while (!stop.stop_requested()) {
            // Process ONE pending immediate swap or ONE queued audio activation
            // per iteration so every taken intermediate bundle drains its own
            // tap rings in exact stream order before switching to the next (AC2/SC2).
            std::unique_ptr<AnalysisBundle> nextBundle;
            std::vector<std::unique_ptr<AnalysisBundle>> discarded;
            bool shouldSwap = false;
            std::uint64_t nextTok = currentToken.load(std::memory_order_relaxed);
            std::uint64_t nextRev = currentRevision.load(std::memory_order_relaxed);

            {
                const std::lock_guard lock(queueMutex);
                if (hasImmediate) {
                    nextBundle = std::move(immediateBundle);
                    hasImmediate = false;
                    shouldSwap = true;
                    nextTok = nextBundle ? nextBundle->publicationToken : 0;
                    nextRev = nextBundle ? nextBundle->revision : 0;
                    while (!stagedQueue.empty()) {
                        discarded.push_back(std::move(stagedQueue.front().bundle));
                        stagedQueue.pop_front();
                    }
                    std::uint64_t ignored = 0;
                    while (activations.tryPop(ignored)) {}
                } else {
                    std::uint64_t act = 0;
                    if (activations.tryPop(act)) {
                        const bool byRevision = (act & kRevisionActivationFlag) != 0;
                        const std::uint64_t key = act & ~kRevisionActivationFlag;
                        while (!stagedQueue.empty()) {
                            auto& front = stagedQueue.front();
                            const bool match = byRevision ? (front.revision == key) : (front.token == key);
                            if (match) {
                                nextTok = front.token;
                                nextRev = front.revision;
                                nextBundle = std::move(front.bundle);
                                stagedQueue.pop_front();
                                shouldSwap = true;
                                break;
                            }
                            if (!byRevision && front.token > key) {
                                break;
                            }
                            // Unconsumed staged bundle skipped by audio thread: discard off-lock.
                            discarded.push_back(std::move(front.bundle));
                            stagedQueue.pop_front();
                        }
                    }
                }
            }
            // Free discarded unconsumed bundles outside queueMutex (S4).
            discarded.clear();

            if (shouldSwap) {
                if (active) {
                    drainRetiringRings(*active, stop);
                }
                std::unique_ptr<AnalysisBundle> retired = std::move(active);
                active = std::move(nextBundle);
                rrCursor = 0;
                // AC2_8: publish activeSignalsPtr BEFORE release-storing revision/token
                // so any caller observing the new token/revision is guaranteed to read
                // the matching SignalHistoryBank.
                publishActiveBank(active ? active->signals : nullptr);
                currentRevision.store(nextRev, std::memory_order_release);
                currentToken.store(nextTok, std::memory_order_release);
                planSwaps.fetch_add(1, std::memory_order_relaxed);
                // Destroy retired bundle completely outside all mutexes (S4).
                retired.reset();
                // If another activation is already queued, drain this intermediate
                // bundle immediately on the next loop pass without sleeping.
                if (!activations.empty()) {
                    continue;
                }
            }

            // A6/S5: Bounded fair round-robin draining across taps.
            bool didWork = false;
            if (active && active->processor) {
                const std::size_t tapCount = active->taps.size();
                if (tapCount > 0) {
                    for (std::size_t step = 0; step < tapCount && !stop.stop_requested(); ++step) {
                        const auto& binding = active->taps[(rrCursor + step) % tapCount];
                        if (!binding.ring) { continue; }
                        for (std::size_t n = 0; n < kMaxQuantaPerTapPerPass && !stop.stop_requested(); ++n) {
                            if (!binding.ring->tryPop(quantum)) { break; }
                            didWork = true;
                            const auto count = static_cast<std::size_t>(quantum.frames) * quantum.channels;
                            const auto written = active->processor->processQuantum(
                                binding.sinkIndex,
                                quantum.streamFrame,
                                std::span<const float>(quantum.pcm.data(), count),
                                quantum.frames,
                                quantum.channels);
                            quantaProcessed.fetch_add(1, std::memory_order_relaxed);
                            entriesWritten.fetch_add(written, std::memory_order_relaxed);
                        }
                    }
                    rrCursor = (rrCursor + 1) % tapCount;
                }
            }
            if (!didWork && activations.empty()) {
                std::this_thread::sleep_for(idleSleep);
            }
        }
    }
};

AnalysisThread::AnalysisThread(std::chrono::microseconds idleSleep,
                               std::size_t activationCapacity,
                               bool startWorker)
    : m_impl(std::make_shared<Impl>(idleSleep, activationCapacity)) {
    if (startWorker) {
        start();
    }
}

void AnalysisThread::start() {
    if (m_impl->worker.joinable()) { return; }
    const std::weak_ptr<Impl> weak = m_impl;
    m_impl->worker = std::jthread([weak](const std::stop_token& stop) {
        if (const auto self = weak.lock()) { self->loop(stop); }
    });
}

AnalysisThread::~AnalysisThread() {
    m_impl->worker.request_stop();
    if (m_impl->worker.joinable()) { m_impl->worker.join(); }
}

void AnalysisThread::setBundle(std::unique_ptr<AnalysisBundle> bundle) {
    const std::uint64_t rev = bundle ? bundle->revision : 0;
    const auto signals = bundle ? bundle->signals : nullptr;
    std::uint64_t tok = 0;
    std::unique_ptr<AnalysisBundle> displaced;
    {
        const std::lock_guard lock(m_impl->queueMutex);
        if (bundle) {
            tok = m_impl->nextToken++;
            bundle->publicationToken = tok;
        }
        displaced = std::move(m_impl->immediateBundle);
        m_impl->immediateBundle = std::move(bundle);
        m_impl->hasImmediate = true;
    }
    m_impl->recordLiveBank(tok, rev, signals, true);
    displaced.reset();
}

void AnalysisThread::clearBundle() {
    setBundle(nullptr);
}

std::uint64_t AnalysisThread::stageBundle(std::uint64_t revision, std::unique_ptr<AnalysisBundle> bundle) {
    const auto signals = bundle ? bundle->signals : nullptr;
    std::uint64_t tok = 0;
    {
        const std::lock_guard lock(m_impl->queueMutex);
        tok = m_impl->nextToken++;
        if (bundle) {
            bundle->publicationToken = tok;
            bundle->revision = revision;
        }
        m_impl->stagedQueue.push_back({tok, revision, std::move(bundle)});
    }
    // Record weak reference for lookup while owned by audio/analysis/render;
    // do NOT overwrite activeSignalsPtr until audio activates `tok` (AC1/AC2/AC3).
    m_impl->recordLiveBank(tok, revision, signals, false);
    return tok;
}

bool AnalysisThread::cancelStagedToken(std::uint64_t token) {
    if (token == 0) { return false; }
    std::unique_ptr<AnalysisBundle> cancelled;
    bool removed = false;
    {
        const std::lock_guard lock(m_impl->queueMutex);
        for (auto it = m_impl->stagedQueue.begin(); it != m_impl->stagedQueue.end(); ++it) {
            if (it->token == token) {
                cancelled = std::move(it->bundle);
                m_impl->stagedQueue.erase(it);
                removed = true;
                break;
            }
        }
    }
    // Destroy cancelled bundle strictly outside queueMutex (AC2_2/SC2_2, S4).
    cancelled.reset();
    return removed;
}

std::size_t AnalysisThread::stagedCount() const {
    const std::lock_guard lock(m_impl->queueMutex);
    return m_impl->stagedQueue.size();
}

bool AnalysisThread::canActivate() const noexcept {
    return m_impl->activations.hasRoom();
}

bool AnalysisThread::activateToken(std::uint64_t token) noexcept {
    if (token == 0) { return true; }
    // Audio render thread: lock-free SPSC push, zero allocs.
    return m_impl->activations.tryPush(token);
}

bool AnalysisThread::activateRevision(std::uint64_t revision) noexcept {
    // Convenience overload for standalone tests using distinct revision numbers.
    return m_impl->activations.tryPush(kRevisionActivationFlag | (revision & ~kRevisionActivationFlag));
}

std::shared_ptr<const SignalHistoryBank> AnalysisThread::activeSignals() const {
    const std::lock_guard lock(m_impl->bankMutex);
    return m_impl->activeSignalsPtr;
}

std::shared_ptr<const SignalHistoryBank> AnalysisThread::signalHistoryForRevision(std::uint64_t revision) const {
    const std::lock_guard lock(m_impl->bankMutex);
    for (auto it = m_impl->liveBanks.rbegin(); it != m_impl->liveBanks.rend(); ++it) {
        if (it->revision == revision) {
            if (auto locked = it->bank.lock()) { return locked; }
        }
    }
    return nullptr;
}

std::shared_ptr<const SignalHistoryBank> AnalysisThread::signalHistoryForToken(std::uint64_t token) const {
    if (token == 0) { return nullptr; }
    const std::lock_guard lock(m_impl->bankMutex);
    for (auto it = m_impl->liveBanks.rbegin(); it != m_impl->liveBanks.rend(); ++it) {
        if (it->token == token) {
            if (auto locked = it->bank.lock()) { return locked; }
        }
    }
    return nullptr;
}

std::uint64_t AnalysisThread::activeRevision() const noexcept {
    return m_impl->currentRevision.load(std::memory_order_acquire);
}

std::uint64_t AnalysisThread::activeToken() const noexcept {
    return m_impl->currentToken.load(std::memory_order_acquire);
}

AnalysisThreadStats AnalysisThread::stats() const noexcept {
    return {
        m_impl->quantaProcessed.load(std::memory_order_relaxed),
        m_impl->entriesWritten.load(std::memory_order_relaxed),
        m_impl->planSwaps.load(std::memory_order_relaxed)
    };
}
#endif // !__EMSCRIPTEN__

} // namespace nt::realtime
