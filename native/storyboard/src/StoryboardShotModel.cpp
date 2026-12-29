#include "StoryboardShotModel.h"

#include <QSet>

namespace {

bool hasUniqueNonEmptyShotIds(const QVector<nt::storyboard::ShotView>& rows) {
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

StoryboardShotModel::StoryboardShotModel(QObject* parent) : QAbstractListModel(parent) {}

int StoryboardShotModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant StoryboardShotModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= m_rows.size()) {
        return {};
    }
    const auto& s = m_rows.at(index.row());
    switch (role) {
    case Qt::DisplayRole: return s.slug.isEmpty() ? s.action : s.slug;
    case ShotIdRole: return s.id;
    case SceneIdRole: return s.sceneId;
    case SlugRole: return s.slug;
    case ActionRole:
    case DescriptionRole: return s.action;
    case DialogueRole: return s.dialogue;
    case NarrationRole: return s.narration;
    case MotionRole: return s.motion;
    case EndStateRole: return s.endState;
    case SoundRole: return s.sound;
    case NotesRole: return s.notes;
    case CameraFramingRole: return s.cameraFraming;
    case CameraAngleRole: return s.cameraAngle;
    case CameraMovementRole: return s.cameraMovement;
    case CameraLensRole: return s.cameraLens;
    case CameraEquipmentRole: return s.cameraEquipment;
    case ShotIndexRole: return s.index;
    case SceneNumberRole: return s.sceneNumber;
    case ShotNumberInSceneRole: return s.shotNumberInScene;
    case CaptionRole: return s.caption;
    case DurationSecondsRole: return s.durationSeconds;
    case StartSecondsRole: return s.startSeconds;
    case DurationSourceRole: return s.durationSource;
    case RenderModeRole: return s.renderMode;
    case StatusRole: return s.status;
    case MediaStatusRole: return s.mediaStatus;
    case FailureReasonRole: return s.failureReason;
    case KeyframeAssetIdRole: return s.keyframeAssetId;
    case KeyframeUriRole: return s.keyframeUri;
    case ClipAssetIdRole: return s.clipAssetId;
    case ClipUriRole: return s.clipUri;
    case ClipDurationMsRole: return s.clipDurationMs;
    case HasKeyframeRole: return s.hasKeyframe;
    case HasClipRole: return s.hasClip;
    case IsGeneratingRole: return s.isGenerating;
    case HasCoveredByRole: return s.hasCoveredBy;
    case EntityIdsRole: return s.entityIds;
    case ScriptLineIdsRole: return s.scriptLineIds;
    case LookPresetIdsRole: return s.lookPresetIds;
    case LocationIdRole: return s.locationId;
    case ViewRole: return QVariant::fromValue(s);
    default: return {};
    }
}

QHash<int, QByteArray> StoryboardShotModel::roleNames() const {
    return {
        {ShotIdRole, "shotId"},
        {SceneIdRole, "sceneId"},
        {SlugRole, "slug"},
        {ActionRole, "action"},
        {DescriptionRole, "description"},
        {DialogueRole, "dialogue"},
        {NarrationRole, "narration"},
        {MotionRole, "motion"},
        {EndStateRole, "endState"},
        {SoundRole, "sound"},
        {NotesRole, "notes"},
        {CameraFramingRole, "cameraFraming"},
        {CameraAngleRole, "cameraAngle"},
        {CameraMovementRole, "cameraMovement"},
        {CameraLensRole, "cameraLens"},
        {CameraEquipmentRole, "cameraEquipment"},
        {ShotIndexRole, "shotIndex"},
        {SceneNumberRole, "sceneNumber"},
        {ShotNumberInSceneRole, "shotNumberInScene"},
        {CaptionRole, "caption"},
        {DurationSecondsRole, "durationSeconds"},
        {StartSecondsRole, "startSeconds"},
        {DurationSourceRole, "durationSource"},
        {RenderModeRole, "renderMode"},
        {StatusRole, "status"},
        {MediaStatusRole, "mediaStatus"},
        {FailureReasonRole, "failureReason"},
        {KeyframeAssetIdRole, "keyframeAssetId"},
        {KeyframeUriRole, "keyframeUri"},
        {ClipAssetIdRole, "clipAssetId"},
        {ClipUriRole, "clipUri"},
        {ClipDurationMsRole, "clipDurationMs"},
        {HasKeyframeRole, "hasKeyframe"},
        {HasClipRole, "hasClip"},
        {IsGeneratingRole, "isGenerating"},
        {HasCoveredByRole, "hasCoveredBy"},
        {EntityIdsRole, "entityIds"},
        {ScriptLineIdsRole, "scriptLineIds"},
        {LookPresetIdsRole, "lookPresetIds"},
        {LocationIdRole, "locationId"},
        {ViewRole, "view"},
    };
}

nt::storyboard::ShotView StoryboardShotModel::shotAt(int row) const {
    if (row < 0 || row >= m_rows.size()) {
        return {};
    }
    return m_rows.at(row);
}

nt::storyboard::ShotView StoryboardShotModel::shotById(const QString& shotId) const {
    const int row = indexOfShot(shotId);
    return (row >= 0 && row < m_rows.size()) ? m_rows.at(row) : nt::storyboard::ShotView{};
}

