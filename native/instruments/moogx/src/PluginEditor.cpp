#include "PluginEditor.h"

#include <array>

namespace moogx {

namespace {
constexpr int kEditorWidth  = 1280;
constexpr int kEditorHeight = 656;

// Panel layout coordinates (aligned pixel-exact across paint() and resized())
constexpr int kCheekW       = 24;
constexpr int kTopWoodH     = 10;
constexpr int kBotWoodH     = 12;
constexpr int kUtilY        = 10;
constexpr int kUtilH        = 40;
constexpr int kPanelY       = 54;
constexpr int kPanelH       = 414;
constexpr int kMidWoodY     = 468;
constexpr int kMidWoodH     = 8;
constexpr int kDeckY        = 476;
constexpr int kDeckH        = 168;

// 5 Upper Faceplate Section X-boundaries (total width = 1232 from x=24 to x=1256)
constexpr int kSecCtrlX     = 24;   constexpr int kSecCtrlW = 176; // 24..200
constexpr int kSecOscX      = 200;  constexpr int kSecOscW  = 368; // 200..568
constexpr int kSecMixX      = 568;  constexpr int kSecMixW  = 250; // 568..818
constexpr int kSecModX      = 818;  constexpr int kSecModW  = 280; // 818..1098
constexpr int kSecOutX      = 1098; constexpr int kSecOutW  = 158; // 1098..1256

constexpr int kLeftHandX    = 24;   constexpr int kLeftHandW = 204; // 24..228
constexpr int kKbdDividerX  = 228;  constexpr int kKbdDividerW = 8;
constexpr int kKbdX         = 236;  constexpr int kKbdW      = 1020; // 236..1256
} // namespace

MoogXAudioProcessorEditor::MoogXAudioProcessorEditor(MoogXAudioProcessor& p)
    : AudioProcessorEditor(&p), processor_(p)
{
    setLookAndFeel(&lookAndFeel_);

    // Configure top utility bar controls
    presetPrevBtn_.onClick = [this] {
        const int count = processor_.getNumPrograms();
        if (count > 0)
        {
            const int next = (processor_.getCurrentPresetIndex() - 1 + count) % count;
            processor_.applyFactoryPreset(next);
            updatePresetCombo();
        }
    };
    presetNextBtn_.onClick = [this] {
        const int count = processor_.getNumPrograms();
        if (count > 0)
        {
            const int next = (processor_.getCurrentPresetIndex() + 1) % count;
            processor_.applyFactoryPreset(next);
            updatePresetCombo();
        }
    };

    const auto& presets = getFactoryPresets();
    for (int i = 0; i < static_cast<int>(presets.size()); ++i)
        presetBox_.addItem(presets[static_cast<size_t>(i)].name, i + 1);
    presetBox_.onChange = [this] {
        const int sel = presetBox_.getSelectedItemIndex();
        if (sel >= 0 && sel != processor_.getCurrentPresetIndex())
            processor_.applyFactoryPreset(sel);
    };

    voiceModeBox_.addItemList({ "MONO", "POLY 4", "PARA 3" }, 1);
    priorityBox_.addItemList({ "LOW", "LAST", "HIGH" }, 1);
    retriggerBox_.addItemList({ "SINGLE", "MULTI" }, 1);

    auto configureMiniSlider = [this](juce::Slider& s) {
        s.setSliderStyle(juce::Slider::LinearHorizontal);
        s.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        s.setColour(juce::Slider::trackColourId, ui::palette::rockerBlueOn);
        s.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff25282F));
        s.setColour(juce::Slider::thumbColourId, ui::palette::silkscreen);
        addAndMakeVisible(s);
    };
    configureMiniSlider(delayMixSlider_);
    configureMiniSlider(delayTimeSlider_);
    configureMiniSlider(delayFbSlider_);
    configureMiniSlider(reverbMixSlider_);

    addAndMakeVisible(presetPrevBtn_);
    addAndMakeVisible(presetNextBtn_);
    addAndMakeVisible(presetBox_);
    addAndMakeVisible(voiceModeBox_);
    addAndMakeVisible(priorityBox_);
    addAndMakeVisible(retriggerBox_);

    // Section 1: Controllers
    addAndMakeVisible(tuneKnob_);
    addAndMakeVisible(glideKnob_);
    addAndMakeVisible(modMixKnob_);
    addAndMakeVisible(lfoRateKnob_);
    addAndMakeVisible(oscModSwitch_);
    addAndMakeVisible(filterModSwitch_);
    addAndMakeVisible(osc3CtrlSwitch_);
    addAndMakeVisible(modAltSwitch_);

    // Section 2: Oscillator Bank
    addAndMakeVisible(osc1RangeKnob_);
    addAndMakeVisible(driftKnob_);
    addAndMakeVisible(osc1WaveKnob_);
    addAndMakeVisible(osc2RangeKnob_);
    addAndMakeVisible(osc2FreqKnob_);
    addAndMakeVisible(osc2WaveKnob_);
    addAndMakeVisible(osc3RangeKnob_);
    addAndMakeVisible(osc3FreqKnob_);
    addAndMakeVisible(osc3WaveKnob_);

    // Double-click defaults for bipolar detune & tune knobs
    tuneKnob_.setDoubleClickDefault(0.0);
    osc2FreqKnob_.setDoubleClickDefault(0.0);
    osc3FreqKnob_.setDoubleClickDefault(0.0);

    // Section 3: Mixer
    addAndMakeVisible(osc1VolKnob_);
    addAndMakeVisible(osc2VolKnob_);
    addAndMakeVisible(osc3VolKnob_);
    addAndMakeVisible(overloadVolKnob_);
    addAndMakeVisible(noiseVolKnob_);
    addAndMakeVisible(osc1OnSwitch_);
    addAndMakeVisible(osc2OnSwitch_);
    addAndMakeVisible(osc3OnSwitch_);
    addAndMakeVisible(overloadOnSwitch_);
    addAndMakeVisible(noiseOnSwitch_);
    addAndMakeVisible(noisePinkSwitch_);
    addAndMakeVisible(overloadLed_);

    // Section 4: Modifiers
    addAndMakeVisible(cutoffKnob_);
    addAndMakeVisible(emphasisKnob_);
    addAndMakeVisible(contourAmtKnob_);
    addAndMakeVisible(kbd1Switch_);
    addAndMakeVisible(kbd2Switch_);
    addAndMakeVisible(bassCompSwitch_);
    addAndMakeVisible(fAtkKnob_);
    addAndMakeVisible(fDecKnob_);
    addAndMakeVisible(fSusKnob_);
    addAndMakeVisible(aAtkKnob_);
    addAndMakeVisible(aDecKnob_);
    addAndMakeVisible(aSusKnob_);

    // Section 5: Output
    addAndMakeVisible(scope_);
    addAndMakeVisible(mainVolKnob_);
    addAndMakeVisible(a440Switch_);

    // Lower Performance Deck
    addAndMakeVisible(glideOnSwitch_);
    addAndMakeVisible(decayOnSwitch_);
    addAndMakeVisible(pitchWheel_);
    addAndMakeVisible(modWheel_);
    addAndMakeVisible(keyboard_);

    pitchWheel_.onValueChange = [this](float v) {
        processor_.setUiPitchBend(v);
    };
    modWheel_.onValueChange = [this](float v) {
        if (auto* param = processor_.getApvts().getParameter(paramId::modWheel))
            param->setValueNotifyingHost(v);
    };

    keyboard_.isNoteHeldProvider = [this](int note) { return processor_.isNoteHeldForUi(note); };
    keyboard_.onNoteOn = [this](int note, float vel) {
        processor_.injectUiNoteOn(note, vel);
    };
    keyboard_.onNoteOff = [this](int note) {
        processor_.injectUiNoteOff(note);
    };

    setupAttachments();
    updatePresetCombo();

    setOpaque(true);
    setSize(kEditorWidth, kEditorHeight);
    refreshVisualState();
    startTimerHz(30);
}

