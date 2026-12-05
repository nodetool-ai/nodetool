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
    setLatencySamples(engine_.getLatencySamples());
    syncParametersToEngine();
    {
        StepPattern pat{};
        for (int p = 0; p < kNumPads; ++p)
            for (int s = 0; s < kNumSteps; ++s)
                pat.velocities[p][s] = sharedPatternAtomic_[p][s].load(std::memory_order_acquire);
        engine_.sequencer().setPattern(pat);
    }
    engine_.updateReverbParams();
}

void ImpactXAudioProcessor::releaseResources()
{
    engine_.reset();
}

bool ImpactXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::stereo() || out == juce::AudioChannelSet::mono();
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
    const int numChannels = buffer.getNumChannels();
    // A zero-length block still carries MIDI (a note-off must not be lost), so only
    // bail out when there is no channel to write. renderSpan() ignores empty spans.
    if (numChannels <= 0)
    {
        midiMessages.clear();
        return;
    }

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

    // Apply any pending sequencer pattern edits from UI thread (100% lock-free)
    if (patternDirty_.exchange(false, std::memory_order_acq_rel))
    {
        StepPattern pat{};
        for (int p = 0; p < kNumPads; ++p)
            for (int s = 0; s < kNumSteps; ++s)
                pat.velocities[p][s] = sharedPatternAtomic_[p][s].load(std::memory_order_relaxed);
        engine_.sequencer().setPattern(pat);
    }

    // Drain UI pad audition triggers
    while (triggerRead_.load(std::memory_order_acquire) != triggerWrite_.load(std::memory_order_acquire))
    {
        const int r = triggerRead_.load(std::memory_order_relaxed);
        const auto ev = triggerQueue_[r];
        triggerRead_.store((r + 1) % kTriggerQueueSize, std::memory_order_release);
        engine_.triggerPad(ev.padIndex, ev.velocity);
    }

    float* outL = buffer.getWritePointer(0);
    float* outR = (numChannels > 1) ? buffer.getWritePointer(1) : nullptr;
    for (int ch = 2; ch < numChannels; ++ch)
        buffer.clear(ch, 0, numSamples);

    auto renderSpan = [&](int start, int count) noexcept
    {
        if (count <= 0)
            return;
        if (outR != nullptr)
        {
            engine_.processBlock(outL + start, outR + start, count);
        }
        else
        {
            // Allocation-free mono downmix 0.5*(L+R)
            constexpr int kChunk = 256;
            float tmpL[kChunk];
            float tmpR[kChunk];
            int done = 0;
            while (done < count)
            {
                const int n = std::min(kChunk, count - done);
                engine_.processBlock(tmpL, tmpR, n);
                for (int i = 0; i < n; ++i)
                    outL[start + done + i] = 0.5f * (tmpL[i] + tmpR[i]);
                done += n;
            }
        }
    };

    // Sample-accurate MIDI dispatch
    int samplePos = 0;
    for (const auto metadata : midiMessages)
    {
        const int eventSample = std::clamp(metadata.samplePosition, 0, numSamples);
        if (eventSample > samplePos)
        {
            renderSpan(samplePos, eventSample - samplePos);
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
        else if (msg.isAllSoundOff())
        {
            engine_.reset(); // CC120: silence voices and tails (reverb, master bus)
        }
        else if (msg.isAllNotesOff())
        {
            engine_.allNotesOff(); // CC123: release only, tails ring
        }
    }

    if (samplePos < numSamples)
        renderSpan(samplePos, numSamples - samplePos);

    midiMessages.clear();

    // Publish wait-free triple-buffered telemetry snapshot for UI
    telemetrySlots_[static_cast<size_t>(telemetryWriteIdx_)] = engine_.captureTelemetry();
    // Publish with the dirty bit set so the reader swaps only when data is new.
    const int published = static_cast<int>(static_cast<unsigned>(telemetryWriteIdx_) | static_cast<unsigned>(kTelemetryDirty));
    const int previous = telemetrySharedIdx_.exchange(published, std::memory_order_acq_rel);
    telemetryWriteIdx_ = static_cast<int>(static_cast<unsigned>(previous) & static_cast<unsigned>(kTelemetryIdxMask));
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

    for (int p = 0; p < kNumPads; ++p)
        for (int s = 0; s < kNumSteps; ++s)
            sharedPatternAtomic_[p][s].store(preset.pattern.velocities[p][s], std::memory_order_relaxed);
    patternDirty_.store(true, std::memory_order_release);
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
    StepPattern pat{};
    for (int p = 0; p < kNumPads; ++p)
        for (int s = 0; s < kNumSteps; ++s)
            pat.velocities[p][s] = sharedPatternAtomic_[p][s].load(std::memory_order_acquire);
    return pat;
}

