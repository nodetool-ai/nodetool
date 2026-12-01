#pragma once

// The one home of the production typed reads of document fields and of the
// JSON adapters for code that still takes JSON (typed-document.md step 3.4).
// A field that failed its decode is in the `extras` of its object (D2), so
// each read falls back to `extras` exactly as `QJsonObject::value(key)` saw it.

#include "model/TimelineTypes.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

#include <optional>

namespace nt::doc {

// A clip node decoded from JSON input (an asset, a candidate, a test).
inline schema::Box<schema::TimelineClip> clipNode(const QJsonObject& json) {
    return schema::Box<schema::TimelineClip>(schema::TimelineClip::fromJson(json));
}

// `clip.value("generatedMatte").toObject().value("assetId").toString()`
inline QString generatedMatteAssetId(const schema::TimelineClip& clip) {
    if (clip.generatedMatte()) {
        const auto& matte = clip.generatedMatte()->get();
        return matte.has(schema::ClipGeneratedMatte::Field::AssetId) ? matte.assetId
                                                                    : matte.extras.value(u"assetId").toString();
    }
    return clip.extras.value(u"generatedMatte").toObject().value(u"assetId").toString();
}

// `document.value("tempo").toObject().value(key).toDouble(fallback)` for
// the tempo field `field`, whose JSON key is `key`.
inline double tempoNumber(const schema::Document& document, schema::TimelineTempo::Field field, QStringView key,
                          double fallback) {
    if (document.tempo()) {
        const auto& tempo = document.tempo()->get();
        if (tempo.has(field)) { return field == schema::TimelineTempo::Field::Bpm ? tempo.bpm : tempo.offsetMs; }
        return tempo.extras.value(key).toDouble(fallback);
    }
    return document.extras.value(u"tempo").toObject().value(key).toDouble(fallback);
}
inline double tempoBpm(const schema::Document& document) {
    return tempoNumber(document, schema::TimelineTempo::Field::Bpm, u"bpm", 120);
}
inline double tempoOffsetMs(const schema::Document& document) {
    return tempoNumber(document, schema::TimelineTempo::Field::OffsetMs, u"offsetMs", 0);
}

// The clip JSON for a JSON-taking function.
inline QJsonObject clipJson(const Clip& clip) { return clip.node.get().toJson(); }
// The track JSON for a JSON-taking function.
inline QJsonObject trackJson(const Track& track) { return track.node.get().toJson(); }
// The document JSON for a JSON-taking function.
inline QJsonObject documentJson(const Timeline& timeline) { return timeline.document().toJson(); }

// The clips of the document as a JSON array.
inline QJsonArray clipsJson(const Timeline& timeline) {
    const auto& document = timeline.document();
    if (!document.has(schema::Document::Field::Clips)) { return document.extras.value(u"clips").toArray(); }
    QJsonArray out;
    for (const auto& clip : document.clips) { out.append(clip.get().toJson()); }
    return out;
}

// The tracks of the document as a JSON array: `document.value("tracks").toArray()`.
inline QJsonArray tracksJson(const schema::Document& document) {
    if (!document.has(schema::Document::Field::Tracks)) { return document.extras.value(u"tracks").toArray(); }
    QJsonArray out;
    for (const auto& track : document.tracks) { out.append(track.get().toJson()); }
    return out;
}

// `document.value("master").toObject()`
inline QJsonObject masterJson(const schema::Document& document) {
    return document.master ? document.master->get().toJson() : document.extras.value(u"master").toObject();
}

// `document.value("tempo")`
inline QJsonValue tempoJson(const schema::Document& document) {
    return document.tempo() ? QJsonValue(document.tempo()->get().toJson()) : document.extras.value(u"tempo");
}

// The step pattern of a clip as a JSON object, empty when the clip has none.
inline QJsonObject patternJson(const schema::TimelineClip& clip) {
    if (clip.pattern()) { return clip.pattern()->get().toJson(); }
    return clip.extras.value(u"pattern").toObject();
}

// The document JSON, encoded on the first use. One per function, so a loop
// over clips encodes once.
// Thread affinity: the thread that constructs it. It is a local of one
// function and is never shared, so `get()` needs no lock.
class LazyDocumentJson {
public:
    explicit LazyDocumentJson(const Timeline& timeline) : timeline_(timeline) {}
    const QJsonObject& get() {
        if (!json_) { json_ = documentJson(timeline_); }
        return *json_;
    }

private:
    const Timeline& timeline_;
    std::optional<QJsonObject> json_;
};

}  // namespace nt::doc
