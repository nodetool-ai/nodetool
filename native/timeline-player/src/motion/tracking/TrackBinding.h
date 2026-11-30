#pragma once

#include "preview/SceneEval.h"
#include <QJsonArray>
#include <algorithm>

namespace nt::motion {
struct TrackOffset {
    double x = 0;
    double y = 0;
    double scale = 1;
    double rotation = 0;
};

// Source samples are immutable. Filtering is computed from the recorded samples,
// never from previously rendered frames, so seeking cannot change the result.
inline QJsonObject sampleTrack(const QJsonArray& samples, double sourceMs) {
    if (samples.isEmpty()) return {};
    if (sourceMs <= samples.first().toObject().value(u"sourceMs").toDouble()) return samples.first().toObject();
    if (sourceMs >= samples.last().toObject().value(u"sourceMs").toDouble()) return samples.last().toObject();
    for (qsizetype i = 1; i < samples.size(); ++i) {
        const auto b = samples[i].toObject();
        const double end = b.value(u"sourceMs").toDouble();
        if (sourceMs > end) continue;
        const auto a = samples[i - 1].toObject();
        const double start = a.value(u"sourceMs").toDouble();
        const double t = end > start ? (sourceMs - start) / (end - start) : 0;
        QJsonObject out{{"sourceMs", sourceMs}};
        for (const auto* key : {"x", "y"}) {
            const auto av = a.value(QLatin1String(key)), bv = b.value(QLatin1String(key));
            if (av.isDouble() && bv.isDouble()) out.insert(QLatin1String(key), av.toDouble() + (bv.toDouble() - av.toDouble()) * t);
            else if (av.isDouble()) out.insert(QLatin1String(key), av);
            else if (bv.isDouble()) out.insert(QLatin1String(key), bv);
        }
        return out;
    }
    return samples.last().toObject();
}

inline QJsonObject sampleSmoothedTrack(const QJsonArray& samples, double sourceMs, double factor) {
    if (factor <= 0 || samples.isEmpty()) return sampleTrack(samples, sourceMs);
    factor = std::min(1.0, factor);
    QJsonArray filtered{samples.first()};
    for (qsizetype i = 1; i < samples.size(); ++i) {
        if (sourceMs <= samples.first().toObject().value(u"sourceMs").toDouble()) break;
        auto current = samples[i].toObject();
        const auto previous = filtered.last().toObject();
        for (const auto* key : {"x", "y"}) {
            const auto a = previous.value(QLatin1String(key)), b = current.value(QLatin1String(key));
            if (a.isDouble() && b.isDouble()) current.insert(QLatin1String(key), a.toDouble() * factor + b.toDouble() * (1 - factor));
            else if (a.isDouble()) current.insert(QLatin1String(key), a);
        }
        filtered.append(current);
        if (current.value(u"sourceMs").toDouble() >= sourceMs) break;
    }
    return sampleTrack(filtered, sourceMs);
}

// The binding fields as they read: the typed member when it decoded, else its
// `extras` value (a binding that failed to decode lives in the clip's extras).
struct BindingFields {
    QJsonValue trackId;
    QString mode;
    double smoothing = 0;
    double offsetX = 0;
    double offsetY = 0;
    double scale = 1;
    double rotationOffset = 0;
};

inline BindingFields bindingFields(const schema::TimelineClip& node) {
    BindingFields out;
    if (!node.trackBinding()) {
        const QJsonObject b = node.extras.value(u"trackBinding").toObject();
        const QJsonObject offset = b.value(u"offset").toObject();
        return {b.value(u"trackId"), b.value(u"mode").toString(), b.value(u"smoothing").toDouble(),
                offset.value(u"x").toDouble(), offset.value(u"y").toDouble(), b.value(u"scale").toDouble(1),
                b.value(u"rotationOffset").toDouble()};
    }
    const auto& b = node.trackBinding()->get();
    out.trackId = b.has(schema::TrackBinding::Field::TrackId) ? QJsonValue(b.trackId) : b.extras.value(u"trackId");
    out.mode = b.modeOr();
    out.smoothing = b.smoothing ? *b.smoothing : b.extras.value(u"smoothing").toDouble();
    if (b.offset) {
        out.offsetX = b.offset->get().xOr();
        out.offsetY = b.offset->get().yOr();
    } else {
        const QJsonObject offset = b.extras.value(u"offset").toObject();
        out.offsetX = offset.value(u"x").toDouble();
        out.offsetY = offset.value(u"y").toDouble();
    }
    out.scale = b.scale ? *b.scale : b.extras.value(u"scale").toDouble(1);
    out.rotationOffset = b.rotationOffset ? *b.rotationOffset : b.extras.value(u"rotationOffset").toDouble();
    return out;
}

inline QJsonValue ownerAssetId(const schema::TimelineClip& node) {
    return node.currentAssetId() ? QJsonValue(*node.currentAssetId()) : node.extras.value(u"currentAssetId");
}

inline std::optional<TrackOffset> resolveTrackBinding(
    const Clip& clip, const QJsonArray& tracks,
    const std::unordered_map<std::string, const Clip*>& owners,
    double steppedTimeMs, double width, double height) {
    const auto binding = bindingFields(clip.node.get());
    const auto& mode = binding.mode;
    if (mode != u"position" && mode != u"position_scale") return {};
    for (const auto& value : tracks) {
        const auto track = value.toObject();
        if (track.value(u"id") != binding.trackId) continue;
        if (track.value(u"status").toString() != u"ready") return {};
        const auto owner = owners.find(track.value(u"clipId").toString().toStdString());
        if (owner == owners.end() || track.value(u"sourceAssetId") != ownerAssetId(owner->second->node.get())) return {};
        const double sourceMs = clipSourceMsAt(*owner->second, steppedTimeMs);
        const auto sample = sampleSmoothedTrack(track.value(u"samples").toArray(), sourceMs, binding.smoothing);
        if (!sample.value(u"x").isDouble() || !sample.value(u"y").isDouble()) return {};
        return TrackOffset{(sample.value(u"x").toDouble() - 0.5) * width + binding.offsetX,
                           (sample.value(u"y").toDouble() - 0.5) * height + binding.offsetY,
                           mode == u"position_scale" ? binding.scale : 1,
                           binding.rotationOffset};
    }
    return {};
}
} // namespace nt::motion
