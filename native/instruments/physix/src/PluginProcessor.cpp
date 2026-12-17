#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "BinaryData.h"

PhysixPianoAudioProcessor::PhysixPianoAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PHYSIX_PARAMS", createParameterLayout())
{
    pParadigm_        = apvts_.getRawParameterValue("paradigm");
    pWgInterp_        = apvts_.getRawParameterValue("wgInterp");
    pHammerStiffness_ = apvts_.getRawParameterValue("hammerStiffness");
    pHammerNonlin_    = apvts_.getRawParameterValue("hammerNonlin");
    pHammerHyst_      = apvts_.getRawParameterValue("hammerHyst");
    pStrikePos_       = apvts_.getRawParameterValue("strikePos");
    pInharmonicity_   = apvts_.getRawParameterValue("inharmonicity");
    pAirDamping_      = apvts_.getRawParameterValue("airDamping");
    pViscoLoss_       = apvts_.getRawParameterValue("viscoLoss");
    pUnisonDetune_    = apvts_.getRawParameterValue("unisonDetune");
    pFdtdOversample_  = apvts_.getRawParameterValue("fdtdOversample");
    pBoardMix_        = apvts_.getRawParameterValue("boardMix");
    pBoardDecay_      = apvts_.getRawParameterValue("boardDecay");
    pSympathetic_     = apvts_.getRawParameterValue("sympathetic");
    pSustain_         = apvts_.getRawParameterValue("sustain");
    pIrEnabled_       = apvts_.getRawParameterValue("irEnabled");
    pMasterGain_      = apvts_.getRawParameterValue("masterGain");

    loadDefaultSpruceIR();
    setCurrentProgram(0);
}

juce::AudioProcessorValueTreeState::ParameterLayout PhysixPianoAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "paradigm", 1 },
        "Synthesis Paradigm",
        juce::StringArray{
            "Waveguide (Bidirectional)",
            "Modal (TPT-SVF)",
            "FDTD (Stiff PDE)",
            "Hybrid (Hammer+String+Board)",
            "Commuted (IR -> Waveguide)"
        },
        3));

    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "wgInterp", 1 },
        "Waveguide Interp",
        juce::StringArray{ "Lagrange 4th-Order", "Thiran Allpass" },
        0));

    // Hammer
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "hammerStiffness", 1 }, "Felt Stiffness",
        juce::NormalisableRange<float>(0.15f, 4.0f, 0.01f, 0.6f), 1.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "hammerNonlin", 1 }, "Hertzian Exp p",
        juce::NormalisableRange<float>(1.5f, 3.8f, 0.01f), 2.5f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "hammerHyst", 1 }, "Hysteresis alpha",
        juce::NormalisableRange<float>(0.0f, 1.5f, 0.01f), 0.35f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "strikePos", 1 }, "Strike Position",
        juce::NormalisableRange<float>(0.05f, 0.45f, 0.005f), 0.125f));

    // String
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "inharmonicity", 1 }, "Inharmonicity B",
        juce::NormalisableRange<float>(0.0f, 5.0f, 0.01f, 0.6f), 1.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "airDamping", 1 }, "Air Damping s0",
        juce::NormalisableRange<float>(0.2f, 4.0f, 0.01f, 0.6f), 1.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "viscoLoss", 1 }, "Viscoelastic s1",
        juce::NormalisableRange<float>(0.1f, 4.0f, 0.01f, 0.6f), 1.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "unisonDetune", 1 }, "Unison Detune",
        juce::NormalisableRange<float>(0.0f, 12.0f, 0.05f), 1.2f));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ "fdtdOversample", 1 }, "FDTD 2x Oversample", true));

    // Soundboard & Pedals
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "boardMix", 1 }, "Soundboard Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.72f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "boardDecay", 1 }, "Board Decay",
        juce::NormalisableRange<float>(0.3f, 2.5f, 0.01f), 1.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "sympathetic", 1 }, "Sympathetic Res",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.25f));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ "sustain", 1 }, "Sustain Pedal", false));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ "irEnabled", 1 }, "IR Convolution", true));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "masterGain", 1 }, "Master Gain",
        juce::NormalisableRange<float>(0.0f, 1.5f, 0.01f), 0.75f));

    return { params.begin(), params.end() };
}

