#include "app/EditRegistry.h"
#include "edit/ClipChromeEdits.h"
#include "edit/TypedEdits.h"
#include <QJsonArray>
#include <QSet>
#include <algorithm>
#include <cmath>

namespace {
QString parseShape(const QJsonValue& value) {
    const auto shape = value.toString();
    return shape == "sCurve" || shape == "plus3dB" || shape == "minus3dB" ? shape : QStringLiteral("linear");
}
// setClipAudio and setClipFadeGrip. `grip` caps a fade by the clip length minus the other fade.
// Refusals (a bad field or value, a locked clip or track) return no root, as the JSON edit returned its input.
nt::app::EditResult editClipAudio(const nt::schema::Root& root, const QJsonObject& payload, bool grip) {
    using namespace nt::edit::chrome;
    const auto field = payload.value("field").toString();
    const auto input = payload.value("value");
    const bool shape = field == "fadeInShape" || field == "fadeOutShape";
    if (!shape && field != "volumeDb" && field != "fadeInMs" && field != "fadeOutMs") { return {}; }
    if (!shape && (!input.isDouble() || !std::isfinite(input.toDouble()))) { return {}; }
    const auto id = payload.value("clipId").toString();
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        const auto& clip = root->clips[i].get();
        if (clip.idOr() != id || !isSounding(clip)) { continue; }
        // A locked clip or a clip on a locked track keeps its levels and fades.
        if (clipOrTrackLocked(root, clip)) { return {}; }
        auto next = clip;
        if (shape) {
            const auto parsed = nt::schema::fromJsonString_ClipFadeShapeEnum(parseShape(input));
            setClipFadeShape(next, field == "fadeInShape", parsed.value_or(nt::schema::ClipFadeShapeEnum::Linear));
        } else if (field == "volumeDb") {
            setClipVolumeDb(next, input.toDouble());
        } else {
            const bool fadeIn = field == "fadeInMs";
            const double other = fadeIn ? clip.fadeOutMsOr(0) : clip.fadeInMsOr(0);
            const double maximum = grip ? clip.durationMsOr(0) - std::max(0.0, other) : std::floor(clip.durationMsOr(0) / 2);
            setClipFadeMs(next, fadeIn, std::clamp(input.toDouble(), 0.0, std::max(0.0, maximum)));
        }
        return {replaceClipRow(root, i, std::move(next)), {}};
    }
    return {};
}
nt::app::EditResult setClipsGain(const nt::schema::Root& root, const QJsonObject& payload) {
    using namespace nt::edit::chrome;
    const auto db = payload.value("db");
    if (!db.isDouble() || !std::isfinite(db.toDouble())) { return {}; }
    const auto mode = payload.value("mode").toString();
    if (mode != "set" && mode != "adjust") { return {}; }
    QSet<QString> selected;
    for (const auto& id : payload.value("selectedIds").toArray()) { selected.insert(id.toString()); }
    QSet<QString> lockedTracks;
    for (const auto& track : root->tracks) {
        if (track->lockedOr()) { lockedTracks.insert(track->idOr()); }
    }
    nt::edit::DocIndex index(root);
    nt::edit::ClipChanges changes(index);
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        const auto& clip = root->clips[i].get();
        if (!selected.contains(clip.idOr()) || !isSounding(clip) || clip.lockedOr() || lockedTracks.contains(clip.trackIdOr())) { continue; }
        const auto previous = clip.volumeDbOr(0);
        const auto next = std::clamp(mode == "set" ? db.toDouble() : previous + db.toDouble(), -120.0, 24.0);
        if (previous != next) {
            auto changed = clip;
            setClipVolumeDb(changed, next);
            changes.set(i, std::move(changed));
        }
    }
    return {changes.commit(), {}};
}
[[maybe_unused]] const bool registeredGain = nt::app::registerEdit("setClipsGain", setClipsGain);
[[maybe_unused]] const bool registered = nt::app::registerEdit("setClipAudio",
    [](const nt::schema::Root& root, const QJsonObject& payload) { return editClipAudio(root, payload, false); });
[[maybe_unused]] const bool registeredGrip = nt::app::registerEdit("setClipFadeGrip",
    [](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        const auto field = payload.value("field").toString();
        return field == "fadeInMs" || field == "fadeOutMs" ? editClipAudio(root, payload, true) : nt::app::EditResult{};
    });
}
