#include "PluginEditor.h"

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <sstream>

namespace choirx
{

namespace
{
juce::String fmtPct(float v)
{
    return juce::String(static_cast<int>(std::lround(v * 100.0f))) + "%";
}

juce::String fmtSignedPct(float v)
{
    const int p = static_cast<int>(std::lround(v * 100.0f));
    return (p > 0 ? "+" : "") + juce::String(p) + "%";
}

juce::String fmtSec(float v)
{
    if (v < 0.1f)
        return juce::String(static_cast<int>(std::lround(v * 1000.0f))) + "ms";
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(v < 1.0f ? 2 : 1) << v << "s";
    return oss.str();
}

juce::String fmtHz(float v)
{
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(v < 1.0f ? 2 : 1) << v << "Hz";
    return oss.str();
}

void drawCard(juce::Graphics& g, juce::Rectangle<int> area, const juce::String& title, const juce::String& subtitle = {})
{
    const auto r = area.toFloat().reduced(0.5f);
    g.setColour(Palette::bgCard);
    g.fillRoundedRectangle(r, 7.0f);

    // Subtle header strip
    const auto hdr = r.withHeight(24.0f);
    g.setColour(Palette::bgCardHeader);
    g.fillRoundedRectangle(hdr, 7.0f);
    g.fillRect(hdr.withTrimmedTop(12.0f));

    g.setColour(Palette::borderSubtle);
    g.drawHorizontalLine(static_cast<int>(hdr.getBottom()), r.getX() + 1.0f, r.getRight() - 1.0f);
    g.drawRoundedRectangle(r, 7.0f, 1.0f);

    // Gold accent dot + title
    g.setColour(Palette::gold);
    g.fillEllipse(r.getX() + 10.0f, hdr.getCentreY() - 2.5f, 5.0f, 5.0f);

    g.setColour(Palette::ivory);
    g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
    g.drawText(title, static_cast<int>(r.getX() + 20), static_cast<int>(hdr.getY()), 190, 24,
               juce::Justification::centredLeft);

    if (subtitle.isNotEmpty())
    {
        g.setColour(Palette::gold.withAlpha(0.85f));
        g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        g.drawText(subtitle, static_cast<int>(r.getRight() - 125), static_cast<int>(hdr.getY()), 115, 24,
                   juce::Justification::centredRight);
    }
}
} // namespace

ChoirXAudioProcessorEditor::ChoirXAudioProcessorEditor(ChoirXAudioProcessor& procIn)
    : AudioProcessorEditor(&procIn), proc(procIn)
{
    setLookAndFeel(&lnf);
    auto& apvts = proc.getApvts();

    // Top bar preset controls
    const auto& presets = getFactoryPresets();
    for (size_t i = 0; i < presets.size(); ++i)
        presetCombo.addItem(juce::String(presets[i].number) + "  " + presets[i].name, static_cast<int>(i) + 1);

    presetCombo.onChange = [this] {
        const int id = presetCombo.getSelectedId();
        if (id >= 1 && (id - 1) != proc.getCurrentProgram())
        {
            proc.applyFactoryPreset(id - 1);
            refreshVisualState();
        }
    };
    prevPresetBtn.onClick = [this] {
        const int n = proc.getNumPrograms();
        const int next = (proc.getCurrentProgram() - 1 + n) % n;
        proc.applyFactoryPreset(next);
        refreshVisualState();
    };
    nextPresetBtn.onClick = [this] {
        const int n = proc.getNumPrograms();
        const int next = (proc.getCurrentProgram() + 1) % n;
        proc.applyFactoryPreset(next);
        refreshVisualState();
    };

    addAndMakeVisible(prevPresetBtn);
    addAndMakeVisible(presetCombo);
    addAndMakeVisible(nextPresetBtn);

    sectionSelector = std::make_unique<SegmentedChoice>(
        apvts, ParamIDs::voiceType,
        juce::StringArray { "SATB", "SOP", "ALT", "TEN", "BAS", "BOY", "SOLO" });
    addAndMakeVisible(*sectionSelector);

    ensembleSelector = std::make_unique<SegmentedChoice>(
        apvts, ParamIDs::ensembleSize,
        juce::StringArray { "SOLO", "CHMB", "SYMPH", "MASS" });
    addAndMakeVisible(*ensembleSelector);

    addAndMakeVisible(meter);

    // Left card: Vowel Morph & Dynamics
    vowelPad = std::make_unique<VowelMorphPad>(apvts);
    addAndMakeVisible(*vowelPad);

    vowelModSrcSelector = std::make_unique<SegmentedChoice>(
        apvts, ParamIDs::vowelModSource,
        juce::StringArray { "DYNAMICS", "ENVELOPE", "LFO", "MOD+ENV" });
    addAndMakeVisible(*vowelModSrcSelector);

    dynamicsKnob      = std::make_unique<ChoirKnob>(apvts, ParamIDs::dynamics,      "DYNAMICS",  Palette::amber, false, fmtPct);
    vowelModDepthKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::vowelModDepth, "MOD DEPTH", Palette::gold,  true,  fmtSignedPct);
    vowelModRateKnob  = std::make_unique<ChoirKnob>(apvts, ParamIDs::vowelModRate,  "MOD RATE",  Palette::gold,  false, fmtHz);
    addAndMakeVisible(*dynamicsKnob);
    addAndMakeVisible(*vowelModDepthKnob);
    addAndMakeVisible(*vowelModRateKnob);

