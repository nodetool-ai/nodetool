#include "PluginProcessor.h"
#include "PluginEditor.h"

using namespace bassx::dsp;

BassXAudioProcessor::BassXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "BassXState", createParameterLayout()),
      presets(getFactoryPresets())
{
    pBassType      = apvts.getRawParameterValue(ParamIDs::bassType);
    pPlayStyle     = apvts.getRawParameterValue(ParamIDs::playStyle);
    pStringType    = apvts.getRawParameterValue(ParamIDs::stringType);
    pPluckPosition = apvts.getRawParameterValue(ParamIDs::pluckPosition);
    pBrightness    = apvts.getRawParameterValue(ParamIDs::brightness);
    pSustain       = apvts.getRawParameterValue(ParamIDs::sustain);
    pFretBuzz      = apvts.getRawParameterValue(ParamIDs::fretBuzz);
    pStringAge     = apvts.getRawParameterValue(ParamIDs::stringAge);
    pFingerNoise   = apvts.getRawParameterValue(ParamIDs::fingerNoise);
    pBodyResonance = apvts.getRawParameterValue(ParamIDs::bodyResonance);
    pSlideTimeMs   = apvts.getRawParameterValue(ParamIDs::slideTimeMs);

    pPickupBlend   = apvts.getRawParameterValue(ParamIDs::pickupBlend);
    pToneKnob      = apvts.getRawParameterValue(ParamIDs::toneKnob);
    pPickupHeight  = apvts.getRawParameterValue(ParamIDs::pickupHeight);
    pActiveBass    = apvts.getRawParameterValue(ParamIDs::activeBass);
    pActiveMid     = apvts.getRawParameterValue(ParamIDs::activeMid);
    pActiveTreble  = apvts.getRawParameterValue(ParamIDs::activeTreble);

    pSubOctave     = apvts.getRawParameterValue(ParamIDs::subOctave);
    pCompAmount    = apvts.getRawParameterValue(ParamIDs::compAmount);
    pCompPunch     = apvts.getRawParameterValue(ParamIDs::compPunch);

    pAmpModel      = apvts.getRawParameterValue(ParamIDs::ampModel);
    pAmpDrive      = apvts.getRawParameterValue(ParamIDs::ampDrive);
    pAmpBass       = apvts.getRawParameterValue(ParamIDs::ampBass);
    pAmpMid        = apvts.getRawParameterValue(ParamIDs::ampMid);
    pAmpTreble     = apvts.getRawParameterValue(ParamIDs::ampTreble);
    pUltraLo       = apvts.getRawParameterValue(ParamIDs::ultraLo);
    pUltraHi       = apvts.getRawParameterValue(ParamIDs::ultraHi);

    pCabinetType   = apvts.getRawParameterValue(ParamIDs::cabinetType);
    pCabMix        = apvts.getRawParameterValue(ParamIDs::cabMix);
    pChorusMix     = apvts.getRawParameterValue(ParamIDs::chorusMix);
    pRoomMix       = apvts.getRawParameterValue(ParamIDs::roomMix);
    pMasterGain    = apvts.getRawParameterValue(ParamIDs::masterGain);

    for (auto& a : teleStringAmp) a.store(0.0f);
    for (auto& f : teleStringFret) f.store(-1);
    for (auto& h : teleStringHeld) h.store(false);
    for (auto& s : scopeRing) s.store(0.0f);

    applyPreset(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout BassXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    // Instrument & String Physics
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIDs::bassType, 1 }, "Bass Model",
        juce::StringArray{ "P-Bass", "J-Bass", "MusicMan", "Upright", "Modern 5" }, 0));

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIDs::playStyle, 1 }, "Play Style",
        juce::StringArray{ "Finger", "Pick", "Slap", "Palm Mute" }, 0));

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIDs::stringType, 1 }, "Strings",
        juce::StringArray{ "Steel Round", "Nickel Round", "Flatwound", "Tapewound" }, 1));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::pluckPosition, 1 }, "Pluck Pos",
        juce::NormalisableRange<float>(0.08f, 0.45f, 0.001f), 0.27f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::brightness, 1 }, "Brightness",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.58f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::sustain, 1 }, "Sustain",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.72f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::fretBuzz, 1 }, "Fret Buzz",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.24f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::stringAge, 1 }, "String Age",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.22f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::fingerNoise, 1 }, "Attack Noise",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.32f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::bodyResonance, 1 }, "Body Wood",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.34f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::slideTimeMs, 1 }, "Legato Slide",
        juce::NormalisableRange<float>(5.0f, 220.0f, 1.0f, 0.55f), 45.0f,
        juce::AudioParameterFloatAttributes().withLabel("ms")));

    // Pickups & Active Preamp
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::pickupBlend, 1 }, "Neck/Bridge",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.15f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::toneKnob, 1 }, "Tone",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.66f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::pickupHeight, 1 }, "Magnet Heat",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.60f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::activeBass, 1 }, "Pre Bass",
        juce::NormalisableRange<float>(-12.0f, 12.0f, 0.1f), 2.5f,
        juce::AudioParameterFloatAttributes().withLabel("dB")));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::activeMid, 1 }, "Pre Mid",
        juce::NormalisableRange<float>(-12.0f, 12.0f, 0.1f), 1.0f,
        juce::AudioParameterFloatAttributes().withLabel("dB")));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::activeTreble, 1 }, "Pre Treble",
        juce::NormalisableRange<float>(-12.0f, 12.0f, 0.1f), -0.5f,
        juce::AudioParameterFloatAttributes().withLabel("dB")));

    // Sub & Compressor
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::subOctave, 1 }, "Sub Weight",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.10f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::compAmount, 1 }, "Comp",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.45f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::compPunch, 1 }, "Punch",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.55f));

    // Tube Amp & Tone Stack
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIDs::ampModel, 1 }, "Amp Model",
        juce::StringArray{ "SVT Classic", "B-15 FlipTop", "Modern Clean", "DarkGrit BiAmp" }, 0));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::ampDrive, 1 }, "Tube Drive",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.34f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::ampBass, 1 }, "Amp Bass",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.64f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::ampMid, 1 }, "Amp Mid",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.54f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::ampTreble, 1 }, "Amp Treble",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.50f));

    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIDs::ultraLo, 1 }, "Ultra Lo", true));

    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIDs::ultraHi, 1 }, "Ultra Hi", false));

    // Cabinet & Studio Chain
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIDs::cabinetType, 1 }, "Cabinet",
        juce::StringArray{ "8x10 Fridge", "1x15 Vintage", "4x10 + Horn", "Studio DI", "Upright Mic" }, 0));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::cabMix, 1 }, "DI / Cab",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.82f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::chorusMix, 1 }, "Bass Chorus",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.0f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::roomMix, 1 }, "Studio Room",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.14f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIDs::masterGain, 1 }, "Master",
        juce::NormalisableRange<float>(-18.0f, 12.0f, 0.1f), 0.0f,
        juce::AudioParameterFloatAttributes().withLabel("dB")));

    return { p.begin(), p.end() };
}

