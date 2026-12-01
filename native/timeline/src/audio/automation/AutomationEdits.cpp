#include "audio/automation/Automation.h"
#include "audio/effects/fable/FableColorTimeEffects.h"
#include "audio/effects/fable/FableDynamicsEffects.h"
#include <QStringList>
#include <QJsonDocument>
#include <map>
#include <QSet>
#include <QRegularExpression>
#include <stdexcept>
#include "app/EditRegistry.h"
#include "edit/ChannelEdits.h"
#include "scene/Animation.h"
#include <QUuid>
#include <algorithm>
#include <cmath>
namespace nt::automation {
QJsonObject trackEffectDefaults(const QString& type) {
    QJsonObject defaults;
    if (type=="gain") { defaults={{"gainDb",0}}; }
    else if (type=="eq3") { defaults={{"lowFreq",200},{"lowGainDb",0},{"midFreq",1000},{"midQ",1},{"midGainDb",0},{"highFreq",5000},{"highGainDb",0}}; }
    else if (type=="filter") { defaults={{"mode","lowpass"},{"frequency",1000},{"q",1}}; }
    else if (type=="compressor") { defaults={{"thresholdDb",-24},{"ratio",4},{"attackMs",3},{"releaseMs",250},{"kneeDb",30}}; }
    else if (type=="vst") { defaults={{"plugin",QJsonValue::Null},{"state",QJsonValue::Null},{"wet",1.0}}; }
    else if (type=="fable") { defaults={{"kind","eq"},{"params",nt::audio::effects::fable::fableDynamicsDefaults("eq")}}; }
    else if (type.startsWith("fable:")) {
        const auto kind = type.mid(6).toStdString();
        if (nt::audio::effects::fable::isFableDynamicsKind(kind)) {
            defaults={{"kind",type.mid(6)},{"params",nt::audio::effects::fable::fableDynamicsDefaults(kind)}};
        } else if (nt::audio::effects::fable::isFableColorTimeKind(kind)) {
            defaults={{"kind",type.mid(6)},{"params",nt::audio::effects::fable::fableColorTimeDefaults(kind)}};
        }
    }
    else if (type=="colorCorrection") { defaults={{"brightness",0},{"contrast",1},{"saturation",1},{"hue",0},{"temperature",0},{"tint",0},{"shadows",0},{"highlights",0}}; }
    else if (type=="videoBlur") { defaults={{"radius",4}}; }
    else if (type=="sharpen") { defaults={{"amount",.5},{"threshold",0}}; }
    else if (type=="vignette") { defaults={{"intensity",.4},{"radius",.9},{"softness",.5}}; }
    else if (type=="chromaKey") { defaults={{"keyColor","#00ff00"},{"tolerance",.2},{"softness",.1},{"spill",.5}}; }
    return defaults;
}
const QJsonObject& automationRangeTable() {
    static const auto ranges = QJsonDocument::fromJson(  // json-boundary: the parameter range literal
#include "AutomationRanges.inc"
    ).object();
    return ranges;
}
QJsonArray automationTargetRange(const QJsonObject& track, const QJsonObject& target) {
    const auto& ranges = automationRangeTable();
    if (!trackAcceptsAutomationTarget(track, target)) { return {}; }
    const auto kind = target["kind"].toString();
    auto type = kind;
    auto param = target[kind == "clip" ? "property" : "param"].toString();
    if (kind == "device") {
        if (target["deviceId"] == "instrument") {
            type = track["instrument"].toObject()["type"].toString();
            if (type == "drum" && param.startsWith("pad")) {
                static const QRegularExpression pattern(QStringLiteral("^pad([0-9]+)\\.(.+)$"));
                const auto match = pattern.match(param);
                if (!match.hasMatch() || match.captured(1).toDouble() >= 16) { return {}; }
                type = "drumPad";
                param = match.captured(2);
            }
        } else {
            for (const auto& value : track["effects"].toArray()) {
                const auto effect = value.toObject();
                if (effect["id"] == target["deviceId"]) { type = effect["type"].toString(); break; }
            }
        }
    }
    return ranges[type].toObject()[param].toArray();
}
QJsonObject edit(QJsonObject doc,const QString& name,const QJsonObject& payload) {
    return nt::app::applyTypedToRaw(std::move(doc), [&](const nt::schema::Root& root) { return nt::edit::channel::editMixer(name, root, payload); });
}
void registerEdits() {
    static const bool registered = [] {
        for (const auto& name : nt::edit::channel::mixerEditNames()) {
            nt::app::registerEdit(name, [name](const nt::schema::Root& root, const QJsonObject& payload) { return nt::edit::channel::editMixer(name, root, payload); });
        }
        return true;
    }();
    (void)registered;
}
}
