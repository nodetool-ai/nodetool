#pragma once

#include "documentservice/Delta.h"
#include "model/DocumentDiff.h"

#include <algorithm>
#include <memory>
#include <utility>
#include <vector>

namespace nt::documentservice {
namespace detail {

template <typename Rows, typename Decode>
bool applyRows(Rows& rows, bool& present, QStringView rowKey, const QJsonObject& patch, Decode decode) {
    const auto removedValue = patch.value(u"removed");
    const auto insertedValue = patch.value(u"inserted");
    const auto orderValue = patch.value(u"order");
    const auto presentValue = patch.value(u"present");
    if (!removedValue.isArray() || !insertedValue.isArray() ||
        (!orderValue.isUndefined() && !orderValue.isArray()) ||
        (!presentValue.isUndefined() && !presentValue.isBool())) { return false; }
    const auto removed = removedValue.toArray();
    const auto inserted = insertedValue.toArray();
    present = presentValue.toBool(present);
    if (removed.isEmpty() && inserted.isEmpty() && orderValue.isUndefined()) {
        return present || rows.empty();
    }
    if (static_cast<std::size_t>(removed.size()) > rows.size()) { return false; }

    QHash<QString, std::size_t> oldIndices;
    oldIndices.reserve(static_cast<qsizetype>(rows.size()));
    std::size_t index = 0;
    for (const auto& entry : rows) { oldIndices.insert(rowValue(entry).id, index++); }

    QSet<QString> removedIds;
    std::vector<std::size_t> erased;
    erased.reserve(static_cast<std::size_t>(removed.size()));
    for (const auto& entry : removed) {
        const auto id = entry.toString();
        const auto old = oldIndices.constFind(id);
        if (old == oldIndices.cend() || removedIds.contains(id)) { return false; }
        removedIds.insert(id);
        erased.push_back(*old);
    }
    std::sort(erased.begin(), erased.end());

    using Row = typename Rows::value_type;
    using Insert = std::pair<std::size_t, Row>;
    std::vector<Insert> additions;
    additions.reserve(static_cast<std::size_t>(inserted.size()));
    QSet<QString> insertedIds;
    auto size = rows.size() - erased.size();
    qint64 last = -1;
    for (const auto& entry : inserted) {
        const auto item = entry.toObject();
        const auto indexValue = item.value(u"index").toInteger(-1);
        const auto object = item.value(rowKey).toObject();
        const auto id = object.value(u"id").toString();
        const auto old = oldIndices.constFind(id);
        if (indexValue <= last || static_cast<std::size_t>(indexValue) > size ||
            id.isEmpty() || insertedIds.contains(id) ||
            (old != oldIndices.cend() && !removedIds.contains(id))) { return false; }
        const auto* previous = old == oldIndices.cend() ? nullptr : &rows[*old];
        additions.emplace_back(static_cast<std::size_t>(indexValue), decode(object, previous));
        insertedIds.insert(id);
        last = indexValue;
        ++size;
    }
    if (!present && size != 0) { return false; }

    if (orderValue.isArray()) {
        const auto order = orderValue.toArray();
        if (static_cast<std::size_t>(order.size()) != rows.size() - erased.size()) { return false; }
        QSet<QString> kept;
        std::vector<Row> ordered;
        ordered.reserve(static_cast<std::size_t>(order.size()));
        for (const auto& entry : order) {
            const auto id = entry.toString();
            const auto old = oldIndices.constFind(id);
            if (old == oldIndices.cend() || removedIds.contains(id) || kept.contains(id)) { return false; }
            kept.insert(id);
            ordered.push_back(rows[*old]);
        }
        rows = Rows(ordered.begin(), ordered.end());
    } else if (erased.size() == additions.size() &&
               std::equal(erased.begin(), erased.end(), additions.begin(),
                          [](std::size_t prior, const Insert& item) { return prior == item.first; })) {
        // Field changes replace boxes at the same indices and share untouched vector branches.
        for (auto& [at, row] : additions) { rows = std::move(rows).set(at, std::move(row)); }
        return true;
    } else {
        for (auto it = erased.rbegin(); it != erased.rend(); ++it) { rows = std::move(rows).erase(*it); }
    }

    for (auto& [at, row] : additions) { rows = std::move(rows).insert(at, std::move(row)); }
    return true;
}

inline bool applyMetadata(schema::Document& doc, const QJsonObject& patch) {
    const auto set = patch.value(u"set");
    const auto unset = patch.value(u"unset");
    if (!set.isObject() || !unset.isArray()) { return false; }
    const auto changes = set.toObject();
    const auto isRowField = [](QStringView key) {
        return key == u"clips" || key == u"tracks" || key == u"markers";
    };

    QSet<QString> keys;
    for (auto it = changes.cbegin(); it != changes.cend(); ++it) {
        if (isRowField(it.key())) { return false; }
        keys.insert(it.key());
    }
    for (const auto& value : unset.toArray()) {
        const auto key = value.toString();
        if (!value.isString() || isRowField(key) || keys.contains(key)) { return false; }
        keys.insert(key);
    }
    if (keys.isEmpty()) { return true; }

    // Decode the supplied fields only. An unset key has the schema's omitted value.
    const auto decoded = schema::Document::fromJson(changes); // json-boundary: changed wire metadata
    const auto& fresh = decoded.cold();
    auto metadata = doc.cold();
    bool coldChanged = false;
    using Field = schema::Document::Field;
    const auto copyCold = [&](QStringView key, auto member, std::optional<Field> field = {}) {
        if (!keys.contains(key.toString())) { return; }
        metadata.*member = fresh.*member;
        coldChanged = true;
        if (field) { doc.setOmitted(*field, !decoded.has(*field)); }
    };
    using Cold = schema::TimelineSequenceResponseCold;
    copyCold(u"workingColorSpaceVersion", &Cold::workingColorSpaceVersion);
    copyCold(u"dropFrame", &Cold::dropFrame);
    copyCold(u"id", &Cold::id, Field::Id);
    copyCold(u"projectId", &Cold::projectId, Field::ProjectId);
    copyCold(u"workflowId", &Cold::workflowId);
    copyCold(u"name", &Cold::name, Field::Name);
    copyCold(u"fps", &Cold::fps, Field::Fps);
    copyCold(u"width", &Cold::width, Field::Width);
    copyCold(u"height", &Cold::height, Field::Height);
    copyCold(u"durationMs", &Cold::durationMs, Field::DurationMs);
    copyCold(u"trackFolders", &Cold::trackFolders);
    copyCold(u"storyboardMaterializations", &Cold::storyboardMaterializations);
    copyCold(u"transcript", &Cold::transcript);
    copyCold(u"scriptEnabled", &Cold::scriptEnabled);
    copyCold(u"tempo", &Cold::tempo);
    copyCold(u"music", &Cold::music);
    copyCold(u"setup", &Cold::setup);
    copyCold(u"templateId", &Cold::templateId);
    copyCold(u"source", &Cold::source);
    copyCold(u"mediaTracks", &Cold::mediaTracks);
    copyCold(u"camera2d", &Cold::camera2d);
    copyCold(u"createdAt", &Cold::createdAt, Field::CreatedAt);
    copyCold(u"updatedAt", &Cold::updatedAt, Field::UpdatedAt);
    copyCold(u"schemaVersion", &Cold::schemaVersion);
    if (coldChanged) { doc.cold_.assign(std::move(metadata)); }
    if (keys.contains(QStringLiteral("master"))) { doc.master = decoded.master; }
    for (const auto& key : keys) { schema::dropExtrasKey(doc.extras, key); }
    for (auto it = decoded.extras.cbegin(); it != decoded.extras.cend(); ++it) {
        doc.extras.insert(it.key(), it.value());
    }
    return true;
}

} // namespace detail

// Change an immutable draft. A malformed frame discards the draft and leaves the published root intact.
inline schema::Root applyDocumentDelta(const schema::Root& before, const QJsonObject& event) {
    if (!before) { return {}; }
    auto next = *before;
    using Field = schema::Document::Field;
    QJsonObject clips{{"removed", event.value(u"removed")}, {"inserted", event.value(u"inserted")}};
    if (event.contains(u"clipOrder")) { clips.insert("order", event.value(u"clipOrder")); }
    if (event.contains(u"clipsPresent")) { clips.insert("present", event.value(u"clipsPresent")); }

    bool clipsPresent = next.has(Field::Clips);
    if (!detail::applyRows(next.clips, clipsPresent, u"clip", clips, app::decodeClipRow)) { return {}; }
    next.setOmitted(Field::Clips, !clipsPresent);
    const auto tracks = event.value(u"tracks");
    if (!tracks.isUndefined()) {
        bool present = next.has(Field::Tracks);
        if (!tracks.isObject() ||
            !detail::applyRows(next.tracks, present, u"track", tracks.toObject(), app::decodeTrackRow)) { return {}; }
        next.setOmitted(Field::Tracks, !present);
    }
    const auto markers = event.value(u"markers");
    if (!markers.isUndefined()) {
        bool present = next.has(Field::Markers);
        const auto decode = [](const QJsonObject& row, const schema::TimelineMarker*) {
            return schema::TimelineMarker::fromJson(row); // json-boundary: inserted wire marker
        };
        if (!markers.isObject() ||
            !detail::applyRows(next.markers, present, u"marker", markers.toObject(), decode)) { return {}; }
        next.setOmitted(Field::Markers, !present);
    }
    const auto tracking = event.value(u"mediaTracks");
    if (!tracking.isUndefined()) {
        auto rows = next.mediaTracks().value_or(schema::List<schema::MediaTrack>{});
        bool present = next.mediaTracks().has_value();
        const auto decode = [](const QJsonObject& row, const schema::MediaTrack*) {
            return schema::MediaTrack::fromJson(row); // json-boundary: inserted wire tracking row
        };
        if (!tracking.isObject() ||
            !detail::applyRows(rows, present, u"mediaTrack", tracking.toObject(), decode)) { return {}; }
        next.editCold([&](auto& cold) {
            cold.mediaTracks = present ? std::optional(std::move(rows)) : std::nullopt;
        });
    }
    const auto metadata = event.value(u"metadata");
    if (!metadata.isUndefined() && (!metadata.isObject() || !detail::applyMetadata(next, metadata.toObject()))) {
        return {};
    }
    if (next == *before) { return before; }
    auto root = std::make_shared<const schema::Document>(std::move(next));
    const auto changes = app::diff(before, root);
    return app::validate(*root, &changes).isEmpty() ? root : schema::Root{};
}

} // namespace nt::documentservice
