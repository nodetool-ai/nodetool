pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Window
import NodeTool.Dock
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    required property DockLayoutStore store
    readonly property DockSlotRegistry slotRegistry: slotReg
    property int geometryEpoch: 0
    property string maximizedGroup: ""
    readonly property real emptyRegionExtent: Ui.Metrics.xl * 8
    property string dragPanel: ""
    property real dragPointerX: 0
    property real dragPointerY: 0
    property point overlayOrigin: Qt.point(0, 0)
    readonly property int layoutEpoch: store.layoutEpoch
    readonly property int layoutRevision: store.layoutRevision
    // Session-only side collapse state: a layout epoch reset or reveal restores it.
    property bool leftCollapsed: false
    property bool rightCollapsed: false
    // Session-only: panels the host leaves out of the current layout without changing it.
    property list<string> suppressedIds: []
    // Popup type for the dock's menus. -1 keeps the Ui.ContextMenu default.
    property int menuPopupType: -1
    readonly property bool hasLeftLayout: root.layoutRevision >= 0 && root.store.regionHasVisiblePanels("left")
    readonly property bool hasRightLayout: root.layoutRevision >= 0 && root.store.regionHasVisiblePanels("right")
    readonly property bool hasBottomLayout: root.layoutRevision >= 0 && root.store.regionHasVisiblePanels("bottom")
    readonly property bool hasLeft: root.layoutRevision >= 0 && root.store.visibleGroupIds("left", root.maximizedGroup).length > 0
    readonly property bool hasRight: root.layoutRevision >= 0 && root.store.visibleGroupIds("right", root.maximizedGroup).length > 0
    readonly property real displayLeft: root.store.displaySideSize(root.width, root.store.requestedLeft)
    readonly property real displayRight: root.store.displaySideSize(root.width, root.store.requestedRight)
    readonly property real displayBottom: root.store.displayBottomSize(root.height, root.store.requestedBottom)
    readonly property real tabStripHeight: Math.max(
        Ui.Metrics.compact,
        Ui.Typography.pixelSize(Ui.Typography.SansLabel) * Ui.Typography.lineHeight(Ui.Typography.SansLabel) + 2 * Ui.Metrics.md)
    // Animated fractions: 1 shows a side, maxT 1 fills the canvas with the maximized region.
    property real leftShown: leftCollapsed ? 0 : 1
    property real rightShown: rightCollapsed ? 0 : 1
    property real maxT: maximizedGroup !== "" ? 1 : 0
    property string maximizedRegion: ""

    Behavior on leftShown {
        enabled: !Ui.Theme.reducedMotion
        NumberAnimation { duration: Ui.Metrics.motionNormal; easing.type: Easing.OutCubic }
    }
    Behavior on rightShown {
        enabled: !Ui.Theme.reducedMotion
        NumberAnimation { duration: Ui.Metrics.motionNormal; easing.type: Easing.OutCubic }
    }
    Behavior on maxT {
        enabled: !Ui.Theme.reducedMotion
        NumberAnimation { duration: Ui.Metrics.motionNormal; easing.type: Easing.OutCubic }
    }

    readonly property real leftExtent: hasLeftLayout ? displayLeft * leftShown : 0
    readonly property real rightExtent: hasRightLayout ? displayRight * rightShown : 0
    readonly property real bottomExtent: hasBottomLayout ? displayBottom : 0
    readonly property real leftGap: hasLeftLayout ? Ui.Metrics.sm * leftShown : 0
    readonly property real rightGap: hasRightLayout ? Ui.Metrics.sm * rightShown : 0
    readonly property real bottomGap: bottomExtent > 0 ? Ui.Metrics.sm : 0
    readonly property list<string> visiblePanels: root.layoutRevision >= 0 ? root.store.visiblePanels(root.maximizedGroup) : []

    objectName: "dockCanvas"
    clip: true

    onMaximizedGroupChanged: {
        if (maximizedGroup !== "") {
            maximizedRegion = store.regionOfGroup(maximizedGroup)
        }
        noteGeometry()
    }
    onLayoutEpochChanged: {
        maximizedGroup = ""
        leftCollapsed = false
        rightCollapsed = false
        noteGeometry()
    }
    onLayoutRevisionChanged: {
        restoreMissingMaximizedGroup()
        noteGeometry()
    }
    onXChanged: noteGeometry()
    onYChanged: noteGeometry()
    onWidthChanged: noteGeometry()
    onHeightChanged: noteGeometry()
    onLeftExtentChanged: noteGeometry()
    onRightExtentChanged: noteGeometry()
    onBottomExtentChanged: noteGeometry()
    onMaxTChanged: noteGeometry()
    onGeometryEpochChanged: {
        if (dragPanel !== "") {
            syncOverlayOrigin()
        }
    }
    onVisibleChanged: {
        if (!visible && dragPanel !== "") {
            cancelDrag()
        }
    }

    function noteGeometry(): void {
        geometryTick.request()
    }
    function syncOverlayOrigin(): void {
        const target = dragOverlayLayer.parent
        if (!target || target === root) {
            overlayOrigin = Qt.point(0, 0)
            return
        }
        overlayOrigin = root.mapToItem(target, 0, 0)
    }
    function dragDestinationText(): string {
        if (!slotReg.dragActive) {
            return ""
        }
        if (slotReg.dragKind === "region") {
            return slotReg.dragRegion
        }
        if (slotReg.dragKind === "tab" || slotReg.dragZone === "center") {
            return qsTr("this group")
        }
        return qsTr("split %1").arg(slotReg.dragZone)
    }
    function lerp(from: real, to: real): real {
        return from + (to - from) * maxT
    }
    function maximizedTarget(region: string, normal: real, full: real): real {
        return lerp(normal, maximizedRegion === region ? full : 0)
    }
    function registerSlot(groupId: string, body: Item, groupView: Item): void {
        slotReg.registerSlot(groupId, body, groupView)
        noteGeometry()
    }
    function unregisterSlot(groupId: string, body: Item): void {
        slotReg.unregisterSlot(groupId, body)
        noteGeometry()
    }
    function restoreMissingMaximizedGroup(): void {
        if (maximizedGroup !== "" && !store.isGroupVisible(maximizedGroup)) {
            maximizedGroup = ""
        }
    }
    function groupIdAt(item: Item): string {
        return slotReg.groupIdAtItem(root, item)
    }
    function activePanelOfGroup(groupId: string): string {
        return store.activePanelOfGroup(groupId)
    }
    function groupIdOfPanel(panelId: string): string {
        return store.groupIdOfPanel(panelId)
    }
    function revealPanel(panelId: string): bool {
        if (!store.canShowPanel(panelId)) {
            return false
        }
        store.revealPanel(panelId)
        if (!store.isPanelShown(panelId)) {
            return false
        }
        const groupId = store.groupIdOfPanel(panelId)
        const region = store.regionOfGroup(groupId)
        if (region === "left") {
            leftCollapsed = false
        }
        if (region === "right") {
            rightCollapsed = false
        }
        if (maximizedGroup !== "" && groupId !== maximizedGroup) {
            maximizedGroup = ""
        }
        return true
    }
    function focusPanelTab(panelId: string): void {
        const groupView = slotReg.groupViewForPanel(store, panelId)
        if (groupView) {
            groupView.focusTabOf(panelId)
        }
    }
    function toggleSide(side: string): void {
        if (side === "left") {
            leftCollapsed = !leftCollapsed
        } else if (side === "right") {
            rightCollapsed = !rightCollapsed
        }
    }
    function toggleMaximize(groupId: string): void {
        maximizedGroup = maximizedGroup !== "" ? "" : groupId
    }
    function beginDrag(panelId: string): void {
        dragPointerX = 0
        dragPointerY = 0
        syncOverlayOrigin()
        dragPanel = panelId
        slotReg.clearDrag()
    }
    function cancelDrag(): void {
        dragPanel = ""
        slotReg.clearDrag()
    }
    function updateDrag(x: real, y: real): void {
        if (dragPanel === "") {
            return
        }
        syncOverlayOrigin()
        dragPointerX = x
        dragPointerY = y
        slotReg.updateDrag(root, store, dragPanel, x, y, tabStripHeight, emptyRegionExtent, maximizedGroup)
    }
    function finishDrag(): void {
        const id = dragPanel
        dragPanel = ""
        slotReg.finishDrag(store, id)
    }

    Keys.onEscapePressed: event => {
        if (dragPanel !== "") {
            cancelDrag()
        } else {
            event.accepted = false
        }
    }

    Binding {
        target: root.store
        property: "suppressedIds"
        value: root.suppressedIds
    }
    DockSlotRegistry {
        id: slotReg
    }
    DockPolishTick {
        id: geometryTick
        onTick: ++root.geometryEpoch
    }

    DockRegionView {
        dock: root
        region: "left"
        z: root.maxT > 0 && root.maximizedRegion !== "left" ? -Ui.Metrics.layerOverlay : Ui.Metrics.layerContent
        width: root.maximizedTarget("left", root.leftExtent, root.width)
        height: root.height
    }
    DockRegionView {
        dock: root
        region: "right"
        z: root.maxT > 0 && root.maximizedRegion !== "right" ? -Ui.Metrics.layerOverlay : Ui.Metrics.layerContent
        width: root.maximizedTarget("right", root.rightExtent, root.width)
        x: root.width - width
        height: root.height
    }
    Item {
        id: center
        readonly property bool holdsMaximized: root.maximizedRegion === "viewport" || root.maximizedRegion === "bottom"
        onXChanged: root.noteGeometry()
        onYChanged: root.noteGeometry()
        z: root.maxT > 0 && !holdsMaximized ? -Ui.Metrics.layerOverlay : Ui.Metrics.layerContent
        x: root.lerp(root.leftExtent + root.leftGap, holdsMaximized ? 0 : root.leftExtent + root.leftGap)
        width: root.lerp(
            Math.max(0, root.width - root.leftExtent - root.leftGap - root.rightExtent - root.rightGap),
            holdsMaximized ? root.width : 0)
        height: root.height

        DockRegionView {
            dock: root
            region: "viewport"
            width: center.width
            height: root.maximizedTarget("viewport", Math.max(0, root.height - root.bottomExtent - root.bottomGap), root.height)
        }
        DockRegionView {
            dock: root
            region: "bottom"
            height: root.maximizedTarget("bottom", root.bottomExtent, root.height)
            y: root.height - height
            width: center.width
        }
        DockResizeHandle {
            objectName: "dockResize_bottom"
            visible: root.maximizedGroup === "" && root.bottomExtent > 0
            x: 0
            y: root.height - root.bottomExtent - height
            width: center.width
            height: Ui.Metrics.sm
            vertical: false
            invert: true
            value: root.bottomExtent
            minimum: 80
            maximum: Math.max(80, Math.min(1000, root.height * root.store.bottomMaxRatio))
            label: "Resize " + root.store.editorLabel + " bottom dock panels"
            onResizeStarted: root.store.beginResize()
            onResizeFinished: canceled => root.store.finishResize(canceled)
            onResizeRequested: next => root.store.resizeRegion("bottom", next, root.width, root.height)
        }
    }
    Repeater {
        model: ["left", "right"]
        delegate: DockResizeHandle {
            required property string modelData
            objectName: "dockResize_" + modelData
            visible: root.maximizedGroup === "" && (modelData === "left" ? root.leftExtent : root.rightExtent) > 0
            x: modelData === "left" ? root.leftExtent : root.width - root.rightExtent - width
            width: Ui.Metrics.sm
            height: root.height
            invert: modelData === "right"
            value: modelData === "left" ? root.leftExtent : root.rightExtent
            maximum: Math.max(100, Math.min(1600, root.width / 3))
            label: "Resize " + root.store.editorLabel + " " + modelData + " dock panels"
            onResizeStarted: root.store.beginResize()
            onResizeFinished: canceled => root.store.finishResize(canceled)
            onResizeRequested: next => root.store.resizeRegion(modelData, next, root.width, root.height)
        }
    }
    // Parented to the window content item so drag previews render above sibling
    // StablePanelHost panels while remaining beneath modal/context popups in Overlay.overlay.
    Item {
        id: dragOverlayLayer
        objectName: "dockDragOverlayLayer"
        parent: root.Window.contentItem ? root.Window.contentItem : root
        visible: root.visible && root.dragPanel !== ""
        z: Ui.Metrics.layerOverlay
        x: root.overlayOrigin.x
        y: root.overlayOrigin.y
        width: root.width
        height: root.height
        onParentChanged: root.syncOverlayOrigin()

        Rectangle {
            id: dockDropOverlay
            objectName: "dockDropOverlay"
            visible: slotReg.dragActive && slotReg.dragOverlayWidth > 0 && slotReg.dragOverlayHeight > 0
            color: Qt.alpha(Ui.Theme.accentPrimary, 0.18)
            border.color: Ui.Theme.accentPrimary
            border.width: Ui.Metrics.micro
            radius: Ui.Metrics.radiusControl
            x: slotReg.dragOverlayX
            y: slotReg.dragOverlayY
            width: slotReg.dragOverlayWidth
            height: slotReg.dragOverlayHeight
        }

        Rectangle {
            id: dockDragPreview
            objectName: "dockDragPreview"
            visible: root.dragPanel !== ""
            readonly property string panelTitle: root.dragPanel !== "" && root.layoutRevision >= 0
                ? root.store.panelTitle(root.dragPanel)
                : ""
            readonly property string panelIcon: root.dragPanel !== "" && root.layoutRevision >= 0
                ? root.store.panelIcon(root.dragPanel)
                : ""
            readonly property string destination: slotReg.dragActive ? root.dragDestinationText() : ""
            readonly property real desiredX: root.dragPointerX + Ui.Metrics.lg
            readonly property real desiredY: root.dragPointerY + Ui.Metrics.lg
            x: Math.max(0, Math.min(Math.max(0, dragOverlayLayer.width - dockDragPreview.width), dockDragPreview.desiredX))
            y: Math.max(0, Math.min(Math.max(0, dragOverlayLayer.height - dockDragPreview.height), dockDragPreview.desiredY))
            width: previewRow.implicitWidth + Ui.Metrics.md * 2
            height: Math.max(Ui.Metrics.compact, previewRow.implicitHeight + Ui.Metrics.xs * 2)
            radius: Ui.Metrics.radiusOverlay
            color: Ui.Theme.surfaceOverlay
            border.color: Ui.Theme.accentPrimary
            border.width: Ui.Metrics.border

            Row {
                id: previewRow
                anchors.centerIn: parent
                spacing: Ui.Metrics.sm

                Ui.Icon {
                    id: previewIcon
                    anchors.verticalCenter: parent.verticalCenter
                    name: dockDragPreview.panelIcon
                    visible: previewIcon.name !== ""
                    tone: Ui.Text.Primary
                }
                Ui.Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: dockDragPreview.panelTitle
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Primary
                }
                Ui.Text {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: dockDragPreview.destination !== ""
                    text: "→ " + dockDragPreview.destination
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                }
            }
        }
    }
}
