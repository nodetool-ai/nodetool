#include "PluginProcessor.h"
#include "PluginEditor.h"

DXXXAudioProcessor::DXXXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "DXXX_PARAMS", createParameterLayout())
{
    presetBank_ = dxxx::PatchLibrary::createFactoryBank();
    if (!presetBank_.empty()) {
        activePatch_ = presetBank_[0];
        engine_.setPatch(activePatch_);
        syncPatchToAPVTS(activePatch_);
    }
}

juce::AudioProcessorValueTreeState::ParameterLayout DXXXAudioProcessor::createParameterLayout() {
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    auto addFloat = [&](const char* id, const char* name, float minV, float maxV, float defV) {
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID{id, 1}, name,
            juce::NormalisableRange<float>(minV, maxV, 0.001f), defV));
    };

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{"dacMode", 1}, "DAC Character",
        juce::StringArray{"DX7 MkI 12-bit", "DX7 MkII 16-bit", "Pure 32-bit"}, 0));

    addFloat("stereoSpread",   "Stereo Spread",    0.0f, 1.0f, 0.30f);

    // Vintage Studio Output FX
    addFloat("vibRate",        "Tremolo Rate",     0.5f, 12.0f, 4.4f);
    addFloat("vibDepth",       "Tremolo Depth",    0.0f, 1.0f, 0.00f);
    addFloat("vibStereo",      "Autopan Width",    0.0f, 1.0f, 1.00f);
    addFloat("preampDrive",    "Analog Drive",     0.0f, 1.0f, 0.00f);
    addFloat("preampBass",     "Bass EQ",         -1.0f, 1.0f, 0.08f);
    addFloat("preampTreble",   "Treble EQ",       -1.0f, 1.0f, 0.06f);
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{"cabSimEnabled", 1}, "Vintage Amp Cab", false));

    addFloat("chorusRate",     "Chorus Rate",      0.1f, 5.0f, 0.52f);
    addFloat("chorusDepth",    "Chorus Depth",     0.0f, 1.0f, 0.46f);
    addFloat("chorusMix",      "Chorus Mix",       0.0f, 1.0f, 0.34f);
    addFloat("reverbSize",     "Reverb Size",      0.1f, 0.95f, 0.60f);
    addFloat("reverbDamp",     "Reverb Damp",      0.0f, 1.0f, 0.42f);
    addFloat("reverbMix",      "Reverb Mix",       0.0f, 1.0f, 0.24f);
    addFloat("masterVolume",   "Master Volume",    0.0f, 1.25f, 0.88f);

    return { params.begin(), params.end() };
}

void DXXXAudioProcessor::syncPatchToAPVTS(const dxxx::DXXXPatch& p) {
    syncingFromPreset_.store(true, std::memory_order_relaxed);
    auto setVal = [&](const char* id, float v) {
        if (auto* param = apvts_.getParameter(id)) {
            param->setValueNotifyingHost(param->convertTo0to1(v));
        }
    };
    setVal("dacMode",        static_cast<float>(static_cast<int>(p.dacMode)));
    setVal("stereoSpread",   p.stereoSpread);
    setVal("vibRate",        p.fx.vibRate);
    setVal("vibDepth",       p.fx.vibDepth);
    setVal("vibStereo",      p.fx.vibStereo);
    setVal("preampDrive",    p.fx.preampDrive);
    setVal("preampBass",     p.fx.preampBass);
    setVal("preampTreble",   p.fx.preampTreble);
    setVal("cabSimEnabled",  p.fx.cabSimEnabled ? 1.0f : 0.0f);
    setVal("chorusRate",     p.fx.chorusRate);
    setVal("chorusDepth",    p.fx.chorusDepth);
    setVal("chorusMix",      p.fx.chorusMix);
    setVal("reverbSize",     p.fx.reverbSize);
    setVal("reverbDamp",     p.fx.reverbDamp);
    setVal("reverbMix",      p.fx.reverbMix);
    setVal("masterVolume",   p.fx.masterVolume);
    syncingFromPreset_.store(false, std::memory_order_relaxed);
}

