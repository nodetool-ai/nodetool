#include "BrassEditor.h"

PhysixBrassAudioProcessorEditor::PhysixBrassAudioProcessorEditor(PhysixBrassAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor_(p),
      keyboard_(p.getKeyboardState(), juce::MidiKeyboardComponent::horizontalKeyboard)
{
    auto& apvts = processor_.getAPVTS();

    for (int i = 0; i < processor_.getNumPrograms(); ++i)
        presetBox_.addItem(processor_.getProgramName(i), i + 1);
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff171d2a));
    presetBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xffeab308));
    presetBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfffef3c7));
    presetBox_.onChange = [this]
    {
        const int idx = presetBox_.getSelectedId() - 1;
        if (idx >= 0) processor_.setCurrentProgram(idx);
    };
    addAndMakeVisible(presetBox_);

    instBox_.addItemList({
        "Brass Ensemble (Auto-Split)",
        "French Horn",
        "Orchestral Trumpet",
        "Tenor Slide Trombone",
        "Orchestral Clarinet",
        "Concert Air-Jet Flute"
    }, 1);
    instBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff171d2a));
    instBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xfff97316));
    instBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfff5f0e1));
    addAndMakeVisible(instBox_);
    instAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, "instrument", instBox_);

    telemetryLabel_.setFont(juce::FontOptions(11.5f));
    telemetryLabel_.setColour(juce::Label::textColourId, juce::Colour(0xffcbd5e1));
    telemetryLabel_.setJustificationType(juce::Justification::centredRight);
    addAndMakeVisible(telemetryLabel_);

    addAndMakeVisible(phaseVis_);
    addAndMakeVisible(scopeVis_);

    initKnob(kBreath_,   "breathPressure", "Breath Press", "");
    initKnob(kLip_,      "lipTension",     "Lip / Reed", "");
    initKnob(kCuivre_,   "cuivreDrive",    "Cuivre Drive", "");
    initKnob(kEnsemble_, "ensembleSpread", "Ensemble", "");

    initKnob(kAttack_,   "attackSec",      "Attack", " s");
    initKnob(kRelease_,  "releaseSec",     "Release", " s");
    initKnob(kVibRate_,  "vibratoRate",    "Vib Rate", " Hz");
    initKnob(kVibDepth_, "vibratoDepth",   "Vib Depth", " st");

    initKnob(kFlare_,    "flareBright",    "Bell Flare", "");
    initKnob(kSlide_,    "slideGlideSec",  "Slide Glide", " s");
    initKnob(kRoomMix_,  "roomMix",        "Concert Hall", "");
    initKnob(kMaster_,   "masterGain",     "Master Gain", "");

    // MIDI Transport Bar
    auto styleBtn = [](juce::TextButton& b, juce::Colour bg)
    {
        b.setColour(juce::TextButton::buttonColourId, bg);
        b.setColour(juce::TextButton::textColourOffId, juce::Colour(0xfff8fafc));
    };

    styleBtn(loadMidiBtn_, juce::Colour(0xffb45309));
    loadMidiBtn_.onClick = [this]
    {
        fileChooser_ = std::make_unique<juce::FileChooser>(
            "Load MIDI File (.mid)",
            juce::File::getSpecialLocation(juce::File::userHomeDirectory),
            "*.mid;*.midi");
        juce::Component::SafePointer<PhysixBrassAudioProcessorEditor> safeThis(this);
        fileChooser_->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
            [safeThis](const juce::FileChooser& fc)
            {
                if (safeThis == nullptr)
                    return;
                const auto f = fc.getResult();
                if (f.existsAsFile() && safeThis->processor_.getMidiPlayer().loadFile(f))
                    safeThis->processor_.getMidiPlayer().play();
            });
    };
    addAndMakeVisible(loadMidiBtn_);

    styleBtn(playPauseBtn_, juce::Colour(0xff059669));
    playPauseBtn_.onClick = [this]
    {
        auto& mp = processor_.getMidiPlayer();
        if (mp.isPlaying()) mp.pause();
        else                mp.play();
    };
    addAndMakeVisible(playPauseBtn_);

    styleBtn(stopMidiBtn_, juce::Colour(0xff334155));
    stopMidiBtn_.onClick = [this] { processor_.getMidiPlayer().stop(); };
    addAndMakeVisible(stopMidiBtn_);

    loopMidiBtn_.setToggleState(processor_.getMidiPlayer().isLooping(), juce::dontSendNotification);
    loopMidiBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xffe2e8f0));
    loopMidiBtn_.onClick = [this] { processor_.getMidiPlayer().setLooping(loopMidiBtn_.getToggleState()); };
    addAndMakeVisible(loopMidiBtn_);

    seekSlider_.setSliderStyle(juce::Slider::LinearHorizontal);
    seekSlider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    seekSlider_.setRange(0.0, 1.0, 0.001);
    seekSlider_.setColour(juce::Slider::trackColourId, juce::Colour(0xfff97316));
    seekSlider_.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff1e293b));
    seekSlider_.setColour(juce::Slider::thumbColourId, juce::Colour(0xffeab308));
    seekSlider_.onDragStart = [this] { isSeeking_ = true; };
    seekSlider_.onDragEnd   = [this]
    {
        isSeeking_ = false;
        processor_.getMidiPlayer().seek(seekSlider_.getValue() * processor_.getMidiPlayer().getTotalLengthSec());
    };
    addAndMakeVisible(seekSlider_);

    timeLabel_.setFont(juce::FontOptions(11.0f));
    timeLabel_.setColour(juce::Label::textColourId, juce::Colour(0xff94a3b8));
    timeLabel_.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(timeLabel_);

    keyboard_.setAvailableRange(28, 96);
    keyboard_.setLowestVisibleKey(36);
    keyboard_.setKeyWidth(19.0f);
    addAndMakeVisible(keyboard_);

    setResizable(true, true);
    setResizeLimits(920, 650, 1500, 960);
    setOpaque(true);
    setSize(1060, 720);
    startTimerHz(30);
}

