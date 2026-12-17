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
        keyboardState.addListener(&keyboardBridge);
        setCurrentProgram(0);
    }

    StrataAudioProcessor::~StrataAudioProcessor()
    {
        keyboardState.removeListener(&keyboardBridge);
    }

    float StrataAudioProcessor::getParam(const char* id) const noexcept
    {
        if (auto* p = apvts.getRawParameterValue(id))
            return p->load(std::memory_order_relaxed);
        return 0.0f;
    }

    void StrataAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock)
    {
        setLatencySamples(0);
        currentSampleRate = std::max(8000.0, sampleRate);
        engine.prepare(currentSampleRate, samplesPerBlock);
        effects.prepare(currentSampleRate, samplesPerBlock);
        lfo1.prepare(currentSampleRate, 0xA1B2C3D4u);
        lfo2.prepare(currentSampleRate, 0x9E3779B9u);
        orbitPhase = 0.0;
        modCountdown = 0;
        modPrimed = false;
        cachedLfo1Val = 0.0f;
        cachedLfo2Val = 0.0f;
        cachedEffX = getParam(ParamID::xyX);
        cachedEffY = getParam(ParamID::xyY);
        midiModWheel = 0.0f;
        midiAftertouch = 0.0f;
        midiPitchBendSemi = 0.0f;
        keyboardState.reset();
        for (auto& n : hostHeldNotes) n.store(false, std::memory_order_relaxed);
        sustainedNotes.fill(false);
        sustainPedalDown = false;

        const int srcIdx = static_cast<int>(getParam(ParamID::sourceIndex));
        const dsp::SampleData* raw = sampleBank.getSampleRaw(srcIdx);
        engine.setSampleRaw(raw);
        lastSourceIndex = srcIdx;
        lastSamplePtr = raw;
    }

    void StrataAudioProcessor::releaseResources()
    {
        engine.reset();
        effects.reset();
        lfo1.reset();
        lfo2.reset();
        orbitPhase = 0.0;
        modCountdown = 0;
        modPrimed = false;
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

        return true;
    }

    void StrataAudioProcessor::triggerAuditionNote(int midiNote, float velocity)
    {
        uiMidiQueue.push({ std::clamp(midiNote, 0, 127), std::clamp(velocity, 0.05f, 1.0f), true });
    }

    void StrataAudioProcessor::releaseAuditionNote(int midiNote)
    {
        uiMidiQueue.push({ std::clamp(midiNote, 0, 127), 0.0f, false });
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
        currentPresetIndex.store(clamped, std::memory_order_relaxed);
        applyPresetToAPVTS(presets[static_cast<size_t>(clamped)], apvts);
    }

    const juce::String StrataAudioProcessor::getProgramName(int index)
    {
        const auto& presets = getFactoryPresets();
        if (index >= 0 && index < static_cast<int>(presets.size()))
            return presets[static_cast<size_t>(index)].name;
        return {};
    }

    void StrataAudioProcessor::handleMidiMessage(const juce::MidiMessage& msg) noexcept
    {
        if (msg.isNoteOn() && msg.getFloatVelocity() > 0.0f)
        {
            const int note = msg.getNoteNumber();
            sustainedNotes[static_cast<size_t>(note)] = false;
            hostHeldNotes[static_cast<size_t>(note)].store(true, std::memory_order_relaxed);
            engine.noteOn(note, msg.getFloatVelocity());
        }
        else if (msg.isNoteOff() || msg.isNoteOn())
        {
            const int note = msg.getNoteNumber();
            hostHeldNotes[static_cast<size_t>(note)].store(false, std::memory_order_relaxed);
            if (sustainPedalDown)
                sustainedNotes[static_cast<size_t>(note)] = true;
            else
                engine.noteOff(note);
        }
        else if (msg.isAllSoundOff())
        {
            // CC120: silence voices and effect tails at once (the timeline sends it on every seek).
            sustainedNotes.fill(false);
            for (auto& n : hostHeldNotes) n.store(false, std::memory_order_relaxed);
            engine.reset();
            effects.reset();
        }
        else if (msg.isAllNotesOff())
        {
            sustainedNotes.fill(false);
            for (auto& n : hostHeldNotes) n.store(false, std::memory_order_relaxed);
            engine.allNotesOff();
        }
        else if (msg.isController())
        {
            const int cc = msg.getControllerNumber();
            const float norm = static_cast<float>(msg.getControllerValue()) / 127.0f;
            if (cc == 1)
            {
                midiModWheel = norm;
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
        }
        else if (msg.isPitchWheel())
        {
            midiPitchBendSemi = (static_cast<float>(msg.getPitchWheelValue() - 8192) / 8192.0f) * 2.0f;
        }
    }

    void StrataAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
    {
        juce::ScopedNoDenormals noDenormals;

        const int totalNumOutputChannels = buffer.getNumChannels();
        const int numSamples = buffer.getNumSamples();
        for (int ch = 0; ch < totalNumOutputChannels; ++ch)
            buffer.clear(ch, 0, numSamples);

        // Drain lock-free SPSC GUI audition & keyboard events directly into engine (zero audio-thread locks!)
        StrataUiMidiEvent uiEv;
        while (uiMidiQueue.pop(uiEv))
        {
            if (uiEv.isOn)
            {
                sustainedNotes[static_cast<size_t>(uiEv.note)] = false;
                engine.noteOn(uiEv.note, uiEv.velocity);
            }
            else
            {
                if (sustainPedalDown)
                    sustainedNotes[static_cast<size_t>(uiEv.note)] = true;
                else
                    engine.noteOff(uiEv.note);
            }
        }

        if (numSamples <= 0 || totalNumOutputChannels < 2)
        {
            for (const auto metadata : midiMessages)
                handleMidiMessage(metadata.getMessage());
            return;
        }

        // Refresh active sample wait-free (zero SpinLock, zero shared_ptr refcount/delete on audio thread)
        const int srcIdx = static_cast<int>(getParam(ParamID::sourceIndex));
        const dsp::SampleData* targetSample = sampleBank.getSampleRaw(srcIdx);
        if (srcIdx != lastSourceIndex || targetSample != lastSamplePtr)
        {
            engine.setSampleRaw(targetSample);
            lastSourceIndex = srcIdx;
            lastSamplePtr = targetSample;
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

        // Snapshot APVTS parameter values once per block
        const float pLfo1Rate   = getParam(ParamID::lfo1Rate);
        const auto  pLfo1Shape  = static_cast<dsp::LfoShape>(static_cast<int>(getParam(ParamID::lfo1Shape)));
        const int   pLfo1Target = static_cast<int>(getParam(ParamID::lfo1Target));
        const float pLfo1Depth  = getParam(ParamID::lfo1Depth);

        const float pLfo2Rate   = getParam(ParamID::lfo2Rate);
        const auto  pLfo2Shape  = static_cast<dsp::LfoShape>(static_cast<int>(getParam(ParamID::lfo2Shape)));
        const int   pLfo2Target = static_cast<int>(getParam(ParamID::lfo2Target));
        const float pLfo2Depth  = getParam(ParamID::lfo2Depth);

        const float baseX       = getParam(ParamID::xyX);
        const float baseY       = getParam(ParamID::xyY);
        const bool  orbitOn     = getParam(ParamID::orbitEnable) > 0.5f;
        const float orbitRate   = getParam(ParamID::orbitRate);
        const float orbitDepth  = getParam(ParamID::orbitDepth);

        const int   pEngineMode   = static_cast<int>(getParam(ParamID::engineMode));
        const bool  pHoldMode     = getParam(ParamID::holdMode) > 0.5f;
        const float pPosition     = getParam(ParamID::position);
        const float pPosSpray     = getParam(ParamID::posSpray);
        const float pScanSpeed    = getParam(ParamID::scanSpeed);
        const float pGrainSizeMs  = getParam(ParamID::grainSizeMs);
        const float pDensity      = getParam(ParamID::density);
        const auto  pWindowType   = static_cast<dsp::WindowType>(static_cast<int>(getParam(ParamID::windowType)));
        const float pReverseProb  = getParam(ParamID::reverseProb);
        const float pStereoSpread = getParam(ParamID::stereoSpread);
        const float pPitchSemi    = getParam(ParamID::pitchSemi);
        const float pPitchSpray   = getParam(ParamID::pitchSpray);
        const auto  pPitchScale   = static_cast<dsp::ScaleType>(static_cast<int>(getParam(ParamID::pitchScale)));
        const float pHarmonicHalo = getParam(ParamID::harmonicHalo);
        const int   pPulseDiv     = static_cast<int>(getParam(ParamID::pulseDivision));
        const float pPulseSwing   = getParam(ParamID::pulseSwing);
        std::array<float, 8> pPulseSteps {};
        for (int i = 0; i < 8; ++i)
            pPulseSteps[static_cast<size_t>(i)] = getParam(ParamID::pulseSteps[i]);

        const float pSubLevel     = getParam(ParamID::subLevel);
        const int   pSubOctave    = static_cast<int>(getParam(ParamID::subOctave));
        const float pFilterCutoff = getParam(ParamID::filterCutoff);
        const float pFilterRes    = getParam(ParamID::filterRes);
        const auto  pFilterMode   = static_cast<dsp::FilterMode>(static_cast<int>(getParam(ParamID::filterMode)));
        const float pFilterDrive  = getParam(ParamID::filterDrive);
        const float pFilterEnvAmt = getParam(ParamID::filterEnvAmt);
        const float pEnvAttack    = getParam(ParamID::envAttack);
        const float pEnvDecay     = getParam(ParamID::envDecay);
        const float pEnvSustain   = getParam(ParamID::envSustain);
        const float pEnvRelease   = getParam(ParamID::envRelease);

        const float pTapeWarmth    = getParam(ParamID::tapeWarmth);
        const float pDelayMix      = getParam(ParamID::delayMix);
        const int   pDelayTime     = static_cast<int>(getParam(ParamID::delayTime));
        const float pDelayFeedback = getParam(ParamID::delayFeedback);
        const float pReverbMix     = getParam(ParamID::reverbMix);
        const float pReverbDecay   = getParam(ParamID::reverbDecay);
        const float pReverbDamp    = getParam(ParamID::reverbDamp);
        const float pShimmerAmount = getParam(ParamID::shimmerAmount);
        const bool  pReverbFreeze  = getParam(ParamID::reverbFreeze) > 0.5f;
        const float pStereoWidth   = getParam(ParamID::stereoWidth);
        const float pMasterGain    = getParam(ParamID::masterGain);

        auto updateModGrid = [&]() noexcept
        {
            if (modPrimed)
            {
                cachedLfo1Val = lfo1.advanceBlock(kModControlInterval, pLfo1Rate, pLfo1Shape);
                cachedLfo2Val = lfo2.advanceBlock(kModControlInterval, pLfo2Rate, pLfo2Shape);
                if (orbitOn)
                {
                    orbitPhase += 6.28318530717958647692 * static_cast<double>(orbitRate)
                                * static_cast<double>(kModControlInterval) / currentSampleRate;
                    if (orbitPhase >= 6.28318530717958647692 * 6.0)
                        orbitPhase -= 6.28318530717958647692 * 6.0;
                }
            }
            else
            {
                cachedLfo1Val = lfo1.evaluate(pLfo1Shape);
                cachedLfo2Val = lfo2.evaluate(pLfo2Shape);
                modPrimed = true;
            }

            float effX = baseX;
            float effY = baseY;
            if (orbitOn)
            {
                effX = std::clamp(baseX + orbitDepth * static_cast<float>(std::sin(orbitPhase)), 0.0f, 1.0f);
                effY = std::clamp(baseY + orbitDepth * static_cast<float>(std::sin(orbitPhase * 1.5 + 0.8)), 0.0f, 1.0f);
            }
            cachedEffX = effX;
            cachedEffY = effY;
        };

        auto renderDeterministicSubChunk = [&](int start, int count) noexcept
        {
            const float effX = cachedEffX;
            const float effY = std::clamp(cachedEffY + midiModWheel * 0.35f, 0.0f, 1.0f);

            const float macroMotion = (effX - 0.5f) * 2.0f;
            const float macroBloom  = (effY - 0.5f) * 2.0f;

            float modPos = 0.0f, modFilter = 0.0f, modSize = 0.0f, modSpray = 0.0f, modPitch = 0.0f;
            auto applyLfo = [&](float val, int target, float depth) noexcept
            {
                const float amt = val * depth;
                switch (static_cast<dsp::LfoTarget>(target))
                {
                    case dsp::LfoTarget::Position: modPos    += amt * 0.35f; break;
                    case dsp::LfoTarget::Filter:   modFilter += amt * 2.2f;  break;
                    case dsp::LfoTarget::Size:     modSize   += amt * 0.55f; break;
                    case dsp::LfoTarget::Spray:    modSpray  += amt * 0.35f; break;
                    case dsp::LfoTarget::Pitch:    modPitch  += amt * 2.0f;  break;
                }
            };
            applyLfo(cachedLfo1Val, pLfo1Target, pLfo1Depth);
            applyLfo(cachedLfo2Val, pLfo2Target, pLfo2Depth);

            dsp::GranularParams gp;
            gp.engineMode    = pEngineMode;
            gp.holdMode      = pHoldMode;
            gp.position      = std::fmod(std::fmod(pPosition + modPos, 1.0f) + 1.0f, 1.0f);
            gp.posSpray      = std::clamp(pPosSpray + modSpray + macroMotion * 0.16f, 0.0f, 1.0f);
            gp.scanSpeed     = std::clamp(pScanSpeed + macroMotion * 0.25f, -2.0f, 2.0f);
            gp.grainSizeMs   = std::clamp(pGrainSizeMs * std::pow(2.0f, modSize), 15.0f, 800.0f);
            gp.density       = std::clamp(pDensity * (1.0f + macroMotion * 0.28f), 1.0f, 60.0f);
            gp.windowType    = pWindowType;
            gp.reverseProb   = std::clamp(pReverseProb + macroMotion * 0.18f, 0.0f, 1.0f);
            gp.stereoSpread  = std::clamp(pStereoSpread + macroBloom * 0.14f, 0.0f, 1.0f);
            gp.pitchSemi     = std::clamp(pPitchSemi + modPitch, -24.0f, 24.0f);
            gp.pitchSpray    = pPitchSpray;
            gp.pitchScale    = pPitchScale;
            gp.harmonicHalo  = std::clamp(pHarmonicHalo + macroBloom * 0.24f, 0.0f, 1.0f);
            gp.pulseDivision = pPulseDiv;
            gp.pulseSwing    = pPulseSwing;
            gp.pulseSteps    = pPulseSteps;
            gp.subLevel      = pSubLevel;
            gp.subOctave     = pSubOctave;
            gp.filterCutoff  = std::clamp(pFilterCutoff * std::pow(2.0f, modFilter + macroBloom * 1.45f), 35.0f, 20000.0f);
            gp.filterRes     = pFilterRes;
            gp.filterMode    = pFilterMode;
            gp.filterDrive   = pFilterDrive;
            gp.filterEnvAmt  = pFilterEnvAmt;
            gp.envAttack     = pEnvAttack;
            gp.envDecay      = pEnvDecay;
            gp.envSustain    = pEnvSustain;
            gp.envRelease    = pEnvRelease;
            gp.modWheel      = midiModWheel;
            gp.aftertouch    = midiAftertouch;
            gp.pitchBendSemi = midiPitchBendSemi;
            gp.bpm           = bpm;

            engine.process(buffer, gp, start, count);

            dsp::EffectsParams fx;
            fx.tapeWarmth    = pTapeWarmth;
            fx.delayMix      = std::clamp(pDelayMix + macroMotion * 0.14f, 0.0f, 1.0f);
            fx.delayTimeDiv  = pDelayTime;
            fx.delayFeedback = pDelayFeedback;
            fx.reverbMix     = std::clamp(pReverbMix + macroBloom * 0.22f, 0.0f, 1.0f);
            fx.reverbDecay   = std::clamp(pReverbDecay + macroBloom * 0.06f, 0.15f, 0.985f);
            fx.reverbDamp    = std::clamp(pReverbDamp - macroBloom * 0.18f, 0.0f, 1.0f);
            fx.shimmerAmount = std::clamp(pShimmerAmount + macroBloom * 0.26f, 0.0f, 1.0f);
            fx.reverbFreeze  = pReverbFreeze;
            fx.stereoWidth   = pStereoWidth;
            fx.masterGainDb  = pMasterGain;
            fx.bpm           = bpm;

            effects.processSlice(buffer, fx, start, count);
        };

        // Slice block at BOTH sample-accurate MIDI timestamps AND fixed 16-sample modulation boundaries
        auto midiIt = midiMessages.cbegin();
        const auto midiEnd = midiMessages.cend();
        int currentSample = 0;

        while (currentSample < numSamples)
        {
            while (midiIt != midiEnd && (*midiIt).samplePosition <= currentSample)
            {
                handleMidiMessage((*midiIt).getMessage());
                ++midiIt;
            }

            if (modCountdown <= 0)
            {
                updateModGrid();
                modCountdown = kModControlInterval;
            }

            int nextBoundary = std::min(numSamples, currentSample + modCountdown);
            if (midiIt != midiEnd)
                nextBoundary = std::min(nextBoundary, std::clamp((*midiIt).samplePosition, currentSample, numSamples));

            const int chunk = nextBoundary - currentSample;
            if (chunk > 0)
            {
                renderDeterministicSubChunk(currentSample, chunk);
                currentSample += chunk;
                modCountdown -= chunk;
            }
        }

        // Drain any remaining end-of-block MIDI events
        while (midiIt != midiEnd)
        {
            handleMidiMessage((*midiIt).getMessage());
            ++midiIt;
        }

        // Publish UI telemetry
        uiEffectiveX.store(cachedEffX, std::memory_order_relaxed);
        uiEffectiveY.store(std::clamp(cachedEffY + midiModWheel * 0.35f, 0.0f, 1.0f), std::memory_order_relaxed);

        const float peakL = buffer.getMagnitude(0, 0, numSamples);
        const float peakR = buffer.getMagnitude(1, 0, numSamples);
        const float meterDecay = static_cast<float>(std::exp(-static_cast<double>(numSamples) / (0.04 * currentSampleRate)));
        const float prevL = uiMeterL.load(std::memory_order_relaxed);
        const float prevR = uiMeterR.load(std::memory_order_relaxed);
        uiMeterL.store(std::max(peakL, prevL * meterDecay), std::memory_order_relaxed);
        uiMeterR.store(std::max(peakR, prevR * meterDecay), std::memory_order_relaxed);
    }

    void StrataAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
    {
        auto state = apvts.copyState();
        state.setProperty("schemaVersion", 1, nullptr);
        std::unique_ptr<juce::XmlElement> xml(state.createXml());
        copyXmlToBinary(*xml, destData);
    }

    void StrataAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
    {
        std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
        if (xmlState != nullptr && xmlState->hasTagName(apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml(*xmlState);
            const int schemaVersion = static_cast<int>(tree.getProperty("schemaVersion", 1));
            (void) schemaVersion;
            apvts.replaceState(tree);
        }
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
