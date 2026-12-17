#include "PluginEditor.h"

DXXXAudioProcessorEditor::DXXXAudioProcessorEditor(DXXXAudioProcessor& p)
    : AudioProcessorEditor(&p),
      proc_(p),
      lcd_(p.getEngine()),
      operatorPanel_(p),
      outputFxPanel_(p),
      keyboard_(p.getKeyboardState(), juce::MidiKeyboardComponent::horizontalKeyboard,
                p.getHostHeldNotes(), dxxx::Colors::TealAccent, juce::Colour(0xFFE8FFFD))
{
    setLookAndFeel(&lnf_);

    // Preset Selector & SysEx Loader
    prevPresetBtn_.onClick = [this] {
        int n = static_cast<int>(proc_.getPresetBank().size());
        if (n > 0) proc_.loadPreset((proc_.getCurrentProgram() + n - 1) % n);
    };
    nextPresetBtn_.onClick = [this] {
        int n = static_cast<int>(proc_.getPresetBank().size());
        if (n > 0) proc_.loadPreset((proc_.getCurrentProgram() + 1) % n);
    };
    presetBox_.onChange = [this] {
        int idx = presetBox_.getSelectedItemIndex();
        if (idx >= 0 && idx != proc_.getCurrentProgram()) {
            proc_.loadPreset(idx);
        }
    };
    loadSyxBtn_.onClick = [this] {
        syxChooser_ = std::make_unique<juce::FileChooser>("Import Yamaha DX7 SysEx (.syx)",
                                                          juce::File{}, "*.syx;*.SYX");
        syxChooser_->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
            [this](const juce::FileChooser& fc) {
                auto file = fc.getResult();
                if (file.existsAsFile()) {
                    int imported = proc_.loadSysExFile(file);
                    if (imported > 0) {
                        rebuildPresetMenu();
                        syncUiFromProcessor();
                    }
                }
            });
    };

    addAndMakeVisible(prevPresetBtn_);
    addAndMakeVisible(presetBox_);
    addAndMakeVisible(nextPresetBtn_);
    addAndMakeVisible(loadSyxBtn_);

    // Authentic DX7 DAC selector
    dacBox_.addItemList({"DX7 MKI 12-BIT", "DX7 MKII 16-BIT", "PURE 32-BIT"}, 1);
    dacBox_.onChange = [this] {
        int idx = std::max(0, dacBox_.getSelectedItemIndex());
        if (auto* param = proc_.getAPVTS().getParameter("dacMode")) {
            param->setValueNotifyingHost(param->convertTo0to1(static_cast<float>(idx)));
        }
        proc_.applyPatchEdit([idx](dxxx::DXXXPatch& patch) {
            patch.dacMode = static_cast<dxxx::DacMode>(idx);
        });
    };
    addAndMakeVisible(dacBox_);

    // Built-in Audition Demo Buttons
    demoBalladBtn_.setColour(juce::TextButton::buttonOnColourId, dxxx::Colors::TealDim);
    demoBalladBtn_.onClick = [this] {
        proc_.toggleDemoSong(dxxx::MidiDemoPlayer::DemoSong::DX7Ballad);
    };
    demoGrooveBtn_.setColour(juce::TextButton::buttonOnColourId, dxxx::Colors::AmberDim);
    demoGrooveBtn_.onClick = [this] {
        proc_.toggleDemoSong(dxxx::MidiDemoPlayer::DemoSong::NeoSoulRhodes);
    };
    addAndMakeVisible(demoBalladBtn_);
    addAndMakeVisible(demoGrooveBtn_);

    // Master Volume Knob
    addAndMakeVisible(masterVolKnob_);
    masterVolAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        proc_.getAPVTS(), "masterVolume", masterVolKnob_.slider());

    // LCD Display & View Tabs
    addAndMakeVisible(lcd_);

    tabMatrixBtn_.onClick = [this] { setActiveTab(0); };
    tabFxBtn_.onClick     = [this] { setActiveTab(1); };
    addAndMakeVisible(tabMatrixBtn_);
    addAndMakeVisible(tabFxBtn_);

    sustainBtn_.setClickingTogglesState(true);
    sustainBtn_.setColour(juce::TextButton::buttonOnColourId, dxxx::Colors::TealDim);
    sustainBtn_.onClick = [this] {
        proc_.setUiSustainPedal(sustainBtn_.getToggleState());
    };
    addAndMakeVisible(sustainBtn_);

    // Main Workspaces
    addAndMakeVisible(operatorPanel_);
    addChildComponent(outputFxPanel_);

    // Authentic 61-Key Yamaha DX7 Keyboard (C2 .. C7 = MIDI 36..96, 36 white keys!)
    keyboard_.setAvailableRange(36, 96);
    keyboard_.setScrollButtonsVisible(false);
    keyboard_.setColour(juce::MidiKeyboardComponent::whiteNoteColourId, juce::Colour(0xFFE7E5DF));
    keyboard_.setColour(juce::MidiKeyboardComponent::blackNoteColourId, juce::Colour(0xFF1A191E));
    keyboard_.setColour(juce::MidiKeyboardComponent::keySeparatorLineColourId, juce::Colour(0xFF33313A));
    keyboard_.setColour(juce::MidiKeyboardComponent::mouseOverKeyOverlayColourId, dxxx::Colors::AmberAccent.withAlpha(0.40f));
    keyboard_.setColour(juce::MidiKeyboardComponent::keyDownOverlayColourId, dxxx::Colors::TealAccent.withAlpha(0.88f));
    addAndMakeVisible(keyboard_);

    rebuildPresetMenu();
    setActiveTab(0);
    syncUiFromProcessor();

    setOpaque(true);
    setSize(1120, 740);
    startTimerHz(30);
}

