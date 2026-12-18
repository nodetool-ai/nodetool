#include "nodetool/realtime/analysis.h"
#include "nodetool/realtime/math.h"
#include <algorithm>
#include <cmath>
#include <cstring>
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

std::size_t nextPowerOfTwo(std::size_t value) noexcept {
    std::size_t power = 1;
    while (power < value && power < (std::size_t{1} << 20u)) { power <<= 1u; }
    return power;
}

bool isValidWindowSize(std::uint32_t n) noexcept {
    return n == 128 || n == 256 || n == 512 || n == 1024 || n == 2048 || n == 4096;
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
} // namespace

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

struct AnalysisProcessor::Channel {
    AnalysisSpec spec;
    SignalHistory* history = nullptr; // non-owning; owned by m_signals
    // Circular sample history of length windowSize * maxChannels (for Level)
    // and mono history of length windowSize (for Spectrum/Onset).
    std::vector<float> monoRing;
    std::vector<float> ch0Ring;
    std::vector<float> ch1Ring;
    std::uint32_t ringPos = 0;
    std::uint64_t samplesSeen = 0;
    std::uint32_t sinceLastHop = 0;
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
};

AnalysisProcessor::AnalysisProcessor(std::vector<Channel> channelsState,
                                     std::shared_ptr<SignalHistoryBank> signals)
    : m_analysis(std::move(channelsState)),
      m_signals(std::move(signals)) {}

AnalysisProcessor::~AnalysisProcessor() = default;

std::size_t AnalysisProcessor::channelCount() const noexcept { return m_analysis.size(); }

std::span<const float> AnalysisProcessor::latestSpectrum(std::size_t index) const noexcept {
    if (index >= m_analysis.size()) { return {}; }
    return m_analysis[index].magSpectrum;
}

