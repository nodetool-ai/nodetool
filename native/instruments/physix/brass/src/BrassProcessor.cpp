#include "BrassProcessor.h"
#include "BrassEditor.h"

PhysixBrassAudioProcessor::PhysixBrassAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PHYSIX_BRASS_PARAMS", createParameterLayout())
{
    setCurrentProgram(0);

    // Preload a heroic Brass Fanfare & Chorale in Bb Major (opening fifths + noble 4-part chorale)
    auto seq = std::make_shared<juce::MidiMessageSequence>();
    auto addChord = [&](std::initializer_list<int> notes, float vel, double startSec, double durSec)
    {
        for (int n : notes)
        {
            seq->addEvent(juce::MidiMessage::noteOn(1, n, vel), startSec);
            seq->addEvent(juce::MidiMessage::noteOff(1, n), startSec + durSec);
        }
    };
    auto addNote = [&](int n, float vel, double startSec, double durSec)
    {
        seq->addEvent(juce::MidiMessage::noteOn(1, n, vel), startSec);
        seq->addEvent(juce::MidiMessage::noteOff(1, n), startSec + durSec);
    };

    // Part 1: Heroic Fanfare Motif (Bb4 - F5 - Bb5 call over warm low brass fifths)
    addChord({ 46, 53 }, 0.72f, 0.05, 1.55);            // Low Bb2 + F3 pedal fifth
    addNote(58, 0.78f, 0.08, 0.42);                     // Bb3
    addNote(65, 0.84f, 0.54, 0.42);                     // F4
    addNote(70, 0.90f, 1.00, 0.62);                     // Bb4

    // Part 2: Noble Orchestral Brass Chorale (Bb -> Gm7 -> Eb -> F7sus4 -> F7 -> Bb)
    addChord({ 46, 53, 58, 62, 70 }, 0.78f, 1.75, 2.00); // Bb Major
    addChord({ 43, 50, 58, 62, 67 }, 0.74f, 3.82, 1.95); // Gm7
    addChord({ 39, 51, 55, 58, 67 }, 0.80f, 5.84, 1.95); // Eb Major
    addChord({ 41, 48, 53, 58, 65 }, 0.84f, 7.86, 1.35); // F7sus4
    addChord({ 41, 48, 53, 57, 69 }, 0.86f, 9.26, 1.40); // F7
    addChord({ 46, 53, 58, 62, 65, 70 }, 0.90f, 10.72, 2.90); // Triumphant Bb Major

    midiPlayer_.loadCustomSequence(std::move(seq), "Brass Fanfare & Chorale (Bb Maj)");
}

juce::AudioProcessorValueTreeState::ParameterLayout PhysixBrassAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "instrument", 1 }, "Wind Instrument",
        juce::StringArray{
            "Brass Ensemble (Auto-Split)",
            "French Horn",
            "Orchestral Trumpet",
            "Tenor Slide Trombone",
            "Orchestral Clarinet",
            "Concert Air-Jet Flute"
        }, 0));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "breathPressure", 1 }, "Breath Pressure",
        juce::NormalisableRange<float>(0.15f, 1.35f, 0.01f), 0.78f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "lipTension", 1 }, "Lip / Reed Stiffness",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.50f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "cuivreDrive", 1 }, "Cuivre Drive",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.56f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "ensembleSpread", 1 }, "Ensemble Spread",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.84f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "attackSec", 1 }, "Breath Attack",
        juce::NormalisableRange<float>(0.01f, 0.80f, 0.005f, 0.5f), 0.090f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "releaseSec", 1 }, "Breath Release",
        juce::NormalisableRange<float>(0.03f, 1.20f, 0.005f, 0.5f), 0.28f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "vibratoRate", 1 }, "Vibrato Rate",
        juce::NormalisableRange<float>(0.0f, 8.5f, 0.1f), 5.0f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "vibratoDepth", 1 }, "Vibrato Depth",
        juce::NormalisableRange<float>(0.0f, 0.75f, 0.01f), 0.12f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "flareBright", 1 }, "Bell Flare",
        juce::NormalisableRange<float>(0.10f, 1.0f, 0.01f), 0.68f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "slideGlideSec", 1 }, "Slide Glide",
        juce::NormalisableRange<float>(0.0f, 0.45f, 0.005f, 0.55f), 0.025f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "roomMix", 1 }, "Concert Hall",
        juce::NormalisableRange<float>(0.0f, 1.0f, 0.01f), 0.54f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "masterGain", 1 }, "Master Gain",
        juce::NormalisableRange<float>(0.0f, 1.5f, 0.01f), 0.80f));

    return { p.begin(), p.end() };
}

