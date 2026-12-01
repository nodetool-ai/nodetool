#include "TrackEffectsModel.h"
#include "app/EditRegistry.h"
#include "edit/ChannelEdits.h"
#include <QJsonArray>
#include <QFile>
#include <QJSEngine>
#include <algorithm>
#include <stdexcept>
#include <QUuid>
#include <cmath>

namespace {
namespace channel = nt::edit::channel;
// UI thread only. Read the editor's definitions so bounds cannot drift from its controls.
nt::app::EditResult setFableParams(const nt::schema::Root& root, const QJsonObject& payload) {
    const auto fail = [](const char* message) { throw std::invalid_argument(message); };
    const auto effect = channel::findFableEffect(root, payload.value("trackId"), payload.value("effectId"));
    if (!effect) { fail("effect.setParams needs an existing Fable track effect."); }
    if (!payload.value("params").isObject() || payload.value("params").toObject().isEmpty()) {
        fail("params must be a nonempty object of fx.<unit>.<param> values.");
    }
    QFile file(":/qt/qml/NodeTool/Timeline/qml/fx/FxParams.js");
    if (!file.open(QIODevice::ReadOnly)) { fail("Fable parameter definitions are unavailable."); }
    auto source = QString::fromUtf8(file.readAll());
    source.remove(".pragma library");
    QJSEngine engine;
    if (engine.evaluate(source).isError()) { fail("Cannot load Fable parameter definitions."); }
    const auto defs = engine.globalObject().property("FABLE_FX_PARAMS").property(effect->kindOr());
    if (!defs.isArray()) { fail("Unknown Fable effect kind."); }
    auto params = (effect->has(nt::schema::TrackFableEffect::Field::Params) ? effect->params : effect->extras.value("params")).toObject();
    const auto changes = payload.value("params").toObject();
    for (auto it = changes.begin(); it != changes.end(); ++it) {
        QJSValue def;
        for (int i = 0; i < defs.property("length").toInt(); ++i) {
            const auto candidate = defs.property(i);
            if (candidate.property("id").toString() == it.key()) { def = candidate; break; }
        }
        if (def.isUndefined()) { fail("Unknown parameter id for this Fable effect kind."); }
        if (!it.value().isDouble() || !std::isfinite(it.value().toDouble())) { fail("Fable parameters must be finite numbers."); }
        auto value = it.value().toDouble();
        const auto type = def.property("type").toString();
        if (type == "enum" || type == "bool") {
            const int count = type == "bool" ? 2 : def.property("options").property("length").toInt();
            if (value != std::floor(value) || value < 0 || value >= count) { fail("Invalid Fable enum or boolean value."); }
        } else {
            value = std::clamp(value, def.property("min").toNumber(), def.property("max").toNumber());
            if (def.property("curve").toString() == "int") { value = std::round(value); }
        }
        params.insert(it.key(), value);
    }
    // Same replacement patch as FableEffectEditor.withParams, in one editor undo entry.
    return channel::editTrackEffects("updateTrackEffect", root, {{"trackId", payload.value("trackId")},
        {"effectId", payload.value("effectId")}, {"patch", QJsonObject{{"params", params}}}},
        nt::wiring::w::effectReference());
}
const bool registered = [] {
    nt::app::registerEdit("effect.setParams", setFableParams);
    for (const auto* name : {"addTrackEffect", "updateTrackEffect", "removeTrackEffect", "moveTrackEffect"}) {
        const auto action = QString::fromLatin1(name);
        nt::app::registerEdit(action, [action](const nt::schema::Root& root, const QJsonObject& payload) {
            return channel::editTrackEffects(action, root, payload, nt::wiring::w::effectReference());
        });
    }
    return true;
}();
}
