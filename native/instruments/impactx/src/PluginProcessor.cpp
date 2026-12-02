#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace impactx
{

juce::String ImpactXAudioProcessor::padParamId(int padIndex, const char* suffix)
{
    return "pad" + juce::String(padIndex) + "_" + suffix;
}

juce::AudioProcessorValueTreeState::ParameterLayout ImpactXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    // Master & Stage Bus parameters
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("stageSpace", 1), "Stage Space",
        juce::StringArray{ "STUDIO", "STAGE", "CATHEDRAL", "COLOSSEUM" }, 1));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("subWeight", 1), "Sub Weight",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.52f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("slamComp", 1), "Slam Comp",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.50f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("stageSize", 1), "Stage Size",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.58f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("stageMix", 1), "Stage Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.36f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("outputGain", 1), "Output",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), 0.84f));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("chromaticTarget", 1), "Chromatic Target",
        juce::StringArray{ "BRAAAM", "SUB DROP", "BOWED METAL", "SELECTED PAD" }, 0));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("bpm", 1), "BPM",
        juce::NormalisableRange<float>(60.0f, 180.0f, 0.5f), 118.0f));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("intensity", 1), "Intensity",
        juce::StringArray{ "LOW", "MED", "EPIC" }, 2));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("seqPlay", 1), "Pattern Play", false));

    // Per-Pad parameters for all 12 pads
    const auto& defaultPreset = getFactoryPresets()[0];
    for (int p = 0; p < kNumPads; ++p)
    {
        const auto& def = defaultPreset.pads[p];
        const juce::String prefix = juce::String(kPadInfo[p].shortName) + " ";

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "tune"), 1), prefix + "Tune",
            juce::NormalisableRange<float>(-12.0f, 12.0f, 0.1f), def.tuneSemitones));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "decay"), 1), prefix + "Decay",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def.decay));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "punch"), 1), prefix + "Punch",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def.punch));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "flam"), 1), prefix + "Flam / Spread",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def.flamSpread));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "drive"), 1), prefix + "Drive",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def.drive));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "pan"), 1), prefix + "Pan",
            juce::NormalisableRange<float>(-1.0f, 1.0f, 0.01f), def.pan));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "send"), 1), prefix + "Stage Send",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def.stageSend));

        params.push_back(std::make_unique<juce::AudioParameterFloat>(
            juce::ParameterID(padParamId(p, "level"), 1), prefix + "Level",
            juce::NormalisableRange<float>(0.0f, 1.0f, 0.001f), def.level));

        params.push_back(std::make_unique<juce::AudioParameterBool>(
            juce::ParameterID(padParamId(p, "mute"), 1), prefix + "Mute", false));

        params.push_back(std::make_unique<juce::AudioParameterBool>(
            juce::ParameterID(padParamId(p, "solo"), 1), prefix + "Solo", false));

        params.push_back(std::make_unique<juce::AudioParameterChoice>(
            juce::ParameterID(padParamId(p, "char"), 1), prefix + "Mode",
            juce::StringArray{ "STD", "ALT" }, static_cast<int>(def.character)));
    }

    return { params.begin(), params.end() };
}

ImpactXAudioProcessor::ImpactXAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "IMPACTX_STATE", createParameterLayout())
{
    stageSpacePtr_ = apvts.getRawParameterValue("stageSpace");
    subWeightPtr_ = apvts.getRawParameterValue("subWeight");
    slamCompPtr_ = apvts.getRawParameterValue("slamComp");
    stageSizePtr_ = apvts.getRawParameterValue("stageSize");
    stageMixPtr_ = apvts.getRawParameterValue("stageMix");
    outputGainPtr_ = apvts.getRawParameterValue("outputGain");
    chromaTargetPtr_ = apvts.getRawParameterValue("chromaticTarget");
    bpmPtr_ = apvts.getRawParameterValue("bpm");
    intensityPtr_ = apvts.getRawParameterValue("intensity");
    seqPlayPtr_ = apvts.getRawParameterValue("seqPlay");

    for (int p = 0; p < kNumPads; ++p)
    {
        padParamPtrs_[p].tune = apvts.getRawParameterValue(padParamId(p, "tune"));
        padParamPtrs_[p].decay = apvts.getRawParameterValue(padParamId(p, "decay"));
        padParamPtrs_[p].punch = apvts.getRawParameterValue(padParamId(p, "punch"));
        padParamPtrs_[p].flam = apvts.getRawParameterValue(padParamId(p, "flam"));
        padParamPtrs_[p].drive = apvts.getRawParameterValue(padParamId(p, "drive"));
        padParamPtrs_[p].pan = apvts.getRawParameterValue(padParamId(p, "pan"));
        padParamPtrs_[p].send = apvts.getRawParameterValue(padParamId(p, "send"));
        padParamPtrs_[p].level = apvts.getRawParameterValue(padParamId(p, "level"));
        padParamPtrs_[p].mute = apvts.getRawParameterValue(padParamId(p, "mute"));
        padParamPtrs_[p].solo = apvts.getRawParameterValue(padParamId(p, "solo"));
        padParamPtrs_[p].character = apvts.getRawParameterValue(padParamId(p, "char"));
    }

    engine_.prepare(48000.0f);
    applyFactoryPreset(0);
}

void ImpactXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    engine_.prepare(static_cast<float>(sampleRate));
    syncParametersToEngine();
    {
        const juce::SpinLock::ScopedLockType lock(patternLock_);
        engine_.sequencer().setPattern(sharedPattern_);
    }
    engine_.updateReverbParams();
}

void ImpactXAudioProcessor::releaseResources()
{
    engine_.reset();
}

bool ImpactXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void ImpactXAudioProcessor::syncParametersToEngine() noexcept
{
    auto& m = engine_.masterParams();
    m.stageSpace = static_cast<StageSpace>(std::clamp(static_cast<int>(std::round(stageSpacePtr_->load())), 0, 3));
    m.subWeight = subWeightPtr_->load();
    m.slamComp = slamCompPtr_->load();
    m.stageSize = stageSizePtr_->load();
    m.stageMix = stageMixPtr_->load();
    m.outputGain = outputGainPtr_->load();
    m.chromaticTarget = static_cast<ChromaticTarget>(std::clamp(static_cast<int>(std::round(chromaTargetPtr_->load())), 0, 3));
    m.bpm = bpmPtr_->load();
    m.intensity = static_cast<SequencerIntensity>(std::clamp(static_cast<int>(std::round(intensityPtr_->load())), 0, 2));
    m.sequencerPlaying = seqPlayPtr_->load() > 0.5f;

    engine_.setSelectedPad(selectedPad_.load(std::memory_order_relaxed));

    for (int p = 0; p < kNumPads; ++p)
    {
        auto& dst = engine_.padParams(p);
        const auto& src = padParamPtrs_[p];
        dst.tuneSemitones = src.tune->load();
        dst.decay = src.decay->load();
        dst.punch = src.punch->load();
        dst.flamSpread = src.flam->load();
        dst.drive = src.drive->load();
        dst.pan = src.pan->load();
        dst.stageSend = src.send->load();
        dst.level = src.level->load();
        dst.muted = src.mute->load() > 0.5f;
        dst.soloed = src.solo->load() > 0.5f;
        dst.character = (src.character->load() > 0.5f) ? VoiceCharacter::Alternate : VoiceCharacter::Default;
    }
}

void ImpactXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    if (numSamples <= 0 || buffer.getNumChannels() < 2)
        return;

    syncParametersToEngine();

    // Sync host BPM if DAW transport provides one
    if (auto* ph = getPlayHead())
    {
        if (auto pos = ph->getPosition())
        {
            if (auto hostBpm = pos->getBpm())
            {
                if (*hostBpm >= 50.0 && *hostBpm <= 220.0)
                    engine_.masterParams().bpm = static_cast<float>(*hostBpm);
            }
        }
    }

#if NT_JUCE_IN_PROCESS
    if (patternDirty_.exchange(false, std::memory_order_acq_rel)) {
        engine_.sequencer().setPattern(sharedPattern_);
    }
#else
    // Apply any pending sequencer pattern edits from UI thread
    if (patternDirty_.exchange(false, std::memory_order_acq_rel))
    {
        const juce::SpinLock::ScopedTryLockType tryLock(patternLock_);
        if (tryLock.isLocked())
            engine_.sequencer().setPattern(sharedPattern_);
        else
            patternDirty_.store(true, std::memory_order_release);
    }

