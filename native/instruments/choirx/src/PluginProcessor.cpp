#include "PluginProcessor.h"
#include "PluginEditor.h"

#include <algorithm>
#include <cmath>

namespace choirx
{

namespace
{
void setParamValue(juce::AudioProcessorValueTreeState& apvts, const char* id, float realValue)
{
    if (auto* param = apvts.getParameter(id))
        param->setValueNotifyingHost(param->convertTo0to1(realValue));
}
} // namespace

ChoirXAudioProcessor::ChoirXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "CHOIRX_STATE", createParameterLayout())
{
    cacheParameterPointers();
    applyFactoryPreset(0);
}

void ChoirXAudioProcessor::cacheParameterPointers() noexcept
{
    paramPtrs.voiceType      = apvts.getRawParameterValue(ParamIDs::voiceType);
    paramPtrs.ensembleSize   = apvts.getRawParameterValue(ParamIDs::ensembleSize);
    paramPtrs.vowelX         = apvts.getRawParameterValue(ParamIDs::vowelX);
    paramPtrs.vowelY         = apvts.getRawParameterValue(ParamIDs::vowelY);
    paramPtrs.vowelModDepth  = apvts.getRawParameterValue(ParamIDs::vowelModDepth);
    paramPtrs.vowelModSource = apvts.getRawParameterValue(ParamIDs::vowelModSource);
    paramPtrs.vowelModRate   = apvts.getRawParameterValue(ParamIDs::vowelModRate);
    paramPtrs.tractShift     = apvts.getRawParameterValue(ParamIDs::tractShift);
    paramPtrs.softness       = apvts.getRawParameterValue(ParamIDs::softness);
    paramPtrs.effort         = apvts.getRawParameterValue(ParamIDs::effort);
    paramPtrs.breath         = apvts.getRawParameterValue(ParamIDs::breath);
    paramPtrs.whisper        = apvts.getRawParameterValue(ParamIDs::whisper);
    paramPtrs.ensembleSpread = apvts.getRawParameterValue(ParamIDs::ensembleSpread);
    paramPtrs.stageWidth     = apvts.getRawParameterValue(ParamIDs::stageWidth);
    paramPtrs.vibDepth       = apvts.getRawParameterValue(ParamIDs::vibDepth);
    paramPtrs.vibRate        = apvts.getRawParameterValue(ParamIDs::vibRate);
    paramPtrs.vibDelay       = apvts.getRawParameterValue(ParamIDs::vibDelay);
    paramPtrs.attack         = apvts.getRawParameterValue(ParamIDs::attack);
    paramPtrs.decay          = apvts.getRawParameterValue(ParamIDs::decay);
    paramPtrs.sustain        = apvts.getRawParameterValue(ParamIDs::sustain);
    paramPtrs.release        = apvts.getRawParameterValue(ParamIDs::release);
    paramPtrs.legato         = apvts.getRawParameterValue(ParamIDs::legato);
    paramPtrs.glide          = apvts.getRawParameterValue(ParamIDs::glide);
    paramPtrs.spaceMode      = apvts.getRawParameterValue(ParamIDs::spaceMode);
    paramPtrs.reverbSize     = apvts.getRawParameterValue(ParamIDs::reverbSize);
    paramPtrs.reverbDamp     = apvts.getRawParameterValue(ParamIDs::reverbDamp);
    paramPtrs.shimmer        = apvts.getRawParameterValue(ParamIDs::shimmer);
    paramPtrs.reverbMix      = apvts.getRawParameterValue(ParamIDs::reverbMix);
    paramPtrs.dynamics       = apvts.getRawParameterValue(ParamIDs::dynamics);
    paramPtrs.masterVol      = apvts.getRawParameterValue(ParamIDs::masterVol);
}