void PhysixBrassAudioProcessorEditor::initKnob(KnobControl& k, const juce::String& paramId, const juce::String& title, const juce::String& suffix)
{
    k.slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    k.slider.setTextBoxStyle(juce::Slider::TextBoxBelow, false, 64, 18);
    k.slider.setTextValueSuffix(suffix);
    k.slider.setColour(juce::Slider::rotarySliderFillColourId, juce::Colour(0xfff97316));
    k.slider.setColour(juce::Slider::rotarySliderOutlineColourId, juce::Colour(0xff273042));
    k.slider.setColour(juce::Slider::thumbColourId, juce::Colour(0xffeab308));
    k.slider.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xfff5f0e1));
    k.slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
    addAndMakeVisible(k.slider);

    k.label.setText(title, juce::dontSendNotification);
    k.label.setFont(juce::FontOptions(11.5f));
    k.label.setColour(juce::Label::textColourId, juce::Colour(0xffcbd5e1));
    k.label.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(k.label);

    k.attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.getAPVTS(), paramId, k.slider);
}

void PhysixBrassAudioProcessorEditor::paint(juce::Graphics& g)
{
    g.fillAll(juce::Colour(0xff0e1118));

    auto topBar = getLocalBounds().removeFromTop(62);
    g.setColour(juce::Colour(0xff131824));
    g.fillRect(topBar);
    g.setColour(juce::Colour(0xff273042));
    g.drawHorizontalLine(topBar.getBottom() - 1, 0.0f, static_cast<float>(getWidth()));

    g.setColour(juce::Colour(0xffeab308));
    g.setFont(juce::FontOptions(20.0f, juce::Font::bold));
    g.drawText("PHYSIX BRASS", 16, 8, 220, 26, juce::Justification::centredLeft);
    g.setColour(juce::Colour(0xff94a3b8));
    g.setFont(juce::FontOptions(11.0f));
    g.drawText("Aeroacoustic Brass & Woodwinds", 16, 34, 215, 18, juce::Justification::centredLeft);

    auto area = getLocalBounds().reduced(14);
    area.removeFromTop(62);
    area.removeFromBottom(92);
    area.removeFromBottom(8);

    auto midiBar = area.removeFromBottom(40);
    g.setColour(juce::Colour(0xff141923));
    g.fillRoundedRectangle(midiBar.toFloat(), 8.0f);
    g.setColour(juce::Colour(0xff273042));
    g.drawRoundedRectangle(midiBar.toFloat().reduced(0.5f), 8.0f, 1.0f);

    area.removeFromBottom(10);
    area.removeFromTop(192);

    const int gap = 10;
    const int cardW = (area.getWidth() - 2 * gap) / 3;
    const std::array<juce::String, 3> titles = {
        "LIP-REED & BREATH EXCITER",
        "ARTICULATION & VIBRATO",
        "WEBSTER HORN & CONCERT HALL"
    };
    for (int i = 0; i < 3; ++i)
    {
        auto card = juce::Rectangle<int>(area.getX() + i * (cardW + gap), area.getY(), cardW, area.getHeight());
        g.setColour(juce::Colour(0xff141923));
        g.fillRoundedRectangle(card.toFloat(), 8.0f);
        g.setColour(juce::Colour(0xff273042));
        g.drawRoundedRectangle(card.toFloat().reduced(0.5f), 8.0f, 1.0f);
        g.setColour(juce::Colour(0xfffde68a));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText(titles[static_cast<size_t>(i)], card.reduced(10, 8).removeFromTop(18), juce::Justification::centredLeft);
    }
}

