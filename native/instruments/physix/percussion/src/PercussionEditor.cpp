#include "PercussionEditor.h"

PhysixPercussionAudioProcessorEditor::PhysixPercussionAudioProcessorEditor(PhysixPercussionAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor_(p),
      keyboard_(p.getKeyboardState(), juce::MidiKeyboardComponent::horizontalKeyboard)
{
    auto& apvts = processor_.getAPVTS();

    for (int i = 0; i < processor_.getNumPrograms(); ++i)
        presetBox_.addItem(processor_.getProgramName(i), i + 1);
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff152125));
    presetBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xfff59e0b));
    presetBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfffef3c7));
    presetBox_.onChange = [this]
    {
        const int idx = presetBox_.getSelectedId() - 1;
        if (idx >= 0)
            processor_.setCurrentProgram(idx);
    };
    addAndMakeVisible(presetBox_);

    geometryBox_.addItemList({
        "Marimba Bar (Euler-Bernoulli)",
        "Vibraphone Bar (Motor + Tube)",
        "Timpani Membrane (Bessel + Kettle)",
        "Tam-Tam Plate (Foppl-von Karman)",
        "Snare Drum (Bessel + Wire Bed)",
        "Tubular Bell (Cylindrical Shell)"
    }, 1);
    geometryBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff152125));
    geometryBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xff14b8a6));
    geometryBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xffecfeff));
    addAndMakeVisible(geometryBox_);
    geometryAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        apvts, "geometry", geometryBox_);

    telemetryLabel_.setFont(juce::FontOptions(11.5f));
    telemetryLabel_.setColour(juce::Label::textColourId, juce::Colour(0xff8faab0));
    telemetryLabel_.setJustificationType(juce::Justification::centredRight);
    addAndMakeVisible(telemetryLabel_);

    addAndMakeVisible(spectrumVis_);
    addAndMakeVisible(scopeVis_);

    initKnob(kHardness_,   "malletHardness", "Hardness",   "");
    initKnob(kNonlinP_,    "malletNonlin",   "Hertz Exp p","");
    initKnob(kStrikePos_,  "strikePosition", "Strike Pos", "");
    initKnob(kMalletMass_, "malletMass",     "Mallet Mass","");

    initKnob(kVonKarman_,  "nonlinTension",  "von Karman", "");
    initKnob(kModalWarp_,  "inharmonicWarp", "Modal Warp", "");
    initKnob(kDamping_,    "damping",        "Damping",    "");
    initKnob(kSnareWire_,  "snareWireMix",   "Snare Wires","");

    initKnob(kResonator_,  "resonatorMix",   "Resonator",  "");
    initKnob(kMotorRate_,  "motorRate",      "Vibe Motor", " Hz");
    initKnob(kRoomMix_,    "roomMix",        "Concert Hall","");
    initKnob(kMaster_,     "masterGain",     "Master Gain","");

    // MIDI Transport Bar
    auto styleBtn = [](juce::TextButton& btn, juce::Colour bg)
    {
        btn.setColour(juce::TextButton::buttonColourId, bg);
        btn.setColour(juce::TextButton::textColourOffId, juce::Colour(0xfff8fafc));
    };

    styleBtn(loadMidiBtn_, juce::Colour(0xff0f766e));
    loadMidiBtn_.onClick = [this]
    {
        fileChooser_ = std::make_unique<juce::FileChooser>(
            "Load MIDI File (.mid)",
            juce::File::getSpecialLocation(juce::File::userHomeDirectory),
            "*.mid;*.midi");
        juce::Component::SafePointer<PhysixPercussionAudioProcessorEditor> safeThis(this);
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

    styleBtn(stopMidiBtn_, juce::Colour(0xff26393f));
    stopMidiBtn_.onClick = [this] { processor_.getMidiPlayer().stop(); };
    addAndMakeVisible(stopMidiBtn_);

    loopMidiBtn_.setToggleState(processor_.getMidiPlayer().isLooping(), juce::dontSendNotification);
    loopMidiBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xffc9e2e6));
    loopMidiBtn_.onClick = [this] { processor_.getMidiPlayer().setLooping(loopMidiBtn_.getToggleState()); };
    addAndMakeVisible(loopMidiBtn_);

    seekSlider_.setSliderStyle(juce::Slider::LinearHorizontal);
    seekSlider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    seekSlider_.setRange(0.0, 1.0, 0.001);
    seekSlider_.setColour(juce::Slider::trackColourId, juce::Colour(0xff14b8a6));
    seekSlider_.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff1a2a2f));
    seekSlider_.setColour(juce::Slider::thumbColourId, juce::Colour(0xfff59e0b));
    seekSlider_.onDragStart = [this] { isSeeking_ = true; };
    seekSlider_.onDragEnd   = [this]
    {
        isSeeking_ = false;
        processor_.getMidiPlayer().seek(seekSlider_.getValue() * processor_.getMidiPlayer().getTotalLengthSec());
    };
    addAndMakeVisible(seekSlider_);

    timeLabel_.setFont(juce::FontOptions(11.0f));
    timeLabel_.setColour(juce::Label::textColourId, juce::Colour(0xff8faab0));
    timeLabel_.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(timeLabel_);

    keyboard_.setAvailableRange(24, 96);
    keyboard_.setLowestVisibleKey(36);
    keyboard_.setKeyWidth(19.0f);
    addAndMakeVisible(keyboard_);

    setResizable(true, true);
    setResizeLimits(920, 650, 1500, 960);
    setOpaque(true);
    setSize(1060, 720);
    startTimerHz(30);
}

