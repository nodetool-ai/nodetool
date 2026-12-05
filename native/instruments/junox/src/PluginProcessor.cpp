#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace junox
{

JunoXAudioProcessor::JunoXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "JunoXState", createParameterLayout())
{
    pBendDco      = apvts.getRawParameterValue(ParamIDs::bendDco);
    pBendVcf      = apvts.getRawParameterValue(ParamIDs::bendVcf);
    pBendLfo      = apvts.getRawParameterValue(ParamIDs::bendLfo);
    pLfoTrig      = apvts.getRawParameterValue(ParamIDs::lfoTrig);
    pMasterTune   = apvts.getRawParameterValue(ParamIDs::masterTune);
    pTranspose    = apvts.getRawParameterValue(ParamIDs::transpose);
    pPortamento   = apvts.getRawParameterValue(ParamIDs::portamento);

    pArpOn        = apvts.getRawParameterValue(ParamIDs::arpOn);
    pArpHold      = apvts.getRawParameterValue(ParamIDs::arpHold);
    pArpMode      = apvts.getRawParameterValue(ParamIDs::arpMode);
    pArpRange     = apvts.getRawParameterValue(ParamIDs::arpRange);
    pArpRate      = apvts.getRawParameterValue(ParamIDs::arpRate);
    pArpSync      = apvts.getRawParameterValue(ParamIDs::arpSync);

    pLfoRate      = apvts.getRawParameterValue(ParamIDs::lfoRate);
    pLfoDelay     = apvts.getRawParameterValue(ParamIDs::lfoDelay);
    pLfoTrigMode  = apvts.getRawParameterValue(ParamIDs::lfoTrigMode);

    pDcoRange     = apvts.getRawParameterValue(ParamIDs::dcoRange);
    pDcoLfo       = apvts.getRawParameterValue(ParamIDs::dcoLfo);
    pDcoPwm       = apvts.getRawParameterValue(ParamIDs::dcoPwm);
    pDcoPwmMode   = apvts.getRawParameterValue(ParamIDs::dcoPwmMode);
    pDcoPulseOn   = apvts.getRawParameterValue(ParamIDs::dcoPulseOn);
    pDcoSawOn     = apvts.getRawParameterValue(ParamIDs::dcoSawOn);
    pDcoSubLevel  = apvts.getRawParameterValue(ParamIDs::dcoSubLevel);
    pDcoNoiseLevel = apvts.getRawParameterValue(ParamIDs::dcoNoiseLevel);

    pHpfFreq      = apvts.getRawParameterValue(ParamIDs::hpfFreq);

    pVcfFreq      = apvts.getRawParameterValue(ParamIDs::vcfFreq);
    pVcfRes       = apvts.getRawParameterValue(ParamIDs::vcfRes);
    pVcfEnvPol    = apvts.getRawParameterValue(ParamIDs::vcfEnvPol);
    pVcfEnv       = apvts.getRawParameterValue(ParamIDs::vcfEnv);
    pVcfLfo       = apvts.getRawParameterValue(ParamIDs::vcfLfo);
    pVcfKybd      = apvts.getRawParameterValue(ParamIDs::vcfKybd);

    pVcaMode      = apvts.getRawParameterValue(ParamIDs::vcaMode);
    pVcaLevel     = apvts.getRawParameterValue(ParamIDs::vcaLevel);

    pEnvA         = apvts.getRawParameterValue(ParamIDs::envA);
    pEnvD         = apvts.getRawParameterValue(ParamIDs::envD);
    pEnvS         = apvts.getRawParameterValue(ParamIDs::envS);
    pEnvR         = apvts.getRawParameterValue(ParamIDs::envR);

    pChorusMode   = apvts.getRawParameterValue(ParamIDs::chorusMode);

    pAnalogAge    = apvts.getRawParameterValue(ParamIDs::analogAge);
    pChorusNoise  = apvts.getRawParameterValue(ParamIDs::chorusNoise);
    pUnison       = apvts.getRawParameterValue(ParamIDs::unison);
    pVelocitySens = apvts.getRawParameterValue(ParamIDs::velocitySens);
    pMasterVol    = apvts.getRawParameterValue(ParamIDs::masterVol);

    applyFactoryPreset(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout JunoXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    auto normRange = juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f);
    auto makeFloat = [&](const char* id, const char* name, float def) {
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID{ id, 1 }, name, normRange, def));
    };
    auto makeBool = [&](const char* id, const char* name, bool def) {
        params.push_back(std::make_unique<juce::AudioParameterBool>(
            juce::ParameterID{ id, 1 }, name, def));
    };
    auto makeChoice = [&](const char* id, const char* name, juce::StringArray choices, int def) {
        params.push_back(std::make_unique<juce::AudioParameterChoice>(
            juce::ParameterID{ id, 1 }, name, choices, def));
    };

    // Bender & Performance
    makeFloat(ParamIDs::bendDco, "Bend DCO", 0.30f);
    makeFloat(ParamIDs::bendVcf, "Bend VCF", 0.25f);
    makeFloat(ParamIDs::bendLfo, "Bend LFO", 0.35f);
    makeBool(ParamIDs::lfoTrig, "LFO Trigger", false);
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::masterTune, 1 }, "Master Tune",
        juce::NormalisableRange<float>(-50.0f, 50.0f, 0.1f), 0.0f));
    makeChoice(ParamIDs::transpose, "Key Transpose", { "L (-12)", "M (0)", "H (+12)" }, 1);
    makeFloat(ParamIDs::portamento, "Glide", 0.0f);

    // Arpeggiator
    makeBool(ParamIDs::arpOn, "Arp On", false);
    makeBool(ParamIDs::arpHold, "Hold", false);
    makeChoice(ParamIDs::arpMode, "Arp Mode", { "UP", "U&D", "DOWN" }, 0);
    makeChoice(ParamIDs::arpRange, "Arp Range", { "1 OCT", "2 OCT", "3 OCT" }, 0);
    makeFloat(ParamIDs::arpRate, "Arp Rate", 0.42f);
    makeBool(ParamIDs::arpSync, "Arp Sync", false);

    // LFO
    makeFloat(ParamIDs::lfoRate, "LFO Rate", 0.34f);
    makeFloat(ParamIDs::lfoDelay, "LFO Delay", 0.08f);
    makeChoice(ParamIDs::lfoTrigMode, "LFO Trig Mode", { "AUTO", "MAN" }, 0);

    // DCO
    makeChoice(ParamIDs::dcoRange, "DCO Range", { "16'", "8'", "4'" }, 1);
    makeFloat(ParamIDs::dcoLfo, "DCO LFO", 0.06f);
    makeFloat(ParamIDs::dcoPwm, "DCO PWM", 0.62f);
    makeChoice(ParamIDs::dcoPwmMode, "PWM Mode", { "LFO", "MAN", "ENV" }, 0);
    makeBool(ParamIDs::dcoPulseOn, "DCO Pulse", true);
    makeBool(ParamIDs::dcoSawOn, "DCO Saw", true);
    makeFloat(ParamIDs::dcoSubLevel, "DCO Sub", 0.38f);
    makeFloat(ParamIDs::dcoNoiseLevel, "DCO Noise", 0.03f);

    // HPF
    makeChoice(ParamIDs::hpfFreq, "HPF Freq", { "0 (Boost)", "1 (Flat)", "2 (225Hz)", "3 (720Hz)" }, 0);

    // VCF
    makeFloat(ParamIDs::vcfFreq, "VCF Freq", 0.56f);
    makeFloat(ParamIDs::vcfRes, "VCF Res", 0.16f);
    makeChoice(ParamIDs::vcfEnvPol, "VCF Env Polarity", { "Normal (+)", "Inverted (-)" }, 0);
    makeFloat(ParamIDs::vcfEnv, "VCF Env", 0.24f);
    makeFloat(ParamIDs::vcfLfo, "VCF LFO", 0.0f);
    makeFloat(ParamIDs::vcfKybd, "VCF Kybd", 0.65f);

    // VCA
    makeChoice(ParamIDs::vcaMode, "VCA Mode", { "ENV", "GATE" }, 0);
    makeFloat(ParamIDs::vcaLevel, "VCA Level", 0.54f);

    // ENV
    makeFloat(ParamIDs::envA, "Env Attack", 0.38f);
    makeFloat(ParamIDs::envD, "Env Decay", 0.56f);
    makeFloat(ParamIDs::envS, "Env Sustain", 0.78f);
    makeFloat(ParamIDs::envR, "Env Release", 0.60f);

    // Chorus
    makeChoice(ParamIDs::chorusMode, "Chorus", { "OFF", "I", "II", "I+II" }, 2);

    // Vintage / Utility
    makeFloat(ParamIDs::analogAge, "Analog Age", 0.38f);
    makeFloat(ParamIDs::chorusNoise, "BBD Noise", 0.30f);
    makeBool(ParamIDs::unison, "Unison", false);
    makeFloat(ParamIDs::velocitySens, "Velocity Sens", 0.0f);
    makeFloat(ParamIDs::masterVol, "Master Volume", 0.78f);

    return { params.begin(), params.end() };
}

