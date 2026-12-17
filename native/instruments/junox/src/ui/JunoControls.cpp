#include "JunoControls.h"
#include "nt/BackgroundCache.h"
#include <algorithm>
#include <cmath>

namespace junox::ui
{

// ============================================================================
// JunoLedButton
// ============================================================================
JunoLedButton::JunoLedButton(const juce::String& labelText, Style styleToUse, Icon iconToDraw)
    : juce::Button(labelText), style(styleToUse), icon(iconToDraw)
{
    setClickingTogglesState(style != Style::MomentaryRed);
}

void JunoLedButton::paintButton(juce::Graphics& g, bool isMouseOver, bool isButtonDown)
{
    const auto bounds = getLocalBounds().toFloat();
    const bool active = getToggleState() || isButtonDown;

    // Optional LED jewel centered above cap
    float capTop = bounds.getY();
    if (showLed)
    {
        const float ledR = 3.4f;
        const float ledCx = bounds.getCentreX();
        const float ledCy = bounds.getY() + 5.5f;

        // Recessed chrome bezel
        g.setColour(juce::Colour(0xFF0A0C0F));
        g.fillEllipse(ledCx - ledR - 1.5f, ledCy - ledR - 1.5f, (ledR + 1.5f) * 2.0f, (ledR + 1.5f) * 2.0f);

        if (active)
        {
            // Soft outer LED halo glow
            juce::ColourGradient glow(ledColour.withAlpha(0.65f), ledCx, ledCy,
                                      ledColour.withAlpha(0.0f), ledCx + ledR * 3.0f, ledCy, true);
            g.setGradientFill(glow);
            g.fillEllipse(ledCx - ledR * 2.6f, ledCy - ledR * 2.6f, ledR * 5.2f, ledR * 5.2f);

            g.setColour(ledColour);
            g.fillEllipse(ledCx - ledR, ledCy - ledR, ledR * 2.0f, ledR * 2.0f);
            g.setColour(juce::Colours::white.withAlpha(0.7f));
            g.fillEllipse(ledCx - ledR * 0.45f, ledCy - ledR * 0.55f, ledR * 0.7f, ledR * 0.7f);
        }
        else
        {
            g.setColour(Palette::ledRedOff);
            g.fillEllipse(ledCx - ledR, ledCy - ledR, ledR * 2.0f, ledR * 2.0f);
        }

        capTop += 13.0f;
    }

    auto capRect = juce::Rectangle<float>(bounds.getX() + 1.5f, capTop,
                                          bounds.getWidth() - 3.0f,
                                          std::max(16.0f, bounds.getBottom() - capTop - 1.5f));

    if (isButtonDown)
        capRect = capRect.translated(0.0f, 1.0f);

    // Shadow
    g.setColour(juce::Colours::black.withAlpha(0.55f));
    g.fillRoundedRectangle(capRect.translated(0.0f, 1.6f), 2.5f);

    // Cap fill by Roland hardware style
    juce::Colour topCol, botCol, textCol;
    switch (style)
    {
        case Style::CreamChorus:
            topCol = active ? juce::Colour(0xFFF3E7C2) : Palette::rolandCream;
            botCol = active ? juce::Colour(0xFFD6C28F) : juce::Colour(0xFFC0AC7A);
            textCol = juce::Colour(0xFF1A1D22);
            break;

        case Style::OrangeOff:
            topCol = active ? juce::Colour(0xFFF39C3D) : Palette::rolandOrange;
            botCol = active ? juce::Colour(0xFFC46D1B) : juce::Colour(0xFFB36016);
            textCol = juce::Colour(0xFF181410);
            break;

        case Style::MomentaryRed:
            topCol = active ? juce::Colour(0xFFF04E3E) : Palette::rolandRed;
            botCol = active ? juce::Colour(0xFFAE281C) : Palette::rolandRedDark;
            textCol = juce::Colours::white;
            break;

        case Style::DarkKey:
        default:
            topCol = active ? juce::Colour(0xFF3E4552) : juce::Colour(0xFF313741);
            botCol = active ? juce::Colour(0xFF252A33) : juce::Colour(0xFF1D2128);
            textCol = active ? juce::Colours::white : Palette::silkscreen;
            break;
    }

    if (isMouseOver)
        topCol = topCol.brighter(0.10f);

    juce::ColourGradient grad(topCol, capRect.getX(), capRect.getY(),
                              botCol, capRect.getX(), capRect.getBottom(), false);
    g.setGradientFill(grad);
    g.fillRoundedRectangle(capRect, 2.5f);

    // Top bevel highlight & outline
    g.setColour(juce::Colours::white.withAlpha(style == Style::DarkKey ? 0.14f : 0.30f));
    g.drawLine(capRect.getX() + 2.0f, capRect.getY() + 1.0f, capRect.getRight() - 2.0f, capRect.getY() + 1.0f, 1.0f);
    g.setColour(active && style == Style::DarkKey ? Palette::rolandRed.withAlpha(0.75f)
                                                  : juce::Colour(0xFF0E1014));
    g.drawRoundedRectangle(capRect, 2.5f, 1.0f);

    // Draw waveform icon or crisp label text
    if (icon != Icon::None)
    {
        auto ir = capRect.reduced(6.0f, 5.5f);
        juce::Path p;
        if (icon == Icon::Sawtooth)
        {
            p.startNewSubPath(ir.getX(), ir.getBottom());
            p.lineTo(ir.getRight(), ir.getY());
            p.lineTo(ir.getRight(), ir.getBottom());
        }
        else if (icon == Icon::Pulse)
        {
            const float midX = ir.getX() + ir.getWidth() * 0.45f;
            p.startNewSubPath(ir.getX(), ir.getBottom());
            p.lineTo(ir.getX(), ir.getY());
            p.lineTo(midX, ir.getY());
            p.lineTo(midX, ir.getBottom());
            p.lineTo(ir.getRight(), ir.getBottom());
        }
        g.setColour(active ? juce::Colours::white : Palette::silkscreen);
        g.strokePath(p, juce::PathStrokeType(1.75f, juce::PathStrokeType::mitered, juce::PathStrokeType::rounded));
    }
    else
    {
        g.setColour(textCol);
        g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        g.drawFittedText(getButtonText(), capRect.toNearestInt().reduced(2, 1),
                         juce::Justification::centred, 1);
    }
}

// ============================================================================
// JunoSlideSwitch
// ============================================================================
JunoSlideSwitch::JunoSlideSwitch(juce::AudioProcessorValueTreeState& state,
                                 const juce::String& paramId,
                                 juce::StringArray optionLabels)
    : apvts(state), paramID(paramId), labels(std::move(optionLabels))
{
    param = apvts.getParameter(paramID);
    if (param != nullptr)
    {
        attachment = std::make_unique<juce::ParameterAttachment>(
            *param,
            [this](float) { syncFromParam(); },
            apvts.undoManager);
        syncFromParam();
    }
}

JunoSlideSwitch::~JunoSlideSwitch() = default;

void JunoSlideSwitch::syncFromParam()
{
    if (param == nullptr)
        return;
    const int maxIdx = std::max(1, labels.size() - 1);
    currentIndex = std::clamp(static_cast<int>(std::lround(param->getValue() * static_cast<float>(maxIdx))), 0, maxIdx);
    repaint();
}

void JunoSlideSwitch::setFromMouseY(float y)
{
    if (param == nullptr || labels.size() < 2)
        return;

    const float norm = std::clamp(y / std::max(1.0f, static_cast<float>(getHeight())), 0.0f, 1.0f);
    const int numOpts = labels.size();
    // Top = index 0, Bottom = index N-1
    const int idx = std::clamp(static_cast<int>(std::floor(norm * static_cast<float>(numOpts))), 0, numOpts - 1);
    if (idx != currentIndex)
    {
        currentIndex = idx;
        const float targetNorm = static_cast<float>(idx) / static_cast<float>(numOpts - 1);
        attachment->setValueAsCompleteGesture(param->convertFrom0to1(targetNorm));
        repaint();
    }
}

void JunoSlideSwitch::mouseDown(const juce::MouseEvent& e)
{
    setFromMouseY(e.position.y);
}

void JunoSlideSwitch::mouseDrag(const juce::MouseEvent& e)
{
    setFromMouseY(e.position.y);
}

void JunoSlideSwitch::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat();
    const int numOpts = std::max(2, labels.size());

