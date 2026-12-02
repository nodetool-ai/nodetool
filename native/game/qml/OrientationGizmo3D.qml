pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Shapes
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

ColumnLayout {
    id: root
    objectName: "orientationGizmo3D"

    required property EditorController editor
    required property GameViewport viewport

    property vector3d rightAxis: Qt.vector3d(1, 0, 0)
    property vector3d upAxis: Qt.vector3d(0, 1, 0)
    property vector3d forwardAxis: Qt.vector3d(0, 0, -1)

    readonly property real gizmoSize: Ui.Metrics.xxxl * 2 + Ui.Metrics.xl + Ui.Metrics.xs
    readonly property real centerX: gizmoSize / 2
    readonly property real centerY: gizmoSize / 2
    readonly property real armRadius: Ui.Metrics.xxxl - Ui.Metrics.xs
    readonly property real posNodeSize: Ui.Metrics.iconLg
    readonly property real negNodeSize: Ui.Metrics.iconXs

    readonly property real posXx: centerX + rightAxis.x * armRadius
    readonly property real posXy: centerY - upAxis.x * armRadius
    readonly property real posXz: -forwardAxis.x

    readonly property real negXx: centerX - rightAxis.x * armRadius
    readonly property real negXy: centerY + upAxis.x * armRadius
    readonly property real negXz: forwardAxis.x

    readonly property real posYx: centerX + rightAxis.y * armRadius
    readonly property real posYy: centerY - upAxis.y * armRadius
    readonly property real posYz: -forwardAxis.y

    readonly property real negYx: centerX - rightAxis.y * armRadius
    readonly property real negYy: centerY + upAxis.y * armRadius
    readonly property real negYz: forwardAxis.y

    readonly property real posZx: centerX + rightAxis.z * armRadius
    readonly property real posZy: centerY - upAxis.z * armRadius
    readonly property real posZz: -forwardAxis.z

    readonly property real negZx: centerX - rightAxis.z * armRadius
    readonly property real negZy: centerY + upAxis.z * armRadius
    readonly property real negZz: forwardAxis.z

    function refreshBasis(): void {
        if (!root.viewport) {
            return
        }
        root.rightAxis = root.viewport.cameraRightAxis()
        root.upAxis = root.viewport.cameraUpAxis()
        root.forwardAxis = root.viewport.cameraForwardAxis()
    }

    function presetAtPoint(px: real, py: real): string {
        let bestPreset = ""
        let bestDepth = -999
        const posRadius = root.posNodeSize * 0.65
        const negRadius = root.negNodeSize * 0.75
        const candidates = [
            { preset: "right", x: root.posXx, y: root.posXy, z: root.posXz, r: posRadius },
            { preset: "left", x: root.negXx, y: root.negXy, z: root.negXz, r: negRadius },
            { preset: "top", x: root.posYx, y: root.posYy, z: root.posYz, r: posRadius },
            { preset: "bottom", x: root.negYx, y: root.negYy, z: root.negYz, r: negRadius },
            { preset: "front", x: root.posZx, y: root.posZy, z: root.posZz, r: posRadius },
            { preset: "back", x: root.negZx, y: root.negZy, z: root.negZz, r: negRadius }
        ]
        for (let i = 0; i < candidates.length; ++i) {
            const c = candidates[i]
            if (Math.hypot(px - c.x, py - c.y) <= c.r && c.z > bestDepth) {
                bestDepth = c.z
                bestPreset = c.preset
            }
        }
        return bestPreset
    }

    spacing: Ui.Metrics.xs

    Component.onCompleted: root.refreshBasis()

    Connections {
        target: root.editor
        function onCameraChanged(): void {
            root.refreshBasis()
        }
        function onDocumentChanged(): void {
            root.refreshBasis()
        }
        function onActiveSceneChanged(): void {
            root.refreshBasis()
        }
    }

    Rectangle {
        id: gizmoDisc
        objectName: "orientationGizmoDisc"
        Layout.preferredWidth: root.gizmoSize
        Layout.preferredHeight: root.gizmoSize
        Layout.alignment: Qt.AlignHCenter
        radius: Ui.Metrics.radiusPill
        color: Ui.Theme.surfaceOverlay
        border.width: Ui.Metrics.border
        border.color: Ui.Theme.borderControl
        opacity: 0.92

        Shape {
            anchors.fill: parent
            preferredRendererType: Shape.CurveRenderer

            ShapePath {
                strokeColor: Ui.Theme.statusError
                strokeWidth: Ui.Metrics.focus
                fillColor: "transparent"
                capStyle: ShapePath.RoundCap
                startX: root.centerX
                startY: root.centerY
                PathLine {
                    x: root.posXx
                    y: root.posXy
                }
            }

            ShapePath {
                strokeColor: Ui.Theme.statusSuccess
                strokeWidth: Ui.Metrics.focus
                fillColor: "transparent"
                capStyle: ShapePath.RoundCap
                startX: root.centerX
                startY: root.centerY
                PathLine {
                    x: root.posYx
                    y: root.posYy
                }
            }

            ShapePath {
                strokeColor: Ui.Theme.accentPrimary
                strokeWidth: Ui.Metrics.focus
                fillColor: "transparent"
                capStyle: ShapePath.RoundCap
                startX: root.centerX
                startY: root.centerY
                PathLine {
                    x: root.posZx
                    y: root.posZy
                }
            }
        }

        Rectangle {
            objectName: "gizmoNegX"
            x: root.negXx - width / 2
            y: root.negXy - height / 2
            width: root.negNodeSize
            height: root.negNodeSize
            radius: Ui.Metrics.radiusPill
            color: Ui.Theme.surfacePanel
            border.width: Ui.Metrics.border
            border.color: Ui.Theme.statusError
            opacity: root.negXz >= 0 ? 0.9 : 0.55
            z: root.negXz >= 0 ? Ui.Metrics.layerOverlay : Ui.Metrics.layerContent
        }

        Rectangle {
            objectName: "gizmoNegY"
            x: root.negYx - width / 2
            y: root.negYy - height / 2
            width: root.negNodeSize
            height: root.negNodeSize
            radius: Ui.Metrics.radiusPill
            color: Ui.Theme.surfacePanel
            border.width: Ui.Metrics.border
            border.color: Ui.Theme.statusSuccess
            opacity: root.negYz >= 0 ? 0.9 : 0.55
            z: root.negYz >= 0 ? Ui.Metrics.layerOverlay : Ui.Metrics.layerContent
        }

        Rectangle {
            objectName: "gizmoNegZ"
            x: root.negZx - width / 2
            y: root.negZy - height / 2
            width: root.negNodeSize
            height: root.negNodeSize
            radius: Ui.Metrics.radiusPill
            color: Ui.Theme.surfacePanel
            border.width: Ui.Metrics.border
            border.color: Ui.Theme.accentPrimary
            opacity: root.negZz >= 0 ? 0.9 : 0.55
            z: root.negZz >= 0 ? Ui.Metrics.layerOverlay : Ui.Metrics.layerContent
        }

        Rectangle {
            objectName: "gizmoPosX"
            x: root.posXx - width / 2
            y: root.posXy - height / 2
            width: root.posNodeSize
            height: root.posNodeSize
            radius: Ui.Metrics.radiusPill
            color: Ui.Theme.statusError
            z: root.posXz >= 0 ? Ui.Metrics.layerOverlay : Ui.Metrics.layerContent

            Ui.Text {
                anchors.centerIn: parent
                text: "X"
                role: Ui.Typography.MonoCaption
                weight: Font.DemiBold
                tone: Ui.Text.OnAccent
                tight: true
            }
        }

        Rectangle {
            objectName: "gizmoPosY"
            x: root.posYx - width / 2
            y: root.posYy - height / 2
            width: root.posNodeSize
            height: root.posNodeSize
            radius: Ui.Metrics.radiusPill
            color: Ui.Theme.statusSuccess
            z: root.posYz >= 0 ? Ui.Metrics.layerOverlay : Ui.Metrics.layerContent

            Ui.Text {
                anchors.centerIn: parent
                text: "Y"
                role: Ui.Typography.MonoCaption
                weight: Font.DemiBold
                tone: Ui.Text.OnAccent
                tight: true
            }
        }

        Rectangle {
            objectName: "gizmoPosZ"
            x: root.posZx - width / 2
            y: root.posZy - height / 2
            width: root.posNodeSize
            height: root.posNodeSize
            radius: Ui.Metrics.radiusPill
            color: Ui.Theme.accentPrimary
            z: root.posZz >= 0 ? Ui.Metrics.layerOverlay : Ui.Metrics.layerContent

            Ui.Text {
                anchors.centerIn: parent
                text: "Z"
                role: Ui.Typography.MonoCaption
                weight: Font.DemiBold
                tone: Ui.Text.OnAccent
                tight: true
            }
        }

        MouseArea {
            objectName: "orientationGizmoHitArea"
            anchors.fill: parent
            z: Ui.Metrics.layerOverlay
            cursorShape: Qt.PointingHandCursor
            onReleased: mouse => {
                const preset = root.presetAtPoint(mouse.x, mouse.y)
                if (preset.length > 0) {
                    root.editor.setCameraPreset(preset)
                }
            }
        }
    }

    Rectangle {
        Layout.alignment: Qt.AlignHCenter
        implicitWidth: projToggle.implicitWidth
        implicitHeight: projToggle.implicitHeight
        radius: Ui.Metrics.radiusControl
        color: Ui.Theme.surfaceOverlay
        opacity: 0.92

        Ui.EditorButton {
            id: projToggle
            objectName: "gizmoOrthoToggle"
            anchors.fill: parent
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            text: root.editor.orthographic ? qsTr("Ortho") : qsTr("Persp")
            accessibleName: qsTr("Toggle perspective or orthographic projection")
            onClicked: root.editor.orthographic = !root.editor.orthographic
        }
    }
}
