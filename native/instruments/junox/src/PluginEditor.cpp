#include "PluginEditor.h"
#include <algorithm>
#include <cmath>

namespace junox
{

using namespace ui;

JunoXAudioProcessorEditor::JunoXAudioProcessorEditor(JunoXAudioProcessor& proc)
    : AudioProcessorEditor(&proc),
      junoProcessor(proc),
      keyboard(proc.getKeyboardState())
{
    setLookAndFeel(&lookAndFeel);

    auto& apvts = junoProcessor.getApvts();

    auto configureVerticalFader = [&](juce::Slider& s, const char* paramId, bool steppedHpf = false) {
        s.setSliderStyle(juce::Slider::LinearVertical);
        s.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        if (steppedHpf)
            s.getProperties().set("steppedHpf", true);
        addAndMakeVisible(s);
        sliderAttachments.push_back(std::make_unique<SliderAttachment>(apvts, paramId, s));
    };

    auto configureHorizFader = [&](juce::Slider& s, const char* paramId) {
        s.setSliderStyle(juce::Slider::LinearHorizontal);
        s.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        addAndMakeVisible(s);
        sliderAttachments.push_back(std::make_unique<SliderAttachment>(apvts, paramId, s));
    };

    auto configureRotaryKnob = [&](juce::Slider& s, const char* paramId, bool accentRed = false) {
        s.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
        s.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        s.setRotaryParameters(juce::MathConstants<float>::pi * 1.25f,
                              juce::MathConstants<float>::pi * 2.75f, true);
        if (accentRed)
            s.getProperties().set("accentRed", true);
        addAndMakeVisible(s);
        sliderAttachments.push_back(std::make_unique<SliderAttachment>(apvts, paramId, s));
    };

    auto configureToggleBtn = [&](ui::JunoLedButton& btn, const char* paramId) {
        addAndMakeVisible(btn);
        buttonAttachments.push_back(std::make_unique<ButtonAttachment>(apvts, paramId, btn));
    };

    // Preset Display & Navigation
    addAndMakeVisible(patchDisplay);
    addAndMakeVisible(scopeDisplay);

    auto styleSmallNavBtn = [&](juce::TextButton& b) {
        b.setColour(juce::TextButton::buttonColourId, juce::Colour(0xFF282D36));
        b.setColour(juce::TextButton::buttonOnColourId, Palette::rolandRed);
        b.setColour(juce::TextButton::textColourOffId, Palette::silkscreen);
        addAndMakeVisible(b);
    };
    styleSmallNavBtn(prevPresetBtn);
    styleSmallNavBtn(nextPresetBtn);

    prevPresetBtn.onClick = [this]() {
        const int total = static_cast<int>(getFactoryPresets().size());
        const int next = (junoProcessor.getCurrentProgram() - 1 + total) % total;
        loadPresetIndex(next);
    };
    nextPresetBtn.onClick = [this]() {
        const int total = static_cast<int>(getFactoryPresets().size());
        const int next = (junoProcessor.getCurrentProgram() + 1) % total;
        loadPresetIndex(next);
    };

    const auto& presets = getFactoryPresets();
    for (int i = 0; i < static_cast<int>(presets.size()); ++i)
    {
        presetCombo.addItem(juce::String(presets[static_cast<size_t>(i)].bankCode) + "  " +
                                presets[static_cast<size_t>(i)].name,
                            i + 1);
    }
    presetCombo.setSelectedId(junoProcessor.getCurrentProgram() + 1, juce::dontSendNotification);
    presetCombo.onChange = [this]() {
        const int idx = presetCombo.getSelectedId() - 1;
        if (idx >= 0)
            loadPresetIndex(idx);
    };
    addAndMakeVisible(presetCombo);
    patchDisplay.setCode(presets[static_cast<size_t>(junoProcessor.getCurrentProgram())].bankCode);

    // Top Calibration & Master Knobs
    configureRotaryKnob(ageKnob, ParamIDs::analogAge, false);
    configureRotaryKnob(bbdNoiseKnob, ParamIDs::chorusNoise, false);
    configureRotaryKnob(velSensKnob, ParamIDs::velocitySens, false);
    configureRotaryKnob(glideKnob, ParamIDs::portamento, false);
    configureRotaryKnob(tuneKnob, ParamIDs::masterTune, false);
    configureRotaryKnob(masterVolKnob, ParamIDs::masterVol, true);
    configureToggleBtn(unisonBtn, ParamIDs::unison);

    // Arpeggio Section
    configureToggleBtn(arpOnBtn, ParamIDs::arpOn);
    configureToggleBtn(arpHoldBtn, ParamIDs::arpHold);
    configureToggleBtn(arpSyncBtn, ParamIDs::arpSync);
    arpModeSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::arpMode, juce::StringArray{ "UP", "U&D", "DN" });
    arpRangeSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::arpRange, juce::StringArray{ "1 OCT", "2 OCT", "3 OCT" });
    addAndMakeVisible(*arpModeSwitch);
    addAndMakeVisible(*arpRangeSwitch);
    configureVerticalFader(arpRateSlider, ParamIDs::arpRate);

    // LFO Section
    configureVerticalFader(lfoRateSlider, ParamIDs::lfoRate);
    configureVerticalFader(lfoDelaySlider, ParamIDs::lfoDelay);
    lfoTrigModeSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::lfoTrigMode, juce::StringArray{ "AUTO", "MAN" });
    addAndMakeVisible(*lfoTrigModeSwitch);

    // DCO Section
    auto setChoiceParam = [&](const char* id, int choiceIdx, int maxIdx) {
        if (auto* param = apvts.getParameter(id))
            param->setValueNotifyingHost(static_cast<float>(choiceIdx) / static_cast<float>(maxIdx));
        syncRadioButtonGroups();
    };

    dcoRange16Btn.setClickingTogglesState(false);
    dcoRange8Btn.setClickingTogglesState(false);
    dcoRange4Btn.setClickingTogglesState(false);
    dcoRange16Btn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::dcoRange, 0, 2); };
    dcoRange8Btn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::dcoRange, 1, 2); };
    dcoRange4Btn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::dcoRange, 2, 2); };
    addAndMakeVisible(dcoRange16Btn);
    addAndMakeVisible(dcoRange8Btn);
    addAndMakeVisible(dcoRange4Btn);

    configureToggleBtn(dcoPulseBtn, ParamIDs::dcoPulseOn);
    configureToggleBtn(dcoSawBtn, ParamIDs::dcoSawOn);
    configureVerticalFader(dcoLfoSlider, ParamIDs::dcoLfo);
    configureVerticalFader(dcoPwmSlider, ParamIDs::dcoPwm);
    dcoPwmModeSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::dcoPwmMode, juce::StringArray{ "LFO", "MAN", "ENV" });
    addAndMakeVisible(*dcoPwmModeSwitch);
    configureVerticalFader(dcoSubSlider, ParamIDs::dcoSubLevel);
    configureVerticalFader(dcoNoiseSlider, ParamIDs::dcoNoiseLevel);

    // HPF Section
    configureVerticalFader(hpfSlider, ParamIDs::hpfFreq, true);

    // VCF Section
    configureVerticalFader(vcfFreqSlider, ParamIDs::vcfFreq);
    configureVerticalFader(vcfResSlider, ParamIDs::vcfRes);
    vcfEnvPolSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::vcfEnvPol, juce::StringArray{ "+", "-" });
    addAndMakeVisible(*vcfEnvPolSwitch);
    configureVerticalFader(vcfEnvSlider, ParamIDs::vcfEnv);
    configureVerticalFader(vcfLfoSlider, ParamIDs::vcfLfo);
    configureVerticalFader(vcfKybdSlider, ParamIDs::vcfKybd);

    // VCA Section
    vcaModeSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::vcaMode, juce::StringArray{ "ENV", "GATE" });
    addAndMakeVisible(*vcaModeSwitch);
    configureVerticalFader(vcaLevelSlider, ParamIDs::vcaLevel);

    // ENV Section
    configureVerticalFader(envASlider, ParamIDs::envA);
    configureVerticalFader(envDSlider, ParamIDs::envD);
    configureVerticalFader(envSSlider, ParamIDs::envS);
    configureVerticalFader(envRSlider, ParamIDs::envR);

    // CHORUS Section (OFF / I / II / I+II)
    chorusOffBtn.setClickingTogglesState(false);
    chorus1Btn.setClickingTogglesState(false);
    chorus2Btn.setClickingTogglesState(false);
    chorus12Btn.setClickingTogglesState(false);
    chorusOffBtn.setShowLed(false);
    chorusOffBtn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::chorusMode, 0, 3); };
    chorus1Btn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::chorusMode, 1, 3); };
    chorus2Btn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::chorusMode, 2, 3); };
    chorus12Btn.onClick = [setChoiceParam]() { setChoiceParam(ParamIDs::chorusMode, 3, 3); };
    addAndMakeVisible(chorusOffBtn);
    addAndMakeVisible(chorus1Btn);
    addAndMakeVisible(chorus2Btn);
    addAndMakeVisible(chorus12Btn);

    // Bender & Bottom Panel
    configureHorizFader(bendDcoSlider, ParamIDs::bendDco);
    configureHorizFader(bendVcfSlider, ParamIDs::bendVcf);
    configureHorizFader(bendLfoSlider, ParamIDs::bendLfo);
    transposeSwitch = std::make_unique<JunoSlideSwitch>(apvts, ParamIDs::transpose, juce::StringArray{ "L", "M", "H" });
    addAndMakeVisible(*transposeSwitch);

    lfoTrigBtn.setShowLed(false);
    lfoTrigBtn.onStateChange = [this]() {
        junoProcessor.setUiLfoTrigger(lfoTrigBtn.isDown());
    };
    addAndMakeVisible(lfoTrigBtn);

    benderLever.onChange = [this](float bend, float mod) {
        junoProcessor.setUiPitchBend(bend);
        junoProcessor.setUiModWheel(mod);
    };
    addAndMakeVisible(benderLever);

    addAndMakeVisible(keyboard);

    syncRadioButtonGroups();
    setOpaque(true);
    setSize(1180, 560);
    startTimerHz(30);
}