#endif
    // Drain UI pad audition triggers
    while (triggerRead_.load(std::memory_order_acquire) != triggerWrite_.load(std::memory_order_acquire))
    {
        const int r = triggerRead_.load(std::memory_order_relaxed);
        const auto ev = triggerQueue_[r];
        triggerRead_.store((r + 1) % kTriggerQueueSize, std::memory_order_release);
        engine_.triggerPad(ev.padIndex, ev.velocity);
    }

    float* outL = buffer.getWritePointer(0);
    float* outR = buffer.getWritePointer(1);

    // Sample-accurate MIDI dispatch
    int samplePos = 0;
    for (const auto metadata : midiMessages)
    {
        const int eventSample = std::clamp(metadata.samplePosition, 0, numSamples);
        if (eventSample > samplePos)
        {
            engine_.processBlock(outL + samplePos, outR + samplePos, eventSample - samplePos);
            samplePos = eventSample;
        }

        const auto msg = metadata.getMessage();
        if (msg.isNoteOn())
        {
            engine_.handleMidiNoteOn(msg.getNoteNumber(), msg.getFloatVelocity());
        }
        else if (msg.isNoteOff())
        {
            engine_.handleMidiNoteOff(msg.getNoteNumber());
        }
        else if (msg.isAllNotesOff() || msg.isAllSoundOff())
        {
            engine_.reset();
        }
    }

    if (samplePos < numSamples)
        engine_.processBlock(outL + samplePos, outR + samplePos, numSamples - samplePos);

#if !NT_JUCE_IN_PROCESS
    // Publish telemetry snapshot for UI
    {
        const juce::SpinLock::ScopedTryLockType lock(telemetryLock_);
        if (lock.isLocked())
            telemetry_ = engine_.captureTelemetry();
    }
#endif
}

juce::AudioProcessorEditor* ImpactXAudioProcessor::createEditor()
{
    return new ImpactXAudioProcessorEditor(*this);
}

const juce::String ImpactXAudioProcessor::getProgramName(int index)
{
    const auto& presets = getFactoryPresets();
    const int idx = std::clamp(index, 0, kNumPresets - 1);
    return presets[idx].name;
}

void ImpactXAudioProcessor::applyFactoryPreset(int presetIndex)
{
    const auto& presets = getFactoryPresets();
    const int idx = std::clamp(presetIndex, 0, kNumPresets - 1);
    const auto& preset = presets[idx];
    currentPreset_.store(idx, std::memory_order_relaxed);

    auto setParamNorm = [this](const juce::String& id, float plainValue)
    {
        if (auto* param = apvts.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(plainValue));
    };

    setParamNorm("stageSpace", static_cast<float>(preset.master.stageSpace));
    setParamNorm("subWeight", preset.master.subWeight);
    setParamNorm("slamComp", preset.master.slamComp);
    setParamNorm("stageSize", preset.master.stageSize);
    setParamNorm("stageMix", preset.master.stageMix);
    setParamNorm("outputGain", preset.master.outputGain);
    setParamNorm("chromaticTarget", static_cast<float>(preset.master.chromaticTarget));
    setParamNorm("bpm", preset.master.bpm);
    setParamNorm("intensity", static_cast<float>(preset.master.intensity));

    for (int p = 0; p < kNumPads; ++p)
    {
        const auto& pad = preset.pads[p];
        setParamNorm(padParamId(p, "tune"), pad.tuneSemitones);
        setParamNorm(padParamId(p, "decay"), pad.decay);
        setParamNorm(padParamId(p, "punch"), pad.punch);
        setParamNorm(padParamId(p, "flam"), pad.flamSpread);
        setParamNorm(padParamId(p, "drive"), pad.drive);
        setParamNorm(padParamId(p, "pan"), pad.pan);
        setParamNorm(padParamId(p, "send"), pad.stageSend);
        setParamNorm(padParamId(p, "level"), pad.level);
        setParamNorm(padParamId(p, "mute"), pad.muted ? 1.0f : 0.0f);
        setParamNorm(padParamId(p, "solo"), pad.soloed ? 1.0f : 0.0f);
        setParamNorm(padParamId(p, "char"), static_cast<float>(pad.character));
    }

    {
        const juce::SpinLock::ScopedLockType lock(patternLock_);
        sharedPattern_ = preset.pattern;
        patternDirty_.store(true, std::memory_order_release);
    }
}

