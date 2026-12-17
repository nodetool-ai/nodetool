pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.CodeEditor
import NodeTool.UiPrimitives as Ui

// Spacious code editor dialog for editing a node's code property comfortably.
// Hosted in a modal, resizable QDialog by EditorWindow::showCodeEditorDialog
// so it is independent of both the narrow inspector dock and the canvas inline
// overlay's lifetime.
Rectangle {
    id: root
    objectName: "code-editor-dialog"
    property string value: ""
    property string originalValue
    property bool writable: true
    property string nodeType: ""
    property string title: qsTr("Code")
    property bool wordWrap: false
    property bool copied: false

    readonly property string initialCode: originalValue
    readonly property bool modified: surface.draftText !== initialCode
    readonly property string currentText: surface.draftText
    readonly property string languageLabel: {
        if (nodeType === "nodetool.code.Code") return "JavaScript"
        if (nodeType.includes("python")) return "Python"
        return "Code"
    }
    readonly property string saveShortcutLabel: Qt.platform.os === "osx" ? "⌘Enter" : "Ctrl+Enter"

    signal saveRequested(string value)
    signal cancelRequested()

    color: Ui.Theme.surfaceOverlay
    implicitWidth: Math.round(Ui.Metrics.dialogWidth * 1.35)
    implicitHeight: Math.round(Ui.Metrics.dialogWidth)

    function activate() { surface.focusEditor() }
    function save() {
        if (!writable) return
        if (!modified) {
            cancelRequested()
            return
        }
        saveRequested(surface.draftText)
    }
    function cancel() { cancelRequested() }
    function copyCode() {
        surface.copyAll()
        copied = true
        copiedTimer.restart()
    }

    Timer {
        id: copiedTimer
        interval: 1500
        onTriggered: root.copied = false
    }

    Keys.onPressed: event => {
        const command = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
        if (event.key === Qt.Key_Escape) {
            root.cancel()
            event.accepted = true
        } else if (command && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
            root.save()
            event.accepted = true
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Header bar: icon, title, language & read-only chips, wrap toggle, copy.
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.xl
            Layout.rightMargin: Ui.Metrics.xl
            Layout.topMargin: Ui.Metrics.lg
            Layout.bottomMargin: Ui.Metrics.lg
            spacing: Ui.Metrics.md

            Ui.Icon {
                name: "code"
                size: Ui.Metrics.iconMd
                tone: Ui.Text.Secondary
            }

            Ui.Text {
                objectName: "code-dialog-title"
                Layout.fillWidth: true
                text: root.title
                role: Ui.Typography.SansTitle
                elide: Text.ElideRight
                Accessible.role: Accessible.Heading
                Accessible.name: text
            }

            Ui.Chip {
                objectName: "code-dialog-language"
                variant: Ui.Chip.Tone
                tone: Ui.Text.Info
                text: root.languageLabel
            }

            Ui.Chip {
                objectName: "code-dialog-readonly"
                visible: !root.writable
                variant: Ui.Chip.Tone
                tone: Ui.Text.Warning
                text: qsTr("Read-only")
            }

            Ui.EditorButton {
                objectName: "code-dialog-wrap"
                variant: Ui.EditorButton.Default
                density: Ui.EditorButton.Compact
                iconName: "formatAlignLeft"
                text: qsTr("Wrap")
                accessibleName: qsTr("Toggle word wrap")
                Accessible.checkable: true
                Accessible.checked: root.wordWrap
                active: root.wordWrap
                focusPolicy: Qt.NoFocus
                onClicked: root.wordWrap = !root.wordWrap
            }

            Ui.EditorButton {
                objectName: "code-dialog-copy"
                variant: Ui.EditorButton.Default
                density: Ui.EditorButton.Compact
                iconName: root.copied ? "check" : "copy"
                text: root.copied ? qsTr("Copied") : qsTr("Copy")
                accessibleName: qsTr("Copy code")
                focusPolicy: Qt.NoFocus
                onClicked: root.copyCode()
            }
        }

        Ui.Separator { Layout.fillWidth: true }

        // Main code editing surface.
        CodeEditor {
            id: surface
            objectName: "code-frame"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: Ui.Metrics.md
            value: root.value
            readOnly: !root.writable
            language: root.nodeType.includes("python") ? "python" : "javascript"
            accessibleName: qsTr("Code")
            explicitCommit: true
            gutterPinned: true
            wordWrap: root.wordWrap
            onSaveRequested: root.save()
            onCancelRequested: root.cancel()
        }

        Ui.Separator { Layout.fillWidth: true }

        // Status & action footer.
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.xl
            Layout.rightMargin: Ui.Metrics.xl
            Layout.topMargin: Ui.Metrics.md
            Layout.bottomMargin: Ui.Metrics.md
            spacing: Ui.Metrics.md

            Ui.Text {
                objectName: "code-dialog-cursor"
                text: qsTr("Ln %1, Col %2").arg(surface.cursorLine + 1).arg(surface.cursorColumn + 1)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.lg
            }

            Ui.Text {
                objectName: "code-dialog-lines"
                text: surface.lineCount === 1 ? qsTr("1 line") : qsTr("%1 lines").arg(surface.lineCount)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Item { Layout.fillWidth: true }

            Ui.ShortcutHint {
                objectName: "code-dialog-shortcut-hint"
                text: root.writable
                    ? qsTr("%1 to save · Esc to cancel").arg(root.saveShortcutLabel)
                    : qsTr("Esc to close")
                tight: true
            }

            Ui.EditorButton {
                objectName: "code-dialog-cancel"
                variant: Ui.EditorButton.Default
                text: root.writable ? qsTr("Cancel") : qsTr("Close")
                onClicked: root.cancel()
            }

            Ui.EditorButton {
                objectName: "code-dialog-save"
                variant: Ui.EditorButton.Primary
                text: qsTr("Save")
                enabled: root.writable && root.modified
                disabledReason: !root.writable ? qsTr("Read-only") : qsTr("No changes to save")
                onClicked: root.save()
            }
        }
    }
}