void DXXXAudioProcessor::pullAPVTSIntoPatch(dxxx::DXXXPatch& p) {
    if (syncingFromPreset_.load(std::memory_order_relaxed)) return;
    auto getF = [&](const char* id) -> float {
        return apvts_.getRawParameterValue(id)->load(std::memory_order_relaxed);
    };
    p.dacMode               = static_cast<dxxx::DacMode>(static_cast<int>(std::round(getF("dacMode"))));
    p.stereoSpread          = getF("stereoSpread");
    p.fx.vibRate            = getF("vibRate");
    p.fx.vibDepth           = getF("vibDepth");
    p.fx.vibStereo          = getF("vibStereo");
    p.fx.preampDrive        = getF("preampDrive");
    p.fx.preampBass         = getF("preampBass");
    p.fx.preampTreble       = getF("preampTreble");
    p.fx.cabSimEnabled      = (getF("cabSimEnabled") > 0.5f);
    p.fx.chorusRate         = getF("chorusRate");
    p.fx.chorusDepth        = getF("chorusDepth");
    p.fx.chorusMix          = getF("chorusMix");
    p.fx.reverbSize         = getF("reverbSize");
    p.fx.reverbDamp         = getF("reverbDamp");
    p.fx.reverbMix          = getF("reverbMix");
    p.fx.masterVolume       = getF("masterVolume");
}

void DXXXAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    currentSampleRate_ = sampleRate;
    engine_.prepare(sampleRate, samplesPerBlock);
    {
        const juce::SpinLock::ScopedLockType sl(patchLock_);
        engine_.setPatch(activePatch_);
    }
    keyboardState_.reset();
}

void DXXXAudioProcessor::releaseResources() {
    engine_.reset();
}

bool DXXXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void DXXXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;
    const int numSamples = buffer.getNumSamples();
    buffer.clear();

    {
#if NT_JUCE_IN_PROCESS
        // No editor can mutate patches in the in-process build.
        constexpr bool ownsPatch = true;
#else
        const juce::SpinLock::ScopedTryLockType sl(patchLock_);
        const bool ownsPatch = sl.isLocked();
#endif
        if (ownsPatch) {
            if (patchDirty_) {
                engine_.setPatch(activePatch_);
                patchDirty_ = false;
            }
            {
                pullAPVTSIntoPatch(engine_.getPatch());
                activePatch_.dacMode      = engine_.getPatch().dacMode;
                activePatch_.stereoSpread = engine_.getPatch().stereoSpread;
                activePatch_.fx           = engine_.getPatch().fx;
            }
        }
    }

    int susReq = uiSustainRequest_.exchange(-1, std::memory_order_relaxed);
    if (susReq >= 0) {
        engine_.setSustainPedal(susReq > 0);
    }

#if !NT_JUCE_IN_PROCESS
    keyboardState_.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif
    demoPlayer_.process(engine_, numSamples);

    auto* outL = buffer.getWritePointer(0);
    auto* outR = buffer.getWritePointer(1);

    int samplePos = 0;
    for (const auto metadata : midiMessages) {
        int eventPos = std::clamp(metadata.samplePosition, samplePos, numSamples);
        if (eventPos > samplePos) {
            engine_.processBlock(outL + samplePos, outR + samplePos, eventPos - samplePos);
            samplePos = eventPos;
        }
        const auto msg = metadata.getMessage();
        if (msg.isNoteOn()) {
            engine_.noteOn(msg.getNoteNumber(), static_cast<int>(msg.getVelocity()));
        } else if (msg.isNoteOff()) {
            engine_.noteOff(msg.getNoteNumber());
        } else if (msg.isController()) {
            int cc = msg.getControllerNumber();
            int val = msg.getControllerValue();
            if (cc == 64) engine_.setSustainPedal(val >= 64);
            else if (cc == 1) engine_.setModWheel(static_cast<float>(val) / 127.0f);
            else if (cc == 123 || cc == 120) engine_.allNotesOff();
        } else if (msg.isPitchWheel()) {
            float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            engine_.setPitchBend(norm);
        } else if (msg.isAllNotesOff() || msg.isAllSoundOff()) {
            engine_.allNotesOff();
        }
    }

    if (samplePos < numSamples) {
        engine_.processBlock(outL + samplePos, outR + samplePos, numSamples - samplePos);
    }
}

