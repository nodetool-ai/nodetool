#pragma once

#include "model/ChangeSet.h"
#include "model/TimelineTypes.h"

#include <QAbstractListModel>
#include <QtQmlIntegration/qqmlintegration.h>

// One row per track, sorted by `index` (row 0 is the top track). The clips of
// a row come from a `LaneClipModel`, and the visible rows from a
// `TrackWindowModel` (DESIGN.md D27, D28).
class TrackListModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by TimelineModel")
    // Some sound track has solo on: the other tracks are not audible.
    Q_PROPERTY(bool anySolo READ anySolo NOTIFY anySoloChanged)

public:
    enum Role {
        TrackIdRole = Qt::UserRole + 1,
        NameRole,
        TypeRole,
        IndexRole,
        VisibleRole,
        LockedRole,
        MutedRole,
        SoloRole,
        HeightPxRole,  // `trackRowHeightPx`: the authored `heightPx`, default 64
        TypedIndexRole,  // 1-based index within the track type (V1, A1)
        ColorRole,
        VolumeRole,
        PanRole,
        AutomationModeRole,
        HasAutomationRole,
        MusicRoleRole,
        InstrumentLabelRole,
    };

    explicit TrackListModel(QObject* parent = nullptr);

    void reset(const nt::Timeline* timeline);
    // The same tracks in a new snapshot (a clip edit): no row changes.
    void rebind(const nt::Timeline* timeline);
    // Tracks edited in place (mute, solo, lock, height, name): rebinds and
    // emits dataChanged for the changed rows from `changes` without comparing `raw`.
    // Returns false when a track was added, removed, reordered or changed type.
    bool refresh(const nt::Timeline* timeline, const ChangeSet& changes);
    const nt::Track* trackAt(int row) const;
    bool anySolo() const { return m_anySolo; }

    int rowCount(const QModelIndex& parent = QModelIndex()) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

signals:
    void trackDocumentChanged(int row);
    void anySoloChanged();

private:
    const nt::Timeline* m_timeline = nullptr;
    std::vector<const nt::Track*> m_rows;
    std::vector<int> m_typedIndex;
    bool m_anySolo = false;
    void updateAnySolo();
};