JunoXAudioProcessorEditor::~JunoXAudioProcessorEditor()
{
    stopTimer();
    setLookAndFeel(nullptr);
}

void JunoXAudioProcessorEditor::loadPresetIndex(int index)
{
    junoProcessor.applyFactoryPreset(index);
    const auto& presets = getFactoryPresets();
    const int clamped = std::clamp(index, 0, static_cast<int>(presets.size()) - 1);
    patchDisplay.setCode(presets[static_cast<size_t>(clamped)].bankCode);
    presetCombo.setSelectedId(clamped + 1, juce::dontSendNotification);
    syncRadioButtonGroups();
}

void JunoXAudioProcessorEditor::syncRadioButtonGroups()
{
    auto& apvts = junoProcessor.getApvts();
    auto setIfChanged = [](juce::Button& b, bool want) {
        if (b.getToggleState() != want)
            b.setToggleState(want, juce::dontSendNotification);
    };

    if (auto* pRange = apvts.getRawParameterValue(ParamIDs::dcoRange))
    {
        const int r = static_cast<int>(std::lround(pRange->load()));
        setIfChanged(dcoRange16Btn, r == 0);
        setIfChanged(dcoRange8Btn, r == 1);
        setIfChanged(dcoRange4Btn, r == 2);
    }

    if (auto* pChorus = apvts.getRawParameterValue(ParamIDs::chorusMode))
    {
        const int c = static_cast<int>(std::lround(pChorus->load()));
        setIfChanged(chorusOffBtn, c == 0);
        setIfChanged(chorus1Btn, c == 1);
        setIfChanged(chorus2Btn, c == 2);
        setIfChanged(chorus12Btn, c == 3);
    }
}

