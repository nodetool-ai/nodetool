#include "StoryboardSceneModel.h"

#include <QSet>

namespace {

bool hasUniqueNonEmptySceneIds(const QVector<nt::storyboard::SceneView>& rows) {
    QSet<QString> seen;
    seen.reserve(rows.size());
    for (const auto& row : rows) {
        if (row.id.isEmpty() || seen.contains(row.id)) {
            return false;
        }
        seen.insert(row.id);
    }
    return true;
}

} // namespace

StoryboardSceneModel::StoryboardSceneModel(QObject* parent) : QAbstractListModel(parent) {}

int StoryboardSceneModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant StoryboardSceneModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= m_rows.size()) {
        return {};
    }
    const auto& sc = m_rows.at(index.row());
    switch (role) {
    case Qt::DisplayRole: return sc.slugline.isEmpty() ? QStringLiteral("Scene %1").arg(sc.number) : sc.slugline;
    case SceneIdRole: return sc.id;
    case SluglineRole: return sc.slugline;
    case LightingRole: return sc.lighting;
    case ActIdRole: return sc.actId;
    case SceneNumberRole: return sc.number;
    case ShotCountRole: return sc.shotCount;
    case TotalDurationSecondsRole: return sc.totalDurationSeconds;
    case ShotIdsRole: return sc.shotIds;
    case ViewRole: return QVariant::fromValue(sc);
    default: return {};
    }
}

QHash<int, QByteArray> StoryboardSceneModel::roleNames() const {
    return {
        {SceneIdRole, "sceneId"},
        {SluglineRole, "slugline"},
        {LightingRole, "lighting"},
        {ActIdRole, "actId"},
        {SceneNumberRole, "sceneNumber"},
        {ShotCountRole, "shotCount"},
        {TotalDurationSecondsRole, "totalDurationSeconds"},
        {ShotIdsRole, "shotIds"},
        {ViewRole, "view"},
    };
}

nt::storyboard::SceneView StoryboardSceneModel::sceneAt(int row) const {
    if (row < 0 || row >= m_rows.size()) {
        return {};
    }
    return m_rows.at(row);
}

nt::storyboard::SceneView StoryboardSceneModel::sceneById(const QString& sceneId) const {
    const int row = indexOfScene(sceneId);
    return (row >= 0 && row < m_rows.size()) ? m_rows.at(row) : nt::storyboard::SceneView{};
}

int StoryboardSceneModel::indexOfScene(const QString& sceneId) const {
    return m_rowById.value(sceneId, -1);
}

void StoryboardSceneModel::rebuildIndex() {
    m_rowById.clear();
    m_rowById.reserve(m_rows.size());
    for (int i = 0; i < m_rows.size(); ++i) {
        const QString& id = m_rows.at(i).id;
        if (!id.isEmpty() && !m_rowById.contains(id)) {
            m_rowById.insert(id, i);
        }
    }
}

QList<int> StoryboardSceneModel::changedRoles(const nt::storyboard::SceneView& a, const nt::storyboard::SceneView& b) {
    QList<int> roles;
    if (a.slugline != b.slugline) roles.append(SluglineRole);
    if (a.lighting != b.lighting) roles.append(LightingRole);
    if (a.actId != b.actId) roles.append(ActIdRole);
    if (a.number != b.number) roles.append(SceneNumberRole);
    if (a.shotCount != b.shotCount) roles.append(ShotCountRole);
    if (a.totalDurationSeconds != b.totalDurationSeconds) roles.append(TotalDurationSecondsRole);
    if (a.shotIds != b.shotIds) roles.append(ShotIdsRole);
    if (!roles.isEmpty()) {
        roles.append(ViewRole);
        roles.append(Qt::DisplayRole);
    }
    return roles;
}

void StoryboardSceneModel::sync(const QString& documentId, const nt::storyboard::StoryboardProjection& projection) {
    const int prevCount = count();
    const auto& next = projection.scenes;
    const bool docChanged = documentId != m_documentId;
    m_documentId = documentId;

    const bool canReconcile = !docChanged && hasUniqueNonEmptySceneIds(m_rows) && hasUniqueNonEmptySceneIds(next);
    if (!canReconcile) {
        beginResetModel();
        m_rows = next;
        rebuildIndex();
        endResetModel();
        if (prevCount != count()) emit countChanged();
        return;
    }

    QSet<QString> nextIds;
    nextIds.reserve(next.size());
    for (const auto& row : next) {
        nextIds.insert(row.id);
    }
    for (int i = static_cast<int>(m_rows.size()) - 1; i >= 0; --i) {
        if (!nextIds.contains(m_rows.at(i).id)) {
            beginRemoveRows({}, i, i);
            const QString removedId = m_rows.at(i).id;
            m_rows.removeAt(i);
            m_rowById.remove(removedId);
            for (int k = i; k < m_rows.size(); ++k) {
                m_rowById[m_rows.at(k).id] = k;
            }
            endRemoveRows();
        }
    }

    for (int target = 0; target < next.size(); ++target) {
        const auto& desired = next.at(target);
        int existing = -1;
        for (int j = target; j < m_rows.size(); ++j) {
            if (m_rows.at(j).id == desired.id) {
                existing = j;
                break;
            }
        }
        if (existing < 0) {
            beginInsertRows({}, target, target);
            m_rows.insert(target, desired);
            for (int k = target; k < m_rows.size(); ++k) {
                m_rowById[m_rows.at(k).id] = k;
            }
            endInsertRows();
        } else {
            if (existing != target) {
                beginMoveRows({}, existing, existing, {}, target);
                auto moved = m_rows.takeAt(existing);
                m_rows.insert(target, std::move(moved));
                for (int k = target; k <= existing; ++k) {
                    m_rowById[m_rows.at(k).id] = k;
                }
                endMoveRows();
            }
            const auto roles = changedRoles(m_rows.at(target), desired);
            if (!roles.isEmpty()) {
                m_rows[target] = desired;
                const QModelIndex idx = index(target);
                emit dataChanged(idx, idx, roles);
            }
        }
    }

    if (prevCount != count()) emit countChanged();
}
