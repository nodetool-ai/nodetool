#include "PluckedEditor.h"

PhysixPluckedAudioProcessorEditor::PhysixPluckedAudioProcessorEditor(PhysixPluckedAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor_(p),
      keyboard_(p.getKeyboardState(), juce::MidiKeyboardComponent::horizontalKeyboard)
{
    auto& apvts = processor_.getAPVTS();

    for (int i = 0; i < processor_.getNumPrograms(); ++i)
        presetBox_.addItem(processor_.getProgramName(i), i + 1);
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff231b16));
    presetBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xffd97706));
    presetBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfffef3c7));
    presetBox_.onChange = [this]
    {
        const int idx = presetBox_.getSelectedId() - 1;
        if (idx >= 0)
            processor_.setCurrentProgram(idx);
    };
    addAndMakeVisible(presetBox_);

    instBox_.addItemList({
        "Steel Guitar (Dreadnought)",
        "Nylon Classical (Spanish)",
        "Concert Harp (Spruce)",
        "Harpsichord (Raven Quill)",
        "Slap Bass (Fret-Buzz)"
    }, 1);
    instBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff231b16));
    instBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xfffbbf24));
    instBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfff5ebe0));
    addAndMakeVisible(instBox_);
    instAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, "instrument", instBox_);

    palmMuteBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xfffef3c7));
    palmMuteBtn_.setColour(juce::ToggleButton::tickColourId, juce::Colour(0xfffbbf24));
    palmMuteBtn_.setColour(juce::ToggleButton::tickDisabledColourId, juce::Colour(0xff6b5748));
    addAndMakeVisible(palmMuteBtn_);
    palmMuteAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, "palmMute", palmMuteBtn_);

    telemetryLabel_.setFont(juce::FontOptions(11.5f));
    telemetryLabel_.setColour(juce::Label::textColourId, juce::Colour(0xffc7b5a5));
    telemetryLabel_.setJustificationType(juce::Justification::centredRight);
    addAndMakeVisible(telemetryLabel_);

    addAndMakeVisible(tensionVis_);
    addAndMakeVisible(scopeVis_);

    initKnob(kPluckPos_,    "pluckPosition",    "Pluck Pos", "");
    initKnob(kHardness_,    "plectrumHardness", "Pick / Flesh", "");
    initKnob(kTensionMod_,  "tensionMod",       "Tension Glide", "");
    initKnob(kFretBuzz_,    "fretBuzz",         "Fret Buzz", "");

    initKnob(kBright_,      "stringBright",     "Brightness", "");
    initKnob(kDecay_,       "decayScale",       "Sustain", "");
    initKnob(kStiffness_,   "stiffness",        "Stiffness B", "");
    initKnob(kSympathetic_, "sympatheticMix",   "Sympathetic", "");

    initKnob(kBodyMix_,     "bodyMix",          "Soundboard", "");
    initKnob(kBodySize_,    "bodySize",         "Body Size", "x");
    initKnob(kRoomMix_,     "roomMix",          "Room FDN", "");
    initKnob(kMaster_,      "masterGain",       "Master Gain", "");

    // MIDI Transport Bar
    auto styleBtn = [](juce::TextButton& b, juce::Colour bg)
    {
        b.setColour(juce::TextButton::buttonColourId, bg);
        b.setColour(juce::TextButton::textColourOffId, juce::Colour(0xfffef9f0));
    };

    styleBtn(loadMidiBtn_, juce::Colour(0xffb45309));
    loadMidiBtn_.onClick = [this]
    {
        fileChooser_ = std::make_unique<juce::FileChooser>(
            "Load MIDI File (.mid)",
            juce::File::getSpecialLocation(juce::File::userHomeDirectory),
            "*.mid;*.midi");
        juce::Component::SafePointer<PhysixPluckedAudioProcessorEditor> safeThis(this);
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

    styleBtn(playPauseBtn_, juce::Colour(0xff0284c7));
    playPauseBtn_.onClick = [this]
    {
        auto& mp = processor_.getMidiPlayer();
        if (mp.isPlaying()) mp.pause();
        else                mp.play();
    };
    addAndMakeVisible(playPauseBtn_);

    styleBtn(stopMidiBtn_, juce::Colour(0xff3b2d23));
    stopMidiBtn_.onClick = [this] { processor_.getMidiPlayer().stop(); };
    addAndMakeVisible(stopMidiBtn_);

    loopMidiBtn_.setToggleState(processor_.getMidiPlayer().isLooping(), juce::dontSendNotification);
    loopMidiBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xffe7ddd3));
    loopMidiBtn_.onClick = [this] { processor_.getMidiPlayer().setLooping(loopMidiBtn_.getToggleState()); };
    addAndMakeVisible(loopMidiBtn_);

    seekSlider_.setSliderStyle(juce::Slider::LinearHorizontal);
    seekSlider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    seekSlider_.setRange(0.0, 1.0, 0.001);
    seekSlider_.setColour(juce::Slider::trackColourId, juce::Colour(0xffd97706));
    seekSlider_.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff29201a));
    seekSlider_.setColour(juce::Slider::thumbColourId, juce::Colour(0xfffbbf24));
    seekSlider_.onDragStart = [this] { isSeeking_ = true; };
    seekSlider_.onDragEnd   = [this]
    {
        isSeeking_ = false;
        processor_.getMidiPlayer().seek(seekSlider_.getValue() * processor_.getMidiPlayer().getTotalLengthSec());
    };
    addAndMakeVisible(seekSlider_);

    timeLabel_.setFont(juce::FontOptions(11.0f));
    timeLabel_.setColour(juce::Label::textColourId, juce::Colour(0xffc7b5a5));
    timeLabel_.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(timeLabel_);

    keyboard_.setAvailableRange(28, 96);
    keyboard_.setLowestVisibleKey(40);
    keyboard_.setKeyWidth(19.0f);
    addAndMakeVisible(keyboard_);

    setResizable(true, true);
    setResizeLimits(920, 650, 1500, 960);
    setOpaque(true);
    setSize(1060, 720);
    startTimerHz(30);
}

