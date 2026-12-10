#include "PluginEditor.h"

PhysixPianoAudioProcessorEditor::PhysixPianoAudioProcessorEditor(PhysixPianoAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor_(p),
      keyboard_(p.getKeyboardState(), juce::MidiKeyboardComponent::horizontalKeyboard)
{
    auto& apvts = processor_.getAPVTS();

    // Factory Preset selector
    for (int i = 0; i < processor_.getNumPrograms(); ++i)
        presetBox_.addItem(processor_.getProgramName(i), i + 1);
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff1c2330));
    presetBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xfff59e0b));
    presetBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfffef3c7));
    presetBox_.onChange = [this]
    {
        const int idx = presetBox_.getSelectedId() - 1;
        if (idx >= 0)
            processor_.setCurrentProgram(idx);
    };
    addAndMakeVisible(presetBox_);

    // Paradigm selector
    paradigmBox_.addItemList(
        {
            "Waveguide (Bidirectional)",
            "Modal (TPT-SVF)",
            "FDTD (Stiff PDE)",
            "Hybrid (Hammer+String+Board)",
            "Commuted (IR -> Waveguide)"
        }, 1);
    paradigmBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff1c2330));
    paradigmBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xff3b82f6));
    paradigmBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xfff1f5f9));
    addAndMakeVisible(paradigmBox_);
    paradigmAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        apvts, "paradigm", paradigmBox_);

    // Waveguide interpolation selector
    interpBox_.addItemList({ "WG: Lagrange 4th", "WG: Thiran Allpass" }, 1);
    interpBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff1c2330));
    interpBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xff334155));
    interpBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xffcbd5e1));
    addAndMakeVisible(interpBox_);
    interpAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        apvts, "wgInterp", interpBox_);

    oversampleBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xffcbd5e1));
    oversampleBtn_.setColour(juce::ToggleButton::tickColourId, juce::Colour(0xff34d399));
    addAndMakeVisible(oversampleBtn_);
    oversampleAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        apvts, "fdtdOversample", oversampleBtn_);

    sustainBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xfffbbf24));
    sustainBtn_.setColour(juce::ToggleButton::tickColourId, juce::Colour(0xfffbbf24));
    addAndMakeVisible(sustainBtn_);
    sustainAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        apvts, "sustain", sustainBtn_);

    irEnableBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xff38bdf8));
    irEnableBtn_.setColour(juce::ToggleButton::tickColourId, juce::Colour(0xff38bdf8));
    addAndMakeVisible(irEnableBtn_);
    irEnableAttach_ = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        apvts, "irEnabled", irEnableBtn_);

    loadIrBtn_.setColour(juce::TextButton::buttonColourId, juce::Colour(0xff1e293b));
    loadIrBtn_.setColour(juce::TextButton::textColourOffId, juce::Colour(0xffcbd5e1));
    loadIrBtn_.onClick = [this]
    {
        irFileChooser_ = std::make_unique<juce::FileChooser>(
            "Load Soundboard / Room Impulse Response (.wav, .aif)",
            juce::File::getSpecialLocation(juce::File::userDocumentsDirectory),
            "*.wav;*.aif;*.aiff;*.flac");

        auto flags = juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles;
        juce::Component::SafePointer<PhysixPianoAudioProcessorEditor> safeThis(this);
        irFileChooser_->launchAsync(flags, [safeThis](const juce::FileChooser& fc)
        {
            if (safeThis == nullptr)
                return;
            const auto file = fc.getResult();
            if (file.existsAsFile())
                safeThis->processor_.loadCustomIR(file);
        });
    };
    addAndMakeVisible(loadIrBtn_);

    telemetryLabel_.setFont(juce::FontOptions(11.5f));
    telemetryLabel_.setColour(juce::Label::textColourId, juce::Colour(0xff94a3b8));
    telemetryLabel_.setJustificationType(juce::Justification::centredRight);
    addAndMakeVisible(telemetryLabel_);

    addAndMakeVisible(dispersionVis_);
    addAndMakeVisible(stringVis_);

    // Group 1: Hunt-Crossley Hammer
    initKnob(kHammerStiffness_, "hammerStiffness", "Stiffness K", "x");
    initKnob(kHammerNonlin_,    "hammerNonlin",    "Hertz Exp p", "");
    initKnob(kHammerHyst_,      "hammerHyst",      "Hysteresis a", "");
    initKnob(kStrikePos_,       "strikePos",       "Strike Pos x_h", "");

    // Group 2: String Continuum
    initKnob(kInharmonicity_, "inharmonicity", "Inharmonic B", "x");
    initKnob(kAirDamping_,    "airDamping",    "Air Damp s0", "x");
    initKnob(kViscoLoss_,     "viscoLoss",     "Viscoelastic s1", "x");
    initKnob(kUnisonDetune_,  "unisonDetune",  "Unison Detune", " c");

    // Group 3: Soundboard & Master
    initKnob(kBoardMix_,    "boardMix",    "Board Mix", "");
    initKnob(kBoardDecay_,  "boardDecay",  "Board Decay", "x");
    initKnob(kSympathetic_, "sympathetic", "Sympathetic", "");
    initKnob(kMasterGain_,  "masterGain",  "Master Gain", "");

    // MIDI Player Transport Bar
    auto styleButton = [](juce::TextButton& b, juce::Colour bg)
    {
        b.setColour(juce::TextButton::buttonColourId, bg);
        b.setColour(juce::TextButton::textColourOffId, juce::Colour(0xfff1f5f9));
    };

    styleButton(loadMidiBtn_, juce::Colour(0xff2563eb));
    loadMidiBtn_.onClick = [this]
    {
        fileChooser_ = std::make_unique<juce::FileChooser>(
            "Select a Standard MIDI File (.mid)",
            juce::File::getSpecialLocation(juce::File::userHomeDirectory),
            "*.mid;*.midi");

        auto flags = juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles;
        juce::Component::SafePointer<PhysixPianoAudioProcessorEditor> safeThis(this);
        fileChooser_->launchAsync(flags, [safeThis](const juce::FileChooser& fc)
        {
            if (safeThis == nullptr)
                return;
            const auto file = fc.getResult();
            if (file.existsAsFile())
            {
                if (safeThis->processor_.getMidiPlayer().loadFile(file))
                {
                    if (safeThis->demoBox_.getNumItems() < 4)
                        safeThis->demoBox_.addItem(file.getFileNameWithoutExtension(), 4);
                    else
                        safeThis->demoBox_.changeItemText(4, file.getFileNameWithoutExtension());
                    safeThis->demoBox_.setSelectedId(4, juce::dontSendNotification);
                    safeThis->processor_.getMidiPlayer().play();
                }
            }
        });
    };
    addAndMakeVisible(loadMidiBtn_);

    demoBox_.addItemList({
        "Demo: Prelude Arpeggio (C Maj)",
        "Demo: Nocturne Sketch (Eb Maj)",
        "Demo: Dynamic Etude (Bass-Treble)"
    }, 1);
    demoBox_.setSelectedId(1, juce::dontSendNotification);
    demoBox_.setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff1c2330));
    demoBox_.setColour(juce::ComboBox::outlineColourId, juce::Colour(0xff334155));
    demoBox_.setColour(juce::ComboBox::textColourId, juce::Colour(0xffe2e8f0));
    demoBox_.onChange = [this]
    {
        const int id = demoBox_.getSelectedId();
        if (id >= 1 && id <= 3)
        {
            const bool wasPlaying = processor_.getMidiPlayer().isPlaying();
            processor_.getMidiPlayer().loadBuiltInDemo(
                static_cast<physix::MidiFilePlayer::BuiltInDemo>(id - 1));
            if (wasPlaying)
                processor_.getMidiPlayer().play();
        }
    };
    addAndMakeVisible(demoBox_);

    styleButton(playPauseBtn_, juce::Colour(0xff059669));
    playPauseBtn_.onClick = [this]
    {
        auto& mp = processor_.getMidiPlayer();
        if (mp.isPlaying())
            mp.pause();
        else
            mp.play();
    };
    addAndMakeVisible(playPauseBtn_);

    styleButton(stopMidiBtn_, juce::Colour(0xff334155));
    stopMidiBtn_.onClick = [this]
    {
        processor_.getMidiPlayer().stop();
    };
    addAndMakeVisible(stopMidiBtn_);

    loopMidiBtn_.setToggleState(processor_.getMidiPlayer().isLooping(), juce::dontSendNotification);
    loopMidiBtn_.setColour(juce::ToggleButton::textColourId, juce::Colour(0xffcbd5e1));
    loopMidiBtn_.setColour(juce::ToggleButton::tickColourId, juce::Colour(0xff38bdf8));
    loopMidiBtn_.onClick = [this]
    {
        processor_.getMidiPlayer().setLooping(loopMidiBtn_.getToggleState());
    };
    addAndMakeVisible(loopMidiBtn_);

    seekSlider_.setSliderStyle(juce::Slider::LinearHorizontal);
    seekSlider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    seekSlider_.setRange(0.0, 1.0, 0.001);
    seekSlider_.setColour(juce::Slider::trackColourId, juce::Colour(0xff38bdf8));
    seekSlider_.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff1e293b));
    seekSlider_.setColour(juce::Slider::thumbColourId, juce::Colour(0xfffbbf24));
    seekSlider_.onDragStart = [this] { isSeeking_ = true; };
    seekSlider_.onDragEnd   = [this]
    {
        isSeeking_ = false;
        const double total = processor_.getMidiPlayer().getTotalLengthSec();
        processor_.getMidiPlayer().seek(seekSlider_.getValue() * total);
    };
    addAndMakeVisible(seekSlider_);

    timeLabel_.setFont(juce::FontOptions(11.0f));
    timeLabel_.setColour(juce::Label::textColourId, juce::Colour(0xff94a3b8));
    timeLabel_.setJustificationType(juce::Justification::centred);
    timeLabel_.setText("0:00 / 0:00", juce::dontSendNotification);
    addAndMakeVisible(timeLabel_);

    speedLabel_.setText("Speed", juce::dontSendNotification);
    speedLabel_.setFont(juce::FontOptions(11.0f));
    speedLabel_.setColour(juce::Label::textColourId, juce::Colour(0xff94a3b8));
    speedLabel_.setJustificationType(juce::Justification::centredRight);
    addAndMakeVisible(speedLabel_);

    speedSlider_.setSliderStyle(juce::Slider::LinearHorizontal);
    speedSlider_.setTextBoxStyle(juce::Slider::TextBoxRight, false, 44, 18);
    speedSlider_.setRange(0.5, 1.75, 0.05);
    speedSlider_.setValue(1.0, juce::dontSendNotification);
    speedSlider_.setTextValueSuffix("x");
    speedSlider_.setColour(juce::Slider::trackColourId, juce::Colour(0xff34d399));
    speedSlider_.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff1e293b));
    speedSlider_.setColour(juce::Slider::thumbColourId, juce::Colour(0xffe2e8f0));
    speedSlider_.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xffcbd5e1));
    speedSlider_.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
    speedSlider_.onValueChange = [this]
    {
        processor_.getMidiPlayer().setTempoScale(speedSlider_.getValue());
    };
    addAndMakeVisible(speedSlider_);

    // Keyboard
    keyboard_.setAvailableRange(21, 108);
    keyboard_.setLowestVisibleKey(36);
    keyboard_.setKeyWidth(19.0f);
    addAndMakeVisible(keyboard_);

    setResizable(true, true);
    setResizeLimits(940, 660, 1500, 980);
    setOpaque(true);
    setSize(1080, 748);

    startTimerHz(30);
}

