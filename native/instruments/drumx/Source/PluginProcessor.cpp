#include "PluginProcessor.h"
#include "UI/PluginEditor.h"

juce::String DrumXAudioProcessor::voiceParamId(int voiceIdx, const char* suffix) {
    return "v" + juce::String(voiceIdx) + "_" + juce::String(suffix);
}

juce::AudioProcessorValueTreeState::ParameterLayout DrumXAudioProcessor::createParameterLayout() {
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    // Default Studio Maple preset values for initial layout defaults
    drumx::DrumEngine tempEngine;
    const auto& defKit = tempEngine.getKitPreset(0);

    for (int v = 0; v < drumx::NumVoices; ++v) {
        const auto& vp = defKit.voices[v];
        juce::String vName = drumx::voiceName(v);

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "tune"), 1), vName + " Tune",
            juce::NormalisableRange<float>(-12.0f, 12.0f, 0.05f), vp.tune));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "decay"), 1), vName + " Decay",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.decay));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "tone"), 1), vName + " Tone",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.tone));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "body"), 1), vName + " Body",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.body));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "snap"), 1), vName + " Snap",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.snap));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "pitchEnv"), 1), vName + " Mod",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.pitchEnv));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "drive"), 1), vName + " Drive",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.drive));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "level"), 1), vName + " Level",
            juce::NormalisableRange<float>(0.0f, 1.25f, 0.001f), vp.level));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "pan"), 1), vName + " Pan",
            juce::NormalisableRange<float>(-1.0f, 1.0f, 0.005f), vp.pan));
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(voiceParamId(v, "room"), 1), vName + " Room Send",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), vp.roomSend));
        params.push_back(std::make_unique<juce::AudioParameterBool>(
            juce::ParameterID(voiceParamId(v, "mute"), 1), vName + " Mute", vp.muted));
        params.push_back(std::make_unique<juce::AudioParameterBool>(
            juce::ParameterID(voiceParamId(v, "solo"), 1), vName + " Solo", vp.solo));
    }

    // Room Reverb parameters
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("room_mix", 1), "Room Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.room.mix));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("room_size", 1), "Room Size",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.room.size));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("room_damp", 1), "Room Damping",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.room.damping));

    // Master Fatness Bus parameters
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_punch", 1), "Master Punch",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.master.punch));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_glue", 1), "Bus Glue Comp",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.master.glueComp));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_compmix", 1), "Parallel Comp Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.master.compMix));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_tape", 1), "Analog Tape Drive",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.master.tapeDrive));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_sub", 1), "Sub Weight",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), defKit.master.subWeight));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_out", 1), "Master Output",
        juce::NormalisableRange<float>(0.0f, 1.4f, 0.001f), defKit.master.outputGain));

    // Sequencer Tempo & Swing
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("seq_bpm", 1), "BPM",
        juce::NormalisableRange<float>(55.0f, 200.0f, 0.5f), 104.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("seq_swing", 1), "Swing",
        juce::NormalisableRange<float>(0.0f, 0.55f, 0.005f), 0.08f));

    return { params.begin(), params.end() };
}

DrumXAudioProcessor::DrumXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "DRUMX_STATE", createParameterLayout())
{
    for (int v = 0; v < drumx::NumVoices; ++v) {
        pendingUiVelocity[v].store(0.0f, std::memory_order_relaxed);
        voicePtrs[v].tune     = apvts.getRawParameterValue(voiceParamId(v, "tune"));
        voicePtrs[v].decay    = apvts.getRawParameterValue(voiceParamId(v, "decay"));
        voicePtrs[v].tone     = apvts.getRawParameterValue(voiceParamId(v, "tone"));
        voicePtrs[v].body     = apvts.getRawParameterValue(voiceParamId(v, "body"));
        voicePtrs[v].snap     = apvts.getRawParameterValue(voiceParamId(v, "snap"));
        voicePtrs[v].pitchEnv = apvts.getRawParameterValue(voiceParamId(v, "pitchEnv"));
        voicePtrs[v].drive    = apvts.getRawParameterValue(voiceParamId(v, "drive"));
        voicePtrs[v].level    = apvts.getRawParameterValue(voiceParamId(v, "level"));
        voicePtrs[v].pan      = apvts.getRawParameterValue(voiceParamId(v, "pan"));
        voicePtrs[v].roomSend = apvts.getRawParameterValue(voiceParamId(v, "room"));
        voicePtrs[v].muted    = apvts.getRawParameterValue(voiceParamId(v, "mute"));
        voicePtrs[v].solo     = apvts.getRawParameterValue(voiceParamId(v, "solo"));
    }

    roomMixPtr       = apvts.getRawParameterValue("room_mix");
    roomSizePtr      = apvts.getRawParameterValue("room_size");
    roomDampPtr      = apvts.getRawParameterValue("room_damp");
    masterPunchPtr   = apvts.getRawParameterValue("master_punch");
    masterGluePtr    = apvts.getRawParameterValue("master_glue");
    masterCompMixPtr = apvts.getRawParameterValue("master_compmix");
    masterTapePtr    = apvts.getRawParameterValue("master_tape");
    masterSubPtr     = apvts.getRawParameterValue("master_sub");
    masterOutPtr     = apvts.getRawParameterValue("master_out");
    seqBpmPtr        = apvts.getRawParameterValue("seq_bpm");
    seqSwingPtr      = apvts.getRawParameterValue("seq_swing");
}

void DrumXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/) {
    engine.prepare(static_cast<float>(sampleRate));
    syncParametersToEngine();
}

void DrumXAudioProcessor::releaseResources() {
    engine.reset();
}

bool DrumXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void DrumXAudioProcessor::triggerPadFromUI(int voiceIdx, float velocity) noexcept {
    if (voiceIdx >= 0 && voiceIdx < drumx::NumVoices) {
        pendingUiVelocity[voiceIdx].store(drumx::clampf(velocity, 0.1f, 1.0f), std::memory_order_release);
    }
}

void DrumXAudioProcessor::syncParametersToEngine() {
    for (int v = 0; v < drumx::NumVoices; ++v) {
        auto& dst = engine.voiceParams[v];
        const auto& p = voicePtrs[v];
        dst.tune     = p.tune->load(std::memory_order_relaxed);
        dst.decay    = p.decay->load(std::memory_order_relaxed);
        dst.tone     = p.tone->load(std::memory_order_relaxed);
        dst.body     = p.body->load(std::memory_order_relaxed);
        dst.snap     = p.snap->load(std::memory_order_relaxed);
        dst.pitchEnv = p.pitchEnv->load(std::memory_order_relaxed);
        dst.drive    = p.drive->load(std::memory_order_relaxed);
        dst.level    = p.level->load(std::memory_order_relaxed);
        dst.pan      = p.pan->load(std::memory_order_relaxed);
        dst.roomSend = p.roomSend->load(std::memory_order_relaxed);
        dst.muted    = p.muted->load(std::memory_order_relaxed) > 0.5f;
        dst.solo     = p.solo->load(std::memory_order_relaxed) > 0.5f;
    }

    engine.roomParams.mix     = roomMixPtr->load(std::memory_order_relaxed);
    engine.roomParams.size    = roomSizePtr->load(std::memory_order_relaxed);
    engine.roomParams.damping = roomDampPtr->load(std::memory_order_relaxed);

    engine.masterParams.punch      = masterPunchPtr->load(std::memory_order_relaxed);
    engine.masterParams.glueComp   = masterGluePtr->load(std::memory_order_relaxed);
    engine.masterParams.compMix    = masterCompMixPtr->load(std::memory_order_relaxed);
    engine.masterParams.tapeDrive  = masterTapePtr->load(std::memory_order_relaxed);
    engine.masterParams.subWeight  = masterSubPtr->load(std::memory_order_relaxed);
    engine.masterParams.outputGain = masterOutPtr->load(std::memory_order_relaxed);

    engine.setBpm(seqBpmPtr->load(std::memory_order_relaxed));
    engine.setSwing(seqSwingPtr->load(std::memory_order_relaxed));
}