void JunoXAudioProcessor::prepareToPlay(double sampleRate, int)
{
    synth.prepare(sampleRate);
    synth.setParameters(readParametersFromApvts());
}

void JunoXAudioProcessor::releaseResources()
{
    synth.allNotesOff();
}

bool JunoXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto& outSet = layouts.getMainOutputChannelSet();
    return outSet == juce::AudioChannelSet::stereo() || outSet == juce::AudioChannelSet::mono();
}

JunoParamValues JunoXAudioProcessor::readParametersFromApvts() const noexcept
{
    static_assert(std::atomic<float>::is_always_lock_free, "APVTS atomics must be lock-free");
    auto ld = [](const std::atomic<float>* p) noexcept { return p->load(std::memory_order_relaxed); };

    JunoParamValues v;
    v.bendDco      = ld(pBendDco);
    v.bendVcf      = ld(pBendVcf);
    v.bendLfo      = ld(pBendLfo);
    v.lfoTrig      = (ld(pLfoTrig) > 0.5f) || uiLfoTrigger.load(std::memory_order_relaxed);
    v.masterTune   = ld(pMasterTune);
    v.transpose    = static_cast<int>(std::lround(ld(pTranspose)));
    v.portamento   = ld(pPortamento);

    v.arpOn        = ld(pArpOn) > 0.5f;
    v.arpHold      = ld(pArpHold) > 0.5f;
    v.arpMode      = static_cast<int>(std::lround(ld(pArpMode)));
    v.arpRange     = static_cast<int>(std::lround(ld(pArpRange)));
    v.arpRate      = ld(pArpRate);
    v.arpSync      = ld(pArpSync) > 0.5f;

    v.lfoRate      = ld(pLfoRate);
    v.lfoDelay     = ld(pLfoDelay);
    v.lfoTrigMode  = static_cast<int>(std::lround(ld(pLfoTrigMode)));

    v.dcoRange     = static_cast<int>(std::lround(ld(pDcoRange)));
    v.dcoLfo       = ld(pDcoLfo);
    v.dcoPwm       = ld(pDcoPwm);
    v.dcoPwmMode   = static_cast<int>(std::lround(ld(pDcoPwmMode)));
    v.dcoPulseOn   = ld(pDcoPulseOn) > 0.5f;
    v.dcoSawOn     = ld(pDcoSawOn) > 0.5f;
    v.dcoSubLevel  = ld(pDcoSubLevel);
    v.dcoNoiseLevel = ld(pDcoNoiseLevel);

    v.hpfFreq      = static_cast<int>(std::lround(ld(pHpfFreq)));

    v.vcfFreq      = ld(pVcfFreq);
    v.vcfRes       = ld(pVcfRes);
    v.vcfEnvPol    = static_cast<int>(std::lround(ld(pVcfEnvPol)));
    v.vcfEnv       = ld(pVcfEnv);
    v.vcfLfo       = ld(pVcfLfo);
    v.vcfKybd      = ld(pVcfKybd);

    v.vcaMode      = static_cast<int>(std::lround(ld(pVcaMode)));
    v.vcaLevel     = ld(pVcaLevel);

    v.envA         = ld(pEnvA);
    v.envD         = ld(pEnvD);
    v.envS         = ld(pEnvS);
    v.envR         = ld(pEnvR);

    v.chorusMode   = static_cast<int>(std::lround(ld(pChorusMode)));

    v.analogAge    = ld(pAnalogAge);
    v.chorusNoise  = ld(pChorusNoise);
    v.unison       = ld(pUnison) > 0.5f;
    v.velocitySens = ld(pVelocitySens);
    v.masterVol    = ld(pMasterVol);
    return v;
}

void JunoXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    if (numChannels <= 0)
        return;
    buffer.clear();

    // Update host BPM if available
    if (auto* ph = getPlayHead())
    {
        if (auto pos = ph->getPosition())
        {
            if (auto bpm = pos->getBpm())
                synth.setHostBpm(*bpm);
        }
    }

    // Merge on-screen keyboard MIDI events
#if !NT_JUCE_IN_PROCESS
    keyboardState.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    // Sync parameters
    synth.setParameters(readParametersFromApvts());

    // Combine MIDI + UI pitch bend / mod wheel
    auto updateLiveControllers = [&]() {
        const float combinedBend = std::clamp(midiPitchBend + uiPitchBend.load(std::memory_order_relaxed), -1.0f, 1.0f);
        const float combinedMod = std::clamp(midiModWheel + uiModWheel.load(std::memory_order_relaxed), 0.0f, 1.0f);
        synth.handlePitchBend(combinedBend);
        synth.handleModWheel(combinedMod);
    };
    updateLiveControllers();

    auto* outL = buffer.getWritePointer(0);
    auto* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    int samplePos = 0;
    for (const auto metadata : midiMessages)
    {
        const int eventPos = std::clamp(metadata.samplePosition, 0, numSamples);

        while (samplePos < eventPos)
        {
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            outL[samplePos] = l;
            if (outR != nullptr)
                outR[samplePos] = r;
            else
                outL[samplePos] = 0.5f * (l + r);
            ++samplePos;
        }

        const auto msg = metadata.getMessage();
        if (msg.isNoteOn())
        {
            synth.handleNoteOn(msg.getNoteNumber(), msg.getFloatVelocity());
        }
        else if (msg.isNoteOff())
        {
            synth.handleNoteOff(msg.getNoteNumber());
        }
        else if (msg.isPitchWheel())
        {
            midiPitchBend = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            updateLiveControllers();
        }
        else if (msg.isController())
        {
            const int cc = msg.getControllerNumber();
            const int val = msg.getControllerValue();
            if (cc == 1) // Mod wheel
            {
                midiModWheel = static_cast<float>(val) / 127.0f;
                updateLiveControllers();
            }
            else if (cc == 64) // Sustain pedal
            {
                synth.handleSustainPedal(val >= 64);
            }
            else if (cc == 120) // All Sound Off
            {
                synth.allSoundOff();
            }
            else if (cc == 123) // All Notes Off
            {
                synth.allNotesOff();
            }
        }
    }

    while (samplePos < numSamples)
    {
        float l = 0.0f, r = 0.0f;
        synth.processSample(l, r);
        outL[samplePos] = l;
        if (outR != nullptr)
            outR[samplePos] = r;
        else
            outL[samplePos] = 0.5f * (l + r);
        ++samplePos;
    }
}

