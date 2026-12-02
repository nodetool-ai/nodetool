#pragma once

#include "DockLayoutStore.h"

#include <QObject>
#include <QPointer>
#include <QQuickItem>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>
#include <map>

// UI thread only.
// Tracks live dock group body/view items and active drag-overlay geometry in C++
// so QML dock components hold zero untyped `var` state or JS drop-target objects.
class DockSlotRegistry : public QObject {
    Q_OBJECT
    QML_ELEMENT

    Q_PROPERTY(int slotsRevision READ slotsRevision NOTIFY slotsChanged)
    Q_PROPERTY(bool dragActive READ dragActive NOTIFY dragChanged)
    Q_PROPERTY(QString dragKind READ dragKind NOTIFY dragChanged)
    Q_PROPERTY(QString dragRegion READ dragRegion NOTIFY dragChanged)
    Q_PROPERTY(QString dragGroupId READ dragGroupId NOTIFY dragChanged)
    Q_PROPERTY(QString dragZone READ dragZone NOTIFY dragChanged)
    Q_PROPERTY(int dragTabIndex READ dragTabIndex NOTIFY dragChanged)
    Q_PROPERTY(double dragOverlayX READ dragOverlayX NOTIFY dragChanged)
    Q_PROPERTY(double dragOverlayY READ dragOverlayY NOTIFY dragChanged)
    Q_PROPERTY(double dragOverlayWidth READ dragOverlayWidth NOTIFY dragChanged)
    Q_PROPERTY(double dragOverlayHeight READ dragOverlayHeight NOTIFY dragChanged)

public:
    explicit DockSlotRegistry(QObject *parent = nullptr);

    int slotsRevision() const { return m_slotsRevision; }
    bool dragActive() const { return m_dragActive; }
    QString dragKind() const { return m_dragKind; }
    QString dragRegion() const { return m_dragRegion; }
    QString dragGroupId() const { return m_dragGroupId; }
    QString dragZone() const { return m_dragZone; }
    int dragTabIndex() const { return m_dragTabIndex; }
    double dragOverlayX() const { return m_dragOverlayX; }
    double dragOverlayY() const { return m_dragOverlayY; }
    double dragOverlayWidth() const { return m_dragOverlayWidth; }
    double dragOverlayHeight() const { return m_dragOverlayHeight; }

    Q_INVOKABLE void registerSlot(const QString &groupId, QQuickItem *body, QQuickItem *groupView);
    Q_INVOKABLE void unregisterSlot(const QString &groupId, QQuickItem *body);

    Q_INVOKABLE QQuickItem *slotBodyForPanel(
        DockLayoutStore *store,
        const QString &panelId,
        const QString &maximizedGroup) const;
    Q_INVOKABLE bool isPanelActiveInSlot(
        DockLayoutStore *store,
        const QString &panelId,
        const QString &maximizedGroup) const;
    Q_INVOKABLE QQuickItem *groupViewForPanel(
        DockLayoutStore *store,
        const QString &panelId) const;
    Q_INVOKABLE QString groupIdAtItem(QQuickItem *canvas, QQuickItem *item) const;

    Q_INVOKABLE void updateDrag(
        QQuickItem *canvas,
        DockLayoutStore *store,
        const QString &dragPanel,
        double x,
        double y,
        double tabStripHeight,
        double emptyRegionExtent,
        const QString &maximizedGroup);
    Q_INVOKABLE bool finishDrag(DockLayoutStore *store, const QString &dragPanel);
    Q_INVOKABLE void clearDrag();

signals:
    void slotsChanged();
    void dragChanged();

private:
    struct SlotEntry {
        QPointer<QQuickItem> body;
        QPointer<QQuickItem> groupView;
    };

    void setDragState(
        bool active,
        const QString &kind,
        const QString &region,
        const QString &groupId,
        const QString &zone,
        int tabIndex,
        double overlayX,
        double overlayY,
        double overlayWidth,
        double overlayHeight);

    std::map<QString, SlotEntry> m_slots;
    int m_slotsRevision = 0;

    bool m_dragActive = false;
    QString m_dragKind;
    QString m_dragRegion;
    QString m_dragGroupId;
    QString m_dragZone;
    int m_dragTabIndex = 0;
    double m_dragOverlayX = 0.0;
    double m_dragOverlayY = 0.0;
    double m_dragOverlayWidth = 0.0;
    double m_dragOverlayHeight = 0.0;
};
