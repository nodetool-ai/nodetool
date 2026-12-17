pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "documentTextBlock_" + root.blockRow

    required property DocumentController controller
    required property MarkdownBlockModel blocks
    required property int blockRow
    required property string blockId
    required property string kind
    required property string sourceText
    required property int headingLevel
    required property string listType
    property bool readOnly: false
    property real zoom: 1.0

    signal helperActivated(BlockRichTextHelper helper, int row)
    signal helperDeactivated(BlockRichTextHelper helper)
    signal focusBlockRequested(int targetRow, bool atEnd)
    signal selectionAssistRequested(Item anchorItem)

    property bool _syncingFromHelper: false
    property int _listLineCount: 0

    implicitHeight: contentRow.implicitHeight

    function syncFromSource(): void {
        if (root._syncingFromHelper) {
            return
        }
        if (helper.toMarkdown() !== root.sourceText) {
            helper.loadFromMarkdown(root.sourceText)
        }
        root._listLineCount = helper.lineCount()
    }

    function focusAt(atEnd: bool): void {
        editor.forceActiveFocus(Qt.OtherFocusReason)
        editor.cursorPosition = atEnd ? editor.length : 0
    }

    Component.onCompleted: {
        helper.loadFromMarkdown(root.sourceText)
        root._listLineCount = helper.lineCount()
    }

    Component.onDestruction: {
        root.helperDeactivated(helper)
    }

    onSourceTextChanged: root.syncFromSource()
    onKindChanged: root.syncFromSource()
    onHeadingLevelChanged: root.syncFromSource()
    onListTypeChanged: root.syncFromSource()

    BlockRichTextHelper {
        id: helper
        document: editor.textDocument
        blockKind: root.kind
        headingLevel: root.headingLevel
        listType: root.listType
        darkTheme: Ui.Theme.dark
        linkColor: Ui.Theme.accentPrimary
        codeBgColor: Ui.Theme.surfaceInput
        codeFontFamily: Ui.Typography.monoFamily
        baseFontSize: Ui.Typography.pixelSize(Ui.Typography.SansBody) * root.zoom
        cursorPosition: editor.cursorPosition
        selectionStart: editor.selectionStart
        selectionEnd: editor.selectionEnd

        onMarkdownEdited: markdown => {
            if (root.readOnly) {
                return
            }
            root._syncingFromHelper = true
            root.blocks.updateBlockSource(root.blockRow, markdown)
            root._syncingFromHelper = false
            root._listLineCount = helper.lineCount()
            helper.checkMarkdownShortcut()
        }

        onBlockTransformRequested: (nextKind, level, payload) => {
            if (root.readOnly) {
                return
            }
            if (nextKind === "heading") {
                const hashes = "#".repeat(Math.max(1, Math.min(6, level)))
                root.blocks.updateBlockSource(root.blockRow, payload !== "" ? hashes + " " + payload : hashes + " ")
            } else if (nextKind === "quote") {
                root.blocks.updateBlockSource(root.blockRow, payload !== "" ? "> " + payload : "> ")
            } else if (nextKind === "list") {
                if (payload.startsWith("bullet:")) {
                    root.blocks.updateBlockSource(root.blockRow, "- " + payload.slice(7))
                } else if (payload.startsWith("numbered:")) {
                    root.blocks.updateBlockSource(root.blockRow, "1. " + payload.slice(9))
                } else if (payload.startsWith("check:1:")) {
                    root.blocks.updateBlockSource(root.blockRow, "- [x] " + payload.slice(8))
                } else if (payload.startsWith("check:0:")) {
                    root.blocks.updateBlockSource(root.blockRow, "- [ ] " + payload.slice(8))
                } else {
                    root.blocks.toggleListType(root.blockRow, "bullet")
                }
            } else if (nextKind === "rule") {
                root.blocks.updateBlockSource(root.blockRow, "---")
            } else if (nextKind === "fence") {
                root.blocks.updateBlockSource(root.blockRow, "```" + payload + "\n\n```")
            } else if (nextKind === "embed") {
                root.blocks.updateBlockSource(root.blockRow, payload)
            }
        }
    }

    RowLayout {
        id: contentRow
        anchors.left: parent.left
        anchors.right: parent.right
        spacing: Ui.Metrics.sm

        Rectangle {
            id: quoteAccent
            visible: root.kind === "quote"
            Layout.preferredWidth: Ui.Metrics.xs
            Layout.fillHeight: true
            Layout.topMargin: Ui.Metrics.micro
            Layout.bottomMargin: Ui.Metrics.micro
            radius: Ui.Metrics.micro
            color: Ui.Theme.borderStrong
        }

        Column {
            id: taskCheckboxColumn
            visible: root.kind === "list" && root.listType === "check" && root._listLineCount > 0
            Layout.alignment: Qt.AlignTop
            spacing: Ui.Metrics.micro

            Repeater {
                model: taskCheckboxColumn.visible ? root._listLineCount : 0
                delegate: Ui.CheckBox {
                    id: taskCheck
                    required property int index
                    objectName: "taskCheck_" + root.blockRow + "_" + index
                    density: Ui.EditorButton.Compact
                    enabled: !root.readOnly
                    checked: root.sourceText.length >= 0 ? helper.lineTaskChecked(index) : false
                    accessibleName: qsTr("Toggle task item %1").arg(index + 1)
                    onCheckedChangedByUser: _ => {
                        if (!root.readOnly) {
                            root.blocks.toggleTaskItem(root.blockRow, taskCheck.index)
                        }
                    }
                }
            }
        }

        Item {
            Layout.fillWidth: true
            implicitHeight: Math.max(Ui.Metrics.standard, editor.implicitHeight)

            Ui.TextArea {
                id: editor
                objectName: "documentTextArea_" + root.blockRow
                anchors.left: parent.left
                anchors.right: parent.right
                variant: Ui.TextArea.Plain
                readOnly: root.readOnly
                selectByMouse: true
                wrapMode: TextEdit.Wrap
                accessibleName: root.kind === "heading"
                    ? qsTr("Heading %1 block").arg(root.headingLevel)
                    : qsTr("Markdown %1 block").arg(root.kind)

                onActiveFocusChanged: {
                    if (activeFocus) {
                        if (!root.readOnly) {
                            root.controller.setActiveBlock(root.blockRow)
                            root.helperActivated(helper, root.blockRow)
                        }
                    }
                }

                onSelectionStartChanged: {
                    if (activeFocus && !root.readOnly) {
                        root.controller.setBlockSelection(
                            root.blockRow,
                            editor.selectionStart,
                            editor.selectionEnd,
                            editor.selectedText)
                    }
                }

                onSelectionEndChanged: {
                    if (activeFocus && !root.readOnly) {
                        root.controller.setBlockSelection(
                            root.blockRow,
                            editor.selectionStart,
                            editor.selectionEnd,
                            editor.selectedText)
                    }
                }

                Keys.priority: Keys.BeforeItem
                Keys.onPressed: event => {
                    // TextEdit claims Undo/Redo through ShortcutOverride, so the editor-level
                    // Shortcut never fires. Route both to the document history instead.
                    if (event.matches(StandardKey.Undo)) {
                        if (root.controller.canUndo) root.controller.undo()
                        event.accepted = true
                        return
                    }
                    if (event.matches(StandardKey.Redo)) {
                        if (root.controller.canRedo) root.controller.redo()
                        event.accepted = true
                        return
                    }
                    if (event.key === Qt.Key_Up && helper.isOnFirstVisualLine() && root.blockRow > 0) {
                        root.focusBlockRequested(root.blockRow - 1, true)
                        event.accepted = true
                        return
                    }
                    if (event.key === Qt.Key_Down && helper.isOnLastVisualLine() && root.blockRow + 1 < root.blocks.count) {
                        root.focusBlockRequested(root.blockRow + 1, false)
                        event.accepted = true
                        return
                    }
                    if (root.readOnly) {
                        return
                    }
                    if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter)
                            && !(event.modifiers & Qt.ShiftModifier)
                            && (root.kind === "paragraph" || root.kind === "heading")) {
                        const split = helper.splitAtCursor()
                        root.blocks.splitBlock(root.blockRow, split.before, split.after)
                        root.focusBlockRequested(root.blockRow + 1, false)
                        event.accepted = true
                        return
                    }
                    if (event.key === Qt.Key_Backspace
                            && editor.cursorPosition === 0
                            && editor.selectionStart === editor.selectionEnd) {
                        if (root.kind === "heading" || root.kind === "quote") {
                            root.blocks.setBlockKind(root.blockRow, "paragraph", 0)
                            event.accepted = true
                            return
                        }
                        if (root.kind === "list") {
                            root.blocks.toggleListType(root.blockRow, root.listType)
                            event.accepted = true
                            return
                        }
                        if (root.blockRow > 0) {
                            root.blocks.mergeWithPrevious(root.blockRow)
                            root.focusBlockRequested(root.blockRow - 1, true)
                            event.accepted = true
                            return
                        }
                    }
                }
            }
        }

        Ui.ToolbarIconButton {
            id: assistTriggerButton
            objectName: "selectionAssistTrigger_" + root.blockRow
            visible: !root.readOnly && editor.activeFocus && editor.selectedText.length > 0
            Layout.alignment: Qt.AlignTop
            iconName: "autoAwesome"
            accessibleName: qsTr("Ask AI about selection")
            description: qsTr("Open inline assist for selected text")
            onClicked: root.selectionAssistRequested(assistTriggerButton)
        }
    }
}
