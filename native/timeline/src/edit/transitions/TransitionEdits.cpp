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
namespace {
QJsonObject buildTransition(const QString& mode, const QJsonObject& previous) {
    if (mode == "none") { return {{"type", "crossfade"}, {"durationMs", 0}}; }
    QJsonObject next{{"type", mode}, {"durationMs", previous.value("durationMs").toDouble() > 0 ? previous.value("durationMs").toDouble() : 500}};
    if (previous.contains("easing")) { next.insert("easing", previous.value("easing")); }
    if (mode == "dipToColor") { next.insert("color", previous.value("color").isString() ? previous.value("color") : QJsonValue("#000000")); }
    if (mode == "wipe" || mode == "push" || mode == "slide") {
        next.insert("direction", previous.value("direction").isString() ? previous.value("direction") : QJsonValue("left"));
    }
    if (mode == "wipe") { next.insert("softness", previous.value("softness").isDouble() ? previous.value("softness") : QJsonValue(0.1)); }
    return next;
}
}
// ── typed edits ──
namespace {
using nt::schema::TimelineClip;
using nt::schema::Root;
using nt::edit::chrome::replaceClipRow;

// The `transitionIn` object of a clip as the JSON edits read it (cold field, else an undecoded extras value).
QJsonValue transitionValue(const TimelineClip& clip) {
    if (clip.transitionIn()) { return nt::schema::toJson_ClipTransition(clip.transitionIn()->get()); }
    return clip.extras.value("transitionIn");
}
void writeTransition(TimelineClip& clip, const std::optional<QJsonObject>& transition) {
    clip.editCold([&](auto& cold) {
        if (transition) {
            cold.transitionIn = nt::schema::Box<nt::schema::ClipTransition>(nt::schema::fromJson_ClipTransition(*transition));
        } else {
            cold.transitionIn.reset();
        }
    });
    nt::schema::dropExtrasKey(clip.extras, QStringLiteral("transitionIn"));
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
    auto transition = transitionValue(original).toObject();
    if (transition.value("durationMs").toDouble() <= 0) { transition = {{"type", "crossfade"}}; }
    transition.insert("durationMs", wanted);
    auto target = original;
    writeTransition(target, transition);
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
        const auto next = buildTransition(mode, transitionValue(target).toObject());
        writeTransition(target, next);
        const auto changed = replaceClipRow(root, *cut.incoming, std::move(target));
        const auto sized = setTransitionDurationTyped(changed ? changed : root, {{"clipId", payload.value("clipId")}, {"durationMs", next.value("durationMs")},
                                                                                 {"sourceCaps", payload.value("sourceCaps")}});
        return {sized.root ? sized.root : changed, {}};
    }
    if (!transitionValue(target).isObject()) { return {}; }
    auto next = transitionValue(target).toObject();
    const auto patch = payload.value("patch").toObject();
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        // JSON null represents the component's undefined easing when it clears the field.
        if (it.key() == "easing" && (it.value().isNull() || it.value().toString().trimmed().isEmpty())) { next.remove(it.key()); }
        else { next.insert(it.key(), it.value()); }
    }
    writeTransition(target, next);
    return {replaceClipRow(root, *cut.incoming, std::move(target)), {}};
}
}
