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
    property string statusError: ""
    property bool overwritePending: false
    property string overwriteTargetPath: ""

    function formatOptions(supported) {
        const all = [
            { label: qsTr("Markdown (.md)"), value: "md" },
            { label: qsTr("Plain Text (.txt)"), value: "txt" },
            { label: qsTr("HTML (.html)"), value: "html" },
            { label: qsTr("PDF (.pdf)"), value: "pdf" },
            { label: qsTr("Google Doc"), value: "google_doc" }
        ]
        if (!supported || supported.length === 0) {
            return all
        }
        const filtered = []
        for (let i = 0; i < all.length; ++i) {
            for (let j = 0; j < supported.length; ++j) {
                if (supported[j] === all[i].value) {
                    filtered.push(all[i])
                    break
                }
            }
        }
        return filtered.length > 0 ? filtered : all
    }

    readonly property string formatExtension: {
        if (root.format === "txt") return ".txt"
        if (root.format === "html") return ".html"
        if (root.format === "pdf") return ".pdf"
        if (root.format === "google_doc") return ""
        return ".md"
    }

    title: qsTr("Save document as")
    width: Ui.Metrics.dialogCompactWidth

    function resetStatus(): void {
        root.statusError = ""
        root.overwritePending = false
        root.overwriteTargetPath = ""
    }

    function openWithDefaults(): void {
        root.resetStatus()
        const opts = root.formatOptions(root.controller.supportedSaveAsFormats)
        root.format = opts.length > 0 ? opts[0].value : "md"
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
        const allowOverwrite = root.overwritePending
        root.resetStatus()
        root.controller.requestSaveAs(root.format, dirField.text.trim(), cleanName, allowOverwrite)
        if (!root.controller.saveAsManaged) {
            root.close()
        }
    }

    Connections {
        target: root.controller
        function onSaveAsFinished(ok: bool, error: string, overwriteRequired: bool, targetPath: string): void {
            if (!root.opened) {
                return
            }
            if (ok) {
                root.resetStatus()
                root.close()
                return
            }
            root.overwritePending = overwriteRequired
            root.overwriteTargetPath = targetPath
            root.statusError = error !== "" ? error : qsTr("Could not save document.")
        }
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
                options: root.formatOptions(root.controller.supportedSaveAsFormats)
                onValueCommitted: v => {
                    root.format = String(v)
                    root.resetStatus()
                }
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
                onTextEdited: root.resetStatus()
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
                onTextEdited: root.resetStatus()
                onAccepted: root.submitSaveAs()
            }
        }

        Ui.Banner {
            objectName: "saveAsStatusBanner"
            visible: root.statusError !== ""
            Layout.fillWidth: true
            status: root.overwritePending ? Ui.Status.Warning : Ui.Status.Error
            message: root.statusError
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
                variant: root.overwritePending ? Ui.EditorButton.Destructive : Ui.EditorButton.Primary
                text: root.overwritePending ? qsTr("Replace") : qsTr("Save")
                enabled: nameField.text.trim() !== ""
                onClicked: root.submitSaveAs()
            }
        }
    }
}
