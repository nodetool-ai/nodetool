#pragma once
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_dsp/juce_dsp.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <numbers>
#include <stdexcept>
#include <vector>

namespace nt {
// Thread-safe split ownership: control thread calls loadImpulseResponse()/prepare()
// (serialized by controlMutex_); one audio thread calls process()/reset() lock-free
// using an atomic snapshot pointer + hazard pointer so the audio thread never locks,
// allocates, or frees. The owner retires rendering before destruction.
// Owns fixed IR partitions and FFT scratch. A direct head and overlap-add tail give
// zero latency for arbitrary block sizes.
class FrozenConvolution {
    static constexpr std::size_t partition = 256, fftSize = partition * 2;
    struct Bin { float re = 0, im = 0; };
    struct Channel {
        std::array<float, partition> head{}, history{}, input{}, tail{}, overlap{};
        std::array<Bin, fftSize> work{}, sum{};
        std::vector<std::array<Bin, fftSize>> impulse, spectra;
        std::size_t cursor = 0;
    };
    struct Engine {
        std::array<Channel, 2> channels_{};
        std::size_t position_ = 0;
    };
    struct HazardGuard {
        std::atomic<Engine*>& slot;
        Engine* engine = nullptr;
        HazardGuard(std::atomic<Engine*>& hazardSlot, const std::atomic<Engine*>& published) noexcept
            : slot(hazardSlot) {
            Engine* eng = published.load(std::memory_order_acquire);
            for (;;) {
                slot.store(eng, std::memory_order_seq_cst);
                Engine* check = published.load(std::memory_order_seq_cst);
                if (check == eng) {
                    engine = eng;
                    return;
                }
                eng = check;
            }
        }
        ~HazardGuard() noexcept { slot.store(nullptr, std::memory_order_release); }
        HazardGuard(const HazardGuard&) = delete;
        HazardGuard& operator=(const HazardGuard&) = delete;
    };
public:
    using Stereo = juce::dsp::Convolution::Stereo;
    using Trim = juce::dsp::Convolution::Trim;
    using Normalise = juce::dsp::Convolution::Normalise;

    FrozenConvolution() {
        for (std::size_t i = 0; i < fftSize / 2; ++i) {
            const auto angle = -2.0 * std::numbers::pi * static_cast<double>(i) / fftSize;
            twiddles_[i] = {static_cast<float>(std::cos(angle)), static_cast<float>(std::sin(angle))};
        }
    }
    FrozenConvolution(const FrozenConvolution&) = delete;
    FrozenConvolution& operator=(const FrozenConvolution&) = delete;

