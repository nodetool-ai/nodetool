#include "WorldControls.h"
#include "nt/BackgroundCache.h"
#include <cmath>

namespace worldx::ui
{

// ============================================================================
// WorldKnob
// ============================================================================
WorldKnob::WorldKnob(juce::AudioProcessorValueTreeState& apvts,
                     const juce::String& paramId,
                     const juce::String& titleText,
                     Format fmt)
    : title(titleText), valueFormat(fmt)
{
    slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider.setWantsKeyboardFocus(false);
    slider.setRotaryParameters(juce::MathConstants<float>::pi * 1.25f,
                               juce::MathConstants<float>::pi * 2.75f,
                               true);
    slider.onValueChange = [this] { repaint(); };
    addAndMakeVisible(slider);

    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
}

void WorldKnob::setTitle(const juce::String& newTitle)
{
    if (title != newTitle)
    {
        title = newTitle;
        repaint();
    }
}

void WorldKnob::setSubtitle(const juce::String& newSub)
{
    if (subtitle != newSub)
    {
        subtitle = newSub;
        repaint();
    }
}

void WorldKnob::syncValue(double plainVal)
{
    if (std::abs(slider.getValue() - plainVal) > 1.0e-5)
    {
        slider.setValue(plainVal, juce::dontSendNotification);
        repaint();
    }
}

void WorldKnob::resized()
{
    auto b = getLocalBounds();
    const int topTitleH = subtitle.isNotEmpty() ? 29 : 18;
    const int bottomValH = 16;
    b.removeFromTop(topTitleH);
    b.removeFromBottom(bottomValH);
    const int dialSize = std::max(26, std::min(b.getWidth(), b.getHeight()) - 2);
    slider.setBounds(b.withSizeKeepingCentre(dialSize, dialSize));
}

juce::String WorldKnob::formatValue(double val) const
{
    switch (valueFormat)
    {
        case Format::Percent:
            return juce::String(static_cast<int>(std::round(val * 100.0))) + "%";
        case Format::Hz:
            return juce::String(val, 1) + " Hz";
        case Format::Milliseconds:
            return juce::String(static_cast<int>(std::round(val * 1000.0))) + " ms";
        case Format::Decibels:
            return (val >= 0.0 ? "+" : "") + juce::String(val, 1) + " dB";
    }
    return {};
}

void WorldKnob::paint(juce::Graphics& g)
{
    auto b = getLocalBounds();

    // Primary label
    g.setColour(palette::sandstone);
    g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
    g.drawFittedText(title, b.removeFromTop(14), juce::Justification::centred, 1);

    // Optional dynamic acoustic sub-label
    if (subtitle.isNotEmpty())
    {
        g.setColour(palette::sandMuted);
        g.setFont(juce::FontOptions(9.5f, juce::Font::plain));
        g.drawFittedText(subtitle, b.removeFromTop(11), juce::Justification::centred, 1);
    }

    // Bottom numeric readout
    auto valArea = getLocalBounds().removeFromBottom(15);
    g.setColour(palette::goldAccent);
    g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
    g.drawFittedText(formatValue(slider.getValue()), valArea, juce::Justification::centred, 1);
}

// ============================================================================
// InstrumentTabBar
// ============================================================================
InstrumentTabBar::InstrumentTabBar()
{
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
}

void InstrumentTabBar::setSelectedInstrument(InstrumentType inst)
{
    if (selected != inst)
    {
        selected = inst;
        repaint();
    }
}

int InstrumentTabBar::tabIndexAt(int x) const
{
    const int count = static_cast<int>(InstrumentType::Count);
    const int w = std::max(1, getWidth());
    return std::clamp((x * count) / w, 0, count - 1);
}

void InstrumentTabBar::mouseDown(const juce::MouseEvent& e)
{
    const int idx = tabIndexAt(e.x);
    selected = static_cast<InstrumentType>(idx);
    repaint();
    if (onSelect)
        onSelect(selected);
}

void InstrumentTabBar::mouseMove(const juce::MouseEvent& e)
{
    const int idx = tabIndexAt(e.x);
    if (hovered != idx)
    {
        hovered = idx;
        repaint();
    }
}

void InstrumentTabBar::mouseExit(const juce::MouseEvent&)
{
    if (hovered != -1)
    {
        hovered = -1;
        repaint();
    }
}

void InstrumentTabBar::paint(juce::Graphics& g)
{
    static constexpr const char* kNums[6] = {"01", "02", "03", "04", "05", "06"};
    static constexpr const char* kRegions[6] = {"ARMENIA", "JAPAN", "CHINA", "LEVANT", "KYOTO / INDIA", "EAST EUROPE"};

    const int count = static_cast<int>(InstrumentType::Count);
    const float gap = 8.0f;
    const float totalW = static_cast<float>(getWidth());
    const float tabW = (totalW - gap * static_cast<float>(count - 1)) / static_cast<float>(count);
    const float h = static_cast<float>(getHeight());

    for (int i = 0; i < count; ++i)
    {
        const auto inst = static_cast<InstrumentType>(i);
        const bool isSel = (inst == selected);
        const bool isHov = (i == hovered);
        const juce::Rectangle<float> r(static_cast<float>(i) * (tabW + gap), 0.0f, tabW, h);

        if (isSel)
        {
            juce::ColourGradient grad(juce::Colour(0xff38261b), r.getX(), r.getY(),
                                      juce::Colour(0xff231a14), r.getX(), r.getBottom(), false);
            g.setGradientFill(grad);
        }
        else
        {
            g.setColour(isHov ? palette::panelCardHi : palette::panelCard);
        }
        g.fillRoundedRectangle(r, 6.0f);

        g.setColour(isSel ? palette::goldAccent : (isHov ? palette::bronzeBorder.brighter(0.2f) : palette::bronzeBorder));
        g.drawRoundedRectangle(r.reduced(0.5f), 6.0f, isSel ? 1.4f : 1.0f);

        // Top active terracotta-gold accent strip
        if (isSel)
        {
            juce::ColourGradient topBar(palette::terracotta, r.getX() + 12.0f, r.getY(),
                                        palette::goldAccent, r.getRight() - 12.0f, r.getY(), false);
            g.setGradientFill(topBar);
            g.fillRoundedRectangle(r.getX() + 14.0f, r.getY() + 1.0f, r.getWidth() - 28.0f, 3.0f, 1.5f);
        }

        // Index numeral badge
        g.setColour(isSel ? palette::terracotta : palette::sandMuted);
        g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        g.drawText(kNums[i], r.toNearestInt().reduced(10, 5).removeFromLeft(22),
                   juce::Justification::centredLeft, false);

        // Instrument name
        auto textArea = r.toNearestInt().reduced(8, 4);
        textArea.removeFromLeft(20);
        g.setColour(isSel ? palette::sandstone : palette::parchment);
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawFittedText(getInstrumentName(inst), textArea.removeFromTop(18),
                         juce::Justification::centred, 1);

        // Region subtitle
        g.setColour(isSel ? palette::goldAccent : palette::sandMuted);
        g.setFont(juce::FontOptions(9.0f, juce::Font::plain));
        g.drawFittedText(kRegions[i], textArea, juce::Justification::centred, 1);
    }
}

// ============================================================================
// AcousticVisualizer
// ============================================================================
void AcousticVisualizer::updateData(const VisualizerSnapshot& snap, const SynthParams& params)
{
    const bool metaChanged = (currentParams.instrument != params.instrument)
        || (currentParams.scale != params.scale)
        || (currentParams.rootNote != params.rootNote)
        || (snapshot.activeVoices != snap.activeVoices)
        || (snapshot.lastNote != snap.lastNote)
        || nt::levelChanged(snapshot.excitationLevel, snap.excitationLevel)
        || nt::levelChanged(snapshot.jawariLevel, snap.jawariLevel)
        || nt::levelChanged(snapshot.droneLevel, snap.droneLevel);
    const bool silent = snap.activeVoices == 0
        && snap.meterL < 1.0e-4f && snap.meterR < 1.0e-4f
        && snap.excitationLevel < 1.0e-4f && snap.jawariLevel < 1.0e-4f && snap.droneLevel < 1.0e-4f
        && nt::isAudioSilent(snap.waveform.data(), static_cast<int>(snap.waveform.size()))
        && nt::isAudioSilent(snap.spectrum.data(), static_cast<int>(snap.spectrum.size()));
    snapshot = snap;
    currentParams = params;
    if (!metaChanged && silent && wasIdle)
        return;
    wasIdle = silent;
    repaint();
}

void AcousticVisualizer::drawInstrumentDiagram(juce::Graphics& g, juce::Rectangle<float> area) const
{
    const float cx = area.getCentreX();
    const float cy = area.getCentreY();
    g.setColour(palette::bronzeBorder.withAlpha(0.38f));

    switch (currentParams.instrument)
    {
        case InstrumentType::Duduk:
        {
            // Cylindrical apricot-wood bore with tone holes & double reed mouthpiece
            const float bw = area.getWidth() * 0.72f;
            const float bh = 16.0f;
            g.drawRoundedRectangle(cx - bw * 0.5f, cy - bh * 0.5f, bw, bh, 4.0f, 1.4f);
            for (int i = 0; i < 6; ++i)
                g.drawEllipse(cx - bw * 0.25f + static_cast<float>(i) * (bw * 0.105f), cy - 3.5f, 7.0f, 7.0f, 1.2f);
            // Reed taper on left
            g.drawLine(cx - bw * 0.5f - 22.0f, cy - 3.0f, cx - bw * 0.5f, cy - 6.0f, 1.4f);
            g.drawLine(cx - bw * 0.5f - 22.0f, cy + 3.0f, cx - bw * 0.5f, cy + 6.0f, 1.4f);
            break;
        }
        case InstrumentType::Shakuhachi:
        {
            // Bamboo segmented flute with nodes and flared root end
            const float bw = area.getWidth() * 0.74f;
            g.drawLine(cx - bw * 0.5f, cy - 7.0f, cx + bw * 0.42f, cy - 7.0f, 1.4f);
            g.drawLine(cx - bw * 0.5f, cy + 7.0f, cx + bw * 0.42f, cy + 7.0f, 1.4f);
            for (int n = -1; n <= 2; ++n)
            {
                const float nx = cx + static_cast<float>(n) * (bw * 0.21f);
                g.drawLine(nx, cy - 10.0f, nx, cy + 10.0f, 1.6f);
            }
            // Air jet plume on left
            g.setColour(palette::goldAccent.withAlpha(0.22f));
            for (int k = 0; k < 3; ++k)
                g.drawEllipse(cx - bw * 0.5f - 18.0f - static_cast<float>(k) * 8.0f,
                              cy - 10.0f - static_cast<float>(k) * 4.0f,
                              24.0f, 20.0f + static_cast<float>(k) * 8.0f, 1.0f);
            break;
        }
        case InstrumentType::Erhu:
        {
            // Hexagonal python-skin soundbox + bowed spike neck
            juce::Path hex;
            const float r = 34.0f;
            for (int i = 0; i < 6; ++i)
            {
                const float a = juce::MathConstants<float>::twoPi * static_cast<float>(i) / 6.0f;
                const float px = cx - 45.0f + std::cos(a) * r;
                const float py = cy + std::sin(a) * r;
                if (i == 0) hex.startNewSubPath(px, py); else hex.lineTo(px, py);
            }
            hex.closeSubPath();
            g.strokePath(hex, juce::PathStrokeType(1.5f));
            g.drawLine(cx - 10.0f, cy, cx + 130.0f, cy, 2.0f);
            g.drawLine(cx - 10.0f, cy - 5.0f, cx + 125.0f, cy - 3.0f, 1.0f);
            g.drawLine(cx - 10.0f, cy + 5.0f, cx + 125.0f, cy + 3.0f, 1.0f);
            break;
        }
        case InstrumentType::Oud:
        {
            // Pear-shaped bowl + rosette + double-course strings
            g.drawEllipse(cx - 110.0f, cy - 40.0f, 118.0f, 80.0f, 1.5f);
            g.drawEllipse(cx - 64.0f, cy - 16.0f, 32.0f, 32.0f, 1.2f);
            g.drawLine(cx + 8.0f, cy - 10.0f, cx + 130.0f, cy - 6.0f, 1.4f);
            g.drawLine(cx + 8.0f, cy + 10.0f, cx + 130.0f, cy + 6.0f, 1.4f);
            break;
        }
        case InstrumentType::KotoSitar:
        {
            // Parabolic Jawari bridge + Tumba gourd + sympathetic taraf strings
            g.drawEllipse(cx - 125.0f, cy - 38.0f, 76.0f, 76.0f, 1.4f);
            juce::Path bridge;
            bridge.startNewSubPath(cx - 98.0f, cy + 14.0f);
            bridge.quadraticTo(cx - 86.0f, cy - 10.0f, cx - 72.0f, cy + 14.0f);
            g.setColour(palette::terracotta.withAlpha(0.45f));
            g.strokePath(bridge, juce::PathStrokeType(2.0f));
            g.setColour(palette::bronzeBorder.withAlpha(0.38f));
            for (int s = -2; s <= 2; ++s)
                g.drawLine(cx - 85.0f, cy + static_cast<float>(s) * 5.0f,
                           cx + 135.0f, cy + static_cast<float>(s) * 4.0f, 1.0f);
            break;
        }
        case InstrumentType::Cimbalom:
        {
            // Trapezoidal dulcimer soundboard + triple-course metallic strings
            juce::Path trap;
            trap.startNewSubPath(cx - 120.0f, cy + 34.0f);
            trap.lineTo(cx - 80.0f, cy - 34.0f);
            trap.lineTo(cx + 80.0f, cy - 34.0f);
            trap.lineTo(cx + 120.0f, cy + 34.0f);
            trap.closeSubPath();
            g.strokePath(trap, juce::PathStrokeType(1.5f));
            for (int s = -2; s <= 2; ++s)
                g.drawLine(cx - 92.0f + std::abs(static_cast<float>(s)) * 8.0f, cy + static_cast<float>(s) * 11.0f,
                           cx + 92.0f - std::abs(static_cast<float>(s)) * 8.0f, cy + static_cast<float>(s) * 11.0f, 1.0f);
            break;
        }
        default:
            break;
    }
}

void AcousticVisualizer::drawGauge(juce::Graphics& g, juce::Rectangle<float> area,
                                   const juce::String& label, float value, juce::Colour accent) const
{
    const float v = std::clamp(value, 0.0f, 1.0f);
    auto topRow = area.removeFromTop(14.0f);
    g.setColour(palette::parchment);
    g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    g.drawFittedText(label, topRow.removeFromLeft(topRow.getWidth() - 34.0f).toNearestInt(),
                     juce::Justification::centredLeft, 1);
    g.setColour(accent);
    g.drawFittedText(juce::String(static_cast<int>(std::round(v * 100.0f))) + "%",
                     topRow.toNearestInt(), juce::Justification::centredRight, 1);

    auto barArea = area.withSizeKeepingCentre(area.getWidth(), 10.0f);
    g.setColour(palette::ebonyDeep);
    g.fillRoundedRectangle(barArea, 4.0f);
    g.setColour(palette::bronzeBorder.withAlpha(0.7f));
    g.drawRoundedRectangle(barArea, 4.0f, 0.8f);

    if (v > 0.005f)
    {
        auto fill = barArea.reduced(1.0f).withWidth(std::max(4.0f, (barArea.getWidth() - 2.0f) * v));
        g.setColour(accent);
        g.fillRoundedRectangle(fill, 3.0f);
    }
}

void AcousticVisualizer::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat();