    const float trackW = 14.0f;
    const float trackX = bounds.getX() + 2.0f;
    const auto trackRect = juce::Rectangle<float>(trackX, bounds.getY() + 3.0f,
                                                  trackW, bounds.getHeight() - 6.0f);

    // Recessed dark switch housing
    g.setColour(juce::Colour(0xFF0A0B0E));
    g.fillRoundedRectangle(trackRect, 3.0f);
    g.setColour(juce::Colour(0xFF3E4552));
    g.drawRoundedRectangle(trackRect, 3.0f, 0.9f);

    // Position the ribbed black toggle nub
    const float nubH = std::max(10.0f, (trackRect.getHeight() - 4.0f) / static_cast<float>(numOpts));
    const float travel = trackRect.getHeight() - 4.0f - nubH;
    const float norm = static_cast<float>(currentIndex) / static_cast<float>(numOpts - 1);
    const float nubY = trackRect.getY() + 2.0f + norm * travel;
    const auto nubRect = juce::Rectangle<float>(trackRect.getX() + 1.5f, nubY, trackRect.getWidth() - 3.0f, nubH);

    juce::ColourGradient nubGrad(juce::Colour(0xFF545C6A), nubRect.getX(), nubRect.getY(),
                                 juce::Colour(0xFF21252C), nubRect.getX(), nubRect.getBottom(), false);
    g.setGradientFill(nubGrad);
    g.fillRoundedRectangle(nubRect, 2.0f);