void JunoXAudioProcessor::setCurrentProgram(int index)
{
    applyFactoryPreset(index);
}

const juce::String JunoXAudioProcessor::getProgramName(int index)
{
    const auto& presets = getFactoryPresets();
    if (index >= 0 && index < static_cast<int>(presets.size()))
        return juce::String(presets[static_cast<size_t>(index)].bankCode) + " " + presets[static_cast<size_t>(index)].name;
    return {};
}

void JunoXAudioProcessor::applyFactoryPreset(int index)
{
    const auto& presets = getFactoryPresets();
    const int clamped = std::clamp(index, 0, static_cast<int>(presets.size()) - 1);
    currentPresetIndex.store(clamped, std::memory_order_relaxed);
    const auto& p = presets[static_cast<size_t>(clamped)].params;

    auto setParam = [&](const char* id, float value) {
        if (auto* param = apvts.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(value));
    };

    setParam(ParamIDs::bendDco, p.bendDco);
    setParam(ParamIDs::bendVcf, p.bendVcf);
    setParam(ParamIDs::bendLfo, p.bendLfo);
    setParam(ParamIDs::lfoTrig, p.lfoTrig ? 1.0f : 0.0f);
    setParam(ParamIDs::masterTune, p.masterTune);
    setParam(ParamIDs::transpose, static_cast<float>(p.transpose));
    setParam(ParamIDs::portamento, p.portamento);

    setParam(ParamIDs::arpOn, p.arpOn ? 1.0f : 0.0f);
    setParam(ParamIDs::arpHold, p.arpHold ? 1.0f : 0.0f);
    setParam(ParamIDs::arpMode, static_cast<float>(p.arpMode));
    setParam(ParamIDs::arpRange, static_cast<float>(p.arpRange));
    setParam(ParamIDs::arpRate, p.arpRate);
    setParam(ParamIDs::arpSync, p.arpSync ? 1.0f : 0.0f);

    setParam(ParamIDs::lfoRate, p.lfoRate);
    setParam(ParamIDs::lfoDelay, p.lfoDelay);
    setParam(ParamIDs::lfoTrigMode, static_cast<float>(p.lfoTrigMode));

    setParam(ParamIDs::dcoRange, static_cast<float>(p.dcoRange));
    setParam(ParamIDs::dcoLfo, p.dcoLfo);
    setParam(ParamIDs::dcoPwm, p.dcoPwm);
    setParam(ParamIDs::dcoPwmMode, static_cast<float>(p.dcoPwmMode));
    setParam(ParamIDs::dcoPulseOn, p.dcoPulseOn ? 1.0f : 0.0f);
    setParam(ParamIDs::dcoSawOn, p.dcoSawOn ? 1.0f : 0.0f);
    setParam(ParamIDs::dcoSubLevel, p.dcoSubLevel);
    setParam(ParamIDs::dcoNoiseLevel, p.dcoNoiseLevel);

    setParam(ParamIDs::hpfFreq, static_cast<float>(p.hpfFreq));

    setParam(ParamIDs::vcfFreq, p.vcfFreq);
    setParam(ParamIDs::vcfRes, p.vcfRes);
    setParam(ParamIDs::vcfEnvPol, static_cast<float>(p.vcfEnvPol));
    setParam(ParamIDs::vcfEnv, p.vcfEnv);
    setParam(ParamIDs::vcfLfo, p.vcfLfo);
    setParam(ParamIDs::vcfKybd, p.vcfKybd);

    setParam(ParamIDs::vcaMode, static_cast<float>(p.vcaMode));
    setParam(ParamIDs::vcaLevel, p.vcaLevel);

    setParam(ParamIDs::envA, p.envA);
    setParam(ParamIDs::envD, p.envD);
    setParam(ParamIDs::envS, p.envS);
    setParam(ParamIDs::envR, p.envR);

    setParam(ParamIDs::chorusMode, static_cast<float>(p.chorusMode));

    setParam(ParamIDs::analogAge, p.analogAge);
    setParam(ParamIDs::chorusNoise, p.chorusNoise);
    setParam(ParamIDs::unison, p.unison ? 1.0f : 0.0f);
    setParam(ParamIDs::velocitySens, p.velocitySens);
    setParam(ParamIDs::masterVol, p.masterVol);
}

void JunoXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("presetIndex", currentPresetIndex.load(std::memory_order_relaxed), nullptr);
    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void JunoXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (data == nullptr || sizeInBytes <= 0)
        return;

    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            const auto& presets = getFactoryPresets();
            const int maxPreset = std::max(0, static_cast<int>(presets.size()) - 1);
            if (tree.hasProperty("presetIndex"))
            {
                const int loadedIdx = static_cast<int>(tree.getProperty("presetIndex"));
                currentPresetIndex.store(std::clamp(loadedIdx, 0, maxPreset), std::memory_order_relaxed);
            }
            apvts.replaceState(tree);
        }
    }
}

juce::AudioProcessorEditor* JunoXAudioProcessor::createEditor()
{
    return new JunoXAudioProcessorEditor(*this);
}

} // namespace junox

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new junox::JunoXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_junox(juce::AudioProcessor& processor) {
    return static_cast<junox::JunoXAudioProcessor&>(processor).getApvts();
}
