pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// One activity card: state mark, title, status, source, detail, reported
// progress, the full ID, cost, time and the Cancel action. The roles come
// from ActivityModel.
Rectangle {
    id: card
    required property int index
    required property string activityId
    required property string source
    required property string kind
    required property string title
    required property string statusLabel
    required property string detail
    required property real progress
    required property string cost
    required property bool cancellable
    required property bool stale
    required property string updatedClock
    required property bool running
    required property bool failed
    required property bool succeeded
    required property bool cancelEnabled
    required property string cancelReason
    signal cancelRequested()
    objectName: "activityRow_" + index
    height: content.implicitHeight + Ui.Metrics.lg * 2
    radius: Ui.Metrics.radiusCard
    color: Ui.Theme.surfacePanel
    border.width: Ui.Metrics.border
    border.color: card.failed ? Ui.Theme.borderError : Ui.Theme.borderSubtle
    ColumnLayout {
        id: content
        anchors { left: parent.left; right: parent.right; top: parent.top; margins: Ui.Metrics.lg }
        spacing: Ui.Metrics.xs
        // State mark, title and status on one line.
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Item {
                Layout.preferredWidth: Ui.Metrics.iconSm
                Layout.preferredHeight: Ui.Metrics.iconSm
                Layout.alignment: Qt.AlignVCenter
                Ui.BusyIndicator {
                    anchors.fill: parent
                    visible: card.running
                    running: visible
                    accessibleName: "Running"
                }
                Ui.Icon {
                    anchors.centerIn: parent
                    visible: !card.running && (card.failed || card.succeeded)
                    name: card.failed ? "error" : "check"
                    size: Ui.Metrics.iconSm
                    tone: card.failed ? Ui.Text.Error : Ui.Text.Success
                }
                Ui.StatusDot {
                    anchors.centerIn: parent
                    visible: !card.running && !card.failed && !card.succeeded
                    active: false
                }
            }
            Ui.Text {
                Layout.fillWidth: true
                text: card.title
                role: Ui.Typography.SansLabel
                elide: Text.ElideRight
            }
            Ui.Text {
                text: card.statusLabel
                role: Ui.Typography.SansCaption
                tone: card.failed ? Ui.Text.Error : card.succeeded ? Ui.Text.Success : Ui.Text.Secondary
            }
        }
        Ui.Text {
            Layout.fillWidth: true
            text: card.source + (card.stale ? " (last known)" : "") + " · " + card.kind
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            wrapMode: Text.Wrap
        }
        Ui.Text {
            Layout.fillWidth: true
            visible: text !== ""
            text: card.detail
            role: Ui.Typography.SansCaption
            tone: card.failed ? Ui.Text.Error : Ui.Text.Secondary
            wrapMode: Text.Wrap
        }
        Ui.Progress {
            objectName: "activityProgress_" + card.index
            Layout.fillWidth: true
            visible: card.progress >= 0
            value: Math.max(0, Math.min(1, card.progress))
            accessibleName: "Reported progress"
        }
        Ui.TextArea {
            objectName: "activityId_" + card.index
            Layout.fillWidth: true
            value: card.activityId
            role: Ui.Typography.MonoCaption
            variant: Ui.TextArea.Plain
            readOnly: true
            selectByMouse: true
            wrapMode: TextEdit.WrapAnywhere
            accessibleName: "Activity ID " + text
        }
        // Cost, time and the action on the last line.
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.md
            Ui.Text {
                Layout.fillWidth: true
                text: "Cost " + card.cost
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            Ui.Text {
                visible: text !== ""
                text: card.updatedClock
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
            }
            Ui.EditorButton {
                objectName: "activityCancel_" + card.index
                text: "Cancel"
                density: Ui.EditorButton.Compact
                visible: card.cancellable
                enabled: card.cancelEnabled
                disabledReason: card.cancelReason
                accessibleName: "Cancel " + card.title
                onClicked: card.cancelRequested()
            }
        }
    }
}
