#include "PluginEditor.h"

using namespace drumx::ui;

//==============================================================================
// Tactile Velocity-Sensitive Drum Pad
//==============================================================================
DrumXAudioProcessorEditor::DrumPadComponent::DrumPadComponent(int voiceIdx, DrumXAudioProcessor& proc)
    : voiceIndex(voiceIdx), processor(proc)
{
    muteBtn.setClickingTogglesState(true);
    muteBtn.setColour(juce::TextButton::buttonOnColourId, Palette::accentCoral);
    addAndMakeVisible(muteBtn);

    soloBtn.setClickingTogglesState(true);
    soloBtn.setColour(juce::TextButton::buttonOnColourId, Palette::accentAmber);
    addAndMakeVisible(soloBtn);

    muteAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        processor.apvts, DrumXAudioProcessor::voiceParamId(voiceIndex, "mute"), muteBtn);
    soloAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        processor.apvts, DrumXAudioProcessor::voiceParamId(voiceIndex, "solo"), soloBtn);
}

void DrumXAudioProcessorEditor::DrumPadComponent::resized() {
    auto r = getLocalBounds().reduced(6);
    auto bottom = r.removeFromBottom(18);
    muteBtn.setBounds(bottom.removeFromLeft(22));
    bottom.removeFromLeft(4);
    soloBtn.setBounds(bottom.removeFromLeft(22));
}

void DrumXAudioProcessorEditor::DrumPadComponent::mouseDown(const juce::MouseEvent& e) {
    if (onSelect) onSelect(voiceIndex);
    // Vertical hit position maps velocity: bottom = ghost note (0.35), top = full slam (1.0)
    float normY = 1.0f - drumx::clampf(e.position.y / std::max(1.0f, static_cast<float>(getHeight())), 0.0f, 1.0f);
    float vel = 0.38f + 0.62f * normY;
    processor.triggerPadFromUI(voiceIndex, vel);
}

void DrumXAudioProcessorEditor::DrumPadComponent::paint(juce::Graphics& g) {
    auto b = getLocalBounds().toFloat().reduced(1.0f);
    auto accent = Palette::voiceAccent(voiceIndex);

    // Pad body with dynamic hit-flash glow
    auto baseBg = selected ? Palette::bgPanelAlt.brighter(0.06f) : Palette::bgPanel;
    if (flash > 0.02f) {
        baseBg = baseBg.interpolatedWith(accent, flash * 0.42f);
    }

    g.setColour(baseBg);
    g.fillRoundedRectangle(b, 8.0f);

    // Top glowing accent bar
    auto bar = b.withHeight(4.0f).reduced(8.0f, 0.0f).translated(0.0f, 2.0f);
    g.setColour(accent.withAlpha(selected ? 0.98f : (0.55f + 0.45f * flash)));
    g.fillRoundedRectangle(bar, 2.0f);

    // Outer frame
    g.setColour(selected ? accent : (flash > 0.05f ? accent.withAlpha(0.75f) : Palette::border));
    g.drawRoundedRectangle(b, 8.0f, selected ? 1.8f : 1.0f);

    // Voice name
    g.setColour(Palette::textPrimary);
    g.setFont(juce::FontOptions(13.0f, juce::Font::bold));
    g.drawText(drumx::voiceName(voiceIndex), b.reduced(8.0f, 12.0f).withHeight(18.0f), juce::Justification::centredLeft);

    // Hotkey + MIDI note hint
    static constexpr const char* kKeys[drumx::NumVoices] = { "1", "2", "3", "4", "5", "6", "7", "8" };
    juce::String meta = "KEY " + juce::String(kKeys[voiceIndex]) + juce::String::fromUTF8("  •  MIDI ") + juce::String(drumx::voiceMidiNote(voiceIndex));
    g.setColour(Palette::textMuted);
    g.setFont(juce::FontOptions(9.5f));
    g.drawText(meta, b.reduced(8.0f, 28.0f).withHeight(14.0f), juce::Justification::centredLeft);
}

