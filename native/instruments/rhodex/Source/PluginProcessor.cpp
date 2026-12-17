#include "PluginProcessor.h"
#include "PluginEditor.h"

#include <algorithm>
#include <cmath>

RhodexAudioProcessor::RhodexAudioProcessor()
    : AudioProcessor(BusesProperties()
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "RHODEX_STATE", createParameterLayout()) {
    pModel          = apvts.getRawParameterValue("model");
    pVoicing        = apvts.getRawParameterValue("voicing");
    pBark           = apvts.getRawParameterValue("bark");
    pBell           = apvts.getRawParameterValue("bell");
    pHammerHardness = apvts.getRawParameterValue("hammerHardness");
    pDecay          = apvts.getRawParameterValue("decay");
    pRelease        = apvts.getRawParameterValue("release");
    pMechNoise      = apvts.getRawParameterValue("mechNoise");
    pAge            = apvts.getRawParameterValue("age");
    pStereoWidth    = apvts.getRawParameterValue("stereoWidth");
    pVelocityCurve  = apvts.getRawParameterValue("velocityCurve");

    pBass           = apvts.getRawParameterValue("bass");
    pMid            = apvts.getRawParameterValue("mid");
    pTreble         = apvts.getRawParameterValue("treble");
    pTubeDrive      = apvts.getRawParameterValue("tubeDrive");
    pCabType        = apvts.getRawParameterValue("cabType");

    pTremoloOn      = apvts.getRawParameterValue("tremoloOn");
    pTremoloRate    = apvts.getRawParameterValue("tremoloRate");
    pTremoloDepth   = apvts.getRawParameterValue("tremoloDepth");
    pTremoloStereo  = apvts.getRawParameterValue("tremoloStereo");

    pPhaserOn       = apvts.getRawParameterValue("phaserOn");
    pPhaserRate     = apvts.getRawParameterValue("phaserRate");
    pPhaserDepth    = apvts.getRawParameterValue("phaserDepth");
    pPhaserFeedback = apvts.getRawParameterValue("phaserFeedback");
    pPhaserMix      = apvts.getRawParameterValue("phaserMix");

    pChorusOn       = apvts.getRawParameterValue("chorusOn");
    pChorusRate     = apvts.getRawParameterValue("chorusRate");
    pChorusDepth    = apvts.getRawParameterValue("chorusDepth");
    pChorusMix      = apvts.getRawParameterValue("chorusMix");

    pReverbOn       = apvts.getRawParameterValue("reverbOn");
    pReverbMix      = apvts.getRawParameterValue("reverbMix");
    pReverbSize     = apvts.getRawParameterValue("reverbSize");
    pReverbDamping  = apvts.getRawParameterValue("reverbDamping");

    pVolume         = apvts.getRawParameterValue("volume");

    for (int i = 0; i < kScopeSize; ++i) {
        scopeL[static_cast<size_t>(i)].store(0.0f, std::memory_order_relaxed);
        scopeR[static_cast<size_t>(i)].store(0.0f, std::memory_order_relaxed);
    }

    keyboardState.addListener(this);
    loadFactoryPreset(0);
}

RhodexAudioProcessor::~RhodexAudioProcessor() {
    keyboardState.removeListener(this);
}

void RhodexAudioProcessor::handleNoteOn(juce::MidiKeyboardState*, int /*midiChannel*/,
                                        int midiNoteNumber, float velocity) {
    const uint32_t w = uiMidiWrite.load(std::memory_order_relaxed);
    const uint32_t r = uiMidiRead.load(std::memory_order_acquire);
    if ((w - r) < kUiMidiQueueSize) {
        uiMidiQueue[w & (kUiMidiQueueSize - 1u)] = { true, midiNoteNumber, velocity };
        uiMidiWrite.store(w + 1u, std::memory_order_release);
    }
}

void RhodexAudioProcessor::handleNoteOff(juce::MidiKeyboardState*, int /*midiChannel*/,
                                         int midiNoteNumber, float /*velocity*/) {
    const uint32_t w = uiMidiWrite.load(std::memory_order_relaxed);
    const uint32_t r = uiMidiRead.load(std::memory_order_acquire);
    if ((w - r) < kUiMidiQueueSize) {
        uiMidiQueue[w & (kUiMidiQueueSize - 1u)] = { false, midiNoteNumber, 0.0f };
        uiMidiWrite.store(w + 1u, std::memory_order_release);
    }
}

