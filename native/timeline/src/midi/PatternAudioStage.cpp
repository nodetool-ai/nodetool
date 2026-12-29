#include "midi/PatternAudioStage.h"
#include "audio/NodeJson.h"
#include "model/DocumentFields.h"
#include "JuceInstrument.h"

#include "audio/ParameterSmoother.h"
#include "audio/automation/AutomationCurves.h"
#include "audio/effects/fable/FableColorTimeEffects.h"
#include "audio/effects/fable/FableDynamicsEffects.h"
#include "midi/BassSynth.h"
#include "midi/DrumSampler.h"
#include "midi/MultisampleSampler.h"
#include "midi/PatternExpand.h"
#include "midi/WavetableSynth.h"
#include "midi/modal/ModalSynth.h"
#include "audio/vst/VstAudioStages.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QStringList>

#include <algorithm>
#include <cmath>
#include <memory>
#include <numbers>
#include <unordered_map>
#include <limits>
#include <string>
#include <vector>

namespace nt::midi {
namespace {

// MixPlan owns the processor through the registry's shared_ptr interface. Note
// storage is owned by this processor, and active voices only borrow its entries.
// Thread affinity: built/prepared on the control thread and destroyed there
// after renderer retirement. After publication, MixRenderLease serializes
// process(), reset() and setParameter() on the render thread. These callback
// methods never allocate, lock or wait.
class SubtractiveInstrumentProcessor final : public audio::BlockProcessor {
    struct Note {
        double startMs, offMs, endMs, frequency, velocity, clipStartMs, clipDurationMs, clipGain;
        audio::ResolvedFades fades;
    };
    enum class EnvelopeStage { Attack, Decay, Sustain, Release, Done };
    enum class Waveform { Saw, Square, Triangle, Sine };
    struct Voice {
        const Note* note = nullptr;
        double phase = 0, level = 0, releaseFrom = 0;
        EnvelopeStage stage = EnvelopeStage::Attack;
        double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    };
public:
    SubtractiveInstrumentProcessor(const SubtractiveInstrumentProcessor&) = delete;
    SubtractiveInstrumentProcessor& operator=(const SubtractiveInstrumentProcessor&) = delete;
    ~SubtractiveInstrumentProcessor() override = default;
    SubtractiveInstrumentProcessor(const Timeline& timeline, const Track& track) {
        id = "instrument";
        const auto instrument = nt::audio::nodejson::instrumentJson(track.node.get());  // json-boundary: the instrument params are parsed from the instrument JSON by the *FromJson functions
        const auto waveform = instrument.value(u"waveform").toString(QStringLiteral("saw"));
        if (waveform == u"square") { waveform_ = Waveform::Square; }
        if (waveform == u"triangle") { waveform_ = Waveform::Triangle; }
        if (waveform == u"sine") { waveform_ = Waveform::Sine; }
        const double maximum = std::numeric_limits<double>::max();
        const double maxGainDb = 20 * std::log10(static_cast<double>(std::numeric_limits<float>::max()) / 4);
        attack_ = bounded(instrument, "attackMs", 5, 0, maximum);
        decay_ = bounded(instrument, "decayMs", 120, 0, maximum);
        sustain_ = bounded(instrument, "sustain", 0.7, 0, 1);
        release_ = bounded(instrument, "releaseMs", 150, 0, maximum);
        cutoff_ = bounded(instrument, "cutoffHz", 4000, 1, maximum);
        resonance_ = bounded(instrument, "resonance", 0.7, 0.0001, maximum);
        gain_ = std::pow(10.0, bounded(instrument, "gainDb", -6, -6000, maxGainDb) / 20.0);
        const double documentBpm = nt::doc::tempoBpm(timeline.document());
        const double bpm = std::isfinite(documentBpm) && documentBpm > 0 ? documentBpm : 120;
        for (const auto& clip : timeline.clips) {
            if (clip.trackId != track.id || clip.mediaType != MediaType::Midi || clip.muted || clip.hidden || clip.durationMs <= 0) { continue; }
            const auto events = audio::vst::extractMidiNoteEvents(clip.node.get(), bpm, 48000, clip.inPointMs, clip.durationMs, &timeline.document());
            const auto fades = audio::resolveClipFades(clip.fadeInMs, clip.fadeOutMs,
                audio::parseFadeShape(clip.fadeInShape), audio::parseFadeShape(clip.fadeOutShape), clip.durationMs);
            for (const auto& event : events) {
                const double start = clip.startMs + static_cast<double>(event.startFrame) / 48.0;
                const double off = clip.startMs + static_cast<double>(event.gateOffFrame) / 48.0;
                const double end = std::min(off + release_, clip.startMs + clip.durationMs);
                if (end <= start) { continue; }
                notes_.push_back({start, off, end,
                    440.0 * std::pow(2.0, (event.pitch - 69) / 12.0), event.velocity / 127.0,
                    clip.startMs, clip.durationMs, std::pow(10.0, std::clamp(clip.volumeDb, -6000.0, maxGainDb) / 20.0), fades});
            }
        }
        std::stable_sort(notes_.begin(), notes_.end(), [](const Note& a, const Note& b) { return a.startMs < b.startMs; });
        // Reserve exactly the peak overlap on the control thread. Callback
        // polyphony needs no growth and never drops a document note.
        std::vector<double> ends;
        ends.reserve(notes_.size());
        for (const auto& note : notes_) { ends.push_back(note.endMs); }
        std::sort(ends.begin(), ends.end());
        std::size_t active = 0, peak = 0, ended = 0;
        for (const auto& note : notes_) {
            while (ended < ends.size() && ends[ended] <= note.startMs) { --active; ++ended; }
            peak = std::max(peak, ++active);
        }
        voices_.resize(peak); freeSlots_.resize(peak); reset();
    }
    void prepare(double rate) override {
        if (std::isfinite(rate) && rate > 0) { rate_ = rate; }
        cutoffSmooth_.prepare(rate_, audio::ParameterSmoother::kDefaultTimeMs, 0.0);
        cutoffSmooth_.snap(std::log2(std::max(1.0, cutoff_)));
        expectedMs_ = std::numeric_limits<double>::quiet_NaN();
        prepared_ = true;
        configureFilter();
    }
    bool setParameter(std::string_view name, double value) noexcept override {
        if (!std::isfinite(value)) { return false; }
        if (name == "cutoffHz" || name == "filter.cutoff") {
            const double cutoff = std::clamp(value, 20.0, std::max(20.0, rate_ / 2 - 1));
            if (!prepared_) {
                if (cutoff != cutoff_) { cutoff_ = cutoff; configureFilter(); }
                return true;
            }
            if (cutoffSmooth_.setTarget(std::log2(cutoff))) {
                cutoff_ = std::exp2(cutoffSmooth_.current());
                configureFilter();
            }
            return true;
        }
        return false;
    }
    void reset() noexcept override {
        audio::BlockProcessor::reset();
        std::fill(voices_.begin(), voices_.end(), Voice{});
        for (std::size_t i = 0; i < freeSlots_.size(); ++i) { freeSlots_[i] = i; }
        freeCount_ = freeSlots_.size(); next_ = 0;
        expectedMs_ = std::numeric_limits<double>::quiet_NaN();
        if (prepared_) {
            cutoffSmooth_.snapToTarget();
            cutoff_ = std::exp2(cutoffSmooth_.current());
            configureFilter();
        }
    }
    bool hasPendingOutput(int) const noexcept override {
        return next_ < notes_.size() || std::any_of(voices_.begin(), voices_.end(), [](const Voice& voice) { return voice.note != nullptr; });
    }
    void process(std::span<float> stereo, const audio::BlockContext& context) noexcept override {
        if (!std::isfinite(context.timelineMs) || context.msPerFrame <= 0) { return; }
        if (!std::isfinite(expectedMs_) || std::abs(context.timelineMs - expectedMs_) > 0.001) {
            reset();
            // A seek chases held notes without replaying samples or allocating.
            while (next_ < notes_.size() && notes_[next_].startMs < context.timelineMs) {
                if (notes_[next_].endMs > context.timelineMs) { activate(notes_[next_], context.timelineMs); }
                ++next_;
            }
        }
        for (std::size_t sample = 0; sample + 1 < stereo.size(); sample += 2) {
            if (cutoffSmooth_.smoothing()) {
                cutoff_ = std::exp2(cutoffSmooth_.next());
                configureFilter();
            }
            const std::size_t frame = sample / 2;
            const double time = context.timelineMs + static_cast<double>(frame) * context.msPerFrame;
            for (std::size_t i = 0; i < voices_.size(); ++i) {
                if (voices_[i].note && voices_[i].note->endMs <= time) {
                    voices_[i].note = nullptr; freeSlots_[freeCount_++] = i;
                }
            }
            while (next_ < notes_.size() && notes_[next_].startMs <= time) {
                const auto& note = notes_[next_++];
                if (note.endMs > time) { activate(note, time); }
            }
            double output = 0;
            for (auto& voice : voices_) {
                if (!voice.note) { continue; }
                const auto& note = *voice.note;
                const double dt = std::min(note.frequency / rate_, 0.4999);
                const double phase = voice.phase;
                double wave = 0;
                switch (waveform_) {
                case Waveform::Saw: wave = 2 * phase - 1 - blep(phase, dt); break;
                case Waveform::Square: {
                    const double secondEdge = phase < 0.5 ? phase + 0.5 : phase - 0.5;
                    wave = (phase < 0.5 ? 1 : -1) + blep(phase, dt) - blep(secondEdge, dt);
                    break;
                }
                case Waveform::Triangle: wave = 1 - 4 * std::abs(phase - 0.5); break;
                case Waveform::Sine: wave = std::sin(2 * std::numbers::pi * phase); break;
                }
                const double level = envelope(voice, time < note.offMs);
                voice.phase = phase + dt;
                if (voice.phase >= 1) { voice.phase -= 1; }
                const double input = wave * level * note.velocity;
                const double filtered = b0_ * input + b1_ * voice.x1 + b0_ * voice.x2 - a1_ * voice.y1 - a2_ * voice.y2;
                voice.x2 = voice.x1; voice.x1 = input; voice.y2 = voice.y1; voice.y1 = filtered;
                output += filtered * note.clipGain * audio::clipFadeGain(note.fades, note.clipDurationMs, time - note.clipStartMs);
            }
            // Bound conversion at the PCM boundary, after summing the voices.
            const double limit = static_cast<double>(std::numeric_limits<float>::max()) / 4;
            const float value = static_cast<float>(std::clamp(output * gain_, -limit, limit));
            stereo[sample] += value; stereo[sample + 1] += value;
        }
        const std::size_t frames = stereo.size() / 2;
        expectedMs_ = context.timelineMs + static_cast<double>(frames) * context.msPerFrame;
    }
private:
    static double bounded(const QJsonObject& object, const char* key, double fallback, double lo, double hi) {
        const double value = object.value(QLatin1String(key)).toDouble(fallback);
        return std::isfinite(value) ? std::clamp(value, lo, hi) : fallback;
    }
    static double blep(double phase, double dt) noexcept {
        if (phase < dt) { const double t = phase / dt; return 2 * t - t * t - 1; }
        if (phase > 1 - dt) { const double t = (phase - 1) / dt; return t * t + 2 * t + 1; }
        return 0;
    }
    double heldLevel(double age) const noexcept {
        if (attack_ > 0 && age < attack_) { return std::max(0.0, age / attack_); }
        if (decay_ > 0 && age < attack_ + decay_) { return 1 - (1 - sustain_) * (age - attack_) / decay_; }
        return sustain_;
    }
    double envelope(Voice& voice, bool gateOn) const noexcept {
        if (!gateOn && voice.stage != EnvelopeStage::Release && voice.stage != EnvelopeStage::Done) {
            voice.stage = EnvelopeStage::Release; voice.releaseFrom = voice.level;
        }
        switch (voice.stage) {
        case EnvelopeStage::Attack:
            voice.level = attack_ <= 0 ? 1 : std::min(1.0, voice.level + 1000 / (attack_ * rate_));
            if (voice.level >= 1 - 1e-9) {
                voice.level = 1; voice.stage = sustain_ >= 1 ? EnvelopeStage::Sustain : EnvelopeStage::Decay;
            }
            break;
        case EnvelopeStage::Decay:
            voice.level = decay_ <= 0 ? sustain_ : std::max(sustain_, voice.level - (1 - sustain_) * 1000 / (decay_ * rate_));
            if (voice.level - sustain_ <= 1e-9) { voice.level = sustain_; voice.stage = EnvelopeStage::Sustain; }
            break;
        case EnvelopeStage::Sustain: voice.level = sustain_; break;
        case EnvelopeStage::Release:
            voice.level = release_ <= 0 ? 0 : std::max(0.0, voice.level - voice.releaseFrom * 1000 / (release_ * rate_));
            if (voice.level <= 1e-9) { voice.level = 0; voice.stage = EnvelopeStage::Done; }
            break;
        case EnvelopeStage::Done: voice.level = 0; break;
        }
        return voice.level;
    }
    void activate(const Note& note, double time) noexcept {
        if (freeCount_ == 0) { return; }  // Peak overlap was reserved by the constructor.
        auto& voice = voices_[freeSlots_[--freeCount_]];
        voice = {}; voice.note = &note;
        const double age = std::max(0.0, time - note.startMs);
        if (age > 0.001) {
            voice.phase = std::fmod(age * note.frequency / 1000, 1.0);
            voice.level = heldLevel(age);
            voice.stage = age < attack_ ? EnvelopeStage::Attack :
                (age < attack_ + decay_ ? EnvelopeStage::Decay : EnvelopeStage::Sustain);
            if (time >= note.offMs) {
                voice.stage = EnvelopeStage::Release; voice.releaseFrom = heldLevel(note.offMs - note.startMs);
                voice.level = release_ <= 0 ? 0 : voice.releaseFrom * std::max(0.0, 1 - (time - note.offMs) / release_);
            }
        }
    }
    void configureFilter() noexcept {
        const double frequency = std::min(std::max(cutoff_, 1.0), rate_ * 0.49995);
        const double w = 2 * std::numbers::pi * frequency / rate_;
        const double cosine = std::cos(w), alpha = std::sin(w) / (2 * resonance_);
        b0_ = (1 - cosine) / (2 * (1 + alpha)); b1_ = 2 * b0_;
        a1_ = -2 * cosine / (1 + alpha); a2_ = (1 - alpha) / (1 + alpha);
    }
    std::vector<Note> notes_;
    std::vector<Voice> voices_;
    std::vector<std::size_t> freeSlots_;
    std::size_t freeCount_ = 0;
    Waveform waveform_ = Waveform::Saw;
    std::size_t next_ = 0;
    double attack_ = 5, decay_ = 120, sustain_ = 0.7, release_ = 150;
    double cutoff_ = 4000, resonance_ = 0.7, gain_ = 0.5, rate_ = 48000;
    double b0_ = 1, b1_ = 0, a1_ = 0, a2_ = 0;
    double expectedMs_ = std::numeric_limits<double>::quiet_NaN();
    audio::ParameterSmoother cutoffSmooth_;
    bool prepared_ = false;
};

struct JuceClipEnvelope {
    double startMs = 0.0;
    double durationMs = 0.0;
    double clipGain = 1.0;
    audio::ResolvedFades fades;
};

struct JuceLaneSpec {
    std::vector<jucebridge::Note> notes;
    std::vector<JuceClipEnvelope> envelopes;
    double endMs = 0.0;
};

// Applies per-clip gain and fade envelopes to JUCE instruments. Non-overlapping
// clips share one JuceInstrument lane; overlapping clips with independent
// envelopes run on separate lanes, rendered into preallocated scratch storage
// and scaled before summing.
//
// Ownership: owned by MixPlan's TrackPlan::processors vector (shared_ptr).
// Each lane uniquely owns its JuceInstrument.
// Thread affinity: constructed, prepared, and destroyed on the control/retirement
// thread; process() and reset() run on the audio render thread with zero locks
// and zero allocations. enqueueParameter() forwards GUI parameter updates to
// every lane's lock-free SPSC queue via InstrumentParameterLink.
class JuceClipEnvelopeProcessor final : public audio::BlockProcessor, public ParameterSink {
public:
    JuceClipEnvelopeProcessor(const QJsonObject& instrumentDoc,
                              std::vector<JuceLaneSpec> laneSpecs,
                              std::shared_ptr<InstrumentParameterLink> link)
        : link_(std::move(link)) {
        id = "instrument";
        lanes_.reserve(laneSpecs.size());
        for (auto& spec : laneSpecs) {
            Lane lane;
            lane.instrument = std::make_unique<jucebridge::JuceInstrument>(
                instrumentDoc, std::move(spec.notes));
            lane.envelopes = std::move(spec.envelopes);
            lanes_.push_back(std::move(lane));
        }
    }

