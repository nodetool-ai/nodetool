pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Window
import NodeTool.Game 1.0
import NodeTool.Media as Media
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "assetsPanel"
    clip: true

    required property EditorController editor

    property string viewMode: "list"
    property string selectedItemId: ""
    property string selectedName: ""
    property string selectedKind: ""
    property string selectedPath: ""
    property url selectedFileUrl
    property url selectedThumbnailUrl
    property string selectedDigest12: ""
    property real selectedSizeBytes: 0
    property int selectedUsageCount: 0
    property list<string> selectedUsedByIds: []
    property string selectedUsedBySummary: ""
    property string selectedRowTab: "assets"

    readonly property bool wideLayout: width >= 560
    readonly property bool assetsTab: root.editor.assetBrowserModel.activeTab === "assets"

    // Presents AssetBrowserModel as the browser object NodeTool.Media expects.
    // The game document has no folders, favorites or tags, so those members are inert.
    QtObject {
        id: mediaBrowser
        readonly property AssetBrowserModel assetModel: root.editor.assetBrowserModel
        // false keeps the Library empty state hidden, the panel shows its own.
        readonly property bool configured: false
        readonly property bool busy: false
        readonly property string searchText: root.editor.assetBrowserModel.searchText
        readonly property string typeFilter: root.editor.assetBrowserModel.kindFilter
        readonly property string tagFilter: ""
        readonly property bool favoritesOnly: false
        readonly property string folderId: ""
        readonly property list<string> breadcrumbs: []
        function mediaType(asset: var): string {
            const kind = asset ? String(asset.kind || "") : ""
            if (kind === "image" || kind === "hdri") {
                return "image"
            }
            return kind === "audio" ? "audio" : "other"
        }
        function mediaUrl(path: string): string {
            return path
        }
        function openFolder(id: string): void {}
        function moveAsset(id: string, parentId: string): void {}
    }

    function iconForKind(kind: string): string {
        if (kind === "image" || kind === "hdri") {
            return "image"
        }
        if (kind === "audio") {
            return "audiotrack"
        }
        if (kind === "model" || kind === "collider") {
            return "viewInAr"
        }
        if (kind === "font") {
            return "title"
        }
        if (kind === "prefab") {
            return "categoryOutlined"
        }
        if (kind === "entry" || kind === "scene") {
            return "layers"
        }
        return "dataObject"
    }

    function formatBytes(bytes: real): string {
        if (bytes < 1024) {
            return qsTr("%1 B").arg(Math.round(bytes))
        }
        if (bytes < 1024 * 1024) {
            return qsTr("%1 KB").arg((bytes / 1024).toFixed(1))
        }
        return qsTr("%1 MB").arg((bytes / (1024 * 1024)).toFixed(2))
    }

    function selectRowIndex(rowIndex: int): void {
        const model = root.editor.assetBrowserModel
        if (rowIndex < 0 || rowIndex >= model.count) {
            root.clearSelectedItem()
            return
        }
        const idx = model.index(rowIndex, 0)
        root.selectedItemId = String(model.data(idx, AssetBrowserModel.ItemIdRole))
        root.selectedName = String(model.data(idx, AssetBrowserModel.NameRole))
        root.selectedKind = String(model.data(idx, AssetBrowserModel.KindRole))
        root.selectedPath = String(model.data(idx, AssetBrowserModel.PathRole))
        root.selectedFileUrl = model.data(idx, AssetBrowserModel.FileUrlRole)
        root.selectedThumbnailUrl = model.data(idx, AssetBrowserModel.ThumbnailUrlRole)
        root.selectedDigest12 = String(model.data(idx, AssetBrowserModel.Digest12Role))
        root.selectedSizeBytes = Number(model.data(idx, AssetBrowserModel.SizeBytesRole))
        root.selectedUsageCount = Number(model.data(idx, AssetBrowserModel.UsageCountRole))
        root.selectedUsedByIds = model.data(idx, AssetBrowserModel.UsedByIdsRole)
        root.selectedUsedBySummary = String(model.data(idx, AssetBrowserModel.UsedBySummaryRole))
        root.selectedRowTab = String(model.data(idx, AssetBrowserModel.RowTabRole))
    }

    function clearSelectedItem(): void {
        root.selectedItemId = ""
        root.selectedName = ""
        root.selectedKind = ""
        root.selectedPath = ""
        root.selectedFileUrl = ""
        root.selectedThumbnailUrl = ""
        root.selectedDigest12 = ""
        root.selectedSizeBytes = 0
        root.selectedUsageCount = 0
        root.selectedUsedByIds = []
        root.selectedUsedBySummary = ""
        root.selectedRowTab = root.editor.assetBrowserModel.activeTab
    }

    function syncSelectionFromModel(): void {
        const model = root.editor.assetBrowserModel
        if (root.selectedItemId.length === 0) {
            return
        }
        for (let i = 0; i < model.count; ++i) {
            const id = String(model.data(model.index(i, 0), AssetBrowserModel.ItemIdRole))
            if (id === root.selectedItemId) {
                root.selectRowIndex(i)
                return
            }
        }
        root.clearSelectedItem()
    }

    function isNavigableEntityId(id: string): bool {
        if (id.length === 0) {
            return false
        }
        return !id.startsWith("scene:")
            && !id.startsWith("ui:")
            && !id.startsWith("background:")
            && !id.startsWith("prefab:")
    }

    Connections {
        target: root.editor.assetBrowserModel
        function onCountChanged(): void {
            root.syncSelectionFromModel()
        }
        function onFilterChanged(): void {
            root.syncSelectionFromModel()
        }
        // A row edited in place keeps the count. The detail pane still
        // shows its new values.
        function onDataChanged(): void {
            root.syncSelectionFromModel()
        }
        function onModelReset(): void {
            root.syncSelectionFromModel()
        }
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

            Ui.SegmentedControl {
                objectName: "assetsTabControl"
                variant: Ui.SegmentedControl.Tray
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Asset browser tab")
                value: root.editor.assetBrowserModel.activeTab
                options: [
                    {
                        label: qsTr("Assets (%1)").arg(root.editor.assetBrowserModel.assetsCount),
                        value: "assets"
                    },
                    {
                        label: qsTr("Prefabs (%1)").arg(root.editor.assetBrowserModel.prefabsCount),
                        value: "prefabs"
                    },
                    {
                        label: qsTr("Scenes (%1)").arg(root.editor.assetBrowserModel.scenesCount),
                        value: "scenes"
                    }
                ]
                onValueCommitted: nextTab => root.editor.assetBrowserModel.activeTab = String(nextTab)
            }

            Ui.Select {
                objectName: "assetsKindFilter"
                visible: root.editor.assetBrowserModel.activeTab === "assets"
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Asset kind filter")
                value: root.editor.assetBrowserModel.kindFilter
                options: [
                    { label: qsTr("All"), value: "" },
                    { label: qsTr("Model"), value: "model" },
                    { label: qsTr("Image"), value: "image" },
                    { label: qsTr("Audio"), value: "audio" },
                    { label: qsTr("Font"), value: "font" },
                    { label: qsTr("Data"), value: "buffer" }
                ]
                onValueCommitted: nextKind => root.editor.assetBrowserModel.kindFilter = String(nextKind)
            }

            Ui.TextField {
                objectName: "assetsSearchField"
                Layout.fillWidth: true
                Layout.minimumWidth: Ui.Metrics.xxxl * 3
                density: Ui.EditorButton.Compact
                leadingIcon: "search"
                clearable: true
                placeholderText: qsTr("Search...")
                accessibleName: qsTr("Search assets")
                value: root.editor.assetBrowserModel.searchText
                onValuePreviewed: v => root.editor.assetBrowserModel.searchText = v
                onValueCommitted: v => root.editor.assetBrowserModel.searchText = v
            }

            Ui.ToolbarIconButton {
                visible: !root.assetsTab
                objectName: "assetsListViewButton"
                iconName: "formatAlignLeft"
                active: root.viewMode === "list"
                accessibleName: qsTr("List view")
                onClicked: root.viewMode = "list"
            }

            Ui.ToolbarIconButton {
                visible: !root.assetsTab
                objectName: "assetsGridViewButton"
                iconName: "apps"
                active: root.viewMode === "grid"
                accessibleName: qsTr("Grid view")
                onClicked: root.viewMode = "grid"
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        GridLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            columns: root.wideLayout && root.selectedItemId.length > 0 ? 2 : 1
            columnSpacing: 0
            rowSpacing: 0

            Item {
                Layout.fillWidth: true
                Layout.fillHeight: true

                // Only the active tab's view exists, so hidden views hold no delegates or decoded images.
                Loader {
                    anchors.fill: parent
                    active: !root.assetsTab && root.viewMode === "list" && root.editor.assetBrowserModel.count > 0
                    sourceComponent: Component {
                        ListView {
                            id: assetListView
                            objectName: "assetsListView"
                            clip: true
                            reuseItems: true
                            model: root.editor.assetBrowserModel
                            ScrollBar.vertical: Ui.ScrollBar {}

                            delegate: Ui.ListRow {
                                id: listRow
                                required property int index
                                required property string itemId
                                required property string name
                                required property string kind
                                required property string path
                                required property url thumbnailUrl
                                required property int usageCount
                                required property string usedBySummary

                                objectName: "assetRow-" + itemId
                                width: assetListView.width
                                height: Math.max(Ui.Metrics.touch, assetRowContent.implicitHeight + Ui.Metrics.sm)
                                flat: true
                                active: itemId === root.selectedItemId
                                accessibleName: name
                                onClicked: root.selectRowIndex(index)

                                RowLayout {
                                    id: assetRowContent
                                    anchors.fill: parent
                                    anchors.leftMargin: Ui.Metrics.md
                                    anchors.rightMargin: Ui.Metrics.md
                                    spacing: Ui.Metrics.sm

                                    Rectangle {
                                        Layout.preferredWidth: Ui.Metrics.standard
                                        Layout.preferredHeight: Ui.Metrics.standard
                                        radius: Ui.Metrics.radiusControl
                                        color: Ui.Theme.surfaceInput
                                        border.width: Ui.Metrics.border
                                        border.color: Ui.Theme.borderSubtle
                                        clip: true

                                        Image {
                                            anchors.fill: parent
                                            asynchronous: true
                                            cache: true
                                            fillMode: Image.PreserveAspectFit
                                            sourceSize.width: Ui.Metrics.standard * Screen.devicePixelRatio
                                            sourceSize.height: Ui.Metrics.standard * Screen.devicePixelRatio
                                            visible: listRow.thumbnailUrl.toString().length > 0 && status === Image.Ready
                                            source: listRow.thumbnailUrl
                                        }

                                        Ui.Icon {
                                            anchors.centerIn: parent
                                            visible: listRow.thumbnailUrl.toString().length === 0
                                            name: root.iconForKind(listRow.kind)
                                            size: Ui.Metrics.iconSm
                                            tone: Ui.Text.Secondary
                                        }
                                    }

                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        spacing: Ui.Metrics.micro

                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: listRow.name
                                            role: Ui.Typography.SansLabel
                                            weight: listRow.active ? Font.DemiBold : Font.Normal
                                            tight: true
                                            elide: Text.ElideRight
                                        }

                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: listRow.path.length > 0 ? listRow.path : listRow.usedBySummary
                                            visible: text.length > 0
                                            role: Ui.Typography.MonoCaption
                                            tone: Ui.Text.Secondary
                                            tight: true
                                            elide: Text.ElideMiddle
                                        }
                                    }

                                    Ui.Chip {
                                        variant: Ui.Chip.Tone
                                        text: listRow.kind
                                    }

                                    Ui.Chip {
                                        visible: listRow.usageCount > 0
                                        variant: Ui.Chip.Tone
                                        tone: Ui.Text.Info
                                        text: qsTr("%1 refs").arg(listRow.usageCount)
                                    }
                                }
                            }
                        }
                    }
                }

                Loader {
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.xs
                    active: !root.assetsTab && root.viewMode === "grid" && root.editor.assetBrowserModel.count > 0
                    sourceComponent: Component {
                        GridView {
                            id: assetGridView
                            objectName: "assetsGridView"
                            clip: true
                            cellWidth: Ui.Metrics.xxxl * 4
                            cellHeight: Ui.Metrics.xxxl * 4
                            model: root.editor.assetBrowserModel
                            ScrollBar.vertical: Ui.ScrollBar {}

                            delegate: Item {
                                id: gridCell
                                required property int index
                                required property string itemId
                                required property string name
                                required property string kind
                                required property url thumbnailUrl

                                width: assetGridView.cellWidth
                                height: assetGridView.cellHeight

                                Ui.ListRow {
                                    objectName: "assetGrid-" + gridCell.itemId
                                    anchors.fill: parent
                                    anchors.margins: Ui.Metrics.xs
                                    flat: true
                                    active: gridCell.itemId === root.selectedItemId
                                    accessibleName: gridCell.name
                                    onClicked: root.selectRowIndex(gridCell.index)

                                    ColumnLayout {
                                        anchors.fill: parent
                                        anchors.margins: Ui.Metrics.sm
                                        spacing: Ui.Metrics.xs

                                        Rectangle {
                                            Layout.fillWidth: true
                                            Layout.fillHeight: true
                                            radius: Ui.Metrics.radiusControl
                                            color: Ui.Theme.surfaceInput
                                            border.width: Ui.Metrics.border
                                            border.color: Ui.Theme.borderSubtle
                                            clip: true

                                            Image {
                                                anchors.fill: parent
                                                asynchronous: true
                                                cache: true
                                                fillMode: Image.PreserveAspectFit
                                                sourceSize.width: width * Screen.devicePixelRatio
                                                sourceSize.height: height * Screen.devicePixelRatio
                                                visible: gridCell.thumbnailUrl.toString().length > 0 && status === Image.Ready
                                                source: gridCell.thumbnailUrl
                                            }

                                            Ui.Icon {
                                                anchors.centerIn: parent
                                                visible: gridCell.thumbnailUrl.toString().length === 0
                                                name: root.iconForKind(gridCell.kind)
                                                size: Ui.Metrics.iconLg
                                                tone: Ui.Text.Secondary
                                            }
                                        }

                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: gridCell.name
                                            role: Ui.Typography.SansCaption
                                            weight: Font.Medium
                                            tight: true
                                            elide: Text.ElideRight
                                            horizontalAlignment: Text.AlignHCenter
                                        }

                                        Ui.Chip {
                                            Layout.alignment: Qt.AlignHCenter
                                            variant: Ui.Chip.Tone
                                            text: gridCell.kind
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                Loader {
                    anchors.fill: parent
                    active: root.assetsTab && root.editor.assetBrowserModel.count > 0
                    sourceComponent: Component {
                        Media.AssetGrid {
                            id: assetMediaGrid
                            objectName: "assetsMediaGrid"
                            browser: mediaBrowser
                            // The old game grid named every tile. No game target accepts an asset
                            // drop and the game has no asset actions menu, so both are off.
                            captionAtRest: true
                            tileDragEnabled: false
                            tileActionsEnabled: false
                            onSelectedIdChanged: {
                                if (selectedId !== root.selectedItemId) {
                                    root.selectRowIndex(root.editor.assetBrowserModel.rowForId(selectedId))
                                }
                            }

                            // A click in the grid replaces selectedId, so the panel selection is pushed back here.
                            Binding {
                                target: assetMediaGrid
                                property: "selectedId"
                                value: root.selectedItemId
                            }
                        }
                    }
                }

                Ui.EmptyState {
                    anchors.centerIn: parent
                    visible: root.editor.assetBrowserModel.count === 0
                    maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
                    title: qsTr("No matching items")
                    message: root.editor.assetBrowserModel.searchText.length > 0
                        ? qsTr("Clear the search filter to see all entries in this tab.")
                        : qsTr("This game document has no entries in this category.")
                }
            }

            Rectangle {
                id: detailPane
                objectName: "assetDetailPane"
                visible: root.selectedItemId.length > 0
                color: Ui.Theme.surfacePanel
                Layout.fillWidth: !root.wideLayout
                Layout.fillHeight: root.wideLayout
                Layout.preferredWidth: root.wideLayout ? Ui.Metrics.panelWidth : -1
                Layout.preferredHeight: root.wideLayout ? -1 : Ui.Metrics.xxxl * 6

                Ui.Separator {
                    visible: root.wideLayout
                    orientation: Qt.Vertical
                    anchors.left: parent.left
                    anchors.top: parent.top
                    anchors.bottom: parent.bottom
                }

                Ui.Separator {
                    visible: !root.wideLayout
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                }

                Ui.ScrollArea {
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.md

                    ColumnLayout {
                        width: parent.width
                        spacing: Ui.Metrics.sm

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs

                            Ui.Text {
                                Layout.fillWidth: true
                                text: root.selectedName
                                role: Ui.Typography.SansLabel
                                weight: Font.DemiBold
                                tight: true
                                elide: Text.ElideRight
                            }

                            Ui.Chip {
                                variant: Ui.Chip.Tone
                                text: root.selectedKind
                            }

                            Ui.ToolbarIconButton {
                                objectName: "assetDetailClose"
                                iconName: "close"
                                accessibleName: qsTr("Close details")
                                onClicked: root.clearSelectedItem()
                            }
                        }

                        Rectangle {
                            visible: root.selectedThumbnailUrl.toString().length > 0
                            Layout.fillWidth: true
                            Layout.preferredHeight: Ui.Metrics.xxxl * 4
                            radius: Ui.Metrics.radiusControl
                            color: Ui.Theme.surfaceInput
                            border.width: Ui.Metrics.border
                            border.color: Ui.Theme.borderSubtle
                            clip: true

                            Image {
                                anchors.fill: parent
                                anchors.margins: Ui.Metrics.xs
                                asynchronous: true
                                cache: true
                                fillMode: Image.PreserveAspectFit
                                sourceSize.width: width * Screen.devicePixelRatio
                                sourceSize.height: height * Screen.devicePixelRatio
                                source: root.selectedThumbnailUrl
                            }
                        }

                        Loader {
                            id: audioPreviewLoader
                            objectName: "assetAudioPreviewLoader"
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            active: root.editor.hasMediaPlayer
                                && root.selectedKind === "audio"
                                && root.selectedFileUrl.toString().length > 0
                            visible: active
                            source: active ? Qt.resolvedUrl("AudioPreviewEmbed.qml") : ""
                            onLoaded: {
                                if (item) {
                                    item.source = root.selectedFileUrl
                                    item.label = root.selectedName
                                }
                            }
                        }

                        Binding {
                            target: audioPreviewLoader.item
                            property: "source"
                            value: root.selectedFileUrl
                            when: audioPreviewLoader.item !== null
                        }

                        Binding {
                            target: audioPreviewLoader.item
                            property: "label"
                            value: root.selectedName
                            when: audioPreviewLoader.item !== null
                        }

                        Ui.EditorButton {
                            visible: root.selectedRowTab === "scenes"
                            Layout.fillWidth: true
                            variant: Ui.EditorButton.Primary
                            density: Ui.EditorButton.Compact
                            text: qsTr("Switch to scene")
                            onClicked: root.editor.selectScene(root.selectedItemId)
                        }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs

                            Ui.Text {
                                visible: root.selectedPath.length > 0
                                Layout.fillWidth: true
                                text: qsTr("Path: %1").arg(root.selectedPath)
                                role: Ui.Typography.MonoCaption
                                tone: Ui.Text.Secondary
                                wrapMode: Text.WrapAnywhere
                            }

                            Ui.Text {
                                visible: root.selectedDigest12.length > 0
                                Layout.fillWidth: true
                                text: qsTr("Digest: %1").arg(root.selectedDigest12)
                                role: Ui.Typography.MonoCaption
                                tone: Ui.Text.Secondary
                                tight: true
                            }

                            Ui.Text {
                                Layout.fillWidth: true
                                text: root.selectedRowTab === "assets"
                                    ? qsTr("Size: %1").arg(root.formatBytes(root.selectedSizeBytes))
                                    : qsTr("Entities: %1").arg(Math.round(root.selectedSizeBytes))
                                role: Ui.Typography.MonoCaption
                                tone: Ui.Text.Secondary
                                tight: true
                            }
                        }

                        Ui.Separator {
                            Layout.fillWidth: true
                            visible: root.selectedUsedByIds.length > 0
                        }

                        Ui.Text {
                            visible: root.selectedUsedByIds.length > 0
                            text: root.selectedRowTab === "scenes" ? qsTr("Assets referenced") : qsTr("Used by")
                            role: Ui.Typography.SansCaption
                            weight: Font.DemiBold
                            tone: Ui.Text.Secondary
                            tight: true
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs
                            visible: root.selectedUsedByIds.length > 0

                            Repeater {
                                model: root.selectedUsedByIds

                                delegate: Ui.EditorButton {
                                    required property string modelData
                                    variant: Ui.EditorButton.Outlined
                                    density: Ui.EditorButton.Compact
                                    text: modelData
                                    enabled: root.selectedRowTab !== "scenes" && root.isNavigableEntityId(modelData)
                                    accessibleName: qsTr("Jump to %1").arg(modelData)
                                    onClicked: root.editor.jumpToEntity("", modelData)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