    // Crisp horizontal grip ridge lines
    g.setColour(juce::Colours::white.withAlpha(0.75f));
    g.drawLine(nubRect.getX() + 2.0f, nubRect.getCentreY(), nubRect.getRight() - 2.0f, nubRect.getCentreY(), 1.4f);

    // Draw option labels to the right of the switch
    const float labelX = trackRect.getRight() + 4.0f;
    const float labelW = std::max(16.0f, bounds.getRight() - labelX);
    const float stepH = trackRect.getHeight() / static_cast<float>(numOpts);

    for (int i = 0; i < numOpts; ++i)
    {
        const bool isSel = (i == currentIndex);
        g.setColour(isSel ? juce::Colours::white : Palette::silkscreenDim);
        g.setFont(juce::FontOptions(9.5f, isSel ? juce::Font::bold : juce::Font::plain));
        const auto lr = juce::Rectangle<float>(labelX, trackRect.getY() + static_cast<float>(i) * stepH, labelW, stepH);
        g.drawFittedText(labels[i], lr.toNearestInt(), juce::Justification::centredLeft, 1);
    }
}

// ============================================================================
// SevenSegmentDisplay
// ============================================================================
void SevenSegmentDisplay::setCode(const juce::String& twoCharCode)
{
    if (code != twoCharCode)
    {
        code = twoCharCode;
        repaint();
    }
}

void SevenSegmentDisplay::drawDigit(juce::Graphics& g, juce::Rectangle<float> r, char ch)
{
    // Bitmask: 0=A(top), 1=B(tr), 2=C(br), 3=D(bot), 4=E(bl), 5=F(tl), 6=G(mid)
    static constexpr uint8_t kMasks[10] = {
        0b0111111, // 0
        0b0000110, // 1
        0b1011011, // 2
        0b1001111, // 3
        0b1100110, // 4
        0b1101101, // 5
        0b1111101, // 6
        0b0000111, // 7
        0b1111111, // 8
        0b1101111  // 9
    };

    uint8_t mask = 0;
    if (ch >= '0' && ch <= '9')
        mask = kMasks[ch - '0'];
    else if (ch == '-')
        mask = 0b1000000;

    const float t = std::max(2.2f, r.getWidth() * 0.17f);
    const float w = r.getWidth();
    const float h = r.getHeight();
    const float x = r.getX();
    const float y = r.getY();
    const float midY = y + h * 0.5f;

    auto drawSeg = [&](bool on, juce::Rectangle<float> sr) {
        if (on)
        {
            g.setColour(Palette::ledRedOn.withAlpha(0.28f));
            g.fillRoundedRectangle(sr.expanded(1.8f), 2.0f);
            g.setColour(Palette::ledRedOn);
            g.fillRoundedRectangle(sr, 1.2f);
        }
        else
        {
            g.setColour(juce::Colour(0xFF281010));
            g.fillRoundedRectangle(sr, 1.2f);
        }
    };

    const float gap = 1.3f;
    // A (top)
    drawSeg((mask & 1) != 0, { x + t * 0.8f, y, w - t * 1.6f, t });
    // B (top-right)
    drawSeg((mask & 2) != 0, { x + w - t, y + t * 0.6f, t, h * 0.5f - t * 0.9f - gap });
    // C (bot-right)
    drawSeg((mask & 4) != 0, { x + w - t, midY + gap, t, h * 0.5f - t * 0.9f - gap });
    // D (bottom)
    drawSeg((mask & 8) != 0, { x + t * 0.8f, y + h - t, w - t * 1.6f, t });
    // E (bot-left)
    drawSeg((mask & 16) != 0, { x, midY + gap, t, h * 0.5f - t * 0.9f - gap });
    // F (top-left)
    drawSeg((mask & 32) != 0, { x, y + t * 0.6f, t, h * 0.5f - t * 0.9f - gap });
    // G (middle)
    drawSeg((mask & 64) != 0, { x + t * 0.8f, midY - t * 0.5f, w - t * 1.6f, t });
}