void ImpactXAudioProcessor::cycleSequencerStep(int padIndex, int stepIndex)
{
    if (padIndex < 0 || padIndex >= kNumPads || stepIndex < 0 || stepIndex >= kNumSteps)
        return;
    const float cur = sharedPatternAtomic_[padIndex][stepIndex].load(std::memory_order_relaxed);
    const float next = (cur < 0.05f) ? 0.72f : ((cur < 0.85f) ? 1.0f : 0.0f);
    sharedPatternAtomic_[padIndex][stepIndex].store(next, std::memory_order_relaxed);
    patternDirty_.store(true, std::memory_order_release);
}

void ImpactXAudioProcessor::setSequencerStep(int padIndex, int stepIndex, float velocity)
{
    if (padIndex < 0 || padIndex >= kNumPads || stepIndex < 0 || stepIndex >= kNumSteps)
        return;
    sharedPatternAtomic_[padIndex][stepIndex].store(std::clamp(velocity, 0.0f, 1.0f), std::memory_order_relaxed);
    patternDirty_.store(true, std::memory_order_release);
}

void ImpactXAudioProcessor::clearSequencerLane(int padIndex)
{
    if (padIndex >= 0 && padIndex < kNumPads)
        for (int s = 0; s < kNumSteps; ++s)
            sharedPatternAtomic_[padIndex][s].store(0.0f, std::memory_order_relaxed);
    patternDirty_.store(true, std::memory_order_release);
}

void ImpactXAudioProcessor::resetSequencerPattern()
{
    const auto& preset = getFactoryPresets()[std::clamp(currentPreset_.load(), 0, kNumPresets - 1)];
    for (int p = 0; p < kNumPads; ++p)
        for (int s = 0; s < kNumSteps; ++s)
            sharedPatternAtomic_[p][s].store(preset.pattern.velocities[p][s], std::memory_order_relaxed);
    patternDirty_.store(true, std::memory_order_release);
}

TelemetrySnapshot ImpactXAudioProcessor::getTelemetrySnapshot() const noexcept
{
    if ((static_cast<unsigned>(telemetrySharedIdx_.load(std::memory_order_acquire)) & static_cast<unsigned>(kTelemetryDirty)) != 0u)
        telemetryReadIdx_ = static_cast<int>(static_cast<unsigned>(telemetrySharedIdx_.exchange(telemetryReadIdx_, std::memory_order_acq_rel)) & static_cast<unsigned>(kTelemetryIdxMask));
    return telemetrySlots_[static_cast<size_t>(telemetryReadIdx_)];
}

void ImpactXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("currentPreset", std::clamp(currentPreset_.load(), 0, kNumPresets - 1), nullptr);
    state.setProperty("selectedPad", std::clamp(selectedPad_.load(), 0, kNumPads - 1), nullptr);

    // Serialize step pattern compactly (lock-free atomic snapshot)
    juce::String patternCsv;
    for (int p = 0; p < kNumPads; ++p)
    {
        for (int s = 0; s < kNumSteps; ++s)
        {
            if (p > 0 || s > 0)
                patternCsv += ",";
            const float v = std::clamp(sharedPatternAtomic_[p][s].load(std::memory_order_acquire), 0.0f, 1.0f);
            patternCsv += juce::String(v, 2);
        }
    }
    state.setProperty("stepPattern", patternCsv, nullptr);

    if (auto xml = state.createXml())
        copyXmlToBinary(*xml, destData);
}

void ImpactXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (data == nullptr || sizeInBytes <= 0)
        return;
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        if (xml->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xml);
            const int schemaVersion = static_cast<int>(tree.getProperty("schemaVersion", 1));
            if (schemaVersion < 1)
                return;

            apvts.replaceState(tree);
            // Clamp all restored parameters to valid finite [0..1] range
            for (auto* param : getParameters())
            {
                if (auto* ranged = dynamic_cast<juce::RangedAudioParameter*>(param))
                {
                    float norm = ranged->getValue();
                    if (!std::isfinite(norm)) norm = ranged->getDefaultValue();
                    norm = std::clamp(norm, 0.0f, 1.0f);
                    if (norm != ranged->getValue()) ranged->setValueNotifyingHost(norm);
                }
            }

            currentPreset_.store(std::clamp(static_cast<int>(tree.getProperty("currentPreset", 0)), 0, kNumPresets - 1),
                                 std::memory_order_relaxed);
            selectedPad_.store(std::clamp(static_cast<int>(tree.getProperty("selectedPad", 0)), 0, kNumPads - 1),
                               std::memory_order_relaxed);

            const juce::String csv = tree.getProperty("stepPattern", "").toString();
            if (csv.isNotEmpty())
            {
                juce::StringArray tokens;
                tokens.addTokens(csv, ",", "");
                if (tokens.size() == kNumPads * kNumSteps)
                {
                    int idx = 0;
                    for (int p = 0; p < kNumPads; ++p)
                        for (int s = 0; s < kNumSteps; ++s)
                        {
                            float v = tokens[idx++].getFloatValue();
                            if (!std::isfinite(v)) v = 0.0f;
                            sharedPatternAtomic_[p][s].store(std::clamp(v, 0.0f, 1.0f), std::memory_order_relaxed);
                        }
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
