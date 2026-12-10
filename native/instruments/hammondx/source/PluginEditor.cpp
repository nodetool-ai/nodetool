#include "PluginEditor.h"
#include "dsp/HammondConstants.h"
#include "Presets.h"

using namespace hammondx;

HammondXEditor::HammondXEditor(HammondXProcessor& p)
    : AudioProcessorEditor(&p),
      processor_(p),
      keyboard_(p.getKeyboardState(), juce::MidiKeyboardComponent::horizontalKeyboard,
                p.getHostHeldNotes(), Palette::amberGlow, juce::Colour(0xFFFFF4D6))
{
    setLookAndFeel(&lookAndFeel_);

    auto& apvts = processor_.getAPVTS();

    // Preset ComboBox
    const auto& presets = getFactoryPresets();
    for (size_t i = 0; i < presets.size(); ++i) {
        presetBox_.addItem(presets[i].name + "  [" + presets[i].category + "]", static_cast<int>(i) + 1);
    }
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox_.onChange = [this]() {
        const int idx = presetBox_.getSelectedId() - 1;
        if (idx >= 0) {
            processor_.loadPreset(idx);
        }
    };
    addAndMakeVisible(presetBox_);

    // Build 9 Upper + 2 Pedal + 9 Lower tactile drawbars!
    const std::array<float, 9> defUpper = {8, 8, 8, 0, 0, 0, 0, 0, 0};
    const std::array<float, 9> defLower = {8, 3, 8, 0, 0, 0, 0, 0, 0};

    for (int i = 0; i < 9; ++i) {
        upperDrawbars_[i] = std::make_unique<DrawbarComponent>(
            apvts, "upper_db_" + juce::String(i), kDrawbarLabels[i], kDrawbarColorType[i], defUpper[i]);
        addAndMakeVisible(*upperDrawbars_[i]);

        lowerDrawbars_[i] = std::make_unique<DrawbarComponent>(
            apvts, "lower_db_" + juce::String(i), kDrawbarLabels[i], kDrawbarColorType[i], defLower[i]);
        addAndMakeVisible(*lowerDrawbars_[i]);
    }

    pedalDrawbars_[0] = std::make_unique<DrawbarComponent>(apvts, "pedal_db_0", "16'", 0, 8.0f);
    pedalDrawbars_[1] = std::make_unique<DrawbarComponent>(apvts, "pedal_db_1", "8'", 1, 6.0f);
    addAndMakeVisible(*pedalDrawbars_[0]);
    addAndMakeVisible(*pedalDrawbars_[1]);

    // Live Leslie 122 Visualizer
    leslieVis_ = std::make_unique<LeslieVisualizer>(apvts);
    addAndMakeVisible(*leslieVis_);

    // Tilting B-3 Bakelite rocker tablets
    auto attachToggle = [&](RockerSwitch& btn, const juce::String& id,
                            std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment>& att) {
        addAndMakeVisible(btn);
        att = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, id, btn);
    };

    attachToggle(percOnBtn_, "perc_on", percOnAtt_);
    attachToggle(percSoftBtn_, "perc_soft", percSoftAtt_);
    attachToggle(percFastBtn_, "perc_fast", percFastAtt_);
    attachToggle(percThirdBtn_, "perc_third", percThirdAtt_);

    attachToggle(vibUpperBtn_, "vib_upper", vibUpperAtt_);
    attachToggle(vibLowerBtn_, "vib_lower", vibLowerAtt_);
    attachToggle(foldbackBtn_, "lower_foldback", foldbackAtt_);
    attachToggle(splitBtn_, "split_enabled", splitAtt_);
    attachToggle(leslieBypassBtn_, "leslie_bypass", leslieBypassAtt_);

    // Scanner Vibrato / Chorus Selector
    vibratoModeBox_.addItemList({"OFF", "V1", "C1", "V2", "C2", "V3", "C3"}, 1);
    addAndMakeVisible(vibratoModeBox_);
    vibratoModeAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        apvts, "vib_mode", vibratoModeBox_);

    vibratoModeLabel_.setText("SCANNER VIB/CHORUS", juce::dontSendNotification);
    vibratoModeLabel_.setJustificationType(juce::Justification::centred);
    vibratoModeLabel_.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
    vibratoModeLabel_.setColour(juce::Label::textColourId, Palette::mutedText);
    addAndMakeVisible(vibratoModeLabel_);

    // Vintage Bakelite Rotary Knobs
    initKnob(keyClickKnob_, "key_click", "KEY CLICK");
    initKnob(leakageKnob_, "leakage", "LEAKAGE");
    initKnob(genAgeKnob_, "gen_age", "GEN AGE");

    initKnob(swellKnob_, "swell", "SWELL");
    initKnob(driveKnob_, "drive", "TUBE DRIVE");
    initKnob(bodyWarmthKnob_, "body_warmth", "IRON BODY");

    initKnob(hornBalKnob_, "leslie_horn_level", "HORN BAL");
    initKnob(micDistKnob_, "leslie_mic_dist", "MIC DIST");
    initKnob(stereoWidthKnob_, "leslie_width", "STEREO");
    initKnob(cabResKnob_, "leslie_cab_res", "CAB RES");

    initKnob(reverbMixKnob_, "reverb_mix", "SPRING MIX");
    initKnob(reverbDecayKnob_, "reverb_decay", "DECAY");
    initKnob(masterKnob_, "master_gain", "MASTER");

    // Interactive Playable 61-Key Manual (C2..C7)
    keyboard_.setAvailableRange(36, 96);
    keyboard_.setOctaveForMiddleC(4);
    keyboard_.setKeyWidth(19.0f);
    keyboard_.setColour(juce::MidiKeyboardComponent::whiteNoteColourId, juce::Colour(0xFFF3EAD8));
    keyboard_.setColour(juce::MidiKeyboardComponent::blackNoteColourId, juce::Colour(0xFF1D1815));
    keyboard_.setColour(juce::MidiKeyboardComponent::keySeparatorLineColourId, juce::Colour(0xFF8C7B65));
    keyboard_.setColour(juce::MidiKeyboardComponent::mouseOverKeyOverlayColourId, Palette::amberGlow.withAlpha(0.35f));
    keyboard_.setColour(juce::MidiKeyboardComponent::keyDownOverlayColourId, Palette::amberGlow.withAlpha(0.75f));
    addAndMakeVisible(keyboard_);

    setOpaque(true);
    setSize(1160, 690);
    startTimerHz(30);
}

