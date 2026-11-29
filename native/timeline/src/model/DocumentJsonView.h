#pragma once

#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>

#include <utility>

// The JSON form of a typed root for the code that still takes JSON: the JSON
// edits of typed-document.md step 3.3 and the gesture code that runs them. It
// encodes each clip and track box once and reuses the object while the box
// lives. Each entry holds its box, so no new node can reuse a cached address.
// Thread affinity: UI thread only (owned by TimelineModel).
class DocumentJsonView {
public:
    QJsonObject document(const nt::schema::Root& root) {
        if (!root) { return {}; }
        if (root == m_documentRoot) { return m_document; }
        const auto& doc = *root;
        auto header = doc;
        header.tracks = {};
        header.clips = {};
        header.omittedFields_.set(kTracksBit);
        header.omittedFields_.set(kClipsBit);
        QJsonObject result = header.toJson();
        if (!doc.omittedFields_.test(kTracksBit)) { result.insert(QStringLiteral("tracks"), tracks(root)); }
        if (!doc.omittedFields_.test(kClipsBit)) { result.insert(QStringLiteral("clips"), clips(root)); }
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

private:
    static constexpr std::size_t kTracksBit = 7;
    static constexpr std::size_t kClipsBit = 8;

    template <typename T>
    using Cache = QHash<const void*, std::pair<nt::schema::Box<T>, QJsonObject>>;

    template <typename T>
    static QJsonObject row(const nt::schema::Box<T>& box, Cache<T>& cache) {
        const void* key = &box.get();
        const auto found = cache.constFind(key);
        if (found != cache.cend()) { return found->second; }
        QJsonObject object = box.get().toJson();
        cache.insert(key, {box, object});
        return object;
    }

    // Encodes the rows and keeps only their entries, so the cache holds one
    // document's boxes.
    template <typename T>
    static QJsonArray rows(const nt::schema::Rows<T>& list, Cache<T>& cache) {
        Cache<T> retained;
        retained.reserve(static_cast<qsizetype>(list.size()));
        QJsonArray array;
        for (const auto& box : list) {
            const void* key = &box.get();
            const auto found = cache.constFind(key);
            QJsonObject object = found != cache.cend() ? found->second : box.get().toJson();
            array.append(object);
            retained.insert(key, {box, std::move(object)});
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
};
