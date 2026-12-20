import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// Transport controls and live-node compiler status placed beside (never over)
// the native wgpu picture window (realtime design 9.1, 14.2, RT-D4, WP20).
Ui.Surface {
    id: root
    required property LiveSessionState live
    variant: Ui.Surface.Panel
    radius: Ui.Metrics.none
    border.width: Ui.Metrics.none
    implicitWidth: Math.round(Ui.Metrics.xxxl * 8 + Ui.Metrics.md)
    implicitHeight: Math.round(Ui.Metrics.xxxl * 10)

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.none

        Ui.PanelHeader {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.lg
            Layout.rightMargin: Ui.Metrics.md
            Layout.topMargin: Ui.Metrics.sm
            Layout.bottomMargin: Ui.Metrics.sm
            text: qsTr("Live")
            RowLayout {
                spacing: Ui.Metrics.sm
                Ui.StatusDot {
                    objectName: "live-status-dot"
                    active: root.live.playing
                }
                Ui.Text {
                    objectName: "live-status-text"
                    text: root.live.statusText
                    role: Ui.Typography.SansCaption
                    tone: root.live.deviceLost ? Ui.Text.Error : (root.live.playing ? Ui.Text.Primary : Ui.Text.Secondary)
                    tight: true
                }
                Ui.CloseButton {
                    objectName: "live-close"
                    accessibleName: qsTr("Close live session")
                    description: accessibleName
                    onClicked: root.live.stop()
                }
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: Ui.Metrics.lg
            spacing: Ui.Metrics.md

            RowLayout {
                id: transportRow
                objectName: "live-transport-row"
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.EditorButton {
                    objectName: "live-play"
                    Layout.fillWidth: true
                    text: qsTr("Play")
                    accessibleName: qsTr("Play live session")
                    iconName: "playArrow"
                    density: Ui.EditorButton.Compact
                    variant: root.live.playing ? Ui.EditorButton.Primary : Ui.EditorButton.Default
                    enabled: root.live.active && !root.live.playing
                    onClicked: root.live.play()
                }

                Ui.EditorButton {
                    objectName: "live-pause"
                    Layout.fillWidth: true
                    text: qsTr("Pause")
                    accessibleName: qsTr("Pause live session")
                    iconName: "pause"
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Default
                    enabled: root.live.active && root.live.playing
                    onClicked: root.live.pause()
                }

                Ui.ToolbarIconButton {
                    objectName: "live-reset"
                    iconName: "reset"
                    accessibleName: qsTr("Reset live transport")
                    enabled: root.live.active
                    onClicked: root.live.reset()
                }

                Ui.ToolbarIconButton {
                    objectName: "live-audio-settings"
                    iconName: "volumeUpOutlined"
                    accessibleName: qsTr("Audio settings")
                    onClicked: root.live.openAudioSettings()
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    objectName: "live-stream-time"
                    text: root.live.streamTimeText
                    role: Ui.Typography.MonoLabel
                    tone: Ui.Text.Primary
                    tight: true
                }

                Ui.Text {
                    objectName: "live-resolution"
                    visible: text !== ""
                    text: root.live.resolutionText
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Item { Layout.fillWidth: true }

                Ui.Chip {
                    objectName: "live-batch-pending"
                    visible: root.live.batchPending
                    text: root.live.batchInFlight > 1
                          ? qsTr("Batch (%1)").arg(root.live.batchInFlight)
                          : qsTr("Batch updating")
                    variant: Ui.Chip.Tone
                    tone: Ui.Text.Warning
                }
            }

            Ui.Text {
                objectName: "live-telemetry"
                Layout.fillWidth: true
                text: qsTr("Rev %1 · %2 frames · %3 swaps%4")
                    .arg(root.live.planRevision)
                    .arg(root.live.framesRendered)
                    .arg(root.live.planSwaps)
                    .arg(root.live.underruns > 0 ? qsTr(" · %1 underruns").arg(root.live.underruns) : "")
                role: Ui.Typography.MonoCaption
                tone: root.live.underruns > 0 ? Ui.Text.Warning : Ui.Text.Secondary
                elide: Text.ElideRight
                tight: true
            }

            Ui.Status {
                objectName: "live-error-status"
                Layout.fillWidth: true
                visible: root.live.errorText !== ""
                status: Ui.Status.Error
                message: root.live.errorText
                wrap: true
            }

            Ui.Separator {
                Layout.fillWidth: true
            }

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Live nodes")
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                weight: Font.Medium
                tight: true
            }

            Ui.Text {
                objectName: "live-nodes-status"
                Layout.fillWidth: true
                text: root.live.liveNodesSummary
                role: Ui.Typography.SansCaption
                tone: root.live.liveNodeCount > 0 ? Ui.Text.Primary : Ui.Text.Disabled
                wrapMode: Text.WordWrap
            }

            Ui.Text {
                objectName: "live-stopped-heading"
                Layout.fillWidth: true
                visible: root.live.stoppedNodesSummary !== ""
                text: qsTr("Batch boundaries")
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                weight: Font.Medium
                tight: true
            }

            Ui.Text {
                objectName: "live-stopped-status"
                Layout.fillWidth: true
                visible: root.live.stoppedNodesSummary !== ""
                text: root.live.stoppedNodesSummary
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.WordWrap
            }

            Item {
                Layout.fillHeight: true
            }
        }
    }
}
