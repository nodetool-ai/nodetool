import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

// The regenerate button stays a direct child of the root: tests read `controller` from its parent item.
ColumnLayout {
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
    spacing: Ui.Metrics.md
    ClipInspectorController { id: source; timeline: root.timeline; clipId: inspector.sourceClipId; active: root.active && root.sourceRequired }
    ClipInspectorController { id: inspector; timeline: root.timeline; clipId: root.clipId; active: root.active }
    Ui.Text { role: Ui.Typography.SansLabel; text: "New take"; Layout.fillWidth: true }
    Ui.Text {
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
        text: "Run the prompt for " + (inspector.clipName || "this clip") + " again. The current take stays until you apply a new one."
        Layout.fillWidth: true
        wrapMode: Text.Wrap
    }
    Ui.EditorButton {
        objectName: "regenerateClip"
        Layout.fillWidth: true
        iconName: "refresh"
        text: "Generate new take"
        enabled: root.controller.ready && !root.controller.busy && !inspector.locked
        loading: root.controller.busy
        disabledReason: !root.controller.ready ? "Generation is not ready yet." : root.controller.busy ? "A generation is running."
            : inspector.locked ? "Unlock the clip to generate a new take." : ""
        onClicked: root.controller.regenerate(root.clipId)
    }
}
