#include "PluginProcessor.h"
#include "PluginEditor.h"
#include <algorithm>
#include <cmath>

HammondXProcessor::HammondXProcessor()
    : AudioProcessor(BusesProperties()
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "HammondXState", createParameterLayout())
{
    for (int i = 0; i < 9; ++i) {
        upperDrawbarParams_[i] = apvts_.getRawParameterValue("upper_db_" + juce::String(i));
        lowerDrawbarParams_[i] = apvts_.getRawParameterValue("lower_db_" + juce::String(i));
    }
    pedalDrawbarParams_[0] = apvts_.getRawParameterValue("pedal_db_0");
    pedalDrawbarParams_[1] = apvts_.getRawParameterValue("pedal_db_1");

    percOnParam_ = apvts_.getRawParameterValue("perc_on");
    percSoftParam_ = apvts_.getRawParameterValue("perc_soft");
    percFastParam_ = apvts_.getRawParameterValue("perc_fast");
    percThirdParam_ = apvts_.getRawParameterValue("perc_third");

    vibratoModeParam_ = apvts_.getRawParameterValue("vib_mode");
    vibratoUpperParam_ = apvts_.getRawParameterValue("vib_upper");
    vibratoLowerParam_ = apvts_.getRawParameterValue("vib_lower");

    keyClickParam_ = apvts_.getRawParameterValue("key_click");
    leakageParam_ = apvts_.getRawParameterValue("leakage");
    generatorAgeParam_ = apvts_.getRawParameterValue("gen_age");
    lowerFoldbackParam_ = apvts_.getRawParameterValue("lower_foldback");

    swellParam_ = apvts_.getRawParameterValue("swell");
    driveParam_ = apvts_.getRawParameterValue("drive");
    bodyWarmthParam_ = apvts_.getRawParameterValue("body_warmth");

    leslieBypassParam_ = apvts_.getRawParameterValue("leslie_bypass");
    leslieSpeedParam_ = apvts_.getRawParameterValue("leslie_speed");
    leslieHornLevelParam_ = apvts_.getRawParameterValue("leslie_horn_level");
    leslieMicDistParam_ = apvts_.getRawParameterValue("leslie_mic_dist");
    leslieStereoWidthParam_ = apvts_.getRawParameterValue("leslie_width");
    leslieCabResParam_ = apvts_.getRawParameterValue("leslie_cab_res");

    reverbMixParam_ = apvts_.getRawParameterValue("reverb_mix");
    reverbDecayParam_ = apvts_.getRawParameterValue("reverb_decay");

    splitEnabledParam_ = apvts_.getRawParameterValue("split_enabled");
    masterGainParam_ = apvts_.getRawParameterValue("master_gain");

    loadPreset(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout HammondXProcessor::createParameterLayout() {
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    const std::array<int, 9> defaultUpper = {8, 8, 8, 0, 0, 0, 0, 0, 0};
    const std::array<int, 9> defaultLower = {8, 3, 8, 0, 0, 0, 0, 0, 0};

    for (int i = 0; i < 9; ++i) {
        juce::String label = hammondx::kDrawbarLabels[i];
        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID("upper_db_" + juce::String(i), 1),
            "Upper " + label,
            juce::NormalisableRange<float>(0.0f, 8.0f, 0.01f),
            static_cast<float>(defaultUpper[i])));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID("lower_db_" + juce::String(i), 1),
            "Lower " + label,
            juce::NormalisableRange<float>(0.0f, 8.0f, 0.01f),
            static_cast<float>(defaultLower[i])));
    }

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("pedal_db_0", 1), "Pedal 16'",
        juce::NormalisableRange<float>(0.0f, 8.0f, 0.01f), 8.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("pedal_db_1", 1), "Pedal 8'",
        juce::NormalisableRange<float>(0.0f, 8.0f, 0.01f), 6.0f));

    // Percussion
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("perc_on", 1), "Percussion On", true));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("perc_soft", 1), "Percussion Soft", false));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("perc_fast", 1), "Percussion Fast", true));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("perc_third", 1), "Percussion 3rd", true));

    // Vibrato / Chorus
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("vib_mode", 1), "Vibrato/Chorus",
        juce::StringArray{"Off", "V1", "C1", "V2", "C2", "V3", "C3"}, 6));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("vib_upper", 1), "Vibrato Upper", true));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("vib_lower", 1), "Vibrato Lower", false));

    // Tonewheel Generator
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("key_click", 1), "Key Click",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.60f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("leakage", 1), "Tonewheel Leakage",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.28f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("gen_age", 1), "Generator Age",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.50f));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("lower_foldback", 1), "Lower Foldback", true));

    // Tube Preamp & Expression Swell
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("swell", 1), "Expression Swell",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.86f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("drive", 1), "Tube Drive",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.36f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("body_warmth", 1), "Iron Body Warmth",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.60f));

    // Leslie 122 / 147
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("leslie_bypass", 1), "Leslie Bypass", false));
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("leslie_speed", 1), "Leslie Speed",
        juce::StringArray{"Stop", "Slow", "Fast"}, 1));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("leslie_horn_level", 1), "Horn/Drum Balance",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.52f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("leslie_mic_dist", 1), "Mic Distance",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.32f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("leslie_width", 1), "Stereo Width",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.85f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("leslie_cab_res", 1), "Cabinet Resonance",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.52f));

    // Spring Reverb
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("reverb_mix", 1), "Spring Reverb Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.16f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("reverb_decay", 1), "Spring Reverb Decay",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.42f));

    // Keyboard Split & Master
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("split_enabled", 1), "Manual Split (B3)", false));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("master_gain", 1), "Master Output",
        juce::NormalisableRange<float>(0.0f, 1.2f, 0.001f), 0.85f));

    return { params.begin(), params.end() };
}

