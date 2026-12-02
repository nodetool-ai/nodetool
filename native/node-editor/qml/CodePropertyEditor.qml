pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// The source editor of a code property: wraps CodeEditorSurface with toolbar
// actions in the inspector and an unobtrusive pop-out trigger on the canvas.
// On the canvas (canvas: true) it covers the card's code field exactly: the
// font and offsets match paintCodeField in NodePainter.cpp and the code
// metrics in NodeLayout.h, so opening it moves no text.
ColumnLayout {
    id: root
    required property string value
    required property bool writable
    property string nodeType: ""
    property bool canvas: false
    property bool expanded: false
    property bool dialogAvailable: true

    signal editCanceled()
    signal editStarted()
    signal valueCommitted(string value)
    signal openDialogRequested(string draft)

    function focusEditor() { surface.focusEditor() }
    function finishEdit() { surface.finishEdit() }
    function cancelEdit() { surface.cancelEdit() }
    function resetScope() { surface.cancelEdit(); expanded = false }
    function requestOpenDialog() {
        const draft = surface.currentText
        surface.discardDraftSilently()
        openDialogRequested(draft)
    }

    spacing: Ui.Metrics.xs

    RowLayout {
        Layout.fillWidth: true
        visible: !root.canvas
        spacing: Ui.Metrics.xs
        Ui.EditorButton {
            variant: Ui.EditorButton.Outlined
            objectName: !root.canvas ? "code-open-dialog" : ""
            iconName: "openInNew"
            text: qsTr("Open editor")
            accessibleName: qsTr("Open in code editor")
            focusPolicy: Qt.NoFocus
            visible: root.dialogAvailable
            onClicked: root.requestOpenDialog()
        }
        Ui.EditorButton {
            variant: Ui.EditorButton.Outlined
            objectName: "code-expand"
            text: root.expanded ? qsTr("Collapse editor") : qsTr("Expand editor")
            visible: root.nodeType !== "nodetool.code.Code"
            onClicked: root.expanded = !root.expanded
        }
        Ui.EditorButton {
            variant: Ui.EditorButton.Outlined
            objectName: "code-copy"
            text: qsTr("Copy")
            focusPolicy: Qt.NoFocus
            onClicked: surface.copyAll()
        }
    }

    Item {
        Layout.fillWidth: true
        Layout.fillHeight: true
        implicitHeight: root.expanded ? Ui.Metrics.touch * 12 : Ui.Metrics.touch * 6

        CodeEditorSurface {
            id: surface
            anchors.fill: parent
            value: root.value
            writable: root.writable
            nodeType: root.nodeType
            canvas: root.canvas
            onEditCanceled: root.editCanceled()
            onEditStarted: root.editStarted()
            onValueCommitted: value => root.valueCommitted(value)
        }

        // Unobtrusive top-right pop-out button on the canvas code overlay.
        // Anchored over the frame without adding a bar so card text never shifts.
        Rectangle {
            visible: root.canvas && root.dialogAvailable
            anchors.top: parent.top
            anchors.right: parent.right
            anchors.margins: Ui.Metrics.xs
            z: 3
            width: canvasOpenButton.implicitWidth
            height: canvasOpenButton.implicitHeight
            radius: Ui.Metrics.radiusControl
            color: Ui.Theme.surfaceOverlay
            border.width: Ui.Metrics.border
            border.color: Ui.Theme.borderControl

            Ui.ToolbarIconButton {
                id: canvasOpenButton
                objectName: root.canvas ? "code-open-dialog" : ""
                iconName: "openInNew"
                iconSize: Ui.Metrics.iconXs
                accessibleName: qsTr("Open in code editor")
                implicitWidth: Ui.Metrics.small
                implicitHeight: Ui.Metrics.small
                focusPolicy: Qt.NoFocus
                onClicked: root.requestOpenDialog()
            }
        }
    }
}