void DrumXAudioProcessor::pushEngineParamsToApvts() {
    auto setParam = [this](const juce::String& id, float value) {
        if (auto* p = apvts.getParameter(id)) {
            p->setValueNotifyingHost(p->convertTo0to1(value));
        }
    };

    for (int v = 0; v < drumx::NumVoices; ++v) {
        const auto& vp = engine.voiceParams[v];
        setParam(voiceParamId(v, "tune"), vp.tune);
        setParam(voiceParamId(v, "decay"), vp.decay);
        setParam(voiceParamId(v, "tone"), vp.tone);
        setParam(voiceParamId(v, "body"), vp.body);
        setParam(voiceParamId(v, "snap"), vp.snap);
        setParam(voiceParamId(v, "pitchEnv"), vp.pitchEnv);
        setParam(voiceParamId(v, "drive"), vp.drive);
        setParam(voiceParamId(v, "level"), vp.level);
        setParam(voiceParamId(v, "pan"), vp.pan);
        setParam(voiceParamId(v, "room"), vp.roomSend);
        setParam(voiceParamId(v, "mute"), vp.muted ? 1.0f : 0.0f);
        setParam(voiceParamId(v, "solo"), vp.solo ? 1.0f : 0.0f);
    }

    setParam("room_mix", engine.roomParams.mix);
    setParam("room_size", engine.roomParams.size);
    setParam("room_damp", engine.roomParams.damping);

    setParam("master_punch", engine.masterParams.punch);
    setParam("master_glue", engine.masterParams.glueComp);
    setParam("master_compmix", engine.masterParams.compMix);
    setParam("master_tape", engine.masterParams.tapeDrive);
    setParam("master_sub", engine.masterParams.subWeight);
    setParam("master_out", engine.masterParams.outputGain);
}

void DrumXAudioProcessor::applyKitPreset(int presetIdx) {
    currentKitIdx = std::clamp(presetIdx, 0, drumx::DrumEngine::kNumKitPresets - 1);
    engine.loadKitPreset(currentKitIdx);
    pushEngineParamsToApvts();
}

void DrumXAudioProcessor::applyPatternPreset(int patternIdx) {
    currentPatternIdx = std::clamp(patternIdx, 0, drumx::DrumEngine::kNumPatternPresets - 1);
    engine.loadPatternPreset(currentPatternIdx);
    if (auto* p = apvts.getParameter("seq_bpm"))
        p->setValueNotifyingHost(p->convertTo0to1(engine.getBpm()));
    if (auto* p = apvts.getParameter("seq_swing"))
        p->setValueNotifyingHost(p->convertTo0to1(engine.getSwing()));
}

void DrumXAudioProcessor::clearPattern() {
    engine.clearPattern();
}

void DrumXAudioProcessor::randomizePattern() {
    juce::Random r;
    engine.clearPattern();
    auto& steps = engine.activePattern.steps;

    // Musical groove generator: anchor kick on 0, backbeat snare on 4 & 12, lively hats & fills
    steps[drumx::Kick][0] = { true, 1.0f, false };
    for (int s = 1; s < 16; ++s) {
        if (s == 4 || s == 12) continue;
        float prob = (s == 8 || s == 10) ? 0.55f : ((s % 2 == 0) ? 0.25f : 0.16f);
        if (r.nextFloat() < prob) {
            steps[drumx::Kick][s] = { true, 0.65f + 0.35f * r.nextFloat(), false };
        }
    }
    steps[drumx::Snare][4]  = { true, 0.96f, r.nextFloat() < 0.2f };
    steps[drumx::Snare][12] = { true, 1.00f, r.nextFloat() < 0.3f };
    for (int s : { 7, 9, 15 }) {
        if (r.nextFloat() < 0.52f) {
            steps[drumx::Snare][s] = { true, 0.28f + 0.20f * r.nextFloat(), false };
        }
    }
    if (r.nextFloat() < 0.55f) {
        steps[drumx::Clap][4] = { true, 0.72f, false };
        steps[drumx::Clap][12] = { true, 0.78f, false };
    }
    for (int s = 0; s < 16; ++s) {
        if (s == 14 && r.nextFloat() < 0.75f) {
            steps[drumx::OpenHat][s] = { true, 0.78f, false };
        } else if (s % 2 == 0 || r.nextFloat() < 0.28f) {
            steps[drumx::ClosedHat][s] = { true, (s % 4 == 0 ? 0.85f : 0.45f + 0.30f * r.nextFloat()), false };
        }
    }
    if (r.nextFloat() < 0.45f) steps[drumx::HighTom][13] = { true, 0.82f, false };
    if (r.nextFloat() < 0.50f) steps[drumx::LowTom][15]  = { true, 0.88f, false };
    if (r.nextFloat() < 0.45f) steps[drumx::Cymbal][0]   = { true, 0.78f, false };
}

void DrumXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;

    syncParametersToEngine();

    // Sync BPM from DAW host if available and playing inside a DAW
    if (auto* playHead = getPlayHead()) {
        if (auto pos = playHead->getPosition()) {
            if (auto hostBpm = pos->getBpm()) {
                if (*hostBpm >= 50.0 && *hostBpm <= 220.0 && !juce::JUCEApplicationBase::isStandaloneApp()) {
                    engine.setBpm(static_cast<float>(*hostBpm));
                }
            }
        }
    }

    // Consume pending UI pad hits cleanly on audio thread
    for (int v = 0; v < drumx::NumVoices; ++v) {
        float vel = pendingUiVelocity[v].exchange(0.0f, std::memory_order_acq_rel);
        if (vel > 0.0f) {
            engine.triggerVoice(v, vel);
        }
    }

    const int numSamples = buffer.getNumSamples();
    auto* outL = buffer.getWritePointer(0);
    auto* outR = buffer.getNumChannels() > 1 ? buffer.getWritePointer(1) : nullptr;

    auto midiIt = midiMessages.cbegin();
    const auto midiEnd = midiMessages.cend();

    for (int i = 0; i < numSamples; ++i) {
        // Sample-accurate MIDI triggering
        while (midiIt != midiEnd && (*midiIt).samplePosition <= i) {
            const auto msg = (*midiIt).getMessage();
            if (msg.isNoteOn()) {
                int vIdx = drumx::DrumEngine::midiNoteToVoice(msg.getNoteNumber());
                if (vIdx >= 0) {
                    engine.triggerVoice(vIdx, msg.getFloatVelocity());
                }
            }
            ++midiIt;
        }

        float sL = 0.0f, sR = 0.0f;
        engine.processSample(sL, sR);
        outL[i] = sL;
        if (outR != nullptr) outR[i] = sR;
    }

    midiMessages.clear();
}

void DrumXAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts.copyState();
    // Serialize active sequencer pattern alongside APVTS state
    juce::ValueTree patTree("PATTERN");
    patTree.setProperty("kitIdx", currentKitIdx, nullptr);
    patTree.setProperty("patIdx", currentPatternIdx, nullptr);
    for (int v = 0; v < drumx::NumVoices; ++v) {
        for (int s = 0; s < drumx::GroovePattern::kNumSteps; ++s) {
            const auto& cell = engine.activePattern.steps[v][s];
            if (cell.active) {
                juce::ValueTree c("CELL");
                c.setProperty("v", v, nullptr);
                c.setProperty("s", s, nullptr);
                c.setProperty("vel", cell.velocity, nullptr);
                c.setProperty("flam", cell.flam, nullptr);
                patTree.addChild(c, -1, nullptr);
            }
        }
    }
    state.removeChild(state.getChildWithName("PATTERN"), nullptr);
    state.addChild(patTree, -1, nullptr);

    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    copyXmlToBinary(*xml, destData);
}

void DrumXAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xml(getXmlFromBinary(data, sizeInBytes));
    if (xml != nullptr && xml->hasTagName(apvts.state.getType())) {
        auto tree = juce::ValueTree::fromXml(*xml);
        auto patTree = tree.getChildWithName("PATTERN");
        if (patTree.isValid()) {
            currentKitIdx = patTree.getProperty("kitIdx", 0);
            currentPatternIdx = patTree.getProperty("patIdx", 0);
            engine.clearPattern();
            for (int i = 0; i < patTree.getNumChildren(); ++i) {
                auto c = patTree.getChild(i);
                int v = c.getProperty("v", -1);
                int s = c.getProperty("s", -1);
                if (v >= 0 && v < drumx::NumVoices && s >= 0 && s < drumx::GroovePattern::kNumSteps) {
                    engine.activePattern.steps[v][s] = {
                        true,
                        static_cast<float>(c.getProperty("vel", 0.85)),
                        static_cast<bool>(c.getProperty("flam", false))
                    };
                }
            }
            tree.removeChild(patTree, nullptr);
        }
        apvts.replaceState(tree);
        syncParametersToEngine();
    }
}

juce::AudioProcessorEditor* DrumXAudioProcessor::createEditor() {
    return new DrumXAudioProcessorEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new DrumXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_drumx(juce::AudioProcessor& processor) {
    return static_cast<DrumXAudioProcessor&>(processor).apvts;
}
