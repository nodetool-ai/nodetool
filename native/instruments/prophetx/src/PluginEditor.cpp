#include "PluginEditor.h"

namespace prophetx
{

ProphetXAudioProcessorEditor::ProphetXAudioProcessorEditor(ProphetXAudioProcessor& p)
    : AudioProcessorEditor(p),
      proc(p),
      keyboard(p.keyboardState)
{
    setLookAndFeel(&lookAndFeel);

    auto& apvts = proc.apvts;

    auto attachKnob = [&](ui::LabeledKnob& k, const char* id) {
        k.attachTo(apvts, id);
        addAndMakeVisible(k);
        allKnobs.push_back(&k);
    };

    auto attachToggle = [&](juce::ToggleButton& b, const char* id) {
        addAndMakeVisible(b);
        buttonAttachments.push_back(
            std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, id, b));
        allToggles.emplace_back(&b, juce::String(id));
    };

    // Top utility controls
    addAndMakeVisible(voiceLeds);
    addAndMakeVisible(patchDisplay);

    prevPresetBtn.onClick = [this] {
        const int n = proc.getNumPrograms();
        const int idx = (proc.getCurrentPresetIndex() - 1 + n) % n;
        proc.applyFactoryPreset(idx);
        refreshVisualState();
    };
    nextPresetBtn.onClick = [this] {
        const int n = proc.getNumPrograms();
        const int idx = (proc.getCurrentPresetIndex() + 1) % n;
        proc.applyFactoryPreset(idx);
        refreshVisualState();
    };
    presetNameBtn.onClick = [this] { showPresetMenu(); };
    addAndMakeVisible(prevPresetBtn);
    addAndMakeVisible(nextPresetBtn);
    addAndMakeVisible(presetNameBtn);

    filterRevRocker.attachTo(apvts, ParamIDs::filterRev);
    addAndMakeVisible(filterRevRocker);
    voiceModeRocker.attachTo(apvts, ParamIDs::voiceMode);
    addAndMakeVisible(voiceModeRocker);

    attachKnob(vintageKnob, ParamIDs::vintage);
    attachKnob(velSensKnob, ParamIDs::velocitySens);

    attachToggle(fxChorusBtn, ParamIDs::fxChorusOn);
    attachKnob(fxChorusMixKnob, ParamIDs::fxChorusMix);
    attachToggle(fxDelayBtn, ParamIDs::fxDelayOn);
    attachKnob(fxDelayMixKnob, ParamIDs::fxDelayMix);
    attachToggle(fxReverbBtn, ParamIDs::fxReverbOn);
    attachKnob(fxReverbMixKnob, ParamIDs::fxReverbMix);
    attachKnob(masterVolKnob, ParamIDs::masterVolume);
    addAndMakeVisible(scope);

    // POLY-MOD
    attachKnob(polyFiltEnvKnob, ParamIDs::polyFiltEnv);
    attachKnob(polyOscBKnob, ParamIDs::polyOscB);
    attachToggle(polyDestFreqABtn, ParamIDs::polyDestFreqA);
    attachToggle(polyDestPwABtn, ParamIDs::polyDestPwA);
    attachToggle(polyDestFilterBtn, ParamIDs::polyDestFilter);

    // LFO / WHEEL-MOD
    attachKnob(lfoFreqKnob, ParamIDs::lfoFreq);
    attachToggle(lfoSawBtn, ParamIDs::lfoSaw);
    attachToggle(lfoTriBtn, ParamIDs::lfoTri);
    attachToggle(lfoSqrBtn, ParamIDs::lfoSqr);
    attachKnob(wheelMixKnob, ParamIDs::wheelSourceMix);
    attachKnob(wheelInitKnob, ParamIDs::wheelInitial);
    attachToggle(wheelFreqABtn, ParamIDs::wheelDestFreqA);
    attachToggle(wheelFreqBBtn, ParamIDs::wheelDestFreqB);
    attachToggle(wheelFilterBtn, ParamIDs::wheelDestFilter);
    attachToggle(wheelPwABtn, ParamIDs::wheelDestPwA);
    attachToggle(wheelPwBBtn, ParamIDs::wheelDestPwB);

