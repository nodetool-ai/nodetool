#pragma once

// Typed row-level QAbstractListModel projecting storyboard shots from
// StoryWorkspace. Reconciles edits via beginInsertRows, beginRemoveRows,
// beginMoveRows, and targeted dataChanged instead of full model resets.
//
// Thread affinity: UI thread only.

#include "StoryboardViews.h"

#include <QAbstractListModel>
#include <QHash>
#include <QString>
#include <QVector>
#include <QtQmlIntegration/qqmlintegration.h>

class StoryboardShotModel final : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by StoryWorkspace")
    Q_PROPERTY(int count READ count NOTIFY countChanged)
    Q_PROPERTY(double totalDurationSeconds READ totalDurationSeconds NOTIFY summaryChanged)
    Q_PROPERTY(int clipCount READ clipCount NOTIFY summaryChanged)
    Q_PROPERTY(int stillCount READ stillCount NOTIFY summaryChanged)
    Q_PROPERTY(int unrenderedCount READ unrenderedCount NOTIFY summaryChanged)
public:
    enum Role {
        ShotIdRole = Qt::UserRole + 1,
        SceneIdRole,
        SlugRole,
        ActionRole,
        DescriptionRole,
        DialogueRole,
        NarrationRole,
        MotionRole,
        EndStateRole,
        SoundRole,
        NotesRole,
        CameraFramingRole,
        CameraAngleRole,
        CameraMovementRole,
        CameraLensRole,
        CameraEquipmentRole,
        ShotIndexRole,
        SceneNumberRole,
        ShotNumberInSceneRole,
        CaptionRole,
        DurationSecondsRole,
        StartSecondsRole,
        DurationSourceRole,
        RenderModeRole,
        StatusRole,
        MediaStatusRole,
        FailureReasonRole,
        KeyframeAssetIdRole,
        KeyframeUriRole,
        ClipAssetIdRole,
        ClipUriRole,
        ClipDurationMsRole,
        HasKeyframeRole,
        HasClipRole,
        IsGeneratingRole,
        HasCoveredByRole,
        EntityIdsRole,
        ScriptLineIdsRole,
        LookPresetIdsRole,
        LocationIdRole,
        ViewRole,
    };

    explicit StoryboardShotModel(QObject* parent = nullptr);
    ~StoryboardShotModel() override = default;

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const { return static_cast<int>(m_rows.size()); }
    double totalDurationSeconds() const { return m_totalDurationSeconds; }
    int clipCount() const { return m_clipCount; }
    int stillCount() const { return m_stillCount; }
    int unrenderedCount() const { return m_unrenderedCount; }

    Q_INVOKABLE nt::storyboard::ShotView shotAt(int row) const;
    Q_INVOKABLE nt::storyboard::ShotView shotById(const QString& shotId) const;
    Q_INVOKABLE int indexOfShot(const QString& shotId) const;

    void sync(const QString& documentId, const nt::storyboard::StoryboardProjection& projection);

signals:
    void countChanged();
    void summaryChanged();

private:
    static QList<int> changedRoles(const nt::storyboard::ShotView& prev, const nt::storyboard::ShotView& next);
    void rebuildIndex();

    QString m_documentId;
    QVector<nt::storyboard::ShotView> m_rows;
    QHash<QString, int> m_rowById;
    double m_totalDurationSeconds = 0.0;
    int m_clipCount = 0;
    int m_stillCount = 0;
    int m_unrenderedCount = 0;
};