physix::PianoParams PhysixPianoAudioProcessor::readCurrentParams() const
{
    physix::PianoParams p;
    p.paradigm = static_cast<physix::SynthesisParadigm>(
        static_cast<int>(pParadigm_->load(std::memory_order_relaxed)));
    p.wgInterp = static_cast<physix::WaveguideInterp>(
        static_cast<int>(pWgInterp_->load(std::memory_order_relaxed)));

    p.hammerStiffness    = static_cast<double>(pHammerStiffness_->load(std::memory_order_relaxed));
    p.hammerNonlinearity = static_cast<double>(pHammerNonlin_->load(std::memory_order_relaxed));
    p.hammerHysteresis   = static_cast<double>(pHammerHyst_->load(std::memory_order_relaxed));
    p.strikePosition     = static_cast<double>(pStrikePos_->load(std::memory_order_relaxed));

    p.inharmonicityScale = static_cast<double>(pInharmonicity_->load(std::memory_order_relaxed));
    p.airDamping         = static_cast<double>(pAirDamping_->load(std::memory_order_relaxed));
    p.viscoelasticLoss   = static_cast<double>(pViscoLoss_->load(std::memory_order_relaxed));
    p.unisonDetuneCents  = static_cast<double>(pUnisonDetune_->load(std::memory_order_relaxed));
    p.fdtdOversample2x   = pFdtdOversample_->load(std::memory_order_relaxed) > 0.5f;

    p.soundboardMix      = static_cast<double>(pBoardMix_->load(std::memory_order_relaxed));
    p.soundboardDecay    = static_cast<double>(pBoardDecay_->load(std::memory_order_relaxed));
    p.sympatheticLevel   = static_cast<double>(pSympathetic_->load(std::memory_order_relaxed));
    p.sustainPedal       = (pSustain_->load(std::memory_order_relaxed) > 0.5f)
                           || midiSustainDown_.load(std::memory_order_relaxed);
    p.masterGain         = static_cast<double>(pMasterGain_->load(std::memory_order_relaxed));
    return p;
}

namespace
{
physix::CommutedExciter::SharedIR extractCommutedExcitationFromReader(juce::AudioFormatReader* reader,
                                                                      double& outSampleRate)
{
    if (reader == nullptr || reader->lengthInSamples <= 0 || reader->numChannels == 0
        || !std::isfinite(reader->sampleRate) || reader->sampleRate <= 0.0)
        return {};

    outSampleRate = reader->sampleRate;
    const int maxSamples = std::min(static_cast<int>(reader->lengthInSamples),
                                    static_cast<int>(std::round(0.075 * reader->sampleRate)));
    if (maxSamples < 16)
        return {};

    juce::AudioBuffer<float> tmp(static_cast<int>(reader->numChannels), maxSamples);
    if (!reader->read(&tmp, 0, maxSamples, 0, true, true))
        return {};

    auto mono = std::make_shared<std::vector<float>>(static_cast<size_t>(maxSamples), 0.0f);
    const int nCh = tmp.getNumChannels();
    if (nCh <= 0)
        return {};
    float peak = 1.0e-7f;
    const int fadeLen = std::min(maxSamples / 3, static_cast<int>(0.012 * reader->sampleRate));

    for (int i = 0; i < maxSamples; ++i)
    {
        float sum = 0.0f;
        for (int c = 0; c < nCh; ++c)
            sum += tmp.getSample(c, i);
        float v = sum / static_cast<float>(nCh);

        if (i > maxSamples - fadeLen && fadeLen > 0)
        {
            const float t = static_cast<float>(maxSamples - i) / static_cast<float>(fadeLen);
            v *= 0.5f * (1.0f - std::cos(3.14159265f * t));
        }

        (*mono)[static_cast<size_t>(i)] = v;
        peak = std::max(peak, std::abs(v));
    }

    const float invPeak = 1.0f / peak;
    for (float& s : *mono)
        s *= invPeak;

    return mono;
}
} // namespace

