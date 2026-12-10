#include "PercussionProcessor.h"
#include "PercussionEditor.h"

PhysixPercussionAudioProcessor::PhysixPercussionAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PHYSIX_PERCUSSION_PARAMS", createParameterLayout())
{
    pGeometry_       = apvts_.getRawParameterValue("geometry");
    pMalletHardness_ = apvts_.getRawParameterValue("malletHardness");
    pMalletNonlin_   = apvts_.getRawParameterValue("malletNonlin");
    pStrikePosition_ = apvts_.getRawParameterValue("strikePosition");
    pMalletMass_     = apvts_.getRawParameterValue("malletMass");
    pNonlinTension_  = apvts_.getRawParameterValue("nonlinTension");
    pInharmonicWarp_ = apvts_.getRawParameterValue("inharmonicWarp");
    pDamping_        = apvts_.getRawParameterValue("damping");
    pSnareWireMix_   = apvts_.getRawParameterValue("snareWireMix");
    pResonatorMix_   = apvts_.getRawParameterValue("resonatorMix");
    pMotorRate_      = apvts_.getRawParameterValue("motorRate");
    pRoomMix_        = apvts_.getRawParameterValue("roomMix");
    pMasterGain_     = apvts_.getRawParameterValue("masterGain");

    setCurrentProgram(0);

    // Preload a rhythmic Mallet & Timpani Etude showcasing dynamics, rolls, and harmonic resonance
    auto seq = std::make_shared<juce::MidiMessageSequence>();
    auto addHit = [&](int note, float vel, double startSec, double durSec = 0.22)
    {
        seq->addEvent(juce::MidiMessage::noteOn(1, note, vel), startSec);
        seq->addEvent(juce::MidiMessage::noteOff(1, note), startSec + durSec);
    };

    const double step = 0.145; // ~103 BPM sixteenth-note grid
    double t = 0.05;

    // Section 1: Rhythmic D minor mallet ostinato with accented bass fifths
    struct BarPattern { int bass; int ost[8]; };
    const std::array<BarPattern, 4> bars = {{
        { 50, { 62, 65, 69, 74, 69, 65, 72, 69 } }, // Dm
        { 46, { 58, 62, 65, 70, 65, 62, 69, 65 } }, // Bb
        { 43, { 55, 58, 62, 67, 62, 58, 65, 62 } }, // Gm
        { 45, { 57, 61, 64, 69, 64, 61, 67, 64 } }  // A7
    }};

    for (const auto& bar : bars)
    {
        for (int rep = 0; rep < 2; ++rep)
        {
            const float accent = (rep == 0) ? 0.84f : 0.72f;
            addHit(bar.bass, accent, t, 0.35);
            for (int i = 0; i < 8; ++i)
            {
                const float vel = (i == 0 || i == 3 || i == 6)
                                ? (0.76f + 0.06f * static_cast<float>(rep))
                                : (0.42f + 0.05f * static_cast<float>(i % 3));
                addHit(bar.ost[i], vel, t, step * 1.4);
                t += step;
            }
        }
    }

    // Section 2: Dynamic pp -> ff crescendo roll on D3 & A3 (showcases Hertzian brightness & von Karman glide!)
    for (int i = 0; i < 12; ++i)
    {
        const float vel = 0.20f + 0.070f * static_cast<float>(i);
        const int note  = (i & 1) ? 57 : 50;
        addHit(note, vel, t, 0.14);
        t += 0.115;
    }

    // Section 3: Four-mallet resonant D minor 9 finale chord
    t += 0.08;
    for (int n : { 38, 50, 57, 62, 65, 69, 76 })
        addHit(n, 0.90f, t, 1.80);

    midiPlayer_.loadCustomSequence(std::move(seq), "Mallet & Timpani Etude");
}

