#include "PluginEditor.h"

namespace guitarx
{

namespace
{
    auto fmtMs = [](double v) { return juce::String(static_cast<int>(std::lround(v))) + " ms"; };
    auto fmtHz = [](double v) { return juce::String(v, 1) + " Hz"; };
    auto fmtTen = [](double v) { return juce::String(v * 10.0, 1); };
}

GuitarXAudioProcessorEditor::GuitarXAudioProcessorEditor(GuitarXAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor(p),
      scopeAndMeter(p.getTelemetry()),
      fretboardView(p.getTelemetry()),
      strumKnob("STRUM", Palette::brushedGold, fmtMs),
      swellKnob("SWELL", Palette::brushedGold, fmtMs),
      toneKnob("TONE", Palette::brushedGold, fmtTen),
      palmMuteKnob("MUTE", Palette::brushedGold, nullptr),
      ampGainKnob("GAIN", Palette::sunburstAmber, fmtTen),
      ampBassKnob("BASS", Palette::sunburstAmber, fmtTen),
      ampMidKnob("MID", Palette::sunburstAmber, fmtTen),
      ampTrebleKnob("TREBLE", Palette::sunburstAmber, fmtTen),
      ampPresenceKnob("PRESENCE", Palette::sunburstAmber, fmtTen),
      feedbackKnob("FEEDBACK", Palette::sunburstRed.brighter(0.2f), nullptr),
      masterKnob("MASTER", Palette::brushedGold, fmtTen),
      tremRateKnob("RATE", Palette::pedalTremAccent, fmtHz),
      tremDepthKnob("DEPTH", Palette::pedalTremAccent, nullptr),
      chorusRateKnob("RATE", Palette::pedalChorusAccent, fmtHz),
      chorusDepthKnob("DEPTH", Palette::pedalChorusAccent, nullptr),
      delayTimeKnob("TIME", Palette::pedalDelayAccent, fmtMs),
      delayFbKnob("FDBK", Palette::pedalDelayAccent, nullptr),
      delayMixKnob("MIX", Palette::pedalDelayAccent, nullptr),
      reverbDecayKnob("DECAY", Palette::pedalReverbAccent, nullptr),
      reverbMixKnob("MIX", Palette::pedalReverbAccent, nullptr),
      keyboard(p.getKeyboardState())
{
    setLookAndFeel(&lnf);

    auto& apvts = processor.getAPVTS();

    // Preset selector
    const auto& presets = getFactoryPresets();
    for (int i = 0; i < static_cast<int>(presets.size()); ++i)
        presetCombo.addItem(presets[static_cast<size_t>(i)].name, i + 1);
    presetCombo.setSelectedId(processor.getCurrentPresetIndex() + 1, juce::dontSendNotification);
    presetCombo.onChange = [this]
    {
        const int idx = presetCombo.getSelectedId() - 1;
        if (idx >= 0) loadSelectedPreset(idx);
    };

    prevPresetBtn.onClick = [this]
    {
        const int n = static_cast<int>(getFactoryPresets().size());
        const int idx = (processor.getCurrentPresetIndex() - 1 + n) % n;
        loadSelectedPreset(idx);
    };
    nextPresetBtn.onClick = [this]
    {
        const int n = static_cast<int>(getFactoryPresets().size());
        const int idx = (processor.getCurrentPresetIndex() + 1) % n;
        loadSelectedPreset(idx);
    };

    // Guitar body combo
    bodyCombo.addItemList({ "S-Style Strat", "T-Style Twang", "LP Humbucker", "Jazz Archtop", "Baritone Western" }, 1);
    bodyAttachment = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        apvts, ParamIds::guitarBody, bodyCombo);

    pickupSwitch.attach(apvts, ParamIds::pickupPos);
    playModeSwitch.attach(apvts, ParamIds::playMode);

    // Attach all knobs & switches
    strumKnob.attach(apvts, ParamIds::strumMs);
    swellKnob.attach(apvts, ParamIds::swellMs);
    toneKnob.attach(apvts, ParamIds::guitarTone);
    palmMuteKnob.attach(apvts, ParamIds::palmMute);

    ampModelSwitch.attach(apvts, ParamIds::ampModel);
    cabModelSwitch.attach(apvts, ParamIds::cabModel);
    ampGainKnob.attach(apvts, ParamIds::ampGain);
    ampBassKnob.attach(apvts, ParamIds::ampBass);
    ampMidKnob.attach(apvts, ParamIds::ampMid);
    ampTrebleKnob.attach(apvts, ParamIds::ampTreble);
    ampPresenceKnob.attach(apvts, ParamIds::ampPresence);
    feedbackKnob.attach(apvts, ParamIds::feedback);
    masterKnob.attach(apvts, ParamIds::master);

    tremHeader.attach(apvts, ParamIds::tremEnabled);
    tremRateKnob.attach(apvts, ParamIds::tremRate);
    tremDepthKnob.attach(apvts, ParamIds::tremDepth);

    chorusHeader.attach(apvts, ParamIds::chorusEnabled);
    chorusRateKnob.attach(apvts, ParamIds::chorusRate);
    chorusDepthKnob.attach(apvts, ParamIds::chorusDepth);

    delayHeader.attach(apvts, ParamIds::delayEnabled);
    delayTimeKnob.attach(apvts, ParamIds::delayTimeMs);
    delayFbKnob.attach(apvts, ParamIds::delayFeedback);
    delayMixKnob.attach(apvts, ParamIds::delayMix);

    reverbHeader.attach(apvts, ParamIds::reverbEnabled);
    reverbModeSwitch.attach(apvts, ParamIds::reverbMode);
    reverbDecayKnob.attach(apvts, ParamIds::reverbDecay);
    reverbMixKnob.attach(apvts, ParamIds::reverbMix);

    // Add all visible child components
    for (auto* c : std::initializer_list<juce::Component*>{
             &prevPresetBtn, &nextPresetBtn, &presetCombo, &bodyCombo,
             &pickupSwitch, &playModeSwitch, &scopeAndMeter,
             &fretboardView,
             &strumKnob, &swellKnob, &toneKnob, &palmMuteKnob,
             &ampModelSwitch, &cabModelSwitch,
             &ampGainKnob, &ampBassKnob, &ampMidKnob, &ampTrebleKnob,
             &ampPresenceKnob, &feedbackKnob, &masterKnob,
             &tremHeader, &tremRateKnob, &tremDepthKnob,
             &chorusHeader, &chorusRateKnob, &chorusDepthKnob,
             &delayHeader, &delayTimeKnob, &delayFbKnob, &delayMixKnob,
             &reverbHeader, &reverbModeSwitch, &reverbDecayKnob, &reverbMixKnob,
             &keyboard })
    {
        addAndMakeVisible(c);
    }

    setOpaque(true);
    setSize(1180, 740);
    refreshVisualState();
    startTimerHz(30);
}

GuitarXAudioProcessorEditor::~GuitarXAudioProcessorEditor()
{
    stopTimer();
    setLookAndFeel(nullptr);
}

void GuitarXAudioProcessorEditor::loadSelectedPreset(int idx)
{
    processor.applyFactoryPreset(idx);
    presetCombo.setSelectedId(idx + 1, juce::dontSendNotification);
    refreshVisualState();
}

void GuitarXAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;
    refreshVisualState();
}