MoogXAudioProcessorEditor::~MoogXAudioProcessorEditor()
{
    stopTimer();
    setLookAndFeel(nullptr);
}

void MoogXAudioProcessorEditor::setupAttachments()
{
    auto& apvts = processor_.getApvts();

    auto bindSlider = [&](const char* id, juce::Slider& s) {
        sliderAtts_.push_back(std::make_unique<SliderAtt>(apvts, id, s));
        sliderSyncs_.push_back({ id, &s });
    };
    auto bindButton = [&](const char* id, juce::Button& b) {
        buttonAtts_.push_back(std::make_unique<ButtonAtt>(apvts, id, b));
        buttonSyncs_.push_back({ id, &b });
    };
    auto bindCombo = [&](const char* id, juce::ComboBox& c) {
        comboAtts_.push_back(std::make_unique<ComboAtt>(apvts, id, c));
        comboSyncs_.push_back({ id, &c });
    };

    // Controllers
    bindSlider(paramId::masterTune,   tuneKnob_.getSlider());
    bindSlider(paramId::glideTime,    glideKnob_.getSlider());
    bindSlider(paramId::modMix,       modMixKnob_.getSlider());
    bindSlider(paramId::lfoRate,      lfoRateKnob_.getSlider());
    bindButton(paramId::oscModOn,     oscModSwitch_);
    bindButton(paramId::filterModOn,  filterModSwitch_);
    bindButton(paramId::osc3KbdCtrl,  osc3CtrlSwitch_);
    bindButton(paramId::modAltSource, modAltSwitch_);
    bindButton(paramId::glideOn,      glideOnSwitch_);
    bindButton(paramId::decaySwitchOn,decayOnSwitch_);

    // Oscillators
    bindSlider(paramId::osc1Range,    osc1RangeKnob_.getSlider());
    bindSlider(paramId::analogDrift,  driftKnob_.getSlider());
    bindSlider(paramId::osc1Wave,     osc1WaveKnob_.getSlider());
    bindSlider(paramId::osc2Range,    osc2RangeKnob_.getSlider());
    bindSlider(paramId::osc2Freq,     osc2FreqKnob_.getSlider());
    bindSlider(paramId::osc2Wave,     osc2WaveKnob_.getSlider());
    bindSlider(paramId::osc3Range,    osc3RangeKnob_.getSlider());
    bindSlider(paramId::osc3Freq,     osc3FreqKnob_.getSlider());
    bindSlider(paramId::osc3Wave,     osc3WaveKnob_.getSlider());

    // Mixer
    bindSlider(paramId::mixOsc1Vol,     osc1VolKnob_.getSlider());
    bindButton(paramId::mixOsc1On,      osc1OnSwitch_);
    bindSlider(paramId::mixOsc2Vol,     osc2VolKnob_.getSlider());
    bindButton(paramId::mixOsc2On,      osc2OnSwitch_);
    bindSlider(paramId::mixOsc3Vol,     osc3VolKnob_.getSlider());
    bindButton(paramId::mixOsc3On,      osc3OnSwitch_);
    bindSlider(paramId::mixOverloadVol, overloadVolKnob_.getSlider());
    bindButton(paramId::mixOverloadOn,  overloadOnSwitch_);
    bindSlider(paramId::mixNoiseVol,    noiseVolKnob_.getSlider());
    bindButton(paramId::mixNoiseOn,     noiseOnSwitch_);
    bindButton(paramId::noisePink,      noisePinkSwitch_);

    // Modifiers
    bindSlider(paramId::filterCutoff,   cutoffKnob_.getSlider());
    bindSlider(paramId::filterEmphasis, emphasisKnob_.getSlider());
    bindSlider(paramId::filterContour,  contourAmtKnob_.getSlider());
    bindButton(paramId::filterKbd1,     kbd1Switch_);
    bindButton(paramId::filterKbd2,     kbd2Switch_);
    bindButton(paramId::filterBassComp, bassCompSwitch_);
    bindSlider(paramId::fEnvAttack,     fAtkKnob_.getSlider());
    bindSlider(paramId::fEnvDecay,      fDecKnob_.getSlider());
    bindSlider(paramId::fEnvSustain,    fSusKnob_.getSlider());
    bindSlider(paramId::aEnvAttack,     aAtkKnob_.getSlider());
    bindSlider(paramId::aEnvDecay,      aDecKnob_.getSlider());
    bindSlider(paramId::aEnvSustain,    aSusKnob_.getSlider());

    // Output & Utility
    bindSlider(paramId::mainVolume,     mainVolKnob_.getSlider());
    bindButton(paramId::a440On,         a440Switch_);
    bindCombo (paramId::voiceMode,      voiceModeBox_);
    bindCombo (paramId::notePriority,   priorityBox_);
    bindCombo (paramId::retriggerMode,  retriggerBox_);

    // Companion Studio FX
    bindSlider(paramId::delayMix,       delayMixSlider_);
    bindSlider(paramId::delayTime,      delayTimeSlider_);
    bindSlider(paramId::delayFeedback,  delayFbSlider_);
    bindSlider(paramId::reverbMix,      reverbMixSlider_);
}

