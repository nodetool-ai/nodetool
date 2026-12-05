#pragma once

#include "audio/Mixer.h"
#include "model/InstrumentParameterLink.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <QJsonObject>
#include <QJsonArray>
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
// Thread-safe RAII lease on JUCE runtime initialisation. Pins JUCE to
// QCoreApplication when created on the Qt main thread so worker-thread plan
// retirement never races on JUCE's non-atomic init counter or runs
// shutdownJuce_GUI() off the main thread.
class JuceRuntimeLease {
public:
    JuceRuntimeLease();
    ~JuceRuntimeLease();
    JuceRuntimeLease(const JuceRuntimeLease&) = delete;
    JuceRuntimeLease& operator=(const JuceRuntimeLease&) = delete;
    JuceRuntimeLease(JuceRuntimeLease&&) = delete;
    JuceRuntimeLease& operator=(JuceRuntimeLease&&) = delete;
};
// Creates the processor for a device name, or null for an unknown device.
// The caller must hold a JuceRuntimeLease for the processor lifetime.
[[nodiscard]] std::unique_ptr<juce::AudioProcessor> createProcessor(std::string_view device);

// Control thread constructs, prepares, snapshots state and destroys after render
// retirement. One audio thread owns process/reset and the processor. GUI changes
// cross the bounded SPSC queue via enqueueParameter (one GUI producer). State
// snapshots require stopped rendering. Holds a thread-safe JuceRuntimeLease
// before processor construction and releases it after processor destruction.
// prepare publishes the instrument to the optional editor link and destruction
// retracts it, both on the control/retirement thread.
class JuceInstrument final : public audio::BlockProcessor, public ParameterSink {
public:
    // The model and every plan that builds this track share `link`.
    JuceInstrument(const QJsonObject& document, std::vector<Note> notes,
                   std::shared_ptr<InstrumentParameterLink> link = {});
    ~JuceInstrument() override;
    JuceInstrument(const JuceInstrument&) = delete;
    JuceInstrument& operator=(const JuceInstrument&) = delete;
    JuceInstrument(JuceInstrument&&) = delete;
    JuceInstrument& operator=(JuceInstrument&&) = delete;
    using audio::BlockProcessor::setParameter;
    void prepare(double rate) override;
    void process(std::span<float> stereo, const audio::BlockContext&) noexcept override;
    void reset() noexcept override;
    bool hasPendingOutput(int) const noexcept override;
    // Blocks that delivered All Sound Off to the processor. Tests read it from the render thread.
    [[nodiscard]] std::size_t soundOffBlocks() const noexcept { return soundOffBlocks_; }
    int latencySamples() const noexcept override;
    // Normalized JUCE parameter values. False means invalid input or full queue.
    [[nodiscard]] bool enqueueParameter(int index, float normalized) noexcept override;
    [[nodiscard]] QJsonObject document();
    // Control thread only, on an isolated processor that has never rendered.
    [[nodiscard]] QJsonArray parameters() const;
    [[nodiscard]] bool setParameter(const QString& id, double value);

private:
    struct Event { double timeMs; int pitch; int velocity; };
    struct Change { int index; float value; };
    struct Parameter { juce::RangedAudioParameter* parameter = nullptr; std::atomic<float>* raw = nullptr; bool dirty = false; };
    std::vector<Parameter> parameters_;
    static constexpr std::size_t queueSize = 256;
    static constexpr int blockFrames = audio::kMixBlockFrames;
    JuceRuntimeLease juce_;
    std::shared_ptr<InstrumentParameterLink> link_;
    std::unique_ptr<juce::AudioProcessor> processor_;
    QJsonObject document_;
    std::vector<Note> notes_;
    std::vector<Event> events_;
    std::size_t next_ = 0;
    juce::AudioBuffer<float> buffer_;
    juce::MidiBuffer midi_;
    std::array<Change, queueSize> changes_{};
    std::atomic<std::size_t> read_{0}, write_{0};
    double rate_ = 48000;
    double expectedMs_ = -1;
    double endMs_ = 0;
    double tailSeconds_ = 0;
    float gain_ = 1;
    bool discontinuous_ = true;
    std::size_t soundOffBlocks_ = 0;
    bool sounded_ = false;
    bool prepared_ = false;
};
} // namespace nt::jucebridge
