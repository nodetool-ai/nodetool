// nt-panel: slot=left id=transcript order=1 title="Text"
// Text-based editing: the sequence transcript and its caption segments. Both tabs read the document
// through one session, which the Transcript tab's selection and the Captions tab's edits go through.
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineTextPanel"
    readonly property var editor: {
        var at = parent
        while (at && at.timeline === undefined) at = at.parent
        return at
    }
    readonly property var timeline: editor ? editor.timeline : null
    readonly property var clock: editor ? editor.clock : null
    readonly property real fps: timeline ? timeline.fps : 30
    property string tab: "transcript"
    clip: true

    function bindGestures() {
        if (!textSession.gestures && editor) textSession.gestures = Context.itemNamed(editor, "clipGestures")
    }
    onVisibleChanged: bindGestures()
    Component.onCompleted: { bindGestures(); Qt.callLater(bindGestures) }

    TranscriptSession {
        id: textSession
        timeline: panel.timeline
        active: panel.visible
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        // Underline tabs, as the other side panels use. The Captions tab shows how many cues there are.
        Ui.TabBar {
            objectName: "textTabs"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            Layout.topMargin: Ui.Metrics.xs
            accessibleName: "Text"
            tabs: [{label: "Transcript", value: "transcript", objectName: "textTab_transcript"},
                   {label: "Captions", value: "captions", objectName: "textTab_captions", count: textSession.cueCount}]
            value: panel.tab
            onValueCommitted: next => panel.tab = next
        }
        Ui.Separator { Layout.fillWidth: true }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: Ui.Metrics.md
            spacing: Ui.Metrics.md
            TranscriptTab {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: panel.tab === "transcript"
                session: textSession
                clock: panel.clock
                timeline: panel.timeline
                fps: panel.fps
            }
            CaptionsTab {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: panel.tab === "captions"
                session: textSession
                clock: panel.clock
                fps: panel.fps
            }
            // The reason the last edit did not apply, beside a warning icon.
            RowLayout {
                Layout.fillWidth: true
                visible: textStatus.text !== ""
                spacing: Ui.Metrics.sm
                Ui.Icon {
                    Layout.alignment: Qt.AlignTop
                    name: "warning"
                    size: Ui.Metrics.iconXs
                    tone: Ui.Text.Warning
                }
                Ui.Text {
                    id: textStatus
                    objectName: "textStatus"
                    Layout.fillWidth: true
                    text: textSession.status
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Warning
                    wrapMode: Text.Wrap
                    Accessible.role: Accessible.AlertMessage
                    Accessible.name: text
                }
            }
        }
    }
}