void JunoXAudioProcessorEditor::refreshVisualState()
{
    auto& apvts = junoProcessor.getApvts();
    auto syncSlider = [&](juce::Slider& s, const char* id) {
        if (auto* p = apvts.getRawParameterValue(id))
            s.setValue(static_cast<double>(p->load()), juce::dontSendNotification);
    };
    auto syncBtn = [&](juce::Button& b, const char* id) {
        if (auto* p = apvts.getRawParameterValue(id))
            b.setToggleState(p->load() > 0.5f, juce::dontSendNotification);
    };

    syncSlider(ageKnob, ParamIDs::analogAge);
    syncSlider(bbdNoiseKnob, ParamIDs::chorusNoise);
    syncSlider(velSensKnob, ParamIDs::velocitySens);
    syncSlider(glideKnob, ParamIDs::portamento);
    syncSlider(tuneKnob, ParamIDs::masterTune);
    syncSlider(masterVolKnob, ParamIDs::masterVol);
    syncBtn(unisonBtn, ParamIDs::unison);

    syncBtn(arpOnBtn, ParamIDs::arpOn);
    syncBtn(arpHoldBtn, ParamIDs::arpHold);
    syncBtn(arpSyncBtn, ParamIDs::arpSync);
    syncSlider(arpRateSlider, ParamIDs::arpRate);

    syncSlider(lfoRateSlider, ParamIDs::lfoRate);
    syncSlider(lfoDelaySlider, ParamIDs::lfoDelay);

    syncBtn(dcoPulseBtn, ParamIDs::dcoPulseOn);
    syncBtn(dcoSawBtn, ParamIDs::dcoSawOn);
    syncSlider(dcoLfoSlider, ParamIDs::dcoLfo);
    syncSlider(dcoPwmSlider, ParamIDs::dcoPwm);
    syncSlider(dcoSubSlider, ParamIDs::dcoSubLevel);
    syncSlider(dcoNoiseSlider, ParamIDs::dcoNoiseLevel);

    syncSlider(hpfSlider, ParamIDs::hpfFreq);

    syncSlider(vcfFreqSlider, ParamIDs::vcfFreq);
    syncSlider(vcfResSlider, ParamIDs::vcfRes);
    syncSlider(vcfEnvSlider, ParamIDs::vcfEnv);
    syncSlider(vcfLfoSlider, ParamIDs::vcfLfo);
    syncSlider(vcfKybdSlider, ParamIDs::vcfKybd);

    syncSlider(vcaLevelSlider, ParamIDs::vcaLevel);

    syncSlider(envASlider, ParamIDs::envA);
    syncSlider(envDSlider, ParamIDs::envD);
    syncSlider(envSSlider, ParamIDs::envS);
    syncSlider(envRSlider, ParamIDs::envR);

    syncSlider(bendDcoSlider, ParamIDs::bendDco);
    syncSlider(bendVcfSlider, ParamIDs::bendVcf);
    syncSlider(bendLfoSlider, ParamIDs::bendLfo);

    if (arpModeSwitch)     arpModeSwitch->syncFromParam();
    if (arpRangeSwitch)    arpRangeSwitch->syncFromParam();
    if (lfoTrigModeSwitch) lfoTrigModeSwitch->syncFromParam();
    if (dcoPwmModeSwitch)  dcoPwmModeSwitch->syncFromParam();
    if (vcfEnvPolSwitch)   vcfEnvPolSwitch->syncFromParam();
    if (vcaModeSwitch)     vcaModeSwitch->syncFromParam();
    if (transposeSwitch)   transposeSwitch->syncFromParam();

    updateLiveVisuals();
}

void JunoXAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;
    updateLiveVisuals();
}

void JunoXAudioProcessorEditor::updateLiveVisuals()
{
    syncRadioButtonGroups();

    // Update live scope & 6-voice activity LEDs
    float scopeBuf[256];
    junoProcessor.getSynth().copyScopeData(scopeBuf, 256);
    scopeDisplay.pushWaveform(scopeBuf, 256,
                              junoProcessor.getSynth().getActiveVoiceCount(),
                              junoProcessor.getSynth().getPeakL(),
                              junoProcessor.getSynth().getPeakR());

    // Update LFO blinking LED indicator in LFO section header
    const float newBright = std::clamp(0.5f * (static_cast<float>(junoProcessor.getSynth().getLfoValue()) + 1.0f), 0.0f, 1.0f);
    if (std::abs(newBright - lfoLedBrightness) > 0.03f)
    {
        lfoLedBrightness = newBright;
        repaint(lfoBounds.withHeight(24));
    }

    // Keep patch display synchronized if host changed program
    const int idx = junoProcessor.getCurrentProgram();
    const auto& presets = getFactoryPresets();
    if (idx >= 0 && idx < static_cast<int>(presets.size()))
    {
        patchDisplay.setCode(presets[static_cast<size_t>(idx)].bankCode);
        if (presetCombo.getSelectedId() != idx + 1)
            presetCombo.setSelectedId(idx + 1, juce::dontSendNotification);
    }
}

