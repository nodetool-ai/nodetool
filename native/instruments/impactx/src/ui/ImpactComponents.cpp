#include "ImpactComponents.h"
#include "nt/BackgroundCache.h"

#include <cmath>

namespace impactx::ui
{

// ============================================================================
// LabeledRotary
// ============================================================================
LabeledRotary::LabeledRotary(const juce::String& title, juce::Colour accentColour)
    : title_(title), accent_(accentColour)
{
    slider_.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider_.setRotaryParameters(juce::MathConstants<float>::pi * 1.25f,
                                juce::MathConstants<float>::pi * 2.75f,
                                true);
    slider_.setColour(juce::Slider::rotarySliderFillColourId, accent_);
    slider_.onValueChange = [this]() { updateValueText(); };
    addAndMakeVisible(slider_);

    valueLabel_.setJustificationType(juce::Justification::centred);
    valueLabel_.setFont(juce::Font(juce::FontOptions(11.0f, juce::Font::bold)));
    valueLabel_.setColour(juce::Label::textColourId, palette::kTextPrimary);
    valueLabel_.setInterceptsMouseClicks(false, false);
    addAndMakeVisible(valueLabel_);

    formatter_ = [](double v) { return juce::String(static_cast<int>(std::round(v * 100.0))) + "%"; };
    updateValueText();
}

void LabeledRotary::setValueFormatter(std::function<juce::String(double)> fmt)
{
    formatter_ = std::move(fmt);
    updateValueText();
}

void LabeledRotary::setAccentColour(juce::Colour c)
{
    accent_ = c;
    slider_.setColour(juce::Slider::rotarySliderFillColourId, c);
    repaint();
}

void LabeledRotary::updateValueText()
{
    if (formatter_)
        valueLabel_.setText(formatter_(slider_.getValue()), juce::dontSendNotification);
}

void LabeledRotary::resized()
{
    auto area = getLocalBounds();
    area.removeFromTop(16); // title drawn in paint()
    auto valArea = area.removeFromBottom(16);
    valueLabel_.setBounds(valArea);
    slider_.setBounds(area.reduced(2, 0));
}

void LabeledRotary::paint(juce::Graphics& g)
{
    auto titleArea = getLocalBounds().removeFromTop(16);
    g.setColour(palette::kTextSecondary);
    g.setFont(juce::Font(juce::FontOptions(10.5f, juce::Font::bold)));
    g.drawText(title_, titleArea, juce::Justification::centred, false);
}

// ============================================================================
// CinematicPadButton
// ============================================================================
CinematicPadButton::CinematicPadButton(int padIndex) : padIndex_(padIndex)
{
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
}

void CinematicPadButton::setSelected(bool selected) noexcept
{
    if (selected_ != selected)
    {
        selected_ = selected;
        repaint();
    }
}

void CinematicPadButton::setFlashLevel(float flash) noexcept
{
    const float clamped = std::clamp(flash, 0.0f, 1.0f);
    if (std::fabs(flash_ - clamped) > 0.01f)
    {
        flash_ = clamped;
        repaint();
    }
}

void CinematicPadButton::setMuteSolo(bool muted, bool soloed) noexcept
{
    if (muted_ != muted || soloed_ != soloed)
    {
        muted_ = muted;
        soloed_ = soloed;
        repaint();
    }
}

void CinematicPadButton::setAlternateCharacter(bool alt) noexcept
{
    if (altChar_ != alt)
    {
        altChar_ = alt;
        repaint();
    }
}

juce::Colour CinematicPadButton::categoryAccent() const noexcept
{
    const auto cat = kPadInfo[padIndex_].category;
    if (cat == PadCategory::WarDrum)   return palette::kEmberOrange;
    if (cat == PadCategory::Metal)     return palette::kTungstenAmber;
    return palette::kPlasmaCyan;
}

juce::Rectangle<float> CinematicPadButton::getMuteRect() const noexcept
{
    return { static_cast<float>(getWidth()) - 52.0f, 8.0f, 20.0f, 18.0f };
}

juce::Rectangle<float> CinematicPadButton::getSoloRect() const noexcept
{
    return { static_cast<float>(getWidth()) - 28.0f, 8.0f, 20.0f, 18.0f };
}

void CinematicPadButton::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat().reduced(2.0f);
    const auto accent = categoryAccent();
    const auto& info = kPadInfo[padIndex_];

