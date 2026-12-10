#include "MoogControls.h"
#include "nt/BackgroundCache.h"

#include <algorithm>
#include <cmath>

namespace moogx::ui {

// ============================================================================
// MoogKnob
// ============================================================================
MoogKnob::MoogKnob(const juce::String& labelText, DialStyle style)
    : label_(labelText), style_(style)
{
    slider_.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider_.setRotaryParameters(kStartAngle, kEndAngle, true);
    slider_.setMouseDragSensitivity(style == DialStyle::RangeSwitch
                                        || style == DialStyle::WaveformSwitch12
                                        || style == DialStyle::WaveformSwitch3
                                        ? 120
                                        : 150);
    slider_.setPopupDisplayEnabled(false, false, nullptr);
    addAndMakeVisible(slider_);
}

void MoogKnob::resized()
{
    auto r = getLocalBounds();
    const int labelH = (style_ == DialStyle::Compact) ? 13 : 16;
    if (label_.isNotEmpty())
        r.removeFromBottom(labelH);

    // Reserve outer ring space for silkscreen ticks / range labels / waveform icons
    int pad = 11;
    if (style_ == DialStyle::RangeSwitch)
        pad = 16;
    else if (style_ == DialStyle::WaveformSwitch12 || style_ == DialStyle::WaveformSwitch3)
        pad = 17;
    else if (style_ == DialStyle::Compact)
        pad = 4;

    const int side = std::max(20, std::min(r.getWidth(), r.getHeight()) - pad * 2);
    knobArea_ = juce::Rectangle<int>(side, side).withCentre(r.getCentre());
    slider_.setBounds(knobArea_);
}

void MoogKnob::paint(juce::Graphics& g)
{
    const float cx = static_cast<float>(knobArea_.getCentreX());
    const float cy = static_cast<float>(knobArea_.getCentreY());
    const float knobR = static_cast<float>(knobArea_.getWidth()) * 0.44f;

    // Draw outer silkscreen calibration scale around knob
    if (style_ == DialStyle::RangeSwitch)
    {
        static const char* rangeLabels[6] = { "LO", "32'", "16'", "8'", "4'", "2'" };
        const int activeIdx = static_cast<int>(std::lround(slider_.getValue()));
        g.setFont(juce::Font(juce::FontOptions(9.0f).withStyle("Bold")));

        for (int i = 0; i < 6; ++i)
        {
            const float norm = static_cast<float>(i) / 5.0f;
            const float a = kStartAngle + norm * (kEndAngle - kStartAngle);
            const float sinA = std::sin(a);
            const float cosA = std::cos(a);

            const bool isSel = (i == activeIdx);
            g.setColour(isSel ? juce::Colours::white : palette::silkscreenDim);
            g.drawLine(cx + sinA * (knobR + 2.5f), cy - cosA * (knobR + 2.5f),
                       cx + sinA * (knobR + 6.0f), cy - cosA * (knobR + 6.0f),
                       isSel ? 1.6f : 1.0f);

            const float tr = knobR + 13.5f;
            const float tx = cx + sinA * tr;
            const float ty = cy - cosA * tr;
            g.drawText(rangeLabels[i],
                       juce::Rectangle<float>(tx - 13.0f, ty - 6.0f, 26.0f, 12.0f),
                       juce::Justification::centred, false);
        }
    }
    else if (style_ == DialStyle::WaveformSwitch12 || style_ == DialStyle::WaveformSwitch3)
    {
        const bool isOsc3 = (style_ == DialStyle::WaveformSwitch3);
        const int activeIdx = static_cast<int>(std::lround(slider_.getValue()));

        for (int i = 0; i < 6; ++i)
        {
            const float norm = static_cast<float>(i) / 5.0f;
            const float a = kStartAngle + norm * (kEndAngle - kStartAngle);
            const float sinA = std::sin(a);
            const float cosA = std::cos(a);

            const bool isSel = (i == activeIdx);
            const auto col = isSel ? juce::Colours::white : palette::silkscreenDim;
            g.setColour(col);
            g.drawLine(cx + sinA * (knobR + 2.2f), cy - cosA * (knobR + 2.2f),
                       cx + sinA * (knobR + 5.2f), cy - cosA * (knobR + 5.2f),
                       isSel ? 1.5f : 0.9f);

            const float ir = knobR + 13.5f;
            const float ix = cx + sinA * ir;
            const float iy = cy - cosA * ir;
            MoogLookAndFeel::drawWaveformIcon(g,
                                              juce::Rectangle<float>(ix - 6.5f, iy - 4.2f, 13.0f, 8.4f),
                                              i, isOsc3, col);
        }
    }
    else if (style_ == DialStyle::Compact)
    {
        for (int i = 0; i <= 6; ++i)
        {
            const float norm = static_cast<float>(i) / 6.0f;
            const float a = kStartAngle + norm * (kEndAngle - kStartAngle);
            const float sinA = std::sin(a);
            const float cosA = std::cos(a);
            g.setColour(palette::silkscreenDim.withAlpha(0.7f));
            g.drawLine(cx + sinA * (knobR + 1.5f), cy - cosA * (knobR + 1.5f),
                       cx + sinA * (knobR + 4.0f), cy - cosA * (knobR + 4.0f), 1.0f);
        }
    }
    else
    {
        // 11 authentic radial calibration ticks
        g.setFont(juce::Font(juce::FontOptions(8.2f).withStyle("Bold")));
        for (int i = 0; i <= 10; ++i)
        {
            const float norm = static_cast<float>(i) / 10.0f;
            const float a = kStartAngle + norm * (kEndAngle - kStartAngle);
            const float sinA = std::sin(a);
            const float cosA = std::cos(a);
            const bool major = (i == 0 || i == 5 || i == 10);

            g.setColour(major ? palette::silkscreen : palette::silkscreenDim.withAlpha(0.65f));
            g.drawLine(cx + sinA * (knobR + 2.5f), cy - cosA * (knobR + 2.5f),
                       cx + sinA * (knobR + (major ? 6.8f : 4.8f)),
                       cy - cosA * (knobR + (major ? 6.8f : 4.8f)),
                       major ? 1.3f : 0.85f);

            if (major)
            {
                juce::String mark;
                if (style_ == DialStyle::Standard0To10)
                    mark = (i == 0) ? "0" : (i == 5 ? "5" : "10");
                else if (style_ == DialStyle::BipolarMinus7)
                    mark = (i == 0) ? "-7" : (i == 5 ? "0" : "+7");
                else if (style_ == DialStyle::BipolarTune)
                    mark = (i == 0) ? "-" : (i == 5 ? "0" : "+");
                else if (style_ == DialStyle::ModMix)
                    mark = (i == 0) ? "3" : (i == 5 ? "M" : "A");

                if (mark.isNotEmpty())
                {
                    const float tr = knobR + 12.0f;
                    const float tx = cx + sinA * tr;
                    const float ty = cy - cosA * tr;
                    g.setColour(palette::silkscreenDim);
                    g.drawText(mark, juce::Rectangle<float>(tx - 9.0f, ty - 5.5f, 18.0f, 11.0f),
                               juce::Justification::centred, false);
                }
            }
        }
    }

    // Crisp silkscreen parameter label below knob
    if (label_.isNotEmpty())
    {
        const int labelH = (style_ == DialStyle::Compact) ? 13 : 16;
        g.setColour(palette::silkscreen);
        g.setFont(juce::Font(juce::FontOptions(style_ == DialStyle::Compact ? 9.0f : 10.2f).withStyle("Bold")));
        g.drawText(label_, getLocalBounds().removeFromBottom(labelH), juce::Justification::centred, false);
    }
}

// ============================================================================
// MoogRockerSwitch
// ============================================================================
MoogRockerSwitch::MoogRockerSwitch(const juce::String& topLabel,
                                   RockerColor colour,
                                   const juce::String& onText,
                                   const juce::String& offText)
    : topLabel_(topLabel), onText_(onText), offText_(offText), rockerColor_(colour)
{
    setClickingTogglesState(true);
}

void MoogRockerSwitch::paintButton(juce::Graphics& g, bool highlighted, bool /*down*/)
{
    auto bounds = getLocalBounds();
    const bool isOn = getToggleState();

    // Top silkscreen title
    if (topLabel_.isNotEmpty())
    {
        g.setColour(palette::silkscreen);
        g.setFont(juce::Font(juce::FontOptions(9.0f).withStyle("Bold")));
        g.drawText(topLabel_, bounds.removeFromTop(14), juce::Justification::centred, false);
    }

    // Optional bottom state label (e.g. WHT / PINK or OFF)
    juce::Rectangle<int> bottomArea;
    if (offText_.isNotEmpty())
        bottomArea = bounds.removeFromBottom(12);

    // Recessed matte black switch bezel
    const int swW = std::min(28, std::max(18, bounds.getWidth() - 8));
    const int swH = std::min(38, std::max(24, bounds.getHeight() - 4));
    const auto bezel = juce::Rectangle<float>(static_cast<float>(swW), static_cast<float>(swH))
                           .withCentre(bounds.getCentre().toFloat());

    g.setColour(juce::Colour(0xff090A0C));
    g.fillRoundedRectangle(bezel, 3.0f);
    g.setColour(juce::Colour(0xff42464E));
    g.drawRoundedRectangle(bezel, 3.0f, 1.0f);

    // Select iconic color-coded rocker palette
    juce::Colour litCol, dimCol;
    switch (rockerColor_)
    {
        case RockerColor::Blue:  litCol = palette::rockerBlueOn; dimCol = palette::rockerBlueOff; break;
        case RockerColor::Red:   litCol = palette::rockerRedOn;  dimCol = palette::rockerRedOff;  break;
        case RockerColor::White: litCol = palette::rockerWhtOn;  dimCol = palette::rockerWhtOff;  break;
    }
    if (highlighted)
    {
        litCol = litCol.brighter(0.12f);
        dimCol = dimCol.brighter(0.12f);
    }

    // 3D angled rocker paddle split into top half and bottom half around central pivot
    const auto paddle = bezel.reduced(2.5f);
    const float midY = paddle.getCentreY();
    const auto topHalf = paddle.withBottom(midY);
    const auto botHalf = paddle.withTop(midY);

    if (isOn)
    {
        // Tilted UP (pressed at top, raised at bottom -> bright upper face, warm lit glow)
        juce::ColourGradient topG(litCol.brighter(0.22f), topHalf.getX(), topHalf.getY(),
                                  litCol, topHalf.getX(), topHalf.getBottom(), false);
        g.setGradientFill(topG);
        g.fillRoundedRectangle(topHalf, 1.5f);

        juce::ColourGradient botG(litCol.darker(0.26f), botHalf.getX(), botHalf.getY(),
                                  dimCol.darker(0.32f), botHalf.getX(), botHalf.getBottom(), false);
        g.setGradientFill(botG);
        g.fillRoundedRectangle(botHalf, 1.5f);

        // Crisp subtle indicator dot/bar on active top half
        g.setColour(rockerColor_ == RockerColor::White ? juce::Colour(0xff1A1C20) : juce::Colours::white.withAlpha(0.92f));
        g.fillRoundedRectangle(topHalf.getCentreX() - 4.0f, topHalf.getY() + 3.5f, 8.0f, 2.2f, 1.0f);
    }
    else
    {
        // Tilted DOWN (off)
        juce::ColourGradient topG(dimCol.darker(0.35f), topHalf.getX(), topHalf.getY(),
                                  dimCol.darker(0.12f), topHalf.getX(), topHalf.getBottom(), false);
        g.setGradientFill(topG);
        g.fillRoundedRectangle(topHalf, 1.5f);

        juce::ColourGradient botG(dimCol.brighter(0.12f), botHalf.getX(), botHalf.getY(),
                                  dimCol.darker(0.08f), botHalf.getX(), botHalf.getBottom(), false);
        g.setGradientFill(botG);
        g.fillRoundedRectangle(botHalf, 1.5f);
    }

    // Central pivot crease line
    g.setColour(juce::Colours::black.withAlpha(0.45f));
    g.drawLine(paddle.getX() + 1.0f, midY, paddle.getRight() - 1.0f, midY, 1.1f);

    if (offText_.isNotEmpty())
    {
        g.setColour(palette::silkscreenDim);
        g.setFont(juce::Font(juce::FontOptions(8.4f).withStyle("Bold")));
        g.drawText(isOn ? onText_ : offText_, bottomArea, juce::Justification::centred, false);
    }
}

// ============================================================================
// MoogWheel
// ============================================================================
MoogWheel::MoogWheel(const juce::String& label, bool springReturnBipolar)
    : label_(label), bipolar_(springReturnBipolar), value_(0.0f)
{
}

void MoogWheel::setValue(float v, bool sendCallback)
{
    const float clamped = bipolar_ ? std::clamp(v, -1.0f, 1.0f) : std::clamp(v, 0.0f, 1.0f);
    if (std::fabs(clamped - value_) > 1.0e-5f)
    {
        value_ = clamped;
        repaint();
        if (sendCallback && onValueChange)
            onValueChange(value_);
    }
}

void MoogWheel::paint(juce::Graphics& g)
{
    auto area = getLocalBounds();
    auto labelRect = area.removeFromBottom(16);

    const auto slot = area.toFloat().reduced(10.0f, 4.0f);

    // Recessed brushed dark aluminum slot
    g.setColour(juce::Colour(0xff08090B));
    g.fillRoundedRectangle(slot, 4.0f);
    g.setColour(juce::Colour(0xff3E424B));
    g.drawRoundedRectangle(slot, 4.0f, 1.2f);

    // Side calibration marks
    g.setColour(palette::silkscreenDim.withAlpha(0.7f));
    if (bipolar_)
    {
        const float cy = slot.getCentreY();
        g.drawLine(slot.getX() - 6.0f, cy, slot.getX() - 2.0f, cy, 1.4f);
        g.drawLine(slot.getRight() + 2.0f, cy, slot.getRight() + 6.0f, cy, 1.4f);
    }
    else
    {
        for (int i = 0; i <= 4; ++i)
        {
            const float ty = slot.getBottom() - (slot.getHeight() - 8.0f) * (static_cast<float>(i) / 4.0f) - 4.0f;
            g.drawLine(slot.getRight() + 2.0f, ty, slot.getRight() + 5.5f, ty, 1.0f);
        }
    }

    // 3D curved wheel drum inside slot
    const auto wheel = slot.reduced(3.5f, 4.0f);
    juce::ColourGradient drumGrad(juce::Colour(0xff101114), wheel.getX(), wheel.getY(),
                                  juce::Colour(0xff0E0F12), wheel.getX(), wheel.getBottom(), false);
    drumGrad.addColour(0.28, juce::Colour(0xff2E3138));
    drumGrad.addColour(0.50, juce::Colour(0xff3C4049));
    drumGrad.addColour(0.72, juce::Colour(0xff262930));
    g.setGradientFill(drumGrad);
    g.fillRoundedRectangle(wheel, 3.0f);

    // Animated horizontal knurled grip ribs + white center notch indicator
    const float normPos = bipolar_ ? (value_ * 0.5f + 0.5f) : value_; // 0 (bottom) .. 1 (top)
    const float notchY = wheel.getBottom() - 8.0f - normPos * (wheel.getHeight() - 16.0f);

    g.saveState();
    g.reduceClipRegion(wheel.toNearestInt());
    for (int r = -12; r <= 12; ++r)
    {
        const float ry = notchY + static_cast<float>(r) * 6.0f;
        if (ry >= wheel.getY() && ry <= wheel.getBottom())
        {
            g.setColour(juce::Colours::black.withAlpha(0.55f));
            g.drawLine(wheel.getX() + 1.5f, ry, wheel.getRight() - 1.5f, ry, 1.4f);
            g.setColour(juce::Colours::white.withAlpha(0.11f));
            g.drawLine(wheel.getX() + 1.5f, ry + 1.4f, wheel.getRight() - 1.5f, ry + 1.4f, 0.9f);
        }
    }

    // Prominent machined finger-notch bar
    g.setColour(juce::Colour(0xff0A0B0D));
    g.fillRoundedRectangle(wheel.getX() + 1.5f, notchY - 3.5f, wheel.getWidth() - 3.0f, 7.0f, 2.0f);
    g.setColour(dragging_ ? juce::Colours::white : palette::silkscreen);
    g.fillRoundedRectangle(wheel.getX() + 3.0f, notchY - 1.2f, wheel.getWidth() - 6.0f, 2.4f, 1.0f);
    g.restoreState();

    // Label below
    g.setColour(palette::silkscreen);
    g.setFont(juce::Font(juce::FontOptions(10.0f).withStyle("Bold")));
    g.drawText(label_, labelRect, juce::Justification::centred, false);
}

void MoogWheel::updateFromMouseY(float y)
{
    const float top = 10.0f;
    const float bot = static_cast<float>(getHeight() - 24);
    const float norm = std::clamp((bot - y) / std::max(1.0f, bot - top), 0.0f, 1.0f);
    const float val = bipolar_ ? (norm * 2.0f - 1.0f) : norm;
    setValue(val, true);
}

void MoogWheel::mouseDown(const juce::MouseEvent& e)
{
    dragging_ = true;
    updateFromMouseY(e.position.y);
    repaint();
}

void MoogWheel::mouseDrag(const juce::MouseEvent& e)
{
    updateFromMouseY(e.position.y);
}

void MoogWheel::mouseUp(const juce::MouseEvent&)
{
    dragging_ = false;
    if (bipolar_)
        setValue(0.0f, true); // Authentic spring-return Pitch Wheel!
    repaint();
}

void MoogWheel::mouseDoubleClick(const juce::MouseEvent&)
{
    setValue(0.0f, true);
}

// ============================================================================
// MoogScope
// ============================================================================
MoogScope::MoogScope()
{
    trace_.fill(0.0f);
}

void MoogScope::pushSamples(const float* samples, int count)
{
    sampleCount_ = std::min(count, static_cast<int>(trace_.size()));
    const bool silent = nt::isAudioSilent(samples, sampleCount_);
    for (int i = 0; i < sampleCount_; ++i)
        trace_[static_cast<size_t>(i)] = silent ? 0.0f : samples[i];
    if (silent && wasSilent_)
        return;
    wasSilent_ = silent;
    repaint();
}

void MoogScope::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat();

