#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace worldx
{

juce::AudioProcessorValueTreeState::ParameterLayout WorldXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{param::instrument, 1}, "Instrument",
        juce::StringArray{"Duduk", "Shakuhachi", "Erhu", "Oud", "Koto / Sitar", "Cimbalom"}, 0));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{param::scale, 1}, "Scale",
        juce::StringArray{
            "12-TET (Concert)",
            "Hijaz (Phrygian Dom)",
            "Bayati (Quarter-Tone)",
            "Hirajoshi (Japanese)",
            "In-Sen (Shakuhachi)",
            "Bhairav (Raga)",
            "Dorian Desert"
        }, 6));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{param::rootNote, 1}, "Root Note",
        juce::StringArray{"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"}, 2));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{param::spaceType, 1}, "Acoustic Space",
        juce::StringArray{"Chamber", "Temple", "Canyon"}, 2));

    auto normRange = juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f);

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::expression, 1}, "Expression", normRange, 0.80f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::exciter, 1}, "Exciter", normRange, 0.52f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::bodyRes, 1}, "Body Resonance", normRange, 0.80f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::jawari, 1}, "Jawari / Chiff", normRange, 0.40f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::vibratoDepth, 1}, "Vibrato Depth", normRange, 0.52f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::vibratoRate, 1}, "Vibrato Rate",
        juce::NormalisableRange<float>(1.5f, 8.5f, 0.01f), 4.5f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::glideSec, 1}, "Glide",
        juce::NormalisableRange<float>(0.0f, 0.35f, 0.001f, 0.65f), 0.09f));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{param::legatoMode, 1}, "Legato Mode", true));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::sympathetic, 1}, "Sympathetic", normRange, 0.25f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::droneLevel, 1}, "Drone Level", normRange, 0.32f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::reverbMix, 1}, "Reverb Mix", normRange, 0.52f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::reverbDecay, 1}, "Reverb Decay", normRange, 0.76f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::echoMix, 1}, "Echo Mix", normRange, 0.20f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::echoTime, 1}, "Echo Time",
        juce::NormalisableRange<float>(0.12f, 0.85f, 0.001f), 0.42f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::echoFeedback, 1}, "Echo Feedback",
        juce::NormalisableRange<float>(0.0f, 0.75f, 0.001f), 0.34f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{param::masterGainDb, 1}, "Master Gain",
        juce::NormalisableRange<float>(-18.0f, 6.0f, 0.1f), 0.0f));

    return {params.begin(), params.end()};
}

WorldXAudioProcessor::WorldXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "WORLDX_STATE", createParameterLayout())
{
    applyFactoryPreset(0);
}

void WorldXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    engine.prepare(sampleRate);
    engine.setParams(readCurrentParams());
}

void WorldXAudioProcessor::releaseResources()
{
    engine.reset();
}

bool WorldXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto& mainOut = layouts.getMainOutputChannelSet();
    return mainOut == juce::AudioChannelSet::mono() || mainOut == juce::AudioChannelSet::stereo();
}

SynthParams WorldXAudioProcessor::readCurrentParams() const noexcept
{
    SynthParams p;
    auto getF = [this](const char* id) -> float
    {
        if (auto* v = apvts.getRawParameterValue(id))
            return v->load();
        return 0.0f;
    };

    p.instrument   = static_cast<InstrumentType>(static_cast<int>(std::round(getF(param::instrument))));
    p.scale        = static_cast<dsp::ScaleType>(static_cast<int>(std::round(getF(param::scale))));
    p.rootNote     = static_cast<int>(std::round(getF(param::rootNote)));
    p.spaceType    = static_cast<dsp::SpaceType>(static_cast<int>(std::round(getF(param::spaceType))));
    p.expression   = getF(param::expression);
    p.exciter      = getF(param::exciter);
    p.bodyRes      = getF(param::bodyRes);
    p.jawari       = getF(param::jawari);
    p.vibratoDepth = getF(param::vibratoDepth);
    p.vibratoRate  = getF(param::vibratoRate);
    p.glideSec     = getF(param::glideSec);
    p.legatoMode   = getF(param::legatoMode) >= 0.5f;
    p.sympathetic  = getF(param::sympathetic);
    p.droneLevel   = getF(param::droneLevel);
    p.reverbMix    = getF(param::reverbMix);
    p.reverbDecay  = getF(param::reverbDecay);
    p.echoMix      = getF(param::echoMix);
    p.echoTime     = getF(param::echoTime);
    p.echoFeedback = getF(param::echoFeedback);
    p.masterGainDb = getF(param::masterGainDb);
    return p;
}

void WorldXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