int StoryboardShotModel::indexOfShot(const QString& shotId) const {
    return m_rowById.value(shotId, -1);
}

void StoryboardShotModel::rebuildIndex() {
    m_rowById.clear();
    m_rowById.reserve(m_rows.size());
    for (int i = 0; i < m_rows.size(); ++i) {
        const QString& id = m_rows.at(i).id;
        if (!id.isEmpty() && !m_rowById.contains(id)) {
            m_rowById.insert(id, i);
        }
    }
}

QList<int> StoryboardShotModel::changedRoles(const nt::storyboard::ShotView& a, const nt::storyboard::ShotView& b) {
    QList<int> roles;
    if (a.sceneId != b.sceneId) roles.append(SceneIdRole);
    if (a.slug != b.slug) roles.append(SlugRole);
    if (a.action != b.action) { roles.append(ActionRole); roles.append(DescriptionRole); }
    if (a.dialogue != b.dialogue) roles.append(DialogueRole);
    if (a.narration != b.narration) roles.append(NarrationRole);
    if (a.motion != b.motion) roles.append(MotionRole);
    if (a.endState != b.endState) roles.append(EndStateRole);
    if (a.sound != b.sound) roles.append(SoundRole);
    if (a.notes != b.notes) roles.append(NotesRole);
    if (a.cameraFraming != b.cameraFraming) roles.append(CameraFramingRole);
    if (a.cameraAngle != b.cameraAngle) roles.append(CameraAngleRole);
    if (a.cameraMovement != b.cameraMovement) roles.append(CameraMovementRole);
    if (a.cameraLens != b.cameraLens) roles.append(CameraLensRole);
    if (a.cameraEquipment != b.cameraEquipment) roles.append(CameraEquipmentRole);
    if (a.index != b.index) roles.append(ShotIndexRole);
    if (a.sceneNumber != b.sceneNumber) roles.append(SceneNumberRole);
    if (a.shotNumberInScene != b.shotNumberInScene) roles.append(ShotNumberInSceneRole);
    if (a.caption != b.caption) roles.append(CaptionRole);
    if (a.durationSeconds != b.durationSeconds) roles.append(DurationSecondsRole);
    if (a.startSeconds != b.startSeconds) roles.append(StartSecondsRole);
    if (a.durationSource != b.durationSource) roles.append(DurationSourceRole);
    if (a.renderMode != b.renderMode) roles.append(RenderModeRole);
    if (a.status != b.status) roles.append(StatusRole);
    if (a.mediaStatus != b.mediaStatus) roles.append(MediaStatusRole);
    if (a.failureReason != b.failureReason) roles.append(FailureReasonRole);
    if (a.keyframeAssetId != b.keyframeAssetId) roles.append(KeyframeAssetIdRole);
    if (a.keyframeUri != b.keyframeUri) roles.append(KeyframeUriRole);
    if (a.clipAssetId != b.clipAssetId) roles.append(ClipAssetIdRole);
    if (a.clipUri != b.clipUri) roles.append(ClipUriRole);
    if (a.clipDurationMs != b.clipDurationMs) roles.append(ClipDurationMsRole);
    if (a.hasKeyframe != b.hasKeyframe) roles.append(HasKeyframeRole);
    if (a.hasClip != b.hasClip) roles.append(HasClipRole);
    if (a.isGenerating != b.isGenerating) roles.append(IsGeneratingRole);
    if (a.hasCoveredBy != b.hasCoveredBy) roles.append(HasCoveredByRole);
    if (a.entityIds != b.entityIds) roles.append(EntityIdsRole);
    if (a.scriptLineIds != b.scriptLineIds) roles.append(ScriptLineIdsRole);
    if (a.lookPresetIds != b.lookPresetIds) roles.append(LookPresetIdsRole);
    if (a.locationId != b.locationId) roles.append(LocationIdRole);
    if (!roles.isEmpty()) {
        roles.append(ViewRole);
        roles.append(Qt::DisplayRole);
    } else if (a != b) {
        roles.append(ViewRole);
    }
    return roles;
}

void StoryboardShotModel::sync(const QString& documentId, const nt::storyboard::StoryboardProjection& projection) {
    const int prevCount = count();
    const bool summaryChangedNow =
        m_totalDurationSeconds != projection.totalDurationSeconds ||
        m_clipCount != projection.clipCount ||
        m_stillCount != projection.stillCount ||
        m_unrenderedCount != projection.unrenderedCount;

    m_totalDurationSeconds = projection.totalDurationSeconds;
    m_clipCount = projection.clipCount;
    m_stillCount = projection.stillCount;
    m_unrenderedCount = projection.unrenderedCount;

    const auto& next = projection.shots;
    const bool docChanged = documentId != m_documentId;
    m_documentId = documentId;

    const bool canReconcile = !docChanged && hasUniqueNonEmptyShotIds(m_rows) && hasUniqueNonEmptyShotIds(next);
    if (!canReconcile) {
        beginResetModel();
        m_rows = next;
        rebuildIndex();
        endResetModel();
        if (prevCount != count()) emit countChanged();
        if (summaryChangedNow) emit summaryChanged();
        return;
    }

    // 1. Remove rows whose IDs disappeared.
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

    // 2. Reconcile ordering (moves + inserts) and targeted dataChanged.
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
    if (summaryChangedNow) emit summaryChanged();
}
