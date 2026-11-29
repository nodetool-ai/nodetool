#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace moogx {

MoogXAudioProcessor::MoogXAudioProcessor()
    : AudioProcessor(BusesProperties()
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "MOOGX_STATE", createParameterLayout())
{
    applyFactoryPreset(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout MoogXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    auto addFloat = [&](const char* id, const char* name, float minV, float maxV, float defV, float skew = 1.0f, const char* suffix = "") {
        juce::NormalisableRange<float> range(minV, maxV, 0.0f, skew);
        auto attrs = juce::AudioParameterFloatAttributes().withLabel(suffix);
        params.push_back(std::make_unique<juce::AudioParameterFloat>(juce::ParameterID(id, 1), name, range, defV, attrs));
    };

    auto addBool = [&](const char* id, const char* name, bool defV) {
        params.push_back(std::make_unique<juce::AudioParameterBool>(juce::ParameterID(id, 1), name, defV));
    };

    auto addChoice = [&](const char* id, const char* name, const juce::StringArray& choices, int defIdx) {
        params.push_back(std::make_unique<juce::AudioParameterChoice>(juce::ParameterID(id, 1), name, choices, defIdx));
    };

    const juce::StringArray rangeChoices { "LO", "32'", "16'", "8'", "4'", "2'" };
    const juce::StringArray wave12Choices { "Triangle", "Sharktooth", "Sawtooth", "Square", "Wide Pulse", "Narrow Pulse" };
    const juce::StringArray wave3Choices  { "Triangle", "Rev Saw", "Sawtooth", "Square", "Wide Pulse", "Narrow Pulse" };

    // Controllers
    addFloat(paramId::masterTune,   "Tune",         -2.0f,  2.0f,   0.0f,  1.0f, " st");
    addFloat(paramId::glideTime,    "Glide",         0.0f,  1.0f,   0.20f, 1.0f);
    addBool (paramId::glideOn,      "Glide Switch",  false);
    addBool (paramId::decaySwitchOn,"Decay Switch",  true);
    addFloat(paramId::modMix,       "Mod Mix",       0.0f,  1.0f,   0.0f,  1.0f);
    addFloat(paramId::modWheel,     "Mod Wheel",     0.0f,  1.0f,   0.0f,  1.0f);
    addBool (paramId::oscModOn,     "Osc Mod",       false);
    addBool (paramId::filterModOn,  "Filter Mod",    false);
    addFloat(paramId::lfoRate,      "LFO Rate",      0.1f,  25.0f,  5.2f,  0.35f, " Hz");
    addBool (paramId::modAltSource, "Mod Alt Noise", false);
    addFloat(paramId::analogDrift,  "Analog Drift",  0.0f,  1.0f,   0.12f, 1.0f);

    // Oscillator Bank
    addChoice(paramId::osc1Range,   "Osc 1 Range",   rangeChoices, 3);
    addChoice(paramId::osc1Wave,    "Osc 1 Wave",    wave12Choices, 2);
    addChoice(paramId::osc2Range,   "Osc 2 Range",   rangeChoices, 3);
    addFloat (paramId::osc2Freq,    "Osc 2 Freq",   -7.0f,  7.0f,   0.08f, 1.0f, " st");
    addChoice(paramId::osc2Wave,    "Osc 2 Wave",    wave12Choices, 2);
    addChoice(paramId::osc3Range,   "Osc 3 Range",   rangeChoices, 2);
    addFloat (paramId::osc3Freq,    "Osc 3 Freq",   -7.0f,  7.0f,  -0.08f, 1.0f, " st");
    addChoice(paramId::osc3Wave,    "Osc 3 Wave",    wave3Choices,  2);
    addBool  (paramId::osc3KbdCtrl, "Osc 3 Control", true);

    // CP3 Mixer
    addFloat(paramId::mixOsc1Vol,     "Osc 1 Vol",     0.0f, 1.0f, 0.80f);
    addBool (paramId::mixOsc1On,      "Osc 1 On",      true);
    addFloat(paramId::mixOsc2Vol,     "Osc 2 Vol",     0.0f, 1.0f, 0.75f);
    addBool (paramId::mixOsc2On,      "Osc 2 On",      true);
    addFloat(paramId::mixOsc3Vol,     "Osc 3 Vol",     0.0f, 1.0f, 0.65f);
    addBool (paramId::mixOsc3On,      "Osc 3 On",      true);
    addFloat(paramId::mixNoiseVol,    "Noise Vol",     0.0f, 1.0f, 0.0f);
    addBool (paramId::mixNoiseOn,     "Noise On",      false);
    addBool (paramId::noisePink,      "Noise Pink",    true);
    addFloat(paramId::mixOverloadVol, "Overload Vol",  0.0f, 1.0f, 0.25f);
    addBool (paramId::mixOverloadOn,  "Overload On",   false);

    // Modifiers (Filter + Contours)
    addFloat(paramId::filterCutoff,   "Cutoff Freq",   20.0f, 18000.0f, 1200.0f, 0.26f, " Hz");
    addFloat(paramId::filterEmphasis, "Emphasis",      0.0f,  1.0f,     0.32f);
    addFloat(paramId::filterContour,  "Contour Amt",   0.0f,  1.0f,     0.48f);
    addBool (paramId::filterKbd1,     "Kbd Ctrl 1",    true);
    addBool (paramId::filterKbd2,     "Kbd Ctrl 2",    false);
    addBool (paramId::filterBassComp, "Bass Comp",     true);

    addFloat(paramId::fEnvAttack,     "Filter Attack", 0.001f, 6.0f, 0.005f, 0.28f, " s");
    addFloat(paramId::fEnvDecay,      "Filter Decay",  0.005f, 8.0f, 0.45f,  0.28f, " s");
    addFloat(paramId::fEnvSustain,    "Filter Sustain",0.0f,   1.0f, 0.28f);

    addFloat(paramId::aEnvAttack,     "Loudness Attack",  0.001f, 6.0f, 0.004f, 0.28f, " s");
    addFloat(paramId::aEnvDecay,      "Loudness Decay",   0.005f, 8.0f, 0.50f,  0.28f, " s");
    addFloat(paramId::aEnvSustain,    "Loudness Sustain", 0.0f,   1.0f, 0.85f);

    // Output & Voice Utility
    addFloat (paramId::mainVolume,    "Main Volume",   0.0f, 1.0f, 0.78f);
    addBool  (paramId::a440On,        "A-440",         false);
    addChoice(paramId::voiceMode,     "Voice Mode",    { "MONO", "POLY 4", "PARA 3" }, 0);
    addChoice(paramId::notePriority,  "Note Priority", { "LOW", "LAST", "HIGH" }, 0);
    addChoice(paramId::retriggerMode, "Retrigger",     { "SINGLE", "MULTI" }, 0);

    // Subtle Studio Companion FX
    addFloat(paramId::delayMix,       "Delay Mix",     0.0f,  1.0f,  0.0f);
    addFloat(paramId::delayTime,      "Delay Time",    0.06f, 0.90f, 0.35f, 0.7f, " s");
    addFloat(paramId::delayFeedback,  "Delay Feedback",0.0f,  0.75f, 0.36f);
    addFloat(paramId::reverbMix,      "Reverb Mix",    0.0f,  1.0f,  0.0f);

    return { params.begin(), params.end() };
}

void MoogXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    sampleRate_ = std::max(8000.0, sampleRate);
    synth_.prepare(sampleRate_);
    uiMidiCollector_.reset(sampleRate_);
    synth_.setParams(readParamsFromApvts());
}

