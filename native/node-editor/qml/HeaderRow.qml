import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// The workflow document bar under the tab bar: the save state,
// Undo and Redo, the mini-map and inspector
// toggles, and the document commands as icon buttons. See web/src/components/workspace/WorkflowDocumentBar.tsx
// and web/src/components/ui_primitives/DocumentBar.tsx.
Rectangle {
    id: root
    required property WorkflowHeader header
    required property PanelLayout panels
    readonly property string saveStatus: root.header.saveStatus
    // web/src/i18n/locales/en.json: saveState and saveStatus.
    readonly property string saveLabel: {
        if (saveStatus === "saving") {
            return "Saving…"
        }
        if (saveStatus === "dirty") {
            return "Unsaved changes"
        }
        if (saveStatus === "error") {
            return "Not saved"
        }
        if (saveStatus === "conflict") {
            return "Server conflict"
        }
        if (saveStatus === "deleted") {
            return "Server deleted"
        }
        if (saveStatus === "readOnly") {
            return "Read only"
        }
        return "Saved"
    }
    readonly property string saveActionLabel: {
        if (saveStatus === "error") {
            return "Retry"
        }
        if (saveStatus === "conflict" || saveStatus === "deleted") {
            return "Review"
        }
        return ""
    }
    implicitHeight: roles.headerHeight
    color: roles.chrome
    EditorRoles {
        id: roles
    }
    function actionEnabled(name) {
        return root.header.enabledActions.indexOf(name) >= 0
    }

    component HeaderButton: Ui.ToolbarIconButton {
        property string tooltip: text
        accessibleName: tooltip
        implicitWidth: Ui.Metrics.compact
        implicitHeight: Ui.Metrics.compact
        iconSize: Ui.Metrics.iconSm
        iconTone: Ui.Text.Secondary
        iconColor: !enabled ? undefined : active ? Ui.Theme.accentPrimary : hovered ? roles.toolbarIconHover : roles.toolbarIcon
    }

    component SlotDivider: Rectangle {
        implicitWidth: Ui.Metrics.border
        implicitHeight: Ui.Metrics.iconXs
        color: roles.chromeDivider
    }

    Rectangle {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        height: Ui.Metrics.border
        color: roles.chromeDivider
    }

    RowLayout {
        id: bar
        objectName: "header-row"
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.leftMargin: Ui.Metrics.md
        anchors.rightMargin: Ui.Metrics.md
        anchors.verticalCenter: parent.verticalCenter
        anchors.verticalCenterOffset: -Ui.Metrics.border / 2
        spacing: Ui.Metrics.md

        Ui.ListRow {
            id: saveState
            objectName: "header-save-state"
            flat: true
            readonly property string state: root.saveStatus
            readonly property bool canQuickSave: root.saveStatus === "dirty"
            enabled: canQuickSave
            implicitWidth: saveRow.implicitWidth + (canQuickSave ? Ui.Metrics.sm : Ui.Metrics.none)
            implicitHeight: Ui.Metrics.small
            Accessible.role: canQuickSave ? Accessible.Button : Accessible.StaticText
            Accessible.name: root.saveLabel
            onClicked: if (canQuickSave) root.header.runAction("Save")
            Rectangle {
                visible: saveState.canQuickSave && saveState.hovered
                anchors.fill: parent
                anchors.leftMargin: -Ui.Metrics.xs
                anchors.rightMargin: -Ui.Metrics.xs
                radius: Ui.Metrics.xs
                color: roles.microButton
                border.width: Ui.Metrics.border
                border.color: roles.chromeDivider
            }
            Row {
                id: saveRow
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                spacing: Ui.Metrics.xs
                Rectangle {
                    objectName: "header-save-dot"
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.saveStatus !== "saving" && root.saveStatus !== "readOnly"
                    width: Ui.Metrics.md
                    height: Ui.Metrics.md
                    radius: Ui.Metrics.radiusPill
                    color: root.saveStatus === "saved" ? Ui.Theme.statusSuccess : root.saveStatus === "dirty" ? roles.tabModified : Ui.Theme.statusError
                }
                Ui.BusyIndicator {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.saveStatus === "saving"
                    running: visible
                    width: Ui.Metrics.iconXs
                    height: Ui.Metrics.iconXs
                    accessibleName: root.saveLabel
                }
                Ui.Text {
                    objectName: "header-save-label"
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.saveLabel
                    role: Ui.Typography.SansCaption
                    domainColor: saveState.canQuickSave && saveState.hovered ? roles.toolbarIconHover : roles.toolbarIcon
                    tight: true
                }
                Ui.Text {
                    visible: saveState.canQuickSave
                    anchors.verticalCenter: parent.verticalCenter
                    text: Qt.platform.os === "osx" ? "⌘S" : "Ctrl+S"
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Disabled
                    tight: true
                }
            }
        }
        Ui.EditorButton {
            objectName: "header-save-action"
            visible: root.saveActionLabel !== ""
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: root.saveActionLabel
            onClicked: {
                if (root.saveStatus === "error") {
                    root.header.saveToServer()
                } else {
                    root.header.openServerSync()
                }
            }
        }

        SlotDivider {
        }
        Row {
            spacing: Ui.Metrics.xs
            HeaderButton {
                objectName: "header-undo"
                text: "Undo"
                iconName: "undo"
                enabled: root.header.canUndo
                onClicked: root.header.undo()
            }
            HeaderButton {
                objectName: "header-redo"
                text: "Redo"
                iconName: "redo"
                enabled: root.header.canRedo
                onClicked: root.header.redo()
            }
        }

        SlotDivider {
        }
        Row {
            spacing: Ui.Metrics.xs
            HeaderButton {
                objectName: "header-mini-map"
                text: "Mini map"
                iconName: "map"
                active: root.panels.miniMapVisible
                onClicked: root.panels.setMiniMapVisible(!root.panels.miniMapVisible)
            }
            HeaderButton {
                objectName: "header-inspector"
                text: "Toggle inspector"
                iconName: "tune"
                active: root.panels.inspectorVisible
                tooltip: active ? "Hide inspector" : "Show inspector"
                onClicked: root.panels.toggleInspector()
            }
        }

        Item {
            Layout.fillWidth: true
        }
        Row {
            objectName: "header-actions"
            spacing: Ui.Metrics.xs
            HeaderButton {
                objectName: "header-instant-update"
                anchors.verticalCenter: parent.verticalCenter
                text: "Instant update"
                iconName: "autoFixHigh"
                active: root.header.instantUpdate
                enabled: root.actionEnabled("Instant Update: On")
                tooltip: active ? "Instant update is on" : "Instant update is off"
                onClicked: root.header.runAction(active ? "Instant Update: On" : "Instant Update: Off")
            }
            HeaderButton {
                objectName: "header-navigation"
                anchors.verticalCenter: parent.verticalCenter
                visible: root.header.navigationSwitch
                text: "Canvas navigation"
                iconName: root.header.mouseNavigation ? "toolSelect" : "toolHand"
                enabled: root.actionEnabled("Canvas navigation: Mouse")
                tooltip: root.header.mouseNavigation ? "Canvas navigation: Mouse" : "Canvas navigation: Trackpad"
                onClicked: root.header.runAction(tooltip)
            }
            Item {
                width: Ui.Metrics.md
                height: Ui.Metrics.compact
                SlotDivider {
                    anchors.centerIn: parent
                }
            }
            Repeater {
                model: [
                    { name: "Share", icon: "link", id: "share" },
                    { name: "Workflow metadata", icon: "info", id: "metadata" },
                    { name: "Server sync", icon: "sync", id: "server-sync" },
                    { name: "Canvas uploads", icon: "fileUpload", id: "uploads" }
                ]
                HeaderButton {
                    required property var modelData
                    objectName: "header-" + modelData.id
                    anchors.verticalCenter: parent.verticalCenter
                    text: modelData.name
                    iconName: modelData.icon
                    enabled: root.actionEnabled(modelData.name)
                    // Share shows only on a cloud workflow the account owns.
                    visible: modelData.id !== "share" || enabled
                    onClicked: root.header.runAction(modelData.name)
                }
            }
            Item {
                width: Ui.Metrics.md
                height: Ui.Metrics.compact
                SlotDivider {
                    anchors.centerIn: parent
                }
            }
            HeaderButton {
                objectName: "header-command-menu"
                anchors.verticalCenter: parent.verticalCenter
                text: "Command menu"
                iconName: "search"
                enabled: root.actionEnabled("Command menu")
                onClicked: root.header.runAction("Command menu")
            }
        }
    }
}
