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
    cacheParameterPointers();
    setCurrentProgram(0);
}

void DreadXAudioProcessor::cacheParameterPointers() noexcept {
    using namespace dreadx;
    paramPtrs.mode          = apvts.getRawParameterValue(ParamIds::mode);
    paramPtrs.dread         = apvts.getRawParameterValue(ParamIds::dread);
    paramPtrs.droneHold     = apvts.getRawParameterValue(ParamIds::droneHold);
    paramPtrs.layerMetal    = apvts.getRawParameterValue(ParamIds::layerMetal);
    paramPtrs.layerDrone    = apvts.getRawParameterValue(ParamIds::layerDrone);
    paramPtrs.layerTexture  = apvts.getRawParameterValue(ParamIds::layerTexture);
    paramPtrs.bowPressure   = apvts.getRawParameterValue(ParamIds::bowPressure);
    paramPtrs.sloshWarp     = apvts.getRawParameterValue(ParamIds::sloshWarp);
    paramPtrs.dissonance    = apvts.getRawParameterValue(ParamIds::dissonance);
    paramPtrs.metallicDecay = apvts.getRawParameterValue(ParamIds::metallicDecay);
    paramPtrs.tapeCorrupt   = apvts.getRawParameterValue(ParamIds::tapeCorrupt);
    paramPtrs.abyssSize     = apvts.getRawParameterValue(ParamIds::abyssSize);
    paramPtrs.ghostShift    = apvts.getRawParameterValue(ParamIds::ghostShift);
    paramPtrs.fxMix         = apvts.getRawParameterValue(ParamIds::fxMix);
    paramPtrs.abyssFreeze   = apvts.getRawParameterValue(ParamIds::abyssFreeze);
    paramPtrs.textureType   = apvts.getRawParameterValue(ParamIds::textureType);
    paramPtrs.attack        = apvts.getRawParameterValue(ParamIds::attack);
    paramPtrs.masterGain    = apvts.getRawParameterValue(ParamIds::masterGain);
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
    auto load = [](const std::atomic<float>* v, float fallback = 0.0f) noexcept -> float {
        return v ? v->load(std::memory_order_relaxed) : fallback;
    };

    p.mode          = static_cast<int>(std::lround(load(paramPtrs.mode)));
    p.dread         = load(paramPtrs.dread, 0.42f);
    p.droneHold     = load(paramPtrs.droneHold) > 0.5f;
    p.layerMetal    = load(paramPtrs.layerMetal, 0.92f);
    p.layerDrone    = load(paramPtrs.layerDrone, 0.44f);
    p.layerTexture  = load(paramPtrs.layerTexture, 0.32f);
    p.bowPressure   = load(paramPtrs.bowPressure, 0.62f);
    p.sloshWarp     = load(paramPtrs.sloshWarp, 0.78f);
    p.dissonance    = load(paramPtrs.dissonance, 0.48f);
    p.metallicDecay = load(paramPtrs.metallicDecay, 0.78f);
    p.tapeCorrupt   = load(paramPtrs.tapeCorrupt, 0.24f);
    p.abyssSize     = load(paramPtrs.abyssSize, 0.76f);
    p.ghostShift    = load(paramPtrs.ghostShift, 0.52f);
    p.fxMix         = load(paramPtrs.fxMix, 0.50f);
    p.abyssFreeze   = load(paramPtrs.abyssFreeze) > 0.5f;
    p.textureType   = static_cast<int>(std::lround(load(paramPtrs.textureType)));
    p.attack        = load(paramPtrs.attack, 0.22f);
    p.masterGain    = load(paramPtrs.masterGain, 0.88f);
    return p;
}

