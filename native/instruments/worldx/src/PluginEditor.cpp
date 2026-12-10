#include "PluginEditor.h"

namespace worldx
{

WorldXAudioProcessorEditor::WorldXAudioProcessorEditor(WorldXAudioProcessor& p)
    : AudioProcessorEditor(&p), processor(p)
{
    setLookAndFeel(&lnf);

    auto& apvts = processor.getAPVTS();

    // Preset controls
    const auto& presets = getFactoryPresets();
    for (int i = 0; i < kNumFactoryPresets; ++i)
        presetBox.addItem(presets[static_cast<size_t>(i)].name, i + 1);
    presetBox.setSelectedId(processor.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox.onChange = [this]
    {
        const int idx = presetBox.getSelectedId() - 1;
        if (idx >= 0)
        {
            processor.applyFactoryPreset(idx);
            refreshVisualState();
        }
    };

    prevPresetBtn.onClick = [this]
    {
        int idx = (processor.getCurrentProgram() - 1 + kNumFactoryPresets) % kNumFactoryPresets;
        processor.applyFactoryPreset(idx);
        presetBox.setSelectedId(idx + 1, juce::dontSendNotification);
        refreshVisualState();
    };
    nextPresetBtn.onClick = [this]
    {
        int idx = (processor.getCurrentProgram() + 1) % kNumFactoryPresets;
        processor.applyFactoryPreset(idx);
        presetBox.setSelectedId(idx + 1, juce::dontSendNotification);
        refreshVisualState();
    };

    prevPresetBtn.setWantsKeyboardFocus(false);
    presetBox.setWantsKeyboardFocus(false);
    nextPresetBtn.setWantsKeyboardFocus(false);
    addAndMakeVisible(prevPresetBtn);
    addAndMakeVisible(presetBox);
    addAndMakeVisible(nextPresetBtn);

    // Scale, Root & Space selectors
    scaleBox.addItemList({
        "12-TET (Concert)",
        "Hijaz (Phrygian Dom)",
        "Bayati (Quarter-Tone)",
        "Hirajoshi (Japanese)",
        "In-Sen (Shakuhachi)",
        "Bhairav (Raga)",
        "Dorian Desert"
    }, 1);
    rootBox.addItemList({"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"}, 1);
    spaceBox.addItemList({"Chamber", "Temple", "Canyon"}, 1);

    scaleBox.setWantsKeyboardFocus(false);
    rootBox.setWantsKeyboardFocus(false);
    spaceBox.setWantsKeyboardFocus(false);
    addAndMakeVisible(scaleBox);
    addAndMakeVisible(rootBox);
    addAndMakeVisible(spaceBox);

    scaleAttach = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, param::scale, scaleBox);
    rootAttach  = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, param::rootNote, rootBox);
    spaceAttach = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, param::spaceType, spaceBox);

    // Master knob & stereo meter
    masterKnob = std::make_unique<ui::WorldKnob>(apvts, param::masterGainDb, "MASTER", ui::WorldKnob::Format::Decibels);
    addAndMakeVisible(*masterKnob);
    addAndMakeVisible(masterMeter);

    // 6-Instrument Tabs
    instrumentTabs.onSelect = [this](InstrumentType inst)
    {
        if (auto* pObj = processor.getAPVTS().getParameter(param::instrument))
            pObj->setValueNotifyingHost(pObj->convertTo0to1(static_cast<float>(static_cast<int>(inst))));
        updateInstrumentSpecificLabels(inst);
        refreshVisualState();
    };
    addAndMakeVisible(instrumentTabs);

    // Left Column Knobs
    expressionKnob = std::make_unique<ui::WorldKnob>(apvts, param::expression, "EXPRESSION", ui::WorldKnob::Format::Percent);
    exciterKnob    = std::make_unique<ui::WorldKnob>(apvts, param::exciter,    "EXCITER",    ui::WorldKnob::Format::Percent);
    bodyResKnob    = std::make_unique<ui::WorldKnob>(apvts, param::bodyRes,    "BORE / BODY", ui::WorldKnob::Format::Percent);
    jawariKnob     = std::make_unique<ui::WorldKnob>(apvts, param::jawari,     "JAWARI / CHIFF", ui::WorldKnob::Format::Percent);

    vibratoDepthKnob = std::make_unique<ui::WorldKnob>(apvts, param::vibratoDepth, "VIBRATO", ui::WorldKnob::Format::Percent);
    vibratoRateKnob  = std::make_unique<ui::WorldKnob>(apvts, param::vibratoRate,  "VIB RATE", ui::WorldKnob::Format::Hz);
    glideKnob        = std::make_unique<ui::WorldKnob>(apvts, param::glideSec,     "GLIDE", ui::WorldKnob::Format::Milliseconds);

    legatoBtn.setClickingTogglesState(true);
    legatoBtn.setWantsKeyboardFocus(false);
    legatoAttach = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, param::legatoMode, legatoBtn);

    addAndMakeVisible(*expressionKnob);
    addAndMakeVisible(*exciterKnob);
    addAndMakeVisible(*bodyResKnob);
    addAndMakeVisible(*jawariKnob);
    addAndMakeVisible(*vibratoDepthKnob);
    addAndMakeVisible(*vibratoRateKnob);
    addAndMakeVisible(*glideKnob);
    addAndMakeVisible(legatoBtn);

    // Centerpiece Visualizer
    addAndMakeVisible(visualizer);

    // Right Column Knobs
    sympatheticKnob  = std::make_unique<ui::WorldKnob>(apvts, param::sympathetic,  "SYMPATHETIC", ui::WorldKnob::Format::Percent);
    droneKnob        = std::make_unique<ui::WorldKnob>(apvts, param::droneLevel,   "TANPURA DRONE", ui::WorldKnob::Format::Percent);
    reverbMixKnob    = std::make_unique<ui::WorldKnob>(apvts, param::reverbMix,    "SPACE MIX", ui::WorldKnob::Format::Percent);
    reverbDecayKnob  = std::make_unique<ui::WorldKnob>(apvts, param::reverbDecay,  "DECAY", ui::WorldKnob::Format::Percent);
    echoMixKnob      = std::make_unique<ui::WorldKnob>(apvts, param::echoMix,      "ECHO MIX", ui::WorldKnob::Format::Percent);
    echoTimeKnob     = std::make_unique<ui::WorldKnob>(apvts, param::echoTime,     "ECHO TIME", ui::WorldKnob::Format::Milliseconds);
    echoFeedbackKnob = std::make_unique<ui::WorldKnob>(apvts, param::echoFeedback, "FEEDBACK", ui::WorldKnob::Format::Percent);

    addAndMakeVisible(*sympatheticKnob);
    addAndMakeVisible(*droneKnob);
    addAndMakeVisible(*reverbMixKnob);
    addAndMakeVisible(*reverbDecayKnob);
    addAndMakeVisible(*echoMixKnob);
    addAndMakeVisible(*echoTimeKnob);
    addAndMakeVisible(*echoFeedbackKnob);

    // Bottom 5-Octave Keyboard (mouse + computer QWERTY musical typing)
    keyboard.onNoteOn = [this](int note, float vel) { processor.triggerUiNoteOn(note, vel); };
    keyboard.onNoteOff = [this](int note) { processor.triggerUiNoteOff(note); };
    keyboard.setShowKeyHints(processor.wrapperType == juce::AudioProcessor::wrapperType_Standalone);
    addAndMakeVisible(keyboard);

    // Computer-keyboard (QWERTY) playing exists only in the standalone wrapper.
    // In a plug-in host the editor must not take focus or swallow letter keys.
    if (processor.wrapperType == juce::AudioProcessor::wrapperType_Standalone)
    {
        setWantsKeyboardFocus(true);
        setMouseClickGrabsKeyboardFocus(true);
        addKeyListener(&keyboard);
    }

    setOpaque(true);
    setSize(1200, 720);
    refreshVisualState();
    startTimerHz(30);
    requestStandaloneKeyboardFocus();
}

