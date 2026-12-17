#include "PluginProcessor.h"
#include "PluginEditor.h"
#include <algorithm>
#include <cmath>

DXXXAudioProcessor::DXXXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "DXXX_PARAMS", createParameterLayout())
{
    cacheParameterPointers();
    keyboardState_.addListener(this);

    presetBank_ = dxxx::PatchLibrary::createFactoryBank();
    if (!presetBank_.empty()) {
        uiPatch_ = presetBank_[0];
        engine_.setPatch(uiPatch_);
        syncPatchToAPVTS(uiPatch_);
    }
}

DXXXAudioProcessor::~DXXXAudioProcessor() {
    keyboardState_.removeListener(this);
}

void DXXXAudioProcessor::cacheParameterPointers() {
    pDacMode_       = apvts_.getRawParameterValue("dacMode");
    pStereoSpread_  = apvts_.getRawParameterValue("stereoSpread");
    pVibRate_       = apvts_.getRawParameterValue("vibRate");
    pVibDepth_      = apvts_.getRawParameterValue("vibDepth");
    pVibStereo_     = apvts_.getRawParameterValue("vibStereo");
    pPreampDrive_   = apvts_.getRawParameterValue("preampDrive");
    pPreampBass_    = apvts_.getRawParameterValue("preampBass");
    pPreampTreble_  = apvts_.getRawParameterValue("preampTreble");
    pCabSimEnabled_ = apvts_.getRawParameterValue("cabSimEnabled");
    pChorusRate_    = apvts_.getRawParameterValue("chorusRate");
    pChorusDepth_   = apvts_.getRawParameterValue("chorusDepth");
    pChorusMix_     = apvts_.getRawParameterValue("chorusMix");
    pReverbSize_    = apvts_.getRawParameterValue("reverbSize");
    pReverbDamp_    = apvts_.getRawParameterValue("reverbDamp");
    pReverbMix_     = apvts_.getRawParameterValue("reverbMix");
    pMasterVolume_  = apvts_.getRawParameterValue("masterVolume");
}

void DXXXAudioProcessor::handleNoteOn(juce::MidiKeyboardState*, int /*midiChannel*/,
                                      int midiNoteNumber, float velocity) {
    const uint32_t w = uiMidiWrite_.load(std::memory_order_relaxed);
    const uint32_t r = uiMidiRead_.load(std::memory_order_acquire);
    if ((w - r) < kUiMidiQueueSize) {
        const int vel = std::clamp(static_cast<int>(std::round(velocity * 127.0f)), 1, 127);
        uiMidiQueue_[w & (kUiMidiQueueSize - 1u)] = { true, midiNoteNumber, vel };
        uiMidiWrite_.store(w + 1u, std::memory_order_release);
    }
}

void DXXXAudioProcessor::handleNoteOff(juce::MidiKeyboardState*, int /*midiChannel*/,
                                       int midiNoteNumber, float /*velocity*/) {
    const uint32_t w = uiMidiWrite_.load(std::memory_order_relaxed);
    const uint32_t r = uiMidiRead_.load(std::memory_order_acquire);
    if ((w - r) < kUiMidiQueueSize) {
        uiMidiQueue_[w & (kUiMidiQueueSize - 1u)] = { false, midiNoteNumber, 0 };
        uiMidiWrite_.store(w + 1u, std::memory_order_release);
    }
}