void DreadXAudioProcessor::handleMidiMessage(const juce::MidiMessage& msg) noexcept {
    if (msg.isNoteOn()) {
        engine.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
    } else if (msg.isNoteOff()) {
        engine.noteOff(msg.getNoteNumber());
    } else if (msg.isController()) {
        const int cc = msg.getControllerNumber();
        if (cc == 1) {
            engine.setModWheel(static_cast<float>(msg.getControllerValue()) / 127.0f);
        } else if (cc == 64) {
            engine.setSustainPedal(msg.getControllerValue() >= 64);
        } else if (cc == 120) {
            engine.allSoundOff();
        } else if (cc == 123) {
            engine.allNotesOff();
        }
    } else if (msg.isPitchWheel()) {
        const float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
        engine.setPitchBend(norm * 2.0f);
    } else if (msg.isAllNotesOff() || msg.isAllSoundOff()) {
        engine.allNotesOff();
    }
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
    setLatencySamples(0);
    engine.prepare(sampleRate, samplesPerBlock);
    engine.setParams(readCurrentParams());
}

void DreadXAudioProcessor::releaseResources() {
    engine.allNotesOff();
}

bool DreadXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    const auto& out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::stereo() || out == juce::AudioChannelSet::mono();
}

void DreadXAudioProcessor::injectUiNoteOn(int midiNote, float velocity) {
    uiMidiQueue.push({ midiNote, velocity, true });
}

void DreadXAudioProcessor::injectUiNoteOff(int midiNote) {
    uiMidiQueue.push({ midiNote, 0.0f, false });
}

void DreadXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;

    // Drain lock-free SPSC virtual UI keyboard events directly into engine (zero locks, zero allocs)
    DreadUiMidiEvent uiEv;
    while (uiMidiQueue.pop(uiEv)) {
        if (uiEv.isOn)
            engine.noteOn(uiEv.note, uiEv.velocity);
        else
            engine.noteOff(uiEv.note);
    }

    engine.setParams(readCurrentParams());

    const int numChannels = buffer.getNumChannels();
    const int numSamples = buffer.getNumSamples();
    buffer.clear();

    if (numChannels == 0 || numSamples == 0) {
        for (const auto metadata : midiMessages)
            handleMidiMessage(metadata.getMessage());
        return;
    }

    float* outL = buffer.getWritePointer(0);
    float* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    int samplePos = 0;
    for (const auto metadata : midiMessages) {
        const int eventPos = std::clamp(metadata.samplePosition, samplePos, numSamples);
        if (eventPos > samplePos) {
            engine.process(outL + samplePos,
                           outR ? (outR + samplePos) : nullptr,
                           eventPos - samplePos);
            samplePos = eventPos;
        }
        handleMidiMessage(metadata.getMessage());
    }

    if (samplePos < numSamples) {
        engine.process(outL + samplePos,
                       outR ? (outR + samplePos) : nullptr,
                       numSamples - samplePos);
    }
}

void DreadXAudioProcessor::setCurrentProgram(int index) {
    const auto& presets = dreadx::getFactoryPresets();
    const int clamped = std::clamp(index, 0, dreadx::kNumPresets - 1);
    currentProgramIndex.store(clamped, std::memory_order_relaxed);
    applyPresetToAPVTS(presets[static_cast<size_t>(clamped)].params);
}

const juce::String DreadXAudioProcessor::getProgramName(int index) {
    const auto& presets = dreadx::getFactoryPresets();
    const int safe = std::clamp(index, 0, dreadx::kNumPresets - 1);
    return presets[static_cast<size_t>(safe)].name;
}

void DreadXAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("programIndex", currentProgramIndex.load(std::memory_order_relaxed), nullptr);
    if (auto xml = state.createXml()) {
        copyXmlToBinary(*xml, destData);
    }
}

void DreadXAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    if (auto xml = getXmlFromBinary(data, sizeInBytes)) {
        if (xml->hasTagName(apvts.state.getType())) {
            auto tree = juce::ValueTree::fromXml(*xml);
            const int schemaVersion = static_cast<int>(tree.getProperty("schemaVersion", 1));
            (void) schemaVersion;
            const int idx = std::clamp(static_cast<int>(tree.getProperty("programIndex", 0)),
                                       0, dreadx::kNumPresets - 1);
            currentProgramIndex.store(idx, std::memory_order_relaxed);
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
