#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "BinaryData.h"

PhysixPianoAudioProcessor::PhysixPianoAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PHYSIX_PARAMS", createParameterLayout())
{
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
        static_cast<int>(apvts_.getRawParameterValue("paradigm")->load()));
    p.wgInterp = static_cast<physix::WaveguideInterp>(
        static_cast<int>(apvts_.getRawParameterValue("wgInterp")->load()));

    p.hammerStiffness    = static_cast<double>(apvts_.getRawParameterValue("hammerStiffness")->load());
    p.hammerNonlinearity = static_cast<double>(apvts_.getRawParameterValue("hammerNonlin")->load());
    p.hammerHysteresis   = static_cast<double>(apvts_.getRawParameterValue("hammerHyst")->load());
    p.strikePosition     = static_cast<double>(apvts_.getRawParameterValue("strikePos")->load());

    p.inharmonicityScale = static_cast<double>(apvts_.getRawParameterValue("inharmonicity")->load());
    p.airDamping         = static_cast<double>(apvts_.getRawParameterValue("airDamping")->load());
    p.viscoelasticLoss   = static_cast<double>(apvts_.getRawParameterValue("viscoLoss")->load());
    p.unisonDetuneCents  = static_cast<double>(apvts_.getRawParameterValue("unisonDetune")->load());
    p.fdtdOversample2x   = apvts_.getRawParameterValue("fdtdOversample")->load() > 0.5f;

    p.soundboardMix      = static_cast<double>(apvts_.getRawParameterValue("boardMix")->load());
    p.soundboardDecay    = static_cast<double>(apvts_.getRawParameterValue("boardDecay")->load());
    p.sympatheticLevel   = static_cast<double>(apvts_.getRawParameterValue("sympathetic")->load());
    p.sustainPedal       = (apvts_.getRawParameterValue("sustain")->load() > 0.5f) || midiSustainDown_.load();
    p.masterGain         = static_cast<double>(apvts_.getRawParameterValue("masterGain")->load());
    return p;
}

namespace
{
physix::CommutedExciter::SharedIR extractCommutedExcitationFromReader(juce::AudioFormatReader* reader,
                                                                      double& outSampleRate)
{
    if (reader == nullptr || reader->lengthInSamples <= 0)
        return {};

    outSampleRate = reader->sampleRate;
    const int maxSamples = std::min(static_cast<int>(reader->lengthInSamples),
                                    static_cast<int>(std::round(0.075 * reader->sampleRate)));
    if (maxSamples < 16)
        return {};

    juce::AudioBuffer<float> tmp(static_cast<int>(reader->numChannels), maxSamples);
    reader->read(&tmp, 0, maxSamples, 0, true, true);

    auto mono = std::make_shared<std::vector<float>>(static_cast<size_t>(maxSamples), 0.0f);
    const int nCh = tmp.getNumChannels();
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

    soundboardConv_.loadImpulseResponse(
        file,
        juce::dsp::Convolution::Stereo::yes,
        juce::dsp::Convolution::Trim::yes,
        0,
        juce::dsp::Convolution::Normalise::yes);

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

    // Inject MIDI file player events before keyboardState_ so the on-screen keys light up!
#if !NT_JUCE_IN_PROCESS
    midiPlayer_.processBlock(midiMessages, numSamples, getSampleRate());
#endif

    // Merge on-screen keyboard events into midiMessages
#if !NT_JUCE_IN_PROCESS
    keyboardState_.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    // Sync parameters once per block
    auto params = readCurrentParams();
    synth_.setParameters(params);

    auto* left  = buffer.getWritePointer(0);
    auto* right = numChannels > 1 ? buffer.getWritePointer(1) : nullptr;

    auto midiIt = midiMessages.begin();
    const auto midiEnd = midiMessages.end();

    for (int sample = 0; sample < numSamples; ++sample)
    {
        while (midiIt != midiEnd && (*midiIt).samplePosition <= sample)
        {
            const auto msg = (*midiIt).getMessage();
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
                midiSustainDown_.store(down);
                const bool uiSustain = apvts_.getRawParameterValue("sustain")->load() > 0.5f;
                synth_.setSustainPedal(down || uiSustain);
            }
            else if (msg.isAllNotesOff() || msg.isAllSoundOff())
            {
                midiSustainDown_.store(false);
                synth_.reset();
            }
            ++midiIt;
        }

        float l = 0.0f, r = 0.0f;
        synth_.renderSample(l, r);
        left[sample] = l;
        if (right != nullptr)
            right[sample] = r;
    }

