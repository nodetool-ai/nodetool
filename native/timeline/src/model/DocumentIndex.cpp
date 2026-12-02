#include "model/DocumentIndex.h"

#include <algorithm>
#include <limits>

namespace nt::app {

void DocumentIndex::clear() {
    m_root.reset();
    m_clipIndex.clear();
    m_trackIndex.clear();
    m_trackClipIndices.clear();
    m_trackMaxEnds.clear();
    m_changedTracks.clear();
}

void DocumentIndex::rebuildTrackOrder(const QString& trackId, bool countVisits) {
    auto& indices = m_trackClipIndices[trackId];
    if (countVisits) { m_visits += static_cast<quint64>(indices.size()); }
    std::stable_sort(indices.begin(), indices.end(), [this](std::size_t a, std::size_t b) {
        return m_root->clips[a].get().startMs < m_root->clips[b].get().startMs;
    });
    auto& ends = m_trackMaxEnds[trackId];
    ends.clear();
    ends.reserve(indices.size());
    double maxEnd = -std::numeric_limits<double>::infinity();
    for (const std::size_t idx : indices) {
        const auto& c = m_root->clips[idx].get();
        maxEnd = std::max(maxEnd, c.startMs + c.durationMs);
        ends.push_back(maxEnd);
    }
}

void DocumentIndex::update(const schema::Root& root, const ChangeSet* changes) {
    if (!root) {
        clear();
        return;
    }
    if (m_root == root) { return; }

    const bool clipsIdentical = m_root && m_root->clips.identity() == root->clips.identity();
    const bool tracksIdentical = m_root && m_root->tracks.identity() == root->tracks.identity();
    if (clipsIdentical && tracksIdentical) {
        m_root = root;
        m_changedTracks.clear();
        return;
    }

    // Update track id index only when tracks container identity changed.
    if (!tracksIdentical) {
        m_trackIndex.clear();
        m_trackIndex.reserve(static_cast<qsizetype>(root->tracks.size()));
        for (std::size_t i = 0; i < root->tracks.size(); ++i) {
            m_trackIndex.insert(root->tracks[i].get().id, i);
        }
    }

    if (clipsIdentical) {
        m_root = root;
        m_changedTracks.clear();
        return;
    }

    // Incremental fast path when clip count/ids stayed intact and we have a ChangeSet.
    if (m_root && changes && !changes->fullReplacement && !changes->clipsStructural &&
        m_root->clips.size() == root->clips.size()) {
        const schema::Root prevRoot = m_root;
        m_root = root;
        m_changedTracks.clear();
        QSet<QString> tracksNeedingSort;
        bool valid = true;

        for (auto it = changes->clips.constBegin(); it != changes->clips.constEnd(); ++it) {
            const auto pos = m_clipIndex.constFind(it.key());
            if (pos == m_clipIndex.cend() || *pos >= root->clips.size() ||
                root->clips[*pos].get().id != it.key()) {
                valid = false;
                break;
            }
            const std::size_t idx = *pos;
            const auto& oldClip = prevRoot->clips[idx].get();
            const auto& newClip = root->clips[idx].get();
            if (&oldClip == &newClip) { continue; }
            const bool layoutChanged =
                oldClip.trackId != newClip.trackId ||
                oldClip.startMs != newClip.startMs ||
                oldClip.durationMs != newClip.durationMs;
            if (oldClip.trackId != newClip.trackId) {
                auto& src = m_trackClipIndices[oldClip.trackId];
                std::erase(src, idx);
                m_trackClipIndices[newClip.trackId].push_back(idx);
                tracksNeedingSort.insert(oldClip.trackId);
                tracksNeedingSort.insert(newClip.trackId);
                m_changedTracks.insert(oldClip.trackId);
                m_changedTracks.insert(newClip.trackId);
            } else if (layoutChanged) {
                tracksNeedingSort.insert(newClip.trackId);
                m_changedTracks.insert(newClip.trackId);
            } else {
                // Non-layout clip edit (e.g. name, opacity, notes): index order stays intact.
                m_changedTracks.insert(newClip.trackId);
            }
        }

        if (valid) {
            for (const QString& trackId : std::as_const(tracksNeedingSort)) {
                rebuildTrackOrder(trackId);
            }
            if (!tracksNeedingSort.isEmpty()) { ++m_rebuilds; }
            return;
        }
        // Fallback to full rebuild below.
        m_root = prevRoot;
    }

    // Full rebuild, reusing unchanged track indices when clip box addresses match.
    const schema::Root prevRoot = m_root;
    auto prevTrackIndices = std::move(m_trackClipIndices);
    auto prevTrackEnds = std::move(m_trackMaxEnds);
    m_root = root;
    m_clipIndex.clear();
    m_trackClipIndices.clear();
    m_trackMaxEnds.clear();
    m_changedTracks.clear();

    m_clipIndex.reserve(static_cast<qsizetype>(root->clips.size()));
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        ++m_visits;
        const auto& c = root->clips[i].get();
        m_clipIndex.insert(c.id, i);
        m_trackClipIndices[c.trackId].push_back(i);
    }

