import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
Item {
    id: root
    property alias title: heading.title
    property alias icon: heading.icon
    property alias meta: heading.meta
    property alias checked: heading.checked
    property alias checkboxDisabled: heading.checkboxDisabled
    property alias checkable: heading.checkable
    property alias action: heading.action
    property bool defaultOpen: true
    property bool open: defaultOpen
    property bool divider: true
    // A host that draws its own heading, as Effect Controls does: only the rows show.
    property bool embedded: false
    default property alias content: body.data
    signal toggled(bool open)
    signal checkedChangedByUser(bool next)
    implicitHeight: embedded ? body.implicitHeight : header.height + Ui.Metrics.xs + (open ? body.implicitHeight + Ui.Metrics.micro + Ui.Metrics.md : 0)
    Ui.Separator { width: parent.width; visible: root.divider && !root.embedded }
    Item {
        id: header
        visible: !root.embedded
        y: Ui.Metrics.xs
        width: parent.width
        height: Ui.Metrics.compact
        Ui.EditorButton {
            anchors.fill: parent
            text: ""
            accessibleName: heading.title
            menuButton: true
            menuExpanded: root.open
            variant: Ui.EditorButton.Flat
            density: Ui.EditorButton.Compact
            contentAlignment: Qt.AlignLeft
            onClicked: { root.open = !root.open; root.toggled(root.open) }
        }
        // The chevron sits on the content edge, so the heading lines up with the rows.
        Ui.Icon {
            anchors.verticalCenter: parent.verticalCenter
            name: root.open ? "arrowDropDown" : "navigateNext"
            size: Ui.Metrics.iconSm
            tone: Ui.Text.Secondary
        }
        InspectorSectionTitle {
            id: heading
            x: Ui.Metrics.iconSm + Ui.Metrics.xs
            width: parent.width - x
            onCheckedChangedByUser: next => root.checkedChangedByUser(next)
        }
    }
    Column {
        id: body
        visible: root.open || root.embedded
        x: root.embedded ? 0 : InspectorTokens.sectionIndent
        y: root.embedded ? 0 : header.y + header.height + Ui.Metrics.micro
        width: parent.width - x
        spacing: InspectorTokens.rowSpacing
    }
}