void PhysixPianoAudioProcessor::loadDefaultSpruceIR()
{
    soundboardConv_.loadImpulseResponse(
        BinaryData::spruce_soundboard_fdtd_wav,
        static_cast<size_t>(BinaryData::spruce_soundboard_fdtd_wavSize),
        juce::dsp::Convolution::Stereo::yes,
        juce::dsp::Convolution::Trim::no,
        0,
        juce::dsp::Convolution::Normalise::yes);

    sympatheticConv_.loadImpulseResponse(
        BinaryData::piano_harp_sympathetic_wav,
        static_cast<size_t>(BinaryData::piano_harp_sympathetic_wavSize),
        juce::dsp::Convolution::Stereo::yes,
        juce::dsp::Convolution::Trim::no,
        0,
        juce::dsp::Convolution::Normalise::yes);

    // Also feed the 2D Spruce Soundboard IR into CommutedExciter for Commuted Waveguide Synthesis
    juce::AudioFormatManager fm;
    fm.registerBasicFormats();
    auto memStream = std::make_unique<juce::MemoryInputStream>(
        BinaryData::spruce_soundboard_fdtd_wav,
        static_cast<size_t>(BinaryData::spruce_soundboard_fdtd_wavSize),
        false);
    if (std::unique_ptr<juce::AudioFormatReader> reader(fm.createReaderFor(std::move(memStream))); reader != nullptr)
    {
        double irFs = 48000.0;
        if (auto excIR = extractCommutedExcitationFromReader(reader.get(), irFs))
            synth_.setCommutedIR(std::move(excIR), irFs);
    }

    std::lock_guard<std::mutex> lock(irNameMutex_);
    loadedIRName_ = "2D Spruce FDTD + 88-String Harp IR";
}

bool PhysixPianoAudioProcessor::loadCustomIR(const juce::File& file)
{
    if (!file.existsAsFile())
        return false;

    try
    {
        soundboardConv_.loadImpulseResponse(
            file,
            juce::dsp::Convolution::Stereo::yes,
            juce::dsp::Convolution::Trim::yes,
            0,
            juce::dsp::Convolution::Normalise::yes);
    }
    catch (const std::exception&)
    {
        return false;
    }

    // Update CommutedExciter with the user's loaded IR as well
    juce::AudioFormatManager fm;
    fm.registerBasicFormats();
    if (std::unique_ptr<juce::AudioFormatReader> reader(fm.createReaderFor(file)); reader != nullptr)
    {
        double irFs = 48000.0;
        if (auto excIR = extractCommutedExcitationFromReader(reader.get(), irFs))
            synth_.setCommutedIR(std::move(excIR), irFs);
    }

    std::lock_guard<std::mutex> lock(irNameMutex_);
    loadedIRName_ = file.getFileNameWithoutExtension();
    return true;
}

juce::String PhysixPianoAudioProcessor::getLoadedIRName() const
{
    std::lock_guard<std::mutex> lock(irNameMutex_);
    return loadedIRName_;
}

void PhysixPianoAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock)
{
    synth_.prepare(sampleRate);
    synth_.setParameters(readCurrentParams());

    juce::dsp::ProcessSpec spec;
    spec.sampleRate       = sampleRate;
    spec.maximumBlockSize = static_cast<juce::uint32>(std::max(1, samplesPerBlock));
    spec.numChannels      = 2;
    soundboardConv_.prepare(spec);
    soundboardConv_.reset();
    sympatheticConv_.prepare(spec);
    sympatheticConv_.reset();

    convScratch_.setSize(2, std::max(1, samplesPerBlock), false, true, true);
    sympScratch_.setSize(2, std::max(1, samplesPerBlock), false, true, true);
    sympPedalEnv_ = 0.0f;
#if !NT_JUCE_IN_PROCESS
    setLatencySamples(static_cast<int>(std::max(soundboardConv_.getLatency(), sympatheticConv_.getLatency())));
#endif
}

void PhysixPianoAudioProcessor::releaseResources()
{
    synth_.reset();
    soundboardConv_.reset();
    sympatheticConv_.reset();
}