//==============================================================================
// Main Editor
//==============================================================================
DrumXAudioProcessorEditor::DrumXAudioProcessorEditor(DrumXAudioProcessor& p)
    : AudioProcessorEditor(&p), processor(p), scope(p.engine), sequencer(p.engine)
{
    setLookAndFeel(&lnf);
    setWantsKeyboardFocus(true);

    // Kit Presets
    for (int i = 0; i < drumx::DrumEngine::kNumKitPresets; ++i) {
        kitSelector.addItem(processor.engine.getKitPreset(i).name, i + 1);
    }
    kitSelector.setSelectedId(processor.currentKitIdx + 1, juce::dontSendNotification);
    kitSelector.onChange = [this]() {
        int idx = kitSelector.getSelectedId() - 1;
        if (idx >= 0) processor.applyKitPreset(idx);
    };
    addAndMakeVisible(kitSelector);

    // Pattern Presets
    for (int i = 0; i < drumx::DrumEngine::kNumPatternPresets; ++i) {
        patternSelector.addItem(processor.engine.getPatternPreset(i).name, i + 1);
    }
    patternSelector.setSelectedId(processor.currentPatternIdx + 1, juce::dontSendNotification);
    patternSelector.onChange = [this]() {
        int idx = patternSelector.getSelectedId() - 1;
        if (idx >= 0) {
            processor.applyPatternPreset(idx);
            sequencer.repaint();
        }
    };
    addAndMakeVisible(patternSelector);

    // Transport buttons
    playButton.setClickingTogglesState(true);
    playButton.setColour(juce::TextButton::buttonOnColourId, Palette::accentGreen);
    playButton.setToggleState(processor.engine.isSequencerPlaying(), juce::dontSendNotification);
    playButton.onClick = [this]() {
        bool playing = playButton.getToggleState();
        processor.engine.setSequencerPlaying(playing);
        playButton.setButtonText(playing ? "STOP" : "PLAY");
    };
    addAndMakeVisible(playButton);

    randomButton.setTooltip("Generate fresh acoustic drum groove");
    randomButton.onClick = [this]() {
        processor.randomizePattern();
        sequencer.repaint();
    };
    addAndMakeVisible(randomButton);

    clearButton.setTooltip("Clear sequence pattern");
    clearButton.onClick = [this]() {
        processor.clearPattern();
        sequencer.repaint();
    };
    addAndMakeVisible(clearButton);

    // Tempo & Swing Knobs
    bpmKnob.setValueFormatter([](double v) { return juce::String(juce::roundToInt(v)) + " BPM"; });
    swingKnob.setValueFormatter([](double v) { return juce::String(juce::roundToInt(50.0 + v * 33.0)) + "%"; });
    addAndMakeVisible(bpmKnob);
    addAndMakeVisible(swingKnob);
    bpmAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(processor.apvts, "seq_bpm", bpmKnob.slider);
    swingAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(processor.apvts, "seq_swing", swingKnob.slider);

    addAndMakeVisible(scope);

    // 8 Drum Pads
    for (int v = 0; v < drumx::NumVoices; ++v) {
        pads[v] = std::make_unique<DrumPadComponent>(v, processor);
        pads[v]->onSelect = [this](int idx) { selectVoice(idx); };
        addAndMakeVisible(*pads[v]);
    }

    // Selected Voice Physical Inspector Knobs (6 physical + 4 channel)
    static constexpr const char* kDefaultKnobNames[10] = {
        "TUNE", "DECAY", "TONE", "BODY", "SNAP", "ENV", "DRIVE", "ROOM", "PAN", "LEVEL"
    };
    for (int i = 0; i < 10; ++i) {
        voiceKnobs[i] = std::make_unique<RotaryKnob>(kDefaultKnobNames[i]);
        addAndMakeVisible(*voiceKnobs[i]);
    }

    // Room Reverb Knobs
    static constexpr const char* kRoomLabels[3] = { "MIX", "SIZE", "DAMP" };
    static constexpr const char* kRoomIds[3]    = { "room_mix", "room_size", "room_damp" };
    for (int i = 0; i < 3; ++i) {
        roomKnobs[i] = std::make_unique<RotaryKnob>(kRoomLabels[i], Palette::accentCyan);
        addAndMakeVisible(*roomKnobs[i]);
        roomAttachments[i] = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
            processor.apvts, kRoomIds[i], roomKnobs[i]->slider);
    }

    // Master Fatness Bus Knobs
    static constexpr const char* kMasterLabels[6] = { "PUNCH", "GLUE", "NY MIX", "TAPE", "SUB WT", "OUTPUT" };
    static constexpr const char* kMasterIds[6]    = { "master_punch", "master_glue", "master_compmix",
                                                      "master_tape", "master_sub", "master_out" };
    for (int i = 0; i < 6; ++i) {
        auto col = (i == 5) ? Palette::accentGreen : Palette::accentCoral;
        masterKnobs[i] = std::make_unique<RotaryKnob>(kMasterLabels[i], col);
        addAndMakeVisible(*masterKnobs[i]);
        masterAttachments[i] = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
            processor.apvts, kMasterIds[i], masterKnobs[i]->slider);
    }

    // Sequencer
    sequencer.onSelectVoice = [this](int idx) { selectVoice(idx); };
    sequencer.onAuditionVoice = [this](int idx, float vel) { processor.triggerPadFromUI(idx, vel); };
    addAndMakeVisible(sequencer);

    selectVoice(0);
    setOpaque(true);
    setResizable(true, true);
    setResizeLimits(980, 680, 1600, 1100);
    setSize(1160, 760);

    startTimerHz(30);
}