void PhysixBrassAudioProcessorEditor::resized()
{
    auto bounds = getLocalBounds();
    auto topBar = bounds.removeFromTop(62).reduced(14, 10);
    topBar.removeFromLeft(225);
    presetBox_.setBounds(topBar.removeFromLeft(215).reduced(2, 5));
    topBar.removeFromLeft(8);
    instBox_.setBounds(topBar.removeFromLeft(210).reduced(2, 5));
    topBar.removeFromLeft(8);
    telemetryLabel_.setBounds(topBar);

    auto body = bounds.reduced(14, 8);
    keyboard_.setBounds(body.removeFromBottom(92));
    body.removeFromBottom(8);

    auto midiBar = body.removeFromBottom(40).reduced(8, 6);
    loadMidiBtn_.setBounds(midiBar.removeFromLeft(96));
    midiBar.removeFromLeft(6);
    playPauseBtn_.setBounds(midiBar.removeFromLeft(68));
    midiBar.removeFromLeft(6);
    stopMidiBtn_.setBounds(midiBar.removeFromLeft(58));
    midiBar.removeFromLeft(6);
    loopMidiBtn_.setBounds(midiBar.removeFromLeft(64));
    midiBar.removeFromLeft(8);
    timeLabel_.setBounds(midiBar.removeFromRight(84));
    midiBar.removeFromRight(6);
    seekSlider_.setBounds(midiBar);
    body.removeFromBottom(10);

    auto visArea = body.removeFromTop(180);
    const int halfW = (visArea.getWidth() - 10) / 2;
    phaseVis_.setBounds(visArea.removeFromLeft(halfW));
    visArea.removeFromLeft(10);
    scopeVis_.setBounds(visArea);
    body.removeFromTop(12);

    const int gap = 10;
    const int cardW = (body.getWidth() - 2 * gap) / 3;
    auto layoutGroup = [](juce::Rectangle<int> card, std::array<KnobControl*, 4> knobs)
    {
        auto inner = card.reduced(10, 8);
        inner.removeFromTop(22);
        const int cw = inner.getWidth() / 2;
        const int ch = inner.getHeight() / 2;
        for (int i = 0; i < 4; ++i)
        {
            auto cell = juce::Rectangle<int>(inner.getX() + (i % 2) * cw, inner.getY() + (i / 2) * ch, cw, ch).reduced(4, 2);
            knobs[static_cast<size_t>(i)]->label.setBounds(cell.removeFromTop(16));
            knobs[static_cast<size_t>(i)]->slider.setBounds(cell);
        }
    };

    layoutGroup({ body.getX(), body.getY(), cardW, body.getHeight() }, { &kBreath_, &kLip_, &kCuivre_, &kEnsemble_ });
    layoutGroup({ body.getX() + cardW + gap, body.getY(), cardW, body.getHeight() }, { &kAttack_, &kRelease_, &kVibRate_, &kVibDepth_ });
    layoutGroup({ body.getX() + 2 * (cardW + gap), body.getY(), cardW, body.getHeight() }, { &kFlare_, &kSlide_, &kRoomMix_, &kMaster_ });
}

void PhysixBrassAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;

    const auto t = processor_.getTelemetrySnapshot();
    phaseVis_.setTelemetry(t);
    scopeVis_.setTelemetry(t);

    const juce::String noteName = juce::MidiMessage::getMidiNoteName(t.lastMidiNote, true, true, 4);
    const juce::String info = "Voices: " + juce::String(t.activeVoices)
                            + " | " + noteName
                            + " | p=" + juce::String(t.borePressure, 2)
                            + " | y=" + juce::String(t.lipDisplacement, 2);
    if (telemetryLabel_.getText() != info)
        telemetryLabel_.setText(info, juce::dontSendNotification);

    auto& mp = processor_.getMidiPlayer();
    const bool playing = mp.isPlaying();
    if (!stateInit_ || playing != lastPlaying_)
    {
        lastPlaying_ = playing;
        stateInit_ = true;
        playPauseBtn_.setButtonText(playing ? "Pause" : "Play");
        playPauseBtn_.setColour(juce::TextButton::buttonColourId,
                                playing ? juce::Colour(0xffd97706) : juce::Colour(0xff059669));
    }
    const double pos = mp.getPlayheadSec(), total = mp.getTotalLengthSec();
    if (!isSeeking_ && total > 0.001)
    {
        const double norm = std::clamp(pos / total, 0.0, 1.0);
        if (std::abs(seekSlider_.getValue() - norm) > 1.0e-4)
            seekSlider_.setValue(norm, juce::dontSendNotification);
    }

    auto fmt = [](double s) -> juce::String
    {
        const int sec = std::max(0, static_cast<int>(std::floor(s)));
        return juce::String(sec / 60) + ":" + juce::String(sec % 60).paddedLeft('0', 2);
    };
    const juce::String timeStr = fmt(pos) + " / " + fmt(total);
    if (timeLabel_.getText() != timeStr)
        timeLabel_.setText(timeStr, juce::dontSendNotification);
}