void SevenSegmentDisplay::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat();
    // Dark smoked acrylic bezel
    g.setColour(juce::Colour(0xFF0A090A));
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(juce::Colour(0xFF3A3F4A));
    g.drawRoundedRectangle(r.reduced(0.5f), 4.0f, 1.0f);

    const auto inner = r.reduced(7.0f, 6.0f);
    const float digitW = (inner.getWidth() - 7.0f) * 0.5f;
    const char c0 = code.length() > 0 ? static_cast<char>(code[0]) : '1';
    const char c1 = code.length() > 1 ? static_cast<char>(code[1]) : '1';

    drawDigit(g, { inner.getX(), inner.getY(), digitW, inner.getHeight() }, c0);
    drawDigit(g, { inner.getX() + digitW + 7.0f, inner.getY(), digitW, inner.getHeight() }, c1);
}

// ============================================================================
// JunoScopeDisplay
// ============================================================================
void JunoScopeDisplay::pushWaveform(const float* samples, int count, int activeVoices, float peakL, float peakR)
{
    const int n = std::min(count, static_cast<int>(wave.size()));
    const float nextL = peakL < 1.0e-4f ? 0.0f : peakL;
    const float nextR = peakR < 1.0e-4f ? 0.0f : peakR;
    const bool silent = activeVoices == 0 && nextL == 0.0f && nextR == 0.0f
        && nt::isAudioSilent(samples, n);
    for (int i = 0; i < n; ++i)
        wave[static_cast<size_t>(i)] = silent ? 0.0f : samples[i];
    const bool metaChanged = (voicesActive != activeVoices)
        || nt::levelChanged(meterL, nextL) || nt::levelChanged(meterR, nextR);
    voicesActive = activeVoices;
    meterL = nextL;
    meterR = nextR;
    if (!metaChanged && silent && wasSilent)
        return;
    wasSilent = silent;
    repaint();
}

