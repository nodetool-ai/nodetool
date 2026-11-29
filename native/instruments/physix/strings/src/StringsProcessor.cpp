#include "StringsProcessor.h"
#include "StringsEditor.h"

PhysixStringsAudioProcessor::PhysixStringsAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PHYSIX_STRINGS_PARAMS", createParameterLayout())
{
    setCurrentProgram(0);
    // Load a lush, slow 4-part orchestral Adagio chord progression by default
    auto seq = std::make_shared<juce::MidiMessageSequence>();
    auto addChord = [&](std::initializer_list<int> notes, float vel, double startSec, double durSec)
    {
        for (int n : notes)
        {
            seq->addEvent(juce::MidiMessage::noteOn(1, n, vel), startSec);
            seq->addEvent(juce::MidiMessage::noteOff(1, n), startSec + durSec);
        }
    };
    // Lush Adagio in D Minor (Contrabass + Cello + Viola + Violins): Dm -> Bb/D -> Gm7 -> A7sus4 -> A7 -> Dm
    addChord({ 38, 50, 57, 65, 69 }, 0.68f, 0.05, 2.75); // Dm
    addChord({ 34, 46, 58, 62, 70 }, 0.72f, 2.85, 2.75); // Bb
    addChord({ 31, 43, 55, 62, 67 }, 0.76f, 5.65, 2.75); // Gm
    addChord({ 33, 45, 57, 64, 67 }, 0.80f, 8.45, 1.80); // A7sus4
    addChord({ 33, 45, 55, 61, 69 }, 0.74f, 10.30, 1.85);// A7
    addChord({ 38, 50, 57, 62, 65, 74 }, 0.72f, 12.20, 3.60); // Dm resolution
    midiPlayer_.loadCustomSequence(std::move(seq), "Orchestral Adagio in D Minor");
}

juce::AudioProcessorValueTreeState::ParameterLayout PhysixStringsAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "instrument", 1 }, "Ensemble Section",
        juce::StringArray{
            "Full Orchestra (Auto-Split)",
            "Cello Section (A0=106Hz)",
            "Violin Section (A0=280Hz)",
            "Viola Section (A0=230Hz)",
            "Contrabass Section (A0=62Hz)"
        }, 0));

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "playMode", 1 }, "Articulation",
        juce::StringArray{ "Arco (Elasto-Plastic Bow)", "Pizzicato (Plucked)" }, 0));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "bowForce", 1 }, "Bow Force",
        juce::NormalisableRange<float>(0.08f, 1.40f, 0.01f), 0.44f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "bowVelocity", 1 }, "Bow Velocity",
        juce::NormalisableRange<float>(0.08f, 0.90f, 0.01f), 0.34f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "bowPosition", 1 }, "Bow Position",
        juce::NormalisableRange<float>(0.045f, 0.32f, 0.005f), 0.120f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "ensembleSpread", 1 }, "Ensemble Spread",
        juce::NormalisableRange<float>(0.15f, 1.00f, 0.01f), 0.82f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "attackSec", 1 }, "Bow Attack",
        juce::NormalisableRange<float>(0.015f, 1.40f, 0.005f, 0.5f), 0.24f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "releaseSec", 1 }, "Bow Release",
        juce::NormalisableRange<float>(0.04f, 1.60f, 0.005f, 0.5f), 0.45f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "vibratoRate", 1 }, "Vibrato Rate",
        juce::NormalisableRange<float>(0.0f, 8.5f, 0.1f), 5.2f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "vibratoDepth", 1 }, "Vibrato Depth",
        juce::NormalisableRange<float>(0.0f, 0.85f, 0.01f), 0.24f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "stringBright", 1 }, "String Bright",
        juce::NormalisableRange<float>(0.10f, 1.00f, 0.01f), 0.62f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "bodyMix", 1 }, "Body Corpus",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.85f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "roomMix", 1 }, "Concert Hall",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.52f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "masterGain", 1 }, "Master Gain",
        juce::NormalisableRange<float>(0.0f, 1.5f, 0.01f), 0.78f));

    return { p.begin(), p.end() };
}