HammondXEditor::~HammondXEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void HammondXEditor::initKnob(LabeledKnob& knob, const juce::String& paramId, const juce::String& name) {
    knob.slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    knob.slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    addAndMakeVisible(knob.slider);

    knob.label.setText(name, juce::dontSendNotification);
    knob.label.setJustificationType(juce::Justification::centred);
    knob.label.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
    knob.label.setColour(juce::Label::textColourId, Palette::ivoryText.withAlpha(0.85f));
    addAndMakeVisible(knob.label);

    knob.attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.getAPVTS(), paramId, knob.slider);
}

void HammondXEditor::syncFromProcessor() {
    const bool bypassed = processor_.getAPVTS().getRawParameterValue("leslie_bypass")->load() > 0.5f;
    leslieVis_->updateTelemetry(
        processor_.getHornAngle(),
        processor_.getDrumAngle(),
        processor_.getHornRpm(),
        processor_.getDrumRpm(),
        bypassed);

    uiMeterL_ = processor_.getMeterLevelL();
    uiMeterR_ = processor_.getMeterLevelR();

    const int desiredPresetId = processor_.getCurrentProgram() + 1;
    if (presetBox_.getSelectedId() != desiredPresetId) {
        presetBox_.setSelectedId(desiredPresetId, juce::dontSendNotification);
    }
}

void HammondXEditor::timerCallback() {
    processor_.flushPendingMidiCcToHost();
    if (!isShowing())
        return;
    const float prevL = uiMeterL_;
    const float prevR = uiMeterR_;
    syncFromProcessor();
    keyboard_.pollHostNotes();
    const float curL = uiMeterL_ < 1.0e-4f ? 0.0f : uiMeterL_;
    const float curR = uiMeterR_ < 1.0e-4f ? 0.0f : uiMeterR_;
    uiMeterL_ = curL;
    uiMeterR_ = curR;
    if (nt::levelChanged(prevL, curL) || nt::levelChanged(prevR, curR)) {
        repaint(getWidth() - 180, 14, 155, 32);
    }
}