void GuitarXAudioProcessorEditor::refreshVisualState()
{
    auto& apvts = processor.getAPVTS();
    const int pickupPos  = static_cast<int>(std::lround(apvts.getRawParameterValue(ParamIds::pickupPos)->load()));
    const int guitarBody = static_cast<int>(std::lround(apvts.getRawParameterValue(ParamIds::guitarBody)->load()));
    const int playMode   = static_cast<int>(std::lround(apvts.getRawParameterValue(ParamIds::playMode)->load()));
    const int ampModel   = static_cast<int>(std::lround(apvts.getRawParameterValue(ParamIds::ampModel)->load()));
    const int cabModel   = static_cast<int>(std::lround(apvts.getRawParameterValue(ParamIds::cabModel)->load()));
    const int revMode    = static_cast<int>(std::lround(apvts.getRawParameterValue(ParamIds::reverbMode)->load()));

    const int presetId = processor.getCurrentPresetIndex() + 1;
    if (presetCombo.getSelectedId() != presetId)
        presetCombo.setSelectedId(presetId, juce::dontSendNotification);
    const int bodyId = guitarBody + 1;
    if (bodyCombo.getSelectedId() != bodyId)
        bodyCombo.setSelectedId(bodyId, juce::dontSendNotification);

    pickupSwitch.setSelectedIndex(pickupPos);
    playModeSwitch.setSelectedIndex(playMode);
    ampModelSwitch.setSelectedIndex(ampModel);
    cabModelSwitch.setSelectedIndex(cabModel);
    reverbModeSwitch.setSelectedIndex(revMode);

    // Synchronously update all rotary knobs and stompbox bypass LEDs (for headless frame-accurate rendering!)
    for (auto* k : std::initializer_list<StudioKnob*>{
             &strumKnob, &swellKnob, &toneKnob, &palmMuteKnob,
             &ampGainKnob, &ampBassKnob, &ampMidKnob, &ampTrebleKnob,
             &ampPresenceKnob, &feedbackKnob, &masterKnob,
             &tremRateKnob, &tremDepthKnob,
             &chorusRateKnob, &chorusDepthKnob,
             &delayTimeKnob, &delayFbKnob, &delayMixKnob,
             &reverbDecayKnob, &reverbMixKnob })
    {
        k->syncFromParam();
    }

    tremHeader.syncFromParam();
    chorusHeader.syncFromParam();
    delayHeader.syncFromParam();
    reverbHeader.syncFromParam();

    const uint64_t stompMask =
        (tremHeader.isEnabledOn() ? 1ULL : 0ULL)
        | (chorusHeader.isEnabledOn() ? 2ULL : 0ULL)
        | (delayHeader.isEnabledOn() ? 4ULL : 0ULL)
        | (reverbHeader.isEnabledOn() ? 8ULL : 0ULL);
    if (stompMask != lastStompMask_)
    {
        lastStompMask_ = stompMask;
        repaint(tremPedalBounds.getUnion(reverbPedalBounds));
    }

    fretboardView.refresh(pickupPos, guitarBody);
    scopeAndMeter.refresh();

    auto& kbState = processor.getKeyboardState();
    const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
        return kbState.isNoteOnForChannels(0xFFFF, n);
    });
    if (!(keyMask == lastKeyMask_))
    {
        lastKeyMask_ = keyMask;
        keyboard.repaint();
    }
}

