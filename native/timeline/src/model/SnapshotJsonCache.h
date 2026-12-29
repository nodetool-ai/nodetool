#pragma once

#include "model/generated/TimelineSchema.h"
#include "qt-json/DocumentJson.h"

#include <QByteArray>
#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QStringView>

#include <functional>
#include <utility>

// Codec cache keyed by node address (typed-document.md, Autosave and cloud
// save). It encodes a typed root and reuses the bytes of each clip and track
// box and of the marker list that the last encoded root shares. It keeps that
// root, so each cached address refers to a live node and no new node can have
// the address of a cached one. Each value uses the exact document codec.
// Encoding failure returns empty bytes and releases partially updated caches.
// Thread affinity: one thread at a time. The owner moves it to a worker and
// back through a future (CloudTimelineSaver, LocalDocumentSaver).
class SnapshotJsonCache {
public:
    // Top-level keys to write. Empty: every key.
    using KeyFilter = std::function<bool(QStringView key)>;

    QByteArray serialize(const nt::schema::Root& root, const KeyFilter& keep = {}) {
        if (!root) { return QByteArrayLiteral("{}"); }
        const auto& doc = *root;
        // The rows and markers are encoded through the address cache, so the
        // header encodes the other fields with empty lists in their place.
        auto header = doc;
        header.tracks = {};
        header.clips = {};
        header.markers = {};
        const QJsonObject fields = header.toJson();
        QByteArray result("{");
        bool first = true;
        bool clipsEncoded = false;
        bool tracksEncoded = false;
        bool markersEncoded = false;
        for (auto it = fields.begin(); it != fields.end(); ++it) {
            const QString key = it.key();
            if (keep && !keep(key)) { continue; }
            if (!first) { result += ','; }
            first = false;
            result += nt::qtjson::exactJson(key);
            result += ':';
            QByteArray bytes;
            if (key == u"clips" && doc.has(Field::Clips)) {
                bytes = rows(doc.clips, m_clips);
                clipsEncoded = true;
            } else if (key == u"tracks" && doc.has(Field::Tracks)) {
                bytes = rows(doc.tracks, m_tracks);
                tracksEncoded = true;
            } else if (key == u"markers" && doc.has(Field::Markers)) {
                bytes = markers(doc);
                markersEncoded = true;
            } else {
                bytes = nt::qtjson::exactJson(it.value());
            }
            if (bytes.isEmpty()) {
                clear();
                return {};
            }
            result += bytes;
        }
        result += '}';
        // A collection that this root did not encode (omitted or filtered)
        // keeps no bytes: the new root does not keep the cached addresses
        // alive, and a later node can reuse one of them.
        if (!clipsEncoded) { m_clips.clear(); }
        if (!tracksEncoded) { m_tracks.clear(); }
        if (!markersEncoded) { m_markers.clear(); }
        // Replace the kept root only now: the old root keeps every cached
        // address alive while the new root is compared with it.
        m_root = root;
        return result;
    }
    quint64 encodedEntities() const { return m_encodedEntities; }

    // Drops the kept root and every cached byte, for example when the owner
    // replaces or closes its document.
    void clear() {
        m_root.reset();
        m_clips.clear();
        m_tracks.clear();
        m_markers.clear();
    }

    // The count of cached clip and track encodings.
    qsizetype cachedRows() const { return m_clips.size() + m_tracks.size(); }

private:
    using Field = nt::schema::Document::Field;

    template <typename T>
    QByteArray rows(const nt::schema::Rows<T>& list, QHash<const void*, QByteArray>& cache) {
        QHash<const void*, QByteArray> retained;
        retained.reserve(static_cast<qsizetype>(list.size()));
        QByteArray array("[");
        bool first = true;
        for (const auto& box : list) {
            if (!first) { array += ','; }
            first = false;
            const void* key = &box.get();
            const auto found = cache.constFind(key);
            QByteArray bytes;
            if (found != cache.cend()) {
                bytes = *found;
            } else {
                bytes = nt::qtjson::exactJson(box.get().toJson());
                if (bytes.isEmpty()) { return {}; }
                ++m_encodedEntities;
            }
            array += bytes;
            retained.insert(key, std::move(bytes));
        }
        array += ']';
        cache = std::move(retained);
        return array;
    }

    QByteArray markers(const nt::schema::Document& doc) {
        if (m_root && m_root->has(Field::Markers) && !m_markers.isEmpty() &&
            m_root->markers == doc.markers) {
            return m_markers;
        }
        QJsonArray array;
        for (const auto& marker : doc.markers) { array.append(marker.toJson()); }
        m_markers = nt::qtjson::exactJson(array);
        m_encodedEntities += static_cast<quint64>(doc.markers.size());
        return m_markers;
    }

    // The last encoded root. Shared with the model and the history, because
    // it must keep the cached addresses alive after the model moves on.
    nt::schema::Root m_root;
    QHash<const void*, QByteArray> m_clips;
    QHash<const void*, QByteArray> m_tracks;
    QByteArray m_markers;
    quint64 m_encodedEntities = 0;
};
