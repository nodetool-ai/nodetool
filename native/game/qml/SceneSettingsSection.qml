pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Ui.ScrollArea {
    id: root
    objectName: "sceneSettingsSection"

    required property EditorController editor

    readonly property real fieldLabelWidth: Ui.Metrics.xxxl * 3

    ColumnLayout {
        width: root.availableWidth
        spacing: Ui.Metrics.md

        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.md
            spacing: Ui.Metrics.sm

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Select an entity in the hierarchy or viewport to edit its components. Scene settings are shown below.")
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.WordWrap
            }

            Ui.Separator {
                Layout.fillWidth: true
            }

            Ui.Text {
                text: qsTr("Scene")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Name")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.TextField {
                    objectName: "sceneNameField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.editor.activeSceneName
                    placeholderText: root.editor.activeSceneId
                    accessibleName: qsTr("Scene name")
                    onValueCommitted: nextName => root.editor.editSceneSetting("name", nextName)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Background")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.ColorField {
                    objectName: "sceneBackgroundColorField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.editor.activeSceneBackgroundColor
                    accessibleName: qsTr("Scene background color")
                    onValueCommitted: nextColor => root.editor.editSceneSetting("backgroundColor", nextColor)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Gravity")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs

                    Ui.NumberField {
                        objectName: "sceneGravityXField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        value: root.editor.activeSceneGravityX
                        stepSize: 0.5
                        accessibleName: qsTr("Gravity X")
                        onValueCommitted: v => root.editor.editSceneSetting("gravityX", v)
                    }

                    Ui.NumberField {
                        objectName: "sceneGravityYField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        value: root.editor.activeSceneGravityY
                        stepSize: 0.5
                        accessibleName: qsTr("Gravity Y")
                        onValueCommitted: v => root.editor.editSceneSetting("gravityY", v)
                    }

                    Ui.NumberField {
                        objectName: "sceneGravityZField"
                        visible: !root.editor.is2D
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        value: root.editor.activeSceneGravityZ
                        stepSize: 0.5
                        accessibleName: qsTr("Gravity Z")
                        onValueCommitted: v => root.editor.editSceneSetting("gravityZ", v)
                    }
                }
            }

            Ui.Separator {
                Layout.fillWidth: true
            }

            Ui.Text {
                text: qsTr("Environment & Lighting")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Preset")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.Select {
                    objectName: "sceneEnvironmentPresetSelect"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Environment preset")
                    value: root.editor.activeSceneEnvironmentPreset.length > 0
                        ? root.editor.activeSceneEnvironmentPreset
                        : "day"
                    options: [
                        { label: qsTr("Day"), value: "day" },
                        { label: qsTr("Sunset"), value: "sunset" },
                        { label: qsTr("Night"), value: "night" },
                        { label: qsTr("Studio"), value: "studio" },
                        { label: qsTr("Overcast"), value: "overcast" }
                    ]
                    onValueCommitted: preset => root.editor.applyEnvironmentPreset(String(preset))
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Ambient Color")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.ColorField {
                    objectName: "sceneAmbientColorField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.editor.activeSceneAmbientColor
                    accessibleName: qsTr("Ambient light color")
                    onValueCommitted: nextColor => root.editor.editSceneSetting("ambientColor", nextColor)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Ambient Power")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "sceneAmbientIntensityField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.editor.activeSceneAmbientIntensity
                    from: 0
                    to: root.editor.is2D ? 1 : 4
                    stepSize: 0.05
                    accessibleName: qsTr("Ambient light intensity")
                    onValueCommitted: v => root.editor.editSceneSetting("ambientIntensity", v)
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                visible: !root.editor.is2D

                Ui.Separator {
                    Layout.fillWidth: true
                }

                Ui.Text {
                    text: qsTr("Fog")
                    role: Ui.Typography.SansLabel
                    weight: Font.DemiBold
                    tight: true
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm

                    Ui.Text {
                        Layout.preferredWidth: root.fieldLabelWidth
                        text: qsTr("Enabled")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Ui.Toggle {
                        objectName: "sceneFogEnabledToggle"
                        checked: root.editor.activeSceneFogEnabled
                        accessibleName: qsTr("Enable fog")
                        onCheckedChangedByUser: nextChecked => root.editor.editSceneSetting("fogEnabled", nextChecked)
                    }

                    Item {
                        Layout.fillWidth: true
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    enabled: root.editor.activeSceneFogEnabled

                    Ui.Text {
                        Layout.preferredWidth: root.fieldLabelWidth
                        text: qsTr("Fog Color")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Ui.ColorField {
                        objectName: "sceneFogColorField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        value: root.editor.activeSceneFogColor
                        accessibleName: qsTr("Fog color")
                        onValueCommitted: nextColor => root.editor.editSceneSetting("fogColor", nextColor)
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    enabled: root.editor.activeSceneFogEnabled

                    Ui.Text {
                        Layout.preferredWidth: root.fieldLabelWidth
                        text: qsTr("Fog Near")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Ui.NumberField {
                        objectName: "sceneFogNearField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        value: root.editor.activeSceneFogNear
                        stepSize: 1
                        accessibleName: qsTr("Fog base height")
                        onValueCommitted: v => root.editor.editSceneSetting("fogNear", v)
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    enabled: root.editor.activeSceneFogEnabled

                    Ui.Text {
                        Layout.preferredWidth: root.fieldLabelWidth
                        text: qsTr("Fog Far")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Ui.NumberField {
                        objectName: "sceneFogFarField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        value: root.editor.activeSceneFogFar
                        from: 1
                        to: 100000
                        stepSize: 5
                        accessibleName: qsTr("Fog far distance")
                        onValueCommitted: v => root.editor.editSceneSetting("fogFar", v)
                    }
                }
            }
        }
    }
}