    // Base recessed metallic pad body
    juce::Colour topCol = muted_ ? juce::Colour(0xFF14171D) : juce::Colour(0xFF212734);
    juce::Colour botCol = muted_ ? juce::Colour(0xFF101218) : juce::Colour(0xFF151922);
    if (hovered_ && !muted_)
    {
        topCol = topCol.brighter(0.08f);
        botCol = botCol.brighter(0.05f);
    }

    juce::ColourGradient grad(topCol, bounds.getX(), bounds.getY(),
                              botCol, bounds.getX(), bounds.getBottom(), false);
    g.setGradientFill(grad);
    g.fillRoundedRectangle(bounds, 7.0f);

    // Live velocity illumination wash & glow ring
    if (flash_ > 0.01f)
    {
        g.setColour(accent.withAlpha(0.14f + 0.34f * flash_));
        g.fillRoundedRectangle(bounds, 7.0f);

        g.setColour(accent.withAlpha(0.45f + 0.55f * flash_));
        g.drawRoundedRectangle(bounds.reduced(1.5f), 6.0f, 2.2f);
    }

    // Category accent bar across top
    auto topBar = bounds.withHeight(3.5f).reduced(8.0f, 0.0f).translated(0.0f, 1.0f);
    g.setColour(muted_ ? palette::kTextMuted.withAlpha(0.35f) : accent.withAlpha(selected_ ? 1.0f : 0.72f));
    g.fillRoundedRectangle(topBar, 1.5f);

    // Selection / bezel border
    if (selected_)
    {
        g.setColour(accent);
        g.drawRoundedRectangle(bounds, 7.0f, 2.0f);
    }
    else
    {
        g.setColour(hovered_ ? palette::kBezelHighlight : palette::kBezelLine);
        g.drawRoundedRectangle(bounds, 7.0f, 1.1f);
    }

    // MIDI Note pill (top-left)
    const juce::Rectangle<float> notePill(bounds.getX() + 8.0f, bounds.getY() + 8.0f, 34.0f, 18.0f);
    g.setColour(juce::Colour(0xFF0C0F14));
    g.fillRoundedRectangle(notePill, 3.5f);
    g.setColour(accent.withAlpha(0.85f));
    g.drawRoundedRectangle(notePill, 3.5f, 0.9f);
    g.setFont(juce::Font(juce::FontOptions(10.5f, juce::Font::bold)));
    g.setColour(palette::kTextPrimary);
    g.drawText(info.midiNoteName, notePill.toNearestInt(), juce::Justification::centred, false);

    // Mute & Solo toggle pills (top-right)
    auto drawPill = [&](juce::Rectangle<float> r, const char* txt, bool active, juce::Colour onCol)
    {
        g.setColour(active ? onCol : juce::Colour(0xFF10131A));
        g.fillRoundedRectangle(r, 3.5f);
        g.setColour(active ? onCol.brighter(0.3f) : palette::kBezelLine);
        g.drawRoundedRectangle(r, 3.5f, 0.9f);
        g.setColour(active ? palette::kBgChassis : palette::kTextMuted);
        g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
        g.drawText(txt, r.toNearestInt(), juce::Justification::centred, false);
    };
    drawPill(getMuteRect(), "M", muted_, palette::kPeakCrimson);
    drawPill(getSoloRect(), "S", soloed_, palette::kTungstenAmber);

    // Main instrument name & subtitle (centered cleanly)
    const float midY = bounds.getCentreY() - 6.0f;
    g.setColour(muted_ ? palette::kTextMuted : palette::kTextPrimary);
    g.setFont(juce::Font(juce::FontOptions(15.0f, juce::Font::bold)));
    g.drawText(info.shortName,
               juce::Rectangle<float>(bounds.getX() + 6.0f, midY - 4.0f, bounds.getWidth() - 12.0f, 20.0f).toNearestInt(),
               juce::Justification::centred, false);

    juce::String sub = info.fullName;
    if (padIndex_ == 3 && altChar_) sub = "Bachi Rim / Sticks";
    else if (padIndex_ == 5 && altChar_) sub = "Brake Drum Clang";
    else if (padIndex_ == 10 && altChar_) sub = "Tempo-Sync Riser";

