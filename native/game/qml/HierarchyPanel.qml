pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "hierarchyPanel"

    required property EditorController editor

    property string contextEntityId: ""

    function buildSceneOptions() {
        const model = root.editor.sceneModel
        const items = []
        for (let i = 0; i < model.count; ++i) {
            const idx = model.index(i, 0)
            const id = String(model.data(idx, SceneListModel.SceneIdRole))
            const name = String(model.data(idx, SceneListModel.NameRole))
            items.push({ label: name.length > 0 ? name : id, value: id })
        }
        return items
    }

    function presetMenuEntries() {
        if (root.editor.is2D) {
            return [
                { id: "sprite", label: qsTr("Sprite"), icon: "image" },
                { id: "wall", label: qsTr("Wall"), icon: "layers" },
                { id: "collectible", label: qsTr("Collectible"), icon: "star" },
                { id: "trigger", label: qsTr("Trigger"), icon: "filterCenterFocus" },
                { id: "camera", label: qsTr("Camera"), icon: "videocam" },
                { id: "empty", label: qsTr("Empty"), icon: "layers" }
            ]
        }
        return [
            { id: "box", label: qsTr("Box"), icon: "viewInAr" },
            { id: "sphere", label: qsTr("Sphere"), icon: "circleOutline" },
            { id: "light", label: qsTr("Light"), icon: "sunny" },
            { id: "camera", label: qsTr("Camera"), icon: "videocam" },
            { id: "character", label: qsTr("Character"), icon: "personOutline" },
            { id: "empty", label: qsTr("Empty"), icon: "layers" }
        ]
    }

    function openEntityMenu(entityId: string, anchor: Item, x: real, y: real): void {
        contextEntityId = entityId
        if (root.editor.selectedId !== entityId) {
            root.editor.select(entityId)
        }
        entityContextMenu.popupAt(anchor, x, y)
    }

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            Ui.Select {
                id: sceneSelector
                objectName: "sceneSelector"
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Active scene")
                value: root.editor.activeSceneId
                options: {
                    root.editor.sceneModel.count
                    root.editor.revision
                    root.editor.activeSceneId
                    return root.buildSceneOptions()
                }
                onValueCommitted: nextScene => root.editor.selectScene(String(nextScene))
            }

            Ui.MenuButton {
                id: addEntityButton
                objectName: "addEntityButton"
                text: qsTr("Add")
                iconName: "add"
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Add entity preset")
                menuComponent: Component {
                    Ui.ContextMenu {
                        objectName: "addEntityMenu"
                        entries: root.presetMenuEntries()
                        onEntryTriggered: presetId => root.editor.addEntityPreset(presetId)
                    }
                }
            }
        }

        Item {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.sm
            Layout.rightMargin: Ui.Metrics.sm
            Layout.bottomMargin: Ui.Metrics.sm
            implicitHeight: filterField.implicitHeight

            Ui.TextField {
                id: filterField
                objectName: "hierarchyFilterField"
                anchors.fill: parent
                density: Ui.EditorButton.Compact
                leadingIcon: "search"
                clearable: true
                placeholderText: qsTr("Filter entities...")
                accessibleName: qsTr("Filter entities")
                value: root.editor.entityTreeModel.filterText
                onValuePreviewed: v => root.editor.entityTreeModel.filterText = v
                onValueCommitted: v => root.editor.entityTreeModel.filterText = v
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            ListView {
                id: hierarchy
                objectName: "hierarchy"
                anchors.fill: parent
                anchors.margins: Ui.Metrics.xs
                clip: true
                spacing: Ui.Metrics.micro
                reuseItems: true
                cacheBuffer: 240
                model: root.editor.entityTreeModel
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Item {
                    id: rowRoot
                    required property string entityId
                    required property string name
                    required property string parentId
                    required property int depth
                    required property bool hasChildren
                    required property bool expanded
                    required property bool selected
                    required property bool isPrefab
                    required property string iconName
                    required property string kindCaption
                    required property bool hasError
                    required property bool isGroupHeader

                    property bool shiftPressed: false

                    objectName: isGroupHeader ? ("hierarchyGroup-" + entityId) : ("entity-" + entityId)
                    width: hierarchy.width
                    height: Ui.Metrics.compact

                    Ui.ListRow {
                        id: listRow
                        anchors.fill: parent
                        flat: true
                        active: !rowRoot.isGroupHeader && rowRoot.selected
                        accessibleName: rowRoot.isGroupHeader
                            ? qsTr("%1 section (%2)").arg(rowRoot.name).arg(rowRoot.kindCaption)
                            : qsTr("Select %1").arg(rowRoot.name)
                        onClicked: {
                            if (rowRoot.isGroupHeader) {
                                root.editor.entityTreeModel.toggleExpanded(rowRoot.entityId)
                            } else if (rowRoot.shiftPressed) {
                                root.editor.selectAdditive(rowRoot.entityId)
                            } else {
                                root.editor.select(rowRoot.entityId)
                            }
                            rowRoot.shiftPressed = false
                        }

                        MouseArea {
                            anchors.fill: parent
                            acceptedButtons: Qt.LeftButton | Qt.RightButton
                            onPressed: mouse => {
                                if (mouse.button === Qt.RightButton) {
                                    if (!rowRoot.isGroupHeader) {
                                        root.openEntityMenu(rowRoot.entityId, rowRoot, mouse.x, mouse.y)
                                    }
                                    mouse.accepted = true
                                } else {
                                    rowRoot.shiftPressed = Boolean(mouse.modifiers & Qt.ShiftModifier)
                                    mouse.accepted = false
                                }
                            }
                        }

                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: Ui.Metrics.xs + Ui.Metrics.lg * rowRoot.depth
                            anchors.rightMargin: Ui.Metrics.sm
                            spacing: Ui.Metrics.xs

                            Ui.ToolbarIconButton {
                                objectName: "expand-" + rowRoot.entityId
                                visible: rowRoot.hasChildren
                                iconName: rowRoot.expanded ? "arrowDropDown" : "chevronRight"
                                iconSize: Ui.Metrics.iconXs
                                implicitWidth: Ui.Metrics.small
                                implicitHeight: Ui.Metrics.small
                                focusPolicy: Qt.NoFocus
                                accessibleName: rowRoot.expanded ? qsTr("Collapse %1").arg(rowRoot.name) : qsTr("Expand %1").arg(rowRoot.name)
                                onClicked: root.editor.entityTreeModel.toggleExpanded(rowRoot.entityId)
                            }

                            Item {
                                visible: !rowRoot.hasChildren && !rowRoot.isGroupHeader
                                Layout.preferredWidth: Ui.Metrics.small
                                Layout.preferredHeight: Ui.Metrics.small
                            }

                            Ui.Icon {
                                name: rowRoot.iconName.length > 0 ? rowRoot.iconName : "layers"
                                size: Ui.Metrics.iconXs
                                tone: rowRoot.hasError
                                    ? Ui.Text.Error
                                    : rowRoot.selected
                                        ? Ui.Text.Primary
                                        : Ui.Text.Secondary
                            }

                            Ui.Text {
                                Layout.fillWidth: true
                                text: rowRoot.name
                                role: rowRoot.isGroupHeader ? Ui.Typography.SansCaption : Ui.Typography.SansLabel
                                weight: rowRoot.isGroupHeader || rowRoot.selected ? Font.DemiBold : Font.Normal
                                tone: rowRoot.hasError
                                    ? Ui.Text.Error
                                    : rowRoot.isGroupHeader
                                        ? Ui.Text.Secondary
                                        : Ui.Text.Primary
                                tight: true
                                elide: Text.ElideRight
                            }

                            Ui.Text {
                                visible: rowRoot.kindCaption.length > 0
                                text: rowRoot.kindCaption
                                role: Ui.Typography.MonoCaption
                                tone: Ui.Text.Secondary
                                tight: true
                            }
                        }
                    }
                }
            }

            Ui.EmptyState {
                anchors.centerIn: parent
                visible: hierarchy.count === 0
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 4, parent.width - Ui.Metrics.xl)
                title: root.editor.entityTreeModel.filterText.length > 0
                    ? qsTr("No matching entities")
                    : qsTr("No entities in scene")
                message: root.editor.entityTreeModel.filterText.length > 0
                    ? qsTr("Clear the filter or add an entity.")
                    : qsTr("Use Add to create an entity in this scene.")
            }
        }
    }

    Ui.ContextMenu {
        id: entityContextMenu
        objectName: "entityContextMenu"

        Ui.MenuItem {
            objectName: "entityMenuDuplicate"
            text: qsTr("Duplicate")
            iconName: "duplicate"
            shortcutText: "Mod+D"
            onTriggered: root.editor.duplicateSelection()
        }

        Ui.MenuItem {
            objectName: "entityMenuFocus"
            text: qsTr("Focus in viewport")
            iconName: "centerFocusStrong"
            shortcutText: "F"
            onTriggered: root.editor.frameSelection()
        }

        Ui.MenuSeparator {}

        Ui.MenuItem {
            objectName: "entityMenuDelete"
            text: qsTr("Delete")
            iconName: "deleteOutline"
            shortcutText: "Del"
            textTone: Ui.Text.Error
            iconTone: Ui.Text.Error
            onTriggered: root.editor.deleteSelection()
        }
    }
}