DrumXAudioProcessorEditor::~DrumXAudioProcessorEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void DrumXAudioProcessorEditor::selectVoice(int voiceIdx) {
    selectedVoice = std::clamp(voiceIdx, 0, drumx::NumVoices - 1);
    for (int v = 0; v < drumx::NumVoices; ++v) {
        pads[v]->setSelected(v == selectedVoice);
    }
    sequencer.setSelectedVoice(selectedVoice);
    rebindVoiceInspector();
    repaint();
}

void DrumXAudioProcessorEditor::rebindVoiceInspector() {
    auto labels = drumx::getVoiceLabels(selectedVoice);
    auto accent = Palette::voiceAccent(selectedVoice);

    const char* titles[10] = {
        labels.tuneLabel, labels.decayLabel, labels.toneLabel,
        labels.bodyLabel, labels.snapLabel, labels.pitchEnvLabel,
        "DRIVE", "ROOM", "PAN", "LEVEL"
    };
    const char* suffixes[10] = {
        "tune", "decay", "tone", "body", "snap", "pitchEnv",
        "drive", "room", "pan", "level"
    };

    for (int i = 0; i < 10; ++i) {
        voiceAttachments[i].reset(); // Detach old parameter first!
        voiceKnobs[i]->setLabel(titles[i]);
        voiceKnobs[i]->setAccent(i < 6 ? accent : Palette::textPrimary.interpolatedWith(accent, 0.45f));
        voiceAttachments[i] = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
            processor.apvts, DrumXAudioProcessor::voiceParamId(selectedVoice, suffixes[i]), voiceKnobs[i]->slider);
    }
}

void DrumXAudioProcessorEditor::timerCallback() {
    if (!isShowing())
        return;
    syncVisualsForFrame();
}

void DrumXAudioProcessorEditor::syncVisualsForFrame() {
    scope.tick();
    for (int v = 0; v < drumx::NumVoices; ++v) {
        pads[v]->setFlash(processor.engine.consumePadFlash(v));
    }
    if (processor.engine.isSequencerPlaying()) {
        sequencer.repaint();
    }
}

void DrumXAudioProcessorEditor::selectVoiceFromDemo(int voiceIdx) {
    selectVoice(voiceIdx);
}

void DrumXAudioProcessorEditor::selectKitAndPatternFromDemo(int kitIdx, int patIdx) {
    kitSelector.setSelectedId(kitIdx + 1, juce::dontSendNotification);
    processor.applyKitPreset(kitIdx);
    patternSelector.setSelectedId(patIdx + 1, juce::dontSendNotification);
    processor.applyPatternPreset(patIdx);
    rebindVoiceInspector();
    sequencer.repaint();
    repaint();
}

void DrumXAudioProcessorEditor::setPlayingFromDemo(bool playing) {
    processor.engine.setSequencerPlaying(playing);
    playButton.setToggleState(playing, juce::dontSendNotification);
    playButton.setButtonText(playing ? "STOP" : "PLAY");
    repaint();
}