void JunoXAudioProcessorEditor::resized()
{
    if (!arpModeSwitch || !arpRangeSwitch || !lfoTrigModeSwitch || !dcoPwmModeSwitch ||
        !vcfEnvPolSwitch || !vcaModeSwitch || !transposeSwitch)
        return;

    controlLabels.clear();
    auto addLabel = [&](juce::Rectangle<int> rect, const juce::String& text,
                        juce::Colour col = Palette::silkscreen, float size = 9.5f) {
        controlLabels.push_back({ rect, text, col, size });
    };

    // =========================================================================
    // TOP HEADER STRIP (y = 8 .. 80)
    // =========================================================================
    // Patch memory controls (x = 264 .. 554)
    patchDisplay.setBounds(270, 17, 52, 46);
    prevPresetBtn.setBounds(328, 17, 24, 21);
    nextPresetBtn.setBounds(328, 42, 24, 21);
    presetCombo.setBounds(358, 22, 188, 36);

    // Live Scope (x = 562 .. 714)
    scopeDisplay.setBounds(562, 15, 152, 50);

    // Calibration & Master Knobs (x = 728 .. 1144)
    const int knobY = 14;
    const int knobW = 44;
    const int knobH = 44;
    const int knobSpacing = 57;
    const int knobStartX = 732;

    auto placeTopKnob = [&](int idx, juce::Slider& knob, const char* label, juce::Colour col = Palette::silkscreenDim) {
        const int kx = knobStartX + idx * knobSpacing;
        knob.setBounds(kx, knobY, knobW, knobH);
        addLabel({ kx - 5, knobY + knobH + 1, knobW + 10, 14 }, label, col, 8.8f);
    };

    placeTopKnob(0, ageKnob, "AGE");
    placeTopKnob(1, bbdNoiseKnob, "BBD");
    placeTopKnob(2, velSensKnob, "VEL");
    placeTopKnob(3, glideKnob, "GLIDE");
    placeTopKnob(4, tuneKnob, "TUNE");
    placeTopKnob(5, masterVolKnob, "VOLUME", Palette::silkscreen);

    unisonBtn.setBounds(1082, 18, 60, 44);

    // =========================================================================
    // MAIN JUNO-60 CONTROL PANEL (y = 95 .. 384, height = 289)
    // =========================================================================
    const int panelY = 95;
    const int panelH = 289;
    const int gap = 4;

    int curX = 31;
    auto nextSection = [&](int w) {
        juce::Rectangle<int> r(curX, panelY, w, panelH);
        curX += w + gap;
        return r;
    };

    arpBounds    = nextSection(136);
    lfoBounds    = nextSection(126);
    dcoBounds    = nextSection(226);
    hpfBounds    = nextSection(62);
    vcfBounds    = nextSection(232);
    vcaBounds    = nextSection(86);
    envBounds    = nextSection(148);
    chorusBounds = nextSection(74);

    // Helper for placing vertical fader with crisp bottom label
    auto placeFader = [&](juce::Slider& slider, int x, int y, int w, int h, const char* label,
                          juce::Colour labelCol = Palette::silkscreen) {
        slider.setBounds(x, y, w, h);
        addLabel({ x - 4, y + h + 2, w + 8, 15 }, label, labelCol, 9.2f);
    };

    // --- 1. ARPEGGIO ---
    {
        const int sx = arpBounds.getX() + 6;
        arpOnBtn.setBounds(sx, panelY + 28, 38, 38);
        arpHoldBtn.setBounds(sx + 42, panelY + 28, 40, 38);
        arpSyncBtn.setBounds(sx + 86, panelY + 28, 38, 38);

        addLabel({ sx, panelY + 75, 58, 12 }, "MODE", Palette::silkscreenDim, 8.5f);
        arpModeSwitch->setBounds(sx + 2, panelY + 88, 56, 72);

        addLabel({ sx, panelY + 174, 58, 12 }, "RANGE", Palette::silkscreenDim, 8.5f);
        arpRangeSwitch->setBounds(sx + 2, panelY + 187, 62, 72);

        placeFader(arpRateSlider, arpBounds.getRight() - 48, panelY + 78, 38, 184, "RATE");
    }

    // --- 2. LFO ---
    {
        const int sx = lfoBounds.getX() + 6;
        placeFader(lfoRateSlider, sx, panelY + 34, 36, 228, "RATE");
        placeFader(lfoDelaySlider, sx + 39, panelY + 34, 36, 228, "DELAY");

        addLabel({ sx + 75, panelY + 86, 42, 12 }, "TRIG", Palette::silkscreenDim, 8.5f);
        lfoTrigModeSwitch->setBounds(sx + 75, panelY + 100, 44, 62);
    }

    // --- 3. DCO ---
    {
        const int sx = dcoBounds.getX() + 7;
        // Top button row: Range 16' / 8' / 4' + Waveform icon buttons PULSE / SAW
        addLabel({ sx, panelY + 22, 102, 11 }, "RANGE", Palette::silkscreenDim, 8.2f);
        dcoRange16Btn.setBounds(sx, panelY + 34, 32, 36);
        dcoRange8Btn.setBounds(sx + 35, panelY + 34, 32, 36);
        dcoRange4Btn.setBounds(sx + 70, panelY + 34, 32, 36);

        addLabel({ sx + 124, panelY + 22, 86, 11 }, "WAVEFORM", Palette::silkscreenDim, 8.2f);
        dcoPulseBtn.setBounds(sx + 126, panelY + 34, 39, 36);
        dcoSawBtn.setBounds(sx + 170, panelY + 34, 39, 36);

        // Lower fader & PWM switch row
        const int fy = panelY + 82;
        const int fh = 180;
        placeFader(dcoLfoSlider, sx + 1, fy, 36, fh, "LFO");
        placeFader(dcoPwmSlider, sx + 41, fy, 36, fh, "PWM");

        addLabel({ sx + 82, fy + 38, 46, 12 }, "MODE", Palette::silkscreenDim, 8.2f);
        dcoPwmModeSwitch->setBounds(sx + 83, fy + 52, 46, 74);

        placeFader(dcoSubSlider, sx + 132, fy, 36, fh, "SUB");
        placeFader(dcoNoiseSlider, sx + 172, fy, 36, fh, "NOISE");
    }

    // --- 4. HPF ---
    {
        const int fx = hpfBounds.getX() + 6;
        const int fy = panelY + 34;
        const int fh = 228;
        placeFader(hpfSlider, fx, fy, 34, fh, "FREQ");
        // Align stepped hardware markings (3, 2, 1, 0+) to exact fader tick Y centers:
        // trackTop = fy + 11, trackBot = fy + fh - 11 (span = 206 -> step = 68.67 px)
        const float trackTop = static_cast<float>(fy) + 11.0f;
        const float trackSpan = static_cast<float>(fh) - 22.0f;
        auto hpfMarkY = [&](int idxFromTop) {
            return static_cast<int>(std::lround(trackTop + (static_cast<float>(idxFromTop) / 3.0f) * trackSpan)) - 7;
        };
        addLabel({ fx + 34, hpfMarkY(0), 20, 14 }, "3", Palette::silkscreenDim, 9.0f);
        addLabel({ fx + 34, hpfMarkY(1), 20, 14 }, "2", Palette::silkscreenDim, 9.0f);
        addLabel({ fx + 34, hpfMarkY(2), 20, 14 }, "1", Palette::silkscreenDim, 9.0f);
        addLabel({ fx + 33, hpfMarkY(3), 22, 14 }, "0+", Palette::rolandOrange, 9.2f);
    }

    // --- 5. VCF ---
    {
        const int sx = vcfBounds.getX() + 6;
        const int fy = panelY + 34;
        const int fh = 228;
        placeFader(vcfFreqSlider, sx, fy, 36, fh, "FREQ");
        placeFader(vcfResSlider, sx + 38, fy, 36, fh, "RES");

        addLabel({ sx + 75, fy + 74, 32, 12 }, "POL", Palette::silkscreenDim, 8.2f);
        vcfEnvPolSwitch->setBounds(sx + 78, fy + 88, 32, 54);

        placeFader(vcfEnvSlider, sx + 110, fy, 36, fh, "ENV");
        placeFader(vcfLfoSlider, sx + 148, fy, 36, fh, "LFO");
        placeFader(vcfKybdSlider, sx + 186, fy, 36, fh, "KYBD");
    }

    // --- 6. VCA ---
    {
        const int sx = vcaBounds.getX() + 5;
        addLabel({ sx, panelY + 104, 42, 12 }, "MODE", Palette::silkscreenDim, 8.2f);
        vcaModeSwitch->setBounds(sx, panelY + 118, 44, 58);
        placeFader(vcaLevelSlider, sx + 43, panelY + 34, 35, 228, "LEVEL");
    }

    // --- 7. ENV ---
    {
        const int sx = envBounds.getX() + 5;
        const int fy = panelY + 34;
        const int fh = 228;
        placeFader(envASlider, sx, fy, 34, fh, "A");
        placeFader(envDSlider, sx + 35, fy, 34, fh, "D");
        placeFader(envSSlider, sx + 70, fy, 34, fh, "S");
        placeFader(envRSlider, sx + 105, fy, 34, fh, "R");
    }

    // --- 8. CHORUS ---
    {
        const int bx = chorusBounds.getX() + 9;
        const int bw = chorusBounds.getWidth() - 18;
        chorusOffBtn.setBounds(bx, panelY + 38, bw, 36);
        chorus1Btn.setBounds(bx, panelY + 90, bw, 46);
        chorus2Btn.setBounds(bx, panelY + 150, bw, 46);
        chorus12Btn.setBounds(bx, panelY + 210, bw, 46);
        addLabel({ chorusBounds.getX(), panelY + 264, chorusBounds.getWidth(), 14 }, "MN3009", Palette::silkscreenDim, 8.3f);
    }

    // =========================================================================
    // BOTTOM DECK: BENDER PANEL + PLAYABLE 4-OCTAVE KEYBOARD (y = 392 .. 550)
    // =========================================================================
    benderPanelBounds = { 31, 392, 217, 158 };
    {
        const int bx = benderPanelBounds.getX() + 8;
        const int by = benderPanelBounds.getY() + 20;

        auto placeMiniHoriz = [&](int row, juce::Slider& s, const char* lbl) {
            const int ry = by + row * 21;
            addLabel({ bx, ry + 2, 28, 16 }, lbl, Palette::silkscreenDim, 8.8f);
            s.setBounds(bx + 29, ry, 106, 20);
        };
        placeMiniHoriz(0, bendDcoSlider, "DCO");
        placeMiniHoriz(1, bendVcfSlider, "VCF");
        placeMiniHoriz(2, bendLfoSlider, "LFO");

        addLabel({ bx + 144, by - 2, 54, 11 }, "KEY TR", Palette::silkscreenDim, 8.0f);
        transposeSwitch->setBounds(bx + 154, by + 10, 38, 52);

        lfoTrigBtn.setBounds(bx, by + 68, 66, 24);
        benderLever.setBounds(bx, by + 96, 201, 36);
        // Let's give the bender lever a generous tall playable paddle next to LFO TRIG!
        lfoTrigBtn.setBounds(bx + 142, by + 68, 59, 58);
        benderLever.setBounds(bx, by + 68, 136, 58);
    }

    // Playable Vintage Keyboard (right of bender panel)
    keyboard.setBounds(256, 395, 893, 155);
    keyboard.setKeyWidth(893.0f / 29.0f);
}

