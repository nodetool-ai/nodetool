pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: root
    objectName: "googleDocImportDialog"

    required property DocumentController controller

    title: qsTr("Import Google Doc")
    width: Ui.Metrics.dialogCompactWidth

    function openImport(): void {
        urlField.value = ""
        urlField.text = ""
        root.open()
        urlField.forceActiveFocus(Qt.PopupFocusReason)
    }

    function submitImport(): void {
        const value = urlField.text.trim()
        if (value === "") {
            return
        }
        root.controller.requestGoogleDocImport(value)
        root.close()
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.md

        Ui.Text {
            Layout.fillWidth: true
            text: qsTr("Paste a Google Docs URL or document ID to import its contents into Markdown.")
            role: Ui.Typography.SansBody
            tone: Ui.Text.Secondary
            wrapMode: Text.Wrap
        }

        Ui.TextField {
            id: urlField
            objectName: "googleDocUrlField"
            Layout.fillWidth: true
            placeholderText: qsTr("https://docs.google.com/document/d/...")
            accessibleName: qsTr("Google Doc URL or ID")
            handleReturn: true
            onAccepted: root.submitImport()
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "googleDocCancelButton"
                text: qsTr("Cancel")
                onClicked: root.close()
            }

            Ui.EditorButton {
                objectName: "googleDocImportConfirmButton"
                variant: Ui.EditorButton.Primary
                text: qsTr("Import")
                enabled: urlField.text.trim() !== ""
                onClicked: root.submitImport()
            }
        }
    }
}
