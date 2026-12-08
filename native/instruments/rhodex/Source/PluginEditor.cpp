#include "PluginEditor.h"
#include "DSP/RhodesParameters.h"

void RhodexAudioProcessorEditor::LabeledKnob::init(juce::Component& parent,
                                                   juce::AudioProcessorValueTreeState& apvts,
                                                   const juce::String& paramId,
                                                   const juce::String& caption) {
    slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider.setPopupDisplayEnabled(true, true, &parent);
    parent.addAndMakeVisible(slider);

    label.setText(caption, juce::dontSendNotification);
    label.setJustificationType(juce::Justification::centred);
    label.setFont(juce::FontOptions(10.5f, juce::Font::bold));
    label.setColour(juce::Label::textColourId, juce::Colour(rhodex::ui::Palette::kMutedText));
    parent.addAndMakeVisible(label);

    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
}

void RhodexAudioProcessorEditor::LabeledKnob::layout(juce::Rectangle<int> area) {
    auto labelArea = area.removeFromBottom(16);
    slider.setBounds(area.reduced(2));
    label.setBounds(labelArea);
}

RhodexAudioProcessorEditor::RhodexAudioProcessorEditor(RhodexAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processorRef(p),
      scopeVisualizer(p),
      keyboardComponent(p.getKeyboardState(), p.getHostHeldNotes()) {
    setLookAndFeel(&lookAndFeel);
    auto& apvts = processorRef.getAPVTS();

    // --- Header controls ---
    const auto& presets = rhodex::getFactoryPresets();
    for (size_t i = 0; i < presets.size(); ++i) {
        presetBox.addItem(presets[i].name, static_cast<int>(i) + 1);
    }
    presetBox.onChange = [this] {
        int idx = presetBox.getSelectedItemIndex();
        if (idx >= 0) {
            processorRef.loadFactoryPreset(idx);
        }
    };
    addAndMakeVisible(presetBox);

    prevPresetBtn.onClick = [this] {
        int n = processorRef.getNumPrograms();
        int idx = (processorRef.getCurrentProgram() - 1 + n) % n;
        processorRef.loadFactoryPreset(idx);
        syncPresetCombo();
    };
    nextPresetBtn.onClick = [this] {
        int n = processorRef.getNumPrograms();
        int idx = (processorRef.getCurrentProgram() + 1) % n;
        processorRef.loadFactoryPreset(idx);
        syncPresetCombo();
    };
    addAndMakeVisible(prevPresetBtn);
    addAndMakeVisible(nextPresetBtn);

    modelBox.addItemList({ "Mk I '73 Stage", "Suitcase '75", "Mk II '80", "Dyno-My-Piano", "Studio Fat" }, 1);
    addAndMakeVisible(modelBox);
    modelAtt = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, "model", modelBox);

    cabBox.addItemList({ "Suitcase 4x12", "Twin 2x12", "Warm Studio", "Direct DI" }, 1);
    addAndMakeVisible(cabBox);
    cabAtt = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, "cabType", cabBox);

    masterVolKnob.init(*this, apvts, "volume", "OUTPUT");
    addAndMakeVisible(outputMeter);

    // --- Harp & Tine Physical Modeling Knobs ---
    voicingKnob.init(*this, apvts, "voicing",        "VOICING");
    barkKnob.init(*this, apvts, "bark",              "BARK");
    bellKnob.init(*this, apvts, "bell",              "TINE BELL");
    hammerKnob.init(*this, apvts, "hammerHardness",  "HAMMER");
    decayKnob.init(*this, apvts, "decay",            "DECAY");

    releaseKnob.init(*this, apvts, "release",        "DAMPER");
    mechKnob.init(*this, apvts, "mechNoise",         "MECH");
    ageKnob.init(*this, apvts, "age",                "AGE");
    stereoKnob.init(*this, apvts, "stereoWidth",     "WIDTH");
    velCurveKnob.init(*this, apvts, "velocityCurve", "VEL CURVE");

    // --- Preamp & Tube Amp Knobs ---
    bassKnob.init(*this, apvts, "bass",              "BASS");
    midKnob.init(*this, apvts, "mid",                "MID / DYNO");
    trebleKnob.init(*this, apvts, "treble",          "TREBLE");
    tubeDriveKnob.init(*this, apvts, "tubeDrive",    "TUBE DRIVE");

    addAndMakeVisible(scopeVisualizer);

    // --- Vintage Effects Rack ---
    addAndMakeVisible(tremoloOnBtn);
    tremoloOnAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, "tremoloOn", tremoloOnBtn);
    tremRateKnob.init(*this, apvts, "tremoloRate",     "RATE");
    tremDepthKnob.init(*this, apvts, "tremoloDepth",   "DEPTH");
    tremStereoKnob.init(*this, apvts, "tremoloStereo", "STEREO");

    addAndMakeVisible(phaserOnBtn);
    phaserOnAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, "phaserOn", phaserOnBtn);
    phaserRateKnob.init(*this, apvts, "phaserRate",     "RATE");
    phaserDepthKnob.init(*this, apvts, "phaserDepth",   "DEPTH");
    phaserFbKnob.init(*this, apvts, "phaserFeedback",   "RESON");
    phaserMixKnob.init(*this, apvts, "phaserMix",       "MIX");

    addAndMakeVisible(chorusOnBtn);
    chorusOnAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, "chorusOn", chorusOnBtn);
    chorusRateKnob.init(*this, apvts, "chorusRate",   "RATE");
    chorusDepthKnob.init(*this, apvts, "chorusDepth", "DEPTH");
    chorusMixKnob.init(*this, apvts, "chorusMix",     "MIX");

    addAndMakeVisible(reverbOnBtn);
    reverbOnAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, "reverbOn", reverbOnBtn);
    reverbMixKnob.init(*this, apvts, "reverbMix",     "MIX");
    reverbSizeKnob.init(*this, apvts, "reverbSize",   "SIZE");
    reverbDampKnob.init(*this, apvts, "reverbDamping","DAMP");

    // --- Interactive Rhodes Keyboard ---
    keyboardComponent.setAvailableRange(28, 100); // Authentic 73-key Rhodes E1..E7!
    keyboardComponent.setLowestVisibleKey(36);    // C2..C6 comfortable view
    keyboardComponent.setKeyWidth(21.0f);
    keyboardComponent.setColour(juce::MidiKeyboardComponent::whiteNoteColourId, juce::Colour(0xFFF3ECE0));
    keyboardComponent.setColour(juce::MidiKeyboardComponent::blackNoteColourId, juce::Colour(0xFF191A1E));
    keyboardComponent.setColour(juce::MidiKeyboardComponent::keySeparatorLineColourId, juce::Colour(0xFF3A3834));
    keyboardComponent.setColour(juce::MidiKeyboardComponent::mouseOverKeyOverlayColourId, juce::Colour(rhodex::ui::Palette::kAmber).withAlpha(0.28f));
    keyboardComponent.setColour(juce::MidiKeyboardComponent::keyDownOverlayColourId, juce::Colour(rhodex::ui::Palette::kAmber).withAlpha(0.75f));
    addAndMakeVisible(keyboardComponent);

    syncPresetCombo();
    setOpaque(true);
    setSize(1060, 660);
    startTimerHz(30);
}