physix_strings::BowedParams PhysixStringsAudioProcessor::readCurrentParams() const
{
    physix_strings::BowedParams p;
    p.instrument     = static_cast<physix_strings::StringInstrument>(static_cast<int>(apvts_.getRawParameterValue("instrument")->load()));
    p.playMode       = static_cast<physix_strings::PlayMode>(static_cast<int>(apvts_.getRawParameterValue("playMode")->load()));
    p.bowForce       = static_cast<double>(apvts_.getRawParameterValue("bowForce")->load());
    p.bowVelocity    = static_cast<double>(apvts_.getRawParameterValue("bowVelocity")->load());
    p.bowPosition    = static_cast<double>(apvts_.getRawParameterValue("bowPosition")->load());
    p.ensembleSpread = static_cast<double>(apvts_.getRawParameterValue("ensembleSpread")->load());
    p.rosinGrip      = 0.52;
    p.attackSec      = static_cast<double>(apvts_.getRawParameterValue("attackSec")->load());
    p.releaseSec     = static_cast<double>(apvts_.getRawParameterValue("releaseSec")->load());
    p.vibratoRate    = static_cast<double>(apvts_.getRawParameterValue("vibratoRate")->load());
    p.vibratoDepth   = static_cast<double>(apvts_.getRawParameterValue("vibratoDepth")->load());
    p.stringBright   = static_cast<double>(apvts_.getRawParameterValue("stringBright")->load());
    p.bodyMix        = static_cast<double>(apvts_.getRawParameterValue("bodyMix")->load());
    p.roomMix        = static_cast<double>(apvts_.getRawParameterValue("roomMix")->load());
    p.masterGain     = static_cast<double>(apvts_.getRawParameterValue("masterGain")->load());
    return p;
}

void PhysixStringsAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    synth_.prepare(sampleRate);
    synth_.setParameters(readCurrentParams());
}

void PhysixStringsAudioProcessor::releaseResources()
{
    synth_.reset();
}

bool PhysixStringsAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void PhysixStringsAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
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

    auto midiIt = midiMessages.begin();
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
            else if (msg.isAllNotesOff() || msg.isAllSoundOff())
                synth_.reset();
            ++midiIt;
        }

        float l = 0.0f, r = 0.0f;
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

physix_strings::BowedTelemetry PhysixStringsAudioProcessor::getTelemetrySnapshot() const
{
    std::lock_guard<std::mutex> lock(telemetryMutex_);
    return latestTelemetry_;
}

void PhysixStringsAudioProcessor::setCurrentProgram(int index)
{
    const int n = static_cast<int>(physix_strings::kBowedPresets.size());
    if (index < 0 || index >= n)
        return;

    currentPresetIndex_ = index;
    const auto& pr = physix_strings::kBowedPresets[static_cast<size_t>(index)];

    auto setP = [this](const char* id, float v)
    {
        if (auto* param = apvts_.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(v));
    };

    setP("instrument",     static_cast<float>(static_cast<int>(pr.instrument)));
    setP("playMode",       static_cast<float>(static_cast<int>(pr.playMode)));
    setP("bowForce",       pr.bowForce);
    setP("bowVelocity",    pr.bowVelocity);
    setP("bowPosition",    pr.bowPosition);
    setP("ensembleSpread", pr.ensembleSpread);
    setP("attackSec",      pr.attackSec);
    setP("releaseSec",     pr.releaseSec);
    setP("vibratoRate",    pr.vibratoRate);
    setP("vibratoDepth",   pr.vibratoDepth);
    setP("stringBright",   pr.stringBright);
    setP("bodyMix",        pr.bodyMix);
    setP("roomMix",        pr.roomMix);
    setP("masterGain",     pr.masterGain);
}

const juce::String PhysixStringsAudioProcessor::getProgramName(int index)
{
    const int n = static_cast<int>(physix_strings::kBowedPresets.size());
    if (index < 0 || index >= n)
        return {};
    const auto sv = physix_strings::kBowedPresets[static_cast<size_t>(index)].name;
    return juce::String(sv.data(), sv.size());
}

juce::AudioProcessorEditor* PhysixStringsAudioProcessor::createEditor()
{
    return new PhysixStringsAudioProcessorEditor(*this);
}

void PhysixStringsAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    if (auto xml = apvts_.copyState().createXml())
        copyXmlToBinary(*xml, destData);
}

void PhysixStringsAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
        if (xml->hasTagName(apvts_.state.getType()))
            apvts_.replaceState(juce::ValueTree::fromXml(*xml));
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new PhysixStringsAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_physix_strings(juce::AudioProcessor& processor) {
    return static_cast<PhysixStringsAudioProcessor&>(processor).getAPVTS();
}