juce::AudioProcessorValueTreeState::ParameterLayout RhodexAudioProcessor::createParameterLayout() {
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    auto pct = [](const juce::String& id, const juce::String& name, float def) {
        return std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID{ id, 1 }, name,
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def,
            juce::AudioParameterFloatAttributes().withStringFromValueFunction(
                [](float v, int) { return juce::String(static_cast<int>(std::round(v * 100.0f))) + "%"; }
            ));
    };

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "model", 1 }, "Rhodes Model",
        juce::StringArray{ "Mk I '73 Stage", "Suitcase '75", "Mk II '80", "Dyno-My-Piano", "Studio Fat" }, 1));

    params.push_back(pct("voicing",        "Voicing",         0.46f));
    params.push_back(pct("bark",           "Bark / Pickup",   0.58f));
    params.push_back(pct("bell",           "Tine Bell",       0.52f));
    params.push_back(pct("hammerHardness", "Hammer Tip",      0.48f));
    params.push_back(pct("decay",          "Sustain Decay",   0.62f));
    params.push_back(pct("release",        "Damper Release",  0.42f));
    params.push_back(pct("mechNoise",      "Mech / Keybed",   0.36f));
    params.push_back(pct("age",            "Vintage Age",     0.35f));
    params.push_back(pct("stereoWidth",    "Harp Stereo",     0.28f));
    params.push_back(pct("velocityCurve",  "Vel Response",    0.50f));

    params.push_back(pct("bass",           "Preamp Bass",     0.62f));
    params.push_back(pct("mid",            "Preamp Mid/Dyno", 0.52f));
    params.push_back(pct("treble",         "Preamp Treble",   0.54f));
    params.push_back(pct("tubeDrive",      "Tube Drive",      0.30f));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "cabType", 1 }, "Cabinet",
        juce::StringArray{ "Suitcase 4x12", "Twin 2x12", "Warm Studio", "Direct DI" }, 0));

    params.push_back(std::make_unique<juce::AudioParameterBool>(juce::ParameterID{ "tremoloOn", 1 }, "Vibrato On", true));
    params.push_back(pct("tremoloRate",    "Vibrato Rate",    0.38f));
    params.push_back(pct("tremoloDepth",   "Vibrato Depth",   0.48f));
    params.push_back(pct("tremoloStereo",  "Vibrato Stereo",  0.90f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(juce::ParameterID{ "phaserOn", 1 }, "Phaser On", false));
    params.push_back(pct("phaserRate",     "Phaser Rate",     0.25f));
    params.push_back(pct("phaserDepth",    "Phaser Depth",    0.65f));
    params.push_back(pct("phaserFeedback", "Phaser Feedback", 0.52f));
    params.push_back(pct("phaserMix",      "Phaser Mix",      0.50f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(juce::ParameterID{ "chorusOn", 1 }, "Chorus On", false));
    params.push_back(pct("chorusRate",     "Chorus Rate",     0.28f));
    params.push_back(pct("chorusDepth",    "Chorus Depth",    0.48f));
    params.push_back(pct("chorusMix",      "Chorus Mix",      0.38f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(juce::ParameterID{ "reverbOn", 1 }, "Reverb On", true));
    params.push_back(pct("reverbMix",      "Reverb Mix",      0.22f));
    params.push_back(pct("reverbSize",     "Reverb Size",     0.46f));
    params.push_back(pct("reverbDamping",  "Reverb Damp",     0.45f));

    params.push_back(pct("volume",         "Master Volume",   0.78f));

    return { params.begin(), params.end() };
}

rhodex::RhodesParams RhodexAudioProcessor::readParamsFromAPVTS() const noexcept {
    rhodex::RhodesParams p;
    p.model          = static_cast<rhodex::RhodesModel>(static_cast<int>(std::round(pModel->load(std::memory_order_relaxed))));
    p.voicing        = pVoicing->load(std::memory_order_relaxed);
    p.bark           = pBark->load(std::memory_order_relaxed);
    p.bell           = pBell->load(std::memory_order_relaxed);
    p.hammerHardness = pHammerHardness->load(std::memory_order_relaxed);
    p.decay          = pDecay->load(std::memory_order_relaxed);
    p.release        = pRelease->load(std::memory_order_relaxed);
    p.mechNoise      = pMechNoise->load(std::memory_order_relaxed);
    p.age            = pAge->load(std::memory_order_relaxed);
    p.stereoWidth    = pStereoWidth->load(std::memory_order_relaxed);
    p.velocityCurve  = pVelocityCurve->load(std::memory_order_relaxed);

    p.bass           = pBass->load(std::memory_order_relaxed);
    p.mid            = pMid->load(std::memory_order_relaxed);
    p.treble         = pTreble->load(std::memory_order_relaxed);
    p.tubeDrive      = pTubeDrive->load(std::memory_order_relaxed);
    p.cabType        = static_cast<rhodex::CabType>(static_cast<int>(std::round(pCabType->load(std::memory_order_relaxed))));

    p.tremoloOn      = pTremoloOn->load(std::memory_order_relaxed) >= 0.5f;
    p.tremoloRate    = pTremoloRate->load(std::memory_order_relaxed);
    p.tremoloDepth   = pTremoloDepth->load(std::memory_order_relaxed);
    p.tremoloStereo  = pTremoloStereo->load(std::memory_order_relaxed);

    p.phaserOn       = pPhaserOn->load(std::memory_order_relaxed) >= 0.5f;
    p.phaserRate     = pPhaserRate->load(std::memory_order_relaxed);
    p.phaserDepth    = pPhaserDepth->load(std::memory_order_relaxed);
    p.phaserFeedback = pPhaserFeedback->load(std::memory_order_relaxed);
    p.phaserMix      = pPhaserMix->load(std::memory_order_relaxed);

    p.chorusOn       = pChorusOn->load(std::memory_order_relaxed) >= 0.5f;
    p.chorusRate     = pChorusRate->load(std::memory_order_relaxed);
    p.chorusDepth    = pChorusDepth->load(std::memory_order_relaxed);
    p.chorusMix      = pChorusMix->load(std::memory_order_relaxed);

    p.reverbOn       = pReverbOn->load(std::memory_order_relaxed) >= 0.5f;
    p.reverbMix      = pReverbMix->load(std::memory_order_relaxed);
    p.reverbSize     = pReverbSize->load(std::memory_order_relaxed);
    p.reverbDamping  = pReverbDamping->load(std::memory_order_relaxed);

    p.volume         = pVolume->load(std::memory_order_relaxed);
    return p;
}

void RhodexAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/) {
    currentSampleRate = std::max(8000.0, sampleRate);
    for (auto& n : hostHeldNotes) n.store(false, std::memory_order_relaxed);
    engine.prepare(currentSampleRate);
    // Report total PDC (dual 4x oversamplers + 1.5 ms lookahead limiter)
    setLatencySamples(engine.getLatencySamples());
    uiMidiRead.store(uiMidiWrite.load(std::memory_order_acquire), std::memory_order_release);
}

void RhodexAudioProcessor::releaseResources() {
    engine.reset();
}

bool RhodexAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    const auto& out = layouts.getMainOutputChannelSet();
    return (out == juce::AudioChannelSet::stereo() || out == juce::AudioChannelSet::mono());
}

void RhodexAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    if (numChannels <= 0) return;

    buffer.clear();

    const auto params = readParamsFromAPVTS();

    // Lock-free drain of UI keyboard events (zero mutexes in processBlock!)
    {
        uint32_t r = uiMidiRead.load(std::memory_order_relaxed);
        const uint32_t w = uiMidiWrite.load(std::memory_order_acquire);
        while (r != w) {
            const auto& ev = uiMidiQueue[r & (kUiMidiQueueSize - 1u)];
            if (ev.isNoteOn) engine.noteOn(ev.note, ev.velocity, params);
            else             engine.noteOff(ev.note, params);
            ++r;
        }
        uiMidiRead.store(r, std::memory_order_release);
    }

    auto* outL = buffer.getWritePointer(0);
    auto* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;

    auto midiIt = midiMessages.cbegin();
    const auto midiEnd = midiMessages.cend();

    // Applies one MIDI message. Also runs for a 0-sample block, so a note-off there is not lost.
    auto handleMsg = [&](const juce::MidiMessage& msg) {
        if (msg.isNoteOn()) {
            hostHeldNotes[static_cast<size_t>(msg.getNoteNumber())].store(true, std::memory_order_relaxed);
            engine.noteOn(msg.getNoteNumber(), msg.getFloatVelocity(), params);
        } else if (msg.isNoteOff()) {
            hostHeldNotes[static_cast<size_t>(msg.getNoteNumber())].store(false, std::memory_order_relaxed);
            engine.noteOff(msg.getNoteNumber(), params);
        } else if (msg.isSustainPedalOn()) {
            engine.setSustainPedal(true, params);
        } else if (msg.isSustainPedalOff()) {
            engine.setSustainPedal(false, params);
        } else if (msg.isPitchWheel()) {
            float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            engine.setPitchBend(norm * 2.0f);
        } else if (msg.isAllSoundOff()) {
            // CC120: silence voices and tails (reverb, cab, limiter) at once.
            for (auto& n : hostHeldNotes) n.store(false, std::memory_order_relaxed);
            engine.reset();
        } else if (msg.isAllNotesOff()) {
            for (auto& n : hostHeldNotes) n.store(false, std::memory_order_relaxed);
            engine.allNotesOff(params);
        }
    };

    float blockPeakL = 0.0f;
    float blockPeakR = 0.0f;
    int wPos = scopeWritePos.load(std::memory_order_relaxed);

    for (int i = 0; i < numSamples; ++i) {
        while (midiIt != midiEnd && (*midiIt).samplePosition <= i) {
            handleMsg((*midiIt).getMessage());
            ++midiIt;
        }

        float sL = 0.0f;
        float sR = 0.0f;
        engine.processSample(params, sL, sR);

        if (outR != nullptr) {
            outL[i] = sL;
            outR[i] = sR;
        } else {
            outL[i] = 0.5f * (sL + sR);
        }

        blockPeakL = std::max(blockPeakL, std::abs(sL));
        blockPeakR = std::max(blockPeakR, std::abs(sR));

        if ((i & 1) == 0) {
            scopeL[static_cast<size_t>(wPos)].store(sL, std::memory_order_relaxed);
            scopeR[static_cast<size_t>(wPos)].store(sR, std::memory_order_relaxed);
            wPos = (wPos + 1) & (kScopeSize - 1);
        }
    }

    // Events left over (all of them in a 0-sample block, or positioned past the end).
    while (midiIt != midiEnd) {
        handleMsg((*midiIt).getMessage());
        ++midiIt;
    }

    scopeWritePos.store(wPos, std::memory_order_relaxed);

    // Exact SR-invariant peak meter decay (~80 ms)
    const float decay = static_cast<float>(std::exp(-static_cast<double>(numSamples) / (0.08 * currentSampleRate)));
    float prevL = meterPeakL.load(std::memory_order_relaxed);
    float prevR = meterPeakR.load(std::memory_order_relaxed);
    meterPeakL.store(std::max(blockPeakL, prevL * decay), std::memory_order_relaxed);
    meterPeakR.store(std::max(blockPeakR, prevR * decay), std::memory_order_relaxed);

    lampL.store(engine.getLampL(), std::memory_order_relaxed);
    lampR.store(engine.getLampR(), std::memory_order_relaxed);
    activeVoices.store(engine.getActiveVoiceCount(), std::memory_order_relaxed);
    sustainDown.store(engine.isSustainDown(), std::memory_order_relaxed);
    tremoloEnabledAtomic.store(params.tremoloOn, std::memory_order_relaxed);
}