    ~JuceClipEnvelopeProcessor() override {
        if (link_) { link_->retract(*this); }
    }

    JuceClipEnvelopeProcessor(const JuceClipEnvelopeProcessor&) = delete;
    JuceClipEnvelopeProcessor& operator=(const JuceClipEnvelopeProcessor&) = delete;

    void prepare(double rate) override {
        for (auto& lane : lanes_) {
            lane.instrument->prepare(rate);
        }
        if (link_) { link_->publish(*this); }
    }

    void reset() noexcept override {
        audio::BlockProcessor::reset();
        for (auto& lane : lanes_) {
            lane.instrument->reset();
        }
    }

    bool hasPendingOutput(int n) const noexcept override {
        for (const auto& lane : lanes_) {
            if (lane.instrument->hasPendingOutput(n)) { return true; }
        }
        return false;
    }

    int latencySamples() const noexcept override {
        int maxLatency = 0;
        for (const auto& lane : lanes_) {
            maxLatency = std::max(maxLatency, lane.instrument->latencySamples());
        }
        return maxLatency;
    }

    bool setParameter(std::string_view name, double value) noexcept override {
        bool ok = false;
        for (auto& lane : lanes_) {
            ok = lane.instrument->setParameter(name, value) || ok;
        }
        return ok;
    }

