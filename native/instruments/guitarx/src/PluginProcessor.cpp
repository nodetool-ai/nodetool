#include "PluginProcessor.h"
#include "PluginEditor.h"

namespace guitarx
{

GuitarXAudioProcessor::GuitarXAudioProcessor()
    : AudioProcessor(BusesProperties()
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "GUITARX_STATE", createParameterLayout())
{
    pGuitarBody    = apvts.getRawParameterValue(ParamIds::guitarBody);
    pPickupPos     = apvts.getRawParameterValue(ParamIds::pickupPos);
    pPlayMode      = apvts.getRawParameterValue(ParamIds::playMode);
    pStrumMs       = apvts.getRawParameterValue(ParamIds::strumMs);
    pSwellMs       = apvts.getRawParameterValue(ParamIds::swellMs);
    pGuitarTone    = apvts.getRawParameterValue(ParamIds::guitarTone);
    pPalmMute      = apvts.getRawParameterValue(ParamIds::palmMute);

    pAmpModel      = apvts.getRawParameterValue(ParamIds::ampModel);
    pAmpGain       = apvts.getRawParameterValue(ParamIds::ampGain);
    pAmpBass       = apvts.getRawParameterValue(ParamIds::ampBass);
    pAmpMid        = apvts.getRawParameterValue(ParamIds::ampMid);
    pAmpTreble     = apvts.getRawParameterValue(ParamIds::ampTreble);
    pAmpPresence   = apvts.getRawParameterValue(ParamIds::ampPresence);
    pAmpNoise      = apvts.getRawParameterValue(ParamIds::ampNoise);
    pFeedback      = apvts.getRawParameterValue(ParamIds::feedback);
    pCabModel      = apvts.getRawParameterValue(ParamIds::cabModel);
    pMaster        = apvts.getRawParameterValue(ParamIds::master);

    pTremEnabled   = apvts.getRawParameterValue(ParamIds::tremEnabled);
    pTremRate      = apvts.getRawParameterValue(ParamIds::tremRate);
    pTremDepth     = apvts.getRawParameterValue(ParamIds::tremDepth);

    pChorusEnabled = apvts.getRawParameterValue(ParamIds::chorusEnabled);
    pChorusRate    = apvts.getRawParameterValue(ParamIds::chorusRate);
    pChorusDepth   = apvts.getRawParameterValue(ParamIds::chorusDepth);

    pDelayEnabled  = apvts.getRawParameterValue(ParamIds::delayEnabled);
    pDelayTimeMs   = apvts.getRawParameterValue(ParamIds::delayTimeMs);
    pDelayFeedback = apvts.getRawParameterValue(ParamIds::delayFeedback);
    pDelayMix      = apvts.getRawParameterValue(ParamIds::delayMix);

    pReverbEnabled = apvts.getRawParameterValue(ParamIds::reverbEnabled);
    pReverbMode    = apvts.getRawParameterValue(ParamIds::reverbMode);
    pReverbDecay   = apvts.getRawParameterValue(ParamIds::reverbDecay);
    pReverbMix     = apvts.getRawParameterValue(ParamIds::reverbMix);

    applyFactoryPreset(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout GuitarXAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::guitarBody, 1 }, "Guitar Body",
        juce::StringArray{ "S-Style Strat", "T-Style Twang", "LP Humbucker", "Jazz Archtop", "Baritone Western" }, 1));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::pickupPos, 1 }, "Pickup Position",
        juce::StringArray{ "Neck", "Neck+Mid", "Mid", "Bridge+Mid", "Bridge" }, 4));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::playMode, 1 }, "Play Mode",
        juce::StringArray{ "Pick", "Finger", "Swell", "Mute" }, 0));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::strumMs, 1 }, "Strum ms",
        juce::NormalisableRange<float>(0.0f, 60.0f, 0.5f), 12.0f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::swellMs, 1 }, "Swell ms",
        juce::NormalisableRange<float>(40.0f, 1500.0f, 1.0f, 0.5f), 380.0f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::guitarTone, 1 }, "Guitar Tone",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.85f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::palmMute, 1 }, "Palm Mute",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.0f));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::ampModel, 1 }, "Amp Model",
        juce::StringArray{ "Twin Clean", "AC Chime", "Plexi Crunch", "High-Gain Lead" }, 0));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ampGain, 1 }, "Amp Gain",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.35f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ampBass, 1 }, "Amp Bass",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.52f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ampMid, 1 }, "Amp Mid",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.50f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ampTreble, 1 }, "Amp Treble",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.66f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ampPresence, 1 }, "Amp Presence",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.58f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::ampNoise, 1 }, "Amp Noise",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.5f));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::feedback, 1 }, "Feedback",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.0f));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::cabModel, 1 }, "Cabinet Model",
        juce::StringArray{ "2x12 Open", "1x12 Tweed", "4x12 Closed", "Direct DI" }, 0));

    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::master, 1 }, "Master",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.78f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIds::tremEnabled, 1 }, "Tremolo On", true));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::tremRate, 1 }, "Tremolo Rate",
        juce::NormalisableRange<float>(0.5f, 12.0f, 0.05f, 0.55f), 4.6f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::tremDepth, 1 }, "Tremolo Depth",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.60f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIds::chorusEnabled, 1 }, "Chorus On", false));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::chorusRate, 1 }, "Chorus Rate",
        juce::NormalisableRange<float>(0.1f, 5.0f, 0.02f, 0.55f), 0.85f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::chorusDepth, 1 }, "Chorus Depth",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.005f), 0.42f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIds::delayEnabled, 1 }, "Delay On", true));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::delayTimeMs, 1 }, "Delay Time",
        juce::NormalisableRange<float>(60.0f, 1000.0f, 1.0f, 0.55f), 285.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::delayFeedback, 1 }, "Delay Feedback",
        juce::NormalisableRange<float>(0.0f, 0.86f, 0.005f), 0.30f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::delayMix, 1 }, "Delay Mix",
        juce::NormalisableRange<float>(0.0f, 0.80f, 0.005f), 0.22f));

    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ ParamIds::reverbEnabled, 1 }, "Reverb On", true));
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ ParamIds::reverbMode, 1 }, "Reverb Mode",
        juce::StringArray{ "Spring", "Shimmer" }, 0));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::reverbDecay, 1 }, "Reverb Decay",
        juce::NormalisableRange<float>(0.10f, 0.95f, 0.005f), 0.70f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ ParamIds::reverbMix, 1 }, "Reverb Mix",
        juce::NormalisableRange<float>(0.0f, 0.85f, 0.005f), 0.42f));

    return { params.begin(), params.end() };
}

void GuitarXAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    engine.prepare(sampleRate);
    engine.setParameters(readParameters());
    setLatencySamples(engine.getLatencySamples());
}

void GuitarXAudioProcessor::releaseResources()
{
    engine.allNotesOff();
}

bool GuitarXAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    const auto out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::stereo() || out == juce::AudioChannelSet::mono();
}

GuitarParameters GuitarXAudioProcessor::readParameters() const noexcept
{
    static_assert(std::atomic<float>::is_always_lock_free, "Atomic float must be lock-free on audio thread");
    GuitarParameters p;
    p.guitarBody    = static_cast<int>(std::lround(pGuitarBody->load(std::memory_order_relaxed)));
    p.pickupPos     = static_cast<int>(std::lround(pPickupPos->load(std::memory_order_relaxed)));
    p.playMode      = static_cast<int>(std::lround(pPlayMode->load(std::memory_order_relaxed)));
    p.strumMs       = pStrumMs->load(std::memory_order_relaxed);
    p.swellMs       = pSwellMs->load(std::memory_order_relaxed);
    p.guitarTone    = pGuitarTone->load(std::memory_order_relaxed);
    p.palmMute      = pPalmMute->load(std::memory_order_relaxed);

    p.ampModel      = static_cast<int>(std::lround(pAmpModel->load(std::memory_order_relaxed)));
    p.ampGain       = pAmpGain->load(std::memory_order_relaxed);
    p.ampBass       = pAmpBass->load(std::memory_order_relaxed);
    p.ampMid        = pAmpMid->load(std::memory_order_relaxed);
    p.ampTreble     = pAmpTreble->load(std::memory_order_relaxed);
    p.ampPresence   = pAmpPresence->load(std::memory_order_relaxed);
    p.ampNoise      = pAmpNoise->load(std::memory_order_relaxed);
    p.feedback      = pFeedback->load(std::memory_order_relaxed);
    p.cabModel      = static_cast<int>(std::lround(pCabModel->load(std::memory_order_relaxed)));
    p.master        = pMaster->load(std::memory_order_relaxed);

    p.tremEnabled   = pTremEnabled->load(std::memory_order_relaxed) > 0.5f;
    p.tremRate      = pTremRate->load(std::memory_order_relaxed);
    p.tremDepth     = pTremDepth->load(std::memory_order_relaxed);

    p.chorusEnabled = pChorusEnabled->load(std::memory_order_relaxed) > 0.5f;
    p.chorusRate    = pChorusRate->load(std::memory_order_relaxed);
    p.chorusDepth   = pChorusDepth->load(std::memory_order_relaxed);

    p.delayEnabled  = pDelayEnabled->load(std::memory_order_relaxed) > 0.5f;
    p.delayTimeMs   = pDelayTimeMs->load(std::memory_order_relaxed);
    p.delayFeedback = pDelayFeedback->load(std::memory_order_relaxed);
    p.delayMix      = pDelayMix->load(std::memory_order_relaxed);

    p.reverbEnabled = pReverbEnabled->load(std::memory_order_relaxed) > 0.5f;
    p.reverbMode    = static_cast<int>(std::lround(pReverbMode->load(std::memory_order_relaxed)));
    p.reverbDecay   = pReverbDecay->load(std::memory_order_relaxed);
    p.reverbMix     = pReverbMix->load(std::memory_order_relaxed);
    return p;
}

void GuitarXAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();
    engine.setParameters(readParameters());

    auto handleMidi = [&](const juce::MidiMessage& msg)
    {
        if (msg.isNoteOn())
        {
            engine.noteOn(msg.getNoteNumber(), msg.getFloatVelocity());
        }
        else if (msg.isNoteOff())
        {
            engine.noteOff(msg.getNoteNumber());
        }
        else if (msg.isPitchWheel())
        {
            const float norm = (static_cast<float>(msg.getPitchWheelValue()) - 8192.0f) / 8192.0f;
            engine.setPitchBend(norm);
        }
        else if (msg.isController())
        {
            const int cc = msg.getControllerNumber();
            const int val = msg.getControllerValue();
            if (cc == 1)
                engine.setModWheel(static_cast<float>(val) / 127.0f);
            else if (cc == 64)
                engine.setSustainPedal(val >= 64);
            else if (cc == 120)
                engine.reset();        // All Sound Off: voices and tails (preallocated buffers only)
            else if (cc == 123)
                engine.allNotesOff();
        }
        else if (msg.isAllSoundOff())
        {
            engine.reset();
        }
        else if (msg.isAllNotesOff())
        {
            engine.allNotesOff();
        }
    };

    if (numSamples <= 0 || numChannels <= 0)
    {
        for (const auto metadata : midiMessages)
            handleMidi(metadata.getMessage());
        return;
    }

#if !NT_JUCE_IN_PROCESS
    keyboardState.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    auto* outL = buffer.getWritePointer(0);
    auto* outR = numChannels > 1 ? buffer.getWritePointer(1) : nullptr;
    std::array<float, 256> monoScratchR{};
    auto renderSlice = [&](int start, int count)
    {
        if (outR != nullptr)
        {
            engine.processBlock(outL + start, outR + start, count);
        }
        else
        {
            int done = 0;
            while (done < count)
            {
                const int chunk = std::min(count - done, static_cast<int>(monoScratchR.size()));
                engine.processBlock(outL + start + done, monoScratchR.data(), chunk);
                for (int i = 0; i < chunk; ++i)
                    outL[start + done + i] = 0.5f * (outL[start + done + i] + monoScratchR[static_cast<size_t>(i)]);
                done += chunk;
            }
        }
    };

    int samplePos = 0;
    for (const auto metadata : midiMessages)
    {
        const int eventPos = juce::jlimit(0, numSamples, metadata.samplePosition);
        if (eventPos > samplePos)
        {
            renderSlice(samplePos, eventPos - samplePos);
            samplePos = eventPos;
        }

        handleMidi(metadata.getMessage());
    }

    if (samplePos < numSamples)
        renderSlice(samplePos, numSamples - samplePos);
}

const juce::String GuitarXAudioProcessor::getProgramName(int index)
{
    const auto& presets = getFactoryPresets();
    if (index >= 0 && index < static_cast<int>(presets.size()))
        return presets[static_cast<size_t>(index)].name;
    return {};
}

