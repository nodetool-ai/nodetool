// The export queue: one row per export, running one at a time. A row keeps the
// reason when it fails, and the next one carries on. The card shows while the
// queue holds a row or a notice. ExportVideoDialog.qml hosts it.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: card
    objectName: "exportQueueCard"
    required property ExportQueue queue
    // A message about an export that could not be queued.
    property string notice: ""
    signal noticeDismissed()
    readonly property int finishedCount: queue.count - queue.activeCount

    visible: queue.count > 0 || notice.length > 0
    implicitHeight: column.implicitHeight + Ui.Metrics.lg * 2
    height: Math.min(implicitHeight, parent ? parent.height - y - Ui.Metrics.lg : implicitHeight)
    radius: Ui.Metrics.radiusCard
    color: Ui.Theme.surfaceOverlay
    border.width: Ui.Metrics.border
    border.color: Ui.Theme.borderControl
    clip: true

    ColumnLayout {
        id: column
        anchors.fill: parent
        anchors.margins: Ui.Metrics.lg
        spacing: Ui.Metrics.md
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Ui.Text {
                text: "Exports"
                role: Ui.Typography.SansLabel
            }
            Ui.Text {
                Layout.fillWidth: true
                visible: card.queue.count > 0
                text: card.queue.activeCount > 0 ? card.queue.activeCount + " in progress" : card.queue.count + " finished"
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            Item { Layout.fillWidth: true; visible: card.queue.count === 0 }
            Ui.EditorButton {
                objectName: "clearFinishedButton"
                text: "Clear finished"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                visible: card.finishedCount > 0
                onClicked: card.queue.clearFinished()
            }
        }
        Ui.Banner {
            objectName: "exportNotice"
            Layout.fillWidth: true
            visible: card.notice.length > 0
            status: Ui.Status.Error
            message: card.notice
            actionText: "Dismiss"
            onActionTriggered: card.noticeDismissed()
        }
        ListView {
            id: list
            objectName: "exportQueueList"
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(contentHeight, Ui.Metrics.touch * 6)
            Layout.fillHeight: true
            visible: card.queue.count > 0
            clip: true
            interactive: contentHeight > height
            boundsBehavior: Flickable.StopAtBounds
            model: card.queue
            ScrollBar.vertical: Ui.ScrollBar {}
            delegate: ColumnLayout {
                id: row
                // The model's role is named `state`, which an Item already has, so it is read through `model`.
                required property QtObject model
                required property string jobId
                required property string fileName
                required property real ratio
                required property string presetName
                required property string formatLabel
                required property string detail
                required property string error
                readonly property string jobState: model.state
                readonly property string summary: (presetName.length > 0 ? presetName : formatLabel) + " · " + detail
                readonly property string failure: error.length > 0 ? error : detail
                readonly property bool finished: jobState === "done" || jobState === "failed" || jobState === "cancelled"
                objectName: "exportRow_" + jobId
                width: list.width - Ui.Metrics.lg
                spacing: Ui.Metrics.xs
                Ui.Separator { Layout.fillWidth: true; visible: row.y > 0 }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.topMargin: Ui.Metrics.xs
                    spacing: Ui.Metrics.sm
                    // The state mark: a spinner while it runs, a check when saved, an error when failed.
                    Item {
                        Layout.preferredWidth: Ui.Metrics.iconSm
                        Layout.preferredHeight: Ui.Metrics.iconSm
                        Ui.BusyIndicator {
                            anchors.fill: parent
                            visible: row.jobState === "running"
                            running: visible
                            accessibleName: "Exporting"
                        }
                        Ui.Icon {
                            anchors.centerIn: parent
                            visible: row.jobState === "done" || row.jobState === "failed"
                            name: row.jobState === "done" ? "check" : "error"
                            size: Ui.Metrics.iconSm
                            tone: row.jobState === "done" ? Ui.Text.Success : Ui.Text.Error
                        }
                        Ui.StatusDot {
                            anchors.centerIn: parent
                            visible: row.jobState === "queued" || row.jobState === "cancelled"
                            active: false
                        }
                    }
                    Ui.Text {
                        Layout.fillWidth: true
                        text: row.fileName
                        elide: Text.ElideMiddle
                        role: Ui.Typography.SansLabel
                        tone: row.jobState === "cancelled" ? Ui.Text.Secondary : Ui.Text.Primary
                    }
                    Ui.Text {
                        visible: row.jobState === "running"
                        text: Math.round(row.ratio * 100) + "%"
                        role: Ui.Typography.MonoLabel
                        tone: Ui.Text.Secondary
                    }
                    Ui.EditorButton {
                        objectName: "cancelExport_" + row.jobId
                        visible: !row.finished
                        text: "Cancel"
                        density: Ui.EditorButton.Compact
                        onClicked: card.queue.cancel(row.jobId)
                    }
                    Ui.ToolbarIconButton {
                        objectName: "dismissExport_" + row.jobId
                        visible: row.finished
                        iconName: "close"
                        accessibleName: "Dismiss " + row.fileName
                        onClicked: card.queue.remove(row.jobId)
                    }
                }
                Ui.Progress {
                    Layout.fillWidth: true
                    Layout.leftMargin: Ui.Metrics.iconSm + Ui.Metrics.sm
                    visible: row.jobState === "running"
                    value: row.ratio
                    accessibleName: "Export progress for " + row.fileName
                }
                Ui.Text {
                    Layout.fillWidth: true
                    Layout.leftMargin: Ui.Metrics.iconSm + Ui.Metrics.sm
                    Layout.bottomMargin: Ui.Metrics.xs
                    text: row.jobState === "failed" ? row.failure : row.summary
                    elide: row.jobState === "failed" ? Text.ElideNone : Text.ElideRight
                    wrapMode: row.jobState === "failed" ? Text.Wrap : Text.NoWrap
                    role: Ui.Typography.SansCaption
                    tone: row.jobState === "failed" ? Ui.Text.Error : row.jobState === "done" ? Ui.Text.Success : Ui.Text.Secondary
                }
            }
        }
    }
}
