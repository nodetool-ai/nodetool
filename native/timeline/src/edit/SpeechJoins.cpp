#include "edit/SpeechJoins.h"

#include "edit/ClipChromeEdits.h"

#include <QJsonArray>

#include <algorithm>
#include <cmath>

namespace nt::edit {
namespace {
// Within this many ms an edge is at the join.
constexpr double kTouchMs = 1;
}  // namespace

JoinFade joinFadeOf(const QJsonObject& payload) {
    JoinFade fade;
    const double ms = payload.value("joinFadeMs").toDouble(0);
    if (std::isfinite(ms) && ms > 0) { fade.ms = ms; }
    for (const auto& id : payload.value("joinFadeTrackIds").toArray()) {
        if (id.isString() && !id.toString().isEmpty()) { fade.trackIds.insert(id.toString()); }
    }
    return fade;
}

void insertJoinFade(QJsonObject& payload, const JoinFade& fade) {
    if (!fade.active()) { return; }
    QJsonArray tracks;
    for (const auto& id : fade.trackIds) { tracks.append(id); }
    payload.insert("joinFadeMs", fade.ms);
    payload.insert("joinFadeTrackIds", tracks);
}

schema::Document fadeSpeechJoins(schema::Document doc, const JoinFade& fade, double headEndMs, double tailStartMs) {
    if (!fade.active()) { return doc; }
    auto clips = doc.clips;
    bool changed = false;
    for (std::size_t i = 0; i < clips.size(); ++i) {
        const auto& clip = clips[i].get();
        if (clip.mediaTypeOr() != u"audio" || clip.lockedOr() || !fade.trackIds.contains(clip.trackIdOr())) { continue; }
        const double start = clip.startMsOr();
        const double length = clip.durationMsOr();
        const double ms = std::floor(std::min(fade.ms, length / 2));
        if (!(ms > 0)) { continue; }
        auto next = clip;
        const bool head = std::abs(start + length - headEndMs) <= kTouchMs && !(clip.fadeOutMsOr() > 0);
        const bool tail = std::abs(start - tailStartMs) <= kTouchMs && !(clip.fadeInMsOr() > 0);
        if (head) {
            chrome::setClipFadeMs(next, false, ms);
            chrome::setClipFadeShape(next, false, schema::ClipFadeShapeEnum::Plus3dB);
        }
        if (tail) {
            chrome::setClipFadeMs(next, true, ms);
            chrome::setClipFadeShape(next, true, schema::ClipFadeShapeEnum::Plus3dB);
        }
        if (head || tail) {
            clips = clips.set(i, schema::Box<schema::TimelineClip>(std::move(next)));
            changed = true;
        }
    }
    return changed ? doc.withClips(std::move(clips)) : doc;
}

}  // namespace nt::edit