void PhysixPluckedAudioProcessorEditor::initKnob(KnobControl& k, const juce::String& paramId, const juce::String& title, const juce::String& suffix)
{
    k.slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    k.slider.setTextBoxStyle(juce::Slider::TextBoxBelow, false, 64, 18);
    k.slider.setTextValueSuffix(suffix);
    k.slider.setColour(juce::Slider::rotarySliderFillColourId, juce::Colour(0xffd97706));
    k.slider.setColour(juce::Slider::rotarySliderOutlineColourId, juce::Colour(0xff3b2d23));
    k.slider.setColour(juce::Slider::thumbColourId, juce::Colour(0xfffbbf24));
    k.slider.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xfffef3c7));
    k.slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
    addAndMakeVisible(k.slider);

    k.label.setText(title, juce::dontSendNotification);
    k.label.setFont(juce::FontOptions(11.5f));
    k.label.setColour(juce::Label::textColourId, juce::Colour(0xffccb8a6));
    k.label.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(k.label);

    k.attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.getAPVTS(), paramId, k.slider);
}

void PhysixPluckedAudioProcessorEditor::paint(juce::Graphics& g)
{
    g.fillAll(juce::Colour(0xff120f0d));

    auto topBar = getLocalBounds().removeFromTop(62);
    g.setColour(juce::Colour(0xff1a1512));
    g.fillRect(topBar);
    g.setColour(juce::Colour(0xff3b2d23));
    g.drawHorizontalLine(topBar.getBottom() - 1, 0.0f, static_cast<float>(getWidth()));

    g.setColour(juce::Colour(0xfffef3c7));
    g.setFont(juce::FontOptions(20.0f, juce::Font::bold));
    g.drawText("PHYSIX PLUCKED", 16, 8, 220, 26, juce::Justification::centredLeft);
    g.setColour(juce::Colour(0xffb8a391));
    g.setFont(juce::FontOptions(11.0f));
    g.drawText("Guitar, Harp & Harpsichord", 16, 34, 215, 18, juce::Justification::centredLeft);

    auto area = getLocalBounds().reduced(14);
    area.removeFromTop(62);
    area.removeFromBottom(92);
    area.removeFromBottom(8);

    auto midiBar = area.removeFromBottom(40);
    g.setColour(juce::Colour(0xff1a1512));
    g.fillRoundedRectangle(midiBar.toFloat(), 8.0f);
    g.setColour(juce::Colour(0xff3b2d23));
    g.drawRoundedRectangle(midiBar.toFloat().reduced(0.5f), 8.0f, 1.0f);

    area.removeFromBottom(10);
    area.removeFromTop(192);

    const int gap = 10;
    const int cardW = (area.getWidth() - 2 * gap) / 3;
    const std::array<juce::String, 3> titles = {
        "PLECTRUM & NONLINEARITIES",
        "STRING PHYSICS & COUPLING",
        "SOUNDBOARD CORPUS & ROOM"
    };
    for (int i = 0; i < 3; ++i)
    {
        auto card = juce::Rectangle<int>(area.getX() + i * (cardW + gap), area.getY(), cardW, area.getHeight());
        g.setColour(juce::Colour(0xff1a1512));
        g.fillRoundedRectangle(card.toFloat(), 8.0f);
        g.setColour(juce::Colour(0xff3b2d23));
        g.drawRoundedRectangle(card.toFloat().reduced(0.5f), 8.0f, 1.0f);
        g.setColour(juce::Colour(0xfffbbf24));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText(titles[static_cast<size_t>(i)], card.reduced(10, 8).removeFromTop(18), juce::Justification::centredLeft);
    }
}