    bool setAutomatedParameter(std::string_view name, double value) noexcept override {
        bool ok = false;
        for (auto& lane : lanes_) {
            ok = lane.instrument->setAutomatedParameter(name, value) || ok;
        }
        return ok;
    }

    bool enqueueParameter(int index, float normalized) noexcept override {
        bool ok = !lanes_.empty();
        for (auto& lane : lanes_) {
            ok = lane.instrument->enqueueParameter(index, normalized) && ok;
        }
        return ok;
    }

    void process(std::span<float> stereo, const audio::BlockContext& context) noexcept override {
        if (stereo.size() % 2 != 0 || !std::isfinite(context.timelineMs) ||
            !std::isfinite(context.msPerFrame) || context.msPerFrame <= 0.0) {
            return;
        }
        const std::size_t totalFrames = stereo.size() / 2;
        for (std::size_t offset = 0; offset < totalFrames;) {
            const std::size_t frames = std::min<std::size_t>(audio::kMixBlockFrames, totalFrames - offset);
            const std::size_t samples = frames * 2;
            auto chunkCtx = context;
            chunkCtx.timelineMs = context.timelineMs + static_cast<double>(offset) * context.msPerFrame;
            chunkCtx.quantumOffset = context.quantumOffset + static_cast<int>(offset);
            auto scratch = std::span<float>(scratch_.data(), samples);
            for (auto& lane : lanes_) {
                std::fill(scratch.begin(), scratch.end(), 0.0f);
                lane.instrument->process(scratch, chunkCtx);
                const int laneLatency = std::max(0, lane.instrument->latencySamples());
                for (std::size_t f = 0; f < frames; ++f) {
                    const double t = chunkCtx.timelineMs +
                        (static_cast<double>(f) - static_cast<double>(laneLatency)) * context.msPerFrame;
                    const float gain = static_cast<float>(envelopeGainAt(lane.envelopes, t));
                    const std::size_t dstIdx = (offset + f) * 2;
                    stereo[dstIdx] += scratch[f * 2] * gain;
                    stereo[dstIdx + 1] += scratch[f * 2 + 1] * gain;
                }
            }
            offset += frames;
        }
    }

private:
    struct Lane {
        std::unique_ptr<jucebridge::JuceInstrument> instrument;
        std::vector<JuceClipEnvelope> envelopes;
    };

