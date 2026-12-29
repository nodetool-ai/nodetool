import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// The web editor's left icon rail: a logo, the left panel views, the theme toggle and the panel toggle.
// Source: web/src/components/panels/PanelLeft.tsx (VerticalToolbar), web/src/config/quickAccessCategories.tsx
// (LEFT_PANEL_TOP_LEVEL) and web/src/components/node_menu/QuickAccessSidebar.tsx.
Rectangle {
    id: root
    required property PanelLayout panels
    EditorRoles { id: roles }
    color: roles.chrome
    implicitWidth: roles.railWidth
    Rectangle { anchors.right: parent.right; height: parent.height; width: Ui.Metrics.border; color: roles.chromeDivider }
    // One rail button. A view with no native panel stays visible and disabled, and its tooltip says why.
    component RailEntry: Item {
        id: entry
        property string glyph: ""
        property string label: ""
        property string tip: label
        // Why this view cannot open. An empty reason means it opens.
        property string unavailable: ""
        property bool active: false
        property alias button: button
        signal activated()
        Layout.alignment: Qt.AlignHCenter
        Layout.preferredWidth: Ui.Metrics.comfortable
        Layout.preferredHeight: Ui.Metrics.comfortable
        Rectangle {
            anchors.fill: parent
            radius: Ui.Metrics.radiusCard
            color: entry.active ? roles.railActive : "transparent"
            border.width: entry.active ? Ui.Metrics.border : Ui.Metrics.none
            border.color: roles.chromeDivider
        }
        Ui.ToolbarIconButton {
            id: button
            anchors.fill: parent
            text: entry.label
            accessibleName: entry.tip
            disabledReason: entry.unavailable
            iconName: entry.glyph
            iconSize: Ui.Metrics.iconMd
            iconTone: !enabled ? Ui.Text.Disabled : entry.active ? Ui.Text.Primary : Ui.Text.Secondary
            iconColor: !enabled ? undefined : (entry.active || hovered) ? roles.toolbarIconHover : roles.toolbarIcon
            active: entry.active
            enabled: entry.unavailable === ""
            onClicked: entry.activated()
        }
    }
    ColumnLayout {
        anchors.fill: parent
        anchors.topMargin: Ui.Metrics.md
        anchors.bottomMargin: Ui.Metrics.lg
        anchors.rightMargin: Ui.Metrics.border
        spacing: Ui.Metrics.md
        Image { Layout.alignment: Qt.AlignHCenter; Layout.preferredWidth: Ui.Metrics.iconLg; Layout.preferredHeight: Ui.Metrics.iconLg; source: "qrc:/editor/resources/nodetool_48px.png"; sourceSize: Qt.size(48, 48); fillMode: Image.PreserveAspectFit; Accessible.name: "NodeTool" }
        Item { Layout.preferredHeight: Ui.Metrics.xs }
        RailEntry {
            objectName: "rail-documents"
            label: "Documents"
            glyph: "folderCopyOutlined"
            active: root.panels.browserVisible
            onActivated: root.panels.toggleBrowser()
        }
        RailEntry {
            objectName: "rail-files"
            label: "Files"
            glyph: "folderOutlined"
            active: root.panels.filesVisible
            onActivated: root.panels.toggleFiles()
        }
        RailEntry {
            objectName: "rail-library"
            label: "Library"
            glyph: "collectionsOutlined"
            active: root.panels.libraryVisible
            onActivated: root.panels.toggleLibrary()
        }
        RailEntry {
            objectName: "rail-entities"
            label: "Entities"
            glyph: "personOutline"
            active: root.panels.entitiesVisible
            onActivated: root.panels.toggleEntities()
        }
        RailEntry {
            objectName: "rail-examples"
            label: "Examples"
            glyph: "exploreOutlined"
            active: root.panels.examplesVisible
            onActivated: root.panels.toggleExamples()
        }
        RailEntry {
            objectName: "rail-nodes"
            label: "Nodes"
            glyph: "hub"
            active: root.panels.catalogVisible
            onActivated: root.panels.toggleCatalog()
        }
        Item { Layout.fillHeight: true }
        Ui.Separator { Layout.fillWidth: true; Layout.leftMargin: Ui.Metrics.md; Layout.rightMargin: Ui.Metrics.md }
        RailEntry {
            objectName: "rail-theme"
            label: Ui.Theme.dark ? "Light" : "Dark"
            tip: Ui.Theme.dark ? qsTr("Switch to light mode") : qsTr("Switch to dark mode")
            glyph: Ui.Theme.dark ? "sunny" : "darkMode"
            onActivated: Ui.Theme.preference = Ui.Theme.dark ? Ui.Theme.Light : Ui.Theme.Dark
        }
        RailEntry {
            objectName: "rail-panel"
            label: "Toggle panel"
            glyph: "code"
            onActivated: root.panels.togglePanel()
        }
    }
}