void MoogXAudioProcessorEditor::updatePresetCombo()
{
    const int idx = processor_.getCurrentPresetIndex();
    presetBox_.setSelectedItemIndex(idx, juce::dontSendNotification);
}

void MoogXAudioProcessorEditor::syncControlsFromApvts()
{
    auto& apvts = processor_.getApvts();
    for (const auto& s : sliderSyncs_)
    {
        if (auto* p = apvts.getRawParameterValue(s.id))
        {
            const double v = static_cast<double>(p->load(std::memory_order_relaxed));
            if (std::fabs(s.control->getValue() - v) > 1.0e-5)
                s.control->setValue(v, juce::dontSendNotification);
        }
    }
    for (const auto& b : buttonSyncs_)
    {
        if (auto* p = apvts.getRawParameterValue(b.id))
        {
            const bool on = p->load(std::memory_order_relaxed) >= 0.5f;
            if (b.control->getToggleState() != on)
                b.control->setToggleState(on, juce::dontSendNotification);
        }
    }
    for (const auto& c : comboSyncs_)
    {
        if (auto* p = apvts.getRawParameterValue(c.id))
        {
            const int idx = static_cast<int>(std::lround(p->load(std::memory_order_relaxed)));
            if (c.control->getSelectedItemIndex() != idx)
                c.control->setSelectedItemIndex(idx, juce::dontSendNotification);
        }
    }
}

