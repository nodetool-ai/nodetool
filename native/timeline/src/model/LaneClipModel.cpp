#include "model/LaneClipModel.h"

#include "model/TimelineModel.h"
#include "ui/TimelineViewState.h"

#include "takes/TakeSwitch.h"
#include <algorithm>
#include <QScopedValueRollback>
#include <limits>
#include <utility>
#include <unordered_set>
#include <unordered_map>

namespace {

QString mediaTypeName(nt::MediaType type) {
    switch (type) {
    case nt::MediaType::Image: return QStringLiteral("image");
    case nt::MediaType::Video: return QStringLiteral("video");
    case nt::MediaType::Audio: return QStringLiteral("audio");
    case nt::MediaType::Overlay: return QStringLiteral("overlay");
    case nt::MediaType::Text: return QStringLiteral("text");
    case nt::MediaType::Shape: return QStringLiteral("shape");
    case nt::MediaType::Model3d: return QStringLiteral("model3d");
    case nt::MediaType::Group: return QStringLiteral("group");
    case nt::MediaType::Adjustment: return QStringLiteral("adjustment");
    case nt::MediaType::Midi: return QStringLiteral("midi");
    }
    return QStringLiteral("video");
}

QList<int> laneRolesForClipFields(const QSet<QString>& fields) {
    QList<int> roles;
    auto add = [&](int role) {
        if (!roles.contains(role)) { roles.append(role); }
    };
    if (fields.contains(QStringLiteral("id"))) add(LaneClipModel::ClipIdRole);
    if (fields.contains(QStringLiteral("name"))) add(LaneClipModel::NameRole);
    if (fields.contains(QStringLiteral("startMs"))) add(LaneClipModel::StartMsRole);
    if (fields.contains(QStringLiteral("durationMs"))) {
        add(LaneClipModel::DurationMsRole);
        add(LaneClipModel::SourceOutMsRole);
    }
    if (fields.contains(QStringLiteral("mediaType"))) {
        add(LaneClipModel::MediaTypeRole);
        add(LaneClipModel::MediaSourceRole);
    }
    if (fields.contains(QStringLiteral("hidden"))) add(LaneClipModel::HiddenRole);
    if (fields.contains(QStringLiteral("locked"))) add(LaneClipModel::LockedRole);
    if (fields.contains(QStringLiteral("status"))) add(LaneClipModel::StatusRole);
    if (fields.contains(QStringLiteral("fadeInMs"))) add(LaneClipModel::FadeInMsRole);
    if (fields.contains(QStringLiteral("fadeOutMs"))) add(LaneClipModel::FadeOutMsRole);
    if (fields.contains(QStringLiteral("fadeInShape"))) add(LaneClipModel::FadeInShapeRole);
    if (fields.contains(QStringLiteral("fadeOutShape"))) add(LaneClipModel::FadeOutShapeRole);
    if (fields.contains(QStringLiteral("transitionIn"))) {
        add(LaneClipModel::TransitionTypeRole);
        add(LaneClipModel::TransitionMsRole);
    }
    if (fields.contains(QStringLiteral("mediaPath")) || fields.contains(QStringLiteral("audioPath"))) {
        add(LaneClipModel::MediaSourceRole);
    }
    if (fields.contains(QStringLiteral("inPointMs"))) {
        add(LaneClipModel::InPointMsRole);
        add(LaneClipModel::SourceOutMsRole);
    }
    if (fields.contains(QStringLiteral("outPointMs"))) add(LaneClipModel::SourceOutMsRole);
    if (fields.contains(QStringLiteral("labelColor"))) add(LaneClipModel::LabelColorRole);
    if (fields.contains(QStringLiteral("loopLengthMs"))) add(LaneClipModel::LoopLengthMsRole);
    if (fields.contains(QStringLiteral("speedMultiplier"))) {
        add(LaneClipModel::SpeedMultiplierRole);
        add(LaneClipModel::SourceOutMsRole);
    }
    if (fields.contains(QStringLiteral("speedBaked"))) {
        add(LaneClipModel::SpeedBakedRole);
        add(LaneClipModel::SourceOutMsRole);
    }
    if (fields.contains(QStringLiteral("effects"))) add(LaneClipModel::HasEffectsRole);
    if (fields.contains(QStringLiteral("animations"))) add(LaneClipModel::HasAnimationsRole);
    if (fields.contains(QStringLiteral("timeRemap"))) add(LaneClipModel::HasTimeRemapRole);
    if (fields.contains(QStringLiteral("audioRole"))) add(LaneClipModel::AudioRoleRole);
    if (fields.contains(QStringLiteral("versions")) ||
        fields.contains(QStringLiteral("currentAssetId")) ||
        fields.contains(QStringLiteral("activeTakeId"))) {
        add(LaneClipModel::TakeBadgeRole);
        add(LaneClipModel::ActiveTakeLabelRole);
        add(LaneClipModel::HasActiveTakeRole);
        add(LaneClipModel::ActiveTakeDriftingRole);
    }
    return roles;
}

}  // namespace

