import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

ColumnLayout {
    id: root
    required property var modelData
    readonly property var timeline: modelData.timeline || ({})
    readonly property var tracks: timeline.tracks || []
    readonly property real durationMs: Math.max(1, timeline.durationMs || 0)
    spacing: Ui.Metrics.xs

    function trackColor(kind) {
        if (kind === "audio") { return Ui.Theme.statusSuccess }
        if (kind === "text" || kind === "caption") { return Ui.Theme.statusWarning }
        if (kind === "effect" || kind === "adjustment") { return Ui.Theme.accentSecondary }
        return Ui.Theme.accentPrimary
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Icon { name: "movie"; domainColor: Ui.Theme.accentPrimary }
        Ui.Text {
            objectName: "output-timeline-title"
            Layout.fillWidth: true
            text: root.timeline.name || "Timeline"
            role: Ui.Typography.SansLabel
            elide: Text.ElideRight
        }
        Ui.Text {
            objectName: "output-timeline-meta"
            text: root.timeline.meta || ""
            role: Ui.Typography.MonoCaption
            tone: Ui.Text.Secondary
        }
    }

    Rectangle {
        objectName: "output-timeline-tracks"
        Layout.fillWidth: true
        implicitHeight: tracksColumn.implicitHeight + Ui.Metrics.md * 2
        color: Ui.Theme.surfaceCanvas
        radius: Ui.Metrics.radiusControl
        border.width: Ui.Metrics.border
        border.color: Ui.Theme.borderSubtle
        clip: true

        ColumnLayout {
            id: tracksColumn
            anchors.fill: parent
            anchors.margins: Ui.Metrics.md
            spacing: Ui.Metrics.xs

            Repeater {
                model: root.tracks
                RowLayout {
                    id: trackRow
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    Ui.Text {
                        Layout.preferredWidth: Ui.Metrics.touch * 2
                        text: trackRow.modelData.name || trackRow.modelData.kind || "Track"
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        elide: Text.ElideRight
                    }
                    Rectangle {
                        id: lane
                        Layout.fillWidth: true
                        implicitHeight: Ui.Metrics.md + Ui.Metrics.sm
                        radius: Ui.Metrics.radiusControl / 2
                        color: Ui.Theme.surfacePanel
                        border.width: Ui.Metrics.border
                        border.color: Ui.Theme.borderSubtle
                        clip: true
                        Repeater {
                            model: trackRow.modelData.clips || []
                            Rectangle {
                                required property var modelData
                                x: Math.max(0, (modelData.startMs || 0) / root.durationMs * lane.width)
                                width: Math.max(Ui.Metrics.xs, (modelData.durationMs || 0) / root.durationMs * lane.width)
                                y: Ui.Metrics.border
                                height: Math.max(0, lane.height - Ui.Metrics.border * 2)
                                radius: Ui.Metrics.radiusControl / 2
                                color: Qt.alpha(root.trackColor(trackRow.modelData.kind), 0.72)
                                border.width: Ui.Metrics.border
                                border.color: root.trackColor(trackRow.modelData.kind)
                            }
                        }
                    }
                }
            }

            Ui.Text {
                objectName: "output-timeline-summary"
                Layout.fillWidth: true
                visible: root.tracks.length === 0
                horizontalAlignment: Text.AlignHCenter
                text: root.timeline.summary || "Timeline reference"
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.Wrap
            }
        }
    }

    Ui.Text {
        Layout.fillWidth: true
        visible: (root.timeline.stats || "").length > 0
        text: root.timeline.stats || ""
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
        wrapMode: Text.Wrap
    }
}
