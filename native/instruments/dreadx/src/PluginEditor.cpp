#include "PluginEditor.h"
#include "synth/DreadParameters.h"
#include "synth/DreadPresets.h"
#include <cmath>

namespace {

juce::String formatAttack(double seconds) {
    if (seconds < 1.0) {
        return juce::String(static_cast<int>(std::lround(seconds * 1000.0))) + " ms";
    }
    return juce::String(seconds, 2) + " s";
}

juce::String formatGhostShift(double norm) {
    if (norm < 0.03) return "OFF";
    if (norm < 0.35) return "-1 ST";
    if (norm < 0.70) return "-6 ST";
    return "-12 ST";
}

juce::String formatMaster(double gain) {
    return juce::String(static_cast<int>(std::lround(gain * 100.0))) + "%";
}

} // namespace

DreadXAudioProcessorEditor::DreadXAudioProcessorEditor(DreadXAudioProcessor& p)
    : AudioProcessorEditor(&p), audioProcessor(p) {
    using namespace dreadx;
    using namespace dreadx::ui;

    setLookAndFeel(&lnf);

    auto& apvts = audioProcessor.getAPVTS();

    // --- Top Bar: Presets ---
    prevPresetBtn.onClick = [this] {
        int next = audioProcessor.getCurrentProgram() - 1;
        if (next < 0) next = kNumPresets - 1;
        selectPreset(next);
    };
    nextPresetBtn.onClick = [this] {
        int next = (audioProcessor.getCurrentProgram() + 1) % kNumPresets;
        selectPreset(next);
    };
    addAndMakeVisible(prevPresetBtn);
    addAndMakeVisible(nextPresetBtn);

    const auto& presets = getFactoryPresets();
    for (int i = 0; i < kNumPresets; ++i) {
        presetCombo.addItem(presets[static_cast<size_t>(i)].name, i + 1);
    }
    presetCombo.setSelectedId(audioProcessor.getCurrentProgram() + 1, juce::dontSendNotification);
    presetCombo.onChange = [this] {
        const int idx = presetCombo.getSelectedId() - 1;
        if (idx >= 0 && idx < kNumPresets) {
            audioProcessor.setCurrentProgram(idx);
            syncModeButtons();
            syncTextureButtons();
            repaint();
        }
    };
    addAndMakeVisible(presetCombo);

    // --- Top Bar: Mode Segmented Buttons ---
    for (int i = 0; i < kNumEngineModes; ++i) {
        auto& btn = modeButtons[static_cast<size_t>(i)];
        btn.setButtonText(kEngineModeNames[static_cast<size_t>(i)]);
        btn.setClickingTogglesState(false);
        btn.onClick = [this, i] {
            if (auto* param = audioProcessor.getAPVTS().getParameter(ParamIds::mode)) {
                param->beginChangeGesture();
                param->setValueNotifyingHost(param->convertTo0to1(static_cast<float>(i)));
                param->endChangeGesture();
            }
            syncModeButtons();
        };
        addAndMakeVisible(btn);
    }

    // --- Top Bar: HOLD Latch + Output Meter ---
    holdButton = std::make_unique<DreadIlluminatedToggle>("HOLD", "LATCH", apvts, ParamIds::droneHold, true);
    addAndMakeVisible(*holdButton);

    outputMeter = std::make_unique<DreadOutputMeter>(audioProcessor.getEngine());
    addAndMakeVisible(*outputMeter);

    // --- Centerpiece: Giant DREAD Chaos Orb + Layer C Texture Buttons ---
    chaosOrb = std::make_unique<DreadChaosOrb>(apvts, ParamIds::dread, audioProcessor.getEngine());
    addAndMakeVisible(*chaosOrb);

    for (int i = 0; i < kNumTextureTypes; ++i) {
        auto& btn = textureButtons[static_cast<size_t>(i)];
        btn.setButtonText(kTextureTypeNames[static_cast<size_t>(i)]);
        btn.setClickingTogglesState(false);
        btn.onClick = [this, i] {
            if (auto* param = audioProcessor.getAPVTS().getParameter(ParamIds::textureType)) {
                param->beginChangeGesture();
                param->setValueNotifyingHost(param->convertTo0to1(static_cast<float>(i)));
                param->endChangeGesture();
            }
            syncTextureButtons();
        };
        addAndMakeVisible(btn);
    }

    // --- Left Zone: Physical Exciter & Tension Knobs + Layer Mixers ---
    bowPressureKnob   = std::make_unique<DreadKnob>("BOW PRESSURE",   apvts, ParamIds::bowPressure);
    sloshWarpKnob     = std::make_unique<DreadKnob>("SLOSH / WARP",   apvts, ParamIds::sloshWarp);
    dissonanceKnob    = std::make_unique<DreadKnob>("DISSONANCE",     apvts, ParamIds::dissonance);
    metallicDecayKnob = std::make_unique<DreadKnob>("METALLIC DECAY", apvts, ParamIds::metallicDecay);
    addAndMakeVisible(*bowPressureKnob);
    addAndMakeVisible(*sloshWarpKnob);
    addAndMakeVisible(*dissonanceKnob);
    addAndMakeVisible(*metallicDecayKnob);

    metalFader   = std::make_unique<DreadLayerFader>("METAL / BOW", apvts, ParamIds::layerMetal);
    droneFader   = std::make_unique<DreadLayerFader>("DRONE / SUB", apvts, ParamIds::layerDrone);
    textureFader = std::make_unique<DreadLayerFader>("TEXTURE",     apvts, ParamIds::layerTexture);
    addAndMakeVisible(*metalFader);
    addAndMakeVisible(*droneFader);
    addAndMakeVisible(*textureFader);

    // --- Right Zone: Tape Corruption & Abyssal Space Knobs + Envelope & Freeze ---
    tapeCorruptKnob = std::make_unique<DreadKnob>("TAPE CORRUPT", apvts, ParamIds::tapeCorrupt);
    abyssSizeKnob   = std::make_unique<DreadKnob>("ABYSS SIZE",   apvts, ParamIds::abyssSize);
    ghostShiftKnob  = std::make_unique<DreadKnob>("GHOST SHIFT",  apvts, ParamIds::ghostShift, formatGhostShift);
    fxMixKnob       = std::make_unique<DreadKnob>("MIX",          apvts, ParamIds::fxMix);
    addAndMakeVisible(*tapeCorruptKnob);
    addAndMakeVisible(*abyssSizeKnob);
    addAndMakeVisible(*ghostShiftKnob);
    addAndMakeVisible(*fxMixKnob);

    attackKnob     = std::make_unique<DreadKnob>("ATTACK", apvts, ParamIds::attack, formatAttack);
    freezeButton   = std::make_unique<DreadIlluminatedToggle>("FREEZE", "CAVERN", apvts, ParamIds::abyssFreeze, false);
    masterGainKnob = std::make_unique<DreadKnob>("MASTER", apvts, ParamIds::masterGain, formatMaster);
    addAndMakeVisible(*attackKnob);
    addAndMakeVisible(*freezeButton);
    addAndMakeVisible(*masterGainKnob);

    // --- Bottom: Playable 5-Octave Keyboard (C1-C6) ---
    keyboard = std::make_unique<DreadKeyboard>(
        audioProcessor.getEngine(),
        [this](int note, float vel) { audioProcessor.injectUiNoteOn(note, vel); },
        [this](int note) { audioProcessor.injectUiNoteOff(note); });
    addAndMakeVisible(*keyboard);

    syncModeButtons();
    syncTextureButtons();
    setOpaque(true);
    setSize(1120, 680);
    startTimerHz(30);
}