void GuitarXAudioProcessorEditor::resized()
{
    const int pad = 12;
    auto area = getLocalBounds().reduced(pad, 10);

    // ============================================================
    // ROW 1: Top Studio Header Bar (h = 52)
    // ============================================================
    auto topBar = area.removeFromTop(52);

    // Left badge space (148 px) painted in paint()
    topBar.removeFromLeft(154);

    // Preset nav (< Combo >) aligned on exact same baseline as Body / Pickup / Play Mode!
    auto presetArea = topBar.removeFromLeft(248).withTrimmedTop(16).withTrimmedBottom(6);
    prevPresetBtn.setBounds(presetArea.removeFromLeft(24));
    presetArea.removeFromLeft(3);
    nextPresetBtn.setBounds(presetArea.removeFromRight(24));
    presetArea.removeFromRight(3);
    presetCombo.setBounds(presetArea);

    topBar.removeFromLeft(10);

    // Guitar Body Combo
    auto bodyArea = topBar.removeFromLeft(142).withTrimmedTop(16).withTrimmedBottom(6);
    bodyCombo.setBounds(bodyArea);

    topBar.removeFromLeft(10);

    // 5-Way Pickup Selector
    auto puArea = topBar.removeFromLeft(166).withTrimmedTop(16).withTrimmedBottom(6);
    pickupSwitch.setBounds(puArea);

    topBar.removeFromLeft(10);

    // Play Mode Selector
    auto modeArea = topBar.removeFromLeft(200).withTrimmedTop(16).withTrimmedBottom(6);
    playModeSwitch.setBounds(modeArea);

    topBar.removeFromLeft(10);

    // Live Oscilloscope + Stereo Meter (fills remaining right width)
    scopeAndMeter.setBounds(topBar.reduced(0, 3));

    area.removeFromTop(8);

    // ============================================================
    // ROW 2: Live Animated 6-String Rosewood Fretboard (h = 166)
    // ============================================================
    fretboardView.setBounds(area.removeFromTop(166));

    area.removeFromTop(10);

    // ============================================================
    // ROW 3: Guitar Articulation + Tube Amp Head Strip (h = 180)
    // ============================================================
    auto midRow = area.removeFromTop(180);

    guitarSectionBounds = midRow.removeFromLeft(304);
    midRow.removeFromLeft(10);
    ampSectionBounds = midRow;

    // Layout 4 knobs inside Guitar Articulation panel (2x2 clean grid or 1x4 row — 1x4 row gives crisp horizontal harmony!)
    {
        auto gInner = guitarSectionBounds.reduced(10, 10);
        gInner.removeFromTop(24); // section header
        const int kw = gInner.getWidth() / 4;
        const int kh = 92;
        const int ky = gInner.getCentreY() - kh / 2 + 4;
        strumKnob.setBounds(gInner.getX() + 0 * kw, ky, kw, kh);
        swellKnob.setBounds(gInner.getX() + 1 * kw, ky, kw, kh);
        toneKnob.setBounds(gInner.getX() + 2 * kw, ky, kw, kh);
        palmMuteKnob.setBounds(gInner.getX() + 3 * kw, ky, kw, kh);
    }

    // Layout Tube Amp Head (top switches row + 7 spacious knobs)
    {
        auto aInner = ampSectionBounds.reduced(14, 10);
        auto aHeader = aInner.removeFromTop(30);
        aHeader.removeFromLeft(136); // Space for glowing jewel lamp + "TUBE AMP HEAD" title
        ampModelSwitch.setBounds(aHeader.removeFromLeft(368).reduced(0, 2));
        aHeader.removeFromLeft(12);
        cabModelSwitch.setBounds(aHeader.reduced(0, 2));

        aInner.removeFromTop(10);
        StudioKnob* ampKnobs[7] = {
            &ampGainKnob, &ampBassKnob, &ampMidKnob, &ampTrebleKnob,
            &ampPresenceKnob, &feedbackKnob, &masterKnob
        };
        const int kw = aInner.getWidth() / 7;
        const int kh = 98;
        const int ky = aInner.getCentreY() - kh / 2 + 2;
        for (int i = 0; i < 7; ++i)
            ampKnobs[i]->setBounds(aInner.getX() + i * kw, ky, kw, kh);
    }

    area.removeFromTop(10);

    // ============================================================
    // ROW 4: Boutique 4-Stompbox Pedalboard Strip (h = 186)
    // ============================================================
    auto pedalRow = area.removeFromTop(186);
    const int gap = 10;
    const int availW = pedalRow.getWidth() - gap * 3;
    // Proportional widths: Tremolo (22%), Chorus (22%), Tape Delay (28%), Spring/Shimmer Reverb (28%)
    const int wTrem   = static_cast<int>(availW * 0.22f);
    const int wChorus = static_cast<int>(availW * 0.22f);
    const int wDelay  = static_cast<int>(availW * 0.28f);

    tremPedalBounds = pedalRow.removeFromLeft(wTrem);
    pedalRow.removeFromLeft(gap);
    chorusPedalBounds = pedalRow.removeFromLeft(wChorus);
    pedalRow.removeFromLeft(gap);
    delayPedalBounds = pedalRow.removeFromLeft(wDelay);
    pedalRow.removeFromLeft(gap);
    reverbPedalBounds = pedalRow;

    // Tremolo Pedal
    {
        auto r = tremPedalBounds.reduced(12, 10);
        tremHeader.setBounds(r.removeFromTop(26));
        r.removeFromTop(12);
        const int kw = r.getWidth() / 2;
        const int kh = 96;
        const int ky = r.getCentreY() - kh / 2;
        tremRateKnob.setBounds(r.getX(), ky, kw, kh);
        tremDepthKnob.setBounds(r.getX() + kw, ky, kw, kh);
    }

    // Chorus Pedal
    {
        auto r = chorusPedalBounds.reduced(12, 10);
        chorusHeader.setBounds(r.removeFromTop(26));
        r.removeFromTop(12);
        const int kw = r.getWidth() / 2;
        const int kh = 96;
        const int ky = r.getCentreY() - kh / 2;
        chorusRateKnob.setBounds(r.getX(), ky, kw, kh);
        chorusDepthKnob.setBounds(r.getX() + kw, ky, kw, kh);
    }

    // Tape Delay Pedal
    {
        auto r = delayPedalBounds.reduced(12, 10);
        delayHeader.setBounds(r.removeFromTop(26));
        r.removeFromTop(12);
        const int kw = r.getWidth() / 3;
        const int kh = 96;
        const int ky = r.getCentreY() - kh / 2;
        delayTimeKnob.setBounds(r.getX() + 0 * kw, ky, kw, kh);
        delayFbKnob.setBounds(r.getX() + 1 * kw, ky, kw, kh);
        delayMixKnob.setBounds(r.getX() + 2 * kw, ky, kw, kh);
    }

    // Spring / Shimmer Reverb Pedal
    {
        auto r = reverbPedalBounds.reduced(12, 10);
        reverbHeader.setBounds(r.removeFromTop(26));
        r.removeFromTop(8);
        reverbModeSwitch.setBounds(r.removeFromTop(24).reduced(18, 0));
        r.removeFromTop(6);
        const int kw = r.getWidth() / 2;
        const int kh = 94;
        const int ky = r.getCentreY() - kh / 2;
        reverbDecayKnob.setBounds(r.getX(), ky, kw, kh);
        reverbMixKnob.setBounds(r.getX() + kw, ky, kw, kh);
    }

    area.removeFromTop(10);

    // ============================================================
    // ROW 5: Playable Audition Keyboard (E2 - E6)
    // ============================================================
    keyboard.setBounds(area);
}

