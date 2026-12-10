pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentRawBlock_" + root.blockRow

    required property DocumentController controller
    required property MarkdownBlockModel blocks
    required property int blockRow
    required property string blockId
    required property string kind
    required property string sourceText
    property bool readOnly: false
    property bool editing: false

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

    readonly property string kindLabel: {
        if (root.kind === "front_matter") return qsTr("Frontmatter")
        if (root.kind === "html") return qsTr("HTML")
        if (root.kind === "definition") return qsTr("Definition")
        if (root.kind === "indented_code") return qsTr("Indented code")
        return root.kind
    }

    variant: Ui.Surface.Input
    implicitHeight: rawColumn.implicitHeight + Ui.Metrics.md + Ui.Metrics.md

    ColumnLayout {
        id: rawColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Chip {
                variant: Ui.Chip.Tone
                tone: Ui.Text.Secondary
                text: root.kindLabel
            }

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Preserved Markdown")
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.EditorButton {
                objectName: "rawEditToggle_" + root.blockRow
                visible: !root.readOnly
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: root.editing ? "check" : "editOutlined"
                text: root.editing ? qsTr("Done") : qsTr("Edit")
                accessibleName: root.editing ? qsTr("Finish editing raw block") : qsTr("Edit raw block")
                onClicked: {
                    root.controller.setActiveBlock(root.blockRow)
                    if (root.editing) {
                        rawEditor.finishEdit()
                    }
                    root.editing = !root.editing
                }
            }
        }

        Ui.Text {
            visible: !root.editing
            Layout.fillWidth: true
            text: root.sourceText
            role: Ui.Typography.MonoCode
            tone: Ui.Text.Secondary
            wrapMode: Text.Wrap
        }

        Ui.TextArea {
            id: rawEditor
            objectName: "rawBlockEditor_" + root.blockRow
            visible: root.editing && !root.readOnly
            Layout.fillWidth: true
            Layout.preferredHeight: Math.max(Ui.Metrics.touch + Ui.Metrics.touch, implicitHeight)
            role: Ui.Typography.MonoCode
            value: root.sourceText
            accessibleName: qsTr("Edit %1").arg(root.kindLabel)
            Keys.onPressed: event => root.routeHistoryKey(event, rawEditor)
            onValueCommitted: nextText => {
                if (!root.readOnly) {
                    root.blocks.updateBlockSource(root.blockRow, nextText)
                }
            }
        }
    }
}