    static double envelopeGainAt(const std::vector<JuceClipEnvelope>& envelopes, double t) noexcept {
        if (envelopes.empty()) { return 1.0; }
        const JuceClipEnvelope* preceding = nullptr;
        for (const auto& env : envelopes) {
            const double endMs = env.startMs + env.durationMs;
            if (t >= env.startMs && t < endMs) {
                return env.clipGain * audio::clipFadeGain(env.fades, env.durationMs, t - env.startMs);
            }
            if (endMs <= t) {
                preceding = &env;
            } else {
                break;
            }
        }
        if (preceding) {
            return preceding->fades.fadeOutMs > 0.0 ? 0.0 : preceding->clipGain;
        }
        return 1.0;
    }

    std::shared_ptr<InstrumentParameterLink> link_;
    std::vector<Lane> lanes_;
    std::array<float, static_cast<std::size_t>(audio::kMixBlockFrames) * 2> scratch_{};
};

void runSubtractiveInstrumentsStage(const Timeline& timeline, audio::MixPlan& plan) {
    const bool soloed = std::any_of(timeline.tracks.begin(), timeline.tracks.end(), [](const Track& track) {
        return (track.type == TrackType::Midi || track.type == TrackType::Audio) && track.solo;
    });
    std::unordered_map<std::string, std::size_t> buses;
    buses.reserve(plan.tracks.size());
    for (std::size_t i = 0; i < plan.tracks.size(); ++i) { buses.emplace(plan.tracks[i].trackId, i); }
    for (const auto& track : timeline.tracks) {
        if (track.type != TrackType::Midi || track.muted || (soloed && !track.solo)) { continue; }
        if (const auto existing = buses.find(track.id); existing != buses.end()) {
            const auto& procs = plan.tracks[existing->second].processors;
            if (std::any_of(procs.begin(), procs.end(),
                            [](const auto& p) { return p && p->id == "instrument"; })) {
                continue;
            }
        }
        const auto instrument = nt::audio::nodejson::instrumentJson(track.node.get());  // json-boundary: the instrument params are parsed from the instrument JSON by the *FromJson functions
        const auto type = nt::audio::nodejson::instrumentType(track.node.get());
        // Mixer-only plan snapshots share prepared DSP with the active renderer.
        std::shared_ptr<audio::BlockProcessor> processor;
        if (type.isEmpty() || type == u"subtractive") {
            processor = std::make_shared<SubtractiveInstrumentProcessor>(timeline, track);
        } else if (DrumSamplerProcessor::handlesInstrument(instrument)) {
            processor = std::make_shared<DrumSamplerProcessor>(timeline, track);
        } else if (type == u"bass") {
            processor = std::make_shared<BassSynthProcessor>(timeline, track);
        } else if (type == u"wavetable") {
            processor = std::make_shared<WavetableSynthProcessor>(timeline, track);
        } else if (type == u"sampler" && nt::audio::nodejson::samplerHasZones(track.node.get())) {
            processor = std::make_shared<MultisampleSamplerProcessor>(timeline, track);
        } else if (type == u"juce") {
            const double documentBpm = nt::doc::tempoBpm(timeline.document());
            const double bpm = std::isfinite(documentBpm) && documentBpm > 0.0 ? documentBpm : 120.0;
            const double maxGainDb = 20.0 * std::log10(static_cast<double>(std::numeric_limits<float>::max()) / 4.0);
            struct ClipPart {
                JuceClipEnvelope env;
                std::vector<jucebridge::Note> notes;
            };
            std::vector<ClipPart> parts;
            for (const auto& clip : timeline.clips) {
                if (clip.trackId != track.id || clip.mediaType != MediaType::Midi ||
                    clip.muted || clip.hidden || clip.durationMs <= 0.0) {
                    continue;
                }
                std::vector<jucebridge::Note> clipNotes;
                for (const auto& note : audio::vst::extractMidiNoteEvents(
                         clip.node.get(), bpm, 48000, clip.inPointMs, clip.durationMs, &timeline.document())) {
                    clipNotes.push_back({clip.startMs + static_cast<double>(note.startFrame) / 48.0,
                                         clip.startMs + static_cast<double>(note.gateOffFrame) / 48.0,
                                         note.pitch, note.velocity});
                }
                if (clipNotes.empty()) { continue; }
                JuceClipEnvelope env;
                env.startMs = clip.startMs;
                env.durationMs = clip.durationMs;
                env.clipGain = clip.volumeDb != 0.0
                    ? std::pow(10.0, std::clamp(clip.volumeDb, -6000.0, maxGainDb) / 20.0)
                    : 1.0;
                env.fades = audio::resolveClipFades(
                    clip.fadeInMs, clip.fadeOutMs,
                    audio::parseFadeShape(clip.fadeInShape), audio::parseFadeShape(clip.fadeOutShape),
                    clip.durationMs);
                parts.push_back({env, std::move(clipNotes)});
            }
            if (parts.empty()) { continue; }
            std::stable_sort(parts.begin(), parts.end(), [](const ClipPart& a, const ClipPart& b) {
                return a.env.startMs < b.env.startMs;
            });
            std::vector<JuceLaneSpec> lanes;
            for (auto& part : parts) {
                JuceLaneSpec* target = nullptr;
                for (auto& lane : lanes) {
                    if (lane.endMs <= part.env.startMs) {
                        target = &lane;
                        break;
                    }
                }
                if (!target) {
                    lanes.emplace_back();
                    target = &lanes.back();
                }
                target->endMs = part.env.startMs + part.env.durationMs;
                target->envelopes.push_back(part.env);
                target->notes.insert(target->notes.end(), part.notes.begin(), part.notes.end());
            }
            // Shared because MixPlan renderer leases retain processors during retirement.
            processor = std::make_shared<JuceClipEnvelopeProcessor>(
                instrument, std::move(lanes), track.instrumentLink);
        } else if (type == u"modal") {
            processor = std::make_shared<ModalSynthProcessor>(timeline, track);
        } else {
            continue;
        }
        if (!processor->hasPendingOutput(0)) { continue; }
        const auto [bus, inserted] = buses.try_emplace(track.id, plan.tracks.size());
        if (inserted) {
            audio::TrackPlan item; item.trackId = track.id;
            item.gain = std::pow(10.0, track.volumeDb / 20.0); item.pan = std::clamp(track.pan, -1.0, 1.0);
            plan.tracks.push_back(std::move(item));
        }
        auto& processors = plan.tracks[bus->second].processors;
        processors.insert(processors.begin(), std::move(processor));
    }
}

struct Breakpoint {
    double time = 0.0;
    float value = 0.0f;
};

// Precomputed piecewise-linear parameter curve built on the control/plan-build
// thread and evaluated read-only on the audio thread with zero locks and zero
// heap allocations (mirrors nt::automation::Ramp in AutomationStage.cpp).
class PatternRamp {
public:
    PatternRamp(const schema::List<schema::AutomationLanePointsItem>& points, bool gain, bool subdivide, bool eqGain) {
        const double limit = static_cast<double>(std::numeric_limits<float>::max()) / 4.0;
        // EQ band gain uses the target range in Tracks/automation/automationTargets.ts.
        const double minimum = eqGain ? -24.0 : (gain ? -6000.0 : -limit);
        const double maximum = eqGain ? 24.0 : (gain ? 20.0 * std::log10(limit) : limit);
        // Bound values before curve subdivision and f32 conversion. This also
        // keeps endpoint subtraction finite during callback interpolation.
        QJsonArray bounded;
        for (const auto& p : points) {
            QJsonObject pt{{QStringLiteral("timeMs"), p.timeMsOr()},
                           {QStringLiteral("value"), std::clamp(p.valueOr(), minimum, maximum)}};
            if (p.easing.has_value()) pt.insert(QStringLiteral("easing"), *p.easing);
            else if (p.extras.contains(u"easing")) pt.insert(QStringLiteral("easing"), p.extras.value(u"easing"));
            bounded.append(std::move(pt));
        }
        const auto breakpoints = nt::automation::automationBreakpoints(
            bounded, 0.0, QJsonObject{{QStringLiteral("maxStepMs"), 10}, {QStringLiteral("subdivideLinear"), subdivide}});
        points_.reserve(static_cast<std::size_t>(breakpoints.size()));
        for (const auto& value : breakpoints) {
            const auto bp = value.toObject();
            double v = bp.value(u"value").toDouble();
            if (gain) v = std::pow(10.0, v / 20.0);
            points_.push_back({bp.value(u"timeMs").toDouble(), static_cast<float>(v)});
        }
    }

