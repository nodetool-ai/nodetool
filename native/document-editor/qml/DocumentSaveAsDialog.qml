pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: root
    objectName: "documentSaveAsDialog"

    required property DocumentController controller
    property string format: "md"

    readonly property string formatExtension: {
        if (root.format === "txt") return ".txt"
        if (root.format === "html") return ".html"
        if (root.format === "pdf") return ".pdf"
        if (root.format === "google_doc") return ""
        return ".md"
    }

    title: qsTr("Save document as")
    width: Ui.Metrics.dialogCompactWidth

    function openWithDefaults(): void {
        root.format = "md"
        nameField.value = root.controller.title
        nameField.text = root.controller.title
        dirField.value = root.controller.documentDirectory
        dirField.text = root.controller.documentDirectory
        root.open()
        nameField.forceActiveFocus(Qt.PopupFocusReason)
        nameField.selectAll()
    }

    function submitSaveAs(): void {
        const cleanName = nameField.text.trim()
        if (cleanName === "") {
            return
        }
        root.controller.requestSaveAs(root.format, dirField.text.trim(), cleanName)
        root.close()
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.md

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                text: qsTr("Format")
                role: Ui.Typography.SansLabel
                tight: true
            }

            Ui.Select {
                id: formatSelect
                objectName: "saveAsFormatSelect"
                Layout.fillWidth: true
                accessibleName: qsTr("Export format")
                value: root.format
                options: [
                    { label: qsTr("Markdown (.md)"), value: "md" },
                    { label: qsTr("Plain Text (.txt)"), value: "txt" },
                    { label: qsTr("HTML (.html)"), value: "html" },
                    { label: qsTr("PDF (.pdf)"), value: "pdf" },
                    { label: qsTr("Google Doc"), value: "google_doc" }
                ]
                onValueCommitted: v => { root.format = String(v) }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                text: qsTr("File name")
                role: Ui.Typography.SansLabel
                tight: true
            }

            Ui.TextField {
                id: nameField
                objectName: "saveAsNameField"
                Layout.fillWidth: true
                suffix: root.formatExtension
                placeholderText: qsTr("document")
                accessibleName: qsTr("Save as file name")
                handleReturn: true
                onAccepted: root.submitSaveAs()
            }
        }

        ColumnLayout {
            visible: root.format !== "google_doc"
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                text: qsTr("Destination directory")
                role: Ui.Typography.SansLabel
                tight: true
            }

            Ui.TextField {
                id: dirField
                objectName: "saveAsDirectoryField"
                Layout.fillWidth: true
                placeholderText: qsTr("/path/to/folder")
                accessibleName: qsTr("Destination directory")
                handleReturn: true
                onAccepted: root.submitSaveAs()
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "saveAsCancelButton"
                text: qsTr("Cancel")
                onClicked: root.close()
            }

            Ui.EditorButton {
                objectName: "saveAsConfirmButton"
                variant: Ui.EditorButton.Primary
                text: qsTr("Save")
                enabled: nameField.text.trim() !== ""
                onClicked: root.submitSaveAs()
            }
        }
    }
}