int DXXXAudioProcessor::getNumPrograms() {
    return std::max(1, static_cast<int>(presetBank_.size()));
}

int DXXXAudioProcessor::getCurrentProgram() {
    return currentPresetIdx_;
}

void DXXXAudioProcessor::setCurrentProgram(int index) {
    loadPreset(index);
}

const juce::String DXXXAudioProcessor::getProgramName(int index) {
    if (index >= 0 && index < static_cast<int>(presetBank_.size())) {
        return juce::String(presetBank_[static_cast<size_t>(index)].name);
    }
    return "INIT";
}

void DXXXAudioProcessor::changeProgramName(int index, const juce::String& newName) {
    if (index >= 0 && index < static_cast<int>(presetBank_.size())) {
        presetBank_[static_cast<size_t>(index)].name = newName.toStdString();
    }
}

void DXXXAudioProcessor::loadPreset(int index) {
    if (presetBank_.empty()) return;
    currentPresetIdx_ = std::clamp(index, 0, static_cast<int>(presetBank_.size()) - 1);
    const auto& chosen = presetBank_[static_cast<size_t>(currentPresetIdx_)];
    {
        const juce::SpinLock::ScopedLockType sl(patchLock_);
        activePatch_ = chosen;
        patchDirty_ = true;
    }
    syncPatchToAPVTS(chosen);
    patchRevision_.fetch_add(1, std::memory_order_relaxed);
}

int DXXXAudioProcessor::loadSysExFile(const juce::File& file) {
    juce::MemoryBlock mb;
    if (!file.loadFileAsData(mb)) return 0;

    auto parsed = dxxx::PatchLibrary::parseDX7SysEx(
        static_cast<const uint8_t*>(mb.getData()), mb.getSize());
    if (parsed.empty()) return 0;

    int firstNewIdx = static_cast<int>(presetBank_.size());
    for (auto& p : parsed) {
        presetBank_.push_back(std::move(p));
    }
    loadPreset(firstNewIdx);
    return static_cast<int>(parsed.size());
}

dxxx::DXXXPatch DXXXAudioProcessor::getCurrentPatchCopy() const {
    const juce::SpinLock::ScopedLockType sl(patchLock_);
    return activePatch_;
}

void DXXXAudioProcessor::applyPatchEdit(const std::function<void(dxxx::DXXXPatch&)>& mutator) {
    {
        const juce::SpinLock::ScopedLockType sl(patchLock_);
        mutator(activePatch_);
        patchDirty_ = true;
    }
    patchRevision_.fetch_add(1, std::memory_order_relaxed);
}

void DXXXAudioProcessor::toggleDemoSong(dxxx::MidiDemoPlayer::DemoSong song) {
    if (demoPlayer_.isPlaying() && demoPlayer_.getCurrentSong() == song) {
        demoPlayer_.stop(engine_);
    } else {
        demoPlayer_.stop(engine_);
        demoPlayer_.start(song, currentSampleRate_);
    }
}

void DXXXAudioProcessor::setUiSustainPedal(bool down) {
    uiSustainRequest_.store(down ? 1 : 0, std::memory_order_relaxed);
}

void DXXXAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts_.copyState();
    state.setProperty("currentPresetIdx", currentPresetIdx_, nullptr);
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    copyXmlToBinary(*xml, destData);
}

void DXXXAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xml(getXmlFromBinary(data, sizeInBytes));
    if (xml && xml->hasTagName(apvts_.state.getType())) {
        auto vt = juce::ValueTree::fromXml(*xml);
        int idx = static_cast<int>(vt.getProperty("currentPresetIdx", 0));
        loadPreset(idx);
        apvts_.replaceState(vt);
    }
}

juce::AudioProcessorEditor* DXXXAudioProcessor::createEditor() {
    return new DXXXAudioProcessorEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new DXXXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_dxxx(juce::AudioProcessor& processor) {
    return static_cast<DXXXAudioProcessor&>(processor).getAPVTS();
}
