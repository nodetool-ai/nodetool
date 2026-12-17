#include "PluginEditor.h"

using namespace bassx::ui;
using IDs = BassXAudioProcessor::ParamIDs;

BassXAudioProcessorEditor::BassXAudioProcessorEditor(BassXAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor(p),
      presetBar(p),
      fretboard(p),
      oscilloscope(p)
{
    setLookAndFeel(&lookAndFeel);

    addAndMakeVisible(presetBar);
    addAndMakeVisible(fretboard);
    addAndMakeVisible(oscilloscope);

    addAndMakeVisible(instrumentSection);
    addAndMakeVisible(pickupSection);
    addAndMakeVisible(dynamicsSection);
    addAndMakeVisible(ampSection);
    addAndMakeVisible(cabFxSection);

    auto& apvts = processor.getAPVTS();

    auto setupCombo = [&](juce::ComboBox& box, juce::Label& lbl, const juce::String& labelText,
                          const char* paramId, std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment>& att)
    {
        if (auto* choice = dynamic_cast<juce::AudioParameterChoice*>(apvts.getParameter(paramId)))
        {
            for (int i = 0; i < choice->choices.size(); ++i)
                box.addItem(choice->choices[i], i + 1);
        }
        lbl.setText(labelText, juce::dontSendNotification);
        lbl.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        lbl.setColour(juce::Label::textColourId, Palette::textMuted);
        addAndMakeVisible(lbl);
        addAndMakeVisible(box);
        att = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(apvts, paramId, box);
    };

    setupCombo(bassTypeBox,    bassTypeLbl,    "BASS MODEL", IDs::bassType,    bassTypeAtt);
    setupCombo(playStyleBox,   playStyleLbl,   "PLAY STYLE", IDs::playStyle,   playStyleAtt);
    setupCombo(stringTypeBox,  stringTypeLbl,  "STRINGS",    IDs::stringType,  stringTypeAtt);
    setupCombo(ampModelBox,    ampModelLbl,    "AMP HEAD",   IDs::ampModel,    ampModelAtt);
    setupCombo(cabinetTypeBox, cabinetTypeLbl, "CABINET",    IDs::cabinetType, cabinetTypeAtt);

    addAndMakeVisible(ultraLoBtn);
    addAndMakeVisible(ultraHiBtn);
    ultraLoAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, IDs::ultraLo, ultraLoBtn);
    ultraHiAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, IDs::ultraHi, ultraHiBtn);

    auto makeKnob = [&](std::unique_ptr<LabeledKnob>& ptr, const char* id, const char* title,
                        juce::Colour col = Palette::amber, const char* suffix = "")
    {
        ptr = std::make_unique<LabeledKnob>(apvts, id, title, col, suffix);
        addAndMakeVisible(*ptr);
    };

    // Instrument & String Physics
    makeKnob(kPluckPos,    IDs::pluckPosition, "PLUCK POS",   Palette::amber);
    makeKnob(kBrightness,  IDs::brightness,    "BRIGHTNESS",  Palette::amber);
    makeKnob(kSustain,     IDs::sustain,       "SUSTAIN",     Palette::amber);
    makeKnob(kFretBuzz,    IDs::fretBuzz,      "FRET BUZZ",   Palette::amber);
    makeKnob(kStringAge,   IDs::stringAge,     "STRING AGE",  Palette::amber);
    makeKnob(kAttackNoise, IDs::fingerNoise,   "ATTACK",      Palette::amber);
    makeKnob(kBodyWood,    IDs::bodyResonance, "BODY WOOD",   Palette::amber);
    makeKnob(kSlideMs,     IDs::slideTimeMs,   "SLIDE",       Palette::amber, " ms");

    // Magnetic Pickups & Active Preamp
    makeKnob(kPickupBlend, IDs::pickupBlend,   "NECK/BRDG",   Palette::amberGlow);
    makeKnob(kTone,        IDs::toneKnob,      "TONE",        Palette::amberGlow);
    makeKnob(kMagnetHeat,  IDs::pickupHeight,  "MAGNET",      Palette::amberGlow);
    makeKnob(kPreBass,     IDs::activeBass,    "PRE BASS",    Palette::amberGlow, " dB");
    makeKnob(kPreMid,      IDs::activeMid,     "PRE MID",     Palette::amberGlow, " dB");
    makeKnob(kPreTreble,   IDs::activeTreble,  "PRE TREB",    Palette::amberGlow, " dB");

    // Sub Weight & Optical Compressor
    makeKnob(kSubOctave,   IDs::subOctave,     "SUB WEIGHT",  Palette::teal);
    makeKnob(kCompAmount,  IDs::compAmount,    "COMP",        Palette::teal);
    makeKnob(kCompPunch,   IDs::compPunch,     "PUNCH",       Palette::teal);

    // Tube Amp
    makeKnob(kAmpDrive,    IDs::ampDrive,      "TUBE DRIVE",  Palette::copper);
    makeKnob(kAmpBass,     IDs::ampBass,       "BASS",        Palette::copper);
    makeKnob(kAmpMid,      IDs::ampMid,        "MID",         Palette::copper);
    makeKnob(kAmpTreble,   IDs::ampTreble,     "TREBLE",      Palette::copper);

    // Speaker Cabinet & Studio Chain
    makeKnob(kCabMix,      IDs::cabMix,        "DI / CAB",    Palette::amber);
    makeKnob(kChorus,      IDs::chorusMix,     "CHORUS",      Palette::amber);
    makeKnob(kRoom,        IDs::roomMix,       "ROOM",        Palette::amber);
    makeKnob(kMaster,      IDs::masterGain,    "MASTER",      Palette::amberGlow, " dB");

    setOpaque(true);
    setSize(1060, 720);
    refreshDisplay(); // Populate fretboard & scope immediately on first frame
    startTimerHz(30);
}