    // Recessed dark aluminum bezel
    g.setColour(juce::Colour(0xff07080A));
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(juce::Colour(0xff3E424A));
    g.drawRoundedRectangle(r.reduced(0.5f), 4.0f, 1.1f);

    const auto screen = r.reduced(3.0f);
    g.setColour(palette::scopeBg);
    g.fillRoundedRectangle(screen, 2.5f);

    // Subtle vintage CRT graticule
    g.setColour(palette::scopeGrid);
    const float midY = screen.getCentreY();
    g.drawLine(screen.getX(), midY, screen.getRight(), midY, 0.8f);
    for (int gx = 1; gx <= 3; ++gx)
    {
        const float x = screen.getX() + screen.getWidth() * (static_cast<float>(gx) / 4.0f);
        g.drawLine(x, screen.getY(), x, screen.getBottom(), 0.7f);
    }

    if (sampleCount_ > 4)
    {
        // Rising zero-crossing trigger for rock-steady classic analog scope trace
        int startIdx = 0;
        const int searchEnd = std::max(1, sampleCount_ / 2);
        for (int i = 1; i < searchEnd; ++i)
        {
            if (trace_[static_cast<size_t>(i - 1)] <= 0.0f && trace_[static_cast<size_t>(i)] > 0.0f)
            {
                startIdx = i;
                break;
            }
        }

        const int drawSamples = std::min(220, sampleCount_ - startIdx);
        juce::Path wave;
        for (int i = 0; i < drawSamples; ++i)
        {
            const float x = screen.getX() + 2.0f + (screen.getWidth() - 4.0f) * (static_cast<float>(i) / std::max(1.0f, static_cast<float>(drawSamples - 1)));
            const float s = std::clamp(trace_[static_cast<size_t>(startIdx + i)], -1.1f, 1.1f);
            const float y = midY - s * (screen.getHeight() * 0.42f);
            if (i == 0) wave.startNewSubPath(x, y);
            else        wave.lineTo(x, y);
        }

        // Warm phosphor glow + crisp core trace
        g.setColour(palette::scopeTrace.withAlpha(0.28f));
        g.strokePath(wave, juce::PathStrokeType(3.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(palette::scopeTrace);
        g.strokePath(wave, juce::PathStrokeType(1.45f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    // Subtle top glass specular reflection
    juce::ColourGradient glass(juce::Colours::white.withAlpha(0.08f), screen.getX(), screen.getY(),
                               juce::Colours::transparentWhite, screen.getX(), screen.getY() + screen.getHeight() * 0.45f, false);
    g.setGradientFill(glass);
    g.fillRoundedRectangle(screen, 2.5f);
}

// ============================================================================
// OverloadLed
// ============================================================================
OverloadLed::OverloadLed(const juce::String& label)
    : label_(label)
{
}

void OverloadLed::setLevel(float level)
{
    const float clamped = std::clamp(level, 0.0f, 1.0f);
    if (std::fabs(clamped - level_) > 0.01f)
    {
        level_ = clamped;
        repaint();
    }
}

void OverloadLed::paint(juce::Graphics& g)
{
    auto area = getLocalBounds();
    auto labelArea = area.removeFromBottom(14);

    const float cx = static_cast<float>(area.getCentreX());
    const float cy = static_cast<float>(area.getCentreY());
    const float r = std::min(static_cast<float>(area.getWidth()), static_cast<float>(area.getHeight())) * 0.32f;

    // Chrome bezel ring
    g.setColour(juce::Colour(0xff8E939C));
    g.fillEllipse(cx - r - 2.5f, cy - r - 2.5f, (r + 2.5f) * 2.0f, (r + 2.5f) * 2.0f);
    g.setColour(juce::Colour(0xff1A1C20));
    g.fillEllipse(cx - r - 1.0f, cy - r - 1.0f, (r + 1.0f) * 2.0f, (r + 1.0f) * 2.0f);

    // Outer ambient bloom when overdriving CP3
    if (level_ > 0.05f)
    {
        juce::ColourGradient halo(palette::overloadRed.withAlpha(0.55f * level_), cx, cy,
                                  palette::overloadRed.withAlpha(0.0f), cx + r * 2.6f, cy, true);
        g.setGradientFill(halo);
        g.fillEllipse(cx - r * 2.6f, cy - r * 2.6f, r * 5.2f, r * 5.2f);
    }

    // Jewel lens
    const auto offCol = juce::Colour(0xff421614);
    const auto ledCol = offCol.interpolatedWith(palette::overloadRed, level_);
    juce::ColourGradient lens(ledCol.brighter(0.55f * level_), cx - r * 0.3f, cy - r * 0.3f,
                              ledCol.darker(0.35f), cx + r, cy + r, true);
    g.setGradientFill(lens);
    g.fillEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f);

    // Specular glint dot
    g.setColour(juce::Colours::white.withAlpha(0.35f + 0.45f * level_));
    g.fillEllipse(cx - r * 0.48f, cy - r * 0.52f, r * 0.42f, r * 0.32f);

    // Silkscreen label
    g.setColour(palette::silkscreen);
    g.setFont(juce::Font(juce::FontOptions(9.0f).withStyle("Bold")));
    g.drawText(label_, labelArea, juce::Justification::centred, false);
}

} // namespace moogx::ui
