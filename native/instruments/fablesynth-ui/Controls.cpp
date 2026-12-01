// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/Controls.cpp. See Controls.h for the removed features.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#include "Controls.h"
#include "Format.h"
#include <cmath>

namespace fui {

namespace {
constexpr double A0 = -135.0, A1 = 135.0; // knob sweep (degrees, 0 = up)
float clamp01(float x) { return juce::jlimit(0.0f, 1.0f, x); }
float degToRad(double d) { return static_cast<float>(d * juce::MathConstants<double>::pi / 180.0); }

// One programmatic change as a complete gesture.
void setInGesture(Parameter& p, float norm) {
    p.beginChangeGesture();
    p.setValueNotifyingHost(norm);
    p.endChangeGesture();
}
} // namespace

// ======================= Knob =======================
Knob::Knob(ParameterSource source, const juce::String& paramId, Size sz, juce::Colour ac, bool showLbl)
    : BoundControl(std::move(source), paramId), accent(ac), size(sz), showLabel(showLbl) {
    if (param_) {
        const auto& info = param_->info();
        bipolar = info.min < 0;
        midNorm = valueToNorm(info, 0.0f);
        label = juce::String(info.label).toUpperCase();
        param_->addListener(this);
    }
    setMouseCursor(juce::MouseCursor::UpDownResizeCursor);
}
Knob::~Knob() { if (param_) param_->removeListener(this); }

// Accumulate the drag in an unsnapped norm, so small deltas still move a
// stepped parameter.
void Knob::nudge(float d) {
    if (!param_) return;
    if (!dragging) dragNorm_ = param_->getValue();
    dragNorm_ = clamp01(dragNorm_ + d);
    param_->setValueNotifyingHost(dragNorm_);
}
void Knob::mouseDown(const juce::MouseEvent& e) {
    if (!e.mods.isLeftButtonDown() || !param_) return;
    param_->beginChangeGesture();
    dragging = true;
    dragNorm_ = param_->getValue();
    lastY = e.position.y;
    repaint();
}
void Knob::mouseDrag(const juce::MouseEvent& e) {
    if (!dragging) return;
    const float dy = lastY - e.position.y;
    lastY = e.position.y;
    nudge(dy * (e.mods.isShiftDown() ? 0.0008f : 0.005f));
}
void Knob::mouseUp(const juce::MouseEvent&) {
    if (!dragging) return;
    dragging = false;
    if (param_) param_->endChangeGesture();
    repaint();
}
void Knob::mouseDoubleClick(const juce::MouseEvent&) {
    if (param_) setInGesture(*param_, param_->getDefaultValue());
}
void Knob::mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& w) {
    if (!param_) return;
    float step = e.mods.isShiftDown() ? 0.005f : 0.03f;
    step = juce::jmax(step, param_->stepNorm());
    setInGesture(*param_, clamp01(param_->getValue() + (w.deltaY > 0 ? 1.0f : -1.0f) * step));
}