WorldXAudioProcessorEditor::~WorldXAudioProcessorEditor()
{
    stopTimer();
    removeKeyListener(&keyboard);
    keyboard.releaseAllComputerKeys();
    setLookAndFeel(nullptr);
}

void WorldXAudioProcessorEditor::mouseDown(const juce::MouseEvent&)
{
    if (processor.wrapperType == juce::AudioProcessor::wrapperType_Standalone)
        grabKeyboardFocus();
}

void WorldXAudioProcessorEditor::visibilityChanged()
{
    requestStandaloneKeyboardFocus();
}

void WorldXAudioProcessorEditor::parentHierarchyChanged()
{
    requestStandaloneKeyboardFocus();
}

void WorldXAudioProcessorEditor::focusLost(FocusChangeType)
{
    keyboard.releaseAllComputerKeys();
}

void WorldXAudioProcessorEditor::requestStandaloneKeyboardFocus()
{
    if (processor.wrapperType != juce::AudioProcessor::wrapperType_Standalone || !isShowing())
        return;

    juce::Component::SafePointer<WorldXAudioProcessorEditor> safeThis(this);
    juce::MessageManager::callAsync([safeThis]
    {
        if (safeThis != nullptr && safeThis->isShowing())
            safeThis->grabKeyboardFocus();
    });
}

