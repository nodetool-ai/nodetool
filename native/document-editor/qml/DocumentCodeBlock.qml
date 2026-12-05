pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.CodeEditor
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentCodeBlock_" + root.blockRow

    required property DocumentController controller
    required property MarkdownBlockModel blocks
    required property int blockRow
    required property string blockId
    required property string codeLanguage
    required property string codeBody
    property bool readOnly: false

    // Undo/Redo always act on the document history. A pending field draft is
    // committed first, so it becomes the step that Undo reverts.
    function routeHistoryKey(event, field): void {
        const redo = event.matches(StandardKey.Redo)
        if (!redo && !event.matches(StandardKey.Undo)) {
            return
        }
        if (field && field.editing) {
            field.finishEdit()
        }
        if (redo) {
            root.redoDocument()
        } else {
            root.undoDocument()
        }
        event.accepted = true
    }

    function undoDocument(): void {
        if (root.controller.canUndo) root.controller.undo()
    }

    function redoDocument(): void {
        if (root.controller.canRedo) root.controller.redo()
    }

    variant: Ui.Surface.Input
    implicitHeight: codeColumn.implicitHeight + Ui.Metrics.md + Ui.Metrics.md

    TextEdit {
        id: clipboardBuffer
        visible: false
    }

    function copyCode(): void {
        clipboardBuffer.text = root.codeBody
        clipboardBuffer.selectAll()
        clipboardBuffer.copy()
    }

    ColumnLayout {
        id: codeColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Chip {
                visible: root.readOnly
                variant: Ui.Chip.Tone
                tone: Ui.Text.Secondary
                text: root.codeLanguage !== "" ? root.codeLanguage : qsTr("plain")
            }

            Ui.TextField {
                id: languageField
                objectName: "codeLanguageField_" + root.blockRow
                visible: !root.readOnly
                density: Ui.EditorButton.Compact
                Layout.preferredWidth: Ui.Metrics.touch + Ui.Metrics.touch + Ui.Metrics.xl
                value: root.codeLanguage
                placeholderText: qsTr("language")
                accessibleName: qsTr("Code block language")
                Keys.onPressed: event => root.routeHistoryKey(event, languageField)
                onActiveFocusChanged: {
                    if (activeFocus) {
                        root.controller.setActiveBlock(root.blockRow)
                    }
                }
                onValueCommitted: nextLang => {
                    root.blocks.setCodeBlock(root.blockRow, nextLang.trim(), root.codeBody)
                }
            }

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "codeCopyButton_" + root.blockRow
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "copy"
                text: qsTr("Copy")
                accessibleName: qsTr("Copy code block")
                onClicked: root.copyCode()
            }
        }

        CodeEditor {
            id: codeEditor
            objectName: "codeBlockEditor_" + root.blockRow
            Layout.fillWidth: true
            Layout.preferredHeight: Math.max(
                Ui.Metrics.touch + Ui.Metrics.touch,
                Math.min(Ui.Metrics.dialogCompactWidth, (lineCount + 1) * rowHeight + Ui.Metrics.xl))
            language: root.codeLanguage !== "" ? root.codeLanguage : "plain"
            value: root.codeBody
            readOnly: root.readOnly
            accessibleName: qsTr("Code block source")
            onEditStarted: root.controller.setActiveBlock(root.blockRow)
            externalHistory: true
            onUndoRequested: root.undoDocument()
            onRedoRequested: root.redoDocument()
            onValueCommitted: nextCode => {
                if (!root.readOnly) {
                    root.blocks.setCodeBlock(root.blockRow, root.codeLanguage, nextCode)
                }
            }
        }
    }
}