void MoogXAudioProcessor::releaseResources()
{
    synth_.allNotesOff();
}

bool MoogXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto& outSet = layouts.getMainOutputChannelSet();
    return outSet == juce::AudioChannelSet::mono() || outSet == juce::AudioChannelSet::stereo();
}

SynthParams MoogXAudioProcessor::readParamsFromApvts() const noexcept
{
    auto getF = [&](const char* id) noexcept -> float {
        if (auto* p = apvts_.getRawParameterValue(id))
            return p->load(std::memory_order_relaxed);
        return 0.0f;
    };
    auto getB = [&](const char* id) noexcept -> bool {
        return getF(id) >= 0.5f;
    };
    auto getI = [&](const char* id) noexcept -> int {
        return static_cast<int>(std::lround(getF(id)));
    };

    SynthParams s;
    s.masterTune     = getF(paramId::masterTune);
    s.glideTime      = getF(paramId::glideTime);
    s.glideOn        = getB(paramId::glideOn);
    s.decaySwitchOn  = getB(paramId::decaySwitchOn);
    s.modMix         = getF(paramId::modMix);
    s.modWheel       = getF(paramId::modWheel);
    s.oscModOn       = getB(paramId::oscModOn);
    s.filterModOn    = getB(paramId::filterModOn);
    s.lfoRate        = getF(paramId::lfoRate);
    s.modAltNoise    = getB(paramId::modAltSource);
    s.analogDrift    = getF(paramId::analogDrift);

    s.osc1Range      = getI(paramId::osc1Range);
    s.osc1Wave       = getI(paramId::osc1Wave);
    s.osc2Range      = getI(paramId::osc2Range);
    s.osc2Freq       = getF(paramId::osc2Freq);
    s.osc2Wave       = getI(paramId::osc2Wave);
    s.osc3Range      = getI(paramId::osc3Range);
    s.osc3Freq       = getF(paramId::osc3Freq);
    s.osc3Wave       = getI(paramId::osc3Wave);
    s.osc3KbdCtrl    = getB(paramId::osc3KbdCtrl);

    s.mixOsc1Vol     = getF(paramId::mixOsc1Vol);
    s.mixOsc1On      = getB(paramId::mixOsc1On);
    s.mixOsc2Vol     = getF(paramId::mixOsc2Vol);
    s.mixOsc2On      = getB(paramId::mixOsc2On);
    s.mixOsc3Vol     = getF(paramId::mixOsc3Vol);
    s.mixOsc3On      = getB(paramId::mixOsc3On);
    s.mixNoiseVol    = getF(paramId::mixNoiseVol);
    s.mixNoiseOn     = getB(paramId::mixNoiseOn);
    s.noisePink      = getB(paramId::noisePink);
    s.mixOverloadVol = getF(paramId::mixOverloadVol);
    s.mixOverloadOn  = getB(paramId::mixOverloadOn);

    s.filterCutoff   = getF(paramId::filterCutoff);
    s.filterEmphasis = getF(paramId::filterEmphasis);
    s.filterContour  = getF(paramId::filterContour);
    s.filterKbd1     = getB(paramId::filterKbd1);
    s.filterKbd2     = getB(paramId::filterKbd2);
    s.filterBassComp = getB(paramId::filterBassComp);

    s.fEnvAttack     = getF(paramId::fEnvAttack);
    s.fEnvDecay      = getF(paramId::fEnvDecay);
    s.fEnvSustain    = getF(paramId::fEnvSustain);

    s.aEnvAttack     = getF(paramId::aEnvAttack);
    s.aEnvDecay      = getF(paramId::aEnvDecay);
    s.aEnvSustain    = getF(paramId::aEnvSustain);

    s.mainVolume     = getF(paramId::mainVolume);
    s.a440On         = getB(paramId::a440On);
    s.voiceMode      = getI(paramId::voiceMode);
    s.notePriority   = getI(paramId::notePriority);
    s.multiRetrigger = (getI(paramId::retriggerMode) == 1);

    s.delayMix       = getF(paramId::delayMix);
    s.delayTime      = getF(paramId::delayTime);
    s.delayFeedback  = getF(paramId::delayFeedback);
    s.reverbMix      = getF(paramId::reverbMix);
    return s;
}

void MoogXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

    // Merge interactive UI keyboard events into incoming MIDI buffer
#if !NT_JUCE_IN_PROCESS
    uiMidiCollector_.removeNextBlockOfMessages(midiMessages, numSamples);
#endif

    synth_.setParams(readParamsFromApvts());
    synth_.setPitchBend(static_cast<double>(pitchBendNorm_.load(std::memory_order_relaxed)), 2.0);

    float* outL = buffer.getWritePointer(0);
    float* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    int samplePos = 0;
    for (const auto metadata : midiMessages)
    {
        const int eventSample = std::clamp(metadata.samplePosition, 0, numSamples);
        while (samplePos < eventSample)
        {
            float l = 0.0f, r = 0.0f;
            synth_.processSample(l, r);
            outL[samplePos] = l;
            if (outR != nullptr) outR[samplePos] = r;
            ++samplePos;
        }

        const auto msg = metadata.getMessage();
        if (msg.isNoteOn())
        {
            synth_.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
        }
        else if (msg.isNoteOff())
        {
            synth_.noteOff(msg.getNoteNumber());
        }
        else if (msg.isAllNotesOff() || msg.isAllSoundOff())
        {
            synth_.allNotesOff();
        }
        else if (msg.isPitchWheel())
        {
            const float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            pitchBendNorm_.store(dsp::clampf(norm, -1.0f, 1.0f), std::memory_order_relaxed);
            synth_.setPitchBend(static_cast<double>(norm), 2.0);
        }
        else if (msg.isController() && msg.getControllerNumber() == 1)
        {
            // Mod Wheel CC#1 updates APVTS modWheel parameter seamlessly
            const float mw = static_cast<float>(msg.getControllerValue()) / 127.0f;
            if (auto* p = apvts_.getParameter(paramId::modWheel))
                p->setValueNotifyingHost(mw);
            synth_.setParams(readParamsFromApvts());
        }
    }

    while (samplePos < numSamples)
    {
        float l = 0.0f, r = 0.0f;
        synth_.processSample(l, r);
        outL[samplePos] = l;
        if (outR != nullptr) outR[samplePos] = r;
        ++samplePos;
    }
}