void WorldXAudioProcessorEditor::updateInstrumentSpecificLabels(InstrumentType inst)
{
    if (inst == lastUiInstrument)
        return;
    lastUiInstrument = inst;

    switch (inst)
    {
        case InstrumentType::Duduk:
            expressionKnob->setSubtitle("Breath / CC1");
            exciterKnob->setSubtitle("Double Reed");
            bodyResKnob->setSubtitle("Apricot Bore");
            jawariKnob->setSubtitle("Air Halo");
            break;
        case InstrumentType::Shakuhachi:
            expressionKnob->setSubtitle("Air Jet / CC1");
            exciterKnob->setSubtitle("Overblow Edge");
            bodyResKnob->setSubtitle("Bamboo Bore");
            jawariKnob->setSubtitle("Muraiki Chiff");
            break;
        case InstrumentType::Erhu:
            expressionKnob->setSubtitle("Bow Speed");
            exciterKnob->setSubtitle("Rosin Force");
            bodyResKnob->setSubtitle("Python Box");
            jawariKnob->setSubtitle("Rosin Grain");
            break;
        case InstrumentType::Oud:
            expressionKnob->setSubtitle("Pluck Energy");
            exciterKnob->setSubtitle("Risha Scrape");
            bodyResKnob->setSubtitle("Bowl Cavity");
            jawariKnob->setSubtitle("Course Detune");
            break;
        case InstrumentType::KotoSitar:
            expressionKnob->setSubtitle("Pluck Sustain");
            exciterKnob->setSubtitle("Mizrab / Nail");
            bodyResKnob->setSubtitle("Wood / Gourd");
            jawariKnob->setSubtitle("Koto -> Jawari");
            break;
        case InstrumentType::Cimbalom:
            expressionKnob->setSubtitle("Strike Sustain");
            exciterKnob->setSubtitle("Mallet Hard");
            bodyResKnob->setSubtitle("Soundboard");
            jawariKnob->setSubtitle("Course Shimmer");
            break;
        default:
            break;
    }
    resized();
}