void PhysixPianoAudioProcessorEditor::initKnob(KnobControl& k,
                                               const juce::String& paramId,
                                               const juce::String& title,
                                               const juce::String& suffix)
{
    k.slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    k.slider.setTextBoxStyle(juce::Slider::TextBoxBelow, false, 64, 18);
    k.slider.setTextValueSuffix(suffix);
    k.slider.setColour(juce::Slider::rotarySliderFillColourId, juce::Colour(0xff38bdf8));
    k.slider.setColour(juce::Slider::rotarySliderOutlineColourId, juce::Colour(0xff2a3242));
    k.slider.setColour(juce::Slider::thumbColourId, juce::Colour(0xfffbbf24));
    k.slider.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xffe2e8f0));
    k.slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
    addAndMakeVisible(k.slider);

    k.label.setText(title, juce::dontSendNotification);
    k.label.setFont(juce::FontOptions(11.5f));
    k.label.setColour(juce::Label::textColourId, juce::Colour(0xff94a3b8));
    k.label.setJustificationType(juce::Justification::centred);
    addAndMakeVisible(k.label);

    k.attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.getAPVTS(), paramId, k.slider);
}

void PhysixPianoAudioProcessorEditor::paint(juce::Graphics& g)
{
    g.fillAll(juce::Colour(0xff0d1117));

    // Top bar background
    auto topBar = getLocalBounds().removeFromTop(62);
    g.setColour(juce::Colour(0xff131922));
    g.fillRect(topBar);
    g.setColour(juce::Colour(0xff232c3b));
    g.drawHorizontalLine(topBar.getBottom() - 1, 0.0f, static_cast<float>(getWidth()));

    // Title
    g.setColour(juce::Colour(0xfff8fafc));
    g.setFont(juce::FontOptions(20.0f, juce::Font::bold));
    g.drawText("PHYSIX PIANO", 16, 8, 220, 26, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xff64748b));
    g.setFont(juce::FontOptions(11.0f));
    g.drawText("Continuum Physical Modeling", 16, 34, 215, 18, juce::Justification::centredLeft);

    // Draw panel cards behind the 3 knob groups + MIDI transport bar
    auto area = getLocalBounds().reduced(14);
    area.removeFromTop(62);
    area.removeFromBottom(92); // keyboard
    area.removeFromBottom(8);

    auto midiBar = area.removeFromBottom(42);
    g.setColour(juce::Colour(0xff141820));
    g.fillRoundedRectangle(midiBar.toFloat(), 8.0f);
    g.setColour(juce::Colour(0xff263042));
    g.drawRoundedRectangle(midiBar.toFloat().reduced(0.5f), 8.0f, 1.0f);

    area.removeFromBottom(10);
    area.removeFromTop(196);    // visualizers + gap

    const int gap = 10;
    const int cardW = (area.getWidth() - 2 * gap) / 3;
    const std::array<juce::String, 3> titles = {
        "HUNT-CROSSLEY HAMMER (NEWTON-RAPHSON)",
        "STIFF STRING CONTINUUM",
        "MODAL SOUNDBOARD & PEDALS"
    };

    for (int i = 0; i < 3; ++i)
    {
        auto card = juce::Rectangle<int>(area.getX() + i * (cardW + gap), area.getY(), cardW, area.getHeight());
        g.setColour(juce::Colour(0xff141820));
        g.fillRoundedRectangle(card.toFloat(), 8.0f);
        g.setColour(juce::Colour(0xff263042));
        g.drawRoundedRectangle(card.toFloat().reduced(0.5f), 8.0f, 1.0f);

        g.setColour(juce::Colour(0xffcbd5e1));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText(titles[static_cast<size_t>(i)], card.reduced(10, 8).removeFromTop(18),
                   juce::Justification::centredLeft);
    }
}