    // Recessed obsidian-bronze acoustic chamber display
    juce::ColourGradient bgGrad(juce::Colour(0xff130f0d), bounds.getX(), bounds.getY(),
                                juce::Colour(0xff1c1511), bounds.getX(), bounds.getBottom(), false);
    g.setGradientFill(bgGrad);
    g.fillRoundedRectangle(bounds, 8.0f);

    g.setColour(palette::bronzeBorder);
    g.drawRoundedRectangle(bounds.reduced(0.5f), 8.0f, 1.2f);

    auto inner = bounds.reduced(14.0f, 12.0f);

    // 1. Header strip: Instrument full name + active Scale & Pitch badge
    auto headerArea = inner.removeFromTop(38.0f);
    auto titleCol = headerArea.removeFromLeft(headerArea.getWidth() * 0.62f);
    g.setColour(palette::goldAccent);
    g.setFont(juce::FontOptions(13.5f, juce::Font::bold));
    g.drawFittedText(getInstrumentName(currentParams.instrument),
                     titleCol.removeFromTop(18.0f).toNearestInt(), juce::Justification::centredLeft, 1);
    g.setColour(palette::parchment);
    g.setFont(juce::FontOptions(10.5f, juce::Font::plain));
    g.drawFittedText(getInstrumentSubtitle(currentParams.instrument),
                     titleCol.toNearestInt(), juce::Justification::centredLeft, 1);

