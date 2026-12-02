// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth):
// juce/source/bass/BassEditor + bass/ui/BassPanels (BL-1), ui/WtDeviceBody +
// ui/Panels (WT-1), drum/DrumEditor + drum/ui/{PadGrid,PadStrip,DrumPanels}
// (DR-1). Each editor keeps only the sections and controls whose parameters
// the native timeline instrument implements. Dropped: preset browser, patch
// bar, standalone top bar, scope and meters, sequencer, arp, chord track,
// FX chain, mod matrix, macros, automix, agent overlay, wavetable terrain and
// table editor, MIDI keyboard, and the DR-1 synthesis layers and pattern views.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once
#include "Controls.h"
#include "LookAndFeel.h"

#include <functional>
#include <memory>
#include <vector>

namespace fui {

// One titled rack section that lays out bound controls in rows.
// Message thread only. Owns its controls.
class DevicePanel : public juce::Component {
public:
    DevicePanel(juce::String title, juce::Colour accent, ParameterSource source, juce::String hint = {});
    Knob& knob(const juce::String& id, Knob::Size size = Knob::Md);
    Stepper& stepper(const juce::String& id);
    PowerButton& toggle(const juce::String& id);
    void newRow();
    void paint(juce::Graphics&) override;
    void resized() override;
private:
    struct Cell { juce::Component* control; juce::String caption; int width, height; int row; };
    template <typename T> T& add(std::unique_ptr<T> control, const juce::String& caption, int width, int height);
    juce::String title_, hint_;
    juce::Colour accent_;
    ParameterSource source_;
    std::vector<std::unique_ptr<juce::Component>> owned_;
    std::vector<Cell> cells_;
    int row_ = 0;
};

// The base of the three device editors: the device header and the panels in
// a fixed logical size. Message thread only.
class DeviceEditor : public juce::Component {
public:
    DeviceEditor(juce::String name, juce::String model, juce::Colour accent, int width, int height);
    ~DeviceEditor() override;
    void paint(juce::Graphics&) override;
    // Every bound control in the component tree, in tree order.
    [[nodiscard]] std::vector<BoundControl*> controls();
protected:
    DevicePanel& panel(juce::String title, juce::Colour accent, ParameterSource source,
                       juce::Rectangle<int> bounds, juce::String hint = {});
    juce::Colour accent_;
    static constexpr int kHeader = 54;
private:
    juce::String name_, model_;
    DarkLNF lnf_;
    std::vector<std::unique_ptr<DevicePanel>> panels_;
};

// BL-1 over the native analog bass.
class BassEditor final : public DeviceEditor {
public:
    explicit BassEditor(ParameterSource source);
};

// WT-1 device body over the native wavetable synth.
class WavetableEditor final : public DeviceEditor {
public:
    explicit WavetableEditor(ParameterSource source);
};

// DR-1 over the native sample drum kit: a 4x4 pad grid selects the pad that
// the pad strip edits.
class DrumEditor final : public DeviceEditor {
public:
    DrumEditor(ParameterSource source, std::function<juce::String(int)> padName);
    ~DrumEditor() override;
    void selectPad(int pad);
    [[nodiscard]] int selectedPad() const { return pad_; }
    void resized() override;
private:
    void buildStrip();
    ParameterSource source_;
    std::function<juce::String(int)> padName_;
    std::vector<std::unique_ptr<juce::TextButton>> pads_;
    std::unique_ptr<DevicePanel> strip_;
    int pad_ = 0;
};

// Builds the editor of a native fable device: "bass", "wavetable" or "drum".
// Returns null for any other type.
[[nodiscard]] std::unique_ptr<DeviceEditor> createDeviceEditor(
    const juce::String& type, ParameterSource source, std::function<juce::String(int)> padName = {});

} // namespace fui