DreadXAudioProcessorEditor::~DreadXAudioProcessorEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void DreadXAudioProcessorEditor::selectPreset(int index) {
    audioProcessor.setCurrentProgram(index);
    presetCombo.setSelectedId(index + 1, juce::dontSendNotification);
    syncModeButtons();
    syncTextureButtons();
    repaint();
}

void DreadXAudioProcessorEditor::syncModeButtons() {
    int modeIdx = 0;
    if (auto* v = audioProcessor.getAPVTS().getRawParameterValue(dreadx::ParamIds::mode)) {
        modeIdx = static_cast<int>(std::lround(v->load(std::memory_order_relaxed)));
    }
    for (int i = 0; i < dreadx::kNumEngineModes; ++i) {
        const bool want = (i == modeIdx);
        auto& btn = modeButtons[static_cast<size_t>(i)];
        if (btn.getToggleState() != want)
            btn.setToggleState(want, juce::dontSendNotification);
    }
}

void DreadXAudioProcessorEditor::syncTextureButtons() {
    int texIdx = 0;
    if (auto* v = audioProcessor.getAPVTS().getRawParameterValue(dreadx::ParamIds::textureType)) {
        texIdx = static_cast<int>(std::lround(v->load(std::memory_order_relaxed)));
    }
    for (int i = 0; i < dreadx::kNumTextureTypes; ++i) {
        const bool want = (i == texIdx);
        auto& btn = textureButtons[static_cast<size_t>(i)];
        if (btn.getToggleState() != want)
            btn.setToggleState(want, juce::dontSendNotification);
    }
}

