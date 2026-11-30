#include "app/EditRegistry.h"
#include "edit/EditActions.h"
#include "edit/TimingEdits.h"
#include <QJsonArray>
#include <QUuid>
#include <algorithm>
#include <cmath>

namespace {
using namespace nt::edit;
QStringList ids(const QJsonObject& payload) {
    QStringList out;
    for (const auto& id : payload.value("selectedIds").toArray()) {
        out.append(id.toString());
    }
    if (out.isEmpty() && payload.contains("clipId")) {
        out.append(payload.value("clipId").toString());
    }
    return out;
}
EditDoc document(const QJsonObject& raw) {
    EditDoc doc;
    for (const auto& clip : raw.value("clips").toArray()) {
        doc.clips.push_back(clip.toObject());
    }
    for (const auto& value : raw.value("tracks").toArray()) {
        const auto track = value.toObject();
        doc.tracks.push_back(
            {track.value("id").toString(), track.value("type").toString(), track.value("locked").toBool()});
    }
    for (const auto& value : raw.value("mediaTracks").toArray()) {
        doc.clipsWithMediaTracks.insert(value.toObject().value("clipId").toString());
    }
    return doc;
}
QJsonObject clipEdit(const QString& name, QJsonObject raw, const QJsonObject& p) {
    auto doc = document(raw);
    doc.bpm = raw.value("tempo").toObject().value("bpm").toDouble(120);
    doc.splitCrossing = p.value("crossing").toString(QStringLiteral("shorten"));
    const auto id = p.value("clipId").toString();
    const auto selected = ids(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    auto clips = doc.clips;
    if (name == "splitClipAtTime") {
        clips = splitClipAtTime(doc, id, p.value("atMs").toDouble());
    } else if (name == "splitSelectedAtPlayhead") {
        clips = splitSelectedAtPlayhead(doc, p.value("timeMs").toDouble(), selected).clips;
    } else if (name == "deleteSelected") {
        clips = deleteSelected(doc, selectedSet);
    } else if (name == "rippleDeleteSelected") {
        clips = rippleDeleteSelected(doc, selectedSet);
    } else if (name == "resolveDropAction") {
        clips = resolveDropAction(doc, selectedSet, p.value("mode").toString());
    }
    QJsonArray result;
    for (const auto& clip : clips) {
        result.append(clip);
    }
    raw.insert("clips", result);
    return raw;
}

const bool registered = [] {
    for (const auto& name : QStringList{
             "splitClipAtTime", "splitSelectedAtPlayhead", "deleteSelected", "rippleDeleteSelected", "resolveDropAction"}) {
        nt::app::registerEdit(name, nt::app::BuiltinClipEdit{name, &clipEdit, nullptr});
    }
    // The trim and timing edits run on the typed rows (TimingEdits.h).
    for (const auto& name : QStringList{
             "moveClip", "moveSelectedClips", "nudge", "trimClipStart", "trimClipEnd", "rippleTrimClipStart",
             "rippleTrimClipEnd", "rollClipEdge", "rateStretchClip", "slideClip", "slipClip"}) {
        nt::app::registerEdit(name, nt::app::BuiltinClipEdit{name, nullptr, &nt::edit::timing::builtinEdit});
    }
    nt::app::registerEdit("addMarker", nt::app::TypedEdit([](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        if (!root) { return {}; }
        QJsonObject markerJson = payload;
        if (!markerJson.contains(u"id")) {
            markerJson.insert(QStringLiteral("id"), QUuid::createUuid().toString(QUuid::Id128));
        }
        markerJson.insert(QStringLiteral("timeMs"), std::max(0.0, std::round(payload.value(u"timeMs").toDouble())));
        const auto mk = nt::schema::TimelineMarker::fromJson(markerJson);
        return {nt::app::updateRoot(root, [&mk](nt::schema::Document doc) {
            return doc.withMarkers(doc.markers.push_back(mk));
        }), {}};
    }));
    nt::app::registerEdit("deleteMarker", nt::app::TypedEdit([](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        if (!root) { return {}; }
        const QString id = payload.value(u"id").toString();
        for (std::size_t i = 0; i < root->markers.size(); ++i) {
            if (root->markers[i].id == id) {
                return {nt::app::updateRoot(root, [i](nt::schema::Document doc) {
                    return doc.withMarkers(doc.markers.erase(i));
                }), {}};
            }
        }
        return {};
    }));
    return true;
}();
} // namespace