    // Center card: Formant Display + 10 Vocal/Ensemble Knobs
    addAndMakeVisible(formantDisplay);

    tractKnob    = std::make_unique<ChoirKnob>(apvts, ParamIDs::tractShift,     "TRACT",     Palette::gold,    true,  fmtSignedPct);
    softnessKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::softness,       "SOFTNESS",  Palette::gold,    false, fmtPct);
    effortKnob   = std::make_unique<ChoirKnob>(apvts, ParamIDs::effort,         "EFFORT",    Palette::amber,   false, fmtPct);
    breathKnob   = std::make_unique<ChoirKnob>(apvts, ParamIDs::breath,         "BREATH",    Palette::gold,    false, fmtPct);
    whisperKnob  = std::make_unique<ChoirKnob>(apvts, ParamIDs::whisper,        "WHISPER",   Palette::crimson, false, fmtPct);

    spreadKnob   = std::make_unique<ChoirKnob>(apvts, ParamIDs::ensembleSpread, "SPREAD",    Palette::gold,    false, fmtPct);
    widthKnob    = std::make_unique<ChoirKnob>(apvts, ParamIDs::stageWidth,     "WIDTH",     Palette::gold,    false, fmtPct);
    vibDepthKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::vibDepth,       "VIB DEPTH", Palette::amber,   false, fmtPct);
    vibRateKnob  = std::make_unique<ChoirKnob>(apvts, ParamIDs::vibRate,        "VIB RATE",  Palette::gold,    false, fmtHz);
    vibDelayKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::vibDelay,       "VIB DELAY", Palette::gold,    false, fmtSec);

    for (auto* k : { tractKnob.get(), softnessKnob.get(), effortKnob.get(), breathKnob.get(), whisperKnob.get(),
                     spreadKnob.get(), widthKnob.get(), vibDepthKnob.get(), vibRateKnob.get(), vibDelayKnob.get() })
        addAndMakeVisible(*k);

    // Right top card: Envelope & Legato
    legatoBtn.setClickingTogglesState(true);
    addAndMakeVisible(legatoBtn);
    legatoAttachment = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        apvts, ParamIDs::legato, legatoBtn);
    addAndMakeVisible(envPreview);

    attackKnob  = std::make_unique<ChoirKnob>(apvts, ParamIDs::attack,  "ATK",   Palette::gold,  false, fmtSec);
    decayKnob   = std::make_unique<ChoirKnob>(apvts, ParamIDs::decay,   "DEC",   Palette::gold,  false, fmtSec);
    sustainKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::sustain, "SUS",   Palette::gold,  false, fmtPct);
    releaseKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::release, "REL",   Palette::gold,  false, fmtSec);
    glideKnob   = std::make_unique<ChoirKnob>(apvts, ParamIDs::glide,   "GLIDE", Palette::amber, false, fmtSec);

    for (auto* k : { attackKnob.get(), decayKnob.get(), sustainKnob.get(), releaseKnob.get(), glideKnob.get() })
        addAndMakeVisible(*k);

    // Right bottom card: Scoring Stage & Cathedral Space
    spaceModeSelector = std::make_unique<SegmentedChoice>(
        apvts, ParamIDs::spaceMode,
        juce::StringArray { "CHAMBER", "STAGE", "CATHEDRAL", "ABYSS" });
    addAndMakeVisible(*spaceModeSelector);

    reverbSizeKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::reverbSize, "SIZE",   Palette::gold,  false, fmtPct);
    reverbDampKnob = std::make_unique<ChoirKnob>(apvts, ParamIDs::reverbDamp, "DAMP",   Palette::gold,  false, fmtPct);
    shimmerKnob    = std::make_unique<ChoirKnob>(apvts, ParamIDs::shimmer,    "SHIM",   Palette::amber, false, fmtPct);
    reverbMixKnob  = std::make_unique<ChoirKnob>(apvts, ParamIDs::reverbMix,  "MIX",    Palette::gold,  false, fmtPct);
    masterVolKnob  = std::make_unique<ChoirKnob>(apvts, ParamIDs::masterVol,  "MASTER", Palette::goldBright, false, fmtPct);

    for (auto* k : { reverbSizeKnob.get(), reverbDampKnob.get(), shimmerKnob.get(), reverbMixKnob.get(), masterVolKnob.get() })
        addAndMakeVisible(*k);

    // Bottom SATB Keyboard
    keyboard = std::make_unique<ChoirKeyboard>(
        proc.getSynth(),
        [this](int note, float vel) { proc.pushUiNoteOn(note, vel); },
        [this](int note) { proc.pushUiNoteOff(note); },
        [this](bool down) { proc.pushUiSustainPedal(down); },
        [this]() { proc.pushUiAllNotesOff(); });
    addAndMakeVisible(*keyboard);

    isStandaloneMode = (proc.wrapperType == juce::AudioProcessor::wrapperType_Standalone);
    if (isStandaloneMode)
    {
        keyboard->setComputerKeyboardEnabled(true);
        setWantsKeyboardFocus(true);

        // Keep Spacebar and QWERTY keys routed to musical typing instead of buttons/sliders
        prevPresetBtn.setWantsKeyboardFocus(false);
        nextPresetBtn.setWantsKeyboardFocus(false);
        presetCombo.setWantsKeyboardFocus(false);
        legatoBtn.setWantsKeyboardFocus(false);
        for (auto* k : { dynamicsKnob.get(), vowelModDepthKnob.get(), vowelModRateKnob.get(),
                         tractKnob.get(), softnessKnob.get(), effortKnob.get(), breathKnob.get(), whisperKnob.get(),
                         spreadKnob.get(), widthKnob.get(), vibDepthKnob.get(), vibRateKnob.get(), vibDelayKnob.get(),
                         attackKnob.get(), decayKnob.get(), sustainKnob.get(), releaseKnob.get(), glideKnob.get(),
                         reverbSizeKnob.get(), reverbDampKnob.get(), shimmerKnob.get(), reverbMixKnob.get(), masterVolKnob.get() })
        {
            k->setWantsKeyboardFocus(false);
            k->getSlider().setWantsKeyboardFocus(false);
        }
    }

    setOpaque(true);
    setSize(1180, 560);
    refreshVisualState();
    startTimerHz(30);
}