void HammondXEditor::paint(juce::Graphics& g) {
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg) {
    auto full = getLocalBounds().toFloat();

    // 1. Mahogany Walnut Cabinet Frame
    juce::ColourGradient woodGrad(
        Palette::mahoganyMid, 0.0f, 0.0f,
        Palette::mahoganyDark, 0.0f, full.getHeight(), false);
    bg.setGradientFill(woodGrad);
    bg.fillRect(full);

    // Subtle wood grain horizontal streaks along top & side cheeks
    bg.setColour(Palette::mahoganyLight.withAlpha(0.18f));
    for (int y = 4; y < getHeight(); y += 9) {
        bg.drawHorizontalLine(y, 0.0f, full.getWidth());
    }

    // Main brushed dark-bronze console faceplate inset inside mahogany cheek blocks
    auto faceplate = full.reduced(16.0f, 10.0f);
    bg.setColour(Palette::panelBg);
    bg.fillRoundedRectangle(faceplate, 10.0f);
    bg.setColour(Palette::brassGold.withAlpha(0.55f));
    bg.drawRoundedRectangle(faceplate, 10.0f, 1.5f);

    // Header bar emblem & title
    bg.setColour(Palette::brassGold);
    bg.setFont(juce::Font(juce::FontOptions(24.0f, juce::Font::bold)));
    bg.drawText("HAMMONDX", 32, 16, 175, 28, juce::Justification::centredLeft);

    bg.setColour(Palette::ivoryText.withAlpha(0.75f));
    bg.setFont(juce::Font(juce::FontOptions(11.0f, juce::Font::plain)));
    bg.drawText("91-TONEWHEEL B-3  |  AO-28 TUBE  |  LESLIE 122", 205, 22, 340, 18, juce::Justification::centredLeft);

    // Section cards: Drawbar Deck & Lower Control Console
    auto drawSectionCard = [&](juce::Rectangle<int> area, const juce::String& title) {
        auto rf = area.toFloat();
        bg.setColour(Palette::panelCard);
        bg.fillRoundedRectangle(rf, 7.0f);
        bg.setColour(Palette::panelBorder);
        bg.drawRoundedRectangle(rf, 7.0f, 1.0f);

        bg.setColour(Palette::brassGold.withAlpha(0.88f));
        bg.setFont(juce::Font(juce::FontOptions(10.5f, juce::Font::bold)));
        bg.drawText(title, area.getX() + 8, area.getY() + 4, area.getWidth() - 16, 15, juce::Justification::centred);
    };

    // Drawbar deck frames (matching resized() layout)
    drawSectionCard({ 28, 56, 368, 224 }, "UPPER MANUAL DRAWBARS");
    drawSectionCard({ 404, 56, 94, 224 }, "PEDALS");
    drawSectionCard({ 506, 56, 368, 224 }, "LOWER MANUAL DRAWBARS");

    // Bottom console control groups
    drawSectionCard({ 28, 290, 260, 268 }, "HARMONIC PERCUSSION & VIBRATO");
    drawSectionCard({ 298, 290, 250, 268 }, "TONEWHEEL GENERATOR");
    drawSectionCard({ 558, 290, 250, 268 }, "AO-28 TUBE PREAMP & SWELL");
    drawSectionCard({ 818, 290, 314, 268 }, "LESLIE 122 CABINET & SPRING REVERB");
    });

    // Warm Vintage Stereo Output VU Bars in top-right header (dynamic overlay)
    const juce::Rectangle<int> vuRect(getWidth() - 180, 14, 155, 32);
    if (g.getClipBounds().intersects(vuRect)) {
        auto drawVu = [&](float x, float y, float w, float h, float level, const char* ch) {
            g.setColour(Palette::mutedText);
            g.setFont(juce::Font(juce::FontOptions(9.0f, juce::Font::bold)));
            g.drawText(ch, static_cast<int>(x - 12), static_cast<int>(y - 1), 10, static_cast<int>(h + 2), juce::Justification::centred);

            g.setColour(juce::Colour(0xFF0D0A08));
            g.fillRoundedRectangle(x, y, w, h, 2.5f);

            const float clamped = std::clamp(level, 0.0f, 1.0f);
            const float fillW = w * clamped;
            if (fillW > 1.0f) {
                juce::ColourGradient vuGrad(Palette::jewelGreen, x, y, Palette::jewelRed, x + w, y, false);
                vuGrad.addColour(0.65, Palette::amberGlow);
                g.setGradientFill(vuGrad);
                g.fillRoundedRectangle(x, y, fillW, h, 2.5f);
            }
        };
        const float vuX = static_cast<float>(getWidth()) - 154.0f;
        drawVu(vuX, 18.0f, 122.0f, 8.0f, uiMeterL_, "L");
        drawVu(vuX, 30.0f, 122.0f, 8.0f, uiMeterR_, "R");
    }
}