juce::AudioProcessorValueTreeState::ParameterLayout ChoirXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { ParamIDs::voiceType, 1 }, "Voice Section",
        juce::StringArray { "AUTO SATB", "SOPRANO", "ALTO", "TENOR", "BASS", "BOYS", "SOLO" }, 0));

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { ParamIDs::ensembleSize, 1 }, "Ensemble Size",
        juce::StringArray { "SOLO", "CHAMBER", "SYMPHONIC", "MASSIVE" }, 2));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vowelX, 1 }, "Vowel X",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.50f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vowelY, 1 }, "Vowel Y",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.95f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vowelModDepth, 1 }, "Vowel Mod Depth",
        juce::NormalisableRange<float>(-1.0f, 1.0f, 0.001f), 0.14f));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { ParamIDs::vowelModSource, 1 }, "Vowel Mod Source",
        juce::StringArray { "DYNAMICS", "ENVELOPE", "LFO", "MOD+ENV" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vowelModRate, 1 }, "Vowel Mod Rate",
        juce::NormalisableRange<float>(0.05f, 2.0f, 0.001f, 0.55f), 0.22f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::tractShift, 1 }, "Tract / Gender",
        juce::NormalisableRange<float>(-0.40f, 0.40f, 0.001f), 0.0f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::softness, 1 }, "Softness",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.36f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::effort, 1 }, "Effort",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.64f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::breath, 1 }, "Breath",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.24f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::whisper, 1 }, "Whisper",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.0f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::ensembleSpread, 1 }, "Ensemble Spread",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.56f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::stageWidth, 1 }, "Stage Width",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.82f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vibDepth, 1 }, "Vibrato Depth",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.44f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vibRate, 1 }, "Vibrato Rate",
        juce::NormalisableRange<float>(3.8f, 7.2f, 0.01f), 5.40f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::vibDelay, 1 }, "Vibrato Delay",
        juce::NormalisableRange<float>(0.0f, 1.20f, 0.005f), 0.38f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::attack, 1 }, "Attack",
        juce::NormalisableRange<float>(0.01f, 3.50f, 0.001f, 0.42f), 0.36f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::decay, 1 }, "Decay",
        juce::NormalisableRange<float>(0.05f, 3.50f, 0.001f, 0.45f), 0.70f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::sustain, 1 }, "Sustain",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.90f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::release, 1 }, "Release",
        juce::NormalisableRange<float>(0.05f, 5.00f, 0.001f, 0.45f), 1.15f));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { ParamIDs::legato, 1 }, "Legato", false));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::glide, 1 }, "Glide",
        juce::NormalisableRange<float>(0.01f, 0.60f, 0.001f, 0.55f), 0.08f));

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { ParamIDs::spaceMode, 1 }, "Space Mode",
        juce::StringArray { "CHAMBER", "STAGE", "CATHEDRAL", "ABYSS" }, 2));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::reverbSize, 1 }, "Reverb Size",
        juce::NormalisableRange<float>(0.20f, 1.0f, 0.001f), 0.78f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::reverbDamp, 1 }, "Reverb Damping",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.40f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::shimmer, 1 }, "Shimmer",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.06f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::reverbMix, 1 }, "Reverb Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.46f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::dynamics, 1 }, "Dynamics (CC1)",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.76f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { ParamIDs::masterVol, 1 }, "Master Volume",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.82f));

    return { p.begin(), p.end() };
}

SynthParams ChoirXAudioProcessor::readParamsFromApvts() const noexcept
{
    auto load = [](const std::atomic<float>* ptr, float fallback = 0.0f) noexcept -> float {
        return (ptr != nullptr) ? ptr->load(std::memory_order_relaxed) : fallback;
    };

    SynthParams s;
    s.voiceType = static_cast<VoiceSection>(static_cast<int>(std::lround(load(paramPtrs.voiceType))));
    s.ensembleSizeIdx = std::clamp(static_cast<int>(std::lround(load(paramPtrs.ensembleSize, 2.0f))), 0, 3);

    s.vowelX = load(paramPtrs.vowelX, 0.50f);
    s.vowelY = load(paramPtrs.vowelY, 0.95f);
    s.vowelModDepth = load(paramPtrs.vowelModDepth, 0.14f);
    s.vowelModSource = static_cast<VowelModSource>(static_cast<int>(std::lround(load(paramPtrs.vowelModSource))));
    s.vowelModRate = load(paramPtrs.vowelModRate, 0.22f);

    s.tractShift = load(paramPtrs.tractShift, 0.0f);
    s.softness = load(paramPtrs.softness, 0.36f);
    s.effort = load(paramPtrs.effort, 0.64f);
    s.breath = load(paramPtrs.breath, 0.24f);
    s.whisper = load(paramPtrs.whisper, 0.0f);

    s.ensembleSpread = load(paramPtrs.ensembleSpread, 0.56f);
    s.stageWidth = load(paramPtrs.stageWidth, 0.82f);
    s.vibDepth = load(paramPtrs.vibDepth, 0.44f);
    s.vibRate = load(paramPtrs.vibRate, 5.40f);
    s.vibDelay = load(paramPtrs.vibDelay, 0.38f);

    s.attack = load(paramPtrs.attack, 0.36f);
    s.decay = load(paramPtrs.decay, 0.70f);
    s.sustain = load(paramPtrs.sustain, 0.90f);
    s.release = load(paramPtrs.release, 1.15f);
    s.legato = load(paramPtrs.legato, 0.0f) >= 0.5f;
    s.glide = load(paramPtrs.glide, 0.08f);

    s.spaceMode = static_cast<SpaceMode>(std::clamp(static_cast<int>(std::lround(load(paramPtrs.spaceMode, 2.0f))), 0, 3));
    s.reverbSize = load(paramPtrs.reverbSize, 0.78f);
    s.reverbDamp = load(paramPtrs.reverbDamp, 0.40f);
    s.shimmer = load(paramPtrs.shimmer, 0.06f);
    s.reverbMix = load(paramPtrs.reverbMix, 0.46f);

    s.dynamics = load(paramPtrs.dynamics, 0.76f);
    s.masterVol = load(paramPtrs.masterVol, 0.82f);
    return s;
}