void JunoXAudioProcessorEditor::drawWoodCheek(juce::Graphics& g, juce::Rectangle<float> area, bool isLeft) const
{
    juce::ColourGradient woodGrad(Palette::woodLight, area.getX(), area.getY(),
                                  Palette::woodDark, area.getRight(), area.getY(), false);
    woodGrad.addColour(0.45, Palette::woodMid);
    g.setGradientFill(woodGrad);
    g.fillRect(area);

    // Subtle procedural walnut woodgrain streaks
    g.setColour(juce::Colour(0xFF1E0D06).withAlpha(0.28f));
    for (int i = 0; i < 8; ++i)
    {
        const float gx = area.getX() + 3.0f + static_cast<float>(i) * 3.1f;
        g.drawLine(gx, area.getY(), gx + (i % 2 == 0 ? 1.5f : -1.5f), area.getBottom(), 1.0f);
    }

    // Inner bevel against brushed aluminum chassis
    const float edgeX = isLeft ? area.getRight() - 1.5f : area.getX() + 1.5f;
    g.setColour(juce::Colours::black.withAlpha(0.7f));
    g.drawLine(edgeX, area.getY(), edgeX, area.getBottom(), 2.0f);

    // Vintage brass/gunmetal side cheek screws
    auto drawScrew = [&](float cy) {
        const float cx = area.getCentreX();
        g.setColour(juce::Colour(0xFF1C1410));
        g.fillEllipse(cx - 4.0f, cy - 4.0f, 8.0f, 8.0f);
        g.setColour(juce::Colour(0xFF5C4B40));
        g.drawEllipse(cx - 3.5f, cy - 3.5f, 7.0f, 7.0f, 0.9f);
        g.drawLine(cx - 2.2f, cy - 1.5f, cx + 2.2f, cy + 1.5f, 1.0f);
    };
    drawScrew(24.0f);
    drawScrew(area.getBottom() - 24.0f);
}

