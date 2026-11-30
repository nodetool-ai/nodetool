#include "TransitionEdits.h"
#include "TransitionHandle.h"
#include "edit/ClipOps.h"
#include "edit/ClipChromeEdits.h"
#include "edit/TypedEdits.h"
#include <map>
#include <QJsonArray>
#include <QSet>
#include <algorithm>
#include <cmath>
#include <optional>

namespace nt::edit::transitions {
// ── typed edits ──
namespace {
namespace ts = nt::schema;
using ts::ClipTransition;
using ts::TimelineClip;
using ts::Root;
using nt::edit::chrome::replaceClipRow;

template <class... Ts>
struct Overloaded : Ts... {
    using Ts::operator()...;
};

template <typename V>
constexpr bool isOptional = false;
template <typename V>
constexpr bool isOptional<std::optional<V>> = true;

// One transition field read from a value, as the generated fromJson reads it. False: the wrong type.
bool parseInto(QString& out, const QJsonValue& value) {
    if (!value.isString()) { return false; }
    out = value.toString();
    return true;
}
bool parseInto(double& out, const QJsonValue& value) {
    if (!value.isDouble()) { return false; }
    out = value.toDouble();
    return true;
}
bool parseInto(ts::ClipTransitionOption0GradientWipeMap& out, const QJsonValue& value) {
    const auto map = value.isString() ? ts::fromJsonString_ClipTransitionOption0GradientWipeMap(value.toString()) : std::nullopt;
    if (map) { out = *map; }
    return map.has_value();
}
template <typename V>
bool parseInto(std::optional<V>& out, const QJsonValue& value) {
    V parsed{};
    if (!parseInto(parsed, value)) { return false; }
    out = std::move(parsed);
    return true;
}
QJsonValue scalar(const QString& value) { return value; }
QJsonValue scalar(double value) { return value; }
QJsonValue scalar(ts::ClipTransitionOption0GradientWipeMap value) { return ts::toJsonString(value); }

// Every field name of the transition alternatives, with its Field bit where it is required.
#define NT_TRANSITION_FIELDS(X)                                                                                      \
    X(type, Type) X(durationMs, DurationMs) X(easing, Easing) X(color, Color) X(direction, Direction)                \
    X(softness, Softness) X(blur, Blur) X(amount, Amount) X(map, Map) X(scale, Scale) X(seed, Seed)

// `transition.insert(key, value)` on one alternative struct, field by field. Undefined removes the key.
template <typename T>
void setField(T& alt, const QString& key, const QJsonValue& value) {
    ts::dropExtrasKey(alt.extras, key);
#define NT_SET(name, Bit)                                                                                            \
    if constexpr (requires { alt.name; }) {                                                                          \
        if (key == QLatin1String(#name)) {                                                                           \
            using V = std::decay_t<decltype(alt.name)>;                                                              \
            bool set = false;                                                                                        \
            if constexpr (isOptional<V>) {                                                                           \
                alt.name.reset();                                                                                    \
                set = !value.isUndefined() && parseInto(alt.name, value);                                            \
            } else {                                                                                                 \
                set = !value.isUndefined() && parseInto(alt.name, value);                                            \
                if (!set) { alt.name = V{}; }                                                                        \
                alt.setOmitted(T::Field::Bit, !set);                                                                 \
            }                                                                                                        \
            if (!set && !value.isUndefined()) { alt.extras.insert(key, value); }                                     \
            return;                                                                                                  \
        }                                                                                                            \
    }
    NT_TRANSITION_FIELDS(NT_SET)
#undef NT_SET
    if (!value.isUndefined()) { alt.extras.insert(key, value); }
}

// The value of `key` on one alternative struct: the field, else the extras. Undefined: absent.
template <typename T>
QJsonValue fieldOf(const T& alt, QLatin1StringView key) {
#define NT_GET(name, Bit)                                                                                            \
    if constexpr (requires { alt.name; }) {                                                                          \
        if (key == QLatin1String(#name)) {                                                                           \
            using V = std::decay_t<decltype(alt.name)>;                                                              \
            if constexpr (isOptional<V>) {                                                                           \
                if (alt.name) { return scalar(*alt.name); }                                                          \
            } else {                                                                                                 \
                if (alt.has(T::Field::Bit)) { return scalar(alt.name); }                                             \
            }                                                                                                        \
            return alt.extras.value(key);                                                                            \
        }                                                                                                            \
    }
    NT_TRANSITION_FIELDS(NT_GET)
#undef NT_GET
    return alt.extras.value(key);
}

// Every field of `from` set on `to` by name. A field that `to` lacks goes to its extras.
template <typename From, typename To>
void copyFields(const From& from, To& to) {
#define NT_COPY(name, Bit)                                                                                           \
    if constexpr (requires { from.name; }) {                                                                         \
        if (const auto value = fieldOf(from, QLatin1StringView(#name)); !value.isUndefined()) {                      \
            setField(to, QStringLiteral(#name), value);                                                              \
        }                                                                                                            \
    }
    NT_TRANSITION_FIELDS(NT_COPY)
#undef NT_COPY
    for (auto it = from.extras.begin(); it != from.extras.end(); ++it) { setField(to, it.key(), it.value()); }
}
#undef NT_TRANSITION_FIELDS

template <typename T>
ClipTransition wrap(T alt) {
    if constexpr (std::is_same_v<T, ts::ClipTransitionOption1>) {
        return ClipTransition(std::move(alt));
    } else {
        return ClipTransition(ts::ClipTransitionOption0(std::move(alt)));
    }
}

// Calls `f` with an empty alternative struct (each required field absent): the one that
// fromJson_ClipTransition picks for an object with this `type`. Unknown types take the open transition.
template <typename F>
void withBlank(const QJsonValue& type, F&& f) {
    const QString name = type.isString() ? type.toString() : QString();
#define NT_KIND(S, n)                                                                                                \
    if (type.isString() && name == QLatin1String(n)) {                                                               \
        ts::ClipTransitionOption0##S alt;                                                                            \
        alt.omittedFields_.set();                                                                                    \
        f(alt);                                                                                                      \
        return;                                                                                                      \
    }
    NT_KIND(Crossfade, "crossfade") NT_KIND(DipToColor, "dipToColor") NT_KIND(Wipe, "wipe") NT_KIND(Push, "push")
    NT_KIND(Slide, "slide") NT_KIND(Zoom, "zoom") NT_KIND(Whip, "whip") NT_KIND(ZoomBlur, "zoomBlur") NT_KIND(Glitch, "glitch")
    NT_KIND(GradientWipe, "gradientWipe") NT_KIND(Iris, "iris") NT_KIND(LightLeak, "lightLeak")
#undef NT_KIND
    ts::ClipTransitionOption1 open;
    open.omittedFields_.set();
    f(open);
}

// Calls `f` with the alternative struct of an object transition. False: the transition is not an object.
template <typename F>
bool visitObject(const ClipTransition& transition, F&& f) {
    return std::visit(Overloaded{[&](const ts::ClipTransitionOption0& tagged) {
                                     return std::visit(Overloaded{[](const QJsonValue&) { return false; },
                                                                  [&](const auto& alt) {
                                                                      f(alt);
                                                                      return true;
                                                                  }},
                                                       tagged);
                                 },
                                 [&](const ts::ClipTransitionOption1& open) {
                                     f(open);
                                     return true;
                                 },
                                 [](const QJsonValue&) { return false; }},
                      transition);
}

using FieldEdits = std::vector<std::pair<QString, QJsonValue>>;

// A transition built from `edits` alone, as fromJson reads a new JSON object.
ClipTransition newTransition(const FieldEdits& edits) {
    QJsonValue type;
    for (const auto& [key, value] : edits) {
        if (key == u"type") { type = value; }
    }
    std::optional<ClipTransition> out;
    withBlank(type, [&](auto& blank) {
        for (const auto& [key, value] : edits) { setField(blank, key, value); }
        out = wrap(std::move(blank));
    });
    return std::move(*out);
}

// An object transition with `edits` set key by key (undefined removes a key), as fromJson reads
// the merged JSON object. A new `type` moves every field into the alternative of that type.
ClipTransition patchedTransition(const ClipTransition& current, const FieldEdits& edits) {
    std::optional<ClipTransition> out;
    visitObject(current, [&](const auto& alt) {
        using Current = std::decay_t<decltype(alt)>;
        QJsonValue type = fieldOf(alt, QLatin1StringView("type"));
        for (const auto& [key, value] : edits) {
            if (key == u"type") { type = value; }
        }
        withBlank(type, [&](auto& blank) {
            if constexpr (std::is_same_v<std::decay_t<decltype(blank)>, Current>) {
                blank = alt;
            } else {
                copyFields(alt, blank);
            }
            for (const auto& [key, value] : edits) { setField(blank, key, value); }
            out = wrap(std::move(blank));
        });
    });
    return out ? std::move(*out) : current;
}

// The value of `key` on the clip's transition. Undefined: no object transition or no such key.
QJsonValue transitionField(const TimelineClip& clip, const char* key) {
    QJsonValue value(QJsonValue::Undefined);
    if (clip.transitionIn()) { visitObject(clip.transitionIn()->get(), [&](const auto& alt) { value = fieldOf(alt, QLatin1StringView(key)); }); }
    return value;
}
bool hasObjectTransition(const TimelineClip& clip) {
    return clip.transitionIn() && visitObject(clip.transitionIn()->get(), [](const auto&) {});
}

// The transition that a mode picks, keeping the fields of the clip's transition that the mode uses.
ClipTransition modeTransition(const QString& mode, const TimelineClip& clip) {
    if (mode == "none") { return newTransition({{"type", "crossfade"}, {"durationMs", 0}}); }
    const double previous = transitionField(clip, "durationMs").toDouble();
    FieldEdits edits{{"type", mode}, {"durationMs", previous > 0 ? previous : 500}};
    if (const auto easing = transitionField(clip, "easing"); !easing.isUndefined()) { edits.emplace_back("easing", easing); }
    if (mode == "dipToColor") {
        const auto color = transitionField(clip, "color");
        edits.emplace_back("color", color.isString() ? color : QJsonValue("#000000"));
    }
    if (mode == "wipe" || mode == "push" || mode == "slide") {
        const auto direction = transitionField(clip, "direction");
        edits.emplace_back("direction", direction.isString() ? direction : QJsonValue("left"));
    }
    if (mode == "wipe") {
        const auto softness = transitionField(clip, "softness");
        edits.emplace_back("softness", softness.isDouble() ? softness : QJsonValue(0.1));
    }
    return newTransition(edits);
}

void writeTransition(TimelineClip& clip, std::optional<ClipTransition> transition) {
    clip.editCold([&](auto& cold) {
        if (transition) {
            cold.transitionIn = ts::Box<ClipTransition>(std::move(*transition));
        } else {
            cold.transitionIn.reset();
        }
    });
    ts::dropExtrasKey(clip.extras, QStringLiteral("transitionIn"));
}
// The cut at an incoming clip: the last clip with the id, and the previous clip on its track.
struct TypedCut {
    Root root;
    QSet<QString> blockedLinks;
    std::optional<std::size_t> incoming;
    std::optional<std::size_t> previous;

    TypedCut(const Root& r, const QString& id) : root(r) {
        for (std::size_t i = 0; i < root->clips.size(); ++i) {
            const auto& clip = root->clips[i].get();
            if (clip.idOr() == id) { incoming = i; }
            const auto link = nt::edit::linkIdValue(clip);
            if (locked(clip) && !link.isUndefined()) { blockedLinks.insert(link.toString()); }
        }
        if (!incoming) { return; }
        const auto& target = clip(*incoming);
        for (std::size_t i = 0; i < root->clips.size(); ++i) {
            const auto& c = clip(i);
            if (c.idOr() == id || c.trackIdOr() != target.trackIdOr() || c.startMsOr() >= target.startMsOr()
                || nt::edit::clipEndMs(c) < target.startMsOr() - 1) { continue; }
            if (!previous || nt::edit::clipEndMs(c) > nt::edit::clipEndMs(clip(*previous))) { previous = i; }
        }
    }
    const TimelineClip& clip(std::size_t i) const { return root->clips[i].get(); }
    bool locked(const TimelineClip& c) const { return nt::edit::chrome::clipOrTrackLocked(root, c); }
    bool editable() const { return incoming && !locked(clip(*incoming)); }
    // The clips that the growth of the previous clip's handle changes, by index. Empty: no growth.
    std::map<std::size_t, TimelineClip> grow(double wanted, const QJsonObject& sourceCaps) const {
        std::map<std::size_t, TimelineClip> grown;
        if (!previous || wanted <= 0) { return grown; }
        const auto& prev = clip(*previous);
        const auto& target = clip(*incoming);
        const double missing = wanted - std::max(0.0, nt::edit::clipEndMs(prev) - target.startMsOr());
        if (missing <= 0) { return grown; }
        // Check the whole link group for locks, even members with another out-point.
        const auto prevLink = nt::edit::linkIdValue(prev);
        if (locked(prev) || (!prevLink.isUndefined() && blockedLinks.contains(prevLink.toString()))) { return grown; }
        for (std::size_t i = 0; i < root->clips.size(); ++i) {
            const auto& c = clip(i);
            const bool linked = !prevLink.isUndefined() && nt::edit::linkIdValue(c) == prevLink
                && std::abs(nt::edit::clipEndMs(c) - nt::edit::clipEndMs(prev)) <= 1;
            if (i != *previous && !linked) { continue; }
            if (locked(c)) { return {}; }
            const auto cap = sourceCaps.value(c.idOr());
            auto next = extendHandle(c, missing, cap.isDouble() ? std::optional<double>(cap.toDouble()) : std::nullopt);
            if (!next) { return {}; }
            grown.insert_or_assign(i, std::move(*next));
        }
        return grown;
    }
};
// The root with the grown clips and the incoming clip replaced. Null: no change.
Root commitCut(const TypedCut& cut, std::map<std::size_t, TimelineClip> changes, std::size_t incoming, TimelineClip target) {
    changes.insert_or_assign(incoming, std::move(target));
    auto doc = *cut.root;
    bool any = false;
    for (auto& [i, clip] : changes) {
        const auto& old = cut.clip(i);
        if (clip == old) { continue; }
        if (clip.cold_ == old.cold_) { clip.cold_ = old.cold_; }
        doc.clips = doc.clips.set(i, nt::schema::Box<TimelineClip>(std::move(clip)));
        any = true;
    }
    if (!any) { return {}; }
    doc.setOmitted(nt::schema::Document::Field::Clips, false);
    return std::make_shared<const nt::schema::Document>(std::move(doc));
}
}  // namespace

nt::app::EditResult setTransitionDurationTyped(const Root& root, const QJsonObject& payload) {
    TypedCut cut(root, payload.value("clipId").toString());
    const auto value = payload.value("durationMs");
    if (!cut.editable() || !value.isDouble() || !std::isfinite(value.toDouble())) { return {}; }
    const auto& original = cut.clip(*cut.incoming);
    const double maximum = !cut.previous ? original.durationMsOr(0)
        : std::min(original.durationMsOr(0), cut.clip(*cut.previous).durationMsOr(0));
    const double wanted = std::max(0.0, std::min(value.toDouble(), maximum));
    auto grown = cut.grow(wanted, payload.value("sourceCaps").toObject());
    auto target = original;
    if (transitionField(original, "durationMs").toDouble() <= 0) {
        writeTransition(target, newTransition({{"type", "crossfade"}, {"durationMs", wanted}}));
    } else {
        writeTransition(target, patchedTransition(original.transitionIn()->get(), {{"durationMs", wanted}}));
    }
    return {commitCut(cut, std::move(grown), *cut.incoming, std::move(target)), {}};
}

nt::app::EditResult removeTransitionTyped(const Root& root, const QJsonObject& payload) {
    TypedCut cut(root, payload.value("clipId").toString());
    if (!cut.editable()) { return {}; }
    auto target = cut.clip(*cut.incoming);
    writeTransition(target, std::nullopt);
    return {replaceClipRow(root, *cut.incoming, std::move(target)), {}};
}

nt::app::EditResult setClipTransitionTyped(const Root& root, const QJsonObject& payload) {
    TypedCut cut(root, payload.value("clipId").toString());
    if (!cut.editable()) { return {}; }
    auto target = cut.clip(*cut.incoming);
    if (payload.contains("mode")) {
        const auto mode = payload.value("mode").toString();
        if (mode == "auto") { return removeTransitionTyped(root, payload); }
        static const QSet<QString> modes{"none", "crossfade", "dipToColor", "wipe", "push", "slide", "zoom"};
        if (!modes.contains(mode)) { return {}; }
        const auto next = modeTransition(mode, target);
        writeTransition(target, next);
        const auto nextDuration = transitionField(target, "durationMs");
        const auto changed = replaceClipRow(root, *cut.incoming, std::move(target));
        const auto sized = setTransitionDurationTyped(changed ? changed : root, {{"clipId", payload.value("clipId")}, {"durationMs", nextDuration},
                                                                                 {"sourceCaps", payload.value("sourceCaps")}});
        return {sized.root ? sized.root : changed, {}};
    }
    if (!hasObjectTransition(target)) { return {}; }
    const auto patch = payload.value("patch").toObject();
    FieldEdits edits;
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        // JSON null represents the component's undefined easing when it clears the field.
        const bool clear = it.key() == "easing" && (it.value().isNull() || it.value().toString().trimmed().isEmpty());
        edits.emplace_back(it.key(), clear ? QJsonValue(QJsonValue::Undefined) : it.value());
    }
    writeTransition(target, patchedTransition(target.transitionIn()->get(), edits));
    return {replaceClipRow(root, *cut.incoming, std::move(target)), {}};
}
}