    // Apply dual partitioned convolution:
    //  1. 2D Spruce Soundboard (or custom) IR
    //  2. 88-String Sympathetic Harp IR (blooms smoothly when sustain pedal is pressed)
    const bool irOn = apvts_.getRawParameterValue("irEnabled")->load() > 0.5f;
    if (irOn && numChannels >= 2
        && numSamples <= convScratch_.getNumSamples()
        && numSamples <= sympScratch_.getNumSamples())
    {
        // In Commuted mode, the soundboard IR already excites the string waveguide before the string,
        // so bypass post-string soundboard convolution (avoid double-convolving!) while keeping the
        // 88-string Sympathetic Harp IR active!
        const bool isCommuted = (params.paradigm == physix::SynthesisParadigm::Commuted);
        const float wetBoard  = isCommuted ? 0.0f : static_cast<float>(std::clamp(params.soundboardMix, 0.0, 1.0));
        // Keep strong dry metallic steel-wire clarity alongside the warm 2D spruce soundboard IR
        const float dryBoard  = isCommuted ? 1.0f : (1.0f - 0.32f * wetBoard);
        const float sympKnob  = static_cast<float>(std::clamp(params.sympatheticLevel, 0.0, 1.0));

        // 1. Soundboard IR (skipped in Commuted mode)
        if (!isCommuted)
        {
            convScratch_.copyFrom(0, 0, buffer, 0, 0, numSamples);
            convScratch_.copyFrom(1, 0, buffer, 1, 0, numSamples);
            juce::dsp::AudioBlock<float> convBlock(convScratch_.getArrayOfWritePointers(), 2, static_cast<size_t>(numSamples));
            juce::dsp::ProcessContextReplacing<float> ctx(convBlock);
            soundboardConv_.process(ctx);
        }

        // 2. 88-String Sympathetic Harp IR
        sympScratch_.copyFrom(0, 0, buffer, 0, 0, numSamples);
        sympScratch_.copyFrom(1, 0, buffer, 1, 0, numSamples);
        {
            juce::dsp::AudioBlock<float> sympBlock(sympScratch_.getArrayOfWritePointers(), 2, static_cast<size_t>(numSamples));
            juce::dsp::ProcessContextReplacing<float> ctx(sympBlock);
            sympatheticConv_.process(ctx);
        }

        const bool sustainNow   = (apvts_.getRawParameterValue("sustain")->load() > 0.5f) || midiSustainDown_.load();
        const float sympTarget  = sustainNow ? 0.72f : 0.03f; // crisp damped piano when pedal up; open harp bloom when pedal down
        const float envAlpha    = 1.0f - std::exp(-1.0f / static_cast<float>(std::max(1.0, 0.035 * getSampleRate())));

        const auto* convL = convScratch_.getReadPointer(0);
        const auto* convR = convScratch_.getReadPointer(1);
        const auto* sympL = sympScratch_.getReadPointer(0);
        const auto* sympR = sympScratch_.getReadPointer(1);

        for (int i = 0; i < numSamples; ++i)
        {
            sympPedalEnv_ += envAlpha * (sympTarget - sympPedalEnv_);
            const float sympGain = sympKnob * sympPedalEnv_ * 0.42f;

            left[i]  = dryBoard * left[i]  + wetBoard * convL[i] * 0.85f + sympGain * sympL[i];
            right[i] = dryBoard * right[i] + wetBoard * convR[i] * 0.85f + sympGain * sympR[i];
        }
    }

    // Non-blocking try_lock to publish telemetry to GUI thread
#if !NT_JUCE_IN_PROCESS
    if (telemetryMutex_.try_lock())
    {
        latestTelemetry_ = synth_.captureTelemetry();
        telemetryMutex_.unlock();
    }
#endif
}

physix::SynthTelemetry PhysixPianoAudioProcessor::getTelemetrySnapshot() const
{
    std::lock_guard<std::mutex> lock(telemetryMutex_);
    return latestTelemetry_;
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
        copyXmlToBinary(*xml, destData);
}

void PhysixPianoAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
        if (xml->hasTagName(apvts_.state.getType()))
            apvts_.replaceState(juce::ValueTree::fromXml(*xml));
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new PhysixPianoAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_physix(juce::AudioProcessor& processor) {
    return static_cast<PhysixPianoAudioProcessor&>(processor).getAPVTS();
}
