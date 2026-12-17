pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "documentTitleHeader"

    required property DocumentController controller
    property bool readOnly: false
    property bool editing: false
    property bool invalidRename: false

    implicitWidth: titleRow.implicitWidth
    implicitHeight: Math.max(Ui.Metrics.standard, titleRow.implicitHeight)

    function startEditing(): void {
        if (root.readOnly) {
            return
        }
        root.invalidRename = false
        root.editing = true
        titleField.value = root.controller.title
        titleField.text = root.controller.title
        titleField.forceActiveFocus(Qt.MouseFocusReason)
        titleField.selectAll()
    }

    function commitEditing(): void {
        if (!root.editing) {
            return
        }
        const trimmed = titleField.text.trim()
        if (trimmed === "" || trimmed === root.controller.title) {
            root.invalidRename = false
            root.editing = false
            return
        }
        if (root.controller.renameTitle(trimmed)) {
            root.invalidRename = false
            root.editing = false
        } else {
            root.invalidRename = true
        }
    }

    function cancelEditing(): void {
        root.invalidRename = false
        root.editing = false
        titleField.value = root.controller.title
        titleField.text = root.controller.title
    }

    RowLayout {
        id: titleRow
        anchors.fill: parent
        spacing: Ui.Metrics.xs

        Ui.ListRow {
            id: titleButton
            objectName: "documentTitleButton"
            visible: !root.editing
            flat: true
            enabled: !root.readOnly
            accessibleName: qsTr("Document title: %1").arg(root.controller.title)
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.comfortable
            onClicked: root.startEditing()

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.sm
                anchors.rightMargin: Ui.Metrics.sm
                spacing: Ui.Metrics.sm

                Ui.Text {
                    id: titleText
                    objectName: "documentTitleText"
                    Layout.fillWidth: true
                    text: root.controller.title !== "" ? root.controller.title : qsTr("Untitled")
                    role: Ui.Typography.SansTitle
                    weight: Font.DemiBold
                    tone: root.controller.title !== "" ? Ui.Text.Primary : Ui.Text.Secondary
                    elide: Text.ElideRight
                    tight: true
                }

                Ui.Chip {
                    objectName: "documentExtensionBadge"
                    visible: root.controller.extension !== ""
                    variant: Ui.Chip.Tone
                    tone: Ui.Text.Secondary
                    text: root.controller.extension
                }
            }
        }

        Ui.TextField {
            id: titleField
            objectName: "documentTitleField"
            visible: root.editing
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.comfortable
            role: Ui.Typography.SansTitle
            density: Ui.EditorButton.Comfortable
            value: root.controller.title
            placeholderText: qsTr("Document title")
            accessibleName: qsTr("Edit document title")
            valid: !root.invalidRename
            errorText: root.invalidRename ? qsTr("Title cannot be empty or contain slashes") : ""
            handleReturn: true
            handleEscape: true
            onAccepted: root.commitEditing()
            onValueCommitted: _ => root.commitEditing()
            onEditCanceled: root.cancelEditing()
            onActiveFocusChanged: {
                if (!activeFocus && root.editing) {
                    root.commitEditing()
                }
            }
        }

        Ui.Chip {
            visible: root.editing && root.controller.extension !== ""
            variant: Ui.Chip.Tone
            tone: Ui.Text.Secondary
            text: root.controller.extension
        }
    }
}