void MoogXAudioProcessorEditor::refreshVisualState()
{
    syncControlsFromApvts();
    auto& synth = processor_.getSynth();

    std::array<float, MoogSynth::kScopeSize> scopeBuf {};
    synth.copyScopeData(scopeBuf.data(), MoogSynth::kScopeSize);
    scope_.pushSamples(scopeBuf.data(), MoogSynth::kScopeSize);

    overloadLed_.setLevel(synth.getOverloadLevel());

    // Sync Mod Wheel and Pitch Wheel visuals with APVTS/MIDI state
    if (auto* mw = processor_.getApvts().getRawParameterValue(paramId::modWheel))
        modWheel_.setValue(mw->load(std::memory_order_relaxed), false);
    pitchWheel_.setValue(processor_.getPitchBendNormalized(), false);

    // Sync 44-key keyboard active MIDI highlights
    for (int n = ui::MoogKeyboard::kStartNote; n <= ui::MoogKeyboard::kEndNote; ++n)
        keyboard_.setExternalNoteState(n, processor_.isNoteHeldForUi(n));

    if (presetBox_.getSelectedItemIndex() != processor_.getCurrentPresetIndex())
        updatePresetCombo();
}

void MoogXAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;
    refreshVisualState();
}

void MoogXAudioProcessorEditor::resized()
{
    // ---- Top Studio Utility Bar (y = 10..50) ----
    const int uY = kUtilY + 8;
    const int uH = 24;
    presetPrevBtn_.setBounds(198, uY, 24, uH);
    presetBox_.setBounds    (224, uY, 212, uH);
    presetNextBtn_.setBounds(438, uY, 24, uH);

    voiceModeBox_.setBounds (512, uY, 76, uH);
    priorityBox_.setBounds  (626, uY, 64, uH);
    retriggerBox_.setBounds (728, uY, 70, uH);

    // Compact Studio FX sliders on right of top utility bar
    delayMixSlider_.setBounds (884,  uY + 3, 58, 18);
    delayTimeSlider_.setBounds(978,  uY + 3, 54, 18);
    delayFbSlider_.setBounds  (1058, uY + 3, 52, 18);
    reverbMixSlider_.setBounds(1166, uY + 3, 76, 18);

    // ---- Section 1: CONTROLLERS (x = 24..200) ----
    tuneKnob_.setBounds       (kSecCtrlX + 6,  88,  80, 96);
    glideKnob_.setBounds      (kSecCtrlX + 90, 88,  80, 96);
    modMixKnob_.setBounds     (kSecCtrlX + 6,  194, 80, 96);
    lfoRateKnob_.setBounds    (kSecCtrlX + 90, 194, 80, 96);

    oscModSwitch_.setBounds   (kSecCtrlX + 10, 308, 74, 66);
    filterModSwitch_.setBounds(kSecCtrlX + 92, 308, 74, 66);
    osc3CtrlSwitch_.setBounds (kSecCtrlX + 10, 384, 74, 66);
    modAltSwitch_.setBounds   (kSecCtrlX + 92, 384, 74, 74);

    // ---- Section 2: OSCILLATOR BANK (x = 200..568) ----
    const int oscRowY[3] = { 86, 212, 338 };
    const int oscCol1X = kSecOscX + 10;
    const int oscCol2X = kSecOscX + 132;
    const int oscCol3X = kSecOscX + 244;

    osc1RangeKnob_.setBounds(oscCol1X, oscRowY[0], 116, 118);
    driftKnob_.setBounds    (oscCol2X + 10, oscRowY[0] + 10, 88, 98);
    osc1WaveKnob_.setBounds (oscCol3X, oscRowY[0], 116, 118);

    osc2RangeKnob_.setBounds(oscCol1X, oscRowY[1], 116, 118);
    osc2FreqKnob_.setBounds (oscCol2X + 6, oscRowY[1] + 6, 98, 106);
    osc2WaveKnob_.setBounds (oscCol3X, oscRowY[1], 116, 118);

    osc3RangeKnob_.setBounds(oscCol1X, oscRowY[2], 116, 118);
    osc3FreqKnob_.setBounds (oscCol2X + 6, oscRowY[2] + 6, 98, 106);
    osc3WaveKnob_.setBounds (oscCol3X, oscRowY[2], 116, 118);

    // ---- Section 3: MIXER (x = 568..818) ----
    const int mixLeftKnobX  = kSecMixX + 6;
    const int mixLeftSwX    = kSecMixX + 86;
    const int mixRightSwX   = kSecMixX + 126;
    const int mixRightKnobX = kSecMixX + 166;

    osc1VolKnob_.setBounds    (mixLeftKnobX,  94,  78, 96);
    osc1OnSwitch_.setBounds   (mixLeftSwX,    108, 38, 66);
    overloadOnSwitch_.setBounds(mixRightSwX,  108, 38, 66);
    overloadVolKnob_.setBounds(mixRightKnobX, 94,  78, 96);

    osc2VolKnob_.setBounds    (mixLeftKnobX,  218, 78, 96);
    osc2OnSwitch_.setBounds   (mixLeftSwX,    232, 38, 66);
    noiseOnSwitch_.setBounds  (mixRightSwX,   232, 38, 66);
    noiseVolKnob_.setBounds   (mixRightKnobX, 218, 78, 96);

    osc3VolKnob_.setBounds    (mixLeftKnobX,  344, 78, 96);
    osc3OnSwitch_.setBounds   (mixLeftSwX,    358, 38, 66);
    noisePinkSwitch_.setBounds(mixRightSwX,   354, 38, 74);
    overloadLed_.setBounds    (mixRightKnobX + 4, 360, 70, 66);

    // ---- Section 4: MODIFIERS (x = 818..1098) ----
    const int modColX[3] = { kSecModX + 8, kSecModX + 98, kSecModX + 188 };

    cutoffKnob_.setBounds     (modColX[0], 92,  84, 94);
    emphasisKnob_.setBounds   (modColX[1], 92,  84, 94);
    contourAmtKnob_.setBounds (modColX[2], 92,  84, 94);

    kbd1Switch_.setBounds     (modColX[0] + 6, 190, 72, 50);
    kbd2Switch_.setBounds     (modColX[1] + 6, 190, 72, 50);
    bassCompSwitch_.setBounds (modColX[2] + 6, 190, 72, 50);

    fAtkKnob_.setBounds       (modColX[0], 246, 84, 94);
    fDecKnob_.setBounds       (modColX[1], 246, 84, 94);
    fSusKnob_.setBounds       (modColX[2], 246, 84, 94);

    aAtkKnob_.setBounds       (modColX[0], 366, 84, 94);
    aDecKnob_.setBounds       (modColX[1], 366, 84, 94);
    aSusKnob_.setBounds       (modColX[2], 366, 84, 94);

    // ---- Section 5: OUTPUT (x = 1098..1256) ----
    scope_.setBounds       (kSecOutX + 10, 92,  138, 74);
    mainVolKnob_.setBounds (kSecOutX + 27, 190, 104, 108);
    a440Switch_.setBounds  (kSecOutX + 40, 306, 78,  74);

    // ---- Lower Performance Deck (y = 476..644) ----
    glideOnSwitch_.setBounds(kLeftHandX + 24, kDeckY + 6,  68, 52);
    decayOnSwitch_.setBounds(kLeftHandX + 112,kDeckY + 6,  68, 52);
    pitchWheel_.setBounds   (kLeftHandX + 26, kDeckY + 60, 64, 102);
    modWheel_.setBounds     (kLeftHandX + 114,kDeckY + 60, 64, 102);

    keyboard_.setBounds     (kKbdX, kDeckY + 2, kKbdW, kDeckH - 4);
}

