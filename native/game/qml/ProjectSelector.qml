pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Window
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

// Active project selector button and menu, matching the node editor's
// ProjectSelector: Personal comes first, followed by named projects and any
// opened local project folder.
Ui.EditorButton {
    id: root
    objectName: "projectSelectorButton"

    required property GameWorkspaceModel workspace
    signal openFolderRequested()

    readonly property real menuWidth: Ui.Metrics.xxxl * 6.875

    text: root.workspace.activeProjectName
    accessibleName: qsTr("Selected project: %1").arg(root.workspace.activeProjectName)
    iconName: "folderOutlined"
    trailingIconName: "arrowDropDown"
    variant: Ui.EditorButton.Flat
    density: Ui.EditorButton.Compact
    menuButton: true
    menuExpanded: projectPopup.visible
    onClicked: {
        root.workspace.refreshProjects()
        projectPopup.openAt(root)
    }

    Ui.ContextMenu {
        id: projectPopup
        objectName: "projectSelectorMenu"
        width: Math.min(root.Window.window ? root.Window.window.width : root.menuWidth, root.menuWidth)

        Ui.MenuHeader {
            text: qsTr("Projects")
        }

        Instantiator {
            active: projectPopup.visible
            onObjectAdded: (index, object) => projectPopup.insertItem(index + 1, object)
            onObjectRemoved: (index, object) => projectPopup.removeItem(object)
            model: root.workspace.projectsModel
            delegate: Ui.MenuItem {
                required property string projectId
                required property string name
                required property bool selected
                width: projectPopup.availableWidth
                height: implicitHeight
                objectName: "projectItem_" + (projectId.length > 0 ? projectId : "personal")
                text: name
                checkable: true
                checked: selected
                onTriggered: root.workspace.selectProject(projectId)
            }
        }

        Ui.MenuSeparator {}

        Ui.MenuItem {
            objectName: "projectOpenFolderItem"
            text: qsTr("Open Project Folder…")
            iconName: "folderOutlined"
            onTriggered: root.openFolderRequested()
        }

        Ui.MenuItem {
            objectName: "projectRefreshItem"
            text: qsTr("Refresh Projects")
            iconName: "refresh"
            enabled: !root.workspace.projectsLoading
            onTriggered: root.workspace.refreshProjects()
        }
    }
}
