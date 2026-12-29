#pragma once

// Typed row-level QAbstractListModel projecting storyboard scenes and their
// shot membership from StoryWorkspace.
//
// Thread affinity: UI thread only.

#include "StoryboardViews.h"

#include <QAbstractListModel>
#include <QHash>
#include <QString>
#include <QVector>
#include <QtQmlIntegration/qqmlintegration.h>

class StoryboardSceneModel final : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by StoryWorkspace")
    Q_PROPERTY(int count READ count NOTIFY countChanged)
public:
    enum Role {
        SceneIdRole = Qt::UserRole + 1,
        SluglineRole,
        LightingRole,
        ActIdRole,
        SceneNumberRole,
        ShotCountRole,
        TotalDurationSecondsRole,
        ShotIdsRole,
        ViewRole,
    };

    explicit StoryboardSceneModel(QObject* parent = nullptr);
    ~StoryboardSceneModel() override = default;

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const { return static_cast<int>(m_rows.size()); }

    Q_INVOKABLE nt::storyboard::SceneView sceneAt(int row) const;
    Q_INVOKABLE nt::storyboard::SceneView sceneById(const QString& sceneId) const;
    Q_INVOKABLE int indexOfScene(const QString& sceneId) const;

    void sync(const QString& documentId, const nt::storyboard::StoryboardProjection& projection);

signals:
    void countChanged();

private:
    static QList<int> changedRoles(const nt::storyboard::SceneView& prev, const nt::storyboard::SceneView& next);
    void rebuildIndex();

    QString m_documentId;
    QVector<nt::storyboard::SceneView> m_rows;
    QHash<QString, int> m_rowById;
};
