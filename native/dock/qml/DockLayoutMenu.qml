pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Window
import NodeTool.Dock
import NodeTool.UiPrimitives as Ui

Ui.EditorButton {
    id: root
    required property DockLayoutStore store
    readonly property real menuWidth: Ui.Metrics.xxxl * 6.875
    // Popup type for the workspace menu. -1 keeps the Ui.ContextMenu default.
    property int menuPopupType: -1
    objectName: "dockLayoutMenu"
    text: store.workspace
    accessibleName: "Workspace layout: " + store.workspace
    variant: Ui.EditorButton.Flat
    density: Ui.EditorButton.Compact
    trailingIconName: "arrowDropDown"
    menuButton: true
    menuExpanded: layoutPopup.visible
    onClicked: layoutPopup.openAt(root)

    Binding {
        target: layoutPopup
        property: "popupType"
        value: root.menuPopupType
        when: root.menuPopupType >= 0
    }
    Ui.ContextMenu {
        id: layoutPopup
        objectName: "dockWorkspacePopup"
        width: Math.min(root.Window.window ? root.Window.window.width : root.menuWidth, root.menuWidth)
        Ui.MenuHeader {
            text: "Workspaces"
        }
        Instantiator {
            active: layoutPopup.visible
            onObjectAdded: (index, object) => layoutPopup.insertItem(index + 1, object)
            onObjectRemoved: (index, object) => layoutPopup.removeItem(object)
            model: root.store.workspaces
            delegate: Ui.MenuItem {
                required property string modelData
                required property int index
                width: layoutPopup.availableWidth
                height: implicitHeight
                objectName: "dockWorkspace_" + modelData
                text: modelData
                shortcutText: "Alt+Shift+" + (index + 1)
                checkable: true
                checked: root.store.workspace === modelData
                onTriggered: root.store.switchWorkspace(index)
            }
        }
        Ui.MenuSeparator {}
        Ui.MenuItem {
            objectName: "dockResetWorkspace"
            text: "Reset to saved layout"
            onTriggered: root.store.resetWorkspace()
        }
        Ui.MenuSeparator {}
        Ui.MenuHeader {
            text: "Panels"
        }
        Instantiator {
            active: layoutPopup.visible
            onObjectAdded: (index, object) => layoutPopup.addItem(object)
            onObjectRemoved: (index, object) => layoutPopup.removeItem(object)
            model: root.store.panelsModel
            delegate: Ui.MenuItem {
                required property string panelId
                required property string title
                required property bool hidden
                required property bool closable
                width: layoutPopup.availableWidth
                height: implicitHeight
                objectName: "dockToggle_" + panelId
                text: title
                checkable: true
                checked: !hidden
                enabled: closable
                onTriggered: {
                    if (checked) {
                        root.store.revealPanel(panelId)
                    } else {
                        root.store.hidePanel(panelId)
                    }
                }
            }
        }
    }
}
