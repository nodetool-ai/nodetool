pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "viewportPanel"

    required property EditorController editor

    readonly property bool playInputActive: editor.playing && !editor.paused

    function cancelActiveDrag(): void {
        root.editor.cancelDrag()
        editGesture.editing = false
        editGesture.dragged = false
    }

    function clearPlayActions(): void {
        root.editor.setAction("jump", false)
        root.editor.setAction("left", false)
        root.editor.setAction("right", false)
        root.editor.setAction("forward", false)
        root.editor.setAction("backward", false)
    }

    function actionForKey(key: int): string {
        if (key === Qt.Key_Space) {
            return "jump"
        }
        if (key === Qt.Key_Left || key === Qt.Key_A) {
            return "left"
        }
        if (key === Qt.Key_Right || key === Qt.Key_D) {
            return "right"
        }
        if (key === Qt.Key_Up || key === Qt.Key_W) {
            return "forward"
        }
        if (key === Qt.Key_Down || key === Qt.Key_S) {
            return "backward"
        }
        return ""
    }

    onPlayInputActiveChanged: {
        if (!playInputActive) {
            clearPlayActions()
        } else {
            playInput.forceActiveFocus()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Item {
            id: viewportHeader
            objectName: "viewportPanelHeader"
            Layout.fillWidth: true
            Layout.preferredHeight: Math.max(Ui.Metrics.comfortable, viewportToolbar.implicitHeight + Ui.Metrics.sm)
            Accessible.role: Accessible.ToolBar
            Accessible.name: qsTr("Viewport panel toolbar")

            Flickable {
                id: toolbarScroll
                objectName: "viewportToolbarScroll"
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.sm
                anchors.rightMargin: Ui.Metrics.sm
                anchors.bottomMargin: Ui.Metrics.border
                clip: true
                flickableDirection: Flickable.HorizontalFlick
                boundsBehavior: Flickable.StopAtBounds
                contentWidth: viewportToolbar.implicitWidth
                contentHeight: height
                interactive: contentWidth > width

                ViewportToolbar {
                    id: viewportToolbar
                    anchors.verticalCenter: parent.verticalCenter
                    x: 0
                    height: implicitHeight
                    editor: root.editor
                }
            }

            Ui.Separator {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
            }
        }

        Item {
            id: viewportStage
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true

            GameViewport {
                id: viewport
                objectName: "editorViewport"
                anchors.fill: parent
                Component.onCompleted: root.editor.attachViewport(viewport)
            }

            MouseArea {
                id: editGesture
                objectName: "viewportEditGesture"
                anchors.fill: parent
                enabled: !root.playInputActive
                acceptedButtons: Qt.LeftButton | Qt.RightButton
                property real startX: 0
                property real startY: 0
                property bool editing: false
                property bool dragged: false
                readonly property real dragPixelsPerUnit: 50
                readonly property real cameraPixelsPerUnit: 100

                onPressed: mouse => {
                    startX = mouse.x
                    startY = mouse.y
                    dragged = false
                    if (mouse.button === Qt.LeftButton && root.editor.hasSelection) {
                        editing = root.editor.beginDrag(root.editor.transformTool)
                    }
                }

                onPositionChanged: mouse => {
                    if (!dragged && Math.hypot(mouse.x - startX, mouse.y - startY) >= 4) {
                        dragged = true
                    }
                    if (editing) {
                        const dx = (mouse.x - startX) / dragPixelsPerUnit
                        const dy = (startY - mouse.y) / dragPixelsPerUnit
                        const activeSnap = root.editor.snapEnabled
                            ? (root.editor.transformTool === "rotate"
                                ? root.editor.snapRotate
                                : root.editor.transformTool === "scale"
                                    ? root.editor.snapScale
                                    : root.editor.snapMove)
                            : 0
                        root.editor.previewDrag(dx, dy, 0, activeSnap)
                    } else if (pressedButtons & Qt.RightButton) {
                        root.editor.navigateCamera(
                            (startX - mouse.x) / cameraPixelsPerUnit,
                            root.editor.is2D ? (mouse.y - startY) / cameraPixelsPerUnit : 0,
                            root.editor.is2D ? 0 : (startY - mouse.y) / cameraPixelsPerUnit)
                        startX = mouse.x
                        startY = mouse.y
                    }
                }

                onReleased: mouse => {
                    const dist = Math.hypot(mouse.x - startX, mouse.y - startY)
                    const additive = Boolean(mouse.modifiers & Qt.ShiftModifier)
                    if (editing) {
                        if (dragged) {
                            root.editor.endDrag()
                        } else {
                            root.editor.cancelDrag()
                            if (mouse.button === Qt.LeftButton && dist < 4) {
                                root.editor.pickViewport(mouse.x, mouse.y, additive)
                            }
                        }
                        editing = false
                    } else if (!dragged && mouse.button === Qt.LeftButton && dist < 4) {
                        root.editor.pickViewport(mouse.x, mouse.y, additive)
                    }
                    dragged = false
                }

                onCanceled: root.cancelActiveDrag()
            }

            Item {
                id: playInput
                objectName: "viewportPlayInput"
                anchors.fill: parent
                enabled: root.playInputActive

                onActiveFocusChanged: {
                    if (!activeFocus) {
                        root.clearPlayActions()
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    enabled: root.playInputActive
                    onPressed: playInput.forceActiveFocus()
                }

                Keys.onPressed: event => {
                    if (!root.playInputActive) {
                        event.accepted = false
                        return
                    }
                    const action = root.actionForKey(event.key)
                    if (action.length > 0) {
                        root.editor.setAction(action, true)
                        event.accepted = true
                    } else {
                        event.accepted = false
                    }
                }

                Keys.onReleased: event => {
                    const action = root.actionForKey(event.key)
                    if (action.length > 0) {
                        root.editor.setAction(action, false)
                        event.accepted = true
                    } else {
                        event.accepted = false
                    }
                }
            }
        }
    }
}
