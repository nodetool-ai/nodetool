#pragma once

// Typed reads of document fields with the result of the former JSON read
// (typed-document.md step 3.4). A field that failed its decode is in the
// `extras` of its object (D2), so each read falls back to `extras` exactly as
// `QJsonObject::value(key)` saw it.

#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QString>

namespace nt::doc {

// A clip node decoded from JSON input (an asset, a candidate, a test).
inline schema::Box<schema::TimelineClip> clipNode(const QJsonObject& json) {
    return schema::Box<schema::TimelineClip>(schema::TimelineClip::fromJson(json));
}

// `clip.value("generatedMatte").toObject().value("assetId").toString()`
inline QString generatedMatteAssetId(const schema::TimelineClip& clip) {
    if (clip.generatedMatte) {
        const auto& matte = clip.generatedMatte->get();
        return matte.omittedFields_.test(0) ? matte.extras.value(u"assetId").toString() : matte.assetId;
    }
    return clip.extras.value(u"generatedMatte").toObject().value(u"assetId").toString();
}

// `document.value("tempo").toObject().value(key).toDouble(fallback)` for
// "bpm" (bit 0) and "offsetMs" (bit 1).
inline double tempoNumber(const schema::Document& document, std::size_t bit, QStringView key, double fallback) {
    if (document.tempo) {
        const auto& tempo = document.tempo->get();
        if (!tempo.omittedFields_.test(bit)) { return bit == 0 ? tempo.bpm : tempo.offsetMs; }
        return tempo.extras.value(key).toDouble(fallback);
    }
    return document.extras.value(u"tempo").toObject().value(key).toDouble(fallback);
}
inline double tempoBpm(const schema::Document& document) { return tempoNumber(document, 0, u"bpm", 120); }
inline double tempoOffsetMs(const schema::Document& document) { return tempoNumber(document, 1, u"offsetMs", 0); }

}  // namespace nt::doc
