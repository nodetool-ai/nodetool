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
            spacing: Ui.Metrics.md
            WorkflowClip { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            RegenerateClip { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            LineDelivery { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            ClipOperations { width: parent.width; timeline: root.timelineModel; gestures: root.gestures; controller: root.host.generationController; active: root.visible && root.open }
            Ui.EditorButton {
                objectName: "inspectorReviewTakes"
                text: "Review takes"
                onClicked: root.host.openReview()
            }
        }
    }
}