    g.setColour(muted_ ? palette::kTextMuted.withAlpha(0.6f) : palette::kTextSecondary);
    g.setFont(juce::Font(juce::FontOptions(11.0f, juce::Font::plain)));
    g.drawText(sub,
               juce::Rectangle<float>(bounds.getX() + 6.0f, midY + 17.0f, bounds.getWidth() - 12.0f, 16.0f).toNearestInt(),
               juce::Justification::centred, false);

    // Bottom live velocity meter bar
    const auto barTrack = juce::Rectangle<float>(bounds.getX() + 10.0f, bounds.getBottom() - 11.0f,
                                                 bounds.getWidth() - 20.0f, 4.5f);
    g.setColour(juce::Colour(0xFF0A0C10));
    g.fillRoundedRectangle(barTrack, 2.0f);
    if (flash_ > 0.01f)
    {
        auto lit = barTrack.withWidth(barTrack.getWidth() * flash_);
        g.setColour(accent);
        g.fillRoundedRectangle(lit, 2.0f);
    }
}

void CinematicPadButton::mouseDown(const juce::MouseEvent& e)
{
    const auto pos = e.position;
    if (getMuteRect().expanded(2.0f).contains(pos))
    {
        if (onToggleMute)
            onToggleMute(padIndex_);
        return;
    }
    if (getSoloRect().expanded(2.0f).contains(pos))
    {
        if (onToggleSolo)
            onToggleSolo(padIndex_);
        return;
    }

    if (onSelect)
        onSelect(padIndex_);

    // Vertical velocity sensitivity: higher on pad = harder hit (0.55 .. 1.0)
    const float normY = 1.0f - std::clamp(pos.y / std::max(1.0f, static_cast<float>(getHeight())), 0.0f, 1.0f);
    const float vel = 0.55f + 0.45f * normY;
    if (onTrigger)
        onTrigger(padIndex_, vel);
}

// ============================================================================
// DualMasterMeter
// ============================================================================
void DualMasterMeter::setLevels(float peakL, float peakR, float rmsL, float rmsR, float limGrDb) noexcept
{
    const float nextPL = peakL < 1.0e-4f ? 0.0f : peakL;
    const float nextPR = peakR < 1.0e-4f ? 0.0f : peakR;
    const float nextRL = rmsL < 1.0e-4f ? 0.0f : rmsL;
    const float nextRR = rmsR < 1.0e-4f ? 0.0f : rmsR;
    const float nextGr = limGrDb < 0.05f ? 0.0f : limGrDb;
    if (!nt::levelChanged(peakL_, nextPL) && !nt::levelChanged(peakR_, nextPR)
        && !nt::levelChanged(rmsL_, nextRL) && !nt::levelChanged(rmsR_, nextRR)
        && std::abs(limGrDb_ - nextGr) < 0.05f)
        return;
    peakL_ = nextPL;
    peakR_ = nextPR;
    rmsL_ = nextRL;
    rmsR_ = nextRR;
    limGrDb_ = nextGr;
    repaint();
}

