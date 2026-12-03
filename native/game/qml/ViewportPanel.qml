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
        root.editor.activeDragAxis = 0
        editGesture.editing = false
        editGesture.dragged = false
    }

    onPlayInputActiveChanged: {
        if (playInputActive) {
            Qt.callLater(() => viewport.forceActiveFocus())
        } else {
            root.editor.clearPlayInputs()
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
                focus: root.playInputActive
                onActiveFocusChanged: {
                    if (!activeFocus && root.playInputActive) {
                        root.editor.clearPlayInputs()
                    }
                }
                Component.onCompleted: root.editor.attachViewport(viewport)
            }

            MouseArea {
                id: editGesture
                objectName: "viewportEditGesture"
                anchors.fill: parent
                enabled: !root.playInputActive
                hoverEnabled: true
                acceptedButtons: Qt.LeftButton | Qt.MiddleButton | Qt.RightButton
                property real startX: 0
                property real startY: 0
                property bool editing: false
                property bool panning: false
                property bool dragged: false
                readonly property real dragPixelsPerUnit: 50

                onExited: {
                    if (root.editor.hoveredGizmoAxis !== 0) {
                        root.editor.hoveredGizmoAxis = 0
                    }
                }

                onPressed: mouse => {
                    startX = mouse.x
                    startY = mouse.y
                    dragged = false
                    editing = false
                    panning = false
                    const altPan = mouse.button === Qt.LeftButton && Boolean(mouse.modifiers & Qt.AltModifier)
                    if (mouse.button === Qt.RightButton || mouse.button === Qt.MiddleButton || altPan) {
                        panning = true
                        return
                    }
                    if (mouse.button === Qt.LeftButton && root.editor.hasSelection) {
                        if ((root.editor.overlaysMask & 32) !== 0) {
                            root.editor.activeDragAxis = viewport.hitTestGizmoAxis(mouse.x, mouse.y)
                        } else {
                            root.editor.activeDragAxis = 0
                        }
                        editing = root.editor.beginDrag(root.editor.transformTool)
                    } else if (mouse.button === Qt.LeftButton) {
                        panning = true
                    }
                }

                onPositionChanged: mouse => {
                    if (!pressed) {
                        if ((root.editor.overlaysMask & 32) !== 0 && root.editor.hasSelection) {
                            root.editor.hoveredGizmoAxis = viewport.hitTestGizmoAxis(mouse.x, mouse.y)
                        } else if (root.editor.hoveredGizmoAxis !== 0) {
                            root.editor.hoveredGizmoAxis = 0
                        }
                        return
                    }
                    if (!dragged && Math.hypot(mouse.x - startX, mouse.y - startY) >= 4) {
                        dragged = true
                    }
                    if (editing) {
                        const dx = (mouse.x - startX) / dragPixelsPerUnit
                        const dy = (startY - mouse.y) / dragPixelsPerUnit
                        const dz = root.editor.activeDragAxis === 3 ? dx : 0
                        const activeSnap = root.editor.snapEnabled
                            ? (root.editor.transformTool === "rotate"
                                ? root.editor.snapRotate
                                : root.editor.transformTool === "scale"
                                    ? root.editor.snapScale
                                    : root.editor.snapMove)
                            : 0
                        root.editor.previewDrag(dx, dy, dz, activeSnap)
                    } else if (panning) {
                        root.editor.panViewport(
                            mouse.x - startX,
                            mouse.y - startY,
                            viewport.width,
                            viewport.height)
                        startX = mouse.x
                        startY = mouse.y
                    }
                }

                onWheel: wheel => {
                    const zoomMod = Boolean(wheel.modifiers & (Qt.ControlModifier | Qt.MetaModifier))
                    const hasPixelDelta = wheel.pixelDelta.x !== 0 || wheel.pixelDelta.y !== 0
                    if (zoomMod) {
                        const dy = hasPixelDelta ? wheel.pixelDelta.y * 0.005 : wheel.angleDelta.y / 480.0
                        if (dy !== 0) {
                            root.editor.zoomViewport(dy)
                        }
                    } else if (hasPixelDelta) {
                        // macOS trackpad two-finger pan gesture
                        root.editor.panViewport(
                            wheel.pixelDelta.x,
                            wheel.pixelDelta.y,
                            viewport.width,
                            viewport.height)
                    } else if (wheel.angleDelta.y !== 0) {
                        // Physical mouse scroll wheel zoom
                        root.editor.zoomViewport(wheel.angleDelta.y / 480.0)
                    }
                    wheel.accepted = true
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
                    panning = false
                    root.editor.activeDragAxis = 0
                    dragged = false
                }

                onCanceled: {
                    panning = false
                    root.cancelActiveDrag()
                }
            }

            PinchHandler {
                id: trackpadPinch
                target: null
                enabled: !root.playInputActive
                property real lastScale: 1.0
                onActiveChanged: {
                    if (active) {
                        lastScale = 1.0
                    }
                }
                onActiveScaleChanged: {
                    if (active && activeScale > 0 && lastScale > 0) {
                        const delta = Math.log(activeScale / lastScale)
                        if (delta !== 0) {
                            root.editor.zoomViewport(delta)
                        }
                        lastScale = activeScale
                    }
                }
            }

            OrientationGizmo3D {
                id: orientationGizmo
                anchors.top: parent.top
                anchors.right: parent.right
                anchors.topMargin: Ui.Metrics.sm
                anchors.rightMargin: Ui.Metrics.sm
                z: Ui.Metrics.layerOverlay
                visible: !root.editor.is2D && !root.playInputActive
                editor: root.editor
                viewport: viewport
            }
        }
    }
}