BassParameters BassXAudioProcessor::readParameters() const noexcept
{
    static_assert(std::atomic<float>::is_always_lock_free, "Atomic float must be lock-free on audio thread");
    constexpr auto relaxed = std::memory_order_relaxed;

    BassParameters out;
    out.bassType      = static_cast<BassType>(static_cast<int>(pBassType->load(relaxed)));
    out.playStyle     = static_cast<PlayStyle>(static_cast<int>(pPlayStyle->load(relaxed)));
    out.stringType    = static_cast<StringType>(static_cast<int>(pStringType->load(relaxed)));
    out.pluckPosition = pPluckPosition->load(relaxed);
    out.brightness    = pBrightness->load(relaxed);
    out.sustain       = pSustain->load(relaxed);
    out.fretBuzz      = pFretBuzz->load(relaxed);
    out.stringAge     = pStringAge->load(relaxed);
    out.fingerNoise   = pFingerNoise->load(relaxed);
    out.bodyResonance = pBodyResonance->load(relaxed);
    out.slideTimeMs   = pSlideTimeMs->load(relaxed);

    out.pickupBlend   = pPickupBlend->load(relaxed);
    out.toneKnob      = pToneKnob->load(relaxed);
    out.pickupHeight  = pPickupHeight->load(relaxed);
    out.activeBassDb  = pActiveBass->load(relaxed);
    out.activeMidDb   = pActiveMid->load(relaxed);
    out.activeTrebleDb= pActiveTreble->load(relaxed);

    out.subOctaveMix  = pSubOctave->load(relaxed);
    out.compAmount    = pCompAmount->load(relaxed);
    out.compPunch     = pCompPunch->load(relaxed);

    out.ampModel      = static_cast<AmpModel>(static_cast<int>(pAmpModel->load(relaxed)));
    out.ampDrive      = pAmpDrive->load(relaxed);
    out.ampBass       = pAmpBass->load(relaxed);
    out.ampMid        = pAmpMid->load(relaxed);
    out.ampTreble     = pAmpTreble->load(relaxed);
    out.ultraLo       = pUltraLo->load(relaxed) > 0.5f;
    out.ultraHi       = pUltraHi->load(relaxed) > 0.5f;

    out.cabinetType   = static_cast<CabinetType>(static_cast<int>(pCabinetType->load(relaxed)));
    out.cabMix        = pCabMix->load(relaxed);
    out.chorusMix     = pChorusMix->load(relaxed);
    out.roomMix       = pRoomMix->load(relaxed);
    out.masterGainDb  = pMasterGain->load(relaxed);
    return out;
}