void ImpactXAudioProcessor::setSelectedPad(int padIndex) noexcept
{
    selectedPad_.store(std::clamp(padIndex, 0, kNumPads - 1), std::memory_order_relaxed);
}

void ImpactXAudioProcessor::triggerPadFromUI(int padIndex, float velocity) noexcept
{
    const int w = triggerWrite_.load(std::memory_order_relaxed);
    const int nextW = (w + 1) % kTriggerQueueSize;
    if (nextW == triggerRead_.load(std::memory_order_acquire))
        return; // queue full

    triggerQueue_[w] = { std::clamp(padIndex, 0, kNumPads - 1), dsp::clampf(velocity, 0.05f, 1.0f) };
    triggerWrite_.store(nextW, std::memory_order_release);
}

StepPattern ImpactXAudioProcessor::getStepPatternCopy() const
{
    const juce::SpinLock::ScopedLockType lock(patternLock_);
    return sharedPattern_;
}

void ImpactXAudioProcessor::cycleSequencerStep(int padIndex, int stepIndex)
{
    const juce::SpinLock::ScopedLockType lock(patternLock_);
    sharedPattern_.cycleStep(padIndex, stepIndex);
    patternDirty_.store(true, std::memory_order_release);
}

void ImpactXAudioProcessor::setSequencerStep(int padIndex, int stepIndex, float velocity)
{
    const juce::SpinLock::ScopedLockType lock(patternLock_);
    sharedPattern_.setStep(padIndex, stepIndex, velocity);
    patternDirty_.store(true, std::memory_order_release);
}

void ImpactXAudioProcessor::clearSequencerLane(int padIndex)
{
    const juce::SpinLock::ScopedLockType lock(patternLock_);
    if (padIndex >= 0 && padIndex < kNumPads)
        sharedPattern_.velocities[padIndex].fill(0.0f);
    patternDirty_.store(true, std::memory_order_release);
}

void ImpactXAudioProcessor::resetSequencerPattern()
{
    const auto& preset = getFactoryPresets()[std::clamp(currentPreset_.load(), 0, kNumPresets - 1)];
    const juce::SpinLock::ScopedLockType lock(patternLock_);
    sharedPattern_ = preset.pattern;
    patternDirty_.store(true, std::memory_order_release);
}

TelemetrySnapshot ImpactXAudioProcessor::getTelemetrySnapshot() const
{
    const juce::SpinLock::ScopedLockType lock(telemetryLock_);
    return telemetry_;
}

void ImpactXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("currentPreset", currentPreset_.load(), nullptr);
    state.setProperty("selectedPad", selectedPad_.load(), nullptr);

    // Serialize step pattern compactly
    juce::String patternCsv;
    {
        const juce::SpinLock::ScopedLockType lock(patternLock_);
        for (int p = 0; p < kNumPads; ++p)
        {
            for (int s = 0; s < kNumSteps; ++s)
            {
                if (p > 0 || s > 0)
                    patternCsv += ",";
                patternCsv += juce::String(sharedPattern_.velocities[p][s], 2);
            }
        }
    }
    state.setProperty("stepPattern", patternCsv, nullptr);

    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void ImpactXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            apvts.replaceState(tree);
            currentPreset_.store(static_cast<int>(tree.getProperty("currentPreset", 0)), std::memory_order_relaxed);
            selectedPad_.store(static_cast<int>(tree.getProperty("selectedPad", 0)), std::memory_order_relaxed);

            const juce::String csv = tree.getProperty("stepPattern", "").toString();
            if (csv.isNotEmpty())
            {
                juce::StringArray tokens;
                tokens.addTokens(csv, ",", "");
                if (tokens.size() == kNumPads * kNumSteps)
                {
                    const juce::SpinLock::ScopedLockType lock(patternLock_);
                    int idx = 0;
                    for (int p = 0; p < kNumPads; ++p)
                        for (int s = 0; s < kNumSteps; ++s)
                            sharedPattern_.velocities[p][s] = std::clamp(tokens[idx++].getFloatValue(), 0.0f, 1.0f);
                    patternDirty_.store(true, std::memory_order_release);
                }
            }
        }
    }
}

} // namespace impactx

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new impactx::ImpactXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_impactx(juce::AudioProcessor& processor) {
    return static_cast<impactx::ImpactXAudioProcessor&>(processor).apvts;
}