ChoirXAudioProcessorEditor::~ChoirXAudioProcessorEditor()
{
    stopTimer();
    detachTopLevelKeyListener();
    if (keyboard)
        keyboard->releaseAllComputerKeys();
    setLookAndFeel(nullptr);
}

void ChoirXAudioProcessorEditor::detachTopLevelKeyListener()
{
    if (auto* target = topLevelKeyTarget.getComponent())
        target->removeKeyListener(this);
    topLevelKeyTarget = nullptr;
}

void ChoirXAudioProcessorEditor::updateTopLevelKeyListener()
{
    if (!isStandaloneMode)
        return;

    auto* top = getTopLevelComponent();
    if (top == topLevelKeyTarget.getComponent())
        return;

    detachTopLevelKeyListener();
    if (top != nullptr)
    {
        top->addKeyListener(this);
        topLevelKeyTarget = top;
    }
}

void ChoirXAudioProcessorEditor::parentHierarchyChanged()
{
    updateTopLevelKeyListener();

    if (isStandaloneMode && isShowing())
    {
        juce::MessageManager::callAsync([safeThis = juce::Component::SafePointer<ChoirXAudioProcessorEditor>(this)] {
            if (safeThis != nullptr && safeThis->isShowing())
                safeThis->grabKeyboardFocus();
        });
    }
}