void ChoirXAudioProcessor::handleMidiMessage(const juce::MidiMessage& msg) noexcept
{
    if (msg.isNoteOn())
        synth.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
    else if (msg.isNoteOff())
        synth.noteOff(msg.getNoteNumber());
    else if (msg.isAllSoundOff())
        synth.allSoundOff();
    else if (msg.isAllNotesOff())
        synth.allNotesOff();
    else if (msg.isPitchWheel())
        synth.setPitchBend((static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f);
    else if (msg.isController())
    {
        const int cc = msg.getControllerNumber();
        const float val = static_cast<float>(msg.getControllerValue()) / 127.0f;
        if (cc == 1) // CC1 Mod Wheel -> Film-scoring Dynamics
            synth.setModWheel(val);
        else if (cc == 11) // CC11 Expression
            synth.setExpression(val);
        else if (cc == 64) // Sustain Pedal
            synth.setSustainPedal(msg.getControllerValue() >= 64);
    }
}

void ChoirXAudioProcessor::prepareToPlay(double sampleRate, int)
{
    setLatencySamples(0);
    synth.prepare(sampleRate);
    synth.setParams(readParamsFromApvts());
}

void ChoirXAudioProcessor::releaseResources() {}

bool ChoirXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto& out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::stereo() || out == juce::AudioChannelSet::mono();
}

void ChoirXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

#if !NT_JUCE_IN_PROCESS
    // Drain lock-free SPSC UI keyboard events directly into synth (zero locks, zero heap allocs)
    UiMidiEvent uiEv;
    while (uiMidiQueue.pop(uiEv))
    {
        switch (uiEv.type)
        {
            case UiMidiEvent::Type::NoteOn:
                synth.noteOn(uiEv.note, uiEv.velocity);
                break;
            case UiMidiEvent::Type::NoteOff:
                synth.noteOff(uiEv.note);
                break;
            case UiMidiEvent::Type::SustainPedal:
                synth.setSustainPedal(uiEv.isOn);
                break;
            case UiMidiEvent::Type::AllNotesOff:
                synth.allNotesOff();
                break;
        }
    }

#endif
    synth.setParams(readParamsFromApvts());

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

    if (numChannels == 0 || numSamples == 0)
    {
        for (const auto meta : midiMessages)
            handleMidiMessage(meta.getMessage());
        return;
    }

    auto* outL = buffer.getWritePointer(0);
    auto* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    auto midiIt = midiMessages.cbegin();
    const auto midiEnd = midiMessages.cend();

    for (int i = 0; i < numSamples; ++i)
    {
        while (midiIt != midiEnd && (*midiIt).samplePosition <= i)
        {
            handleMidiMessage((*midiIt).getMessage());
            ++midiIt;
        }

        float sL = 0.0f;
        float sR = 0.0f;
        synth.processSample(sL, sR);

        if (outR != nullptr)
        {
            outL[i] = sL;
            outR[i] = sR;
        }
        else
        {
            outL[i] = 0.5f * (sL + sR);
        }
    }

    // Drain any end-of-block MIDI events with samplePosition >= numSamples
    while (midiIt != midiEnd)
    {
        handleMidiMessage((*midiIt).getMessage());
        ++midiIt;
    }
}

