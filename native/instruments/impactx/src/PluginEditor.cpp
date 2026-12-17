#include "PluginEditor.h"

namespace impactx
{

ImpactXAudioProcessorEditor::ImpactXAudioProcessorEditor(ImpactXAudioProcessor& processor)
    : AudioProcessorEditor(&processor), processor_(processor)
{
    processor_.setEditorOpen(true);
    setLookAndFeel(&lookAndFeel_);

    // ------------------------------------------------------------------------
    // Top Bar Controls
    // ------------------------------------------------------------------------
    const auto& presets = getFactoryPresets();
    for (int i = 0; i < kNumPresets; ++i)
        presetBox_.addItem(presets[i].name, i + 1);
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
    presetBox_.onChange = [this]()
    {
        const int idx = presetBox_.getSelectedId() - 1;
        if (idx >= 0 && idx < kNumPresets)
        {
            processor_.applyFactoryPreset(idx);
            refreshVisualState();
        }
    };
    addAndMakeVisible(presetBox_);

    prevPresetBtn_.onClick = [this]()
    {
        const int nextIdx = (processor_.getCurrentProgram() + kNumPresets - 1) % kNumPresets;
        processor_.applyFactoryPreset(nextIdx);
        updatePresetBox();
        refreshVisualState();
    };
    nextPresetBtn_.onClick = [this]()
    {
        const int nextIdx = (processor_.getCurrentProgram() + 1) % kNumPresets;
        processor_.applyFactoryPreset(nextIdx);
        updatePresetBox();
        refreshVisualState();
    };
    addAndMakeVisible(prevPresetBtn_);
    addAndMakeVisible(nextPresetBtn_);

    for (int i = 0; i < 4; ++i)
    {
        auto& btn = stageButtons_[i];
        btn.setClickingTogglesState(false);
        btn.setColour(juce::TextButton::buttonOnColourId, ui::palette::kTungstenAmber);
        btn.setColour(juce::TextButton::textColourOnId, ui::palette::kBgChassis);
        btn.onClick = [this, i]()
        {
            if (auto* p = processor_.apvts.getParameter("stageSpace"))
                p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(i)));
            updateStageSpaceButtons();
        };
        addAndMakeVisible(btn);
    }

    playPatternBtn_.setClickingTogglesState(true);
    playPatternBtn_.setColour(juce::TextButton::buttonOnColourId, ui::palette::kEmberOrange);
    playPatternBtn_.setColour(juce::TextButton::textColourOnId, ui::palette::kBgChassis);
    addAndMakeVisible(playPatternBtn_);
    seqPlayAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        processor_.apvts, "seqPlay", playPatternBtn_);

    bpmSlider_.setSliderStyle(juce::Slider::LinearBar);
    bpmSlider_.setTextValueSuffix(" BPM");
    bpmSlider_.setColour(juce::Slider::trackColourId, ui::palette::kEmberOrange.withAlpha(0.35f));
    bpmSlider_.setColour(juce::Slider::textBoxTextColourId, ui::palette::kTextPrimary);
    bpmSlider_.setColour(juce::Slider::textBoxOutlineColourId, ui::palette::kBezelLine);
    addAndMakeVisible(bpmSlider_);
    bpmAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, "bpm", bpmSlider_);

    chromaBox_.addItem("C3-C6: BRAAAM", 1);
    chromaBox_.addItem("C3-C6: SUB DROP", 2);
    chromaBox_.addItem("C3-C6: BOWED METAL", 3);
    chromaBox_.addItem("C3-C6: SELECTED PAD", 4);
    addAndMakeVisible(chromaBox_);
    chromaAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        processor_.apvts, "chromaticTarget", chromaBox_);

    addAndMakeVisible(masterMeter_);

    // ------------------------------------------------------------------------
    // 12 Illuminated Velocity-Sensitive Cinematic Pads (3x4 Grid)
    // ------------------------------------------------------------------------
    for (int p = 0; p < kNumPads; ++p)
    {
        pads_[p] = std::make_unique<ui::CinematicPadButton>(p);
        pads_[p]->onSelect = [this](int idx) { selectPad(idx); };
        pads_[p]->onTrigger = [this](int idx, float vel) { processor_.triggerPadFromUI(idx, vel); };
        pads_[p]->onToggleMute = [this](int idx)
        {
            if (auto* param = processor_.apvts.getParameter(ImpactXAudioProcessor::padParamId(idx, "mute")))
            {
                const bool cur = param->getValue() > 0.5f;
                param->setValueNotifyingHost(cur ? 0.0f : 1.0f);
            }
            refreshVisualState();
        };
        pads_[p]->onToggleSolo = [this](int idx)
        {
            if (auto* param = processor_.apvts.getParameter(ImpactXAudioProcessor::padParamId(idx, "solo")))
            {
                const bool cur = param->getValue() > 0.5f;
                param->setValueNotifyingHost(cur ? 0.0f : 1.0f);
            }
            refreshVisualState();
        };
        addAndMakeVisible(*pads_[p]);
    }

    // ------------------------------------------------------------------------
    // Selected Pad Inspector (8 knobs)
    // ------------------------------------------------------------------------
    auditionBtn_.setColour(juce::TextButton::buttonColourId, ui::palette::kEmberOrange.withAlpha(0.24f));
    auditionBtn_.setColour(juce::TextButton::textColourOffId, ui::palette::kTungstenAmber);
    auditionBtn_.onClick = [this]() { processor_.triggerPadFromUI(selectedPad_, 0.94f); };
    addAndMakeVisible(auditionBtn_);

    altModeBtn_.setClickingTogglesState(false);
    altModeBtn_.setColour(juce::TextButton::buttonOnColourId, ui::palette::kPlasmaCyan);
    altModeBtn_.setColour(juce::TextButton::textColourOnId, ui::palette::kBgChassis);
    altModeBtn_.onClick = [this]()
    {
        if (auto* param = processor_.apvts.getParameter(ImpactXAudioProcessor::padParamId(selectedPad_, "char")))
        {
            const bool cur = param->getValue() > 0.5f;
            param->setValueNotifyingHost(cur ? 0.0f : 1.0f);
        }
        refreshVisualState();
    };
    addAndMakeVisible(altModeBtn_);

    padTune_ = std::make_unique<ui::LabeledRotary>("TUNE", ui::palette::kEmberOrange);
    padTune_->setValueFormatter([](double v) { return (v >= 0.0 ? "+" : "") + juce::String(v, 1) + " st"; });

    padDecay_ = std::make_unique<ui::LabeledRotary>("DECAY", ui::palette::kEmberOrange);
    padPunch_ = std::make_unique<ui::LabeledRotary>("PUNCH", ui::palette::kEmberOrange);
    padFlam_ = std::make_unique<ui::LabeledRotary>("FLAM / SPREAD", ui::palette::kTungstenAmber);
    padDrive_ = std::make_unique<ui::LabeledRotary>("DRIVE", ui::palette::kEmberOrange);

    padPan_ = std::make_unique<ui::LabeledRotary>("PAN", ui::palette::kTungstenAmber);
    padPan_->setValueFormatter([](double v)
    {
        if (std::fabs(v) < 0.03) return juce::String("C");
        const int pct = static_cast<int>(std::round(std::fabs(v) * 100.0));
        return (v < 0.0 ? "L" : "R") + juce::String(pct);
    });

    padSend_ = std::make_unique<ui::LabeledRotary>("STAGE SEND", ui::palette::kPlasmaCyan);
    padLevel_ = std::make_unique<ui::LabeledRotary>("LEVEL", ui::palette::kTungstenAmber);

    for (auto* k : { padTune_.get(), padDecay_.get(), padPunch_.get(), padFlam_.get(),
                     padDrive_.get(), padPan_.get(), padSend_.get(), padLevel_.get() })
        addAndMakeVisible(*k);

    // ------------------------------------------------------------------------
    // Live Waveform & Spectrum Monitor
    // ------------------------------------------------------------------------
    addAndMakeVisible(monitor_);

    // ------------------------------------------------------------------------
    // Master Slam Bus (5 knobs)
    // ------------------------------------------------------------------------
    masterSubWeight_ = std::make_unique<ui::LabeledRotary>("SUB WEIGHT", ui::palette::kEmberOrange);
    masterSlamComp_ = std::make_unique<ui::LabeledRotary>("SLAM COMP", ui::palette::kEmberOrange);
    masterStageSize_ = std::make_unique<ui::LabeledRotary>("STAGE SIZE", ui::palette::kPlasmaCyan);
    masterStageMix_ = std::make_unique<ui::LabeledRotary>("STAGE MIX", ui::palette::kPlasmaCyan);
    masterOutput_ = std::make_unique<ui::LabeledRotary>("OUTPUT", ui::palette::kTungstenAmber);
    masterOutput_->setValueFormatter([](double v)
    {
        if (v <= 0.002) return juce::String("-INF");
        const double db = -36.0 + 42.0 * v;
        return (db >= 0.0 ? "+" : "") + juce::String(db, 1) + "dB";
    });

    for (auto* k : { masterSubWeight_.get(), masterSlamComp_.get(), masterStageSize_.get(),
                     masterStageMix_.get(), masterOutput_.get() })
        addAndMakeVisible(*k);

    subWeightAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, "subWeight", masterSubWeight_->slider());
    slamCompAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, "slamComp", masterSlamComp_->slider());
    stageSizeAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, "stageSize", masterStageSize_->slider());
    stageMixAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, "stageMix", masterStageMix_->slider());
    outputAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, "outputGain", masterOutput_->slider());

    // ------------------------------------------------------------------------
    // Bottom 16-Step Sequencer Controls
    // ------------------------------------------------------------------------
    for (int i = 0; i < 3; ++i)
    {
        auto& btn = intensityButtons_[i];
        btn.setColour(juce::TextButton::buttonOnColourId, ui::palette::kEmberOrange);
        btn.setColour(juce::TextButton::textColourOnId, ui::palette::kBgChassis);
        btn.onClick = [this, i]()
        {
            if (auto* p = processor_.apvts.getParameter("intensity"))
                p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(i)));
            updateIntensityButtons();
        };
        addAndMakeVisible(btn);
    }

    clearLaneBtn_.onClick = [this]()
    {
        processor_.clearSequencerLane(selectedPad_);
        refreshVisualState();
    };
    resetPatBtn_.onClick = [this]()
    {
        processor_.resetSequencerPattern();
        refreshVisualState();
    };
    addAndMakeVisible(clearLaneBtn_);
    addAndMakeVisible(resetPatBtn_);

    sequencerStrip_.onStepClicked = [this](int step)
    {
        processor_.cycleSequencerStep(selectedPad_, step);
        refreshVisualState();
    };
    sequencerStrip_.onStepRightClicked = [this](int step)
    {
        processor_.setSequencerStep(selectedPad_, step, 0.0f);
        refreshVisualState();
    };
    addAndMakeVisible(sequencerStrip_);

    selectPad(processor_.getSelectedPad());
    setOpaque(true);
    setSize(1240, 760);
    refreshVisualState();
    startTimerHz(30);
}