void PhysixPluckedAudioProcessorEditor::resized()
{
    auto bounds = getLocalBounds();
    auto topBar = bounds.removeFromTop(62).reduced(14, 10);
    topBar.removeFromLeft(225);
    presetBox_.setBounds(topBar.removeFromLeft(195).reduced(2, 5));
    topBar.removeFromLeft(6);
    instBox_.setBounds(topBar.removeFromLeft(185).reduced(2, 5));
    topBar.removeFromLeft(8);
    palmMuteBtn_.setBounds(topBar.removeFromLeft(96).reduced(2, 5));
    topBar.removeFromLeft(6);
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
    tensionVis_.setBounds(visArea.removeFromLeft(halfW));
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

    layoutGroup({ body.getX(), body.getY(), cardW, body.getHeight() }, { &kPluckPos_, &kHardness_, &kTensionMod_, &kFretBuzz_ });
    layoutGroup({ body.getX() + cardW + gap, body.getY(), cardW, body.getHeight() }, { &kBright_, &kDecay_, &kStiffness_, &kSympathetic_ });
    layoutGroup({ body.getX() + 2 * (cardW + gap), body.getY(), cardW, body.getHeight() }, { &kBodyMix_, &kBodySize_, &kRoomMix_, &kMaster_ });
}

void PhysixPluckedAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;

    const auto t = processor_.getTelemetrySnapshot();
    tensionVis_.setTelemetry(t);
    scopeVis_.setTelemetry(t);

    const juce::String noteName = juce::MidiMessage::getMidiNoteName(t.lastMidiNote, true, true, 4);
    const juce::String info = "Voices: " + juce::String(t.activeVoices) + " | " + noteName
                            + " | +" + juce::String(t.tensionGlideCents, 1) + "ct";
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
                                playing ? juce::Colour(0xffd97706) : juce::Colour(0xff0284c7));
    }
    const double pos = mp.getPlayheadSec();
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
