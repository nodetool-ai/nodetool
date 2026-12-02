#include "app/EditRegistry.h"
#include "edit/ClipChromeEdits.h"
#include <QJsonArray>
#include <QJsonObject>
#include <algorithm>
#include <optional>
#include <span>
#include <type_traits>
#include <variant>
#include <QUuid>
#include <utility>
#include <cmath>

namespace {
namespace schema = nt::schema;

// One numeric parameter of an effect type, with the value a new effect gets.
template <typename S>
struct Param {
    const char* key;
    double S::*member;
    typename S::Field field;
    double fallback;
};
template <typename S>
std::span<const Param<S>> params() {
    return {};
}
#define NT_PARAM(S, m, M, v) Param<S>{#m, &S::m, S::Field::M, v}
template <>
std::span<const Param<schema::TrackGainEffect>> params() {
    using S = schema::TrackGainEffect;
    static const Param<S> table[] = {NT_PARAM(S, gainDb, GainDb, 0)};
    return table;
}
template <>
std::span<const Param<schema::TrackEq3Effect>> params() {
    using S = schema::TrackEq3Effect;
    static const Param<S> table[] = {NT_PARAM(S, lowFreq, LowFreq, 200),   NT_PARAM(S, lowGainDb, LowGainDb, 0),
                                     NT_PARAM(S, midFreq, MidFreq, 1000),  NT_PARAM(S, midQ, MidQ, 1),
                                     NT_PARAM(S, midGainDb, MidGainDb, 0), NT_PARAM(S, highFreq, HighFreq, 5000),
                                     NT_PARAM(S, highGainDb, HighGainDb, 0)};
    return table;
}
template <>
std::span<const Param<schema::TrackFilterEffect>> params() {
    using S = schema::TrackFilterEffect;
    static const Param<S> table[] = {NT_PARAM(S, frequency, Frequency, 1000), NT_PARAM(S, q, Q, 1)};
    return table;
}
template <>
std::span<const Param<schema::TrackCompressorEffect>> params() {
    using S = schema::TrackCompressorEffect;
    static const Param<S> table[] = {NT_PARAM(S, thresholdDb, ThresholdDb, -24), NT_PARAM(S, ratio, Ratio, 4),
                                     NT_PARAM(S, attackMs, AttackMs, 3),         NT_PARAM(S, releaseMs, ReleaseMs, 250),
                                     NT_PARAM(S, kneeDb, KneeDb, 30)};
    return table;
}
template <>
std::span<const Param<schema::ClipEchoEffect>> params() {
    using S = schema::ClipEchoEffect;
    static const Param<S> table[] = {NT_PARAM(S, delayMs, DelayMs, 350), NT_PARAM(S, feedback, Feedback, 0.4),
                                     NT_PARAM(S, mix, Mix, 0.35)};
    return table;
}
template <>
std::span<const Param<schema::ClipReverbEffect>> params() {
    using S = schema::ClipReverbEffect;
    static const Param<S> table[] = {NT_PARAM(S, decaySec, DecaySec, 2), NT_PARAM(S, mix, Mix, 0.3)};
    return table;
}
template <>
std::span<const Param<schema::ClipDistortionEffect>> params() {
    using S = schema::ClipDistortionEffect;
    static const Param<S> table[] = {NT_PARAM(S, driveDb, DriveDb, 12), NT_PARAM(S, outputDb, OutputDb, -3)};
    return table;
}
#undef NT_PARAM

template <typename S>
S newEffect(const QString& type, const QString& id) {
    S effect{};
    effect.id = id;
    effect.type = type;
    effect.enabled = true;
    for (const auto& param : params<S>()) { effect.*param.member = param.fallback; }
    if constexpr (std::is_same_v<S, schema::TrackFilterEffect>) { effect.mode = schema::TrackFilterEffectMode::Lowpass; }
    return effect;
}
// A new effect of `type` with its default parameters. Nothing for an unknown type.
std::optional<schema::ClipAudioEffect> makeEffect(const QString& type, const QString& id) {
    if (type == u"gain") { return newEffect<schema::TrackGainEffect>(type, id); }
    if (type == u"eq3") { return newEffect<schema::TrackEq3Effect>(type, id); }
    if (type == u"filter") { return newEffect<schema::TrackFilterEffect>(type, id); }
    if (type == u"compressor") { return newEffect<schema::TrackCompressorEffect>(type, id); }
    if (type == u"echo") { return newEffect<schema::ClipEchoEffect>(type, id); }
    if (type == u"reverb") { return newEffect<schema::ClipReverbEffect>(type, id); }
    if (type == u"distortion") { return newEffect<schema::ClipDistortionEffect>(type, id); }
    return std::nullopt;
}

// The effect's `id` key as JSON held it: Undefined when absent.
QJsonValue effectIdValue(const schema::ClipAudioEffect& effect) {
    return std::visit(
        [](const auto& item) -> QJsonValue {
            using T = std::decay_t<decltype(item)>;
            if constexpr (std::is_same_v<T, QJsonValue>) {
                return item.toObject().value(u"id");
            } else {
                return item.has(T::Field::Id) ? QJsonValue(item.id) : item.extras.value(u"id");
            }
        },
        effect);
}

bool validValue(const QString& key, const QJsonValue& value) {
    if (key == u"enabled") { return value.isBool(); }
    if (key == u"mode") {
        const auto mode = value.toString();
        return value.isString() && (mode == u"lowpass" || mode == u"highpass" || mode == u"bandpass");
    }
    return value.isDouble() && std::isfinite(value.toDouble());
}
// The patch on one effect. False: a key the effect type does not take, or a value of the wrong kind.
template <typename S>
bool patchEffect(S& effect, const QJsonObject& patch) {
    for (auto it = patch.constBegin(); it != patch.constEnd(); ++it) {
        const auto& key = it.key();
        if (!validValue(key, it.value())) { return false; }
        if (key == u"enabled") {
            effect.enabled = it.value().toBool();
            effect.setOmitted(S::Field::Enabled, false);
        } else if (key == u"mode") {
            if constexpr (std::is_same_v<S, schema::TrackFilterEffect>) {
                effect.mode = *schema::fromJsonString_TrackFilterEffectMode(it.value().toString());
                effect.setOmitted(S::Field::Mode, false);
            } else {
                return false;
            }
        } else {
            const auto params_ = params<S>();
            const auto param = std::find_if(params_.begin(), params_.end(), [&](const auto& p) { return key == QLatin1StringView(p.key); });
            if (param == params_.end()) { return false; }
            effect.*(param->member) = it.value().toDouble();
            effect.setOmitted(param->field, false);
        }
        schema::dropExtrasKey(effect.extras, key);
    }
    return true;
}
// An effect that did not decode keeps its JSON form. The keys are those of a new effect of its type.
bool patchEffect(QJsonValue& effect, const QJsonObject& patch) {
    auto object = effect.toObject();
    const auto defaults = makeEffect(object.value(u"type").toString(), {});
    if (!defaults) { return false; }
    for (auto it = patch.constBegin(); it != patch.constEnd(); ++it) {
        const bool known = it.key() == u"enabled" || std::visit(
            [&](const auto& item) {
                using T = std::decay_t<decltype(item)>;
                if constexpr (std::is_same_v<T, QJsonValue>) {
                    return false;
                } else {
                    const auto params_ = params<T>();
                    return (it.key() == u"mode" && std::is_same_v<T, schema::TrackFilterEffect>) ||
                           std::any_of(params_.begin(), params_.end(), [&](const auto& p) { return it.key() == QLatin1StringView(p.key); });
                }
            },
            *defaults);
        if (!known || !validValue(it.key(), it.value())) { return false; }
        object.insert(it.key(), it.value());
    }
    effect = object;
    return true;
}

enum class Action { Add, Patch, Move, Remove };
using nt::app::EditResult;
EditResult editEffects(const nt::schema::Root& root, const QJsonObject& payload, Action action) {
    using namespace nt::edit::chrome;
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        const auto& clip = root->clips[i].get();
        if (QJsonValue(clip.idOr()) != payload.value("clipId") || !isAudioOrMidi(clip)) { continue; }
        auto effects = clip.audioEffects.value_or(nt::schema::List<nt::schema::ClipAudioEffect>{});
        if (action == Action::Add) {
            const auto id = payload.value("id").toString(QUuid::createUuid().toString(QUuid::Id128));
            auto effect = makeEffect(payload.value("type").toString(), id);
            if (!effect || id.isEmpty()) { return {}; }
            for (const auto& value : effects) {
                if (effectIdValue(value).toString() == id) { return {}; }
            }
            effects = effects.push_back(std::move(*effect));
        } else {
            std::optional<std::size_t> from;
            for (std::size_t j = 0; j < effects.size(); ++j) {
                if (effectIdValue(effects[j]) == payload.value("effectId")) { from = j; break; }
            }
            if (!from) { return {}; }
            if (action == Action::Remove) {
                effects = effects.erase(*from);
            } else if (action == Action::Move) {
                const auto delta = payload.value("delta").toInt();
                const auto to = static_cast<qsizetype>(*from) + delta;
                if ((delta != -1 && delta != 1) || to < 0 || to >= static_cast<qsizetype>(effects.size())) { return {}; }
                const auto moved = effects[*from];
                effects = effects.set(*from, effects[static_cast<std::size_t>(to)]).set(static_cast<std::size_t>(to), moved);
            } else {
                auto effect = effects[*from];
                const auto patch = payload.value("patch").toObject();
                if (patch.isEmpty() || patch.contains(u"id") || patch.contains(u"type")) { return {}; }
                if (!std::visit([&](auto& item) { return patchEffect(item, patch); }, effect)) { return {}; }
                effects = effects.set(*from, std::move(effect));
            }
        }
        auto next = clip;
        next.audioEffects = std::move(effects);
        nt::schema::dropExtrasKey(next.extras, QStringLiteral("audioEffects"));
        return {replaceClipRow(root, i, std::move(next)), {}};
    }
    return {};
}
const bool added = nt::app::registerEdit("addClipAudioEffect",
    [](const nt::schema::Root& root, const QJsonObject& payload) { return editEffects(root, payload, Action::Add); });
const bool patched = nt::app::registerEdit("patchClipAudioEffect",
    [](const nt::schema::Root& root, const QJsonObject& payload) { return editEffects(root, payload, Action::Patch); });
const bool moved = nt::app::registerEdit("moveClipAudioEffect",
    [](const nt::schema::Root& root, const QJsonObject& payload) { return editEffects(root, payload, Action::Move); });
const bool removed = nt::app::registerEdit("removeClipAudioEffect",
    [](const nt::schema::Root& root, const QJsonObject& payload) { return editEffects(root, payload, Action::Remove); });
}
