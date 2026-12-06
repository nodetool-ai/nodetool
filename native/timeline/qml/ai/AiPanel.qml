// nt-panel: slot=right id=ai order=91 title="AI"
// The Generate form (tools for the selected clip, a new clip at the playhead, and take
// review), plus the tracking tools (Follow object, Smart reframe). The form belongs to the
// toolbar's Generate host; this panel only gives it a place. The Assistant next to it is the
// chat surface.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import "../../src/edit/inspectorsections" as Sections
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "aiPanel"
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
        objectName: "aiPanelController"
        timeline: root.editor ? root.editor.timeline : null
        clock: root.editor && root.visible ? root.editor.clock : null
        clipId: root.selection.length === 1 ? root.selection[0] : ""
    }
    // The registry revision is part of the binding so a late host registration refreshes it.
    readonly property QtObject host: AiHostRegistry.revision >= 0 && gestures ? AiHostRegistry.host(gestures) : null
    property QtObject hostedBy: null
    function placeForm() {
        if (hostedBy && hostedBy !== host) hostedBy.releaseForm(formSlot)
        hostedBy = host
        if (host) host.hostForm(formSlot)
    }
    onHostChanged: placeForm()
    Component.onDestruction: if (hostedBy) hostedBy.releaseForm(formSlot)
    readonly property string mediaType: inspector.mediaType || ""
    // Follow object and Smart reframe apply to any clip with a picture.
    readonly property bool hasPicture: !!inspector.selectedClipId && mediaType !== "audio" && mediaType !== "midi"
    readonly property bool hasTools: !!host || section.eligible || hasPicture
    Ui.EmptyState {
        objectName: "aiPanelEmpty"
        anchors.centerIn: parent
        visible: !root.hasTools
        maxTextWidth: Math.min(root.width - Ui.Metrics.xxl, Ui.Metrics.dialogCompactWidth)
        title: root.selection.length > 1 ? "Several clips selected" : inspector.selectedClipId ? "No AI tools for this clip" : "No clip selected"
        message: root.selection.length > 1 ? "Select one clip to generate from it."
            : inspector.selectedClipId ? "Select a video or image clip, or a generated audio clip." : "Select a clip on the timeline to generate from it or edit it with AI."
    }
    Flickable {
        id: viewport
        objectName: "aiPanelViewport"
        anchors.fill: parent
        anchors.leftMargin: Ui.Metrics.lg
        anchors.rightMargin: Ui.Metrics.lg
        anchors.topMargin: Ui.Metrics.lg
        visible: root.hasTools
        contentWidth: width
        contentHeight: content.height + Ui.Metrics.xxl
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: Ui.ScrollBar { id: scrollBar }
        Column {
            id: content
            width: viewport.width - scrollBar.width
            spacing: Ui.Metrics.lg
            Item {
                id: formSlot
                objectName: "aiPanelGenerateSlot"
                width: parent.width
                height: childrenRect.height
                visible: !!root.host
            }
            // Without a Generate host the clip tools still show here on their own.
            AiInspectorSection {
                id: section
                width: parent.width
                embedded: true
                visible: eligible && !root.host
                timelineModel: inspector.timeline
                gestures: root.gestures
                controller: inspector
            }
            Sections.RegisteredInspectorSections {
                width: parent.width
                panel: "ai"
                timelineModel: inspector.timeline
                gestures: root.gestures
                controller: inspector
            }
        }
    }
}
