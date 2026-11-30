#pragma once

#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QString>

#include <utility>

// The JSON form of a typed root for the code that still takes JSON: the JSON
// edits of typed-document.md step 3.3 and the gesture code that runs them. It
// encodes each clip and track box once and reuses the object while the box
// lives. Each entry holds its box, so no new node can reuse a cached address.
// A read of one row evicts the entry of an earlier box with the same id, and a
// read of the whole list keeps only the entries of its rows, so the cache
// holds about one document's rows.
// Thread affinity: UI thread only (owned by TimelineModel).
class DocumentJsonView {
public:
    QJsonObject document(const nt::schema::Root& root) {
        using Field = nt::schema::Document::Field;
        if (!root) { return {}; }
        if (root == m_documentRoot) { return m_document; }
        const auto& doc = *root;
        auto header = doc;
        header.tracks = {};
        header.clips = {};
        header.setOmitted(Field::Tracks);
        header.setOmitted(Field::Clips);
        QJsonObject result = header.toJson();
        ++m_encodes;
        if (doc.has(Field::Tracks)) { result.insert(QStringLiteral("tracks"), tracks(root)); }
        if (doc.has(Field::Clips)) { result.insert(QStringLiteral("clips"), clips(root)); }
        m_documentRoot = root;
        m_document = result;
        return result;
    }

    QJsonArray clips(const nt::schema::Root& root) {
        if (!root) { return {}; }
        if (m_clipsRoot && m_clipsRoot->clips.identity() == root->clips.identity()) { return m_clips; }
        m_clips = rows(root->clips, m_clipCache);
        m_clipsRoot = root;
        return m_clips;
    }

    QJsonArray tracks(const nt::schema::Root& root) {
        if (!root) { return {}; }
        if (m_tracksRoot && m_tracksRoot->tracks.identity() == root->tracks.identity()) { return m_tracks; }
        m_tracks = rows(root->tracks, m_trackCache);
        m_tracksRoot = root;
        return m_tracks;
    }

    QJsonObject clip(const nt::schema::Box<nt::schema::TimelineClip>& box) { return row(box, m_clipCache); }
    QJsonObject track(const nt::schema::Box<nt::schema::TimelineTrack>& box) { return row(box, m_trackCache); }

    // Drops every cached root, box and object, for example when the owner
    // replaces or closes its document.
    void clear() {
        m_documentRoot.reset();
        m_document = {};
        m_clipsRoot.reset();
        m_clips = {};
        m_tracksRoot.reset();
        m_tracks = {};
        m_clipCache = {};
        m_trackCache = {};
    }

    // The count of cached clip and track objects.
    qsizetype cachedRows() const { return m_clipCache.byAddress.size() + m_trackCache.byAddress.size(); }
    // The count of toJson calls: one per encoded row or document header. A cached object adds nothing.
    qint64 encodes() const { return m_encodes; }

private:
    template <typename T>
    struct Cache {
        QHash<const void*, std::pair<nt::schema::Box<T>, QJsonObject>> byAddress;
        // The address of the last cached box of each row id.
        QHash<QString, const void*> byId;
    };

    template <typename T>
    QJsonObject row(const nt::schema::Box<T>& box, Cache<T>& cache) {
        const void* key = &box.get();
        const auto found = cache.byAddress.constFind(key);
        if (found != cache.byAddress.cend()) { return found->second; }
        // A new box of a cached row id supersedes the old box: an edit made it.
        const QString& id = box.get().id;
        if (const auto previous = cache.byId.constFind(id); previous != cache.byId.cend()) {
            cache.byAddress.remove(*previous);
        }
        QJsonObject object = box.get().toJson();
        ++m_encodes;
        cache.byAddress.insert(key, {box, object});
        cache.byId.insert(id, key);
        return object;
    }

    // Encodes the rows and keeps only their entries, so the cache holds one
    // document's boxes.
    template <typename T>
    QJsonArray rows(const nt::schema::Rows<T>& list, Cache<T>& cache) {
        Cache<T> retained;
        retained.byAddress.reserve(static_cast<qsizetype>(list.size()));
        retained.byId.reserve(static_cast<qsizetype>(list.size()));
        QJsonArray array;
        for (const auto& box : list) {
            const void* key = &box.get();
            const auto found = cache.byAddress.constFind(key);
            const bool cached = found != cache.byAddress.cend();
            QJsonObject object = cached ? found->second : box.get().toJson();
            if (!cached) { ++m_encodes; }
            array.append(object);
            retained.byAddress.insert(key, {box, std::move(object)});
            retained.byId.insert(box.get().id, key);
        }
        cache = std::move(retained);
        return array;
    }

    nt::schema::Root m_documentRoot;
    QJsonObject m_document;
    nt::schema::Root m_clipsRoot;
    QJsonArray m_clips;
    nt::schema::Root m_tracksRoot;
    QJsonArray m_tracks;
    Cache<nt::schema::TimelineClip> m_clipCache;
    Cache<nt::schema::TimelineTrack> m_trackCache;
    qint64 m_encodes = 0;
};