LaneClipModel::LaneClipModel(QObject* parent) : QAbstractListModel(parent) {}

void LaneClipModel::setTimeline(TimelineModel* timeline) {
    if (timeline == m_timeline) return;
    if (m_timeline) disconnect(m_timeline, nullptr, this, nullptr);
    m_timeline = timeline;
    if (m_timeline) {
        connect(m_timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            if (!changes.fullReplacement && changes.clips.isEmpty() && !changes.clipsStructural) {
                rebase();
                return;
            }
            if (!m_timeline->trackClipIndexChanged(m_trackId) && rebase()) { return; }
            if (!m_pendingChanges || changes.fullReplacement) {
                m_pendingChanges = changes;
            } else {
                m_pendingChanges->fullReplacement = m_pendingChanges->fullReplacement || changes.fullReplacement;
                m_pendingChanges->clipsStructural = m_pendingChanges->clipsStructural || changes.clipsStructural;
                for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
                    m_pendingChanges->clips[it.key()].unite(it.value());
                }
            }
            rebuildClips();
            recompute();
        });
    }
    rebuildClips();
    recompute();
    emit timelineChanged();
}

void LaneClipModel::setTrackId(const QString& id) {
    if (id == m_trackId) return;
    m_trackId = id;
    rebuildClips();
    recompute();
    emit trackIdChanged();
}

void LaneClipModel::setViewState(TimelineViewState* view) {
    if (view == m_view) return;
    if (m_view) disconnect(m_view, nullptr, this, nullptr);
    m_view = view;
    if (m_view) {
        connect(m_view, &TimelineViewState::clipWindowChanged, this, &LaneClipModel::recompute);
    }
    recompute();
    emit viewStateChanged();
}

void LaneClipModel::setPinnedClipId(const QString& id) {
    if (id == m_pinned) return;
    m_pinned = id;
    recompute();
    emit pinnedClipIdChanged();
}

void LaneClipModel::setDetailPinnedClipId(const QString& id) {
    if (id == m_detailPinned) { return; }
    m_detailPinned = id;
    recompute();
    emit detailPinnedClipIdChanged();
}

void LaneClipModel::setReuseDelegates(bool reuse) {
    if (m_reuseDelegates == reuse) { return; }
    beginResetModel();
    m_rows.clear();
    m_reuseDelegates = reuse;
    endResetModel();
    recompute();
    emit reuseDelegatesChanged();
}

