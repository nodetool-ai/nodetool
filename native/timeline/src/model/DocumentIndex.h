#pragma once

#include "model/ChangeSet.h"
#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QSet>
#include <QString>

#include <cstddef>
#include <optional>
#include <vector>

namespace nt::app {

// D13: derived runtime indices built from an immutable schema::Root.
// Retains `sourceRoot` so indexed clip/track nodes stay alive.
// Rebuilds only when `clips` or `tracks` identity changes; note-only or other
// edits that keep id, trackId, startMs and durationMs preserve the index.
class DocumentIndex {
public:
    void update(const schema::Root& root, const ChangeSet* changes = nullptr);
    void clear();

    const schema::Root& sourceRoot() const { return m_root; }
    std::optional<std::size_t> clipIndexOf(const QString& clipId) const;
    std::optional<std::size_t> trackIndexOf(const QString& trackId) const;
    const schema::TimelineClip* findClip(const QString& clipId) const;
    const schema::TimelineTrack* findTrack(const QString& trackId) const;

    const std::vector<std::size_t>& trackClipIndices(const QString& trackId) const;
    const std::vector<double>& trackMaxEnds(const QString& trackId) const;
    const QSet<QString>& changedTracks() const { return m_changedTracks; }
    bool trackChanged(const QString& trackId) const { return m_changedTracks.contains(trackId); }

    quint64 visits() const { return m_visits; }
    quint64 rebuilds() const { return m_rebuilds; }

private:
    void rebuildTrackOrder(const QString& trackId, bool countVisits = true);

    schema::Root m_root;
    QHash<QString, std::size_t> m_clipIndex;
    QHash<QString, std::size_t> m_trackIndex;
    QHash<QString, std::vector<std::size_t>> m_trackClipIndices;
    QHash<QString, std::vector<double>> m_trackMaxEnds;
    QSet<QString> m_changedTracks;
    quint64 m_visits = 0;
    quint64 m_rebuilds = 0;
};

}  // namespace nt::app