void RhodexAudioProcessor::copyScopeBuffer(std::array<float, kScopeSize>& destL,
                                           std::array<float, kScopeSize>& destR) const noexcept {
    int start = scopeWritePos.load(std::memory_order_relaxed);
    for (int i = 0; i < kScopeSize; ++i) {
        int idx = (start + i) & (kScopeSize - 1);
        destL[static_cast<size_t>(i)] = scopeL[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
        destR[static_cast<size_t>(i)] = scopeR[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
    }
}

int RhodexAudioProcessor::getNumPrograms() {
    return static_cast<int>(rhodex::getFactoryPresets().size());
}

int RhodexAudioProcessor::getCurrentProgram() {
    return currentPresetIndex;
}

void RhodexAudioProcessor::setCurrentProgram(int index) {
    loadFactoryPreset(index);
}

const juce::String RhodexAudioProcessor::getProgramName(int index) {
    const auto& presets = rhodex::getFactoryPresets();
    int idx = juce::jlimit(0, static_cast<int>(presets.size()) - 1, index);
    return presets[static_cast<size_t>(idx)].name;
}

void RhodexAudioProcessor::changeProgramName(int, const juce::String&) {}

void RhodexAudioProcessor::loadFactoryPreset(int index) {
    const auto& presets = rhodex::getFactoryPresets();
    currentPresetIndex = juce::jlimit(0, static_cast<int>(presets.size()) - 1, index);
    const auto& p = presets[static_cast<size_t>(currentPresetIndex)].params;

    auto setFloat = [this](const juce::String& id, float value) {
        if (auto* param = apvts.getParameter(id)) {
            param->setValueNotifyingHost(param->convertTo0to1(value));
        }
    };
    auto setChoice = [this](const juce::String& id, int choiceIdx) {
        if (auto* param = apvts.getParameter(id)) {
            param->setValueNotifyingHost(param->convertTo0to1(static_cast<float>(choiceIdx)));
        }
    };
    auto setBool = [this](const juce::String& id, bool b) {
        if (auto* param = apvts.getParameter(id)) {
            param->setValueNotifyingHost(b ? 1.0f : 0.0f);
        }
    };

    setChoice("model",          static_cast<int>(p.model));
    setFloat("voicing",         p.voicing);
    setFloat("bark",            p.bark);
    setFloat("bell",            p.bell);
    setFloat("hammerHardness",  p.hammerHardness);
    setFloat("decay",           p.decay);
    setFloat("release",         p.release);
    setFloat("mechNoise",       p.mechNoise);
    setFloat("age",             p.age);
    setFloat("stereoWidth",     p.stereoWidth);
    setFloat("velocityCurve",   p.velocityCurve);

    setFloat("bass",            p.bass);
    setFloat("mid",             p.mid);
    setFloat("treble",          p.treble);
    setFloat("tubeDrive",       p.tubeDrive);
    setChoice("cabType",        static_cast<int>(p.cabType));

    setBool("tremoloOn",        p.tremoloOn);
    setFloat("tremoloRate",     p.tremoloRate);
    setFloat("tremoloDepth",    p.tremoloDepth);
    setFloat("tremoloStereo",   p.tremoloStereo);

    setBool("phaserOn",         p.phaserOn);
    setFloat("phaserRate",      p.phaserRate);
    setFloat("phaserDepth",     p.phaserDepth);
    setFloat("phaserFeedback",  p.phaserFeedback);
    setFloat("phaserMix",       p.phaserMix);

    setBool("chorusOn",         p.chorusOn);
    setFloat("chorusRate",      p.chorusRate);
    setFloat("chorusDepth",     p.chorusDepth);
    setFloat("chorusMix",       p.chorusMix);

    setBool("reverbOn",         p.reverbOn);
    setFloat("reverbMix",       p.reverbMix);
    setFloat("reverbSize",      p.reverbSize);
    setFloat("reverbDamping",   p.reverbDamping);

    setFloat("volume",          p.volume);
}

void RhodexAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", kStateSchemaVersion, nullptr);
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    if (xml) {
        xml->setAttribute("schemaVersion", kStateSchemaVersion);
        xml->setAttribute("presetIndex", currentPresetIndex);
        copyXmlToBinary(*xml, destData);
    }
}

void RhodexAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xml(getXmlFromBinary(data, sizeInBytes));
    if (xml && xml->hasTagName(apvts.state.getType())) {
        currentPresetIndex = xml->getIntAttribute("presetIndex", 0);
        apvts.replaceState(juce::ValueTree::fromXml(*xml));
    }
}

juce::AudioProcessorEditor* RhodexAudioProcessor::createEditor() {
    return new RhodexAudioProcessorEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new RhodexAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_rhodex(juce::AudioProcessor& processor) {
    return static_cast<RhodexAudioProcessor&>(processor).getAPVTS();
}
