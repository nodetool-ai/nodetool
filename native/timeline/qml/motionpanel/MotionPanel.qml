// nt-panel: slot=right id=motion order=6 title="Motion"
// How a selected clip moves over time: Animate and Advanced motion. Follow
// object and Smart reframe, which run tracking models, sit in the AI panel.
// Effect Controls holds the clip's fixed transform and its keyframes.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import "../../src/edit/inspectorsections" as Sections
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "motionPanel"
    implicitWidth: 360
    implicitHeight: parent && parent.parent ? parent.parent.height : 480
    color: Ui.Theme.surfaceCanvas
    function editorAbove() {
        let item = parent
        while (item) {
            if (item.timeline !== undefined && item.clock !== undefined) return item
            item = item.parent
        }
        return null
    }
    function findGestures(item) {
        if (!item) return null
        if (item.gestures !== undefined) return item.gestures
        const children = item.children || []
        for (let i = 0; i < children.length; ++i) {
            const found = findGestures(children[i])
            if (found) return found
        }
        return null
    }
    property var editor: null
    property var gestures: null
    function attach() {
        editor = editorAbove()
        gestures = findGestures(editor)
    }
    Component.onCompleted: Qt.callLater(attach)
    onParentChanged: Qt.callLater(attach)
    readonly property var selection: gestures ? gestures.selection : []
    ClipInspectorController {
        id: inspector
        objectName: "motionPanelController"
        timeline: root.editor ? root.editor.timeline : null
        // A hidden panel takes no playhead ticks.
        clock: root.editor && root.visible ? root.editor.clock : null
        clipId: root.selection.length === 1 ? root.selection[0] : ""
        onRowEdited: row => { if (root.gestures) root.gestures.keyframeRow = row }
    }
    readonly property string mediaType: inspector.mediaType || ""
    readonly property bool hasPicture: !!inspector.selectedClipId && mediaType !== "audio" && mediaType !== "midi"
    // The type, length and frame size of the clip, as the Inspector's identity card shows them.
    readonly property list<string> clipMetadata: {
        if (!root.hasPicture) return []
        const parts = [mediaType.charAt(0).toUpperCase() + mediaType.slice(1), (inspector.durationMs / 1000).toFixed(inspector.durationMs < 10000 ? 2 : 1) + "s"]
        if (inspector.clipWidth && inspector.clipHeight) parts.push(inspector.clipWidth + "×" + inspector.clipHeight)
        return parts
    }
    Ui.EmptyState {
        objectName: "motionPanelEmpty"
        anchors.centerIn: parent
        visible: !root.hasPicture
        // Keep a positive width, so the text wraps in a narrow dock instead of running past the edges.
        maxTextWidth: Math.max(Ui.Metrics.panelWidth / 4, Math.min(root.width - Ui.Metrics.xxl, Ui.Metrics.dialogCompactWidth))
        title: root.selection.length > 1 ? "Several clips selected" : inspector.selectedClipId ? "This clip has no picture" : "No clip selected"
        message: root.selection.length > 1 ? "Select one clip to animate it." : "Select a video, image or text clip on the timeline to animate it."
    }
    Flickable {
        id: viewport
        objectName: "motionPanelViewport"
        // The viewport spans the panel, so the scroll bar sits on the panel edge inside the content padding.
        anchors.fill: parent
        visible: root.hasPicture
        contentWidth: width
        contentHeight: content.y + content.height + Ui.Metrics.xl
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: Ui.ScrollBar {}
        Column {
            id: content
            x: Ui.Metrics.lg
            y: Ui.Metrics.md
            width: Math.max(0, viewport.width - 2 * Ui.Metrics.lg)
            spacing: Ui.Metrics.md
            // The clip this panel animates, for when the Inspector sits behind another tab.
            ClipIdentityCard {
                objectName: "motionPanelClip"
                width: parent.width
                name: inspector.clipName || ""
                metadata: root.clipMetadata
                accentColor: TimelineVisuals.clipAccent(root.mediaType || "video")
            }
            Ui.Banner {
                objectName: "motionPanelLocked"
                width: parent.width
                visible: inspector.locked
                status: Ui.Status.Info
                message: "This clip or its track is locked. Unlock it to change its motion."
            }
            Column {
                width: parent.width
                spacing: Ui.Metrics.xs
                KeyframeAnimations {
                    objectName: "motionPanelAnimate"
                    width: parent.width
                    controller: inspector
                    defaultOpen: true
                }
                Sections.RegisteredInspectorSections {
                    width: parent.width
                    panel: "motion"
                    timelineModel: inspector.timeline
                    gestures: root.gestures
                    controller: inspector
                }
            }
        }
    }
}
