#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace {

void setNormalizedParam(juce::AudioProcessorValueTreeState& apvts, const char* id, float plainValue) {
    if (auto* p = apvts.getParameter(id)) {
        p->setValueNotifyingHost(p->convertTo0to1(plainValue));
    }
}

} // namespace

DreadXAudioProcessor::DreadXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "DREADX_STATE", createParameterLayout()) {
    setCurrentProgram(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout DreadXAudioProcessor::createParameterLayout() {
    using namespace dreadx;
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    juce::StringArray modeChoices;
    for (const char* name : kEngineModeNames) modeChoices.add(name);
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::mode, 1 }, "Engine Mode", modeChoices, 0));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::dread, 1 }, "Dread Macro",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.42f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIds::droneHold, 1 }, "Drone Hold", false));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::layerMetal, 1 }, "Metal / Bow",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.92f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::layerDrone, 1 }, "Drone / Sub",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.44f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::layerTexture, 1 }, "Texture",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.32f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::bowPressure, 1 }, "Bow Pressure",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.62f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::sloshWarp, 1 }, "Slosh / Warp",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.78f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::dissonance, 1 }, "Dissonance",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.48f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::metallicDecay, 1 }, "Metallic Decay",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.78f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::tapeCorrupt, 1 }, "Tape Corrupt",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.24f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::abyssSize, 1 }, "Abyss Size",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.76f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ghostShift, 1 }, "Ghost Shift",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.52f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::fxMix, 1 }, "FX Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.50f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIds::abyssFreeze, 1 }, "Abyss Freeze", false));

    juce::StringArray texChoices;
    for (const char* name : kTextureTypeNames) texChoices.add(name);
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::textureType, 1 }, "Texture Type", texChoices, 0));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::attack, 1 }, "Attack",
        juce::NormalisableRange<float>(0.005f, 4.0f, 0.001f, 0.42f), 0.22f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::masterGain, 1 }, "Master Gain",
        juce::NormalisableRange<float>(0.0f, 1.5f, 0.001f), 0.88f));

    return { params.begin(), params.end() };
}

dreadx::DreadParams DreadXAudioProcessor::readCurrentParams() const noexcept {
    using namespace dreadx;
    DreadParams p;
    auto raw = [this](const char* id) noexcept -> float {
        auto* v = apvts.getRawParameterValue(id);
        return v ? v->load(std::memory_order_relaxed) : 0.0f;
    };

    p.mode          = static_cast<int>(std::lround(raw(ParamIds::mode)));
    p.dread         = raw(ParamIds::dread);
    p.droneHold     = raw(ParamIds::droneHold) > 0.5f;
    p.layerMetal    = raw(ParamIds::layerMetal);
    p.layerDrone    = raw(ParamIds::layerDrone);
    p.layerTexture  = raw(ParamIds::layerTexture);
    p.bowPressure   = raw(ParamIds::bowPressure);
    p.sloshWarp     = raw(ParamIds::sloshWarp);
    p.dissonance    = raw(ParamIds::dissonance);
    p.metallicDecay = raw(ParamIds::metallicDecay);
    p.tapeCorrupt   = raw(ParamIds::tapeCorrupt);
    p.abyssSize     = raw(ParamIds::abyssSize);
    p.ghostShift    = raw(ParamIds::ghostShift);
    p.fxMix         = raw(ParamIds::fxMix);
    p.abyssFreeze   = raw(ParamIds::abyssFreeze) > 0.5f;
    p.textureType   = static_cast<int>(std::lround(raw(ParamIds::textureType)));
    p.attack        = raw(ParamIds::attack);
    p.masterGain    = raw(ParamIds::masterGain);
    return p;
}

void DreadXAudioProcessor::applyPresetToAPVTS(const dreadx::DreadParams& p) {
    using namespace dreadx;
    setNormalizedParam(apvts, ParamIds::mode, static_cast<float>(p.mode));
    setNormalizedParam(apvts, ParamIds::dread, p.dread);
    setNormalizedParam(apvts, ParamIds::droneHold, p.droneHold ? 1.0f : 0.0f);
    setNormalizedParam(apvts, ParamIds::layerMetal, p.layerMetal);
    setNormalizedParam(apvts, ParamIds::layerDrone, p.layerDrone);
    setNormalizedParam(apvts, ParamIds::layerTexture, p.layerTexture);
    setNormalizedParam(apvts, ParamIds::bowPressure, p.bowPressure);
    setNormalizedParam(apvts, ParamIds::sloshWarp, p.sloshWarp);
    setNormalizedParam(apvts, ParamIds::dissonance, p.dissonance);
    setNormalizedParam(apvts, ParamIds::metallicDecay, p.metallicDecay);
    setNormalizedParam(apvts, ParamIds::tapeCorrupt, p.tapeCorrupt);
    setNormalizedParam(apvts, ParamIds::abyssSize, p.abyssSize);
    setNormalizedParam(apvts, ParamIds::ghostShift, p.ghostShift);
    setNormalizedParam(apvts, ParamIds::fxMix, p.fxMix);
    setNormalizedParam(apvts, ParamIds::abyssFreeze, p.abyssFreeze ? 1.0f : 0.0f);
    setNormalizedParam(apvts, ParamIds::textureType, static_cast<float>(p.textureType));
    setNormalizedParam(apvts, ParamIds::attack, p.attack);
    setNormalizedParam(apvts, ParamIds::masterGain, p.masterGain);
}

void DreadXAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    engine.prepare(sampleRate, samplesPerBlock);
    engine.setParams(readCurrentParams());
}

void DreadXAudioProcessor::releaseResources() {
    engine.allNotesOff();
}

bool DreadXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void DreadXAudioProcessor::injectUiNoteOn(int midiNote, float velocity) {
    const juce::SpinLock::ScopedLockType sl(uiMidiLock);
    pendingUiMidi.addEvent(juce::MidiMessage::noteOn(1, midiNote, velocity), 0);
}

void DreadXAudioProcessor::injectUiNoteOff(int midiNote) {
    const juce::SpinLock::ScopedLockType sl(uiMidiLock);
    pendingUiMidi.addEvent(juce::MidiMessage::noteOff(1, midiNote), 0);
}

void DreadXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;

#if !NT_JUCE_IN_PROCESS
    // Merge virtual UI keyboard events
    {
        const juce::SpinLock::ScopedTryLockType sl(uiMidiLock);
        if (sl.isLocked() && !pendingUiMidi.isEmpty()) {
            midiMessages.addEvents(pendingUiMidi, 0, buffer.getNumSamples(), 0);
            pendingUiMidi.clear();
        }
    }

#endif

    buffer.clear();
    engine.setParams(readCurrentParams());

    const int numSamples = buffer.getNumSamples();
    float* outL = buffer.getWritePointer(0);
    float* outR = buffer.getNumChannels() > 1 ? buffer.getWritePointer(1) : outL;

    int samplePos = 0;
    for (const auto metadata : midiMessages) {
        const int eventPos = std::clamp(metadata.samplePosition, samplePos, numSamples);
        if (eventPos > samplePos) {
            engine.process(outL + samplePos, outR + samplePos, eventPos - samplePos);
            samplePos = eventPos;
        }

        const auto msg = metadata.getMessage();
        if (msg.isNoteOn()) {
            engine.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
        } else if (msg.isNoteOff()) {
            engine.noteOff(msg.getNoteNumber());
        } else if (msg.isController() && msg.getControllerNumber() == 1) {
            engine.setModWheel(static_cast<float>(msg.getControllerValue()) / 127.0f);
        } else if (msg.isPitchWheel()) {
            const float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            engine.setPitchBend(norm * 2.0f);
        } else if (msg.isAllNotesOff() || msg.isAllSoundOff()) {
            engine.allNotesOff();
        }
    }

    if (samplePos < numSamples) {
        engine.process(outL + samplePos, outR + samplePos, numSamples - samplePos);
    }
}

void DreadXAudioProcessor::setCurrentProgram(int index) {
    const auto& presets = dreadx::getFactoryPresets();
    currentProgramIndex = std::clamp(index, 0, dreadx::kNumPresets - 1);
    applyPresetToAPVTS(presets[static_cast<size_t>(currentProgramIndex)].params);
}

const juce::String DreadXAudioProcessor::getProgramName(int index) {
    const auto& presets = dreadx::getFactoryPresets();
    const int safe = std::clamp(index, 0, dreadx::kNumPresets - 1);
    return presets[static_cast<size_t>(safe)].name;
}

void DreadXAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts.copyState();
    state.setProperty("programIndex", currentProgramIndex, nullptr);
    if (auto xml = state.createXml()) {
        copyXmlToBinary(*xml, destData);
    }
}

void DreadXAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    if (auto xml = getXmlFromBinary(data, sizeInBytes)) {
        if (xml->hasTagName(apvts.state.getType())) {
            auto tree = juce::ValueTree::fromXml(*xml);
            currentProgramIndex = static_cast<int>(tree.getProperty("programIndex", 0));
            apvts.replaceState(tree);
        }
    }
}

juce::AudioProcessorEditor* DreadXAudioProcessor::createEditor() {
    return new DreadXAudioProcessorEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new DreadXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_dreadx(juce::AudioProcessor& processor) {
    return static_cast<DreadXAudioProcessor&>(processor).getAPVTS();
}
