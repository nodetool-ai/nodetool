#include "PluginProcessor.h"
#include "PluginEditor.h"
#include <cmath>
#include <algorithm>

namespace strata
{
    StrataAudioProcessor::StrataAudioProcessor()
        : AudioProcessor(BusesProperties()
              .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
          apvts(*this, nullptr, "STRATA_STATE", createParameterLayout())
    {
        setCurrentProgram(0);
    }

    float StrataAudioProcessor::getParam(const char* id) const noexcept
    {
        if (auto* p = apvts.getRawParameterValue(id))
            return p->load(std::memory_order_relaxed);
        return 0.0f;
    }

    void StrataAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock)
    {
        currentSampleRate = std::max(8000.0, sampleRate);
        engine.prepare(currentSampleRate, samplesPerBlock);
        effects.prepare(currentSampleRate, samplesPerBlock);
        lfo1.prepare(currentSampleRate, 0xA1B2C3D4u);
        lfo2.prepare(currentSampleRate, 0x9E3779B9u);
        keyboardState.reset();
        midiCollector.reset(currentSampleRate);
        sustainedNotes.fill(false);
        sustainPedalDown = false;

        const int srcIdx = static_cast<int>(getParam(ParamID::sourceIndex));
        engine.setSample(sampleBank.getSample(srcIdx));
        lastSourceIndex = srcIdx;
    }

    void StrataAudioProcessor::releaseResources()
    {
        engine.reset();
        effects.reset();
    }

    bool StrataAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
    {
        return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
    }

    std::shared_ptr<const dsp::SampleData> StrataAudioProcessor::getCurrentSample() const
    {
        const int srcIdx = static_cast<int>(getParam(ParamID::sourceIndex));
        return sampleBank.getSample(srcIdx);
    }