void HammondXProcessor::loadPreset(int index) {
    const auto& presets = hammondx::getFactoryPresets();
    if (index < 0 || index >= static_cast<int>(presets.size())) return;
    currentPresetIndex_ = index;
    const auto& p = presets[static_cast<size_t>(index)];

    auto setParam = [this](const juce::String& id, float value) {
        if (auto* param = apvts_.getParameter(id)) {
            param->setValueNotifyingHost(param->convertTo0to1(value));
        }
    };

    for (int i = 0; i < 9; ++i) {
        setParam("upper_db_" + juce::String(i), static_cast<float>(p.upperDrawbars[i]));
        setParam("lower_db_" + juce::String(i), static_cast<float>(p.lowerDrawbars[i]));
    }
    setParam("pedal_db_0", static_cast<float>(p.pedalDrawbars[0]));
    setParam("pedal_db_1", static_cast<float>(p.pedalDrawbars[1]));

    setParam("perc_on", p.percOn ? 1.0f : 0.0f);
    setParam("perc_soft", p.percSoft ? 1.0f : 0.0f);
    setParam("perc_fast", p.percFast ? 1.0f : 0.0f);
    setParam("perc_third", p.percThird ? 1.0f : 0.0f);

    setParam("vib_mode", static_cast<float>(p.vibratoMode));
    setParam("vib_upper", p.vibratoUpper ? 1.0f : 0.0f);
    setParam("vib_lower", p.vibratoLower ? 1.0f : 0.0f);

    setParam("key_click", p.keyClick);
    setParam("leakage", p.leakage);
    setParam("gen_age", p.generatorAge);
    setParam("lower_foldback", p.lowerFoldback ? 1.0f : 0.0f);

    setParam("swell", p.swell);
    setParam("drive", p.drive);
    setParam("body_warmth", p.bodyWarmth);

    setParam("leslie_bypass", p.leslieBypass ? 1.0f : 0.0f);
    setParam("leslie_speed", static_cast<float>(p.leslieSpeed));
    setParam("leslie_horn_level", p.leslieHornLevel);
    setParam("leslie_mic_dist", p.leslieMicDist);
    setParam("leslie_width", p.leslieStereoWidth);
    setParam("leslie_cab_res", p.leslieCabinetRes);

    setParam("reverb_mix", p.reverbMix);
    setParam("reverb_decay", p.reverbDecay);
    setParam("master_gain", p.masterGain);
}

int HammondXProcessor::getNumPrograms() {
    return static_cast<int>(hammondx::getFactoryPresets().size());
}

void HammondXProcessor::setCurrentProgram(int index) {
    loadPreset(index);
}

const juce::String HammondXProcessor::getProgramName(int index) {
    const auto& presets = hammondx::getFactoryPresets();
    if (index >= 0 && index < static_cast<int>(presets.size())) {
        return presets[static_cast<size_t>(index)].name;
    }
    return {};
}

void HammondXProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/) {
    engine_.prepare(sampleRate);
    sustainDown_ = false;
    for (auto& arr : sustainedNotes_) arr.fill(false);
    syncParamsFromAPVTS();
}