    double valueAt(double time, double base) const noexcept {
        if (points_.empty()) return base;
        const auto next = std::upper_bound(points_.begin(), points_.end(), time,
                                           [](double t, const Breakpoint& p) { return t < p.time; });
        if (next == points_.begin()) return next->value;
        const auto& a = *(next - 1);
        if (next == points_.end()) return a.value;
        const float fraction = static_cast<float>((time - a.time) / (next->time - a.time));
        return std::fma(fraction, next->value - a.value, a.value);
    }

private:
    std::vector<Breakpoint> points_;
};

struct PatternAutomatedParam {
    std::string name;
    PatternRamp ramp;
    bool gain = false;
};

// Wraps a native instrument or built-in insert to drive parameters from the
// merged stored + pattern-derived device automation curves (SQ41).
//
// Ownership: owned by the MixPlan's TrackPlan::processors vector (shared_ptr
// matching the BlockProcessor registry interface); holds a shared_ptr to the
// wrapped insert processor.
// Thread affinity: constructed on the plan-build/control thread; prepare() runs
// on the control thread; process() and reset() run on the real-time audio
// callback (or offline render) thread with zero locks, zero heap allocations,
// and zero blocking.
class PatternDeviceAutomationProcessor final : public audio::BlockProcessor {
public:
    PatternDeviceAutomationProcessor(std::shared_ptr<audio::BlockProcessor> inner,
                                     std::vector<PatternAutomatedParam> parameters, bool quantum)
        : inner_(std::move(inner)), parameters_(std::move(parameters)), quantum_(quantum) {
        id = inner_->id;
    }

