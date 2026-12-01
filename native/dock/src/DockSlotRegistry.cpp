#include "DockSlotRegistry.h"

#include <QMetaObject>
#include <QPointF>
#include <cmath>

DockSlotRegistry::DockSlotRegistry(QObject *parent)
    : QObject(parent) {}

void DockSlotRegistry::registerSlot(const QString &groupId, QQuickItem *body, QQuickItem *groupView) {
    if (groupId.isEmpty() || body == nullptr || groupView == nullptr) {
        return;
    }
    const auto it = m_slots.find(groupId);
    if (it != m_slots.end() && it->second.body == body && it->second.groupView == groupView) {
        return;
    }
    m_slots[groupId] = SlotEntry{body, groupView};
    ++m_slotsRevision;
    emit slotsChanged();
}

void DockSlotRegistry::unregisterSlot(const QString &groupId, QQuickItem *body) {
    const auto it = m_slots.find(groupId);
    if (it == m_slots.end()) {
        return;
    }
    if (it->second.body != body && !it->second.body.isNull()) {
        return;
    }
    m_slots.erase(it);
    ++m_slotsRevision;
    emit slotsChanged();
}

QQuickItem *DockSlotRegistry::slotBodyForPanel(
    DockLayoutStore *store,
    const QString &panelId,
    const QString &maximizedGroup) const {
    if (store == nullptr || panelId.isEmpty() || !store->isPanelShown(panelId)) {
        return nullptr;
    }
    const QString groupId = store->groupIdOfPanel(panelId);
    if (groupId.isEmpty() || (!maximizedGroup.isEmpty() && groupId != maximizedGroup)) {
        return nullptr;
    }
    const auto it = m_slots.find(groupId);
    if (it == m_slots.end() || it->second.body.isNull()) {
        return nullptr;
    }
    return it->second.body.data();
}

bool DockSlotRegistry::isPanelActiveInSlot(
    DockLayoutStore *store,
    const QString &panelId,
    const QString &maximizedGroup) const {
    if (slotBodyForPanel(store, panelId, maximizedGroup) == nullptr) {
        return false;
    }
    const QString groupId = store->groupIdOfPanel(panelId);
    return store->activePanelOfGroup(groupId) == panelId;
}

QQuickItem *DockSlotRegistry::groupViewForPanel(
    DockLayoutStore *store,
    const QString &panelId) const {
    if (store == nullptr || panelId.isEmpty()) {
        return nullptr;
    }
    const QString groupId = store->groupIdOfPanel(panelId);
    if (groupId.isEmpty()) {
        return nullptr;
    }
    const auto it = m_slots.find(groupId);
    if (it == m_slots.end() || it->second.groupView.isNull()) {
        return nullptr;
    }
    return it->second.groupView.data();
}

QString DockSlotRegistry::groupIdAtItem(QQuickItem *canvas, QQuickItem *item) const {
    if (canvas == nullptr || item == nullptr) {
        return {};
    }
    const QPointF center = item->mapToItem(canvas, QPointF(item->width() / 2.0, item->height() / 2.0));
    for (const auto &[groupId, entry] : m_slots) {
        QQuickItem *groupView = entry.groupView.data();
        if (groupView == nullptr || !groupView->isVisible()) {
            continue;
        }
        const QPointF local = groupView->mapFromItem(canvas, center);
        if (local.x() >= 0.0 && local.y() >= 0.0
            && local.x() <= groupView->width() && local.y() <= groupView->height()) {
            return groupId;
        }
    }
    return {};
}