    // OSCILLATOR A
    attachKnob(oscAFreqKnob, ParamIDs::oscAFreq);
    attachToggle(oscASawBtn, ParamIDs::oscASaw);
    attachToggle(oscAPulseBtn, ParamIDs::oscAPulse);
    attachKnob(oscAPwKnob, ParamIDs::oscAPw);
    attachToggle(oscASyncBtn, ParamIDs::oscASync);

    // OSCILLATOR B
    attachKnob(oscBFreqKnob, ParamIDs::oscBFreq);
    attachKnob(oscBFineKnob, ParamIDs::oscBFine);
    attachToggle(oscBSawBtn, ParamIDs::oscBSaw);
    attachToggle(oscBTriBtn, ParamIDs::oscBTri);
    attachToggle(oscBPulseBtn, ParamIDs::oscBPulse);
    attachKnob(oscBPwKnob, ParamIDs::oscBPw);
    attachToggle(oscBLoFreqBtn, ParamIDs::oscBLoFreq);
    attachToggle(oscBKbdBtn, ParamIDs::oscBKbd);

    // MIXER
    attachKnob(mixOscAKnob, ParamIDs::mixOscA);
    attachKnob(mixOscBKnob, ParamIDs::mixOscB);
    attachKnob(mixNoiseKnob, ParamIDs::mixNoise);

    // FILTER
    attachKnob(filterCutoffKnob, ParamIDs::filterCutoff);
    attachKnob(filterResKnob, ParamIDs::filterRes);
    attachKnob(filterEnvAmtKnob, ParamIDs::filterEnvAmt);
    filterKbdSwitch.attachTo(apvts, ParamIDs::filterKbd);
    addAndMakeVisible(filterKbdSwitch);
    attachKnob(filterAttackKnob, ParamIDs::filterAttack);
    attachKnob(filterDecayKnob, ParamIDs::filterDecay);
    attachKnob(filterSustainKnob, ParamIDs::filterSustain);
    attachKnob(filterReleaseKnob, ParamIDs::filterRelease);

    // AMPLIFIER
    attachKnob(ampAttackKnob, ParamIDs::ampAttack);
    attachKnob(ampDecayKnob, ParamIDs::ampDecay);
    attachKnob(ampSustainKnob, ParamIDs::ampSustain);
    attachKnob(ampReleaseKnob, ParamIDs::ampRelease);

    // Left-hand Performance & Keyboard
    attachKnob(glideKnob, ParamIDs::glide);
    attachToggle(unisonBtn, ParamIDs::unison);
    attachKnob(unisonDetuneKnob, ParamIDs::unisonDetune);

    pitchWheel.onValueChanged = [this](float v) { proc.setPitchBendFromUi(v); };
    modWheel.onValueChanged   = [this](float v) { proc.setModWheelFromUi(v); };
    addAndMakeVisible(pitchWheel);
    addAndMakeVisible(modWheel);
    addAndMakeVisible(keyboard);

    setOpaque(true);
    setSize(1280, 720);
    refreshVisualState();
    startTimerHz(30);
}

ProphetXAudioProcessorEditor::~ProphetXAudioProcessorEditor()
{
    stopTimer();
    setLookAndFeel(nullptr);
}

void ProphetXAudioProcessorEditor::showPresetMenu()
{
    juce::PopupMenu menu;
    const auto& presets = proc.getFactoryPresets();
    const int cur = proc.getCurrentPresetIndex();

    for (size_t i = 0; i < presets.size(); ++i)
    {
        const auto& pr = presets[i];
        juce::String label = juce::String(pr.bankPatch) + "  " + pr.name + "  [" + pr.category + "]";
        menu.addItem(static_cast<int>(i) + 1, label, true, static_cast<int>(i) == cur);
    }

    menu.showMenuAsync(juce::PopupMenu::Options().withTargetComponent(&presetNameBtn),
                       [this](int result) {
                           if (result > 0)
                           {
                               proc.applyFactoryPreset(result - 1);
                               refreshVisualState();
                           }
                       });
}