    bool drivesDeviceAutomation() const noexcept override { return true; }
    void prepare(double rate) override { inner_->prepare(rate); }
    void prepare(double rate, int deviceBlockFrames) override { inner_->prepare(rate, deviceBlockFrames); }
    void reset() noexcept override {
        audio::BlockProcessor::reset();
        inner_->reset();
    }
    bool hasPendingOutput(int n) const noexcept override { return inner_->hasPendingOutput(n); }
    bool keepsActiveInput() const noexcept override { return inner_->keepsActiveInput(); }
    bool setParameter(std::string_view name, double value) noexcept override {
        return inner_->setParameter(name, value);
    }
    bool setAutomatedParameter(std::string_view name, double value) noexcept override {
        return inner_->setAutomatedParameter(name, value);
    }
    int latencySamples() const noexcept override { return inner_->latencySamples(); }
    void setBypassed(bool bypassed) noexcept override { inner_->setBypassed(bypassed); }
    bool bypassed() const noexcept override { return inner_->bypassed(); }
    void onBypassedBlock(std::span<const float> stereo, const audio::BlockContext& ctx) noexcept override {
        inner_->onBypassedBlock(stereo, ctx);
    }
    void reprobeLatency(double rate) override { inner_->reprobeLatency(rate); }
    void serviceControlThread() override { inner_->serviceControlThread(); }
    void armForPlayback() override { inner_->armForPlayback(); }