    // Right status pill: active scale + last frequency
    const auto& scaleDef = dsp::getScaleDefinition(currentParams.scale);
    const juce::String scaleBadge = juce::String(getRootNoteName(currentParams.rootNote))
                                  + " " + scaleDef.shortName;
    const juce::String freqBadge = juce::String(snapshot.lastFreqHz, 1) + " Hz  |  "
                                 + (currentParams.legatoMode ? "LEGATO" : "POLY");

    g.setColour(palette::terracotta);
    g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
    g.drawFittedText(scaleBadge, headerArea.removeFromTop(18.0f).toNearestInt(),
                     juce::Justification::centredRight, 1);
    g.setColour(palette::sandMuted);
    g.setFont(juce::FontOptions(10.0f, juce::Font::plain));
    g.drawFittedText(freqBadge, headerArea.toNearestInt(),
                     juce::Justification::centredRight, 1);

    // Hairline divider
    g.setColour(palette::bronzeMuted);
    g.fillRect(inner.removeFromTop(1.0f));
    inner.removeFromTop(8.0f);

    // 2. Oscilloscope + Acoustic Instrument Silhouette (upper stage)
    auto scopeArea = inner.removeFromTop(148.0f);
    g.setColour(palette::ebonyDeep.withAlpha(0.75f));
    g.fillRoundedRectangle(scopeArea, 6.0f);
    g.setColour(palette::bronzeMuted);
    g.drawRoundedRectangle(scopeArea, 6.0f, 0.9f);