void WorldXAudioProcessorEditor::refreshVisualState()
{
    const auto params = processor.readCurrentParams();
    const auto snap = processor.getVisualizerSnapshot();

    instrumentTabs.setSelectedInstrument(params.instrument);
    updateInstrumentSpecificLabels(params.instrument);

    // Synchronously sync all UI controls for deterministic frame-accurate headless rendering
    const int scaleId = static_cast<int>(params.scale) + 1;
    if (scaleBox.getSelectedId() != scaleId)
        scaleBox.setSelectedId(scaleId, juce::dontSendNotification);

    const int rootId = params.rootNote + 1;
    if (rootBox.getSelectedId() != rootId)
        rootBox.setSelectedId(rootId, juce::dontSendNotification);

    const int spaceId = static_cast<int>(params.spaceType) + 1;
    if (spaceBox.getSelectedId() != spaceId)
        spaceBox.setSelectedId(spaceId, juce::dontSendNotification);

    if (legatoBtn.getToggleState() != params.legatoMode)
    {
        legatoBtn.setToggleState(params.legatoMode, juce::dontSendNotification);
        legatoBtn.setButtonText(params.legatoMode ? "MONO LEGATO" : "POLY 8-VOICE");
    }

    if (masterKnob)       masterKnob->syncValue(params.masterGainDb);
    if (expressionKnob)   expressionKnob->syncValue(params.expression);
    if (exciterKnob)      exciterKnob->syncValue(params.exciter);
    if (bodyResKnob)      bodyResKnob->syncValue(params.bodyRes);
    if (jawariKnob)       jawariKnob->syncValue(params.jawari);
    if (vibratoDepthKnob) vibratoDepthKnob->syncValue(params.vibratoDepth);
    if (vibratoRateKnob)  vibratoRateKnob->syncValue(params.vibratoRate);
    if (glideKnob)        glideKnob->syncValue(params.glideSec);
    if (sympatheticKnob)  sympatheticKnob->syncValue(params.sympathetic);
    if (droneKnob)        droneKnob->syncValue(params.droneLevel);
    if (reverbMixKnob)    reverbMixKnob->syncValue(params.reverbMix);
    if (reverbDecayKnob)  reverbDecayKnob->syncValue(params.reverbDecay);
    if (echoMixKnob)      echoMixKnob->syncValue(params.echoMix);
    if (echoTimeKnob)     echoTimeKnob->syncValue(params.echoTime);
    if (echoFeedbackKnob) echoFeedbackKnob->syncValue(params.echoFeedback);

    visualizer.updateData(snap, params);
    masterMeter.setLevels(snap.meterL, snap.meterR);
    keyboard.setScaleInfo(params.scale, params.rootNote);
    keyboard.setHeldNotes(snap.heldNotes);

    const int curPreset = processor.getCurrentProgram();
    if (presetBox.getSelectedId() != curPreset + 1)
        presetBox.setSelectedId(curPreset + 1, juce::dontSendNotification);

    const uint64_t bgKey = (static_cast<uint64_t>(params.rootNote) << 1)
                         | (params.droneLevel > 0.02f ? 1ULL : 0ULL);
    if (bgKey != lastBgStateKey_)
    {
        lastBgStateKey_ = bgKey;
        repaint(rightTopCard);
    }
}

void WorldXAudioProcessorEditor::timerCallback()
{
    if (keyboard.hasHeldComputerKeys() && (!isShowing() || !hasKeyboardFocus(true)))
        keyboard.releaseAllComputerKeys();
    if (!isShowing())
        return;

    refreshVisualState();
}