void DreadXAudioProcessorEditor::timerCallback() {
    if (!isShowing())
        return;
    syncModeButtons();
    syncTextureButtons();
    if (chaosOrb) chaosOrb->advanceVisual(1.0f / 30.0f);
    if (outputMeter) outputMeter->refresh();

    bool holdOn = false;
    if (auto* v = audioProcessor.getAPVTS().getRawParameterValue(dreadx::ParamIds::droneHold))
        holdOn = v->load(std::memory_order_relaxed) > 0.5f;
    bool freezeOn = false;
    if (auto* v = audioProcessor.getAPVTS().getRawParameterValue(dreadx::ParamIds::abyssFreeze))
        freezeOn = v->load(std::memory_order_relaxed) > 0.5f;
    if (!toggleInit_ || holdOn != lastHoldOn_) {
        lastHoldOn_ = holdOn;
        if (holdButton) holdButton->repaint();
    }
    if (!toggleInit_ || freezeOn != lastFreezeOn_) {
        lastFreezeOn_ = freezeOn;
        if (freezeButton) freezeButton->repaint();
    }
    toggleInit_ = true;

    const auto& eng = audioProcessor.getEngine();
    const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
        return eng.isNoteActive(n);
    });
    if (!(keyMask == lastKeyMask_)) {
        lastKeyMask_ = keyMask;
        if (keyboard) keyboard->repaint();
    }
}

void DreadXAudioProcessorEditor::refreshVisualsForCapture(float dtSeconds) {
    presetCombo.setSelectedId(audioProcessor.getCurrentProgram() + 1, juce::dontSendNotification);
    syncModeButtons();
    syncTextureButtons();
    if (bowPressureKnob) bowPressureKnob->syncFromParam();
    if (sloshWarpKnob) sloshWarpKnob->syncFromParam();
    if (dissonanceKnob) dissonanceKnob->syncFromParam();
    if (metallicDecayKnob) metallicDecayKnob->syncFromParam();
    if (metalFader) metalFader->syncFromParam();
    if (droneFader) droneFader->syncFromParam();
    if (textureFader) textureFader->syncFromParam();
    if (tapeCorruptKnob) tapeCorruptKnob->syncFromParam();
    if (abyssSizeKnob) abyssSizeKnob->syncFromParam();
    if (ghostShiftKnob) ghostShiftKnob->syncFromParam();
    if (fxMixKnob) fxMixKnob->syncFromParam();
    if (attackKnob) attackKnob->syncFromParam();
    if (masterGainKnob) masterGainKnob->syncFromParam();
    if (chaosOrb) chaosOrb->advanceVisual(dtSeconds, true);
    if (outputMeter) outputMeter->refresh();
    if (holdButton) holdButton->repaint();
    if (freezeButton) freezeButton->repaint();
    if (keyboard) keyboard->repaint();
}