void ChoirXAudioProcessorEditor::focusLost(FocusChangeType)
{
    if (isStandaloneMode && keyboard != nullptr)
    {
        auto* top = getTopLevelComponent();
        auto* peer = (top != nullptr) ? top->getPeer() : nullptr;
        if (peer == nullptr || !peer->isFocused())
            keyboard->releaseAllComputerKeys();
    }
}

bool ChoirXAudioProcessorEditor::keyPressed(const juce::KeyPress& key, juce::Component*)
{
    if (!isStandaloneMode || keyboard == nullptr)
        return false;
    return keyboard->handleComputerKeyPressed(key);
}

bool ChoirXAudioProcessorEditor::keyStateChanged(bool isKeyDown, juce::Component*)
{
    if (!isStandaloneMode || keyboard == nullptr)
        return false;
    return keyboard->handleComputerKeyStateChanged(isKeyDown);
}

void ChoirXAudioProcessorEditor::syncPresetCombo()
{
    const int idx = proc.getCurrentProgram();
    if (presetCombo.getSelectedId() != idx + 1)
        presetCombo.setSelectedId(idx + 1, juce::dontSendNotification);
}

void ChoirXAudioProcessorEditor::timerCallback()
{
    if (isStandaloneMode && keyboard != nullptr)
    {
        auto* top = getTopLevelComponent();
        auto* peer = (top != nullptr) ? top->getPeer() : nullptr;
        const bool windowActive = (top != nullptr && top->isShowing()
                                   && peer != nullptr && peer->isFocused()
                                   && juce::Process::isForegroundProcess());
        if (!windowActive)
            keyboard->releaseAllComputerKeys();
    }

    if (!isShowing())
        return;

    refreshVisualState();
}

void ChoirXAudioProcessorEditor::refreshVisualState()
{
    syncPresetCombo();
    sectionSelector->syncFromParam();
    ensembleSelector->syncFromParam();
    vowelModSrcSelector->syncFromParam();
    spaceModeSelector->syncFromParam();

    const auto& synth = proc.getSynth();
    auto& apvts = proc.getApvts();
    auto getF = [&](const char* id) {
        return apvts.getRawParameterValue(id)->load(std::memory_order_relaxed);
    };

    const float effVX = synth.getEffVowelX();
    const float effVY = synth.getEffVowelY();
    const float dyn = synth.getLiveDynamics();
    const auto sec = static_cast<VoiceSection>(static_cast<int>(std::lround(getF(ParamIDs::voiceType))));
    const int ensIdx = std::clamp(static_cast<int>(std::lround(getF(ParamIDs::ensembleSize))), 0, 3);
    const float lastMidi = synth.getLastMidiNote();
    const float tract = getF(ParamIDs::tractShift);
    const float effEffort = std::clamp(getF(ParamIDs::effort) * (0.35f + 0.78f * dyn), 0.04f, 1.0f);
    const float whisp = getF(ParamIDs::whisper);

    vowelPad->updateLivePosition(effVX, effVY);
    meter.updateLevels(dyn, synth.getPeakL(), synth.getPeakR());
    keyboard->setVoiceSection(sec);
    const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
        return synth.isNoteActive(n);
    });
    if (!(keyMask == lastKeyMask_))
    {
        lastKeyMask_ = keyMask;
        keyboard->repaint();
    }

    // Update live 5-formant display
    static const char* kSecNames[] = { "AUTO SATB", "SOPRANO", "ALTO", "TENOR", "BASS", "BOYS", "SOLO" };
    static const char* kEnsMult[] = { "1x", "2x", "4x", "8x" };
    const int secIdx = std::clamp(static_cast<int>(sec), 0, 6);
    const juce::String badge = juce::String(kSecNames[secIdx]) + " · " + kEnsMult[ensIdx];

    const auto fp = VowelDatabase::computeEffectiveFormants(effVX, effVY, sec, lastMidi, tract, effEffort, 1.0f);
    std::array<float, ChoirSynth::kScopeSize> waveL {};
    std::array<float, ChoirSynth::kScopeSize> waveR {};
    synth.copyScope(waveL, waveR);
    formantDisplay.updateData(fp, waveL, waveR, synth.getActiveVoiceCount(), badge, whisp);

    // Update ADSR visual preview
    envPreview.updateAdsr(getF(ParamIDs::attack), getF(ParamIDs::decay),
                          getF(ParamIDs::sustain), getF(ParamIDs::release),
                          getF(ParamIDs::legato) >= 0.5f);

    // Repaint vowel card header only when vowel readout changes
    const juce::String activeVowel = vowelPad ? vowelPad->getActiveVowelSummary() : juce::String();
    if (activeVowel != lastActiveVowel_)
    {
        lastActiveVowel_ = activeVowel;
        repaint(14, 62, 312, 26);
    }
}

