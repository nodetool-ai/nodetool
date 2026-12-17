#include "DreadControls.h"
#include "nt/BackgroundCache.h"
#include <cmath>

namespace dreadx::ui {

namespace {

juce::String defaultPercentFormat(double v) {
    return juce::String(static_cast<int>(std::lround(v * 100.0))) + "%";
}

juce::String dreadTensionLabel(float dread) {
    if (dread < 0.22f) return "EERIE STILLNESS";
    if (dread < 0.48f) return "CREEPING UNEASE";
    if (dread < 0.74f) return "RISING DREAD";
    return "PSYCHOLOGICAL TERROR";
}

} // namespace

// ============================================================================
// DreadKnob
// ============================================================================
DreadKnob::DreadKnob(const juce::String& labelText,
                     juce::AudioProcessorValueTreeState& apvts,
                     const juce::String& paramId,
                     ValueFormatter formatter)
    : title(labelText),
      apvtsRef(apvts),
      paramIdStr(paramId),
      valueFormatter(formatter ? std::move(formatter) : ValueFormatter(defaultPercentFormat)) {
    slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider.setMouseDragSensitivity(130);
    slider.onValueChange = [this] { repaint(); };
    addAndMakeVisible(slider);

    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
}

void DreadKnob::syncFromParam() {
    if (auto* v = apvtsRef.getRawParameterValue(paramIdStr)) {
        slider.setValue(static_cast<double>(v->load(std::memory_order_relaxed)), juce::dontSendNotification);
        repaint();
    }
}

void DreadKnob::paint(juce::Graphics& g) {
    const auto b = getLocalBounds();
    g.setFont(juce::FontOptions(10.0f).withStyle("Bold"));
    g.setColour(DreadPalette::ghostSilver);
    g.drawText(title, b.withHeight(16), juce::Justification::centred, false);

    g.setFont(juce::FontOptions(11.0f));
    g.setColour(DreadPalette::paleSilver);
    const juce::String valStr = valueFormatter(slider.getValue());
    g.drawText(valStr, b.withTop(b.getBottom() - 18), juce::Justification::centred, false);
}

void DreadKnob::resized() {
    auto r = getLocalBounds();
    r.removeFromTop(17);
    r.removeFromBottom(19);
    const int side = std::min({ r.getWidth(), r.getHeight(), 78 });
    slider.setBounds(r.withSizeKeepingCentre(side, side));
}

// ============================================================================
// DreadLayerFader
// ============================================================================
DreadLayerFader::DreadLayerFader(const juce::String& labelText,
                                 juce::AudioProcessorValueTreeState& apvts,
                                 const juce::String& paramId)
    : title(labelText),
      apvtsRef(apvts),
      paramIdStr(paramId) {
    slider.setSliderStyle(juce::Slider::LinearVertical);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider.onValueChange = [this] { repaint(); };
    addAndMakeVisible(slider);

    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
}

void DreadLayerFader::syncFromParam() {
    if (auto* v = apvtsRef.getRawParameterValue(paramIdStr)) {
        slider.setValue(static_cast<double>(v->load(std::memory_order_relaxed)), juce::dontSendNotification);
        repaint();
    }
}

void DreadLayerFader::paint(juce::Graphics& g) {
    const auto b = getLocalBounds();
    g.setFont(juce::FontOptions(9.5f).withStyle("Bold"));
    g.setColour(DreadPalette::ghostSilver);
    g.drawText(title, b.withHeight(15), juce::Justification::centred, false);

    g.setFont(juce::FontOptions(10.5f));
    g.setColour(DreadPalette::paleSilver);
    g.drawText(defaultPercentFormat(slider.getValue()), b.withTop(b.getBottom() - 16), juce::Justification::centred, false);
}

void DreadLayerFader::resized() {
    auto r = getLocalBounds();
    r.removeFromTop(16);
    r.removeFromBottom(17);
    slider.setBounds(r.withSizeKeepingCentre(40, r.getHeight()));
}

// ============================================================================
// DreadChaosOrb (Giant Centerpiece DREAD Tension Dial & Chaos Visualizer)
// ============================================================================
DreadChaosOrb::DreadChaosOrb(juce::AudioProcessorValueTreeState& state,
                             const juce::String& dreadParamId,
                             const dreadx::DreadEngine& engineRef)
    : apvts(state), paramId(dreadParamId), engine(engineRef) {
    setMouseCursor(juce::MouseCursor::UpDownResizeCursor);
}

float DreadChaosOrb::getParamNormalized() const noexcept {
    if (auto* p = apvts.getRawParameterValue(paramId)) {
        return juce::jlimit(0.0f, 1.0f, p->load(std::memory_order_relaxed));
    }
    return 0.35f;
}

void DreadChaosOrb::setParamNormalized(float v) {
    if (auto* p = apvts.getParameter(paramId)) {
        p->setValueNotifyingHost(juce::jlimit(0.0f, 1.0f, v));
        repaint();
    }
}

void DreadChaosOrb::advanceVisual(float dtSeconds, bool forceRepaint) {
    engine.copyScope(scopeL.data(), scopeR.data(), dreadx::DreadEngine::kScopeSize);
    const float effDread = std::max(getParamNormalized(), engine.getEffectiveDread());
    const bool silent = engine.getMeterL() < 1.0e-4f && engine.getMeterR() < 1.0e-4f
        && nt::isAudioSilent(scopeL.data(), dreadx::DreadEngine::kScopeSize)
        && nt::isAudioSilent(scopeR.data(), dreadx::DreadEngine::kScopeSize);
    const bool dreadChanged = std::abs(effDread - lastRenderedDread) > 1.0e-3f;
    if (!forceRepaint && silent && wasSilent && !dreadChanged)
        return;
    visualPhase += dtSeconds * (0.85f + effDread * 2.4f);
    if (visualPhase > 1000.0f) visualPhase -= 1000.0f;
    lastRenderedDread = effDread;
    wasSilent = silent;
    repaint();
}

void DreadChaosOrb::mouseDown(const juce::MouseEvent& e) {
    dragging = true;
    dragStartVal = getParamNormalized();
    dragStartY = e.position.y;
    if (auto* p = apvts.getParameter(paramId)) p->beginChangeGesture();
}

void DreadChaosOrb::mouseDrag(const juce::MouseEvent& e) {
    if (!dragging) return;
    const float delta = (dragStartY - e.position.y) / 180.0f;
    setParamNormalized(dragStartVal + delta);
}

void DreadChaosOrb::mouseUp(const juce::MouseEvent&) {
    if (dragging) {
        dragging = false;
        if (auto* p = apvts.getParameter(paramId)) p->endChangeGesture();
    }
}

void DreadChaosOrb::mouseDoubleClick(const juce::MouseEvent&) {
    if (auto* p = apvts.getParameter(paramId)) {
        p->beginChangeGesture();
        p->setValueNotifyingHost(0.42f);
        p->endChangeGesture();
    }
    repaint();
}

void DreadChaosOrb::mouseWheelMove(const juce::MouseEvent&, const juce::MouseWheelDetails& wheel) {
    setParamNormalized(getParamNormalized() + wheel.deltaY * 0.08f);
}

void DreadChaosOrb::paint(juce::Graphics& g) {
    const auto bounds = getLocalBounds().toFloat().reduced(6.0f);
    const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
    const auto c = bounds.getCentre();

    const float baseDread = getParamNormalized();
    const float effDread = std::max(baseDread, engine.getEffectiveDread());
    const float energy = engine.getSpectralEnergy();

    // 270-degree sculptural sweep (7:30 -> 4:30)
    const float startAngle = juce::MathConstants<float>::pi * 1.25f;
    const float endAngle = juce::MathConstants<float>::pi * 2.75f;
    const float baseAngle = startAngle + baseDread * (endAngle - startAngle);
    const float effAngle = startAngle + effDread * (endAngle - startAngle);

    // Subtle ambient blood-crimson backlight halo around orb proportional to Dread
    {
        const float glowR = radius * 1.03f;
        juce::ColourGradient halo(DreadPalette::bloodCrimson.withAlpha(0.10f + effDread * 0.24f + energy * 0.10f),
                                  c.x, c.y,
                                  DreadPalette::obsidianBg.withAlpha(0.0f),
                                  c.x + glowR, c.y, true);
        g.setGradientFill(halo);
        g.fillEllipse(c.x - glowR, c.y - glowR, glowR * 2.0f, glowR * 2.0f);
    }

    // Outer calibrated scale ticks (32 precision tick marks)
    const float outerTick0 = radius * 0.91f;
    const float outerTick1 = radius * 0.99f;
    for (int i = 0; i <= 32; ++i) {
        const float t = static_cast<float>(i) / 32.0f;
        const float a = startAngle + t * (endAngle - startAngle) - juce::MathConstants<float>::halfPi;
        const bool major = (i % 8 == 0);
        const bool lit = (t <= effDread + 0.005f);
        g.setColour(lit ? DreadPalette::oxidizedRust.interpolatedWith(DreadPalette::emberCrimson, t)
                        : DreadPalette::hairlineBright.withAlpha(major ? 0.7f : 0.35f));
        g.drawLine(c.x + std::cos(a) * (major ? outerTick0 - 3.0f : outerTick0),
                   c.y + std::sin(a) * (major ? outerTick0 - 3.0f : outerTick0),
                   c.x + std::cos(a) * outerTick1,
                   c.y + std::sin(a) * outerTick1,
                   major ? 1.8f : 1.0f);
    }

    // Recessed outer rotary track
    const float trackR = radius * 0.84f;
    juce::Path bgTrack;
    bgTrack.addCentredArc(c.x, c.y, trackR, trackR, 0.0f, startAngle, endAngle, true);
    g.setColour(DreadPalette::hairline);
    g.strokePath(bgTrack, juce::PathStrokeType(5.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Active DREAD arc
    if (effDread > 0.002f) {
        juce::Path valTrack;
        valTrack.addCentredArc(c.x, c.y, trackR, trackR, 0.0f, startAngle, effAngle, true);
        const auto arcCol = DreadPalette::oxidizedRust.interpolatedWith(DreadPalette::emberCrimson, effDread);
        g.setColour(arcCol.withAlpha(0.28f));
        g.strokePath(valTrack, juce::PathStrokeType(11.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(arcCol);
        g.strokePath(valTrack, juce::PathStrokeType(5.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    // Machined pointer bead on the base DREAD dial position
    {
        const float aRad = baseAngle - juce::MathConstants<float>::halfPi;
        const float px = c.x + std::cos(aRad) * trackR;
        const float py = c.y + std::sin(aRad) * trackR;
        g.setColour(DreadPalette::obsidianBg);
        g.fillEllipse(px - 7.5f, py - 7.5f, 15.0f, 15.0f);
        g.setColour(DreadPalette::paleSilver);
        g.fillEllipse(px - 4.5f, py - 4.5f, 9.0f, 9.0f);
    }

    // Concave obsidian glass orb bezel
    const float bezelR = radius * 0.74f;
    juce::ColourGradient orbGrad(juce::Colour(0xFF140B0E).interpolatedWith(DreadPalette::darkCrimsonBg, effDread * 0.55f),
                                 c.x, c.y - bezelR * 0.25f,
                                 DreadPalette::orbVoid,
                                 c.x, c.y + bezelR, true);
    g.setGradientFill(orbGrad);
    g.fillEllipse(c.x - bezelR, c.y - bezelR, bezelR * 2.0f, bezelR * 2.0f);

    // Clip chaotic Lissajous/spectral drawing inside the obsidian glass sphere
    {
        juce::Graphics::ScopedSaveState ss(g);
        juce::Path clipCircle;
        clipCircle.addEllipse(c.x - bezelR + 2.0f, c.y - bezelR + 2.0f, (bezelR - 2.0f) * 2.0f, (bezelR - 2.0f) * 2.0f);
        g.reduceClipRegion(clipCircle);

        // Ghostly polar reticle rings & hairlines
        g.setColour(DreadPalette::hairline.withAlpha(0.45f));
        g.drawEllipse(c.x - bezelR * 0.66f, c.y - bezelR * 0.66f, bezelR * 1.32f, bezelR * 1.32f, 0.8f);
        g.drawEllipse(c.x - bezelR * 0.34f, c.y - bezelR * 0.34f, bezelR * 0.68f, bezelR * 0.68f, 0.8f);
        g.drawLine(c.x - bezelR, c.y, c.x + bezelR, c.y, 0.7f);
        g.drawLine(c.x, c.y - bezelR, c.x, c.y + bezelR, 0.7f);

        // Compute live signal RMS from scope buffer
        float scopeRms = 0.0f;
        for (int i = 0; i < dreadx::DreadEngine::kScopeSize; ++i) {
            scopeRms += scopeL[static_cast<size_t>(i)] * scopeL[static_cast<size_t>(i)]
                      + scopeR[static_cast<size_t>(i)] * scopeR[static_cast<size_t>(i)];
        }
        scopeRms = std::sqrt(scopeRms / static_cast<float>(dreadx::DreadEngine::kScopeSize * 2));

        // Chaotic Lissajous / Phase-Space Filament (combines live audio with organic tension attractor)
        const float plotR = bezelR * 0.76f;
        const float liveWeight = juce::jlimit(0.0f, 1.0f, scopeRms * 5.0f);

        juce::Path filament;
        juce::Path ghostFilament;

        const int N = dreadx::DreadEngine::kScopeSize;
        for (int i = 0; i < N; ++i) {
            const float t = static_cast<float>(i) / static_cast<float>(N - 1);
            const float theta = t * juce::MathConstants<float>::twoPi;

            // Eerie chaotic strange-attractor curve (morphs from calm silver loop to fractured crimson chaos)
            const float fA = 2.0f + std::floor(effDread * 3.0f);
            const float fB = 3.0f + effDread * 2.17f;
            const float chaosWarp = effDread * 0.38f * std::sin(theta * 7.0f + visualPhase * 1.9f);
            const float ax = std::sin(theta * fA + visualPhase * 0.7f) * (0.48f + effDread * 0.34f + chaosWarp);
            const float ay = std::cos(theta * fB - visualPhase * 0.52f) * (0.48f + effDread * 0.34f - chaosWarp * 0.8f);

            // Live stereo Lissajous audio displacement
            const float sx = scopeL[static_cast<size_t>(i)] * 1.45f;
            const float sy = scopeR[static_cast<size_t>(i)] * 1.45f;

            const float px = c.x + (ax * (1.0f - liveWeight * 0.55f) + sx * (0.55f + liveWeight * 0.45f)) * plotR;
            const float py = c.y + (ay * (1.0f - liveWeight * 0.55f) + sy * (0.55f + liveWeight * 0.45f)) * plotR;

            if (i == 0) {
                filament.startNewSubPath(px, py);
                ghostFilament.startNewSubPath(c.x + (py - c.y) * 0.72f, c.y - (px - c.x) * 0.72f);
            } else {
                filament.lineTo(px, py);
                ghostFilament.lineTo(c.x + (py - c.y) * 0.72f, c.y - (px - c.x) * 0.72f);
            }
        }

        // Secondary pale-silver ghostly harmonic trace
        g.setColour(DreadPalette::paleSilver.withAlpha(0.22f + (1.0f - effDread) * 0.25f));
        g.strokePath(ghostFilament, juce::PathStrokeType(1.1f));

        // Primary oxidized-rust / blood-crimson chaotic energy trace
        const auto filCol = DreadPalette::paleSilver.interpolatedWith(DreadPalette::emberCrimson,
                                                                      juce::jlimit(0.25f, 1.0f, effDread * 1.15f + energy * 0.35f));
        g.setColour(DreadPalette::bloodCrimson.withAlpha(0.32f + effDread * 0.25f));
        g.strokePath(filament, juce::PathStrokeType(4.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(filCol.withAlpha(0.92f));
        g.strokePath(filament, juce::PathStrokeType(1.65f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Subtle dark center scrim so readout typography is razor-legible over the Lissajous trace
        juce::ColourGradient scrim(DreadPalette::orbVoid.withAlpha(0.90f), c.x, c.y,
                                   DreadPalette::orbVoid.withAlpha(0.0f), c.x + bezelR * 0.66f, c.y, true);
        g.setGradientFill(scrim);
        g.fillEllipse(c.x - bezelR * 0.66f, c.y - bezelR * 0.66f, bezelR * 1.32f, bezelR * 1.32f);
    }

    // Crisp metallic inner bezel rim
    g.setColour(DreadPalette::hairlineBright);
    g.drawEllipse(c.x - bezelR, c.y - bezelR, bezelR * 2.0f, bezelR * 2.0f, 1.4f);

    // Center typography inside the orb
    g.setFont(juce::FontOptions(10.0f).withStyle("Bold"));
    g.setColour(DreadPalette::ghostSilver);
    g.drawText("DREAD", juce::Rectangle<float>(c.x - 65.0f, c.y - 34.0f, 130.0f, 16.0f),
               juce::Justification::centred, false);

    g.setFont(juce::FontOptions(32.0f).withStyle("Bold"));
    g.setColour(DreadPalette::paleSilver);
    g.drawText(juce::String(static_cast<int>(std::lround(effDread * 100.0f))) + "%",
               juce::Rectangle<float>(c.x - 75.0f, c.y - 17.0f, 150.0f, 36.0f),
               juce::Justification::centred, false);

    g.setFont(juce::FontOptions(9.5f).withStyle("Bold"));
    g.setColour(DreadPalette::oxidizedRust.brighter(0.35f).interpolatedWith(juce::Colour(0xFFFF7A88), effDread));
    g.drawText(dreadTensionLabel(effDread),
               juce::Rectangle<float>(c.x - 90.0f, c.y + 23.0f, 180.0f, 15.0f),
               juce::Justification::centred, false);
}

// ============================================================================
// DreadIlluminatedToggle (HOLD & ABYSS FREEZE)
// ============================================================================
DreadIlluminatedToggle::DreadIlluminatedToggle(const juce::String& labelText,
                                               const juce::String& subText,
                                               juce::AudioProcessorValueTreeState& state,
                                               const juce::String& pId,
                                               bool compactHorizontal)
    : mainLabel(labelText),
      subLabel(subText),
      apvts(state),
      paramId(pId),
      horizontal(compactHorizontal) {
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
}

bool DreadIlluminatedToggle::isOn() const noexcept {
    if (auto* v = apvts.getRawParameterValue(paramId)) {
        return v->load(std::memory_order_relaxed) > 0.5f;
    }
    return false;
}

void DreadIlluminatedToggle::mouseDown(const juce::MouseEvent&) {
    if (auto* p = apvts.getParameter(paramId)) {
        const float nextVal = isOn() ? 0.0f : 1.0f;
        p->beginChangeGesture();
        p->setValueNotifyingHost(nextVal);
        p->endChangeGesture();
        repaint();
    }
}

void DreadIlluminatedToggle::paint(juce::Graphics& g) {
    const auto b = getLocalBounds().toFloat().reduced(0.5f);
    const bool on = isOn();

    // Base button surface
    g.setColour(on ? DreadPalette::darkCrimsonBg : DreadPalette::panelElevated);
    g.fillRoundedRectangle(b, 5.0f);
    g.setColour(on ? DreadPalette::emberCrimson : DreadPalette::hairlineBright);
    g.drawRoundedRectangle(b, 5.0f, on ? 1.5f : 1.0f);

    if (horizontal) {
        // Compact top-bar HOLD latch button: crimson LED dot + HOLD text
        const float ledX = b.getX() + 13.0f;
        const float ledY = b.getCentreY();
        if (on) {
            g.setColour(DreadPalette::emberCrimson.withAlpha(0.35f));
            g.fillEllipse(ledX - 7.0f, ledY - 7.0f, 14.0f, 14.0f);
        }
        g.setColour(on ? DreadPalette::emberCrimson : DreadPalette::dimSilver);
        g.fillEllipse(ledX - 3.5f, ledY - 3.5f, 7.0f, 7.0f);

        g.setFont(juce::FontOptions(11.0f).withStyle("Bold"));
        g.setColour(on ? DreadPalette::paleSilver : DreadPalette::ghostSilver);
        g.drawText(mainLabel, b.withTrimmedLeft(22.0f), juce::Justification::centred, false);
    } else {
        // Sculptural vertical FREEZE monolith switch
        const float cx = b.getCentreX();
        const float barW = b.getWidth() * 0.44f;
        const juce::Rectangle<float> ledBar(cx - barW * 0.5f, b.getY() + 14.0f, barW, 4.0f);
        if (on) {
            g.setColour(DreadPalette::emberCrimson.withAlpha(0.35f));
            g.fillRoundedRectangle(ledBar.expanded(4.0f, 3.0f), 4.0f);
        }
        g.setColour(on ? DreadPalette::emberCrimson : DreadPalette::dimSilver);
        g.fillRoundedRectangle(ledBar, 2.0f);

        // Minimalist geometric monolith icon
        const float icY = b.getCentreY() - 2.0f;
        g.setColour(on ? DreadPalette::paleSilver : DreadPalette::ghostSilver);
        g.drawEllipse(cx - 12.0f, icY - 12.0f, 24.0f, 24.0f, 1.3f);
        g.drawLine(cx - 8.0f, icY, cx + 8.0f, icY, 1.3f);
        g.drawLine(cx, icY - 8.0f, cx, icY + 8.0f, 1.3f);

        g.setFont(juce::FontOptions(10.5f).withStyle("Bold"));
        g.setColour(on ? DreadPalette::paleSilver : DreadPalette::ghostSilver);
        g.drawText(mainLabel, juce::Rectangle<float>(b.getX(), b.getBottom() - 34.0f, b.getWidth(), 16.0f),
                   juce::Justification::centred, false);

        g.setFont(juce::FontOptions(8.5f));
        g.setColour(on ? DreadPalette::emberCrimson : DreadPalette::dimSilver);
        g.drawText(on ? "LOCKED" : subLabel,
                   juce::Rectangle<float>(b.getX(), b.getBottom() - 19.0f, b.getWidth(), 14.0f),
                   juce::Justification::centred, false);
    }
}

// ============================================================================
// DreadOutputMeter
// ============================================================================
DreadOutputMeter::DreadOutputMeter(const dreadx::DreadEngine& engineRef)
    : engine(engineRef) {}

void DreadOutputMeter::refresh() {
    const float nextL = engine.getMeterL() < 1.0e-4f ? 0.0f : engine.getMeterL();
    const float nextR = engine.getMeterR() < 1.0e-4f ? 0.0f : engine.getMeterR();
    if (!nt::levelChanged(levelL, nextL) && !nt::levelChanged(levelR, nextR))
        return;
    levelL = nextL;
    levelR = nextR;
    repaint();
}

void DreadOutputMeter::paint(juce::Graphics& g) {
    const auto b = getLocalBounds().toFloat().reduced(0.5f);
    g.setColour(DreadPalette::orbVoid);
    g.fillRoundedRectangle(b, 4.0f);
    g.setColour(DreadPalette::hairline);
    g.drawRoundedRectangle(b, 4.0f, 1.0f);

    g.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
    g.setColour(DreadPalette::dimSilver);
    g.drawText("L", juce::Rectangle<float>(b.getX() + 4.0f, b.getY() + 4.0f, 10.0f, 9.0f), juce::Justification::centred, false);
    g.drawText("R", juce::Rectangle<float>(b.getX() + 4.0f, b.getY() + 15.0f, 10.0f, 9.0f), juce::Justification::centred, false);

    const float barX = b.getX() + 16.0f;
    const float barW = b.getWidth() - 22.0f;

    auto drawBar = [&](float y, float amp) {
        const juce::Rectangle<float> track(barX, y, barW, 6.0f);
        g.setColour(DreadPalette::panelElevated);
        g.fillRoundedRectangle(track, 2.0f);

        const float db = (amp > 1.0e-5f) ? (20.0f * std::log10(amp)) : -60.0f;
        const float norm = juce::jlimit(0.0f, 1.0f, (db + 48.0f) / 48.0f);
        if (norm > 0.01f) {
            const juce::Rectangle<float> fill(barX, y, barW * norm, 6.0f);
            juce::ColourGradient grad(DreadPalette::ghostSilver, barX, y,
                                      DreadPalette::emberCrimson, barX + barW, y, false);
            grad.addColour(0.65, DreadPalette::oxidizedRust);
            g.setGradientFill(grad);
            g.fillRoundedRectangle(fill, 2.0f);
        }
    };

    drawBar(b.getY() + 5.0f, levelL);
    drawBar(b.getY() + 14.0f, levelR);

    // Tiny dB reference ticks
    g.setFont(juce::FontOptions(7.5f));
    g.setColour(DreadPalette::ghostSilver.withAlpha(0.75f));
    g.drawText("-24", juce::Rectangle<float>(barX + barW * 0.40f, b.getBottom() - 10.0f, 22.0f, 9.0f), juce::Justification::centred, false);
    g.drawText("-6", juce::Rectangle<float>(barX + barW * 0.74f, b.getBottom() - 10.0f, 16.0f, 9.0f), juce::Justification::centred, false);
    g.drawText("0", juce::Rectangle<float>(barX + barW - 9.0f, b.getBottom() - 10.0f, 10.0f, 9.0f), juce::Justification::centredRight, false);
}

} // namespace dreadx::ui