juce::AudioProcessorValueTreeState::ParameterLayout PhysixPercussionAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID{ "geometry", 1 }, "Resonator Geometry",
        juce::StringArray{
            "Marimba Bar (Euler-Bernoulli)",
            "Vibraphone Bar (Motor + Tube)",
            "Timpani Membrane (Bessel + Kettle)",
            "Tam-Tam Plate (Foppl-von Karman)",
            "Snare Drum (Bessel + Wire Bed)",
            "Tubular Bell (Cylindrical Shell)"
        }, 0));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "malletHardness", 1 }, "Mallet Hardness",
        juce::NormalisableRange<float>(0.05f, 1.00f, 0.01f), 0.38f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "malletNonlin", 1 }, "Hertzian Exponent p",
        juce::NormalisableRange<float>(1.50f, 3.50f, 0.01f), 2.15f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "strikePosition", 1 }, "Strike Position",
        juce::NormalisableRange<float>(0.00f, 1.00f, 0.01f), 0.22f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "malletMass", 1 }, "Mallet Mass",
        juce::NormalisableRange<float>(0.10f, 1.00f, 0.01f), 0.48f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "nonlinTension", 1 }, "von Karman Tension",
        juce::NormalisableRange<float>(0.00f, 1.00f, 0.01f), 0.10f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "inharmonicWarp", 1 }, "Modal Warp",
        juce::NormalisableRange<float>(-0.50f, 0.50f, 0.01f), 0.00f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "damping", 1 }, "Modal Damping",
        juce::NormalisableRange<float>(0.05f, 1.00f, 0.01f), 0.38f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "snareWireMix", 1 }, "Snare Wire Mix",
        juce::NormalisableRange<float>(0.00f, 1.00f, 0.01f), 0.00f));

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "resonatorMix", 1 }, "Resonator Coupling",
        juce::NormalisableRange<float>(0.00f, 1.00f, 0.01f), 0.78f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "motorRate", 1 }, "Vibe Motor Rate",
        juce::NormalisableRange<float>(0.00f, 12.00f, 0.10f), 0.00f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "roomMix", 1 }, "Concert Hall",
        juce::NormalisableRange<float>(0.00f, 1.00f, 0.01f), 0.42f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID{ "masterGain", 1 }, "Master Gain",
        juce::NormalisableRange<float>(0.00f, 1.50f, 0.01f), 0.84f));

    return { p.begin(), p.end() };
}

physix_perc::PercParams PhysixPercussionAudioProcessor::readCurrentParams() const
{
    physix_perc::PercParams p;
    p.geometry       = static_cast<physix_perc::PercGeometry>(static_cast<int>(pGeometry_->load(std::memory_order_relaxed)));
    p.malletHardness = static_cast<double>(pMalletHardness_->load(std::memory_order_relaxed));
    p.malletNonlin   = static_cast<double>(pMalletNonlin_->load(std::memory_order_relaxed));
    p.strikePosition = static_cast<double>(pStrikePosition_->load(std::memory_order_relaxed));
    p.malletMass     = static_cast<double>(pMalletMass_->load(std::memory_order_relaxed));
    p.nonlinTension  = static_cast<double>(pNonlinTension_->load(std::memory_order_relaxed));
    p.inharmonicWarp = static_cast<double>(pInharmonicWarp_->load(std::memory_order_relaxed));
    p.damping        = static_cast<double>(pDamping_->load(std::memory_order_relaxed));
    p.snareWireMix   = static_cast<double>(pSnareWireMix_->load(std::memory_order_relaxed));
    p.resonatorMix   = static_cast<double>(pResonatorMix_->load(std::memory_order_relaxed));
    p.motorRate      = static_cast<double>(pMotorRate_->load(std::memory_order_relaxed));
    p.roomMix        = static_cast<double>(pRoomMix_->load(std::memory_order_relaxed));
    p.masterGain     = static_cast<double>(pMasterGain_->load(std::memory_order_relaxed));
    return p;
}

void PhysixPercussionAudioProcessor::prepareToPlay(double sampleRate, int /*samplesPerBlock*/)
{
    synth_.prepare(sampleRate);
    synth_.setParameters(readCurrentParams());
}

void PhysixPercussionAudioProcessor::releaseResources()
{
    synth_.reset();
}

