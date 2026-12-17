import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

ColumnLayout {
    id: root
    required property TimelineModel timeline
    required property ClipGestureController gestures
    required property var controller
    property bool active: true
    readonly property string clipId: gestures && gestures.selection.length === 1 ? gestures.selection[0] : ""
    visible: clipId !== "" && inspector.mediaType === "audio" && !!inspector.scriptId && !!inspector.scriptLineId
    spacing: Ui.Metrics.md
    readonly property var script: scriptLoader.result && scriptLoader.result.id === inspector.scriptId ? scriptLoader.result.document : null
    readonly property var line: {
        const sections = script ? (script.sections || []) : []
        for (const section of sections) for (const item of (section.lines || []))
            if (item.id === inspector.scriptLineId) return item
        return null
    }
    readonly property var voice: {
        if (!line) return null
        if (line.voiceOverride) return line.voiceOverride
        for (const member of (script.cast || [])) if (member.id === line.speakerId) return member.voice || null
        return null
    }
    readonly property bool ready: !scriptLoader.busy && scriptLoader.error === "" && !!line && !!voice
    readonly property string shortcutLabel: Qt.platform.os === "osx" ? "⌘↵" : "Ctrl+Enter"
    readonly property bool canSubmit: controller.ready && !controller.busy && !inspector.locked && !!voice && !scriptLoader.busy
    function submit() {
        if (canSubmit) controller.submitLineDelivery(clipId, { instructions: instructions.text.trim() })
    }
    onVisibleChanged: if (visible) scriptLoader.openClipScript(clipId)
    onClipIdChanged: if (visible) scriptLoader.openClipScript(clipId)
    ClipInspectorController { id: inspector; timeline: root.timeline; clipId: root.clipId; active: root.active }
    AssistController { id: scriptLoader; timeline: root.timeline }
    Ui.Text { role: Ui.Typography.SansLabel; text: "Revise line delivery"; Layout.fillWidth: true }
    RowLayout {
        visible: scriptLoader.busy
        Layout.fillWidth: true
        spacing: Ui.Metrics.sm
        Ui.BusyIndicator { running: scriptLoader.busy; accessibleName: "Loading line" }
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: "Loading line…"; Layout.fillWidth: true }
    }
    Ui.Banner {
        Layout.fillWidth: true
        visible: !scriptLoader.busy && (scriptLoader.error !== "" || !root.line || !root.voice)
        status: scriptLoader.error !== "" ? Ui.Status.Error : Ui.Status.Warning
        message: scriptLoader.error !== "" ? scriptLoader.error : !root.line ? "Script line unavailable." : "Assign a voice to this line first."
        retryable: scriptLoader.error !== "" || !root.line
        onRetryRequested: scriptLoader.openClipScript(root.clipId)
    }
    Ui.Surface {
        visible: root.ready
        Layout.fillWidth: true
        implicitHeight: lineSummary.implicitHeight + Ui.Metrics.lg * 2
        variant: Ui.Surface.Input
        ColumnLayout {
            id: lineSummary
            anchors.fill: parent
            anchors.margins: Ui.Metrics.lg
            spacing: Ui.Metrics.xs
            Ui.Text {
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                text: "Voice: " + (root.voice ? root.voice.voice || "" : "")
                Layout.fillWidth: true
                elide: Text.ElideRight
            }
            Ui.Text {
                role: Ui.Typography.SansLabel
                text: root.line ? "“" + (root.line.text || "") + "”" : ""
                Layout.fillWidth: true
                wrapMode: Text.Wrap
            }
        }
    }
    ColumnLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: "Direction" }
        Ui.TextArea {
            id: instructions
            objectName: "lineDeliveryInstructions"
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.touch * 2
            wrapMode: TextEdit.Wrap
            placeholderText: "Describe the delivery, for example slower and warmer"
            accessibleName: "Delivery instructions"
        }
    }
    Shortcut {
        enabled: instructions.activeFocus
        sequences: ["Ctrl+Return", "Ctrl+Enter"]
        onActivated: root.submit()
    }
    Ui.EditorButton {
        objectName: "lineDeliverySubmit"
        Layout.fillWidth: true
        variant: Ui.EditorButton.Primary
        iconName: "graphicEq"
        text: "Revise line delivery"
        enabled: root.canSubmit
        loading: root.controller.busy
        disabledReason: !root.controller.ready ? "Generation is not ready yet." : root.controller.busy ? "A generation is running."
            : inspector.locked ? "Unlock the clip to revise it." : !root.voice ? "Assign a voice to this line first." : ""
        shortcutText: root.shortcutLabel
        onClicked: root.submit()
    }
}