ImpactXAudioProcessorEditor::~ImpactXAudioProcessorEditor()
{
    stopTimer();
    processor_.setEditorOpen(false);
    setLookAndFeel(nullptr);
}

void ImpactXAudioProcessorEditor::selectPad(int padIndex)
{
    selectedPad_ = std::clamp(padIndex, 0, kNumPads - 1);
    processor_.setSelectedPad(selectedPad_);
    for (int p = 0; p < kNumPads; ++p)
        pads_[p]->setSelected(p == selectedPad_);

    rebindPadInspector(selectedPad_);
    refreshVisualState();
    repaint();
}

void ImpactXAudioProcessorEditor::rebindPadInspector(int padIndex)
{
    padTuneAtt_.reset();
    padDecayAtt_.reset();
    padPunchAtt_.reset();
    padFlamAtt_.reset();
    padDriveAtt_.reset();
    padPanAtt_.reset();
    padSendAtt_.reset();
    padLevelAtt_.reset();

    const auto cat = kPadInfo[padIndex].category;
    const juce::Colour accent = (cat == PadCategory::WarDrum)
                                    ? ui::palette::kEmberOrange
                                    : (cat == PadCategory::Metal ? ui::palette::kTungstenAmber : ui::palette::kPlasmaCyan);
    padTune_->setAccentColour(accent);
    padDecay_->setAccentColour(accent);
    padPunch_->setAccentColour(accent);
    padDrive_->setAccentColour(accent);

    padTuneAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "tune"), padTune_->slider());
    padDecayAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "decay"), padDecay_->slider());
    padPunchAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "punch"), padPunch_->slider());
    padFlamAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "flam"), padFlam_->slider());
    padDriveAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "drive"), padDrive_->slider());
    padPanAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "pan"), padPan_->slider());
    padSendAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "send"), padSend_->slider());
    padLevelAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
        processor_.apvts, ImpactXAudioProcessor::padParamId(padIndex, "level"), padLevel_->slider());

    for (auto* k : { padTune_.get(), padDecay_.get(), padPunch_.get(), padFlam_.get(),
                     padDrive_.get(), padPan_.get(), padSend_.get(), padLevel_.get() })
        k->updateValueText();
}