    bool StrataAudioProcessor::loadUserSampleFile(const juce::File& file, juce::String& errorOut)
    {
        if (!sampleBank.loadUserSample(file, errorOut))
            return false;

        if (auto* p = apvts.getParameter(ParamID::sourceIndex))
            p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(dsp::SampleBank::kUserSourceIndex)));

        lastUserSampleReady = false; // Force engine refresh on next audio block
        return true;
    }

    void StrataAudioProcessor::triggerAuditionNote(int midiNote, float velocity)
    {
        auto msg = juce::MidiMessage::noteOn(1, std::clamp(midiNote, 0, 127), std::clamp(velocity, 0.05f, 1.0f));
        msg.setTimeStamp(juce::Time::getMillisecondCounterHiRes() * 0.001);
        midiCollector.addMessageToQueue(msg);
    }

    void StrataAudioProcessor::releaseAuditionNote(int midiNote)
    {
        auto msg = juce::MidiMessage::noteOff(1, std::clamp(midiNote, 0, 127));
        msg.setTimeStamp(juce::Time::getMillisecondCounterHiRes() * 0.001);
        midiCollector.addMessageToQueue(msg);
    }

    int StrataAudioProcessor::getNumPrograms()
    {
        return static_cast<int>(getFactoryPresets().size());
    }

    void StrataAudioProcessor::setCurrentProgram(int index)
    {
        const auto& presets = getFactoryPresets();
        if (presets.empty()) return;
        const int clamped = std::clamp(index, 0, static_cast<int>(presets.size()) - 1);
        currentPresetIndex.store(clamped);
        applyPresetToAPVTS(presets[static_cast<size_t>(clamped)], apvts);
    }

    const juce::String StrataAudioProcessor::getProgramName(int index)
    {
        const auto& presets = getFactoryPresets();
        if (index >= 0 && index < static_cast<int>(presets.size()))
            return presets[static_cast<size_t>(index)].name;
        return {};
    }

    void StrataAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
    {
        juce::ScopedNoDenormals noDenormals;

        const int totalNumOutputChannels = getTotalNumOutputChannels();
        const int numSamples = buffer.getNumSamples();
        for (int ch = 0; ch < totalNumOutputChannels; ++ch)
            buffer.clear(ch, 0, numSamples);

        if (numSamples <= 0 || totalNumOutputChannels < 2)
            return;

        // Merge GUI audition notes & on-screen keyboard state bi-directionally with host MIDI
#if !NT_JUCE_IN_PROCESS
        midiCollector.removeNextBlockOfMessages(midiMessages, numSamples);
#endif
#if !NT_JUCE_IN_PROCESS
        keyboardState.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

        // Refresh active sample if source changed or new user audio loaded
        const int srcIdx = static_cast<int>(getParam(ParamID::sourceIndex));
        const bool userReady = sampleBank.hasUserSample();
        if (srcIdx != lastSourceIndex || (srcIdx == dsp::SampleBank::kUserSourceIndex && userReady != lastUserSampleReady))
        {
            engine.setSample(sampleBank.getSample(srcIdx));
            lastSourceIndex = srcIdx;
            lastUserSampleReady = userReady;
        }

        // Read host tempo if available
        double bpm = 120.0;
        if (auto* ph = getPlayHead())
        {
            if (auto pos = ph->getPosition())
            {
                if (auto hostBpm = pos->getBpm())
                    bpm = std::clamp(*hostBpm, 40.0, 240.0);
            }
        }

        // Advance Drift LFOs & Orbit Lissajous XY Modulator
        const float lfo1Val = lfo1.advanceBlock(numSamples,
            getParam(ParamID::lfo1Rate),
            static_cast<dsp::LfoShape>(static_cast<int>(getParam(ParamID::lfo1Shape))));
        const float lfo2Val = lfo2.advanceBlock(numSamples,
            getParam(ParamID::lfo2Rate),
            static_cast<dsp::LfoShape>(static_cast<int>(getParam(ParamID::lfo2Shape))));

        const float baseX = getParam(ParamID::xyX);
        const float baseY = getParam(ParamID::xyY);
        const bool orbitOn = getParam(ParamID::orbitEnable) > 0.5f;
        float effX = baseX;
        float effY = baseY;
        if (orbitOn)
        {
            const float orbitRate = getParam(ParamID::orbitRate);
            const float orbitDepth = getParam(ParamID::orbitDepth);
            orbitPhase += 6.28318530717958647692 * static_cast<double>(orbitRate)
                        * static_cast<double>(numSamples) / currentSampleRate;
            if (orbitPhase >= 6.28318530717958647692 * 6.0)
                orbitPhase -= 6.28318530717958647692 * 6.0;

            // Gentle 2:3 Lissajous curve for non-repetitive cinematic drift
            effX = std::clamp(baseX + orbitDepth * static_cast<float>(std::sin(orbitPhase)), 0.0f, 1.0f);
            effY = std::clamp(baseY + orbitDepth * static_cast<float>(std::sin(orbitPhase * 1.5 + 0.8)), 0.0f, 1.0f);
        }

        // Mod wheel boosts Atmosphere Bloom (Y)
        effY = std::clamp(effY + midiModWheel * 0.35f, 0.0f, 1.0f);
        uiEffectiveX.store(effX, std::memory_order_relaxed);
        uiEffectiveY.store(effY, std::memory_order_relaxed);

        // Compute Atmosphere XY macro offsets (centered cleanly around 0.5)
        const float macroMotion = (effX - 0.5f) * 2.0f; // -1..+1
        const float macroBloom  = (effY - 0.5f) * 2.0f; // -1..+1

        // Accumulate LFO modulation per destination
        float modPos = 0.0f, modFilter = 0.0f, modSize = 0.0f, modSpray = 0.0f, modPitch = 0.0f;
        auto applyLfo = [&](float val, int target, float depth)
        {
            const float amt = val * depth;
            switch (static_cast<dsp::LfoTarget>(target))
            {
                case dsp::LfoTarget::Position: modPos    += amt * 0.35f; break;
                case dsp::LfoTarget::Filter:   modFilter += amt * 2.2f;  break; // octaves
                case dsp::LfoTarget::Size:     modSize   += amt * 0.55f; break;
                case dsp::LfoTarget::Spray:    modSpray  += amt * 0.35f; break;
                case dsp::LfoTarget::Pitch:    modPitch  += amt * 2.0f;  break; // semitones
            }
        };
        applyLfo(lfo1Val, static_cast<int>(getParam(ParamID::lfo1Target)), getParam(ParamID::lfo1Depth));
        applyLfo(lfo2Val, static_cast<int>(getParam(ParamID::lfo2Target)), getParam(ParamID::lfo2Depth));

        // Build GranularParams snapshot
        dsp::GranularParams gp;
        gp.engineMode    = static_cast<int>(getParam(ParamID::engineMode));
        gp.holdMode      = getParam(ParamID::holdMode) > 0.5f;
        gp.position      = std::fmod(std::fmod(getParam(ParamID::position) + modPos, 1.0f) + 1.0f, 1.0f);
        gp.posSpray      = std::clamp(getParam(ParamID::posSpray) + modSpray + macroMotion * 0.16f, 0.0f, 1.0f);
        gp.scanSpeed     = std::clamp(getParam(ParamID::scanSpeed) + macroMotion * 0.25f, -2.0f, 2.0f);
        gp.grainSizeMs   = std::clamp(getParam(ParamID::grainSizeMs) * std::pow(2.0f, modSize), 15.0f, 800.0f);
        gp.density       = std::clamp(getParam(ParamID::density) * (1.0f + macroMotion * 0.28f), 1.0f, 60.0f);
        gp.windowType    = static_cast<dsp::WindowType>(static_cast<int>(getParam(ParamID::windowType)));
        gp.reverseProb   = std::clamp(getParam(ParamID::reverseProb) + macroMotion * 0.18f, 0.0f, 1.0f);
        gp.stereoSpread  = std::clamp(getParam(ParamID::stereoSpread) + macroBloom * 0.14f, 0.0f, 1.0f);
        gp.pitchSemi     = std::clamp(getParam(ParamID::pitchSemi) + modPitch, -24.0f, 24.0f);
        gp.pitchSpray    = getParam(ParamID::pitchSpray);
        gp.pitchScale    = static_cast<dsp::ScaleType>(static_cast<int>(getParam(ParamID::pitchScale)));
        gp.harmonicHalo  = std::clamp(getParam(ParamID::harmonicHalo) + macroBloom * 0.24f, 0.0f, 1.0f);

        gp.pulseDivision = static_cast<int>(getParam(ParamID::pulseDivision));
        gp.pulseSwing    = getParam(ParamID::pulseSwing);
        for (int i = 0; i < 8; ++i)
            gp.pulseSteps[static_cast<size_t>(i)] = getParam(ParamID::pulseSteps[i]);

        gp.subLevel      = getParam(ParamID::subLevel);
        gp.subOctave     = static_cast<int>(getParam(ParamID::subOctave));
        gp.filterCutoff  = std::clamp(getParam(ParamID::filterCutoff) * std::pow(2.0f, modFilter + macroBloom * 1.45f), 35.0f, 20000.0f);
        gp.filterRes     = getParam(ParamID::filterRes);
        gp.filterMode    = static_cast<dsp::FilterMode>(static_cast<int>(getParam(ParamID::filterMode)));
        gp.filterDrive   = getParam(ParamID::filterDrive);
        gp.filterEnvAmt  = getParam(ParamID::filterEnvAmt);

        gp.envAttack     = getParam(ParamID::envAttack);
        gp.envDecay      = getParam(ParamID::envDecay);
        gp.envSustain    = getParam(ParamID::envSustain);
        gp.envRelease    = getParam(ParamID::envRelease);

        gp.modWheel      = midiModWheel;
        gp.aftertouch    = midiAftertouch;
        gp.pitchBendSemi = midiPitchBendSemi;
        gp.bpm           = bpm;

        // Sample-accurate MIDI event slicing across the block
        int currentSample = 0;
        for (const auto metadata : midiMessages)
        {
            const int eventSample = std::clamp(metadata.samplePosition, 0, numSamples);
            if (eventSample > currentSample)
            {
                engine.process(buffer, gp, currentSample, eventSample - currentSample);
                currentSample = eventSample;
            }

            const auto& msg = metadata.getMessage();
            if (msg.isNoteOn())
            {
                const int note = msg.getNoteNumber();
                sustainedNotes[static_cast<size_t>(note)] = false;
                engine.noteOn(note, msg.getFloatVelocity());
            }
            else if (msg.isNoteOff())
            {
                const int note = msg.getNoteNumber();
                if (sustainPedalDown)
                    sustainedNotes[static_cast<size_t>(note)] = true;
                else
                    engine.noteOff(note);
            }
            else if (msg.isAllNotesOff() || msg.isAllSoundOff())
            {
                sustainedNotes.fill(false);
                engine.allNotesOff();
            }
            else if (msg.isController())
            {
                const int cc = msg.getControllerNumber();
                const float norm = static_cast<float>(msg.getControllerValue()) / 127.0f;
                if (cc == 1)
                {
                    midiModWheel = norm;
                    gp.modWheel = norm;
                }
                else if (cc == 64)
                {
                    const bool down = msg.getControllerValue() >= 64;
                    if (sustainPedalDown && !down)
                    {
                        for (int n = 0; n < 128; ++n)
                        {
                            if (sustainedNotes[static_cast<size_t>(n)])
                            {
                                sustainedNotes[static_cast<size_t>(n)] = false;
                                engine.noteOff(n);
                            }
                        }
                    }
                    sustainPedalDown = down;
                }
            }
            else if (msg.isChannelPressure())
            {
                midiAftertouch = static_cast<float>(msg.getChannelPressureValue()) / 127.0f;
                gp.aftertouch = midiAftertouch;
            }
            else if (msg.isPitchWheel())
            {
                midiPitchBendSemi = (static_cast<float>(msg.getPitchWheelValue() - 8192) / 8192.0f) * 2.0f;
                gp.pitchBendSemi = midiPitchBendSemi;
            }
        }

        if (currentSample < numSamples)
            engine.process(buffer, gp, currentSample, numSamples - currentSample);

        // Post-synth Boutique Cinematic FX Chain
        dsp::EffectsParams fx;
        fx.tapeWarmth    = getParam(ParamID::tapeWarmth);
        fx.delayMix      = std::clamp(getParam(ParamID::delayMix) + macroMotion * 0.14f, 0.0f, 1.0f);
        fx.delayTimeDiv  = static_cast<int>(getParam(ParamID::delayTime));
        fx.delayFeedback = getParam(ParamID::delayFeedback);
        fx.reverbMix     = std::clamp(getParam(ParamID::reverbMix) + macroBloom * 0.22f, 0.0f, 1.0f);
        fx.reverbDecay   = std::clamp(getParam(ParamID::reverbDecay) + macroBloom * 0.06f, 0.15f, 0.985f);
        fx.reverbDamp    = std::clamp(getParam(ParamID::reverbDamp) - macroBloom * 0.18f, 0.0f, 1.0f);
        fx.shimmerAmount = std::clamp(getParam(ParamID::shimmerAmount) + macroBloom * 0.26f, 0.0f, 1.0f);
        fx.reverbFreeze  = getParam(ParamID::reverbFreeze) > 0.5f;
        fx.stereoWidth   = getParam(ParamID::stereoWidth);
        fx.masterGainDb  = getParam(ParamID::masterGain);
        fx.bpm           = bpm;

        effects.process(buffer, fx);

        // Compute smooth stereo output peaks for UI meters
        const float peakL = buffer.getMagnitude(0, 0, numSamples);
        const float peakR = buffer.getMagnitude(1, 0, numSamples);
        const float prevL = uiMeterL.load(std::memory_order_relaxed);
        const float prevR = uiMeterR.load(std::memory_order_relaxed);
        uiMeterL.store(peakL > prevL ? peakL : prevL * 0.88f, std::memory_order_relaxed);
        uiMeterR.store(peakR > prevR ? peakR : prevR * 0.88f, std::memory_order_relaxed);
    }

    void StrataAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
    {
        auto state = apvts.copyState();
        std::unique_ptr<juce::XmlElement> xml(state.createXml());
        copyXmlToBinary(*xml, destData);
    }

    void StrataAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
    {
        std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
        if (xmlState != nullptr && xmlState->hasTagName(apvts.state.getType()))
            apvts.replaceState(juce::ValueTree::fromXml(*xmlState));
    }

    juce::AudioProcessorEditor* StrataAudioProcessor::createEditor()
    {
        return new StrataAudioProcessorEditor(*this);
    }
}

#ifndef STRATA_TEST_MODE
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new strata::StrataAudioProcessor();
}
#endif

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_grainy(juce::AudioProcessor& processor) {
    return static_cast<strata::StrataAudioProcessor&>(processor).getAPVTS();
}