void JunoXAudioProcessorEditor::drawSectionPanel(juce::Graphics& g,
                                                 juce::Rectangle<int> bounds,
                                                 const juce::String& title,
                                                 juce::Colour headerLeft,
                                                 juce::Colour headerRight) const
{
    const auto r = bounds.toFloat();

    // Subtle recessed module box
    g.setColour(Palette::panelInset.withAlpha(0.75f));
    g.fillRoundedRectangle(r, 3.0f);
    g.setColour(juce::Colour(0xFF343B47));
    g.drawRoundedRectangle(r.reduced(0.5f), 3.0f, 1.0f);

    // Authentic Juno-60 vibrant color header strip at top of section!
    const auto headerRect = r.withHeight(19.0f).reduced(1.0f, 1.0f);
    if (headerLeft == headerRight)
    {
        g.setColour(headerLeft);
        g.fillRoundedRectangle(headerRect, 2.0f);
    }
    else
    {
        // Dual color bar (e.g. Roland Blue + Red on Chorus / LFO!)
        g.setColour(headerLeft);
        g.fillRoundedRectangle(headerRect.withWidth(headerRect.getWidth() * 0.5f + 2.0f), 2.0f);
        g.setColour(headerRight);
        g.fillRoundedRectangle(headerRect.withTrimmedLeft(headerRect.getWidth() * 0.5f), 2.0f);
    }

    // Crisp bold uppercase section title
    g.setColour(juce::Colours::white);
    g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
    g.drawText(title, headerRect.toNearestInt(), juce::Justification::centred);
}

