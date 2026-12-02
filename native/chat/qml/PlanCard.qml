pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// The agent's todo_write checklist as a card: a header with the done count,
// then one row per task. Done tasks strike through, the active task shows
// progress in accent, and pending tasks show an empty circle.
Ui.Surface {
    id: root
    objectName: "planCard"
    property list<string> contents: []
    property list<string> statuses: []
    property int done: 0
    variant: Ui.Surface.Overlay
    implicitHeight: column.implicitHeight
    Accessible.role: Accessible.List
    Accessible.name: qsTr("Plan, %1 of %2 done").arg(root.done).arg(root.contents.length)
    ColumnLayout {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        spacing: Ui.Metrics.none
        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: ChatMetrics.planHeader
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            spacing: Ui.Metrics.sm
            Ui.Icon { name: "checklist"; size: Ui.Metrics.iconSm; tone: Ui.Text.Secondary }
            Ui.Text {
                text: qsTr("Plan")
                role: Ui.Typography.SansLabel
                tone: Ui.Text.Primary
                tight: true
                Layout.fillWidth: true
            }
            Ui.Text {
                objectName: "planCount"
                text: qsTr("%1 / %2").arg(root.done).arg(root.contents.length)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Disabled
                tight: true
            }
        }
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.border
            color: Ui.Theme.borderSubtle
        }
        Item { Layout.preferredHeight: Ui.Metrics.xs }
        Repeater {
            model: root.contents.length
            delegate: RowLayout {
                id: task
                required property int index
                readonly property string status: root.statuses[task.index] || "pending"
                readonly property string content: root.contents[task.index] || ""
                objectName: "planTask_" + task.status
                Layout.fillWidth: true
                Layout.minimumHeight: ChatMetrics.planRow
                Layout.leftMargin: Ui.Metrics.md
                Layout.rightMargin: Ui.Metrics.md
                spacing: Ui.Metrics.md
                Ui.Icon {
                    name: task.status === "completed" ? "checkCircle" : task.status === "in_progress" ? "circleHalf" : "circleOutline"
                    size: Ui.Metrics.iconSm
                    tone: task.status === "completed" ? Ui.Text.Success : Ui.Text.Disabled
                    domainColor: task.status === "in_progress" ? Ui.Theme.accentPrimary : undefined
                }
                Ui.Text {
                    text: task.content
                    role: Ui.Typography.SansLabel
                    tone: task.status === "in_progress" ? Ui.Text.Primary : Ui.Text.Secondary
                    font.strikeout: task.status === "completed"
                    wrapMode: Text.Wrap
                    tight: true
                    Layout.fillWidth: true
                }
            }
        }
        Item { Layout.preferredHeight: Ui.Metrics.xs }
    }
}