    // Reticle grid lines
    g.setColour(palette::bronzeMuted.withAlpha(0.35f));
    g.drawHorizontalLine(static_cast<int>(scopeArea.getCentreY()), scopeArea.getX() + 6.0f, scopeArea.getRight() - 6.0f);
    for (int i = 1; i < 4; ++i)
    {
        const float gx = scopeArea.getX() + scopeArea.getWidth() * (static_cast<float>(i) / 4.0f);
        g.drawVerticalLine(static_cast<int>(gx), scopeArea.getY() + 6.0f, scopeArea.getBottom() - 6.0f);
    }

    // Instrument waveguide diagram watermark
    drawInstrumentDiagram(g, scopeArea.reduced(10.0f));

    // Live warm-amber acoustic waveform
    juce::Path wave;
    const float wX = scopeArea.getX() + 8.0f;
    const float wW = scopeArea.getWidth() - 16.0f;
    const float wCy = scopeArea.getCentreY();
    const float wAmp = scopeArea.getHeight() * 0.42f;
    for (int i = 0; i < kScopeSize; ++i)
    {
        const float px = wX + (static_cast<float>(i) / static_cast<float>(kScopeSize - 1)) * wW;
        const float py = wCy - std::clamp(snapshot.waveform[static_cast<size_t>(i)] * 1.45f, -1.0f, 1.0f) * wAmp;
        if (i == 0) wave.startNewSubPath(px, py); else wave.lineTo(px, py);
    }
    g.setColour(palette::terracotta.withAlpha(0.28f));
    g.strokePath(wave, juce::PathStrokeType(4.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    g.setColour(palette::goldAccent);
    g.strokePath(wave, juce::PathStrokeType(1.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Tiny corner label
    g.setColour(palette::sandMuted);
    g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
    g.drawText("ACOUSTIC WAVEGUIDE OUTPUT", scopeArea.reduced(8.0f, 4.0f).toNearestInt(),
               juce::Justification::topLeft, false);

    inner.removeFromTop(10.0f);

    // 3. 24-Band Resonant Body & Formant Spectrum
    auto specArea = inner.removeFromTop(128.0f);
    g.setColour(palette::ebonyDeep.withAlpha(0.75f));
    g.fillRoundedRectangle(specArea, 6.0f);
    g.setColour(palette::bronzeMuted);
    g.drawRoundedRectangle(specArea, 6.0f, 0.9f);

    auto specTitle = specArea.reduced(8.0f, 4.0f);
    g.setColour(palette::sandMuted);
    g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
    g.drawText("BODY FORMANT & HARMONIC SPECTRUM", specTitle.toNearestInt(), juce::Justification::topLeft, false);

    auto barsArea = specArea.reduced(10.0f, 18.0f);
    barsArea.removeFromBottom(6.0f);
    const float barGap = 4.0f;
    const float barW = (barsArea.getWidth() - barGap * static_cast<float>(kSpectrumBands - 1))
                     / static_cast<float>(kSpectrumBands);

    for (int b = 0; b < kSpectrumBands; ++b)
    {
        const float raw = snapshot.spectrum[static_cast<size_t>(b)];
        const float mag = std::clamp(std::sqrt(raw * 3.8f), 0.04f, 1.0f);
        const float bh = barsArea.getHeight() * mag;
        const float bx = barsArea.getX() + static_cast<float>(b) * (barW + barGap);
        const float by = barsArea.getBottom() - bh;

        juce::ColourGradient barGrad(palette::goldAccent, bx, by,
                                     palette::terracotta, bx, barsArea.getBottom(), false);
        g.setGradientFill(barGrad);
        g.fillRoundedRectangle(bx, by, barW, bh, 2.0f);
    }

    // Frequency scale ticks at bottom of spectrum
    auto axisArea = specArea.reduced(10.0f, 2.0f).removeFromBottom(13.0f);
    g.setColour(palette::sandMuted);
    g.setFont(juce::FontOptions(8.5f, juce::Font::plain));
    g.drawText("100 Hz", axisArea.toNearestInt(), juce::Justification::centredLeft, false);
    g.drawText("750 Hz", axisArea.withTrimmedLeft(axisArea.getWidth() * 0.30f).toNearestInt(),
               juce::Justification::centredLeft, false);
    g.drawText("2.2 kHz", axisArea.withTrimmedRight(axisArea.getWidth() * 0.28f).toNearestInt(),
               juce::Justification::centredRight, false);
    g.drawText("8 kHz", axisArea.toNearestInt(), juce::Justification::centredRight, false);

    inner.removeFromTop(10.0f);

    // 4. Bottom 3 Live Physical Telemetry Gauges
    auto gaugeRow = inner;
    const float gGap = 12.0f;
    const float gw = (gaugeRow.getWidth() - 2.0f * gGap) / 3.0f;

    juce::String excLabel = "BREATH / EXCITER";
    juce::String charLabel = "JAWARI / CHIFF";
    switch (currentParams.instrument)
    {
        case InstrumentType::Duduk:      excLabel = "BREATH PRESSURE"; charLabel = "REED HALO"; break;
        case InstrumentType::Shakuhachi: excLabel = "AIR JET FLOW";    charLabel = "MURAIKI CHIFF"; break;
        case InstrumentType::Erhu:       excLabel = "BOW VELOCITY";    charLabel = "PYTHON BOX"; break;
        case InstrumentType::Oud:        excLabel = "RISHA PLUCK";     charLabel = "DOUBLE COURSE"; break;
        case InstrumentType::KotoSitar:  excLabel = "STRING ENERGY";   charLabel = "JAWARI BUZZ"; break;
        case InstrumentType::Cimbalom:   excLabel = "MALLET STRIKE";   charLabel = "COURSE SHIMMER"; break;
        default: break;
    }

    drawGauge(g, {gaugeRow.getX(), gaugeRow.getY(), gw, gaugeRow.getHeight()},
              excLabel, snapshot.excitationLevel, palette::goldAccent);
    drawGauge(g, {gaugeRow.getX() + gw + gGap, gaugeRow.getY(), gw, gaugeRow.getHeight()},
              charLabel, snapshot.jawariLevel, palette::terracotta);
    drawGauge(g, {gaugeRow.getX() + 2.0f * (gw + gGap), gaugeRow.getY(), gw, gaugeRow.getHeight()},
              "TANPURA DRONE", snapshot.droneLevel, palette::sageGlow);
}

// ============================================================================
// MasterMeter
// ============================================================================
void MasterMeter::setLevels(float left, float right)
{
    const float nextL = left < 1.0e-4f ? 0.0f : std::clamp(left, 0.0f, 1.0f);
    const float nextR = right < 1.0e-4f ? 0.0f : std::clamp(right, 0.0f, 1.0f);
    if (!nt::levelChanged(levelL, nextL) && !nt::levelChanged(levelR, nextR))
        return;
    levelL = nextL;
    levelR = nextR;
    repaint();
}

void MasterMeter::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds().toFloat();
    g.setColour(palette::ebonyDeep);
    g.fillRoundedRectangle(b, 5.0f);
    g.setColour(palette::bronzeBorder);
    g.drawRoundedRectangle(b.reduced(0.5f), 5.0f, 1.0f);

    auto inner = b.reduced(6.0f, 5.0f);
    const float rowH = (inner.getHeight() - 4.0f) * 0.5f;
    const float vals[2] = {levelL, levelR};
    const char* labels[2] = {"L", "R"};

    for (int ch = 0; ch < 2; ++ch)
    {
        juce::Rectangle<float> row(inner.getX(), inner.getY() + static_cast<float>(ch) * (rowH + 4.0f),
                                   inner.getWidth(), rowH);
        g.setColour(palette::sandMuted);
        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
        g.drawText(labels[ch], row.removeFromLeft(12.0f).toNearestInt(), juce::Justification::centredLeft, false);

        const int segs = 16;
        const float gap = 2.0f;
        const float sw = (row.getWidth() - gap * static_cast<float>(segs - 1)) / static_cast<float>(segs);
        const int lit = static_cast<int>(std::round(std::pow(vals[ch], 0.55f) * static_cast<float>(segs)));

        for (int s = 0; s < segs; ++s)
        {
            const float sx = row.getX() + static_cast<float>(s) * (sw + gap);
            juce::Colour c = palette::bronzeMuted.withAlpha(0.45f);
            if (s < lit)
            {
                if (s >= 14)      c = palette::crimsonPeak;
                else if (s >= 11) c = palette::terracotta;
                else              c = palette::goldAccent;
            }
            g.setColour(c);
            g.fillRoundedRectangle(sx, row.getY() + 1.0f, sw, row.getHeight() - 2.0f, 1.2f);
        }
    }
}

} // namespace worldx::ui
