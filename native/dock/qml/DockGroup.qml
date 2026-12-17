pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Window
import NodeTool.Dock
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    required property DockCanvas dock
    required property string groupId
    required property string region
    readonly property list<string> eligible: root.dock.layoutRevision >= 0
        ? root.dock.store.eligiblePanels(root.groupId)
        : []
    readonly property string activePanelId: root.dock.layoutRevision >= 0
        ? root.dock.store.activePanelOfGroup(root.groupId)
        : ""
    readonly property int menuPanelIndex: root.dock.layoutRevision >= 0
        ? root.dock.store.panelIndexInGroup(root.groupId, root.menuPanel)
        : -1
    readonly property real menuWidth: Ui.Metrics.xxxl * 6.875
    property string menuPanel: ""
    property list<string> overflowIds: []
    property string registeredGroupId: ""

    objectName: "dockGroup_" + groupId
    color: Ui.Theme.surfacePanel
    clip: true

    function openMenu(panelId: string, anchor: Item, alignRight: bool): void {
        menuPanel = panelId
        overflowIds = tabs.overflowPanelIds()
        menu.openAt(anchor ? anchor : tabs)
        if (alignRight && anchor && menu.parent) {
            menu.x = Math.max(0, anchor.mapToItem(menu.parent, anchor.width, 0).x - menu.width)
        }
    }
    function tabTarget(x: real, dragged: string): int {
        return tabs.insertionIndex(x, dragged)
    }
    function focusTabOf(panelId: string): void {
        tabs.focusPanelTab(panelId)
    }
    function trackSlot(): void {
        if (!dock) {
            return
        }
        if (registeredGroupId !== "" && registeredGroupId !== groupId) {
            dock.unregisterSlot(registeredGroupId, body)
        }
        registeredGroupId = groupId
        if (groupId !== "") {
            dock.registerSlot(groupId, body, root)
        }
    }

    onGroupIdChanged: trackSlot()
    Component.onCompleted: trackSlot()
    Component.onDestruction: {
        if (dock && registeredGroupId !== "") {
            dock.unregisterSlot(registeredGroupId, body)
        }
    }
    onXChanged: dock.noteGeometry()
    onYChanged: dock.noteGeometry()
    onWidthChanged: dock.noteGeometry()
    onHeightChanged: dock.noteGeometry()

    DockTabStrip {
        id: tabs
        width: parent.width
        height: implicitHeight
        dock: root.dock
        groupView: root
        panels: root.eligible
        activeId: root.activePanelId
    }
    Item {
        id: body
        anchors.top: tabs.bottom
        anchors.bottom: parent.bottom
        width: parent.width
        Accessible.role: Accessible.Pane
        Accessible.name: root.dock.layoutRevision >= 0 ? root.dock.store.panelTitle(root.activePanelId) : root.activePanelId
        DockPanelHeader {
            title: root.dock.layoutRevision >= 0 ? root.dock.store.panelTitle(root.activePanelId) : root.activePanelId
            width: parent.width
            height: implicitHeight
        }
    }
    Binding {
        target: menu
        property: "popupType"
        value: root.dock.menuPopupType
        when: root.dock.menuPopupType >= 0
    }
    Ui.ContextMenu {
        id: menu
        width: Math.min(root.Window.window ? root.Window.window.width : root.menuWidth, root.menuWidth)
        Instantiator {
            active: menu.visible && root.overflowIds.length > 0
            model: root.overflowIds
            onObjectAdded: (index, object) => menu.insertItem(index, object)
            onObjectRemoved: (index, object) => menu.removeItem(object)
            delegate: Ui.MenuItem {
                required property string modelData
                objectName: "dockHiddenTab_" + modelData
                text: root.dock.store.panelTitle(modelData)
                onTriggered: {
                    root.dock.store.activatePanel(modelData)
                    tabs.revealTab(modelData)
                }
            }
        }
        Instantiator {
            active: menu.visible && root.overflowIds.length > 0
            model: 1
            onObjectAdded: (index, object) => menu.insertItem(root.overflowIds.length, object)
            onObjectRemoved: (index, object) => menu.removeItem(object)
            delegate: Ui.MenuSeparator {}
        }
        Ui.MenuItem {
            objectName: "dockMenuClose_" + root.groupId
            text: "Close " + root.dock.store.panelTitle(root.menuPanel)
            enabled: root.dock.store.isPanelClosable(root.menuPanel)
            onTriggered: root.dock.store.hidePanel(root.menuPanel)
        }
        Ui.MenuItem {
            text: root.dock.maximizedGroup !== "" ? "Restore layout" : "Maximize group"
            onTriggered: root.dock.toggleMaximize(root.groupId)
        }
        Ui.MenuItem {
            text: root.region === "left" || root.region === "right" ? "Split below" : "Split right"
            enabled: root.eligible.length > 1
            onTriggered: root.dock.store.splitPanelZone(
                root.menuPanel,
                root.region,
                root.groupId,
                root.region === "left" || root.region === "right" ? "bottom" : "right")
        }
        Ui.MenuItem {
            text: "Move tab left"
            enabled: root.menuPanelIndex > 0
            onTriggered: root.dock.store.movePanelTab(root.menuPanel, root.region, root.groupId, root.menuPanelIndex - 1)
        }
        Ui.MenuItem {
            text: "Move tab right"
            enabled: root.menuPanelIndex >= 0 && root.menuPanelIndex < root.eligible.length - 1
            onTriggered: root.dock.store.movePanelTab(root.menuPanel, root.region, root.groupId, root.menuPanelIndex + 1)
        }
        Ui.MenuSeparator {}
        Instantiator {
            active: menu.visible
            onObjectAdded: (index, object) => menu.addItem(object)
            onObjectRemoved: (index, object) => menu.removeItem(object)
            model: ["left", "right", "bottom", "viewport"]
            delegate: Ui.MenuItem {
                required property string modelData
                text: "Move to " + modelData + " dock"
                enabled: modelData !== root.region
                onTriggered: root.dock.store.movePanelToRegion(root.menuPanel, modelData)
            }
        }
    }
}