BassXAudioProcessorEditor::~BassXAudioProcessorEditor()
{
    stopTimer();
    setLookAndFeel(nullptr);
}

void BassXAudioProcessorEditor::paint(juce::Graphics& g)
{
    g.fillAll(Palette::bgDark);
}

void BassXAudioProcessorEditor::resized()
{
    auto area = getLocalBounds();
    presetBar.setBounds(area.removeFromTop(50));

    area.reduce(12, 10);

    // Top Strip: Live Vibrating 5-String Fretboard + Oscilloscope & Meters
    auto topStrip = area.removeFromTop(148);
    auto scopeRect = topStrip.removeFromRight(296);
    topStrip.removeFromRight(10);
    fretboard.setBounds(topStrip);
    oscilloscope.setBounds(scopeRect);

    area.removeFromTop(10);

    // Row 1: Instrument Physics (left 58%) + Pickups & Active Preamp (right 42%)
    auto row1 = area.removeFromTop(246);
    auto instArea = row1.removeFromLeft(static_cast<int>(row1.getWidth() * 0.58f));
    row1.removeFromLeft(10);
    auto pupArea = row1;

    instrumentSection.setBounds(instArea);
    pickupSection.setBounds(pupArea);

    auto layoutKnobGrid = [](juce::Rectangle<int> grid, std::initializer_list<LabeledKnob*> knobs, int cols)
    {
        const int count = static_cast<int>(knobs.size());
        const int rows = (count + cols - 1) / cols;
        const int cellW = grid.getWidth() / cols;
        const int cellH = grid.getHeight() / std::max(1, rows);
        int idx = 0;
        for (auto* k : knobs)
        {
            const int r = idx / cols;
            const int c = idx % cols;
            k->setBounds(grid.getX() + c * cellW + 4, grid.getY() + r * cellH + 2, cellW - 8, cellH - 4);
            ++idx;
        }
    };

    // Inside Instrument Section
    {
        auto inner = instArea.withTrimmedTop(28).reduced(10, 6);
        auto comboRow = inner.removeFromTop(40);
        const int cw = comboRow.getWidth() / 3;
        auto placeCombo = [](juce::Rectangle<int> slot, juce::Label& lbl, juce::ComboBox& box)
        {
            slot.reduce(4, 0);
            lbl.setBounds(slot.removeFromTop(13));
            box.setBounds(slot.removeFromTop(24));
        };
        placeCombo(comboRow.removeFromLeft(cw), bassTypeLbl, bassTypeBox);
        placeCombo(comboRow.removeFromLeft(cw), playStyleLbl, playStyleBox);
        placeCombo(comboRow, stringTypeLbl, stringTypeBox);

        inner.removeFromTop(4);
        layoutKnobGrid(inner, { kPluckPos.get(), kBrightness.get(), kSustain.get(), kFretBuzz.get(),
                                kStringAge.get(), kAttackNoise.get(), kBodyWood.get(), kSlideMs.get() }, 4);
    }

    // Inside Pickup & Preamp Section
    {
        auto inner = pupArea.withTrimmedTop(30).reduced(10, 8);
        layoutKnobGrid(inner, { kPickupBlend.get(), kTone.get(), kMagnetHeat.get(),
                                kPreBass.get(), kPreMid.get(), kPreTreble.get() }, 3);
    }

    area.removeFromTop(10);

    // Row 2: Sub & Comp (26%) + Tube Amp (39%) + Cabinet & Studio Chain (35%)
    auto row2 = area;
    const int totalW = row2.getWidth();
    auto dynArea = row2.removeFromLeft(static_cast<int>(totalW * 0.255f));
    row2.removeFromLeft(10);
    auto ampArea = row2.removeFromLeft(static_cast<int>(totalW * 0.385f));
    row2.removeFromLeft(10);
    auto cabArea = row2;

    dynamicsSection.setBounds(dynArea);
    ampSection.setBounds(ampArea);
    cabFxSection.setBounds(cabArea);

    // Inside Sub & Optical Comp
    {
        auto inner = dynArea.withTrimmedTop(32).reduced(8, 10);
        auto topHalf = inner.removeFromTop(inner.getHeight() / 2);
        kSubOctave->setBounds(topHalf.withSizeKeepingCentre(108, topHalf.getHeight() - 4));
        layoutKnobGrid(inner, { kCompAmount.get(), kCompPunch.get() }, 2);
    }

    // Inside Tube Amp Section
    {
        auto inner = ampArea.withTrimmedTop(28).reduced(10, 6);
        auto topRow = inner.removeFromTop(42);
        auto modelSlot = topRow.removeFromLeft(static_cast<int>(topRow.getWidth() * 0.50f)).reduced(2, 0);
        ampModelLbl.setBounds(modelSlot.removeFromTop(13));
        ampModelBox.setBounds(modelSlot.removeFromTop(24));

        topRow.removeFromLeft(6);
        auto switchSlot = topRow.withTrimmedTop(12);
        const int swW = (switchSlot.getWidth() - 6) / 2;
        ultraLoBtn.setBounds(switchSlot.removeFromLeft(swW).withHeight(26));
        switchSlot.removeFromLeft(6);
        ultraHiBtn.setBounds(switchSlot.withHeight(26));

        inner.removeFromTop(16);
        layoutKnobGrid(inner.withHeight(124), { kAmpDrive.get(), kAmpBass.get(), kAmpMid.get(), kAmpTreble.get() }, 4);
    }

    // Inside Cabinet & Studio Chain Section
    {
        auto inner = cabArea.withTrimmedTop(28).reduced(10, 6);
        auto topRow = inner.removeFromTop(42).reduced(2, 0);
        cabinetTypeLbl.setBounds(topRow.removeFromTop(13));
        cabinetTypeBox.setBounds(topRow.removeFromTop(24));

        inner.removeFromTop(16);
        layoutKnobGrid(inner.withHeight(124), { kCabMix.get(), kChorus.get(), kRoom.get(), kMaster.get() }, 4);
    }
}

void BassXAudioProcessorEditor::refreshDisplay()
{
    presetBar.syncFromProcessor();
    const auto snap = processor.getTelemetry();
    const auto params = processor.readParameters();
    fretboard.updateFromTelemetry(snap, params.pluckPosition, params.pickupBlend);
    oscilloscope.update(snap);
}

void BassXAudioProcessorEditor::timerCallback()
{
    if (!isShowing())
        return;
    refreshDisplay();
}
