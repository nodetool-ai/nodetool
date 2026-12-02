#include "audio/NodeJson.h"
#include "preview/ScenePlaybackHooks.h"
#include "preview/layers/SceneHooks.h"
#include <algorithm>

namespace nt::automation {
namespace {
std::optional<QJsonObject> clipAutomationAnimation(const Track& track, const Clip& clip) {
    if (track.node.get().automationModeOr() == "off" || (track.type != TrackType::Video && track.type != TrackType::Overlay) ||
        clip.mediaType == MediaType::Group || clip.mediaType == MediaType::Audio ||
        clip.mediaType == MediaType::Midi || clip.durationMs <= 0) {
        return {};
    }
    QJsonArray curves;
    for (const auto& lane : nt::audio::nodejson::automationLanes(track.node.get())) {
        const auto target = nt::audio::nodejson::laneTarget(lane);
        const auto& points = lane.points;
        if (target.kind != u"clip" || !nt::audio::nodejson::laneEnabled(lane) || points.empty()) {
            continue;
        }
        const auto lowerBound = [&](double timeMs) {
            std::size_t lo = 0, hi = points.size();
            while (lo < hi) {
                const std::size_t mid = lo + (hi - lo) / 2;
                if (points[mid].timeMsOr() < timeMs) { lo = mid + 1; } else { hi = mid; }
            }
            return static_cast<qsizetype>(lo);
        };
        const auto first = std::max(qsizetype{0}, lowerBound(clip.startMs) - 1);
        const auto last = std::min(static_cast<qsizetype>(points.size()) - 1, lowerBound(clip.endMs()));
        // Keep crossing segments intact so easing uses the original document-time span.
        QJsonArray keyframes;
        for (auto i = first; i <= last; ++i) {
            const auto& point = points[static_cast<std::size_t>(i)];
            const double time = point.timeMsOr();
            QJsonObject keyframe{{"t", (time - clip.startMs) / clip.durationMs}, {"value", point.valueOr()}};
            if (point.easing.has_value() || point.extras.contains(u"easing")) {
                keyframe.insert(QStringLiteral("easing"), point.easingOr());
            }
            keyframes.append(keyframe);
        }
        QJsonObject curve{{"keyframes", keyframes}};
        if (target.property) { curve.insert(QStringLiteral("property"), *target.property); }
        curves.append(curve);
    }
    if (curves.empty()) { return {}; }
    return QJsonObject{{"id", QStringLiteral("automation:") + QString::fromStdString(track.id)},
        {"role", "emphasis"}, {"preset", "custom"}, {"durationMs", clip.durationMs},
        {"delayMs", 0}, {"enabled", true}, {"params", QJsonObject{{"trackAutomation", true}}},
        {"custom", QJsonObject{{"curves", curves}}}};
}
}
SceneHookToken registerPictureAutomation() {
    return registerClipAnimationProvider(clipAutomationAnimation);
}

bool hasPictureAutomation() {
    return std::ranges::any_of(sceneHooks().clipAnimations, [](const ClipAnimationProvider& provider) {
        const auto callback = provider.target<decltype(&clipAutomationAnimation)>();
        return callback && *callback == &clipAutomationAnimation;
    });
}
}
