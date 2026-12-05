pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.CodeEditor
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "codeEditor"

    property string value: ""
    property string language: "javascript"
    property bool readOnly: false
    property int errorLine: -1
    property string accessibleName: qsTr("Code editor")
    // Wraps long lines. The gutter numbers each source line once.
    property bool wordWrap: false
    // The host commits: focus loss keeps the draft, Ctrl/Cmd+S and
    // Ctrl/Cmd+Enter emit saveRequested(), and Escape emits cancelRequested().
    property bool explicitCommit: false
    // Ctrl/Cmd+Enter commits (or emits saveRequested()). A host that binds
    // Ctrl/Cmd+Enter to its own action turns it off. Ctrl/Cmd+S still commits.
    property bool modEnterCommits: true
    // Keeps the gutter at the left edge during horizontal scroll.
    property bool gutterPinned: false
    // No scroll bars, no gutter divider and no frame until the editor has focus.
    property bool chromeless: false
    // Geometry for a host that lays the editor over text it paints itself.
    // Zero keeps the typography size and the computed gutter width.
    property int textPixelSize: 0
    property real fixedGutterWidth: 0
    property real textInset: Ui.Metrics.md
    property real textPadding: Ui.Metrics.sm
    // When true, Undo/Redo commit the draft and emit undoRequested/redoRequested
    // instead of using the TextEdit's own stack, so a host can own one history.
    property bool externalHistory: false

    property string _syncedValue: ""
    property real _measuredTextWidth: 0

    readonly property bool dirty: editor.text !== root._syncedValue
    readonly property int cursorLine: helper.cursorLine
    readonly property int cursorColumn: helper.cursorColumn
    readonly property int lineCount: helper.lineCount
    readonly property string draftText: editor.text
    readonly property real rowHeight: Math.max(1, editor.positionToRectangle(0).height)
    // Visible gutter rows in wrap mode: 0-based line numbers and their y offsets, index-aligned.
    readonly property list<int> wrappedGutterLineNumbers: root._wrappedLines
    readonly property list<real> wrappedGutterYs: root._wrappedYs
    property list<int> _wrappedLines: []
    property list<real> _wrappedYs: []
    readonly property real gutterWidth: root.fixedGutterWidth > 0 ? root.fixedGutterWidth : root.lineCount >= 1000
        ? Ui.Metrics.xxxl + Ui.Metrics.xl
        : root.lineCount >= 100
            ? Ui.Metrics.xxxl + Ui.Metrics.md
            : Ui.Metrics.xxxl

    signal editStarted()
    signal valuePreviewed(string value)
    signal valueCommitted(string value)
    signal editCanceled()
    signal saveRequested()
    signal cancelRequested()
    signal undoRequested()
    signal redoRequested()

    implicitWidth: Ui.Metrics.panelWidth
    implicitHeight: Ui.Metrics.touch * 6
    color: Ui.Theme.surfaceInput
    radius: Ui.Metrics.radiusControl
    clip: true

    Component.onCompleted: {
        root._syncedValue = root.value
        if (editor.text !== root.value) {
            editor.text = root.value
        }
    }

    onValueChanged: {
        if (!root.dirty) {
            root._syncedValue = root.value
            editor.editing = false
            if (editor.text !== root.value) {
                editor.text = root.value
            }
        }
    }

    function focusEditor(): void {
        editor.forceActiveFocus(Qt.MouseFocusReason)
    }

    function commit(): void {
        if (root.readOnly) {
            return
        }
        if (!editor.editing && !root.dirty) {
            return
        }
        const committed = editor.text
        editor.editing = false
        if (committed !== root._syncedValue) {
            root._syncedValue = committed
            root.valueCommitted(committed)
        } else {
            root.editCanceled()
        }
    }

    function cancel(): void {
        if (!editor.editing && !root.dirty) {
            return
        }
        editor.editing = false
        root._syncedValue = root.value
        if (editor.text !== root.value) {
            editor.text = root.value
        }
        root.editCanceled()
    }

    // Reverts the draft to value without a signal.
    function discardDraft(): void {
        editor.editing = false
        root._syncedValue = root.value
        if (editor.text !== root.value) {
            editor.text = root.value
        }
    }

    // Copies the whole text and keeps the selection and the scroll position.
    function copyAll(): void {
        const start = editor.selectionStart
        const end = editor.selectionEnd
        const savedY = scroll.contentY
        const savedX = scroll.contentX
        editor.selectAll()
        editor.copy()
        if (start !== end) {
            editor.select(start, end)
        } else {
            editor.deselect()
            editor.cursorPosition = start
        }
        scroll.contentY = savedY
        scroll.contentX = savedX
    }

    // Finds the visible source lines in wrap mode. Each line costs one
    // layout query, and only the lines in the viewport are visited.
    function rebuildWrappedGutter(): void {
        if (!root.wordWrap) {
            if (root._wrappedLines.length > 0) {
                root._wrappedYs = []
                root._wrappedLines = []
            }
            return
        }
        const topY = Math.max(0, scroll.contentY - editor.y - root.rowHeight)
        const bottomY = scroll.contentY - editor.y + scroll.height + root.rowHeight
        const first = editor.positionAt(0, topY)
        let line = helper.lineOfPosition(first)
        const lines = []
        const ys = []
        const maxEntries = Math.ceil(Math.max(1, scroll.height) / root.rowHeight) + 6
        while (line < root.lineCount && lines.length < maxEntries) {
            const y = editor.positionToRectangle(helper.lineStartPosition(line)).y
            if (y > bottomY) {
                break
            }
            if (y + root.rowHeight >= topY) {
                lines.push(line)
                ys.push(editor.y + y)
            }
            ++line
        }
        root._wrappedYs = ys
        root._wrappedLines = lines
    }

    onWordWrapChanged: Qt.callLater(rebuildWrappedGutter)

    function resetValue(newText: string): void {
        editor.editing = false
        root._syncedValue = newText
        if (editor.text !== newText) {
            editor.text = newText
        }
    }

    function goToLine(line: int): void {
        const pos = helper.lineStartPosition(line)
        editor.cursorPosition = pos
        const clamped = Math.max(0, Math.min(root.lineCount - 1, line))
        const targetY = Math.max(0, editor.y + clamped * root.rowHeight - scroll.height / 3)
        scroll.contentY = Math.min(Math.max(0, scroll.contentHeight - scroll.height), targetY)
        scroll.contentX = 0
    }

    function ensureCursorVisible(): void {
        const top = editor.y + editor.cursorRectangle.y
        const bottom = top + editor.cursorRectangle.height
        if (top < scroll.contentY) {
            scroll.contentY = Math.max(0, top - Ui.Metrics.sm)
        } else if (bottom > scroll.contentY + scroll.height) {
            scroll.contentY = Math.min(Math.max(0, scroll.contentHeight - scroll.height), bottom + Ui.Metrics.sm - scroll.height)
        }
        const caretX = editor.x + editor.cursorRectangle.x
        if (caretX < scroll.contentX + editor.x) {
            scroll.contentX = Math.max(0, caretX - editor.x)
        } else if (caretX + Ui.Metrics.xl > scroll.contentX + scroll.width) {
            scroll.contentX = Math.min(Math.max(0, scroll.contentWidth - scroll.width), caretX + Ui.Metrics.xl - scroll.width)
        }
    }

    function applyHelperEdit(changed: bool): void {
        if (!changed) {
            return
        }
        if (!editor.editing) {
            editor.editBaseline = root._syncedValue
            editor.editing = true
            root.editStarted()
        }
        if (helper.lastSelectionStart === helper.lastSelectionEnd) {
            editor.cursorPosition = helper.lastSelectionStart
        } else {
            editor.select(helper.lastSelectionStart, helper.lastSelectionEnd)
        }
        root.valuePreviewed(editor.text)
    }

    CodeDocumentHelper {
        id: helper
        document: editor.textDocument
        language: root.language
        dark: Ui.Theme.dark
        cursorPosition: editor.cursorPosition
    }

    Flickable {
        id: scroll
        objectName: "codeScroll"
        anchors.fill: parent
        contentWidth: root.wordWrap ? width : Math.max(width, editor.x + root._measuredTextWidth + Ui.Metrics.xl)
        contentHeight: Math.max(height, editor.height + Ui.Metrics.sm * 2)
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        onContentYChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
        onHeightChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)

        Rectangle {
            objectName: "codeCurrentLine"
            visible: editor.activeFocus && editor.selectionStart === editor.selectionEnd && root.cursorLine !== root.errorLine
            x: 0
            y: editor.y + editor.cursorRectangle.y
            width: scroll.contentWidth
            height: root.rowHeight
            color: Ui.Theme.actionHover
        }

        Rectangle {
            objectName: "codeErrorLine"
            visible: root.errorLine >= 0 && root.errorLine < root.lineCount
            x: 0
            y: editor.y + root.errorLine * root.rowHeight
            width: scroll.contentWidth
            height: root.rowHeight
            color: Ui.Theme.statusErrorSurface
        }

        Ui.TextArea {
            id: editor
            objectName: "codeTextArea"
            x: root.gutterWidth + root.textInset
            y: root.textPadding
            width: root.wordWrap
                ? Math.max(1, scroll.width - x - root.textInset)
                : Math.max(scroll.width - x - root.textInset, root._measuredTextWidth + root.textInset)
            height: Math.max(scroll.height - root.textPadding * 2, contentHeight + root.textPadding)
            value: root._syncedValue
            readOnly: root.readOnly
            role: Ui.Typography.MonoCode
            font.pixelSize: root.textPixelSize > 0 ? root.textPixelSize : Ui.Typography.pixelSize(Ui.Typography.MonoCode)
            font.hintingPreference: Font.PreferNoHinting
            variant: Ui.TextArea.Plain
            wrapMode: root.wordWrap ? TextEdit.WrapAtWordBoundaryOrAnywhere : TextEdit.NoWrap
            selectByMouse: true
            persistentSelection: true
            accessibleName: root.accessibleName
            onContentWidthChanged: {
                const measured = contentWidth
                if (Math.abs(root._measuredTextWidth - measured) > 0.5) {
                    Qt.callLater(() => {
                        if (Math.abs(root._measuredTextWidth - editor.contentWidth) > 0.5) {
                            root._measuredTextWidth = editor.contentWidth
                        }
                    })
                }
            }

            onTextChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
            onWidthChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
            onEditStarted: root.editStarted()
            onValuePreviewed: preview => root.valuePreviewed(preview)
            // In explicit commit mode the host decides, so focus loss keeps the draft.
            onValueCommitted: committed => {
                if (root.explicitCommit) {
                    return
                }
                root._syncedValue = committed
                root.valueCommitted(committed)
            }
            onEditCanceled: {
                if (root.explicitCommit) {
                    return
                }
                if (root._syncedValue !== root.value) {
                    root._syncedValue = root.value
                    editor.text = root.value
                }
                root.editCanceled()
            }
            onCursorRectangleChanged: root.ensureCursorVisible()

            Keys.onPressed: event => {
                const command = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
                // Before the accepted check: the text area accepts the Escape it handles itself.
                if (root.explicitCommit && event.key === Qt.Key_Escape) {
                    root.cancelRequested()
                    event.accepted = true
                    return
                }
                const commitKey = event.key === Qt.Key_S || (root.modEnterCommits && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter))
                if (root.explicitCommit && command && commitKey) {
                    root.saveRequested()
                    event.accepted = true
                    return
                }
                if (event.accepted) {
                    return
                }
                if (root.externalHistory && (event.matches(StandardKey.Undo) || event.matches(StandardKey.Redo))) {
                    const redo = event.matches(StandardKey.Redo)
                    root.commit()
                    if (redo) {
                        root.redoRequested()
                    } else {
                        root.undoRequested()
                    }
                    event.accepted = true
                    return
                }
                if (event.key === Qt.Key_Escape && (editor.editing || root.dirty)) {
                    root.cancel()
                    event.accepted = true
                    return
                }
                if (root.readOnly) {
                    return
                }
                if (command && commitKey) {
                    root.commit()
                    event.accepted = true
                } else if (event.key === Qt.Key_Tab && !command) {
                    const outdent = (event.modifiers & Qt.ShiftModifier) !== 0
                    root.applyHelperEdit(helper.indentSelection(editor.selectionStart, editor.selectionEnd, outdent))
                    event.accepted = true
                } else if (event.key === Qt.Key_Backtab) {
                    root.applyHelperEdit(helper.indentSelection(editor.selectionStart, editor.selectionEnd, true))
                    event.accepted = true
                } else if (command && event.key === Qt.Key_Slash) {
                    root.applyHelperEdit(helper.toggleComments(editor.selectionStart, editor.selectionEnd))
                    event.accepted = true
                } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !command && !(event.modifiers & Qt.ShiftModifier)) {
                    root.applyHelperEdit(helper.autoIndentNewline(editor.selectionStart, editor.selectionEnd))
                    event.accepted = true
                } else if (!command && event.text.length === 1 && editor.selectionStart === editor.selectionEnd && helper.isOvertypeChar(editor.cursorPosition, event.text)) {
                    editor.cursorPosition += 1
                    event.accepted = true
                } else if (!command && event.text.length === 1 && editor.selectionStart === editor.selectionEnd && helper.canAutoPair(editor.cursorPosition, event.text)) {
                    root.applyHelperEdit(helper.insertAutoPair(editor.selectionStart, editor.selectionEnd, event.text))
                    event.accepted = true
                } else if (event.key === Qt.Key_Backspace && editor.selectionStart === editor.selectionEnd && helper.canDeleteEmptyPair(editor.cursorPosition)) {
                    root.applyHelperEdit(helper.deleteEmptyPair(editor.cursorPosition))
                    event.accepted = true
                }
            }
        }

        // After the text, so a pinned gutter covers text scrolled under it.
        Item {
            id: gutter
            objectName: "codeGutter"
            x: root.gutterPinned ? scroll.contentX : 0
            y: 0
            width: root.gutterWidth
            height: scroll.contentHeight
            readonly property int firstVisibleLine: Math.max(0, Math.floor((scroll.contentY - editor.y) / root.rowHeight))
            readonly property int visibleLineSlots: Math.max(1, Math.ceil(scroll.height / root.rowHeight) + 2)

            Rectangle {
                visible: root.gutterPinned
                anchors.fill: parent
                color: Ui.Theme.surfacePanel
            }

            Repeater {
                objectName: "codeWrappedGutterRepeater"
                model: root.wordWrap ? root._wrappedLines.length : 0
                delegate: Ui.Text {
                    required property int index
                    readonly property int line: root._wrappedLines[index] ?? 0
                    text: String(line + 1)
                    x: 0
                    y: root._wrappedYs[index] ?? 0
                    width: root.gutterWidth - root.textInset
                    height: root.rowHeight
                    horizontalAlignment: Text.AlignRight
                    verticalAlignment: Text.AlignVCenter
                    role: Ui.Typography.MonoCode
                    font.pixelSize: root.textPixelSize > 0 ? root.textPixelSize : Ui.Typography.pixelSize(Ui.Typography.MonoCode)
                    tight: true
                    tone: line === root.errorLine ? Ui.Text.Error : line === root.cursorLine && editor.activeFocus ? Ui.Text.Primary : Ui.Text.Secondary
                }
            }

            Repeater {
                id: gutterRepeater
                objectName: "codeGutterRepeater"
                model: root.wordWrap ? 0 : gutter.visibleLineSlots
                delegate: Ui.Text {
                    id: lineLabel
                    required property int index
                    readonly property int line: gutter.firstVisibleLine + index
                    readonly property bool isError: line === root.errorLine
                    readonly property bool isActive: line === root.cursorLine && editor.activeFocus
                    visible: line < root.lineCount
                    text: String(line + 1)
                    x: 0
                    y: editor.y + line * root.rowHeight
                    width: root.gutterWidth - root.textInset
                    height: root.rowHeight
                    horizontalAlignment: Text.AlignRight
                    verticalAlignment: Text.AlignVCenter
                    role: Ui.Typography.MonoCode
                    font.pixelSize: root.textPixelSize > 0 ? root.textPixelSize : Ui.Typography.pixelSize(Ui.Typography.MonoCode)
                    tight: true
                    tone: isError ? Ui.Text.Error : isActive ? Ui.Text.Primary : Ui.Text.Secondary
                }
            }
        }

        Rectangle {
            objectName: "codeGutterDivider"
            visible: !root.chromeless
            x: (root.gutterPinned ? scroll.contentX : 0) + root.gutterWidth
            y: 0
            width: Ui.Metrics.border
            height: scroll.contentHeight
            color: Ui.Theme.borderSubtle
        }
    }

    Ui.ScrollBar {
        id: vScrollBar
        objectName: "codeVerticalScrollBar"
        visible: !root.chromeless
        orientation: Qt.Vertical
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.right: parent.right
        anchors.margins: Ui.Metrics.micro
        size: scroll.visibleArea.heightRatio
        active: scroll.movingVertically || hovered || pressed
        onPositionChanged: {
            if (pressed) {
                scroll.contentY = position * scroll.contentHeight
            }
        }
    }

    Binding {
        target: vScrollBar
        property: "position"
        value: scroll.visibleArea.yPosition
        when: !vScrollBar.pressed
    }

    Ui.ScrollBar {
        id: hScrollBar
        objectName: "codeHorizontalScrollBar"
        visible: !root.chromeless && !root.wordWrap
        orientation: Qt.Horizontal
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.margins: Ui.Metrics.micro
        size: scroll.visibleArea.widthRatio
        active: scroll.movingHorizontally || hovered || pressed
        onPositionChanged: {
            if (pressed) {
                scroll.contentX = position * scroll.contentWidth
            }
        }
    }

    Binding {
        target: hScrollBar
        property: "position"
        value: scroll.visibleArea.xPosition
        when: !hScrollBar.pressed
    }

    Rectangle {
        objectName: "codeFrameBorder"
        anchors.fill: parent
        radius: parent.radius
        color: "transparent"
        border.width: editor.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
        border.color: root.errorLine >= 0 ? Ui.Theme.borderError
            : editor.activeFocus ? Ui.Theme.borderFocus
            : root.chromeless ? "transparent" : Ui.Theme.borderControl
    }
}
