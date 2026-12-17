// nt-panel: slot=right id=inspector order=0 title="Inspector"
// What this item is: its identity card, Media and Timing, and Text, Shape, Caption or Transition
// for an item of that kind. Every other control has one owner in its own panel.
// PanelSlot supplies no properties. Follow the visual parent chain to the
// TimelineEditor (timeline + clock), then its TracksRegion (gestures).
// All lookups are guarded. Outside an editor this panel shows No selection.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import "../../src/edit/inspectorsections" as Sections
import NodeTool.UiPrimitives as Ui
Rectangle {
    id: root
    objectName: "timelineInspector"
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
    // A transition lives at a clip's start, so its edit point can select the item with no clip selected.
    readonly property string transitionClipId: selection.length === 0 && gestures && gestures.selectedEdit && gestures.selectedEdit.edge === "start" ? gestures.selectedEdit.clipId : ""
    ClipInspectorController {
        id: inspector
        objectName: "clipInspectorController"
        // A hidden dock panel keeps its state; the controller refreshes when the panel shows again.
        active: root.visible
        timeline: root.editor ? root.editor.timeline : null
        clock: root.editor && root.visible ? root.editor.clock : null
        clipId: root.selection.length === 1 ? root.selection[0] : root.transitionClipId
        onRowEdited: row => { if (root.gestures) root.gestures.keyframeRow = row }
    }
    readonly property var timelineModel: inspector.timeline
    readonly property bool groupSelected: inspector.mediaType === "group"
    Flickable {
        id: viewport
        objectName: "inspectorViewport"
        anchors.fill: parent
        anchors.leftMargin: Ui.Metrics.lg
        anchors.rightMargin: Ui.Metrics.lg
        anchors.topMargin: Ui.Metrics.md
        contentWidth: width
        contentHeight: content.height + Ui.Metrics.xl * 2
        clip: true
        ScrollBar.vertical: Ui.ScrollBar {
            id: scrollBar
            objectName: "inspectorScrollBar"
        }
        Column {
            id: content
            // The viewport's width, not the content item's: that one follows
            // the children and let the rows run past the right margin.
            width: viewport.width - scrollBar.width
            // The identity card stands apart from the first section divider.
            spacing: Ui.Metrics.md
            Column {
                width: parent.width
                visible: root.selection.length === 0 && !root.transitionClipId
                topPadding: Ui.Metrics.xl
                spacing: Ui.Metrics.md
                Ui.Text { width: parent.width; text: "No selection"; horizontalAlignment: Text.AlignHCenter; role: Ui.Typography.SansLabel }
                Ui.Text { width: parent.width; text: "Select a clip on the timeline to edit its properties."; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.WordWrap; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
            }
            Column {
                width: parent.width
                visible: root.selection.length > 1
                spacing: Ui.Metrics.md
                InspectorHeader {
                    objectName: "multiSelectionHeader"
                    width: parent.width
                    eyebrow: root.selection.length + " clips"
                    actions: [{icon:"deleteOutline", label:"Delete selection", variant:"danger"}]
                    onActionTriggered: label => {
                        if (label === "Delete selection" && root.timelineModel) root.timelineModel.applyEdit("deleteSelected", {selectedIds:root.selection})
                    }
                }
                Column {
                    x: Ui.Metrics.micro
                    width: parent.width - x * 2
                    spacing: Ui.Metrics.md
                    Sections.InspectorActionButton {
                        objectName: "groupSelectedClips"
                        text: "Group selected clips"
                        onClicked: { if (root.timelineModel) root.timelineModel.applyEdit("groupClips", {selectedIds:root.selection, linked:!root.gestures || root.gestures.linkedSelection !== false}) }
                    }
                    Ui.Text {
                        objectName: "groupSelectionHelp"
                        width: parent.width
                        text: "Grouping parents these clips to one group clip: it moves, trims and fades them together. Per-field editing of several clips at once is not yet supported."
                        role: Ui.Typography.SansLabel
                        tone: Ui.Text.Secondary
                        wrapMode: Text.WordWrap
                    }
                }
            }
            ClipIdentityCard {
                objectName: "clipIdentityCard"
                width: parent.width
                visible: !!inspector.selectedClipId
                name: inspector.clipName || ""
                metadata: {
                    const clip = inspector
                    if (!clip.selectedClipId) return []
                    const type = clip.mediaType || ""
                    const parts = [type.charAt(0).toUpperCase()+type.slice(1),(clip.durationMs/1000).toFixed(clip.durationMs < 10000 ? 2 : 1)+"s"]
                    if (clip.clipWidth && clip.clipHeight) parts.push(clip.clipWidth+"×"+clip.clipHeight)
                    return parts
                }
                accentColor: TimelineVisuals.clipAccent(inspector.mediaType || "video")
            }
            // Keep section instances alive without a selection. Extension
            // sections own their selection logic, including a zero height.
            Column {
                width: parent.width
                visible: !!inspector.selectedClipId && !root.groupSelected
                spacing: Ui.Metrics.xs
                Sections.RegisteredInspectorSections {
                    width: parent.width
                    timelineModel: root.timelineModel
                    gestures: root.gestures
                    controller: inspector
                }
            }
            Sections.ClipGroupPanel {
                width: parent.width
                visible: !!inspector.selectedClipId && root.groupSelected
                timelineModel: root.timelineModel
                gestures: root.gestures
                controller: inspector
            }
        }
    }
}
