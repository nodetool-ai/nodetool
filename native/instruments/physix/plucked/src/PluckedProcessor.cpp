#include "PluckedProcessor.h"
#include "PluckedEditor.h"

PhysixPluckedAudioProcessor::PhysixPluckedAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PHYSIX_PLUCKED_PARAMS", createParameterLayout())
{
    setCurrentProgram(0);

    // Preload a fingerpicked Spanish Guitar Arpeggio demo sequence (Andalusian cadence in E Minor)
    auto seq = std::make_shared<juce::MidiMessageSequence>();
    auto addNote = [&](int note, float vel, double startSec, double durSec)
    {
        seq->addEvent(juce::MidiMessage::noteOn(1, note, vel), startSec);
        seq->addEvent(juce::MidiMessage::noteOff(1, note), startSec + durSec);
    };

    struct ArpBar
    {
        int bass;
        int mid;
        int hi1;
        int hi2;
        int mel[2];
    };

    // Em -> D -> C -> B7 -> Em -> Am -> B7 -> Em
    const std::vector<ArpBar> bars = {
        { 40, 52, 55, 59, { 64, 62 } }, // Em (E2, E3, G3, B3, E4-D4)
        { 38, 50, 57, 62, { 66, 64 } }, // D  (D2, D3, A3, D4, F#4-E4)
        { 36, 48, 55, 60, { 64, 60 } }, // C  (C2, C3, G3, C4, E4-C4)
        { 35, 47, 54, 57, { 63, 59 } }, // B7 (B1, B2, F#3, A3, D#4-B3)
        { 40, 52, 55, 59, { 67, 66 } }, // Em (E2, E3, G3, B3, G4-F#4)
        { 45, 52, 57, 60, { 64, 62 } }, // Am (A2, E3, A3, C4, E4-D4)
        { 35, 47, 54, 57, { 63, 66 } }, // B7 (B1, B2, F#3, A3, D#4-F#4)
        { 40, 52, 55, 59, { 64, 64 } }  // Em resolution
    };

    const double step = 0.145;
    double t = 0.05;
    for (const auto& bar : bars)
    {
        // Classic Spanish romance p-i-m-a triplet/6-step fingerpicking pattern
        addNote(bar.bass,   0.78f, t,              step * 5.6);
        addNote(bar.mel[0], 0.72f, t + step * 0.0, step * 2.6);
        addNote(bar.mid,    0.54f, t + step * 1.0, step * 2.4);
        addNote(bar.hi1,    0.58f, t + step * 2.0, step * 2.2);
        addNote(bar.hi2,    0.62f, t + step * 3.0, step * 2.4);
        addNote(bar.mel[1], 0.70f, t + step * 4.0, step * 2.2);
        addNote(bar.hi1,    0.55f, t + step * 5.0, step * 1.8);
        t += step * 6.0;
    }

    // Final rolled 6-string Spanish E-minor rasgueado / strummed chord
    const int finalChord[6] = { 40, 47, 52, 55, 59, 64 };
    for (int i = 0; i < 6; ++i)
        addNote(finalChord[i], 0.76f + 0.03f * static_cast<float>(i), t + 0.022 * static_cast<double>(i), 2.4);

    midiPlayer_.loadCustomSequence(std::move(seq), "Spanish Guitar Arpeggio (E Minor)");
}

juce::AudioProcessorValueTreeState::ParameterLayout PhysixPluckedAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "instrument", 1 }, "Instrument",
        juce::StringArray{
            "Steel Guitar (Dreadnought)",
            "Nylon Classical (Spanish)",
            "Concert Harp (Spruce)",
            "Harpsichord (Raven Quill)",
            "Slap Bass (Fret-Buzz)"
        }, 0));

    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID{ "palmMute", 1 }, "Palm Mute", false));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "pluckPosition", 1 }, "Pluck Position",
        juce::NormalisableRange<float>(0.06f, 0.48f, 0.005f), 0.21f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "plectrumHardness", 1 }, "Plectrum Hardness",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.64f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "tensionMod", 1 }, "Tension Modulation",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.40f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "fretBuzz", 1 }, "Fret Buzz",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.16f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "stringBright", 1 }, "String Brightness",
        juce::NormalisableRange<float>(0.10f, 1.00f, 0.01f), 0.72f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "decayScale", 1 }, "Decay Scale",
        juce::NormalisableRange<float>(0.15f, 1.00f, 0.01f), 0.70f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "stiffness", 1 }, "String Stiffness",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.36f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "sympatheticMix", 1 }, "Sympathetic Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.30f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "bodyMix", 1 }, "Body Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.82f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "bodySize", 1 }, "Body Size",
        juce::NormalisableRange<float>(0.80f, 1.25f, 0.01f), 1.02f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "roomMix", 1 }, "Room Mix",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.34f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "masterGain", 1 }, "Master Gain",
        juce::NormalisableRange<float>(0.0f, 1.50f, 0.01f), 0.84f));

    return { p.begin(), p.end() };
}