void JunoXAudioProcessorEditor::paint(juce::Graphics& g)
{
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg)
    {
    const auto totalBounds = getLocalBounds().toFloat();

    // 1. Brushed charcoal-slate aluminum front panel
    juce::ColourGradient chassisGrad(juce::Colour(0xFF23272E), 0.0f, 0.0f,
                                     juce::Colour(0xFF171A1F), 0.0f, totalBounds.getBottom(), false);
    bg.setGradientFill(chassisGrad);
    bg.fillRect(totalBounds);

    // Subtle horizontal brushed-metal micro-lines
    bg.setColour(juce::Colours::white.withAlpha(0.015f));
    for (int y = 0; y < getHeight(); y += 3)
        bg.drawHorizontalLine(y, 26.0f, static_cast<float>(getWidth() - 26));

    // 2. Walnut wood end cheeks
    drawWoodCheek(bg, { 0.0f, 0.0f, 26.0f, totalBounds.getHeight() }, true);
    drawWoodCheek(bg, { totalBounds.getWidth() - 26.0f, 0.0f, 26.0f, totalBounds.getHeight() }, false);

    // 3. Top Nameplate & Iconic Roland Racing Stripes
    {
        // JUNO-X 60 bold retro nameplate
        bg.setColour(Palette::silkscreen);
        bg.setFont(juce::FontOptions(24.0f, juce::Font::bold));
        bg.drawText("JUNO-X", 36, 12, 118, 28, juce::Justification::centredLeft);

        // Signature red "60" badge
        bg.setColour(Palette::rolandRed);
        bg.fillRoundedRectangle(152.0f, 14.0f, 44.0f, 24.0f, 3.0f);
        bg.setColour(juce::Colours::white);
        bg.setFont(juce::FontOptions(18.0f, juce::Font::bold));
        bg.drawText("60", 152, 14, 44, 24, juce::Justification::centred);

        bg.setColour(Palette::silkscreenDim);
        bg.setFont(juce::FontOptions(8.4f, juce::Font::bold));
        bg.drawText("POLYPHONIC SYNTHESIZER  |  IR3109 + MN3009", 36, 44, 226, 14, juce::Justification::centredLeft);

        // Mini red/blue badge accent bar under logo
        bg.setColour(Palette::rolandRed);
        bg.fillRect(36.0f, 61.0f, 110.0f, 3.0f);
        bg.setColour(Palette::rolandBlue);
        bg.fillRect(148.0f, 61.0f, 104.0f, 3.0f);

        // Patch Memory Header Micro-Label
        bg.setColour(Palette::silkscreenDim);
        bg.setFont(juce::FontOptions(8.5f, juce::Font::bold));
        bg.drawText("PATCH MEMORY", 270, 65, 276, 12, juce::Justification::centredLeft);
        bg.drawText("ANALOG MONITOR", 562, 66, 152, 12, juce::Justification::centred);

        // Calibration box subtle divider
        bg.setColour(juce::Colour(0xFF323843));
        bg.drawVerticalLine(722, 14.0f, 74.0f);

        // Twin Roland racing stripe separator across full panel width!
        bg.setColour(Palette::rolandRed);
        bg.fillRect(26.0f, 83.0f, static_cast<float>(getWidth() - 52), 2.5f);
        bg.setColour(Palette::rolandBlue);
        bg.fillRect(26.0f, 86.5f, static_cast<float>(getWidth() - 52), 2.5f);
    }

    // 4. Eight Iconic Juno-60 Module Sections
    drawSectionPanel(bg, arpBounds,    "ARPEGGIO", Palette::rolandBlue, Palette::rolandBlue);
    drawSectionPanel(bg, lfoBounds,    "LFO",      Palette::rolandBlue, Palette::rolandRed);
    drawSectionPanel(bg, dcoBounds,    "DCO",      Palette::rolandRed,  Palette::rolandRed);
    drawSectionPanel(bg, hpfBounds,    "HPF",      Palette::rolandBlue, Palette::rolandBlue);
    drawSectionPanel(bg, vcfBounds,    "VCF",      Palette::rolandRed,  Palette::rolandRed);
    drawSectionPanel(bg, vcaBounds,    "VCA",      Palette::rolandBlue, Palette::rolandBlue);
    drawSectionPanel(bg, envBounds,    "ENV",      Palette::rolandRed,  Palette::rolandRed);
    drawSectionPanel(bg, chorusBounds, "CHORUS",   Palette::rolandBlue, Palette::rolandRed);

    // 5. Bottom Deck: Bender Panel & Vintage Red Keybed Felt Strip
    drawSectionPanel(bg, benderPanelBounds, "DCO / VCF BENDER", juce::Colour(0xFF39414F), juce::Colour(0xFF39414F));

    // Recessed black keybed frame + authentic crimson red felt strip above keys!
    bg.setColour(juce::Colour(0xFF0A0B0E));
    bg.fillRoundedRectangle(253.0f, 391.0f, 899.0f, 161.0f, 3.0f);
    bg.setColour(juce::Colour(0xFF9E1F1A)); // Iconic vintage Roland red felt strip!
    bg.fillRect(256.0f, 392.0f, 893.0f, 3.5f);

    // 6. Crisp Silkscreen Control Labels
    for (const auto& lbl : controlLabels)
    {
        bg.setColour(lbl.colour);
        bg.setFont(juce::FontOptions(lbl.fontSize, juce::Font::bold));
        bg.drawFittedText(lbl.text, lbl.bounds, juce::Justification::centred, 1);
    }
    });

    // Live blinking red LFO LED embedded in LFO header right corner (painted over cache)
    if (g.getClipBounds().intersects(lfoBounds.withHeight(24)))
    {
        const float lx = static_cast<float>(lfoBounds.getRight() - 14);
        const float ly = static_cast<float>(lfoBounds.getY() + 10);
        g.setColour(juce::Colour(0xFF1A0908));
        g.fillEllipse(lx - 4.0f, ly - 4.0f, 8.0f, 8.0f);
        g.setColour(Palette::ledRedOn.withAlpha(0.18f + 0.82f * lfoLedBrightness));
        g.fillEllipse(lx - 3.0f, ly - 3.0f, 6.0f, 6.0f);
    }
}

} // namespace junox
