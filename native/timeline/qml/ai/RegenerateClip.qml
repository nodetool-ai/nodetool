import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

RowLayout {
    id: root
    required property TimelineModel timeline
    required property ClipGestureController gestures
    required property var controller
    property bool active: true
    readonly property string clipId: gestures && gestures.selection.length === 1 ? gestures.selection[0] : ""
    readonly property bool sourceRequired: inspector.bindingKind === "image-to-image" || inspector.bindingKind === "image-to-video"
    readonly property bool sourceAvailable: source.mediaType === "image" && !!source.currentAssetId
    visible: clipId !== "" && ["text-to-image", "image-to-image", "text-to-video", "image-to-video", "text-to-audio", "text-to-music"].includes(inspector.bindingKind)
             && !!inspector.currentAssetId && (!sourceRequired || sourceAvailable)
    ClipInspectorController { id: source; timeline: root.timeline; clipId: inspector.sourceClipId; active: root.active && root.sourceRequired }
    ClipInspectorController { id: inspector; timeline: root.timeline; clipId: root.clipId; active: root.active }
    Ui.Text { role: Ui.Typography.SansLabel; text: "New take for " + (inspector.clipName || "clip"); tone: Ui.Text.Secondary; Layout.fillWidth: true; elide: Text.ElideRight }
    Ui.EditorButton {
        objectName: "regenerateClip"
        text: "Generate new take"
        enabled: root.controller.ready && !root.controller.busy && !inspector.locked
        onClicked: root.controller.regenerate(root.clipId)
    }
}
