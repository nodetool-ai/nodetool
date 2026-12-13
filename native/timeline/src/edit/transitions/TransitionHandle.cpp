#include "TransitionHandle.h"
#include "edit/TypedEdits.h"
#include <algorithm>
#include <cmath>

namespace nt::edit::transitions {
namespace {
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
    // The web grows the predecessor with trimClip (transitionAtCut.ts growPredecessor), so keys,
    // paramCurves and loops follow the same rules as an end trim. A hold keeps its source window.
    auto limit = isHoldRemap(clip) ? std::nullopt : sourceDuration(clip);
    if (!isHoldRemap(clip) && !limit && isVideoOrAudio(clip) && sourceCapMs && std::isfinite(*sourceCapMs) && *sourceCapMs > 0) {
        limit = sourceCapMs;
    }
    try {
        return trimClip(clip, QStringLiteral("end"), missingMs, limit);
    } catch (const OpError&) {
        return {};
    }
}
}
