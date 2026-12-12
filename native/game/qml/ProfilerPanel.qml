pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Shapes
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "profilerPanel"
    clip: true

    required property EditorController editor

    signal jsonExported(string jsonText)

    readonly property ProfilerSampleModel samples: editor.profilerSampleModel
    readonly property MultiplayerPlayerModel multiplayerPlayers: editor.multiplayerPlayerModel
    readonly property real ceilingMs: Math.max(samples.budgetMs, samples.maxFrameMs) * 1.1

    function rebuildSparkline(): void {
        const count = root.samples.sampleCount
        const w = sparklineArea.width
        const h = sparklineArea.height
        if (count <= 0 || w <= 2 || h <= 2) {
            framePolyline.path = []
            return
        }
        const maxPoints = 180
        const step = count > maxPoints ? Math.ceil(count / maxPoints) : 1
        const pts = []
        const denom = Math.max(1, count - 1)
        const ceilVal = root.ceilingMs > 0 ? root.ceilingMs : 16.7
        for (let i = 0; i < count; i += step) {
            const norm = root.samples.normalizedFrameHeight(i, ceilVal)
            const x = count === 1 ? w : (i / denom) * w
            const y = h - Math.max(0, Math.min(1, norm)) * h
            pts.push(Qt.point(x, y))
        }
        if ((count - 1) % step !== 0) {
            const lastNorm = root.samples.normalizedFrameHeight(count - 1, ceilVal)
            pts.push(Qt.point(w, h - Math.max(0, Math.min(1, lastNorm)) * h))
        }
        framePolyline.path = pts
    }

    Connections {
        target: root.samples
        function onSampleCountChanged(): void {
            root.rebuildSparkline()
        }
        function onStatsChanged(): void {
            root.rebuildSparkline()
        }
        function onTickRateChanged(): void {
            root.rebuildSparkline()
        }
    }

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            Ui.EditorButton {
                objectName: "profilerRecordButton"
                variant: root.samples.recording ? Ui.EditorButton.Destructive : Ui.EditorButton.Primary
                density: Ui.EditorButton.Compact
                iconName: root.samples.recording ? "stop" : "statusDot"
                text: root.samples.recording ? qsTr("Stop") : qsTr("Record")
                onClicked: {
                    if (root.samples.recording) {
                        root.samples.stopRecording()
                    } else {
                        root.samples.startRecording()
                    }
                }
            }

            Ui.EditorButton {
                objectName: "profilerLiveButton"
                visible: root.samples.viewingCapture
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                text: qsTr("Live")
                onClicked: root.samples.showLive()
            }

            Ui.Chip {
                variant: Ui.Chip.Tone
                tone: root.samples.recording
                    ? Ui.Text.Error
                    : root.samples.viewingCapture
                        ? Ui.Text.Info
                        : Ui.Text.Secondary
                text: root.samples.recording
                    ? qsTr("Recording · %1").arg(root.samples.sampleCount)
                    : root.samples.viewingCapture
                        ? qsTr("Capture · %1").arg(root.samples.sampleCount)
                        : qsTr("Live · %1").arg(root.samples.sampleCount)
            }

            Item {
                Layout.fillWidth: true
            }

            Ui.EditorButton {
                objectName: "profilerClearButton"
                variant: Ui.EditorButton.Flat
                density: Ui.EditorButton.Compact
                iconName: "deleteOutline"
                text: qsTr("Clear")
                onClicked: root.samples.clear()
            }

            Ui.EditorButton {
                objectName: "profilerExportButton"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                iconName: "fileDownload"
                text: qsTr("Export JSON")
                enabled: root.samples.sampleCount > 0
                onClicked: root.jsonExported(root.samples.exportJson())
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        Flow {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            Layout.topMargin: Ui.Metrics.sm
            Layout.bottomMargin: Ui.Metrics.sm
            spacing: Ui.Metrics.md

            Ui.Text {
                objectName: "profilerAvgStat"
                text: qsTr("Avg %1 ms").arg(root.samples.avgFrameMs.toFixed(2))
                role: Ui.Typography.MonoCaption
                tone: root.samples.avgFrameMs > root.samples.budgetMs ? Ui.Text.Warning : Ui.Text.Primary
                tight: true
            }

            Ui.Text {
                objectName: "profilerP95Stat"
                text: qsTr("P95 %1 ms").arg(root.samples.p95FrameMs.toFixed(2))
                role: Ui.Typography.MonoCaption
                tone: root.samples.p95FrameMs > root.samples.budgetMs ? Ui.Text.Error : Ui.Text.Primary
                tight: true
            }

            Ui.Text {
                objectName: "profilerMaxStat"
                text: qsTr("Max %1 ms").arg(root.samples.maxFrameMs.toFixed(2))
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerSimStat"
                text: qsTr("Sim %1 ms").arg(root.samples.latestSimMs.toFixed(2))
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerRenderCpuStat"
                text: qsTr("Render CPU %1 ms").arg(root.samples.latestRenderCpuMs.toFixed(2))
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerGpuStat"
                text: root.samples.hasGpuFrameMs
                    ? qsTr("GPU %1 ms").arg(root.samples.latestGpuFrameMs.toFixed(2))
                    : qsTr("GPU —")
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerDrawsStat"
                text: qsTr("Draws %1").arg(root.samples.latestDrawCalls)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerTrisStat"
                text: qsTr("Tris %1").arg(root.samples.latestTriangles)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerEntitiesStat"
                text: qsTr("Entities %1").arg(root.samples.latestEntities)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.Text {
                objectName: "profilerBudgetStat"
                text: qsTr("Budget %1 ms").arg(root.samples.budgetMs.toFixed(1))
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Warning
                tight: true
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        ColumnLayout {
            id: multiplayerDiagnosticsSection
            objectName: "multiplayerDiagnosticsSection"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            Layout.topMargin: Ui.Metrics.xs
            Layout.bottomMargin: Ui.Metrics.xs
            spacing: Ui.Metrics.xs

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    text: qsTr("Multiplayer")
                    role: Ui.Typography.SansCaption
                    weight: Font.DemiBold
                    tight: true
                }

                Ui.Chip {
                    objectName: "multiplayerStatusChip"
                    variant: Ui.Chip.Tone
                    tone: root.editor.multiplayerRunning
                        ? (root.editor.multiplayerPort > 0 ? Ui.Text.Success : Ui.Text.Info)
                        : Ui.Text.Secondary
                    text: root.editor.multiplayerRunning
                        ? (root.editor.multiplayerPort > 0
                            ? qsTr("Live %1/%2 · :%3")
                                .arg(root.editor.multiplayerConnectedPlayers)
                                .arg(root.editor.multiplayerPlayerCount)
                                .arg(root.editor.multiplayerPort)
                            : qsTr("Starting %1P…").arg(root.editor.multiplayerPlayerCount))
                        : qsTr("Idle")
                }

                Ui.EditorButton {
                    objectName: "profilerLaunch2pButton"
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Outlined
                    text: qsTr("Launch 2P")
                    enabled: root.editor.hasDocument && !root.editor.multiplayerRunning
                    onClicked: root.editor.launchLocalMultiplayer(2)
                }

                Ui.EditorButton {
                    objectName: "profilerLaunch4pButton"
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Outlined
                    text: qsTr("Launch 4P")
                    enabled: root.editor.hasDocument && !root.editor.multiplayerRunning
                    onClicked: root.editor.launchLocalMultiplayer(4)
                }

                Ui.EditorButton {
                    objectName: "profilerStopMpButton"
                    visible: root.editor.multiplayerRunning
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Destructive
                    text: qsTr("Stop")
                    onClicked: root.editor.stopLocalMultiplayer()
                }

                Item {
                    Layout.fillWidth: true
                }

                Ui.Text {
                    text: qsTr("Impairment")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.Select {
                    objectName: "multiplayerImpairmentSelect"
                    Layout.preferredWidth: Ui.Metrics.xxxl * 4
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Network impairment profile")
                    value: root.editor.multiplayerImpairmentProfile
                    options: [
                        { label: qsTr("None (0 ms / 0%)"), value: "none" },
                        { label: qsTr("LAN (4 ms / 0%)"), value: "lan" },
                        { label: qsTr("Mobile 4G (100 ms / 20 ms / 2%)"), value: "mobile4g" },
                        { label: qsTr("Poor (200 ms / 5%)"), value: "poor" }
                    ]
                    onValueCommitted: nextProfile => {
                        root.editor.multiplayerImpairmentProfile = String(nextProfile)
                    }
                }
            }

            Flow {
                Layout.fillWidth: true
                visible: root.editor.multiplayerRunning
                spacing: Ui.Metrics.md

                Ui.Text {
                    objectName: "mpAuthTickStat"
                    text: qsTr("Auth Tick %1").arg(root.editor.multiplayerAuthoritativeTick)
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Primary
                    tight: true
                }

                Ui.Text {
                    objectName: "mpRttStat"
                    text: qsTr("RTT %1 ms").arg(root.editor.multiplayerAvgRttMs.toFixed(1))
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Primary
                    tight: true
                }

                Ui.Text {
                    objectName: "mpBandwidthStat"
                    text: qsTr("Down %1 KiB/s").arg(root.editor.multiplayerDownstreamKibPerSec.toFixed(1))
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Primary
                    tight: true
                }

                Ui.Text {
                    objectName: "mpCorrectionStat"
                    text: qsTr("Correction %1 m (max %2 m)")
                        .arg(root.editor.multiplayerCorrectionMeters.toFixed(3))
                        .arg(root.editor.multiplayerMaxCorrectionMeters.toFixed(3))
                    role: Ui.Typography.MonoCaption
                    tone: root.editor.multiplayerMaxCorrectionMeters > 0.05 ? Ui.Text.Warning : Ui.Text.Primary
                    tight: true
                }
            }

            Flow {
                Layout.fillWidth: true
                visible: root.editor.multiplayerRunning && root.multiplayerPlayers.count > 0
                spacing: Ui.Metrics.xs

                Repeater {
                    model: root.multiplayerPlayers

                    delegate: Ui.Chip {
                        required property int slotIndex
                        required property bool joined
                        required property string controlledEntityId
                        required property real rttMs
                        required property real downstreamKibPerSec
                        variant: Ui.Chip.Tone
                        tone: joined ? Ui.Text.Info : Ui.Text.Secondary
                        text: qsTr("P%1 (%2) · %3 ms · %4 KiB/s")
                            .arg(slotIndex + 1)
                            .arg(controlledEntityId.length > 0
                                ? controlledEntityId
                                : qsTr("unassigned"))
                            .arg(rttMs.toFixed(0))
                            .arg(downstreamKibPerSec.toFixed(1))
                    }
                }
            }
        }

        Rectangle {
            id: sparklineFrame
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            Layout.bottomMargin: Ui.Metrics.md
            radius: Ui.Metrics.radiusControl
            color: Ui.Theme.surfaceInput
            border.width: Ui.Metrics.border
            border.color: Ui.Theme.borderSubtle
            clip: true

            Item {
                id: sparklineArea
                objectName: "profilerSparkline"
                anchors.fill: parent
                anchors.margins: Ui.Metrics.sm
                visible: root.samples.sampleCount > 0

                readonly property real budgetY: {
                    const ceilVal = root.ceilingMs > 0 ? root.ceilingMs : 16.7
                    const ratio = Math.max(0, Math.min(1, root.samples.budgetMs / ceilVal))
                    return height - ratio * height
                }

                onWidthChanged: root.rebuildSparkline()
                onHeightChanged: root.rebuildSparkline()
                Component.onCompleted: root.rebuildSparkline()

                Shape {
                    anchors.fill: parent
                    preferredRendererType: Shape.CurveRenderer

                    ShapePath {
                        strokeColor: Ui.Theme.statusWarning
                        strokeWidth: Ui.Metrics.border
                        strokeStyle: ShapePath.DashLine
                        fillColor: "transparent"
                        startX: 0
                        startY: sparklineArea.budgetY

                        PathLine {
                            x: sparklineArea.width
                            y: sparklineArea.budgetY
                        }
                    }

                    ShapePath {
                        strokeColor: Ui.Theme.accentPrimary
                        strokeWidth: Ui.Metrics.focus
                        fillColor: "transparent"
                        capStyle: ShapePath.RoundCap
                        joinStyle: ShapePath.RoundJoin

                        PathPolyline {
                            id: framePolyline
                            path: []
                        }
                    }
                }
            }

            Ui.EmptyState {
                anchors.centerIn: parent
                visible: root.samples.sampleCount === 0
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
                title: qsTr("No frame samples yet")
                message: qsTr("Press Play or click Record to inspect frame timings and render telemetry.")
            }
        }
    }
}