void GuitarXAudioProcessor::applyFactoryPreset(int index)
{
    const auto& presets = getFactoryPresets();
    if (index < 0 || index >= static_cast<int>(presets.size()))
        return;

    currentPresetIndex.store(index);
    const auto& p = presets[static_cast<size_t>(index)].params;

    auto setParam = [&](const char* id, float plainVal)
    {
        if (auto* param = apvts.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(plainVal));
    };

    setParam(ParamIds::guitarBody,    static_cast<float>(p.guitarBody));
    setParam(ParamIds::pickupPos,     static_cast<float>(p.pickupPos));
    setParam(ParamIds::playMode,      static_cast<float>(p.playMode));
    setParam(ParamIds::strumMs,       p.strumMs);
    setParam(ParamIds::swellMs,       p.swellMs);
    setParam(ParamIds::guitarTone,    p.guitarTone);
    setParam(ParamIds::palmMute,      p.palmMute);

    setParam(ParamIds::ampModel,      static_cast<float>(p.ampModel));
    setParam(ParamIds::ampGain,       p.ampGain);
    setParam(ParamIds::ampBass,       p.ampBass);
    setParam(ParamIds::ampMid,        p.ampMid);
    setParam(ParamIds::ampTreble,     p.ampTreble);
    setParam(ParamIds::ampPresence,   p.ampPresence);
    setParam(ParamIds::ampNoise,      p.ampNoise);
    setParam(ParamIds::feedback,      p.feedback);
    setParam(ParamIds::cabModel,      static_cast<float>(p.cabModel));
    setParam(ParamIds::master,        p.master);

    setParam(ParamIds::tremEnabled,   p.tremEnabled ? 1.0f : 0.0f);
    setParam(ParamIds::tremRate,      p.tremRate);
    setParam(ParamIds::tremDepth,     p.tremDepth);

    setParam(ParamIds::chorusEnabled, p.chorusEnabled ? 1.0f : 0.0f);
    setParam(ParamIds::chorusRate,    p.chorusRate);
    setParam(ParamIds::chorusDepth,   p.chorusDepth);

    setParam(ParamIds::delayEnabled,  p.delayEnabled ? 1.0f : 0.0f);
    setParam(ParamIds::delayTimeMs,   p.delayTimeMs);
    setParam(ParamIds::delayFeedback, p.delayFeedback);
    setParam(ParamIds::delayMix,      p.delayMix);

    setParam(ParamIds::reverbEnabled, p.reverbEnabled ? 1.0f : 0.0f);
    setParam(ParamIds::reverbMode,    static_cast<float>(p.reverbMode));
    setParam(ParamIds::reverbDecay,   p.reverbDecay);
    setParam(ParamIds::reverbMix,     p.reverbMix);
}

void GuitarXAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty("schemaVersion", 1, nullptr);
    state.setProperty("presetIndex", currentPresetIndex.load(), nullptr);
    if (std::unique_ptr<juce::XmlElement> xml{ state.createXml() })
        copyXmlToBinary(*xml, destData);
}

void GuitarXAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
    if (xmlState != nullptr && xmlState->hasTagName(apvts.state.getType()))
    {
        auto tree = juce::ValueTree::fromXml(*xmlState);
        const int maxPreset = std::max(0, static_cast<int>(getFactoryPresets().size()) - 1);
        const int idx = std::clamp(static_cast<int>(tree.getProperty("presetIndex", 0)), 0, maxPreset);
        currentPresetIndex.store(idx);
        const bool preportState = !tree.hasProperty("schemaVersion");
        apvts.replaceState(tree);
        // State saved before the port has no ampNoise parameter. Keep the old sound: no hiss or hum.
        if (preportState)
            if (auto* noise = apvts.getParameter(ParamIds::ampNoise))
                noise->setValueNotifyingHost(noise->convertTo0to1(0.0f));
    }
}

juce::AudioProcessorEditor* GuitarXAudioProcessor::createEditor()
{
    return new GuitarXAudioProcessorEditor(*this);
}

} // namespace guitarx

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new guitarx::GuitarXAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_guitarx(juce::AudioProcessor& processor) {
    return static_cast<guitarx::GuitarXAudioProcessor&>(processor).getAPVTS();
}
