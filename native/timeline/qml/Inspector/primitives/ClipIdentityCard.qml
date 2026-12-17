import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
// A compact identity line: the name on one elided line, then the type dot and metadata.
// A text clip's name is its whole text, so line breaks fold into spaces here and the
// full name shows in a tooltip.
InspectorCard {
    id: root
    property string name: ""
    property var metadata: []
    property color accentColor: Ui.Theme.accentPrimary
    readonly property string singleLineName: root.name.replace(/\s*\n\s*/g, " ").trim()
    spacing: Ui.Metrics.micro
    Ui.Text {
        id: title
        width: parent.width
        text: root.singleLineName
        maximumLineCount: 1
        elide: Text.ElideRight
        role: Ui.Typography.SansLabel
        HoverHandler { id: titleHover }
        Ui.Tooltip { trigger: title; visible: titleHover.hovered && title.truncated; text: root.name }
    }
    RowLayout {
        width: parent.width
        visible: root.metadata.length > 0
        spacing: Ui.Metrics.sm
        Rectangle {
            Layout.alignment: Qt.AlignVCenter
            implicitWidth: Ui.Metrics.sm
            implicitHeight: implicitWidth
            radius: Ui.Metrics.radiusPill
            color: root.accentColor
        }
        Ui.Text {
            Layout.fillWidth: true
            text: root.metadata.join(" · ")
            maximumLineCount: 1
            elide: Text.ElideRight
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
        }
    }
}