// Keep occupied slots at their existing indices, including the gesture pin.
// Only departed clips' slots can be rebound. The pool grows to the window's
// high-water mark, never to the document size, and is owned by the lane.
void LaneClipModel::updatePool(const std::vector<const nt::Clip*>& next, bool newSnapshot,
                               const std::unordered_set<std::string>& restacked) {
    std::unordered_map<std::string, const nt::Clip*> remaining;
    for (const auto* clip : next) { remaining.emplace(clip->id, clip); }
    std::vector<size_t> idle;
    QHash<int, QList<int>> changed;
    const auto allRoles = roleNames().keys();
    for (size_t row = 0; row < m_rows.size(); ++row) {
        const auto* previous = m_rows[row];
        const auto found = remaining.find(previous->id);
        if (found == remaining.end()) {
            idle.push_back(row);
            continue;
        }
        const auto* clip = found->second;
        if (newSnapshot) {
            const QString qid = QString::fromStdString(clip->id);
            const bool runtimeMedia = previous->mediaPath != clip->mediaPath || previous->audioPath != clip->audioPath;
            const bool isRestacked = restacked.contains(clip->id);
            const bool fullCheck = !m_pendingChanges || m_pendingChanges->fullReplacement;
            const auto docIt = m_pendingChanges ? m_pendingChanges->clips.constFind(qid) : QHash<QString, QSet<QString>>::const_iterator{};
            const bool hasDocChange = fullCheck || (m_pendingChanges && docIt != m_pendingChanges->clips.cend());
            if (hasDocChange || runtimeMedia || isRestacked) {
                QList<int> candidateRoles = fullCheck ? allRoles
                    : (hasDocChange ? laneRolesForClipFields(docIt.value()) : QList<int>{});
                if (runtimeMedia && !candidateRoles.contains(MediaSourceRole)) { candidateRoles.append(MediaSourceRole); }
                QList<int> roles;
                for (const auto role : candidateRoles) {
                    const auto before = data(index(static_cast<int>(row)), role);
                    m_rows[row] = clip;
                    const auto after = data(index(static_cast<int>(row)), role);
                    m_rows[row] = previous;
                    if (before != after) { roles.append(role); }
                }
                if (isRestacked && !roles.contains(StackingIndexRole)) { roles.append(StackingIndexRole); }
                if (!roles.isEmpty()) {
                    changed.insert(static_cast<int>(row), roles);
                    ++m_dataChangedRows;
                }
            }
        }
        m_rows[row] = clip;
        remaining.erase(found);
    }
    size_t free = 0;
    std::vector<const nt::Clip*> appended;
    for (const auto* clip : next) {
        if (!remaining.contains(clip->id)) { continue; }
        if (free < idle.size()) {
            const auto row = idle[free++];
            m_rows[row] = clip;
            changed.insert(static_cast<int>(row), allRoles);
        } else {
            appended.push_back(clip);
        }
    }
    for (; free < idle.size(); ++free) {
        const auto row = idle[free];
        if (m_rows[row] == &m_idleClip) { continue; }
        m_rows[row] = &m_idleClip;
        changed.insert(static_cast<int>(row), allRoles);
    }
    // A pool past its capacity drops its idle slots, and occupied slots keep their delegates.
    // A windowed lane keeps one spare idle slot. A clip that a drag moves onto the lane takes
    // it, so the first move onto the lane creates no delegate.
    const size_t capacity = std::max(size_t{16}, next.size() * 2);
    if (m_rows.size() > capacity && m_pinned.isEmpty() && m_detailPinned.isEmpty()) {
        size_t spare = m_view ? 1 : 0;
        std::vector<int> dropped;
        for (int row = static_cast<int>(m_rows.size()) - 1; row >= 0; --row) {
            if (m_rows[static_cast<size_t>(row)] != &m_idleClip) { continue; }
            if (spare > 0) { --spare; continue; }
            dropped.push_back(row);
        }
        // Remove each run of idle rows, from the end, in one notification.
        for (size_t i = 0; i < dropped.size();) {
            size_t j = i;
            while (j + 1 < dropped.size() && dropped[j + 1] == dropped[j] - 1) { ++j; }
            beginRemoveRows({}, dropped[j], dropped[i]);
            m_rows.erase(m_rows.begin() + dropped[j], m_rows.begin() + dropped[i] + 1);
            endRemoveRows();
            i = j + 1;
        }
        if (!dropped.empty()) {
            QHash<int, QList<int>> shifted;
            for (auto it = changed.cbegin(); it != changed.cend(); ++it) {
                const auto below = std::lower_bound(dropped.rbegin(), dropped.rend(), it.key());
                if (below != dropped.rend() && *below == it.key()) { continue; }
                shifted.insert(it.key() - static_cast<int>(below - dropped.rbegin()), it.value());
            }
            changed = std::move(shifted);
        }
    }
    // Every existing slot is final before observers can read another row.
    if (!appended.empty()) {
        const int first = rowCount();
        beginInsertRows({}, first, first + static_cast<int>(appended.size()) - 1);
        m_rows.insert(m_rows.end(), appended.begin(), appended.end());
        endInsertRows();
    }
    for (auto it = changed.cbegin(); it != changed.cend(); ++it) {
        emit dataChanged(index(it.key()), index(it.key()), it.value());
    }
}