DXXXAudioProcessorEditor::~DXXXAudioProcessorEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void DXXXAudioProcessorEditor::setActiveTab(int tabIndex) {
    activeTab_ = std::clamp(tabIndex, 0, 1);
    operatorPanel_.setVisible(activeTab_ == 0);
    outputFxPanel_.setVisible(activeTab_ == 1);
    tabMatrixBtn_.setToggleState(activeTab_ == 0, juce::dontSendNotification);
    tabFxBtn_.setToggleState(activeTab_ == 1, juce::dontSendNotification);
    repaint();
}

void DXXXAudioProcessorEditor::rebuildPresetMenu() {
    presetBox_.clear(juce::dontSendNotification);
    const auto& bank = proc_.getPresetBank();
    for (size_t i = 0; i < bank.size(); ++i) {
        juce::String label = juce::String(static_cast<int>(i + 1)).paddedLeft('0', 2)
                           + "  " + juce::String(bank[i].name)
                           + "  [" + juce::String(bank[i].category) + "]";
        presetBox_.addItem(label, static_cast<int>(i + 1));
    }
    presetBox_.setSelectedItemIndex(proc_.getCurrentProgram(), juce::dontSendNotification);
}

void DXXXAudioProcessorEditor::syncUiFromProcessor() {
    auto patch = proc_.getCurrentPatchCopy();
    lastSeenPatchRev_ = proc_.getPatchRevision();

    presetBox_.setSelectedItemIndex(proc_.getCurrentProgram(), juce::dontSendNotification);
    dacBox_.setSelectedItemIndex(static_cast<int>(patch.dacMode), juce::dontSendNotification);

    lcd_.setPatchInfo(proc_.getCurrentProgram(), patch);
    operatorPanel_.syncFromPatch(patch);
    outputFxPanel_.syncFromPatch(patch);
}

void DXXXAudioProcessorEditor::refreshFromEngineNow() {
    syncUiFromProcessor();
    lcd_.refreshTelemetry();
    keyboard_.pollHostNotes();
    meterL_ = proc_.getEngine().getPeakLevelL();
    meterR_ = proc_.getEngine().getPeakLevelR();
    repaint();
}

void DXXXAudioProcessorEditor::timerCallback() {
    if (!isShowing())
        return;

    if (proc_.getPatchRevision() != lastSeenPatchRev_) {
        syncUiFromProcessor();
    }

    lcd_.refreshTelemetry();
    keyboard_.pollHostNotes();

    bool playingBallad = proc_.isDemoPlaying() && proc_.getCurrentDemoSong() == dxxx::MidiDemoPlayer::DemoSong::DX7Ballad;
    bool playingGroove = proc_.isDemoPlaying() && proc_.getCurrentDemoSong() == dxxx::MidiDemoPlayer::DemoSong::NeoSoulRhodes;
    if (demoBalladBtn_.getToggleState() != playingBallad)
        demoBalladBtn_.setToggleState(playingBallad, juce::dontSendNotification);
    if (demoGrooveBtn_.getToggleState() != playingGroove)
        demoGrooveBtn_.setToggleState(playingGroove, juce::dontSendNotification);

    const float rawL = proc_.getEngine().getPeakLevelL();
    const float rawR = proc_.getEngine().getPeakLevelR();
    const float nextL = rawL < 1.0e-4f ? 0.0f : rawL;
    const float nextR = rawR < 1.0e-4f ? 0.0f : rawR;
    if (nt::levelChanged(meterL_, nextL) || nt::levelChanged(meterR_, nextR)) {
        meterL_ = nextL;
        meterR_ = nextR;
        repaint(getWidth() - 48, 8, 40, 56);
    }
}