    void process(std::span<float> stereo, const audio::BlockContext& context) noexcept override {
        if (quantum_) {
            if (context.quantumOffset == 0) apply(context.timelineMs);
            inner_->process(stereo, context);
            return;
        }
        for (std::size_t i = 0; i < stereo.size(); i += 2) {
            auto sample = context;
            const std::size_t frame = i / 2;
            sample.timelineMs += static_cast<double>(frame) * context.msPerFrame;
            sample.quantumOffset += static_cast<int>(frame);
            apply(sample.timelineMs);
            inner_->process(stereo.subspan(i, 2), sample);
        }
    }

private:
    void apply(double time) noexcept {
        for (const auto& p : parameters_) {
            const double value = p.ramp.valueAt(time, 0.0);
            inner_->setAutomatedParameter(p.name, p.gain ? 20.0 * std::log10(std::max(value, 1e-300)) : value);
        }
    }

    // Shared during plan construction while its bus slot is replaced with this wrapper.
    std::shared_ptr<audio::BlockProcessor> inner_;
    std::vector<PatternAutomatedParam> parameters_;
    bool quantum_ = false;
};

bool isFableLogParam(const QString& param) {
    const std::string key = param.toStdString();
    for (const char* kind : {"eq", "comp", "ott", "limiter"}) {
        for (const auto& def : audio::effects::fable::fableDynamicsParams(kind)) {
            if (def.id == key) { return def.curve == audio::effects::fable::ParamCurve::Log; }
        }
    }
    for (const char* kind : {"drive", "chorus", "echo", "reverb"}) {
        for (const auto& def : audio::effects::fable::fableColorTimeParams(kind)) {
            if (def.id == key) { return def.curve == audio::effects::fable::ParamCurve::Log; }
        }
    }
    return false;
}

bool supportsDeviceParam(const QString& type, const QString& param) {
    if (type == u"instrument") {
        return param == u"cutoffHz" || param == u"filter.cutoff" ||
               param == u"resonance" || param == u"filter.res" ||
               param == u"drive" || param == u"filter.drive" ||
               param == u"filterEnvAmount" || param == u"filter.env" ||
               param == u"subLevel" || param == u"filterDecayMs" ||
               param == u"accentAmount" || param == u"slideMs" || param == u"pulseWidth" ||
               param == u"oscA.pos" || param == u"oscA.position" ||
               param == u"oscB.pos" || param == u"oscB.position" ||
               param == u"attackMs" || param == u"decayMs" ||
               param == u"sustain" || param == u"releaseMs" ||
               param == u"velocityCurve" || param == u"glideMs" ||
               param == u"pitchBendRange" || param == u"gainDb" ||
               param == u"malletStiff" || param == u"malletMix" || param == u"malletRes" ||
               param == u"velMalletMix" || param == u"velMalletRes" || param == u"velMalletStiff" ||
               param == u"noiseMix" || param == u"noiseRes" || param == u"noiseOsc" ||
               param == u"noiseFilterMode" || param == u"noiseFilterFreq" || param == u"noiseFilterQ" ||
               param == u"noiseAttackMs" || param == u"noiseDecayMs" || param == u"noiseSustain" ||
               param == u"noiseReleaseMs" || param == u"noiseAttackTension" || param == u"noiseDecayTension" ||
               param == u"noiseReleaseTension" || param == u"velNoiseMix" || param == u"velNoiseRes" ||
               param == u"velNoiseFreq" || param == u"velNoiseQ" || param == u"velNoiseAttack" ||
               param == u"velNoiseDecay" || param == u"velNoiseSustain" || param == u"velNoiseRelease" ||
               param == u"aDecay" || param == u"aDamp" || param == u"aTone" || param == u"aHit" ||
               param == u"aRelease" || param == u"aInharm" || param == u"aRatio" || param == u"aCut" ||
               param == u"aRadius" || param == u"aCoarse" || param == u"aFine" ||
               param == u"bDecay" || param == u"bDamp" || param == u"bTone" || param == u"bHit" ||
               param == u"bRelease" || param == u"bInharm" || param == u"bRatio" || param == u"bCut" ||
               param == u"bRadius" || param == u"bCoarse" || param == u"bFine" ||
               param == u"abMix" || param == u"abSplit" ||
               DrumSamplerProcessor::supportsParameter(param.toStdString());
    }
    if (type == u"gain") return param == u"gainDb";
    if (type == u"filter") return param == u"frequency" || param == u"q";
    if (type == u"eq3") {
        return param == u"lowFreq" || param == u"lowGainDb" || param == u"midFreq" || param == u"midQ" ||
               param == u"midGainDb" || param == u"highFreq" || param == u"highGainDb";
    }
    if (type == u"compressor") {
        return param == u"thresholdDb" || param == u"ratio" || param == u"attackMs" || param == u"releaseMs" ||
               param == u"kneeDb";
    }
    if (type == u"fable") {
        const std::string key = param.toStdString();
        for (const char* kind : {"eq", "comp", "ott", "limiter"}) {
            for (const auto& def : audio::effects::fable::fableDynamicsParams(kind)) {
                if (def.id == key) { return true; }
            }
        }
        for (const char* kind : {"drive", "chorus", "echo", "reverb"}) {
            for (const auto& def : audio::effects::fable::fableColorTimeParams(kind)) {
                if (def.id == key) { return true; }
            }
        }
    }
    return false;
}

bool trackHasPatternDeviceAutomation(const Timeline& timeline, const std::string& trackId) {
    for (const Clip& clip : timeline.clips) {
        if (clip.trackId != trackId || clip.muted || clip.hidden || clip.durationMs <= 0.0) continue;
        const auto& node = clip.node.get();
        if (!nt::audio::nodejson::isPatternClip(node)) continue;
        if (!node.pattern()) {
            for (const auto& rv : node.extras.value(u"pattern").toObject().value(u"rows").toArray()) {
                const auto assign = rv.toObject().value(u"assignment").toObject();
                if (assign.value(u"type").toString() == u"automation" &&
                    assign.value(u"target").toObject().value(u"kind").toString() == u"device") {
                    return true;
                }
            }
            continue;
        }
        for (const auto& row : node.pattern()->get().rows) {
            if (const auto* automation = std::get_if<schema::StepRowAssignmentAutomation>(&row.assignment)) {
                if (std::holds_alternative<schema::StepAutomationTargetDevice>(automation->target)) { return true; }
                if (const auto* value = std::get_if<QJsonValue>(&automation->target);
                    value && value->toObject().value(u"kind").toString() == u"device") {
                    return true;
                }
            } else if (const auto* value = std::get_if<QJsonValue>(&row.assignment)) {
                const auto assign = value->toObject();
                if (assign.value(u"type").toString() == u"automation" &&
                    assign.value(u"target").toObject().value(u"kind").toString() == u"device") {
                    return true;
                }
            }
        }
    }
    return false;
}

}  // namespace

void runPatternDeviceAutomationStage(const Timeline& timeline, audio::MixPlan& plan) {
    const auto& doc = timeline.document();
    for (auto& bus : plan.tracks) {
        const Track* track = timeline.findTrack(bus.trackId);
        if (!track || track->node.get().automationModeOr() == u"off" ||
            (track->type != TrackType::Audio && track->type != TrackType::Midi)) {
            continue;
        }
        if (!trackHasPatternDeviceAutomation(timeline, track->id)) continue;

        const auto mergedLanes = deriveTrackAutomationFromPatterns(track->node.get(), doc.clips, &doc);
        if (mergedLanes.empty()) continue;

        const auto& effects = nt::audio::nodejson::trackEffects(track->node.get());
        for (auto& processor : bus.processors) {
            if (!processor || processor->id.empty() || processor->drivesDeviceAutomation()) continue;
            QString type;
            const bool instrument = processor->id == "instrument";
            if (instrument) type = QStringLiteral("instrument");
            for (const auto& fx : effects) {
                const auto info = nt::audio::nodejson::effectIdType(fx);
                if (info.id.toStdString() == processor->id) {
                    type = info.type;
                    break;
                }
            }
            if (type.isEmpty()) continue;

            std::vector<PatternAutomatedParam> params;
            for (const auto& lane : mergedLanes) {
                if ((lane.enabled.has_value() && !*lane.enabled) ||
                    (!lane.enabled.has_value() && lane.extras.value(u"enabled") == false) ||
                    lane.points.empty()) {
                    continue;
                }
                QString targetKind;
                QString deviceId;
                QString param;
                if (const auto* dev = std::get_if<schema::AutomationTargetDevice>(&lane.target)) {
                    targetKind = dev->kindOr();
                    deviceId = dev->deviceIdOr();
                    param = dev->paramOr();
                } else if (const auto* raw = std::get_if<QJsonValue>(&lane.target)) {
                    const auto obj = raw->toObject();
                    targetKind = obj.value(u"kind").toString();
                    deviceId = obj.value(u"deviceId").toString();
                    param = obj.value(u"param").toString();
                }
                if (targetKind != u"device" ||
                    deviceId.toStdString() != (instrument ? "instrument" : processor->id) ||
                    !supportsDeviceParam(type, param)) {
                    continue;
                }
                const bool gain = (type == u"gain");
                const bool curved = gain || (type == u"eq3" && param.endsWith(u"Freq")) ||
                                    (type == u"filter" && param == u"frequency") ||
                                    (type == u"fable" && isFableLogParam(param));
                params.push_back({param.toStdString(), PatternRamp(lane.points, gain, curved, type == u"eq3" && param.endsWith(u"GainDb")), gain});
            }
            if (!params.empty()) {
                processor = std::make_shared<PatternDeviceAutomationProcessor>(
                    std::move(processor), std::move(params), type == u"compressor");
            }
        }
    }
}

audio::MixPlanStageToken registerPatternAutomationStage() {
    (void)audio::registerMixPlanStage("subtractiveInstrument", runSubtractiveInstrumentsStage, -1, true);
    return audio::registerMixPlanStage("patternDeviceAutomation", runPatternDeviceAutomationStage, 99, true);
}

}  // namespace nt::midi