void ProphetXAudioProcessorEditor::updatePresetDisplay()
{
    const auto& presets = proc.getFactoryPresets();
    const int idx = std::clamp(proc.getCurrentPresetIndex(), 0, static_cast<int>(presets.size()) - 1);
    if (idx == lastPresetIdx_)
        return;
    lastPresetIdx_ = idx;
    const auto& pr = presets[static_cast<size_t>(idx)];
    patchDisplay.setText(pr.bankPatch);
    presetNameBtn.setButtonText(juce::String(pr.name) + juce::String::fromUTF8("  \xE2\x96\xBE"));
}

void ProphetXAudioProcessorEditor::refreshVisualState()
{
    updatePresetDisplay();
    filterRevRocker.syncFromParam();
    voiceModeRocker.syncFromParam();
    filterKbdSwitch.syncFromParam();

    for (auto* k : allKnobs)
        k->syncFromParam();
    for (auto& [btn, id] : allToggles)
    {
        if (auto* raw = proc.apvts.getRawParameterValue(id))
        {
            const bool want = raw->load(std::memory_order_relaxed) >= 0.5f;
            if (btn->getToggleState() != want)
                btn->setToggleState(want, juce::dontSendNotification);
        }
    }

    std::array<float, ProphetXAudioProcessor::kScopeSize> l{}, r{};
    proc.copyScopeData(l, r);
    scope.pushSamples(l, r);

    voiceLeds.updateState(proc.getActiveVoiceMask(), proc.getActiveVoiceLimit());
    pitchWheel.setValue(proc.getPitchBend());
    modWheel.setValue(proc.getModWheel());

    auto& kbState = proc.keyboardState;
    const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
        return kbState.isNoteOnForChannels(0xffff, n);
    });
    if (!(keyMask == lastKeyMask_))
    {
        lastKeyMask_ = keyMask;
        keyboard.repaint();
    }
}

void ProphetXAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;
    refreshVisualState();
}