physix_brass::BrassParams PhysixBrassAudioProcessor::readCurrentParams() const
{
    physix_brass::BrassParams p;
    p.instrument     = static_cast<physix_brass::WindInstrument>(static_cast<int>(apvts_.getRawParameterValue("instrument")->load()));
    p.breathPressure = static_cast<double>(apvts_.getRawParameterValue("breathPressure")->load());
    p.lipTension     = static_cast<double>(apvts_.getRawParameterValue("lipTension")->load());
    p.cuivreDrive    = static_cast<double>(apvts_.getRawParameterValue("cuivreDrive")->load());
    p.ensembleSpread = static_cast<double>(apvts_.getRawParameterValue("ensembleSpread")->load());
    p.attackSec      = static_cast<double>(apvts_.getRawParameterValue("attackSec")->load());
    p.releaseSec     = static_cast<double>(apvts_.getRawParameterValue("releaseSec")->load());
    p.vibratoRate    = static_cast<double>(apvts_.getRawParameterValue("vibratoRate")->load());
    p.vibratoDepth   = static_cast<double>(apvts_.getRawParameterValue("vibratoDepth")->load());
    p.flareBright    = static_cast<double>(apvts_.getRawParameterValue("flareBright")->load());
    p.slideGlideSec  = static_cast<double>(apvts_.getRawParameterValue("slideGlideSec")->load());
    p.roomMix        = static_cast<double>(apvts_.getRawParameterValue("roomMix")->load());
    p.masterGain     = static_cast<double>(apvts_.getRawParameterValue("masterGain")->load());
    return p;
}

void PhysixBrassAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    synth_.prepare(sampleRate);
    synth_.setParameters(readCurrentParams());
}

void PhysixBrassAudioProcessor::releaseResources()
{
    synth_.reset();
}

bool PhysixBrassAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void PhysixBrassAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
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

physix_brass::BrassTelemetry PhysixBrassAudioProcessor::getTelemetrySnapshot() const
{
    std::lock_guard<std::mutex> lock(telemetryMutex_);
    return latestTelemetry_;
}

void PhysixBrassAudioProcessor::setCurrentProgram(int index)
{
    const int n = static_cast<int>(physix_brass::kBrassPresets.size());
    if (index < 0 || index >= n)
        return;

    currentPresetIndex_ = index;
    const auto& pr = physix_brass::kBrassPresets[static_cast<size_t>(index)];

    auto setP = [this](const char* id, float v)
    {
        if (auto* param = apvts_.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(v));
    };

    setP("instrument",     static_cast<float>(static_cast<int>(pr.instrument)));
    setP("breathPressure", pr.breathPressure);
    setP("lipTension",     pr.lipTension);
    setP("cuivreDrive",    pr.cuivreDrive);
    setP("ensembleSpread", pr.ensembleSpread);
    setP("attackSec",      pr.attackSec);
    setP("releaseSec",     pr.releaseSec);
    setP("vibratoRate",    pr.vibratoRate);
    setP("vibratoDepth",   pr.vibratoDepth);
    setP("flareBright",    pr.flareBright);
    setP("slideGlideSec",  pr.slideGlideSec);
    setP("roomMix",        pr.roomMix);
    setP("masterGain",     pr.masterGain);
}

const juce::String PhysixBrassAudioProcessor::getProgramName(int index)
{
    const int n = static_cast<int>(physix_brass::kBrassPresets.size());
    if (index < 0 || index >= n)
        return {};
    const auto sv = physix_brass::kBrassPresets[static_cast<size_t>(index)].name;
    return juce::String(sv.data(), sv.size());
}

juce::AudioProcessorEditor* PhysixBrassAudioProcessor::createEditor()
{
    return new PhysixBrassAudioProcessorEditor(*this);
}

void PhysixBrassAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    if (auto xml = apvts_.copyState().createXml())
        copyXmlToBinary(*xml, destData);
}

void PhysixBrassAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary(data, sizeInBytes))
        if (xml->hasTagName(apvts_.state.getType()))
            apvts_.replaceState(juce::ValueTree::fromXml(*xml));
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new PhysixBrassAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_physix_brass(juce::AudioProcessor& processor) {
    return static_cast<PhysixBrassAudioProcessor&>(processor).getAPVTS();
}