void HammondXProcessor::releaseResources() {
    engine_.reset();
}

bool HammondXProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void HammondXProcessor::syncParamsFromAPVTS() {
    hammondx::HammondEngineParams ep;
    for (int i = 0; i < 9; ++i) {
        ep.tonewheel.upperDrawbars[i] = upperDrawbarParams_[i]->load(std::memory_order_relaxed);
        ep.tonewheel.lowerDrawbars[i] = lowerDrawbarParams_[i]->load(std::memory_order_relaxed);
    }
    ep.tonewheel.pedalDrawbars[0] = pedalDrawbarParams_[0]->load(std::memory_order_relaxed);
    ep.tonewheel.pedalDrawbars[1] = pedalDrawbarParams_[1]->load(std::memory_order_relaxed);

    ep.tonewheel.percOn = percOnParam_->load(std::memory_order_relaxed) > 0.5f;
    ep.tonewheel.percSoft = percSoftParam_->load(std::memory_order_relaxed) > 0.5f;
    ep.tonewheel.percFast = percFastParam_->load(std::memory_order_relaxed) > 0.5f;
    ep.tonewheel.percThird = percThirdParam_->load(std::memory_order_relaxed) > 0.5f;

    ep.tonewheel.keyClick = keyClickParam_->load(std::memory_order_relaxed);
    ep.tonewheel.leakage = leakageParam_->load(std::memory_order_relaxed);
    ep.tonewheel.generatorAge = generatorAgeParam_->load(std::memory_order_relaxed);
    ep.tonewheel.lowerFoldback = lowerFoldbackParam_->load(std::memory_order_relaxed) > 0.5f;

    ep.vibratoMode = static_cast<hammondx::VibratoMode>(
        std::clamp(static_cast<int>(std::lround(vibratoModeParam_->load(std::memory_order_relaxed))), 0, 6));
    ep.vibratoUpper = vibratoUpperParam_->load(std::memory_order_relaxed) > 0.5f;
    ep.vibratoLower = vibratoLowerParam_->load(std::memory_order_relaxed) > 0.5f;

    ep.swell = swellParam_->load(std::memory_order_relaxed);
    ep.drive = driveParam_->load(std::memory_order_relaxed);
    ep.bodyWarmth = bodyWarmthParam_->load(std::memory_order_relaxed);

    ep.leslie.bypass = leslieBypassParam_->load(std::memory_order_relaxed) > 0.5f;
    ep.leslie.speed = static_cast<hammondx::LeslieSpeed>(
        std::clamp(static_cast<int>(std::lround(leslieSpeedParam_->load(std::memory_order_relaxed))), 0, 2));
    ep.leslie.hornLevel = leslieHornLevelParam_->load(std::memory_order_relaxed);
    ep.leslie.micDistance = leslieMicDistParam_->load(std::memory_order_relaxed);
    ep.leslie.stereoWidth = leslieStereoWidthParam_->load(std::memory_order_relaxed);
    ep.leslie.cabinetRes = leslieCabResParam_->load(std::memory_order_relaxed);

    ep.reverbMix = reverbMixParam_->load(std::memory_order_relaxed);
    ep.reverbDecay = reverbDecayParam_->load(std::memory_order_relaxed);

    ep.splitEnabled = splitEnabledParam_->load(std::memory_order_relaxed) > 0.5f;
    ep.masterGain = masterGainParam_->load(std::memory_order_relaxed);

    engine_.setParams(ep);
}