void ProphetXAudioProcessorEditor::paint(juce::Graphics& g)
{
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg)
    {
    const auto full = getLocalBounds().toFloat();

    // 1. Matte black anodized aluminum main chassis
    juce::ColourGradient chassisGrad(juce::Colour(0xff191b20), 0.0f, 0.0f,
                                     juce::Colour(0xff101114), 0.0f, full.getHeight(), false);
    bg.setGradientFill(chassisGrad);
    bg.fillRect(full);

    // Subtle anodized brushed horizontal micro-texture
    bg.setColour(juce::Colours::white.withAlpha(0.018f));
    for (int y = 10; y < getHeight() - 10; y += 3)
        bg.drawHorizontalLine(y, 24.0f, static_cast<float>(getWidth() - 24));

    // 2. American Black Walnut Side Cheeks & Top/Bottom Trim Rails
    ui::ProphetLookAndFeel::drawWalnutSideCheek(bg, { 0.0f, 0.0f, 24.0f, full.getHeight() }, true);
    ui::ProphetLookAndFeel::drawWalnutSideCheek(bg, { full.getRight() - 24.0f, 0.0f, 24.0f, full.getHeight() }, false);

    // Walnut top & bottom rails
    juce::ColourGradient railGrad(ui::Colors::walnutLight, 0.0f, 0.0f,
                                  ui::Colors::walnutDark, 0.0f, 8.0f, false);
    bg.setGradientFill(railGrad);
    bg.fillRect(24.0f, 0.0f, full.getWidth() - 48.0f, 8.0f);
    bg.fillRect(24.0f, full.getBottom() - 8.0f, full.getWidth() - 48.0f, 8.0f);

    // 3. Top Utility / Programmer Header Strip
    {
        const juce::Rectangle<float> topBar(32.0f, 12.0f, 1216.0f, 88.0f);
        juce::ColourGradient hdrGrad(juce::Colour(0xff1f2228), topBar.getTopLeft(),
                                     juce::Colour(0xff131519), topBar.getBottomLeft(), false);
        bg.setGradientFill(hdrGrad);
        bg.fillRoundedRectangle(topBar, 4.0f);
        bg.setColour(juce::Colour(0xff3c404a));
        bg.drawRoundedRectangle(topBar, 4.0f, 1.0f);

        // Iconic PROPHET-X 5 Badge (Sequential gold/cream serif-inspired styling)
        bg.setColour(ui::Colors::sequentialGold);
        bg.setFont(juce::FontOptions(22.0f, juce::Font::bold));
        bg.drawText("PROPHET-X", 40, 17, 134, 26, juce::Justification::centredLeft, false);

        // Classic bright crimson "5" accent
        bg.setColour(ui::Colors::ledRedOn);
        bg.setFont(juce::FontOptions(24.0f, juce::Font::bold));
        bg.drawText("5", 165, 16, 26, 28, juce::Justification::centredLeft, false);

        bg.setColour(ui::Colors::silkscreenDim);
        bg.setFont(juce::FontOptions(8.4f, juce::Font::bold));
        bg.drawText("ANALOG POLYPHONIC SYNTHESIZER", 41, 44, 176, 13, juce::Justification::centredLeft, false);

        // Subtle vertical dividers in top utility bar
        bg.setColour(juce::Colour(0xff353842));
        for (float xDiv : { 222.0f, 466.0f, 756.0f, 1058.0f })
            bg.drawVerticalLine(static_cast<int>(xDiv), 18.0f, 94.0f);

        // Header micro-labels
        bg.setColour(ui::Colors::silkscreenDim);
        bg.setFont(juce::FontOptions(8.5f, juce::Font::bold));
        bg.drawText("BANK / PATCH",       230, 14, 228, 12, juce::Justification::centredLeft, false);
        bg.drawText("FILTER REV / VOICES",476, 14, 140, 12, juce::Justification::centredLeft, false);
        bg.drawText("STUDIO FX",          764, 14, 200, 12, juce::Justification::centredLeft, false);
        bg.drawText("OSCILLOSCOPE",      1066, 14, 174, 12, juce::Justification::centredLeft, false);
    }

    // 4. Main Prophet-5 Panel Section Boxes (classic crisp white silk-screened frames!)
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secPolyMod,     "POLY-MOD");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secWheelMod,    "LFO / WHEEL-MOD");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secOscA,        "OSCILLATOR A");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secOscB,        "OSCILLATOR B");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secMixer,       "MIXER");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secFilter,      "FILTER");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secAmp,         "AMPLIFIER");
    ui::ProphetLookAndFeel::drawPanelSectionBox(bg, secControllers, "CONTROLLERS");

    // 5. Internal Silk-Screened Sub-Labels & Divider Lines (authentic Prophet-5 panel graphics)
    auto drawSubHeader = [&](float x, float y, float w, const juce::String& text) {
        bg.setColour(ui::Colors::silkscreenDim);
        bg.setFont(juce::FontOptions(8.6f, juce::Font::bold));
        bg.drawText(text, juce::Rectangle<float>(x, y, w, 13.0f).toNearestInt(),
                   juce::Justification::centred, false);
    };

    // POLY-MOD subheaders
    drawSubHeader(secPolyMod.getX() + 6, 128, secPolyMod.getWidth() - 12, "SOURCE AMOUNT");
    bg.setColour(ui::Colors::silkscreenWhite.withAlpha(0.22f));
    bg.drawHorizontalLine(238, secPolyMod.getX() + 10, secPolyMod.getRight() - 10);
    drawSubHeader(secPolyMod.getX() + 6, 246, secPolyMod.getWidth() - 12, "DESTINATION");
    drawSubHeader(secPolyMod.getX() + 6, 456, secPolyMod.getWidth() - 12, "PER-VOICE AUDIO-RATE");

    // LFO / WHEEL-MOD subheaders
    bg.setColour(ui::Colors::silkscreenWhite.withAlpha(0.22f));
    bg.drawHorizontalLine(224, secWheelMod.getX() + 10, secWheelMod.getRight() - 10);
    bg.drawHorizontalLine(318, secWheelMod.getX() + 10, secWheelMod.getRight() - 10);
    drawSubHeader(secWheelMod.getX() + 6, 324, secWheelMod.getWidth() - 12, "WHEEL DESTINATION");
    drawSubHeader(secWheelMod.getX() + 6, 456, secWheelMod.getWidth() - 12, "LFO <-> NOISE MIX");

    // OSCILLATOR A sublabels
    drawSubHeader(secOscA.getX() + 6, 456, secOscA.getWidth() - 12, "HARD SYNC <- OSC B");

    // OSCILLATOR B sublabels
    drawSubHeader(secOscB.getX() + 6, 456, secOscB.getWidth() - 12, "SYNC MASTER / MOD");

    // FILTER subheaders
    bg.setColour(ui::Colors::silkscreenWhite.withAlpha(0.22f));
    bg.drawHorizontalLine(234, secFilter.getX() + 10, secFilter.getRight() - 10);
    drawSubHeader(secFilter.getX() + 6, 240, secFilter.getWidth() - 12, "KEYBOARD TRACKING");
    bg.setColour(ui::Colors::silkscreenWhite.withAlpha(0.22f));
    bg.drawHorizontalLine(308, secFilter.getX() + 10, secFilter.getRight() - 10);
    drawSubHeader(secFilter.getX() + 6, 316, secFilter.getWidth() - 12, "FILTER ENVELOPE (ADSR)");

    // AMPLIFIER subheader
    drawSubHeader(secAmp.getX() + 6, 132, secAmp.getWidth() - 12, "AMP ENVELOPE (ADSR)");

    // Keybed shadow bezel
    const juce::Rectangle<float> kbBezel(254.0f, 504.0f, 996.0f, 204.0f);
    bg.setColour(juce::Colour(0xff060709));
    bg.fillRoundedRectangle(kbBezel, 3.0f);
    bg.setColour(juce::Colour(0xff383b44));
    bg.drawRoundedRectangle(kbBezel, 3.0f, 1.0f);
    });
}

