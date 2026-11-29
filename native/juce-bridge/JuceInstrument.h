#pragma once

#include "audio/Mixer.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <QJsonObject>
#include <array>
#include <atomic>
#include <memory>
#include <span>
#include <string_view>
#include <vector>

namespace nt::jucebridge {
struct Note {
    double startMs = 0;
    double offMs = 0;
    int pitch = 60;
    int velocity = 100;
};
[[nodiscard]] std::span<const std::string_view> devices() noexcept;

// Control thread constructs, prepares, snapshots state and destroys after render
// retirement. One audio thread owns process/reset and the processor. GUI changes
// cross the bounded SPSC queue via enqueueParameter (one GUI producer). State
// snapshots require stopped rendering. Owns JUCE initialization before processor
// construction and releases it after processor destruction. No JUCE event loop.
class JuceInstrument final : public audio::BlockProcessor {
public:
    JuceInstrument(const QJsonObject& document, std::vector<Note> notes);
    ~JuceInstrument() override;
    JuceInstrument(const JuceInstrument&) = delete;
    JuceInstrument& operator=(const JuceInstrument&) = delete;
    JuceInstrument(JuceInstrument&&) = delete;
    JuceInstrument& operator=(JuceInstrument&&) = delete;
    void prepare(double rate) override;
    void process(std::span<float> stereo, const audio::BlockContext&) noexcept override;
    void reset() noexcept override;
    bool hasPendingOutput(int) const noexcept override;
    int latencySamples() const noexcept override;
    // Normalized JUCE parameter values. False means invalid input or full queue.
    [[nodiscard]] bool enqueueParameter(int index, float normalized) noexcept;
    [[nodiscard]] QJsonObject document();
private:
    struct Event { double timeMs; int pitch; int velocity; };
    struct Change { int index; float value; };
    struct Parameter { juce::RangedAudioParameter* parameter = nullptr; std::atomic<float>* raw = nullptr; bool dirty = false; };
    std::vector<Parameter> parameters_;
    static constexpr std::size_t queueSize = 256;
    static constexpr int blockFrames = audio::kMixBlockFrames;
    juce::ScopedJuceInitialiser_GUI juce_;
    std::unique_ptr<juce::AudioProcessor> processor_;
    QJsonObject document_;
    std::vector<Note> notes_;
    std::vector<Event> events_;
    std::size_t next_ = 0;
    juce::AudioBuffer<float> buffer_{2, blockFrames};
    juce::MidiBuffer midi_;
    std::array<Change, queueSize> changes_{};
    std::atomic<std::size_t> read_{0}, write_{0};
    double rate_ = 48000;
    double expectedMs_ = -1;
    double endMs_ = 0;
    float gain_ = 1;
    bool discontinuous_ = true;
    bool prepared_ = false;
};
} // namespace nt::jucebridge