void BassXAudioProcessor::applyPreset(int index)
{
    if (index < 0 || index >= static_cast<int>(presets.size()))
        return;

    currentPresetIndex.store(index);
    const auto& pr = presets[static_cast<size_t>(index)].params;

    auto setParam = [this](const char* id, float plainValue)
    {
        if (auto* param = apvts.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(plainValue));
    };

    setParam(ParamIDs::bassType,      static_cast<float>(static_cast<int>(pr.bassType)));
    setParam(ParamIDs::playStyle,     static_cast<float>(static_cast<int>(pr.playStyle)));
    setParam(ParamIDs::stringType,    static_cast<float>(static_cast<int>(pr.stringType)));
    setParam(ParamIDs::pluckPosition, pr.pluckPosition);
    setParam(ParamIDs::brightness,    pr.brightness);
    setParam(ParamIDs::sustain,       pr.sustain);
    setParam(ParamIDs::fretBuzz,      pr.fretBuzz);
    setParam(ParamIDs::stringAge,     pr.stringAge);
    setParam(ParamIDs::fingerNoise,   pr.fingerNoise);
    setParam(ParamIDs::bodyResonance, pr.bodyResonance);
    setParam(ParamIDs::slideTimeMs,   pr.slideTimeMs);

    setParam(ParamIDs::pickupBlend,   pr.pickupBlend);
    setParam(ParamIDs::toneKnob,      pr.toneKnob);
    setParam(ParamIDs::pickupHeight,  pr.pickupHeight);
    setParam(ParamIDs::activeBass,    pr.activeBassDb);
    setParam(ParamIDs::activeMid,     pr.activeMidDb);
    setParam(ParamIDs::activeTreble,  pr.activeTrebleDb);

    setParam(ParamIDs::subOctave,     pr.subOctaveMix);
    setParam(ParamIDs::compAmount,    pr.compAmount);
    setParam(ParamIDs::compPunch,     pr.compPunch);

    setParam(ParamIDs::ampModel,      static_cast<float>(static_cast<int>(pr.ampModel)));
    setParam(ParamIDs::ampDrive,      pr.ampDrive);
    setParam(ParamIDs::ampBass,       pr.ampBass);
    setParam(ParamIDs::ampMid,        pr.ampMid);
    setParam(ParamIDs::ampTreble,     pr.ampTreble);
    setParam(ParamIDs::ultraLo,       pr.ultraLo ? 1.0f : 0.0f);
    setParam(ParamIDs::ultraHi,       pr.ultraHi ? 1.0f : 0.0f);

    setParam(ParamIDs::cabinetType,   static_cast<float>(static_cast<int>(pr.cabinetType)));
    setParam(ParamIDs::cabMix,        pr.cabMix);
    setParam(ParamIDs::chorusMix,     pr.chorusMix);
    setParam(ParamIDs::roomMix,       pr.roomMix);
    setParam(ParamIDs::masterGain,    pr.masterGainDb);
}

void BassXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    const double sr = std::max(22050.0, sampleRate);
    voiceEngine.prepare(sr);
    subOctaver.prepare(sr);
    compressor.prepare(sr);
    tubeAmp.prepare(sr);
    cabinet.prepare(sr);
    masterChain.prepare(sr);
    setLatencySamples(tubeAmp.getLatencySamples());
    keyboardState.reset();
}

void BassXAudioProcessor::releaseResources()
{
    voiceEngine.reset();
}

bool BassXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    if (layouts.getMainOutputChannelSet() != juce::AudioChannelSet::mono()
        && layouts.getMainOutputChannelSet() != juce::AudioChannelSet::stereo())
        return false;
    return true;
}

void BassXAudioProcessor::triggerNoteFromUI(int midiNote, float velocity)
{
    keyboardState.noteOn(1, midiNote, velocity);
}

void BassXAudioProcessor::releaseNoteFromUI(int midiNote)
{
    keyboardState.noteOff(1, midiNote, 0.0f);
}

void BassXAudioProcessor::handleMidiMessage(const juce::MidiMessage& msg, const BassParameters& params) noexcept
{
    if (msg.isNoteOn())
    {
        voiceEngine.noteOn(msg.getNoteNumber(), msg.getFloatVelocity(), params);
    }
    else if (msg.isNoteOff())
    {
        voiceEngine.noteOff(msg.getNoteNumber(), params);
    }
    else if (msg.isAllSoundOff())
    {
        // CC120: silence voices and every tail (preallocated buffers only, no allocation)
        voiceEngine.reset();
        subOctaver.reset();
        compressor.reset();
        tubeAmp.reset();
        cabinet.reset();
        masterChain.reset();
    }
    else if (msg.isAllNotesOff())
    {
        voiceEngine.allNotesOff();
    }
    else if (msg.isPitchWheel())
    {
        const double norm = (static_cast<double>(msg.getPitchWheelValue()) - 8192.0) / 8192.0;
        voiceEngine.setPitchBend(norm, params);
    }
    else if (msg.isController())
    {
        const int cc = msg.getControllerNumber();
        const int val = msg.getControllerValue();
        if (cc == 1) // Mod wheel -> finger vibrato
            voiceEngine.setModWheel(static_cast<double>(val) / 127.0);
        else if (cc == 64) // Sustain pedal
            voiceEngine.setSustainPedal(val >= 64);
    }
}

void BassXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    const BassParameters params = readParameters();
    if (numSamples <= 0 || numChannels <= 0)
    {
        for (const auto meta : midiMessages)
            handleMidiMessage(meta.getMessage(), params);
        return;
    }

    // Merge interactive UI fretboard/keyboard MIDI events into the buffer
#if !NT_JUCE_IN_PROCESS
    keyboardState.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    auto* outL = buffer.getWritePointer(0);
    auto* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;
    for (int ch = 2; ch < numChannels; ++ch)
        buffer.clear(ch, 0, numSamples);

    float blockPeakL = 0.0f;
    float blockPeakR = 0.0f;
    int sWrite = scopeWritePos.load(std::memory_order_relaxed);

    auto midiIt = midiMessages.cbegin();
    const auto midiEnd = midiMessages.cend();

    for (int i = 0; i < numSamples; ++i)
    {
        // Sample-accurate MIDI dispatch
        while (midiIt != midiEnd && (*midiIt).samplePosition <= i)
        {
            handleMidiMessage((*midiIt).getMessage(), params);
            ++midiIt;
        }

        // 1. Physical 5-string bidirectional waveguide + magnetic pickups + wood body modes
        double sig = voiceEngine.processSample(params);

        // 2. Analog OC-2 phase-locked sub-octaver weight
        sig = subOctaver.process(sig, static_cast<double>(params.subOctaveMix));

        // 3. Optical/FET studio bass compressor
        sig = compressor.process(sig, params);

        // 4. 4x oversampled tube amp + iron transformer saturation + SVT/B-15 tone stack
        sig = tubeAmp.process(sig, params);

        // 5. Zero-sample physical speaker cabinet + parallel studio DI blend
        sig = cabinet.process(sig, params);

        // 6. High-passed stereo BBD bass chorus + studio room + mono-low tightener + limiter
        const auto stereo = masterChain.process(sig, params);

        if (outR != nullptr)
        {
            outL[i] = stereo.left;
            outR[i] = stereo.right;
        }
        else
        {
            outL[i] = 0.5f * (stereo.left + stereo.right);
        }

        blockPeakL = std::max(blockPeakL, std::fabs(stereo.left));
        blockPeakR = std::max(blockPeakR, std::fabs(stereo.right));

        // Decimate oscilloscope write by 2x so low 41Hz E1 cycles look great on screen
        if ((i & 1) == 0)
        {
            scopeRing[static_cast<size_t>(sWrite)].store(0.5f * (stereo.left + stereo.right), std::memory_order_relaxed);
            sWrite = (sWrite + 1) & (kScopeSize - 1);
        }
    }

    // Drain any MIDI events positioned at end of block
    while (midiIt != midiEnd)
    {
        handleMidiMessage((*midiIt).getMessage(), params);
        ++midiIt;
    }

    scopeWritePos.store(sWrite, std::memory_order_relaxed);

    // Update lock-free UI telemetry
    const auto vis = voiceEngine.getVisualState();
    for (int s = 0; s < BassVoiceEngine::kNumStrings; ++s)
    {
        teleStringAmp[static_cast<size_t>(s)].store(vis[static_cast<size_t>(s)].amplitude, std::memory_order_relaxed);
        teleStringFret[static_cast<size_t>(s)].store(vis[static_cast<size_t>(s)].fret, std::memory_order_relaxed);
        teleStringHeld[static_cast<size_t>(s)].store(vis[static_cast<size_t>(s)].held, std::memory_order_relaxed);
    }

    telePeakL.store(blockPeakL, std::memory_order_relaxed);
    telePeakR.store(blockPeakR, std::memory_order_relaxed);
    teleCompGR.store(compressor.getGainReductionDb(), std::memory_order_relaxed);
}

