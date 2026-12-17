#include "JuceInstrument.h"
#include "../instruments/Factories.h"
#include "model/TimelineJson.h"
#include <QCoreApplication>
#include <QObject>
#include <QThread>
#include <algorithm>
#include <cmath>
#include <mutex>
#include <stdexcept>

namespace nt::jucebridge {
namespace {
using Factory = juce::AudioProcessor* (JUCE_CALLTYPE*)();
using Parameters = juce::AudioProcessorValueTreeState& (*)(juce::AudioProcessor&);
struct Device { std::string_view name; Factory factory; Parameters parameters; };
constexpr std::array registry{
    Device{"prophetx", nt_create_prophetx, nt_parameters_prophetx}, Device{"rhodex", nt_create_rhodex, nt_parameters_rhodex},
    Device{"hammondx", nt_create_hammondx, nt_parameters_hammondx}, Device{"grainy", nt_create_grainy, nt_parameters_grainy},
    Device{"dxxx", nt_create_dxxx, nt_parameters_dxxx}, Device{"dreadx", nt_create_dreadx, nt_parameters_dreadx},
    Device{"junox", nt_create_junox, nt_parameters_junox}, Device{"guitarx", nt_create_guitarx, nt_parameters_guitarx},
    Device{"choirx", nt_create_choirx, nt_parameters_choirx}, Device{"moogx", nt_create_moogx, nt_parameters_moogx},
    Device{"bassx", nt_create_bassx, nt_parameters_bassx}, Device{"drumx", nt_create_drumx, nt_parameters_drumx},
    Device{"impactx", nt_create_impactx, nt_parameters_impactx}, Device{"physix", nt_create_physix, nt_parameters_physix},
    Device{"worldx", nt_create_worldx, nt_parameters_worldx}, Device{"physix-piano", nt_create_physix, nt_parameters_physix},
    Device{"physix-strings", nt_create_physix_strings, nt_parameters_physix_strings}, Device{"physix-brass", nt_create_physix_brass, nt_parameters_physix_brass},
    Device{"physix-percussion", nt_create_physix_percussion, nt_parameters_physix_percussion}, Device{"physix-plucked", nt_create_physix_plucked, nt_parameters_physix_plucked}
};
constexpr auto names = [] {
    std::array<std::string_view, registry.size()> result{};
    for (std::size_t i = 0; i < registry.size(); ++i) { result[i] = registry[i].name; }
    return result;
}();
static_assert(std::atomic<std::size_t>::is_always_lock_free);
static_assert(std::atomic<float>::is_always_lock_free);
struct JuceRuntimeState {
    std::mutex mutex;
    int refs = 0;
    bool appPinned = false;
    std::unique_ptr<juce::ScopedJuceInitialiser_GUI> guard;
};

JuceRuntimeState& juceRuntimeState() {
    // Synchronises JUCE's non-atomic ScopedJuceInitialiser_GUI refcount across threads.
    // native-rules #14: function-local static runtime refcount guarding JUCE's global MessageManager
    static JuceRuntimeState state;
    return state;
}

// Main-thread Qt child of QCoreApplication. Releases the application pin inside
// ~QCoreApplication() before static destructors run.
class AppJucePin final : public QObject {
public:
    explicit AppJucePin(QObject* parent) : QObject(parent) {}
    ~AppJucePin() override {
        auto& state = juceRuntimeState();
        std::scoped_lock lock(state.mutex);
        state.appPinned = false;
        if (--state.refs == 0) {
            state.guard.reset();
        }
    }
};
}
std::span<const std::string_view> devices() noexcept { return names; }
JuceRuntimeLease::JuceRuntimeLease() {
    bool pinToApp = false;
    {
        auto& state = juceRuntimeState();
        std::scoped_lock lock(state.mutex);
        if (state.refs++ == 0) {
            state.guard = std::make_unique<juce::ScopedJuceInitialiser_GUI>();
        }
        if (!state.appPinned) {
            if (auto* app = QCoreApplication::instance(); app && QThread::currentThread() == app->thread()) {
                state.appPinned = true;
                ++state.refs;
                pinToApp = true;
            }
        }
    }
    if (pinToApp) {
        new AppJucePin(QCoreApplication::instance());  // NOLINT(cppcoreguidelines-owning-memory): parented to QCoreApplication
    }
}
JuceRuntimeLease::~JuceRuntimeLease() {
    auto& state = juceRuntimeState();
    std::scoped_lock lock(state.mutex);
    if (--state.refs == 0) {
        state.guard.reset();
    }
}
std::unique_ptr<juce::AudioProcessor> createProcessor(std::string_view name) {
    const auto device = std::find_if(registry.begin(), registry.end(), [&](const Device& d) { return d.name == name; });
    return device == registry.end() ? nullptr : std::unique_ptr<juce::AudioProcessor>(device->factory());
}

JuceInstrument::JuceInstrument(const QJsonObject& document, std::vector<Note> notes,
                               std::shared_ptr<InstrumentParameterLink> link)
    : link_(std::move(link)), document_(normalizeMidiInstrument(document)), notes_(std::move(notes)) {
    id = "instrument";
    const auto name = document_.value("device").toString().toStdString();
    const auto device = std::find_if(registry.begin(), registry.end(), [&](const Device& d) { return d.name == name; });
    if (device == registry.end()) { throw std::invalid_argument("Unknown JUCE instrument: " + name); }
    processor_.reset(device->factory());
    if (!processor_) { throw std::runtime_error("JUCE instrument factory failed"); }
    auto& parameters = device->parameters(*processor_);
    for (auto* parameter : processor_->getParameters()) {
        auto* ranged = dynamic_cast<juce::RangedAudioParameter*>(parameter);
        if (!ranged) { throw std::runtime_error("JUCE parameter has no normalized range"); }
        auto* raw = parameters.getRawParameterValue(ranged->paramID);
        if (!raw) { throw std::runtime_error("JUCE parameter has no raw value"); }
        parameters_.push_back({ranged, raw});
    }
    const auto state = QByteArray::fromBase64(document_.value("state").toString().toLatin1());
    if (!state.isEmpty()) { processor_->setStateInformation(state.constData(), static_cast<int>(state.size())); }
    gain_ = static_cast<float>(std::pow(10.0, document_.value("gainDb").toDouble() / 20.0));
    tailSeconds_ = std::max(0.0, processor_->getTailLengthSeconds());
    for (const auto& note : notes_) {
        if (!std::isfinite(note.startMs) || !std::isfinite(note.offMs) || note.offMs <= note.startMs ||
            note.pitch < 0 || note.pitch > 127 || note.velocity < 1 || note.velocity > 127) {
            throw std::invalid_argument("Invalid JUCE instrument note");
        }
        events_.push_back({note.startMs, note.pitch, note.velocity});
        events_.push_back({note.offMs, note.pitch, 0});
        endMs_ = std::max(endMs_, note.offMs);
    }
    std::stable_sort(events_.begin(), events_.end(), [](const Event& a, const Event& b) {
        return a.timeMs < b.timeMs || (a.timeMs == b.timeMs && a.velocity < b.velocity);
    });
    // Pre-size via setSize so the 16-byte-aligned channel layout is allocated once on the control thread.
    buffer_.setSize(2, blockFrames, false, true, false);
    // Enough space for all scheduled events plus a full seek chase and panic.
    midi_.ensureSize((events_.size() + notes_.size() + 16) * 16);
}
JuceInstrument::~JuceInstrument() {
    if (link_) { link_->retract(*this); }
    if (prepared_) { processor_->releaseResources(); }
}
void JuceInstrument::prepare(double rate) {
    if (!std::isfinite(rate) || rate <= 0) { throw std::invalid_argument("Invalid JUCE sample rate"); }
    if (prepared_) { processor_->releaseResources(); }
    rate_ = rate;
    buffer_.setSize(2, blockFrames, false, true, false);
    processor_->setPlayConfigDetails(0, 2, rate, blockFrames);
    processor_->prepareToPlay(rate, blockFrames);
    tailSeconds_ = std::max(0.0, processor_->getTailLengthSeconds());
    prepared_ = true;
    reset();
    if (link_) { link_->publish(*this); }
}
bool JuceInstrument::enqueueParameter(int index, float value) noexcept {
    if (index < 0 || index >= processor_->getParameters().size() || !std::isfinite(value) || value < 0 || value > 1) { return false; }
    const auto w = write_.load(std::memory_order_relaxed);
    const auto next = (w + 1) % queueSize;
    if (next == read_.load(std::memory_order_acquire)) { return false; }
    changes_[w] = {index, value};
    write_.store(next, std::memory_order_release);
    return true;
}
void JuceInstrument::reset() noexcept {
    audio::BlockProcessor::reset();
    discontinuous_ = true;
    sounded_ = false;
    expectedMs_ = -1;
    next_ = 0;
}
bool JuceInstrument::hasPendingOutput(int) const noexcept {
    return !events_.empty() && (expectedMs_ < 0 || expectedMs_ < endMs_ + 1000.0 * tailSeconds_);
}
int JuceInstrument::latencySamples() const noexcept { return processor_->getLatencySamples(); }
QJsonObject JuceInstrument::document() {
    // Rendering is stopped. Reconcile raw DSP values with JUCE state on control.
    for (auto& p : parameters_) {
        if (!p.dirty) { continue; }
        const float desired = p.raw->load(std::memory_order_relaxed);
        // APVTS detects changes against its raw value before marking state dirty.
        p.raw->store(p.parameter->convertFrom0to1(p.parameter->getValue()), std::memory_order_relaxed);
        p.parameter->setValueNotifyingHost(p.parameter->convertTo0to1(desired));
        p.dirty = false;
    }
    juce::MemoryBlock state;
    processor_->getStateInformation(state);
    auto result = document_;
    result.insert("state", QString::fromLatin1(QByteArray(static_cast<const char*>(state.getData()), static_cast<qsizetype>(state.getSize())).toBase64()));
    return result;
}
QJsonArray JuceInstrument::parameters() const {
    QJsonArray result;
    for (const auto& p : parameters_) {
        const auto& range = p.parameter->getNormalisableRange();
        result.append(QJsonObject{{"id", QString::fromStdString(p.parameter->paramID.toStdString())}, {"name", QString::fromStdString(p.parameter->getName(256).toStdString())},
            {"range", QJsonObject{{"min", range.start}, {"max", range.end}, {"step", range.interval}}},
            {"value", p.parameter->convertFrom0to1(p.parameter->getValue())}});
    }
    return result;
}
bool JuceInstrument::setParameter(const QString& id, double value) {
    if (prepared_ || !std::isfinite(value)) { return false; }
    for (auto& p : parameters_) {
        if (QString::fromStdString(p.parameter->paramID.toStdString()) != id) { continue; }
        const auto& range = p.parameter->getNormalisableRange();
        if (value < range.start || value > range.end) { return false; }
        p.parameter->setValueNotifyingHost(p.parameter->convertTo0to1(static_cast<float>(value)));
        return true;
    }
    return false;
}
void JuceInstrument::process(std::span<float> stereo, const audio::BlockContext& context) noexcept {
    if (!prepared_ || stereo.size() % 2 != 0 || !std::isfinite(context.timelineMs) ||
        !std::isfinite(context.msPerFrame) || context.msPerFrame <= 0) { return; }
    auto r = read_.load(std::memory_order_relaxed);
    const auto w = write_.load(std::memory_order_acquire);
    while (r != w) {
        const auto change = changes_[r];
        auto& parameter = parameters_[static_cast<std::size_t>(change.index)];
        parameter.dirty = true;
        parameter.raw->store(parameter.parameter->convertFrom0to1(change.value), std::memory_order_relaxed);
        r = (r + 1) % queueSize;
    }
    read_.store(r, std::memory_order_release);
    const auto totalFrames = stereo.size() / 2;
    const double blockEnd = context.timelineMs + static_cast<double>(totalFrames) * context.msPerFrame;
    if (events_.empty()) {
        discontinuous_ = false;
        expectedMs_ = blockEnd;
        return;
    }
    bool chase = discontinuous_ || expectedMs_ < 0 || std::abs(expectedMs_ - context.timelineMs) > 0.001;
    if (!sounded_ && (blockEnd <= events_.front().timeMs || context.timelineMs >= endMs_)) {
        // Keep discontinuous_ set: the processor may still hold voices from before the seek,
        // and only the chase block delivers All Sound Off to it.
        next_ = context.timelineMs >= endMs_ ? events_.size() : 0;
        expectedMs_ = blockEnd;
        return;
    }
    if (!chase && sounded_ && next_ >= events_.size() && context.timelineMs >= endMs_ + 1000.0 * tailSeconds_) {
        expectedMs_ = blockEnd;
        return;
    }
    auto* const* channels = buffer_.getArrayOfWritePointers();
    for (std::size_t offset = 0; offset < totalFrames;) {
        const int frames = static_cast<int>(std::min<std::size_t>(blockFrames, totalFrames - offset));
        const double start = context.timelineMs + static_cast<double>(offset) * context.msPerFrame;
        const double end = start + frames * context.msPerFrame;
        midi_.clear();
        if (chase) {
            for (int channel = 1; channel <= 16; ++channel) { midi_.addEvent(juce::MidiMessage::allSoundOff(channel), 0); }
            next_ = static_cast<std::size_t>(std::lower_bound(events_.begin(), events_.end(), start,
                [](const Event& e, double t) { return e.timeMs < t; }) - events_.begin());
            for (const auto& note : notes_) {
                if (note.startMs < start && note.offMs > start) {
                    midi_.addEvent(juce::MidiMessage::noteOn(1, note.pitch, static_cast<juce::uint8>(note.velocity)), 0);
                    sounded_ = true;
                }
            }
            chase = false;
            ++soundOffBlocks_;
            discontinuous_ = false;
        }
        while (next_ < events_.size() && events_[next_].timeMs < end) {
            const auto& e = events_[next_++];
            const int sample = std::clamp(static_cast<int>(std::llround((e.timeMs - start) / context.msPerFrame)), 0, frames - 1);
            if (e.velocity > 0) { sounded_ = true; }
            midi_.addEvent(e.velocity ? juce::MidiMessage::noteOn(1, e.pitch, static_cast<juce::uint8>(e.velocity))
                                      : juce::MidiMessage::noteOff(1, e.pitch), sample);
        }
        // Stack-owned non-owning view into preallocated storage: avoids AudioBuffer::setSize reallocations.
        juce::AudioBuffer<float> block(channels, 2, frames);
        block.clear();
        processor_->processBlock(block, midi_);
        for (int i = 0; i < frames; ++i) {
            stereo[(offset + static_cast<std::size_t>(i)) * 2] += block.getSample(0, i) * gain_;
            stereo[(offset + static_cast<std::size_t>(i)) * 2 + 1] += block.getSample(1, i) * gain_;
        }
        offset += static_cast<std::size_t>(frames);
    }
    expectedMs_ = blockEnd;
}
} // namespace nt::jucebridge