void DXXXAudioProcessor::publishPatchToAudio(const dxxx::DXXXPatch& p) {
    // Caller holds uiPatchMutex_ (single producer); audio thread is single consumer.
    patchSlots_[patchBack_] = p;
    patchBack_ = patchMid_.exchange(patchBack_ | kPatchDirty, std::memory_order_acq_rel) & ~kPatchDirty;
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

void DXXXAudioProcessor::pullAPVTSIntoPatch(dxxx::DXXXPatch& p) const noexcept {
    if (syncingFromPreset_.load(std::memory_order_relaxed)) return;
    p.dacMode           = static_cast<dxxx::DacMode>(static_cast<int>(std::round(pDacMode_->load(std::memory_order_relaxed))));
    p.stereoSpread      = pStereoSpread_->load(std::memory_order_relaxed);
    p.fx.vibRate        = pVibRate_->load(std::memory_order_relaxed);
    p.fx.vibDepth       = pVibDepth_->load(std::memory_order_relaxed);
    p.fx.vibStereo      = pVibStereo_->load(std::memory_order_relaxed);
    p.fx.preampDrive    = pPreampDrive_->load(std::memory_order_relaxed);
    p.fx.preampBass     = pPreampBass_->load(std::memory_order_relaxed);
    p.fx.preampTreble   = pPreampTreble_->load(std::memory_order_relaxed);
    p.fx.cabSimEnabled  = (pCabSimEnabled_->load(std::memory_order_relaxed) > 0.5f);
    p.fx.chorusRate     = pChorusRate_->load(std::memory_order_relaxed);
    p.fx.chorusDepth    = pChorusDepth_->load(std::memory_order_relaxed);
    p.fx.chorusMix      = pChorusMix_->load(std::memory_order_relaxed);
    p.fx.reverbSize     = pReverbSize_->load(std::memory_order_relaxed);
    p.fx.reverbDamp     = pReverbDamp_->load(std::memory_order_relaxed);
    p.fx.reverbMix      = pReverbMix_->load(std::memory_order_relaxed);
    p.fx.masterVolume   = pMasterVolume_->load(std::memory_order_relaxed);
}

void DXXXAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    currentSampleRate_ = std::max(8000.0, sampleRate);
    engine_.prepare(currentSampleRate_, samplesPerBlock);
    const size_t scratchCap = static_cast<size_t>(std::max(samplesPerBlock, 512)) * 2u;
    monoScratchL_.assign(scratchCap, 0.0f);
    monoScratchR_.assign(scratchCap, 0.0f);

    {
        std::lock_guard<std::mutex> lock(uiPatchMutex_);
        engine_.setPatch(uiPatch_);
        // Drop any pending publish: uiPatch_ is already the latest.
        const uint32_t m = patchMid_.load(std::memory_order_acquire);
        if (m & kPatchDirty) patchMid_.store(m & ~kPatchDirty, std::memory_order_release);
    }
    uiMidiRead_.store(uiMidiWrite_.load(std::memory_order_acquire), std::memory_order_release);
    keyboardState_.reset();
    setLatencySamples(0);
}

void DXXXAudioProcessor::releaseResources() {
    engine_.reset();
}

bool DXXXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    const auto out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::stereo() || out == juce::AudioChannelSet::mono();
}

void DXXXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;
    const int numChannels = buffer.getNumChannels();
    const int numSamples = buffer.getNumSamples();
    if (numChannels <= 0) return;

    buffer.clear();

    // 1. Lock-free drain of any UI/preset patch updates (zero allocation: POD DXXXPatch)
    bool appliedNewPatch = false;
    if (patchMid_.load(std::memory_order_relaxed) & kPatchDirty) {
        patchFront_ = patchMid_.exchange(patchFront_, std::memory_order_acq_rel) & ~kPatchDirty;
        engine_.setPatch(patchSlots_[patchFront_]);
        appliedNewPatch = true;
    }
    if (!appliedNewPatch) {
        pullAPVTSIntoPatch(engine_.getPatch());
    }

    hostHeldNotes_.update(midiMessages); // display only

    // 2. Lock-free UI sustain pedal & virtual keyboard MIDI drain
    int susReq = uiSustainRequest_.exchange(-1, std::memory_order_relaxed);
    if (susReq >= 0) {
        engine_.setSustainPedal(susReq > 0);
    }
    {
        uint32_t r = uiMidiRead_.load(std::memory_order_relaxed);
        const uint32_t w = uiMidiWrite_.load(std::memory_order_acquire);
        while (r != w) {
            const auto& ev = uiMidiQueue_[r & (kUiMidiQueueSize - 1u)];
            if (ev.isNoteOn) engine_.noteOn(ev.note, ev.velocity);
            else             engine_.noteOff(ev.note);
            ++r;
        }
        uiMidiRead_.store(r, std::memory_order_release);
    }

    // 3. Collect sample-accurate demo sequencer events for this block (zero alloc, zero race)
    dxxx::MidiDemoPlayer::ScheduledEvent demoEvents[64];
    const int numDemoEvents = demoPlayer_.collectEventsForBlock(
        engine_, numSamples, currentSampleRate_, demoEvents, 64);

    // Prepare stereo render pointers (using pre-allocated scratch buffers for mono output)
    const bool isMono = (numChannels == 1);
    const int maxChunk = isMono ? static_cast<int>(monoScratchL_.size()) : numSamples;
    float* outL = isMono ? monoScratchL_.data() : buffer.getWritePointer(0);
    float* outR = isMono ? monoScratchR_.data() : buffer.getWritePointer(1);
    float* monoDst = isMono ? buffer.getWritePointer(0) : nullptr;

    auto renderSpan = [&](int startSample, int count) {
        if (count <= 0) return;
        if (!isMono) {
            engine_.processBlock(outL + startSample, outR + startSample, count);
        } else {
            int done = 0;
            while (done < count) {
                const int n = std::min(count - done, std::max(1, maxChunk));
                engine_.processBlock(outL, outR, n);
                for (int i = 0; i < n; ++i) {
                    monoDst[startSample + done + i] = 0.5f * (outL[i] + outR[i]);
                }
                done += n;
            }
        }
    };

    auto applyMidiMsg = [&](const juce::MidiMessage& msg) {
        if (msg.isNoteOn()) {
            engine_.noteOn(msg.getNoteNumber(), static_cast<int>(msg.getVelocity()));
        } else if (msg.isNoteOff()) {
            engine_.noteOff(msg.getNoteNumber());
        } else if (msg.isController()) {
            int cc = msg.getControllerNumber();
            int val = msg.getControllerValue();
            if (cc == 64) engine_.setSustainPedal(val >= 64);
            else if (cc == 1) engine_.setModWheel(static_cast<float>(val) / 127.0f);
            else if (cc == 123) engine_.allNotesOff();
            else if (cc == 120) engine_.reset(); // All Sound Off: voices and fx tails, no allocation
        } else if (msg.isPitchWheel()) {
            float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            engine_.setPitchBend(norm);
        } else if (msg.isAllSoundOff()) {
            engine_.reset();
        } else if (msg.isAllNotesOff()) {
            engine_.allNotesOff();
        }
    };

    // 4. Sample-accurate merge of host MIDI buffer + demo sequencer events
    auto midiIt = midiMessages.begin();
    const auto midiEnd = midiMessages.end();
    int demoIdx = 0;
    int samplePos = 0;

    while (midiIt != midiEnd || demoIdx < numDemoEvents) {
        const int nextMidiPos = (midiIt != midiEnd)
            ? std::clamp((*midiIt).samplePosition, samplePos, numSamples)
            : (numSamples + 1);
        const int nextDemoPos = (demoIdx < numDemoEvents)
            ? std::clamp(demoEvents[demoIdx].sampleOffset, samplePos, numSamples)
            : (numSamples + 1);

        if (nextDemoPos <= nextMidiPos && demoIdx < numDemoEvents) {
            if (nextDemoPos > samplePos) {
                renderSpan(samplePos, nextDemoPos - samplePos);
                samplePos = nextDemoPos;
            }
            dxxx::MidiDemoPlayer::applyEvent(engine_, demoEvents[demoIdx++]);
        } else if (midiIt != midiEnd) {
            if (nextMidiPos > samplePos) {
                renderSpan(samplePos, nextMidiPos - samplePos);
                samplePos = nextMidiPos;
            }
            applyMidiMsg((*midiIt).getMessage());
            ++midiIt;
        }
    }

    if (samplePos < numSamples) {
        renderSpan(samplePos, numSamples - samplePos);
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
        return juce::String(presetBank_[static_cast<size_t>(index)].name.c_str());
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
        std::lock_guard<std::mutex> lock(uiPatchMutex_);
        uiPatch_ = chosen;
        publishPatchToAudio(uiPatch_);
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
    std::lock_guard<std::mutex> lock(uiPatchMutex_);
    dxxx::DXXXPatch copy = uiPatch_;
    pullAPVTSIntoPatch(copy);
    return copy;
}

void DXXXAudioProcessor::applyPatchEdit(const std::function<void(dxxx::DXXXPatch&)>& mutator) {
    {
        std::lock_guard<std::mutex> lock(uiPatchMutex_);
        pullAPVTSIntoPatch(uiPatch_);
        mutator(uiPatch_);
        publishPatchToAudio(uiPatch_);
    }
    patchRevision_.fetch_add(1, std::memory_order_relaxed);
}

void DXXXAudioProcessor::toggleDemoSong(dxxx::MidiDemoPlayer::DemoSong song) {
    if (demoPlayer_.isPlaying() && demoPlayer_.getCurrentSong() == song) {
        demoPlayer_.stop();
    } else {
        demoPlayer_.start(song, currentSampleRate_);
    }
}

void DXXXAudioProcessor::setUiSustainPedal(bool down) {
    uiSustainRequest_.store(down ? 1 : 0, std::memory_order_relaxed);
}