    for (auto it = m_trackClipIndices.begin(); it != m_trackClipIndices.end(); ++it) {
        auto& indices = it.value();
        const auto prev = prevTrackIndices.constFind(it.key());
        bool same = prevRoot && prev != prevTrackIndices.cend() && prev->size() == indices.size();
        if (same) {
            for (const std::size_t idx : indices) {
                if (idx >= prevRoot->clips.size() ||
                    &prevRoot->clips[idx].get() != &root->clips[idx].get()) {
                    same = false;
                    break;
                }
            }
        }
        if (same) {
            indices = *prev;
            m_trackMaxEnds[it.key()] = std::move(prevTrackEnds[it.key()]);
            continue;
        }
        rebuildTrackOrder(it.key(), false);
        m_changedTracks.insert(it.key());
    }
    for (auto it = prevTrackIndices.cbegin(); it != prevTrackIndices.cend(); ++it) {
        if (!m_trackClipIndices.contains(it.key())) {
            m_changedTracks.insert(it.key());
        }
    }
    ++m_rebuilds;
}

std::optional<std::size_t> DocumentIndex::clipIndexOf(const QString& clipId) const {
    const auto it = m_clipIndex.constFind(clipId);
    if (it == m_clipIndex.cend()) { return std::nullopt; }
    return *it;
}

std::optional<std::size_t> DocumentIndex::trackIndexOf(const QString& trackId) const {
    const auto it = m_trackIndex.constFind(trackId);
    if (it == m_trackIndex.cend()) { return std::nullopt; }
    return *it;
}

const schema::TimelineClip* DocumentIndex::findClip(const QString& clipId) const {
    if (!m_root) { return nullptr; }
    const auto it = m_clipIndex.constFind(clipId);
    if (it == m_clipIndex.cend() || *it >= m_root->clips.size()) { return nullptr; }
    return &m_root->clips[*it].get();
}

const schema::TimelineTrack* DocumentIndex::findTrack(const QString& trackId) const {
    if (!m_root) { return nullptr; }
    const auto it = m_trackIndex.constFind(trackId);
    if (it == m_trackIndex.cend() || *it >= m_root->tracks.size()) { return nullptr; }
    return &m_root->tracks[*it].get();
}

const std::vector<std::size_t>& DocumentIndex::trackClipIndices(const QString& trackId) const {
    static const std::vector<std::size_t> empty;
    const auto it = m_trackClipIndices.constFind(trackId);
    return it == m_trackClipIndices.cend() ? empty : it.value();
}

const std::vector<double>& DocumentIndex::trackMaxEnds(const QString& trackId) const {
    static const std::vector<double> empty;
    const auto it = m_trackMaxEnds.constFind(trackId);
    return it == m_trackMaxEnds.cend() ? empty : it.value();
}

}  // namespace nt::app
