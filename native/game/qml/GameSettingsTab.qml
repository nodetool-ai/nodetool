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

            Ui.Separator {
                Layout.fillWidth: true
            }

            Ui.Text {
                text: qsTr("Multiplayer")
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
                    objectName: "multiplayerEnabledToggle"
                    checked: root.editor.multiplayerEnabled
                    accessibleName: qsTr("Enable multiplayer")
                    onCheckedChangedByUser: nextChecked => root.editor.editDocumentSetting("multiplayer.enabled", nextChecked)
                }

                Item {
                    Layout.fillWidth: true
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Max Players")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "multiplayerMaxPlayersField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    integer: true
                    from: 1
                    to: 16
                    value: root.editor.multiplayerMaxPlayers
                    accessibleName: qsTr("Maximum players")
                    onValueCommitted: v => root.editor.editDocumentSetting("multiplayer.maxPlayers", Math.trunc(v))
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Snapshot Rate (Hz)")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "multiplayerSnapshotRateField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    integer: true
                    from: 1
                    to: 240
                    value: root.editor.multiplayerSnapshotRate
                    accessibleName: qsTr("Snapshot publish rate")
                    onValueCommitted: v => root.editor.editDocumentSetting("multiplayer.snapshotRate", Math.trunc(v))
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Reconnect Grace (s)")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "multiplayerReconnectGraceField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    from: 0
                    to: 600
                    stepSize: 1
                    value: root.editor.multiplayerReconnectGraceSeconds
                    accessibleName: qsTr("Reconnect grace window in seconds")
                    onValueCommitted: v => root.editor.editDocumentSetting("multiplayer.reconnectGraceSeconds", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Server Endpoint")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.TextField {
                    objectName: "multiplayerEndpointField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.editor.multiplayerEndpoint
                    placeholderText: qsTr("wss://match.example.com/ws")
                    accessibleName: qsTr("Default multiplayer WebSocket endpoint")
                    onValueCommitted: nextUrl => root.editor.editDocumentSetting("multiplayer.endpoint", nextUrl)
                }
            }

            Ui.Separator {
                Layout.fillWidth: true
            }

            Ui.Text {
                text: qsTr("Touch Controls")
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
                    objectName: "touchControlsEnabledToggle"
                    checked: root.editor.touchControlsEnabled
                    accessibleName: qsTr("Enable touch controls")
                    onCheckedChangedByUser: nextChecked => root.editor.editDocumentSetting("touchControls.enabled", nextChecked)
                }

                Item {
                    Layout.fillWidth: true
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Layout")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.Select {
                    objectName: "touchControlsLayoutSelect"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Touch controls layout")
                    value: root.editor.touchControlsLayout
                    options: [
                        { label: qsTr("Twin Stick"), value: "twin_stick" },
                        { label: qsTr("D-Pad + Buttons"), value: "dpad_buttons" }
                    ]
                    onValueCommitted: nextLayout => root.editor.editDocumentSetting("touchControls.layout", String(nextLayout))
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Deadzone")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "touchControlsDeadzoneField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    from: 0
                    to: 0.5
                    stepSize: 0.01
                    value: root.editor.touchControlsDeadzone
                    accessibleName: qsTr("Touch stick deadzone")
                    onValueCommitted: v => root.editor.editDocumentSetting("touchControls.deadzone", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Look Sensitivity")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "touchControlsSensitivityField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    from: 0.05
                    to: 10.0
                    stepSize: 0.05
                    value: root.editor.touchControlsLookSensitivity
                    accessibleName: qsTr("Touch look sensitivity")
                    onValueCommitted: v => root.editor.editDocumentSetting("touchControls.lookSensitivity", v)
                }
            }
        }
    }
}