void ProphetXAudioProcessorEditor::resized()
{
    // ========================================================================
    // Row 1: Top Utility / Programmer Bar (y: 12..100)
    // ========================================================================
    voiceLeds.setBounds(40, 64, 174, 24);

    // BANK / PATCH
    patchDisplay.setBounds(230, 30, 56, 56);
    prevPresetBtn.setBounds(292, 30, 26, 26);
    nextPresetBtn.setBounds(292, 60, 26, 26);
    presetNameBtn.setBounds(324, 30, 134, 56);

    // FILTER REV / VOICES / VINTAGE / VEL SENS
    filterRevRocker.setBounds(474, 30, 140, 26);
    voiceModeRocker.setBounds(474, 62, 140, 26);
    vintageKnob.setBounds(620, 22, 66, 72);
    velSensKnob.setBounds(690, 26, 60, 66);

    // STUDIO FX + MASTER VOLUME
    fxChorusBtn.setBounds(764, 26, 66, 20);
    fxChorusMixKnob.setBounds(772, 47, 50, 47);

    fxDelayBtn.setBounds(836, 26, 66, 20);
    fxDelayMixKnob.setBounds(844, 47, 50, 47);

    fxReverbBtn.setBounds(908, 26, 66, 20);
    fxReverbMixKnob.setBounds(916, 47, 50, 47);

    masterVolKnob.setBounds(984, 22, 66, 72);

    // LIVE STEREO OSCILLOSCOPE
    scope.setBounds(1066, 28, 174, 64);

    // ========================================================================
    // Row 2: Main Prophet-5 Front Panel (y: 108..496, h: 388)
    // ========================================================================
    const float py = 108.0f;
    const float ph = 388.0f;
    secPolyMod  = {  32.0f, py, 150.0f, ph };
    secWheelMod = { 190.0f, py, 176.0f, ph };
    secOscA     = { 374.0f, py, 144.0f, ph };
    secOscB     = { 526.0f, py, 200.0f, ph };
    secMixer    = { 734.0f, py,  96.0f, ph };
    secFilter   = { 838.0f, py, 246.0f, ph };
    secAmp      = {1092.0f, py, 156.0f, ph };

    // 1. POLY-MOD (x: 32..182)
    polyFiltEnvKnob.setBounds(38, 148, 66, 78);
    polyOscBKnob.setBounds(110, 148, 66, 78);

    polyDestFreqABtn.setBounds(48, 272, 118, 42);
    polyDestPwABtn.setBounds(48, 330, 118, 42);
    polyDestFilterBtn.setBounds(48, 388, 118, 42);

    // 2. LFO / WHEEL-MOD (x: 190..366)
    lfoFreqKnob.setBounds(198, 134, 72, 80);
    lfoSawBtn.setBounds(278, 136, 78, 23);
    lfoTriBtn.setBounds(278, 163, 78, 23);
    lfoSqrBtn.setBounds(278, 190, 78, 23);

    wheelMixKnob.setBounds(200, 234, 74, 76);
    wheelInitKnob.setBounds(282, 234, 74, 76);

    wheelFreqABtn.setBounds(198, 346, 51, 40);
    wheelFreqBBtn.setBounds(253, 346, 51, 40);
    wheelFilterBtn.setBounds(308, 346, 51, 40);

    wheelPwABtn.setBounds(204, 398, 72, 40);
    wheelPwBBtn.setBounds(282, 398, 72, 40);

    // 3. OSCILLATOR A (x: 374..518)
    oscAFreqKnob.setBounds(408, 138, 76, 82);
    oscASawBtn.setBounds(384, 232, 60, 40);
    oscAPulseBtn.setBounds(450, 232, 60, 40);
    oscAPwKnob.setBounds(408, 288, 76, 82);
    oscASyncBtn.setBounds(390, 392, 112, 44);

    // 4. OSCILLATOR B (x: 526..726)
    oscBFreqKnob.setBounds(540, 138, 76, 82);
    oscBFineKnob.setBounds(636, 138, 76, 82);
    oscBSawBtn.setBounds(536, 232, 58, 40);
    oscBTriBtn.setBounds(598, 232, 58, 40);
    oscBPulseBtn.setBounds(660, 232, 58, 40);
    oscBPwKnob.setBounds(588, 288, 76, 82);
    oscBLoFreqBtn.setBounds(538, 392, 84, 44);
    oscBKbdBtn.setBounds(630, 392, 84, 44);

    // 5. MIXER (x: 734..830)
    mixOscAKnob.setBounds(744, 140, 76, 82);
    mixOscBKnob.setBounds(744, 254, 76, 82);
    mixNoiseKnob.setBounds(744, 368, 76, 82);

    // 6. FILTER (x: 838..1084)
    filterCutoffKnob.setBounds(846, 138, 76, 82);
    filterResKnob.setBounds(923, 138, 76, 82);
    filterEnvAmtKnob.setBounds(1000, 138, 76, 82);

    filterKbdSwitch.setBounds(856, 260, 210, 32);

    filterAttackKnob.setBounds(846, 354, 56, 76);
    filterDecayKnob.setBounds(904, 354, 56, 76);
    filterSustainKnob.setBounds(962, 354, 56, 76);
    filterReleaseKnob.setBounds(1020, 354, 56, 76);

    // 7. AMPLIFIER (x: 1092..1248)
    ampAttackKnob.setBounds(1100, 166, 68, 82);
    ampDecayKnob.setBounds(1172, 166, 68, 82);
    ampSustainKnob.setBounds(1100, 348, 68, 82);
    ampReleaseKnob.setBounds(1172, 348, 68, 82);

    // ========================================================================
    // Row 3: Left-Hand Performance Bay + 5-Octave Keyboard (y: 504..706)
    // ========================================================================
    secControllers = { 32.0f, 504.0f, 214.0f, 202.0f };

    glideKnob.setBounds(40, 526, 56, 62);
    unisonBtn.setBounds(102, 534, 74, 42);
    unisonDetuneKnob.setBounds(182, 526, 56, 62);

    pitchWheel.setBounds(58, 596, 64, 102);
    modWheel.setBounds(152, 596, 64, 102);

    keyboard.setBounds(256, 506, 992, 200);
}

} // namespace prophetx
