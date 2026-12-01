// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/Controls.h. Kept: Knob, Stepper, PowerButton. Dropped: the
// modulation rings, source-chip drops, live modulation dot, automation trace
// and context menu (the native instruments have no mod matrix), the VSlider
// (wavetable POS with a mod ghost) and the APVTS constructors. Controls
// repaint from parameter notifications instead of the shared VisualTimer.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once
#include "ParameterSource.h"
#include "Theme.h"
#include <functional>

namespace fui {

// Common surface of every bound control, for tests and parameter audits.
// Message thread only.
class BoundControl {
public:
    virtual ~BoundControl() = default;
    [[nodiscard]] const juce::String& parameterId() const { return id_; }
    [[nodiscard]] Parameter* boundParameter() const { return param_; }
protected:
    BoundControl(ParameterSource source, const juce::String& id)
        : parameters_(std::move(source)), id_(id), param_(parameters_.parameter(id)) {}
    ParameterSource parameters_;
    juce::String id_;
    Parameter* param_ = nullptr;
};

// Rotary knob bound to one parameter. A drag is one gesture.
// Message thread only. The parameter must outlive the knob.
class Knob : public juce::Component, public BoundControl, private Parameter::Listener {
public:
    enum Size { Lg, Md, Sm, Xs };
    Knob(ParameterSource, const juce::String& paramId, Size sz, juce::Colour accent, bool showLabel = true);
    ~Knob() override;

    void paint(juce::Graphics&) override;
    void mouseDown(const juce::MouseEvent&) override;
    void mouseDrag(const juce::MouseEvent&) override;
    void mouseUp(const juce::MouseEvent&) override;
    void mouseDoubleClick(const juce::MouseEvent&) override;
    void mouseWheelMove(const juce::MouseEvent&, const juce::MouseWheelDetails&) override;

    static int svgPx(Size s) { return s == Lg ? 74 : s == Md ? 56 : s == Sm ? 44 : 34; }
    void setLabelText(const juce::String& text) { label = text; repaint(); }

private:
    void parameterValueChanged(Parameter&) override { repaint(); }
    void nudge(float deltaNorm);
    float norm() const { return param_ ? param_->getValue() : 0.0f; }

    juce::Colour accent;
    Size  size;
    bool  showLabel;
    bool  bipolar = false;
    float midNorm = 0.0f;
    juce::String label;
    bool  dragging = false;
    float lastY = 0;
    float dragNorm_ = 0;
};

// Enum or integer stepper (◂ VALUE ▸). Each click is one gesture.
// Message thread only.
class Stepper : public juce::Component, public BoundControl, private Parameter::Listener {
public:
    Stepper(ParameterSource, const juce::String& paramId, juce::Colour accent);
    ~Stepper() override;
    void paint(juce::Graphics&) override;
    void resized() override;
    void step(int d);
private:
    void parameterValueChanged(Parameter&) override { repaint(); }
    juce::String displayName() const;
    juce::Colour accent;
    juce::TextButton prev{"<"}, next{">"};
};

// Power LED toggle bound to a Bool parameter. Each click is one gesture.
// Message thread only.
class PowerButton : public juce::Component, public BoundControl, private Parameter::Listener {
public:
    PowerButton(ParameterSource, const juce::String& paramId, juce::Colour accent);
    ~PowerButton() override;
    void paint(juce::Graphics&) override;
    void mouseDown(const juce::MouseEvent&) override;
    bool isOn() const { return param_ && param_->getValue() > 0.5f; }
    void toggle();
private:
    void parameterValueChanged(Parameter&) override { repaint(); }
    juce::Colour accent;
};

} // namespace fui
