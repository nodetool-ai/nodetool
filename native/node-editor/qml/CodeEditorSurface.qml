pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic as Basic
import NodeTool.UiPrimitives as Ui

// Shared code editing surface: line number gutter, syntax highlighting via
// CodeSyntax.qml, current line highlight, auto-indent, block indent/outdent,
// line comment toggle, bracket/quote pairing, optional word wrap, and
// smooth vertical/horizontal scrolling.
//
// When canvas is true, font and offsets match paintCodeField in NodePainter.cpp
// and the code metrics in NodeLayout.h so activating it moves no text.
// When dialogMode is true, focus loss does not auto-commit, Cmd/Ctrl+Enter
// emits saveRequested(), and Escape emits cancelRequested().
Rectangle {
    id: root
    objectName: "code-frame"
    required property string value
    required property bool writable
    property string nodeType: ""
    property bool canvas: false
    property bool dialogMode: false
    property bool wordWrap: false

    // NodeLayout.h codeFontSize, codePaddingY, codeGutterWidth and codeTextGap.
    readonly property int codeFontSize: 12
    readonly property int codePaddingY: 6
    readonly property int textGap: 8
    readonly property string indentUnit: "  "
    readonly property string commentPrefix: nodeType.startsWith("nodetool.manimgx.") || nodeType.includes("python") ? "# " : "// "
    readonly property real lineHeight: Math.max(1, editor.positionToRectangle(0).height)
    readonly property string currentText: editor.text
    readonly property int lineCount: editor.totalLineCount
    readonly property int cursorLine: editor.cursorLine + 1
    readonly property int cursorColumn: editor.cursorColumn + 1
    readonly property int gutterWidth: root.dialogMode
        ? Math.max(Math.round(Ui.Metrics.touch), (Math.max(3, String(root.lineCount).length) + 1) * Math.round(Ui.Metrics.md) + root.textGap)
        : 32
    // Visible wrapped gutter rows: zero-based line numbers and their y offsets, index-aligned.
    property list<int> wrappedGutterLineNumbers: []
    property list<real> wrappedGutterYs: []

    signal editCanceled()
    signal editStarted()
    signal valueCommitted(string value)
    signal saveRequested()
    signal cancelRequested()

    function focusEditor() { editor.forceActiveFocus(Qt.MouseFocusReason) }
    function finishEdit() { editor.finishEdit() }
    function cancelEdit() { editor.cancelEdit() }
    function discardDraftSilently() {
        if (editor.editing) {
            editor.editing = false
            editor.text = root.value
        }
    }
    function copyAll() {
        const start = editor.selectionStart
        const end = editor.selectionEnd
        const savedY = scroll.contentY
        const savedX = scroll.contentX
        editor.selectAll()
        editor.copy()
        if (start !== end) editor.select(start, end)
        else { editor.deselect(); editor.cursorPosition = start }
        scroll.contentY = savedY
        scroll.contentX = savedX
    }
    // Position of the first newline at or after `from`, or -1.
    function nextNewline(str, from) {
        const pattern = /\n/g
        pattern.lastIndex = from
        const match = pattern.exec(str)
        return match ? match.index : -1
    }
    function rebuildWrappedGutter() {
        if (!root.wordWrap) {
            if (wrappedGutterLineNumbers.length > 0) { wrappedGutterYs = []; wrappedGutterLineNumbers = [] }
            return
        }
        const src = editor.text
        const topY = Math.max(0, scroll.contentY - root.lineHeight)
        const bottomY = scroll.contentY + scroll.height + root.lineHeight
        const approxPos = editor.positionAt(0, topY)
        let pos = editor.lineStart(approxPos)
        let lineNum = editor.countNewlines(src, pos)
        const lineNumbers = []
        const ys = []
        const maxEntries = Math.ceil(Math.max(1, scroll.height) / root.lineHeight) + 6
        while (pos <= src.length && lineNumbers.length < maxEntries) {
            const rect = editor.positionToRectangle(pos)
            if (rect.y > bottomY) break
            if (rect.y + root.lineHeight >= topY) {
                lineNumbers.push(lineNum)
                ys.push(rect.y)
            }
            const nextBreak = nextNewline(src, pos)
            if (nextBreak < 0) break
            pos = nextBreak + 1
            ++lineNum
        }
        wrappedGutterYs = ys
        wrappedGutterLineNumbers = lineNumbers
    }

    onWordWrapChanged: Qt.callLater(rebuildWrappedGutter)

    EditorRoles { id: roles }

    // The transparent overlay sits on the painted field, so the canvas
    // variant paints the card color under the field tint.
    color: root.canvas ? roles.node : Ui.Theme.surfaceInput
    radius: root.canvas ? 6 : Ui.Metrics.radiusControl
    clip: true

    Rectangle {
        anchors.fill: parent
        radius: parent.radius
        color: root.canvas ? roles.field : "transparent"
        border.width: Ui.Metrics.border
        border.color: editor.activeFocus ? Ui.Theme.borderFocus : root.canvas ? "transparent" : Ui.Theme.borderControl
        z: 2
    }

    Flickable {
        id: scroll
        anchors.fill: parent
        contentWidth: root.wordWrap ? width : Math.max(width, editor.x + editor.contentWidth + root.textGap * 2)
        contentHeight: editor.height
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        onContentYChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
        onHeightChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
        Basic.ScrollBar.vertical: Ui.ScrollBar {
            policy: root.canvas ? Basic.ScrollBar.AlwaysOff : Basic.ScrollBar.AsNeeded
        }
        Basic.ScrollBar.horizontal: Ui.ScrollBar {
            policy: (root.canvas || root.wordWrap) ? Basic.ScrollBar.AlwaysOff : Basic.ScrollBar.AsNeeded
        }

        // The current line, under the text.
        Rectangle {
            objectName: "code-current-line"
            visible: editor.activeFocus && editor.selectionStart === editor.selectionEnd
            x: root.dialogMode ? scroll.contentX + root.gutterWidth : 0
            y: editor.cursorRectangle.y
            width: Math.max(0, scroll.contentWidth - x)
            height: root.lineHeight
            color: Ui.Theme.actionHover
        }

        // Only the visible line numbers exist, even for large sources.
        // In dialogMode the gutter stays pinned to the left edge during horizontal scroll.
        Item {
            id: gutter
            x: root.dialogMode ? scroll.contentX : 0
            width: root.gutterWidth
            height: editor.height
            z: root.dialogMode ? 1 : 0
            Rectangle {
                visible: root.dialogMode
                anchors.fill: parent
                color: Ui.Theme.surfacePanel
                Rectangle {
                    anchors.top: parent.top
                    anchors.bottom: parent.bottom
                    anchors.right: parent.right
                    width: Ui.Metrics.border
                    color: Ui.Theme.borderSubtle
                }
            }
            Repeater {
                model: root.wordWrap ? 0 : Math.ceil(scroll.height / root.lineHeight) + 2
                Text {
                    required property int index
                    readonly property int line: Math.max(0, Math.floor((scroll.contentY - editor.topPadding) / root.lineHeight)) + index
                    visible: line < root.lineCount
                    text: String(line + 1)
                    x: 0
                    y: editor.topPadding + line * root.lineHeight
                    width: root.gutterWidth - root.textGap / 2
                    height: root.lineHeight
                    horizontalAlignment: Text.AlignRight
                    verticalAlignment: Text.AlignVCenter
                    font: editor.font
                    color: line === editor.cursorLine && editor.activeFocus ? Ui.Theme.textPrimary : Ui.Theme.textSecondary
                }
            }
            Repeater {
                model: root.wordWrap ? root.wrappedGutterLineNumbers.length : 0
                Text {
                    required property int index
                    readonly property int line: root.wrappedGutterLineNumbers[index] ?? 0
                    text: String(line + 1)
                    x: 0
                    y: root.wrappedGutterYs[index] ?? 0
                    width: root.gutterWidth - root.textGap / 2
                    height: root.lineHeight
                    horizontalAlignment: Text.AlignRight
                    verticalAlignment: Text.AlignVCenter
                    font: editor.font
                    color: line === editor.cursorLine && editor.activeFocus ? Ui.Theme.textPrimary : Ui.Theme.textSecondary
                }
            }
        }

        Ui.TextArea {
            id: editor
            objectName: "code-editor"
            readonly property int totalLineCount: root.wordWrap ? countNewlines(text, text.length) + 1 : Math.max(1, lineCount)
            readonly property int cursorLine: countNewlines(text, cursorPosition)
            readonly property int cursorColumn: cursorPosition - lineStart(cursorPosition)
            x: root.gutterWidth + root.textGap
            width: root.wordWrap
                ? Math.max(1, scroll.width - x - root.textGap)
                : Math.max(scroll.width - x, contentWidth + root.textGap)
            height: Math.max(scroll.height, contentHeight + topPadding + bottomPadding)
            topPadding: root.canvas ? root.codePaddingY : (root.dialogMode ? Ui.Metrics.md : root.codePaddingY)
            bottomPadding: root.canvas ? root.codePaddingY : (root.dialogMode ? Ui.Metrics.md : root.codePaddingY)
            leftPadding: 0
            rightPadding: 0
            value: root.value
            enabled: true
            readOnly: !root.writable
            color: root.writable || root.dialogMode ? Ui.Theme.textPrimary : Ui.Theme.textSecondary
            role: Ui.Typography.MonoCode
            font.pixelSize: root.canvas ? root.codeFontSize : Ui.Typography.pixelSize(Ui.Typography.MonoCode)
            font.hintingPreference: Font.PreferNoHinting
            variant: Ui.TextArea.Plain
            wrapMode: root.wordWrap ? TextEdit.WrapAtWordBoundaryOrAnywhere : TextEdit.NoWrap
            selectByMouse: true
            persistentSelection: true
            accessibleName: "Code"
            onEditCanceled: if (!root.dialogMode) root.editCanceled()
            onEditStarted: if (!root.dialogMode) root.editStarted()
            onValueCommitted: value => { if (!root.dialogMode) root.valueCommitted(value) }
            onTextChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
            onWidthChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)
            onContentHeightChanged: if (root.wordWrap) Qt.callLater(root.rebuildWrappedGutter)

            function countNewlines(str, limit) {
                let count = 0
                let i = root.nextNewline(str, 0)
                while (i >= 0 && i < limit) {
                    ++count
                    i = root.nextNewline(str, i + 1)
                }
                return count
            }
            function beginEdit() {
                if (!editing) { editBaseline = value; editing = true; editStarted() }
            }
            function lineStart(position) {
                return position <= 0 ? 0 : text.lastIndexOf("\n", position - 1) + 1
            }
            // Replaces the whole lines under the selection through one edit.
            function editLines(transform) {
                const start = lineStart(Math.min(selectionStart, selectionEnd))
                const endBreak = root.nextNewline(text, Math.max(selectionStart, selectionEnd - (selectionEnd > selectionStart ? 1 : 0)))
                const end = endBreak < 0 ? text.length : endBreak
                const lines = text.substring(start, end).split("\n")
                const changed = transform(lines).join("\n")
                const caret = cursorPosition
                const single = selectionStart === selectionEnd
                beginEdit()
                remove(start, end)
                insert(start, changed)
                if (single) cursorPosition = Math.max(start, Math.min(start + changed.length, caret + changed.length - (end - start)))
                else select(start, start + changed.length)
            }
            function toggleComment() {
                const prefix = root.commentPrefix
                const bare = prefix.trim()
                editLines(lines => {
                    const commented = lines.some(line => line.trim() !== "")
                        && lines.every(line => line.trim() === "" || line.replace(/^\s+/, "").startsWith(bare))
                    return lines.map(line => {
                        if (line.trim() === "") return line
                        const indent = line.length - line.replace(/^\s+/, "").length
                        if (!commented) return line.substring(0, indent) + prefix + line.substring(indent)
                        const rest = line.substring(indent)
                        return line.substring(0, indent) + rest.substring(rest.startsWith(prefix) ? prefix.length : bare.length)
                    })
                })
            }
            function newLine() {
                const start = lineStart(cursorPosition)
                const before = text.substring(start, cursorPosition)
                const indent = before.match(/^[ \t]*/)[0]
                const opener = /[{\[(:]\s*$/.test(before)
                const closer = /^[}\])]/.test(text.substring(cursorPosition, cursorPosition + 1))
                beginEdit()
                if (selectionStart !== selectionEnd) remove(selectionStart, selectionEnd)
                if (opener && closer) {
                    insert(cursorPosition, "\n" + indent + root.indentUnit + "\n" + indent)
                    cursorPosition -= indent.length + 1
                } else {
                    insert(cursorPosition, "\n" + indent + (opener ? root.indentUnit : ""))
                }
            }
            Keys.onPressed: event => {
                const command = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
                if (event.key === Qt.Key_Escape) {
                    if (root.dialogMode) {
                        root.cancelRequested()
                        event.accepted = true
                    } else if (editing) {
                        cancelEdit()
                        event.accepted = true
                    }
                    return
                }
                if (root.dialogMode && command && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
                    root.saveRequested()
                    event.accepted = true
                    return
                }
                if (readOnly) return
                const pairs = { "(": ")", "[": "]", "{": "}", "\"": "\"", "'": "'", "`": "`" }
                if (event.key === Qt.Key_Tab && selectionStart !== selectionEnd) {
                    editLines(lines => lines.map(line => root.indentUnit + line)); event.accepted = true
                } else if (event.key === Qt.Key_Tab) {
                    beginEdit()
                    insert(cursorPosition, root.indentUnit); event.accepted = true
                } else if (event.key === Qt.Key_Backtab) {
                    editLines(lines => lines.map(line => line.startsWith(root.indentUnit) ? line.substring(root.indentUnit.length) : line.replace(/^[ \t]/, "")))
                    event.accepted = true
                } else if (command && event.key === Qt.Key_Slash) {
                    toggleComment(); event.accepted = true
                } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !command && !(event.modifiers & Qt.ShiftModifier)) {
                    newLine(); event.accepted = true
                } else if (!command && event.text.length === 1 && ")]}\"'`".includes(event.text)
                           && selectionStart === selectionEnd && text.charAt(cursorPosition) === event.text) {
                    cursorPosition += 1; event.accepted = true
                } else if (!command && event.text.length === 1 && pairs[event.text] !== undefined) {
                    const close = pairs[event.text]
                    const next = text.charAt(cursorPosition)
                    const quote = close === event.text
                    // A quote pairs only before a space, a closer or the end of the line.
                    if (selectionStart === selectionEnd && (!quote || next === "" || /[\s)\]},;]/.test(next))) {
                        beginEdit()
                        insert(cursorPosition, event.text + close)
                        cursorPosition -= 1
                        event.accepted = true
                    }
                } else if (event.key === Qt.Key_Backspace && selectionStart === selectionEnd && cursorPosition > 0) {
                    const open = text.charAt(cursorPosition - 1)
                    if (pairs[open] !== undefined && text.charAt(cursorPosition) === pairs[open]) {
                        beginEdit()
                        remove(cursorPosition - 1, cursorPosition + 1)
                        event.accepted = true
                    }
                }
            }
            onCursorRectangleChanged: {
                if (cursorRectangle.y < scroll.contentY) scroll.contentY = cursorRectangle.y
                else if (cursorRectangle.y + cursorRectangle.height > scroll.contentY + scroll.height)
                    scroll.contentY = cursorRectangle.y + cursorRectangle.height - scroll.height
                if (!root.wordWrap) {
                    const right = x + cursorRectangle.x
                    if (right < scroll.contentX + x) scroll.contentX = Math.max(0, right - x)
                    else if (right + root.textGap > scroll.contentX + scroll.width) scroll.contentX = right + root.textGap - scroll.width
                }
            }
            // Highlighting is optional: a fixture without the registered module still edits text.
            Loader {
                source: "CodeSyntax.qml"
                onLoaded: item.target = editor.textDocument
            }
        }
    }
}
