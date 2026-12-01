// GENERATED FILE — DO NOT EDIT. Tests only: every typed getter equals the old JSON read.
#pragma once

#include "TimelineSchema.h"

namespace nt::schema {

// Returns the name of the first getter of TrackGainEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackGainEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackGainEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackGainEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackGainEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackGainEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackGainEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackGainEffect::enabledOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("TrackGainEffect::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("TrackGainEffect::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of TrackEq3Effect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackEq3Effect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackEq3Effect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackEq3Effect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackEq3Effect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackEq3Effect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackEq3Effect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackEq3Effect::enabledOr"); }
    if (!(node.lowFreqOr(1234.5) == src.value(QLatin1StringView("lowFreq")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::lowFreqOr"); }
    if (!(node.lowFreqOr(-7.25) == src.value(QLatin1StringView("lowFreq")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::lowFreqOr"); }
    if (!(node.lowGainDbOr(1234.5) == src.value(QLatin1StringView("lowGainDb")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::lowGainDbOr"); }
    if (!(node.lowGainDbOr(-7.25) == src.value(QLatin1StringView("lowGainDb")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::lowGainDbOr"); }
    if (!(node.midFreqOr(1234.5) == src.value(QLatin1StringView("midFreq")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::midFreqOr"); }
    if (!(node.midFreqOr(-7.25) == src.value(QLatin1StringView("midFreq")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::midFreqOr"); }
    if (!(node.midQOr(1234.5) == src.value(QLatin1StringView("midQ")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::midQOr"); }
    if (!(node.midQOr(-7.25) == src.value(QLatin1StringView("midQ")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::midQOr"); }
    if (!(node.midGainDbOr(1234.5) == src.value(QLatin1StringView("midGainDb")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::midGainDbOr"); }
    if (!(node.midGainDbOr(-7.25) == src.value(QLatin1StringView("midGainDb")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::midGainDbOr"); }
    if (!(node.highFreqOr(1234.5) == src.value(QLatin1StringView("highFreq")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::highFreqOr"); }
    if (!(node.highFreqOr(-7.25) == src.value(QLatin1StringView("highFreq")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::highFreqOr"); }
    if (!(node.highGainDbOr(1234.5) == src.value(QLatin1StringView("highGainDb")).toDouble(1234.5))) { return QStringLiteral("TrackEq3Effect::highGainDbOr"); }
    if (!(node.highGainDbOr(-7.25) == src.value(QLatin1StringView("highGainDb")).toDouble(-7.25))) { return QStringLiteral("TrackEq3Effect::highGainDbOr"); }
    return {};
}

// Returns the name of the first getter of TrackFilterEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackFilterEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackFilterEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackFilterEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackFilterEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackFilterEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackFilterEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackFilterEffect::enabledOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackFilterEffect::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackFilterEffect::modeOr"); }
    if (!(node.frequencyOr(1234.5) == src.value(QLatin1StringView("frequency")).toDouble(1234.5))) { return QStringLiteral("TrackFilterEffect::frequencyOr"); }
    if (!(node.frequencyOr(-7.25) == src.value(QLatin1StringView("frequency")).toDouble(-7.25))) { return QStringLiteral("TrackFilterEffect::frequencyOr"); }
    if (!(node.qOr(1234.5) == src.value(QLatin1StringView("q")).toDouble(1234.5))) { return QStringLiteral("TrackFilterEffect::qOr"); }
    if (!(node.qOr(-7.25) == src.value(QLatin1StringView("q")).toDouble(-7.25))) { return QStringLiteral("TrackFilterEffect::qOr"); }
    return {};
}

// Returns the name of the first getter of TrackCompressorEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackCompressorEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackCompressorEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackCompressorEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackCompressorEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackCompressorEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackCompressorEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackCompressorEffect::enabledOr"); }
    if (!(node.thresholdDbOr(1234.5) == src.value(QLatin1StringView("thresholdDb")).toDouble(1234.5))) { return QStringLiteral("TrackCompressorEffect::thresholdDbOr"); }
    if (!(node.thresholdDbOr(-7.25) == src.value(QLatin1StringView("thresholdDb")).toDouble(-7.25))) { return QStringLiteral("TrackCompressorEffect::thresholdDbOr"); }
    if (!(node.ratioOr(1234.5) == src.value(QLatin1StringView("ratio")).toDouble(1234.5))) { return QStringLiteral("TrackCompressorEffect::ratioOr"); }
    if (!(node.ratioOr(-7.25) == src.value(QLatin1StringView("ratio")).toDouble(-7.25))) { return QStringLiteral("TrackCompressorEffect::ratioOr"); }
    if (!(node.attackMsOr(1234.5) == src.value(QLatin1StringView("attackMs")).toDouble(1234.5))) { return QStringLiteral("TrackCompressorEffect::attackMsOr"); }
    if (!(node.attackMsOr(-7.25) == src.value(QLatin1StringView("attackMs")).toDouble(-7.25))) { return QStringLiteral("TrackCompressorEffect::attackMsOr"); }
    if (!(node.releaseMsOr(1234.5) == src.value(QLatin1StringView("releaseMs")).toDouble(1234.5))) { return QStringLiteral("TrackCompressorEffect::releaseMsOr"); }
    if (!(node.releaseMsOr(-7.25) == src.value(QLatin1StringView("releaseMs")).toDouble(-7.25))) { return QStringLiteral("TrackCompressorEffect::releaseMsOr"); }
    if (!(node.kneeDbOr(1234.5) == src.value(QLatin1StringView("kneeDb")).toDouble(1234.5))) { return QStringLiteral("TrackCompressorEffect::kneeDbOr"); }
    if (!(node.kneeDbOr(-7.25) == src.value(QLatin1StringView("kneeDb")).toDouble(-7.25))) { return QStringLiteral("TrackCompressorEffect::kneeDbOr"); }
    return {};
}

// Returns the name of the first getter of TrackFableEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackFableEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackFableEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackFableEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackFableEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackFableEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackFableEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackFableEffect::enabledOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackFableEffect::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackFableEffect::kindOr"); }
    return {};
}

// Returns the name of the first getter of VstPluginRef that differs from the read of `src`, or an empty string.
inline QString checkGetters(const VstPluginRef& node, const QJsonObject& src) {
    if (!(node.uidOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("uid")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstPluginRef::uidOr"); }
    if (!(node.uidOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("uid")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstPluginRef::uidOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstPluginRef::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstPluginRef::nameOr"); }
    if (!(node.vendorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("vendor")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstPluginRef::vendorOr"); }
    if (!(node.vendorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("vendor")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstPluginRef::vendorOr"); }
    if (!(node.pathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstPluginRef::pathOr"); }
    if (!(node.pathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstPluginRef::pathOr"); }
    if (!(node.formatOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("format")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstPluginRef::formatOr"); }
    if (!(node.formatOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("format")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstPluginRef::formatOr"); }
    return {};
}

// Returns the name of the first getter of TrackVstEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackVstEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVstEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVstEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVstEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVstEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackVstEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackVstEffect::enabledOr"); }
    if (!(node.stateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVstEffect::stateOr"); }
    if (!(node.stateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVstEffect::stateOr"); }
    if (!(node.wetOr(1234.5) == src.value(QLatin1StringView("wet")).toDouble(1234.5))) { return QStringLiteral("TrackVstEffect::wetOr"); }
    if (!(node.wetOr(-7.25) == src.value(QLatin1StringView("wet")).toDouble(-7.25))) { return QStringLiteral("TrackVstEffect::wetOr"); }
    return {};
}

// Returns the name of the first getter of TrackColorCorrectionEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackColorCorrectionEffect& node, const QJsonObject& src) {
    if (!(node.exposureOr(1234.5) == src.value(QLatin1StringView("exposure")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::exposureOr"); }
    if (!(node.exposureOr(-7.25) == src.value(QLatin1StringView("exposure")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::exposureOr"); }
    if (!(node.rolloffOr(1234.5) == src.value(QLatin1StringView("rolloff")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::rolloffOr"); }
    if (!(node.rolloffOr(-7.25) == src.value(QLatin1StringView("rolloff")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::rolloffOr"); }
    if (!(node.whitesOr(1234.5) == src.value(QLatin1StringView("whites")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::whitesOr"); }
    if (!(node.whitesOr(-7.25) == src.value(QLatin1StringView("whites")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::whitesOr"); }
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackColorCorrectionEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackColorCorrectionEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackColorCorrectionEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackColorCorrectionEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackColorCorrectionEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackColorCorrectionEffect::enabledOr"); }
    if (!(node.brightnessOr(1234.5) == src.value(QLatin1StringView("brightness")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::brightnessOr"); }
    if (!(node.brightnessOr(-7.25) == src.value(QLatin1StringView("brightness")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::brightnessOr"); }
    if (!(node.contrastOr(1234.5) == src.value(QLatin1StringView("contrast")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::contrastOr"); }
    if (!(node.contrastOr(-7.25) == src.value(QLatin1StringView("contrast")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::contrastOr"); }
    if (!(node.saturationOr(1234.5) == src.value(QLatin1StringView("saturation")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::saturationOr"); }
    if (!(node.saturationOr(-7.25) == src.value(QLatin1StringView("saturation")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::saturationOr"); }
    if (!(node.hueOr(1234.5) == src.value(QLatin1StringView("hue")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::hueOr"); }
    if (!(node.hueOr(-7.25) == src.value(QLatin1StringView("hue")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::hueOr"); }
    if (!(node.temperatureOr(1234.5) == src.value(QLatin1StringView("temperature")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::temperatureOr"); }
    if (!(node.temperatureOr(-7.25) == src.value(QLatin1StringView("temperature")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::temperatureOr"); }
    if (!(node.tintOr(1234.5) == src.value(QLatin1StringView("tint")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::tintOr"); }
    if (!(node.tintOr(-7.25) == src.value(QLatin1StringView("tint")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::tintOr"); }
    if (!(node.shadowsOr(1234.5) == src.value(QLatin1StringView("shadows")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::shadowsOr"); }
    if (!(node.shadowsOr(-7.25) == src.value(QLatin1StringView("shadows")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::shadowsOr"); }
    if (!(node.highlightsOr(1234.5) == src.value(QLatin1StringView("highlights")).toDouble(1234.5))) { return QStringLiteral("TrackColorCorrectionEffect::highlightsOr"); }
    if (!(node.highlightsOr(-7.25) == src.value(QLatin1StringView("highlights")).toDouble(-7.25))) { return QStringLiteral("TrackColorCorrectionEffect::highlightsOr"); }
    return {};
}

// Returns the name of the first getter of TrackVideoBlurEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackVideoBlurEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVideoBlurEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVideoBlurEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVideoBlurEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVideoBlurEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackVideoBlurEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackVideoBlurEffect::enabledOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("TrackVideoBlurEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("TrackVideoBlurEffect::radiusOr"); }
    return {};
}

// Returns the name of the first getter of TrackSharpenEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackSharpenEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackSharpenEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackSharpenEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackSharpenEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackSharpenEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackSharpenEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackSharpenEffect::enabledOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("TrackSharpenEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("TrackSharpenEffect::amountOr"); }
    if (!(node.thresholdOr(1234.5) == src.value(QLatin1StringView("threshold")).toDouble(1234.5))) { return QStringLiteral("TrackSharpenEffect::thresholdOr"); }
    if (!(node.thresholdOr(-7.25) == src.value(QLatin1StringView("threshold")).toDouble(-7.25))) { return QStringLiteral("TrackSharpenEffect::thresholdOr"); }
    return {};
}

// Returns the name of the first getter of TrackVignetteEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackVignetteEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVignetteEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVignetteEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackVignetteEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackVignetteEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackVignetteEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackVignetteEffect::enabledOr"); }
    if (!(node.intensityOr(1234.5) == src.value(QLatin1StringView("intensity")).toDouble(1234.5))) { return QStringLiteral("TrackVignetteEffect::intensityOr"); }
    if (!(node.intensityOr(-7.25) == src.value(QLatin1StringView("intensity")).toDouble(-7.25))) { return QStringLiteral("TrackVignetteEffect::intensityOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("TrackVignetteEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("TrackVignetteEffect::radiusOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("TrackVignetteEffect::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("TrackVignetteEffect::softnessOr"); }
    if (!(node.centerXOr(1234.5) == src.value(QLatin1StringView("centerX")).toDouble(1234.5))) { return QStringLiteral("TrackVignetteEffect::centerXOr"); }
    if (!(node.centerXOr(-7.25) == src.value(QLatin1StringView("centerX")).toDouble(-7.25))) { return QStringLiteral("TrackVignetteEffect::centerXOr"); }
    if (!(node.centerYOr(1234.5) == src.value(QLatin1StringView("centerY")).toDouble(1234.5))) { return QStringLiteral("TrackVignetteEffect::centerYOr"); }
    if (!(node.centerYOr(-7.25) == src.value(QLatin1StringView("centerY")).toDouble(-7.25))) { return QStringLiteral("TrackVignetteEffect::centerYOr"); }
    if (!(node.roundnessOr(1234.5) == src.value(QLatin1StringView("roundness")).toDouble(1234.5))) { return QStringLiteral("TrackVignetteEffect::roundnessOr"); }
    if (!(node.roundnessOr(-7.25) == src.value(QLatin1StringView("roundness")).toDouble(-7.25))) { return QStringLiteral("TrackVignetteEffect::roundnessOr"); }
    return {};
}

// Returns the name of the first getter of TrackChromaKeyEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackChromaKeyEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackChromaKeyEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackChromaKeyEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackChromaKeyEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackChromaKeyEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("TrackChromaKeyEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("TrackChromaKeyEffect::enabledOr"); }
    if (!(node.keyColorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("keyColor")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackChromaKeyEffect::keyColorOr"); }
    if (!(node.keyColorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("keyColor")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackChromaKeyEffect::keyColorOr"); }
    if (!(node.toleranceOr(1234.5) == src.value(QLatin1StringView("tolerance")).toDouble(1234.5))) { return QStringLiteral("TrackChromaKeyEffect::toleranceOr"); }
    if (!(node.toleranceOr(-7.25) == src.value(QLatin1StringView("tolerance")).toDouble(-7.25))) { return QStringLiteral("TrackChromaKeyEffect::toleranceOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("TrackChromaKeyEffect::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("TrackChromaKeyEffect::softnessOr"); }
    if (!(node.spillOr(1234.5) == src.value(QLatin1StringView("spill")).toDouble(1234.5))) { return QStringLiteral("TrackChromaKeyEffect::spillOr"); }
    if (!(node.spillOr(-7.25) == src.value(QLatin1StringView("spill")).toDouble(-7.25))) { return QStringLiteral("TrackChromaKeyEffect::spillOr"); }
    return {};
}

// Returns the name of the first getter of JuceMidiInstrument that differs from the read of `src`, or an empty string.
inline QString checkGetters(const JuceMidiInstrument& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JuceMidiInstrument::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JuceMidiInstrument::typeOr"); }
    if (!(node.deviceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("device")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JuceMidiInstrument::deviceOr"); }
    if (!(node.deviceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("device")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JuceMidiInstrument::deviceOr"); }
    if (!(node.stateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JuceMidiInstrument::stateOr"); }
    if (!(node.stateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JuceMidiInstrument::stateOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("JuceMidiInstrument::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("JuceMidiInstrument::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of SamplerZone that differs from the read of `src`, or an empty string.
inline QString checkGetters(const SamplerZone& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::nameOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::assetIdOr"); }
    if (!(node.mediaPathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mediaPath")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::mediaPathOr"); }
    if (!(node.mediaPathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mediaPath")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::mediaPathOr"); }
    if (!(node.rootNoteOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("rootNote")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("SamplerZone::rootNoteOr"); }
    if (!(node.rootNoteOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("rootNote")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("SamplerZone::rootNoteOr"); }
    if (!(node.lowNoteOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("lowNote")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("SamplerZone::lowNoteOr"); }
    if (!(node.lowNoteOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("lowNote")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("SamplerZone::lowNoteOr"); }
    if (!(node.highNoteOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("highNote")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("SamplerZone::highNoteOr"); }
    if (!(node.highNoteOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("highNote")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("SamplerZone::highNoteOr"); }
    if (!(node.lowVelocityOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("lowVelocity")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("SamplerZone::lowVelocityOr"); }
    if (!(node.lowVelocityOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("lowVelocity")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("SamplerZone::lowVelocityOr"); }
    if (!(node.highVelocityOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("highVelocity")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("SamplerZone::highVelocityOr"); }
    if (!(node.highVelocityOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("highVelocity")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("SamplerZone::highVelocityOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::gainDbOr"); }
    if (!(node.panOr(1234.5) == src.value(QLatin1StringView("pan")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::panOr"); }
    if (!(node.panOr(-7.25) == src.value(QLatin1StringView("pan")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::panOr"); }
    if (!(node.tuneCentsOr(1234.5) == src.value(QLatin1StringView("tuneCents")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::tuneCentsOr"); }
    if (!(node.tuneCentsOr(-7.25) == src.value(QLatin1StringView("tuneCents")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::tuneCentsOr"); }
    if (!(node.loopModeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("loopMode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::loopModeOr"); }
    if (!(node.loopModeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("loopMode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::loopModeOr"); }
    if (!(node.loopStartOr(1234.5) == src.value(QLatin1StringView("loopStart")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::loopStartOr"); }
    if (!(node.loopStartOr(-7.25) == src.value(QLatin1StringView("loopStart")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::loopStartOr"); }
    if (!(node.loopEndOr(1234.5) == src.value(QLatin1StringView("loopEnd")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::loopEndOr"); }
    if (!(node.loopEndOr(-7.25) == src.value(QLatin1StringView("loopEnd")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::loopEndOr"); }
    if (!(node.loopCrossfadeMsOr(1234.5) == src.value(QLatin1StringView("loopCrossfadeMs")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::loopCrossfadeMsOr"); }
    if (!(node.loopCrossfadeMsOr(-7.25) == src.value(QLatin1StringView("loopCrossfadeMs")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::loopCrossfadeMsOr"); }
    if (!(node.releaseAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("releaseAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::releaseAssetIdOr"); }
    if (!(node.releaseAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("releaseAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::releaseAssetIdOr"); }
    if (!(node.releaseMediaPathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("releaseMediaPath")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerZone::releaseMediaPathOr"); }
    if (!(node.releaseMediaPathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("releaseMediaPath")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerZone::releaseMediaPathOr"); }
    if (!(node.releaseGainDbOr(1234.5) == src.value(QLatin1StringView("releaseGainDb")).toDouble(1234.5))) { return QStringLiteral("SamplerZone::releaseGainDbOr"); }
    if (!(node.releaseGainDbOr(-7.25) == src.value(QLatin1StringView("releaseGainDb")).toDouble(-7.25))) { return QStringLiteral("SamplerZone::releaseGainDbOr"); }
    return {};
}

// Returns the name of the first getter of SamplerMidiInstrument that differs from the read of `src`, or an empty string.
inline QString checkGetters(const SamplerMidiInstrument& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SamplerMidiInstrument::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SamplerMidiInstrument::typeOr"); }
    if (!(node.oneShotOr(true) == src.value(QLatin1StringView("oneShot")).toBool(true))) { return QStringLiteral("SamplerMidiInstrument::oneShotOr"); }
    if (!(node.oneShotOr(false) == src.value(QLatin1StringView("oneShot")).toBool(false))) { return QStringLiteral("SamplerMidiInstrument::oneShotOr"); }
    if (!(node.attackMsOr(1234.5) == src.value(QLatin1StringView("attackMs")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::attackMsOr"); }
    if (!(node.attackMsOr(-7.25) == src.value(QLatin1StringView("attackMs")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::attackMsOr"); }
    if (!(node.decayMsOr(1234.5) == src.value(QLatin1StringView("decayMs")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::decayMsOr"); }
    if (!(node.decayMsOr(-7.25) == src.value(QLatin1StringView("decayMs")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::decayMsOr"); }
    if (!(node.sustainOr(1234.5) == src.value(QLatin1StringView("sustain")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::sustainOr"); }
    if (!(node.sustainOr(-7.25) == src.value(QLatin1StringView("sustain")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::sustainOr"); }
    if (!(node.releaseMsOr(1234.5) == src.value(QLatin1StringView("releaseMs")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::releaseMsOr"); }
    if (!(node.releaseMsOr(-7.25) == src.value(QLatin1StringView("releaseMs")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::releaseMsOr"); }
    if (!(node.velocityCurveOr(1234.5) == src.value(QLatin1StringView("velocityCurve")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::velocityCurveOr"); }
    if (!(node.velocityCurveOr(-7.25) == src.value(QLatin1StringView("velocityCurve")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::velocityCurveOr"); }
    if (!(node.glideMsOr(1234.5) == src.value(QLatin1StringView("glideMs")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::glideMsOr"); }
    if (!(node.glideMsOr(-7.25) == src.value(QLatin1StringView("glideMs")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::glideMsOr"); }
    if (!(node.voiceLimitOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("voiceLimit")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("SamplerMidiInstrument::voiceLimitOr"); }
    if (!(node.voiceLimitOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("voiceLimit")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("SamplerMidiInstrument::voiceLimitOr"); }
    if (!(node.pitchBendRangeOr(1234.5) == src.value(QLatin1StringView("pitchBendRange")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::pitchBendRangeOr"); }
    if (!(node.pitchBendRangeOr(-7.25) == src.value(QLatin1StringView("pitchBendRange")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::pitchBendRangeOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("SamplerMidiInstrument::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("SamplerMidiInstrument::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of ModalMidiInstrument that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ModalMidiInstrument& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModalMidiInstrument::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModalMidiInstrument::typeOr"); }
    if (!(node.presetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModalMidiInstrument::presetOr"); }
    if (!(node.presetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModalMidiInstrument::presetOr"); }
    if (!(node.malletMixOr(1234.5) == src.value(QLatin1StringView("malletMix")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::malletMixOr"); }
    if (!(node.malletMixOr(-7.25) == src.value(QLatin1StringView("malletMix")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::malletMixOr"); }
    if (!(node.malletResOr(1234.5) == src.value(QLatin1StringView("malletRes")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::malletResOr"); }
    if (!(node.malletResOr(-7.25) == src.value(QLatin1StringView("malletRes")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::malletResOr"); }
    if (!(node.malletStiffOr(1234.5) == src.value(QLatin1StringView("malletStiff")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::malletStiffOr"); }
    if (!(node.malletStiffOr(-7.25) == src.value(QLatin1StringView("malletStiff")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::malletStiffOr"); }
    if (!(node.velMalletMixOr(1234.5) == src.value(QLatin1StringView("velMalletMix")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velMalletMixOr"); }
    if (!(node.velMalletMixOr(-7.25) == src.value(QLatin1StringView("velMalletMix")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velMalletMixOr"); }
    if (!(node.velMalletResOr(1234.5) == src.value(QLatin1StringView("velMalletRes")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velMalletResOr"); }
    if (!(node.velMalletResOr(-7.25) == src.value(QLatin1StringView("velMalletRes")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velMalletResOr"); }
    if (!(node.velMalletStiffOr(1234.5) == src.value(QLatin1StringView("velMalletStiff")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velMalletStiffOr"); }
    if (!(node.velMalletStiffOr(-7.25) == src.value(QLatin1StringView("velMalletStiff")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velMalletStiffOr"); }
    if (!(node.noiseOscOr(1234.5) == src.value(QLatin1StringView("noiseOsc")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseOscOr"); }
    if (!(node.noiseOscOr(-7.25) == src.value(QLatin1StringView("noiseOsc")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseOscOr"); }
    if (!(node.noiseMixOr(1234.5) == src.value(QLatin1StringView("noiseMix")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseMixOr"); }
    if (!(node.noiseMixOr(-7.25) == src.value(QLatin1StringView("noiseMix")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseMixOr"); }
    if (!(node.noiseResOr(1234.5) == src.value(QLatin1StringView("noiseRes")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseResOr"); }
    if (!(node.noiseResOr(-7.25) == src.value(QLatin1StringView("noiseRes")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseResOr"); }
    if (!(node.noiseFilterModeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("noiseFilterMode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModalMidiInstrument::noiseFilterModeOr"); }
    if (!(node.noiseFilterModeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("noiseFilterMode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModalMidiInstrument::noiseFilterModeOr"); }
    if (!(node.noiseFilterFreqOr(1234.5) == src.value(QLatin1StringView("noiseFilterFreq")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseFilterFreqOr"); }
    if (!(node.noiseFilterFreqOr(-7.25) == src.value(QLatin1StringView("noiseFilterFreq")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseFilterFreqOr"); }
    if (!(node.noiseFilterQOr(1234.5) == src.value(QLatin1StringView("noiseFilterQ")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseFilterQOr"); }
    if (!(node.noiseFilterQOr(-7.25) == src.value(QLatin1StringView("noiseFilterQ")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseFilterQOr"); }
    if (!(node.noiseAttackMsOr(1234.5) == src.value(QLatin1StringView("noiseAttackMs")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseAttackMsOr"); }
    if (!(node.noiseAttackMsOr(-7.25) == src.value(QLatin1StringView("noiseAttackMs")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseAttackMsOr"); }
    if (!(node.noiseDecayMsOr(1234.5) == src.value(QLatin1StringView("noiseDecayMs")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseDecayMsOr"); }
    if (!(node.noiseDecayMsOr(-7.25) == src.value(QLatin1StringView("noiseDecayMs")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseDecayMsOr"); }
    if (!(node.noiseSustainOr(1234.5) == src.value(QLatin1StringView("noiseSustain")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseSustainOr"); }
    if (!(node.noiseSustainOr(-7.25) == src.value(QLatin1StringView("noiseSustain")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseSustainOr"); }
    if (!(node.noiseReleaseMsOr(1234.5) == src.value(QLatin1StringView("noiseReleaseMs")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseReleaseMsOr"); }
    if (!(node.noiseReleaseMsOr(-7.25) == src.value(QLatin1StringView("noiseReleaseMs")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseReleaseMsOr"); }
    if (!(node.noiseAttackTensionOr(1234.5) == src.value(QLatin1StringView("noiseAttackTension")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseAttackTensionOr"); }
    if (!(node.noiseAttackTensionOr(-7.25) == src.value(QLatin1StringView("noiseAttackTension")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseAttackTensionOr"); }
    if (!(node.noiseDecayTensionOr(1234.5) == src.value(QLatin1StringView("noiseDecayTension")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseDecayTensionOr"); }
    if (!(node.noiseDecayTensionOr(-7.25) == src.value(QLatin1StringView("noiseDecayTension")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseDecayTensionOr"); }
    if (!(node.noiseReleaseTensionOr(1234.5) == src.value(QLatin1StringView("noiseReleaseTension")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::noiseReleaseTensionOr"); }
    if (!(node.noiseReleaseTensionOr(-7.25) == src.value(QLatin1StringView("noiseReleaseTension")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::noiseReleaseTensionOr"); }
    if (!(node.velNoiseMixOr(1234.5) == src.value(QLatin1StringView("velNoiseMix")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseMixOr"); }
    if (!(node.velNoiseMixOr(-7.25) == src.value(QLatin1StringView("velNoiseMix")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseMixOr"); }
    if (!(node.velNoiseResOr(1234.5) == src.value(QLatin1StringView("velNoiseRes")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseResOr"); }
    if (!(node.velNoiseResOr(-7.25) == src.value(QLatin1StringView("velNoiseRes")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseResOr"); }
    if (!(node.velNoiseFreqOr(1234.5) == src.value(QLatin1StringView("velNoiseFreq")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseFreqOr"); }
    if (!(node.velNoiseFreqOr(-7.25) == src.value(QLatin1StringView("velNoiseFreq")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseFreqOr"); }
    if (!(node.velNoiseQOr(1234.5) == src.value(QLatin1StringView("velNoiseQ")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseQOr"); }
    if (!(node.velNoiseQOr(-7.25) == src.value(QLatin1StringView("velNoiseQ")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseQOr"); }
    if (!(node.velNoiseAttackOr(1234.5) == src.value(QLatin1StringView("velNoiseAttack")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseAttackOr"); }
    if (!(node.velNoiseAttackOr(-7.25) == src.value(QLatin1StringView("velNoiseAttack")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseAttackOr"); }
    if (!(node.velNoiseDecayOr(1234.5) == src.value(QLatin1StringView("velNoiseDecay")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseDecayOr"); }
    if (!(node.velNoiseDecayOr(-7.25) == src.value(QLatin1StringView("velNoiseDecay")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseDecayOr"); }
    if (!(node.velNoiseSustainOr(1234.5) == src.value(QLatin1StringView("velNoiseSustain")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseSustainOr"); }
    if (!(node.velNoiseSustainOr(-7.25) == src.value(QLatin1StringView("velNoiseSustain")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseSustainOr"); }
    if (!(node.velNoiseReleaseOr(1234.5) == src.value(QLatin1StringView("velNoiseRelease")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velNoiseReleaseOr"); }
    if (!(node.velNoiseReleaseOr(-7.25) == src.value(QLatin1StringView("velNoiseRelease")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velNoiseReleaseOr"); }
    if (!(node.aOnOr(true) == src.value(QLatin1StringView("aOn")).toBool(true))) { return QStringLiteral("ModalMidiInstrument::aOnOr"); }
    if (!(node.aOnOr(false) == src.value(QLatin1StringView("aOn")).toBool(false))) { return QStringLiteral("ModalMidiInstrument::aOnOr"); }
    if (!(node.aModelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("aModel")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModalMidiInstrument::aModelOr"); }
    if (!(node.aModelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("aModel")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModalMidiInstrument::aModelOr"); }
    if (!(node.aPartialsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("aPartials")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ModalMidiInstrument::aPartialsOr"); }
    if (!(node.aPartialsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("aPartials")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ModalMidiInstrument::aPartialsOr"); }
    if (!(node.aDecayOr(1234.5) == src.value(QLatin1StringView("aDecay")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aDecayOr"); }
    if (!(node.aDecayOr(-7.25) == src.value(QLatin1StringView("aDecay")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aDecayOr"); }
    if (!(node.aDampOr(1234.5) == src.value(QLatin1StringView("aDamp")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aDampOr"); }
    if (!(node.aDampOr(-7.25) == src.value(QLatin1StringView("aDamp")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aDampOr"); }
    if (!(node.aToneOr(1234.5) == src.value(QLatin1StringView("aTone")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aToneOr"); }
    if (!(node.aToneOr(-7.25) == src.value(QLatin1StringView("aTone")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aToneOr"); }
    if (!(node.aHitOr(1234.5) == src.value(QLatin1StringView("aHit")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aHitOr"); }
    if (!(node.aHitOr(-7.25) == src.value(QLatin1StringView("aHit")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aHitOr"); }
    if (!(node.aReleaseOr(1234.5) == src.value(QLatin1StringView("aRelease")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aReleaseOr"); }
    if (!(node.aReleaseOr(-7.25) == src.value(QLatin1StringView("aRelease")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aReleaseOr"); }
    if (!(node.aInharmOr(1234.5) == src.value(QLatin1StringView("aInharm")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aInharmOr"); }
    if (!(node.aInharmOr(-7.25) == src.value(QLatin1StringView("aInharm")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aInharmOr"); }
    if (!(node.aRatioOr(1234.5) == src.value(QLatin1StringView("aRatio")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aRatioOr"); }
    if (!(node.aRatioOr(-7.25) == src.value(QLatin1StringView("aRatio")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aRatioOr"); }
    if (!(node.aCutOr(1234.5) == src.value(QLatin1StringView("aCut")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aCutOr"); }
    if (!(node.aCutOr(-7.25) == src.value(QLatin1StringView("aCut")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aCutOr"); }
    if (!(node.aRadiusOr(1234.5) == src.value(QLatin1StringView("aRadius")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aRadiusOr"); }
    if (!(node.aRadiusOr(-7.25) == src.value(QLatin1StringView("aRadius")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aRadiusOr"); }
    if (!(node.aCoarseOr(1234.5) == src.value(QLatin1StringView("aCoarse")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aCoarseOr"); }
    if (!(node.aCoarseOr(-7.25) == src.value(QLatin1StringView("aCoarse")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aCoarseOr"); }
    if (!(node.aFineOr(1234.5) == src.value(QLatin1StringView("aFine")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::aFineOr"); }
    if (!(node.aFineOr(-7.25) == src.value(QLatin1StringView("aFine")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::aFineOr"); }
    if (!(node.velADecayOr(1234.5) == src.value(QLatin1StringView("velADecay")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velADecayOr"); }
    if (!(node.velADecayOr(-7.25) == src.value(QLatin1StringView("velADecay")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velADecayOr"); }
    if (!(node.velAHitOr(1234.5) == src.value(QLatin1StringView("velAHit")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velAHitOr"); }
    if (!(node.velAHitOr(-7.25) == src.value(QLatin1StringView("velAHit")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velAHitOr"); }
    if (!(node.velAInharmOr(1234.5) == src.value(QLatin1StringView("velAInharm")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velAInharmOr"); }
    if (!(node.velAInharmOr(-7.25) == src.value(QLatin1StringView("velAInharm")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velAInharmOr"); }
    if (!(node.velADampOr(1234.5) == src.value(QLatin1StringView("velADamp")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velADampOr"); }
    if (!(node.velADampOr(-7.25) == src.value(QLatin1StringView("velADamp")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velADampOr"); }
    if (!(node.velAToneOr(1234.5) == src.value(QLatin1StringView("velATone")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velAToneOr"); }
    if (!(node.velAToneOr(-7.25) == src.value(QLatin1StringView("velATone")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velAToneOr"); }
    if (!(node.bOnOr(true) == src.value(QLatin1StringView("bOn")).toBool(true))) { return QStringLiteral("ModalMidiInstrument::bOnOr"); }
    if (!(node.bOnOr(false) == src.value(QLatin1StringView("bOn")).toBool(false))) { return QStringLiteral("ModalMidiInstrument::bOnOr"); }
    if (!(node.bModelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("bModel")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModalMidiInstrument::bModelOr"); }
    if (!(node.bModelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("bModel")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModalMidiInstrument::bModelOr"); }
    if (!(node.bPartialsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("bPartials")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ModalMidiInstrument::bPartialsOr"); }
    if (!(node.bPartialsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("bPartials")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ModalMidiInstrument::bPartialsOr"); }
    if (!(node.bDecayOr(1234.5) == src.value(QLatin1StringView("bDecay")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bDecayOr"); }
    if (!(node.bDecayOr(-7.25) == src.value(QLatin1StringView("bDecay")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bDecayOr"); }
    if (!(node.bDampOr(1234.5) == src.value(QLatin1StringView("bDamp")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bDampOr"); }
    if (!(node.bDampOr(-7.25) == src.value(QLatin1StringView("bDamp")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bDampOr"); }
    if (!(node.bToneOr(1234.5) == src.value(QLatin1StringView("bTone")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bToneOr"); }
    if (!(node.bToneOr(-7.25) == src.value(QLatin1StringView("bTone")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bToneOr"); }
    if (!(node.bHitOr(1234.5) == src.value(QLatin1StringView("bHit")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bHitOr"); }
    if (!(node.bHitOr(-7.25) == src.value(QLatin1StringView("bHit")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bHitOr"); }
    if (!(node.bReleaseOr(1234.5) == src.value(QLatin1StringView("bRelease")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bReleaseOr"); }
    if (!(node.bReleaseOr(-7.25) == src.value(QLatin1StringView("bRelease")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bReleaseOr"); }
    if (!(node.bInharmOr(1234.5) == src.value(QLatin1StringView("bInharm")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bInharmOr"); }
    if (!(node.bInharmOr(-7.25) == src.value(QLatin1StringView("bInharm")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bInharmOr"); }
    if (!(node.bRatioOr(1234.5) == src.value(QLatin1StringView("bRatio")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bRatioOr"); }
    if (!(node.bRatioOr(-7.25) == src.value(QLatin1StringView("bRatio")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bRatioOr"); }
    if (!(node.bCutOr(1234.5) == src.value(QLatin1StringView("bCut")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bCutOr"); }
    if (!(node.bCutOr(-7.25) == src.value(QLatin1StringView("bCut")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bCutOr"); }
    if (!(node.bRadiusOr(1234.5) == src.value(QLatin1StringView("bRadius")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bRadiusOr"); }
    if (!(node.bRadiusOr(-7.25) == src.value(QLatin1StringView("bRadius")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bRadiusOr"); }
    if (!(node.bCoarseOr(1234.5) == src.value(QLatin1StringView("bCoarse")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bCoarseOr"); }
    if (!(node.bCoarseOr(-7.25) == src.value(QLatin1StringView("bCoarse")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bCoarseOr"); }
    if (!(node.bFineOr(1234.5) == src.value(QLatin1StringView("bFine")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::bFineOr"); }
    if (!(node.bFineOr(-7.25) == src.value(QLatin1StringView("bFine")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::bFineOr"); }
    if (!(node.velBDecayOr(1234.5) == src.value(QLatin1StringView("velBDecay")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velBDecayOr"); }
    if (!(node.velBDecayOr(-7.25) == src.value(QLatin1StringView("velBDecay")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velBDecayOr"); }
    if (!(node.velBHitOr(1234.5) == src.value(QLatin1StringView("velBHit")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velBHitOr"); }
    if (!(node.velBHitOr(-7.25) == src.value(QLatin1StringView("velBHit")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velBHitOr"); }
    if (!(node.velBInharmOr(1234.5) == src.value(QLatin1StringView("velBInharm")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velBInharmOr"); }
    if (!(node.velBInharmOr(-7.25) == src.value(QLatin1StringView("velBInharm")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velBInharmOr"); }
    if (!(node.velBDampOr(1234.5) == src.value(QLatin1StringView("velBDamp")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velBDampOr"); }
    if (!(node.velBDampOr(-7.25) == src.value(QLatin1StringView("velBDamp")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velBDampOr"); }
    if (!(node.velBToneOr(1234.5) == src.value(QLatin1StringView("velBTone")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::velBToneOr"); }
    if (!(node.velBToneOr(-7.25) == src.value(QLatin1StringView("velBTone")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::velBToneOr"); }
    if (!(node.couplingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("coupling")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModalMidiInstrument::couplingOr"); }
    if (!(node.couplingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("coupling")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModalMidiInstrument::couplingOr"); }
    if (!(node.abMixOr(1234.5) == src.value(QLatin1StringView("abMix")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::abMixOr"); }
    if (!(node.abMixOr(-7.25) == src.value(QLatin1StringView("abMix")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::abMixOr"); }
    if (!(node.abSplitOr(1234.5) == src.value(QLatin1StringView("abSplit")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::abSplitOr"); }
    if (!(node.abSplitOr(-7.25) == src.value(QLatin1StringView("abSplit")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::abSplitOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("ModalMidiInstrument::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("ModalMidiInstrument::gainDbOr"); }
    if (!(node.pitchBendRangeOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("pitchBendRange")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ModalMidiInstrument::pitchBendRangeOr"); }
    if (!(node.pitchBendRangeOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("pitchBendRange")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ModalMidiInstrument::pitchBendRangeOr"); }
    if (!(node.stereoizerOr(true) == src.value(QLatin1StringView("stereoizer")).toBool(true))) { return QStringLiteral("ModalMidiInstrument::stereoizerOr"); }
    if (!(node.stereoizerOr(false) == src.value(QLatin1StringView("stereoizer")).toBool(false))) { return QStringLiteral("ModalMidiInstrument::stereoizerOr"); }
    if (!(node.polyphonyOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("polyphony")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ModalMidiInstrument::polyphonyOr"); }
    if (!(node.polyphonyOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("polyphony")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ModalMidiInstrument::polyphonyOr"); }
    if (!(node.reuseVoicesOr(true) == src.value(QLatin1StringView("reuseVoices")).toBool(true))) { return QStringLiteral("ModalMidiInstrument::reuseVoicesOr"); }
    if (!(node.reuseVoicesOr(false) == src.value(QLatin1StringView("reuseVoices")).toBool(false))) { return QStringLiteral("ModalMidiInstrument::reuseVoicesOr"); }
    if (!(node.fadeoutRepeatsOr(true) == src.value(QLatin1StringView("fadeoutRepeats")).toBool(true))) { return QStringLiteral("ModalMidiInstrument::fadeoutRepeatsOr"); }
    if (!(node.fadeoutRepeatsOr(false) == src.value(QLatin1StringView("fadeoutRepeats")).toBool(false))) { return QStringLiteral("ModalMidiInstrument::fadeoutRepeatsOr"); }
    return {};
}

// Returns the name of the first getter of VstMidiInstrument that differs from the read of `src`, or an empty string.
inline QString checkGetters(const VstMidiInstrument& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstMidiInstrument::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstMidiInstrument::typeOr"); }
    if (!(node.stateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("VstMidiInstrument::stateOr"); }
    if (!(node.stateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("VstMidiInstrument::stateOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("VstMidiInstrument::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("VstMidiInstrument::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of MidiInstrumentSubtractive that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiInstrumentSubtractive& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentSubtractive::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentSubtractive::typeOr"); }
    if (!(node.waveformOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("waveform")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentSubtractive::waveformOr"); }
    if (!(node.waveformOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("waveform")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentSubtractive::waveformOr"); }
    if (!(node.attackMsOr(1234.5) == src.value(QLatin1StringView("attackMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::attackMsOr"); }
    if (!(node.attackMsOr(-7.25) == src.value(QLatin1StringView("attackMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::attackMsOr"); }
    if (!(node.decayMsOr(1234.5) == src.value(QLatin1StringView("decayMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::decayMsOr"); }
    if (!(node.decayMsOr(-7.25) == src.value(QLatin1StringView("decayMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::decayMsOr"); }
    if (!(node.sustainOr(1234.5) == src.value(QLatin1StringView("sustain")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::sustainOr"); }
    if (!(node.sustainOr(-7.25) == src.value(QLatin1StringView("sustain")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::sustainOr"); }
    if (!(node.releaseMsOr(1234.5) == src.value(QLatin1StringView("releaseMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::releaseMsOr"); }
    if (!(node.releaseMsOr(-7.25) == src.value(QLatin1StringView("releaseMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::releaseMsOr"); }
    if (!(node.cutoffHzOr(1234.5) == src.value(QLatin1StringView("cutoffHz")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::cutoffHzOr"); }
    if (!(node.cutoffHzOr(-7.25) == src.value(QLatin1StringView("cutoffHz")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::cutoffHzOr"); }
    if (!(node.resonanceOr(1234.5) == src.value(QLatin1StringView("resonance")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::resonanceOr"); }
    if (!(node.resonanceOr(-7.25) == src.value(QLatin1StringView("resonance")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::resonanceOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentSubtractive::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentSubtractive::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of MidiInstrumentWavetableLfo that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiInstrumentWavetableLfo& node, const QJsonObject& src) {
    if (!(node.shapeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("shape")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentWavetableLfo::shapeOr"); }
    if (!(node.shapeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("shape")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentWavetableLfo::shapeOr"); }
    if (!(node.rateHzOr(1234.5) == src.value(QLatin1StringView("rateHz")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetableLfo::rateHzOr"); }
    if (!(node.rateHzOr(-7.25) == src.value(QLatin1StringView("rateHz")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetableLfo::rateHzOr"); }
    if (!(node.tempoSyncOr(true) == src.value(QLatin1StringView("tempoSync")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetableLfo::tempoSyncOr"); }
    if (!(node.tempoSyncOr(false) == src.value(QLatin1StringView("tempoSync")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetableLfo::tempoSyncOr"); }
    if (!(node.syncDivOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("syncDiv")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiInstrumentWavetableLfo::syncDivOr"); }
    if (!(node.syncDivOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("syncDiv")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiInstrumentWavetableLfo::syncDivOr"); }
    if (!(node.riseSecOr(1234.5) == src.value(QLatin1StringView("riseSec")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetableLfo::riseSecOr"); }
    if (!(node.riseSecOr(-7.25) == src.value(QLatin1StringView("riseSec")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetableLfo::riseSecOr"); }
    if (!(node.phaseOr(1234.5) == src.value(QLatin1StringView("phase")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetableLfo::phaseOr"); }
    if (!(node.phaseOr(-7.25) == src.value(QLatin1StringView("phase")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetableLfo::phaseOr"); }
    if (!(node.retrigOr(true) == src.value(QLatin1StringView("retrig")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetableLfo::retrigOr"); }
    if (!(node.retrigOr(false) == src.value(QLatin1StringView("retrig")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetableLfo::retrigOr"); }
    if (!(node.toPitchOr(1234.5) == src.value(QLatin1StringView("toPitch")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetableLfo::toPitchOr"); }
    if (!(node.toPitchOr(-7.25) == src.value(QLatin1StringView("toPitch")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetableLfo::toPitchOr"); }
    if (!(node.toPosOr(1234.5) == src.value(QLatin1StringView("toPos")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetableLfo::toPosOr"); }
    if (!(node.toPosOr(-7.25) == src.value(QLatin1StringView("toPos")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetableLfo::toPosOr"); }
    if (!(node.toCutoffOr(1234.5) == src.value(QLatin1StringView("toCutoff")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetableLfo::toCutoffOr"); }
    if (!(node.toCutoffOr(-7.25) == src.value(QLatin1StringView("toCutoff")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetableLfo::toCutoffOr"); }
    return {};
}

// Returns the name of the first getter of WavetableOscillator that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WavetableOscillator& node, const QJsonObject& src) {
    if (!(node.onOr(true) == src.value(QLatin1StringView("on")).toBool(true))) { return QStringLiteral("WavetableOscillator::onOr"); }
    if (!(node.onOr(false) == src.value(QLatin1StringView("on")).toBool(false))) { return QStringLiteral("WavetableOscillator::onOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("WavetableOscillator::octaveOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("WavetableOscillator::octaveOr"); }
    if (!(node.spreadOr(1234.5) == src.value(QLatin1StringView("spread")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::spreadOr"); }
    if (!(node.spreadOr(-7.25) == src.value(QLatin1StringView("spread")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::spreadOr"); }
    if (!(node.blendOr(1234.5) == src.value(QLatin1StringView("blend")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::blendOr"); }
    if (!(node.blendOr(-7.25) == src.value(QLatin1StringView("blend")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::blendOr"); }
    if (!(node.panOr(1234.5) == src.value(QLatin1StringView("pan")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::panOr"); }
    if (!(node.panOr(-7.25) == src.value(QLatin1StringView("pan")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::panOr"); }
    if (!(node.tableOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("table")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WavetableOscillator::tableOr"); }
    if (!(node.tableOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("table")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WavetableOscillator::tableOr"); }
    if (!(node.positionOr(1234.5) == src.value(QLatin1StringView("position")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::positionOr"); }
    if (!(node.positionOr(-7.25) == src.value(QLatin1StringView("position")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::positionOr"); }
    if (!(node.semitonesOr(1234.5) == src.value(QLatin1StringView("semitones")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::semitonesOr"); }
    if (!(node.semitonesOr(-7.25) == src.value(QLatin1StringView("semitones")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::semitonesOr"); }
    if (!(node.fineOr(1234.5) == src.value(QLatin1StringView("fine")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::fineOr"); }
    if (!(node.fineOr(-7.25) == src.value(QLatin1StringView("fine")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::fineOr"); }
    if (!(node.levelOr(1234.5) == src.value(QLatin1StringView("level")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::levelOr"); }
    if (!(node.levelOr(-7.25) == src.value(QLatin1StringView("level")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::levelOr"); }
    if (!(node.unisonOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("unison")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("WavetableOscillator::unisonOr"); }
    if (!(node.unisonOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("unison")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("WavetableOscillator::unisonOr"); }
    if (!(node.detuneOr(1234.5) == src.value(QLatin1StringView("detune")).toDouble(1234.5))) { return QStringLiteral("WavetableOscillator::detuneOr"); }
    if (!(node.detuneOr(-7.25) == src.value(QLatin1StringView("detune")).toDouble(-7.25))) { return QStringLiteral("WavetableOscillator::detuneOr"); }
    return {};
}

// Returns the name of the first getter of MidiEnvelope that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiEnvelope& node, const QJsonObject& src) {
    if (!(node.attackMsOr(1234.5) == src.value(QLatin1StringView("attackMs")).toDouble(1234.5))) { return QStringLiteral("MidiEnvelope::attackMsOr"); }
    if (!(node.attackMsOr(-7.25) == src.value(QLatin1StringView("attackMs")).toDouble(-7.25))) { return QStringLiteral("MidiEnvelope::attackMsOr"); }
    if (!(node.decayMsOr(1234.5) == src.value(QLatin1StringView("decayMs")).toDouble(1234.5))) { return QStringLiteral("MidiEnvelope::decayMsOr"); }
    if (!(node.decayMsOr(-7.25) == src.value(QLatin1StringView("decayMs")).toDouble(-7.25))) { return QStringLiteral("MidiEnvelope::decayMsOr"); }
    if (!(node.sustainOr(1234.5) == src.value(QLatin1StringView("sustain")).toDouble(1234.5))) { return QStringLiteral("MidiEnvelope::sustainOr"); }
    if (!(node.sustainOr(-7.25) == src.value(QLatin1StringView("sustain")).toDouble(-7.25))) { return QStringLiteral("MidiEnvelope::sustainOr"); }
    if (!(node.releaseMsOr(1234.5) == src.value(QLatin1StringView("releaseMs")).toDouble(1234.5))) { return QStringLiteral("MidiEnvelope::releaseMsOr"); }
    if (!(node.releaseMsOr(-7.25) == src.value(QLatin1StringView("releaseMs")).toDouble(-7.25))) { return QStringLiteral("MidiEnvelope::releaseMsOr"); }
    return {};
}

// Returns the name of the first getter of MidiInstrumentWavetable that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiInstrumentWavetable& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentWavetable::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentWavetable::typeOr"); }
    if (!(node.presetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentWavetable::presetOr"); }
    if (!(node.presetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentWavetable::presetOr"); }
    if (!(node.subOnOr(true) == src.value(QLatin1StringView("subOn")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetable::subOnOr"); }
    if (!(node.subOnOr(false) == src.value(QLatin1StringView("subOn")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetable::subOnOr"); }
    if (!(node.subShapeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("subShape")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentWavetable::subShapeOr"); }
    if (!(node.subShapeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("subShape")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentWavetable::subShapeOr"); }
    if (!(node.noiseOnOr(true) == src.value(QLatin1StringView("noiseOn")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetable::noiseOnOr"); }
    if (!(node.noiseOnOr(false) == src.value(QLatin1StringView("noiseOn")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetable::noiseOnOr"); }
    if (!(node.noiseTypeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("noiseType")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentWavetable::noiseTypeOr"); }
    if (!(node.noiseTypeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("noiseType")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentWavetable::noiseTypeOr"); }
    if (!(node.filterOnOr(true) == src.value(QLatin1StringView("filterOn")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetable::filterOnOr"); }
    if (!(node.filterOnOr(false) == src.value(QLatin1StringView("filterOn")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetable::filterOnOr"); }
    if (!(node.velToAmpOr(1234.5) == src.value(QLatin1StringView("velToAmp")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::velToAmpOr"); }
    if (!(node.velToAmpOr(-7.25) == src.value(QLatin1StringView("velToAmp")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::velToAmpOr"); }
    if (!(node.velToCutoffOr(1234.5) == src.value(QLatin1StringView("velToCutoff")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::velToCutoffOr"); }
    if (!(node.velToCutoffOr(-7.25) == src.value(QLatin1StringView("velToCutoff")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::velToCutoffOr"); }
    if (!(node.monoOr(true) == src.value(QLatin1StringView("mono")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetable::monoOr"); }
    if (!(node.monoOr(false) == src.value(QLatin1StringView("mono")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetable::monoOr"); }
    if (!(node.legatoOr(true) == src.value(QLatin1StringView("legato")).toBool(true))) { return QStringLiteral("MidiInstrumentWavetable::legatoOr"); }
    if (!(node.legatoOr(false) == src.value(QLatin1StringView("legato")).toBool(false))) { return QStringLiteral("MidiInstrumentWavetable::legatoOr"); }
    if (!(node.glideMsOr(1234.5) == src.value(QLatin1StringView("glideMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::glideMsOr"); }
    if (!(node.glideMsOr(-7.25) == src.value(QLatin1StringView("glideMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::glideMsOr"); }
    if (!(node.pitchBendRangeOr(1234.5) == src.value(QLatin1StringView("pitchBendRange")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::pitchBendRangeOr"); }
    if (!(node.pitchBendRangeOr(-7.25) == src.value(QLatin1StringView("pitchBendRange")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::pitchBendRangeOr"); }
    if (!(node.modWheelOr(1234.5) == src.value(QLatin1StringView("modWheel")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::modWheelOr"); }
    if (!(node.modWheelOr(-7.25) == src.value(QLatin1StringView("modWheel")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::modWheelOr"); }
    if (!(node.masterVolumeOr(1234.5) == src.value(QLatin1StringView("masterVolume")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::masterVolumeOr"); }
    if (!(node.masterVolumeOr(-7.25) == src.value(QLatin1StringView("masterVolume")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::masterVolumeOr"); }
    if (!(node.subLevelOr(1234.5) == src.value(QLatin1StringView("subLevel")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::subLevelOr"); }
    if (!(node.subLevelOr(-7.25) == src.value(QLatin1StringView("subLevel")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::subLevelOr"); }
    if (!(node.subOctaveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("subOctave")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiInstrumentWavetable::subOctaveOr"); }
    if (!(node.subOctaveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("subOctave")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiInstrumentWavetable::subOctaveOr"); }
    if (!(node.noiseLevelOr(1234.5) == src.value(QLatin1StringView("noiseLevel")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::noiseLevelOr"); }
    if (!(node.noiseLevelOr(-7.25) == src.value(QLatin1StringView("noiseLevel")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::noiseLevelOr"); }
    if (!(node.filterTypeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("filterType")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentWavetable::filterTypeOr"); }
    if (!(node.filterTypeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("filterType")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentWavetable::filterTypeOr"); }
    if (!(node.cutoffHzOr(1234.5) == src.value(QLatin1StringView("cutoffHz")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::cutoffHzOr"); }
    if (!(node.cutoffHzOr(-7.25) == src.value(QLatin1StringView("cutoffHz")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::cutoffHzOr"); }
    if (!(node.resonanceOr(1234.5) == src.value(QLatin1StringView("resonance")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::resonanceOr"); }
    if (!(node.resonanceOr(-7.25) == src.value(QLatin1StringView("resonance")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::resonanceOr"); }
    if (!(node.driveOr(1234.5) == src.value(QLatin1StringView("drive")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::driveOr"); }
    if (!(node.driveOr(-7.25) == src.value(QLatin1StringView("drive")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::driveOr"); }
    if (!(node.filterEnvAmountOr(1234.5) == src.value(QLatin1StringView("filterEnvAmount")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::filterEnvAmountOr"); }
    if (!(node.filterEnvAmountOr(-7.25) == src.value(QLatin1StringView("filterEnvAmount")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::filterEnvAmountOr"); }
    if (!(node.keyTrackOr(1234.5) == src.value(QLatin1StringView("keyTrack")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::keyTrackOr"); }
    if (!(node.keyTrackOr(-7.25) == src.value(QLatin1StringView("keyTrack")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::keyTrackOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentWavetable::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentWavetable::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of MidiInstrumentBass that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiInstrumentBass& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentBass::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentBass::typeOr"); }
    if (!(node.presetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentBass::presetOr"); }
    if (!(node.presetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentBass::presetOr"); }
    if (!(node.waveformOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("waveform")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentBass::waveformOr"); }
    if (!(node.waveformOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("waveform")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentBass::waveformOr"); }
    if (!(node.pulseWidthOr(1234.5) == src.value(QLatin1StringView("pulseWidth")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::pulseWidthOr"); }
    if (!(node.pulseWidthOr(-7.25) == src.value(QLatin1StringView("pulseWidth")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::pulseWidthOr"); }
    if (!(node.fineOr(1234.5) == src.value(QLatin1StringView("fine")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::fineOr"); }
    if (!(node.fineOr(-7.25) == src.value(QLatin1StringView("fine")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::fineOr"); }
    if (!(node.oscLevelOr(1234.5) == src.value(QLatin1StringView("oscLevel")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::oscLevelOr"); }
    if (!(node.oscLevelOr(-7.25) == src.value(QLatin1StringView("oscLevel")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::oscLevelOr"); }
    if (!(node.hardSyncOr(true) == src.value(QLatin1StringView("hardSync")).toBool(true))) { return QStringLiteral("MidiInstrumentBass::hardSyncOr"); }
    if (!(node.hardSyncOr(false) == src.value(QLatin1StringView("hardSync")).toBool(false))) { return QStringLiteral("MidiInstrumentBass::hardSyncOr"); }
    if (!(node.syncSemitonesOr(1234.5) == src.value(QLatin1StringView("syncSemitones")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::syncSemitonesOr"); }
    if (!(node.syncSemitonesOr(-7.25) == src.value(QLatin1StringView("syncSemitones")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::syncSemitonesOr"); }
    if (!(node.analogDriftOr(1234.5) == src.value(QLatin1StringView("analogDrift")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::analogDriftOr"); }
    if (!(node.analogDriftOr(-7.25) == src.value(QLatin1StringView("analogDrift")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::analogDriftOr"); }
    if (!(node.filterSustainOr(1234.5) == src.value(QLatin1StringView("filterSustain")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::filterSustainOr"); }
    if (!(node.filterSustainOr(-7.25) == src.value(QLatin1StringView("filterSustain")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::filterSustainOr"); }
    if (!(node.filterReleaseMsOr(1234.5) == src.value(QLatin1StringView("filterReleaseMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::filterReleaseMsOr"); }
    if (!(node.filterReleaseMsOr(-7.25) == src.value(QLatin1StringView("filterReleaseMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::filterReleaseMsOr"); }
    if (!(node.retriggerOr(true) == src.value(QLatin1StringView("retrigger")).toBool(true))) { return QStringLiteral("MidiInstrumentBass::retriggerOr"); }
    if (!(node.retriggerOr(false) == src.value(QLatin1StringView("retrigger")).toBool(false))) { return QStringLiteral("MidiInstrumentBass::retriggerOr"); }
    if (!(node.saturationOr(1234.5) == src.value(QLatin1StringView("saturation")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::saturationOr"); }
    if (!(node.saturationOr(-7.25) == src.value(QLatin1StringView("saturation")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::saturationOr"); }
    if (!(node.tableOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("table")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentBass::tableOr"); }
    if (!(node.tableOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("table")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentBass::tableOr"); }
    if (!(node.positionOr(1234.5) == src.value(QLatin1StringView("position")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::positionOr"); }
    if (!(node.positionOr(-7.25) == src.value(QLatin1StringView("position")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::positionOr"); }
    if (!(node.semitonesOr(1234.5) == src.value(QLatin1StringView("semitones")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::semitonesOr"); }
    if (!(node.semitonesOr(-7.25) == src.value(QLatin1StringView("semitones")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::semitonesOr"); }
    if (!(node.subShapeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("subShape")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentBass::subShapeOr"); }
    if (!(node.subShapeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("subShape")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentBass::subShapeOr"); }
    if (!(node.subOctaveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("subOctave")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiInstrumentBass::subOctaveOr"); }
    if (!(node.subOctaveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("subOctave")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiInstrumentBass::subOctaveOr"); }
    if (!(node.subLevelOr(1234.5) == src.value(QLatin1StringView("subLevel")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::subLevelOr"); }
    if (!(node.subLevelOr(-7.25) == src.value(QLatin1StringView("subLevel")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::subLevelOr"); }
    if (!(node.filterTypeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("filterType")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentBass::filterTypeOr"); }
    if (!(node.filterTypeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("filterType")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentBass::filterTypeOr"); }
    if (!(node.cutoffHzOr(1234.5) == src.value(QLatin1StringView("cutoffHz")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::cutoffHzOr"); }
    if (!(node.cutoffHzOr(-7.25) == src.value(QLatin1StringView("cutoffHz")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::cutoffHzOr"); }
    if (!(node.resonanceOr(1234.5) == src.value(QLatin1StringView("resonance")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::resonanceOr"); }
    if (!(node.resonanceOr(-7.25) == src.value(QLatin1StringView("resonance")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::resonanceOr"); }
    if (!(node.driveOr(1234.5) == src.value(QLatin1StringView("drive")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::driveOr"); }
    if (!(node.driveOr(-7.25) == src.value(QLatin1StringView("drive")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::driveOr"); }
    if (!(node.filterEnvAmountOr(1234.5) == src.value(QLatin1StringView("filterEnvAmount")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::filterEnvAmountOr"); }
    if (!(node.filterEnvAmountOr(-7.25) == src.value(QLatin1StringView("filterEnvAmount")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::filterEnvAmountOr"); }
    if (!(node.keyTrackOr(1234.5) == src.value(QLatin1StringView("keyTrack")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::keyTrackOr"); }
    if (!(node.keyTrackOr(-7.25) == src.value(QLatin1StringView("keyTrack")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::keyTrackOr"); }
    if (!(node.filterAttackMsOr(1234.5) == src.value(QLatin1StringView("filterAttackMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::filterAttackMsOr"); }
    if (!(node.filterAttackMsOr(-7.25) == src.value(QLatin1StringView("filterAttackMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::filterAttackMsOr"); }
    if (!(node.filterDecayMsOr(1234.5) == src.value(QLatin1StringView("filterDecayMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::filterDecayMsOr"); }
    if (!(node.filterDecayMsOr(-7.25) == src.value(QLatin1StringView("filterDecayMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::filterDecayMsOr"); }
    if (!(node.accentAmountOr(1234.5) == src.value(QLatin1StringView("accentAmount")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::accentAmountOr"); }
    if (!(node.accentAmountOr(-7.25) == src.value(QLatin1StringView("accentAmount")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::accentAmountOr"); }
    if (!(node.accentVelocityOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("accentVelocity")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiInstrumentBass::accentVelocityOr"); }
    if (!(node.accentVelocityOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("accentVelocity")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiInstrumentBass::accentVelocityOr"); }
    if (!(node.slideMsOr(1234.5) == src.value(QLatin1StringView("slideMs")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::slideMsOr"); }
    if (!(node.slideMsOr(-7.25) == src.value(QLatin1StringView("slideMs")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::slideMsOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentBass::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentBass::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of DrumPadFilter that differs from the read of `src`, or an empty string.
inline QString checkGetters(const DrumPadFilter& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("DrumPadFilter::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("DrumPadFilter::typeOr"); }
    if (!(node.cutoffHzOr(1234.5) == src.value(QLatin1StringView("cutoffHz")).toDouble(1234.5))) { return QStringLiteral("DrumPadFilter::cutoffHzOr"); }
    if (!(node.cutoffHzOr(-7.25) == src.value(QLatin1StringView("cutoffHz")).toDouble(-7.25))) { return QStringLiteral("DrumPadFilter::cutoffHzOr"); }
    if (!(node.resonanceOr(1234.5) == src.value(QLatin1StringView("resonance")).toDouble(1234.5))) { return QStringLiteral("DrumPadFilter::resonanceOr"); }
    if (!(node.resonanceOr(-7.25) == src.value(QLatin1StringView("resonance")).toDouble(-7.25))) { return QStringLiteral("DrumPadFilter::resonanceOr"); }
    return {};
}

// Returns the name of the first getter of DrumPad that differs from the read of `src`, or an empty string.
inline QString checkGetters(const DrumPad& node, const QJsonObject& src) {
    if (!(node.panOr(1234.5) == src.value(QLatin1StringView("pan")).toDouble(1234.5))) { return QStringLiteral("DrumPad::panOr"); }
    if (!(node.panOr(-7.25) == src.value(QLatin1StringView("pan")).toDouble(-7.25))) { return QStringLiteral("DrumPad::panOr"); }
    if (!(node.tuneOr(1234.5) == src.value(QLatin1StringView("tune")).toDouble(1234.5))) { return QStringLiteral("DrumPad::tuneOr"); }
    if (!(node.tuneOr(-7.25) == src.value(QLatin1StringView("tune")).toDouble(-7.25))) { return QStringLiteral("DrumPad::tuneOr"); }
    if (!(node.chokeGroupOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("chokeGroup")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("DrumPad::chokeGroupOr"); }
    if (!(node.chokeGroupOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("chokeGroup")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("DrumPad::chokeGroupOr"); }
    if (!(node.chokeOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("choke")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("DrumPad::chokeOr"); }
    if (!(node.chokeOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("choke")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("DrumPad::chokeOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("DrumPad::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("DrumPad::nameOr"); }
    if (!(node.positionOr(1234.5) == src.value(QLatin1StringView("position")).toDouble(1234.5))) { return QStringLiteral("DrumPad::positionOr"); }
    if (!(node.positionOr(-7.25) == src.value(QLatin1StringView("position")).toDouble(-7.25))) { return QStringLiteral("DrumPad::positionOr"); }
    if (!(node.semitonesOr(1234.5) == src.value(QLatin1StringView("semitones")).toDouble(1234.5))) { return QStringLiteral("DrumPad::semitonesOr"); }
    if (!(node.semitonesOr(-7.25) == src.value(QLatin1StringView("semitones")).toDouble(-7.25))) { return QStringLiteral("DrumPad::semitonesOr"); }
    if (!(node.pitchEnvAmountOr(1234.5) == src.value(QLatin1StringView("pitchEnvAmount")).toDouble(1234.5))) { return QStringLiteral("DrumPad::pitchEnvAmountOr"); }
    if (!(node.pitchEnvAmountOr(-7.25) == src.value(QLatin1StringView("pitchEnvAmount")).toDouble(-7.25))) { return QStringLiteral("DrumPad::pitchEnvAmountOr"); }
    if (!(node.pitchEnvDecayMsOr(1234.5) == src.value(QLatin1StringView("pitchEnvDecayMs")).toDouble(1234.5))) { return QStringLiteral("DrumPad::pitchEnvDecayMsOr"); }
    if (!(node.pitchEnvDecayMsOr(-7.25) == src.value(QLatin1StringView("pitchEnvDecayMs")).toDouble(-7.25))) { return QStringLiteral("DrumPad::pitchEnvDecayMsOr"); }
    if (!(node.noiseLevelOr(1234.5) == src.value(QLatin1StringView("noiseLevel")).toDouble(1234.5))) { return QStringLiteral("DrumPad::noiseLevelOr"); }
    if (!(node.noiseLevelOr(-7.25) == src.value(QLatin1StringView("noiseLevel")).toDouble(-7.25))) { return QStringLiteral("DrumPad::noiseLevelOr"); }
    if (!(node.noiseColorOr(1234.5) == src.value(QLatin1StringView("noiseColor")).toDouble(1234.5))) { return QStringLiteral("DrumPad::noiseColorOr"); }
    if (!(node.noiseColorOr(-7.25) == src.value(QLatin1StringView("noiseColor")).toDouble(-7.25))) { return QStringLiteral("DrumPad::noiseColorOr"); }
    if (!(node.ringHzOr(1234.5) == src.value(QLatin1StringView("ringHz")).toDouble(1234.5))) { return QStringLiteral("DrumPad::ringHzOr"); }
    if (!(node.ringHzOr(-7.25) == src.value(QLatin1StringView("ringHz")).toDouble(-7.25))) { return QStringLiteral("DrumPad::ringHzOr"); }
    if (!(node.ringMixOr(1234.5) == src.value(QLatin1StringView("ringMix")).toDouble(1234.5))) { return QStringLiteral("DrumPad::ringMixOr"); }
    if (!(node.ringMixOr(-7.25) == src.value(QLatin1StringView("ringMix")).toDouble(-7.25))) { return QStringLiteral("DrumPad::ringMixOr"); }
    if (!(node.attackMsOr(1234.5) == src.value(QLatin1StringView("attackMs")).toDouble(1234.5))) { return QStringLiteral("DrumPad::attackMsOr"); }
    if (!(node.attackMsOr(-7.25) == src.value(QLatin1StringView("attackMs")).toDouble(-7.25))) { return QStringLiteral("DrumPad::attackMsOr"); }
    if (!(node.holdMsOr(1234.5) == src.value(QLatin1StringView("holdMs")).toDouble(1234.5))) { return QStringLiteral("DrumPad::holdMsOr"); }
    if (!(node.holdMsOr(-7.25) == src.value(QLatin1StringView("holdMs")).toDouble(-7.25))) { return QStringLiteral("DrumPad::holdMsOr"); }
    if (!(node.decayMsOr(1234.5) == src.value(QLatin1StringView("decayMs")).toDouble(1234.5))) { return QStringLiteral("DrumPad::decayMsOr"); }
    if (!(node.decayMsOr(-7.25) == src.value(QLatin1StringView("decayMs")).toDouble(-7.25))) { return QStringLiteral("DrumPad::decayMsOr"); }
    if (!(node.curveOr(1234.5) == src.value(QLatin1StringView("curve")).toDouble(1234.5))) { return QStringLiteral("DrumPad::curveOr"); }
    if (!(node.curveOr(-7.25) == src.value(QLatin1StringView("curve")).toDouble(-7.25))) { return QStringLiteral("DrumPad::curveOr"); }
    if (!(node.levelOr(1234.5) == src.value(QLatin1StringView("level")).toDouble(1234.5))) { return QStringLiteral("DrumPad::levelOr"); }
    if (!(node.levelOr(-7.25) == src.value(QLatin1StringView("level")).toDouble(-7.25))) { return QStringLiteral("DrumPad::levelOr"); }
    if (!(node.velocityToLevelOr(1234.5) == src.value(QLatin1StringView("velocityToLevel")).toDouble(1234.5))) { return QStringLiteral("DrumPad::velocityToLevelOr"); }
    if (!(node.velocityToLevelOr(-7.25) == src.value(QLatin1StringView("velocityToLevel")).toDouble(-7.25))) { return QStringLiteral("DrumPad::velocityToLevelOr"); }
    return {};
}

// Returns the name of the first getter of MidiInstrumentDrum that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiInstrumentDrum& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentDrum::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentDrum::typeOr"); }
    if (!(node.kitOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kit")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentDrum::kitOr"); }
    if (!(node.kitOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kit")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentDrum::kitOr"); }
    if (!(node.presetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentDrum::presetOr"); }
    if (!(node.presetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentDrum::presetOr"); }
    if (!(node.noteMapOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("noteMap")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiInstrumentDrum::noteMapOr"); }
    if (!(node.noteMapOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("noteMap")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiInstrumentDrum::noteMapOr"); }
    if (!(node.voiceLimitOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("voiceLimit")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiInstrumentDrum::voiceLimitOr"); }
    if (!(node.voiceLimitOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("voiceLimit")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiInstrumentDrum::voiceLimitOr"); }
    if (!(node.baseNoteOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("baseNote")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiInstrumentDrum::baseNoteOr"); }
    if (!(node.baseNoteOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("baseNote")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiInstrumentDrum::baseNoteOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("MidiInstrumentDrum::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("MidiInstrumentDrum::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of TimelineChord that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineChord& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineChord::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineChord::idOr"); }
    if (!(node.startTickOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("startTick")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineChord::startTickOr"); }
    if (!(node.startTickOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("startTick")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineChord::startTickOr"); }
    if (!(node.durationTickOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("durationTick")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineChord::durationTickOr"); }
    if (!(node.durationTickOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("durationTick")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineChord::durationTickOr"); }
    if (!(node.rootOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("root")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineChord::rootOr"); }
    if (!(node.rootOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("root")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineChord::rootOr"); }
    if (!(node.qualityOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("quality")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineChord::qualityOr"); }
    if (!(node.qualityOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("quality")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineChord::qualityOr"); }
    if (!(node.inversionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("inversion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineChord::inversionOr"); }
    if (!(node.inversionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("inversion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineChord::inversionOr"); }
    return {};
}

// Returns the name of the first getter of AutomationTargetMixer that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AutomationTargetMixer& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetMixer::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetMixer::kindOr"); }
    if (!(node.paramOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("param")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetMixer::paramOr"); }
    if (!(node.paramOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("param")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetMixer::paramOr"); }
    return {};
}

// Returns the name of the first getter of AutomationTargetDevice that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AutomationTargetDevice& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetDevice::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetDevice::kindOr"); }
    if (!(node.deviceIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("deviceId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetDevice::deviceIdOr"); }
    if (!(node.deviceIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("deviceId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetDevice::deviceIdOr"); }
    if (!(node.paramOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("param")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetDevice::paramOr"); }
    if (!(node.paramOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("param")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetDevice::paramOr"); }
    return {};
}

// Returns the name of the first getter of AutomationTargetClip that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AutomationTargetClip& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetClip::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetClip::kindOr"); }
    if (!(node.propertyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("property")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationTargetClip::propertyOr"); }
    if (!(node.propertyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("property")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationTargetClip::propertyOr"); }
    return {};
}

// Returns the name of the first getter of AutomationLanePointsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AutomationLanePointsItem& node, const QJsonObject& src) {
    if (!(node.timeMsOr(1234.5) == src.value(QLatin1StringView("timeMs")).toDouble(1234.5))) { return QStringLiteral("AutomationLanePointsItem::timeMsOr"); }
    if (!(node.timeMsOr(-7.25) == src.value(QLatin1StringView("timeMs")).toDouble(-7.25))) { return QStringLiteral("AutomationLanePointsItem::timeMsOr"); }
    if (!(node.valueOr(1234.5) == src.value(QLatin1StringView("value")).toDouble(1234.5))) { return QStringLiteral("AutomationLanePointsItem::valueOr"); }
    if (!(node.valueOr(-7.25) == src.value(QLatin1StringView("value")).toDouble(-7.25))) { return QStringLiteral("AutomationLanePointsItem::valueOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationLanePointsItem::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationLanePointsItem::easingOr"); }
    return {};
}

// Returns the name of the first getter of AutomationLane that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AutomationLane& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AutomationLane::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AutomationLane::idOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("AutomationLane::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("AutomationLane::enabledOr"); }
    return {};
}

// Returns the name of the first getter of StepKey that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepKey& node, const QJsonObject& src) {
    if (!(node.tonicOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("tonic")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepKey::tonicOr"); }
    if (!(node.tonicOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("tonic")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepKey::tonicOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepKey::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepKey::modeOr"); }
    return {};
}

// Returns the name of the first getter of StepRowAssignmentNote that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepRowAssignmentNote& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRowAssignmentNote::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRowAssignmentNote::typeOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRowAssignmentNote::pitchOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRowAssignmentNote::pitchOr"); }
    return {};
}

// Returns the name of the first getter of StepRowAssignmentMelodic that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepRowAssignmentMelodic& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRowAssignmentMelodic::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRowAssignmentMelodic::typeOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRowAssignmentMelodic::pitchOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRowAssignmentMelodic::pitchOr"); }
    return {};
}

// Returns the name of the first getter of StepRowAssignmentKit that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepRowAssignmentKit& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRowAssignmentKit::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRowAssignmentKit::typeOr"); }
    if (!(node.padOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("pad")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRowAssignmentKit::padOr"); }
    if (!(node.padOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("pad")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRowAssignmentKit::padOr"); }
    return {};
}

// Returns the name of the first getter of StepRowAssignmentDegree that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepRowAssignmentDegree& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRowAssignmentDegree::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRowAssignmentDegree::typeOr"); }
    if (!(node.degreeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("degree")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRowAssignmentDegree::degreeOr"); }
    if (!(node.degreeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("degree")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRowAssignmentDegree::degreeOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRowAssignmentDegree::octaveOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRowAssignmentDegree::octaveOr"); }
    return {};
}

// Returns the name of the first getter of StepAutomationTargetCc that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepAutomationTargetCc& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepAutomationTargetCc::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepAutomationTargetCc::kindOr"); }
    if (!(node.ccOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("cc")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepAutomationTargetCc::ccOr"); }
    if (!(node.ccOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("cc")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepAutomationTargetCc::ccOr"); }
    return {};
}

// Returns the name of the first getter of StepAutomationTargetPitchBend that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepAutomationTargetPitchBend& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepAutomationTargetPitchBend::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepAutomationTargetPitchBend::kindOr"); }
    return {};
}

// Returns the name of the first getter of StepAutomationTargetChannelPressure that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepAutomationTargetChannelPressure& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepAutomationTargetChannelPressure::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepAutomationTargetChannelPressure::kindOr"); }
    return {};
}

// Returns the name of the first getter of StepAutomationTargetDevice that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepAutomationTargetDevice& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepAutomationTargetDevice::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepAutomationTargetDevice::kindOr"); }
    if (!(node.deviceIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("deviceId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepAutomationTargetDevice::deviceIdOr"); }
    if (!(node.deviceIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("deviceId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepAutomationTargetDevice::deviceIdOr"); }
    if (!(node.paramOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("param")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepAutomationTargetDevice::paramOr"); }
    if (!(node.paramOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("param")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepAutomationTargetDevice::paramOr"); }
    return {};
}

// Returns the name of the first getter of StepRowAssignmentAutomation that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepRowAssignmentAutomation& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRowAssignmentAutomation::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRowAssignmentAutomation::typeOr"); }
    return {};
}

// Returns the name of the first getter of StepConditionAlways that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepConditionAlways& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepConditionAlways::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepConditionAlways::typeOr"); }
    return {};
}

// Returns the name of the first getter of StepConditionRecurrence that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepConditionRecurrence& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepConditionRecurrence::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepConditionRecurrence::typeOr"); }
    if (!(node.iterationOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("iteration")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepConditionRecurrence::iterationOr"); }
    if (!(node.iterationOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("iteration")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepConditionRecurrence::iterationOr"); }
    if (!(node.cyclesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("cycles")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepConditionRecurrence::cyclesOr"); }
    if (!(node.cyclesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("cycles")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepConditionRecurrence::cyclesOr"); }
    return {};
}

// Returns the name of the first getter of StepConditionFirst that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepConditionFirst& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepConditionFirst::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepConditionFirst::typeOr"); }
    return {};
}

// Returns the name of the first getter of StepConditionLast that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepConditionLast& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepConditionLast::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepConditionLast::typeOr"); }
    return {};
}

// Returns the name of the first getter of StepCell that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepCell& node, const QJsonObject& src) {
    if (!(node.onOr(true) == src.value(QLatin1StringView("on")).toBool(true))) { return QStringLiteral("StepCell::onOr"); }
    if (!(node.onOr(false) == src.value(QLatin1StringView("on")).toBool(false))) { return QStringLiteral("StepCell::onOr"); }
    if (!(node.velocityOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("velocity")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::velocityOr"); }
    if (!(node.velocityOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("velocity")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::velocityOr"); }
    if (!(node.gateOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("gate")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::gateOr"); }
    if (!(node.gateOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("gate")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::gateOr"); }
    if (!(node.tieOr(true) == src.value(QLatin1StringView("tie")).toBool(true))) { return QStringLiteral("StepCell::tieOr"); }
    if (!(node.tieOr(false) == src.value(QLatin1StringView("tie")).toBool(false))) { return QStringLiteral("StepCell::tieOr"); }
    if (!(node.noteOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("note")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::noteOr"); }
    if (!(node.noteOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("note")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::noteOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::octaveOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::octaveOr"); }
    if (!(node.repeatOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("repeat")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::repeatOr"); }
    if (!(node.repeatOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("repeat")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::repeatOr"); }
    if (!(node.chanceOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("chance")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::chanceOr"); }
    if (!(node.chanceOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("chance")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::chanceOr"); }
    if (!(node.offsetOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("offset")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::offsetOr"); }
    if (!(node.offsetOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("offset")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::offsetOr"); }
    if (!(node.stepRateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stepRate")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepCell::stepRateOr"); }
    if (!(node.stepRateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stepRate")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepCell::stepRateOr"); }
    if (!(node.skipOr(true) == src.value(QLatin1StringView("skip")).toBool(true))) { return QStringLiteral("StepCell::skipOr"); }
    if (!(node.skipOr(false) == src.value(QLatin1StringView("skip")).toBool(false))) { return QStringLiteral("StepCell::skipOr"); }
    if (!(node.valueOr(1234.5) == src.value(QLatin1StringView("value")).toDouble(1234.5))) { return QStringLiteral("StepCell::valueOr"); }
    if (!(node.valueOr(-7.25) == src.value(QLatin1StringView("value")).toDouble(-7.25))) { return QStringLiteral("StepCell::valueOr"); }
    if (!(node.midiChannelOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("midiChannel")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::midiChannelOr"); }
    if (!(node.midiChannelOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("midiChannel")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::midiChannelOr"); }
    if (!(node.articulationOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("articulation")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::articulationOr"); }
    if (!(node.articulationOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("articulation")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::articulationOr"); }
    if (!(node.velocityRampOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("velocityRamp")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::velocityRampOr"); }
    if (!(node.velocityRampOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("velocityRamp")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::velocityRampOr"); }
    if (!(node.velocityCurveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("velocityCurve")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::velocityCurveOr"); }
    if (!(node.velocityCurveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("velocityCurve")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::velocityCurveOr"); }
    if (!(node.distributionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("distribution")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepCell::distributionOr"); }
    if (!(node.distributionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("distribution")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepCell::distributionOr"); }
    return {};
}

// Returns the name of the first getter of StepRow that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepRow& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRow::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRow::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRow::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRow::nameOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRow::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRow::colorOr"); }
    if (!(node.muteOr(true) == src.value(QLatin1StringView("mute")).toBool(true))) { return QStringLiteral("StepRow::muteOr"); }
    if (!(node.muteOr(false) == src.value(QLatin1StringView("mute")).toBool(false))) { return QStringLiteral("StepRow::muteOr"); }
    if (!(node.soloOr(true) == src.value(QLatin1StringView("solo")).toBool(true))) { return QStringLiteral("StepRow::soloOr"); }
    if (!(node.soloOr(false) == src.value(QLatin1StringView("solo")).toBool(false))) { return QStringLiteral("StepRow::soloOr"); }
    if (!(node.lengthStepsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("lengthSteps")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRow::lengthStepsOr"); }
    if (!(node.lengthStepsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("lengthSteps")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRow::lengthStepsOr"); }
    if (!(node.loopStartOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("loopStart")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRow::loopStartOr"); }
    if (!(node.loopStartOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("loopStart")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRow::loopStartOr"); }
    if (!(node.loopEndOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("loopEnd")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRow::loopEndOr"); }
    if (!(node.loopEndOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("loopEnd")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRow::loopEndOr"); }
    if (!(node.stepRateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stepRate")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRow::stepRateOr"); }
    if (!(node.stepRateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stepRate")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRow::stepRateOr"); }
    if (!(node.playbackOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("playback")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRow::playbackOr"); }
    if (!(node.playbackOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("playback")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRow::playbackOr"); }
    if (!(node.midiChannelOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("midiChannel")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepRow::midiChannelOr"); }
    if (!(node.midiChannelOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("midiChannel")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepRow::midiChannelOr"); }
    if (!(node.automationModeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("automationMode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepRow::automationModeOr"); }
    if (!(node.automationModeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("automationMode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepRow::automationModeOr"); }
    if (!(node.subrowsExpandedOr(true) == src.value(QLatin1StringView("subrowsExpanded")).toBool(true))) { return QStringLiteral("StepRow::subrowsExpandedOr"); }
    if (!(node.subrowsExpandedOr(false) == src.value(QLatin1StringView("subrowsExpanded")).toBool(false))) { return QStringLiteral("StepRow::subrowsExpandedOr"); }
    return {};
}

// Returns the name of the first getter of StepPattern that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StepPattern& node, const QJsonObject& src) {
    if (!(node.versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepPattern::versionOr"); }
    if (!(node.versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepPattern::versionOr"); }
    if (!(node.seedOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepPattern::seedOr"); }
    if (!(node.seedOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepPattern::seedOr"); }
    if (!(node.lengthStepsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("lengthSteps")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepPattern::lengthStepsOr"); }
    if (!(node.lengthStepsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("lengthSteps")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepPattern::lengthStepsOr"); }
    if (!(node.stepRateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stepRate")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::stepRateOr"); }
    if (!(node.stepRateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stepRate")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::stepRateOr"); }
    if (!(node.playbackOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("playback")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::playbackOr"); }
    if (!(node.playbackOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("playback")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::playbackOr"); }
    if (!(node.legatoOr(true) == src.value(QLatin1StringView("legato")).toBool(true))) { return QStringLiteral("StepPattern::legatoOr"); }
    if (!(node.legatoOr(false) == src.value(QLatin1StringView("legato")).toBool(false))) { return QStringLiteral("StepPattern::legatoOr"); }
    if (!(node.swingOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("swing")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepPattern::swingOr"); }
    if (!(node.swingOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("swing")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepPattern::swingOr"); }
    if (!(node.swingDivisionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("swingDivision")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::swingDivisionOr"); }
    if (!(node.swingDivisionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("swingDivision")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::swingDivisionOr"); }
    if (!(node.pitchSourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("pitchSource")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::pitchSourceOr"); }
    if (!(node.pitchSourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("pitchSource")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::pitchSourceOr"); }
    if (!(node.scaleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scale")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::scaleOr"); }
    if (!(node.scaleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scale")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::scaleOr"); }
    if (!(node.noTransposeOr(true) == src.value(QLatin1StringView("noTranspose")).toBool(true))) { return QStringLiteral("StepPattern::noTransposeOr"); }
    if (!(node.noTransposeOr(false) == src.value(QLatin1StringView("noTranspose")).toBool(false))) { return QStringLiteral("StepPattern::noTransposeOr"); }
    if (!(node.scaleQuantizeOr(true) == src.value(QLatin1StringView("scaleQuantize")).toBool(true))) { return QStringLiteral("StepPattern::scaleQuantizeOr"); }
    if (!(node.scaleQuantizeOr(false) == src.value(QLatin1StringView("scaleQuantize")).toBool(false))) { return QStringLiteral("StepPattern::scaleQuantizeOr"); }
    if (!(node.midiChannelOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("midiChannel")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StepPattern::midiChannelOr"); }
    if (!(node.midiChannelOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("midiChannel")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StepPattern::midiChannelOr"); }
    if (!(node.automationModeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("automationMode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::automationModeOr"); }
    if (!(node.automationModeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("automationMode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::automationModeOr"); }
    if (!(node.monoOr(true) == src.value(QLatin1StringView("mono")).toBool(true))) { return QStringLiteral("StepPattern::monoOr"); }
    if (!(node.monoOr(false) == src.value(QLatin1StringView("mono")).toBool(false))) { return QStringLiteral("StepPattern::monoOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::nameOr"); }
    if (!(node.rowSortOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("rowSort")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StepPattern::rowSortOr"); }
    if (!(node.rowSortOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("rowSort")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StepPattern::rowSortOr"); }
    return {};
}

// Returns the name of the first getter of TimelineTrack that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineTrack& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrack::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrack::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrack::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrack::nameOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrack::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrack::typeOr"); }
    if (!(node.indexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("index")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineTrack::indexOr"); }
    if (!(node.indexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("index")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineTrack::indexOr"); }
    if (!(node.folderIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("folderId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrack::folderIdOr"); }
    if (!(node.folderIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("folderId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrack::folderIdOr"); }
    if (!(node.visibleOr(true) == src.value(QLatin1StringView("visible")).toBool(true))) { return QStringLiteral("TimelineTrack::visibleOr"); }
    if (!(node.visibleOr(false) == src.value(QLatin1StringView("visible")).toBool(false))) { return QStringLiteral("TimelineTrack::visibleOr"); }
    if (!(node.lockedOr(true) == src.value(QLatin1StringView("locked")).toBool(true))) { return QStringLiteral("TimelineTrack::lockedOr"); }
    if (!(node.lockedOr(false) == src.value(QLatin1StringView("locked")).toBool(false))) { return QStringLiteral("TimelineTrack::lockedOr"); }
    if (!(node.mutedOr(true) == src.value(QLatin1StringView("muted")).toBool(true))) { return QStringLiteral("TimelineTrack::mutedOr"); }
    if (!(node.mutedOr(false) == src.value(QLatin1StringView("muted")).toBool(false))) { return QStringLiteral("TimelineTrack::mutedOr"); }
    if (!(node.soloOr(true) == src.value(QLatin1StringView("solo")).toBool(true))) { return QStringLiteral("TimelineTrack::soloOr"); }
    if (!(node.soloOr(false) == src.value(QLatin1StringView("solo")).toBool(false))) { return QStringLiteral("TimelineTrack::soloOr"); }
    if (!(node.heightPxOr(1234.5) == src.value(QLatin1StringView("heightPx")).toDouble(1234.5))) { return QStringLiteral("TimelineTrack::heightPxOr"); }
    if (!(node.heightPxOr(-7.25) == src.value(QLatin1StringView("heightPx")).toDouble(-7.25))) { return QStringLiteral("TimelineTrack::heightPxOr"); }
    if (!(node.volumeDbOr(1234.5) == src.value(QLatin1StringView("volumeDb")).toDouble(1234.5))) { return QStringLiteral("TimelineTrack::volumeDbOr"); }
    if (!(node.volumeDbOr(-7.25) == src.value(QLatin1StringView("volumeDb")).toDouble(-7.25))) { return QStringLiteral("TimelineTrack::volumeDbOr"); }
    if (!(node.panOr(1234.5) == src.value(QLatin1StringView("pan")).toDouble(1234.5))) { return QStringLiteral("TimelineTrack::panOr"); }
    if (!(node.panOr(-7.25) == src.value(QLatin1StringView("pan")).toDouble(-7.25))) { return QStringLiteral("TimelineTrack::panOr"); }
    if (!(node.automationModeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("automationMode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrack::automationModeOr"); }
    if (!(node.automationModeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("automationMode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrack::automationModeOr"); }
    if (!(node.musicRoleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("musicRole")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrack::musicRoleOr"); }
    if (!(node.musicRoleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("musicRole")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrack::musicRoleOr"); }
    return {};
}

// Returns the name of the first getter of TimelineTrackFolder that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineTrackFolder& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrackFolder::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrackFolder::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineTrackFolder::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineTrackFolder::nameOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipQuantize that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipQuantize& node, const QJsonObject& src) {
    if (!(node.gridOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("grid")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClipQuantize::gridOr"); }
    if (!(node.gridOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("grid")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClipQuantize::gridOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("TimelineClipQuantize::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("TimelineClipQuantize::strengthOr"); }
    return {};
}

// Returns the name of the first getter of ProductionGenerationSnapshotReferencesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionGenerationSnapshotReferencesItem& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::kindOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::assetIdOr"); }
    if (!(node.entityIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("entityId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::entityIdOr"); }
    if (!(node.entityIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("entityId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::entityIdOr"); }
    if (!(node.descriptorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("descriptor")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::descriptorOr"); }
    if (!(node.descriptorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("descriptor")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::descriptorOr"); }
    if (!(node.revisionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("revision")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::revisionOr"); }
    if (!(node.revisionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("revision")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotReferencesItem::revisionOr"); }
    return {};
}

// Returns the name of the first getter of ProductionGenerationSnapshotSpeech that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionGenerationSnapshotSpeech& node, const QJsonObject& src) {
    if (!(node.textOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::textOr"); }
    if (!(node.textOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::textOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::directionOr"); }
    if (!(node.audioAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("audioAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::audioAssetIdOr"); }
    if (!(node.audioAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("audioAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::audioAssetIdOr"); }
    if (!(node.scriptIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::scriptIdOr"); }
    if (!(node.scriptIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::scriptIdOr"); }
    if (!(node.scriptLineIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scriptLineId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::scriptLineIdOr"); }
    if (!(node.scriptLineIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scriptLineId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::scriptLineIdOr"); }
    if (!(node.speakerIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("speakerId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::speakerIdOr"); }
    if (!(node.speakerIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("speakerId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::speakerIdOr"); }
    if (!(node.takeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("takeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::takeIdOr"); }
    if (!(node.takeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("takeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::takeIdOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ProductionGenerationSnapshotSpeech::durationMsOr"); }
    return {};
}

// Returns the name of the first getter of ProductionPlayableWindow that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionPlayableWindow& node, const QJsonObject& src) {
    if (!(node.startMsOr(1234.5) == src.value(QLatin1StringView("startMs")).toDouble(1234.5))) { return QStringLiteral("ProductionPlayableWindow::startMsOr"); }
    if (!(node.startMsOr(-7.25) == src.value(QLatin1StringView("startMs")).toDouble(-7.25))) { return QStringLiteral("ProductionPlayableWindow::startMsOr"); }
    if (!(node.endMsOr(1234.5) == src.value(QLatin1StringView("endMs")).toDouble(1234.5))) { return QStringLiteral("ProductionPlayableWindow::endMsOr"); }
    if (!(node.endMsOr(-7.25) == src.value(QLatin1StringView("endMs")).toDouble(-7.25))) { return QStringLiteral("ProductionPlayableWindow::endMsOr"); }
    return {};
}

// Returns the name of the first getter of ProductionGenerationSnapshotSourceContext that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionGenerationSnapshotSourceContext& node, const QJsonObject& src) {
    if (!(node.sequenceIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sequenceId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sequenceIdOr"); }
    if (!(node.sequenceIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sequenceId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sequenceIdOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::clipIdOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::clipIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceAssetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceAssetIdOr"); }
    if (!(node.sourceTakeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceTakeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceTakeIdOr"); }
    if (!(node.sourceTakeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceTakeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceTakeIdOr"); }
    if (!(node.sourceStartMsOr(1234.5) == src.value(QLatin1StringView("sourceStartMs")).toDouble(1234.5))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceStartMsOr"); }
    if (!(node.sourceStartMsOr(-7.25) == src.value(QLatin1StringView("sourceStartMs")).toDouble(-7.25))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceStartMsOr"); }
    if (!(node.sourceEndMsOr(1234.5) == src.value(QLatin1StringView("sourceEndMs")).toDouble(1234.5))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceEndMsOr"); }
    if (!(node.sourceEndMsOr(-7.25) == src.value(QLatin1StringView("sourceEndMs")).toDouble(-7.25))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::sourceEndMsOr"); }
    if (!(node.timelineStartMsOr(1234.5) == src.value(QLatin1StringView("timelineStartMs")).toDouble(1234.5))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::timelineStartMsOr"); }
    if (!(node.timelineStartMsOr(-7.25) == src.value(QLatin1StringView("timelineStartMs")).toDouble(-7.25))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::timelineStartMsOr"); }
    if (!(node.timelineDurationMsOr(1234.5) == src.value(QLatin1StringView("timelineDurationMs")).toDouble(1234.5))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::timelineDurationMsOr"); }
    if (!(node.timelineDurationMsOr(-7.25) == src.value(QLatin1StringView("timelineDurationMs")).toDouble(-7.25))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::timelineDurationMsOr"); }
    if (!(node.speedMultiplierOr(1234.5) == src.value(QLatin1StringView("speedMultiplier")).toDouble(1234.5))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::speedMultiplierOr"); }
    if (!(node.speedMultiplierOr(-7.25) == src.value(QLatin1StringView("speedMultiplier")).toDouble(-7.25))) { return QStringLiteral("ProductionGenerationSnapshotSourceContext::speedMultiplierOr"); }
    return {};
}

// Returns the name of the first getter of ProductionGenerationSnapshot that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionGenerationSnapshot& node, const QJsonObject& src) {
    if (!(node.schemaVersionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("schemaVersion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ProductionGenerationSnapshot::schemaVersionOr"); }
    if (!(node.schemaVersionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("schemaVersion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ProductionGenerationSnapshot::schemaVersionOr"); }
    if (!(node.batchIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("batchId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::batchIdOr"); }
    if (!(node.batchIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("batchId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::batchIdOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::requestIdOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::requestIdOr"); }
    if (!(node.candidateIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("candidateId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::candidateIdOr"); }
    if (!(node.candidateIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("candidateId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::candidateIdOr"); }
    if (!(node.variationIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("variationId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::variationIdOr"); }
    if (!(node.variationIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("variationId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::variationIdOr"); }
    if (!(node.variationIndexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("variationIndex")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ProductionGenerationSnapshot::variationIndexOr"); }
    if (!(node.variationIndexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("variationIndex")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ProductionGenerationSnapshot::variationIndexOr"); }
    if (!(node.destinationKindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("destinationKind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::destinationKindOr"); }
    if (!(node.destinationKindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("destinationKind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::destinationKindOr"); }
    if (!(node.destinationIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("destinationId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::destinationIdOr"); }
    if (!(node.destinationIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("destinationId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::destinationIdOr"); }
    if (!(node.ownerIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("ownerId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::ownerIdOr"); }
    if (!(node.ownerIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("ownerId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::ownerIdOr"); }
    if (!(node.projectIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("projectId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::projectIdOr"); }
    if (!(node.projectIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("projectId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::projectIdOr"); }
    if (!(node.documentIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("documentId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::documentIdOr"); }
    if (!(node.documentIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("documentId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::documentIdOr"); }
    if (!(node.targetVersionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("targetVersion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ProductionGenerationSnapshot::targetVersionOr"); }
    if (!(node.targetVersionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("targetVersion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ProductionGenerationSnapshot::targetVersionOr"); }
    if (!(node.originatingBeatIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("originatingBeatId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::originatingBeatIdOr"); }
    if (!(node.originatingBeatIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("originatingBeatId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::originatingBeatIdOr"); }
    if (!(node.originatingShotIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("originatingShotId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::originatingShotIdOr"); }
    if (!(node.originatingShotIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("originatingShotId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::originatingShotIdOr"); }
    if (!(node.operationOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("operation")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::operationOr"); }
    if (!(node.operationOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("operation")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::operationOr"); }
    if (!(node.authoringFingerprintOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("authoringFingerprint")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::authoringFingerprintOr"); }
    if (!(node.authoringFingerprintOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("authoringFingerprint")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::authoringFingerprintOr"); }
    if (!(node.executionRouteOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("executionRoute")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::executionRouteOr"); }
    if (!(node.executionRouteOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("executionRoute")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::executionRouteOr"); }
    if (!(node.promptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::promptOr"); }
    if (!(node.promptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::promptOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::modelOr"); }
    if (!(node.outputFormatOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("outputFormat")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::outputFormatOr"); }
    if (!(node.outputFormatOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("outputFormat")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::outputFormatOr"); }
    if (!(node.requestedDurationMsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("requestedDurationMs")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ProductionGenerationSnapshot::requestedDurationMsOr"); }
    if (!(node.requestedDurationMsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("requestedDurationMs")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ProductionGenerationSnapshot::requestedDurationMsOr"); }
    if (!(node.parentTakeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parentTakeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionGenerationSnapshot::parentTakeIdOr"); }
    if (!(node.parentTakeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parentTakeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionGenerationSnapshot::parentTakeIdOr"); }
    return {};
}

// Returns the name of the first getter of CaptionWord that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CaptionWord& node, const QJsonObject& src) {
    if (!(node.wordOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("word")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionWord::wordOr"); }
    if (!(node.wordOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("word")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionWord::wordOr"); }
    if (!(node.startMsOr(1234.5) == src.value(QLatin1StringView("startMs")).toDouble(1234.5))) { return QStringLiteral("CaptionWord::startMsOr"); }
    if (!(node.startMsOr(-7.25) == src.value(QLatin1StringView("startMs")).toDouble(-7.25))) { return QStringLiteral("CaptionWord::startMsOr"); }
    if (!(node.endMsOr(1234.5) == src.value(QLatin1StringView("endMs")).toDouble(1234.5))) { return QStringLiteral("CaptionWord::endMsOr"); }
    if (!(node.endMsOr(-7.25) == src.value(QLatin1StringView("endMs")).toDouble(-7.25))) { return QStringLiteral("CaptionWord::endMsOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionWord::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionWord::kindOr"); }
    if (!(node.confidenceOr(1234.5) == src.value(QLatin1StringView("confidence")).toDouble(1234.5))) { return QStringLiteral("CaptionWord::confidenceOr"); }
    if (!(node.confidenceOr(-7.25) == src.value(QLatin1StringView("confidence")).toDouble(-7.25))) { return QStringLiteral("CaptionWord::confidenceOr"); }
    if (!(node.cueOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("cue")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionWord::cueOr"); }
    if (!(node.cueOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("cue")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionWord::cueOr"); }
    return {};
}

// Returns the name of the first getter of ProductionCandidateResultAudio that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionCandidateResultAudio& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionCandidateResultAudio::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionCandidateResultAudio::assetIdOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ProductionCandidateResultAudio::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ProductionCandidateResultAudio::durationMsOr"); }
    if (!(node.playbackOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("playback")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionCandidateResultAudio::playbackOr"); }
    if (!(node.playbackOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("playback")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionCandidateResultAudio::playbackOr"); }
    return {};
}

// Returns the name of the first getter of ProductionCandidateResult that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionCandidateResult& node, const QJsonObject& src) {
    if (!(node.sourceDurationMsOr(1234.5) == src.value(QLatin1StringView("sourceDurationMs")).toDouble(1234.5))) { return QStringLiteral("ProductionCandidateResult::sourceDurationMsOr"); }
    if (!(node.sourceDurationMsOr(-7.25) == src.value(QLatin1StringView("sourceDurationMs")).toDouble(-7.25))) { return QStringLiteral("ProductionCandidateResult::sourceDurationMsOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionGenerationRecipe that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionGenerationRecipe& node, const QJsonObject& src) {
    if (!(node.schemaVersionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("schemaVersion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipVersionGenerationRecipe::schemaVersionOr"); }
    if (!(node.schemaVersionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("schemaVersion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipVersionGenerationRecipe::schemaVersionOr"); }
    if (!(node.taskOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("task")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::taskOr"); }
    if (!(node.taskOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("task")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::taskOr"); }
    if (!(node.promptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::promptOr"); }
    if (!(node.promptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::promptOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::modelOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionGenerationRecipe::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionGenerationRecipe::durationMsOr"); }
    if (!(node.negativePromptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("negativePrompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::negativePromptOr"); }
    if (!(node.negativePromptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("negativePrompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::negativePromptOr"); }
    if (!(node.aspectRatioOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("aspectRatio")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::aspectRatioOr"); }
    if (!(node.aspectRatioOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("aspectRatio")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::aspectRatioOr"); }
    if (!(node.resolutionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("resolution")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionGenerationRecipe::resolutionOr"); }
    if (!(node.resolutionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("resolution")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionGenerationRecipe::resolutionOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("ClipVersionGenerationRecipe::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("ClipVersionGenerationRecipe::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("ClipVersionGenerationRecipe::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("ClipVersionGenerationRecipe::heightOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("ClipVersionGenerationRecipe::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("ClipVersionGenerationRecipe::strengthOr"); }
    if (!(node.numInferenceStepsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("numInferenceSteps")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipVersionGenerationRecipe::numInferenceStepsOr"); }
    if (!(node.numInferenceStepsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("numInferenceSteps")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipVersionGenerationRecipe::numInferenceStepsOr"); }
    if (!(node.seedOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipVersionGenerationRecipe::seedOr"); }
    if (!(node.seedOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipVersionGenerationRecipe::seedOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionLineDeliverySourceContextVoice that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionLineDeliverySourceContextVoice& node, const QJsonObject& src) {
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContextVoice::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContextVoice::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContextVoice::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContextVoice::modelOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContextVoice::voiceOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContextVoice::voiceOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionLineDeliverySourceContext that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionLineDeliverySourceContext& node, const QJsonObject& src) {
    if (!(node.scriptIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::scriptIdOr"); }
    if (!(node.scriptIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::scriptIdOr"); }
    if (!(node.lineIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lineId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::lineIdOr"); }
    if (!(node.lineIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lineId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::lineIdOr"); }
    if (!(node.speakerIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("speakerId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::speakerIdOr"); }
    if (!(node.speakerIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("speakerId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::speakerIdOr"); }
    if (!(node.textOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::textOr"); }
    if (!(node.textOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::textOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::directionOr"); }
    if (!(node.languageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("language")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::languageOr"); }
    if (!(node.languageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("language")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::languageOr"); }
    if (!(node.paceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("pace")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::paceOr"); }
    if (!(node.paceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("pace")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::paceOr"); }
    if (!(node.targetDurationMsOr(1234.5) == src.value(QLatin1StringView("targetDurationMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::targetDurationMsOr"); }
    if (!(node.targetDurationMsOr(-7.25) == src.value(QLatin1StringView("targetDurationMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionLineDeliverySourceContext::targetDurationMsOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionLineDelivery that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionLineDelivery& node, const QJsonObject& src) {
    if (!(node.actionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("action")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDelivery::actionOr"); }
    if (!(node.actionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("action")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDelivery::actionOr"); }
    if (!(node.modelTaskOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("modelTask")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDelivery::modelTaskOr"); }
    if (!(node.modelTaskOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("modelTask")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDelivery::modelTaskOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDelivery::requestIdOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDelivery::requestIdOr"); }
    if (!(node.instructionsOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("instructions")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionLineDelivery::instructionsOr"); }
    if (!(node.instructionsOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("instructions")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionLineDelivery::instructionsOr"); }
    if (!(node.speedOr(1234.5) == src.value(QLatin1StringView("speed")).toDouble(1234.5))) { return QStringLiteral("ClipVersionLineDelivery::speedOr"); }
    if (!(node.speedOr(-7.25) == src.value(QLatin1StringView("speed")).toDouble(-7.25))) { return QStringLiteral("ClipVersionLineDelivery::speedOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionSourceMapping that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionSourceMapping& node, const QJsonObject& src) {
    if (!(node.inPointMsOr(1234.5) == src.value(QLatin1StringView("inPointMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionSourceMapping::inPointMsOr"); }
    if (!(node.inPointMsOr(-7.25) == src.value(QLatin1StringView("inPointMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionSourceMapping::inPointMsOr"); }
    if (!(node.outPointMsOr(1234.5) == src.value(QLatin1StringView("outPointMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionSourceMapping::outPointMsOr"); }
    if (!(node.outPointMsOr(-7.25) == src.value(QLatin1StringView("outPointMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionSourceMapping::outPointMsOr"); }
    if (!(node.speedMultiplierOr(1234.5) == src.value(QLatin1StringView("speedMultiplier")).toDouble(1234.5))) { return QStringLiteral("ClipVersionSourceMapping::speedMultiplierOr"); }
    if (!(node.speedMultiplierOr(-7.25) == src.value(QLatin1StringView("speedMultiplier")).toDouble(-7.25))) { return QStringLiteral("ClipVersionSourceMapping::speedMultiplierOr"); }
    if (!(node.speedBakedOr(true) == src.value(QLatin1StringView("speedBaked")).toBool(true))) { return QStringLiteral("ClipVersionSourceMapping::speedBakedOr"); }
    if (!(node.speedBakedOr(false) == src.value(QLatin1StringView("speedBaked")).toBool(false))) { return QStringLiteral("ClipVersionSourceMapping::speedBakedOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionMediaEditSourceContext that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionMediaEditSourceContext& node, const QJsonObject& src) {
    if (!(node.sequenceIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sequenceId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sequenceIdOr"); }
    if (!(node.sequenceIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sequenceId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sequenceIdOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::clipIdOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::clipIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceAssetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceAssetIdOr"); }
    if (!(node.sourceTakeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceTakeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceTakeIdOr"); }
    if (!(node.sourceTakeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceTakeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceTakeIdOr"); }
    if (!(node.sourceStartMsOr(1234.5) == src.value(QLatin1StringView("sourceStartMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceStartMsOr"); }
    if (!(node.sourceStartMsOr(-7.25) == src.value(QLatin1StringView("sourceStartMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceStartMsOr"); }
    if (!(node.sourceEndMsOr(1234.5) == src.value(QLatin1StringView("sourceEndMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceEndMsOr"); }
    if (!(node.sourceEndMsOr(-7.25) == src.value(QLatin1StringView("sourceEndMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionMediaEditSourceContext::sourceEndMsOr"); }
    if (!(node.timelineStartMsOr(1234.5) == src.value(QLatin1StringView("timelineStartMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionMediaEditSourceContext::timelineStartMsOr"); }
    if (!(node.timelineStartMsOr(-7.25) == src.value(QLatin1StringView("timelineStartMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionMediaEditSourceContext::timelineStartMsOr"); }
    if (!(node.timelineDurationMsOr(1234.5) == src.value(QLatin1StringView("timelineDurationMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersionMediaEditSourceContext::timelineDurationMsOr"); }
    if (!(node.timelineDurationMsOr(-7.25) == src.value(QLatin1StringView("timelineDurationMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersionMediaEditSourceContext::timelineDurationMsOr"); }
    if (!(node.speedMultiplierOr(1234.5) == src.value(QLatin1StringView("speedMultiplier")).toDouble(1234.5))) { return QStringLiteral("ClipVersionMediaEditSourceContext::speedMultiplierOr"); }
    if (!(node.speedMultiplierOr(-7.25) == src.value(QLatin1StringView("speedMultiplier")).toDouble(-7.25))) { return QStringLiteral("ClipVersionMediaEditSourceContext::speedMultiplierOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersionMediaEdit that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersionMediaEdit& node, const QJsonObject& src) {
    if (!(node.actionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("action")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::actionOr"); }
    if (!(node.actionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("action")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::actionOr"); }
    if (!(node.modelTaskOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("modelTask")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::modelTaskOr"); }
    if (!(node.modelTaskOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("modelTask")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::modelTaskOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::requestIdOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::requestIdOr"); }
    if (!(node.instructionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("instruction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::instructionOr"); }
    if (!(node.instructionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("instruction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::instructionOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::modelOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("ClipVersionMediaEdit::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("ClipVersionMediaEdit::strengthOr"); }
    if (!(node.resolutionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("resolution")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersionMediaEdit::resolutionOr"); }
    if (!(node.resolutionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("resolution")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersionMediaEdit::resolutionOr"); }
    return {};
}

// Returns the name of the first getter of MusicKey that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MusicKey& node, const QJsonObject& src) {
    if (!(node.tonicOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("tonic")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicKey::tonicOr"); }
    if (!(node.tonicOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("tonic")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicKey::tonicOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicKey::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicKey::modeOr"); }
    return {};
}

// Returns the name of the first getter of MusicGenerationRecordSplice that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MusicGenerationRecordSplice& node, const QJsonObject& src) {
    if (!(node.parentAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parentAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecordSplice::parentAssetIdOr"); }
    if (!(node.parentAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parentAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecordSplice::parentAssetIdOr"); }
    if (!(node.startFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("startFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecordSplice::startFrameOr"); }
    if (!(node.startFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("startFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecordSplice::startFrameOr"); }
    if (!(node.endFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("endFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecordSplice::endFrameOr"); }
    if (!(node.endFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("endFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecordSplice::endFrameOr"); }
    if (!(node.crossfadeFramesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("crossfadeFrames")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecordSplice::crossfadeFramesOr"); }
    if (!(node.crossfadeFramesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("crossfadeFrames")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecordSplice::crossfadeFramesOr"); }
    if (!(node.parentResampledOr(true) == src.value(QLatin1StringView("parentResampled")).toBool(true))) { return QStringLiteral("MusicGenerationRecordSplice::parentResampledOr"); }
    if (!(node.parentResampledOr(false) == src.value(QLatin1StringView("parentResampled")).toBool(false))) { return QStringLiteral("MusicGenerationRecordSplice::parentResampledOr"); }
    return {};
}

// Returns the name of the first getter of MusicGenerationRecordAlignment that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MusicGenerationRecordAlignment& node, const QJsonObject& src) {
    if (!(node.offsetFramesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("offsetFrames")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecordAlignment::offsetFramesOr"); }
    if (!(node.offsetFramesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("offsetFrames")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecordAlignment::offsetFramesOr"); }
    if (!(node.correctedOr(true) == src.value(QLatin1StringView("corrected")).toBool(true))) { return QStringLiteral("MusicGenerationRecordAlignment::correctedOr"); }
    if (!(node.correctedOr(false) == src.value(QLatin1StringView("corrected")).toBool(false))) { return QStringLiteral("MusicGenerationRecordAlignment::correctedOr"); }
    if (!(node.confidenceOr(1234.5) == src.value(QLatin1StringView("confidence")).toDouble(1234.5))) { return QStringLiteral("MusicGenerationRecordAlignment::confidenceOr"); }
    if (!(node.confidenceOr(-7.25) == src.value(QLatin1StringView("confidence")).toDouble(-7.25))) { return QStringLiteral("MusicGenerationRecordAlignment::confidenceOr"); }
    if (!(node.tempoRatioOr(1234.5) == src.value(QLatin1StringView("tempoRatio")).toDouble(1234.5))) { return QStringLiteral("MusicGenerationRecordAlignment::tempoRatioOr"); }
    if (!(node.tempoRatioOr(-7.25) == src.value(QLatin1StringView("tempoRatio")).toDouble(-7.25))) { return QStringLiteral("MusicGenerationRecordAlignment::tempoRatioOr"); }
    if (!(node.lastBeatErrorMsOr(1234.5) == src.value(QLatin1StringView("lastBeatErrorMs")).toDouble(1234.5))) { return QStringLiteral("MusicGenerationRecordAlignment::lastBeatErrorMsOr"); }
    if (!(node.lastBeatErrorMsOr(-7.25) == src.value(QLatin1StringView("lastBeatErrorMs")).toDouble(-7.25))) { return QStringLiteral("MusicGenerationRecordAlignment::lastBeatErrorMsOr"); }
    if (!(node.driftingOr(true) == src.value(QLatin1StringView("drifting")).toBool(true))) { return QStringLiteral("MusicGenerationRecordAlignment::driftingOr"); }
    if (!(node.driftingOr(false) == src.value(QLatin1StringView("drifting")).toBool(false))) { return QStringLiteral("MusicGenerationRecordAlignment::driftingOr"); }
    return {};
}

// Returns the name of the first getter of MusicGenerationRecord that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MusicGenerationRecord& node, const QJsonObject& src) {
    if (!(node.taskOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("task")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::taskOr"); }
    if (!(node.taskOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("task")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::taskOr"); }
    if (!(node.backendOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("backend")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::backendOr"); }
    if (!(node.backendOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("backend")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::backendOr"); }
    if (!(node.lmModelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lmModel")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::lmModelOr"); }
    if (!(node.lmModelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lmModel")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::lmModelOr"); }
    if (!(node.stepsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("steps")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::stepsOr"); }
    if (!(node.stepsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("steps")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::stepsOr"); }
    if (!(node.instructionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("instruction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::instructionOr"); }
    if (!(node.instructionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("instruction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::instructionOr"); }
    if (!(node.trackRoleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("trackRole")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::trackRoleOr"); }
    if (!(node.trackRoleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("trackRole")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::trackRoleOr"); }
    if (!(node.bpmOr(1234.5) == src.value(QLatin1StringView("bpm")).toDouble(1234.5))) { return QStringLiteral("MusicGenerationRecord::bpmOr"); }
    if (!(node.bpmOr(-7.25) == src.value(QLatin1StringView("bpm")).toDouble(-7.25))) { return QStringLiteral("MusicGenerationRecord::bpmOr"); }
    if (!(node.beatsPerBarOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("beatsPerBar")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::beatsPerBarOr"); }
    if (!(node.beatsPerBarOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("beatsPerBar")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::beatsPerBarOr"); }
    if (!(node.beatUnitOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("beatUnit")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::beatUnitOr"); }
    if (!(node.beatUnitOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("beatUnit")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::beatUnitOr"); }
    if (!(node.seedOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::seedOr"); }
    if (!(node.seedOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::seedOr"); }
    if (!(node.audioCodesOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("audioCodes")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::audioCodesOr"); }
    if (!(node.audioCodesOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("audioCodes")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::audioCodesOr"); }
    if (!(node.candidateIndexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("candidateIndex")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::candidateIndexOr"); }
    if (!(node.candidateIndexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("candidateIndex")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::candidateIndexOr"); }
    if (!(node.segmentIndexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("segmentIndex")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::segmentIndexOr"); }
    if (!(node.segmentIndexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("segmentIndex")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::segmentIndexOr"); }
    if (!(node.targetStartFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("targetStartFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::targetStartFrameOr"); }
    if (!(node.targetStartFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("targetStartFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::targetStartFrameOr"); }
    if (!(node.targetEndFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("targetEndFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::targetEndFrameOr"); }
    if (!(node.targetEndFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("targetEndFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::targetEndFrameOr"); }
    if (!(node.contextAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("contextAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MusicGenerationRecord::contextAssetIdOr"); }
    if (!(node.contextAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("contextAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MusicGenerationRecord::contextAssetIdOr"); }
    if (!(node.contextStartFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("contextStartFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::contextStartFrameOr"); }
    if (!(node.contextStartFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("contextStartFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::contextStartFrameOr"); }
    if (!(node.contextEndFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("contextEndFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::contextEndFrameOr"); }
    if (!(node.contextEndFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("contextEndFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::contextEndFrameOr"); }
    if (!(node.requestFramesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("requestFrames")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MusicGenerationRecord::requestFramesOr"); }
    if (!(node.requestFramesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("requestFrames")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MusicGenerationRecord::requestFramesOr"); }
    if (!(node.gainDbOr(1234.5) == src.value(QLatin1StringView("gainDb")).toDouble(1234.5))) { return QStringLiteral("MusicGenerationRecord::gainDbOr"); }
    if (!(node.gainDbOr(-7.25) == src.value(QLatin1StringView("gainDb")).toDouble(-7.25))) { return QStringLiteral("MusicGenerationRecord::gainDbOr"); }
    return {};
}

// Returns the name of the first getter of ClipVersion that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVersion& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::idOr"); }
    if (!(node.createdAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("createdAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::createdAtOr"); }
    if (!(node.createdAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("createdAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::createdAtOr"); }
    if (!(node.jobIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("jobId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::jobIdOr"); }
    if (!(node.jobIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("jobId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::jobIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::assetIdOr"); }
    if (!(node.workflowUpdatedAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflowUpdatedAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::workflowUpdatedAtOr"); }
    if (!(node.workflowUpdatedAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflowUpdatedAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::workflowUpdatedAtOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::dependencyHashOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::dependencyHashOr"); }
    if (!(node.costCreditsOr(1234.5) == src.value(QLatin1StringView("costCredits")).toDouble(1234.5))) { return QStringLiteral("ClipVersion::costCreditsOr"); }
    if (!(node.costCreditsOr(-7.25) == src.value(QLatin1StringView("costCredits")).toDouble(-7.25))) { return QStringLiteral("ClipVersion::costCreditsOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipVersion::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipVersion::durationMsOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::statusOr"); }
    if (!(node.favoriteOr(true) == src.value(QLatin1StringView("favorite")).toBool(true))) { return QStringLiteral("ClipVersion::favoriteOr"); }
    if (!(node.favoriteOr(false) == src.value(QLatin1StringView("favorite")).toBool(false))) { return QStringLiteral("ClipVersion::favoriteOr"); }
    if (!(node.labelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::labelOr"); }
    if (!(node.labelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::labelOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::sourceOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::modelOr"); }
    if (!(node.promptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::promptOr"); }
    if (!(node.promptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::promptOr"); }
    if (!(node.negativePromptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("negativePrompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::negativePromptOr"); }
    if (!(node.negativePromptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("negativePrompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::negativePromptOr"); }
    if (!(node.parentTakeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parentTakeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::parentTakeIdOr"); }
    if (!(node.parentTakeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parentTakeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::parentTakeIdOr"); }
    if (!(node.candidateIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("candidateId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::candidateIdOr"); }
    if (!(node.candidateIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("candidateId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::candidateIdOr"); }
    if (!(node.batchIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("batchId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::batchIdOr"); }
    if (!(node.batchIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("batchId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::batchIdOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::requestIdOr"); }
    if (!(node.requestIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("requestId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::requestIdOr"); }
    if (!(node.variationIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("variationId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVersion::variationIdOr"); }
    if (!(node.variationIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("variationId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVersion::variationIdOr"); }
    if (!(node.variationIndexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("variationIndex")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipVersion::variationIndexOr"); }
    if (!(node.variationIndexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("variationIndex")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipVersion::variationIndexOr"); }
    return {};
}

// Returns the name of the first getter of ClipEchoEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipEchoEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipEchoEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipEchoEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipEchoEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipEchoEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipEchoEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipEchoEffect::enabledOr"); }
    if (!(node.delayMsOr(1234.5) == src.value(QLatin1StringView("delayMs")).toDouble(1234.5))) { return QStringLiteral("ClipEchoEffect::delayMsOr"); }
    if (!(node.delayMsOr(-7.25) == src.value(QLatin1StringView("delayMs")).toDouble(-7.25))) { return QStringLiteral("ClipEchoEffect::delayMsOr"); }
    if (!(node.feedbackOr(1234.5) == src.value(QLatin1StringView("feedback")).toDouble(1234.5))) { return QStringLiteral("ClipEchoEffect::feedbackOr"); }
    if (!(node.feedbackOr(-7.25) == src.value(QLatin1StringView("feedback")).toDouble(-7.25))) { return QStringLiteral("ClipEchoEffect::feedbackOr"); }
    if (!(node.mixOr(1234.5) == src.value(QLatin1StringView("mix")).toDouble(1234.5))) { return QStringLiteral("ClipEchoEffect::mixOr"); }
    if (!(node.mixOr(-7.25) == src.value(QLatin1StringView("mix")).toDouble(-7.25))) { return QStringLiteral("ClipEchoEffect::mixOr"); }
    return {};
}

// Returns the name of the first getter of ClipReverbEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipReverbEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipReverbEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipReverbEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipReverbEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipReverbEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipReverbEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipReverbEffect::enabledOr"); }
    if (!(node.decaySecOr(1234.5) == src.value(QLatin1StringView("decaySec")).toDouble(1234.5))) { return QStringLiteral("ClipReverbEffect::decaySecOr"); }
    if (!(node.decaySecOr(-7.25) == src.value(QLatin1StringView("decaySec")).toDouble(-7.25))) { return QStringLiteral("ClipReverbEffect::decaySecOr"); }
    if (!(node.mixOr(1234.5) == src.value(QLatin1StringView("mix")).toDouble(1234.5))) { return QStringLiteral("ClipReverbEffect::mixOr"); }
    if (!(node.mixOr(-7.25) == src.value(QLatin1StringView("mix")).toDouble(-7.25))) { return QStringLiteral("ClipReverbEffect::mixOr"); }
    return {};
}

// Returns the name of the first getter of ClipDistortionEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDistortionEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDistortionEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDistortionEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDistortionEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDistortionEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipDistortionEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipDistortionEffect::enabledOr"); }
    if (!(node.driveDbOr(1234.5) == src.value(QLatin1StringView("driveDb")).toDouble(1234.5))) { return QStringLiteral("ClipDistortionEffect::driveDbOr"); }
    if (!(node.driveDbOr(-7.25) == src.value(QLatin1StringView("driveDb")).toDouble(-7.25))) { return QStringLiteral("ClipDistortionEffect::driveDbOr"); }
    if (!(node.outputDbOr(1234.5) == src.value(QLatin1StringView("outputDb")).toDouble(1234.5))) { return QStringLiteral("ClipDistortionEffect::outputDbOr"); }
    if (!(node.outputDbOr(-7.25) == src.value(QLatin1StringView("outputDb")).toDouble(-7.25))) { return QStringLiteral("ClipDistortionEffect::outputDbOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransformPosition that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransformPosition& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipTransformPosition::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipTransformPosition::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipTransformPosition::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipTransformPosition::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransformScale that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransformScale& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipTransformScale::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipTransformScale::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipTransformScale::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipTransformScale::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransformAnchor that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransformAnchor& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipTransformAnchor::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipTransformAnchor::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipTransformAnchor::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipTransformAnchor::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransform that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransform& node, const QJsonObject& src) {
    if (!(node.rotationOr(1234.5) == src.value(QLatin1StringView("rotation")).toDouble(1234.5))) { return QStringLiteral("ClipTransform::rotationOr"); }
    if (!(node.rotationOr(-7.25) == src.value(QLatin1StringView("rotation")).toDouble(-7.25))) { return QStringLiteral("ClipTransform::rotationOr"); }
    if (!(node.rotationXOr(1234.5) == src.value(QLatin1StringView("rotationX")).toDouble(1234.5))) { return QStringLiteral("ClipTransform::rotationXOr"); }
    if (!(node.rotationXOr(-7.25) == src.value(QLatin1StringView("rotationX")).toDouble(-7.25))) { return QStringLiteral("ClipTransform::rotationXOr"); }
    if (!(node.rotationYOr(1234.5) == src.value(QLatin1StringView("rotationY")).toDouble(1234.5))) { return QStringLiteral("ClipTransform::rotationYOr"); }
    if (!(node.rotationYOr(-7.25) == src.value(QLatin1StringView("rotationY")).toDouble(-7.25))) { return QStringLiteral("ClipTransform::rotationYOr"); }
    if (!(node.perspectiveOr(1234.5) == src.value(QLatin1StringView("perspective")).toDouble(1234.5))) { return QStringLiteral("ClipTransform::perspectiveOr"); }
    if (!(node.perspectiveOr(-7.25) == src.value(QLatin1StringView("perspective")).toDouble(-7.25))) { return QStringLiteral("ClipTransform::perspectiveOr"); }
    if (!(node.depthPxOr(1234.5) == src.value(QLatin1StringView("depthPx")).toDouble(1234.5))) { return QStringLiteral("ClipTransform::depthPxOr"); }
    if (!(node.depthPxOr(-7.25) == src.value(QLatin1StringView("depthPx")).toDouble(-7.25))) { return QStringLiteral("ClipTransform::depthPxOr"); }
    return {};
}

// Returns the name of the first getter of AnimationKeyframe that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AnimationKeyframe& node, const QJsonObject& src) {
    if (!(node.tOr(1234.5) == src.value(QLatin1StringView("t")).toDouble(1234.5))) { return QStringLiteral("AnimationKeyframe::tOr"); }
    if (!(node.tOr(-7.25) == src.value(QLatin1StringView("t")).toDouble(-7.25))) { return QStringLiteral("AnimationKeyframe::tOr"); }
    if (!(node.valueOr(1234.5) == src.value(QLatin1StringView("value")).toDouble(1234.5))) { return QStringLiteral("AnimationKeyframe::valueOr"); }
    if (!(node.valueOr(-7.25) == src.value(QLatin1StringView("value")).toDouble(-7.25))) { return QStringLiteral("AnimationKeyframe::valueOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AnimationKeyframe::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AnimationKeyframe::easingOr"); }
    if (!(node.sourceMsOr(1234.5) == src.value(QLatin1StringView("sourceMs")).toDouble(1234.5))) { return QStringLiteral("AnimationKeyframe::sourceMsOr"); }
    if (!(node.sourceMsOr(-7.25) == src.value(QLatin1StringView("sourceMs")).toDouble(-7.25))) { return QStringLiteral("AnimationKeyframe::sourceMsOr"); }
    return {};
}

// Returns the name of the first getter of AnimationPropertyCurve that differs from the read of `src`, or an empty string.
inline QString checkGetters(const AnimationPropertyCurve& node, const QJsonObject& src) {
    if (!(node.propertyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("property")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("AnimationPropertyCurve::propertyOr"); }
    if (!(node.propertyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("property")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("AnimationPropertyCurve::propertyOr"); }
    return {};
}

// Returns the name of the first getter of ClipBypassedFixedEffectsOpacity that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipBypassedFixedEffectsOpacity& node, const QJsonObject& src) {
    if (!(node.opacityOr(1234.5) == src.value(QLatin1StringView("opacity")).toDouble(1234.5))) { return QStringLiteral("ClipBypassedFixedEffectsOpacity::opacityOr"); }
    if (!(node.opacityOr(-7.25) == src.value(QLatin1StringView("opacity")).toDouble(-7.25))) { return QStringLiteral("ClipBypassedFixedEffectsOpacity::opacityOr"); }
    return {};
}

// Returns the name of the first getter of ClipBypassedFixedEffectsVolume that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipBypassedFixedEffectsVolume& node, const QJsonObject& src) {
    if (!(node.volumeDbOr(1234.5) == src.value(QLatin1StringView("volumeDb")).toDouble(1234.5))) { return QStringLiteral("ClipBypassedFixedEffectsVolume::volumeDbOr"); }
    if (!(node.volumeDbOr(-7.25) == src.value(QLatin1StringView("volumeDb")).toDouble(-7.25))) { return QStringLiteral("ClipBypassedFixedEffectsVolume::volumeDbOr"); }
    return {};
}

// Returns the name of the first getter of ClipLayoutPaddingOption1 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipLayoutPaddingOption1& node, const QJsonObject& src) {
    if (!(node.topOr(1234.5) == src.value(QLatin1StringView("top")).toDouble(1234.5))) { return QStringLiteral("ClipLayoutPaddingOption1::topOr"); }
    if (!(node.topOr(-7.25) == src.value(QLatin1StringView("top")).toDouble(-7.25))) { return QStringLiteral("ClipLayoutPaddingOption1::topOr"); }
    if (!(node.rightOr(1234.5) == src.value(QLatin1StringView("right")).toDouble(1234.5))) { return QStringLiteral("ClipLayoutPaddingOption1::rightOr"); }
    if (!(node.rightOr(-7.25) == src.value(QLatin1StringView("right")).toDouble(-7.25))) { return QStringLiteral("ClipLayoutPaddingOption1::rightOr"); }
    if (!(node.bottomOr(1234.5) == src.value(QLatin1StringView("bottom")).toDouble(1234.5))) { return QStringLiteral("ClipLayoutPaddingOption1::bottomOr"); }
    if (!(node.bottomOr(-7.25) == src.value(QLatin1StringView("bottom")).toDouble(-7.25))) { return QStringLiteral("ClipLayoutPaddingOption1::bottomOr"); }
    if (!(node.leftOr(1234.5) == src.value(QLatin1StringView("left")).toDouble(1234.5))) { return QStringLiteral("ClipLayoutPaddingOption1::leftOr"); }
    if (!(node.leftOr(-7.25) == src.value(QLatin1StringView("left")).toDouble(-7.25))) { return QStringLiteral("ClipLayoutPaddingOption1::leftOr"); }
    return {};
}

// Returns the name of the first getter of ClipLayout that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipLayout& node, const QJsonObject& src) {
    if (!(node.displayOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("display")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLayout::displayOr"); }
    if (!(node.displayOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("display")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLayout::displayOr"); }
    if (!(node.flexDirectionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("flexDirection")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLayout::flexDirectionOr"); }
    if (!(node.flexDirectionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("flexDirection")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLayout::flexDirectionOr"); }
    if (!(node.justifyContentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("justifyContent")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLayout::justifyContentOr"); }
    if (!(node.justifyContentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("justifyContent")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLayout::justifyContentOr"); }
    if (!(node.alignItemsOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("alignItems")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLayout::alignItemsOr"); }
    if (!(node.alignItemsOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("alignItems")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLayout::alignItemsOr"); }
    if (!(node.alignContentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("alignContent")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLayout::alignContentOr"); }
    if (!(node.alignContentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("alignContent")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLayout::alignContentOr"); }
    if (!(node.flexWrapOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("flexWrap")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLayout::flexWrapOr"); }
    if (!(node.flexWrapOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("flexWrap")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLayout::flexWrapOr"); }
    if (!(node.gapOr(1234.5) == src.value(QLatin1StringView("gap")).toDouble(1234.5))) { return QStringLiteral("ClipLayout::gapOr"); }
    if (!(node.gapOr(-7.25) == src.value(QLatin1StringView("gap")).toDouble(-7.25))) { return QStringLiteral("ClipLayout::gapOr"); }
    if (!(node.rowGapOr(1234.5) == src.value(QLatin1StringView("rowGap")).toDouble(1234.5))) { return QStringLiteral("ClipLayout::rowGapOr"); }
    if (!(node.rowGapOr(-7.25) == src.value(QLatin1StringView("rowGap")).toDouble(-7.25))) { return QStringLiteral("ClipLayout::rowGapOr"); }
    if (!(node.columnGapOr(1234.5) == src.value(QLatin1StringView("columnGap")).toDouble(1234.5))) { return QStringLiteral("ClipLayout::columnGapOr"); }
    if (!(node.columnGapOr(-7.25) == src.value(QLatin1StringView("columnGap")).toDouble(-7.25))) { return QStringLiteral("ClipLayout::columnGapOr"); }
    return {};
}

// Returns the name of the first getter of ClipFlexItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipFlexItem& node, const QJsonObject& src) {
    if (!(node.growOr(1234.5) == src.value(QLatin1StringView("grow")).toDouble(1234.5))) { return QStringLiteral("ClipFlexItem::growOr"); }
    if (!(node.growOr(-7.25) == src.value(QLatin1StringView("grow")).toDouble(-7.25))) { return QStringLiteral("ClipFlexItem::growOr"); }
    if (!(node.shrinkOr(1234.5) == src.value(QLatin1StringView("shrink")).toDouble(1234.5))) { return QStringLiteral("ClipFlexItem::shrinkOr"); }
    if (!(node.shrinkOr(-7.25) == src.value(QLatin1StringView("shrink")).toDouble(-7.25))) { return QStringLiteral("ClipFlexItem::shrinkOr"); }
    if (!(node.alignSelfOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("alignSelf")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipFlexItem::alignSelfOr"); }
    if (!(node.alignSelfOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("alignSelf")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipFlexItem::alignSelfOr"); }
    if (!(node.positionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("position")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipFlexItem::positionOr"); }
    if (!(node.positionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("position")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipFlexItem::positionOr"); }
    return {};
}

// Returns the name of the first getter of ClipRepeaterPositionStep that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipRepeaterPositionStep& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipRepeaterPositionStep::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipRepeaterPositionStep::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipRepeaterPositionStep::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipRepeaterPositionStep::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipRepeaterRowStep that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipRepeaterRowStep& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipRepeaterRowStep::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipRepeaterRowStep::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipRepeaterRowStep::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipRepeaterRowStep::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipRepeaterColorStep that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipRepeaterColorStep& node, const QJsonObject& src) {
    if (!(node.hueDegreesOr(1234.5) == src.value(QLatin1StringView("hueDegrees")).toDouble(1234.5))) { return QStringLiteral("ClipRepeaterColorStep::hueDegreesOr"); }
    if (!(node.hueDegreesOr(-7.25) == src.value(QLatin1StringView("hueDegrees")).toDouble(-7.25))) { return QStringLiteral("ClipRepeaterColorStep::hueDegreesOr"); }
    if (!(node.brightnessOr(1234.5) == src.value(QLatin1StringView("brightness")).toDouble(1234.5))) { return QStringLiteral("ClipRepeaterColorStep::brightnessOr"); }
    if (!(node.brightnessOr(-7.25) == src.value(QLatin1StringView("brightness")).toDouble(-7.25))) { return QStringLiteral("ClipRepeaterColorStep::brightnessOr"); }
    return {};
}

// Returns the name of the first getter of ClipRepeater that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipRepeater& node, const QJsonObject& src) {
    if (!(node.countOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("count")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipRepeater::countOr"); }
    if (!(node.countOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("count")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipRepeater::countOr"); }
    if (!(node.columnsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("columns")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipRepeater::columnsOr"); }
    if (!(node.columnsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("columns")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipRepeater::columnsOr"); }
    if (!(node.timeStepMsOr(1234.5) == src.value(QLatin1StringView("timeStepMs")).toDouble(1234.5))) { return QStringLiteral("ClipRepeater::timeStepMsOr"); }
    if (!(node.timeStepMsOr(-7.25) == src.value(QLatin1StringView("timeStepMs")).toDouble(-7.25))) { return QStringLiteral("ClipRepeater::timeStepMsOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipMotionBlur that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipMotionBlur& node, const QJsonObject& src) {
    if (!(node.samplesPerFrameOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("samplesPerFrame")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClipMotionBlur::samplesPerFrameOr"); }
    if (!(node.samplesPerFrameOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("samplesPerFrame")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClipMotionBlur::samplesPerFrameOr"); }
    if (!(node.shutterAngleOr(1234.5) == src.value(QLatin1StringView("shutterAngle")).toDouble(1234.5))) { return QStringLiteral("TimelineClipMotionBlur::shutterAngleOr"); }
    if (!(node.shutterAngleOr(-7.25) == src.value(QLatin1StringView("shutterAngle")).toDouble(-7.25))) { return QStringLiteral("TimelineClipMotionBlur::shutterAngleOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipSteppedTime that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipSteppedTime& node, const QJsonObject& src) {
    if (!(node.fpsOr(1234.5) == src.value(QLatin1StringView("fps")).toDouble(1234.5))) { return QStringLiteral("TimelineClipSteppedTime::fpsOr"); }
    if (!(node.fpsOr(-7.25) == src.value(QLatin1StringView("fps")).toDouble(-7.25))) { return QStringLiteral("TimelineClipSteppedTime::fpsOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipTemporalEcho that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipTemporalEcho& node, const QJsonObject& src) {
    if (!(node.copiesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("copies")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClipTemporalEcho::copiesOr"); }
    if (!(node.copiesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("copies")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClipTemporalEcho::copiesOr"); }
    if (!(node.intervalMsOr(1234.5) == src.value(QLatin1StringView("intervalMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClipTemporalEcho::intervalMsOr"); }
    if (!(node.intervalMsOr(-7.25) == src.value(QLatin1StringView("intervalMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClipTemporalEcho::intervalMsOr"); }
    if (!(node.opacityDecayOr(1234.5) == src.value(QLatin1StringView("opacityDecay")).toDouble(1234.5))) { return QStringLiteral("TimelineClipTemporalEcho::opacityDecayOr"); }
    if (!(node.opacityDecayOr(-7.25) == src.value(QLatin1StringView("opacityDecay")).toDouble(-7.25))) { return QStringLiteral("TimelineClipTemporalEcho::opacityDecayOr"); }
    return {};
}

// Returns the name of the first getter of ClipCrop that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipCrop& node, const QJsonObject& src) {
    if (!(node.leftOr(1234.5) == src.value(QLatin1StringView("left")).toDouble(1234.5))) { return QStringLiteral("ClipCrop::leftOr"); }
    if (!(node.leftOr(-7.25) == src.value(QLatin1StringView("left")).toDouble(-7.25))) { return QStringLiteral("ClipCrop::leftOr"); }
    if (!(node.rightOr(1234.5) == src.value(QLatin1StringView("right")).toDouble(1234.5))) { return QStringLiteral("ClipCrop::rightOr"); }
    if (!(node.rightOr(-7.25) == src.value(QLatin1StringView("right")).toDouble(-7.25))) { return QStringLiteral("ClipCrop::rightOr"); }
    if (!(node.topOr(1234.5) == src.value(QLatin1StringView("top")).toDouble(1234.5))) { return QStringLiteral("ClipCrop::topOr"); }
    if (!(node.topOr(-7.25) == src.value(QLatin1StringView("top")).toDouble(-7.25))) { return QStringLiteral("ClipCrop::topOr"); }
    if (!(node.bottomOr(1234.5) == src.value(QLatin1StringView("bottom")).toDouble(1234.5))) { return QStringLiteral("ClipCrop::bottomOr"); }
    if (!(node.bottomOr(-7.25) == src.value(QLatin1StringView("bottom")).toDouble(-7.25))) { return QStringLiteral("ClipCrop::bottomOr"); }
    return {};
}

// Returns the name of the first getter of ClipDenoiseEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDenoiseEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDenoiseEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDenoiseEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDenoiseEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDenoiseEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipDenoiseEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipDenoiseEffect::enabledOr"); }
    if (!(node.lumaStrengthOr(1234.5) == src.value(QLatin1StringView("lumaStrength")).toDouble(1234.5))) { return QStringLiteral("ClipDenoiseEffect::lumaStrengthOr"); }
    if (!(node.lumaStrengthOr(-7.25) == src.value(QLatin1StringView("lumaStrength")).toDouble(-7.25))) { return QStringLiteral("ClipDenoiseEffect::lumaStrengthOr"); }
    if (!(node.chromaStrengthOr(1234.5) == src.value(QLatin1StringView("chromaStrength")).toDouble(1234.5))) { return QStringLiteral("ClipDenoiseEffect::chromaStrengthOr"); }
    if (!(node.chromaStrengthOr(-7.25) == src.value(QLatin1StringView("chromaStrength")).toDouble(-7.25))) { return QStringLiteral("ClipDenoiseEffect::chromaStrengthOr"); }
    if (!(node.temporalStrengthOr(1234.5) == src.value(QLatin1StringView("temporalStrength")).toDouble(1234.5))) { return QStringLiteral("ClipDenoiseEffect::temporalStrengthOr"); }
    if (!(node.temporalStrengthOr(-7.25) == src.value(QLatin1StringView("temporalStrength")).toDouble(-7.25))) { return QStringLiteral("ClipDenoiseEffect::temporalStrengthOr"); }
    if (!(node.radiusOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("radius")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipDenoiseEffect::radiusOr"); }
    if (!(node.radiusOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("radius")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipDenoiseEffect::radiusOr"); }
    return {};
}

// Returns the name of the first getter of ClipStabilizeAnalysisSource that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipStabilizeAnalysisSource& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStabilizeAnalysisSource::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStabilizeAnalysisSource::assetIdOr"); }
    if (!(node.mediaPathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mediaPath")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStabilizeAnalysisSource::mediaPathOr"); }
    if (!(node.mediaPathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mediaPath")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStabilizeAnalysisSource::mediaPathOr"); }
    return {};
}

// Returns the name of the first getter of ClipStabilizeAnalysisSamplesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipStabilizeAnalysisSamplesItem& node, const QJsonObject& src) {
    if (!(node.timeMsOr(1234.5) == src.value(QLatin1StringView("timeMs")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::timeMsOr"); }
    if (!(node.timeMsOr(-7.25) == src.value(QLatin1StringView("timeMs")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::timeMsOr"); }
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::yOr"); }
    if (!(node.angleOr(1234.5) == src.value(QLatin1StringView("angle")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::angleOr"); }
    if (!(node.angleOr(-7.25) == src.value(QLatin1StringView("angle")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::angleOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysisSamplesItem::scaleOr"); }
    return {};
}

// Returns the name of the first getter of ClipStabilizeAnalysis that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipStabilizeAnalysis& node, const QJsonObject& src) {
    if (!(node.versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipStabilizeAnalysis::versionOr"); }
    if (!(node.versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipStabilizeAnalysis::versionOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStabilizeAnalysis::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStabilizeAnalysis::kindOr"); }
    if (!(node.rangeStartMsOr(1234.5) == src.value(QLatin1StringView("rangeStartMs")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysis::rangeStartMsOr"); }
    if (!(node.rangeStartMsOr(-7.25) == src.value(QLatin1StringView("rangeStartMs")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysis::rangeStartMsOr"); }
    if (!(node.rangeEndMsOr(1234.5) == src.value(QLatin1StringView("rangeEndMs")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysis::rangeEndMsOr"); }
    if (!(node.rangeEndMsOr(-7.25) == src.value(QLatin1StringView("rangeEndMs")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysis::rangeEndMsOr"); }
    if (!(node.windowMsOr(1234.5) == src.value(QLatin1StringView("windowMs")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysis::windowMsOr"); }
    if (!(node.windowMsOr(-7.25) == src.value(QLatin1StringView("windowMs")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysis::windowMsOr"); }
    if (!(node.frameRateOr(1234.5) == src.value(QLatin1StringView("frameRate")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysis::frameRateOr"); }
    if (!(node.frameRateOr(-7.25) == src.value(QLatin1StringView("frameRate")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysis::frameRateOr"); }
    if (!(node.widthOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("width")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipStabilizeAnalysis::widthOr"); }
    if (!(node.widthOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("width")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipStabilizeAnalysis::widthOr"); }
    if (!(node.heightOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("height")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipStabilizeAnalysis::heightOr"); }
    if (!(node.heightOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("height")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipStabilizeAnalysis::heightOr"); }
    if (!(node.requiredZoomOr(1234.5) == src.value(QLatin1StringView("requiredZoom")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeAnalysis::requiredZoomOr"); }
    if (!(node.requiredZoomOr(-7.25) == src.value(QLatin1StringView("requiredZoom")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeAnalysis::requiredZoomOr"); }
    if (!(node.trackedFramesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("trackedFrames")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipStabilizeAnalysis::trackedFramesOr"); }
    if (!(node.trackedFramesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("trackedFrames")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipStabilizeAnalysis::trackedFramesOr"); }
    return {};
}

// Returns the name of the first getter of ClipStabilizeEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipStabilizeEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStabilizeEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStabilizeEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStabilizeEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStabilizeEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipStabilizeEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipStabilizeEffect::enabledOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeEffect::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeEffect::strengthOr"); }
    if (!(node.windowMsOr(1234.5) == src.value(QLatin1StringView("windowMs")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeEffect::windowMsOr"); }
    if (!(node.windowMsOr(-7.25) == src.value(QLatin1StringView("windowMs")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeEffect::windowMsOr"); }
    if (!(node.maxZoomOr(1234.5) == src.value(QLatin1StringView("maxZoom")).toDouble(1234.5))) { return QStringLiteral("ClipStabilizeEffect::maxZoomOr"); }
    if (!(node.maxZoomOr(-7.25) == src.value(QLatin1StringView("maxZoom")).toDouble(-7.25))) { return QStringLiteral("ClipStabilizeEffect::maxZoomOr"); }
    return {};
}

// Returns the name of the first getter of ClipDeflickerAnalysisSource that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDeflickerAnalysisSource& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDeflickerAnalysisSource::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDeflickerAnalysisSource::assetIdOr"); }
    if (!(node.mediaPathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mediaPath")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDeflickerAnalysisSource::mediaPathOr"); }
    if (!(node.mediaPathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mediaPath")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDeflickerAnalysisSource::mediaPathOr"); }
    return {};
}

// Returns the name of the first getter of ClipDeflickerAnalysisSamplesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDeflickerAnalysisSamplesItem& node, const QJsonObject& src) {
    if (!(node.timeMsOr(1234.5) == src.value(QLatin1StringView("timeMs")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysisSamplesItem::timeMsOr"); }
    if (!(node.timeMsOr(-7.25) == src.value(QLatin1StringView("timeMs")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysisSamplesItem::timeMsOr"); }
    if (!(node.stopsOr(1234.5) == src.value(QLatin1StringView("stops")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysisSamplesItem::stopsOr"); }
    if (!(node.stopsOr(-7.25) == src.value(QLatin1StringView("stops")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysisSamplesItem::stopsOr"); }
    return {};
}

// Returns the name of the first getter of ClipDeflickerAnalysis that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDeflickerAnalysis& node, const QJsonObject& src) {
    if (!(node.versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipDeflickerAnalysis::versionOr"); }
    if (!(node.versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipDeflickerAnalysis::versionOr"); }
    if (!(node.rangeStartMsOr(1234.5) == src.value(QLatin1StringView("rangeStartMs")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysis::rangeStartMsOr"); }
    if (!(node.rangeStartMsOr(-7.25) == src.value(QLatin1StringView("rangeStartMs")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysis::rangeStartMsOr"); }
    if (!(node.rangeEndMsOr(1234.5) == src.value(QLatin1StringView("rangeEndMs")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysis::rangeEndMsOr"); }
    if (!(node.rangeEndMsOr(-7.25) == src.value(QLatin1StringView("rangeEndMs")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysis::rangeEndMsOr"); }
    if (!(node.windowMsOr(1234.5) == src.value(QLatin1StringView("windowMs")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysis::windowMsOr"); }
    if (!(node.windowMsOr(-7.25) == src.value(QLatin1StringView("windowMs")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysis::windowMsOr"); }
    if (!(node.maxCorrectionOr(1234.5) == src.value(QLatin1StringView("maxCorrection")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysis::maxCorrectionOr"); }
    if (!(node.maxCorrectionOr(-7.25) == src.value(QLatin1StringView("maxCorrection")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysis::maxCorrectionOr"); }
    if (!(node.frameRateOr(1234.5) == src.value(QLatin1StringView("frameRate")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerAnalysis::frameRateOr"); }
    if (!(node.frameRateOr(-7.25) == src.value(QLatin1StringView("frameRate")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerAnalysis::frameRateOr"); }
    return {};
}

// Returns the name of the first getter of ClipDeflickerEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDeflickerEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDeflickerEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDeflickerEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDeflickerEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDeflickerEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipDeflickerEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipDeflickerEffect::enabledOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerEffect::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerEffect::strengthOr"); }
    if (!(node.windowMsOr(1234.5) == src.value(QLatin1StringView("windowMs")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerEffect::windowMsOr"); }
    if (!(node.windowMsOr(-7.25) == src.value(QLatin1StringView("windowMs")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerEffect::windowMsOr"); }
    if (!(node.maxCorrectionOr(1234.5) == src.value(QLatin1StringView("maxCorrection")).toDouble(1234.5))) { return QStringLiteral("ClipDeflickerEffect::maxCorrectionOr"); }
    if (!(node.maxCorrectionOr(-7.25) == src.value(QLatin1StringView("maxCorrection")).toDouble(-7.25))) { return QStringLiteral("ClipDeflickerEffect::maxCorrectionOr"); }
    return {};
}

// Returns the name of the first getter of ClipDebandEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDebandEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDebandEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDebandEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDebandEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDebandEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipDebandEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipDebandEffect::enabledOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("ClipDebandEffect::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("ClipDebandEffect::strengthOr"); }
    if (!(node.rangeOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("range")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipDebandEffect::rangeOr"); }
    if (!(node.rangeOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("range")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipDebandEffect::rangeOr"); }
    if (!(node.thresholdOr(1234.5) == src.value(QLatin1StringView("threshold")).toDouble(1234.5))) { return QStringLiteral("ClipDebandEffect::thresholdOr"); }
    if (!(node.thresholdOr(-7.25) == src.value(QLatin1StringView("threshold")).toDouble(-7.25))) { return QStringLiteral("ClipDebandEffect::thresholdOr"); }
    if (!(node.ditherOr(1234.5) == src.value(QLatin1StringView("dither")).toDouble(1234.5))) { return QStringLiteral("ClipDebandEffect::ditherOr"); }
    if (!(node.ditherOr(-7.25) == src.value(QLatin1StringView("dither")).toDouble(-7.25))) { return QStringLiteral("ClipDebandEffect::ditherOr"); }
    return {};
}

// Returns the name of the first getter of EffectMaskVertex that differs from the read of `src`, or an empty string.
inline QString checkGetters(const EffectMaskVertex& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("EffectMaskVertex::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("EffectMaskVertex::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("EffectMaskVertex::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("EffectMaskVertex::yOr"); }
    if (!(node.inXOr(1234.5) == src.value(QLatin1StringView("inX")).toDouble(1234.5))) { return QStringLiteral("EffectMaskVertex::inXOr"); }
    if (!(node.inXOr(-7.25) == src.value(QLatin1StringView("inX")).toDouble(-7.25))) { return QStringLiteral("EffectMaskVertex::inXOr"); }
    if (!(node.inYOr(1234.5) == src.value(QLatin1StringView("inY")).toDouble(1234.5))) { return QStringLiteral("EffectMaskVertex::inYOr"); }
    if (!(node.inYOr(-7.25) == src.value(QLatin1StringView("inY")).toDouble(-7.25))) { return QStringLiteral("EffectMaskVertex::inYOr"); }
    if (!(node.outXOr(1234.5) == src.value(QLatin1StringView("outX")).toDouble(1234.5))) { return QStringLiteral("EffectMaskVertex::outXOr"); }
    if (!(node.outXOr(-7.25) == src.value(QLatin1StringView("outX")).toDouble(-7.25))) { return QStringLiteral("EffectMaskVertex::outXOr"); }
    if (!(node.outYOr(1234.5) == src.value(QLatin1StringView("outY")).toDouble(1234.5))) { return QStringLiteral("EffectMaskVertex::outYOr"); }
    if (!(node.outYOr(-7.25) == src.value(QLatin1StringView("outY")).toDouble(-7.25))) { return QStringLiteral("EffectMaskVertex::outYOr"); }
    return {};
}

// Returns the name of the first getter of EffectMask that differs from the read of `src`, or an empty string.
inline QString checkGetters(const EffectMask& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EffectMask::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EffectMask::idOr"); }
    if (!(node.shapeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("shape")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EffectMask::shapeOr"); }
    if (!(node.shapeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("shape")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EffectMask::shapeOr"); }
    if (!(node.featherOr(1234.5) == src.value(QLatin1StringView("feather")).toDouble(1234.5))) { return QStringLiteral("EffectMask::featherOr"); }
    if (!(node.featherOr(-7.25) == src.value(QLatin1StringView("feather")).toDouble(-7.25))) { return QStringLiteral("EffectMask::featherOr"); }
    if (!(node.opacityOr(1234.5) == src.value(QLatin1StringView("opacity")).toDouble(1234.5))) { return QStringLiteral("EffectMask::opacityOr"); }
    if (!(node.opacityOr(-7.25) == src.value(QLatin1StringView("opacity")).toDouble(-7.25))) { return QStringLiteral("EffectMask::opacityOr"); }
    if (!(node.expansionOr(1234.5) == src.value(QLatin1StringView("expansion")).toDouble(1234.5))) { return QStringLiteral("EffectMask::expansionOr"); }
    if (!(node.expansionOr(-7.25) == src.value(QLatin1StringView("expansion")).toDouble(-7.25))) { return QStringLiteral("EffectMask::expansionOr"); }
    if (!(node.invertedOr(true) == src.value(QLatin1StringView("inverted")).toBool(true))) { return QStringLiteral("EffectMask::invertedOr"); }
    if (!(node.invertedOr(false) == src.value(QLatin1StringView("inverted")).toBool(false))) { return QStringLiteral("EffectMask::invertedOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EffectMask::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EffectMask::modeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("EffectMask::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("EffectMask::enabledOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EffectMask::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EffectMask::nameOr"); }
    return {};
}

// Returns the name of the first getter of ClipSecondaryColorEffectHueCurveItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipSecondaryColorEffectHueCurveItem& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffectHueCurveItem::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffectHueCurveItem::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffectHueCurveItem::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffectHueCurveItem::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipSecondaryColorEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipSecondaryColorEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipSecondaryColorEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipSecondaryColorEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipSecondaryColorEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipSecondaryColorEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipSecondaryColorEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipSecondaryColorEffect::enabledOr"); }
    if (!(node.hueCenterOr(1234.5) == src.value(QLatin1StringView("hueCenter")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::hueCenterOr"); }
    if (!(node.hueCenterOr(-7.25) == src.value(QLatin1StringView("hueCenter")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::hueCenterOr"); }
    if (!(node.hueWidthOr(1234.5) == src.value(QLatin1StringView("hueWidth")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::hueWidthOr"); }
    if (!(node.hueWidthOr(-7.25) == src.value(QLatin1StringView("hueWidth")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::hueWidthOr"); }
    if (!(node.hueSoftnessOr(1234.5) == src.value(QLatin1StringView("hueSoftness")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::hueSoftnessOr"); }
    if (!(node.hueSoftnessOr(-7.25) == src.value(QLatin1StringView("hueSoftness")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::hueSoftnessOr"); }
    if (!(node.rangeSoftnessOr(1234.5) == src.value(QLatin1StringView("rangeSoftness")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::rangeSoftnessOr"); }
    if (!(node.rangeSoftnessOr(-7.25) == src.value(QLatin1StringView("rangeSoftness")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::rangeSoftnessOr"); }
    if (!(node.saturationMinOr(1234.5) == src.value(QLatin1StringView("saturationMin")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::saturationMinOr"); }
    if (!(node.saturationMinOr(-7.25) == src.value(QLatin1StringView("saturationMin")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::saturationMinOr"); }
    if (!(node.saturationMaxOr(1234.5) == src.value(QLatin1StringView("saturationMax")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::saturationMaxOr"); }
    if (!(node.saturationMaxOr(-7.25) == src.value(QLatin1StringView("saturationMax")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::saturationMaxOr"); }
    if (!(node.lightnessMinOr(1234.5) == src.value(QLatin1StringView("lightnessMin")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::lightnessMinOr"); }
    if (!(node.lightnessMinOr(-7.25) == src.value(QLatin1StringView("lightnessMin")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::lightnessMinOr"); }
    if (!(node.lightnessMaxOr(1234.5) == src.value(QLatin1StringView("lightnessMax")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::lightnessMaxOr"); }
    if (!(node.lightnessMaxOr(-7.25) == src.value(QLatin1StringView("lightnessMax")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::lightnessMaxOr"); }
    if (!(node.hueShiftOr(1234.5) == src.value(QLatin1StringView("hueShift")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::hueShiftOr"); }
    if (!(node.hueShiftOr(-7.25) == src.value(QLatin1StringView("hueShift")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::hueShiftOr"); }
    if (!(node.saturationOr(1234.5) == src.value(QLatin1StringView("saturation")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::saturationOr"); }
    if (!(node.saturationOr(-7.25) == src.value(QLatin1StringView("saturation")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::saturationOr"); }
    if (!(node.lightnessOr(1234.5) == src.value(QLatin1StringView("lightness")).toDouble(1234.5))) { return QStringLiteral("ClipSecondaryColorEffect::lightnessOr"); }
    if (!(node.lightnessOr(-7.25) == src.value(QLatin1StringView("lightness")).toDouble(-7.25))) { return QStringLiteral("ClipSecondaryColorEffect::lightnessOr"); }
    return {};
}

// Returns the name of the first getter of ClipExposureEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipExposureEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipExposureEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipExposureEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipExposureEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipExposureEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipExposureEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipExposureEffect::enabledOr"); }
    if (!(node.exposureOr(1234.5) == src.value(QLatin1StringView("exposure")).toDouble(1234.5))) { return QStringLiteral("ClipExposureEffect::exposureOr"); }
    if (!(node.exposureOr(-7.25) == src.value(QLatin1StringView("exposure")).toDouble(-7.25))) { return QStringLiteral("ClipExposureEffect::exposureOr"); }
    if (!(node.rolloffOr(1234.5) == src.value(QLatin1StringView("rolloff")).toDouble(1234.5))) { return QStringLiteral("ClipExposureEffect::rolloffOr"); }
    if (!(node.rolloffOr(-7.25) == src.value(QLatin1StringView("rolloff")).toDouble(-7.25))) { return QStringLiteral("ClipExposureEffect::rolloffOr"); }
    if (!(node.whitesOr(1234.5) == src.value(QLatin1StringView("whites")).toDouble(1234.5))) { return QStringLiteral("ClipExposureEffect::whitesOr"); }
    if (!(node.whitesOr(-7.25) == src.value(QLatin1StringView("whites")).toDouble(-7.25))) { return QStringLiteral("ClipExposureEffect::whitesOr"); }
    if (!(node.blacksOr(1234.5) == src.value(QLatin1StringView("blacks")).toDouble(1234.5))) { return QStringLiteral("ClipExposureEffect::blacksOr"); }
    if (!(node.blacksOr(-7.25) == src.value(QLatin1StringView("blacks")).toDouble(-7.25))) { return QStringLiteral("ClipExposureEffect::blacksOr"); }
    return {};
}

// Returns the name of the first getter of ClipHueSatCurvesEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipHueSatCurvesEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHueSatCurvesEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHueSatCurvesEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHueSatCurvesEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHueSatCurvesEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipHueSatCurvesEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipHueSatCurvesEffect::enabledOr"); }
    return {};
}

// Returns the name of the first getter of ClipColorEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipColorEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipColorEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipColorEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipColorEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipColorEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipColorEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipColorEffect::enabledOr"); }
    if (!(node.brightnessOr(1234.5) == src.value(QLatin1StringView("brightness")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::brightnessOr"); }
    if (!(node.brightnessOr(-7.25) == src.value(QLatin1StringView("brightness")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::brightnessOr"); }
    if (!(node.contrastOr(1234.5) == src.value(QLatin1StringView("contrast")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::contrastOr"); }
    if (!(node.contrastOr(-7.25) == src.value(QLatin1StringView("contrast")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::contrastOr"); }
    if (!(node.saturationOr(1234.5) == src.value(QLatin1StringView("saturation")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::saturationOr"); }
    if (!(node.saturationOr(-7.25) == src.value(QLatin1StringView("saturation")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::saturationOr"); }
    if (!(node.hueOr(1234.5) == src.value(QLatin1StringView("hue")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::hueOr"); }
    if (!(node.hueOr(-7.25) == src.value(QLatin1StringView("hue")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::hueOr"); }
    if (!(node.temperatureOr(1234.5) == src.value(QLatin1StringView("temperature")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::temperatureOr"); }
    if (!(node.temperatureOr(-7.25) == src.value(QLatin1StringView("temperature")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::temperatureOr"); }
    if (!(node.tintOr(1234.5) == src.value(QLatin1StringView("tint")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::tintOr"); }
    if (!(node.tintOr(-7.25) == src.value(QLatin1StringView("tint")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::tintOr"); }
    if (!(node.shadowsOr(1234.5) == src.value(QLatin1StringView("shadows")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::shadowsOr"); }
    if (!(node.shadowsOr(-7.25) == src.value(QLatin1StringView("shadows")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::shadowsOr"); }
    if (!(node.highlightsOr(1234.5) == src.value(QLatin1StringView("highlights")).toDouble(1234.5))) { return QStringLiteral("ClipColorEffect::highlightsOr"); }
    if (!(node.highlightsOr(-7.25) == src.value(QLatin1StringView("highlights")).toDouble(-7.25))) { return QStringLiteral("ClipColorEffect::highlightsOr"); }
    return {};
}

// Returns the name of the first getter of ClipBlurEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipBlurEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipBlurEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipBlurEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipBlurEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipBlurEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipBlurEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipBlurEffect::enabledOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("ClipBlurEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("ClipBlurEffect::radiusOr"); }
    if (!(node.sigmaOr(1234.5) == src.value(QLatin1StringView("sigma")).toDouble(1234.5))) { return QStringLiteral("ClipBlurEffect::sigmaOr"); }
    if (!(node.sigmaOr(-7.25) == src.value(QLatin1StringView("sigma")).toDouble(-7.25))) { return QStringLiteral("ClipBlurEffect::sigmaOr"); }
    return {};
}

// Returns the name of the first getter of ClipPixelateEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipPixelateEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipPixelateEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipPixelateEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipPixelateEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipPixelateEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipPixelateEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipPixelateEffect::enabledOr"); }
    if (!(node.cellSizeOr(1234.5) == src.value(QLatin1StringView("cellSize")).toDouble(1234.5))) { return QStringLiteral("ClipPixelateEffect::cellSizeOr"); }
    if (!(node.cellSizeOr(-7.25) == src.value(QLatin1StringView("cellSize")).toDouble(-7.25))) { return QStringLiteral("ClipPixelateEffect::cellSizeOr"); }
    return {};
}

// Returns the name of the first getter of ClipPosterizeEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipPosterizeEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipPosterizeEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipPosterizeEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipPosterizeEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipPosterizeEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipPosterizeEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipPosterizeEffect::enabledOr"); }
    if (!(node.levelsOr(1234.5) == src.value(QLatin1StringView("levels")).toDouble(1234.5))) { return QStringLiteral("ClipPosterizeEffect::levelsOr"); }
    if (!(node.levelsOr(-7.25) == src.value(QLatin1StringView("levels")).toDouble(-7.25))) { return QStringLiteral("ClipPosterizeEffect::levelsOr"); }
    return {};
}

// Returns the name of the first getter of ClipDirectionalBlurEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDirectionalBlurEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDirectionalBlurEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDirectionalBlurEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDirectionalBlurEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDirectionalBlurEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipDirectionalBlurEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipDirectionalBlurEffect::enabledOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("ClipDirectionalBlurEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("ClipDirectionalBlurEffect::radiusOr"); }
    if (!(node.angleOr(1234.5) == src.value(QLatin1StringView("angle")).toDouble(1234.5))) { return QStringLiteral("ClipDirectionalBlurEffect::angleOr"); }
    if (!(node.angleOr(-7.25) == src.value(QLatin1StringView("angle")).toDouble(-7.25))) { return QStringLiteral("ClipDirectionalBlurEffect::angleOr"); }
    return {};
}

// Returns the name of the first getter of ClipLensDistortionEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipLensDistortionEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLensDistortionEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLensDistortionEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLensDistortionEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLensDistortionEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipLensDistortionEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipLensDistortionEffect::enabledOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipLensDistortionEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipLensDistortionEffect::amountOr"); }
    return {};
}

// Returns the name of the first getter of ClipStylizeEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipStylizeEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStylizeEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStylizeEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStylizeEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStylizeEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipStylizeEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipStylizeEffect::enabledOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStylizeEffect::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStylizeEffect::modeOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipStylizeEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipStylizeEffect::amountOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("ClipStylizeEffect::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("ClipStylizeEffect::scaleOr"); }
    if (!(node.angleOr(1234.5) == src.value(QLatin1StringView("angle")).toDouble(1234.5))) { return QStringLiteral("ClipStylizeEffect::angleOr"); }
    if (!(node.angleOr(-7.25) == src.value(QLatin1StringView("angle")).toDouble(-7.25))) { return QStringLiteral("ClipStylizeEffect::angleOr"); }
    if (!(node.timeOr(1234.5) == src.value(QLatin1StringView("time")).toDouble(1234.5))) { return QStringLiteral("ClipStylizeEffect::timeOr"); }
    if (!(node.timeOr(-7.25) == src.value(QLatin1StringView("time")).toDouble(-7.25))) { return QStringLiteral("ClipStylizeEffect::timeOr"); }
    if (!(node.animateOr(true) == src.value(QLatin1StringView("animate")).toBool(true))) { return QStringLiteral("ClipStylizeEffect::animateOr"); }
    if (!(node.animateOr(false) == src.value(QLatin1StringView("animate")).toBool(false))) { return QStringLiteral("ClipStylizeEffect::animateOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("ClipStylizeEffect::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("ClipStylizeEffect::seedOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipStylizeEffect::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipStylizeEffect::colorOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipStylizeEffect::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipStylizeEffect::softnessOr"); }
    return {};
}

// Returns the name of the first getter of ClipGeneratorEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipGeneratorEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratorEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratorEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratorEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratorEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipGeneratorEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipGeneratorEffect::enabledOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratorEffect::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratorEffect::modeOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratorEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratorEffect::amountOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratorEffect::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratorEffect::scaleOr"); }
    if (!(node.angleOr(1234.5) == src.value(QLatin1StringView("angle")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratorEffect::angleOr"); }
    if (!(node.angleOr(-7.25) == src.value(QLatin1StringView("angle")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratorEffect::angleOr"); }
    if (!(node.timeOr(1234.5) == src.value(QLatin1StringView("time")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratorEffect::timeOr"); }
    if (!(node.timeOr(-7.25) == src.value(QLatin1StringView("time")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratorEffect::timeOr"); }
    if (!(node.animateOr(true) == src.value(QLatin1StringView("animate")).toBool(true))) { return QStringLiteral("ClipGeneratorEffect::animateOr"); }
    if (!(node.animateOr(false) == src.value(QLatin1StringView("animate")).toBool(false))) { return QStringLiteral("ClipGeneratorEffect::animateOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratorEffect::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratorEffect::seedOr"); }
    if (!(node.colorAOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("colorA")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratorEffect::colorAOr"); }
    if (!(node.colorAOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("colorA")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratorEffect::colorAOr"); }
    if (!(node.colorBOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("colorB")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratorEffect::colorBOr"); }
    if (!(node.colorBOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("colorB")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratorEffect::colorBOr"); }
    return {};
}

// Returns the name of the first getter of ClipLutEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipLutEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLutEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLutEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLutEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLutEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipLutEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipLutEffect::enabledOr"); }
    if (!(node.cubeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("cube")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLutEffect::cubeOr"); }
    if (!(node.cubeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("cube")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLutEffect::cubeOr"); }
    if (!(node.intensityOr(1234.5) == src.value(QLatin1StringView("intensity")).toDouble(1234.5))) { return QStringLiteral("ClipLutEffect::intensityOr"); }
    if (!(node.intensityOr(-7.25) == src.value(QLatin1StringView("intensity")).toDouble(-7.25))) { return QStringLiteral("ClipLutEffect::intensityOr"); }
    return {};
}

// Returns the name of the first getter of ClipGlowEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipGlowEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGlowEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGlowEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGlowEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGlowEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipGlowEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipGlowEffect::enabledOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("ClipGlowEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("ClipGlowEffect::radiusOr"); }
    if (!(node.intensityOr(1234.5) == src.value(QLatin1StringView("intensity")).toDouble(1234.5))) { return QStringLiteral("ClipGlowEffect::intensityOr"); }
    if (!(node.intensityOr(-7.25) == src.value(QLatin1StringView("intensity")).toDouble(-7.25))) { return QStringLiteral("ClipGlowEffect::intensityOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGlowEffect::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGlowEffect::colorOr"); }
    return {};
}

// Returns the name of the first getter of ClipDropShadowEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipDropShadowEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDropShadowEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDropShadowEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDropShadowEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDropShadowEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipDropShadowEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipDropShadowEffect::enabledOr"); }
    if (!(node.offsetXOr(1234.5) == src.value(QLatin1StringView("offsetX")).toDouble(1234.5))) { return QStringLiteral("ClipDropShadowEffect::offsetXOr"); }
    if (!(node.offsetXOr(-7.25) == src.value(QLatin1StringView("offsetX")).toDouble(-7.25))) { return QStringLiteral("ClipDropShadowEffect::offsetXOr"); }
    if (!(node.offsetYOr(1234.5) == src.value(QLatin1StringView("offsetY")).toDouble(1234.5))) { return QStringLiteral("ClipDropShadowEffect::offsetYOr"); }
    if (!(node.offsetYOr(-7.25) == src.value(QLatin1StringView("offsetY")).toDouble(-7.25))) { return QStringLiteral("ClipDropShadowEffect::offsetYOr"); }
    if (!(node.blurOr(1234.5) == src.value(QLatin1StringView("blur")).toDouble(1234.5))) { return QStringLiteral("ClipDropShadowEffect::blurOr"); }
    if (!(node.blurOr(-7.25) == src.value(QLatin1StringView("blur")).toDouble(-7.25))) { return QStringLiteral("ClipDropShadowEffect::blurOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipDropShadowEffect::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipDropShadowEffect::colorOr"); }
    if (!(node.opacityOr(1234.5) == src.value(QLatin1StringView("opacity")).toDouble(1234.5))) { return QStringLiteral("ClipDropShadowEffect::opacityOr"); }
    if (!(node.opacityOr(-7.25) == src.value(QLatin1StringView("opacity")).toDouble(-7.25))) { return QStringLiteral("ClipDropShadowEffect::opacityOr"); }
    return {};
}

// Returns the name of the first getter of ClipVignetteEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipVignetteEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVignetteEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVignetteEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipVignetteEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipVignetteEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipVignetteEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipVignetteEffect::enabledOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipVignetteEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipVignetteEffect::amountOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipVignetteEffect::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipVignetteEffect::softnessOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("ClipVignetteEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("ClipVignetteEffect::radiusOr"); }
    if (!(node.centerXOr(1234.5) == src.value(QLatin1StringView("centerX")).toDouble(1234.5))) { return QStringLiteral("ClipVignetteEffect::centerXOr"); }
    if (!(node.centerXOr(-7.25) == src.value(QLatin1StringView("centerX")).toDouble(-7.25))) { return QStringLiteral("ClipVignetteEffect::centerXOr"); }
    if (!(node.centerYOr(1234.5) == src.value(QLatin1StringView("centerY")).toDouble(1234.5))) { return QStringLiteral("ClipVignetteEffect::centerYOr"); }
    if (!(node.centerYOr(-7.25) == src.value(QLatin1StringView("centerY")).toDouble(-7.25))) { return QStringLiteral("ClipVignetteEffect::centerYOr"); }
    if (!(node.roundnessOr(1234.5) == src.value(QLatin1StringView("roundness")).toDouble(1234.5))) { return QStringLiteral("ClipVignetteEffect::roundnessOr"); }
    if (!(node.roundnessOr(-7.25) == src.value(QLatin1StringView("roundness")).toDouble(-7.25))) { return QStringLiteral("ClipVignetteEffect::roundnessOr"); }
    return {};
}

// Returns the name of the first getter of ClipSharpenEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipSharpenEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipSharpenEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipSharpenEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipSharpenEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipSharpenEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipSharpenEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipSharpenEffect::enabledOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipSharpenEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipSharpenEffect::amountOr"); }
    if (!(node.radiusOr(1234.5) == src.value(QLatin1StringView("radius")).toDouble(1234.5))) { return QStringLiteral("ClipSharpenEffect::radiusOr"); }
    if (!(node.radiusOr(-7.25) == src.value(QLatin1StringView("radius")).toDouble(-7.25))) { return QStringLiteral("ClipSharpenEffect::radiusOr"); }
    if (!(node.thresholdOr(1234.5) == src.value(QLatin1StringView("threshold")).toDouble(1234.5))) { return QStringLiteral("ClipSharpenEffect::thresholdOr"); }
    if (!(node.thresholdOr(-7.25) == src.value(QLatin1StringView("threshold")).toDouble(-7.25))) { return QStringLiteral("ClipSharpenEffect::thresholdOr"); }
    return {};
}

// Returns the name of the first getter of ClipChromaKeyEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipChromaKeyEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipChromaKeyEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipChromaKeyEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipChromaKeyEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipChromaKeyEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipChromaKeyEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipChromaKeyEffect::enabledOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipChromaKeyEffect::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipChromaKeyEffect::colorOr"); }
    if (!(node.toleranceOr(1234.5) == src.value(QLatin1StringView("tolerance")).toDouble(1234.5))) { return QStringLiteral("ClipChromaKeyEffect::toleranceOr"); }
    if (!(node.toleranceOr(-7.25) == src.value(QLatin1StringView("tolerance")).toDouble(-7.25))) { return QStringLiteral("ClipChromaKeyEffect::toleranceOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipChromaKeyEffect::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipChromaKeyEffect::softnessOr"); }
    if (!(node.spillOr(1234.5) == src.value(QLatin1StringView("spill")).toDouble(1234.5))) { return QStringLiteral("ClipChromaKeyEffect::spillOr"); }
    if (!(node.spillOr(-7.25) == src.value(QLatin1StringView("spill")).toDouble(-7.25))) { return QStringLiteral("ClipChromaKeyEffect::spillOr"); }
    return {};
}

// Returns the name of the first getter of CurvePoint that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CurvePoint& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("CurvePoint::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("CurvePoint::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("CurvePoint::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("CurvePoint::yOr"); }
    return {};
}

// Returns the name of the first getter of ClipCurvesEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipCurvesEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipCurvesEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipCurvesEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipCurvesEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipCurvesEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipCurvesEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipCurvesEffect::enabledOr"); }
    return {};
}

// Returns the name of the first getter of ClipLevelsEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipLevelsEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLevelsEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLevelsEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLevelsEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLevelsEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipLevelsEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipLevelsEffect::enabledOr"); }
    if (!(node.inBlackOr(1234.5) == src.value(QLatin1StringView("inBlack")).toDouble(1234.5))) { return QStringLiteral("ClipLevelsEffect::inBlackOr"); }
    if (!(node.inBlackOr(-7.25) == src.value(QLatin1StringView("inBlack")).toDouble(-7.25))) { return QStringLiteral("ClipLevelsEffect::inBlackOr"); }
    if (!(node.inWhiteOr(1234.5) == src.value(QLatin1StringView("inWhite")).toDouble(1234.5))) { return QStringLiteral("ClipLevelsEffect::inWhiteOr"); }
    if (!(node.inWhiteOr(-7.25) == src.value(QLatin1StringView("inWhite")).toDouble(-7.25))) { return QStringLiteral("ClipLevelsEffect::inWhiteOr"); }
    if (!(node.gammaOr(1234.5) == src.value(QLatin1StringView("gamma")).toDouble(1234.5))) { return QStringLiteral("ClipLevelsEffect::gammaOr"); }
    if (!(node.gammaOr(-7.25) == src.value(QLatin1StringView("gamma")).toDouble(-7.25))) { return QStringLiteral("ClipLevelsEffect::gammaOr"); }
    if (!(node.outBlackOr(1234.5) == src.value(QLatin1StringView("outBlack")).toDouble(1234.5))) { return QStringLiteral("ClipLevelsEffect::outBlackOr"); }
    if (!(node.outBlackOr(-7.25) == src.value(QLatin1StringView("outBlack")).toDouble(-7.25))) { return QStringLiteral("ClipLevelsEffect::outBlackOr"); }
    if (!(node.outWhiteOr(1234.5) == src.value(QLatin1StringView("outWhite")).toDouble(1234.5))) { return QStringLiteral("ClipLevelsEffect::outWhiteOr"); }
    if (!(node.outWhiteOr(-7.25) == src.value(QLatin1StringView("outWhite")).toDouble(-7.25))) { return QStringLiteral("ClipLevelsEffect::outWhiteOr"); }
    return {};
}

// Returns the name of the first getter of ClipLiftGammaGainEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipLiftGammaGainEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLiftGammaGainEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLiftGammaGainEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipLiftGammaGainEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipLiftGammaGainEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipLiftGammaGainEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipLiftGammaGainEffect::enabledOr"); }
    return {};
}

// Returns the name of the first getter of ClipGrainEffect that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipGrainEffect& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGrainEffect::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGrainEffect::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGrainEffect::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGrainEffect::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipGrainEffect::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipGrainEffect::enabledOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipGrainEffect::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipGrainEffect::amountOr"); }
    if (!(node.sizeOr(1234.5) == src.value(QLatin1StringView("size")).toDouble(1234.5))) { return QStringLiteral("ClipGrainEffect::sizeOr"); }
    if (!(node.sizeOr(-7.25) == src.value(QLatin1StringView("size")).toDouble(-7.25))) { return QStringLiteral("ClipGrainEffect::sizeOr"); }
    if (!(node.colorAmountOr(1234.5) == src.value(QLatin1StringView("colorAmount")).toDouble(1234.5))) { return QStringLiteral("ClipGrainEffect::colorAmountOr"); }
    if (!(node.colorAmountOr(-7.25) == src.value(QLatin1StringView("colorAmount")).toDouble(-7.25))) { return QStringLiteral("ClipGrainEffect::colorAmountOr"); }
    if (!(node.roughnessOr(1234.5) == src.value(QLatin1StringView("roughness")).toDouble(1234.5))) { return QStringLiteral("ClipGrainEffect::roughnessOr"); }
    if (!(node.roughnessOr(-7.25) == src.value(QLatin1StringView("roughness")).toDouble(-7.25))) { return QStringLiteral("ClipGrainEffect::roughnessOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipGrainEffect::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipGrainEffect::softnessOr"); }
    if (!(node.animateOr(true) == src.value(QLatin1StringView("animate")).toBool(true))) { return QStringLiteral("ClipGrainEffect::animateOr"); }
    if (!(node.animateOr(false) == src.value(QLatin1StringView("animate")).toBool(false))) { return QStringLiteral("ClipGrainEffect::animateOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("ClipGrainEffect::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("ClipGrainEffect::seedOr"); }
    return {};
}

// Returns the name of the first getter of ClipEffectOption1 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipEffectOption1& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipEffectOption1::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipEffectOption1::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipEffectOption1::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipEffectOption1::typeOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipEffectOption1::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipEffectOption1::enabledOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Crossfade that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Crossfade& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Crossfade::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Crossfade::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Crossfade::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Crossfade::durationMsOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Crossfade::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Crossfade::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0DipToColor that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0DipToColor& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0DipToColor::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0DipToColor::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0DipToColor::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0DipToColor::durationMsOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0DipToColor::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0DipToColor::colorOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0DipToColor::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0DipToColor::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Wipe that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Wipe& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Wipe::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Wipe::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Wipe::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Wipe::durationMsOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Wipe::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Wipe::directionOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Wipe::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Wipe::softnessOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Wipe::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Wipe::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Push that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Push& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Push::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Push::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Push::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Push::durationMsOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Push::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Push::directionOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Push::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Push::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Slide that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Slide& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Slide::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Slide::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Slide::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Slide::durationMsOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Slide::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Slide::directionOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Slide::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Slide::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Zoom that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Zoom& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Zoom::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Zoom::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Zoom::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Zoom::durationMsOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Zoom::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Zoom::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Whip that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Whip& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Whip::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Whip::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Whip::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Whip::durationMsOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Whip::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Whip::directionOr"); }
    if (!(node.blurOr(1234.5) == src.value(QLatin1StringView("blur")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Whip::blurOr"); }
    if (!(node.blurOr(-7.25) == src.value(QLatin1StringView("blur")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Whip::blurOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Whip::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Whip::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0ZoomBlur that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0ZoomBlur& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::durationMsOr"); }
    if (!(node.blurOr(1234.5) == src.value(QLatin1StringView("blur")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::blurOr"); }
    if (!(node.blurOr(-7.25) == src.value(QLatin1StringView("blur")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::blurOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0ZoomBlur::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Glitch that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Glitch& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Glitch::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Glitch::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Glitch::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Glitch::durationMsOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Glitch::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Glitch::amountOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Glitch::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Glitch::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0GradientWipe that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0GradientWipe& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0GradientWipe::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0GradientWipe::durationMsOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::directionOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0GradientWipe::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0GradientWipe::softnessOr"); }
    if (!(node.mapOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("map")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::mapOr"); }
    if (!(node.mapOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("map")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::mapOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0GradientWipe::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0GradientWipe::scaleOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0GradientWipe::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0GradientWipe::seedOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0GradientWipe::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0Iris that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0Iris& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Iris::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Iris::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Iris::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Iris::durationMsOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0Iris::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0Iris::softnessOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0Iris::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0Iris::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption0LightLeak that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption0LightLeak& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0LightLeak::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0LightLeak::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0LightLeak::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0LightLeak::durationMsOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0LightLeak::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0LightLeak::colorOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0LightLeak::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0LightLeak::scaleOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption0LightLeak::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption0LightLeak::seedOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption0LightLeak::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption0LightLeak::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTransitionOption1 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTransitionOption1& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption1::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption1::typeOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipTransitionOption1::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipTransitionOption1::durationMsOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTransitionOption1::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTransitionOption1::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipTextStyleStroke that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTextStyleStroke& node, const QJsonObject& src) {
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyleStroke::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyleStroke::colorOr"); }
    if (!(node.widthPxOr(1234.5) == src.value(QLatin1StringView("widthPx")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyleStroke::widthPxOr"); }
    if (!(node.widthPxOr(-7.25) == src.value(QLatin1StringView("widthPx")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyleStroke::widthPxOr"); }
    return {};
}

// Returns the name of the first getter of ClipTextStyleShadow that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTextStyleShadow& node, const QJsonObject& src) {
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyleShadow::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyleShadow::colorOr"); }
    if (!(node.blurPxOr(1234.5) == src.value(QLatin1StringView("blurPx")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyleShadow::blurPxOr"); }
    if (!(node.blurPxOr(-7.25) == src.value(QLatin1StringView("blurPx")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyleShadow::blurPxOr"); }
    if (!(node.offsetXOr(1234.5) == src.value(QLatin1StringView("offsetX")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyleShadow::offsetXOr"); }
    if (!(node.offsetXOr(-7.25) == src.value(QLatin1StringView("offsetX")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyleShadow::offsetXOr"); }
    if (!(node.offsetYOr(1234.5) == src.value(QLatin1StringView("offsetY")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyleShadow::offsetYOr"); }
    if (!(node.offsetYOr(-7.25) == src.value(QLatin1StringView("offsetY")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyleShadow::offsetYOr"); }
    return {};
}

// Returns the name of the first getter of ClipTextStyleBackground that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTextStyleBackground& node, const QJsonObject& src) {
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyleBackground::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyleBackground::colorOr"); }
    if (!(node.paddingPxOr(1234.5) == src.value(QLatin1StringView("paddingPx")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyleBackground::paddingPxOr"); }
    if (!(node.paddingPxOr(-7.25) == src.value(QLatin1StringView("paddingPx")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyleBackground::paddingPxOr"); }
    if (!(node.radiusPxOr(1234.5) == src.value(QLatin1StringView("radiusPx")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyleBackground::radiusPxOr"); }
    if (!(node.radiusPxOr(-7.25) == src.value(QLatin1StringView("radiusPx")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyleBackground::radiusPxOr"); }
    return {};
}

// Returns the name of the first getter of ShapeFillSolid that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ShapeFillSolid& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ShapeFillSolid::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ShapeFillSolid::typeOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ShapeFillSolid::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ShapeFillSolid::colorOr"); }
    return {};
}

// Returns the name of the first getter of ShapeFillLinearStopsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ShapeFillLinearStopsItem& node, const QJsonObject& src) {
    if (!(node.offsetOr(1234.5) == src.value(QLatin1StringView("offset")).toDouble(1234.5))) { return QStringLiteral("ShapeFillLinearStopsItem::offsetOr"); }
    if (!(node.offsetOr(-7.25) == src.value(QLatin1StringView("offset")).toDouble(-7.25))) { return QStringLiteral("ShapeFillLinearStopsItem::offsetOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ShapeFillLinearStopsItem::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ShapeFillLinearStopsItem::colorOr"); }
    return {};
}

// Returns the name of the first getter of ShapeFillLinear that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ShapeFillLinear& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ShapeFillLinear::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ShapeFillLinear::typeOr"); }
    if (!(node.angleOr(1234.5) == src.value(QLatin1StringView("angle")).toDouble(1234.5))) { return QStringLiteral("ShapeFillLinear::angleOr"); }
    if (!(node.angleOr(-7.25) == src.value(QLatin1StringView("angle")).toDouble(-7.25))) { return QStringLiteral("ShapeFillLinear::angleOr"); }
    return {};
}

// Returns the name of the first getter of ShapeFillRadialStopsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ShapeFillRadialStopsItem& node, const QJsonObject& src) {
    if (!(node.offsetOr(1234.5) == src.value(QLatin1StringView("offset")).toDouble(1234.5))) { return QStringLiteral("ShapeFillRadialStopsItem::offsetOr"); }
    if (!(node.offsetOr(-7.25) == src.value(QLatin1StringView("offset")).toDouble(-7.25))) { return QStringLiteral("ShapeFillRadialStopsItem::offsetOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ShapeFillRadialStopsItem::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ShapeFillRadialStopsItem::colorOr"); }
    return {};
}

// Returns the name of the first getter of ShapeFillRadial that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ShapeFillRadial& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ShapeFillRadial::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ShapeFillRadial::typeOr"); }
    return {};
}

// Returns the name of the first getter of ClipTextStyle that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTextStyle& node, const QJsonObject& src) {
    if (!(node.textOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::textOr"); }
    if (!(node.textOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::textOr"); }
    if (!(node.pathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::pathOr"); }
    if (!(node.pathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::pathOr"); }
    if (!(node.fontFamilyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("fontFamily")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::fontFamilyOr"); }
    if (!(node.fontFamilyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("fontFamily")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::fontFamilyOr"); }
    if (!(node.fontSizePxOr(1234.5) == src.value(QLatin1StringView("fontSizePx")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyle::fontSizePxOr"); }
    if (!(node.fontSizePxOr(-7.25) == src.value(QLatin1StringView("fontSizePx")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyle::fontSizePxOr"); }
    if (!(node.fontWeightOr(1234.5) == src.value(QLatin1StringView("fontWeight")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyle::fontWeightOr"); }
    if (!(node.fontWeightOr(-7.25) == src.value(QLatin1StringView("fontWeight")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyle::fontWeightOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::colorOr"); }
    if (!(node.alignOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("align")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::alignOr"); }
    if (!(node.alignOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("align")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::alignOr"); }
    if (!(node.maxWidthFracOr(1234.5) == src.value(QLatin1StringView("maxWidthFrac")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyle::maxWidthFracOr"); }
    if (!(node.maxWidthFracOr(-7.25) == src.value(QLatin1StringView("maxWidthFrac")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyle::maxWidthFracOr"); }
    if (!(node.fontStyleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("fontStyle")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::fontStyleOr"); }
    if (!(node.fontStyleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("fontStyle")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::fontStyleOr"); }
    if (!(node.letterSpacingPxOr(1234.5) == src.value(QLatin1StringView("letterSpacingPx")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyle::letterSpacingPxOr"); }
    if (!(node.letterSpacingPxOr(-7.25) == src.value(QLatin1StringView("letterSpacingPx")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyle::letterSpacingPxOr"); }
    if (!(node.lineHeightOr(1234.5) == src.value(QLatin1StringView("lineHeight")).toDouble(1234.5))) { return QStringLiteral("ClipTextStyle::lineHeightOr"); }
    if (!(node.lineHeightOr(-7.25) == src.value(QLatin1StringView("lineHeight")).toDouble(-7.25))) { return QStringLiteral("ClipTextStyle::lineHeightOr"); }
    if (!(node.verticalAlignOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("verticalAlign")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTextStyle::verticalAlignOr"); }
    if (!(node.verticalAlignOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("verticalAlign")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTextStyle::verticalAlignOr"); }
    if (!(node.strikethroughOr(true) == src.value(QLatin1StringView("strikethrough")).toBool(true))) { return QStringLiteral("ClipTextStyle::strikethroughOr"); }
    if (!(node.strikethroughOr(false) == src.value(QLatin1StringView("strikethrough")).toBool(false))) { return QStringLiteral("ClipTextStyle::strikethroughOr"); }
    return {};
}

// Returns the name of the first getter of ClipShapeStyle that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipShapeStyle& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipShapeStyle::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipShapeStyle::kindOr"); }
    if (!(node.strokeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stroke")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipShapeStyle::strokeOr"); }
    if (!(node.strokeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stroke")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipShapeStyle::strokeOr"); }
    if (!(node.strokeWidthPxOr(1234.5) == src.value(QLatin1StringView("strokeWidthPx")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::strokeWidthPxOr"); }
    if (!(node.strokeWidthPxOr(-7.25) == src.value(QLatin1StringView("strokeWidthPx")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::strokeWidthPxOr"); }
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::yOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::heightOr"); }
    if (!(node.x2Or(1234.5) == src.value(QLatin1StringView("x2")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::x2Or"); }
    if (!(node.x2Or(-7.25) == src.value(QLatin1StringView("x2")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::x2Or"); }
    if (!(node.y2Or(1234.5) == src.value(QLatin1StringView("y2")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::y2Or"); }
    if (!(node.y2Or(-7.25) == src.value(QLatin1StringView("y2")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::y2Or"); }
    if (!(node.dOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("d")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipShapeStyle::dOr"); }
    if (!(node.dOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("d")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipShapeStyle::dOr"); }
    if (!(node.sidesOr(1234.5) == src.value(QLatin1StringView("sides")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::sidesOr"); }
    if (!(node.sidesOr(-7.25) == src.value(QLatin1StringView("sides")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::sidesOr"); }
    if (!(node.innerRadiusOr(1234.5) == src.value(QLatin1StringView("innerRadius")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::innerRadiusOr"); }
    if (!(node.innerRadiusOr(-7.25) == src.value(QLatin1StringView("innerRadius")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::innerRadiusOr"); }
    if (!(node.cornerRadiusOr(1234.5) == src.value(QLatin1StringView("cornerRadius")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::cornerRadiusOr"); }
    if (!(node.cornerRadiusOr(-7.25) == src.value(QLatin1StringView("cornerRadius")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::cornerRadiusOr"); }
    if (!(node.lineCapOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lineCap")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipShapeStyle::lineCapOr"); }
    if (!(node.lineCapOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lineCap")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipShapeStyle::lineCapOr"); }
    if (!(node.lineJoinOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lineJoin")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipShapeStyle::lineJoinOr"); }
    if (!(node.lineJoinOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lineJoin")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipShapeStyle::lineJoinOr"); }
    if (!(node.trimStartOr(1234.5) == src.value(QLatin1StringView("trimStart")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::trimStartOr"); }
    if (!(node.trimStartOr(-7.25) == src.value(QLatin1StringView("trimStart")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::trimStartOr"); }
    if (!(node.trimEndOr(1234.5) == src.value(QLatin1StringView("trimEnd")).toDouble(1234.5))) { return QStringLiteral("ClipShapeStyle::trimEndOr"); }
    if (!(node.trimEndOr(-7.25) == src.value(QLatin1StringView("trimEnd")).toDouble(-7.25))) { return QStringLiteral("ClipShapeStyle::trimEndOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DCamera that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DCamera& node, const QJsonObject& src) {
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DCamera::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DCamera::modeOr"); }
    if (!(node.azimuthDegOr(1234.5) == src.value(QLatin1StringView("azimuthDeg")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DCamera::azimuthDegOr"); }
    if (!(node.azimuthDegOr(-7.25) == src.value(QLatin1StringView("azimuthDeg")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DCamera::azimuthDegOr"); }
    if (!(node.elevationDegOr(1234.5) == src.value(QLatin1StringView("elevationDeg")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DCamera::elevationDegOr"); }
    if (!(node.elevationDegOr(-7.25) == src.value(QLatin1StringView("elevationDeg")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DCamera::elevationDegOr"); }
    if (!(node.fovDegOr(1234.5) == src.value(QLatin1StringView("fovDeg")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DCamera::fovDegOr"); }
    if (!(node.fovDegOr(-7.25) == src.value(QLatin1StringView("fovDeg")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DCamera::fovDegOr"); }
    if (!(node.zoomOr(1234.5) == src.value(QLatin1StringView("zoom")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DCamera::zoomOr"); }
    if (!(node.zoomOr(-7.25) == src.value(QLatin1StringView("zoom")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DCamera::zoomOr"); }
    if (!(node.sceneCameraNameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sceneCameraName")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DCamera::sceneCameraNameOr"); }
    if (!(node.sceneCameraNameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sceneCameraName")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DCamera::sceneCameraNameOr"); }
    if (!(node.rollDegOr(1234.5) == src.value(QLatin1StringView("rollDeg")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DCamera::rollDegOr"); }
    if (!(node.rollDegOr(-7.25) == src.value(QLatin1StringView("rollDeg")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DCamera::rollDegOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DAnimation that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DAnimation& node, const QJsonObject& src) {
    if (!(node.clipNameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clipName")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DAnimation::clipNameOr"); }
    if (!(node.clipNameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clipName")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DAnimation::clipNameOr"); }
    if (!(node.loopOr(true) == src.value(QLatin1StringView("loop")).toBool(true))) { return QStringLiteral("ClipModel3DAnimation::loopOr"); }
    if (!(node.loopOr(false) == src.value(QLatin1StringView("loop")).toBool(false))) { return QStringLiteral("ClipModel3DAnimation::loopOr"); }
    if (!(node.speedOr(1234.5) == src.value(QLatin1StringView("speed")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DAnimation::speedOr"); }
    if (!(node.speedOr(-7.25) == src.value(QLatin1StringView("speed")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DAnimation::speedOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DStyleBackgroundTrue that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DStyleBackgroundTrue& node, const QJsonObject& src) {
    if (!(node.transparentOr(true) == src.value(QLatin1StringView("transparent")).toBool(true))) { return QStringLiteral("ClipModel3DStyleBackgroundTrue::transparentOr"); }
    if (!(node.transparentOr(false) == src.value(QLatin1StringView("transparent")).toBool(false))) { return QStringLiteral("ClipModel3DStyleBackgroundTrue::transparentOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DStyleBackgroundFalse that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DStyleBackgroundFalse& node, const QJsonObject& src) {
    if (!(node.transparentOr(true) == src.value(QLatin1StringView("transparent")).toBool(true))) { return QStringLiteral("ClipModel3DStyleBackgroundFalse::transparentOr"); }
    if (!(node.transparentOr(false) == src.value(QLatin1StringView("transparent")).toBool(false))) { return QStringLiteral("ClipModel3DStyleBackgroundFalse::transparentOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleBackgroundFalse::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleBackgroundFalse::colorOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DStyleBake that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DStyleBake& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleBake::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleBake::assetIdOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleBake::dependencyHashOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleBake::dependencyHashOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DStyleReference that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DStyleReference& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleReference::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleReference::assetIdOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleReference::dependencyHashOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleReference::dependencyHashOr"); }
    if (!(node.passOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("pass")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleReference::passOr"); }
    if (!(node.passOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("pass")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleReference::passOr"); }
    if (!(node.assetRevisionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetRevision")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyleReference::assetRevisionOr"); }
    if (!(node.assetRevisionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetRevision")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyleReference::assetRevisionOr"); }
    return {};
}

// Returns the name of the first getter of ClipModel3DStyle that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipModel3DStyle& node, const QJsonObject& src) {
    if (!(node.lightingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lighting")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipModel3DStyle::lightingOr"); }
    if (!(node.lightingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lighting")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipModel3DStyle::lightingOr"); }
    if (!(node.lightIntensityOr(1234.5) == src.value(QLatin1StringView("lightIntensity")).toDouble(1234.5))) { return QStringLiteral("ClipModel3DStyle::lightIntensityOr"); }
    if (!(node.lightIntensityOr(-7.25) == src.value(QLatin1StringView("lightIntensity")).toDouble(-7.25))) { return QStringLiteral("ClipModel3DStyle::lightIntensityOr"); }
    return {};
}

// Returns the name of the first getter of CaptionStyleOutline that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CaptionStyleOutline& node, const QJsonObject& src) {
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionStyleOutline::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionStyleOutline::colorOr"); }
    if (!(node.widthPxOr(1234.5) == src.value(QLatin1StringView("widthPx")).toDouble(1234.5))) { return QStringLiteral("CaptionStyleOutline::widthPxOr"); }
    if (!(node.widthPxOr(-7.25) == src.value(QLatin1StringView("widthPx")).toDouble(-7.25))) { return QStringLiteral("CaptionStyleOutline::widthPxOr"); }
    return {};
}

// Returns the name of the first getter of CaptionStyleBackground that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CaptionStyleBackground& node, const QJsonObject& src) {
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionStyleBackground::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionStyleBackground::colorOr"); }
    if (!(node.paddingPxOr(1234.5) == src.value(QLatin1StringView("paddingPx")).toDouble(1234.5))) { return QStringLiteral("CaptionStyleBackground::paddingPxOr"); }
    if (!(node.paddingPxOr(-7.25) == src.value(QLatin1StringView("paddingPx")).toDouble(-7.25))) { return QStringLiteral("CaptionStyleBackground::paddingPxOr"); }
    if (!(node.radiusPxOr(1234.5) == src.value(QLatin1StringView("radiusPx")).toDouble(1234.5))) { return QStringLiteral("CaptionStyleBackground::radiusPxOr"); }
    if (!(node.radiusPxOr(-7.25) == src.value(QLatin1StringView("radiusPx")).toDouble(-7.25))) { return QStringLiteral("CaptionStyleBackground::radiusPxOr"); }
    return {};
}

// Returns the name of the first getter of CaptionStyle that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CaptionStyle& node, const QJsonObject& src) {
    if (!(node.fontFamilyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("fontFamily")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionStyle::fontFamilyOr"); }
    if (!(node.fontFamilyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("fontFamily")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionStyle::fontFamilyOr"); }
    if (!(node.fontSizeFracOr(1234.5) == src.value(QLatin1StringView("fontSizeFrac")).toDouble(1234.5))) { return QStringLiteral("CaptionStyle::fontSizeFracOr"); }
    if (!(node.fontSizeFracOr(-7.25) == src.value(QLatin1StringView("fontSizeFrac")).toDouble(-7.25))) { return QStringLiteral("CaptionStyle::fontSizeFracOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionStyle::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionStyle::colorOr"); }
    if (!(node.activeColorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("activeColor")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CaptionStyle::activeColorOr"); }
    if (!(node.activeColorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("activeColor")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CaptionStyle::activeColorOr"); }
    if (!(node.bottomMarginFracOr(1234.5) == src.value(QLatin1StringView("bottomMarginFrac")).toDouble(1234.5))) { return QStringLiteral("CaptionStyle::bottomMarginFracOr"); }
    if (!(node.bottomMarginFracOr(-7.25) == src.value(QLatin1StringView("bottomMarginFrac")).toDouble(-7.25))) { return QStringLiteral("CaptionStyle::bottomMarginFracOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationBeat that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationBeat& node, const QJsonObject& src) {
    if (!(node.indexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("index")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipAnimationBeat::indexOr"); }
    if (!(node.indexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("index")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipAnimationBeat::indexOr"); }
    if (!(node.scopeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scope")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationBeat::scopeOr"); }
    if (!(node.scopeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scope")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationBeat::scopeOr"); }
    if (!(node.offsetMsOr(1234.5) == src.value(QLatin1StringView("offsetMs")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationBeat::offsetMsOr"); }
    if (!(node.offsetMsOr(-7.25) == src.value(QLatin1StringView("offsetMs")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationBeat::offsetMsOr"); }
    return {};
}

// Returns the name of the first getter of CustomClipAnimationMask that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CustomClipAnimationMask& node, const QJsonObject& src) {
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimationMask::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimationMask::directionOr"); }
    if (!(node.softnessOr(1234.5) == src.value(QLatin1StringView("softness")).toDouble(1234.5))) { return QStringLiteral("CustomClipAnimationMask::softnessOr"); }
    if (!(node.softnessOr(-7.25) == src.value(QLatin1StringView("softness")).toDouble(-7.25))) { return QStringLiteral("CustomClipAnimationMask::softnessOr"); }
    return {};
}

// Returns the name of the first getter of CustomClipAnimationBakedFrom that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CustomClipAnimationBakedFrom& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimationBakedFrom::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimationBakedFrom::kindOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimationBakedFrom::clipIdOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimationBakedFrom::clipIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimationBakedFrom::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimationBakedFrom::assetIdOr"); }
    return {};
}

// Returns the name of the first getter of CustomClipAnimation that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CustomClipAnimation& node, const QJsonObject& src) {
    if (!(node.scriptIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimation::scriptIdOr"); }
    if (!(node.scriptIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimation::scriptIdOr"); }
    if (!(node.codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimation::codeOr"); }
    if (!(node.codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimation::codeOr"); }
    if (!(node.bakedAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("bakedAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimation::bakedAtOr"); }
    if (!(node.bakedAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("bakedAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimation::bakedAtOr"); }
    if (!(node.timeBaseOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("timeBase")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CustomClipAnimation::timeBaseOr"); }
    if (!(node.timeBaseOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("timeBase")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CustomClipAnimation::timeBaseOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationStyleTracksItemKeyframesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationStyleTracksItemKeyframesItem& node, const QJsonObject& src) {
    if (!(node.tOr(1234.5) == src.value(QLatin1StringView("t")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationStyleTracksItemKeyframesItem::tOr"); }
    if (!(node.tOr(-7.25) == src.value(QLatin1StringView("t")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationStyleTracksItemKeyframesItem::tOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationStyleTracksItemKeyframesItem::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationStyleTracksItemKeyframesItem::easingOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationStyleTracksItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationStyleTracksItem& node, const QJsonObject& src) {
    if (!(node.targetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationStyleTracksItem::targetOr"); }
    if (!(node.targetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationStyleTracksItem::targetOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationTextAnimatorOption0 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationTextAnimatorOption0& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::kindOr"); }
    if (!(node.fromOr(1234.5) == src.value(QLatin1StringView("from")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::fromOr"); }
    if (!(node.fromOr(-7.25) == src.value(QLatin1StringView("from")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::fromOr"); }
    if (!(node.toOr(1234.5) == src.value(QLatin1StringView("to")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::toOr"); }
    if (!(node.toOr(-7.25) == src.value(QLatin1StringView("to")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::toOr"); }
    if (!(node.decimalsOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("decimals")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::decimalsOr"); }
    if (!(node.decimalsOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("decimals")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::decimalsOr"); }
    if (!(node.padToOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("padTo")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::padToOr"); }
    if (!(node.padToOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("padTo")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::padToOr"); }
    if (!(node.groupSeparatorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("groupSeparator")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::groupSeparatorOr"); }
    if (!(node.groupSeparatorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("groupSeparator")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::groupSeparatorOr"); }
    if (!(node.prefixOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("prefix")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::prefixOr"); }
    if (!(node.prefixOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("prefix")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::prefixOr"); }
    if (!(node.suffixOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("suffix")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::suffixOr"); }
    if (!(node.suffixOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("suffix")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationTextAnimatorOption0::suffixOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationTextAnimatorOption1 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationTextAnimatorOption1& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationTextAnimatorOption1::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationTextAnimatorOption1::kindOr"); }
    if (!(node.charsetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("charset")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationTextAnimatorOption1::charsetOr"); }
    if (!(node.charsetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("charset")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationTextAnimatorOption1::charsetOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationTextAnimatorOption1::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationTextAnimatorOption1::seedOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationStagger that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationStagger& node, const QJsonObject& src) {
    if (!(node.unitOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("unit")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationStagger::unitOr"); }
    if (!(node.unitOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("unit")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationStagger::unitOr"); }
    if (!(node.offsetMsOr(1234.5) == src.value(QLatin1StringView("offsetMs")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationStagger::offsetMsOr"); }
    if (!(node.offsetMsOr(-7.25) == src.value(QLatin1StringView("offsetMs")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationStagger::offsetMsOr"); }
    if (!(node.fromOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("from")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationStagger::fromOr"); }
    if (!(node.fromOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("from")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationStagger::fromOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimationCaret that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimationCaret& node, const QJsonObject& src) {
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimationCaret::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimationCaret::colorOr"); }
    if (!(node.widthPxOr(1234.5) == src.value(QLatin1StringView("widthPx")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationCaret::widthPxOr"); }
    if (!(node.widthPxOr(-7.25) == src.value(QLatin1StringView("widthPx")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationCaret::widthPxOr"); }
    if (!(node.blinkPeriodMsOr(1234.5) == src.value(QLatin1StringView("blinkPeriodMs")).toDouble(1234.5))) { return QStringLiteral("ClipAnimationCaret::blinkPeriodMsOr"); }
    if (!(node.blinkPeriodMsOr(-7.25) == src.value(QLatin1StringView("blinkPeriodMs")).toDouble(-7.25))) { return QStringLiteral("ClipAnimationCaret::blinkPeriodMsOr"); }
    return {};
}

// Returns the name of the first getter of ClipAnimation that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipAnimation& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimation::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimation::idOr"); }
    if (!(node.roleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("role")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimation::roleOr"); }
    if (!(node.roleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("role")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimation::roleOr"); }
    if (!(node.presetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimation::presetOr"); }
    if (!(node.presetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("preset")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimation::presetOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("ClipAnimation::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("ClipAnimation::durationMsOr"); }
    if (!(node.delayMsOr(1234.5) == src.value(QLatin1StringView("delayMs")).toDouble(1234.5))) { return QStringLiteral("ClipAnimation::delayMsOr"); }
    if (!(node.delayMsOr(-7.25) == src.value(QLatin1StringView("delayMs")).toDouble(-7.25))) { return QStringLiteral("ClipAnimation::delayMsOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipAnimation::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipAnimation::easingOr"); }
    if (!(node.enabledOr(true) == src.value(QLatin1StringView("enabled")).toBool(true))) { return QStringLiteral("ClipAnimation::enabledOr"); }
    if (!(node.enabledOr(false) == src.value(QLatin1StringView("enabled")).toBool(false))) { return QStringLiteral("ClipAnimation::enabledOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipAnimationLinksItemOption0 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipAnimationLinksItemOption0& node, const QJsonObject& src) {
    if (!(node.targetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::targetOr"); }
    if (!(node.targetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::targetOr"); }
    if (!(node.sourceClipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceClipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::sourceClipIdOr"); }
    if (!(node.sourceClipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceClipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::sourceClipIdOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::sourceOr"); }
    if (!(node.timeOffsetMsOr(1234.5) == src.value(QLatin1StringView("timeOffsetMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::timeOffsetMsOr"); }
    if (!(node.timeOffsetMsOr(-7.25) == src.value(QLatin1StringView("timeOffsetMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::timeOffsetMsOr"); }
    if (!(node.loopOr(true) == src.value(QLatin1StringView("loop")).toBool(true))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::loopOr"); }
    if (!(node.loopOr(false) == src.value(QLatin1StringView("loop")).toBool(false))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::loopOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::scaleOr"); }
    if (!(node.offsetOr(1234.5) == src.value(QLatin1StringView("offset")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::offsetOr"); }
    if (!(node.offsetOr(-7.25) == src.value(QLatin1StringView("offset")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption0::offsetOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem& node, const QJsonObject& src) {
    if (!(node.timeMsOr(1234.5) == src.value(QLatin1StringView("timeMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::timeMsOr"); }
    if (!(node.timeMsOr(-7.25) == src.value(QLatin1StringView("timeMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::timeMsOr"); }
    if (!(node.valueOr(1234.5) == src.value(QLatin1StringView("value")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::valueOr"); }
    if (!(node.valueOr(-7.25) == src.value(QLatin1StringView("value")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::valueOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipAnimationLinksItemOption1 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipAnimationLinksItemOption1& node, const QJsonObject& src) {
    if (!(node.targetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::targetOr"); }
    if (!(node.targetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::targetOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::kindOr"); }
    if (!(node.amplitudeOr(1234.5) == src.value(QLatin1StringView("amplitude")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::amplitudeOr"); }
    if (!(node.amplitudeOr(-7.25) == src.value(QLatin1StringView("amplitude")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::amplitudeOr"); }
    if (!(node.frequencyHzOr(1234.5) == src.value(QLatin1StringView("frequencyHz")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::frequencyHzOr"); }
    if (!(node.frequencyHzOr(-7.25) == src.value(QLatin1StringView("frequencyHz")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::frequencyHzOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("TimelineClipAnimationLinksItemOption1::seedOr"); }
    return {};
}

// Returns the name of the first getter of ClipMask that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipMask& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipMask::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipMask::kindOr"); }
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ClipMask::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ClipMask::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ClipMask::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ClipMask::yOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("ClipMask::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("ClipMask::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("ClipMask::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("ClipMask::heightOr"); }
    if (!(node.radiusPxOr(1234.5) == src.value(QLatin1StringView("radiusPx")).toDouble(1234.5))) { return QStringLiteral("ClipMask::radiusPxOr"); }
    if (!(node.radiusPxOr(-7.25) == src.value(QLatin1StringView("radiusPx")).toDouble(-7.25))) { return QStringLiteral("ClipMask::radiusPxOr"); }
    if (!(node.dOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("d")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipMask::dOr"); }
    if (!(node.dOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("d")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipMask::dOr"); }
    if (!(node.featherPxOr(1234.5) == src.value(QLatin1StringView("featherPx")).toDouble(1234.5))) { return QStringLiteral("ClipMask::featherPxOr"); }
    if (!(node.featherPxOr(-7.25) == src.value(QLatin1StringView("featherPx")).toDouble(-7.25))) { return QStringLiteral("ClipMask::featherPxOr"); }
    if (!(node.invertOr(true) == src.value(QLatin1StringView("invert")).toBool(true))) { return QStringLiteral("ClipMask::invertOr"); }
    if (!(node.invertOr(false) == src.value(QLatin1StringView("invert")).toBool(false))) { return QStringLiteral("ClipMask::invertOr"); }
    return {};
}

// Returns the name of the first getter of ClipMatte that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipMatte& node, const QJsonObject& src) {
    if (!(node.sourceClipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceClipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipMatte::sourceClipIdOr"); }
    if (!(node.sourceClipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceClipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipMatte::sourceClipIdOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipMatte::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipMatte::modeOr"); }
    if (!(node.invertOr(true) == src.value(QLatin1StringView("invert")).toBool(true))) { return QStringLiteral("ClipMatte::invertOr"); }
    if (!(node.invertOr(false) == src.value(QLatin1StringView("invert")).toBool(false))) { return QStringLiteral("ClipMatte::invertOr"); }
    return {};
}

// Returns the name of the first getter of ClipGeneratedMatteSourceRange that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipGeneratedMatteSourceRange& node, const QJsonObject& src) {
    if (!(node.fromMsOr(1234.5) == src.value(QLatin1StringView("fromMs")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratedMatteSourceRange::fromMsOr"); }
    if (!(node.fromMsOr(-7.25) == src.value(QLatin1StringView("fromMs")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratedMatteSourceRange::fromMsOr"); }
    if (!(node.toMsOr(1234.5) == src.value(QLatin1StringView("toMs")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratedMatteSourceRange::toMsOr"); }
    if (!(node.toMsOr(-7.25) == src.value(QLatin1StringView("toMs")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratedMatteSourceRange::toMsOr"); }
    return {};
}

// Returns the name of the first getter of ClipGeneratedMatteVersionsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipGeneratedMatteVersionsItem& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::assetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::sourceAssetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::sourceAssetIdOr"); }
    if (!(node.createdAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("createdAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::createdAtOr"); }
    if (!(node.createdAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("createdAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::createdAtOr"); }
    if (!(node.jobIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("jobId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::jobIdOr"); }
    if (!(node.jobIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("jobId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatteVersionsItem::jobIdOr"); }
    return {};
}

// Returns the name of the first getter of ClipGeneratedMatte that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipGeneratedMatte& node, const QJsonObject& src) {
    if (!(node.assetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatte::assetIdOr"); }
    if (!(node.assetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("assetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatte::assetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatte::sourceAssetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatte::sourceAssetIdOr"); }
    if (!(node.invertOr(true) == src.value(QLatin1StringView("invert")).toBool(true))) { return QStringLiteral("ClipGeneratedMatte::invertOr"); }
    if (!(node.invertOr(false) == src.value(QLatin1StringView("invert")).toBool(false))) { return QStringLiteral("ClipGeneratedMatte::invertOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratedMatte::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratedMatte::strengthOr"); }
    if (!(node.featherPxOr(1234.5) == src.value(QLatin1StringView("featherPx")).toDouble(1234.5))) { return QStringLiteral("ClipGeneratedMatte::featherPxOr"); }
    if (!(node.featherPxOr(-7.25) == src.value(QLatin1StringView("featherPx")).toDouble(-7.25))) { return QStringLiteral("ClipGeneratedMatte::featherPxOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatte::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatte::statusOr"); }
    if (!(node.errorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipGeneratedMatte::errorOr"); }
    if (!(node.errorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipGeneratedMatte::errorOr"); }
    return {};
}

// Returns the name of the first getter of TrackBindingOffset that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackBindingOffset& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("TrackBindingOffset::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("TrackBindingOffset::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("TrackBindingOffset::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("TrackBindingOffset::yOr"); }
    return {};
}

// Returns the name of the first getter of TrackBinding that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TrackBinding& node, const QJsonObject& src) {
    if (!(node.trackIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("trackId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackBinding::trackIdOr"); }
    if (!(node.trackIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("trackId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackBinding::trackIdOr"); }
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TrackBinding::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TrackBinding::modeOr"); }
    if (!(node.scaleOr(1234.5) == src.value(QLatin1StringView("scale")).toDouble(1234.5))) { return QStringLiteral("TrackBinding::scaleOr"); }
    if (!(node.scaleOr(-7.25) == src.value(QLatin1StringView("scale")).toDouble(-7.25))) { return QStringLiteral("TrackBinding::scaleOr"); }
    if (!(node.rotationOffsetOr(1234.5) == src.value(QLatin1StringView("rotationOffset")).toDouble(1234.5))) { return QStringLiteral("TrackBinding::rotationOffsetOr"); }
    if (!(node.rotationOffsetOr(-7.25) == src.value(QLatin1StringView("rotationOffset")).toDouble(-7.25))) { return QStringLiteral("TrackBinding::rotationOffsetOr"); }
    if (!(node.smoothingOr(1234.5) == src.value(QLatin1StringView("smoothing")).toDouble(1234.5))) { return QStringLiteral("TrackBinding::smoothingOr"); }
    if (!(node.smoothingOr(-7.25) == src.value(QLatin1StringView("smoothing")).toDouble(-7.25))) { return QStringLiteral("TrackBinding::smoothingOr"); }
    return {};
}

// Returns the name of the first getter of ReframeSample that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ReframeSample& node, const QJsonObject& src) {
    if (!(node.sourceMsOr(1234.5) == src.value(QLatin1StringView("sourceMs")).toDouble(1234.5))) { return QStringLiteral("ReframeSample::sourceMsOr"); }
    if (!(node.sourceMsOr(-7.25) == src.value(QLatin1StringView("sourceMs")).toDouble(-7.25))) { return QStringLiteral("ReframeSample::sourceMsOr"); }
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ReframeSample::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ReframeSample::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ReframeSample::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ReframeSample::yOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("ReframeSample::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("ReframeSample::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("ReframeSample::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("ReframeSample::heightOr"); }
    if (!(node.confidenceOr(1234.5) == src.value(QLatin1StringView("confidence")).toDouble(1234.5))) { return QStringLiteral("ReframeSample::confidenceOr"); }
    if (!(node.confidenceOr(-7.25) == src.value(QLatin1StringView("confidence")).toDouble(-7.25))) { return QStringLiteral("ReframeSample::confidenceOr"); }
    return {};
}

// Returns the name of the first getter of ReframeKeyframe that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ReframeKeyframe& node, const QJsonObject& src) {
    if (!(node.sourceMsOr(1234.5) == src.value(QLatin1StringView("sourceMs")).toDouble(1234.5))) { return QStringLiteral("ReframeKeyframe::sourceMsOr"); }
    if (!(node.sourceMsOr(-7.25) == src.value(QLatin1StringView("sourceMs")).toDouble(-7.25))) { return QStringLiteral("ReframeKeyframe::sourceMsOr"); }
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("ReframeKeyframe::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("ReframeKeyframe::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("ReframeKeyframe::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("ReframeKeyframe::yOr"); }
    if (!(node.zoomOr(1234.5) == src.value(QLatin1StringView("zoom")).toDouble(1234.5))) { return QStringLiteral("ReframeKeyframe::zoomOr"); }
    if (!(node.zoomOr(-7.25) == src.value(QLatin1StringView("zoom")).toDouble(-7.25))) { return QStringLiteral("ReframeKeyframe::zoomOr"); }
    return {};
}

// Returns the name of the first getter of ClipReframe that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipReframe& node, const QJsonObject& src) {
    if (!(node.modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipReframe::modeOr"); }
    if (!(node.modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipReframe::modeOr"); }
    if (!(node.trackIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("trackId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipReframe::trackIdOr"); }
    if (!(node.trackIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("trackId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipReframe::trackIdOr"); }
    if (!(node.safeMarginOr(1234.5) == src.value(QLatin1StringView("safeMargin")).toDouble(1234.5))) { return QStringLiteral("ClipReframe::safeMarginOr"); }
    if (!(node.safeMarginOr(-7.25) == src.value(QLatin1StringView("safeMargin")).toDouble(-7.25))) { return QStringLiteral("ClipReframe::safeMarginOr"); }
    if (!(node.smoothingOr(1234.5) == src.value(QLatin1StringView("smoothing")).toDouble(1234.5))) { return QStringLiteral("ClipReframe::smoothingOr"); }
    if (!(node.smoothingOr(-7.25) == src.value(QLatin1StringView("smoothing")).toDouble(-7.25))) { return QStringLiteral("ClipReframe::smoothingOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipReframe::sourceAssetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipReframe::sourceAssetIdOr"); }
    if (!(node.sourceWidthOr(1234.5) == src.value(QLatin1StringView("sourceWidth")).toDouble(1234.5))) { return QStringLiteral("ClipReframe::sourceWidthOr"); }
    if (!(node.sourceWidthOr(-7.25) == src.value(QLatin1StringView("sourceWidth")).toDouble(-7.25))) { return QStringLiteral("ClipReframe::sourceWidthOr"); }
    if (!(node.sourceHeightOr(1234.5) == src.value(QLatin1StringView("sourceHeight")).toDouble(1234.5))) { return QStringLiteral("ClipReframe::sourceHeightOr"); }
    if (!(node.sourceHeightOr(-7.25) == src.value(QLatin1StringView("sourceHeight")).toDouble(-7.25))) { return QStringLiteral("ClipReframe::sourceHeightOr"); }
    return {};
}

// Returns the name of the first getter of ClipTimeRemapKeyframesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipTimeRemapKeyframesItem& node, const QJsonObject& src) {
    if (!(node.tOr(1234.5) == src.value(QLatin1StringView("t")).toDouble(1234.5))) { return QStringLiteral("ClipTimeRemapKeyframesItem::tOr"); }
    if (!(node.tOr(-7.25) == src.value(QLatin1StringView("t")).toDouble(-7.25))) { return QStringLiteral("ClipTimeRemapKeyframesItem::tOr"); }
    if (!(node.sourceMsOr(1234.5) == src.value(QLatin1StringView("sourceMs")).toDouble(1234.5))) { return QStringLiteral("ClipTimeRemapKeyframesItem::sourceMsOr"); }
    if (!(node.sourceMsOr(-7.25) == src.value(QLatin1StringView("sourceMs")).toDouble(-7.25))) { return QStringLiteral("ClipTimeRemapKeyframesItem::sourceMsOr"); }
    if (!(node.easingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipTimeRemapKeyframesItem::easingOr"); }
    if (!(node.easingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("easing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipTimeRemapKeyframesItem::easingOr"); }
    return {};
}

// Returns the name of the first getter of MidiExpressionPoint that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiExpressionPoint& node, const QJsonObject& src) {
    if (!(node.tickOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("tick")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiExpressionPoint::tickOr"); }
    if (!(node.tickOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("tick")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiExpressionPoint::tickOr"); }
    if (!(node.valueOr(1234.5) == src.value(QLatin1StringView("value")).toDouble(1234.5))) { return QStringLiteral("MidiExpressionPoint::valueOr"); }
    if (!(node.valueOr(-7.25) == src.value(QLatin1StringView("value")).toDouble(-7.25))) { return QStringLiteral("MidiExpressionPoint::valueOr"); }
    return {};
}

// Returns the name of the first getter of MidiNote that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiNote& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiNote::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiNote::idOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiNote::pitchOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiNote::pitchOr"); }
    if (!(node.velocityOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("velocity")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiNote::velocityOr"); }
    if (!(node.velocityOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("velocity")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiNote::velocityOr"); }
    if (!(node.startTickOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("startTick")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiNote::startTickOr"); }
    if (!(node.startTickOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("startTick")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiNote::startTickOr"); }
    if (!(node.durationTickOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("durationTick")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiNote::durationTickOr"); }
    if (!(node.durationTickOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("durationTick")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiNote::durationTickOr"); }
    if (!(node.mutedOr(true) == src.value(QLatin1StringView("muted")).toBool(true))) { return QStringLiteral("MidiNote::mutedOr"); }
    if (!(node.mutedOr(false) == src.value(QLatin1StringView("muted")).toBool(false))) { return QStringLiteral("MidiNote::mutedOr"); }
    if (!(node.channelOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("channel")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiNote::channelOr"); }
    if (!(node.channelOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("channel")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiNote::channelOr"); }
    if (!(node.releaseVelocityOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("releaseVelocity")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiNote::releaseVelocityOr"); }
    if (!(node.releaseVelocityOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("releaseVelocity")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiNote::releaseVelocityOr"); }
    return {};
}

// Returns the name of the first getter of MidiControllerPoint that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiControllerPoint& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiControllerPoint::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiControllerPoint::idOr"); }
    if (!(node.tickOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("tick")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiControllerPoint::tickOr"); }
    if (!(node.tickOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("tick")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiControllerPoint::tickOr"); }
    if (!(node.valueOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("value")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiControllerPoint::valueOr"); }
    if (!(node.valueOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("value")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiControllerPoint::valueOr"); }
    return {};
}

// Returns the name of the first getter of MidiControllerLane that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MidiControllerLane& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiControllerLane::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiControllerLane::idOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiControllerLane::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiControllerLane::kindOr"); }
    if (!(node.ccOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("cc")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiControllerLane::ccOr"); }
    if (!(node.ccOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("cc")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiControllerLane::ccOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiControllerLane::pitchOr"); }
    if (!(node.pitchOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("pitch")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiControllerLane::pitchOr"); }
    if (!(node.channelOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("channel")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("MidiControllerLane::channelOr"); }
    if (!(node.channelOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("channel")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("MidiControllerLane::channelOr"); }
    if (!(node.interpolationOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("interpolation")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MidiControllerLane::interpolationOr"); }
    if (!(node.interpolationOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("interpolation")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MidiControllerLane::interpolationOr"); }
    return {};
}

// Returns the name of the first getter of ClipHarmony that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ClipHarmony& node, const QJsonObject& src) {
    if (!(node.styleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("style")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::styleOr"); }
    if (!(node.styleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("style")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::styleOr"); }
    if (!(node.inputOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("input")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::inputOr"); }
    if (!(node.inputOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("input")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::inputOr"); }
    if (!(node.chordTrackIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("chordTrackId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::chordTrackIdOr"); }
    if (!(node.chordTrackIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("chordTrackId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::chordTrackIdOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipHarmony::octaveOr"); }
    if (!(node.octaveOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("octave")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipHarmony::octaveOr"); }
    if (!(node.orderOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("order")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::orderOr"); }
    if (!(node.orderOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("order")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::orderOr"); }
    if (!(node.rateOr(1234.5) == src.value(QLatin1StringView("rate")).toDouble(1234.5))) { return QStringLiteral("ClipHarmony::rateOr"); }
    if (!(node.rateOr(-7.25) == src.value(QLatin1StringView("rate")).toDouble(-7.25))) { return QStringLiteral("ClipHarmony::rateOr"); }
    if (!(node.octavesOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("octaves")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipHarmony::octavesOr"); }
    if (!(node.octavesOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("octaves")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipHarmony::octavesOr"); }
    if (!(node.gateOr(1234.5) == src.value(QLatin1StringView("gate")).toDouble(1234.5))) { return QStringLiteral("ClipHarmony::gateOr"); }
    if (!(node.gateOr(-7.25) == src.value(QLatin1StringView("gate")).toDouble(-7.25))) { return QStringLiteral("ClipHarmony::gateOr"); }
    if (!(node.seedOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipHarmony::seedOr"); }
    if (!(node.seedOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("seed")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipHarmony::seedOr"); }
    if (!(node.strumMsOr(1234.5) == src.value(QLatin1StringView("strumMs")).toDouble(1234.5))) { return QStringLiteral("ClipHarmony::strumMsOr"); }
    if (!(node.strumMsOr(-7.25) == src.value(QLatin1StringView("strumMs")).toDouble(-7.25))) { return QStringLiteral("ClipHarmony::strumMsOr"); }
    if (!(node.strumDirectionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("strumDirection")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::strumDirectionOr"); }
    if (!(node.strumDirectionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("strumDirection")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::strumDirectionOr"); }
    if (!(node.voicingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voicing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::voicingOr"); }
    if (!(node.voicingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voicing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::voicingOr"); }
    if (!(node.scaleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scale")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::scaleOr"); }
    if (!(node.scaleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scale")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::scaleOr"); }
    if (!(node.scaleTypeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scaleType")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ClipHarmony::scaleTypeOr"); }
    if (!(node.scaleTypeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scaleType")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ClipHarmony::scaleTypeOr"); }
    if (!(node.scaleKeyOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("scaleKey")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("ClipHarmony::scaleKeyOr"); }
    if (!(node.scaleKeyOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("scaleKey")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("ClipHarmony::scaleKeyOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClipPatternRowCyclesValue that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClipPatternRowCyclesValue& node, const QJsonObject& src) {
    if (!(node.cycleOffsetOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("cycleOffset")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClipPatternRowCyclesValue::cycleOffsetOr"); }
    if (!(node.cycleOffsetOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("cycleOffset")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClipPatternRowCyclesValue::cycleOffsetOr"); }
    if (!(node.lastCycleOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("lastCycle")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClipPatternRowCyclesValue::lastCycleOr"); }
    if (!(node.lastCycleOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("lastCycle")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClipPatternRowCyclesValue::lastCycleOr"); }
    if (!(node.wanderPosOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("wanderPos")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClipPatternRowCyclesValue::wanderPosOr"); }
    if (!(node.wanderPosOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("wanderPos")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClipPatternRowCyclesValue::wanderPosOr"); }
    return {};
}

// Returns the name of the first getter of TimelineClip that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineClip& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::idOr"); }
    if (!(node.trackIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("trackId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::trackIdOr"); }
    if (!(node.trackIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("trackId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::trackIdOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::nameOr"); }
    if (!(node.startMsOr(1234.5) == src.value(QLatin1StringView("startMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::startMsOr"); }
    if (!(node.startMsOr(-7.25) == src.value(QLatin1StringView("startMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::startMsOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::durationMsOr"); }
    if (!(node.inPointMsOr(1234.5) == src.value(QLatin1StringView("inPointMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::inPointMsOr"); }
    if (!(node.inPointMsOr(-7.25) == src.value(QLatin1StringView("inPointMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::inPointMsOr"); }
    if (!(node.outPointMsOr(1234.5) == src.value(QLatin1StringView("outPointMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::outPointMsOr"); }
    if (!(node.outPointMsOr(-7.25) == src.value(QLatin1StringView("outPointMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::outPointMsOr"); }
    if (!(node.loopLengthMsOr(1234.5) == src.value(QLatin1StringView("loopLengthMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::loopLengthMsOr"); }
    if (!(node.loopLengthMsOr(-7.25) == src.value(QLatin1StringView("loopLengthMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::loopLengthMsOr"); }
    if (!(node.transposeOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("transpose")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClip::transposeOr"); }
    if (!(node.transposeOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("transpose")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClip::transposeOr"); }
    if (!(node.velocityOffsetOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("velocityOffset")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClip::velocityOffsetOr"); }
    if (!(node.velocityOffsetOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("velocityOffset")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClip::velocityOffsetOr"); }
    if (!(node.mediaTypeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("mediaType")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::mediaTypeOr"); }
    if (!(node.mediaTypeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("mediaType")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::mediaTypeOr"); }
    if (!(node.sourceTypeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceType")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::sourceTypeOr"); }
    if (!(node.sourceTypeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceType")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::sourceTypeOr"); }
    if (!(node.bindingKindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("bindingKind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::bindingKindOr"); }
    if (!(node.bindingKindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("bindingKind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::bindingKindOr"); }
    if (!(node.workflowIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflowId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::workflowIdOr"); }
    if (!(node.workflowIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflowId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::workflowIdOr"); }
    if (!(node.selectedOutputNodeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("selectedOutputNodeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::selectedOutputNodeIdOr"); }
    if (!(node.selectedOutputNodeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("selectedOutputNodeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::selectedOutputNodeIdOr"); }
    if (!(node.promptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::promptOr"); }
    if (!(node.promptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::promptOr"); }
    if (!(node.negativePromptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("negativePrompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::negativePromptOr"); }
    if (!(node.negativePromptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("negativePrompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::negativePromptOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::modelOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::voiceOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::voiceOr"); }
    if (!(node.sourceClipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceClipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::sourceClipIdOr"); }
    if (!(node.sourceClipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceClipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::sourceClipIdOr"); }
    if (!(node.linkIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("linkId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::linkIdOr"); }
    if (!(node.linkIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("linkId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::linkIdOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::heightOr"); }
    if (!(node.aspectRatioOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("aspectRatio")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::aspectRatioOr"); }
    if (!(node.aspectRatioOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("aspectRatio")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::aspectRatioOr"); }
    if (!(node.resolutionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("resolution")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::resolutionOr"); }
    if (!(node.resolutionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("resolution")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::resolutionOr"); }
    if (!(node.strengthOr(1234.5) == src.value(QLatin1StringView("strength")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::strengthOr"); }
    if (!(node.strengthOr(-7.25) == src.value(QLatin1StringView("strength")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::strengthOr"); }
    if (!(node.numInferenceStepsOr(1234.5) == src.value(QLatin1StringView("numInferenceSteps")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::numInferenceStepsOr"); }
    if (!(node.numInferenceStepsOr(-7.25) == src.value(QLatin1StringView("numInferenceSteps")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::numInferenceStepsOr"); }
    if (!(node.seedOr(1234.5) == src.value(QLatin1StringView("seed")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::seedOr"); }
    if (!(node.seedOr(-7.25) == src.value(QLatin1StringView("seed")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::seedOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::dependencyHashOr"); }
    if (!(node.dependencyHashOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("dependencyHash")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::dependencyHashOr"); }
    if (!(node.lastGeneratedHashOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lastGeneratedHash")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::lastGeneratedHashOr"); }
    if (!(node.lastGeneratedHashOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lastGeneratedHash")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::lastGeneratedHashOr"); }
    if (!(node.currentAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("currentAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::currentAssetIdOr"); }
    if (!(node.currentAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("currentAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::currentAssetIdOr"); }
    if (!(node.activeTakeIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("activeTakeId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::activeTakeIdOr"); }
    if (!(node.activeTakeIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("activeTakeId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::activeTakeIdOr"); }
    if (!(node.thumbnailAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("thumbnailAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::thumbnailAssetIdOr"); }
    if (!(node.thumbnailAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("thumbnailAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::thumbnailAssetIdOr"); }
    if (!(node.waveformAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("waveformAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::waveformAssetIdOr"); }
    if (!(node.waveformAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("waveformAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::waveformAssetIdOr"); }
    if (!(node.storyboardBoardIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("storyboardBoardId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::storyboardBoardIdOr"); }
    if (!(node.storyboardBoardIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("storyboardBoardId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::storyboardBoardIdOr"); }
    if (!(node.storyboardShotIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("storyboardShotId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::storyboardShotIdOr"); }
    if (!(node.storyboardShotIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("storyboardShotId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::storyboardShotIdOr"); }
    if (!(node.storyboardElementIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("storyboardElementId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::storyboardElementIdOr"); }
    if (!(node.storyboardElementIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("storyboardElementId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::storyboardElementIdOr"); }
    if (!(node.storyboardElementRoleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("storyboardElementRole")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::storyboardElementRoleOr"); }
    if (!(node.storyboardElementRoleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("storyboardElementRole")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::storyboardElementRoleOr"); }
    if (!(node.storyboardMaterializationBaselineOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("storyboardMaterializationBaseline")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::storyboardMaterializationBaselineOr"); }
    if (!(node.storyboardMaterializationBaselineOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("storyboardMaterializationBaseline")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::storyboardMaterializationBaselineOr"); }
    if (!(node.scriptIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::scriptIdOr"); }
    if (!(node.scriptIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scriptId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::scriptIdOr"); }
    if (!(node.scriptLineIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("scriptLineId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::scriptLineIdOr"); }
    if (!(node.scriptLineIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("scriptLineId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::scriptLineIdOr"); }
    if (!(node.beatIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("beatId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::beatIdOr"); }
    if (!(node.beatIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("beatId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::beatIdOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::statusOr"); }
    if (!(node.lockedOr(true) == src.value(QLatin1StringView("locked")).toBool(true))) { return QStringLiteral("TimelineClip::lockedOr"); }
    if (!(node.lockedOr(false) == src.value(QLatin1StringView("locked")).toBool(false))) { return QStringLiteral("TimelineClip::lockedOr"); }
    if (!(node.mutedOr(true) == src.value(QLatin1StringView("muted")).toBool(true))) { return QStringLiteral("TimelineClip::mutedOr"); }
    if (!(node.mutedOr(false) == src.value(QLatin1StringView("muted")).toBool(false))) { return QStringLiteral("TimelineClip::mutedOr"); }
    if (!(node.hiddenOr(true) == src.value(QLatin1StringView("hidden")).toBool(true))) { return QStringLiteral("TimelineClip::hiddenOr"); }
    if (!(node.hiddenOr(false) == src.value(QLatin1StringView("hidden")).toBool(false))) { return QStringLiteral("TimelineClip::hiddenOr"); }
    if (!(node.opacityOr(1234.5) == src.value(QLatin1StringView("opacity")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::opacityOr"); }
    if (!(node.opacityOr(-7.25) == src.value(QLatin1StringView("opacity")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::opacityOr"); }
    if (!(node.blendModeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("blendMode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::blendModeOr"); }
    if (!(node.blendModeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("blendMode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::blendModeOr"); }
    if (!(node.speedMultiplierOr(1234.5) == src.value(QLatin1StringView("speedMultiplier")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::speedMultiplierOr"); }
    if (!(node.speedMultiplierOr(-7.25) == src.value(QLatin1StringView("speedMultiplier")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::speedMultiplierOr"); }
    if (!(node.speedBakedOr(true) == src.value(QLatin1StringView("speedBaked")).toBool(true))) { return QStringLiteral("TimelineClip::speedBakedOr"); }
    if (!(node.speedBakedOr(false) == src.value(QLatin1StringView("speedBaked")).toBool(false))) { return QStringLiteral("TimelineClip::speedBakedOr"); }
    if (!(node.volumeDbOr(1234.5) == src.value(QLatin1StringView("volumeDb")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::volumeDbOr"); }
    if (!(node.volumeDbOr(-7.25) == src.value(QLatin1StringView("volumeDb")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::volumeDbOr"); }
    if (!(node.fadeInMsOr(1234.5) == src.value(QLatin1StringView("fadeInMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::fadeInMsOr"); }
    if (!(node.fadeInMsOr(-7.25) == src.value(QLatin1StringView("fadeInMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::fadeInMsOr"); }
    if (!(node.fadeOutMsOr(1234.5) == src.value(QLatin1StringView("fadeOutMs")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::fadeOutMsOr"); }
    if (!(node.fadeOutMsOr(-7.25) == src.value(QLatin1StringView("fadeOutMs")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::fadeOutMsOr"); }
    if (!(node.fadeInShapeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("fadeInShape")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::fadeInShapeOr"); }
    if (!(node.fadeInShapeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("fadeInShape")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::fadeInShapeOr"); }
    if (!(node.fadeOutShapeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("fadeOutShape")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::fadeOutShapeOr"); }
    if (!(node.fadeOutShapeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("fadeOutShape")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::fadeOutShapeOr"); }
    if (!(node.audioRoleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("audioRole")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::audioRoleOr"); }
    if (!(node.audioRoleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("audioRole")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::audioRoleOr"); }
    if (!(node.borderRadiusOr(1234.5) == src.value(QLatin1StringView("borderRadius")).toDouble(1234.5))) { return QStringLiteral("TimelineClip::borderRadiusOr"); }
    if (!(node.borderRadiusOr(-7.25) == src.value(QLatin1StringView("borderRadius")).toDouble(-7.25))) { return QStringLiteral("TimelineClip::borderRadiusOr"); }
    if (!(node.speakerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("speaker")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::speakerOr"); }
    if (!(node.speakerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("speaker")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::speakerOr"); }
    if (!(node.paragraphIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("paragraphId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::paragraphIdOr"); }
    if (!(node.paragraphIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("paragraphId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::paragraphIdOr"); }
    if (!(node.labelColorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("labelColor")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::labelColorOr"); }
    if (!(node.labelColorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("labelColor")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::labelColorOr"); }
    if (!(node.parentIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parentId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::parentIdOr"); }
    if (!(node.parentIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parentId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::parentIdOr"); }
    if (!(node.sourceSceneOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceScene")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::sourceSceneOr"); }
    if (!(node.sourceSceneOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceScene")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::sourceSceneOr"); }
    if (!(node.compositionIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("compositionId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineClip::compositionIdOr"); }
    if (!(node.compositionIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("compositionId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineClip::compositionIdOr"); }
    if (!(node.patternPhaseTicksOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("patternPhaseTicks")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineClip::patternPhaseTicksOr"); }
    if (!(node.patternPhaseTicksOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("patternPhaseTicks")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineClip::patternPhaseTicksOr"); }
    return {};
}

// Returns the name of the first getter of TimelineMarker that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineMarker& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineMarker::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineMarker::idOr"); }
    if (!(node.timeMsOr(1234.5) == src.value(QLatin1StringView("timeMs")).toDouble(1234.5))) { return QStringLiteral("TimelineMarker::timeMsOr"); }
    if (!(node.timeMsOr(-7.25) == src.value(QLatin1StringView("timeMs")).toDouble(-7.25))) { return QStringLiteral("TimelineMarker::timeMsOr"); }
    if (!(node.labelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineMarker::labelOr"); }
    if (!(node.labelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineMarker::labelOr"); }
    if (!(node.colorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineMarker::colorOr"); }
    if (!(node.colorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("color")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineMarker::colorOr"); }
    if (!(node.noteOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("note")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineMarker::noteOr"); }
    if (!(node.noteOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("note")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineMarker::noteOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("TimelineMarker::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("TimelineMarker::durationMsOr"); }
    if (!(node.authorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("author")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineMarker::authorOr"); }
    if (!(node.authorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("author")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineMarker::authorOr"); }
    return {};
}

// Returns the name of the first getter of TimelineDocumentStoryboardMaterializationsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineDocumentStoryboardMaterializationsItem& node, const QJsonObject& src) {
    if (!(node.boardIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("boardId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineDocumentStoryboardMaterializationsItem::boardIdOr"); }
    if (!(node.boardIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("boardId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineDocumentStoryboardMaterializationsItem::boardIdOr"); }
    if (!(node.stageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stage")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineDocumentStoryboardMaterializationsItem::stageOr"); }
    if (!(node.stageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stage")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineDocumentStoryboardMaterializationsItem::stageOr"); }
    return {};
}

// Returns the name of the first getter of TranscriptLine that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TranscriptLine& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TranscriptLine::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TranscriptLine::idOr"); }
    if (!(node.textOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TranscriptLine::textOr"); }
    if (!(node.textOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TranscriptLine::textOr"); }
    if (!(node.beatStartMsOr(1234.5) == src.value(QLatin1StringView("beatStartMs")).toDouble(1234.5))) { return QStringLiteral("TranscriptLine::beatStartMsOr"); }
    if (!(node.beatStartMsOr(-7.25) == src.value(QLatin1StringView("beatStartMs")).toDouble(-7.25))) { return QStringLiteral("TranscriptLine::beatStartMsOr"); }
    return {};
}

// Returns the name of the first getter of TimelineTempoTimeSignature that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineTempoTimeSignature& node, const QJsonObject& src) {
    if (!(node.beatsPerBarOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("beatsPerBar")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineTempoTimeSignature::beatsPerBarOr"); }
    if (!(node.beatsPerBarOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("beatsPerBar")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineTempoTimeSignature::beatsPerBarOr"); }
    if (!(node.beatUnitOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("beatUnit")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineTempoTimeSignature::beatUnitOr"); }
    if (!(node.beatUnitOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("beatUnit")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineTempoTimeSignature::beatUnitOr"); }
    return {};
}

// Returns the name of the first getter of TimelineTempo that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineTempo& node, const QJsonObject& src) {
    if (!(node.bpmOr(1234.5) == src.value(QLatin1StringView("bpm")).toDouble(1234.5))) { return QStringLiteral("TimelineTempo::bpmOr"); }
    if (!(node.bpmOr(-7.25) == src.value(QLatin1StringView("bpm")).toDouble(-7.25))) { return QStringLiteral("TimelineTempo::bpmOr"); }
    if (!(node.offsetMsOr(1234.5) == src.value(QLatin1StringView("offsetMs")).toDouble(1234.5))) { return QStringLiteral("TimelineTempo::offsetMsOr"); }
    if (!(node.offsetMsOr(-7.25) == src.value(QLatin1StringView("offsetMs")).toDouble(-7.25))) { return QStringLiteral("TimelineTempo::offsetMsOr"); }
    return {};
}

// Returns the name of the first getter of TimelineMasterChannel that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineMasterChannel& node, const QJsonObject& src) {
    if (!(node.volumeDbOr(1234.5) == src.value(QLatin1StringView("volumeDb")).toDouble(1234.5))) { return QStringLiteral("TimelineMasterChannel::volumeDbOr"); }
    if (!(node.volumeDbOr(-7.25) == src.value(QLatin1StringView("volumeDb")).toDouble(-7.25))) { return QStringLiteral("TimelineMasterChannel::volumeDbOr"); }
    if (!(node.panOr(1234.5) == src.value(QLatin1StringView("pan")).toDouble(1234.5))) { return QStringLiteral("TimelineMasterChannel::panOr"); }
    if (!(node.panOr(-7.25) == src.value(QLatin1StringView("pan")).toDouble(-7.25))) { return QStringLiteral("TimelineMasterChannel::panOr"); }
    if (!(node.limiterOr(true) == src.value(QLatin1StringView("limiter")).toBool(true))) { return QStringLiteral("TimelineMasterChannel::limiterOr"); }
    if (!(node.limiterOr(false) == src.value(QLatin1StringView("limiter")).toBool(false))) { return QStringLiteral("TimelineMasterChannel::limiterOr"); }
    return {};
}

// Returns the name of the first getter of TimelineMusic that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineMusic& node, const QJsonObject& src) {
    if (!(node.autoCrossfadeMsOr(1234.5) == src.value(QLatin1StringView("autoCrossfadeMs")).toDouble(1234.5))) { return QStringLiteral("TimelineMusic::autoCrossfadeMsOr"); }
    if (!(node.autoCrossfadeMsOr(-7.25) == src.value(QLatin1StringView("autoCrossfadeMs")).toDouble(-7.25))) { return QStringLiteral("TimelineMusic::autoCrossfadeMsOr"); }
    return {};
}

// Returns the name of the first getter of ProductionReferenceBinding that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionReferenceBinding& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReferenceBinding::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReferenceBinding::kindOr"); }
    if (!(node.asset_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("asset_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReferenceBinding::asset_idOr"); }
    if (!(node.asset_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("asset_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReferenceBinding::asset_idOr"); }
    if (!(node.entity_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("entity_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReferenceBinding::entity_idOr"); }
    if (!(node.entity_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("entity_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReferenceBinding::entity_idOr"); }
    if (!(node.labelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReferenceBinding::labelOr"); }
    if (!(node.labelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReferenceBinding::labelOr"); }
    return {};
}

// Returns the name of the first getter of CreativeContextOrigin that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CreativeContextOrigin& node, const QJsonObject& src) {
    if (!(node.document_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("document_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContextOrigin::document_idOr"); }
    if (!(node.document_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("document_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContextOrigin::document_idOr"); }
    if (!(node.document_kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("document_kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContextOrigin::document_kindOr"); }
    if (!(node.document_kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("document_kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContextOrigin::document_kindOr"); }
    if (!(node.authoring_fingerprintOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("authoring_fingerprint")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContextOrigin::authoring_fingerprintOr"); }
    if (!(node.authoring_fingerprintOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("authoring_fingerprint")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContextOrigin::authoring_fingerprintOr"); }
    return {};
}

// Returns the name of the first getter of CreativeContext that differs from the read of `src`, or an empty string.
inline QString checkGetters(const CreativeContext& node, const QJsonObject& src) {
    if (!(node.schema_versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("schema_version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("CreativeContext::schema_versionOr"); }
    if (!(node.schema_versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("schema_version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("CreativeContext::schema_versionOr"); }
    if (!(node.product_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("product_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContext::product_nameOr"); }
    if (!(node.product_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("product_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContext::product_nameOr"); }
    if (!(node.product_descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("product_description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContext::product_descriptionOr"); }
    if (!(node.product_descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("product_description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContext::product_descriptionOr"); }
    if (!(node.audienceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("audience")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContext::audienceOr"); }
    if (!(node.audienceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("audience")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContext::audienceOr"); }
    if (!(node.objectiveOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("objective")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContext::objectiveOr"); }
    if (!(node.objectiveOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("objective")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContext::objectiveOr"); }
    if (!(node.toneOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("tone")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("CreativeContext::toneOr"); }
    if (!(node.toneOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("tone")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("CreativeContext::toneOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSetupGenerationSettingsVideo that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSetupGenerationSettingsVideo& node, const QJsonObject& src) {
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupGenerationSettingsVideo::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupGenerationSettingsVideo::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupGenerationSettingsVideo::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupGenerationSettingsVideo::modelOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSetupGenerationSettingsVoice that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSetupGenerationSettingsVoice& node, const QJsonObject& src) {
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupGenerationSettingsVoice::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupGenerationSettingsVoice::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupGenerationSettingsVoice::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupGenerationSettingsVoice::modelOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupGenerationSettingsVoice::voiceOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupGenerationSettingsVoice::voiceOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSetupPreparedGenerationRequestsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSetupPreparedGenerationRequestsItem& node, const QJsonObject& src) {
    if (!(node.clip_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clip_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::clip_idOr"); }
    if (!(node.clip_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clip_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::clip_idOr"); }
    if (!(node.request_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("request_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::request_idOr"); }
    if (!(node.request_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("request_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::request_idOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::kindOr"); }
    if (!(node.beat_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("beat_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::beat_idOr"); }
    if (!(node.beat_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("beat_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::beat_idOr"); }
    if (!(node.variation_indexOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("variation_index")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::variation_indexOr"); }
    if (!(node.variation_indexOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("variation_index")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineSetupPreparedGenerationRequestsItem::variation_indexOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSetupPreparedGeneration that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSetupPreparedGeneration& node, const QJsonObject& src) {
    if (!(node.batch_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("batch_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGeneration::batch_idOr"); }
    if (!(node.batch_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("batch_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGeneration::batch_idOr"); }
    if (!(node.fingerprintOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("fingerprint")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGeneration::fingerprintOr"); }
    if (!(node.fingerprintOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("fingerprint")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGeneration::fingerprintOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupPreparedGeneration::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupPreparedGeneration::statusOr"); }
    return {};
}

// Returns the name of the first getter of ProductionSpeechBindingVoice that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionSpeechBindingVoice& node, const QJsonObject& src) {
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBindingVoice::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBindingVoice::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBindingVoice::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBindingVoice::modelOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBindingVoice::voiceOr"); }
    if (!(node.voiceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voice")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBindingVoice::voiceOr"); }
    return {};
}

// Returns the name of the first getter of ProductionSpeechBinding that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionSpeechBinding& node, const QJsonObject& src) {
    if (!(node.script_line_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("script_line_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBinding::script_line_idOr"); }
    if (!(node.script_line_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("script_line_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBinding::script_line_idOr"); }
    if (!(node.speaker_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("speaker_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBinding::speaker_idOr"); }
    if (!(node.speaker_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("speaker_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBinding::speaker_idOr"); }
    if (!(node.textOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBinding::textOr"); }
    if (!(node.textOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("text")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBinding::textOr"); }
    if (!(node.directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBinding::directionOr"); }
    if (!(node.directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBinding::directionOr"); }
    if (!(node.audio_asset_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("audio_asset_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBinding::audio_asset_idOr"); }
    if (!(node.audio_asset_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("audio_asset_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBinding::audio_asset_idOr"); }
    if (!(node.voice_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voice_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionSpeechBinding::voice_idOr"); }
    if (!(node.voice_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voice_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionSpeechBinding::voice_idOr"); }
    return {};
}

// Returns the name of the first getter of ProductionReference that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionReference& node, const QJsonObject& src) {
    if (!(node.uriOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("uri")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReference::uriOr"); }
    if (!(node.uriOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("uri")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReference::uriOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReference::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReference::nameOr"); }
    if (!(node.revisionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("revision")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionReference::revisionOr"); }
    if (!(node.revisionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("revision")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionReference::revisionOr"); }
    return {};
}

// Returns the name of the first getter of ProductionProtectedInput that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProductionProtectedInput& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionProtectedInput::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionProtectedInput::idOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionProtectedInput::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionProtectedInput::kindOr"); }
    if (!(node.asset_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("asset_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionProtectedInput::asset_idOr"); }
    if (!(node.asset_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("asset_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionProtectedInput::asset_idOr"); }
    if (!(node.entity_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("entity_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionProtectedInput::entity_idOr"); }
    if (!(node.entity_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("entity_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionProtectedInput::entity_idOr"); }
    if (!(node.valueOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("value")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProductionProtectedInput::valueOr"); }
    if (!(node.valueOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("value")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProductionProtectedInput::valueOr"); }
    return {};
}

// Returns the name of the first getter of Production that differs from the read of `src`, or an empty string.
inline QString checkGetters(const Production& node, const QJsonObject& src) {
    if (!(node.schema_versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("schema_version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("Production::schema_versionOr"); }
    if (!(node.schema_versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("schema_version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("Production::schema_versionOr"); }
    if (!(node.editorial_purposeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("editorial_purpose")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Production::editorial_purposeOr"); }
    if (!(node.editorial_purposeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("editorial_purpose")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Production::editorial_purposeOr"); }
    if (!(node.visual_treatmentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("visual_treatment")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Production::visual_treatmentOr"); }
    if (!(node.visual_treatmentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("visual_treatment")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Production::visual_treatmentOr"); }
    if (!(node.speech_modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("speech_mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Production::speech_modeOr"); }
    if (!(node.speech_modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("speech_mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Production::speech_modeOr"); }
    if (!(node.media_strategyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("media_strategy")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Production::media_strategyOr"); }
    if (!(node.media_strategyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("media_strategy")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Production::media_strategyOr"); }
    if (!(node.duration_msOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("duration_ms")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("Production::duration_msOr"); }
    if (!(node.duration_msOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("duration_ms")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("Production::duration_msOr"); }
    if (!(node.speech_duration_msOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("speech_duration_ms")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("Production::speech_duration_msOr"); }
    if (!(node.speech_duration_msOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("speech_duration_ms")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("Production::speech_duration_msOr"); }
    if (!(node.local_directionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("local_direction")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Production::local_directionOr"); }
    if (!(node.local_directionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("local_direction")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Production::local_directionOr"); }
    if (!(node.requested_take_countOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("requested_take_count")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("Production::requested_take_countOr"); }
    if (!(node.requested_take_countOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("requested_take_count")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("Production::requested_take_countOr"); }
    return {};
}

// Returns the name of the first getter of TimelineBeat that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineBeat& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineBeat::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineBeat::idOr"); }
    if (!(node.promptOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineBeat::promptOr"); }
    if (!(node.promptOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("prompt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineBeat::promptOr"); }
    if (!(node.duration_msOr(1234.5) == src.value(QLatin1StringView("duration_ms")).toDouble(1234.5))) { return QStringLiteral("TimelineBeat::duration_msOr"); }
    if (!(node.duration_msOr(-7.25) == src.value(QLatin1StringView("duration_ms")).toDouble(-7.25))) { return QStringLiteral("TimelineBeat::duration_msOr"); }
    if (!(node.transitionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("transition")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineBeat::transitionOr"); }
    if (!(node.transitionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("transition")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineBeat::transitionOr"); }
    if (!(node.voiceoverOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("voiceover")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineBeat::voiceoverOr"); }
    if (!(node.voiceoverOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("voiceover")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineBeat::voiceoverOr"); }
    if (!(node.musicOr(true) == src.value(QLatin1StringView("music")).toBool(true))) { return QStringLiteral("TimelineBeat::musicOr"); }
    if (!(node.musicOr(false) == src.value(QLatin1StringView("music")).toBool(false))) { return QStringLiteral("TimelineBeat::musicOr"); }
    if (!(node.clip_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clip_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineBeat::clip_idOr"); }
    if (!(node.clip_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clip_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineBeat::clip_idOr"); }
    if (!(node.source_clip_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source_clip_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineBeat::source_clip_idOr"); }
    if (!(node.source_clip_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source_clip_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineBeat::source_clip_idOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSetupDirectorModel that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSetupDirectorModel& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupDirectorModel::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupDirectorModel::idOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupDirectorModel::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupDirectorModel::providerOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetupDirectorModel::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetupDirectorModel::nameOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSetup that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSetup& node, const QJsonObject& src) {
    if (!(node.stageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stage")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetup::stageOr"); }
    if (!(node.stageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stage")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetup::stageOr"); }
    if (!(node.briefOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("brief")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetup::briefOr"); }
    if (!(node.briefOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("brief")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetup::briefOr"); }
    if (!(node.formatOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("format")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetup::formatOr"); }
    if (!(node.formatOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("format")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetup::formatOr"); }
    if (!(node.voiceoverOr(true) == src.value(QLatin1StringView("voiceover")).toBool(true))) { return QStringLiteral("TimelineSetup::voiceoverOr"); }
    if (!(node.voiceoverOr(false) == src.value(QLatin1StringView("voiceover")).toBool(false))) { return QStringLiteral("TimelineSetup::voiceoverOr"); }
    if (!(node.production_review_fingerprintOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("production_review_fingerprint")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSetup::production_review_fingerprintOr"); }
    if (!(node.production_review_fingerprintOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("production_review_fingerprint")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSetup::production_review_fingerprintOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSourceScenesValue that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSourceScenesValue& node, const QJsonObject& src) {
    if (!(node.groupIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("groupId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSourceScenesValue::groupIdOr"); }
    if (!(node.groupIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("groupId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSourceScenesValue::groupIdOr"); }
    if (!(node.hashOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("hash")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSourceScenesValue::hashOr"); }
    if (!(node.hashOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("hash")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSourceScenesValue::hashOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSource that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSource& node, const QJsonObject& src) {
    if (!(node.langOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("lang")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSource::langOr"); }
    if (!(node.langOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("lang")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSource::langOr"); }
    if (!(node.codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSource::codeOr"); }
    if (!(node.codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSource::codeOr"); }
    if (!(node.bakedAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("bakedAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSource::bakedAtOr"); }
    if (!(node.bakedAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("bakedAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSource::bakedAtOr"); }
    return {};
}

// Returns the name of the first getter of MediaTrackSample that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MediaTrackSample& node, const QJsonObject& src) {
    if (!(node.sourceMsOr(1234.5) == src.value(QLatin1StringView("sourceMs")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::sourceMsOr"); }
    if (!(node.sourceMsOr(-7.25) == src.value(QLatin1StringView("sourceMs")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::sourceMsOr"); }
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::yOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::heightOr"); }
    if (!(node.rotationOr(1234.5) == src.value(QLatin1StringView("rotation")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::rotationOr"); }
    if (!(node.rotationOr(-7.25) == src.value(QLatin1StringView("rotation")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::rotationOr"); }
    if (!(node.maskAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("maskAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrackSample::maskAssetIdOr"); }
    if (!(node.maskAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("maskAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrackSample::maskAssetIdOr"); }
    if (!(node.confidenceOr(1234.5) == src.value(QLatin1StringView("confidence")).toDouble(1234.5))) { return QStringLiteral("MediaTrackSample::confidenceOr"); }
    if (!(node.confidenceOr(-7.25) == src.value(QLatin1StringView("confidence")).toDouble(-7.25))) { return QStringLiteral("MediaTrackSample::confidenceOr"); }
    return {};
}

// Returns the name of the first getter of MediaTrackProvenance that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MediaTrackProvenance& node, const QJsonObject& src) {
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrackProvenance::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrackProvenance::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrackProvenance::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrackProvenance::modelOr"); }
    return {};
}

// Returns the name of the first getter of MediaTrack that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MediaTrack& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrack::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrack::idOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrack::clipIdOr"); }
    if (!(node.clipIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("clipId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrack::clipIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrack::sourceAssetIdOr"); }
    if (!(node.sourceAssetIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceAssetId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrack::sourceAssetIdOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrack::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrack::nameOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrack::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrack::kindOr"); }
    if (!(node.sourceStartMsOr(1234.5) == src.value(QLatin1StringView("sourceStartMs")).toDouble(1234.5))) { return QStringLiteral("MediaTrack::sourceStartMsOr"); }
    if (!(node.sourceStartMsOr(-7.25) == src.value(QLatin1StringView("sourceStartMs")).toDouble(-7.25))) { return QStringLiteral("MediaTrack::sourceStartMsOr"); }
    if (!(node.sourceEndMsOr(1234.5) == src.value(QLatin1StringView("sourceEndMs")).toDouble(1234.5))) { return QStringLiteral("MediaTrack::sourceEndMsOr"); }
    if (!(node.sourceEndMsOr(-7.25) == src.value(QLatin1StringView("sourceEndMs")).toDouble(-7.25))) { return QStringLiteral("MediaTrack::sourceEndMsOr"); }
    if (!(node.confidenceOr(1234.5) == src.value(QLatin1StringView("confidence")).toDouble(1234.5))) { return QStringLiteral("MediaTrack::confidenceOr"); }
    if (!(node.confidenceOr(-7.25) == src.value(QLatin1StringView("confidence")).toDouble(-7.25))) { return QStringLiteral("MediaTrack::confidenceOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MediaTrack::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MediaTrack::statusOr"); }
    return {};
}

// Returns the name of the first getter of TimelineCamera2dPosition that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineCamera2dPosition& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dPosition::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dPosition::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dPosition::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dPosition::yOr"); }
    return {};
}

// Returns the name of the first getter of TimelineCamera2dKeyframesItemPosition that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineCamera2dKeyframesItemPosition& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dKeyframesItemPosition::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dKeyframesItemPosition::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dKeyframesItemPosition::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dKeyframesItemPosition::yOr"); }
    return {};
}

// Returns the name of the first getter of TimelineCamera2dKeyframesItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineCamera2dKeyframesItem& node, const QJsonObject& src) {
    if (!(node.timeMsOr(1234.5) == src.value(QLatin1StringView("timeMs")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dKeyframesItem::timeMsOr"); }
    if (!(node.timeMsOr(-7.25) == src.value(QLatin1StringView("timeMs")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dKeyframesItem::timeMsOr"); }
    if (!(node.depthPxOr(1234.5) == src.value(QLatin1StringView("depthPx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dKeyframesItem::depthPxOr"); }
    if (!(node.depthPxOr(-7.25) == src.value(QLatin1StringView("depthPx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dKeyframesItem::depthPxOr"); }
    if (!(node.focusDepthPxOr(1234.5) == src.value(QLatin1StringView("focusDepthPx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dKeyframesItem::focusDepthPxOr"); }
    if (!(node.focusDepthPxOr(-7.25) == src.value(QLatin1StringView("focusDepthPx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dKeyframesItem::focusDepthPxOr"); }
    if (!(node.aperturePxOr(1234.5) == src.value(QLatin1StringView("aperturePx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2dKeyframesItem::aperturePxOr"); }
    if (!(node.aperturePxOr(-7.25) == src.value(QLatin1StringView("aperturePx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2dKeyframesItem::aperturePxOr"); }
    return {};
}

// Returns the name of the first getter of TimelineCamera2d that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineCamera2d& node, const QJsonObject& src) {
    if (!(node.depthPxOr(1234.5) == src.value(QLatin1StringView("depthPx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2d::depthPxOr"); }
    if (!(node.depthPxOr(-7.25) == src.value(QLatin1StringView("depthPx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2d::depthPxOr"); }
    if (!(node.focalLengthPxOr(1234.5) == src.value(QLatin1StringView("focalLengthPx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2d::focalLengthPxOr"); }
    if (!(node.focalLengthPxOr(-7.25) == src.value(QLatin1StringView("focalLengthPx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2d::focalLengthPxOr"); }
    if (!(node.focusDepthPxOr(1234.5) == src.value(QLatin1StringView("focusDepthPx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2d::focusDepthPxOr"); }
    if (!(node.focusDepthPxOr(-7.25) == src.value(QLatin1StringView("focusDepthPx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2d::focusDepthPxOr"); }
    if (!(node.aperturePxOr(1234.5) == src.value(QLatin1StringView("aperturePx")).toDouble(1234.5))) { return QStringLiteral("TimelineCamera2d::aperturePxOr"); }
    if (!(node.aperturePxOr(-7.25) == src.value(QLatin1StringView("aperturePx")).toDouble(-7.25))) { return QStringLiteral("TimelineCamera2d::aperturePxOr"); }
    return {};
}

// Returns the name of the first getter of TimelineDocument that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineDocument& node, const QJsonObject& src) {
    if (!(node.workingColorSpaceVersionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("workingColorSpaceVersion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineDocument::workingColorSpaceVersionOr"); }
    if (!(node.workingColorSpaceVersionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("workingColorSpaceVersion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineDocument::workingColorSpaceVersionOr"); }
    if (!(node.dropFrameOr(true) == src.value(QLatin1StringView("dropFrame")).toBool(true))) { return QStringLiteral("TimelineDocument::dropFrameOr"); }
    if (!(node.dropFrameOr(false) == src.value(QLatin1StringView("dropFrame")).toBool(false))) { return QStringLiteral("TimelineDocument::dropFrameOr"); }
    if (!(node.scriptEnabledOr(true) == src.value(QLatin1StringView("scriptEnabled")).toBool(true))) { return QStringLiteral("TimelineDocument::scriptEnabledOr"); }
    if (!(node.scriptEnabledOr(false) == src.value(QLatin1StringView("scriptEnabled")).toBool(false))) { return QStringLiteral("TimelineDocument::scriptEnabledOr"); }
    if (!(node.templateIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("templateId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineDocument::templateIdOr"); }
    if (!(node.templateIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("templateId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineDocument::templateIdOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSequenceResponseStoryboardMaterializationsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSequenceResponseStoryboardMaterializationsItem& node, const QJsonObject& src) {
    if (!(node.boardIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("boardId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponseStoryboardMaterializationsItem::boardIdOr"); }
    if (!(node.boardIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("boardId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponseStoryboardMaterializationsItem::boardIdOr"); }
    if (!(node.stageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("stage")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponseStoryboardMaterializationsItem::stageOr"); }
    if (!(node.stageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("stage")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponseStoryboardMaterializationsItem::stageOr"); }
    return {};
}

// Returns the name of the first getter of TimelineSequenceResponse that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TimelineSequenceResponse& node, const QJsonObject& src) {
    if (!(node.workingColorSpaceVersionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("workingColorSpaceVersion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineSequenceResponse::workingColorSpaceVersionOr"); }
    if (!(node.workingColorSpaceVersionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("workingColorSpaceVersion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineSequenceResponse::workingColorSpaceVersionOr"); }
    if (!(node.dropFrameOr(true) == src.value(QLatin1StringView("dropFrame")).toBool(true))) { return QStringLiteral("TimelineSequenceResponse::dropFrameOr"); }
    if (!(node.dropFrameOr(false) == src.value(QLatin1StringView("dropFrame")).toBool(false))) { return QStringLiteral("TimelineSequenceResponse::dropFrameOr"); }
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::idOr"); }
    if (!(node.projectIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("projectId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::projectIdOr"); }
    if (!(node.projectIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("projectId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::projectIdOr"); }
    if (!(node.workflowIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflowId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::workflowIdOr"); }
    if (!(node.workflowIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflowId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::workflowIdOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::nameOr"); }
    if (!(node.fpsOr(1234.5) == src.value(QLatin1StringView("fps")).toDouble(1234.5))) { return QStringLiteral("TimelineSequenceResponse::fpsOr"); }
    if (!(node.fpsOr(-7.25) == src.value(QLatin1StringView("fps")).toDouble(-7.25))) { return QStringLiteral("TimelineSequenceResponse::fpsOr"); }
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("TimelineSequenceResponse::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("TimelineSequenceResponse::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("TimelineSequenceResponse::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("TimelineSequenceResponse::heightOr"); }
    if (!(node.durationMsOr(1234.5) == src.value(QLatin1StringView("durationMs")).toDouble(1234.5))) { return QStringLiteral("TimelineSequenceResponse::durationMsOr"); }
    if (!(node.durationMsOr(-7.25) == src.value(QLatin1StringView("durationMs")).toDouble(-7.25))) { return QStringLiteral("TimelineSequenceResponse::durationMsOr"); }
    if (!(node.scriptEnabledOr(true) == src.value(QLatin1StringView("scriptEnabled")).toBool(true))) { return QStringLiteral("TimelineSequenceResponse::scriptEnabledOr"); }
    if (!(node.scriptEnabledOr(false) == src.value(QLatin1StringView("scriptEnabled")).toBool(false))) { return QStringLiteral("TimelineSequenceResponse::scriptEnabledOr"); }
    if (!(node.templateIdOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("templateId")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::templateIdOr"); }
    if (!(node.templateIdOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("templateId")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::templateIdOr"); }
    if (!(node.createdAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("createdAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::createdAtOr"); }
    if (!(node.createdAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("createdAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::createdAtOr"); }
    if (!(node.updatedAtOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("updatedAt")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TimelineSequenceResponse::updatedAtOr"); }
    if (!(node.updatedAtOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("updatedAt")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TimelineSequenceResponse::updatedAtOr"); }
    if (!(node.schemaVersionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("schemaVersion")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("TimelineSequenceResponse::schemaVersionOr"); }
    if (!(node.schemaVersionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("schemaVersion")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("TimelineSequenceResponse::schemaVersionOr"); }
    return {};
}

// Returns a failure when a source key is in both `extras` and the typed fields, in neither, or in `extras` with another value.
template <typename T>
QString checkExtras(const T& node, const QJsonObject& src, const QString& where) {
    T typed = node;
    typed.extras = {};
    const QJsonObject written = typed.toJson();
    for (auto it = src.constBegin(); it != src.constEnd(); ++it) {
        const bool inExtras = node.extras.contains(it.key());
        if (inExtras == written.contains(it.key())) { return where + QStringLiteral("::extras ") + it.key(); }
        if (inExtras && node.extras.value(it.key()) != it.value()) { return where + QStringLiteral("::extras value ") + it.key(); }
    }
    for (auto it = node.extras.constBegin(); it != node.extras.constEnd(); ++it) {
        if (!src.contains(it.key())) { return where + QStringLiteral("::extras extra key ") + it.key(); }
    }
    return {};
}

QString checkTree(const TrackGainEffect& node, const QJsonObject& src);
QString checkTree(const TrackEq3Effect& node, const QJsonObject& src);
QString checkTree(const TrackFilterEffect& node, const QJsonObject& src);
QString checkTree(const TrackCompressorEffect& node, const QJsonObject& src);
QString checkTree(const TrackFableEffect& node, const QJsonObject& src);
QString checkTree(const VstPluginRef& node, const QJsonObject& src);
QString checkTree(const TrackVstEffect& node, const QJsonObject& src);
QString checkTree(const TrackColorCorrectionEffect& node, const QJsonObject& src);
QString checkTree(const TrackVideoBlurEffect& node, const QJsonObject& src);
QString checkTree(const TrackSharpenEffect& node, const QJsonObject& src);
QString checkTree(const TrackVignetteEffect& node, const QJsonObject& src);
QString checkTree(const TrackChromaKeyEffect& node, const QJsonObject& src);
QString checkTree(const JuceMidiInstrument& node, const QJsonObject& src);
QString checkTree(const SamplerZone& node, const QJsonObject& src);
QString checkTree(const SamplerMidiInstrument& node, const QJsonObject& src);
QString checkTree(const ModalMidiInstrument& node, const QJsonObject& src);
QString checkTree(const VstMidiInstrument& node, const QJsonObject& src);
QString checkTree(const MidiInstrumentSubtractive& node, const QJsonObject& src);
QString checkTree(const MidiInstrumentWavetableLfo& node, const QJsonObject& src);
QString checkTree(const WavetableOscillator& node, const QJsonObject& src);
QString checkTree(const MidiEnvelope& node, const QJsonObject& src);
QString checkTree(const MidiInstrumentWavetable& node, const QJsonObject& src);
QString checkTree(const MidiInstrumentBass& node, const QJsonObject& src);
QString checkTree(const DrumPadFilter& node, const QJsonObject& src);
QString checkTree(const DrumPad& node, const QJsonObject& src);
QString checkTree(const MidiInstrumentDrum& node, const QJsonObject& src);
QString checkTree(const TimelineChord& node, const QJsonObject& src);
QString checkTree(const AutomationTargetMixer& node, const QJsonObject& src);
QString checkTree(const AutomationTargetDevice& node, const QJsonObject& src);
QString checkTree(const AutomationTargetClip& node, const QJsonObject& src);
QString checkTree(const AutomationLanePointsItem& node, const QJsonObject& src);
QString checkTree(const AutomationLane& node, const QJsonObject& src);
QString checkTree(const StepKey& node, const QJsonObject& src);
QString checkTree(const StepRowAssignmentNote& node, const QJsonObject& src);
QString checkTree(const StepRowAssignmentMelodic& node, const QJsonObject& src);
QString checkTree(const StepRowAssignmentKit& node, const QJsonObject& src);
QString checkTree(const StepRowAssignmentDegree& node, const QJsonObject& src);
QString checkTree(const StepAutomationTargetCc& node, const QJsonObject& src);
QString checkTree(const StepAutomationTargetPitchBend& node, const QJsonObject& src);
QString checkTree(const StepAutomationTargetChannelPressure& node, const QJsonObject& src);
QString checkTree(const StepAutomationTargetDevice& node, const QJsonObject& src);
QString checkTree(const StepRowAssignmentAutomation& node, const QJsonObject& src);
QString checkTree(const StepConditionAlways& node, const QJsonObject& src);
QString checkTree(const StepConditionRecurrence& node, const QJsonObject& src);
QString checkTree(const StepConditionFirst& node, const QJsonObject& src);
QString checkTree(const StepConditionLast& node, const QJsonObject& src);
QString checkTree(const StepCell& node, const QJsonObject& src);
QString checkTree(const StepRow& node, const QJsonObject& src);
QString checkTree(const StepPattern& node, const QJsonObject& src);
QString checkTree(const TimelineTrack& node, const QJsonObject& src);
QString checkTree(const TimelineTrackFolder& node, const QJsonObject& src);
QString checkTree(const TimelineClipQuantize& node, const QJsonObject& src);
QString checkTree(const ProductionGenerationSnapshotReferencesItem& node, const QJsonObject& src);
QString checkTree(const ProductionGenerationSnapshotSpeech& node, const QJsonObject& src);
QString checkTree(const ProductionPlayableWindow& node, const QJsonObject& src);
QString checkTree(const ProductionGenerationSnapshotSourceContext& node, const QJsonObject& src);
QString checkTree(const ProductionGenerationSnapshot& node, const QJsonObject& src);
QString checkTree(const CaptionWord& node, const QJsonObject& src);
QString checkTree(const ProductionCandidateResultAudio& node, const QJsonObject& src);
QString checkTree(const ProductionCandidateResult& node, const QJsonObject& src);
QString checkTree(const ClipVersionGenerationRecipe& node, const QJsonObject& src);
QString checkTree(const ClipVersionLineDeliverySourceContextVoice& node, const QJsonObject& src);
QString checkTree(const ClipVersionLineDeliverySourceContext& node, const QJsonObject& src);
QString checkTree(const ClipVersionLineDelivery& node, const QJsonObject& src);
QString checkTree(const ClipVersionSourceMapping& node, const QJsonObject& src);
QString checkTree(const ClipVersionMediaEditSourceContext& node, const QJsonObject& src);
QString checkTree(const ClipVersionMediaEdit& node, const QJsonObject& src);
QString checkTree(const MusicKey& node, const QJsonObject& src);
QString checkTree(const MusicGenerationRecordSplice& node, const QJsonObject& src);
QString checkTree(const MusicGenerationRecordAlignment& node, const QJsonObject& src);
QString checkTree(const MusicGenerationRecord& node, const QJsonObject& src);
QString checkTree(const ClipVersion& node, const QJsonObject& src);
QString checkTree(const ClipEchoEffect& node, const QJsonObject& src);
QString checkTree(const ClipReverbEffect& node, const QJsonObject& src);
QString checkTree(const ClipDistortionEffect& node, const QJsonObject& src);
QString checkTree(const ClipTransformPosition& node, const QJsonObject& src);
QString checkTree(const ClipTransformScale& node, const QJsonObject& src);
QString checkTree(const ClipTransformAnchor& node, const QJsonObject& src);
QString checkTree(const ClipTransform& node, const QJsonObject& src);
QString checkTree(const AnimationKeyframe& node, const QJsonObject& src);
QString checkTree(const AnimationPropertyCurve& node, const QJsonObject& src);
QString checkTree(const ClipBypassedFixedEffectsMotion& node, const QJsonObject& src);
QString checkTree(const ClipBypassedFixedEffectsOpacity& node, const QJsonObject& src);
QString checkTree(const ClipBypassedFixedEffectsVolume& node, const QJsonObject& src);
QString checkTree(const ClipBypassedFixedEffects& node, const QJsonObject& src);
QString checkTree(const ClipLayoutPaddingOption1& node, const QJsonObject& src);
QString checkTree(const ClipLayout& node, const QJsonObject& src);
QString checkTree(const ClipFlexItem& node, const QJsonObject& src);
QString checkTree(const ClipRepeaterPositionStep& node, const QJsonObject& src);
QString checkTree(const ClipRepeaterRowStep& node, const QJsonObject& src);
QString checkTree(const ClipRepeaterColorStep& node, const QJsonObject& src);
QString checkTree(const ClipRepeater& node, const QJsonObject& src);
QString checkTree(const TimelineClipMotionBlur& node, const QJsonObject& src);
QString checkTree(const TimelineClipSteppedTime& node, const QJsonObject& src);
QString checkTree(const TimelineClipTemporalEcho& node, const QJsonObject& src);
QString checkTree(const ClipCrop& node, const QJsonObject& src);
QString checkTree(const ClipDenoiseEffect& node, const QJsonObject& src);
QString checkTree(const ClipStabilizeAnalysisSource& node, const QJsonObject& src);
QString checkTree(const ClipStabilizeAnalysisSamplesItem& node, const QJsonObject& src);
QString checkTree(const ClipStabilizeAnalysis& node, const QJsonObject& src);
QString checkTree(const ClipStabilizeEffect& node, const QJsonObject& src);
QString checkTree(const ClipDeflickerAnalysisSource& node, const QJsonObject& src);
QString checkTree(const ClipDeflickerAnalysisSamplesItem& node, const QJsonObject& src);
QString checkTree(const ClipDeflickerAnalysis& node, const QJsonObject& src);
QString checkTree(const ClipDeflickerEffect& node, const QJsonObject& src);
QString checkTree(const ClipDebandEffect& node, const QJsonObject& src);
QString checkTree(const EffectMaskVertex& node, const QJsonObject& src);
QString checkTree(const EffectMask& node, const QJsonObject& src);
QString checkTree(const ClipSecondaryColorEffectHueCurveItem& node, const QJsonObject& src);
QString checkTree(const ClipSecondaryColorEffect& node, const QJsonObject& src);
QString checkTree(const ClipExposureEffect& node, const QJsonObject& src);
QString checkTree(const ClipHueSatCurvesEffect& node, const QJsonObject& src);
QString checkTree(const ClipColorEffect& node, const QJsonObject& src);
QString checkTree(const ClipBlurEffect& node, const QJsonObject& src);
QString checkTree(const ClipPixelateEffect& node, const QJsonObject& src);
QString checkTree(const ClipPosterizeEffect& node, const QJsonObject& src);
QString checkTree(const ClipDirectionalBlurEffect& node, const QJsonObject& src);
QString checkTree(const ClipLensDistortionEffect& node, const QJsonObject& src);
QString checkTree(const ClipStylizeEffect& node, const QJsonObject& src);
QString checkTree(const ClipGeneratorEffect& node, const QJsonObject& src);
QString checkTree(const ClipLutEffect& node, const QJsonObject& src);
QString checkTree(const ClipGlowEffect& node, const QJsonObject& src);
QString checkTree(const ClipDropShadowEffect& node, const QJsonObject& src);
QString checkTree(const ClipVignetteEffect& node, const QJsonObject& src);
QString checkTree(const ClipSharpenEffect& node, const QJsonObject& src);
QString checkTree(const ClipChromaKeyEffect& node, const QJsonObject& src);
QString checkTree(const CurvePoint& node, const QJsonObject& src);
QString checkTree(const ClipCurvesEffect& node, const QJsonObject& src);
QString checkTree(const ClipLevelsEffect& node, const QJsonObject& src);
QString checkTree(const ClipLiftGammaGainEffect& node, const QJsonObject& src);
QString checkTree(const ClipGrainEffect& node, const QJsonObject& src);
QString checkTree(const ClipEffectOption1& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Crossfade& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0DipToColor& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Wipe& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Push& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Slide& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Zoom& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Whip& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0ZoomBlur& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Glitch& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0GradientWipe& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0Iris& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption0LightLeak& node, const QJsonObject& src);
QString checkTree(const ClipTransitionOption1& node, const QJsonObject& src);
QString checkTree(const ClipTextStyleStroke& node, const QJsonObject& src);
QString checkTree(const ClipTextStyleShadow& node, const QJsonObject& src);
QString checkTree(const ClipTextStyleBackground& node, const QJsonObject& src);
QString checkTree(const ShapeFillSolid& node, const QJsonObject& src);
QString checkTree(const ShapeFillLinearStopsItem& node, const QJsonObject& src);
QString checkTree(const ShapeFillLinear& node, const QJsonObject& src);
QString checkTree(const ShapeFillRadialStopsItem& node, const QJsonObject& src);
QString checkTree(const ShapeFillRadial& node, const QJsonObject& src);
QString checkTree(const ClipTextStyle& node, const QJsonObject& src);
QString checkTree(const ClipShapeStyle& node, const QJsonObject& src);
QString checkTree(const ClipModel3DCamera& node, const QJsonObject& src);
QString checkTree(const ClipModel3DAnimation& node, const QJsonObject& src);
QString checkTree(const ClipModel3DStyleBackgroundTrue& node, const QJsonObject& src);
QString checkTree(const ClipModel3DStyleBackgroundFalse& node, const QJsonObject& src);
QString checkTree(const ClipModel3DStyleBake& node, const QJsonObject& src);
QString checkTree(const ClipModel3DStyleReference& node, const QJsonObject& src);
QString checkTree(const ClipModel3DStyle& node, const QJsonObject& src);
QString checkTree(const CaptionStyleOutline& node, const QJsonObject& src);
QString checkTree(const CaptionStyleBackground& node, const QJsonObject& src);
QString checkTree(const CaptionStyle& node, const QJsonObject& src);
QString checkTree(const ClipCaption& node, const QJsonObject& src);
QString checkTree(const ClipAnimationBeat& node, const QJsonObject& src);
QString checkTree(const CustomClipAnimationMask& node, const QJsonObject& src);
QString checkTree(const CustomClipAnimationBakedFrom& node, const QJsonObject& src);
QString checkTree(const CustomClipAnimation& node, const QJsonObject& src);
QString checkTree(const ClipAnimationStyleTracksItemKeyframesItem& node, const QJsonObject& src);
QString checkTree(const ClipAnimationStyleTracksItem& node, const QJsonObject& src);
QString checkTree(const ClipAnimationTextAnimatorOption0& node, const QJsonObject& src);
QString checkTree(const ClipAnimationTextAnimatorOption1& node, const QJsonObject& src);
QString checkTree(const ClipAnimationStagger& node, const QJsonObject& src);
QString checkTree(const ClipAnimationCaret& node, const QJsonObject& src);
QString checkTree(const ClipAnimation& node, const QJsonObject& src);
QString checkTree(const TimelineClipAnimationLinksItemOption0& node, const QJsonObject& src);
QString checkTree(const TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem& node, const QJsonObject& src);
QString checkTree(const TimelineClipAnimationLinksItemOption1& node, const QJsonObject& src);
QString checkTree(const ClipMask& node, const QJsonObject& src);
QString checkTree(const ClipMatte& node, const QJsonObject& src);
QString checkTree(const ClipGeneratedMatteSourceRange& node, const QJsonObject& src);
QString checkTree(const ClipGeneratedMatteVersionsItem& node, const QJsonObject& src);
QString checkTree(const ClipGeneratedMatte& node, const QJsonObject& src);
QString checkTree(const TrackBindingOffset& node, const QJsonObject& src);
QString checkTree(const TrackBinding& node, const QJsonObject& src);
QString checkTree(const ReframeSample& node, const QJsonObject& src);
QString checkTree(const ReframeKeyframe& node, const QJsonObject& src);
QString checkTree(const ClipReframe& node, const QJsonObject& src);
QString checkTree(const ClipTimeRemapKeyframesItem& node, const QJsonObject& src);
QString checkTree(const ClipTimeRemap& node, const QJsonObject& src);
QString checkTree(const MidiExpressionPoint& node, const QJsonObject& src);
QString checkTree(const MidiNoteExpression& node, const QJsonObject& src);
QString checkTree(const MidiNote& node, const QJsonObject& src);
QString checkTree(const MidiControllerPoint& node, const QJsonObject& src);
QString checkTree(const MidiControllerLane& node, const QJsonObject& src);
QString checkTree(const ClipHarmony& node, const QJsonObject& src);
QString checkTree(const TimelineClipPatternRowCyclesValue& node, const QJsonObject& src);
QString checkTree(const TimelineClip& node, const QJsonObject& src);
QString checkTree(const TimelineMarker& node, const QJsonObject& src);
QString checkTree(const TimelineDocumentStoryboardMaterializationsItem& node, const QJsonObject& src);
QString checkTree(const TranscriptLine& node, const QJsonObject& src);
QString checkTree(const TimelineTempoTimeSignature& node, const QJsonObject& src);
QString checkTree(const TimelineTempo& node, const QJsonObject& src);
QString checkTree(const TimelineMasterChannel& node, const QJsonObject& src);
QString checkTree(const TimelineMusic& node, const QJsonObject& src);
QString checkTree(const ProductionReferenceBinding& node, const QJsonObject& src);
QString checkTree(const CreativeContextOrigin& node, const QJsonObject& src);
QString checkTree(const CreativeContext& node, const QJsonObject& src);
QString checkTree(const TimelineSetupGenerationSettingsVideo& node, const QJsonObject& src);
QString checkTree(const TimelineSetupGenerationSettingsVoice& node, const QJsonObject& src);
QString checkTree(const TimelineSetupGenerationSettings& node, const QJsonObject& src);
QString checkTree(const TimelineSetupPreparedGenerationRequestsItem& node, const QJsonObject& src);
QString checkTree(const TimelineSetupPreparedGeneration& node, const QJsonObject& src);
QString checkTree(const ProductionSpeechBindingVoice& node, const QJsonObject& src);
QString checkTree(const ProductionSpeechBinding& node, const QJsonObject& src);
QString checkTree(const ProductionReference& node, const QJsonObject& src);
QString checkTree(const ProductionProtectedInput& node, const QJsonObject& src);
QString checkTree(const Production& node, const QJsonObject& src);
QString checkTree(const TimelineBeat& node, const QJsonObject& src);
QString checkTree(const TimelineSetupDirectorModel& node, const QJsonObject& src);
QString checkTree(const TimelineSetup& node, const QJsonObject& src);
QString checkTree(const TimelineSourceScenesValue& node, const QJsonObject& src);
QString checkTree(const TimelineSource& node, const QJsonObject& src);
QString checkTree(const MediaTrackSample& node, const QJsonObject& src);
QString checkTree(const MediaTrackProvenance& node, const QJsonObject& src);
QString checkTree(const MediaTrack& node, const QJsonObject& src);
QString checkTree(const TimelineCamera2dPosition& node, const QJsonObject& src);
QString checkTree(const TimelineCamera2dKeyframesItemPosition& node, const QJsonObject& src);
QString checkTree(const TimelineCamera2dKeyframesItem& node, const QJsonObject& src);
QString checkTree(const TimelineCamera2d& node, const QJsonObject& src);
QString checkTree(const TimelineDocument& node, const QJsonObject& src);
QString checkTree(const TimelineSequenceResponseStoryboardMaterializationsItem& node, const QJsonObject& src);
QString checkTree(const TimelineSequenceResponse& node, const QJsonObject& src);
QString checkTree(const TrackEffect& node, const QJsonValue& src);
QString checkTree(const DrumPadTable& node, const QJsonValue& src);
QString checkTree(const MidiInstrument& node, const QJsonValue& src);
QString checkTree(const AutomationTarget& node, const QJsonValue& src);
QString checkTree(const StepAutomationTarget& node, const QJsonValue& src);
QString checkTree(const StepRowAssignment& node, const QJsonValue& src);
QString checkTree(const StepCondition& node, const QJsonValue& src);
QString checkTree(const ClipAudioEffect& node, const QJsonValue& src);
QString checkTree(const ClipLayoutPadding& node, const QJsonValue& src);
QString checkTree(const ClipLayoutWidth& node, const QJsonValue& src);
QString checkTree(const ClipEffectOption0& node, const QJsonValue& src);
QString checkTree(const ClipEffect& node, const QJsonValue& src);
QString checkTree(const ClipTransitionOption0& node, const QJsonValue& src);
QString checkTree(const ClipTransition& node, const QJsonValue& src);
QString checkTree(const ShapeFill& node, const QJsonValue& src);
QString checkTree(const ClipShapeStyleFill& node, const QJsonValue& src);
QString checkTree(const ClipModel3DStyleBackground& node, const QJsonValue& src);
QString checkTree(const ClipAnimationParamsValue& node, const QJsonValue& src);
QString checkTree(const ClipAnimationTextAnimator& node, const QJsonValue& src);
QString checkTree(const TimelineClipAnimationLinksItem& node, const QJsonValue& src);

// Checks TrackGainEffect and each struct inside it against `src`.
inline QString checkTree(const TrackGainEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackGainEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackEq3Effect and each struct inside it against `src`.
inline QString checkTree(const TrackEq3Effect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackEq3Effect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackFilterEffect and each struct inside it against `src`.
inline QString checkTree(const TrackFilterEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackFilterEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackCompressorEffect and each struct inside it against `src`.
inline QString checkTree(const TrackCompressorEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackCompressorEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackFableEffect and each struct inside it against `src`.
inline QString checkTree(const TrackFableEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackFableEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks VstPluginRef and each struct inside it against `src`.
inline QString checkTree(const VstPluginRef& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("VstPluginRef")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackVstEffect and each struct inside it against `src`.
inline QString checkTree(const TrackVstEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackVstEffect")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TrackVstEffect::Field::Plugin) && node.plugin.has_value()) { if (const QString e = checkTree(node.plugin->get(), src.value(QStringLiteral("plugin")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TrackColorCorrectionEffect and each struct inside it against `src`.
inline QString checkTree(const TrackColorCorrectionEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackColorCorrectionEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackVideoBlurEffect and each struct inside it against `src`.
inline QString checkTree(const TrackVideoBlurEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackVideoBlurEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackSharpenEffect and each struct inside it against `src`.
inline QString checkTree(const TrackSharpenEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackSharpenEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackVignetteEffect and each struct inside it against `src`.
inline QString checkTree(const TrackVignetteEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackVignetteEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackChromaKeyEffect and each struct inside it against `src`.
inline QString checkTree(const TrackChromaKeyEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackChromaKeyEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks JuceMidiInstrument and each struct inside it against `src`.
inline QString checkTree(const JuceMidiInstrument& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("JuceMidiInstrument")); !e.isEmpty()) { return e; }
    return {};
}

// Checks SamplerZone and each struct inside it against `src`.
inline QString checkTree(const SamplerZone& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("SamplerZone")); !e.isEmpty()) { return e; }
    return {};
}

// Checks SamplerMidiInstrument and each struct inside it against `src`.
inline QString checkTree(const SamplerMidiInstrument& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("SamplerMidiInstrument")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::SamplerMidiInstrument::Field::Zones)) { { const QJsonArray a0 = src.value(QStringLiteral("zones")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.zones) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ModalMidiInstrument and each struct inside it against `src`.
inline QString checkTree(const ModalMidiInstrument& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ModalMidiInstrument")); !e.isEmpty()) { return e; }
    return {};
}

// Checks VstMidiInstrument and each struct inside it against `src`.
inline QString checkTree(const VstMidiInstrument& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("VstMidiInstrument")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::VstMidiInstrument::Field::Plugin) && node.plugin.has_value()) { if (const QString e = checkTree(node.plugin->get(), src.value(QStringLiteral("plugin")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks MidiInstrumentSubtractive and each struct inside it against `src`.
inline QString checkTree(const MidiInstrumentSubtractive& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiInstrumentSubtractive")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MidiInstrumentWavetableLfo and each struct inside it against `src`.
inline QString checkTree(const MidiInstrumentWavetableLfo& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiInstrumentWavetableLfo")); !e.isEmpty()) { return e; }
    return {};
}

// Checks WavetableOscillator and each struct inside it against `src`.
inline QString checkTree(const WavetableOscillator& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WavetableOscillator")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MidiEnvelope and each struct inside it against `src`.
inline QString checkTree(const MidiEnvelope& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiEnvelope")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MidiInstrumentWavetable and each struct inside it against `src`.
inline QString checkTree(const MidiInstrumentWavetable& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiInstrumentWavetable")); !e.isEmpty()) { return e; }
    if (node.lfo.has_value()) { if (const QString e = checkTree(node.lfo->get(), src.value(QStringLiteral("lfo")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::MidiInstrumentWavetable::Field::OscA)) { if (const QString e = checkTree(node.oscA, src.value(QStringLiteral("oscA")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::MidiInstrumentWavetable::Field::OscB)) { if (const QString e = checkTree(node.oscB, src.value(QStringLiteral("oscB")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::MidiInstrumentWavetable::Field::AmpEnv)) { if (const QString e = checkTree(node.ampEnv, src.value(QStringLiteral("ampEnv")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::MidiInstrumentWavetable::Field::ModEnv)) { if (const QString e = checkTree(node.modEnv, src.value(QStringLiteral("modEnv")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks MidiInstrumentBass and each struct inside it against `src`.
inline QString checkTree(const MidiInstrumentBass& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiInstrumentBass")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::MidiInstrumentBass::Field::AmpEnv)) { if (const QString e = checkTree(node.ampEnv, src.value(QStringLiteral("ampEnv")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks DrumPadFilter and each struct inside it against `src`.
inline QString checkTree(const DrumPadFilter& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("DrumPadFilter")); !e.isEmpty()) { return e; }
    return {};
}

// Checks DrumPad and each struct inside it against `src`.
inline QString checkTree(const DrumPad& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("DrumPad")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::DrumPad::Field::Table)) { if (const QString e = checkTree(node.table, src.value(QStringLiteral("table"))); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::DrumPad::Field::Filter) && node.filter.has_value()) { if (const QString e = checkTree(node.filter->get(), src.value(QStringLiteral("filter")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks MidiInstrumentDrum and each struct inside it against `src`.
inline QString checkTree(const MidiInstrumentDrum& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiInstrumentDrum")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::MidiInstrumentDrum::Field::Pads)) { { const QJsonArray a0 = src.value(QStringLiteral("pads")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.pads) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks TimelineChord and each struct inside it against `src`.
inline QString checkTree(const TimelineChord& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineChord")); !e.isEmpty()) { return e; }
    return {};
}

// Checks AutomationTargetMixer and each struct inside it against `src`.
inline QString checkTree(const AutomationTargetMixer& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AutomationTargetMixer")); !e.isEmpty()) { return e; }
    return {};
}

// Checks AutomationTargetDevice and each struct inside it against `src`.
inline QString checkTree(const AutomationTargetDevice& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AutomationTargetDevice")); !e.isEmpty()) { return e; }
    return {};
}

// Checks AutomationTargetClip and each struct inside it against `src`.
inline QString checkTree(const AutomationTargetClip& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AutomationTargetClip")); !e.isEmpty()) { return e; }
    return {};
}

// Checks AutomationLanePointsItem and each struct inside it against `src`.
inline QString checkTree(const AutomationLanePointsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AutomationLanePointsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks AutomationLane and each struct inside it against `src`.
inline QString checkTree(const AutomationLane& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AutomationLane")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::AutomationLane::Field::Target)) { if (const QString e = checkTree(node.target, src.value(QStringLiteral("target"))); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::AutomationLane::Field::Points)) { { const QJsonArray a0 = src.value(QStringLiteral("points")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.points) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks StepKey and each struct inside it against `src`.
inline QString checkTree(const StepKey& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepKey")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepRowAssignmentNote and each struct inside it against `src`.
inline QString checkTree(const StepRowAssignmentNote& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepRowAssignmentNote")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepRowAssignmentMelodic and each struct inside it against `src`.
inline QString checkTree(const StepRowAssignmentMelodic& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepRowAssignmentMelodic")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepRowAssignmentKit and each struct inside it against `src`.
inline QString checkTree(const StepRowAssignmentKit& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepRowAssignmentKit")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepRowAssignmentDegree and each struct inside it against `src`.
inline QString checkTree(const StepRowAssignmentDegree& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepRowAssignmentDegree")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepAutomationTargetCc and each struct inside it against `src`.
inline QString checkTree(const StepAutomationTargetCc& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepAutomationTargetCc")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepAutomationTargetPitchBend and each struct inside it against `src`.
inline QString checkTree(const StepAutomationTargetPitchBend& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepAutomationTargetPitchBend")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepAutomationTargetChannelPressure and each struct inside it against `src`.
inline QString checkTree(const StepAutomationTargetChannelPressure& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepAutomationTargetChannelPressure")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepAutomationTargetDevice and each struct inside it against `src`.
inline QString checkTree(const StepAutomationTargetDevice& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepAutomationTargetDevice")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepRowAssignmentAutomation and each struct inside it against `src`.
inline QString checkTree(const StepRowAssignmentAutomation& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepRowAssignmentAutomation")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::StepRowAssignmentAutomation::Field::Target)) { if (const QString e = checkTree(node.target, src.value(QStringLiteral("target"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks StepConditionAlways and each struct inside it against `src`.
inline QString checkTree(const StepConditionAlways& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepConditionAlways")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepConditionRecurrence and each struct inside it against `src`.
inline QString checkTree(const StepConditionRecurrence& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepConditionRecurrence")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepConditionFirst and each struct inside it against `src`.
inline QString checkTree(const StepConditionFirst& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepConditionFirst")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepConditionLast and each struct inside it against `src`.
inline QString checkTree(const StepConditionLast& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepConditionLast")); !e.isEmpty()) { return e; }
    return {};
}

// Checks StepCell and each struct inside it against `src`.
inline QString checkTree(const StepCell& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepCell")); !e.isEmpty()) { return e; }
    if (node.condition.has_value()) { if (const QString e = checkTree(node.condition->get(), src.value(QStringLiteral("condition"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks StepRow and each struct inside it against `src`.
inline QString checkTree(const StepRow& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepRow")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::StepRow::Field::Assignment)) { if (const QString e = checkTree(node.assignment, src.value(QStringLiteral("assignment"))); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::StepRow::Field::Steps)) { { const QJsonArray a0 = src.value(QStringLiteral("steps")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.steps) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks StepPattern and each struct inside it against `src`.
inline QString checkTree(const StepPattern& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StepPattern")); !e.isEmpty()) { return e; }
    if (node.key.has_value()) { if (const QString e = checkTree(node.key->get(), src.value(QStringLiteral("key")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::StepPattern::Field::Rows)) { { const QJsonArray a0 = src.value(QStringLiteral("rows")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.rows) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks TimelineTrack and each struct inside it against `src`.
inline QString checkTree(const TimelineTrack& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineTrack")); !e.isEmpty()) { return e; }
    if (node.effects.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("effects")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.effects)) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.instrument.has_value()) { if (const QString e = checkTree(node.instrument->get(), src.value(QStringLiteral("instrument"))); !e.isEmpty()) { return e; } }
    if (node.chords.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("chords")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.chords)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.automation.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("automation")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.automation)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.stepTemplate.has_value()) { if (const QString e = checkTree(node.stepTemplate->get(), src.value(QStringLiteral("stepTemplate")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineTrackFolder and each struct inside it against `src`.
inline QString checkTree(const TimelineTrackFolder& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineTrackFolder")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClipQuantize and each struct inside it against `src`.
inline QString checkTree(const TimelineClipQuantize& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipQuantize")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionGenerationSnapshotReferencesItem and each struct inside it against `src`.
inline QString checkTree(const ProductionGenerationSnapshotReferencesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionGenerationSnapshotReferencesItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionGenerationSnapshotSpeech and each struct inside it against `src`.
inline QString checkTree(const ProductionGenerationSnapshotSpeech& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionGenerationSnapshotSpeech")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionPlayableWindow and each struct inside it against `src`.
inline QString checkTree(const ProductionPlayableWindow& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionPlayableWindow")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionGenerationSnapshotSourceContext and each struct inside it against `src`.
inline QString checkTree(const ProductionGenerationSnapshotSourceContext& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionGenerationSnapshotSourceContext")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionGenerationSnapshot and each struct inside it against `src`.
inline QString checkTree(const ProductionGenerationSnapshot& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionGenerationSnapshot")); !e.isEmpty()) { return e; }
    if (node.references.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("references")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.references)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.speech.has_value()) { if (const QString e = checkTree(node.speech->get(), src.value(QStringLiteral("speech")).toObject()); !e.isEmpty()) { return e; } }
    if (node.playableWindow.has_value()) { if (const QString e = checkTree(node.playableWindow->get(), src.value(QStringLiteral("playableWindow")).toObject()); !e.isEmpty()) { return e; } }
    if (node.sourceContext.has_value()) { if (const QString e = checkTree(node.sourceContext->get(), src.value(QStringLiteral("sourceContext")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks CaptionWord and each struct inside it against `src`.
inline QString checkTree(const CaptionWord& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CaptionWord")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionCandidateResultAudio and each struct inside it against `src`.
inline QString checkTree(const ProductionCandidateResultAudio& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionCandidateResultAudio")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ProductionCandidateResultAudio::Field::Words)) { { const QJsonArray a0 = src.value(QStringLiteral("words")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.words) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ProductionCandidateResult and each struct inside it against `src`.
inline QString checkTree(const ProductionCandidateResult& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionCandidateResult")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ProductionCandidateResult::Field::PlayableWindow)) { if (const QString e = checkTree(node.playableWindow, src.value(QStringLiteral("playableWindow")).toObject()); !e.isEmpty()) { return e; } }
    if (node.audio.has_value()) { if (const QString e = checkTree(node.audio->get(), src.value(QStringLiteral("audio")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipVersionGenerationRecipe and each struct inside it against `src`.
inline QString checkTree(const ClipVersionGenerationRecipe& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionGenerationRecipe")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipVersionLineDeliverySourceContextVoice and each struct inside it against `src`.
inline QString checkTree(const ClipVersionLineDeliverySourceContextVoice& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionLineDeliverySourceContextVoice")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipVersionLineDeliverySourceContext and each struct inside it against `src`.
inline QString checkTree(const ClipVersionLineDeliverySourceContext& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionLineDeliverySourceContext")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipVersionLineDeliverySourceContext::Field::Voice)) { if (const QString e = checkTree(node.voice, src.value(QStringLiteral("voice")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipVersionLineDelivery and each struct inside it against `src`.
inline QString checkTree(const ClipVersionLineDelivery& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionLineDelivery")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipVersionLineDelivery::Field::SourceContext)) { if (const QString e = checkTree(node.sourceContext, src.value(QStringLiteral("sourceContext")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipVersionSourceMapping and each struct inside it against `src`.
inline QString checkTree(const ClipVersionSourceMapping& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionSourceMapping")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipVersionMediaEditSourceContext and each struct inside it against `src`.
inline QString checkTree(const ClipVersionMediaEditSourceContext& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionMediaEditSourceContext")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipVersionMediaEdit and each struct inside it against `src`.
inline QString checkTree(const ClipVersionMediaEdit& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersionMediaEdit")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipVersionMediaEdit::Field::SourceContext)) { if (const QString e = checkTree(node.sourceContext, src.value(QStringLiteral("sourceContext")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks MusicKey and each struct inside it against `src`.
inline QString checkTree(const MusicKey& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MusicKey")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MusicGenerationRecordSplice and each struct inside it against `src`.
inline QString checkTree(const MusicGenerationRecordSplice& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MusicGenerationRecordSplice")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MusicGenerationRecordAlignment and each struct inside it against `src`.
inline QString checkTree(const MusicGenerationRecordAlignment& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MusicGenerationRecordAlignment")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MusicGenerationRecord and each struct inside it against `src`.
inline QString checkTree(const MusicGenerationRecord& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MusicGenerationRecord")); !e.isEmpty()) { return e; }
    if (node.key.has_value()) { if (const QString e = checkTree(node.key->get(), src.value(QStringLiteral("key")).toObject()); !e.isEmpty()) { return e; } }
    if (node.splice.has_value()) { if (const QString e = checkTree(node.splice->get(), src.value(QStringLiteral("splice")).toObject()); !e.isEmpty()) { return e; } }
    if (node.alignment.has_value()) { if (const QString e = checkTree(node.alignment->get(), src.value(QStringLiteral("alignment")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipVersion and each struct inside it against `src`.
inline QString checkTree(const ClipVersion& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVersion")); !e.isEmpty()) { return e; }
    if (node.productionSnapshot.has_value()) { if (const QString e = checkTree(node.productionSnapshot->get(), src.value(QStringLiteral("productionSnapshot")).toObject()); !e.isEmpty()) { return e; } }
    if (node.productionResult.has_value()) { if (const QString e = checkTree(node.productionResult->get(), src.value(QStringLiteral("productionResult")).toObject()); !e.isEmpty()) { return e; } }
    if (node.generationRecipe.has_value()) { if (const QString e = checkTree(node.generationRecipe->get(), src.value(QStringLiteral("generationRecipe")).toObject()); !e.isEmpty()) { return e; } }
    if (node.lineDelivery.has_value()) { if (const QString e = checkTree(node.lineDelivery->get(), src.value(QStringLiteral("lineDelivery")).toObject()); !e.isEmpty()) { return e; } }
    if (node.sourceMapping.has_value()) { if (const QString e = checkTree(node.sourceMapping->get(), src.value(QStringLiteral("sourceMapping")).toObject()); !e.isEmpty()) { return e; } }
    if (node.mediaEdit.has_value()) { if (const QString e = checkTree(node.mediaEdit->get(), src.value(QStringLiteral("mediaEdit")).toObject()); !e.isEmpty()) { return e; } }
    if (node.musicGeneration.has_value()) { if (const QString e = checkTree(node.musicGeneration->get(), src.value(QStringLiteral("musicGeneration")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipEchoEffect and each struct inside it against `src`.
inline QString checkTree(const ClipEchoEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipEchoEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipReverbEffect and each struct inside it against `src`.
inline QString checkTree(const ClipReverbEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipReverbEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipDistortionEffect and each struct inside it against `src`.
inline QString checkTree(const ClipDistortionEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDistortionEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransformPosition and each struct inside it against `src`.
inline QString checkTree(const ClipTransformPosition& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransformPosition")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransformScale and each struct inside it against `src`.
inline QString checkTree(const ClipTransformScale& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransformScale")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransformAnchor and each struct inside it against `src`.
inline QString checkTree(const ClipTransformAnchor& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransformAnchor")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransform and each struct inside it against `src`.
inline QString checkTree(const ClipTransform& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransform")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipTransform::Field::Position)) { if (const QString e = checkTree(node.position, src.value(QStringLiteral("position")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::ClipTransform::Field::Scale)) { if (const QString e = checkTree(node.scale, src.value(QStringLiteral("scale")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::ClipTransform::Field::Anchor)) { if (const QString e = checkTree(node.anchor, src.value(QStringLiteral("anchor")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks AnimationKeyframe and each struct inside it against `src`.
inline QString checkTree(const AnimationKeyframe& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AnimationKeyframe")); !e.isEmpty()) { return e; }
    return {};
}

// Checks AnimationPropertyCurve and each struct inside it against `src`.
inline QString checkTree(const AnimationPropertyCurve& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("AnimationPropertyCurve")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::AnimationPropertyCurve::Field::Keyframes)) { { const QJsonArray a0 = src.value(QStringLiteral("keyframes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.keyframes) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipBypassedFixedEffectsMotion and each struct inside it against `src`.
inline QString checkTree(const ClipBypassedFixedEffectsMotion& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipBypassedFixedEffectsMotion")); !e.isEmpty()) { return e; }
    if (node.transform.has_value()) { if (const QString e = checkTree(node.transform->get(), src.value(QStringLiteral("transform")).toObject()); !e.isEmpty()) { return e; } }
    if (node.curves.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("curves")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.curves)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipBypassedFixedEffectsOpacity and each struct inside it against `src`.
inline QString checkTree(const ClipBypassedFixedEffectsOpacity& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipBypassedFixedEffectsOpacity")); !e.isEmpty()) { return e; }
    if (node.curves.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("curves")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.curves)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipBypassedFixedEffectsVolume and each struct inside it against `src`.
inline QString checkTree(const ClipBypassedFixedEffectsVolume& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipBypassedFixedEffectsVolume")); !e.isEmpty()) { return e; }
    if (node.curves.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("curves")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.curves)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipBypassedFixedEffects and each struct inside it against `src`.
inline QString checkTree(const ClipBypassedFixedEffects& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipBypassedFixedEffects")); !e.isEmpty()) { return e; }
    if (node.motion.has_value()) { if (const QString e = checkTree(node.motion->get(), src.value(QStringLiteral("motion")).toObject()); !e.isEmpty()) { return e; } }
    if (node.opacity.has_value()) { if (const QString e = checkTree(node.opacity->get(), src.value(QStringLiteral("opacity")).toObject()); !e.isEmpty()) { return e; } }
    if (node.volume.has_value()) { if (const QString e = checkTree(node.volume->get(), src.value(QStringLiteral("volume")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipLayoutPaddingOption1 and each struct inside it against `src`.
inline QString checkTree(const ClipLayoutPaddingOption1& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipLayoutPaddingOption1")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipLayout and each struct inside it against `src`.
inline QString checkTree(const ClipLayout& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipLayout")); !e.isEmpty()) { return e; }
    if (node.padding.has_value()) { if (const QString e = checkTree(node.padding->get(), src.value(QStringLiteral("padding"))); !e.isEmpty()) { return e; } }
    if (node.width.has_value()) { if (const QString e = checkTree(node.width->get(), src.value(QStringLiteral("width"))); !e.isEmpty()) { return e; } }
    if (node.height.has_value()) { if (const QString e = checkTree(node.height->get(), src.value(QStringLiteral("height"))); !e.isEmpty()) { return e; } }
    if (node.minWidth.has_value()) { if (const QString e = checkTree(node.minWidth->get(), src.value(QStringLiteral("minWidth"))); !e.isEmpty()) { return e; } }
    if (node.maxWidth.has_value()) { if (const QString e = checkTree(node.maxWidth->get(), src.value(QStringLiteral("maxWidth"))); !e.isEmpty()) { return e; } }
    if (node.minHeight.has_value()) { if (const QString e = checkTree(node.minHeight->get(), src.value(QStringLiteral("minHeight"))); !e.isEmpty()) { return e; } }
    if (node.maxHeight.has_value()) { if (const QString e = checkTree(node.maxHeight->get(), src.value(QStringLiteral("maxHeight"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipFlexItem and each struct inside it against `src`.
inline QString checkTree(const ClipFlexItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipFlexItem")); !e.isEmpty()) { return e; }
    if (node.basis.has_value()) { if (const QString e = checkTree(node.basis->get(), src.value(QStringLiteral("basis"))); !e.isEmpty()) { return e; } }
    if (node.width.has_value()) { if (const QString e = checkTree(node.width->get(), src.value(QStringLiteral("width"))); !e.isEmpty()) { return e; } }
    if (node.height.has_value()) { if (const QString e = checkTree(node.height->get(), src.value(QStringLiteral("height"))); !e.isEmpty()) { return e; } }
    if (node.margin.has_value()) { if (const QString e = checkTree(node.margin->get(), src.value(QStringLiteral("margin"))); !e.isEmpty()) { return e; } }
    if (node.inset.has_value()) { if (const QString e = checkTree(node.inset->get(), src.value(QStringLiteral("inset"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipRepeaterPositionStep and each struct inside it against `src`.
inline QString checkTree(const ClipRepeaterPositionStep& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipRepeaterPositionStep")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipRepeaterRowStep and each struct inside it against `src`.
inline QString checkTree(const ClipRepeaterRowStep& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipRepeaterRowStep")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipRepeaterColorStep and each struct inside it against `src`.
inline QString checkTree(const ClipRepeaterColorStep& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipRepeaterColorStep")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipRepeater and each struct inside it against `src`.
inline QString checkTree(const ClipRepeater& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipRepeater")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipRepeater::Field::PositionStep)) { if (const QString e = checkTree(node.positionStep, src.value(QStringLiteral("positionStep")).toObject()); !e.isEmpty()) { return e; } }
    if (node.rowStep.has_value()) { if (const QString e = checkTree(node.rowStep->get(), src.value(QStringLiteral("rowStep")).toObject()); !e.isEmpty()) { return e; } }
    if (node.colorStep.has_value()) { if (const QString e = checkTree(node.colorStep->get(), src.value(QStringLiteral("colorStep")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineClipMotionBlur and each struct inside it against `src`.
inline QString checkTree(const TimelineClipMotionBlur& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipMotionBlur")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClipSteppedTime and each struct inside it against `src`.
inline QString checkTree(const TimelineClipSteppedTime& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipSteppedTime")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClipTemporalEcho and each struct inside it against `src`.
inline QString checkTree(const TimelineClipTemporalEcho& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipTemporalEcho")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipCrop and each struct inside it against `src`.
inline QString checkTree(const ClipCrop& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipCrop")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipDenoiseEffect and each struct inside it against `src`.
inline QString checkTree(const ClipDenoiseEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDenoiseEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipStabilizeAnalysisSource and each struct inside it against `src`.
inline QString checkTree(const ClipStabilizeAnalysisSource& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipStabilizeAnalysisSource")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipStabilizeAnalysisSamplesItem and each struct inside it against `src`.
inline QString checkTree(const ClipStabilizeAnalysisSamplesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipStabilizeAnalysisSamplesItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipStabilizeAnalysis and each struct inside it against `src`.
inline QString checkTree(const ClipStabilizeAnalysis& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipStabilizeAnalysis")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipStabilizeAnalysis::Field::Source)) { if (const QString e = checkTree(node.source, src.value(QStringLiteral("source")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::ClipStabilizeAnalysis::Field::Samples)) { { const QJsonArray a0 = src.value(QStringLiteral("samples")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.samples) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipStabilizeEffect and each struct inside it against `src`.
inline QString checkTree(const ClipStabilizeEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipStabilizeEffect")); !e.isEmpty()) { return e; }
    if (node.analysis.has_value()) { if (const QString e = checkTree(node.analysis->get(), src.value(QStringLiteral("analysis")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipDeflickerAnalysisSource and each struct inside it against `src`.
inline QString checkTree(const ClipDeflickerAnalysisSource& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDeflickerAnalysisSource")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipDeflickerAnalysisSamplesItem and each struct inside it against `src`.
inline QString checkTree(const ClipDeflickerAnalysisSamplesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDeflickerAnalysisSamplesItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipDeflickerAnalysis and each struct inside it against `src`.
inline QString checkTree(const ClipDeflickerAnalysis& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDeflickerAnalysis")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipDeflickerAnalysis::Field::Source)) { if (const QString e = checkTree(node.source, src.value(QStringLiteral("source")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::ClipDeflickerAnalysis::Field::Samples)) { { const QJsonArray a0 = src.value(QStringLiteral("samples")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.samples) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipDeflickerEffect and each struct inside it against `src`.
inline QString checkTree(const ClipDeflickerEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDeflickerEffect")); !e.isEmpty()) { return e; }
    if (node.analysis.has_value()) { if (const QString e = checkTree(node.analysis->get(), src.value(QStringLiteral("analysis")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipDebandEffect and each struct inside it against `src`.
inline QString checkTree(const ClipDebandEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDebandEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks EffectMaskVertex and each struct inside it against `src`.
inline QString checkTree(const EffectMaskVertex& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("EffectMaskVertex")); !e.isEmpty()) { return e; }
    return {};
}

// Checks EffectMask and each struct inside it against `src`.
inline QString checkTree(const EffectMask& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("EffectMask")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::EffectMask::Field::Vertices)) { { const QJsonArray a0 = src.value(QStringLiteral("vertices")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.vertices) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipSecondaryColorEffectHueCurveItem and each struct inside it against `src`.
inline QString checkTree(const ClipSecondaryColorEffectHueCurveItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipSecondaryColorEffectHueCurveItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipSecondaryColorEffect and each struct inside it against `src`.
inline QString checkTree(const ClipSecondaryColorEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipSecondaryColorEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.hueCurve.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("hueCurve")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.hueCurve)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.saturationCurve.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("saturationCurve")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.saturationCurve)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipExposureEffect and each struct inside it against `src`.
inline QString checkTree(const ClipExposureEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipExposureEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipHueSatCurvesEffect and each struct inside it against `src`.
inline QString checkTree(const ClipHueSatCurvesEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipHueSatCurvesEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.hueVsSat.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("hueVsSat")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.hueVsSat)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.hueVsHue.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("hueVsHue")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.hueVsHue)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.hueVsLuma.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("hueVsLuma")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.hueVsLuma)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.lumaVsSat.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("lumaVsSat")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.lumaVsSat)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.satVsSat.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("satVsSat")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.satVsSat)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipColorEffect and each struct inside it against `src`.
inline QString checkTree(const ClipColorEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipColorEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipBlurEffect and each struct inside it against `src`.
inline QString checkTree(const ClipBlurEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipBlurEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipPixelateEffect and each struct inside it against `src`.
inline QString checkTree(const ClipPixelateEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipPixelateEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipPosterizeEffect and each struct inside it against `src`.
inline QString checkTree(const ClipPosterizeEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipPosterizeEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipDirectionalBlurEffect and each struct inside it against `src`.
inline QString checkTree(const ClipDirectionalBlurEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDirectionalBlurEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipLensDistortionEffect and each struct inside it against `src`.
inline QString checkTree(const ClipLensDistortionEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipLensDistortionEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipStylizeEffect and each struct inside it against `src`.
inline QString checkTree(const ClipStylizeEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipStylizeEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipGeneratorEffect and each struct inside it against `src`.
inline QString checkTree(const ClipGeneratorEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipGeneratorEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipLutEffect and each struct inside it against `src`.
inline QString checkTree(const ClipLutEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipLutEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipGlowEffect and each struct inside it against `src`.
inline QString checkTree(const ClipGlowEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipGlowEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipDropShadowEffect and each struct inside it against `src`.
inline QString checkTree(const ClipDropShadowEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipDropShadowEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipVignetteEffect and each struct inside it against `src`.
inline QString checkTree(const ClipVignetteEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipVignetteEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipSharpenEffect and each struct inside it against `src`.
inline QString checkTree(const ClipSharpenEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipSharpenEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipChromaKeyEffect and each struct inside it against `src`.
inline QString checkTree(const ClipChromaKeyEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipChromaKeyEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CurvePoint and each struct inside it against `src`.
inline QString checkTree(const CurvePoint& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CurvePoint")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipCurvesEffect and each struct inside it against `src`.
inline QString checkTree(const ClipCurvesEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipCurvesEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nt::schema::ClipCurvesEffect::Field::Master)) { { const QJsonArray a0 = src.value(QStringLiteral("master")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.master) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.r.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("r")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.r)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.g.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("g")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.g)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.b.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("b")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.b)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipLevelsEffect and each struct inside it against `src`.
inline QString checkTree(const ClipLevelsEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipLevelsEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipLiftGammaGainEffect and each struct inside it against `src`.
inline QString checkTree(const ClipLiftGammaGainEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipLiftGammaGainEffect")); !e.isEmpty()) { return e; }
    if (node.masks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("masks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.masks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipGrainEffect and each struct inside it against `src`.
inline QString checkTree(const ClipGrainEffect& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipGrainEffect")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipEffectOption1 and each struct inside it against `src`.
inline QString checkTree(const ClipEffectOption1& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipEffectOption1")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Crossfade and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Crossfade& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Crossfade")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0DipToColor and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0DipToColor& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0DipToColor")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Wipe and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Wipe& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Wipe")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Push and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Push& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Push")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Slide and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Slide& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Slide")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Zoom and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Zoom& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Zoom")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Whip and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Whip& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Whip")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0ZoomBlur and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0ZoomBlur& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0ZoomBlur")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Glitch and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Glitch& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Glitch")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0GradientWipe and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0GradientWipe& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0GradientWipe")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0Iris and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0Iris& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0Iris")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption0LightLeak and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption0LightLeak& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption0LightLeak")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTransitionOption1 and each struct inside it against `src`.
inline QString checkTree(const ClipTransitionOption1& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTransitionOption1")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTextStyleStroke and each struct inside it against `src`.
inline QString checkTree(const ClipTextStyleStroke& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTextStyleStroke")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTextStyleShadow and each struct inside it against `src`.
inline QString checkTree(const ClipTextStyleShadow& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTextStyleShadow")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTextStyleBackground and each struct inside it against `src`.
inline QString checkTree(const ClipTextStyleBackground& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTextStyleBackground")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ShapeFillSolid and each struct inside it against `src`.
inline QString checkTree(const ShapeFillSolid& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ShapeFillSolid")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ShapeFillLinearStopsItem and each struct inside it against `src`.
inline QString checkTree(const ShapeFillLinearStopsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ShapeFillLinearStopsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ShapeFillLinear and each struct inside it against `src`.
inline QString checkTree(const ShapeFillLinear& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ShapeFillLinear")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ShapeFillLinear::Field::Stops)) { { const QJsonArray a0 = src.value(QStringLiteral("stops")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.stops) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ShapeFillRadialStopsItem and each struct inside it against `src`.
inline QString checkTree(const ShapeFillRadialStopsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ShapeFillRadialStopsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ShapeFillRadial and each struct inside it against `src`.
inline QString checkTree(const ShapeFillRadial& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ShapeFillRadial")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ShapeFillRadial::Field::Stops)) { { const QJsonArray a0 = src.value(QStringLiteral("stops")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.stops) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipTextStyle and each struct inside it against `src`.
inline QString checkTree(const ClipTextStyle& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTextStyle")); !e.isEmpty()) { return e; }
    if (node.stroke.has_value()) { if (const QString e = checkTree(node.stroke->get(), src.value(QStringLiteral("stroke")).toObject()); !e.isEmpty()) { return e; } }
    if (node.shadow.has_value()) { if (const QString e = checkTree(node.shadow->get(), src.value(QStringLiteral("shadow")).toObject()); !e.isEmpty()) { return e; } }
    if (node.background.has_value()) { if (const QString e = checkTree(node.background->get(), src.value(QStringLiteral("background")).toObject()); !e.isEmpty()) { return e; } }
    if (node.fill.has_value()) { if (const QString e = checkTree(node.fill->get(), src.value(QStringLiteral("fill"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipShapeStyle and each struct inside it against `src`.
inline QString checkTree(const ClipShapeStyle& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipShapeStyle")); !e.isEmpty()) { return e; }
    if (node.fill.has_value()) { if (const QString e = checkTree(node.fill->get(), src.value(QStringLiteral("fill"))); !e.isEmpty()) { return e; } }
    if (node.fillStyle.has_value()) { if (const QString e = checkTree(node.fillStyle->get(), src.value(QStringLiteral("fillStyle"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipModel3DCamera and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DCamera& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DCamera")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipModel3DAnimation and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DAnimation& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DAnimation")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipModel3DStyleBackgroundTrue and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DStyleBackgroundTrue& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DStyleBackgroundTrue")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipModel3DStyleBackgroundFalse and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DStyleBackgroundFalse& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DStyleBackgroundFalse")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipModel3DStyleBake and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DStyleBake& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DStyleBake")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipModel3DStyleReference and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DStyleReference& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DStyleReference")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipModel3DStyle and each struct inside it against `src`.
inline QString checkTree(const ClipModel3DStyle& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipModel3DStyle")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipModel3DStyle::Field::Camera)) { if (const QString e = checkTree(node.camera, src.value(QStringLiteral("camera")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::ClipModel3DStyle::Field::Animation)) { if (const QString e = checkTree(node.animation, src.value(QStringLiteral("animation")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::ClipModel3DStyle::Field::Background)) { if (const QString e = checkTree(node.background, src.value(QStringLiteral("background"))); !e.isEmpty()) { return e; } }
    if (node.bake.has_value()) { if (const QString e = checkTree(node.bake->get(), src.value(QStringLiteral("bake")).toObject()); !e.isEmpty()) { return e; } }
    if (node.reference.has_value()) { if (const QString e = checkTree(node.reference->get(), src.value(QStringLiteral("reference")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks CaptionStyleOutline and each struct inside it against `src`.
inline QString checkTree(const CaptionStyleOutline& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CaptionStyleOutline")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CaptionStyleBackground and each struct inside it against `src`.
inline QString checkTree(const CaptionStyleBackground& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CaptionStyleBackground")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CaptionStyle and each struct inside it against `src`.
inline QString checkTree(const CaptionStyle& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CaptionStyle")); !e.isEmpty()) { return e; }
    if (node.outline.has_value()) { if (const QString e = checkTree(node.outline->get(), src.value(QStringLiteral("outline")).toObject()); !e.isEmpty()) { return e; } }
    if (node.background.has_value()) { if (const QString e = checkTree(node.background->get(), src.value(QStringLiteral("background")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipCaption and each struct inside it against `src`.
inline QString checkTree(const ClipCaption& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipCaption")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipCaption::Field::Words)) { { const QJsonArray a0 = src.value(QStringLiteral("words")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.words) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.style.has_value()) { if (const QString e = checkTree(node.style->get(), src.value(QStringLiteral("style")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipAnimationBeat and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationBeat& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationBeat")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CustomClipAnimationMask and each struct inside it against `src`.
inline QString checkTree(const CustomClipAnimationMask& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CustomClipAnimationMask")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CustomClipAnimationBakedFrom and each struct inside it against `src`.
inline QString checkTree(const CustomClipAnimationBakedFrom& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CustomClipAnimationBakedFrom")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CustomClipAnimation and each struct inside it against `src`.
inline QString checkTree(const CustomClipAnimation& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CustomClipAnimation")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::CustomClipAnimation::Field::Curves)) { { const QJsonArray a0 = src.value(QStringLiteral("curves")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.curves) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.mask.has_value()) { if (const QString e = checkTree(node.mask->get(), src.value(QStringLiteral("mask")).toObject()); !e.isEmpty()) { return e; } }
    if (node.bakedFrom.has_value()) { if (const QString e = checkTree(node.bakedFrom->get(), src.value(QStringLiteral("bakedFrom")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipAnimationStyleTracksItemKeyframesItem and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationStyleTracksItemKeyframesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationStyleTracksItemKeyframesItem")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipAnimationStyleTracksItemKeyframesItem::Field::Value)) { if (const QString e = checkTree(node.value, src.value(QStringLiteral("value"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ClipAnimationStyleTracksItem and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationStyleTracksItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationStyleTracksItem")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipAnimationStyleTracksItem::Field::Keyframes)) { { const QJsonArray a0 = src.value(QStringLiteral("keyframes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.keyframes) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipAnimationTextAnimatorOption0 and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationTextAnimatorOption0& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationTextAnimatorOption0")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipAnimationTextAnimatorOption1 and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationTextAnimatorOption1& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationTextAnimatorOption1")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipAnimationStagger and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationStagger& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationStagger")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipAnimationCaret and each struct inside it against `src`.
inline QString checkTree(const ClipAnimationCaret& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimationCaret")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipAnimation and each struct inside it against `src`.
inline QString checkTree(const ClipAnimation& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipAnimation")); !e.isEmpty()) { return e; }
    if (node.beat.has_value()) { if (const QString e = checkTree(node.beat->get(), src.value(QStringLiteral("beat")).toObject()); !e.isEmpty()) { return e; } }
    if (node.custom.has_value()) { if (const QString e = checkTree(node.custom->get(), src.value(QStringLiteral("custom")).toObject()); !e.isEmpty()) { return e; } }
    if (node.styleTracks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("styleTracks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.styleTracks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.textAnimator.has_value()) { if (const QString e = checkTree(node.textAnimator->get(), src.value(QStringLiteral("textAnimator"))); !e.isEmpty()) { return e; } }
    if (node.stagger.has_value()) { if (const QString e = checkTree(node.stagger->get(), src.value(QStringLiteral("stagger")).toObject()); !e.isEmpty()) { return e; } }
    if (node.caret.has_value()) { if (const QString e = checkTree(node.caret->get(), src.value(QStringLiteral("caret")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineClipAnimationLinksItemOption0 and each struct inside it against `src`.
inline QString checkTree(const TimelineClipAnimationLinksItemOption0& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipAnimationLinksItemOption0")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem and each struct inside it against `src`.
inline QString checkTree(const TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClipAnimationLinksItemOption1 and each struct inside it against `src`.
inline QString checkTree(const TimelineClipAnimationLinksItemOption1& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipAnimationLinksItemOption1")); !e.isEmpty()) { return e; }
    if (node.amplitudeKeyframes.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("amplitudeKeyframes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.amplitudeKeyframes)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipMask and each struct inside it against `src`.
inline QString checkTree(const ClipMask& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipMask")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipMatte and each struct inside it against `src`.
inline QString checkTree(const ClipMatte& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipMatte")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipGeneratedMatteSourceRange and each struct inside it against `src`.
inline QString checkTree(const ClipGeneratedMatteSourceRange& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipGeneratedMatteSourceRange")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipGeneratedMatteVersionsItem and each struct inside it against `src`.
inline QString checkTree(const ClipGeneratedMatteVersionsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipGeneratedMatteVersionsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipGeneratedMatte and each struct inside it against `src`.
inline QString checkTree(const ClipGeneratedMatte& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipGeneratedMatte")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipGeneratedMatte::Field::SourceRange)) { if (const QString e = checkTree(node.sourceRange, src.value(QStringLiteral("sourceRange")).toObject()); !e.isEmpty()) { return e; } }
    if (node.versions.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("versions")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.versions)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks TrackBindingOffset and each struct inside it against `src`.
inline QString checkTree(const TrackBindingOffset& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackBindingOffset")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TrackBinding and each struct inside it against `src`.
inline QString checkTree(const TrackBinding& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TrackBinding")); !e.isEmpty()) { return e; }
    if (node.offset.has_value()) { if (const QString e = checkTree(node.offset->get(), src.value(QStringLiteral("offset")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ReframeSample and each struct inside it against `src`.
inline QString checkTree(const ReframeSample& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ReframeSample")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ReframeKeyframe and each struct inside it against `src`.
inline QString checkTree(const ReframeKeyframe& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ReframeKeyframe")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipReframe and each struct inside it against `src`.
inline QString checkTree(const ClipReframe& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipReframe")); !e.isEmpty()) { return e; }
    if (node.samples.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("samples")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.samples)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.keyframes.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("keyframes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.keyframes)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipTimeRemapKeyframesItem and each struct inside it against `src`.
inline QString checkTree(const ClipTimeRemapKeyframesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTimeRemapKeyframesItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ClipTimeRemap and each struct inside it against `src`.
inline QString checkTree(const ClipTimeRemap& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipTimeRemap")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::ClipTimeRemap::Field::Keyframes)) { { const QJsonArray a0 = src.value(QStringLiteral("keyframes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.keyframes) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks MidiExpressionPoint and each struct inside it against `src`.
inline QString checkTree(const MidiExpressionPoint& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiExpressionPoint")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MidiNoteExpression and each struct inside it against `src`.
inline QString checkTree(const MidiNoteExpression& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiNoteExpression")); !e.isEmpty()) { return e; }
    if (node.pitch.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("pitch")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.pitch)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.volume.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("volume")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.volume)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.pan.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("pan")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.pan)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.brightness.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("brightness")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.brightness)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks MidiNote and each struct inside it against `src`.
inline QString checkTree(const MidiNote& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiNote")); !e.isEmpty()) { return e; }
    if (node.expression().has_value()) { if (const QString e = checkTree(node.expression()->get(), src.value(QStringLiteral("expression")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks MidiControllerPoint and each struct inside it against `src`.
inline QString checkTree(const MidiControllerPoint& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiControllerPoint")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MidiControllerLane and each struct inside it against `src`.
inline QString checkTree(const MidiControllerLane& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MidiControllerLane")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::MidiControllerLane::Field::Points)) { { const QJsonArray a0 = src.value(QStringLiteral("points")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.points) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ClipHarmony and each struct inside it against `src`.
inline QString checkTree(const ClipHarmony& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ClipHarmony")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClipPatternRowCyclesValue and each struct inside it against `src`.
inline QString checkTree(const TimelineClipPatternRowCyclesValue& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClipPatternRowCyclesValue")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineClip and each struct inside it against `src`.
inline QString checkTree(const TimelineClip& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineClip")); !e.isEmpty()) { return e; }
    if (node.quantize().has_value()) { if (const QString e = checkTree(node.quantize()->get(), src.value(QStringLiteral("quantize")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nt::schema::TimelineClip::Field::Versions)) { { const QJsonArray a0 = src.value(QStringLiteral("versions")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.versions()) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.audioEffects.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("audioEffects")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.audioEffects)) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.bypassedFixedEffects().has_value()) { if (const QString e = checkTree(node.bypassedFixedEffects()->get(), src.value(QStringLiteral("bypassedFixedEffects")).toObject()); !e.isEmpty()) { return e; } }
    if (node.transform.has_value()) { if (const QString e = checkTree(node.transform->get(), src.value(QStringLiteral("transform")).toObject()); !e.isEmpty()) { return e; } }
    if (node.layout().has_value()) { if (const QString e = checkTree(node.layout()->get(), src.value(QStringLiteral("layout")).toObject()); !e.isEmpty()) { return e; } }
    if (node.flexItem().has_value()) { if (const QString e = checkTree(node.flexItem()->get(), src.value(QStringLiteral("flexItem")).toObject()); !e.isEmpty()) { return e; } }
    if (node.repeater().has_value()) { if (const QString e = checkTree(node.repeater()->get(), src.value(QStringLiteral("repeater")).toObject()); !e.isEmpty()) { return e; } }
    if (node.motionBlur().has_value()) { if (const QString e = checkTree(node.motionBlur()->get(), src.value(QStringLiteral("motionBlur")).toObject()); !e.isEmpty()) { return e; } }
    if (node.steppedTime().has_value()) { if (const QString e = checkTree(node.steppedTime()->get(), src.value(QStringLiteral("steppedTime")).toObject()); !e.isEmpty()) { return e; } }
    if (node.temporalEcho().has_value()) { if (const QString e = checkTree(node.temporalEcho()->get(), src.value(QStringLiteral("temporalEcho")).toObject()); !e.isEmpty()) { return e; } }
    if (node.crop().has_value()) { if (const QString e = checkTree(node.crop()->get(), src.value(QStringLiteral("crop")).toObject()); !e.isEmpty()) { return e; } }
    if (node.effects.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("effects")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.effects)) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.transitionIn().has_value()) { if (const QString e = checkTree(node.transitionIn()->get(), src.value(QStringLiteral("transitionIn"))); !e.isEmpty()) { return e; } }
    if (node.textStyle().has_value()) { if (const QString e = checkTree(node.textStyle()->get(), src.value(QStringLiteral("textStyle")).toObject()); !e.isEmpty()) { return e; } }
    if (node.shapeStyle().has_value()) { if (const QString e = checkTree(node.shapeStyle()->get(), src.value(QStringLiteral("shapeStyle")).toObject()); !e.isEmpty()) { return e; } }
    if (node.model3dStyle().has_value()) { if (const QString e = checkTree(node.model3dStyle()->get(), src.value(QStringLiteral("model3dStyle")).toObject()); !e.isEmpty()) { return e; } }
    if (node.caption().has_value()) { if (const QString e = checkTree(node.caption()->get(), src.value(QStringLiteral("caption")).toObject()); !e.isEmpty()) { return e; } }
    if (node.animations.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("animations")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.animations)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.paramCurves.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("paramCurves")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.paramCurves)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.animationLinks().has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("animationLinks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.animationLinks())) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.mask().has_value()) { if (const QString e = checkTree(node.mask()->get(), src.value(QStringLiteral("mask")).toObject()); !e.isEmpty()) { return e; } }
    if (node.matte().has_value()) { if (const QString e = checkTree(node.matte()->get(), src.value(QStringLiteral("matte")).toObject()); !e.isEmpty()) { return e; } }
    if (node.generatedMatte().has_value()) { if (const QString e = checkTree(node.generatedMatte()->get(), src.value(QStringLiteral("generatedMatte")).toObject()); !e.isEmpty()) { return e; } }
    if (node.trackBinding().has_value()) { if (const QString e = checkTree(node.trackBinding()->get(), src.value(QStringLiteral("trackBinding")).toObject()); !e.isEmpty()) { return e; } }
    if (node.reframe().has_value()) { if (const QString e = checkTree(node.reframe()->get(), src.value(QStringLiteral("reframe")).toObject()); !e.isEmpty()) { return e; } }
    if (node.timeRemap().has_value()) { if (const QString e = checkTree(node.timeRemap()->get(), src.value(QStringLiteral("timeRemap")).toObject()); !e.isEmpty()) { return e; } }
    if (node.notes.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("notes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.notes)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.controllers.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("controllers")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.controllers)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.harmony().has_value()) { if (const QString e = checkTree(node.harmony()->get(), src.value(QStringLiteral("harmony")).toObject()); !e.isEmpty()) { return e; } }
    if (node.pattern().has_value()) { if (const QString e = checkTree(node.pattern()->get(), src.value(QStringLiteral("pattern")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineMarker and each struct inside it against `src`.
inline QString checkTree(const TimelineMarker& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineMarker")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineDocumentStoryboardMaterializationsItem and each struct inside it against `src`.
inline QString checkTree(const TimelineDocumentStoryboardMaterializationsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineDocumentStoryboardMaterializationsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TranscriptLine and each struct inside it against `src`.
inline QString checkTree(const TranscriptLine& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TranscriptLine")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineTempoTimeSignature and each struct inside it against `src`.
inline QString checkTree(const TimelineTempoTimeSignature& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineTempoTimeSignature")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineTempo and each struct inside it against `src`.
inline QString checkTree(const TimelineTempo& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineTempo")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TimelineTempo::Field::TimeSignature)) { if (const QString e = checkTree(node.timeSignature, src.value(QStringLiteral("timeSignature")).toObject()); !e.isEmpty()) { return e; } }
    if (node.key.has_value()) { if (const QString e = checkTree(node.key->get(), src.value(QStringLiteral("key")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineMasterChannel and each struct inside it against `src`.
inline QString checkTree(const TimelineMasterChannel& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineMasterChannel")); !e.isEmpty()) { return e; }
    if (node.effects.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("effects")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.effects)) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks TimelineMusic and each struct inside it against `src`.
inline QString checkTree(const TimelineMusic& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineMusic")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionReferenceBinding and each struct inside it against `src`.
inline QString checkTree(const ProductionReferenceBinding& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionReferenceBinding")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CreativeContextOrigin and each struct inside it against `src`.
inline QString checkTree(const CreativeContextOrigin& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CreativeContextOrigin")); !e.isEmpty()) { return e; }
    return {};
}

// Checks CreativeContext and each struct inside it against `src`.
inline QString checkTree(const CreativeContext& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("CreativeContext")); !e.isEmpty()) { return e; }
    if (node.reference_bindings.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("reference_bindings")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.reference_bindings)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.origin.has_value()) { if (const QString e = checkTree(node.origin->get(), src.value(QStringLiteral("origin")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineSetupGenerationSettingsVideo and each struct inside it against `src`.
inline QString checkTree(const TimelineSetupGenerationSettingsVideo& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetupGenerationSettingsVideo")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineSetupGenerationSettingsVoice and each struct inside it against `src`.
inline QString checkTree(const TimelineSetupGenerationSettingsVoice& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetupGenerationSettingsVoice")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineSetupGenerationSettings and each struct inside it against `src`.
inline QString checkTree(const TimelineSetupGenerationSettings& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetupGenerationSettings")); !e.isEmpty()) { return e; }
    if (node.video.has_value()) { if (const QString e = checkTree(node.video->get(), src.value(QStringLiteral("video")).toObject()); !e.isEmpty()) { return e; } }
    if (node.voice.has_value()) { if (const QString e = checkTree(node.voice->get(), src.value(QStringLiteral("voice")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineSetupPreparedGenerationRequestsItem and each struct inside it against `src`.
inline QString checkTree(const TimelineSetupPreparedGenerationRequestsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetupPreparedGenerationRequestsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineSetupPreparedGeneration and each struct inside it against `src`.
inline QString checkTree(const TimelineSetupPreparedGeneration& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetupPreparedGeneration")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TimelineSetupPreparedGeneration::Field::Requests)) { { const QJsonArray a0 = src.value(QStringLiteral("requests")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.requests) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ProductionSpeechBindingVoice and each struct inside it against `src`.
inline QString checkTree(const ProductionSpeechBindingVoice& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionSpeechBindingVoice")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionSpeechBinding and each struct inside it against `src`.
inline QString checkTree(const ProductionSpeechBinding& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionSpeechBinding")); !e.isEmpty()) { return e; }
    if (node.voice.has_value()) { if (const QString e = checkTree(node.voice->get(), src.value(QStringLiteral("voice")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ProductionReference and each struct inside it against `src`.
inline QString checkTree(const ProductionReference& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionReference")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ProductionProtectedInput and each struct inside it against `src`.
inline QString checkTree(const ProductionProtectedInput& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProductionProtectedInput")); !e.isEmpty()) { return e; }
    return {};
}

// Checks Production and each struct inside it against `src`.
inline QString checkTree(const Production& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("Production")); !e.isEmpty()) { return e; }
    if (node.speech_binding.has_value()) { if (const QString e = checkTree(node.speech_binding->get(), src.value(QStringLiteral("speech_binding")).toObject()); !e.isEmpty()) { return e; } }
    if (node.reference_bindings.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("reference_bindings")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.reference_bindings)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.references.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("references")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.references)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.protected_inputs.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("protected_inputs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.protected_inputs)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks TimelineBeat and each struct inside it against `src`.
inline QString checkTree(const TimelineBeat& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineBeat")); !e.isEmpty()) { return e; }
    if (node.production.has_value()) { if (const QString e = checkTree(node.production->get(), src.value(QStringLiteral("production")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineSetupDirectorModel and each struct inside it against `src`.
inline QString checkTree(const TimelineSetupDirectorModel& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetupDirectorModel")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineSetup and each struct inside it against `src`.
inline QString checkTree(const TimelineSetup& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSetup")); !e.isEmpty()) { return e; }
    if (node.creative_context.has_value()) { if (const QString e = checkTree(node.creative_context->get(), src.value(QStringLiteral("creative_context")).toObject()); !e.isEmpty()) { return e; } }
    if (node.generation_settings.has_value()) { if (const QString e = checkTree(node.generation_settings->get(), src.value(QStringLiteral("generation_settings")).toObject()); !e.isEmpty()) { return e; } }
    if (node.prepared_generation.has_value()) { if (const QString e = checkTree(node.prepared_generation->get(), src.value(QStringLiteral("prepared_generation")).toObject()); !e.isEmpty()) { return e; } }
    if (node.beats.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("beats")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.beats)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.directorModel.has_value()) { if (const QString e = checkTree(node.directorModel->get(), src.value(QStringLiteral("directorModel")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineSourceScenesValue and each struct inside it against `src`.
inline QString checkTree(const TimelineSourceScenesValue& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSourceScenesValue")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineSource and each struct inside it against `src`.
inline QString checkTree(const TimelineSource& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSource")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MediaTrackSample and each struct inside it against `src`.
inline QString checkTree(const MediaTrackSample& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MediaTrackSample")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MediaTrackProvenance and each struct inside it against `src`.
inline QString checkTree(const MediaTrackProvenance& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MediaTrackProvenance")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MediaTrack and each struct inside it against `src`.
inline QString checkTree(const MediaTrack& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MediaTrack")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::MediaTrack::Field::Samples)) { { const QJsonArray a0 = src.value(QStringLiteral("samples")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.samples) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.provenance.has_value()) { if (const QString e = checkTree(node.provenance->get(), src.value(QStringLiteral("provenance")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineCamera2dPosition and each struct inside it against `src`.
inline QString checkTree(const TimelineCamera2dPosition& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineCamera2dPosition")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineCamera2dKeyframesItemPosition and each struct inside it against `src`.
inline QString checkTree(const TimelineCamera2dKeyframesItemPosition& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineCamera2dKeyframesItemPosition")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineCamera2dKeyframesItem and each struct inside it against `src`.
inline QString checkTree(const TimelineCamera2dKeyframesItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineCamera2dKeyframesItem")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TimelineCamera2dKeyframesItem::Field::Position)) { if (const QString e = checkTree(node.position, src.value(QStringLiteral("position")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineCamera2d and each struct inside it against `src`.
inline QString checkTree(const TimelineCamera2d& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineCamera2d")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TimelineCamera2d::Field::Position)) { if (const QString e = checkTree(node.position, src.value(QStringLiteral("position")).toObject()); !e.isEmpty()) { return e; } }
    if (node.keyframes.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("keyframes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.keyframes)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks TimelineDocument and each struct inside it against `src`.
inline QString checkTree(const TimelineDocument& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineDocument")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TimelineDocument::Field::Tracks)) { { const QJsonArray a0 = src.value(QStringLiteral("tracks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.tracks) { if (const QString e = checkTree(el0.get(), a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.trackFolders.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("trackFolders")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.trackFolders)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nt::schema::TimelineDocument::Field::Clips)) { { const QJsonArray a0 = src.value(QStringLiteral("clips")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.clips) { if (const QString e = checkTree(el0.get(), a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nt::schema::TimelineDocument::Field::Markers)) { { const QJsonArray a0 = src.value(QStringLiteral("markers")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.markers) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.storyboardMaterializations.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("storyboardMaterializations")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.storyboardMaterializations)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.transcript.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("transcript")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.transcript)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.tempo.has_value()) { if (const QString e = checkTree(node.tempo->get(), src.value(QStringLiteral("tempo")).toObject()); !e.isEmpty()) { return e; } }
    if (node.master.has_value()) { if (const QString e = checkTree(node.master->get(), src.value(QStringLiteral("master")).toObject()); !e.isEmpty()) { return e; } }
    if (node.music.has_value()) { if (const QString e = checkTree(node.music->get(), src.value(QStringLiteral("music")).toObject()); !e.isEmpty()) { return e; } }
    if (node.setup.has_value()) { if (const QString e = checkTree(node.setup->get(), src.value(QStringLiteral("setup")).toObject()); !e.isEmpty()) { return e; } }
    if (node.source.has_value() && node.source->value.has_value()) { if (const QString e = checkTree(node.source->value->get(), src.value(QStringLiteral("source")).toObject()); !e.isEmpty()) { return e; } }
    if (node.mediaTracks.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("mediaTracks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.mediaTracks)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.camera2d.has_value() && node.camera2d->value.has_value()) { if (const QString e = checkTree(node.camera2d->value->get(), src.value(QStringLiteral("camera2d")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks TimelineSequenceResponseStoryboardMaterializationsItem and each struct inside it against `src`.
inline QString checkTree(const TimelineSequenceResponseStoryboardMaterializationsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSequenceResponseStoryboardMaterializationsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TimelineSequenceResponse and each struct inside it against `src`.
inline QString checkTree(const TimelineSequenceResponse& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TimelineSequenceResponse")); !e.isEmpty()) { return e; }
    if (node.has(nt::schema::TimelineSequenceResponse::Field::Tracks)) { { const QJsonArray a0 = src.value(QStringLiteral("tracks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.tracks) { if (const QString e = checkTree(el0.get(), a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.trackFolders().has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("trackFolders")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.trackFolders())) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nt::schema::TimelineSequenceResponse::Field::Clips)) { { const QJsonArray a0 = src.value(QStringLiteral("clips")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.clips) { if (const QString e = checkTree(el0.get(), a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nt::schema::TimelineSequenceResponse::Field::Markers)) { { const QJsonArray a0 = src.value(QStringLiteral("markers")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.markers) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.storyboardMaterializations().has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("storyboardMaterializations")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.storyboardMaterializations())) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.transcript().has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("transcript")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.transcript())) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.tempo().has_value()) { if (const QString e = checkTree(node.tempo()->get(), src.value(QStringLiteral("tempo")).toObject()); !e.isEmpty()) { return e; } }
    if (node.master.has_value()) { if (const QString e = checkTree(node.master->get(), src.value(QStringLiteral("master")).toObject()); !e.isEmpty()) { return e; } }
    if (node.music().has_value()) { if (const QString e = checkTree(node.music()->get(), src.value(QStringLiteral("music")).toObject()); !e.isEmpty()) { return e; } }
    if (node.setup().has_value()) { if (const QString e = checkTree(node.setup()->get(), src.value(QStringLiteral("setup")).toObject()); !e.isEmpty()) { return e; } }
    if (node.source().has_value() && node.source()->value.has_value()) { if (const QString e = checkTree(node.source()->value->get(), src.value(QStringLiteral("source")).toObject()); !e.isEmpty()) { return e; } }
    if (node.mediaTracks().has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("mediaTracks")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.mediaTracks())) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.camera2d().has_value() && node.camera2d()->value.has_value()) { if (const QString e = checkTree(node.camera2d()->value->get(), src.value(QStringLiteral("camera2d")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

inline QString checkTree(const TrackEffect& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const DrumPadTable& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const MidiInstrument& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const AutomationTarget& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const StepAutomationTarget& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const StepRowAssignment& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const StepCondition& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipAudioEffect& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipLayoutPadding& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipLayoutWidth& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipEffectOption0& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipEffect& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipTransitionOption0& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipTransition& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ShapeFill& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipShapeStyleFill& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipModel3DStyleBackground& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipAnimationParamsValue& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const ClipAnimationTextAnimator& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const TimelineClipAnimationLinksItem& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

}  // namespace nt::schema
