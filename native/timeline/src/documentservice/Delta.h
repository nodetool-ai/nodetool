#pragma once

#include "model/DocumentEdit.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QSet>

#include <optional>

namespace nt::documentservice {

inline const auto& rowValue(const auto& row) { return row; }

template <typename Row>
const Row& rowValue(const schema::Box<Row>& row) { return row.get(); }

inline bool hasUniqueIds(const auto& rows) {
    QSet<QString> ids;
    ids.reserve(static_cast<qsizetype>(rows.size()));
    for (const auto& entry : rows) {
        const auto& id = rowValue(entry).id;
        if (id.isEmpty() || ids.contains(id)) { return false; }
        ids.insert(id);
    }
    return true;
}

inline bool validIds(const schema::Document& doc) {
    return hasUniqueIds(doc.clips) && hasUniqueIds(doc.tracks) && hasUniqueIds(doc.markers);
}

// At the wire boundary, remove prior rows by ID, reorder the retained rows if
// necessary, then insert changed or new rows at ascending final indices.
struct RowDelta {
    QJsonArray removed;
    QJsonArray inserted;
    QJsonArray order;
    std::optional<bool> present;

    bool empty() const { return removed.isEmpty() && inserted.isEmpty() && order.isEmpty() && !present; }

    QJsonObject toJson() const {
        QJsonObject json{{"removed", removed}, {"inserted", inserted}};
        if (!order.isEmpty()) { json.insert("order", order); }
        if (present) { json.insert("present", *present); }
        return json;
    }
};

inline RowDelta diffRows(const auto& before, const auto& after,
                         bool wasPresent, bool isPresent, QStringView itemKey) {
    RowDelta delta;
    if (wasPresent != isPresent) { delta.present = isPresent; }
    if (before.identity() == after.identity()) { return delta; }

    QHash<QString, std::size_t> oldIndices;
    oldIndices.reserve(static_cast<qsizetype>(before.size()));
    for (std::size_t i = 0; i < before.size(); ++i) {
        oldIndices.insert(rowValue(before[i]).id, i);
    }

    bool reordered = false;
    std::optional<std::size_t> lastKept;
    for (std::size_t i = 0; i < after.size(); ++i) {
        const auto& row = rowValue(after[i]);
        const auto it = oldIndices.constFind(row.id);
        if (it != oldIndices.cend()) {
            const auto prior = *it;
            const auto& old = rowValue(before[prior]);
            if (&old == &row || old == row) {
                reordered |= lastKept && prior < *lastKept;
                lastKept = prior;
                oldIndices.erase(it);
                continue;
            }
        }
        delta.inserted.append(QJsonObject{{"index", static_cast<qint64>(i)},
                                          {itemKey.toString(), row.toJson()}});
    }
    for (const auto& entry : before) {
        const auto& id = rowValue(entry).id;
        if (oldIndices.contains(id)) { delta.removed.append(id); }
    }
    if (reordered) {
        QSet<QString> insertedIds;
        for (const auto& item : delta.inserted) {
            insertedIds.insert(item.toObject().value(itemKey).toObject().value(u"id").toString());
        }
        for (const auto& entry : after) {
            const auto& id = rowValue(entry).id;
            if (!insertedIds.contains(id)) { delta.order.append(id); }
        }
    }
    return delta;
}

inline schema::Document metadataOf(schema::Document doc) {
    using Field = schema::Document::Field;
    doc.clips = {};
    doc.tracks = {};
    doc.markers = {};
    doc.setOmitted(Field::Clips);
    doc.setOmitted(Field::Tracks);
    doc.setOmitted(Field::Markers);
    return doc;
}

inline QJsonObject documentDelta(const schema::Document& before, const schema::Document& after) {
    using Field = schema::Document::Field;
    const auto clips = diffRows(before.clips, after.clips, before.has(Field::Clips), after.has(Field::Clips), u"clip");
    const auto tracks = diffRows(before.tracks, after.tracks, before.has(Field::Tracks), after.has(Field::Tracks), u"track");
    const auto markers = diffRows(before.markers, after.markers, before.has(Field::Markers), after.has(Field::Markers), u"marker");

    QJsonObject delta;
    if (!clips.empty()) {
        delta.insert("removed", clips.removed);
        delta.insert("inserted", clips.inserted);
        if (!clips.order.isEmpty()) { delta.insert("clipOrder", clips.order); }
        if (clips.present) { delta.insert("clipsPresent", *clips.present); }
    }
    if (!tracks.empty()) { delta.insert("tracks", tracks.toJson()); }
    if (!markers.empty()) { delta.insert("markers", markers.toJson()); }

    auto oldMetadata = metadataOf(before);
    auto newMetadata = metadataOf(after);
    const schema::List<schema::MediaTrack> emptyTracking;
    const auto& oldTracking = before.mediaTracks() ? *before.mediaTracks() : emptyTracking;
    const auto& newTracking = after.mediaTracks() ? *after.mediaTracks() : emptyTracking;
    // Keep metadata compatibility for malformed legacy rows that have no stable identity.
    if (!before.extras.contains(u"mediaTracks") && !after.extras.contains(u"mediaTracks") &&
        (oldTracking.identity() == newTracking.identity() ||
         (hasUniqueIds(oldTracking) && hasUniqueIds(newTracking)))) {
        const auto tracking = diffRows(oldTracking, newTracking, before.mediaTracks().has_value(),
                                       after.mediaTracks().has_value(), u"mediaTrack");
        if (!tracking.empty()) { delta.insert("mediaTracks", tracking.toJson()); }
        if (before.mediaTracks()) { oldMetadata.editCold([](auto& cold) { cold.mediaTracks.reset(); }); }
        if (after.mediaTracks()) { newMetadata.editCold([](auto& cold) { cold.mediaTracks.reset(); }); }
    }
    if (oldMetadata != newMetadata) {
        const auto oldJson = oldMetadata.toJson(); // json-boundary: only metadata
        const auto newJson = newMetadata.toJson();
        QJsonObject set;
        QJsonArray unset;
        for (auto it = newJson.cbegin(); it != newJson.cend(); ++it) {
            if (oldJson.value(it.key()) != it.value()) { set.insert(it.key(), it.value()); }
        }
        for (auto it = oldJson.cbegin(); it != oldJson.cend(); ++it) {
            if (!newJson.contains(it.key())) { unset.append(it.key()); }
        }
        if (!set.isEmpty() || !unset.isEmpty()) {
            delta.insert("metadata", QJsonObject{{"set", set}, {"unset", unset}});
        }
    }
    return delta;
}

} // namespace nt::documentservice