void JunoScopeDisplay::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat();

    // Recessed CRT-glass scope frame
    g.setColour(juce::Colour(0xFF0A0E12));
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(juce::Colour(0xFF3A414E));
    g.drawRoundedRectangle(r.reduced(0.5f), 4.0f, 1.0f);

    const auto scopeArea = r.reduced(6.0f, 5.0f).withTrimmedBottom(9.0f);

    // Subtle oscilloscope graticule
    g.setColour(Palette::scopePhosphor.withAlpha(0.10f));
    g.drawLine(scopeArea.getX(), scopeArea.getCentreY(), scopeArea.getRight(), scopeArea.getCentreY(), 0.8f);
    g.drawLine(scopeArea.getCentreX(), scopeArea.getY(), scopeArea.getCentreX(), scopeArea.getBottom(), 0.8f);

    // Waveform trace
    juce::Path trace;
    const float stepX = scopeArea.getWidth() / static_cast<float>(wave.size() - 1);
    for (size_t i = 0; i < wave.size(); ++i)
    {
        const float px = scopeArea.getX() + static_cast<float>(i) * stepX;
        const float clamped = std::clamp(wave[i], -1.0f, 1.0f);
        const float py = scopeArea.getCentreY() - clamped * (scopeArea.getHeight() * 0.45f);
        if (i == 0)
            trace.startNewSubPath(px, py);
        else
            trace.lineTo(px, py);
    }

    g.setColour(Palette::scopePhosphor.withAlpha(0.25f));
    g.strokePath(trace, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    g.setColour(Palette::scopePhosphor);
    g.strokePath(trace, juce::PathStrokeType(1.4f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Bottom 6-voice activity LEDs + stereo output bar
    const float ledY = r.getBottom() - 7.5f;
    for (int i = 0; i < 6; ++i)
    {
        const float lx = r.getX() + 9.0f + static_cast<float>(i) * 9.0f;
        const bool lit = (i < voicesActive);
        g.setColour(lit ? Palette::ledRedOn : juce::Colour(0xFF2D1615));
        g.fillEllipse(lx, ledY, 4.5f, 4.5f);
    }

    // Mini stereo L/R level bars on bottom right
    const float barX = r.getX() + 70.0f;
    const float barW = std::max(20.0f, r.getRight() - barX - 6.0f);
    g.setColour(juce::Colour(0xFF1D242C));
    g.fillRect(barX, ledY, barW, 2.0f);
    g.fillRect(barX, ledY + 3.0f, barW, 2.0f);

    const float fillL = std::clamp(meterL, 0.0f, 1.0f) * barW;
    const float fillR = std::clamp(meterR, 0.0f, 1.0f) * barW;
    g.setColour(meterL > 0.92f ? Palette::ledRedOn : Palette::rolandBlue);
    g.fillRect(barX, ledY, fillL, 2.0f);
    g.setColour(meterR > 0.92f ? Palette::ledRedOn : Palette::rolandBlue);
    g.fillRect(barX, ledY + 3.0f, fillR, 2.0f);
}

// ============================================================================
// JunoBenderLever
// ============================================================================
void JunoBenderLever::updateFromPoint(juce::Point<float> pt)
{
    const auto r = getLocalBounds().toFloat().reduced(10.0f, 8.0f);
    bendX = std::clamp((pt.x - r.getCentreX()) / (r.getWidth() * 0.45f), -1.0f, 1.0f);
    // Pushing lever UP from bottom-center increases LFO Mod (classic Roland pitch/mod paddle!)
    const float normUp = (r.getCentreY() - pt.y) / (r.getHeight() * 0.45f);
    modY = std::clamp(normUp, 0.0f, 1.0f);

    if (onChange)
        onChange(bendX, modY);
    repaint();
}

void JunoBenderLever::mouseDown(const juce::MouseEvent& e)
{
    dragging = true;
    updateFromPoint(e.position);
}

void JunoBenderLever::mouseDrag(const juce::MouseEvent& e)
{
    if (dragging)
        updateFromPoint(e.position);
}

void JunoBenderLever::mouseUp(const juce::MouseEvent&)
{
    dragging = false;
    // Authentic Roland spring-return to center!
    bendX = 0.0f;
    modY = 0.0f;
    if (onChange)
        onChange(0.0f, 0.0f);
    repaint();
}

void JunoBenderLever::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat();

    // Recessed pitch-bender plate
    g.setColour(juce::Colour(0xFF101216));
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(juce::Colour(0xFF383E4A));
    g.drawRoundedRectangle(r.reduced(0.5f), 4.0f, 1.0f);

    // Center crosshair slot & markings
    const float cx = r.getCentreX();
    const float cy = r.getCentreY() + 3.0f;
    const float travelX = r.getWidth() * 0.34f;
    const float travelY = r.getHeight() * 0.28f;

    g.setColour(juce::Colour(0xFF050608));
    g.fillRoundedRectangle(cx - travelX - 4.0f, cy - 4.0f, (travelX + 4.0f) * 2.0f, 8.0f, 3.0f);
    g.fillRoundedRectangle(cx - 4.0f, cy - travelY - 4.0f, 8.0f, travelY + 8.0f, 3.0f);

    // Crisp silkscreen labels: MOD (top), BEND (L/R)
    g.setColour(Palette::silkscreenDim);
    g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
    g.drawText("MOD", r.withHeight(13.0f).toNearestInt(), juce::Justification::centred);
    g.drawText("-", juce::Rectangle<int>(4, static_cast<int>(cy - 7), 14, 14), juce::Justification::centred);
    g.drawText("+", juce::Rectangle<int>(static_cast<int>(r.getWidth() - 18), static_cast<int>(cy - 7), 14, 14), juce::Justification::centred);

    // Sculpted Roland paddle lever
    const float px = cx + bendX * travelX;
    const float py = cy - modY * travelY;
    const auto paddle = juce::Rectangle<float>(px - 10.0f, py - 12.0f, 20.0f, 24.0f);

    g.setColour(juce::Colours::black.withAlpha(0.6f));
    g.fillRoundedRectangle(paddle.translated(0.0f, 2.5f), 4.0f);

    juce::ColourGradient pGrad(juce::Colour(0xFF4D5563), paddle.getX(), paddle.getY(),
                               juce::Colour(0xFF1A1E24), paddle.getX(), paddle.getBottom(), false);
    g.setGradientFill(pGrad);
    g.fillRoundedRectangle(paddle, 3.5f);
    g.setColour(dragging ? Palette::rolandRed : juce::Colour(0xFF6A7385));
    g.drawRoundedRectangle(paddle, 3.5f, 1.1f);

    // White center grip line on lever
    g.setColour(juce::Colours::white);
    g.fillRect(paddle.getCentreX() - 1.0f, paddle.getY() + 4.0f, 2.0f, paddle.getHeight() - 8.0f);
}

} // namespace junox::ui