void WorldXAudioProcessorEditor::resized()
{
    if (!masterKnob || !expressionKnob || !echoFeedbackKnob)
        return;

    // 1200 x 720 clean studio grid
    // 1. Header Bar (y=12, h=58)
    const int headerY = 12;
    const int comboH = 30;
    const int comboY = headerY + 22;

    prevPresetBtn.setBounds(216, comboY, 26, comboH);
    presetBox.setBounds(246, comboY, 224, comboH);
    nextPresetBtn.setBounds(474, comboY, 26, comboH);

    scaleBox.setBounds(518, comboY, 198, comboH);
    rootBox.setBounds(722, comboY, 64, comboH);
    spaceBox.setBounds(804, comboY, 128, comboH);

    masterKnob->setBounds(952, headerY + 1, 74, 62);
    masterMeter.setBounds(1034, comboY + 1, 152, comboH - 2);

    // 2. 6-Instrument Selector Tabs (y=80, h=44)
    instrumentTabs.setBounds(14, 80, 1172, 44);

    // 3. Main 3-Column Studio Deck (y=134, h=422)
    const int deckY = 134;
    const int deckH = 422;

    // Left Column (x=14, w=326)
    leftTopCard    = {14, deckY, 326, 224};
    leftBottomCard = {14, deckY + 234, 326, 188};

    {
        auto area = leftTopCard.reduced(12, 8);
        area.removeFromTop(24); // section header
        const int cellW = area.getWidth() / 2;
        const int cellH = area.getHeight() / 2;
        expressionKnob->setBounds(area.getX(), area.getY(), cellW, cellH - 2);
        exciterKnob->setBounds(area.getX() + cellW, area.getY(), cellW, cellH - 2);
        bodyResKnob->setBounds(area.getX(), area.getY() + cellH + 2, cellW, cellH - 2);
        jawariKnob->setBounds(area.getX() + cellW, area.getY() + cellH + 2, cellW, cellH - 2);
    }

    {
        auto area = leftBottomCard.reduced(12, 8);
        area.removeFromTop(24); // section header
        auto topRow = area.removeFromTop(92);
        const int cellW = topRow.getWidth() / 3;
        vibratoDepthKnob->setBounds(topRow.getX(), topRow.getY(), cellW, topRow.getHeight());
        vibratoRateKnob->setBounds(topRow.getX() + cellW, topRow.getY(), cellW, topRow.getHeight());
        glideKnob->setBounds(topRow.getX() + 2 * cellW, topRow.getY(), cellW, topRow.getHeight());

        area.removeFromTop(10);
        legatoBtn.setBounds(area.reduced(24, 6).withHeight(34));
    }

    // Center Column: Acoustic Body & Excitation Visualizer (x=354, w=492, h=422)
    visualizer.setBounds(354, deckY, 492, deckH);

    // Right Column (x=860, w=326)
    rightTopCard    = {860, deckY, 326, 174};
    rightBottomCard = {860, deckY + 184, 326, 238};

    {
        auto area = rightTopCard.reduced(12, 10);
        area.removeFromTop(20);
        const int cellW = area.getWidth() / 2;
        sympatheticKnob->setBounds(area.getX(), area.getY(), cellW, 102);
        droneKnob->setBounds(area.getX() + cellW, area.getY(), cellW, 102);
    }

    {
        auto area = rightBottomCard.reduced(12, 10);
        area.removeFromTop(20);
        auto topRow = area.removeFromTop(96);
        const int halfW = topRow.getWidth() / 2;
        reverbMixKnob->setBounds(topRow.getX() + 18, topRow.getY(), halfW - 18, topRow.getHeight());
        reverbDecayKnob->setBounds(topRow.getX() + halfW, topRow.getY(), halfW - 18, topRow.getHeight());

        area.removeFromTop(6);
        const int thirdW = area.getWidth() / 3;
        echoMixKnob->setBounds(area.getX(), area.getY(), thirdW, 96);
        echoTimeKnob->setBounds(area.getX() + thirdW, area.getY(), thirdW, 96);
        echoFeedbackKnob->setBounds(area.getX() + 2 * thirdW, area.getY(), thirdW, 96);
    }

    // 4. Bottom 5-Octave Keyboard (y=568, h=138)
    keyboard.setBounds(14, 568, 1172, 138);
}

