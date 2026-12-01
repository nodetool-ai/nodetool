// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/dsp/Params.cpp and juce/source/ui/DeviceParameterBank.cpp.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#include "Parameter.h"
#include "ParameterSource.h"

#include <algorithm>
#include <cmath>

namespace fui {

float normToValue(const ParamInfo& d, float n) {
    n = std::clamp(n, 0.0f, 1.0f);
    if (d.kind == Kind::Bool) return n >= 0.5f ? 1.0f : 0.0f;
    if (d.curve == Curve::Log && d.min > 0.0f) return d.min * std::pow(d.max / d.min, n);
    const float v = d.min + (d.max - d.min) * n;
    return d.curve == Curve::Int || d.kind == Kind::Enum ? std::round(v) : v;
}

float valueToNorm(const ParamInfo& d, float v) {
    if (d.max <= d.min) return 0.0f;
    v = std::clamp(v, d.min, d.max);
    if (d.curve == Curve::Log && d.min > 0.0f) return std::log(v / d.min) / std::log(d.max / d.min);
    return (v - d.min) / (d.max - d.min);
}

Parameter::Parameter(ParamInfo info) : info_(std::move(info)) {
    if (info_.kind == Kind::Bool) { info_.min = 0.0f; info_.max = 1.0f; }
    if (info_.kind == Kind::Enum) { info_.min = 0.0f; info_.max = static_cast<float>(std::max<std::size_t>(1, info_.options.size()) - 1); }
    norm_ = getDefaultValue();
}

float Parameter::convertFrom0to1(float n) const { return normToValue(info_, n); }
float Parameter::convertTo0to1(float v) const { return valueToNorm(info_, v); }

float Parameter::stepNorm() const {
    if (info_.max <= info_.min) return 0.0f;
    if (info_.kind != Kind::Float || info_.curve == Curve::Int) return 1.0f / (info_.max - info_.min);
    return 0.0f;
}

juce::String Parameter::choiceName(int index) const {
    if (index < 0 || index >= numChoices()) return "-";
    return juce::String(info_.options[static_cast<std::size_t>(index)]);
}

float Parameter::snap(float normalized) const {
    return convertTo0to1(convertFrom0to1(std::clamp(normalized, 0.0f, 1.0f)));
}

void Parameter::setValue(float normalized) { norm_ = snap(normalized); }

void Parameter::setValueNotifyingHost(float normalized) {
    const float next = snap(normalized);
    if (next == norm_) return;
    norm_ = next;
    listeners_.call([this](Listener& l) { l.parameterValueChanged(*this); });
}

void Parameter::beginChangeGesture() {
    if (gesture_) return;
    gesture_ = true;
    listeners_.call([this](Listener& l) { l.parameterGestureChanged(*this, true); });
}

void Parameter::endChangeGesture() {
    if (!gesture_) return;
    gesture_ = false;
    listeners_.call([this](Listener& l) { l.parameterGestureChanged(*this, false); });
}

DeviceParameterBank::DeviceParameterBank(const std::vector<ParamInfo>& catalog) {
    parameters_.reserve(catalog.size());
    for (const auto& info : catalog) {
        auto parameter = std::make_unique<Parameter>(info);
        parameter->addListener(this);
        byId_.emplace(info.pid, parameters_.size());
        parameters_.push_back(std::move(parameter));
    }
}

DeviceParameterBank::~DeviceParameterBank() {
    for (auto& parameter : parameters_) parameter->removeListener(this);
}

ParameterSource DeviceParameterBank::source() {
    return ParameterSource([this](const juce::String& id) { return parameter(id); });
}

Parameter* DeviceParameterBank::parameter(const juce::String& id) const {
    const auto it = byId_.find(id.toStdString());
    return it == byId_.end() ? nullptr : parameters_[it->second].get();
}

void DeviceParameterBank::load(const std::unordered_map<std::string, float>& values) {
    for (auto& parameter : parameters_) {
        if (parameter->inGesture()) continue;
        const auto found = values.find(parameter->pid());
        if (found == values.end()) continue;
        const float next = parameter->convertTo0to1(found->second);
        if (next == parameter->getValue()) continue;
        // Controls repaint from the notification. The bank ignores it.
        loading_ = true;
        parameter->setValueNotifyingHost(next);
        loading_ = false;
    }
}

void DeviceParameterBank::parameterValueChanged(Parameter& parameter) {
    if (!loading_ && onValue) onValue(parameter, parameter.inGesture());
}

void DeviceParameterBank::parameterGestureChanged(Parameter& parameter, bool starting) {
    if (onGesture) onGesture(parameter, starting);
}

} // namespace fui