RhodexAudioProcessorEditor::~RhodexAudioProcessorEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void RhodexAudioProcessorEditor::syncPresetCombo() {
    presetBox.setSelectedItemIndex(processorRef.getCurrentProgram(), juce::dontSendNotification);
}

void RhodexAudioProcessorEditor::timerCallback() {
    if (!isShowing())
        return;
    scopeVisualizer.refreshFromProcessor();
    outputMeter.setLevels(processorRef.getPeakL(), processorRef.getPeakR());
    const auto& hostHeld = processorRef.getHostHeldNotes();
    const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
        return hostHeld[static_cast<size_t>(n)].load(std::memory_order_relaxed);
    });
    if (!(keyMask == lastKeyMask_)) {
        lastKeyMask_ = keyMask;
        keyboardComponent.repaint();
    }
}

void RhodexAudioProcessorEditor::updateVisualsNow() {
    syncPresetCombo();
    scopeVisualizer.refreshFromProcessor();
    outputMeter.setLevels(processorRef.getPeakL(), processorRef.getPeakR());
    keyboardComponent.repaint();
}

void RhodexAudioProcessorEditor::paint(juce::Graphics& g) {
    using namespace rhodex::ui;

    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg) {
    // 1. Vintage Black Tolex / Anodized Aluminum Outer Chassis
    bg.fillAll(juce::Colour(Palette::kTolexBg));

    // Subtle metallic sheen across top faceplate
    auto bodyRect = getLocalBounds().reduced(8).toFloat();
    juce::ColourGradient chassisGrad(juce::Colour(0xFF1D1E23), 0.0f, 0.0f,
                                     juce::Colour(0xFF141519), 0.0f, static_cast<float>(getHeight()), false);
    bg.setGradientFill(chassisGrad);
    bg.fillRoundedRectangle(bodyRect, 10.0f);
    bg.setColour(juce::Colour(0xFF2D2F38));
    bg.drawRoundedRectangle(bodyRect, 10.0f, 1.5f);

    // 2. Classic Rhodes Chrome-Trimmed Header Nameplate
    {
        auto hr = headerRect.toFloat();
        juce::ColourGradient plateGrad(juce::Colour(0xFF272930), hr.getX(), hr.getY(),
                                       juce::Colour(0xFF17181C), hr.getX(), hr.getBottom(), false);
        bg.setGradientFill(plateGrad);
        bg.fillRoundedRectangle(hr, 7.0f);
        bg.setColour(juce::Colour(Palette::kChromeMid).withAlpha(0.42f));
        bg.drawRoundedRectangle(hr, 7.0f, 1.2f);

        // Iconic metallic Rhodes-style silver accent stripe
        bg.setColour(juce::Colour(Palette::kAmber).withAlpha(0.85f));
        bg.fillRoundedRectangle(hr.getX() + 14.0f, hr.getY() + 14.0f, 4.0f, hr.getHeight() - 28.0f, 2.0f);

        // Brand Logo: RHODEX
        bg.setColour(juce::Colour(Palette::kChromeLight));
        bg.setFont(juce::FontOptions(26.0f, juce::Font::bold));
        bg.drawText("RHODEX",
                   juce::Rectangle<float>(hr.getX() + 28.0f, hr.getY() + 9.0f, 155.0f, 30.0f),
                   juce::Justification::centredLeft);

        bg.setColour(juce::Colour(Palette::kAmber));
        bg.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        bg.drawText("PHYSICAL TINE PIANO",
                   juce::Rectangle<float>(hr.getX() + 29.0f, hr.getY() + 39.0f, 165.0f, 14.0f),
                   juce::Justification::centredLeft);

        // Small labels above selectors
        bg.setColour(juce::Colour(Palette::kMutedText));
        bg.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        bg.drawText("PRESET",  presetBox.getBounds().withY(headerRect.getY() + 7).withHeight(13), juce::Justification::centredLeft);
        bg.drawText("ERA MODEL", modelBox.getBounds().withY(headerRect.getY() + 7).withHeight(13), juce::Justification::centredLeft);
        bg.drawText("CABINET", cabBox.getBounds().withY(headerRect.getY() + 7).withHeight(13), juce::Justification::centredLeft);
    }

    // Helper for clean vintage hardware panels
    auto drawPanel = [&](juce::Rectangle<int> rect, const juce::String& title) {
        auto r = rect.toFloat();
        bg.setColour(juce::Colour(Palette::kPanelBg));
        bg.fillRoundedRectangle(r, 7.0f);
        bg.setColour(juce::Colour(Palette::kPanelBorder));
        bg.drawRoundedRectangle(r.reduced(0.5f), 7.0f, 1.0f);

        if (title.isNotEmpty()) {
            bg.setColour(juce::Colour(Palette::kAmber).withAlpha(0.9f));
            bg.setFont(juce::FontOptions(11.0f, juce::Font::bold));
            bg.drawText(title, r.reduced(12.0f, 7.0f).withHeight(15.0f), juce::Justification::centredLeft);
            bg.setColour(juce::Colour(Palette::kPanelBorder).withAlpha(0.7f));
            bg.drawHorizontalLine(rect.getY() + 25, r.getX() + 10.0f, r.getRight() - 10.0f);
        }
    };

    drawPanel(harpRect,   "HARP & TINE PHYSICAL MODEL");
    drawPanel(preampRect, "PREAMP EQ & 12AX7/6L6 TUBE STAGE");
    drawPanel(tremRect,   "");
    drawPanel(phaserRect, "");
    drawPanel(chorusRect, "");
    drawPanel(reverbRect, "");

    // Keyboard wood/tolex lip trim
    bg.setColour(juce::Colour(0xFF0A0B0D));
    bg.fillRoundedRectangle(keyboardRect.expanded(2).toFloat(), 5.0f);
    bg.setColour(juce::Colour(Palette::kAmber).withAlpha(0.45f));
    bg.fillRect(keyboardRect.getX(), keyboardRect.getY() - 3, keyboardRect.getWidth(), 2);
    });
}