void DXXXAudioProcessorEditor::paint(juce::Graphics& g) {
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg) {
    juce::ColourGradient bgGrad(juce::Colour(0xFF1F1D22), 0.0f, 0.0f,
                                juce::Colour(0xFF121114), 0.0f, static_cast<float>(getHeight()), false);
    bg.setGradientFill(bgGrad);
    bg.fillAll();

    auto headerRect = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(getWidth()), 68.0f);
    bg.setColour(juce::Colour(0xFF19181D));
    bg.fillRect(headerRect);

    // Classic Yamaha DX7 turquoise pinstripe along header bottom
    bg.setColour(dxxx::Colors::TealAccent);
    bg.fillRect(0.0f, 65.5f, static_cast<float>(getWidth()), 2.5f);

    // DXXX Brand Emblem
    bg.setColour(dxxx::Colors::TextPrimary);
    bg.setFont(juce::FontOptions(26.0f, juce::Font::bold));
    bg.drawText("DXXX", 16, 8, 96, 32, juce::Justification::centredLeft);

    bg.setColour(dxxx::Colors::TealAccent);
    bg.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    bg.drawText("DIGITAL 6-OP FM SYNTHESIZER", 16, 40, 185, 16, juce::Justification::centredLeft);
    });

    // Stereo LED Peak Meter (dynamic overlay)
    if (g.getClipBounds().intersects(juce::Rectangle<int>(getWidth() - 48, 8, 40, 56))) {
        auto drawMeter = [&](int x, float lvl) {
            juce::Rectangle<float> bar(static_cast<float>(x), 12.0f, 9.0f, 46.0f);
            g.setColour(dxxx::Colors::PanelInset);
            g.fillRoundedRectangle(bar, 2.0f);
            float norm = std::clamp(lvl * 1.15f, 0.0f, 1.0f);
            int segs = 10;
            int lit = static_cast<int>(std::round(norm * static_cast<float>(segs)));
            for (int i = 0; i < segs; ++i) {
                float sy = bar.getBottom() - 2.0f - static_cast<float>(i + 1) * 4.2f;
                juce::Colour c = (i >= 8) ? dxxx::Colors::CoralAccent
                               : (i >= 6) ? dxxx::Colors::AmberAccent
                                          : dxxx::Colors::TealAccent;
                g.setColour(i < lit ? c : c.withAlpha(0.12f));
                g.fillRoundedRectangle(bar.getX() + 1.5f, sy, bar.getWidth() - 3.0f, 3.0f, 1.0f);
            }
        };
        drawMeter(getWidth() - 34, meterL_);
        drawMeter(getWidth() - 21, meterR_);
    }
}

void DXXXAudioProcessorEditor::resized() {
    auto b = getLocalBounds();

    // 1. Top Header Bar
    auto header = b.removeFromTop(68);
    header.removeFromLeft(210);

    header.removeFromRight(42);
    masterVolKnob_.setBounds(header.removeFromRight(60).reduced(2, 3));

    auto topControls = header.reduced(6, 15);

    prevPresetBtn_.setBounds(topControls.removeFromLeft(28).reduced(1));
    presetBox_.setBounds(topControls.removeFromLeft(260).reduced(2, 1));
    nextPresetBtn_.setBounds(topControls.removeFromLeft(28).reduced(1));
    loadSyxBtn_.setBounds(topControls.removeFromLeft(84).reduced(2, 1));
    topControls.removeFromLeft(12);

    dacBox_.setBounds(topControls.removeFromLeft(136).reduced(2, 1));
    topControls.removeFromLeft(12);

    demoBalladBtn_.setBounds(topControls.removeFromLeft(110).reduced(1));
    demoGrooveBtn_.setBounds(topControls.removeFromLeft(110).reduced(1));

    // 2. Bottom Authentic 61-Key DX7 Keyboard (36 white keys C2..C7 edge-to-edge!)
    auto kbStrip = b.removeFromBottom(88).reduced(10, 6);
    auto susCol = kbStrip.removeFromLeft(74);
    sustainBtn_.setBounds(susCol.withSizeKeepingCentre(64, 34));
    keyboard_.setBounds(kbStrip);
    keyboard_.setKeyWidth(static_cast<float>(kbStrip.getWidth()) / 36.0f);

    // 3. Backlit DX7 LCD + View Tabs
    auto lcdStrip = b.removeFromTop(72).reduced(10, 6);
    auto tabZone = lcdStrip.removeFromRight(380);
    lcdStrip.removeFromRight(10);
    lcd_.setBounds(lcdStrip);

    tabMatrixBtn_.setBounds(tabZone.removeFromLeft(184).reduced(3, 10));
    tabFxBtn_.setBounds(tabZone.reduced(3, 10));

    // 4. Main Workspace
    auto mainArea = b.reduced(6, 2);
    operatorPanel_.setBounds(mainArea);
    outputFxPanel_.setBounds(mainArea);
}