void DXXXAudioProcessor::serializePatchToXml(const dxxx::DXXXPatch& p, juce::XmlElement& parent) {
    auto* fmXml = parent.createNewChildElement("FM_PATCH");
    fmXml->setAttribute("name", juce::String(p.name.c_str()));
    fmXml->setAttribute("category", juce::String(p.category.c_str()));
    fmXml->setAttribute("algorithm", p.algorithm);
    fmXml->setAttribute("feedback", p.feedback);
    fmXml->setAttribute("oscKeySync", p.oscKeySync);
    fmXml->setAttribute("lfoSpeed", p.lfoSpeed);
    fmXml->setAttribute("lfoDelay", p.lfoDelay);
    fmXml->setAttribute("lfoPmd", p.lfoPmd);
    fmXml->setAttribute("lfoAmd", p.lfoAmd);
    fmXml->setAttribute("lfoSync", p.lfoSync);
    fmXml->setAttribute("lfoWave", p.lfoWave);
    fmXml->setAttribute("lfoPitchSens", p.lfoPitchSens);
    fmXml->setAttribute("transpose", p.transpose);
    for (int i = 0; i < 4; ++i) {
        fmXml->setAttribute("pegR" + juce::String(i), p.pitchEgRate[static_cast<size_t>(i)]);
        fmXml->setAttribute("pegL" + juce::String(i), p.pitchEgLevel[static_cast<size_t>(i)]);
    }
    for (int opIdx = 0; opIdx < 6; ++opIdx) {
        const auto& op = p.ops[static_cast<size_t>(opIdx)];
        auto* opXml = fmXml->createNewChildElement("OP" + juce::String(opIdx));
        for (int i = 0; i < 4; ++i) {
            opXml->setAttribute("r" + juce::String(i), op.egRate[static_cast<size_t>(i)]);
            opXml->setAttribute("l" + juce::String(i), op.egLevel[static_cast<size_t>(i)]);
        }
        opXml->setAttribute("bp", op.klsBreakPoint);
        opXml->setAttribute("ld", op.klsLeftDepth);
        opXml->setAttribute("rd", op.klsRightDepth);
        opXml->setAttribute("lc", op.klsLeftCurve);
        opXml->setAttribute("rc", op.klsRightCurve);
        opXml->setAttribute("krs", op.krs);
        opXml->setAttribute("ams", op.ams);
        opXml->setAttribute("vel", op.velSens);
        opXml->setAttribute("ol", op.outputLevel);
        opXml->setAttribute("fixed", op.fixedMode);
        opXml->setAttribute("coarse", op.coarse);
        opXml->setAttribute("fine", op.fine);
        opXml->setAttribute("detune", op.detune);
        opXml->setAttribute("enabled", op.enabled);
    }
}