bool DrumXAudioProcessorEditor::keyPressed(const juce::KeyPress& key) {
    auto ch = key.getTextCharacter();
    if (ch == ' ') {
        bool next = !processor.engine.isSequencerPlaying();
        processor.engine.setSequencerPlaying(next);
        playButton.setToggleState(next, juce::dontSendNotification);
        playButton.setButtonText(next ? "STOP" : "PLAY");
        return true;
    }

    int triggered = -1;
    switch (ch) {
        case '1': case 'a': case 'A': triggered = drumx::Kick; break;
        case '2': case 's': case 'S': triggered = drumx::Snare; break;
        case '3': case 'd': case 'D': triggered = drumx::Clap; break;
        case '4': case 'f': case 'F': triggered = drumx::ClosedHat; break;
        case '5': case 'g': case 'G': triggered = drumx::OpenHat; break;
        case '6': case 'h': case 'H': triggered = drumx::LowTom; break;
        case '7': case 'j': case 'J': triggered = drumx::HighTom; break;
        case '8': case 'k': case 'K': triggered = drumx::Cymbal; break;
        default: break;
    }
    if (triggered >= 0) {
        selectVoice(triggered);
        processor.triggerPadFromUI(triggered, 0.94f);
        return true;
    }
    return false;
}

void DrumXAudioProcessorEditor::paint(juce::Graphics& g) {
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg) {
    bg.fillAll(Palette::bgChassis);

    // Header gradient bar
    auto header = getLocalBounds().removeFromTop(68).toFloat();
    juce::ColourGradient hdrGrad(juce::Colour(0xFF1A1F2B), 0.0f, 0.0f, Palette::bgChassis, 0.0f, header.getBottom(), false);
    bg.setGradientFill(hdrGrad);
    bg.fillRect(header);
    bg.setColour(Palette::border);
    bg.drawHorizontalLine(67, 0.0f, header.getWidth());

    // Brand Logo
    bg.setColour(Palette::accentCoral);
    bg.setFont(juce::FontOptions(24.0f, juce::Font::bold));
    bg.drawText("DRUM", 16, 11, 74, 28, juce::Justification::centredLeft);
    bg.setColour(Palette::accentAmber);
    bg.drawText("X", 84, 11, 24, 28, juce::Justification::centredLeft);

    bg.setColour(Palette::textMuted);
    bg.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    bg.drawText(juce::String::fromUTF8("PHYSICAL MODELING  •  ZERO SAMPLES"), 17, 40, 210, 14, juce::Justification::centredLeft);

    // Preset labels above comboboxes
    bg.setFont(juce::FontOptions(9.0f, juce::Font::bold));
    bg.drawText("KIT PRESET", kitSelector.getX(), 9, kitSelector.getWidth(), 12, juce::Justification::centredLeft);
    bg.drawText("GROOVE PATTERN", patternSelector.getX(), 9, patternSelector.getWidth(), 12, juce::Justification::centredLeft);

    // Helper for drawing titled workstation panels
    auto drawSectionPanel = [&](juce::Rectangle<int> rect, const juce::String& title,
                                const juce::String& subtitle, juce::Colour accent) {
        auto rf = rect.toFloat();
        bg.setColour(Palette::bgPanel);
        bg.fillRoundedRectangle(rf, 8.0f);
        bg.setColour(Palette::border);
        bg.drawRoundedRectangle(rf.reduced(0.5f), 8.0f, 1.0f);

        auto hdr = rf.removeFromTop(24.0f);
        bg.setColour(accent);
        bg.fillRoundedRectangle(hdr.getX() + 10.0f, hdr.getY() + 8.0f, 4.0f, 12.0f, 2.0f);

        bg.setColour(Palette::textPrimary);
        bg.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        bg.drawText(title, static_cast<int>(hdr.getX() + 20), static_cast<int>(hdr.getY() + 4),
                   240, 18, juce::Justification::centredLeft);

        if (subtitle.isNotEmpty()) {
            bg.setColour(Palette::textMuted);
            bg.setFont(juce::FontOptions(9.5f));
            bg.drawText(subtitle, static_cast<int>(hdr.getX() + 10), static_cast<int>(hdr.getY() + 5),
                       static_cast<int>(hdr.getWidth() - 20), 16, juce::Justification::centredRight);
        }
    };

    auto vAccent = Palette::voiceAccent(selectedVoice);
    drawSectionPanel(voicePanelRect,
                     juce::String(drumx::voiceName(selectedVoice)) + juce::String::fromUTF8("  —  PHYSICAL MODEL & CHANNEL"),
                     juce::String::fromUTF8("MODAL MEMBRANE • EXCITER • ANALOG STRIP"), vAccent);
    drawSectionPanel(roomPanelRect, "ACOUSTIC ROOM", "8-CH FDN", Palette::accentCyan);
    drawSectionPanel(masterPanelRect, "MASTER FATNESS BUS", juce::String::fromUTF8("PUNCH • VCA GLUE • TAPE"), Palette::accentCoral);
    }, static_cast<uint64_t>(selectedVoice));
}

