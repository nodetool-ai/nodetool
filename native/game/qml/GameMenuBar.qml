pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

// In-window application menu bar for platforms without a global OS menu bar
// (Linux/Windows) and for headless inspection. Driven by GameAppMenu so the
// menu tree stays identical to the macOS native menu bar.
Rectangle {
    id: root
    objectName: "gameMenuBar"

    required property GameAppMenu appMenu

    color: Ui.Theme.surfacePanel
    implicitHeight: visible ? Math.max(Ui.Metrics.compact + Ui.Metrics.xs, row.implicitHeight + Ui.Metrics.micro * 2) : 0

    Accessible.role: Accessible.MenuBar
    Accessible.name: qsTr("Application menu bar")

    RowLayout {
        id: row
        anchors.fill: parent
        anchors.leftMargin: Ui.Metrics.sm
        anchors.rightMargin: Ui.Metrics.sm
        spacing: Ui.Metrics.micro

        Repeater {
            model: root.appMenu.menuIds
            delegate: Ui.EditorButton {
                id: menuButton
                required property string modelData
                required property int index
                objectName: "appMenu_" + modelData
                text: root.appMenu.menuTitles[index]
                accessibleName: text
                variant: Ui.EditorButton.Flat
                density: Ui.EditorButton.Compact
                menuButton: true
                menuExpanded: dropdown.visible
                onClicked: {
                    dropdown.entries = JSON.parse(root.appMenu.menuEntriesJson(modelData))
                    dropdown.openAt(menuButton)
                }

                Ui.ContextMenu {
                    id: dropdown
                    objectName: "appMenuPopup_" + menuButton.modelData
                    onEntryTriggered: actionId => root.appMenu.trigger(actionId)
                }
            }
        }

        Item {
            Layout.fillWidth: true
        }
    }

    Ui.Separator {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
    }
}
