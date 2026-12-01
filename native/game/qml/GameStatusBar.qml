pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "gameStatusBar"

    required property EditorController editor

    variant: Ui.Surface.Panel
    radius: 0
    border.width: 0
    implicitHeight: Ui.Metrics.compact

    readonly property string selectionSummary: {
        if (editor.selectedCount > 1) {
            return editor.activeSceneId.length > 0
                ? qsTr("%1 entities selected in %2").arg(editor.selectedCount).arg(editor.activeSceneId)
                : qsTr("%1 entities selected").arg(editor.selectedCount)
        }
        if (editor.hasSelection) {
            const label = editor.selectedName.length > 0 ? editor.selectedName : editor.selectedId
            return label !== editor.selectedId
                ? qsTr("%1 (%2)").arg(label).arg(editor.selectedId)
                : label
        }
        return editor.activeSceneId.length > 0
            ? qsTr("%1 entities in %2").arg(editor.entityCount).arg(editor.activeSceneId)
            : qsTr("%1 entities").arg(editor.entityCount)
    }

    readonly property string modeLabel: !editor.playing
        ? qsTr("Editing")
        : editor.paused
            ? qsTr("Paused")
            : qsTr("Playing")

    readonly property string telemetryText: {
        const backend = editor.renderBackend.length > 0 ? editor.renderBackend : qsTr("Software")
        const cpu = editor.renderCpuMs.toFixed(1)
        const gpu = editor.gpuTimestampsSupported ? " · GPU " + editor.gpuFrameMs.toFixed(1) + " ms" : ""
        return qsTr("Tick %1 · Score %2 · %3 · %4 · %5 ms%6")
            .arg(editor.currentTick)
            .arg(editor.currentScore.toFixed(0))
            .arg(modeLabel)
            .arg(backend)
            .arg(cpu)
            .arg(gpu)
    }

    Ui.Separator {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
    }

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Ui.Metrics.md
        anchors.rightMargin: Ui.Metrics.md
        spacing: Ui.Metrics.md

        Ui.Text {
            objectName: "statusSelectionSummary"
            Layout.fillWidth: true
            text: root.selectionSummary
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            tight: true
            elide: Text.ElideRight
        }

        Ui.Text {
            objectName: "statusTelemetry"
            text: root.telemetryText
            role: Ui.Typography.MonoCaption
            tone: Ui.Text.Primary
            tight: true
        }
    }
}