void RhodexAudioProcessorEditor::resized() {
    auto area = getLocalBounds().reduced(16);

    // 1. Header Bar (66 px)
    headerRect = area.removeFromTop(66);
    {
        auto h = headerRect.reduced(12, 8);
        h.removeFromLeft(185); // Brand nameplate space

        // Preset selector with < > buttons
        auto presetCol = h.removeFromLeft(252);
        auto presetRow = presetCol.withTrimmedTop(15).withHeight(28);
        prevPresetBtn.setBounds(presetRow.removeFromLeft(26));
        presetRow.removeFromLeft(4);
        nextPresetBtn.setBounds(presetRow.removeFromRight(26));
        presetRow.removeFromRight(4);
        presetBox.setBounds(presetRow);

        h.removeFromLeft(14);
        auto modelCol = h.removeFromLeft(152);
        modelBox.setBounds(modelCol.withTrimmedTop(15).withHeight(28));

        h.removeFromLeft(12);
        auto cabCol = h.removeFromLeft(138);
        cabBox.setBounds(cabCol.withTrimmedTop(15).withHeight(28));

        // Right side: Output Meter + Master Output Knob
        auto volArea = h.removeFromRight(62);
        masterVolKnob.layout(volArea.expanded(0, 4));
        h.removeFromRight(10);
        outputMeter.setBounds(h.removeFromRight(130).withSizeKeepingCentre(126, 22));
    }

    area.removeFromTop(10);

    // 2. Bottom Keyboard Deck (96 px)
    keyboardRect = area.removeFromBottom(96);
    keyboardComponent.setBounds(keyboardRect);
    area.removeFromBottom(12);

    // 3. Vintage Effects Row (154 px)
    auto fxRow = area.removeFromBottom(154);
    area.removeFromBottom(10);

    const int gap = 10;
    const int fxW = (fxRow.getWidth() - gap * 3) / 4;
    tremRect   = fxRow.removeFromLeft(fxW); fxRow.removeFromLeft(gap);
    phaserRect = fxRow.removeFromLeft(fxW); fxRow.removeFromLeft(gap);
    chorusRect = fxRow.removeFromLeft(fxW); fxRow.removeFromLeft(gap);
    reverbRect = fxRow;

    auto layoutFxCard = [](juce::Rectangle<int> card, juce::ToggleButton& toggle,
                           std::initializer_list<LabeledKnob*> knobs) {
        auto inner = card.reduced(10, 8);
        toggle.setBounds(inner.removeFromTop(24));
        inner.removeFromTop(8);
        int n = static_cast<int>(knobs.size());
        int kw = inner.getWidth() / std::max(1, n);
        for (auto* k : knobs) {
            k->layout(inner.removeFromLeft(kw).withSizeKeepingCentre(std::min(kw, 74), 86));
        }
    };

    layoutFxCard(tremRect,   tremoloOnBtn, { &tremRateKnob, &tremDepthKnob, &tremStereoKnob });
    layoutFxCard(phaserRect, phaserOnBtn,  { &phaserRateKnob, &phaserDepthKnob, &phaserFbKnob, &phaserMixKnob });
    layoutFxCard(chorusRect, chorusOnBtn,  { &chorusRateKnob, &chorusDepthKnob, &chorusMixKnob });
    layoutFxCard(reverbRect, reverbOnBtn,  { &reverbMixKnob, &reverbSizeKnob, &reverbDampKnob });

    // 4. Middle Row: Harp & Tine Physics (Left 54%) | Preamp + Oscilloscope (Right 46%)
    harpRect = area.removeFromLeft(static_cast<int>(area.getWidth() * 0.54f));
    area.removeFromLeft(gap);
    preampRect = area;

    // Harp 2x5 knob grid
    {
        auto inner = harpRect.reduced(12, 10);
        inner.removeFromTop(22);
        auto row1 = inner.removeFromTop(inner.getHeight() / 2);
        auto row2 = inner;
        auto layoutRow = [](juce::Rectangle<int> r, std::initializer_list<LabeledKnob*> knobs) {
            int kw = r.getWidth() / static_cast<int>(knobs.size());
            for (auto* k : knobs) {
                k->layout(r.removeFromLeft(kw).withSizeKeepingCentre(std::min(kw, 86), 94));
            }
        };
        layoutRow(row1, { &voicingKnob, &barkKnob, &bellKnob, &hammerKnob, &decayKnob });
        layoutRow(row2, { &releaseKnob, &mechKnob, &ageKnob, &stereoKnob, &velCurveKnob });
    }

    // Preamp 4 knobs on top + Live Oscilloscope below
    {
        auto inner = preampRect.reduced(12, 10);
        inner.removeFromTop(22);
        auto knobRow = inner.removeFromTop(98);
        int kw = knobRow.getWidth() / 4;
        bassKnob.layout(knobRow.removeFromLeft(kw).withSizeKeepingCentre(std::min(kw, 86), 92));
        midKnob.layout(knobRow.removeFromLeft(kw).withSizeKeepingCentre(std::min(kw, 86), 92));
        trebleKnob.layout(knobRow.removeFromLeft(kw).withSizeKeepingCentre(std::min(kw, 86), 92));
        tubeDriveKnob.layout(knobRow.withSizeKeepingCentre(std::min(kw, 86), 92));

        inner.removeFromTop(8);
        scopeVisualizer.setBounds(inner);
    }
}
