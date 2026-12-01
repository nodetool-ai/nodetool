#include "TransitionHandle.h"
#include "edit/TypedEdits.h"
#include <algorithm>
#include <cmath>

namespace nt::edit::transitions {
namespace {
constexpr double epsilonMs = 1e-6;
using nt::schema::TimelineClip;

bool isVideoOrAudio(const TimelineClip& clip) {
    return clip.has(TimelineClip::Field::MediaType) && (clip.mediaType == nt::schema::TimelineClipMediaType::Video
                                                        || clip.mediaType == nt::schema::TimelineClipMediaType::Audio);
}
// The length of the current version's media, when the clip records it.
std::optional<double> sourceDuration(const TimelineClip& clip) {
    if (!isVideoOrAudio(clip)) { return {}; }
    const auto& asset = clip.currentAssetId();
    if (!asset || asset->isEmpty()) { return {}; }
    for (const auto& version : clip.versions()) {
        if (!version.has(nt::schema::ClipVersion::Field::AssetId) || version.assetId != *asset) { continue; }
        if (version.durationMs && std::isfinite(*version.durationMs) && *version.durationMs > 0) { return *version.durationMs; }
    }
    return {};
}
}  // namespace

std::optional<TimelineClip> extendHandle(const TimelineClip& clip, double missingMs, std::optional<double> sourceCapMs) {
    // A hold shows one source frame, so it grows without moving its source window.
    const bool hold = isHoldRemap(clip);
    if (!hold && hasTimeRemap(clip)) { return {}; }
    const double rate = sourceRate(clip);
    const double in = clipInPointMs(clip);
    const double out = clipOutPointMs(clip);
    const double duration = clip.durationMsOr(0) + missingMs;
    double nextOut = hold ? out : out + missingMs * rate;
    auto limit = hold ? std::nullopt : sourceDuration(clip);
    if (!hold && !limit && isVideoOrAudio(clip) && sourceCapMs && std::isfinite(*sourceCapMs) && *sourceCapMs > 0) {
        limit = sourceCapMs;
    }
    if (limit && nextOut > *limit && nextOut - *limit <= epsilonMs) { nextOut = *limit; }
    if (duration <= 0 || (!hold && in < 0) || clip.startMsOr(0) < 0 || (limit && nextOut > *limit)) { return {}; }
    auto next = clip.withStartMs(clip.startMsOr(0)).withDurationMs(duration);
    if (!hold) {
        next.inPointMs = in;
        next.outPointMs = nextOut;
        nt::schema::dropExtrasKey(next.extras, QStringLiteral("inPointMs"));
        nt::schema::dropExtrasKey(next.extras, QStringLiteral("outPointMs"));
    }
    if (clip.animations) {
        nt::schema::List<nt::schema::ClipAnimation> animations;
        for (const auto& animation : *clip.animations) {
            animations = animations.push_back(isSourceAnchoredClipAnimation(animation)
                                                  ? sliceSourceClipAnimation(animation, in, nextOut, duration)
                                                  : animation);
        }
        next.animations = std::move(animations);
    }
    return next;
}
}
