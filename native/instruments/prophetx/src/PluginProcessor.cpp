#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace prophetx
{

ProphetXAudioProcessor::ProphetXAudioProcessor()
    : AudioProcessor(BusesProperties()
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "PROPHETX_STATE", createParameterLayout()),
      factoryPresets(makeFactoryPresets())
{
    auto bind = [this](const char* id) -> std::atomic<float>* {
        return apvts.getRawParameterValue(id);
    };

    raw.filterRev      = bind(ParamIDs::filterRev);
    raw.vintage        = bind(ParamIDs::vintage);
    raw.voiceMode      = bind(ParamIDs::voiceMode);
    raw.unison         = bind(ParamIDs::unison);
    raw.unisonDetune   = bind(ParamIDs::unisonDetune);
    raw.glide          = bind(ParamIDs::glide);
    raw.velocitySens   = bind(ParamIDs::velocitySens);
    raw.masterVolume   = bind(ParamIDs::masterVolume);

    raw.polyFiltEnv    = bind(ParamIDs::polyFiltEnv);
    raw.polyOscB       = bind(ParamIDs::polyOscB);
    raw.polyDestFreqA  = bind(ParamIDs::polyDestFreqA);
    raw.polyDestPwA    = bind(ParamIDs::polyDestPwA);
    raw.polyDestFilter = bind(ParamIDs::polyDestFilter);

    raw.lfoFreq        = bind(ParamIDs::lfoFreq);
    raw.lfoSaw         = bind(ParamIDs::lfoSaw);
    raw.lfoTri         = bind(ParamIDs::lfoTri);
    raw.lfoSqr         = bind(ParamIDs::lfoSqr);
    raw.wheelSourceMix = bind(ParamIDs::wheelSourceMix);
    raw.wheelInitial   = bind(ParamIDs::wheelInitial);
    raw.wheelDestFreqA = bind(ParamIDs::wheelDestFreqA);
    raw.wheelDestFreqB = bind(ParamIDs::wheelDestFreqB);
    raw.wheelDestPwA   = bind(ParamIDs::wheelDestPwA);
    raw.wheelDestPwB   = bind(ParamIDs::wheelDestPwB);
    raw.wheelDestFilter= bind(ParamIDs::wheelDestFilter);

    raw.oscAFreq       = bind(ParamIDs::oscAFreq);
    raw.oscASaw        = bind(ParamIDs::oscASaw);
    raw.oscAPulse      = bind(ParamIDs::oscAPulse);
    raw.oscAPw         = bind(ParamIDs::oscAPw);
    raw.oscASync       = bind(ParamIDs::oscASync);

    raw.oscBFreq       = bind(ParamIDs::oscBFreq);
    raw.oscBFine       = bind(ParamIDs::oscBFine);
    raw.oscBSaw        = bind(ParamIDs::oscBSaw);
    raw.oscBTri        = bind(ParamIDs::oscBTri);
    raw.oscBPulse      = bind(ParamIDs::oscBPulse);
    raw.oscBPw         = bind(ParamIDs::oscBPw);
    raw.oscBLoFreq     = bind(ParamIDs::oscBLoFreq);
    raw.oscBKbd        = bind(ParamIDs::oscBKbd);

    raw.mixOscA        = bind(ParamIDs::mixOscA);
    raw.mixOscB        = bind(ParamIDs::mixOscB);
    raw.mixNoise       = bind(ParamIDs::mixNoise);

    raw.filterCutoff   = bind(ParamIDs::filterCutoff);
    raw.filterRes      = bind(ParamIDs::filterRes);
    raw.filterEnvAmt   = bind(ParamIDs::filterEnvAmt);
    raw.filterKbd      = bind(ParamIDs::filterKbd);
    raw.filterAttack   = bind(ParamIDs::filterAttack);
    raw.filterDecay    = bind(ParamIDs::filterDecay);
    raw.filterSustain  = bind(ParamIDs::filterSustain);
    raw.filterRelease  = bind(ParamIDs::filterRelease);

    raw.ampAttack      = bind(ParamIDs::ampAttack);
    raw.ampDecay       = bind(ParamIDs::ampDecay);
    raw.ampSustain     = bind(ParamIDs::ampSustain);
    raw.ampRelease     = bind(ParamIDs::ampRelease);

    raw.fxChorusOn     = bind(ParamIDs::fxChorusOn);
    raw.fxChorusMix    = bind(ParamIDs::fxChorusMix);
    raw.fxDelayOn      = bind(ParamIDs::fxDelayOn);
    raw.fxDelayTime    = bind(ParamIDs::fxDelayTime);
    raw.fxDelayFeedback= bind(ParamIDs::fxDelayFeedback);
    raw.fxDelayMix     = bind(ParamIDs::fxDelayMix);
    raw.fxReverbOn     = bind(ParamIDs::fxReverbOn);
    raw.fxReverbSize   = bind(ParamIDs::fxReverbSize);
    raw.fxReverbMix    = bind(ParamIDs::fxReverbMix);

    applyFactoryPreset(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout ProphetXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    auto addFloat = [&](const char* id, const char* name, float minV, float maxV, float defV, float step = 0.0f) {
        p.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID{ id, 1 }, name,
            juce::NormalisableRange<float>(minV, maxV, step), defV));
    };
    auto addBool = [&](const char* id, const char* name, bool defV) {
        p.push_back(std::make_unique<juce::AudioParameterBool>(
            juce::ParameterID{ id, 1 }, name, defV));
    };
    auto addChoice = [&](const char* id, const char* name, const juce::StringArray& choices, int defIdx) {
        p.push_back(std::make_unique<juce::AudioParameterChoice>(
            juce::ParameterID{ id, 1 }, name, choices, defIdx));
    };

    // Global / Utility
    addChoice(ParamIDs::filterRev,    "Filter Revision", { "REV 2 (SSM2040)", "REV 3 (CEM3320)" }, 0);
    addFloat (ParamIDs::vintage,      "Vintage",         0.0f, 1.0f, 0.35f);
    addChoice(ParamIDs::voiceMode,    "Voice Mode",      { "5 VOICE", "10 VOICE" }, 0);
    addBool  (ParamIDs::unison,       "Unison",          false);
    addFloat (ParamIDs::unisonDetune, "Unison Detune",   0.0f, 1.0f, 0.28f);
    addFloat (ParamIDs::glide,        "Glide",           0.0f, 1.0f, 0.0f);
    addFloat (ParamIDs::velocitySens, "Velocity Sens",   0.0f, 1.0f, 0.35f);
    addFloat (ParamIDs::masterVolume, "Master Volume",   0.0f, 1.0f, 0.78f);

    // POLY-MOD
    addFloat (ParamIDs::polyFiltEnv,    "Poly-Mod Filter Env", -1.0f, 1.0f, 0.0f);
    addFloat (ParamIDs::polyOscB,       "Poly-Mod Osc B",      -1.0f, 1.0f, 0.0f);
    addBool  (ParamIDs::polyDestFreqA,  "Poly-Mod Freq A",     false);
    addBool  (ParamIDs::polyDestPwA,    "Poly-Mod PW A",       false);
    addBool  (ParamIDs::polyDestFilter, "Poly-Mod Filter",     false);

    // LFO / WHEEL-MOD
    addFloat (ParamIDs::lfoFreq,        "LFO Frequency",     0.0f, 1.0f, 0.42f);
    addBool  (ParamIDs::lfoSaw,         "LFO Saw",           false);
    addBool  (ParamIDs::lfoTri,         "LFO Triangle",      true);
    addBool  (ParamIDs::lfoSqr,         "LFO Square",        false);
    addFloat (ParamIDs::wheelSourceMix, "Wheel Source Mix",  0.0f, 1.0f, 0.0f);
    addFloat (ParamIDs::wheelInitial,   "Wheel Initial Amt", 0.0f, 1.0f, 0.0f);
    addBool  (ParamIDs::wheelDestFreqA, "Wheel Freq A",      true);
    addBool  (ParamIDs::wheelDestFreqB, "Wheel Freq B",      true);
    addBool  (ParamIDs::wheelDestPwA,   "Wheel PW A",        false);
    addBool  (ParamIDs::wheelDestPwB,   "Wheel PW B",        false);
    addBool  (ParamIDs::wheelDestFilter,"Wheel Filter",      false);

    // OSCILLATOR A
    addFloat (ParamIDs::oscAFreq,  "Osc A Freq",  -24.0f, 24.0f, 0.0f, 1.0f);
    addBool  (ParamIDs::oscASaw,   "Osc A Saw",   true);
    addBool  (ParamIDs::oscAPulse, "Osc A Pulse", false);
    addFloat (ParamIDs::oscAPw,    "Osc A PW",    0.05f, 0.95f, 0.50f);
    addBool  (ParamIDs::oscASync,  "Osc A Sync",  false);

    // OSCILLATOR B
    addFloat (ParamIDs::oscBFreq,   "Osc B Freq",   -24.0f, 24.0f, 0.0f, 1.0f);
    addFloat (ParamIDs::oscBFine,   "Osc B Fine",   -1.0f,  1.0f,  0.08f);
    addBool  (ParamIDs::oscBSaw,    "Osc B Saw",    true);
    addBool  (ParamIDs::oscBTri,    "Osc B Tri",    false);
    addBool  (ParamIDs::oscBPulse,  "Osc B Pulse",  false);
    addFloat (ParamIDs::oscBPw,     "Osc B PW",     0.05f, 0.95f, 0.50f);
    addBool  (ParamIDs::oscBLoFreq, "Osc B LoFreq", false);
    addBool  (ParamIDs::oscBKbd,    "Osc B Kbd",    true);

    // MIXER
    addFloat (ParamIDs::mixOscA,  "Mix Osc A", 0.0f, 1.0f, 0.85f);
    addFloat (ParamIDs::mixOscB,  "Mix Osc B", 0.0f, 1.0f, 0.80f);
    addFloat (ParamIDs::mixNoise, "Mix Noise", 0.0f, 1.0f, 0.0f);

    // FILTER
    addFloat (ParamIDs::filterCutoff,  "Filter Cutoff",  0.0f, 1.0f, 0.52f);
    addFloat (ParamIDs::filterRes,     "Filter Res",     0.0f, 1.0f, 0.25f);
    addFloat (ParamIDs::filterEnvAmt,  "Filter Env Amt", 0.0f, 1.0f, 0.48f);
    addChoice(ParamIDs::filterKbd,     "Filter Kbd",     { "OFF", "HALF", "FULL" }, 1);
    addFloat (ParamIDs::filterAttack,  "Filter Attack",  0.0f, 1.0f, 0.06f);
    addFloat (ParamIDs::filterDecay,   "Filter Decay",   0.0f, 1.0f, 0.42f);
    addFloat (ParamIDs::filterSustain, "Filter Sustain", 0.0f, 1.0f, 0.45f);
    addFloat (ParamIDs::filterRelease, "Filter Release", 0.0f, 1.0f, 0.35f);

    // AMPLIFIER
    addFloat (ParamIDs::ampAttack,  "Amp Attack",  0.0f, 1.0f, 0.03f);
    addFloat (ParamIDs::ampDecay,   "Amp Decay",   0.0f, 1.0f, 0.35f);
    addFloat (ParamIDs::ampSustain, "Amp Sustain", 0.0f, 1.0f, 0.85f);
    addFloat (ParamIDs::ampRelease, "Amp Release", 0.0f, 1.0f, 0.32f);

    // COMPANION FX
    addBool  (ParamIDs::fxChorusOn,      "Chorus On",      false);
    addFloat (ParamIDs::fxChorusMix,     "Chorus Mix",     0.0f, 1.0f, 0.35f);
    addBool  (ParamIDs::fxDelayOn,       "Delay On",       false);
    addFloat (ParamIDs::fxDelayTime,     "Delay Time",     0.0f, 1.0f, 0.38f);
    addFloat (ParamIDs::fxDelayFeedback, "Delay Feedback", 0.0f, 1.0f, 0.35f);
    addFloat (ParamIDs::fxDelayMix,      "Delay Mix",      0.0f, 1.0f, 0.24f);
    addBool  (ParamIDs::fxReverbOn,      "Reverb On",      false);
    addFloat (ParamIDs::fxReverbSize,    "Reverb Size",    0.0f, 1.0f, 0.55f);
    addFloat (ParamIDs::fxReverbMix,     "Reverb Mix",     0.0f, 1.0f, 0.22f);

    return { p.begin(), p.end() };
}

void ProphetXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    synth.prepare(sampleRate);
    synth.setParams(readParamsFromApvts());
    keyboardState.reset();
    for (auto& s : scopeL) s.store(0.0f, std::memory_order_relaxed);
    for (auto& s : scopeR) s.store(0.0f, std::memory_order_relaxed);
    scopeWritePos.store(0, std::memory_order_release);
}

void ProphetXAudioProcessor::releaseResources()
{
    synth.allNotesOff();
}

bool ProphetXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto& mainOut = layouts.getMainOutputChannelSet();
    return mainOut == juce::AudioChannelSet::mono() || mainOut == juce::AudioChannelSet::stereo();
}

ProphetParams ProphetXAudioProcessor::readParamsFromApvts() const noexcept
{
    auto rd = [](std::atomic<float>* ptr) noexcept -> float {
        return ptr ? ptr->load(std::memory_order_relaxed) : 0.0f;
    };

    ProphetParams p;
    p.filterRev      = static_cast<int>(std::round(rd(raw.filterRev)));
    p.vintage        = rd(raw.vintage);
    p.voiceMode      = static_cast<int>(std::round(rd(raw.voiceMode)));
    p.unison         = rd(raw.unison) >= 0.5f;
    p.unisonDetune   = rd(raw.unisonDetune);
    p.glide          = rd(raw.glide);
    p.velocitySens   = rd(raw.velocitySens);
    p.masterVolume   = rd(raw.masterVolume);

    p.polyFiltEnv    = rd(raw.polyFiltEnv);
    p.polyOscB       = rd(raw.polyOscB);
    p.polyDestFreqA  = rd(raw.polyDestFreqA) >= 0.5f;
    p.polyDestPwA    = rd(raw.polyDestPwA) >= 0.5f;
    p.polyDestFilter = rd(raw.polyDestFilter) >= 0.5f;

    p.lfoFreq        = rd(raw.lfoFreq);
    p.lfoSaw         = rd(raw.lfoSaw) >= 0.5f;
    p.lfoTri         = rd(raw.lfoTri) >= 0.5f;
    p.lfoSqr         = rd(raw.lfoSqr) >= 0.5f;
    p.wheelSourceMix = rd(raw.wheelSourceMix);
    p.wheelInitial   = rd(raw.wheelInitial);
    p.wheelDestFreqA = rd(raw.wheelDestFreqA) >= 0.5f;
    p.wheelDestFreqB = rd(raw.wheelDestFreqB) >= 0.5f;
    p.wheelDestPwA   = rd(raw.wheelDestPwA) >= 0.5f;
    p.wheelDestPwB   = rd(raw.wheelDestPwB) >= 0.5f;
    p.wheelDestFilter= rd(raw.wheelDestFilter) >= 0.5f;

    p.oscAFreq       = rd(raw.oscAFreq);
    p.oscASaw        = rd(raw.oscASaw) >= 0.5f;
    p.oscAPulse      = rd(raw.oscAPulse) >= 0.5f;
    p.oscAPw         = rd(raw.oscAPw);
    p.oscASync       = rd(raw.oscASync) >= 0.5f;

    p.oscBFreq       = rd(raw.oscBFreq);
    p.oscBFine       = rd(raw.oscBFine);
    p.oscBSaw        = rd(raw.oscBSaw) >= 0.5f;
    p.oscBTri        = rd(raw.oscBTri) >= 0.5f;
    p.oscBPulse      = rd(raw.oscBPulse) >= 0.5f;
    p.oscBPw         = rd(raw.oscBPw);
    p.oscBLoFreq     = rd(raw.oscBLoFreq) >= 0.5f;
    p.oscBKbd        = rd(raw.oscBKbd) >= 0.5f;

    p.mixOscA        = rd(raw.mixOscA);
    p.mixOscB        = rd(raw.mixOscB);
    p.mixNoise       = rd(raw.mixNoise);

    p.filterCutoff   = rd(raw.filterCutoff);
    p.filterRes      = rd(raw.filterRes);
    p.filterEnvAmt   = rd(raw.filterEnvAmt);
    p.filterKbd      = static_cast<int>(std::round(rd(raw.filterKbd)));
    p.filterAttack   = rd(raw.filterAttack);
    p.filterDecay    = rd(raw.filterDecay);
    p.filterSustain  = rd(raw.filterSustain);
    p.filterRelease  = rd(raw.filterRelease);

    p.ampAttack      = rd(raw.ampAttack);
    p.ampDecay       = rd(raw.ampDecay);
    p.ampSustain     = rd(raw.ampSustain);
    p.ampRelease     = rd(raw.ampRelease);

    p.fxChorusOn     = rd(raw.fxChorusOn) >= 0.5f;
    p.fxChorusMix    = rd(raw.fxChorusMix);
    p.fxDelayOn      = rd(raw.fxDelayOn) >= 0.5f;
    p.fxDelayTime    = rd(raw.fxDelayTime);
    p.fxDelayFeedback= rd(raw.fxDelayFeedback);
    p.fxDelayMix     = rd(raw.fxDelayMix);
    p.fxReverbOn     = rd(raw.fxReverbOn) >= 0.5f;
    p.fxReverbSize   = rd(raw.fxReverbSize);
    p.fxReverbMix    = rd(raw.fxReverbMix);

    return p;
}

