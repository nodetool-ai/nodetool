import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import NodeTool.ModelPicker
import "../assets/AssetContext.js" as Context

ColumnLayout {
    id: root
    readonly property var pickerCatalog: catalog
    property string operationValue: "AI edit"
    property string directionValue: ""
    property var durationValue: null
    required property TimelineModel timeline
    required property ClipGestureController gestures
    required property var controller
    property bool active: true
    readonly property string clipId: gestures && gestures.selection.length === 1 ? gestures.selection[0] : ""
    readonly property string mediaType: inspector.mediaType
    readonly property bool extending: mediaType === "video" && operationValue === "Extend"
    readonly property string operationTitle: mediaType === "image" ? "Image to video" : extending ? "Extend" : "AI edit"
    readonly property string shortcutLabel: Qt.platform.os === "osx" ? "⌘↵" : "Ctrl+Enter"
    readonly property bool canSubmit: controller.ready && !controller.busy && !inspector.locked && catalog.selectionAvailable &&
                                      (extending || instruction.text.trim() !== "")
    readonly property string blockedReason: !controller.ready ? "Generation is not ready yet."
        : controller.busy ? "A generation is running."
        : inspector.locked ? "Unlock the clip to generate from it."
        : !catalog.selectionAvailable ? "Choose a model first."
        : !extending && instruction.text.trim() === "" ? (mediaType === "image" ? "Describe the motion first." : "Describe the edit first.")
        : ""
    visible: clipId !== "" && (mediaType === "video" || mediaType === "image")
    spacing: Ui.Metrics.md
    ClipInspectorController { id: inspector; timeline: root.timeline; clipId: root.clipId; active: root.active }
    ModelCatalogController {
        id: catalog
        mode: root.mediaType === "image" ? "image_to_video" : root.extending ? "extend_video" : "video_to_video"
    }
    Connections { target: root.timeline; function onDocumentReplaced() { catalog.reload() } }

    function openProviderSettings() {
        const dialog = Context.itemNamed(root.Window.window ? root.Window.window.contentItem : null, "providerSettingsDialog")
        if (dialog) dialog.open()
    }
    function submit() {
        if (!root.canSubmit) return
        const selected = catalog.selectedModel
        const videoModel = { id: selected.id, provider: selected.provider, durations: catalog.constraints.durations || [],
            aspectRatios: catalog.constraints.aspectRatios || [], resolutions: catalog.constraints.resolutions || [],
            supportedTasks: selected.supported_tasks || [] }
        if (root.mediaType === "image") {
            root.controller.submitImageToVideo(root.clipId, videoModel, { prompt: instruction.text.trim() })
        } else if (root.extending) {
            root.controller.submitExtension(root.clipId, videoModel, { direction: direction.value === "End" ? "end" : "start",
                prompt: instruction.text.trim(), addedSourceDurationMs: Number(extraDuration.value) * 1000 })
        } else {
            root.controller.submitMediaEdit(root.clipId, { instruction: instruction.text.trim(), provider: selected.provider,
                model: selected.id, resolution: (catalog.constraints.resolutions || [])[0] || inspector.clip.resolution || "" })
        }
    }

    ColumnLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.micro
        Ui.Text { role: Ui.Typography.SansLabel; text: root.operationTitle; Layout.fillWidth: true; elide: Text.ElideRight }
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: inspector.clipName || "Clip"; Layout.fillWidth: true; elide: Text.ElideRight }
    }
    Ui.SegmentedControl {
        id: operation
        objectName: "clipAiOperation"
        visible: root.mediaType === "video"
        variant: Ui.SegmentedControl.Tray
        options: [{label: "AI edit", value: "AI edit"}, {label: "Extend", value: "Extend"}]
        value: root.operationValue
        optionNamePrefix: "clipAiOperation_"
        accessibleName: "Clip operation"
        onValueCommitted: next => root.operationValue = next
    }
    ColumnLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: "Model" }
        ModelPickerButton {
            id: modelPicker
            objectName: "clipAiModel"
            Layout.fillWidth: true
            catalog: root.pickerCatalog
            Accessible.name: "Clip generation model"
            onAddProvidersRequested: root.openProviderSettings()
        }
    }
    Ui.Banner {
        Layout.fillWidth: true
        visible: catalog.error !== ""
        status: Ui.Status.Error
        message: catalog.error
        actionText: "Providers"
        onActionTriggered: root.openProviderSettings()
    }
    ColumnLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: root.mediaType === "image" ? "Motion" : root.extending ? "Prompt (optional)" : "Instruction" }
        Ui.TextArea {
            id: instruction
            objectName: "clipAiInstruction"
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.touch * 2
            wrapMode: TextEdit.Wrap
            placeholderText: root.mediaType === "image" ? "Describe the motion" : root.extending ? "Describe the extension" : "Describe the edit"
            accessibleName: "Generation instructions"
        }
    }
    Shortcut {
        enabled: instruction.activeFocus
        sequences: ["Ctrl+Return", "Ctrl+Enter"]
        onActivated: root.submit()
    }
    GridLayout {
        visible: root.extending
        Layout.fillWidth: true
        columns: 2
        columnSpacing: Ui.Metrics.md
        rowSpacing: Ui.Metrics.xs
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: "Extend from" }
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: "Seconds" }
        Ui.Select {
            id: direction
            Layout.fillWidth: true
            Layout.preferredWidth: 1
            readonly property var tasks: catalog.selectedModel.supported_tasks || []
            readonly property bool explicitDirections: tasks.includes("extend_video_start") || tasks.includes("extend_video_end")
            readonly property var choices: explicitDirections ? [tasks.includes("extend_video_end") ? "End" : "", tasks.includes("extend_video_start") ? "Start" : ""].filter(x => x !== "") : ["End", "Start"]
            options: choices.map(choice => ({label: choice, value: choice}))
            value: choices.includes(root.directionValue) ? root.directionValue : choices[0]
            accessibleName: "Extend from"
            onValueCommitted: next => root.directionValue = next
        }
        Ui.Select {
            id: extraDuration
            Layout.fillWidth: true
            Layout.preferredWidth: 1
            readonly property var choices: catalog.constraints.durations && catalog.constraints.durations.length ? catalog.constraints.durations : [2, 3, 5, 8]
            options: choices.map(choice => ({label: String(choice), value: choice}))
            value: choices.includes(root.durationValue) ? root.durationValue : choices.includes(3) ? 3 : choices[0]
            accessibleName: "Extension duration"
            onValueCommitted: next => root.durationValue = next
        }
    }
    Ui.EditorButton {
        objectName: "clipAiSubmit"
        Layout.fillWidth: true
        variant: Ui.EditorButton.Primary
        iconName: "autoAwesome"
        text: root.mediaType === "image" ? "Generate video" : root.extending ? "Generate extension" : "Generate edit"
        enabled: root.canSubmit
        loading: root.controller.busy
        disabledReason: root.blockedReason
        shortcutText: root.shortcutLabel
        onClicked: root.submit()
    }
}