bool DXXXAudioProcessor::deserializePatchFromXml(const juce::XmlElement& parent, dxxx::DXXXPatch& p) {
    auto* fmXml = parent.getChildByName("FM_PATCH");
    if (!fmXml) return false;

    p.name         = fmXml->getStringAttribute("name", p.name.c_str()).toStdString();
    p.category     = fmXml->getStringAttribute("category", p.category.c_str()).toStdString();
    p.algorithm    = std::clamp(fmXml->getIntAttribute("algorithm", p.algorithm), 0, 31);
    p.feedback     = std::clamp(fmXml->getIntAttribute("feedback", p.feedback), 0, 7);
    p.oscKeySync   = fmXml->getBoolAttribute("oscKeySync", p.oscKeySync);
    p.lfoSpeed     = std::clamp(fmXml->getIntAttribute("lfoSpeed", p.lfoSpeed), 0, 99);
    p.lfoDelay     = std::clamp(fmXml->getIntAttribute("lfoDelay", p.lfoDelay), 0, 99);
    p.lfoPmd       = std::clamp(fmXml->getIntAttribute("lfoPmd", p.lfoPmd), 0, 99);
    p.lfoAmd       = std::clamp(fmXml->getIntAttribute("lfoAmd", p.lfoAmd), 0, 99);
    p.lfoSync      = fmXml->getBoolAttribute("lfoSync", p.lfoSync);
    p.lfoWave      = std::clamp(fmXml->getIntAttribute("lfoWave", p.lfoWave), 0, 5);
    p.lfoPitchSens = std::clamp(fmXml->getIntAttribute("lfoPitchSens", p.lfoPitchSens), 0, 7);
    p.transpose    = std::clamp(fmXml->getIntAttribute("transpose", p.transpose), 0, 48);

    for (int i = 0; i < 4; ++i) {
        p.pitchEgRate[static_cast<size_t>(i)]  = std::clamp(fmXml->getIntAttribute("pegR" + juce::String(i), 99), 0, 99);
        p.pitchEgLevel[static_cast<size_t>(i)] = std::clamp(fmXml->getIntAttribute("pegL" + juce::String(i), 50), 0, 99);
    }
    for (int opIdx = 0; opIdx < 6; ++opIdx) {
        if (auto* opXml = fmXml->getChildByName("OP" + juce::String(opIdx))) {
            auto& op = p.ops[static_cast<size_t>(opIdx)];
            for (int i = 0; i < 4; ++i) {
                op.egRate[static_cast<size_t>(i)]  = std::clamp(opXml->getIntAttribute("r" + juce::String(i), op.egRate[static_cast<size_t>(i)]), 0, 99);
                op.egLevel[static_cast<size_t>(i)] = std::clamp(opXml->getIntAttribute("l" + juce::String(i), op.egLevel[static_cast<size_t>(i)]), 0, 99);
            }
            op.klsBreakPoint = std::clamp(opXml->getIntAttribute("bp", op.klsBreakPoint), 0, 99);
            op.klsLeftDepth  = std::clamp(opXml->getIntAttribute("ld", op.klsLeftDepth), 0, 99);
            op.klsRightDepth = std::clamp(opXml->getIntAttribute("rd", op.klsRightDepth), 0, 99);
            op.klsLeftCurve  = std::clamp(opXml->getIntAttribute("lc", op.klsLeftCurve), 0, 3);
            op.klsRightCurve = std::clamp(opXml->getIntAttribute("rc", op.klsRightCurve), 0, 3);
            op.krs           = std::clamp(opXml->getIntAttribute("krs", op.krs), 0, 7);
            op.ams           = std::clamp(opXml->getIntAttribute("ams", op.ams), 0, 3);
            op.velSens       = std::clamp(opXml->getIntAttribute("vel", op.velSens), 0, 7);
            op.outputLevel   = std::clamp(opXml->getIntAttribute("ol", op.outputLevel), 0, 99);
            op.fixedMode     = opXml->getBoolAttribute("fixed", op.fixedMode);
            op.coarse        = std::clamp(opXml->getIntAttribute("coarse", op.coarse), 0, 31);
            op.fine          = std::clamp(opXml->getIntAttribute("fine", op.fine), 0, 99);
            op.detune        = std::clamp(opXml->getIntAttribute("detune", op.detune), -7, 7);
            op.enabled       = opXml->getBoolAttribute("enabled", op.enabled);
        }
    }
    return true;
}

void DXXXAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts_.copyState();
    state.setProperty("schemaVersion", kStateSchemaVersion, nullptr);
    state.setProperty("currentPresetIdx", currentPresetIdx_, nullptr);
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    if (xml) {
        const auto currentPatch = getCurrentPatchCopy();
        serializePatchToXml(currentPatch, *xml);
        copyXmlToBinary(*xml, destData);
    }
}

void DXXXAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xml(getXmlFromBinary(data, sizeInBytes));
    if (xml && xml->hasTagName(apvts_.state.getType())) {
        // Strip FM_PATCH child before passing ValueTree to APVTS so APVTS state stays clean
        dxxx::DXXXPatch restoredPatch;
        bool hasCustomFm = false;
        if (auto* fmXml = xml->getChildByName("FM_PATCH")) {
            {
                std::lock_guard<std::mutex> lock(uiPatchMutex_);
                restoredPatch = uiPatch_;
            }
            hasCustomFm = deserializePatchFromXml(*xml, restoredPatch);
            xml->removeChildElement(fmXml, true);
        }

        auto vt = juce::ValueTree::fromXml(*xml);
        const int idx = static_cast<int>(vt.getProperty("currentPresetIdx", 0));
        loadPreset(idx);
        apvts_.replaceState(vt);

        if (hasCustomFm) {
            std::lock_guard<std::mutex> lock(uiPatchMutex_);
            pullAPVTSIntoPatch(restoredPatch);
            uiPatch_ = restoredPatch;
            publishPatchToAudio(uiPatch_);
            patchRevision_.fetch_add(1, std::memory_order_relaxed);
        }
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