void HammondXEditor::resized() {
    // Top Header: Preset Selector
    presetBox_.setBounds(560, 17, 360, 26);

    // Drawbar Deck (Upper 9 | Pedal 2 | Lower 9)
    const int dbY = 78;
    const int dbH = 194;
    const int dbW = 38;
    for (int i = 0; i < 9; ++i) {
        upperDrawbars_[i]->setBounds(38 + i * 39, dbY, dbW, dbH);
        lowerDrawbars_[i]->setBounds(516 + i * 39, dbY, dbW, dbH);
    }
    pedalDrawbars_[0]->setBounds(412, dbY, dbW, dbH);
    pedalDrawbars_[1]->setBounds(452, dbY, dbW, dbH);

    // Top-right Live Leslie 122 Visualizer + Half-Moon Switch
    leslieVis_->setBounds(884, 56, 248, 224);

    // Card 1: Harmonic Percussion & Scanner Vibrato/Chorus (28, 290, 260, 268)
    percOnBtn_.setBounds(40, 316, 114, 46);
    percSoftBtn_.setBounds(162, 316, 114, 46);
    percFastBtn_.setBounds(40, 370, 114, 46);
    percThirdBtn_.setBounds(162, 370, 114, 46);

    vibratoModeLabel_.setBounds(40, 428, 236, 14);
    vibratoModeBox_.setBounds(40, 445, 236, 28);
    vibUpperBtn_.setBounds(40, 486, 114, 48);
    vibLowerBtn_.setBounds(162, 486, 114, 48);

    // Helper to place a labeled rotary knob cleanly
    auto placeKnob = [](LabeledKnob& k, int x, int y, int size) {
        k.slider.setBounds(x, y, size, size);
        k.label.setBounds(x - 6, y + size - 2, size + 12, 16);
    };

    // Card 2: Tonewheel Generator (298, 290, 250, 268)
    placeKnob(keyClickKnob_, 312, 326, 70);
    placeKnob(leakageKnob_, 390, 326, 70);
    placeKnob(genAgeKnob_, 468, 326, 70);
    foldbackBtn_.setBounds(316, 448, 102, 50);
    splitBtn_.setBounds(430, 448, 102, 50);

    // Card 3: AO-28 Tube Preamp & Expression Swell (558, 290, 250, 268)
    placeKnob(swellKnob_, 574, 326, 70);
    placeKnob(driveKnob_, 652, 326, 70);
    placeKnob(bodyWarmthKnob_, 730, 326, 70);
    // Larger focal feel: place Master & Leslie Bypass cleanly inside Card 3/4
    placeKnob(masterKnob_, 645, 434, 78);

    // Card 4: Leslie 122 Cabinet & Vintage Spring Reverb (818, 290, 314, 268)
    placeKnob(hornBalKnob_, 830, 322, 66);
    placeKnob(micDistKnob_, 904, 322, 66);
    placeKnob(stereoWidthKnob_, 978, 322, 66);
    placeKnob(cabResKnob_, 1052, 322, 66);

    placeKnob(reverbMixKnob_, 836, 434, 68);
    placeKnob(reverbDecayKnob_, 918, 434, 68);
    leslieBypassBtn_.setBounds(1004, 446, 112, 50);

    // Bottom Playable 61-Key Waterfall Manual (36 white keys C2..C7 stretched edge-to-edge!)
    const int kbWidth = getWidth() - 56;
    keyboard_.setKeyWidth(static_cast<float>(kbWidth) / 36.0f);
    keyboard_.setBounds(28, 568, kbWidth, 106);
}