void DualMasterMeter::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat().reduced(1.0f);
    g.setColour(juce::Colour(0xFF0A0C10));
    g.fillRoundedRectangle(bounds, 5.0f);
    g.setColour(palette::kBezelLine);
    g.drawRoundedRectangle(bounds, 5.0f, 1.0f);

    auto mapDb = [](float lin) -> float
    {
        const float db = 20.0f * std::log10(std::max(lin, 1.0e-5f));
        return std::clamp((db + 48.0f) / 48.0f, 0.0f, 1.0f);
    };

    const float pL = mapDb(peakL_);
    const float pR = mapDb(peakR_);
    const float rL = mapDb(rmsL_);
    const float rR = mapDb(rmsR_);

    const auto inner = bounds.reduced(8.0f, 6.0f);
    const float labelW = 14.0f;
    const float dbW = 46.0f;
    const float barX = inner.getX() + labelW;
    const float barW = std::max(40.0f, inner.getWidth() - labelW - dbW - 4.0f);

    auto drawBar = [&](float y, float h, const char* ch, float rmsNorm, float peakNorm)
    {
        g.setColour(palette::kTextMuted);
        g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
        g.drawText(ch, juce::Rectangle<float>(inner.getX(), y, labelW, h).toNearestInt(),
                   juce::Justification::centredLeft, false);

        const juce::Rectangle<float> track(barX, y + 1.0f, barW, h - 2.0f);
        g.setColour(juce::Colour(0xFF151922));
        g.fillRoundedRectangle(track, 2.0f);

        constexpr int kSegs = 20;
        const float segGap = 1.5f;
        const float segW = (track.getWidth() - segGap * static_cast<float>(kSegs - 1)) / static_cast<float>(kSegs);
        for (int i = 0; i < kSegs; ++i)
        {
            const float thresh = static_cast<float>(i + 1) / static_cast<float>(kSegs);
            const juce::Rectangle<float> seg(track.getX() + static_cast<float>(i) * (segW + segGap),
                                             track.getY(), segW, track.getHeight());
            juce::Colour segCol = (i >= 17) ? palette::kPeakCrimson
                                            : (i >= 13 ? palette::kTungstenAmber : palette::kEmberOrange);
            if (rmsNorm >= thresh - 0.03f)
                g.setColour(segCol);
            else if (peakNorm >= thresh - 0.03f)
                g.setColour(segCol.withAlpha(0.55f));
            else
                g.setColour(juce::Colour(0xFF1D2330));

            g.fillRoundedRectangle(seg, 1.0f);
        }
    };

    const float rowH = inner.getHeight() * 0.5f;
    drawBar(inner.getY(), rowH - 1.0f, "L", rL, pL);
    drawBar(inner.getY() + rowH + 1.0f, rowH - 1.0f, "R", rR, pR);

    // Peak dBFS readout on far right
    const float maxPeak = std::max(peakL_, peakR_);
    const float peakDb = 20.0f * std::log10(std::max(maxPeak, 1.0e-5f));
    const juce::String dbText = (maxPeak < 1.0e-4f) ? "-INF" : (juce::String(peakDb, 1) + "dB");

    g.setColour(peakDb > -1.0f ? palette::kPeakCrimson : palette::kTungstenAmber);
    g.setFont(juce::Font(juce::FontOptions(10.5f, juce::Font::bold)));
    g.drawText(dbText,
               juce::Rectangle<float>(barX + barW + 4.0f, inner.getY(), dbW, rowH).toNearestInt(),
               juce::Justification::centredRight, false);

    g.setColour(limGrDb_ > 0.2f ? palette::kEmberOrange : palette::kTextMuted);
    g.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
    g.drawText(limGrDb_ > 0.2f ? ("GR " + juce::String(limGrDb_, 1)) : "PK/RMS",
               juce::Rectangle<float>(barX + barW + 4.0f, inner.getY() + rowH, dbW, rowH).toNearestInt(),
               juce::Justification::centredRight, false);
}

// ============================================================================
// WaveformSpectrumMonitor
// ============================================================================
void WaveformSpectrumMonitor::updateTelemetry(const TelemetrySnapshot& snap) noexcept
{
    const bool silent = snap.peakL < 1.0e-4f && snap.peakR < 1.0e-4f
        && nt::isAudioSilent(snap.waveL.data(), static_cast<int>(snap.waveL.size()))
        && nt::isAudioSilent(snap.waveR.data(), static_cast<int>(snap.waveR.size()))
        && nt::isAudioSilent(snap.spectrum.data(), static_cast<int>(snap.spectrum.size()));
    snap_ = snap;
    if (silent && wasSilent_)
        return;
    wasSilent_ = silent;
    repaint();
}