void PhysixPercussionAudioProcessorEditor::initKnob(KnobControl& k, const juce::String& paramId,
                                                    const juce::String& title, const juce::String& suffix)
{
    k.slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    k.slider.setTextBoxStyle(juce::Slider::TextBoxBelow, false, 64, 18);
    k.slider.setTextValueSuffix(suffix);
    k.slider.setColour(juce::Slider::rotarySliderFillColourId, juce::Colour(0xff14b8a6));
    k.slider.setColour(juce::Slider::rotarySliderOutlineColourId, juce::Colour(0xff1f3237));
    k.slider.setColour(juce::Slider::thumbColourId, juce::Colour(0xfff59e0b));
    k.slider.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xffecfeff));
    k.slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
    addAndMakeVisible(k.slider);

    k.label.setText(title, juce::dontSendNotification);
    k.label.setFont(juce::FontOptions(11.5f));
    k.label.setColour(juce::Label::textColourId, juce::Colour(0xff9bb9c0));
    k.label.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(k.label);

    k.attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.getAPVTS(), paramId, k.slider);
}

void PhysixPercussionAudioProcessorEditor::paint(juce::Graphics& g)
{
    g.fillAll(juce::Colour(0xff0c1214));

    auto topBar = getLocalBounds().removeFromTop(62);
    g.setColour(juce::Colour(0xff111a1d));
    g.fillRect(topBar);
    g.setColour(juce::Colour(0xff1f3237));
    g.drawHorizontalLine(topBar.getBottom() - 1, 0.0f, static_cast<float>(getWidth()));

    g.setColour(juce::Colour(0xffecfeff));
    g.setFont(juce::FontOptions(19.5f, juce::Font::bold));
    g.drawText("PHYSIX PERCUSSION", 16, 8, 240, 26, juce::Justification::centredLeft);
    g.setColour(juce::Colour(0xff14b8a6));
    g.setFont(juce::FontOptions(11.0f));
    g.drawText("2D Nonlinear Plates, Membranes & Bars", 16, 34, 245, 18, juce::Justification::centredLeft);

    auto area = getLocalBounds().reduced(14);
    area.removeFromTop(62);
    area.removeFromBottom(92);
    area.removeFromBottom(8);

    auto midiBar = area.removeFromBottom(40);
    g.setColour(juce::Colour(0xff121b1e));
    g.fillRoundedRectangle(midiBar.toFloat(), 8.0f);
    g.setColour(juce::Colour(0xff1f3237));
    g.drawRoundedRectangle(midiBar.toFloat().reduced(0.5f), 8.0f, 1.0f);

    area.removeFromBottom(10);
    area.removeFromTop(192);

    const int gap = 10;
    const int cardW = (area.getWidth() - 2 * gap) / 3;
    const std::array<juce::String, 3> titles = {
        "HERTZIAN MALLET & STRIKE",
        "NONLINEAR MODAL PHYSICS",
        "RESONATOR & CONCERT HALL"
    };
    for (int i = 0; i < 3; ++i)
    {
        auto card = juce::Rectangle<int>(area.getX() + i * (cardW + gap), area.getY(), cardW, area.getHeight());
        g.setColour(juce::Colour(0xff121b1e));
        g.fillRoundedRectangle(card.toFloat(), 8.0f);
        g.setColour(juce::Colour(0xff1f3237));
        g.drawRoundedRectangle(card.toFloat().reduced(0.5f), 8.0f, 1.0f);
        g.setColour(juce::Colour(0xffccfbf1));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText(titles[static_cast<size_t>(i)], card.reduced(10, 8).removeFromTop(18), juce::Justification::centredLeft);
    }
}

void PhysixPercussionAudioProcessorEditor::resized()
{
    auto bounds = getLocalBounds();
    auto topBar = bounds.removeFromTop(62).reduced(14, 10);
    topBar.removeFromLeft(252);
    presetBox_.setBounds(topBar.removeFromLeft(205).reduced(2, 5));
    topBar.removeFromLeft(8);
    geometryBox_.setBounds(topBar.removeFromLeft(235).reduced(2, 5));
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
    spectrumVis_.setBounds(visArea.removeFromLeft(halfW));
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

    layoutGroup({ body.getX(), body.getY(), cardW, body.getHeight() },
                { &kHardness_, &kNonlinP_, &kStrikePos_, &kMalletMass_ });
    layoutGroup({ body.getX() + cardW + gap, body.getY(), cardW, body.getHeight() },
                { &kVonKarman_, &kModalWarp_, &kDamping_, &kSnareWire_ });
    layoutGroup({ body.getX() + 2 * (cardW + gap), body.getY(), cardW, body.getHeight() },
                { &kResonator_, &kMotorRate_, &kRoomMix_, &kMaster_ });
}

void PhysixPercussionAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;

    const auto t = processor_.getTelemetrySnapshot();
    spectrumVis_.setTelemetry(t);
    scopeVis_.setTelemetry(t);

    const juce::String noteName = juce::MidiMessage::getMidiNoteName(t.lastMidiNote, true, true, 4);
    const juce::String info = "Voices: " + juce::String(t.activeVoices) + " | " + noteName
                            + " | Glide: " + juce::String(t.pitchGlideCents, 1) + " ct";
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

    const double pos   = mp.getPlayheadSec();
    const double total = mp.getTotalLengthSec();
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