bool LaneClipModel::rebase() {
    if (!m_snapshot || m_snapshotNext!=m_snapshot) { return false; }
    const auto next=m_timeline->snapshot();
    // The shared index already proved this lane's membership and values unchanged.
    // Rebind by ID so insertion/removal in another lane cannot invalidate offsets.
    for (const auto* c : m_clips) { if (c != &m_idleClip && !next->findClip(c->id)) { return false; } }
    for (const auto* c : m_rows) { if (c != &m_idleClip && !next->findClip(c->id)) { return false; } }
    for (auto& c : m_clips) { if (c != &m_idleClip) { c=next->findClip(c->id); } }
    for (auto& c : m_rows) { if (c != &m_idleClip) { c=next->findClip(c->id); } }
    m_snapshot=next;
    m_snapshotNext=next;
    return true;
}

void LaneClipModel::rebuildClips() {
    ++m_rebuildCount;
    m_snapshotNext = m_timeline ? m_timeline->snapshot() : nullptr;
    const auto beforeCount = m_clips.size();
    auto previousIndices = std::move(m_stackingIndices);
    m_stackingIndices.clear();
    m_clips.clear();
    m_prefixMaxEnd.clear();
    if (!m_snapshotNext || m_trackId.isEmpty()) {
        if (beforeCount != 0) { emit countChanged(); }
        return;
    }
    for (const auto i : m_timeline->trackClipIndices(m_trackId)) {
        ++m_rebuildClipVisits;
        const auto* clip = &m_snapshotNext->clips[i];
        const int order = static_cast<int>(m_clips.size());
        m_stackingIndices.emplace(clip->id, order);
        const auto old = previousIndices.find(clip->id);
        if (old != previousIndices.end() && old->second != order) { m_restackedIds.insert(clip->id); }
        m_clips.push_back(clip);
    }
    double maxEnd = -std::numeric_limits<double>::infinity();
    for (const nt::Clip* c : m_clips) {
        maxEnd = std::max(maxEnd, c->endMs());
        m_prefixMaxEnd.push_back(maxEnd);
    }
    if (beforeCount != m_clips.size()) { emit countChanged(); }
}

void LaneClipModel::recompute() {
    if (m_recomputing) {
        m_recomputePending = true;
        return;
    }
    const QScopedValueRollback<bool> updating(m_recomputing, true);
    do {
        m_recomputePending = false;
        recomputeRows();
    } while (m_recomputePending);
}