    void loadImpulseResponse(const void* data, std::size_t bytes, Stereo, Trim trim, std::size_t, Normalise normalise) {
        juce::AudioFormatManager formats;
        formats.registerBasicFormats();
        std::unique_ptr<juce::AudioFormatReader> reader(formats.createReaderFor(std::make_unique<juce::MemoryInputStream>(data, bytes, false)));
        load(std::move(reader), trim, normalise);
    }
    void loadImpulseResponse(const juce::File& file, Stereo, Trim trim, std::size_t, Normalise normalise) {
        juce::AudioFormatManager formats;
        formats.registerBasicFormats();
        std::unique_ptr<juce::AudioFormatReader> reader(formats.createReaderFor(file));
        load(std::move(reader), trim, normalise);
    }
    void prepare(const juce::dsp::ProcessSpec& spec) {
        if (!std::isfinite(spec.sampleRate) || spec.sampleRate <= 0.0) { return; }
        std::vector<std::unique_ptr<Engine>> toFree;
        {
            std::lock_guard<std::mutex> lock(controlMutex_);
            preparedSampleRate_ = spec.sampleRate;
            publishEngineLocked(buildEngineLocked(preparedSampleRate_), toFree);
        }
        toFree.clear();
    }
    void reset() noexcept {
        HazardGuard guard(audioHazard_, published_);
        if (guard.engine == nullptr) { return; }
        guard.engine->position_ = 0;
        for (auto& ch : guard.engine->channels_) {
            ch.history.fill(0); ch.input.fill(0); ch.tail.fill(0); ch.overlap.fill(0);
            ch.cursor = 0;
            std::fill(ch.spectra.begin(), ch.spectra.end(), std::array<Bin, fftSize>{});
        }
    }
    template<class Context> void process(Context& context) noexcept {
        HazardGuard guard(audioHazard_, published_);
        Engine* eng = guard.engine;
        if (eng == nullptr) { return; }
        auto output = context.getOutputBlock();
        for (std::size_t sample = 0; sample < output.getNumSamples(); ++sample) {
            for (std::size_t c = 0; c < std::min(eng->channels_.size(), output.getNumChannels()); ++c) {
                auto& ch = eng->channels_[c];
                auto* data = output.getChannelPointer(c);
                ch.history[eng->position_] = ch.input[eng->position_] = data[sample];
                float value = ch.tail[eng->position_];
                for (std::size_t i = 0; i < partition; ++i) { value += ch.head[i] * ch.history[(eng->position_ + partition - i) % partition]; }
                data[sample] = value;
            }
            if (++eng->position_ == partition) {
                for (auto& ch : eng->channels_) { advance(ch); }
                eng->position_ = 0;
            }
        }
    }
private:
    std::unique_ptr<Engine> buildEngineLocked(double targetSampleRate) const {
        auto eng = std::make_unique<Engine>();
        const int srcSamples = impulse_.getNumSamples();
        const int srcChannels = impulse_.getNumChannels();
        if (srcSamples <= 0 || srcChannels <= 0 || sourceRate_ <= 0.0 || targetSampleRate <= 0.0) {
            return eng;
        }
        const double ratio = sourceRate_ / targetSampleRate;
        const auto length = std::max<std::size_t>(1, static_cast<std::size_t>(std::ceil(srcSamples / ratio)));
        const auto count = length > partition ? (length - 1) / partition : 0;
        std::array<std::vector<float>, 2> resampled;
        float maxEnergy = 0;
        for (std::size_t c = 0; c < eng->channels_.size(); ++c) {
            resampled[c].resize(length);
            float energy = 0;
            const auto* source = impulse_.getReadPointer(std::min(static_cast<int>(c), srcChannels - 1));
            for (std::size_t i = 0; i < length; ++i) {
                const double position = i * ratio;
                const auto a = std::min(static_cast<int>(position), srcSamples - 1);
                const int b = std::min(a + 1, srcSamples - 1);
                const float value = source[a] + static_cast<float>(position - a) * (source[b] - source[a]);
                resampled[c][i] = value;
                energy += value * value;
            }
            maxEnergy = std::max(maxEnergy, energy);
        }
        const float scale = normalize_ && maxEnergy >= 1e-8f ? 0.125f / std::sqrt(maxEnergy) : 1.0f;
        for (std::size_t c = 0; c < eng->channels_.size(); ++c) {
            auto& ch = eng->channels_[c];
            ch.head.fill(0);
            for (std::size_t i = 0; i < std::min(length, partition); ++i) { ch.head[i] = resampled[c][i] * scale; }
            ch.impulse.assign(count, {});
            ch.spectra.assign(count, {});
            for (std::size_t p = 0; p < count; ++p) {
                auto& block = ch.impulse[p];
                for (std::size_t i = 0; i < partition; ++i) {
                    const auto index = (p + 1) * partition + i;
                    if (index < length) { block[i].re = resampled[c][index] * scale; }
                }
                fft(block, false);
            }
        }
        return eng;
    }
    void publishEngineLocked(std::unique_ptr<Engine> next, std::vector<std::unique_ptr<Engine>>& toFree) {
        Engine* raw = next.get();
        if (activeOwner_ != nullptr) { retired_.push_back(std::move(activeOwner_)); }
        activeOwner_ = std::move(next);
        published_.store(raw, std::memory_order_seq_cst);
        const Engine* hazard = audioHazard_.load(std::memory_order_seq_cst);
        for (auto it = retired_.begin(); it != retired_.end();) {
            if (it->get() != hazard) {
                toFree.push_back(std::move(*it));
                it = retired_.erase(it);
            } else {
                ++it;
            }
        }
    }
    void load(std::unique_ptr<juce::AudioFormatReader> reader, Trim trim, Normalise normalise) {
        if (!reader || reader->numChannels == 0 || !std::isfinite(reader->sampleRate) || reader->sampleRate <= 0.0
            || reader->lengthInSamples <= 0 || reader->lengthInSamples > 10000000) {
            throw std::runtime_error("Invalid instrument impulse response");
        }
        const double rate = reader->sampleRate;
        juce::AudioBuffer<float> loaded(2, static_cast<int>(reader->lengthInSamples));
        loaded.clear();
        if (!reader->read(&loaded, 0, loaded.getNumSamples(), 0, true, true)) {
            throw std::runtime_error("Failed to read instrument impulse response");
        }
        if (trim == Trim::yes) {
            int start = 0, end = loaded.getNumSamples();
            auto silent = [&](int i) { return std::abs(loaded.getSample(0, i)) < 1e-4f && std::abs(loaded.getSample(1, i)) < 1e-4f; };
            while (start + 1 < end && silent(start)) { ++start; }
            while (end > start + 1 && silent(end - 1)) { --end; }
            juce::AudioBuffer<float> trimmed(2, end - start);
            for (int c = 0; c < 2; ++c) { trimmed.copyFrom(c, 0, loaded, c, start, end - start); }
            loaded = std::move(trimmed);
        }
        const bool norm = (normalise == Normalise::yes);

        std::vector<std::unique_ptr<Engine>> toFree;
        {
            std::lock_guard<std::mutex> lock(controlMutex_);
            sourceRate_ = rate;
            impulse_ = std::move(loaded);
            normalize_ = norm;
            if (preparedSampleRate_ > 0.0) {
                publishEngineLocked(buildEngineLocked(preparedSampleRate_), toFree);
            }
        }
        toFree.clear();
    }
    void fft(std::array<Bin, fftSize>& data, bool inverse) const noexcept {
        for (std::size_t i = 1, j = 0; i < fftSize; ++i) {
            auto bit = fftSize >> 1U;
            for (; j & bit; bit >>= 1U) { j ^= bit; }
            j ^= bit;
            if (i < j) { std::swap(data[i], data[j]); }
        }
        for (std::size_t length = 2; length <= fftSize; length *= 2) {
            for (std::size_t start = 0; start < fftSize; start += length) {
                for (std::size_t i = 0; i < length / 2; ++i) {
                    auto w = twiddles_[i * fftSize / length];
                    if (inverse) { w.im = -w.im; }
                    const auto a = data[start + i], b = data[start + i + length / 2];
                    const Bin v{b.re * w.re - b.im * w.im, b.re * w.im + b.im * w.re};
                    data[start + i] = {a.re + v.re, a.im + v.im};
                    data[start + i + length / 2] = {a.re - v.re, a.im - v.im};
                }
            }
        }
        if (inverse) { for (auto& b : data) { b.re /= fftSize; b.im /= fftSize; } }
    }
    void advance(Channel& ch) const noexcept {
        if (ch.impulse.empty()) { return; }
        ch.work.fill({});
        for (std::size_t i = 0; i < partition; ++i) { ch.work[i].re = ch.input[i]; }
        fft(ch.work, false);
        ch.spectra[ch.cursor] = ch.work;
        ch.sum.fill({});
        for (std::size_t p = 0; p < ch.impulse.size(); ++p) {
            const auto& x = ch.spectra[(ch.cursor + ch.impulse.size() - p) % ch.impulse.size()];
            const auto& h = ch.impulse[p];
            for (std::size_t i = 0; i < fftSize; ++i) {
                ch.sum[i].re += x[i].re * h[i].re - x[i].im * h[i].im;
                ch.sum[i].im += x[i].re * h[i].im + x[i].im * h[i].re;
            }
        }
        fft(ch.sum, true);
        for (std::size_t i = 0; i < partition; ++i) { ch.tail[i] = ch.sum[i].re + ch.overlap[i]; ch.overlap[i] = ch.sum[i + partition].re; }
        ch.cursor = (ch.cursor + 1) % ch.impulse.size();
    }
    std::array<Bin, fftSize / 2> twiddles_{};

    // Guarded by controlMutex_ (control thread only; never locked on audio thread).
    std::mutex controlMutex_;
    juce::AudioBuffer<float> impulse_{2, 1};
    double sourceRate_ = 48000;
    double preparedSampleRate_ = 0.0;
    bool normalize_ = true;
    std::unique_ptr<Engine> activeOwner_;
    std::vector<std::unique_ptr<Engine>> retired_;

    // Lock-free handoff to the audio thread.
    std::atomic<Engine*> published_{nullptr};
    std::atomic<Engine*> audioHazard_{nullptr};
};
} // namespace nt