physix_plucked::PluckedParams PhysixPluckedAudioProcessor::readCurrentParams() const
{
    physix_plucked::PluckedParams p;
    p.instrument       = static_cast<physix_plucked::PluckedInstrument>(static_cast<int>(apvts_.getRawParameterValue("instrument")->load()));
    p.palmMute         = apvts_.getRawParameterValue("palmMute")->load() >= 0.5f;
    p.pluckPosition    = static_cast<double>(apvts_.getRawParameterValue("pluckPosition")->load());
    p.plectrumHardness = static_cast<double>(apvts_.getRawParameterValue("plectrumHardness")->load());
    p.tensionMod       = static_cast<double>(apvts_.getRawParameterValue("tensionMod")->load());
    p.fretBuzz         = static_cast<double>(apvts_.getRawParameterValue("fretBuzz")->load());
    p.stringBright     = static_cast<double>(apvts_.getRawParameterValue("stringBright")->load());
    p.decayScale       = static_cast<double>(apvts_.getRawParameterValue("decayScale")->load());
    p.stiffness        = static_cast<double>(apvts_.getRawParameterValue("stiffness")->load());
    p.sympatheticMix   = static_cast<double>(apvts_.getRawParameterValue("sympatheticMix")->load());
    p.bodyMix          = static_cast<double>(apvts_.getRawParameterValue("bodyMix")->load());
    p.bodySize         = static_cast<double>(apvts_.getRawParameterValue("bodySize")->load());
    p.roomMix          = static_cast<double>(apvts_.getRawParameterValue("roomMix")->load());
    p.masterGain       = static_cast<double>(apvts_.getRawParameterValue("masterGain")->load());
    return p;
}

void PhysixPluckedAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    synth_.prepare(sampleRate);
    synth_.setParameters(readCurrentParams());
}

void PhysixPluckedAudioProcessor::releaseResources()
{
    synth_.reset();
}

bool PhysixPluckedAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void PhysixPluckedAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;
    const int numSamples  = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

#if !NT_JUCE_IN_PROCESS
    midiPlayer_.processBlock(midiMessages, numSamples, getSampleRate());
#endif
#if !NT_JUCE_IN_PROCESS
    keyboardState_.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    synth_.setParameters(readCurrentParams());

    auto* left  = buffer.getWritePointer(0);
    auto* right = numChannels > 1 ? buffer.getWritePointer(1) : nullptr;

    auto midiIt        = midiMessages.begin();
    const auto midiEnd = midiMessages.end();

    for (int sample = 0; sample < numSamples; ++sample)
    {
        while (midiIt != midiEnd && (*midiIt).samplePosition <= sample)
        {
            const auto msg = (*midiIt).getMessage();
            if (msg.isNoteOn())
                synth_.noteOn(msg.getNoteNumber(), static_cast<double>(msg.getFloatVelocity()));
            else if (msg.isNoteOff())
                synth_.noteOff(msg.getNoteNumber());
            else if (msg.isController() && msg.getControllerNumber() == 64)
                synth_.setSustainPedal(msg.getControllerValue() >= 64);
            else if (msg.isAllNotesOff() || msg.isAllSoundOff())
                synth_.reset();
            ++midiIt;
        }

        float l = 0.0f;
        float r = 0.0f;
        synth_.renderSample(l, r);
        left[sample] = l;
        if (right != nullptr)
            right[sample] = r;
    }

#if !NT_JUCE_IN_PROCESS
    if (telemetryMutex_.try_lock())
    {
        latestTelemetry_ = synth_.captureTelemetry();
        telemetryMutex_.unlock();
    }
#endif
}

physix_plucked::PluckedTelemetry PhysixPluckedAudioProcessor::getTelemetrySnapshot() const
{
    std::lock_guard<std::mutex> lock(telemetryMutex_);
    return latestTelemetry_;
}

void PhysixPluckedAudioProcessor::setCurrentProgram(int index)
{
    const int n = static_cast<int>(physix_plucked::kPluckedPresets.size());
    if (index < 0 || index >= n)
        return;

    currentPresetIndex_ = index;
    const auto& pr = physix_plucked::kPluckedPresets[static_cast<size_t>(index)];

    auto setP = [this](const char* id, float v)
    {
        if (auto* param = apvts_.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(v));
    };

    setP("instrument",       static_cast<float>(static_cast<int>(pr.instrument)));
    setP("palmMute",         pr.palmMute ? 1.0f : 0.0f);
    setP("pluckPosition",    pr.pluckPosition);
    setP("plectrumHardness", pr.plectrumHardness);
    setP("tensionMod",       pr.tensionMod);
    setP("fretBuzz",         pr.fretBuzz);
    setP("stringBright",     pr.stringBright);
    setP("decayScale",       pr.decayScale);
    setP("stiffness",        pr.stiffness);
    setP("sympatheticMix",   pr.sympatheticMix);
    setP("bodyMix",          pr.bodyMix);
    setP("bodySize",         pr.bodySize);
    setP("roomMix",          pr.roomMix);
    setP("masterGain",       pr.masterGain);
}

const juce::String PhysixPluckedAudioProcessor::getProgramName(int index)
{
    const int n = static_cast<int>(physix_plucked::kPluckedPresets.size());
    if (index < 0 || index >= n)
        return {};
    const auto sv = physix_plucked::kPluckedPresets[static_cast<size_t>(index)].name;
    return juce::String(sv.data(), sv.size());
}

juce::AudioProcessorEditor* PhysixPluckedAudioProcessor::createEditor()
{
    return new PhysixPluckedAudioProcessorEditor(*this);
}

void PhysixPluckedAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    if (auto xml = apvts_.copyState().createXml())
        copyXmlToBinary(*xml, destData);
}

void PhysixPluckedAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
        if (xml->hasTagName(apvts_.state.getType()))
            apvts_.replaceState(juce::ValueTree::fromXml(*xml));
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new PhysixPluckedAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_physix_plucked(juce::AudioProcessor& processor) {
    return static_cast<PhysixPluckedAudioProcessor&>(processor).getAPVTS();
}