void ChoirXAudioProcessorEditor::resized()
{
    // Top Header Bar (y = 0 .. 54)
    prevPresetBtn.setBounds(196, 17, 24, 26);
    presetCombo.setBounds(223, 17, 212, 26);
    nextPresetBtn.setBounds(438, 17, 24, 26);

    sectionSelector->setBounds(476, 17, 294, 26);
    ensembleSelector->setBounds(784, 17, 232, 26);
    meter.setBounds(1030, 14, 136, 30);

    // Left Card (x = 14, y = 62, w = 312, h = 372): Vowel Morph & Dynamics
    vowelPad->setBounds(26, 92, 288, 192);
    vowelModSrcSelector->setBounds(26, 292, 288, 22);
    dynamicsKnob->setBounds(26, 322, 96, 102);
    vowelModDepthKnob->setBounds(122, 322, 96, 102);
    vowelModRateKnob->setBounds(218, 322, 96, 102);

    // Center Card (x = 338, y = 62, w = 504, h = 372): Vocal Tract & Ensemble
    formantDisplay.setBounds(350, 92, 480, 146);

    const int cStartX = 350;
    const int cKnobW = 96;
    const int cKnobH = 88;
    const int row1Y = 246;
    const int row2Y = 338;

    tractKnob->setBounds(cStartX + 0 * cKnobW, row1Y, cKnobW, cKnobH);
    softnessKnob->setBounds(cStartX + 1 * cKnobW, row1Y, cKnobW, cKnobH);
    effortKnob->setBounds(cStartX + 2 * cKnobW, row1Y, cKnobW, cKnobH);
    breathKnob->setBounds(cStartX + 3 * cKnobW, row1Y, cKnobW, cKnobH);
    whisperKnob->setBounds(cStartX + 4 * cKnobW, row1Y, cKnobW, cKnobH);

    spreadKnob->setBounds(cStartX + 0 * cKnobW, row2Y, cKnobW, cKnobH);
    widthKnob->setBounds(cStartX + 1 * cKnobW, row2Y, cKnobW, cKnobH);
    vibDepthKnob->setBounds(cStartX + 2 * cKnobW, row2Y, cKnobW, cKnobH);
    vibRateKnob->setBounds(cStartX + 3 * cKnobW, row2Y, cKnobW, cKnobH);
    vibDelayKnob->setBounds(cStartX + 4 * cKnobW, row2Y, cKnobW, cKnobH);

    // Right Top Card (x = 854, y = 62, w = 312, h = 178): Envelope & Legato
    legatoBtn.setBounds(1092, 65, 64, 18);
    envPreview.setBounds(866, 92, 288, 52);

    const int rStartX = 865;
    const int rKnobW = 58;
    attackKnob->setBounds(rStartX + 0 * rKnobW, 150, rKnobW, 84);
    decayKnob->setBounds(rStartX + 1 * rKnobW, 150, rKnobW, 84);
    sustainKnob->setBounds(rStartX + 2 * rKnobW, 150, rKnobW, 84);
    releaseKnob->setBounds(rStartX + 3 * rKnobW, 150, rKnobW, 84);
    glideKnob->setBounds(rStartX + 4 * rKnobW, 150, rKnobW, 84);

    // Right Bottom Card (x = 854, y = 252, w = 312, h = 182): Scoring Stage & Cathedral
    spaceModeSelector->setBounds(866, 284, 288, 24);
    reverbSizeKnob->setBounds(rStartX + 0 * rKnobW, 318, rKnobW, 104);
    reverbDampKnob->setBounds(rStartX + 1 * rKnobW, 318, rKnobW, 104);
    shimmerKnob->setBounds(rStartX + 2 * rKnobW, 318, rKnobW, 104);
    reverbMixKnob->setBounds(rStartX + 3 * rKnobW, 318, rKnobW, 104);
    masterVolKnob->setBounds(rStartX + 4 * rKnobW, 318, rKnobW, 104);

    // Bottom 5-Octave SATB Keyboard (x = 14, y = 442, w = 1152, h = 110)
    keyboard->setBounds(14, 442, 1152, 110);
}