void DockSlotRegistry::updateDrag(
    QQuickItem *canvas,
    DockLayoutStore *store,
    const QString &dragPanel,
    double x,
    double y,
    double tabStripHeight,
    double emptyRegionExtent,
    const QString &maximizedGroup) {
    if (canvas == nullptr || store == nullptr || dragPanel.isEmpty()
        || !std::isfinite(x) || !std::isfinite(y)
        || x < 0.0 || y < 0.0 || x > canvas->width() || y > canvas->height()) {
        clearDrag();
        return;
    }

    const QStringList edgeRegions = {QStringLiteral("left"), QStringLiteral("right"), QStringLiteral("bottom")};
    for (const QString &region : edgeRegions) {
        if (!store->visibleGroupIds(region, maximizedGroup).isEmpty()) {
            continue;
        }
        const bool hit = (region == QStringLiteral("left") && x < emptyRegionExtent)
            || (region == QStringLiteral("right") && x > canvas->width() - emptyRegionExtent)
            || (region == QStringLiteral("bottom") && y > canvas->height() - emptyRegionExtent);
        if (!hit) {
            continue;
        }
        const double ow = region == QStringLiteral("bottom") ? canvas->width() : emptyRegionExtent;
        const double oh = region == QStringLiteral("bottom") ? emptyRegionExtent : canvas->height();
        const double ox = region == QStringLiteral("right") ? canvas->width() - ow : 0.0;
        const double oy = region == QStringLiteral("bottom") ? canvas->height() - oh : 0.0;
        setDragState(
            true,
            QStringLiteral("region"),
            region,
            QString(),
            QStringLiteral("center"),
            0,
            ox,
            oy,
            ow,
            oh);
        return;
    }

    const QPointF canvasPoint(x, y);
    for (const auto &[groupId, entry] : m_slots) {
        QQuickItem *body = entry.body.data();
        QQuickItem *groupView = entry.groupView.data();
        if (body == nullptr || groupView == nullptr || !groupView->isVisible()) {
            continue;
        }
        if (!maximizedGroup.isEmpty() && groupId != maximizedGroup) {
            continue;
        }
        const QString region = store->regionOfGroup(groupId);
        if (region.isEmpty()) {
            continue;
        }
        const QPointF local = groupView->mapFromItem(canvas, canvasPoint);
        if (local.x() < 0.0 || local.y() < 0.0
            || local.x() > groupView->width() || local.y() > groupView->height()) {
            continue;
        }

        const QPointF bodyOrigin = canvas->mapFromItem(body, QPointF(0.0, 0.0));
        const double fullWidth = body->width();
        const double fullHeight = body->height();

        if (local.y() < tabStripHeight) {
            int tabIdx = 0;
            QMetaObject::invokeMethod(
                groupView,
                "tabTarget",
                Qt::DirectConnection,
                Q_RETURN_ARG(int, tabIdx),
                Q_ARG(double, local.x()),
                Q_ARG(QString, dragPanel));
            setDragState(
                true,
                QStringLiteral("tab"),
                region,
                groupId,
                QStringLiteral("center"),
                tabIdx,
                bodyOrigin.x(),
                bodyOrigin.y(),
                fullWidth,
                fullHeight);
            return;
        }

        const QPointF bodyLocal = body->mapFromItem(canvas, canvasPoint);
        const bool vertical = region == QStringLiteral("left") || region == QStringLiteral("right");
        const double extent = vertical ? fullHeight : fullWidth;
        const double fraction = extent > 0.0
            ? (vertical ? bodyLocal.y() : bodyLocal.x()) / extent
            : 0.5;
        QString zone = QStringLiteral("center");
        if (fraction < 0.28) {
            zone = vertical ? QStringLiteral("top") : QStringLiteral("left");
        } else if (fraction > 0.72) {
            zone = vertical ? QStringLiteral("bottom") : QStringLiteral("right");
        }

        const double ox = bodyOrigin.x() + (zone == QStringLiteral("right") ? fullWidth / 2.0 : 0.0);
        const double oy = bodyOrigin.y() + (zone == QStringLiteral("bottom") ? fullHeight / 2.0 : 0.0);
        const double ow = (zone == QStringLiteral("left") || zone == QStringLiteral("right")) ? fullWidth / 2.0 : fullWidth;
        const double oh = (zone == QStringLiteral("top") || zone == QStringLiteral("bottom")) ? fullHeight / 2.0 : fullHeight;
        setDragState(
            true,
            QStringLiteral("zone"),
            region,
            groupId,
            zone,
            0,
            ox,
            oy,
            ow,
            oh);
        return;
    }

    clearDrag();
}

bool DockSlotRegistry::finishDrag(DockLayoutStore *store, const QString &dragPanel) {
    const bool active = m_dragActive;
    const QString kind = m_dragKind;
    const QString region = m_dragRegion;
    const QString groupId = m_dragGroupId;
    const QString zone = m_dragZone;
    const int tabIndex = m_dragTabIndex;
    clearDrag();

    if (!active || store == nullptr || dragPanel.isEmpty()) {
        return false;
    }
    if (kind == QStringLiteral("region")) {
        return store->movePanelToRegion(dragPanel, region);
    }
    if (kind == QStringLiteral("tab")) {
        return store->movePanelTab(dragPanel, region, groupId, tabIndex);
    }
    if (kind == QStringLiteral("zone")) {
        return store->splitPanelZone(dragPanel, region, groupId, zone);
    }
    return false;
}

void DockSlotRegistry::clearDrag() {
    setDragState(false, QString(), QString(), QString(), QString(), 0, 0.0, 0.0, 0.0, 0.0);
}

void DockSlotRegistry::setDragState(
    bool active,
    const QString &kind,
    const QString &region,
    const QString &groupId,
    const QString &zone,
    int tabIndex,
    double overlayX,
    double overlayY,
    double overlayWidth,
    double overlayHeight) {
    if (m_dragActive == active
        && m_dragKind == kind
        && m_dragRegion == region
        && m_dragGroupId == groupId
        && m_dragZone == zone
        && m_dragTabIndex == tabIndex
        && m_dragOverlayX == overlayX
        && m_dragOverlayY == overlayY
        && m_dragOverlayWidth == overlayWidth
        && m_dragOverlayHeight == overlayHeight) {
        return;
    }
    m_dragActive = active;
    m_dragKind = kind;
    m_dragRegion = region;
    m_dragGroupId = groupId;
    m_dragZone = zone;
    m_dragTabIndex = tabIndex;
    m_dragOverlayX = overlayX;
    m_dragOverlayY = overlayY;
    m_dragOverlayWidth = overlayWidth;
    m_dragOverlayHeight = overlayHeight;
    emit dragChanged();
}