void Knob::paint(juce::Graphics& g) {
    const auto avail = static_cast<float>(juce::jmin(getWidth(), getHeight() - (showLabel ? 13 : 0)));
    const float dia = juce::jmin(avail, static_cast<float>(svgPx(size)));
    const float cx = static_cast<float>(getWidth()) * 0.5f, cy = dia * 0.5f + 1.0f;
    const float scale = dia / 80.0f;
    const float bodyR = 26 * scale, arcR = 33 * scale, ptrLen = 23 * scale;
    const float n = clamp01(norm());

    g.setColour(col::knobBody);
    g.fillEllipse(cx - bodyR, cy - bodyR, bodyR * 2, bodyR * 2);
    g.setColour(juce::Colours::white.withAlpha(0.10f));
    g.drawEllipse(cx - bodyR, cy - bodyR, bodyR * 2, bodyR * 2, 1.5f * scale);

    juce::Path track;
    track.addCentredArc(cx, cy, arcR, arcR, 0, degToRad(A0), degToRad(A1), true);
    g.setColour(juce::Colours::white.withAlpha(0.09f));
    g.strokePath(track, juce::PathStrokeType(5 * scale, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    const double deg = A0 + (A1 - A0) * n;
    const double from = bipolar ? A0 + (A1 - A0) * midNorm : A0;
    if (std::abs(deg - from) > 0.01) {
        juce::Path arc;
        arc.addCentredArc(cx, cy, arcR, arcR, 0, degToRad(from), degToRad(deg), true);
        g.setColour(accent.withAlpha(0.35f));
        g.strokePath(arc, juce::PathStrokeType(8 * scale, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(accent);
        g.strokePath(arc, juce::PathStrokeType(5 * scale, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    const float rad = degToRad(deg);
    const juce::Point<float> tip(cx + ptrLen * std::sin(rad), cy - ptrLen * std::cos(rad));
    g.setColour(col::ptr);
    g.drawLine({ {cx, cy}, tip }, 4 * scale);

    if (showLabel) {
        const auto labelArea = juce::Rectangle<int>(0, static_cast<int>(dia) - 1, getWidth(), 12);
        g.setFont(monoFont(8.0f));
        if (dragging && param_) {
            g.setColour(col::text);
            g.drawText(formatParam(param_->info(), param_->real()), labelArea, juce::Justification::centred);
        } else {
            g.setColour(col::textDim);
            drawSpaced(g, label, labelArea, 1.2f, juce::Justification::centred);
        }
    }
}

// ======================= Stepper =======================
Stepper::Stepper(ParameterSource source, const juce::String& paramId, juce::Colour ac)
    : BoundControl(std::move(source), paramId), accent(ac) {
    auto styleBtn = [this](juce::TextButton& b, int dir) {
        b.setColour(juce::TextButton::buttonColourId, juce::Colour(0xff11141c));
        b.setColour(juce::TextButton::textColourOffId, col::textDim);
        b.onClick = [this, dir] { step(dir); };
        addAndMakeVisible(b);
    };
    styleBtn(prev, -1);
    styleBtn(next, +1);
    if (param_) param_->addListener(this);
}
Stepper::~Stepper() { if (param_) param_->removeListener(this); }
juce::String Stepper::displayName() const {
    if (!param_) return "-";
    if (param_->info().kind == Kind::Enum) return param_->choiceName(param_->getIndex());
    return formatParam(param_->info(), param_->real());
}
void Stepper::step(int d) {
    if (!param_) return;
    const auto& info = param_->info();
    float next = param_->real() + static_cast<float>(d);
    if (info.kind == Kind::Enum) {
        // Enums wrap, as in the original.
        const int n = juce::jmax(1, param_->numChoices());
        next = static_cast<float>(((param_->getIndex() + d) % n + n) % n);
    }
    setInGesture(*param_, param_->convertTo0to1(juce::jlimit(info.min, info.max, next)));
}
void Stepper::resized() {
    auto r = getLocalBounds();
    prev.setBounds(r.removeFromLeft(18));
    next.setBounds(r.removeFromRight(18));
}
void Stepper::paint(juce::Graphics& g) {
    auto r = getLocalBounds().reduced(20, 0);
    g.setColour(juce::Colour(0xff0a0d13));
    g.fillRoundedRectangle(r.toFloat(), 4.0f);
    g.setColour(col::line);
    g.drawRoundedRectangle(r.toFloat().reduced(0.5f), 4.0f, 1.0f);
    g.setColour(accent);
    g.setFont(monoFont(10.0f));
    drawSpaced(g, displayName().toUpperCase(), r, 0.8f, juce::Justification::centred);
}

// ======================= PowerButton =======================
PowerButton::PowerButton(ParameterSource source, const juce::String& paramId, juce::Colour ac)
    : BoundControl(std::move(source), paramId), accent(ac) {
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
    if (param_) param_->addListener(this);
}
PowerButton::~PowerButton() { if (param_) param_->removeListener(this); }
void PowerButton::toggle() { if (param_) setInGesture(*param_, isOn() ? 0.0f : 1.0f); }
void PowerButton::mouseDown(const juce::MouseEvent&) { toggle(); }
void PowerButton::paint(juce::Graphics& g) {
    auto b = getLocalBounds().toFloat().withSizeKeepingCentre(15, 15);
    if (isOn()) {
        g.setColour(accent.withAlpha(0.5f));
        g.fillEllipse(b.expanded(3));
        g.setGradientFill(juce::ColourGradient(accent.brighter(0.5f), b.getCentreX(), b.getY(),
                                               accent.darker(0.4f), b.getCentreX(), b.getBottom(), false));
        g.fillEllipse(b);
        g.setColour(accent.withAlpha(0.6f));
        g.drawEllipse(b, 1.0f);
    } else {
        g.setGradientFill(juce::ColourGradient(juce::Colour(0xff2a3140), b.getCentreX(), b.getY(),
                                               juce::Colour(0xff12151d), b.getCentreX(), b.getBottom(), false));
        g.fillEllipse(b);
        g.setColour(juce::Colours::white.withAlpha(0.14f));
        g.drawEllipse(b, 1.0f);
    }
}

} // namespace fui