bool PhysixPianoAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void PhysixPianoAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    const int numSamples  = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

    // Sync parameters once per block
    auto params = readCurrentParams();
    synth_.setParameters(params);

    auto handlePlayerEvent = [&](const physix::MidiFilePlayer::BlockEvent& ev)
    {
        if (ev.kind == physix::MidiFilePlayer::EventKind::NoteOn)
        {
            synth_.noteOn(ev.noteOrCCVal, static_cast<double>(ev.velocity01));
        }
        else if (ev.kind == physix::MidiFilePlayer::EventKind::NoteOff)
        {
            synth_.noteOff(ev.noteOrCCVal);
        }
        else if (ev.kind == physix::MidiFilePlayer::EventKind::SustainCC64)
        {
            const bool down = ev.noteOrCCVal >= 64;
            midiSustainDown_.store(down, std::memory_order_relaxed);
            const bool uiSustain = pSustain_->load(std::memory_order_relaxed) > 0.5f;
            synth_.setSustainPedal(down || uiSustain);
        }
        else if (ev.kind == physix::MidiFilePlayer::EventKind::AllNotesOff)
        {
            midiSustainDown_.store(false, std::memory_order_relaxed);
            synth_.allNotesOff();
        }
    };

    auto handleMidiMessage = [&](const juce::MidiMessage& msg)
    {
        if (msg.isNoteOn())
        {
            synth_.noteOn(msg.getNoteNumber(), static_cast<double>(msg.getFloatVelocity()));
        }
        else if (msg.isNoteOff())
        {
            synth_.noteOff(msg.getNoteNumber());
        }
        else if (msg.isController() && msg.getControllerNumber() == 64)
        {
            const bool down = msg.getControllerValue() >= 64;
            midiSustainDown_.store(down, std::memory_order_relaxed);
            const bool uiSustain = pSustain_->load(std::memory_order_relaxed) > 0.5f;
            synth_.setSustainPedal(down || uiSustain);
        }
        else if (msg.isAllSoundOff())
        {
            midiSustainDown_.store(false, std::memory_order_relaxed);
            // CC120: silence voices, body and tails immediately.
            synth_.reset();
            soundboardConv_.reset();
            sympatheticConv_.reset();
        }
        else if (msg.isAllNotesOff())
        {
            midiSustainDown_.store(false, std::memory_order_relaxed);
            synth_.allNotesOff();
        }
    };

    if (numSamples <= 0 || numChannels <= 0)
    {
        for (const auto meta : midiMessages)
            handleMidiMessage(meta.getMessage());
        return;
    }

    // Extract MIDI file player events into fixed-size array (lock-free, zero allocations)
#if !NT_JUCE_IN_PROCESS
    midiPlayer_.processBlock(midiPlayerEvents_, numSamples, getSampleRate());
#endif

    // Merge on-screen keyboard events into midiMessages
#if !NT_JUCE_IN_PROCESS
    keyboardState_.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    auto* left  = buffer.getWritePointer(0);
    auto* right = numChannels > 1 ? buffer.getWritePointer(1) : nullptr;

    auto midiIt = midiMessages.begin();
    const auto midiEnd = midiMessages.end();
    int playerIdx = 0;

    for (int sample = 0; sample < numSamples; ++sample)
    {
        while (playerIdx < midiPlayerEvents_.count
               && midiPlayerEvents_.events[static_cast<size_t>(playerIdx)].sampleOffset <= sample)
        {
            handlePlayerEvent(midiPlayerEvents_.events[static_cast<size_t>(playerIdx++)]);
        }

        while (midiIt != midiEnd && (*midiIt).samplePosition <= sample)
        {
            handleMidiMessage((*midiIt).getMessage());
            ++midiIt;
        }

        float l = 0.0f, r = 0.0f;
        synth_.renderSample(l, r);
        if (right != nullptr)
        {
            left[sample]  = l;
            right[sample] = r;
        }
        else
        {
            left[sample] = 0.5f * (l + r);
        }
    }

    while (playerIdx < midiPlayerEvents_.count)
        handlePlayerEvent(midiPlayerEvents_.events[static_cast<size_t>(playerIdx++)]);
    while (midiIt != midiEnd)
    {
        handleMidiMessage((*midiIt).getMessage());
        ++midiIt;
    }

    // Apply dual partitioned convolution (sub-blocked so oversized host buffers never drop convolution):
    const bool irOn = pIrEnabled_->load(std::memory_order_relaxed) > 0.5f;
    const int scratchCap = std::min(convScratch_.getNumSamples(), sympScratch_.getNumSamples());
    if (irOn && numChannels >= 2 && scratchCap > 0)
    {
        const bool isCommuted = (params.paradigm == physix::SynthesisParadigm::Commuted);
        const float wetBoard  = isCommuted ? 0.0f : static_cast<float>(std::clamp(params.soundboardMix, 0.0, 1.0));
        const float dryBoard  = isCommuted ? 1.0f : (1.0f - 0.32f * wetBoard);
        const float sympKnob  = static_cast<float>(std::clamp(params.sympatheticLevel, 0.0, 1.0));

        const bool sustainNow   = (pSustain_->load(std::memory_order_relaxed) > 0.5f)
                                  || midiSustainDown_.load(std::memory_order_relaxed);
        const float sympTarget  = sustainNow ? 0.72f : 0.03f;
        const float envAlpha    = 1.0f - std::exp(-1.0f / static_cast<float>(std::max(1.0, 0.035 * getSampleRate())));

        for (int offset = 0; offset < numSamples; offset += scratchCap)
        {
            const int chunk = std::min(scratchCap, numSamples - offset);

            if (!isCommuted)
            {
                convScratch_.copyFrom(0, 0, buffer, 0, offset, chunk);
                convScratch_.copyFrom(1, 0, buffer, 1, offset, chunk);
                juce::dsp::AudioBlock<float> convBlock(convScratch_.getArrayOfWritePointers(), 2, static_cast<size_t>(chunk));
                juce::dsp::ProcessContextReplacing<float> ctx(convBlock);
                soundboardConv_.process(ctx);
            }

            sympScratch_.copyFrom(0, 0, buffer, 0, offset, chunk);
            sympScratch_.copyFrom(1, 0, buffer, 1, offset, chunk);
            {
                juce::dsp::AudioBlock<float> sympBlock(sympScratch_.getArrayOfWritePointers(), 2, static_cast<size_t>(chunk));
                juce::dsp::ProcessContextReplacing<float> ctx(sympBlock);
                sympatheticConv_.process(ctx);
            }

            const auto* convL = convScratch_.getReadPointer(0);
            const auto* convR = convScratch_.getReadPointer(1);
            const auto* sympL = sympScratch_.getReadPointer(0);
            const auto* sympR = sympScratch_.getReadPointer(1);

            for (int i = 0; i < chunk; ++i)
            {
                sympPedalEnv_ += envAlpha * (sympTarget - sympPedalEnv_);
                const float sympGain = sympKnob * sympPedalEnv_ * 0.42f;

                left[offset + i]  = dryBoard * left[offset + i]  + wetBoard * convL[i] * 0.85f + sympGain * sympL[i];
                right[offset + i] = dryBoard * right[offset + i] + wetBoard * convR[i] * 0.85f + sympGain * sympR[i];
            }
        }
    }

    // Wait-free triple-buffered telemetry publish to GUI thread (zero locks)
    telemetryBuffer_.publish(synth_.captureTelemetry());
}