void WorldXAudioProcessorEditor::paint(juce::Graphics& g)
{
    using namespace ui::palette;
    const auto curParams = processor.readCurrentParams();
    const uint64_t bgKey = (static_cast<uint64_t>(curParams.rootNote) << 1)
                         | (curParams.droneLevel > 0.02f ? 1ULL : 0ULL);

    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bgG)
    {
    // Deep ink-ebony warm sandstone vignette background
    juce::ColourGradient bg(juce::Colour(0xff1b1512), 0.0f, 0.0f,
                            ebonyDeep, 0.0f, static_cast<float>(getHeight()), false);
    bgG.setGradientFill(bg);
    bgG.fillAll();

    // Subtle artisanal bronze frame border
    bgG.setColour(bronzeBorder.withAlpha(0.55f));
    bgG.drawRoundedRectangle(4.0f, 4.0f, static_cast<float>(getWidth() - 8),
                           static_cast<float>(getHeight() - 8), 8.0f, 1.0f);

    // Top Header Wordmark: WORLDX (cohesive custom kerning)
    const juce::Font wordmarkFont(juce::FontOptions(26.0f, juce::Font::bold));
    bgG.setFont(wordmarkFont);
    const int worldW = static_cast<int>(std::ceil(juce::GlyphArrangement::getStringWidth(wordmarkFont, "WORLD")));
    bgG.setColour(goldAccent);
    bgG.drawText("WORLD", 18, 14, worldW + 4, 32, juce::Justification::centredLeft, false);
    bgG.setColour(terracotta);
    bgG.drawText("X", 18 + worldW + 1, 14, 30, 32, juce::Justification::centredLeft, false);

    bgG.setColour(sandMuted);
    bgG.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    bgG.drawText("PURE-DSP WORLD CINEMA SUITE", 19, 46, 186, 14, juce::Justification::centredLeft, false);

    // Header field micro-labels (above comboboxes, zero overlap)
    bgG.setColour(sandMuted);
    bgG.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    bgG.drawText("CINEMA PRESET", 216, 17, 200, 14, juce::Justification::centredLeft, false);
    bgG.drawText("WORLD SCALE / MAQAM", 518, 17, 198, 14, juce::Justification::centredLeft, false);
    bgG.drawText("ROOT", 722, 17, 64, 14, juce::Justification::centredLeft, false);
    bgG.drawText("ACOUSTIC SPACE", 804, 17, 128, 14, juce::Justification::centredLeft, false);
    bgG.drawText("STEREO OUTPUT", 1034, 17, 152, 14, juce::Justification::centredLeft, false);

    // Helper to draw sculpted ebony-bronze section cards
    auto drawCard = [&bgG](const juce::Rectangle<int>& r, const juce::String& title, const juce::String& rightTag = {})
    {
        const auto rf = r.toFloat();
        juce::ColourGradient cardGrad(panelCardHi, rf.getX(), rf.getY(),
                                      panelCard, rf.getX(), rf.getBottom(), false);
        bgG.setGradientFill(cardGrad);
        bgG.fillRoundedRectangle(rf, 7.0f);

        bgG.setColour(bronzeBorder);
        bgG.drawRoundedRectangle(rf.reduced(0.5f), 7.0f, 1.0f);

        // Header line inside card
        auto hdr = r.reduced(12, 8).removeFromTop(16);
        bgG.setColour(goldAccent);
        bgG.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        bgG.drawText(title, hdr, juce::Justification::centredLeft, false);

        if (rightTag.isNotEmpty())
        {
            bgG.setColour(terracotta);
            bgG.setFont(juce::FontOptions(9.5f, juce::Font::bold));
            bgG.drawText(rightTag, hdr, juce::Justification::centredRight, false);
        }

        bgG.setColour(bronzeMuted);
        bgG.fillRect(r.getX() + 12, r.getY() + 27, r.getWidth() - 24, 1);
    };

    const juce::String rootName = getRootNoteName(curParams.rootNote);
    const juce::String fifthName = getRootNoteName((curParams.rootNote + 7) % 12);

    drawCard(leftTopCard, "EXCITATION & ACOUSTIC BODY", "PHYSICAL MODEL");
    drawCard(leftBottomCard, "VIBRATO, GLIDE & LEGATO", "EXPRESSION");
    drawCard(rightTopCard, "SYMPATHETIC & DRONE", "ROOT " + rootName + " + " + fifthName);
    drawCard(rightBottomCard, "TEMPLE SPACE & PING-PONG", "FDN REVERB");

    // Subtle legend inside Right Top Card bottom for Tanpura Drone status
    auto droneLegend = rightTopCard.reduced(14, 10).removeFromBottom(20);
    bgG.setColour(curParams.droneLevel > 0.02f ? sageGlow : sandMuted);
    bgG.setFont(juce::FontOptions(10.0f, juce::Font::bold));
    const juce::String droneText = (curParams.droneLevel > 0.02f)
        ? ("TANPURA ACTIVE  |  " + rootName + "2 / " + fifthName + "2 / " + rootName + "3")
        : "TANPURA DRONE OFF  |  RAISE KNOB FOR BED";
    bgG.drawFittedText(droneText, droneLegend, juce::Justification::centred, 1);
    }, bgKey);
}

} // namespace worldx