void GuitarXAudioProcessorEditor::paint(juce::Graphics& g)
{
    const uint64_t stompMask =
        (tremHeader.isEnabledOn() ? 1ULL : 0ULL)
        | (chorusHeader.isEnabledOn() ? 2ULL : 0ULL)
        | (delayHeader.isEnabledOn() ? 4ULL : 0ULL)
        | (reverbHeader.isEnabledOn() ? 8ULL : 0ULL);

    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg)
    {
    // Warm dark tolex charcoal background with subtle vintage vignette
    juce::ColourGradient bgGrad(juce::Colour(0xFF1D1814), 0.0f, 0.0f,
                                juce::Colour(0xFF0F0C0A), 0.0f, static_cast<float>(getHeight()), false);
    bg.setGradientFill(bgGrad);
    bg.fillAll();

    // Subtle tolex weave micro-pattern
    bg.setColour(juce::Colours::white.withAlpha(0.014f));
    for (int y = 0; y < getHeight(); y += 6)
        bg.drawHorizontalLine(y, 0.0f, static_cast<float>(getWidth()));

    // ============================================================
    // Top Header Bar Badge & Micro Labels
    // ============================================================
    {
        // Metallic sunburst GUITARX badge
        const auto badge = juce::Rectangle<float>(12.0f, 12.0f, 144.0f, 46.0f);
        juce::ColourGradient badgeGrad(juce::Colour(0xFF3A2315), badge.getX(), badge.getY(),
                                       juce::Colour(0xFF1A110C), badge.getX(), badge.getBottom(), false);
        bg.setGradientFill(badgeGrad);
        bg.fillRoundedRectangle(badge, 6.0f);
        bg.setColour(Palette::sunburstAmber.withAlpha(0.75f));
        bg.drawRoundedRectangle(badge, 6.0f, 1.2f);

        bg.setColour(Palette::creamText);
        bg.setFont(juce::Font(juce::FontOptions(20.0f, juce::Font::bold)));
        bg.drawFittedText("GUITARX", badge.toNearestInt().withTrimmedBottom(14), juce::Justification::centred, 1);

        bg.setColour(Palette::sunburstAmber);
        bg.setFont(juce::Font(juce::FontOptions(8.2f, juce::Font::bold)));
        bg.drawFittedText("PURE-DSP AMP & SWELL RIG", badge.toNearestInt().withTrimmedTop(28), juce::Justification::centred, 1);

        // Micro labels above header controls (never overlapping controls!)
        auto drawTopMicro = [&](int x, int w, const juce::String& text)
        {
            bg.setColour(Palette::subtleLabel);
            bg.setFont(juce::Font(juce::FontOptions(9.0f, juce::Font::bold)));
            bg.drawFittedText(text, juce::Rectangle<int>(x, 10, w, 13),
                             juce::Justification::centredLeft, 1);
        };
        drawTopMicro(prevPresetBtn.getX(), 248, "FACTORY PRESET");
        drawTopMicro(bodyCombo.getX(), bodyCombo.getWidth(), "GUITAR BODY");
        drawTopMicro(pickupSwitch.getX(), pickupSwitch.getWidth(), "5-WAY PICKUP SELECTOR");
        drawTopMicro(playModeSwitch.getX(), playModeSwitch.getWidth(), "ARTICULATION MODE");
    }

    // ============================================================
    // Guitar & Articulation Tweed Panel
    // ============================================================
    auto drawPanel = [&](juce::Rectangle<int> bounds, juce::Colour topCol, juce::Colour botCol, juce::Colour borderCol)
    {
        const auto r = bounds.toFloat().reduced(0.5f);
        juce::ColourGradient grad(topCol, r.getX(), r.getY(), botCol, r.getX(), r.getBottom(), false);
        bg.setGradientFill(grad);
        bg.fillRoundedRectangle(r, 7.0f);
        bg.setColour(borderCol);
        bg.drawRoundedRectangle(r, 7.0f, 1.2f);
    };

    drawPanel(guitarSectionBounds, juce::Colour(0xFF2B231C), juce::Colour(0xFF1D1712), Palette::tweedBorder);
    {
        auto hdr = guitarSectionBounds.reduced(12, 10).removeFromTop(20);
        bg.setColour(Palette::brushedGold);
        bg.setFont(juce::Font(juce::FontOptions(11.5f, juce::Font::bold)));
        bg.drawFittedText("GUITAR & ARTICULATION", hdr, juce::Justification::centredLeft, 1);

        bg.setColour(Palette::tweedBorder.withAlpha(0.7f));
        bg.drawHorizontalLine(hdr.getBottom() + 4, static_cast<float>(hdr.getX()), static_cast<float>(hdr.getRight()));
    }

    // ============================================================
    // Tube Amp Head Panel (Vintage Blackface/Tweed Brushed Aluminum)
    // ============================================================
    drawPanel(ampSectionBounds, juce::Colour(0xFF26201B), juce::Colour(0xFF171310), Palette::brushedGold.withAlpha(0.55f));
    {
        auto hdr = ampSectionBounds.reduced(14, 10).removeFromTop(30);

        // Glowing faceted amber amp jewel pilot lamp!
        const float jx = static_cast<float>(hdr.getX() + 10);
        const float jy = static_cast<float>(hdr.getCentreY());
        bg.setColour(Palette::sunburstAmber.withAlpha(0.28f));
        bg.fillEllipse(jx - 11.0f, jy - 11.0f, 22.0f, 22.0f);
        bg.setColour(Palette::sunburstAmber);
        bg.fillEllipse(jx - 6.0f, jy - 6.0f, 12.0f, 12.0f);
        bg.setColour(juce::Colours::white.withAlpha(0.75f));
        bg.fillEllipse(jx - 2.5f, jy - 3.0f, 3.5f, 3.5f);

        bg.setColour(Palette::creamText);
        bg.setFont(juce::Font(juce::FontOptions(12.0f, juce::Font::bold)));
        bg.drawFittedText("TUBE AMP HEAD", hdr.withTrimmedLeft(24).withWidth(112), juce::Justification::centredLeft, 1);

        // Brushed gold pinstripe divider beneath amp switches
        bg.setColour(Palette::brushedGold.withAlpha(0.32f));
        bg.drawHorizontalLine(hdr.getBottom() + 5,
                             static_cast<float>(ampSectionBounds.getX() + 14),
                             static_cast<float>(ampSectionBounds.getRight() - 14));
    }

    // ============================================================
    // 4 Color-Coded Boutique Stompbox Enclosures
    // ============================================================
    auto drawStompbox = [&](juce::Rectangle<int> bounds, juce::Colour bgCol, juce::Colour accent, bool enabledOn)
    {
        const auto r = bounds.toFloat().reduced(0.5f);
        const auto topCol = enabledOn ? bgCol.brighter(0.08f) : bgCol.darker(0.22f);
        juce::ColourGradient grad(topCol, r.getX(), r.getY(),
                                  bgCol.darker(0.38f), r.getX(), r.getBottom(), false);
        bg.setGradientFill(grad);
        bg.fillRoundedRectangle(r, 8.0f);

        // Subtle metallic stompbox bevel & colored edge
        bg.setColour(enabledOn ? accent.withAlpha(0.75f) : Palette::tweedBorder.withAlpha(0.65f));
        bg.drawRoundedRectangle(r, 8.0f, enabledOn ? 1.5f : 1.0f);

        // Subtle top enclosure seam line below header
        bg.setColour(accent.withAlpha(enabledOn ? 0.28f : 0.12f));
        bg.drawHorizontalLine(bounds.getY() + 40, r.getX() + 10.0f, r.getRight() - 10.0f);

        // Four subtle corner enclosure screws
        bg.setColour(juce::Colour(0xFF0E0C0A).withAlpha(0.6f));
        const float off = 7.0f;
        bg.fillEllipse(r.getX() + off - 2.0f, r.getBottom() - off - 2.0f, 4.0f, 4.0f);
        bg.fillEllipse(r.getRight() - off - 2.0f, r.getBottom() - off - 2.0f, 4.0f, 4.0f);
    };

    drawStompbox(tremPedalBounds,   Palette::pedalTremBg,   Palette::pedalTremAccent,   tremHeader.isEnabledOn());
    drawStompbox(chorusPedalBounds, Palette::pedalChorusBg, Palette::pedalChorusAccent, chorusHeader.isEnabledOn());
    drawStompbox(delayPedalBounds,  Palette::pedalDelayBg,  Palette::pedalDelayAccent,  delayHeader.isEnabledOn());
    drawStompbox(reverbPedalBounds, Palette::pedalReverbBg, Palette::pedalReverbAccent, reverbHeader.isEnabledOn());
    }, stompMask);
}

} // namespace guitarx