void AnalysisProcessor::reset() noexcept {
    for (auto& ch : m_analysis) {
        std::fill(ch.monoRing.begin(), ch.monoRing.end(), 0.0f);
        std::fill(ch.ch0Ring.begin(), ch.ch0Ring.end(), 0.0f);
        std::fill(ch.ch1Ring.begin(), ch.ch1Ring.end(), 0.0f);
        ch.ringPos = 0;
        ch.samplesSeen = 0;
        ch.sinceLastHop = 0;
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
                                                       std::span<const AnalysisSpec> specs) {
    Prepared result;
    if ((sampleRate != 44100 && sampleRate != 48000) || (channels != 1 && channels != 2)) {
        result.error = Diagnostic{"$analysis", "session", "Unsupported sample rate or channel layout"};
        return result;
    }
    auto bank = std::make_shared<SignalHistoryBank>();
    std::vector<Channel> state;
    state.reserve(specs.size());
    std::unordered_set<std::uint32_t> seenIds;
    std::set<std::uint32_t> uniqueTaps;

    for (const auto& spec : specs) {
        const std::string nodeName = spec.node.empty() ? "$analysis" : spec.node;
        if (!seenIds.insert(spec.id).second) {
            result.error = Diagnostic{nodeName, "duplicate_analysis", "Duplicate analysis signal id"};
            return result;
        }
        if (!isValidWindowSize(spec.windowSize)) {
            result.error = Diagnostic{nodeName, "analysis", "Window size must be a power of 2 between 128 and 4096"};
            return result;
        }
        if (spec.hopSize == 0 || spec.hopSize % 128 != 0 || spec.hopSize > spec.windowSize) {
            result.error = Diagnostic{nodeName, "analysis", "Hop size must be a multiple of 128 and <= windowSize"};
            return result;
        }
        if (!std::isfinite(spec.smoothing) || spec.smoothing < 0.0 || spec.smoothing >= 1.0) {
            result.error = Diagnostic{nodeName, "analysis", "Smoothing must be in [0, 1)"};
            return result;
        }
        uniqueTaps.insert(spec.tapSinkIndex);

        Channel ch;
        ch.spec = spec;
        ch.history = &bank->create(spec.id, spec.windowSize, spec.hopSize, 1);
        const std::size_t n = spec.windowSize;
        if (spec.kind == AnalysisKind::Level) {
            ch.ch0Ring.assign(n, 0.0f);
            ch.ch1Ring.assign(n, 0.0f);
        } else {
            ch.monoRing.assign(n, 0.0f);
            ch.window.resize(n);
            double energy = 0.0;
            for (std::size_t i = 0; i < n; ++i) {
                const double angle = 2.0 * kPi * static_cast<double>(i) / static_cast<double>(n - 1);
                // cos(x) = sin(x + pi/2) via deterministic project sine (RT-N6).
                const double w = 0.5 * (1.0 - math::sine(angle + kPi * 0.5));
                ch.window[i] = w;
                energy += w * w;
            }
            ch.windowEnergy = energy > 0.0 ? energy : 1.0;

            ch.bitRev.resize(n);
            unsigned bits = 0;
            for (std::size_t tmp = n; tmp > 1; tmp >>= 1u) { ++bits; }
            for (std::size_t i = 0; i < n; ++i) {
                std::uint32_t rev = 0;
                for (unsigned b = 0; b < bits; ++b) {
                    if ((i & (std::size_t{1} << b)) != 0) {
                        rev |= (1u << (bits - 1u - b));
                    }
                }
                ch.bitRev[i] = rev;
            }
            ch.cosTable.resize(n / 2);
            ch.sinTable.resize(n / 2);
            for (std::size_t i = 0; i < n / 2; ++i) {
                const double theta = -2.0 * kPi * static_cast<double>(i) / static_cast<double>(n);
                ch.cosTable[i] = math::sine(theta + kPi * 0.5);
                ch.sinTable[i] = math::sine(theta);
            }
            ch.fftRe.assign(n, 0.0);
            ch.fftIm.assign(n, 0.0);
            const std::size_t bins = n / 2 + 1;
            ch.magSpectrum.assign(bins, 0.0f);
            ch.prevMag.assign(bins, 0.0);

            const double nyquist = static_cast<double>(sampleRate) * 0.5;
            const double lowHz = std::clamp(spec.bandLowHz, 0.0, nyquist);
            const double highHz = std::clamp(spec.bandHighHz, lowHz, nyquist);
            const double binHz = static_cast<double>(sampleRate) / static_cast<double>(n);
            ch.binLow = static_cast<std::uint32_t>(
                std::min<std::size_t>(bins - 1, static_cast<std::size_t>(std::floor(lowHz / binHz))));
            ch.binHigh = static_cast<std::uint32_t>(
                std::min<std::size_t>(bins - 1, static_cast<std::size_t>(std::ceil(highHz / binHz))));
            if (ch.binHigh < ch.binLow) { ch.binHigh = ch.binLow; }
        }
        state.push_back(std::move(ch));
    }

    result.tapSinkIndices.assign(uniqueTaps.begin(), uniqueTaps.end());
    result.signals = bank;
    result.processor = std::make_unique<AnalysisProcessor>(std::move(state), std::move(bank));
    return result;
}

AnalysisProcessor::Prepared AnalysisProcessor::prepare(const Plan& plan) {
    Prepared result;
    try {
        const auto rate = plan.at("session").at("sampleRate").get<std::uint32_t>();
        const auto channels = plan.at("session").at("channels") == "mono" ? 1u : 2u;
        std::vector<AnalysisSpec> specs;
        if (plan.contains("analysis")) {
            const auto& arr = plan.at("analysis");
            const auto& sinks = plan.at("audio").at("sinks");
            specs.reserve(arr.size());
            for (const auto& item : arr) {
                AnalysisSpec spec;
                spec.id = item.at("id").get<std::uint32_t>();
                spec.node = item.at("node").get<std::string>();
                spec.tapSinkIndex = item.at("tap").get<std::uint32_t>();
                if (spec.tapSinkIndex >= sinks.size() || sinks[spec.tapSinkIndex].at("kind") != "tap") {
                    result.error = Diagnostic{spec.node, "analysis_tap", "Analysis tap must reference an audio tap sink"};
                    return result;
                }
                const auto kind = item.at("kind").get<std::string>();
                if (kind == "level") { spec.kind = AnalysisKind::Level; }
                else if (kind == "spectrum") { spec.kind = AnalysisKind::Spectrum; }
                else if (kind == "onset") { spec.kind = AnalysisKind::Onset; }
                else {
                    result.error = Diagnostic{spec.node, "analysis", "Unknown analysis kind"};
                    return result;
                }
                spec.windowSize = item.at("windowSize").get<std::uint32_t>();
                spec.hopSize = item.value("hopSize", 128u);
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
        return prepare(rate, channels, specs);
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

    for (auto& ch : m_analysis) {
        if (ch.spec.tapSinkIndex != tapSinkIndex) { continue; }
        const std::uint32_t n = ch.spec.windowSize;
        const float* c0 = planarPcm.data();
        const float* c1 = channels > 1 ? planarPcm.data() + frames : c0;

        if (ch.spec.kind == AnalysisKind::Level) {
            for (std::uint32_t f = 0; f < frames; ++f) {
                const float s0 = std::isfinite(c0[f]) ? c0[f] : 0.0f;
                const float s1 = std::isfinite(c1[f]) ? c1[f] : 0.0f;
                ch.ch0Ring[ch.ringPos] = s0;
                ch.ch1Ring[ch.ringPos] = s1;
                ch.ringPos = (ch.ringPos + 1u) % n;
            }
        } else {
            for (std::uint32_t f = 0; f < frames; ++f) {
                const float s0 = std::isfinite(c0[f]) ? c0[f] : 0.0f;
                const float s1 = std::isfinite(c1[f]) ? c1[f] : 0.0f;
                ch.monoRing[ch.ringPos] = channels > 1 ? 0.5f * (s0 + s1) : s0;
                ch.ringPos = (ch.ringPos + 1u) % n;
            }
        }

        ch.samplesSeen += frames;
        if (ch.samplesSeen < n) { continue; }

        // First completed window emits immediately when samplesSeen == n; subsequent
        // windows emit every hopSize frames.
        const bool isFirstWindow = (ch.samplesSeen - frames) < n;
        if (!isFirstWindow) {
            ch.sinceLastHop += frames;
            if (ch.sinceLastHop < ch.spec.hopSize) { continue; }
            ch.sinceLastHop -= ch.spec.hopSize;
        } else {
            ch.sinceLastHop = 0;
        }

        double rawValue = 0.0;
        if (ch.spec.kind == AnalysisKind::Level) {
            if (ch.spec.mode == LevelMode::Peak) {
                double peak = 0.0;
                for (std::uint32_t i = 0; i < n; ++i) {
                    peak = std::max(peak, static_cast<double>(std::abs(ch.ch0Ring[i])));
                    if (channels > 1) {
                        peak = std::max(peak, static_cast<double>(std::abs(ch.ch1Ring[i])));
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
                ch.fftRe[i] = static_cast<double>(ch.monoRing[idx]) * ch.window[i];
                ch.fftIm[i] = 0.0;
            }
            runRadix2Fft(ch.fftRe, ch.fftIm, ch.bitRev, ch.cosTable, ch.sinTable);

            const std::size_t bins = n / 2 + 1;
            const double norm = 1.0 / std::sqrt(static_cast<double>(n) * ch.windowEnergy);
            if (ch.spec.kind == AnalysisKind::Spectrum) {
                double bandPower = 0.0;
                for (std::size_t k = 0; k < bins; ++k) {
                    const double magSq = ch.fftRe[k] * ch.fftRe[k] + ch.fftIm[k] * ch.fftIm[k];
                    const double weight = (k == 0 || k == bins - 1) ? 1.0 : 2.0;
                    const double mag = std::sqrt(magSq * weight) * norm;
                    ch.magSpectrum[k] = static_cast<float>(mag);
                    if (k >= ch.binLow && k <= ch.binHigh) {
                        bandPower += magSq * weight;
                    }
                }
                rawValue = std::sqrt(bandPower) * norm;
            } else {
                // Half-wave rectified spectral flux onset detection.
                double flux = 0.0;
                for (std::size_t k = 0; k < bins; ++k) {
                    const double magSq = ch.fftRe[k] * ch.fftRe[k] + ch.fftIm[k] * ch.fftIm[k];
                    const double weight = (k == 0 || k == bins - 1) ? 1.0 : 2.0;
                    const double mag = std::sqrt(magSq * weight) * norm;
                    ch.magSpectrum[k] = static_cast<float>(mag);
                    if (ch.hasPrevMag) {
                        const double diff = mag - ch.prevMag[k];
                        if (diff > 0.0) { flux += diff; }
                    }
                    ch.prevMag[k] = mag;
                }
                ch.hasPrevMag = true;
                if (!ch.inOnset && flux > ch.spec.threshold) {
                    rawValue = 1.0;
                    ch.inOnset = true;
                } else {
                    rawValue = 0.0;
                    if (flux <= ch.spec.threshold * 0.5) { ch.inOnset = false; }
                }
            }
        }

        double outValue = rawValue;
        if (ch.spec.smoothing > 0.0 && ch.hasSmoothed) {
            outValue = ch.spec.smoothing * ch.smoothedValue + (1.0 - ch.spec.smoothing) * rawValue;
        }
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
struct AnalysisThread::Impl {
    std::chrono::microseconds idleSleep{500};
    // Guards pendingBundle, hasPending, and activeSignalsPtr. Never taken by
    // the audio render thread.
    mutable std::mutex mutex;
    std::unique_ptr<AnalysisBundle> pendingBundle;
    bool hasPending = false;
    std::shared_ptr<const SignalHistoryBank> activeSignalsPtr;

    std::atomic<std::uint64_t> quantaProcessed{0};
    std::atomic<std::uint64_t> entriesWritten{0};
    std::atomic<std::uint64_t> planSwaps{0};

    std::jthread worker;

    void loop(const std::stop_token& stop) {
        std::unique_ptr<AnalysisBundle> active;
        TapQuantum quantum;
        while (!stop.stop_requested()) {
            {
                std::lock_guard lock(mutex);
                if (hasPending) {
                    active = std::move(pendingBundle);
                    hasPending = false;
                    planSwaps.fetch_add(1, std::memory_order_relaxed);
                }
            }
            bool didWork = false;
            if (active && active->processor) {
                for (const auto& binding : active->taps) {
                    if (!binding.ring) { continue; }
                    while (binding.ring->tryPop(quantum)) {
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
            }
            if (!didWork) {
                std::this_thread::sleep_for(idleSleep);
            }
        }
    }
};

AnalysisThread::AnalysisThread(std::chrono::microseconds idleSleep)
    : m_impl(std::make_shared<Impl>()) {
    m_impl->idleSleep = idleSleep;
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
    std::lock_guard lock(m_impl->mutex);
    m_impl->activeSignalsPtr = bundle ? bundle->signals : nullptr;
    m_impl->pendingBundle = std::move(bundle);
    m_impl->hasPending = true;
}

void AnalysisThread::clearBundle() {
    setBundle(nullptr);
}

std::shared_ptr<const SignalHistoryBank> AnalysisThread::activeSignals() const {
    std::lock_guard lock(m_impl->mutex);
    return m_impl->activeSignalsPtr;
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
