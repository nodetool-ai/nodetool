#pragma once

// Helpers for the typed clip chrome edits of group 2 (audio levels and fades,
// audio effects, effect apply, time remap, transitions, keyframes, reframe,
// crop and patchClip). A typed edit reads and writes `schema::Root` and
// converts no document to JSON. The helpers look up a clip, check locks,
// read a clip effect and commit one row, with no `DocIndex`.
//
// Thread affinity: free functions on values. No shared state.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QJsonValue>
#include <QString>

#include <type_traits>
#include <variant>
#include <optional>
#include <utility>

namespace nt::edit::chrome {

using schema::Root;
using schema::TimelineClip;

// The first clip row with this id. Null when there is none.
inline std::optional<std::size_t> findClipRow(const Root& root, const QString& id) {
    if (!root) { return std::nullopt; }
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        if (root->clips[i]->idOr() == id) { return i; }
    }
    return std::nullopt;
}

// The clip, or its track, is locked (the JSON edits scan every track with the id).
inline bool clipOrTrackLocked(const Root& root, const TimelineClip& clip) {
    if (clip.lockedOr()) { return true; }
    const auto trackId = clip.trackIdOr();
    for (const auto& track : root->tracks) {
        if (track->idOr() == trackId && track->lockedOr()) { return true; }
    }
    return false;
}

// audio, video or midi (ClipAudio.cpp sounding).
inline bool isSounding(const TimelineClip& clip) {
    const auto type = clip.mediaTypeOr();
    return type == u"audio" || type == u"video" || type == u"midi";
}
// audio or midi (the audio effect edits).
inline bool isAudioOrMidi(const TimelineClip& clip) {
    const auto type = clip.mediaTypeOr();
    return type == u"audio" || type == u"midi";
}

// The root with row `index` replaced. Null when the new clip equals the old one.
// An equal cold part or note list keeps the old one, as `ClipChanges::commit` does (D26).
inline Root replaceClipRow(const Root& root, std::size_t index, TimelineClip next) {
    const auto& old = root->clips[index].get();
    if (next == old) { return {}; }
    if (next.cold_ == old.cold_) { next.cold_ = old.cold_; }
    if (next.notes && old.notes && *next.notes == *old.notes) { next.notes = old.notes; }
    schema::Document doc = *root;
    doc.clips = doc.clips.set(index, schema::Box<TimelineClip>(std::move(next)));
    doc.setOmitted(schema::Document::Field::Clips, false);
    return std::make_shared<const schema::Document>(std::move(doc));
}

// ── Clip field writes. Each drops the stale `extras` key, as a JSON insert does. ──

inline void setClipVolumeDb(TimelineClip& clip, double value) {
    clip.volumeDb = value;
    schema::dropExtrasKey(clip.extras, QStringLiteral("volumeDb"));
}
inline void setClipFadeMs(TimelineClip& clip, bool fadeIn, double value) {
    (fadeIn ? clip.fadeInMs : clip.fadeOutMs) = value;
    schema::dropExtrasKey(clip.extras, fadeIn ? QStringLiteral("fadeInMs") : QStringLiteral("fadeOutMs"));
}
inline void setClipFadeShape(TimelineClip& clip, bool fadeIn, schema::ClipFadeShapeEnum value) {
    clip.editCold([&](auto& cold) { (fadeIn ? cold.fadeInShape : cold.fadeOutShape) = value; });
    schema::dropExtrasKey(clip.extras, fadeIn ? QStringLiteral("fadeInShape") : QStringLiteral("fadeOutShape"));
}

// ── Video effects (a variant of typed effect structs, a generic object and a raw value) ──

namespace detail {
template <typename Fn>
auto visitEffect(const schema::ClipEffect& effect, Fn&& fn) {
    return std::visit(
        [&](const auto& item) {
            using T = std::decay_t<decltype(item)>;
            if constexpr (std::is_same_v<T, schema::ClipEffectOption0>) {
                return std::visit([&](const auto& inner) { return fn(inner); }, item);
            } else {
                return fn(item);
            }
        },
        effect);
}
}  // namespace detail

// `id` of an effect, as `effect["id"].toString()` read it.
inline QString effectId(const schema::ClipEffect& effect) {
    return detail::visitEffect(effect, [](const auto& item) -> QString {
        if constexpr (std::is_same_v<std::decay_t<decltype(item)>, QJsonValue>) {
            return item.toObject().value(QLatin1StringView("id")).toString();
        } else {
            return item.idOr();
        }
    });
}
// `type` of an effect.
inline QString effectType(const schema::ClipEffect& effect) {
    return detail::visitEffect(effect, [](const auto& item) -> QString {
        if constexpr (std::is_same_v<std::decay_t<decltype(item)>, QJsonValue>) {
            return item.toObject().value(QLatin1StringView("type")).toString();
        } else {
            return item.typeOr();
        }
    });
}
// `enabled` of an effect, false when absent.
inline bool effectEnabled(const schema::ClipEffect& effect) {
    return detail::visitEffect(effect, [](const auto& item) -> bool {
        if constexpr (std::is_same_v<std::decay_t<decltype(item)>, QJsonValue>) {
            return item.toObject().value(QLatin1StringView("enabled")).toBool();
        } else {
            return item.enabledOr(false);
        }
    });
}

// The load-time normalization of `sourceType`, `status` and `versions` on one clip, as
// parseAndNormalizeDocument does it: an absent or invalid value gets its default.
inline void normalizeClipDefaults(TimelineClip& now) {
    using Field = TimelineClip::Field;
    if (!now.has(Field::SourceType) || now.extras.contains(QStringLiteral("sourceType"))) {
        now.extras.remove(QStringLiteral("sourceType"));
        now = now.withSourceType(now.workflowId().has_value() ? schema::TimelineClipSourceType::Generated
                                                             : schema::TimelineClipSourceType::Imported);
    }
    if (!now.has(Field::Status) || now.extras.contains(QStringLiteral("status"))) {
        now.extras.remove(QStringLiteral("status"));
        const bool generated = now.sourceType == schema::TimelineClipSourceType::Imported ||
                               (now.has(Field::MediaType) && now.mediaType == schema::TimelineClipMediaType::Midi) ||
                               now.currentAssetId().has_value();
        now = now.withStatus(generated ? schema::TimelineClipStatus::Generated : schema::TimelineClipStatus::Draft);
    }
    if (!now.has(Field::Versions) || now.extras.contains(QStringLiteral("versions"))) {
        now.extras.remove(QStringLiteral("versions"));
        now = now.withVersions({});
    }
}

}  // namespace nt::edit::chrome