void DreadXAudioProcessorEditor::paint(juce::Graphics& g) {
    using namespace dreadx::ui;

    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg) {
    // Deep obsidian canvas with subtle atmospheric vignette
    bg.fillAll(DreadPalette::obsidianBg);
    {
        juce::ColourGradient vig(DreadPalette::panelCharcoal.withAlpha(0.55f), 560.0f, 260.0f,
                                 DreadPalette::obsidianBg, 560.0f, 700.0f, true);
        bg.setGradientFill(vig);
        bg.fillRect(getLocalBounds());
    }

    // --- Top Bar Surface (0..62) ---
    bg.setColour(DreadPalette::topBarBg);
    bg.fillRect(0, 0, getWidth(), 62);
    bg.setColour(DreadPalette::hairline);
    bg.drawHorizontalLine(62, 0.0f, static_cast<float>(getWidth()));

    // Signature vertical blood-crimson monolith bar on far left
    bg.setColour(DreadPalette::bloodCrimson);
    bg.fillRect(0, 12, 4, 38);

    // Stark DREADX sculptural wordmark with tight surgical kerning
    const juce::Font wordmarkFont(juce::FontOptions(24.0f).withStyle("Bold"));
    bg.setFont(wordmarkFont);
    const float dreadW = juce::GlyphArrangement::getStringWidth(wordmarkFont, "DREAD");
    bg.setColour(DreadPalette::paleSilver);
    bg.drawText("DREAD", juce::Rectangle<float>(16.0f, 8.0f, dreadW + 4.0f, 28.0f), juce::Justification::centredLeft, false);
    bg.setColour(DreadPalette::emberCrimson);
    bg.drawText("X", juce::Rectangle<float>(16.0f + dreadW + 1.0f, 8.0f, 24.0f, 28.0f), juce::Justification::centredLeft, false);

    bg.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
    bg.setColour(DreadPalette::dimSilver);
    bg.drawText("PURE-DSP HORROR SYNTH", juce::Rectangle<float>(17.0f, 37.0f, 170.0f, 14.0f), juce::Justification::centredLeft, false);

    // --- Three Main Architectural Zone Panels (y = 70..524, h = 454) ---
    auto drawPanel = [&](juce::Rectangle<float> r, const juce::String& heading, const juce::String& rightTag = {}) {
        bg.setColour(DreadPalette::panelCharcoal);
        bg.fillRoundedRectangle(r, 6.0f);
        bg.setColour(DreadPalette::hairline);
        bg.drawRoundedRectangle(r, 6.0f, 1.0f);

        // Heading bar
        bg.setFont(juce::FontOptions(10.0f).withStyle("Bold"));
        bg.setColour(DreadPalette::ghostSilver);
        bg.drawText(heading, juce::Rectangle<float>(r.getX() + 14.0f, r.getY() + 9.0f, r.getWidth() - 28.0f, 16.0f),
                   juce::Justification::centredLeft, false);

        if (rightTag.isNotEmpty()) {
            bg.setFont(juce::FontOptions(9.0f).withStyle("Bold"));
            bg.setColour(DreadPalette::oxidizedRust.brighter(0.25f));
            bg.drawText(rightTag, juce::Rectangle<float>(r.getX() + 14.0f, r.getY() + 9.0f, r.getWidth() - 28.0f, 16.0f),
                       juce::Justification::centredRight, false);
        }

        // Subtle rust-tinted accent underline
        bg.setColour(DreadPalette::hairline);
        bg.drawHorizontalLine(static_cast<int>(r.getY() + 29.0f), r.getX() + 12.0f, r.getRight() - 12.0f);
        bg.setColour(DreadPalette::oxidizedRust);
        bg.drawHorizontalLine(static_cast<int>(r.getY() + 29.0f), r.getX() + 12.0f, r.getX() + 54.0f);
    };

    const juce::Rectangle<float> leftPanel  (16.0f,  70.0f, 348.0f, 454.0f);
    const juce::Rectangle<float> centerPanel(376.0f, 70.0f, 368.0f, 454.0f);
    const juce::Rectangle<float> rightPanel (756.0f, 70.0f, 348.0f, 454.0f);

    drawPanel(leftPanel,   "PHYSICAL EXCITER & TENSION");
    drawPanel(centerPanel, "DREAD MACRO", "CC1 MOD WHEEL");
    drawPanel(rightPanel,  "CORRUPTION & ABYSSAL SPACE");

    // Horizontal internal dividers in Left & Right zones above lower strips
    bg.setColour(DreadPalette::hairline);
    bg.drawHorizontalLine(348, leftPanel.getX() + 12.0f, leftPanel.getRight() - 12.0f);
    bg.drawHorizontalLine(348, rightPanel.getX() + 12.0f, rightPanel.getRight() - 12.0f);

    bg.setFont(juce::FontOptions(9.5f).withStyle("Bold"));
    bg.setColour(DreadPalette::dimSilver);
    bg.drawText("LAYER MIXERS", juce::Rectangle<float>(leftPanel.getX() + 14.0f, 355.0f, 200.0f, 14.0f),
               juce::Justification::centredLeft, false);
    bg.drawText("ENVELOPE & ABYSS CONTROL", juce::Rectangle<float>(rightPanel.getX() + 14.0f, 355.0f, 220.0f, 14.0f),
               juce::Justification::centredLeft, false);

    // Center zone lower descriptor & Layer C Texture label
    bg.setColour(DreadPalette::hairline);
    bg.drawHorizontalLine(452, centerPanel.getX() + 14.0f, centerPanel.getRight() - 14.0f);

    bg.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
    bg.setColour(DreadPalette::dimSilver);
    bg.drawText("BOW  /  DISSONANCE  /  TAPE  /  SUB  /  ABYSS",
               juce::Rectangle<float>(centerPanel.getX() + 12.0f, 424.0f, centerPanel.getWidth() - 24.0f, 16.0f),
               juce::Justification::centred, false);

    bg.setFont(juce::FontOptions(9.5f).withStyle("Bold"));
    bg.setColour(DreadPalette::ghostSilver);
    bg.drawText("LAYER C TEXTURE SOURCE",
               juce::Rectangle<float>(centerPanel.getX() + 14.0f, 459.0f, centerPanel.getWidth() - 28.0f, 14.0f),
               juce::Justification::centred, false);

    // --- Bottom Keyboard Frame (y = 532..668) ---
    const juce::Rectangle<float> kbFrame(16.0f, 532.0f, 1088.0f, 136.0f);
    bg.setColour(DreadPalette::panelCharcoal);
    bg.fillRoundedRectangle(kbFrame, 6.0f);
    bg.setColour(DreadPalette::hairline);
    bg.drawRoundedRectangle(kbFrame, 6.0f, 1.0f);

    bg.setFont(juce::FontOptions(9.0f).withStyle("Bold"));
    bg.setColour(DreadPalette::dimSilver);
    bg.drawText("C1 - C6  PLAYABLE KEYBOARD",
               juce::Rectangle<float>(kbFrame.getX() + 12.0f, kbFrame.getY() + 4.0f, 240.0f, 14.0f),
               juce::Justification::centredLeft, false);
    bg.drawText("CLICK / DRAG OR MIDI  |  CC1 MOD WHEEL DRIVES DREAD",
               juce::Rectangle<float>(kbFrame.getRight() - 360.0f, kbFrame.getY() + 4.0f, 348.0f, 14.0f),
               juce::Justification::centredRight, false);
    });
}