void MoogXAudioProcessorEditor::paint(juce::Graphics& g)
{
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg)
    {
    const auto full = getLocalBounds().toFloat();

    // 1. Matte Charcoal Anodized Aluminum Chassis Base
    {
        juce::ColourGradient panelGrad(ui::palette::panelTop, 0.0f, static_cast<float>(kPanelY),
                                       ui::palette::panelBottom, 0.0f, static_cast<float>(kEditorHeight), false);
        bg.setGradientFill(panelGrad);
        bg.fillRect(full);
    }

    // 2. Iconic American Walnut Wood Cabinet (Side Cheeks, Top Cap, Mid Trim, Bottom Rail, Keyboard Cheek)
    ui::MoogLookAndFeel::drawWalnutRect(bg, { 0.0f, 0.0f, static_cast<float>(kCheekW), static_cast<float>(kEditorHeight) }, true);
    ui::MoogLookAndFeel::drawWalnutRect(bg, { static_cast<float>(kEditorWidth - kCheekW), 0.0f, static_cast<float>(kCheekW), static_cast<float>(kEditorHeight) }, true);
    ui::MoogLookAndFeel::drawWalnutRect(bg, { static_cast<float>(kCheekW), 0.0f, static_cast<float>(kEditorWidth - 2 * kCheekW), static_cast<float>(kTopWoodH) }, false);
    ui::MoogLookAndFeel::drawWalnutRect(bg, { static_cast<float>(kCheekW), static_cast<float>(kMidWoodY), static_cast<float>(kEditorWidth - 2 * kCheekW), static_cast<float>(kMidWoodH) }, false);
    ui::MoogLookAndFeel::drawWalnutRect(bg, { static_cast<float>(kCheekW), static_cast<float>(kEditorHeight - kBotWoodH), static_cast<float>(kEditorWidth - 2 * kCheekW), static_cast<float>(kBotWoodH) }, false);
    ui::MoogLookAndFeel::drawWalnutRect(bg, { static_cast<float>(kKbdDividerX), static_cast<float>(kDeckY), static_cast<float>(kKbdDividerW), static_cast<float>(kDeckH) }, true);

    // 3. Sleek Dark Top Studio Utility Strip (y = 10..50)
    {
        const auto utilRect = juce::Rectangle<float>(static_cast<float>(kCheekW), static_cast<float>(kUtilY),
                                                     static_cast<float>(kEditorWidth - 2 * kCheekW), static_cast<float>(kUtilH));
        bg.setColour(ui::palette::utilityBg);
        bg.fillRect(utilRect);

        // Brushed chrome accent trim separating utility bar from iconic Model D faceplate
        bg.setColour(juce::Colour(0xff4E525B));
        bg.drawLine(utilRect.getX(), utilRect.getBottom(), utilRect.getRight(), utilRect.getBottom(), 1.2f);
        bg.setColour(juce::Colours::black.withAlpha(0.75f));
        bg.drawLine(utilRect.getX(), utilRect.getBottom() + 1.5f, utilRect.getRight(), utilRect.getBottom() + 1.5f, 2.0f);

        // Iconic MOOGX D vintage logo typography on left
        bg.setColour(ui::palette::silkscreen);
        bg.setFont(juce::Font(juce::FontOptions(19.0f).withStyle("Bold")));
        bg.drawText("MOOGX D", 34, kUtilY + 3, 118, 22, juce::Justification::centredLeft, false);

        bg.setColour(ui::palette::scopeTrace.withAlpha(0.9f));
        bg.setFont(juce::Font(juce::FontOptions(8.5f).withStyle("Bold")));
        bg.drawText("CIRCUIT-MODELED ANALOG", 35, kUtilY + 25, 152, 12, juce::Justification::centredLeft, false);

        // Compact utility labels
        bg.setColour(ui::palette::silkscreenDim);
        bg.setFont(juce::Font(juce::FontOptions(9.5f).withStyle("Bold")));
        bg.drawText("MODE", 474, kUtilY + 13, 36, 14, juce::Justification::centredRight, false);
        bg.drawText("PRIO", 594, kUtilY + 13, 30, 14, juce::Justification::centredRight, false);
        bg.drawText("TRIG", 696, kUtilY + 13, 30, 14, juce::Justification::centredRight, false);

        // Divider before Studio FX strip
        bg.setColour(juce::Colour(0xff383B42));
        bg.drawLine(810.0f, static_cast<float>(kUtilY + 7), 810.0f, static_cast<float>(kUtilY + kUtilH - 7), 1.0f);

        bg.setColour(ui::palette::scopeTrace.withAlpha(0.85f));
        bg.setFont(juce::Font(juce::FontOptions(9.0f).withStyle("Bold")));
        bg.drawText("FX", 818, kUtilY + 13, 20, 14, juce::Justification::centredLeft, false);

        bg.setColour(ui::palette::silkscreenDim);
        bg.setFont(juce::Font(juce::FontOptions(9.2f).withStyle("Bold")));
        bg.drawText("DELAY",  840, kUtilY + 13, 42, 14, juce::Justification::centredRight, false);
        bg.drawText("TIME",   944, kUtilY + 13, 32, 14, juce::Justification::centredRight, false);
        bg.drawText("FB",    1036, kUtilY + 13, 20, 14, juce::Justification::centredRight, false);
        bg.drawText("REVERB",1114, kUtilY + 13, 50, 14, juce::Justification::centredRight, false);
    }

    // 4. Subtle Brushed Anodized Horizontal Grain on Main Faceplate
    bg.setColour(juce::Colours::white.withAlpha(0.015f));
    for (int y = kPanelY; y < kPanelY + kPanelH; y += 3)
        bg.drawHorizontalLine(y, static_cast<float>(kCheekW), static_cast<float>(kEditorWidth - kCheekW));

    // 5. Iconic White Silkscreen Section Dividers & Headers
    const int divXs[4] = { kSecOscX, kSecMixX, kSecModX, kSecOutX };
    bg.setColour(ui::palette::dividerLine.withAlpha(0.72f));
    for (int dx : divXs)
        bg.drawLine(static_cast<float>(dx), static_cast<float>(kPanelY + 8),
                   static_cast<float>(dx), static_cast<float>(kPanelY + kPanelH - 8), 1.4f);

    // Header bar underline
    bg.setColour(ui::palette::dividerLine.withAlpha(0.42f));
    bg.drawLine(static_cast<float>(kCheekW + 10), static_cast<float>(kPanelY + 26),
               static_cast<float>(kEditorWidth - kCheekW - 10), static_cast<float>(kPanelY + 26), 1.0f);

    auto drawSectionTitle = [&](const juce::String& title, int x, int w) {
        bg.setColour(ui::palette::silkscreen);
        bg.setFont(juce::Font(juce::FontOptions(12.2f).withStyle("Bold")));
        bg.drawText(title, x, kPanelY + 5, w, 19, juce::Justification::centred, false);
    };

    drawSectionTitle("CONTROLLERS",     kSecCtrlX, kSecCtrlW);
    drawSectionTitle("OSCILLATOR BANK", kSecOscX,  kSecOscW);
    drawSectionTitle("MIXER",           kSecMixX,  kSecMixW);
    drawSectionTitle("MODIFIERS",       kSecModX,  kSecModW);
    drawSectionTitle("OUTPUT",          kSecOutX,  kSecOutW);

    // Oscillator Bank Row Dividers & Row Badges (OSC 1, OSC 2, OSC 3)
    const int oscRowDivY[2] = { 207, 333 };
    bg.setColour(ui::palette::dividerLine.withAlpha(0.22f));
    for (int ry : oscRowDivY)
        bg.drawLine(static_cast<float>(kSecOscX + 12), static_cast<float>(ry),
                   static_cast<float>(kSecOscX + kSecOscW - 12), static_cast<float>(ry), 1.0f);

    const char* oscTags[3] = { "OSC 1", "OSC 2", "OSC 3" };
    const int oscTagY[3] = { 188, 314, 440 };
    bg.setFont(juce::Font(juce::FontOptions(9.0f).withStyle("Bold")));
    for (int i = 0; i < 3; ++i)
    {
        const auto badge = juce::Rectangle<float>(static_cast<float>(kSecOscX + 8), static_cast<float>(oscTagY[i]), 36.0f, 14.0f);
        bg.setColour(juce::Colour(0xff23262C));
        bg.fillRoundedRectangle(badge, 2.5f);
        bg.setColour(ui::palette::dividerLine.withAlpha(0.35f));
        bg.drawRoundedRectangle(badge, 2.5f, 0.8f);
        bg.setColour(ui::palette::scopeTrace.withAlpha(0.95f));
        bg.drawText(oscTags[i], badge, juce::Justification::centred, false);
    }

    // Mixer subtle center guide lines
    bg.setColour(ui::palette::dividerLine.withAlpha(0.18f));
    bg.drawLine(static_cast<float>(kSecMixX + 12), 207.0f, static_cast<float>(kSecMixX + kSecMixW - 12), 207.0f, 1.0f);
    bg.drawLine(static_cast<float>(kSecMixX + 12), 333.0f, static_cast<float>(kSecMixX + kSecMixW - 12), 333.0f, 1.0f);

    // Modifiers Sub-Section Divider: FILTER vs LOUDNESS CONTOUR
    bg.setColour(ui::palette::dividerLine.withAlpha(0.48f));
    bg.drawLine(static_cast<float>(kSecModX + 10), 346.0f, static_cast<float>(kSecModX + kSecModW - 10), 346.0f, 1.1f);
    bg.setColour(ui::palette::silkscreen);
    bg.setFont(juce::Font(juce::FontOptions(10.0f).withStyle("Bold")));
    bg.drawText("LOUDNESS CONTOUR", kSecModX, 348, kSecModW, 15, juce::Justification::centred, false);

    // Output section scope caption + authentic vintage nameplate
    bg.setColour(ui::palette::silkscreenDim);
    bg.setFont(juce::Font(juce::FontOptions(8.6f).withStyle("Bold")));
    bg.drawText("WAVEFORM MONITOR", kSecOutX + 10, 169, 138, 12, juce::Justification::centred, false);

    // Vintage Brushed Metal Serial Plaque in bottom of Output section
    {
        const auto plaque = juce::Rectangle<float>(static_cast<float>(kSecOutX + 12), 392.0f, 134.0f, 62.0f);
        juce::ColourGradient metal(juce::Colour(0xff2B2E34), plaque.getX(), plaque.getY(),
                                   juce::Colour(0xff141619), plaque.getX(), plaque.getBottom(), false);
        bg.setGradientFill(metal);
        bg.fillRoundedRectangle(plaque, 4.0f);

        bg.setColour(ui::palette::knobSilverMid.withAlpha(0.65f));
        bg.drawRoundedRectangle(plaque, 4.0f, 1.1f);

        // Corner rivets
        bg.setColour(ui::palette::knobSilverMid);
        bg.fillEllipse(plaque.getX() + 5.0f, plaque.getY() + 5.0f, 3.5f, 3.5f);
        bg.fillEllipse(plaque.getRight() - 8.5f, plaque.getY() + 5.0f, 3.5f, 3.5f);
        bg.fillEllipse(plaque.getX() + 5.0f, plaque.getBottom() - 8.5f, 3.5f, 3.5f);
        bg.fillEllipse(plaque.getRight() - 8.5f, plaque.getBottom() - 8.5f, 3.5f, 3.5f);

        bg.setColour(ui::palette::silkscreen);
        bg.setFont(juce::Font(juce::FontOptions(13.5f).withStyle("Bold")));
        bg.drawText("MOOGX D", plaque.withTrimmedTop(8.0f).withHeight(18.0f), juce::Justification::centred, false);

        bg.setColour(ui::palette::scopeTrace);
        bg.setFont(juce::Font(juce::FontOptions(8.2f).withStyle("Bold")));
        bg.drawText("MODEL D SYNTHESIZER", plaque.withTrimmedTop(27.0f).withHeight(12.0f), juce::Justification::centred, false);

        bg.setColour(ui::palette::silkscreenDim);
        bg.setFont(juce::Font(juce::FontOptions(7.8f)));
        bg.drawText("ZERO-SAMPLE DSP  |  4x ZDF", plaque.withTrimmedTop(41.0f).withHeight(12.0f), juce::Justification::centred, false);
    }

    // 6. Lower Left-Hand Controller Panel Backdrop (dark brushed anodized aluminum)
    {
        const auto lhRect = juce::Rectangle<float>(static_cast<float>(kLeftHandX), static_cast<float>(kDeckY),
                                                   static_cast<float>(kLeftHandW), static_cast<float>(kDeckH));
        juce::ColourGradient lhGrad(juce::Colour(0xff1A1C20), lhRect.getX(), lhRect.getY(),
                                    juce::Colour(0xff111215), lhRect.getX(), lhRect.getBottom(), false);
        bg.setGradientFill(lhGrad);
        bg.fillRect(lhRect);
    }
    });
}

} // namespace moogx