void ChoirXAudioProcessor::applyFactoryPreset(int index)
{
    const auto& presets = getFactoryPresets();
    const int clamped = std::clamp(index, 0, static_cast<int>(presets.size()) - 1);
    currentPresetIndex.store(clamped, std::memory_order_relaxed);

    const auto& pr = presets[static_cast<size_t>(clamped)].params;
    synth.requestClearModWheelOverride();

    setParamValue(apvts, ParamIDs::voiceType, static_cast<float>(static_cast<int>(pr.voiceType)));
    setParamValue(apvts, ParamIDs::ensembleSize, static_cast<float>(pr.ensembleSizeIdx));

    setParamValue(apvts, ParamIDs::vowelX, pr.vowelX);
    setParamValue(apvts, ParamIDs::vowelY, pr.vowelY);
    setParamValue(apvts, ParamIDs::vowelModDepth, pr.vowelModDepth);
    setParamValue(apvts, ParamIDs::vowelModSource, static_cast<float>(static_cast<int>(pr.vowelModSource)));
    setParamValue(apvts, ParamIDs::vowelModRate, pr.vowelModRate);

    setParamValue(apvts, ParamIDs::tractShift, pr.tractShift);
    setParamValue(apvts, ParamIDs::softness, pr.softness);
    setParamValue(apvts, ParamIDs::effort, pr.effort);
    setParamValue(apvts, ParamIDs::breath, pr.breath);
    setParamValue(apvts, ParamIDs::whisper, pr.whisper);

    setParamValue(apvts, ParamIDs::ensembleSpread, pr.ensembleSpread);
    setParamValue(apvts, ParamIDs::stageWidth, pr.stageWidth);
    setParamValue(apvts, ParamIDs::vibDepth, pr.vibDepth);
    setParamValue(apvts, ParamIDs::vibRate, pr.vibRate);
    setParamValue(apvts, ParamIDs::vibDelay, pr.vibDelay);

    setParamValue(apvts, ParamIDs::attack, pr.attack);
    setParamValue(apvts, ParamIDs::decay, pr.decay);
    setParamValue(apvts, ParamIDs::sustain, pr.sustain);
    setParamValue(apvts, ParamIDs::release, pr.release);
    setParamValue(apvts, ParamIDs::legato, pr.legato ? 1.0f : 0.0f);
    setParamValue(apvts, ParamIDs::glide, pr.glide);

    setParamValue(apvts, ParamIDs::spaceMode, static_cast<float>(static_cast<int>(pr.spaceMode)));
    setParamValue(apvts, ParamIDs::reverbSize, pr.reverbSize);
    setParamValue(apvts, ParamIDs::reverbDamp, pr.reverbDamp);
    setParamValue(apvts, ParamIDs::shimmer, pr.shimmer);
    setParamValue(apvts, ParamIDs::reverbMix, pr.reverbMix);

    setParamValue(apvts, ParamIDs::dynamics, pr.dynamics);
    setParamValue(apvts, ParamIDs::masterVol, pr.masterVol);
}

void ChoirXAudioProcessor::setCurrentProgram(int index)
{
    applyFactoryPreset(index);
}

const juce::String ChoirXAudioProcessor::getProgramName(int index)
{
    const auto& presets = getFactoryPresets();
    const int clamped = std::clamp(index, 0, static_cast<int>(presets.size()) - 1);
    const auto& p = presets[static_cast<size_t>(clamped)];
    return juce::String(p.number) + " " + p.name;
}

void ChoirXAudioProcessor::pushUiNoteOn(int midiNote, float velocity)
{
    uiMidiQueue.push({ UiMidiEvent::Type::NoteOn, midiNote, velocity, true });
}

void ChoirXAudioProcessor::pushUiNoteOff(int midiNote)
{
    uiMidiQueue.push({ UiMidiEvent::Type::NoteOff, midiNote, 0.0f, false });
}

void ChoirXAudioProcessor::pushUiSustainPedal(bool down)
{
    uiMidiQueue.push({ UiMidiEvent::Type::SustainPedal, 0, 0.0f, down });
}

void ChoirXAudioProcessor::pushUiAllNotesOff()
{
    uiMidiQueue.push({ UiMidiEvent::Type::AllNotesOff, 0, 0.0f, false });
}

void ChoirXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("presetIndex", currentPresetIndex.load(std::memory_order_relaxed), nullptr);
    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void ChoirXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            const int schemaVersion = static_cast<int>(tree.getProperty("schemaVersion", 1));
            (void) schemaVersion;
            const int pIdx = static_cast<int>(tree.getProperty("presetIndex", 0));
            currentPresetIndex.store(std::clamp(pIdx, 0, static_cast<int>(getFactoryPresets().size()) - 1),
                                     std::memory_order_relaxed);
            synth.requestClearModWheelOverride();
            apvts.replaceState(tree);
        }
    }
}

juce::AudioProcessorEditor* ChoirXAudioProcessor::createEditor()
{
    return new ChoirXAudioProcessorEditor(*this);
}

} // namespace choirx

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new choirx::ChoirXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_choirx(juce::AudioProcessor& processor) {
    return static_cast<choirx::ChoirXAudioProcessor&>(processor).getApvts();
}