void DreadXAudioProcessorEditor::resized() {
    if (!holdButton || !keyboard) return;
    // --- Top Bar (y = 15, h = 32) ---
    prevPresetBtn.setBounds(196, 15, 24, 32);
    presetCombo.setBounds(222, 15, 198, 32);
    nextPresetBtn.setBounds(422, 15, 24, 32);

    // 5 Mode selector buttons (x = 456..881, 83px each + 2px gap)
    int modeX = 456;
    for (int i = 0; i < dreadx::kNumEngineModes; ++i) {
        modeButtons[static_cast<size_t>(i)].setBounds(modeX, 15, 83, 32);
        modeX += 85;
    }

    holdButton->setBounds(890, 15, 80, 32);
    outputMeter->setBounds(980, 15, 124, 32);

    // --- Left Zone (x = 16..364) ---
    bowPressureKnob->setBounds(26, 108, 160, 114);
    sloshWarpKnob->setBounds(194, 108, 160, 114);
    dissonanceKnob->setBounds(26, 226, 160, 114);
    metallicDecayKnob->setBounds(194, 226, 160, 114);

    // Layer Mixers (3 vertical faders: y = 374..514, h = 140)
    metalFader->setBounds(26, 374, 106, 140);
    droneFader->setBounds(137, 374, 106, 140);
    textureFader->setBounds(248, 374, 106, 140);

    // --- Center Zone (x = 376..744) ---
    chaosOrb->setBounds(408, 112, 304, 304);

    // 4 Texture source buttons (x = 390..730, y = 478, h = 32)
    int texX = 390;
    for (int i = 0; i < dreadx::kNumTextureTypes; ++i) {
        textureButtons[static_cast<size_t>(i)].setBounds(texX, 478, 82, 32);
        texX += 86;
    }

    // --- Right Zone (x = 756..1104) ---
    tapeCorruptKnob->setBounds(766, 108, 160, 114);
    abyssSizeKnob->setBounds(934, 108, 160, 114);
    ghostShiftKnob->setBounds(766, 226, 160, 114);
    fxMixKnob->setBounds(934, 226, 160, 114);

    // Envelope & Abyss Control (y = 378..514)
    attackKnob->setBounds(766, 382, 106, 126);
    freezeButton->setBounds(879, 386, 102, 118);
    masterGainKnob->setBounds(988, 382, 106, 126);

    // --- Bottom Keyboard (inside kbFrame) ---
    keyboard->setBounds(22, 552, 1076, 110);
}