void ProphetXAudioProcessor::handleMidiMessage(const juce::MidiMessage& msg) noexcept
{
    if (msg.isNoteOn())
    {
        synth.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
    }
    else if (msg.isNoteOff())
    {
        synth.noteOff(msg.getNoteNumber());
    }
    else if (msg.isPitchWheel())
    {
        const float bend = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
        synth.setPitchBend(bend);
        uiPitchBend.store(bend, std::memory_order_relaxed);
    }
    else if (msg.isController())
    {
        const int cc = msg.getControllerNumber();
        const float val = static_cast<float>(msg.getControllerValue()) / 127.0f;
        if (cc == 1) // Mod wheel
        {
            synth.setModWheel(val);
            uiModWheel.store(val, std::memory_order_relaxed);
        }
        else if (cc == 64) // Sustain pedal
        {
            synth.setSustainPedal(msg.getControllerValue() >= 64);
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

void ProphetXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    if (numChannels <= 0)
        return;
    buffer.clear();

    // Merge on-screen keyboard events
#if !NT_JUCE_IN_PROCESS
    keyboardState.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    // Sync UI wheel drags into synth (acquire pairs with release in setPitchBendFromUi/setModWheelFromUi)
    if (pitchBendDirty.exchange(false, std::memory_order_acquire))
        synth.setPitchBend(uiPitchBend.load(std::memory_order_relaxed));
    if (modWheelDirty.exchange(false, std::memory_order_acquire))
        synth.setModWheel(uiModWheel.load(std::memory_order_relaxed));

    // Update synth parameters snapshot
    synth.setParams(readParamsFromApvts());

    float* outL = buffer.getWritePointer(0);
    float* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    int sampleIdx = 0;
    int writePos = scopeWritePos.load(std::memory_order_relaxed);

    auto emitSample = [&](float l, float r) noexcept {
        if (outR != nullptr)
        {
            outL[sampleIdx] = l;
            outR[sampleIdx] = r;
        }
        else
        {
            outL[sampleIdx] = 0.5f * (l + r);
        }
        scopeL[static_cast<size_t>(writePos)].store(l, std::memory_order_relaxed);
        scopeR[static_cast<size_t>(writePos)].store(r, std::memory_order_relaxed);
        writePos = static_cast<int>(static_cast<unsigned>(writePos + 1) & static_cast<unsigned>(kScopeSize - 1));
        ++sampleIdx;
    };

    for (const auto metadata : midiMessages)
    {
        const int eventPos = std::clamp(metadata.samplePosition, 0, numSamples);
        while (sampleIdx < eventPos)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            emitSample(l, r);
        }
        handleMidiMessage(metadata.getMessage());
    }

    while (sampleIdx < numSamples)
    {
        float l = 0.0f, r = 0.0f;
        synth.renderSample(l, r);
        emitSample(l, r);
    }

    scopeWritePos.store(writePos, std::memory_order_release);
}

void ProphetXAudioProcessor::applyFactoryPreset(int index)
{
    const int clamped = std::clamp(index, 0, static_cast<int>(factoryPresets.size()) - 1);
    currentPresetIndex.store(clamped, std::memory_order_relaxed);
    const auto& p = factoryPresets[static_cast<size_t>(clamped)].params;

    auto setParam = [this](const char* id, float plainVal) {
        if (auto* param = apvts.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(plainVal));
    };

    setParam(ParamIDs::filterRev,      static_cast<float>(p.filterRev));
    setParam(ParamIDs::vintage,        p.vintage);
    setParam(ParamIDs::voiceMode,      static_cast<float>(p.voiceMode));
    setParam(ParamIDs::unison,         p.unison ? 1.0f : 0.0f);
    setParam(ParamIDs::unisonDetune,   p.unisonDetune);
    setParam(ParamIDs::glide,          p.glide);
    setParam(ParamIDs::velocitySens,   p.velocitySens);
    setParam(ParamIDs::masterVolume,   p.masterVolume);

    setParam(ParamIDs::polyFiltEnv,    p.polyFiltEnv);
    setParam(ParamIDs::polyOscB,       p.polyOscB);
    setParam(ParamIDs::polyDestFreqA,  p.polyDestFreqA ? 1.0f : 0.0f);
    setParam(ParamIDs::polyDestPwA,    p.polyDestPwA ? 1.0f : 0.0f);
    setParam(ParamIDs::polyDestFilter, p.polyDestFilter ? 1.0f : 0.0f);

    setParam(ParamIDs::lfoFreq,        p.lfoFreq);
    setParam(ParamIDs::lfoSaw,         p.lfoSaw ? 1.0f : 0.0f);
    setParam(ParamIDs::lfoTri,         p.lfoTri ? 1.0f : 0.0f);
    setParam(ParamIDs::lfoSqr,         p.lfoSqr ? 1.0f : 0.0f);
    setParam(ParamIDs::wheelSourceMix, p.wheelSourceMix);
    setParam(ParamIDs::wheelInitial,   p.wheelInitial);
    setParam(ParamIDs::wheelDestFreqA, p.wheelDestFreqA ? 1.0f : 0.0f);
    setParam(ParamIDs::wheelDestFreqB, p.wheelDestFreqB ? 1.0f : 0.0f);
    setParam(ParamIDs::wheelDestPwA,   p.wheelDestPwA ? 1.0f : 0.0f);
    setParam(ParamIDs::wheelDestPwB,   p.wheelDestPwB ? 1.0f : 0.0f);
    setParam(ParamIDs::wheelDestFilter,p.wheelDestFilter ? 1.0f : 0.0f);

    setParam(ParamIDs::oscAFreq,       p.oscAFreq);
    setParam(ParamIDs::oscASaw,        p.oscASaw ? 1.0f : 0.0f);
    setParam(ParamIDs::oscAPulse,      p.oscAPulse ? 1.0f : 0.0f);
    setParam(ParamIDs::oscAPw,         p.oscAPw);
    setParam(ParamIDs::oscASync,       p.oscASync ? 1.0f : 0.0f);

    setParam(ParamIDs::oscBFreq,       p.oscBFreq);
    setParam(ParamIDs::oscBFine,       p.oscBFine);
    setParam(ParamIDs::oscBSaw,        p.oscBSaw ? 1.0f : 0.0f);
    setParam(ParamIDs::oscBTri,        p.oscBTri ? 1.0f : 0.0f);
    setParam(ParamIDs::oscBPulse,      p.oscBPulse ? 1.0f : 0.0f);
    setParam(ParamIDs::oscBPw,         p.oscBPw);
    setParam(ParamIDs::oscBLoFreq,     p.oscBLoFreq ? 1.0f : 0.0f);
    setParam(ParamIDs::oscBKbd,        p.oscBKbd ? 1.0f : 0.0f);

    setParam(ParamIDs::mixOscA,        p.mixOscA);
    setParam(ParamIDs::mixOscB,        p.mixOscB);
    setParam(ParamIDs::mixNoise,       p.mixNoise);

    setParam(ParamIDs::filterCutoff,   p.filterCutoff);
    setParam(ParamIDs::filterRes,      p.filterRes);
    setParam(ParamIDs::filterEnvAmt,   p.filterEnvAmt);
    setParam(ParamIDs::filterKbd,      static_cast<float>(p.filterKbd));
    setParam(ParamIDs::filterAttack,   p.filterAttack);
    setParam(ParamIDs::filterDecay,    p.filterDecay);
    setParam(ParamIDs::filterSustain,  p.filterSustain);
    setParam(ParamIDs::filterRelease,  p.filterRelease);

    setParam(ParamIDs::ampAttack,      p.ampAttack);
    setParam(ParamIDs::ampDecay,       p.ampDecay);
    setParam(ParamIDs::ampSustain,     p.ampSustain);
    setParam(ParamIDs::ampRelease,     p.ampRelease);

    setParam(ParamIDs::fxChorusOn,      p.fxChorusOn ? 1.0f : 0.0f);
    setParam(ParamIDs::fxChorusMix,     p.fxChorusMix);
    setParam(ParamIDs::fxDelayOn,       p.fxDelayOn ? 1.0f : 0.0f);
    setParam(ParamIDs::fxDelayTime,     p.fxDelayTime);
    setParam(ParamIDs::fxDelayFeedback, p.fxDelayFeedback);
    setParam(ParamIDs::fxDelayMix,      p.fxDelayMix);
    setParam(ParamIDs::fxReverbOn,      p.fxReverbOn ? 1.0f : 0.0f);
    setParam(ParamIDs::fxReverbSize,    p.fxReverbSize);
    setParam(ParamIDs::fxReverbMix,     p.fxReverbMix);
}

const juce::String ProphetXAudioProcessor::getProgramName(int index)
{
    if (index >= 0 && index < static_cast<int>(factoryPresets.size()))
    {
        const auto& pr = factoryPresets[static_cast<size_t>(index)];
        return juce::String(pr.bankPatch) + " " + pr.name;
    }
    return {};
}

void ProphetXAudioProcessor::setPitchBendFromUi(float normMinus1To1) noexcept
{
    uiPitchBend.store(dsp::clampf(normMinus1To1, -1.0f, 1.0f), std::memory_order_relaxed);
    pitchBendDirty.store(true, std::memory_order_release);
}

void ProphetXAudioProcessor::setModWheelFromUi(float norm0To1) noexcept
{
    uiModWheel.store(dsp::clampf(norm0To1, 0.0f, 1.0f), std::memory_order_relaxed);
    modWheelDirty.store(true, std::memory_order_release);
}

void ProphetXAudioProcessor::copyScopeData(std::array<float, kScopeSize>& leftOut,
                                           std::array<float, kScopeSize>& rightOut) const noexcept
{
    const int pos = scopeWritePos.load(std::memory_order_acquire);
    for (int i = 0; i < kScopeSize; ++i)
    {
        const int idx = (pos + i) & (kScopeSize - 1);
        leftOut[static_cast<size_t>(i)]  = scopeL[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
        rightOut[static_cast<size_t>(i)] = scopeR[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
    }
}

void ProphetXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("presetIndex", currentPresetIndex.load(std::memory_order_relaxed), nullptr);
    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void ProphetXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (data == nullptr || sizeInBytes <= 0)
        return;

    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            const int idx = static_cast<int>(tree.getProperty("presetIndex", 0));
            currentPresetIndex.store(std::clamp(idx, 0, static_cast<int>(factoryPresets.size()) - 1),
                                     std::memory_order_relaxed);
            apvts.replaceState(tree);
        }
    }
}

juce::AudioProcessorEditor* ProphetXAudioProcessor::createEditor()
{
    return new ProphetXAudioProcessorEditor(*this);
}

} // namespace prophetx

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new prophetx::ProphetXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_prophetx(juce::AudioProcessor& processor) {
    return static_cast<prophetx::ProphetXAudioProcessor&>(processor).apvts;
}
