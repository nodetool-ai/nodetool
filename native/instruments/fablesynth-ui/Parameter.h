// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/dsp/Params.h (ParamInfo) and juce/source/ui/DeviceParameterBank.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

#include <functional>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace fui {

enum class Curve { Lin, Log, Int };
enum class Kind { Float, Bool, Enum };
// Read-out format of a control value.
enum class Unit { Pct, Hz, Ms, Sec, Semi, Cents, Db, Pan, Bi, Num, Oct };

// One parameter of a native instrument: its id, display label, range in real
// units, default, response curve and kind. Enum values are option indices.
struct ParamInfo {
    std::string pid;
    std::string label;
    float min = 0.0f;
    float max = 1.0f;
    float def = 0.0f;
    Curve curve = Curve::Lin;
    Kind kind = Kind::Float;
    Unit unit = Unit::Pct;
    std::vector<std::string> options;
};

[[nodiscard]] float normToValue(const ParamInfo& d, float n);
[[nodiscard]] float valueToNorm(const ParamInfo& d, float v);

// One editor-side parameter value. It replaces juce::RangedAudioParameter,
// which requires a processor for gestures. It owns no DSP.
// Message thread only.
class Parameter {
public:
    // Receives value and gesture notifications. Listeners are non-owning and
    // must remove themselves before they are destroyed.
    class Listener {
    public:
        virtual ~Listener() = default;
        virtual void parameterValueChanged(Parameter&) = 0;
        virtual void parameterGestureChanged(Parameter&, bool /*starting*/) {}
    };

    explicit Parameter(ParamInfo info);
    Parameter(const Parameter&) = delete;
    Parameter& operator=(const Parameter&) = delete;

    [[nodiscard]] const ParamInfo& info() const { return info_; }
    [[nodiscard]] const std::string& pid() const { return info_.pid; }
    // Normalized 0..1 value.
    [[nodiscard]] float getValue() const { return norm_; }
    [[nodiscard]] float getDefaultValue() const { return valueToNorm(info_, info_.def); }
    [[nodiscard]] float real() const { return convertFrom0to1(norm_); }
    [[nodiscard]] float convertFrom0to1(float n) const;
    [[nodiscard]] float convertTo0to1(float v) const;
    // The normalized size of one step, 0 for a continuous parameter.
    [[nodiscard]] float stepNorm() const;
    [[nodiscard]] int numChoices() const { return static_cast<int>(info_.options.size()); }
    [[nodiscard]] int getIndex() const { return juce::roundToInt(real()); }
    [[nodiscard]] juce::String choiceName(int index) const;
    [[nodiscard]] bool inGesture() const { return gesture_; }

    // Sets the value without a notification (document loads).
    void setValue(float normalized);
    // Sets the value and notifies every listener.
    void setValueNotifyingHost(float normalized);
    void beginChangeGesture();
    void endChangeGesture();

    void addListener(Listener* listener) { listeners_.add(listener); }
    void removeListener(Listener* listener) { listeners_.remove(listener); }

private:
    float snap(float normalized) const;
    ParamInfo info_;
    float norm_ = 0.0f;
    bool gesture_ = false;
    juce::ListenerList<Listener> listeners_;
};

class ParameterSource;

// Editor-owned parameter backing for one device window, built from the native
// instrument's parameter table. Message thread only.
// `onValue` receives each value change with the gesture state. `onGesture`
// receives the gesture start and end. `load` changes no callback.
class DeviceParameterBank final : private Parameter::Listener {
public:
    explicit DeviceParameterBank(const std::vector<ParamInfo>& catalog);
    ~DeviceParameterBank() override;
    DeviceParameterBank(const DeviceParameterBank&) = delete;
    DeviceParameterBank& operator=(const DeviceParameterBank&) = delete;

    [[nodiscard]] ParameterSource source();
    [[nodiscard]] Parameter* parameter(const juce::String& id) const;
    [[nodiscard]] const std::vector<std::unique_ptr<Parameter>>& parameters() const { return parameters_; }

    // Real values keyed by pid. A missing pid keeps its current value.
    // Parameters in a gesture keep the value of the gesture.
    void load(const std::unordered_map<std::string, float>& values);

    std::function<void(Parameter&, bool inGesture)> onValue;
    std::function<void(Parameter&, bool starting)> onGesture;

private:
    void parameterValueChanged(Parameter&) override;
    void parameterGestureChanged(Parameter&, bool starting) override;

    std::vector<std::unique_ptr<Parameter>> parameters_;
    std::unordered_map<std::string, std::size_t> byId_;
    bool loading_ = false;
};

} // namespace fui