void HammondXProcessor::handleMidiMessage(const juce::MidiMessage& msg) {
    const int ch = msg.getChannel(); // 1..16
    const int chSlot = (ch == 2) ? 1 : ((ch == 3) ? 2 : 0);

    if (msg.isNoteOn()) {
        const int note = msg.getNoteNumber();
        sustainedNotes_[chSlot][static_cast<size_t>(note)] = false;
        engine_.handleMidiNoteOn(ch, note, msg.getFloatVelocity());
    } else if (msg.isNoteOff()) {
        const int note = msg.getNoteNumber();
        if (sustainDown_) {
            sustainedNotes_[chSlot][static_cast<size_t>(note)] = true;
        } else {
            engine_.handleMidiNoteOff(ch, note);
        }
    } else if (msg.isAllNotesOff() || msg.isAllSoundOff()) {
        sustainDown_ = false;
        for (auto& arr : sustainedNotes_) arr.fill(false);
        engine_.allNotesOff();
    } else if (msg.isController()) {
        const int cc = msg.getControllerNumber();
        const int val = msg.getControllerValue();
        const float norm = static_cast<float>(val) / 127.0f;

        if (cc == 1) {
            // Mod Wheel -> Leslie Slow / Fast (standard B-3 controller mapping!)
            if (auto* p = apvts_.getParameter("leslie_speed")) {
                const float speedChoice = (val >= 64) ? 2.0f : 1.0f;
                p->setValueNotifyingHost(p->convertTo0to1(speedChoice));
            }
        } else if (cc == 11 || cc == 7) {
            // Expression / Volume CC -> Hammond Swell Pedal
            if (auto* p = apvts_.getParameter("swell")) {
                p->setValueNotifyingHost(norm);
            }
        } else if (cc == 64) {
            // Sustain Pedal
            const bool down = (val >= 64);
            if (!down && sustainDown_) {
                for (int slot = 0; slot < 3; ++slot) {
                    const int releaseCh = (slot == 0) ? 1 : (slot + 1);
                    for (int n = 0; n < 128; ++n) {
                        if (sustainedNotes_[slot][static_cast<size_t>(n)]) {
                            sustainedNotes_[slot][static_cast<size_t>(n)] = false;
                            engine_.handleMidiNoteOff(releaseCh, n);
                        }
                    }
                }
            }
            sustainDown_ = down;
        } else if (cc >= 12 && cc <= 20) {
            // Standard clonewheel drawbar MIDI CCs (12..20 -> Upper Drawbars 16'..1')
            const int dbIdx = cc - 12;
            if (auto* p = apvts_.getParameter("upper_db_" + juce::String(dbIdx))) {
                p->setValueNotifyingHost(norm);
            }
        }
    }
}

void HammondXProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages) {
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    buffer.clear();

    // Merge on-screen GUI keyboard events with external MIDI
#if !NT_JUCE_IN_PROCESS
    keyboardState_.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    syncParamsFromAPVTS();

    auto* outL = buffer.getWritePointer(0);
    auto* outR = buffer.getNumChannels() > 1 ? buffer.getWritePointer(1) : nullptr;

    float peakL = 0.0f;
    float peakR = 0.0f;

    int samplePos = 0;
    for (const auto metadata : midiMessages) {
        const int eventTime = std::clamp(metadata.samplePosition, 0, numSamples);
        while (samplePos < eventTime) {
            const auto frame = engine_.processSample();
            outL[samplePos] = frame.left;
            if (outR != nullptr) outR[samplePos] = frame.right;
            peakL = std::max(peakL, std::abs(frame.left));
            peakR = std::max(peakR, std::abs(frame.right));
            ++samplePos;
        }
        handleMidiMessage(metadata.getMessage());
        // Re-sync in case a MIDI CC updated swell/leslie/drawbars mid-block!
        syncParamsFromAPVTS();
    }

    while (samplePos < numSamples) {
        const auto frame = engine_.processSample();
        outL[samplePos] = frame.left;
        if (outR != nullptr) outR[samplePos] = frame.right;
        peakL = std::max(peakL, std::abs(frame.left));
        peakR = std::max(peakR, std::abs(frame.right));
        ++samplePos;
    }

    // Publish lock-free telemetry for 60fps UI updates
    hornAngle_.store(engine_.getHornAngle(), std::memory_order_relaxed);
    drumAngle_.store(engine_.getDrumAngle(), std::memory_order_relaxed);
    hornRpm_.store(engine_.getHornRpm(), std::memory_order_relaxed);
    drumRpm_.store(engine_.getDrumRpm(), std::memory_order_relaxed);

    const float prevL = meterL_.load(std::memory_order_relaxed);
    const float prevR = meterR_.load(std::memory_order_relaxed);
    meterL_.store(std::max(peakL, prevL * 0.86f), std::memory_order_relaxed);
    meterR_.store(std::max(peakR, prevR * 0.86f), std::memory_order_relaxed);
}

void HammondXProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts_.copyState();
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    copyXmlToBinary(*xml, destData);
}

void HammondXProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
    if (xmlState != nullptr && xmlState->hasTagName(apvts_.state.getType())) {
        apvts_.replaceState(juce::ValueTree::fromXml(*xmlState));
    }
}

juce::AudioProcessorEditor* HammondXProcessor::createEditor() {
    return new HammondXEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new HammondXProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_hammondx(juce::AudioProcessor& processor) {
    return static_cast<HammondXProcessor&>(processor).getAPVTS();
}
