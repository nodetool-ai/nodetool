pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Ui.ScrollArea {
    id: root
    objectName: "gameSettingsTab"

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
                text: qsTr("Game Settings")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Title")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.TextField {
                    objectName: "gameTitleField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.editor.documentTitle
                    accessibleName: qsTr("Game title")
                    onValueCommitted: nextTitle => root.editor.editDocumentSetting("title", nextTitle)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Seed")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "gameSeedField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    integer: true
                    from: 0
                    value: root.editor.documentSeed
                    accessibleName: qsTr("Random seed")
                    onValueCommitted: v => root.editor.editDocumentSetting("seed", Math.trunc(v))
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Tick Rate (Hz)")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "gameTickRateField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    from: 1
                    to: 240
                    stepSize: 1
                    value: root.editor.documentTickRate
                    accessibleName: qsTr("Simulation tick rate")
                    onValueCommitted: v => root.editor.editDocumentSetting("tickRate", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Resolution")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs

                    Ui.NumberField {
                        objectName: "gameWidthField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        integer: true
                        from: 64
                        to: 4096
                        value: root.editor.documentWidth
                        accessibleName: qsTr("Game width")
                        onValueCommitted: v => root.editor.editDocumentSetting("width", Math.trunc(v))
                    }

                    Ui.Text {
                        text: "x"
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Ui.NumberField {
                        objectName: "gameHeightField"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Compact
                        integer: true
                        from: 64
                        to: 4096
                        value: root.editor.documentHeight
                        accessibleName: qsTr("Game height")
                        onValueCommitted: v => root.editor.editDocumentSetting("height", Math.trunc(v))
                    }
                }
            }

            Ui.Separator {
                Layout.fillWidth: true
            }

            CollisionMatrixEditor {
                Layout.fillWidth: true
                editor: root.editor
            }
        }
    }
}