bool PhysixPercussionAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void PhysixPercussionAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;
    const int numSamples  = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

    synth_.setParameters(readCurrentParams());

    auto handlePlayerEvent = [&](const physix::MidiFilePlayer::BlockEvent& ev)
    {
        if (ev.kind == physix::MidiFilePlayer::EventKind::NoteOn)
            synth_.noteOn(ev.noteOrCCVal, static_cast<double>(ev.velocity01));
        else if (ev.kind == physix::MidiFilePlayer::EventKind::NoteOff)
            synth_.noteOff(ev.noteOrCCVal);
        else if (ev.kind == physix::MidiFilePlayer::EventKind::AllNotesOff)
            synth_.allNotesOff();
    };

    auto handleMidiMessage = [&](const juce::MidiMessage& msg)
    {
        if (msg.isNoteOn())
            synth_.noteOn(msg.getNoteNumber(), static_cast<double>(msg.getFloatVelocity()));
        else if (msg.isNoteOff())
            synth_.noteOff(msg.getNoteNumber());
        else if (msg.isAllSoundOff())
            synth_.reset(); // CC120: silence voices, body and tails immediately.
        else if (msg.isAllNotesOff())
            synth_.allNotesOff();
    };

    if (numSamples <= 0 || numChannels <= 0)
    {
        for (const auto meta : midiMessages)
            handleMidiMessage(meta.getMessage());
        return;
    }

#if !NT_JUCE_IN_PROCESS
    midiPlayer_.processBlock(midiPlayerEvents_, numSamples, getSampleRate());
#endif
#if !NT_JUCE_IN_PROCESS
    keyboardState_.processNextMidiBuffer(midiMessages, 0, numSamples, true);
#endif

    auto* left  = buffer.getWritePointer(0);
    auto* right = numChannels > 1 ? buffer.getWritePointer(1) : nullptr;

    auto midiIt        = midiMessages.begin();
    const auto midiEnd = midiMessages.end();
    int playerIdx      = 0;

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

        float l = 0.0f;
        float r = 0.0f;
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

    telemetryBuffer_.publish(synth_.captureTelemetry());
}

physix_perc::PercTelemetry PhysixPercussionAudioProcessor::getTelemetrySnapshot() const
{
    return telemetryBuffer_.read();
}

void PhysixPercussionAudioProcessor::setCurrentProgram(int index)
{
    const int n = static_cast<int>(physix_perc::kPercPresets.size());
    if (index < 0 || index >= n)
        return;

    currentPresetIndex_ = index;
    const auto& pr = physix_perc::kPercPresets[static_cast<size_t>(index)];

    auto setP = [this](const char* id, float v)
    {
        if (auto* param = apvts_.getParameter(id))
            param->setValueNotifyingHost(param->convertTo0to1(v));
    };

    setP("geometry",       static_cast<float>(static_cast<int>(pr.geometry)));
    setP("malletHardness", pr.malletHardness);
    setP("malletNonlin",   pr.malletNonlin);
    setP("strikePosition", pr.strikePosition);
    setP("malletMass",     pr.malletMass);
    setP("nonlinTension",  pr.nonlinTension);
    setP("inharmonicWarp", pr.inharmonicWarp);
    setP("damping",        pr.damping);
    setP("snareWireMix",   pr.snareWireMix);
    setP("resonatorMix",   pr.resonatorMix);
    setP("motorRate",      pr.motorRate);
    setP("roomMix",        pr.roomMix);
    setP("masterGain",     pr.masterGain);
}

const juce::String PhysixPercussionAudioProcessor::getProgramName(int index)
{
    const int n = static_cast<int>(physix_perc::kPercPresets.size());
    if (index < 0 || index >= n)
        return {};
    const auto sv = physix_perc::kPercPresets[static_cast<size_t>(index)].name;
    return juce::String(sv.data(), sv.size());
}

juce::AudioProcessorEditor* PhysixPercussionAudioProcessor::createEditor()
{
    return new PhysixPercussionAudioProcessorEditor(*this);
}

void PhysixPercussionAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    if (auto xml = apvts_.copyState().createXml())
    {
        xml->setAttribute("schemaVersion", 1);
        copyXmlToBinary(*xml, destData);
    }
}

void PhysixPercussionAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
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
    return new PhysixPercussionAudioProcessor();
}

// Control thread only. The processor owns this parameter state.
juce::AudioProcessorValueTreeState& nt_parameters_physix_percussion(juce::AudioProcessor& processor) {
    return static_cast<PhysixPercussionAudioProcessor&>(processor).getAPVTS();
}