BassXAudioProcessor::TelemetrySnapshot BassXAudioProcessor::getTelemetry() const noexcept
{
    TelemetrySnapshot snap;
    for (int s = 0; s < BassVoiceEngine::kNumStrings; ++s)
    {
        snap.stringAmp[static_cast<size_t>(s)]  = teleStringAmp[static_cast<size_t>(s)].load(std::memory_order_relaxed);
        snap.stringFret[static_cast<size_t>(s)] = teleStringFret[static_cast<size_t>(s)].load(std::memory_order_relaxed);
        snap.stringHeld[static_cast<size_t>(s)] = teleStringHeld[static_cast<size_t>(s)].load(std::memory_order_relaxed);
    }
    snap.outputPeakL = telePeakL.load(std::memory_order_relaxed);
    snap.outputPeakR = telePeakR.load(std::memory_order_relaxed);
    snap.compGainReductionDb = teleCompGR.load(std::memory_order_relaxed);
    return snap;
}

void BassXAudioProcessor::copyScopeBuffer(std::array<float, kScopeSize>& dest) const noexcept
{
    const int head = scopeWritePos.load(std::memory_order_relaxed);
    for (int i = 0; i < kScopeSize; ++i)
        dest[static_cast<size_t>(i)] = scopeRing[static_cast<size_t>((head + i) & (kScopeSize - 1))].load(std::memory_order_relaxed);
}

int BassXAudioProcessor::getNumPrograms()
{
    return static_cast<int>(presets.size());
}

int BassXAudioProcessor::getCurrentProgram()
{
    return currentPresetIndex.load();
}

void BassXAudioProcessor::setCurrentProgram(int index)
{
    applyPreset(index);
}

const juce::String BassXAudioProcessor::getProgramName(int index)
{
    if (index >= 0 && index < static_cast<int>(presets.size()))
        return presets[static_cast<size_t>(index)].name;
    return {};
}

void BassXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("presetIndex", currentPresetIndex.load(), nullptr);
    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void BassXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            const int schemaVersion = static_cast<int>(tree.getProperty("schemaVersion", 1));
            if (schemaVersion >= 1)
            {
                currentPresetIndex.store(static_cast<int>(tree.getProperty("presetIndex", 0)));
                apvts.replaceState(tree);
            }
        }
    }
}

juce::AudioProcessorEditor* BassXAudioProcessor::createEditor()
{
    return new BassXAudioProcessorEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new BassXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_bassx(juce::AudioProcessor& processor) {
    return static_cast<BassXAudioProcessor&>(processor).getAPVTS();
}
