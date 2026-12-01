#pragma once
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_dsp/juce_dsp.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <numbers>
#include <stdexcept>
#include <vector>

namespace nt {
// Control thread loads/prepares; one audio thread processes/resets. The owner
// retires rendering before destruction. Owns fixed IR partitions and FFT scratch.
// A direct head and overlap-add tail give zero latency for arbitrary block sizes.
class FrozenConvolution {
    static constexpr std::size_t partition = 256, fftSize = partition * 2;
    struct Bin { float re = 0, im = 0; };
    struct Channel {
        std::array<float, partition> head{}, history{}, input{}, tail{}, overlap{};
        std::array<Bin, fftSize> work{}, sum{};
        std::vector<std::array<Bin, fftSize>> impulse, spectra;
        std::size_t cursor = 0;
    };
public:
    using Stereo = juce::dsp::Convolution::Stereo;
    using Trim = juce::dsp::Convolution::Trim;
    using Normalise = juce::dsp::Convolution::Normalise;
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
        for (std::size_t i = 0; i < fftSize / 2; ++i) {
            const auto angle = -2.0 * std::numbers::pi * static_cast<double>(i) / fftSize;
            twiddles_[i] = {static_cast<float>(std::cos(angle)), static_cast<float>(std::sin(angle))};
        }
        const double ratio = sourceRate_ / spec.sampleRate;
        const auto length = static_cast<std::size_t>(std::ceil(impulse_.getNumSamples() / ratio));
        const auto count = length > partition ? (length - 1) / partition : 0;
        std::array<std::vector<float>, 2> resampled;
        float maxEnergy = 0;
        for (std::size_t c = 0; c < channels_.size(); ++c) {
            resampled[c].resize(length);
            float energy = 0;
            const auto* source = impulse_.getReadPointer(std::min(static_cast<int>(c), impulse_.getNumChannels() - 1));
            for (std::size_t i = 0; i < length; ++i) {
                const double position = i * ratio;
                const auto a = std::min(static_cast<int>(position), impulse_.getNumSamples() - 1);
                const int b = std::min(a + 1, impulse_.getNumSamples() - 1);
                const float value = source[a] + static_cast<float>(position - a) * (source[b] - source[a]);
                resampled[c][i] = value;
                energy += value * value;
            }
            maxEnergy = std::max(maxEnergy, energy);
        }
        const float scale = normalize_ && maxEnergy >= 1e-8f ? 0.125f / std::sqrt(maxEnergy) : 1.0f;
        for (std::size_t c = 0; c < channels_.size(); ++c) {
            auto& ch = channels_[c];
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
        reset();
    }
    void reset() noexcept {
        position_ = 0;
        for (auto& ch : channels_) {
            ch.history.fill(0); ch.input.fill(0); ch.tail.fill(0); ch.overlap.fill(0);
            ch.cursor = 0;
            std::fill(ch.spectra.begin(), ch.spectra.end(), std::array<Bin, fftSize>{});
        }
    }
    template<class Context> void process(Context& context) noexcept {
        auto output = context.getOutputBlock();
        for (std::size_t sample = 0; sample < output.getNumSamples(); ++sample) {
            for (std::size_t c = 0; c < std::min(channels_.size(), output.getNumChannels()); ++c) {
                auto& ch = channels_[c];
                auto* data = output.getChannelPointer(c);
                ch.history[position_] = ch.input[position_] = data[sample];
                float value = ch.tail[position_];
                for (std::size_t i = 0; i < partition; ++i) { value += ch.head[i] * ch.history[(position_ + partition - i) % partition]; }
                data[sample] = value;
            }
            if (++position_ == partition) {
                for (auto& ch : channels_) { advance(ch); }
                position_ = 0;
            }
        }
    }
private:
    void load(std::unique_ptr<juce::AudioFormatReader> reader, Trim trim, Normalise normalise) {
        if (!reader || reader->lengthInSamples <= 0 || reader->lengthInSamples > 10000000) { throw std::runtime_error("Invalid instrument impulse response"); }
        sourceRate_ = reader->sampleRate;
        impulse_.setSize(2, static_cast<int>(reader->lengthInSamples));
        reader->read(&impulse_, 0, impulse_.getNumSamples(), 0, true, true);
        if (trim == Trim::yes) {
            int start = 0, end = impulse_.getNumSamples();
            auto silent = [&](int i) { return std::abs(impulse_.getSample(0, i)) < 1e-4f && std::abs(impulse_.getSample(1, i)) < 1e-4f; };
            while (start + 1 < end && silent(start)) { ++start; }
            while (end > start + 1 && silent(end - 1)) { --end; }
            juce::AudioBuffer<float> trimmed(2, end - start);
            for (int c = 0; c < 2; ++c) { trimmed.copyFrom(c, 0, impulse_, c, start, end - start); }
            impulse_ = std::move(trimmed);
        }
        normalize_ = normalise == Normalise::yes;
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
    void advance(Channel& ch) noexcept {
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
    juce::AudioBuffer<float> impulse_{2, 1};
    double sourceRate_ = 48000;
    bool normalize_ = true;
    std::array<Channel, 2> channels_;
    std::array<Bin, fftSize / 2> twiddles_{};
    std::size_t position_ = 0;
};
} // namespace nt