void MoogXAudioProcessor::injectUiNoteOn(int midiNote, float velocity)
{
    auto msg = juce::MidiMessage::noteOn(1, midiNote, velocity);
    msg.setTimeStamp(juce::Time::getMillisecondCounterHiRes() * 0.001);
    uiMidiCollector_.addMessageToQueue(msg);
}

void MoogXAudioProcessor::injectUiNoteOff(int midiNote)
{
    auto msg = juce::MidiMessage::noteOff(1, midiNote);
    msg.setTimeStamp(juce::Time::getMillisecondCounterHiRes() * 0.001);
    uiMidiCollector_.addMessageToQueue(msg);
}

void MoogXAudioProcessor::setUiPitchBend(float normalizedMinus1To1)
{
    pitchBendNorm_.store(dsp::clampf(normalizedMinus1To1, -1.0f, 1.0f), std::memory_order_relaxed);
}

int MoogXAudioProcessor::getNumPrograms()
{
    return static_cast<int>(getFactoryPresets().size());
}

int MoogXAudioProcessor::getCurrentProgram()
{
    return currentPreset_.load(std::memory_order_relaxed);
}

void MoogXAudioProcessor::setCurrentProgram(int index)
{
    applyFactoryPreset(index);
}

const juce::String MoogXAudioProcessor::getProgramName(int index)
{
    const auto& presets = getFactoryPresets();
    if (index >= 0 && index < static_cast<int>(presets.size()))
        return presets[static_cast<size_t>(index)].name;
    return {};
}

void MoogXAudioProcessor::setParamValue(const char* id, float plainValue)
{
    if (auto* param = apvts_.getParameter(id))
        param->setValueNotifyingHost(param->convertTo0to1(plainValue));
}