void LaneClipModel::recomputeRows() {
    ++m_recomputes;
    // Signals can change the pin or replace the timeline. Retain this GUI
    // snapshot until every notification for its rows has finished.
    const auto incomingSnapshot = m_snapshotNext;
    const auto restacked = std::exchange(m_restackedIds, {});
    const auto pendingChanges = std::exchange(m_pendingChanges, std::nullopt);
    m_pendingChanges = pendingChanges;
    // The clips to show, in start order.
    std::vector<const nt::Clip*> next;
    if (m_view) {
        const nt::ui::ClipWindow w=m_view->clipWindow();
        const size_t first=static_cast<size_t>(std::lower_bound(m_prefixMaxEnd.begin(),m_prefixMaxEnd.end(),w.startMs)-m_prefixMaxEnd.begin());
        for (size_t i=first; i<m_clips.size(); ++i) {
            ++m_windowVisits;
            const auto* c=m_clips[i];
            if (c->startMs>=w.endMs) { break; }
            if (nt::ui::clipInWindow(c->startMs,c->durationMs,w)) { next.push_back(c); }
        }
        // Resolve the pin by ID, then search only its owning lane's sorted index.
        for (const auto& id : {m_pinned, m_detailPinned}) {
            const auto* pin=m_timeline && !id.isEmpty() ? m_timeline->findClip(id) : nullptr;
            if (pin && pin->trackId==m_trackId.toStdString()) {
                const auto it=std::lower_bound(m_clips.begin(),m_clips.end(),pin->startMs,
                    [](const nt::Clip* c,double ms) { return c->startMs<ms; });
                for (auto at=it; at!=m_clips.end() && (*at)->startMs==pin->startMs; ++at) {
                    ++m_windowVisits;
                    if ((*at)->id!=pin->id) { continue; }
                    if (std::ranges::find(next,*at)==next.end()) {
                        const auto where=std::lower_bound(next.begin(),next.end(),*at,[](const nt::Clip* a,const nt::Clip* b) {
                            return a->startMs<b->startMs || (a->startMs==b->startMs && a<b);
                        });
                        next.insert(where,*at);
                    }
                    break;
                }
            }
        }
    } else {
        next = m_clips;
    }

    const bool newSnapshot = incomingSnapshot != m_snapshot;
    // The rows point into the old snapshot until step 2 replaces them.
    const std::shared_ptr<const nt::Timeline> keepAlive = m_snapshot;
    const int before = rowCount();

    if (m_reuseDelegates) {
        updatePool(next, newSnapshot, restacked);
        m_pendingChanges.reset();
        m_snapshot = incomingSnapshot;
        if (rowCount() != before) { emit countChanged(); }
        emit recomputed();
        return;
    }

    // 1. Remove the rows whose clip left.
    std::unordered_set<std::string> nextIds;
    for (const nt::Clip* c : next) nextIds.insert(c->id);
    for (int i = static_cast<int>(m_rows.size()) - 1; i >= 0;) {
        if (nextIds.count(m_rows[static_cast<size_t>(i)]->id)) {
            --i;
            continue;
        }
        int j = i;
        while (j > 0 && !nextIds.count(m_rows[static_cast<size_t>(j - 1)]->id)) --j;
        beginRemoveRows({}, j, i);
        m_rows.erase(m_rows.begin() + j, m_rows.begin() + i + 1);
        endRemoveRows();
        i = j - 1;
    }
    // The kept rows now read the new snapshot; the old one may be released.
    m_snapshot = incomingSnapshot;

    // 2. Walk the new order: keep, move, or insert each clip. A kept clip
    // whose ChangeSet fields or resolved media changed sends dataChanged; an
    // unchanged clip sends nothing, so its delegate does no work.
    QHash<int, QList<int>> changedRows;
    const auto allRoles = roleNames().keys();
    const auto compareRoles = [this, &changedRows, &restacked, &allRoles](int row, const nt::Clip* nextClip, int destination) {
        const auto* previous = m_rows[static_cast<size_t>(row)];
        const QString qid = QString::fromStdString(nextClip->id);
        const bool runtimeMedia = previous->mediaPath != nextClip->mediaPath || previous->audioPath != nextClip->audioPath;
        const bool isRestacked = restacked.contains(nextClip->id);
        const bool fullCheck = !m_pendingChanges || m_pendingChanges->fullReplacement;
        const auto docIt = m_pendingChanges ? m_pendingChanges->clips.constFind(qid) : QHash<QString, QSet<QString>>::const_iterator{};
        const bool hasDocChange = fullCheck || (m_pendingChanges && docIt != m_pendingChanges->clips.cend());
        if (!hasDocChange && !runtimeMedia && !isRestacked) { return; }
        QList<int> candidateRoles = fullCheck ? allRoles
            : (hasDocChange ? laneRolesForClipFields(docIt.value()) : QList<int>{});
        if (runtimeMedia && !candidateRoles.contains(MediaSourceRole)) { candidateRoles.append(MediaSourceRole); }
        QList<int> roles;
        for (const auto role : candidateRoles) {
            const auto before = data(index(row), role);
            m_rows[static_cast<size_t>(row)] = nextClip;
            const auto after = data(index(row), role);
            m_rows[static_cast<size_t>(row)] = previous;
            if (before != after) { roles.append(role); }
        }
        if (isRestacked && !roles.contains(StackingIndexRole)) { roles.append(StackingIndexRole); }
        if (!roles.isEmpty()) { changedRows.insert(destination, roles); }
    };
    for (size_t pos = 0; pos < next.size(); ++pos) {
        const nt::Clip* c = next[pos];
        if (pos < m_rows.size() && m_rows[pos]->id == c->id) {
            if (newSnapshot) {
                compareRoles(static_cast<int>(pos), c, static_cast<int>(pos));
            }
            m_rows[pos] = c;
            continue;
        }
        auto it = std::find_if(m_rows.begin() + static_cast<long>(pos), m_rows.end(),
                               [&](const nt::Clip* r) { return r->id == c->id; });
        if (it != m_rows.end()) {
            const int from = static_cast<int>(it - m_rows.begin());
            if (newSnapshot) {
                compareRoles(from, c, static_cast<int>(pos));
            }
            beginMoveRows({}, from, from, {}, static_cast<int>(pos));
            m_rows.erase(it);
            m_rows.insert(m_rows.begin() + static_cast<long>(pos), c);
            endMoveRows();
            continue;
        }
        beginInsertRows({}, static_cast<int>(pos), static_cast<int>(pos));
        m_rows.insert(m_rows.begin() + static_cast<long>(pos), c);
        endInsertRows();
    }
    m_pendingChanges.reset();
    for (auto it = changedRows.cbegin(); it != changedRows.cend(); ++it) {
        emit dataChanged(index(it.key()), index(it.key()), it.value());
    }
    m_dataChangedRows += static_cast<int>(changedRows.size());
    if (rowCount() != before) emit countChanged();
    emit recomputed();
}

