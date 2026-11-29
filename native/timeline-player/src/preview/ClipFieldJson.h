#pragma once

// The JSON form of one typed clip or document field, for the preview code whose
// parsers still take QJsonObject or QJsonArray (scene, motion, reframe). Each
// read is the old `raw.value(key).toObject()` or `.toArray()`: the typed field
// when it decoded, else its `extras` value. Only the one field is encoded.

#include "model/TimelineTypes.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>

#include <optional>

namespace nt::preview {

// `object.value(key).toObject()` for a typed sub-object field.
template <typename T>
QJsonObject fieldObject(const std::optional<schema::Box<T>>& field, const QJsonObject& extras, QStringView key) {
    return field ? field->get().toJson() : extras.value(key).toObject();
}

// True when the key was present in the document (decoded or kept in extras).
template <typename F>
bool fieldPresent(const F& field, const QJsonObject& extras, QStringView key) {
    return field.has_value() || extras.contains(key);
}

// True when `object.value(key).isObject()`.
template <typename T>
bool fieldIsObject(const std::optional<schema::Box<T>>& field, const QJsonObject& extras, QStringView key) {
    return field.has_value() || extras.value(key).isObject();
}

inline QJsonArray animationsJson(const schema::TimelineClip& node) {
    if (!node.animations) { return node.extras.value(u"animations").toArray(); }
    QJsonArray out;
    for (const auto& item : *node.animations) { out.append(item.toJson()); }
    return out;
}

inline QJsonArray effectsJson(const schema::TimelineClip& node) {
    if (!node.effects) { return node.extras.value(u"effects").toArray(); }
    QJsonArray out;
    for (const auto& item : *node.effects) { out.append(schema::toJson_ClipEffect(item)); }
    return out;
}

inline QJsonArray animationLinksJson(const schema::TimelineClip& node) {
    if (!node.animationLinks) { return node.extras.value(u"animationLinks").toArray(); }
    QJsonArray out;
    for (const auto& item : *node.animationLinks) { out.append(schema::toJson_TimelineClipAnimationLinksItem(item)); }
    return out;
}

inline QJsonArray mediaTracksJson(const schema::Document& document) {
    if (!document.mediaTracks) { return document.extras.value(u"mediaTracks").toArray(); }
    QJsonArray out;
    for (const auto& item : *document.mediaTracks) { out.append(item.toJson()); }
    return out;
}

inline QJsonObject transitionInJson(const schema::TimelineClip& n) {
    return n.transitionIn ? schema::toJson_ClipTransition(n.transitionIn->get()).toObject() : n.extras.value(u"transitionIn").toObject();
}
inline QJsonObject cropJson(const schema::TimelineClip& n) { return fieldObject(n.crop, n.extras, u"crop"); }
inline QJsonObject textStyleJson(const schema::TimelineClip& n) { return fieldObject(n.textStyle, n.extras, u"textStyle"); }
inline QJsonObject shapeStyleJson(const schema::TimelineClip& n) { return fieldObject(n.shapeStyle, n.extras, u"shapeStyle"); }
inline QJsonObject captionJson(const schema::TimelineClip& n) { return fieldObject(n.caption, n.extras, u"caption"); }
inline QJsonObject layoutJson(const schema::TimelineClip& n) { return fieldObject(n.layout, n.extras, u"layout"); }
inline QJsonObject maskJson(const schema::TimelineClip& n) { return fieldObject(n.mask, n.extras, u"mask"); }
inline QJsonObject matteJson(const schema::TimelineClip& n) { return fieldObject(n.matte, n.extras, u"matte"); }
inline QJsonObject generatedMatteJson(const schema::TimelineClip& n) { return fieldObject(n.generatedMatte, n.extras, u"generatedMatte"); }
inline QJsonObject reframeJson(const schema::TimelineClip& n) { return fieldObject(n.reframe, n.extras, u"reframe"); }
inline QJsonObject steppedTimeJson(const schema::TimelineClip& n) { return fieldObject(n.steppedTime, n.extras, u"steppedTime"); }
inline QJsonObject tempoJson(const schema::Document& d) { return fieldObject(d.tempo, d.extras, u"tempo"); }

// A clip-shaped object that holds only `motionBlur`, for `motion::layerShutterTime`.
inline QJsonObject motionBlurHolder(const schema::TimelineClip& n) {
    if (n.motionBlur) { return QJsonObject{{"motionBlur", n.motionBlur->get().toJson()}}; }
    return n.extras.contains(u"motionBlur") ? QJsonObject{{"motionBlur", n.extras.value(u"motionBlur")}} : QJsonObject{};
}

// A clip-shaped object with the keys `reframe` and `currentAssetId` that
// `nt::reframe::renderableReframe` reads. A missing key stays missing.
inline QJsonObject reframeView(const schema::TimelineClip& n) {
    QJsonObject view;
    if (n.reframe) { view.insert(QStringLiteral("reframe"), n.reframe->get().toJson()); }
    else if (n.extras.contains(u"reframe")) { view.insert(QStringLiteral("reframe"), n.extras.value(u"reframe")); }
    if (n.currentAssetId) { view.insert(QStringLiteral("currentAssetId"), *n.currentAssetId); }
    else if (n.extras.contains(u"currentAssetId")) { view.insert(QStringLiteral("currentAssetId"), n.extras.value(u"currentAssetId")); }
    return view;
}

inline QJsonArray trackEffectsJson(const schema::TimelineTrack& node) {
    if (!node.effects) { return node.extras.value(u"effects").toArray(); }
    QJsonArray out;
    for (const auto& item : *node.effects) { out.append(schema::toJson_TrackEffect(item)); }
    return out;
}

// Writes the clip's `effects` from a JSON array into the typed node.
inline void setEffectsJson(Clip& clip, const QJsonArray& effects) {
    schema::List<schema::ClipEffect> list;
    for (const auto& value : effects) { list = list.push_back(schema::fromJson_ClipEffect(value)); }
    auto node = clip.node.get();
    node.effects = std::move(list);
    node.extras.remove(QStringLiteral("effects"));
    clip.node = schema::Box<schema::TimelineClip>(std::move(node));
}

// Writes the clip's `mask` from a JSON object into the typed node.
inline void setMaskJson(Clip& clip, const QJsonObject& mask) {
    auto node = clip.node.get();
    node.mask = schema::Box<schema::ClipMask>(schema::ClipMask::fromJson(mask));
    node.extras.remove(QStringLiteral("mask"));
    clip.node = schema::Box<schema::TimelineClip>(std::move(node));
}

// A clip-shaped object that holds only `transform`, for `nt::gizmo::transformOf`.
inline QJsonObject transformHolder(const schema::TimelineClip& n) {
    if (n.transform) { return QJsonObject{{"transform", n.transform->get().toJson()}}; }
    return n.extras.contains(u"transform") ? QJsonObject{{"transform", n.extras.value(u"transform")}} : QJsonObject{};
}

// `layout.display == "flex"` of a clip.
inline bool layoutIsFlex(const schema::TimelineClip& n) {
    if (n.layout) { return n.layout->get().display == u"flex"; }
    return n.extras.value(u"layout").toObject().value(u"display").toString() == u"flex";
}

struct MatteFields { QString mode; bool invert = false; };
// `matte.mode` and `matte.invert` of a clip.
inline MatteFields matteFields(const schema::TimelineClip& n) {
    if (n.matte) { return {n.matte->get().mode, n.matte->get().invert.value_or(false)}; }
    const auto matte = n.extras.value(u"matte").toObject();
    return {matte.value(u"mode").toString(), matte.value(u"invert").toBool()};
}

struct CropEdges { bool present = false; double left = 0, right = 0, top = 0, bottom = 0; };
// `crop.left/right/top/bottom` of a clip. `present` is false for a missing or empty crop.
inline CropEdges cropEdges(const schema::TimelineClip& n) {
    if (n.crop) {
        const auto& c = n.crop->get();
        return {true, c.left, c.right, c.top, c.bottom};
    }
    const auto c = n.extras.value(u"crop").toObject();
    return {!c.isEmpty(), c.value(u"left").toDouble(), c.value(u"right").toDouble(), c.value(u"top").toDouble(), c.value(u"bottom").toDouble()};
}

struct GeneratedMatteFields { bool present = false; QString mediaPath; QString status; bool invert = false; double featherPx = 0; double strength = 1; };
// `generatedMatte.mediaPath` (a key the schema does not name) and `generatedMatte.status` (default "ready").
inline GeneratedMatteFields generatedMatteFields(const schema::TimelineClip& n) {
    if (n.generatedMatte) {
        const auto& m = n.generatedMatte->get();
        return {true, m.extras.value(u"mediaPath").toString(),
                m.status ? schema::toJsonString(*m.status) : m.extras.value(u"status").toString(QStringLiteral("ready")),
                m.invert ? *m.invert : m.extras.value(u"invert").toBool(),
                m.featherPx ? *m.featherPx : m.extras.value(u"featherPx").toDouble(),
                m.strength ? *m.strength : m.extras.value(u"strength").toDouble(1)};
    }
    const auto m = n.extras.value(u"generatedMatte").toObject();
    return {!m.isEmpty(), m.value(u"mediaPath").toString(), m.value(u"status").toString(QStringLiteral("ready")),
            m.value(u"invert").toBool(), m.value(u"featherPx").toDouble(), m.value(u"strength").toDouble(1)};
}

// `reframe.trackId` of a clip.
inline QString reframeTrackId(const schema::TimelineClip& n) {
    if (n.reframe) { return n.reframe->get().trackIdOr(); }
    return n.extras.value(u"reframe").toObject().value(u"trackId").toString();
}

// The media track with this id as JSON, for the reframe functions that take a JSON track. Empty when absent.
inline QJsonObject mediaTrackJson(const schema::Document& document, const QString& id) {
    if (document.mediaTracks) {
        for (const auto& item : *document.mediaTracks) {
            if (item.id == id) { return item.toJson(); }
        }
        return {};
    }
    for (const auto& value : document.extras.value(u"mediaTracks").toArray()) {
        if (value.toObject().value(u"id").toString() == id) { return value.toObject(); }
    }
    return {};
}

// Test fixtures: build or change a scratch clip or track from JSON keys.
inline void setClipJson(Clip& clip, const QJsonObject& json) { clip.node = schema::Box<schema::TimelineClip>(schema::TimelineClip::fromJson(json)); }
inline void setClipField(Clip& clip, const QString& key, const QJsonValue& value) {
    auto json = clip.node.get().toJson();
    json.insert(key, value);
    setClipJson(clip, json);
}
inline void removeClipField(Clip& clip, const QString& key) {
    auto json = clip.node.get().toJson();
    json.remove(key);
    setClipJson(clip, json);
}
inline void setTrackJson(Track& track, const QJsonObject& json) { track.node = schema::Box<schema::TimelineTrack>(schema::TimelineTrack::fromJson(json)); }
inline void setTrackField(Track& track, const QString& key, const QJsonValue& value) {
    auto json = track.node.get().toJson();
    json.insert(key, value);
    setTrackJson(track, json);
}

// The whole clip as JSON, for a function that reads many keys of it.
inline QJsonObject clipJson(const Clip& clip) { return clip.node.get().toJson(); }

// Replaces the typed node of a scratch clip with an edited copy.
template <typename Fn>
void editClipNode(Clip& clip, Fn&& edit) {
    auto node = clip.node.get();
    edit(node);
    clip.node = schema::Box<schema::TimelineClip>(std::move(node));
}

}  // namespace nt::preview
