pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

RowLayout {
    id: root
    objectName: "viewportToolbar"

    required property EditorController editor

    spacing: Ui.Metrics.xs

    Ui.Chip {
        objectName: "viewportModeChip"
        variant: Ui.Chip.Tone
        text: root.editor.playing ? qsTr("Game") : qsTr("Scene")
        tone: root.editor.playing ? Ui.Text.Success : Ui.Text.Info
    }

    Ui.Separator {
        orientation: Qt.Vertical
        Layout.preferredHeight: Ui.Metrics.iconMd
    }

    Ui.SegmentedControl {
        objectName: "transformToolControl"
        variant: Ui.SegmentedControl.Tray
        density: Ui.EditorButton.Compact
        accessibleName: qsTr("Transform tool")
        value: root.editor.transformTool
        options: [
            { label: qsTr("Move"), value: "translate", objectName: "toolMove" },
            { label: qsTr("Rotate"), value: "rotate", objectName: "toolRotate" },
            { label: qsTr("Scale"), value: "scale", objectName: "toolScale" }
        ]
        onValueCommitted: nextTool => root.editor.transformTool = String(nextTool)
    }

    Ui.Separator {
        orientation: Qt.Vertical
        Layout.preferredHeight: Ui.Metrics.iconMd
    }

    Ui.EditorButton {
        objectName: "coordinateSpaceButton"
        density: Ui.EditorButton.Compact
        variant: Ui.EditorButton.Flat
        text: root.editor.coordinateSpace === "local" ? qsTr("Local") : qsTr("World")
        shortcutText: "X"
        accessibleName: qsTr("Toggle world or local coordinate space")
        onClicked: root.editor.coordinateSpace = root.editor.coordinateSpace === "world" ? "local" : "world"
    }

    Ui.ToolbarIconButton {
        objectName: "snapToggleButton"
        iconName: "gridGoldenratio"
        active: root.editor.snapEnabled
        shortcutText: "G"
        accessibleName: qsTr("Toggle transform snapping")
        onClicked: root.editor.snapEnabled = !root.editor.snapEnabled
    }

    Ui.ToolbarIconButton {
        id: snapSettingsButton
        objectName: "snapSettingsButton"
        iconName: "arrowDropDown"
        accessibleName: qsTr("Snap and pivot settings")
        onClicked: snapPopover.openAt(snapSettingsButton)
    }

    Ui.Separator {
        orientation: Qt.Vertical
        Layout.preferredHeight: Ui.Metrics.iconMd
    }

    Ui.ToolbarIconButton {
        objectName: "alignGroundButton"
        iconName: "verticalAlignBottom"
        shortcutText: "End"
        enabled: root.editor.hasSelection
        accessibleName: qsTr("Align selection to ground")
        onClicked: root.editor.alignSelectionToGround()
    }

    Ui.ToolbarIconButton {
        objectName: "frameSelectionButton"
        iconName: "centerFocusStrong"
        shortcutText: "F"
        enabled: root.editor.hasSelection
        accessibleName: qsTr("Frame selection")
        onClicked: root.editor.frameSelection()
    }

    Ui.MenuButton {
        objectName: "cameraPresetButton"
        visible: !root.editor.is2D
        density: Ui.EditorButton.Compact
        variant: Ui.EditorButton.Flat
        iconName: "videocam"
        text: qsTr("Camera")
        accessibleName: qsTr("Camera presets")
        menuComponent: Component {
            Ui.ContextMenu {
                objectName: "cameraPresetMenu"
                entries: [
                    { id: "front", label: qsTr("Front") },
                    { id: "back", label: qsTr("Back") },
                    { id: "left", label: qsTr("Left") },
                    { id: "right", label: qsTr("Right") },
                    { id: "top", label: qsTr("Top") },
                    { id: "bottom", label: qsTr("Bottom") },
                    { separator: true },
                    { id: "ortho", label: qsTr("Orthographic"), checked: root.editor.orthographic }
                ]
                onEntryTriggered: presetId => {
                    if (presetId === "ortho") {
                        root.editor.orthographic = !root.editor.orthographic
                    } else {
                        root.editor.setCameraPreset(presetId)
                    }
                }
            }
        }
    }

    Ui.Popover {
        id: snapPopover
        objectName: "snapSettingsPopover"
        width: Ui.Metrics.xxxl * 7

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.sm

            Ui.Text {
                text: qsTr("Transform Snapping & Pivot")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }

            Ui.InspectorRow {
                Layout.fillWidth: true
                label: qsTr("Move")
                labelWidth: Ui.Metrics.xxxl * 2
                Ui.NumberField {
                    objectName: "snapMoveField"
                    width: parent.width
                    density: Ui.EditorButton.Compact
                    value: root.editor.snapMove
                    from: 0
                    stepSize: 0.25
                    accessibleName: qsTr("Move snap increment")
                    onValueCommitted: v => root.editor.snapMove = v
                }
            }

            Ui.InspectorRow {
                Layout.fillWidth: true
                label: qsTr("Rotate")
                labelWidth: Ui.Metrics.xxxl * 2
                Ui.NumberField {
                    objectName: "snapRotateField"
                    width: parent.width
                    density: Ui.EditorButton.Compact
                    value: root.editor.snapRotate
                    from: 0
                    stepSize: 5
                    unit: qsTr("deg")
                    accessibleName: qsTr("Rotate snap increment")
                    onValueCommitted: v => root.editor.snapRotate = v
                }
            }

            Ui.InspectorRow {
                Layout.fillWidth: true
                label: qsTr("Scale")
                labelWidth: Ui.Metrics.xxxl * 2
                Ui.NumberField {
                    objectName: "snapScaleField"
                    width: parent.width
                    density: Ui.EditorButton.Compact
                    value: root.editor.snapScale
                    from: 0
                    stepSize: 0.1
                    accessibleName: qsTr("Scale snap increment")
                    onValueCommitted: v => root.editor.snapScale = v
                }
            }

            Ui.Separator {
                Layout.fillWidth: true
            }

            Ui.InspectorRow {
                Layout.fillWidth: true
                label: qsTr("Pivot")
                labelWidth: Ui.Metrics.xxxl * 2
                Ui.Select {
                    objectName: "pivotModeSelect"
                    width: parent.width
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Pivot mode")
                    value: root.editor.pivotMode
                    options: [
                        { label: qsTr("Center"), value: "center" },
                        { label: qsTr("Active"), value: "active" },
                        { label: qsTr("Individual"), value: "individual" }
                    ]
                    onValueCommitted: nextMode => root.editor.pivotMode = String(nextMode)
                }
            }
        }
    }
}