QStringList LaneClipModel::clipIds() const {
    QStringList ids;
    for (const nt::Clip* c : m_rows) {
        if (c != &m_idleClip) { ids.append(QString::fromStdString(c->id)); }
    }
    return ids;
}

int LaneClipModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant LaneClipModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= rowCount()) return {};
    const nt::Clip& c = *m_rows[static_cast<size_t>(index.row())];
    const auto& node = c.node.get();
    const auto activeTake = [&node]() -> const nt::schema::ClipVersion* {
        const nt::schema::ClipVersion* byAsset = nullptr;
        for (const auto& version : node.versions()) {
            const auto& take = version;
            if (take.assetIdOr() != node.currentAssetIdOr()) { continue; }
            if (take.idOr() == node.activeTakeIdOr()) { return &take; }
            if (!byAsset) { byAsset = &take; }
        }
        return byAsset;
    };
    switch (role) {
    case StackingIndexRole: {
        const auto order = m_stackingIndices.find(c.id);
        return order == m_stackingIndices.end() ? 0 : order->second;
    }
    case TakeBadgeRole: return nt::takes::takeBadge(node);
    case ActiveTakeLabelRole: { const auto* take = activeTake(); return take ? take->labelOr() : QString(); }
    case HasActiveTakeRole: return activeTake() != nullptr;
    case ActiveTakeDriftingRole: {
        const auto* take = activeTake();
        if (!take || !take->musicGeneration || !take->musicGeneration->get().alignment) { return false; }
        return take->musicGeneration->get().alignment->get().driftingOr();
    }
    case LabelColorRole: return node.labelColorOr();
    case LoopLengthMsRole: return node.loopLengthMsOr();
    case SpeedMultiplierRole: return c.speedMultiplier;
    case SpeedBakedRole: return c.speedBaked;
    case HasEffectsRole: return node.effects && !node.effects->empty();
    case HasAnimationsRole: return node.animations && !node.animations->empty();
    case HasTimeRemapRole: return node.timeRemap().has_value();
    case AudioRoleRole: return node.audioRoleOr();
    case ClipIdRole: return QString::fromStdString(c.id);
    case NameRole: return QString::fromStdString(c.name);
    case StartMsRole: return c.startMs;
    case DurationMsRole: return c.durationMs;
    case MediaTypeRole: return mediaTypeName(c.mediaType);
    case HiddenRole: return c.hidden;
    case LockedRole: return node.lockedOr();
    case StatusRole: return node.statusOr();
    case FadeInMsRole: return c.fadeInMs;
    case FadeOutMsRole: return c.fadeOutMs;
    case FadeInShapeRole: return QString::fromStdString(c.fadeInShape.empty() ? "linear" : c.fadeInShape);
    case FadeOutShapeRole: return QString::fromStdString(c.fadeOutShape.empty() ? "linear" : c.fadeOutShape);
    case TransitionTypeRole: return c.transitionIn ? QString::fromStdString(c.transitionIn->type) : QString();
    case TransitionMsRole: return c.transitionIn ? c.transitionIn->durationMs : 0.0;
    case MediaSourceRole:
        return QString::fromStdString(c.mediaType == nt::MediaType::Audio && !c.audioPath.empty() ? c.audioPath
                                                                                                   : c.mediaPath);
    case InPointMsRole: return c.inPointMs;
    case SourceOutMsRole: {
        if (node.outPointMs.has_value()) return *node.outPointMs;
        const double rate = c.speedBaked ? 1.0 : std::max(0.0001, c.speedMultiplier);
        return c.inPointMs + c.durationMs * rate;
    }
    default: return {};
    }
}

