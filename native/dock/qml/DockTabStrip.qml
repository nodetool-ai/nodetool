pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Dock
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "dockTabStrip"
    required property DockCanvas dock
    required property DockGroup groupView
    required property list<string> panels
    required property string activeId
    readonly property alias optionsButton: options
    implicitHeight: Math.max(
        Ui.Metrics.compact,
        Ui.Typography.pixelSize(Ui.Typography.SansLabel) * Ui.Typography.lineHeight(Ui.Typography.SansLabel) + 2 * Ui.Metrics.md)
    color: Ui.Theme.surfaceCanvas
    clip: true

    function insertionIndex(x: real, dragged: string): int {
        let index = 0
        for (let i = 0; i < tabs.count; ++i) {
            const tab = tabs.itemAt(i)
            if (!tab || tab.panelId === dragged) {
                continue
            }
            if (x + tabViewport.contentX < tab.x + tab.width / 2) {
                return index
            }
            ++index
        }
        return index
    }
    function overflowPanelIds(): list<string> {
        const left = tabViewport.contentX
        const right = left + tabViewport.width
        const ids = []
        for (let i = 0; i < tabs.count; ++i) {
            const tab = tabs.itemAt(i)
            if (tab && (tab.x < left - 0.5 || tab.x + tab.width > right + 0.5)) {
                ids.push(tab.panelId)
            }
        }
        return ids
    }
    function revealTab(panelId: string): void {
        for (let i = 0; i < tabs.count; ++i) {
            const tab = tabs.itemAt(i)
            if (!tab || tab.panelId !== panelId) {
                continue
            }
            const room = Math.max(0, tabViewport.contentWidth - tabViewport.width)
            if (tab.x < tabViewport.contentX) {
                tabViewport.contentX = Math.min(room, tab.x)
            } else if (tab.x + tab.width > tabViewport.contentX + tabViewport.width) {
                tabViewport.contentX = Math.min(room, tab.x + tab.width - tabViewport.width)
            }
            return
        }
    }
    function focusTab(index: int): void {
        if (tabs.count <= 0) {
            return
        }
        const tab = tabs.itemAt((index + tabs.count) % tabs.count)
        if (!tab) {
            return
        }
        root.dock.store.activatePanel(tab.panelId)
        tab.forceActiveFocus()
        revealTab(tab.panelId)
    }
    function focusPanelTab(panelId: string): void {
        for (let i = 0; i < tabs.count; ++i) {
            const tab = tabs.itemAt(i)
            if (tab && tab.panelId === panelId) {
                tab.forceActiveFocus()
                revealTab(panelId)
                return
            }
        }
    }

    onActiveIdChanged: Qt.callLater(() => revealTab(activeId))
    onWidthChanged: Qt.callLater(() => revealTab(activeId))

    Rectangle {
        anchors.bottom: parent.bottom
        width: parent.width
        height: Ui.Metrics.border
        color: Ui.Theme.borderSubtle
    }
    Flickable {
        id: tabViewport
        width: Math.max(0, parent.width - options.width - maximize.width)
        height: parent.height
        contentWidth: tabRow.width
        contentHeight: height
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick

        Row {
            id: tabRow
            height: parent.height
            Repeater {
                id: tabs
                model: root.panels.length
                delegate: Rectangle {
                    id: tab
                    required property int index
                    readonly property string panelId: index >= 0 && index < root.panels.length ? root.panels[index] : ""
                    readonly property bool selected: root.activeId === panelId
                    readonly property bool closable: root.dock.layoutRevision >= 0 && root.dock.store.isPanelClosable(panelId)
                    readonly property bool showClose: closable && selected
                    objectName: "dockTab_" + panelId
                    width: Math.min(
                        Ui.Metrics.small * 10 + Ui.Metrics.md,
                        title.implicitWidth + Ui.Metrics.md * 2 + (glyph.visible ? glyph.width + Ui.Metrics.sm : 0) + (showClose ? Ui.Metrics.compact : 0))
                    height: selected ? root.height : root.height - Ui.Metrics.border
                    color: selected ? Ui.Theme.surfacePanel : hover.containsMouse ? Ui.Theme.actionHover : Ui.Theme.surfaceCanvas
                    activeFocusOnTab: selected || activeFocus
                    Accessible.role: Accessible.PageTab
                    Accessible.name: root.dock.layoutRevision >= 0 ? root.dock.store.panelTitle(panelId) : panelId
                    Accessible.selected: selected
                    Accessible.onPressAction: tab.activate()

                    function activate(): void {
                        root.dock.store.activatePanel(panelId)
                        forceActiveFocus()
                    }

                    Ui.Icon {
                        id: glyph
                        x: Ui.Metrics.md
                        anchors.verticalCenter: parent.verticalCenter
                        name: root.dock.layoutRevision >= 0 ? root.dock.store.panelIcon(tab.panelId) : ""
                        visible: name !== ""
                        tone: tab.selected ? Ui.Text.Primary : Ui.Text.Secondary
                    }
                    Ui.Text {
                        id: title
                        x: glyph.visible ? glyph.x + glyph.width + Ui.Metrics.sm : Ui.Metrics.md
                        anchors.verticalCenter: parent.verticalCenter
                        width: parent.width - x - Ui.Metrics.md - (tab.showClose ? Ui.Metrics.compact : 0)
                        text: root.dock.layoutRevision >= 0 ? root.dock.store.panelTitle(tab.panelId) : tab.panelId
                        elide: Text.ElideRight
                        role: Ui.Typography.SansLabel
                        tone: tab.selected ? Ui.Text.Primary : Ui.Text.Secondary
                    }
                    Rectangle {
                        anchors.right: parent.right
                        width: Ui.Metrics.border
                        height: parent.height
                        color: Ui.Theme.borderSubtle
                    }
                    Ui.Tooltip {
                        objectName: "dockTabTitleTooltip"
                        trigger: tab
                        visible: title.truncated && (hover.containsMouse || tab.activeFocus) && !hover.pressed && root.dock.dragPanel === ""
                        text: title.text
                    }
                    Rectangle {
                        width: parent.width
                        height: Ui.Metrics.micro
                        color: tab.activeFocus ? Ui.Theme.accentPrimary : Ui.Theme.actionDisabled
                        visible: tab.selected
                    }
                    MouseArea {
                        id: hover
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.MiddleButton
                        preventStealing: true
                        cursorShape: dragged && root.dock.dragPanel === tab.panelId ? Qt.ClosedHandCursor : Qt.ArrowCursor
                        property point start
                        property bool dragged: false
                        onPressed: event => {
                            start = mapToItem(root.dock, event.x, event.y)
                            dragged = false
                            if (event.button === Qt.LeftButton) {
                                tab.activate()
                            }
                        }
                        onPositionChanged: event => {
                            if (!pressed || !(pressedButtons & Qt.LeftButton)) {
                                return
                            }
                            const point = mapToItem(root.dock, event.x, event.y)
                            if (!dragged && Math.hypot(point.x - start.x, point.y - start.y) >= Ui.Metrics.xs) {
                                dragged = true
                                root.dock.beginDrag(tab.panelId)
                            }
                            if (dragged && root.dock.dragPanel === tab.panelId) {
                                root.dock.updateDrag(point.x, point.y)
                            }
                        }
                        onReleased: event => {
                            const wasDragged = dragged
                            dragged = false
                            if (wasDragged) {
                                if (root.dock.dragPanel === tab.panelId) {
                                    root.dock.finishDrag()
                                }
                            } else if (event.button === Qt.MiddleButton && tab.closable) {
                                root.dock.store.hidePanel(tab.panelId)
                            } else if (event.button === Qt.RightButton) {
                                root.groupView.openMenu(tab.panelId, tab, false)
                            }
                        }
                        onCanceled: {
                            const wasDragged = dragged
                            dragged = false
                            if (wasDragged && root.dock.dragPanel === tab.panelId) {
                                root.dock.cancelDrag()
                            }
                        }
                    }
                    Ui.ToolbarIconButton {
                        objectName: "dockTabClose_" + tab.panelId
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        iconName: "close"
                        accessibleName: "Close " + root.dock.store.panelTitle(tab.panelId)
                        visible: tab.showClose
                        focusPolicy: Qt.NoFocus
                        onClicked: root.dock.store.hidePanel(tab.panelId)
                    }
                    Keys.onPressed: event => {
                        if (event.key === Qt.Key_Right) {
                            root.focusTab(index + 1)
                        } else if (event.key === Qt.Key_Left) {
                            root.focusTab(index - 1)
                        } else if (event.key === Qt.Key_Home) {
                            root.focusTab(0)
                        } else if (event.key === Qt.Key_End) {
                            root.focusTab(tabs.count - 1)
                        } else if ((event.key === Qt.Key_Delete || event.key === Qt.Key_Backspace) && tab.closable) {
                            root.dock.store.hidePanel(tab.panelId)
                        } else if (event.key === Qt.Key_Menu || (event.key === Qt.Key_F10 && (event.modifiers & Qt.ShiftModifier))) {
                            root.groupView.openMenu(tab.panelId, tab, false)
                        } else if (event.key === Qt.Key_Space && (event.modifiers & Qt.ShiftModifier)) {
                            root.dock.toggleMaximize(root.groupView.groupId)
                        } else if (event.modifiers === Qt.NoModifier && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
                            tab.activate()
                        } else {
                            return
                        }
                        event.accepted = true
                    }
                }
            }
        }
    }
    Ui.ToolbarIconButton {
        id: maximize
        objectName: "dockMaximize_" + root.groupView.groupId
        anchors.right: options.left
        anchors.verticalCenter: parent.verticalCenter
        readonly property bool maximized: root.dock.maximizedGroup === root.groupView.groupId
        accessibleName: maximized ? "Restore layout" : "Maximize panel"
        iconName: maximized ? "fullscreenExit" : "fullscreen"
        onClicked: root.dock.toggleMaximize(root.groupView.groupId)
    }
    Ui.ToolbarIconButton {
        id: options
        objectName: "dockPanelOptions_" + root.groupView.groupId
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        accessibleName: "Panel options"
        iconName: "moreVert"
        onClicked: root.groupView.openMenu(root.activeId, options, true)
    }
}