#if !NT_JUCE_IN_PROCESS
    keyboardState.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif
    engine.setParams(readCurrentParams());

    auto* outL = buffer.getWritePointer(0);
    auto* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    auto midiIt = midiMessages.cbegin();
    const auto midiEnd = midiMessages.cend();

    for (int sample = 0; sample < numSamples; ++sample)
    {
        while (midiIt != midiEnd && (*midiIt).samplePosition <= sample)
        {
            const auto msg = (*midiIt).getMessage();
            if (msg.isNoteOn())
                engine.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
            else if (msg.isNoteOff())
                engine.noteOff(msg.getNoteNumber());
            else if (msg.isController())
            {
                if (msg.getControllerNumber() == 1)
                    engine.setModWheel(static_cast<float>(msg.getControllerValue()) / 127.0f);
                else if (msg.getControllerNumber() == 64)
                    engine.setSustainPedal(msg.getControllerValue() >= 64);
            }
            else if (msg.isPitchWheel())
            {
                const float bendNorm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
                engine.setPitchBend(bendNorm * 2.0f); // ±2 semitones expressive world pitch bend
            }
            else if (msg.isAllNotesOff() || msg.isAllSoundOff())
            {
                engine.reset();
            }
            ++midiIt;
        }

        float l = 0.0f, r = 0.0f;
        engine.processSample(l, r);
        outL[sample] = l;
        if (outR != nullptr)
            outR[sample] = r;
    }

#if !NT_JUCE_IN_PROCESS
    const auto snap = engine.captureSnapshot();
    const juce::SpinLock::ScopedTryLockType lock(snapshotLock);
    if (lock.isLocked())
        latestSnapshot = snap;
#endif
}

void WorldXAudioProcessor::setCurrentProgram(int index)
{
    applyFactoryPreset(index);
}

const juce::String WorldXAudioProcessor::getProgramName(int index)
{
    const auto& presets = getFactoryPresets();
    const int clamped = std::clamp(index, 0, kNumFactoryPresets - 1);
    return presets[static_cast<size_t>(clamped)].name;
}

void WorldXAudioProcessor::applyFactoryPreset(int index)
{
    const auto& presets = getFactoryPresets();
    const int clamped = std::clamp(index, 0, kNumFactoryPresets - 1);
    currentPresetIndex.store(clamped);

    const auto& p = presets[static_cast<size_t>(clamped)].params;

    auto setParam = [this](const char* id, float plainVal)
    {
        if (auto* paramObj = apvts.getParameter(id))
            paramObj->setValueNotifyingHost(paramObj->convertTo0to1(plainVal));
    };

    setParam(param::instrument,   static_cast<float>(static_cast<int>(p.instrument)));
    setParam(param::scale,        static_cast<float>(static_cast<int>(p.scale)));
    setParam(param::rootNote,     static_cast<float>(p.rootNote));
    setParam(param::spaceType,    static_cast<float>(static_cast<int>(p.spaceType)));
    setParam(param::expression,   p.expression);
    setParam(param::exciter,      p.exciter);
    setParam(param::bodyRes,      p.bodyRes);
    setParam(param::jawari,       p.jawari);
    setParam(param::vibratoDepth, p.vibratoDepth);
    setParam(param::vibratoRate,  p.vibratoRate);
    setParam(param::glideSec,     p.glideSec);
    setParam(param::legatoMode,   p.legatoMode ? 1.0f : 0.0f);
    setParam(param::sympathetic,  p.sympathetic);
    setParam(param::droneLevel,   p.droneLevel);
    setParam(param::reverbMix,    p.reverbMix);
    setParam(param::reverbDecay,  p.reverbDecay);
    setParam(param::echoMix,      p.echoMix);
    setParam(param::echoTime,     p.echoTime);
    setParam(param::echoFeedback, p.echoFeedback);
    setParam(param::masterGainDb, p.masterGainDb);
}

void WorldXAudioProcessor::triggerUiNoteOn(int midiNote, float velocity)
{
    keyboardState.noteOn(1, midiNote, velocity);
}

void WorldXAudioProcessor::triggerUiNoteOff(int midiNote)
{
    keyboardState.noteOff(1, midiNote, 0.0f);
}

VisualizerSnapshot WorldXAudioProcessor::getVisualizerSnapshot() const
{
    const juce::SpinLock::ScopedLockType lock(snapshotLock);
    return latestSnapshot;
}

void WorldXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("presetIndex", currentPresetIndex.load(), nullptr);
    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void WorldXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            currentPresetIndex.store(static_cast<int>(tree.getProperty("presetIndex", 0)));
            apvts.replaceState(tree);
        }
    }
}

juce::AudioProcessorEditor* WorldXAudioProcessor::createEditor()
{
    return new WorldXAudioProcessorEditor(*this);
}

} // namespace worldx

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new worldx::WorldXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_worldx(juce::AudioProcessor& processor) {
    return static_cast<worldx::WorldXAudioProcessor&>(processor).getAPVTS();
}