QHash<int, QByteArray> LaneClipModel::roleNames() const {
    return {
        {StackingIndexRole, "stackingIndex"},
        {LabelColorRole, "labelColor"},
        {LoopLengthMsRole, "loopLengthMs"},
        {SpeedMultiplierRole, "speedMultiplier"},
        {SpeedBakedRole, "speedBaked"},
        {HasEffectsRole, "hasEffects"},
        {HasAnimationsRole, "hasAnimations"},
        {HasTimeRemapRole, "hasTimeRemap"},
        {AudioRoleRole, "audioRole"},
        {TakeBadgeRole, "takeBadge"},
        {ActiveTakeLabelRole, "activeTakeLabel"},
        {HasActiveTakeRole, "hasActiveTake"},
        {ActiveTakeDriftingRole, "activeTakeDrifting"},
        {ClipIdRole, "clipId"},
        {NameRole, "name"},
        {StartMsRole, "startMs"},
        {DurationMsRole, "durationMs"},
        {MediaTypeRole, "mediaType"},
        {HiddenRole, "hidden"},
        {LockedRole, "locked"},
        {StatusRole, "status"},
        {FadeInMsRole, "fadeInMs"},
        {FadeOutMsRole, "fadeOutMs"},
        {FadeInShapeRole, "fadeInShape"},
        {FadeOutShapeRole, "fadeOutShape"},
        {TransitionTypeRole, "transitionType"},
        {TransitionMsRole, "transitionMs"},
        {MediaSourceRole, "mediaSource"},
        {InPointMsRole, "inPointMs"},
        {SourceOutMsRole, "sourceOutMs"},
    };
}