void ImpactXAudioProcessorEditor::updateStageSpaceButtons()
{
    const int active = static_cast<int>(std::round(processor_.apvts.getRawParameterValue("stageSpace")->load()));
    for (int i = 0; i < 4; ++i)
        stageButtons_[i].setToggleState(i == active, juce::dontSendNotification);
}

void ImpactXAudioProcessorEditor::updateIntensityButtons()
{
    const int active = static_cast<int>(std::round(processor_.apvts.getRawParameterValue("intensity")->load()));
    for (int i = 0; i < 3; ++i)
        intensityButtons_[i].setToggleState(i == active, juce::dontSendNotification);
}

void ImpactXAudioProcessorEditor::updatePresetBox()
{
    presetBox_.setSelectedId(processor_.getCurrentProgram() + 1, juce::dontSendNotification);
}

void ImpactXAudioProcessorEditor::refreshVisualState()
{
    const int procSelected = processor_.getSelectedPad();
    if (procSelected != selectedPad_)
    {
        selectedPad_ = procSelected;
        rebindPadInspector(selectedPad_);
    }

    updatePresetBox();
    updateStageSpaceButtons();
    updateIntensityButtons();

    // Synchronously mirror APVTS values into sliders/buttons so headless offline rendering updates every knob per frame!
    auto syncSlider = [](ui::LabeledRotary& rotary, float val)
    {
        if (std::fabs(rotary.slider().getValue() - static_cast<double>(val)) > 1.0e-4)
        {
            rotary.slider().setValue(static_cast<double>(val), juce::dontSendNotification);
            rotary.updateValueText();
        }
    };

    syncSlider(*padTune_,  processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "tune"))->load());
    syncSlider(*padDecay_, processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "decay"))->load());
    syncSlider(*padPunch_, processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "punch"))->load());
    syncSlider(*padFlam_,  processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "flam"))->load());
    syncSlider(*padDrive_, processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "drive"))->load());
    syncSlider(*padPan_,   processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "pan"))->load());
    syncSlider(*padSend_,  processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "send"))->load());
    syncSlider(*padLevel_, processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "level"))->load());

    syncSlider(*masterSubWeight_, processor_.apvts.getRawParameterValue("subWeight")->load());
    syncSlider(*masterSlamComp_,  processor_.apvts.getRawParameterValue("slamComp")->load());
    syncSlider(*masterStageSize_, processor_.apvts.getRawParameterValue("stageSize")->load());
    syncSlider(*masterStageMix_,  processor_.apvts.getRawParameterValue("stageMix")->load());
    syncSlider(*masterOutput_,    processor_.apvts.getRawParameterValue("outputGain")->load());

    const double bpmVal = static_cast<double>(processor_.apvts.getRawParameterValue("bpm")->load());
    if (std::fabs(bpmSlider_.getValue() - bpmVal) > 0.05)
        bpmSlider_.setValue(bpmVal, juce::dontSendNotification);

    const int chromaId = static_cast<int>(std::round(processor_.apvts.getRawParameterValue("chromaticTarget")->load())) + 1;
    if (chromaBox_.getSelectedId() != chromaId)
        chromaBox_.setSelectedId(chromaId, juce::dontSendNotification);

    const bool seqOn = processor_.apvts.getRawParameterValue("seqPlay")->load() > 0.5f;
    if (playPatternBtn_.getToggleState() != seqOn)
        playPatternBtn_.setToggleState(seqOn, juce::dontSendNotification);

    const auto snap = processor_.getTelemetrySnapshot();
    monitor_.updateTelemetry(snap);
    masterMeter_.setLevels(snap.peakL, snap.peakR, snap.rmsL, snap.rmsR, snap.limiterGrDb);

    for (int p = 0; p < kNumPads; ++p)
    {
        const bool m = processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(p, "mute"))->load() > 0.5f;
        const bool s = processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(p, "solo"))->load() > 0.5f;
        const bool alt = processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(p, "char"))->load() > 0.5f;
        pads_[p]->setFlashLevel(snap.padFlash[p]);
        pads_[p]->setMuteSolo(m, s);
        pads_[p]->setAlternateCharacter(alt);
        pads_[p]->setSelected(p == selectedPad_);
    }

    const bool selAlt = processor_.apvts.getRawParameterValue(ImpactXAudioProcessor::padParamId(selectedPad_, "char"))->load() > 0.5f;
    if (altModeBtn_.getToggleState() != selAlt)
        altModeBtn_.setToggleState(selAlt, juce::dontSendNotification);
    juce::String altText;
    if (selectedPad_ == 3)      altText = selAlt ? "MODE: RIM/STICK" : "MODE: WAR TOMS";
    else if (selectedPad_ == 5) altText = selAlt ? "MODE: BRAKE DRUM" : "MODE: STEEL PIPE";
    else if (selectedPad_ == 10) altText = selAlt ? "MODE: TEMPO SYNC" : "MODE: FREE 1-4s";
    else                        altText = selAlt ? "MODE: ALT" : "MODE: STD";
    if (altModeBtn_.getButtonText() != altText)
        altModeBtn_.setButtonText(altText);

    sequencerStrip_.setState(selectedPad_, processor_.getStepPatternCopy(), snap.activeStep);
}

void ImpactXAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;
    refreshVisualState();
}

void ImpactXAudioProcessorEditor::resized()
{
    constexpr int pad = 12;
    auto area = getLocalBounds().reduced(pad);

    // 1. Top Bar (height 56px)
    topBarRect_ = area.removeFromTop(56);
    area.removeFromTop(10);

    {
        auto tb = topBarRect_.reduced(10, 10);
        tb.removeFromLeft(188); // IMPACTX badge painted directly

        // Preset selector
        prevPresetBtn_.setBounds(tb.removeFromLeft(26));
        tb.removeFromLeft(4);
        presetBox_.setBounds(tb.removeFromLeft(216));
        tb.removeFromLeft(4);
        nextPresetBtn_.setBounds(tb.removeFromLeft(26));
        tb.removeFromLeft(14);

        // Stage Space 4 segmented buttons
        const int stageW = 72;
        for (int i = 0; i < 4; ++i)
        {
            stageButtons_[i].setBounds(tb.removeFromLeft(i == 2 || i == 3 ? 78 : stageW));
            tb.removeFromLeft(3);
        }
        tb.removeFromLeft(10);

        // Play groove + BPM
        playPatternBtn_.setBounds(tb.removeFromLeft(96));
        tb.removeFromLeft(6);
        bpmSlider_.setBounds(tb.removeFromLeft(78));
        tb.removeFromLeft(8);

        // Master Meter at far right
        masterMeter_.setBounds(tb.removeFromRight(174));
    }

    // 2. Bottom 16-Step Sequencer Strip (height 126px)
    sequencerPanelRect_ = area.removeFromBottom(126);
    area.removeFromBottom(10);

    {
        auto seqArea = sequencerPanelRect_.reduced(12, 8);
        auto header = seqArea.removeFromTop(24);
        header.removeFromLeft(328); // Title + selected lane painted cleanly

        for (int i = 0; i < 3; ++i)
        {
            intensityButtons_[i].setBounds(header.removeFromLeft(44));
            header.removeFromLeft(3);
        }
        header.removeFromLeft(10);
        clearLaneBtn_.setBounds(header.removeFromLeft(84));
        header.removeFromLeft(5);
        resetPatBtn_.setBounds(header.removeFromLeft(98));
        header.removeFromLeft(12);
        chromaBox_.setBounds(header.removeFromLeft(154));

        seqArea.removeFromTop(6);
        sequencerStrip_.setBounds(seqArea);
    }

    // 3. Main Center: Left = 12 Cinematic Pads (684px), Right = Inspector + Monitor + Master Bus
    padsPanelRect_ = area.removeFromLeft(684);
    area.removeFromLeft(12);

    {
        auto padArea = padsPanelRect_.reduced(12, 10);
        const int rowHeaderH = 20;
        const int rowGap = 10;
        const int colGap = 10;
        const int totalRowH = (padArea.getHeight() - 3 * rowHeaderH - 2 * rowGap) / 3;
        const int padW = (padArea.getWidth() - 3 * colGap) / 4;

        for (int row = 0; row < 3; ++row)
        {
            padArea.removeFromTop(rowHeaderH); // row category header drawn in paint()
            auto rowRect = padArea.removeFromTop(totalRowH);
            for (int col = 0; col < 4; ++col)
            {
                const int p = row * 4 + col;
                auto cell = rowRect.removeFromLeft(padW);
                pads_[p]->setBounds(cell);
                if (col < 3)
                    rowRect.removeFromLeft(colGap);
            }
            if (row < 2)
                padArea.removeFromTop(rowGap);
        }
    }

    // Right Column: Inspector (242px) + Monitor (138px) + Master Slam Bus (remaining ~144px)
    inspectorPanelRect_ = area.removeFromTop(242);
    area.removeFromTop(10);
    monitorPanelRect_ = area.removeFromTop(138);
    area.removeFromTop(10);
    masterPanelRect_ = area;

    {
        auto insp = inspectorPanelRect_.reduced(12, 8);
        auto hdr = insp.removeFromTop(26);
        auditionBtn_.setBounds(hdr.removeFromRight(74));
        hdr.removeFromRight(6);
        altModeBtn_.setBounds(hdr.removeFromRight(124));

        insp.removeFromTop(6);
        const int knobRowH = (insp.getHeight() - 6) / 2;
        const int knobW = insp.getWidth() / 4;

        auto row1 = insp.removeFromTop(knobRowH);
        padTune_->setBounds(row1.removeFromLeft(knobW));
        padDecay_->setBounds(row1.removeFromLeft(knobW));
        padPunch_->setBounds(row1.removeFromLeft(knobW));
        padFlam_->setBounds(row1);

        insp.removeFromTop(6);
        auto row2 = insp;
        padDrive_->setBounds(row2.removeFromLeft(knobW));
        padPan_->setBounds(row2.removeFromLeft(knobW));
        padSend_->setBounds(row2.removeFromLeft(knobW));
        padLevel_->setBounds(row2);
    }

    monitor_.setBounds(monitorPanelRect_.reduced(4));

    {
        auto mb = masterPanelRect_.reduced(12, 8);
        mb.removeFromTop(22); // Master Slam Bus header drawn in paint()
        const int kw = mb.getWidth() / 5;
        masterSubWeight_->setBounds(mb.removeFromLeft(kw));
        masterSlamComp_->setBounds(mb.removeFromLeft(kw));
        masterStageSize_->setBounds(mb.removeFromLeft(kw));
        masterStageMix_->setBounds(mb.removeFromLeft(kw));
        masterOutput_->setBounds(mb);
    }
}