physix::SynthTelemetry PhysixPianoAudioProcessor::getTelemetrySnapshot() const
{
    return telemetryBuffer_.read();
}

void PhysixPianoAudioProcessor::setCurrentProgram(int index)
{
    const int n = static_cast<int>(physix::kFactoryPresets.size());
    if (index < 0 || index >= n)
        return;

    currentPresetIndex_ = index;
    const auto& preset = physix::kFactoryPresets[static_cast<size_t>(index)];

    auto setParam = [this](const char* id, float plainValue)
    {
        if (auto* p = apvts_.getParameter(id))
            p->setValueNotifyingHost(p->convertTo0to1(plainValue));
    };

    setParam("paradigm",        static_cast<float>(static_cast<int>(preset.paradigm)));
    setParam("wgInterp",        static_cast<float>(static_cast<int>(preset.wgInterp)));
    setParam("hammerStiffness", preset.hammerStiffness);
    setParam("hammerNonlin",    preset.hammerNonlin);
    setParam("hammerHyst",      preset.hammerHyst);
    setParam("strikePos",       preset.strikePos);
    setParam("inharmonicity",   preset.inharmonicity);
    setParam("airDamping",      preset.airDamping);
    setParam("viscoLoss",       preset.viscoLoss);
    setParam("unisonDetune",    preset.unisonDetune);
    setParam("fdtdOversample",  preset.fdtdOversample ? 1.0f : 0.0f);
    setParam("boardMix",        preset.boardMix);
    setParam("boardDecay",      preset.boardDecay);
    setParam("sympathetic",     preset.sympathetic);
    setParam("irEnabled",       preset.irEnabled ? 1.0f : 0.0f);
    setParam("masterGain",      preset.masterGain);
}

const juce::String PhysixPianoAudioProcessor::getProgramName(int index)
{
    const int n = static_cast<int>(physix::kFactoryPresets.size());
    if (index < 0 || index >= n)
        return {};
    const auto sv = physix::kFactoryPresets[static_cast<size_t>(index)].name;
    return juce::String(sv.data(), sv.size());
}

juce::AudioProcessorEditor* PhysixPianoAudioProcessor::createEditor()
{
    return new PhysixPianoAudioProcessorEditor(*this);
}

void PhysixPianoAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    if (auto xml = apvts_.copyState().createXml())
    {
        xml->setAttribute("schemaVersion", 1);
        copyXmlToBinary(*xml, destData);
    }
}

void PhysixPianoAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
    {
        const int schemaVersion = xml->getIntAttribute("schemaVersion", 1);
        if (schemaVersion >= 1 && xml->hasTagName(apvts_.state.getType()))
            apvts_.replaceState(juce::ValueTree::fromXml(*xml));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new PhysixPianoAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_physix(juce::AudioProcessor& processor) {
    return static_cast<PhysixPianoAudioProcessor&>(processor).getAPVTS();
}
