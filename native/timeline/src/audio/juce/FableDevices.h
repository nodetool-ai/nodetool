#pragma once

#include "Parameter.h"

#include <QJsonObject>
#include <QString>
#include <functional>
#include <string>
#include <unordered_map>
#include <vector>

// The parameter tables of the native fable instruments (bass, wavetable,
// drum) for the FableSynth device editors. Every entry maps one editor
// control to a field of the native instrument and to the payload key of its
// existing undoable edit. Pure functions over immutable tables: any thread.
namespace nt::fable {

struct DeviceParam {
    fui::ParamInfo info;
    // The current real value in the instrument JSON, with native defaults.
    std::function<double(const QJsonObject& instrument)> read;
    // The edit payload value for a real value.
    std::function<QJsonValue(double)> encode;
};

struct FableDevice {
    QString type;
    std::vector<DeviceParam> params;
    [[nodiscard]] const DeviceParam* find(const std::string& pid) const;
    [[nodiscard]] std::vector<fui::ParamInfo> catalog() const;
};

// Null for a type without a FableSynth editor.
[[nodiscard]] const FableDevice* fableDevice(const QString& type);

[[nodiscard]] std::unordered_map<std::string, float> readValues(const FableDevice& device, const QJsonObject& instrument);

struct FableEdit {
    QString action;
    QJsonObject payload;
    // The live value for TimelineModel::setDeviceOverride. Empty when the
    // parameter has no live override.
    QJsonObject preview;
};

// The undoable document edit that sets one parameter on a track.
[[nodiscard]] FableEdit fableEdit(const FableDevice& device, const QString& trackId, const QJsonObject& instrument,
                                  const DeviceParam& param, double value);

// The name of a drum pad of the instrument's kit.
[[nodiscard]] QString drumPadName(const QJsonObject& instrument, int pad);

} // namespace nt::fable