void WaveformSpectrumMonitor::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat().reduced(1.0f);

    // Recessed phosphor glass panel
    g.setColour(juce::Colour(0xFF090C11));
    g.fillRoundedRectangle(bounds, 7.0f);
    g.setColour(palette::kBezelLine);
    g.drawRoundedRectangle(bounds, 7.0f, 1.1f);

    const auto inner = bounds.reduced(10.0f, 8.0f);

    // Top-left & top-right header micro-labels in a dedicated 16px strip (zero waveform overlap)
    const auto headerStrip = juce::Rectangle<float>(inner.getX(), inner.getY() - 1.0f, inner.getWidth(), 15.0f);
    g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
    g.setColour(palette::kTextSecondary);
    g.drawText("WAVEFORM & 24-BAND SPECTRUM", headerStrip.withWidth(220.0f).toNearestInt(),
               juce::Justification::centredLeft, false);

    g.setColour(palette::kTextMuted);
    g.drawText("35Hz - 12kHz", headerStrip.withTrimmedLeft(inner.getWidth() - 95.0f).toNearestInt(),
               juce::Justification::centredRight, false);

    const auto plot = inner.withTrimmedTop(17.0f);

    // Subtle oscilloscope grid
    g.setColour(juce::Colour(0xFF1A212E));
    g.drawHorizontalLine(static_cast<int>(plot.getCentreY()), plot.getX(), plot.getRight());
    g.drawHorizontalLine(static_cast<int>(plot.getY() + plot.getHeight() * 0.25f), plot.getX(), plot.getRight());
    g.drawHorizontalLine(static_cast<int>(plot.getY() + plot.getHeight() * 0.75f), plot.getX(), plot.getRight());
    for (int i = 1; i < 8; ++i)
    {
        const float gx = plot.getX() + plot.getWidth() * (static_cast<float>(i) / 8.0f);
        g.drawVerticalLine(static_cast<int>(gx), plot.getY(), plot.getBottom());
    }

    // 24-band live log-frequency spectrum bars in background with smooth log-like compression
    constexpr int kBands = TelemetrySnapshot::kSpectrumBands;
    const float gap = 2.5f;
    const float barW = (plot.getWidth() - gap * static_cast<float>(kBands - 1)) / static_cast<float>(kBands);
    for (int b = 0; b < kBands; ++b)
    {
        const float raw = std::clamp(snap_.spectrum[b], 0.0f, 1.0f);
        // Gentle frequency tilt + smooth tanh compression so peaks show organic spectral contour
        const float tilt = 0.72f + 0.38f * (static_cast<float>(b) / static_cast<float>(kBands - 1));
        const float mag = std::tanh(raw * 1.35f * tilt);
        const float bh = std::max(2.0f, mag * (plot.getHeight() - 4.0f));
        const float bx = plot.getX() + static_cast<float>(b) * (barW + gap);
        const float by = plot.getBottom() - bh;

        juce::ColourGradient barGrad(palette::kTungstenAmber.withAlpha(0.52f), bx, by,
                                     palette::kEmberOrange.withAlpha(0.16f), bx, plot.getBottom(), false);
        g.setGradientFill(barGrad);
        g.fillRoundedRectangle(bx, by, barW, bh, 1.5f);

        // Bright peak cap dot
        g.setColour(palette::kTungstenAmber.withAlpha(0.85f));
        g.fillRect(bx, by, barW, 2.0f);
    }

    // Live stereo phosphor waveform trace
    constexpr int kPts = TelemetrySnapshot::kWavePoints;
    juce::Path pathL, pathR;
    const float midY = plot.getCentreY();
    const float scaleY = plot.getHeight() * 0.44f;

    for (int i = 0; i < kPts; ++i)
    {
        const float x = plot.getX() + (static_cast<float>(i) / static_cast<float>(kPts - 1)) * plot.getWidth();
        const float yL = midY - std::clamp(snap_.waveL[i], -1.0f, 1.0f) * scaleY;
        const float yR = midY - std::clamp(snap_.waveR[i], -1.0f, 1.0f) * scaleY;
        if (i == 0)
        {
            pathL.startNewSubPath(x, yL);
            pathR.startNewSubPath(x, yR);
        }
        else
        {
            pathL.lineTo(x, yL);
            pathR.lineTo(x, yR);
        }
    }

    g.setColour(palette::kPlasmaCyan.withAlpha(0.45f));
    g.strokePath(pathR, juce::PathStrokeType(1.3f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    g.setColour(palette::kEmberOrange.withAlpha(0.32f));
    g.strokePath(pathL, juce::PathStrokeType(4.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    g.setColour(palette::kTungstenAmber);
    g.strokePath(pathL, juce::PathStrokeType(1.7f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

// ============================================================================
// StepSequencerStrip
// ============================================================================
void StepSequencerStrip::setState(int selectedPad, const StepPattern& pattern, int activeStep) noexcept
{
    const int clampedPad = std::clamp(selectedPad, 0, kNumPads - 1);
    if (initialized_ && selectedPad_ == clampedPad && activeStep_ == activeStep
        && pattern_.velocities == pattern.velocities)
        return;
    initialized_ = true;
    selectedPad_ = clampedPad;
    pattern_ = pattern;
    activeStep_ = activeStep;
    repaint();
}

juce::Rectangle<float> StepSequencerStrip::getStepBounds(int step) const noexcept
{
    const auto inner = getLocalBounds().toFloat().reduced(4.0f, 2.0f);
    const int group = step / 4;
    const float groupGap = 10.0f;
    const float stepGap = 4.0f;
    const float totalGaps = groupGap * 3.0f + stepGap * 12.0f;
    const float stepW = (inner.getWidth() - totalGaps) / 16.0f;

    const float x = inner.getX() + static_cast<float>(step) * stepW
                  + static_cast<float>(group) * groupGap
                  + static_cast<float>(step - group) * stepGap;
    return { x, inner.getY(), stepW, inner.getHeight() };
}

int StepSequencerStrip::hitTestStep(juce::Point<float> pos) const noexcept
{
    for (int s = 0; s < kNumSteps; ++s)
        if (getStepBounds(s).contains(pos))
            return s;
    return -1;
}

void StepSequencerStrip::paint(juce::Graphics& g)
{
    const auto cat = kPadInfo[selectedPad_].category;
    const juce::Colour accent = (cat == PadCategory::WarDrum)
                                    ? palette::kEmberOrange
                                    : (cat == PadCategory::Metal ? palette::kTungstenAmber : palette::kPlasmaCyan);

    for (int s = 0; s < kNumSteps; ++s)
    {
        const auto r = getStepBounds(s);
        const float vel = pattern_.getStep(selectedPad_, s);
        const bool isPlayhead = (s == activeStep_);
        const bool isDownbeat = ((s % 4) == 0);

        // Step card background
        juce::Colour bg = isDownbeat ? juce::Colour(0xFF1F2633) : juce::Colour(0xFF161B24);
        if (isPlayhead)
            bg = bg.brighter(0.22f);

        g.setColour(bg);
        g.fillRoundedRectangle(r, 5.0f);

        // Show subtle dot if other pads have hits on this step
        bool anyOtherHit = false;
        for (int p = 0; p < kNumPads; ++p)
        {
            if (p != selectedPad_ && pattern_.getStep(p, s) > 0.05f)
            {
                anyOtherHit = true;
                break;
            }
        }

        // Velocity bar fill for currently selected pad lane
        if (vel > 0.02f)
        {
            const auto fillArea = r.reduced(4.0f, 18.0f).withTrimmedTop(2.0f);
            const float h = std::max(6.0f, fillArea.getHeight() * vel);
            const auto velBar = fillArea.withTop(fillArea.getBottom() - h);
            g.setColour(vel > 0.88f ? accent : accent.withAlpha(0.72f));
            g.fillRoundedRectangle(velBar, 3.0f);
        }

        // Top step index label
        g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
        g.setColour(isPlayhead ? palette::kTextPrimary : (isDownbeat ? palette::kTungstenAmber : palette::kTextMuted));
        g.drawText(juce::String(s + 1),
                   r.withHeight(16.0f).toNearestInt(),
                   juce::Justification::centred, false);

        // Bottom activity LED
        const juce::Rectangle<float> led(r.getCentreX() - 8.0f, r.getBottom() - 8.0f, 16.0f, 3.5f);
        if (isPlayhead)
            g.setColour(palette::kTextPrimary);
        else if (vel > 0.02f)
            g.setColour(accent);
        else if (anyOtherHit)
            g.setColour(palette::kTextMuted.withAlpha(0.55f));
        else
            g.setColour(juce::Colour(0xFF0C0F15));
        g.fillRoundedRectangle(led, 1.5f);

        // Border
        g.setColour(isPlayhead ? palette::kTungstenAmber : (vel > 0.02f ? accent.withAlpha(0.75f) : palette::kBezelLine));
        g.drawRoundedRectangle(r, 5.0f, isPlayhead ? 1.8f : 1.0f);
    }
}

void StepSequencerStrip::mouseDown(const juce::MouseEvent& e)
{
    const int step = hitTestStep(e.position);
    if (step < 0)
        return;

    if (e.mods.isRightButtonDown())
    {
        if (onStepRightClicked)
            onStepRightClicked(step);
    }
    else
    {
        if (onStepClicked)
            onStepClicked(step);
    }
}

} // namespace impactx::ui
