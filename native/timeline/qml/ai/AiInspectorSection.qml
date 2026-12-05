import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../Inspector/primitives" as P

P.InspectorSection {
    id: root
    objectName: "inspectorAiSection"
    property var timelineModel: null
    property var gestures: null
    property var controller: null
    // Use the revision in the result so late host registration refreshes the binding.
    readonly property var host: AiHostRegistry.revision > 0 ? AiHostRegistry.host(gestures) : null
    title: "AI"
    defaultOpen: true
    readonly property string selectedClipId: controller ? controller.selectedClipId : ""
    readonly property string mediaType: controller ? controller.mediaType : ""
    readonly property bool eligible: !!host && !!selectedClipId && (mediaType === "video" || mediaType === "image" ||
             (mediaType === "audio" && (!!controller.workflowId || !!controller.scriptLineId || !!controller.bindingKind)))
    visible: eligible
    Loader {
        width: parent.width
        active: !!root.host && !!root.timelineModel && !!root.gestures
        sourceComponent: Column {
            width: parent.width
            // Each tool is its own group, so groups sit further apart than the rows inside them.
            spacing: Ui.Metrics.xl
            WorkflowClip { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            RegenerateClip { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            LineDelivery { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            ClipOperations { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            Ui.EditorButton {
                objectName: "inspectorReviewTakes"
                width: parent.width
                variant: Ui.EditorButton.Outlined
                iconName: "playlistPlay"
                text: "Review takes"
                description: "Open the Generate dialog to preview, rename and apply takes."
                onClicked: root.host.openReview()
            }
        }
    }
}