void ChoirXAudioProcessorEditor::paint(juce::Graphics& g)
{
    bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bg)
    {
    // 1. Obsidian Slate Chassis
    juce::ColourGradient chassisGrad(Palette::bgChassisTop, 0.0f, 0.0f,
                                     Palette::bgChassisBot, 0.0f, static_cast<float>(getHeight()), false);
    bg.setGradientFill(chassisGrad);
    bg.fillAll();

    // Top bar recessed band + burnished gold hairline rule
    bg.setColour(juce::Colour(0xFF10131B));
    bg.fillRect(0, 0, getWidth(), 54);
    bg.setColour(Palette::borderGold.withAlpha(0.65f));
    bg.fillRect(0.0f, 53.0f, static_cast<float>(getWidth()), 1.5f);

    // 2. CHOIRX Sculptural Wordmark & Cathedral Arch Emblem (left top bar)
    {
        // Minimalist golden gothic arch emblem
        juce::Path arch;
        arch.startNewSubPath(16.0f, 40.0f);
        arch.lineTo(16.0f, 22.0f);
        arch.quadraticTo(16.0f, 11.0f, 25.0f, 8.0f);
        arch.quadraticTo(34.0f, 11.0f, 34.0f, 22.0f);
        arch.lineTo(34.0f, 40.0f);
        bg.setColour(Palette::gold);
        bg.strokePath(arch, juce::PathStrokeType(1.8f));

        // Inner vertical acoustic wave spine
        bg.setColour(Palette::crimson);
        bg.drawLine(25.0f, 16.0f, 25.0f, 37.0f, 1.5f);
        bg.setColour(Palette::goldBright);
        bg.fillEllipse(23.0f, 23.0f, 4.0f, 4.0f);

        bg.setColour(Palette::goldBright);
        bg.setFont(juce::FontOptions(23.0f, juce::Font::bold));
        bg.drawText("CHOIRX", 44, 8, 138, 26, juce::Justification::centredLeft);

        bg.setColour(Palette::textMuted);
        bg.setFont(juce::FontOptions(8.5f, juce::Font::bold));
        bg.drawText("SYMPHONIC VOCAL SYNTH", 45, 33, 145, 13, juce::Justification::centredLeft);
    }

    // Top-bar micro section captions (above selectors)
    bg.setColour(Palette::textDim);
    bg.setFont(juce::FontOptions(8.5f, juce::Font::bold));
    bg.drawText("PRESET", 196, 4, 266, 12, juce::Justification::centredLeft);
    bg.drawText("VOICE SECTION", 476, 4, 294, 12, juce::Justification::centredLeft);
    bg.drawText("ENSEMBLE SIZE", 784, 4, 232, 12, juce::Justification::centredLeft);
    bg.drawText("DYNAMICS / OUT", 1030, 3, 136, 11, juce::Justification::centredLeft);

    // 3. Architectural Cards (vowel readout painted dynamically below)
    drawCard(bg, { 14, 62, 312, 372 }, "VOWEL MORPH");
    drawCard(bg, { 338, 62, 504, 372 }, "VOCAL TRACT & ENSEMBLE", "PURE DSP");
    drawCard(bg, { 854, 62, 312, 178 }, "ENVELOPE");
    drawCard(bg, { 854, 252, 312, 182 }, "CATHEDRAL SPACE", "8x8 FDN + SHIMMER");

    // Subtle divider between Row 1 (Vocal Tract) and Row 2 (Ensemble) in center card
    bg.setColour(Palette::borderSubtle.withAlpha(0.5f));
    bg.drawHorizontalLine(335, 354.0f, 826.0f);
    });

    // Dynamic vowel readout in top-right of Vowel Morph card header
    const juce::Rectangle<int> vowelHdrRect(14, 62, 312, 26);
    if (g.getClipBounds().intersects(vowelHdrRect))
    {
        const juce::String activeVowel = vowelPad ? ("VOWEL: " + vowelPad->getActiveVowelSummary()) : "";
        if (activeVowel.isNotEmpty())
        {
            g.setColour(Palette::textMuted);
            g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
            g.drawText(activeVowel, vowelHdrRect.reduced(12, 0), juce::Justification::centredRight);
        }
    }
}

} // namespace choirx