void MoogXAudioProcessor::applyFactoryPreset(int index)
{
    const auto& presets = getFactoryPresets();
    if (presets.empty())
        return;

    const int safeIdx = std::clamp(index, 0, static_cast<int>(presets.size()) - 1);
    currentPreset_.store(safeIdx, std::memory_order_relaxed);
    const auto& p = presets[static_cast<size_t>(safeIdx)].params;

    setParamValue(paramId::masterTune,     p.masterTune);
    setParamValue(paramId::glideTime,      p.glideTime);
    setParamValue(paramId::glideOn,        p.glideOn ? 1.0f : 0.0f);
    setParamValue(paramId::decaySwitchOn,  p.decaySwitchOn ? 1.0f : 0.0f);
    setParamValue(paramId::modMix,         p.modMix);
    setParamValue(paramId::modWheel,       p.modWheel);
    setParamValue(paramId::oscModOn,       p.oscModOn ? 1.0f : 0.0f);
    setParamValue(paramId::filterModOn,    p.filterModOn ? 1.0f : 0.0f);
    setParamValue(paramId::lfoRate,        p.lfoRate);
    setParamValue(paramId::modAltSource,   p.modAltNoise ? 1.0f : 0.0f);
    setParamValue(paramId::analogDrift,    p.analogDrift);

    setParamValue(paramId::osc1Range,      static_cast<float>(p.osc1Range));
    setParamValue(paramId::osc1Wave,       static_cast<float>(p.osc1Wave));
    setParamValue(paramId::osc2Range,      static_cast<float>(p.osc2Range));
    setParamValue(paramId::osc2Freq,       p.osc2Freq);
    setParamValue(paramId::osc2Wave,       static_cast<float>(p.osc2Wave));
    setParamValue(paramId::osc3Range,      static_cast<float>(p.osc3Range));
    setParamValue(paramId::osc3Freq,       p.osc3Freq);
    setParamValue(paramId::osc3Wave,       static_cast<float>(p.osc3Wave));
    setParamValue(paramId::osc3KbdCtrl,    p.osc3KbdCtrl ? 1.0f : 0.0f);

    setParamValue(paramId::mixOsc1Vol,     p.mixOsc1Vol);
    setParamValue(paramId::mixOsc1On,      p.mixOsc1On ? 1.0f : 0.0f);
    setParamValue(paramId::mixOsc2Vol,     p.mixOsc2Vol);
    setParamValue(paramId::mixOsc2On,      p.mixOsc2On ? 1.0f : 0.0f);
    setParamValue(paramId::mixOsc3Vol,     p.mixOsc3Vol);
    setParamValue(paramId::mixOsc3On,      p.mixOsc3On ? 1.0f : 0.0f);
    setParamValue(paramId::mixNoiseVol,    p.mixNoiseVol);
    setParamValue(paramId::mixNoiseOn,     p.mixNoiseOn ? 1.0f : 0.0f);
    setParamValue(paramId::noisePink,      p.noisePink ? 1.0f : 0.0f);
    setParamValue(paramId::mixOverloadVol, p.mixOverloadVol);
    setParamValue(paramId::mixOverloadOn,  p.mixOverloadOn ? 1.0f : 0.0f);

    setParamValue(paramId::filterCutoff,   p.filterCutoff);
    setParamValue(paramId::filterEmphasis, p.filterEmphasis);
    setParamValue(paramId::filterContour,  p.filterContour);
    setParamValue(paramId::filterKbd1,     p.filterKbd1 ? 1.0f : 0.0f);
    setParamValue(paramId::filterKbd2,     p.filterKbd2 ? 1.0f : 0.0f);
    setParamValue(paramId::filterBassComp, p.filterBassComp ? 1.0f : 0.0f);

    setParamValue(paramId::fEnvAttack,     p.fEnvAttack);
    setParamValue(paramId::fEnvDecay,      p.fEnvDecay);
    setParamValue(paramId::fEnvSustain,    p.fEnvSustain);

    setParamValue(paramId::aEnvAttack,     p.aEnvAttack);
    setParamValue(paramId::aEnvDecay,      p.aEnvDecay);
    setParamValue(paramId::aEnvSustain,    p.aEnvSustain);

    setParamValue(paramId::mainVolume,     p.mainVolume);
    setParamValue(paramId::a440On,         p.a440On ? 1.0f : 0.0f);
    setParamValue(paramId::voiceMode,      static_cast<float>(p.voiceMode));
    setParamValue(paramId::notePriority,   static_cast<float>(p.notePriority));
    setParamValue(paramId::retriggerMode,  p.multiRetrigger ? 1.0f : 0.0f);

    setParamValue(paramId::delayMix,       p.delayMix);
    setParamValue(paramId::delayTime,      p.delayTime);
    setParamValue(paramId::delayFeedback,  p.delayFeedback);
    setParamValue(paramId::reverbMix,      p.reverbMix);

    synth_.setParams(readParamsFromApvts());
}

void MoogXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts_.copyState();
    state.setProperty("presetIndex", currentPreset_.load(std::memory_order_relaxed), nullptr);
    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void MoogXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts_.state.getType()))
        {
            auto vt = juce::ValueTree::fromXml(*xml);
            currentPreset_.store(static_cast<int>(vt.getProperty("presetIndex", 0)), std::memory_order_relaxed);
            apvts_.replaceState(vt);
            synth_.setParams(readParamsFromApvts());
        }
    }
}

juce::AudioProcessorEditor* MoogXAudioProcessor::createEditor()
{
    return new MoogXAudioProcessorEditor(*this);
}

} // namespace moogx

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new moogx::MoogXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_moogx(juce::AudioProcessor& processor) {
    return static_cast<moogx::MoogXAudioProcessor&>(processor).getApvts();
}