void DrumXAudioProcessorEditor::resized() {
    auto area = getLocalBounds();

    // 1. Header Bar (68px)
    auto header = area.removeFromTop(68).reduced(14, 0);
    header.removeFromLeft(205); // Logo space

    kitSelector.setBounds(header.getX(), 23, 148, 28);
    patternSelector.setBounds(kitSelector.getRight() + 10, 23, 140, 28);

    int tx = patternSelector.getRight() + 14;
    playButton.setBounds(tx, 21, 58, 32);
    randomButton.setBounds(playButton.getRight() + 6, 21, 44, 32);
    clearButton.setBounds(randomButton.getRight() + 5, 21, 42, 32);

    int kx = clearButton.getRight() + 10;
    bpmKnob.setBounds(kx, 4, 58, 60);
    swingKnob.setBounds(bpmKnob.getRight() + 4, 4, 58, 60);

    int scopeX = swingKnob.getRight() + 12;
    int scopeW = std::max(140, header.getRight() - scopeX);
    scope.setBounds(scopeX, 8, scopeW, 52);

    area.reduce(12, 8);

    // 2. 8 Tactile Drum Pads Row (76px)
    auto padRow = area.removeFromTop(74);
    int padGap = 7;
    int padW = (padRow.getWidth() - padGap * (drumx::NumVoices - 1)) / drumx::NumVoices;
    for (int v = 0; v < drumx::NumVoices; ++v) {
        pads[v]->setBounds(padRow.getX() + v * (padW + padGap), padRow.getY(), padW, padRow.getHeight());
    }

    area.removeFromTop(8);

    // 3. Middle Workstation Row (204px): Selected Voice Inspector + Acoustic Room + Master Fatness Bus
    auto midRow = area.removeFromTop(204);
    int gap = 8;
    int voiceW = static_cast<int>(midRow.getWidth() * 0.56f);
    int roomW  = static_cast<int>(midRow.getWidth() * 0.14f);

    voicePanelRect = midRow.removeFromLeft(voiceW);
    midRow.removeFromLeft(gap);
    roomPanelRect = midRow.removeFromLeft(roomW);
    midRow.removeFromLeft(gap);
    masterPanelRect = midRow;

    // Layout 10 voice knobs in 2 clean rows of 5
    {
        auto inner = voicePanelRect.reduced(10, 6);
        inner.removeFromTop(22);
        int kw = inner.getWidth() / 5;
        int kh = inner.getHeight() / 2;
        for (int i = 0; i < 10; ++i) {
            int col = i % 5;
            int row = i / 5;
            voiceKnobs[i]->setBounds(inner.getX() + col * kw + 4, inner.getY() + row * kh + 2, kw - 8, kh - 4);
        }
    }

    // Layout 3 room knobs (top 2, bottom 1 centered, or 1 column / 2+1 grid)
    {
        auto inner = roomPanelRect.reduced(8, 6);
        inner.removeFromTop(22);
        int kh = inner.getHeight() / 2;
        int kw = inner.getWidth() / 2;
        roomKnobs[0]->setBounds(inner.getX(), inner.getY() + 2, kw, kh - 4);
        roomKnobs[1]->setBounds(inner.getX() + kw, inner.getY() + 2, kw, kh - 4);
        roomKnobs[2]->setBounds(inner.getCentreX() - kw / 2, inner.getY() + kh + 2, kw, kh - 4);
    }

    // Layout 6 master bus knobs in 2 rows of 3
    {
        auto inner = masterPanelRect.reduced(10, 6);
        inner.removeFromTop(22);
        int kw = inner.getWidth() / 3;
        int kh = inner.getHeight() / 2;
        for (int i = 0; i < 6; ++i) {
            int col = i % 3;
            int row = i / 3;
            masterKnobs[i]->setBounds(inner.getX() + col * kw + 4, inner.getY() + row * kh + 2, kw - 8, kh - 4);
        }
    }

    area.removeFromTop(8);

    // 4. Bottom 16-Step Groove Sequencer
    sequencer.setBounds(area);
}