void ImpactXAudioProcessorEditor::paint(juce::Graphics& g)
{
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg)
    {
    // Dark gunmetal steel chassis background
    juce::ColourGradient bgGrad(juce::Colour(0xFF13171F), 0.0f, 0.0f,
                                juce::Colour(0xFF0A0C10), 0.0f, static_cast<float>(getHeight()), false);
    bg.setGradientFill(bgGrad);
    bg.fillAll();

    // Subtle brushed steel horizontal lines
    bg.setColour(juce::Colours::white.withAlpha(0.015f));
    for (int y = 0; y < getHeight(); y += 4)
        bg.drawHorizontalLine(y, 0.0f, static_cast<float>(getWidth()));

    auto drawPanel = [&](juce::Rectangle<int> rect, juce::Colour topAccent)
    {
        const auto rf = rect.toFloat();
        bg.setColour(ui::palette::kPanelDark);
        bg.fillRoundedRectangle(rf, 8.0f);
        bg.setColour(ui::palette::kBezelLine);
        bg.drawRoundedRectangle(rf, 8.0f, 1.1f);
        bg.setColour(topAccent.withAlpha(0.65f));
        bg.fillRoundedRectangle(rf.getX() + 14.0f, rf.getY(), rf.getWidth() - 28.0f, 2.0f, 1.0f);
    };

    drawPanel(topBarRect_, ui::palette::kEmberOrange);
    drawPanel(padsPanelRect_, ui::palette::kEmberOrange);
    drawPanel(inspectorPanelRect_, ui::palette::kTungstenAmber);
    drawPanel(masterPanelRect_, ui::palette::kEmberOrange);
    drawPanel(sequencerPanelRect_, ui::palette::kTungstenAmber);

    // Top-left IMPACTX machined badge
    {
        auto b = topBarRect_.reduced(12, 8).removeFromLeft(182);
        bg.setColour(ui::palette::kEmberOrange);
        bg.fillRoundedRectangle(static_cast<float>(b.getX()), static_cast<float>(b.getY() + 3), 4.5f, static_cast<float>(b.getHeight() - 6), 2.0f);

        bg.setColour(ui::palette::kTextPrimary);
        bg.setFont(juce::Font(juce::FontOptions(22.0f, juce::Font::bold)));
        bg.drawText("IMPACTX", b.getX() + 12, b.getY(), 120, 24, juce::Justification::centredLeft, false);

        bg.setColour(ui::palette::kTungstenAmber);
        bg.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
        bg.drawText("CINEMATIC DSP ENGINE", b.getX() + 12, b.getY() + 23, 165, 14, juce::Justification::centredLeft, false);
    }

    // Pad Row Category Headers
    {
        auto padArea = padsPanelRect_.reduced(12, 10);
        const int rowHeaderH = 20;
        const int rowGap = 10;
        const int totalRowH = (padArea.getHeight() - 3 * rowHeaderH - 2 * rowGap) / 3;

        const std::array<const char*, 3> titles = {
            "ROW 1  //  WAR DRUMS & TAIKO MEMBRANES  (C2 - D#2)",
            "ROW 2  //  METALLIC PERCUSSION & GONGS  (E2 - G2)",
            "ROW 3  //  TRAILER FX: SUB, BRAAAM, RISER & WHOOSH  (G#2 - B2)"
        };
        const std::array<juce::Colour, 3> colours = {
            ui::palette::kEmberOrange,
            ui::palette::kTungstenAmber,
            ui::palette::kPlasmaCyan
        };

        for (int row = 0; row < 3; ++row)
        {
            auto hdr = padArea.removeFromTop(rowHeaderH);
            bg.setColour(colours[row]);
            bg.fillEllipse(static_cast<float>(hdr.getX() + 2), static_cast<float>(hdr.getCentreY() - 3), 6.0f, 6.0f);
            bg.setFont(juce::Font(juce::FontOptions(11.0f, juce::Font::bold)));
            bg.setColour(colours[row].brighter(0.15f));
            bg.drawText(titles[row], hdr.withTrimmedLeft(14), juce::Justification::centredLeft, false);
            padArea.removeFromTop(totalRowH + (row < 2 ? rowGap : 0));
        }
    }

    // Selected Pad Inspector Header
    {
        auto hdr = inspectorPanelRect_.reduced(12, 8).removeFromTop(26);
        const auto& info = kPadInfo[selectedPad_];
        const juce::String badge = "PAD " + juce::String(selectedPad_ + 1).paddedLeft('0', 2)
                                 + "  ·  " + info.shortName + "  (" + info.midiNoteName + ")";
        bg.setColour(ui::palette::kTungstenAmber);
        bg.setFont(juce::Font(juce::FontOptions(13.0f, juce::Font::bold)));
        bg.drawText(badge, hdr.withTrimmedRight(208), juce::Justification::centredLeft, false);
    }

    // Master Slam Bus Header
    {
        auto hdr = masterPanelRect_.reduced(12, 8).removeFromTop(20);
        bg.setColour(ui::palette::kEmberOrange);
        bg.setFont(juce::Font(juce::FontOptions(11.5f, juce::Font::bold)));
        bg.drawText("MASTER SLAM BUS  //  8x8 FDN STAGE, PARALLEL SLAM & TRUE-PEAK LIMITER",
                   hdr, juce::Justification::centredLeft, false);
    }

    // Bottom Sequencer Header & MIDI Map Legend
    {
        auto hdr = sequencerPanelRect_.reduced(12, 8).removeFromTop(24);
        const auto& info = kPadInfo[selectedPad_];
        bg.setColour(ui::palette::kTungstenAmber);
        bg.setFont(juce::Font(juce::FontOptions(11.5f, juce::Font::bold)));
        bg.drawText("16-STEP OSTINATO  //  LANE: " + juce::String(info.shortName),
                   hdr.withWidth(320), juce::Justification::centredLeft, false);

        bg.setColour(ui::palette::kTextMuted);
        bg.setFont(juce::Font(juce::FontOptions(10.5f, juce::Font::bold)));
        bg.drawText("MIDI: C2-B2 PADS  |  C3-C6 CHROMATIC  |  CLICK STEP TO CYCLE",
                   hdr.withTrimmedLeft(750), juce::Justification::centredRight, false);
    }
    }, static_cast<uint64_t>(selectedPad_));
}

} // namespace impactx
