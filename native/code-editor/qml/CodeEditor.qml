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
    readonly property real gutterWidth: root.lineCount >= 1000
        ? Ui.Metrics.xxxl + Ui.Metrics.xl
        : root.lineCount >= 100
            ? Ui.Metrics.xxxl + Ui.Metrics.md
            : Ui.Metrics.xxxl

    signal editStarted()
    signal valuePreviewed(string value)
    signal valueCommitted(string value)
    signal editCanceled()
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
        contentWidth: Math.max(width, editor.x + root._measuredTextWidth + Ui.Metrics.xl)
        contentHeight: Math.max(height, editor.height + Ui.Metrics.sm * 2)
        boundsBehavior: Flickable.StopAtBounds
        clip: true

        Rectangle {
            objectName: "codeGutterDivider"
            x: root.gutterWidth
            y: 0
            width: Ui.Metrics.border
            height: scroll.contentHeight
            color: Ui.Theme.borderSubtle
        }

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

        Item {
            id: gutter
            objectName: "codeGutter"
            x: 0
            y: 0
            width: root.gutterWidth
            height: scroll.contentHeight
            readonly property int firstVisibleLine: Math.max(0, Math.floor((scroll.contentY - editor.y) / root.rowHeight))
            readonly property int visibleLineSlots: Math.max(1, Math.ceil(scroll.height / root.rowHeight) + 2)

            Repeater {
                id: gutterRepeater
                objectName: "codeGutterRepeater"
                model: gutter.visibleLineSlots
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
                    width: root.gutterWidth - Ui.Metrics.md
                    height: root.rowHeight
                    horizontalAlignment: Text.AlignRight
                    verticalAlignment: Text.AlignVCenter
                    role: Ui.Typography.MonoCode
                    tight: true
                    tone: isError ? Ui.Text.Error : isActive ? Ui.Text.Primary : Ui.Text.Secondary
                }
            }
        }

        Ui.TextArea {
            id: editor
            objectName: "codeTextArea"
            x: root.gutterWidth + Ui.Metrics.md
            y: Ui.Metrics.sm
            width: Math.max(scroll.width - x - Ui.Metrics.md, root._measuredTextWidth + Ui.Metrics.md)
            height: Math.max(scroll.height - Ui.Metrics.sm * 2, contentHeight + Ui.Metrics.sm)
            value: root._syncedValue
            readOnly: root.readOnly
            role: Ui.Typography.MonoCode
            variant: Ui.TextArea.Plain
            wrapMode: TextEdit.NoWrap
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

            onEditStarted: root.editStarted()
            onValuePreviewed: preview => root.valuePreviewed(preview)
            onValueCommitted: committed => {
                root._syncedValue = committed
                root.valueCommitted(committed)
            }
            onEditCanceled: {
                if (root._syncedValue !== root.value) {
                    root._syncedValue = root.value
                    editor.text = root.value
                }
                root.editCanceled()
            }
            onCursorRectangleChanged: root.ensureCursorVisible()

            Keys.onPressed: event => {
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
                const command = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
                if (event.key === Qt.Key_Escape && (editor.editing || root.dirty)) {
                    root.cancel()
                    event.accepted = true
                    return
                }
                if (root.readOnly) {
                    return
                }
                if (command && (event.key === Qt.Key_S || event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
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
    }

    Ui.ScrollBar {
        id: vScrollBar
        objectName: "codeVerticalScrollBar"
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
        border.color: root.errorLine >= 0 ? Ui.Theme.borderError : editor.activeFocus ? Ui.Theme.borderFocus : Ui.Theme.borderControl
    }
}
