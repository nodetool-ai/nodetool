// TextArea from ClipTextStyleSection. Text prefix matches package I's owns pattern.
// The Inspector primitives have no multiline input. It fills the section width, flush with the rows.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Ui.TextArea {
    id: root
    required property var editor
    property bool disabled: editor.locked
    enabled: !disabled
    selectByMouse: true
    // Two lines at rest, growing with the text: the panel keeps room for the style rows.
    density: Ui.EditorButton.Compact
    implicitHeight: Math.max(Ui.Metrics.touch + Ui.Metrics.xs, contentHeight + topPadding + bottomPadding)
    role: Ui.Typography.SansLabel
    accessibleName: "Text content"
    Connections {
        target: root.editor
        function onTypingChanged() {
            if (!root.editor.typing) {
                root.editing = false
                root.text = root.value
            }
        }
    }
    onEditStarted: if (!editor.typing) editor.beginTyping()
    onValuePreviewed: value => editor.previewTyping(value)
    onValueCommitted: editor.finishTyping()
    onEditCanceled: editor.cancelTyping()
}