void PhysixPianoAudioProcessorEditor::resized()
{
    auto bounds = getLocalBounds();

    // Header bar
    auto topBar = bounds.removeFromTop(62).reduced(14, 10);
    topBar.removeFromLeft(225); // title area
    presetBox_.setBounds(topBar.removeFromLeft(190).reduced(2, 5));
    topBar.removeFromLeft(6);
    paradigmBox_.setBounds(topBar.removeFromLeft(210).reduced(2, 5));
    topBar.removeFromLeft(6);
    interpBox_.setBounds(topBar.removeFromLeft(138).reduced(2, 5));
    topBar.removeFromLeft(6);
    telemetryLabel_.setBounds(topBar);

    auto body = bounds.reduced(14, 8);

    // Bottom MIDI keyboard
    keyboard_.setBounds(body.removeFromBottom(92));
    body.removeFromBottom(8);

    // MIDI Player Transport Bar
    auto midiBar = body.removeFromBottom(42).reduced(8, 7);
    loadMidiBtn_.setBounds(midiBar.removeFromLeft(94));
    midiBar.removeFromLeft(6);
    demoBox_.setBounds(midiBar.removeFromLeft(225));
    midiBar.removeFromLeft(8);
    playPauseBtn_.setBounds(midiBar.removeFromLeft(66));
    midiBar.removeFromLeft(5);
    stopMidiBtn_.setBounds(midiBar.removeFromLeft(56));
    midiBar.removeFromLeft(6);
    loopMidiBtn_.setBounds(midiBar.removeFromLeft(62));
    midiBar.removeFromLeft(6);

    speedSlider_.setBounds(midiBar.removeFromRight(124));
    speedLabel_.setBounds(midiBar.removeFromRight(42));
    midiBar.removeFromRight(6);
    timeLabel_.setBounds(midiBar.removeFromRight(84));
    midiBar.removeFromRight(4);
    seekSlider_.setBounds(midiBar);

    body.removeFromBottom(10);

    // Visualizers strip
    auto visArea = body.removeFromTop(184);
    const int halfW = (visArea.getWidth() - 10) / 2;
    dispersionVis_.setBounds(visArea.removeFromLeft(halfW));
    visArea.removeFromLeft(10);
    stringVis_.setBounds(visArea);

    body.removeFromTop(12);

    // Three knob group panels
    const int gap = 10;
    const int cardW = (body.getWidth() - 2 * gap) / 3;

    auto layoutKnobGroup = [](juce::Rectangle<int> card,
                              std::array<KnobControl*, 4> knobs,
                              juce::Component* footerWidget = nullptr)
    {
        auto inner = card.reduced(10, 8);
        inner.removeFromTop(22); // section title
        if (footerWidget != nullptr)
        {
            footerWidget->setBounds(inner.removeFromBottom(26).reduced(6, 2));
            inner.removeFromBottom(4);
        }

        const int cellW = inner.getWidth() / 2;
        const int cellH = inner.getHeight() / 2;

        for (int i = 0; i < 4; ++i)
        {
            const int col = i % 2;
            const int row = i / 2;
            auto cell = juce::Rectangle<int>(inner.getX() + col * cellW, inner.getY() + row * cellH, cellW, cellH)
                            .reduced(4, 2);
            knobs[static_cast<size_t>(i)]->label.setBounds(cell.removeFromTop(16));
            knobs[static_cast<size_t>(i)]->slider.setBounds(cell);
        }
    };

    auto card1 = juce::Rectangle<int>(body.getX(), body.getY(), cardW, body.getHeight());
    auto card2 = juce::Rectangle<int>(body.getX() + cardW + gap, body.getY(), cardW, body.getHeight());
    auto card3 = juce::Rectangle<int>(body.getX() + 2 * (cardW + gap), body.getY(), cardW, body.getHeight());

    layoutKnobGroup(card1, { &kHammerStiffness_, &kHammerNonlin_, &kHammerHyst_, &kStrikePos_ });
    layoutKnobGroup(card2, { &kInharmonicity_, &kAirDamping_, &kViscoLoss_, &kUnisonDetune_ }, &oversampleBtn_);

    // Card 3 has knobs + 3 footer controls (Sustain, IR Enable, Load IR...)
    {
        auto inner = card3.reduced(10, 8);
        inner.removeFromTop(22);
        auto footer = inner.removeFromBottom(26).reduced(2, 2);
        inner.removeFromBottom(4);

        loadIrBtn_.setBounds(footer.removeFromRight(76));
        footer.removeFromRight(4);
        irEnableBtn_.setBounds(footer.removeFromRight(96));
        footer.removeFromRight(4);
        sustainBtn_.setBounds(footer);

        const std::array<KnobControl*, 4> knobs = { &kBoardMix_, &kBoardDecay_, &kSympathetic_, &kMasterGain_ };
        const int cellW = inner.getWidth() / 2;
        const int cellH = inner.getHeight() / 2;
        for (int i = 0; i < 4; ++i)
        {
            const int col = i % 2;
            const int row = i / 2;
            auto cell = juce::Rectangle<int>(inner.getX() + col * cellW, inner.getY() + row * cellH, cellW, cellH)
                            .reduced(4, 2);
            knobs[static_cast<size_t>(i)]->label.setBounds(cell.removeFromTop(16));
            knobs[static_cast<size_t>(i)]->slider.setBounds(cell);
        }
    }
}

void PhysixPianoAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;

    const auto t      = processor_.getTelemetrySnapshot();
    const auto params = processor_.readCurrentParams();

    auto& kbState = processor_.getKeyboardState();
    const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
        return kbState.isNoteOnForChannels(0xFFFF, n);
    });
    if (!(keyMask == lastKeyMask_))
    {
        lastKeyMask_ = keyMask;
        keyboard_.repaint();
    }

    dispersionVis_.setState(t.lastF0, t.lastB, t.lastCourant, t.lastFdtdGridN, params.paradigm);
    stringVis_.setTelemetry(t, params.strikePosition, params.paradigm);

    const juce::String noteName = juce::MidiMessage::getMidiNoteName(t.lastMidiNote, true, true, 4);
    juce::String info;
    info << "Voices: " << t.activeVoices
         << " | " << noteName << " (" << juce::String(t.lastF0, 1) << " Hz)"
         << " | B=" << juce::String(t.lastB, 5);

    if (params.paradigm == physix::SynthesisParadigm::FDTD
        || params.paradigm == physix::SynthesisParadigm::Hybrid)
    {
        info << " | N=" << t.lastFdtdGridN << " l=" << juce::String(t.lastCourant, 2);
    }
    else if (params.paradigm == physix::SynthesisParadigm::Modal)
    {
        info << " | Modes=" << t.lastModalCount;
    }

    if (telemetryLabel_.getText() != info)
        telemetryLabel_.setText(info, juce::dontSendNotification);

    // Update MIDI Player transport readout
    auto& mp = processor_.getMidiPlayer();
    const bool playing = mp.isPlaying();
    if (!stateInit_ || playing != lastPlaying_)
    {
        lastPlaying_ = playing;
        playPauseBtn_.setButtonText(playing ? "Pause" : "Play");
        playPauseBtn_.setColour(juce::TextButton::buttonColourId,
                                playing ? juce::Colour(0xffd97706) : juce::Colour(0xff059669));
    }

    const bool midiSustain = processor_.isMidiSustainActive();
    if (!stateInit_ || midiSustain != lastMidiSustain_)
    {
        lastMidiSustain_ = midiSustain;
        sustainBtn_.setButtonText(midiSustain ? "Sustain [MIDI]" : "Sustain (CC64)");
    }

    const juce::String irName = processor_.getLoadedIRName();
    if (!stateInit_ || irName != lastIrName_)
    {
        lastIrName_ = irName;
        loadIrBtn_.setTooltip("Active IR: " + irName);
    }
    stateInit_ = true;

    const double pos   = mp.getPlayheadSec();
    const double total = mp.getTotalLengthSec();
    if (!isSeeking_ && total > 0.001)
    {
        const double norm = std::clamp(pos / total, 0.0, 1.0);
        if (std::abs(seekSlider_.getValue() - norm) > 1.0e-4)
            seekSlider_.setValue(norm, juce::dontSendNotification);
    }

    auto fmtTime = [](double sec) -> juce::String
    {
        const int s = std::max(0, static_cast<int>(std::floor(sec)));
        return juce::String(s / 60) + ":" + juce::String(s % 60).paddedLeft('0', 2);
    };
    const juce::String timeStr = fmtTime(pos) + " / " + fmtTime(total);
    if (timeLabel_.getText() != timeStr)
        timeLabel_.setText(timeStr, juce::dontSendNotification);
}
