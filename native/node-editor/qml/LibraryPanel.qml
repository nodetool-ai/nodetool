import QtQuick
import QtQuick.Controls
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.ProjectFolder as Folder
import NodeTool.UiPrimitives as Ui
import NodeTool.Media as Media

// The web left panel's asset library: the account's assets in one folder,
// shown with the shared NodeTool.Media asset grid and the timeline Library
// toolbar. A tile dragged onto the canvas adds the matching constant node.
Rectangle {
    id: root
    required property PanelLayout panels
    required property StatusModel status
    // The account's assets in the open folder, and the filters.
    required property LibraryBrowser library
    // The tab's AssetPickerController, which uploads imported files.
    required property var assets
    // The folder of the tab's project, or null in a host that shows none.
    property ProjectFolder folder: null
    EditorRoles { id: roles }
    color: roles.panel
    implicitWidth: Ui.Metrics.dialogCompactWidth
    property bool filtersExpanded: false
    component LibraryButton: Ui.EditorButton { density: Ui.EditorButton.Compact; accessibleName: text }
    component LibraryLabel: Ui.Text { role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary; wrapMode: Text.Wrap }
    function clearFilters() {
        search.text = ""; tagSearch.text = ""
        root.library.searchText = ""; root.library.typeFilter = ""; root.library.tagFilter = ""; root.library.favoritesOnly = false
    }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm
        RowLayout {
            Layout.fillWidth: true
            LibraryLabel { Layout.fillWidth: true; text: "Library"; tone: Ui.Text.Primary }
            LibraryButton { objectName: "library-refresh"; iconName: "refresh"; accessibleName: "Refresh"; enabled: root.library.configured && !root.library.busy; onClicked: root.library.refresh() }
            LibraryButton { objectName: "library-create-folder"; iconName: "createNewFolder"; accessibleName: "New folder"; enabled: root.library.configured && !root.library.busy; onClicked: { folderName.text = ""; folderDialog.open() } }
            LibraryButton { objectName: "library-import"; iconName: "fileUpload"; accessibleName: "Import"; enabled: root.library.configured; onClicked: { importError.message = ""; importDialog.open() } }
            LibraryButton { objectName: "library-close"; iconName: "close"; accessibleName: "Close the asset library"; onClicked: root.panels.toggleLibrary() }
        }
        RowLayout {
            Layout.fillWidth: true
            Ui.TextField {
                id: search
                objectName: "library-search"
                Layout.fillWidth: true
                placeholderText: "Search Library"
                accessibleName: placeholderText
                selectByMouse: true
                onTextEdited: searchDelay.restart()
                onAccepted: { searchDelay.stop(); root.library.searchText = text }
                Timer { id: searchDelay; interval: 250; onTriggered: root.library.searchText = search.text }
            }
            Ui.MenuButton {
                id: types
                objectName: "library-type-filter"
                readonly property var options: [{label:"All types",value:""},{label:"Images",value:"image"},{label:"Video",value:"video"},{label:"Audio",value:"audio"},{label:"Folders",value:"folder"},{label:"Other",value:"other"}]
                readonly property var current: options.find(option => option.value === root.library.typeFilter) || options[0]
                density: Ui.EditorButton.Compact
                iconName: "categoryOutlined"
                active: root.library.typeFilter !== ""
                accessibleName: "Asset type: " + current.label
                menu: typeMenu
                Ui.ContextMenu {
                    id: typeMenu
                    returnFocusTo: types
                    Repeater {
                        model: types.options
                        delegate: Ui.MenuItem {
                            required property var modelData
                            objectName: "library-type-" + (modelData.value || "all")
                            text: modelData.label
                            checkable: true
                            checked: root.library.typeFilter === modelData.value
                            onTriggered: root.library.typeFilter = modelData.value
                        }
                    }
                }
            }
            LibraryButton { objectName: "library-filters"; iconName: "tune"; accessibleName: "Filters"; checkable: true; checked: root.filtersExpanded; onClicked: root.filtersExpanded = checked }
        }
        RowLayout {
            visible: root.filtersExpanded
            Layout.fillWidth: true
            LibraryButton { objectName: "library-favorites"; text: "Favorites"; checkable: true; checked: root.library.favoritesOnly; onClicked: root.library.favoritesOnly = checked }
        }
        Ui.TextField {
            id: tagSearch
            objectName: "library-tag-filter"
            visible: root.filtersExpanded
            Layout.fillWidth: true
            placeholderText: "Filter by tag"
            accessibleName: placeholderText
            selectByMouse: true
            onTextEdited: tagDelay.restart()
            onAccepted: { tagDelay.stop(); root.library.tagFilter = text.trim() }
            Timer { id: tagDelay; interval: 250; onTriggered: root.library.tagFilter = tagSearch.text.trim() }
        }
        RowLayout {
            Layout.fillWidth: true
            visible: root.library.breadcrumbs.length > 1
            LibraryButton { objectName: "library-up"; iconName: "arrowUpward"; accessibleName: "Up"; onClicked: { root.clearFilters(); root.library.goUp() } }
            Flickable {
                Layout.fillWidth: true
                Layout.preferredHeight: Ui.Metrics.compact
                contentWidth: crumbs.implicitWidth
                contentHeight: height
                clip: true
                Row {
                    id: crumbs
                    objectName: "library-path"
                    spacing: Ui.Metrics.xs
                    LibraryButton { iconName: "home"; accessibleName: "Library root"; onClicked: { root.clearFilters(); root.library.openFolder(root.library.breadcrumbs[0].id) } }
                    Repeater {
                        model: root.library.breadcrumbs.slice(1)
                        LibraryButton {
                            required property var modelData
                            text: modelData.name || "Folder"
                            onClicked: { root.clearFilters(); root.library.openFolder(modelData.id) }
                        }
                    }
                }
            }
        }
        LibraryButton { visible: !root.library.configured; text: "Connect to server"; onClicked: root.status.connectServer() }
        Loader {
            Layout.fillWidth: true
            active: root.folder !== null && root.library.configured
            visible: active && item !== null && item.shown
            sourceComponent: Folder.ProjectFolderNotice {
                folderState: root.folder.folderState
                folderPath: root.folder.folderPath
                projectName: root.folder.projectName
                revealable: root.folder.revealable
                revealLabel: root.folder.revealLabel
                locateError: root.folder.locateError
                busy: root.folder.busy
                onRevealRequested: root.folder.reveal()
                onLocateRequested: folder => root.folder.locate(folder)
            }
        }
        // AssetItem in NodeTool.Media draws no badge, so the selected asset says it is missing.
        Ui.Banner {
            objectName: "library-missing"
            Layout.fillWidth: true
            visible: !!grid.selectedAsset && grid.selectedAsset.offline === true
            status: Ui.Status.Warning
            textFormat: Text.StyledText
            message: "<b>" + qsTr("Missing") + "</b><br>" + qsTr("The file is not where this asset expects it. Relink it to the file's new location, or remove the asset.")
            actionText: qsTr("Relink")
            onActionTriggered: { relinkDialog.assetId = grid.selectedAsset.id; relinkDialog.open() }
        }
        Ui.Banner {
            objectName: "library-relink-error"
            Layout.fillWidth: true
            visible: root.library.relinkError !== ""
            status: Ui.Status.Error
            message: root.library.relinkError
        }
        Ui.Banner {
            objectName: "library-error"
            Layout.fillWidth: true
            visible: root.library.error !== ""
            status: Ui.Status.Error
            message: root.library.error
            retryable: true
            reportable: true
            onRetryRequested: root.library.refresh()
            onReportRequested: root.status.reportError(qsTr("Library error"), root.library.error)
        }
        Ui.Banner {
            id: importError
            objectName: "library-import-error"
            Layout.fillWidth: true
            visible: message !== ""
            status: Ui.Status.Error
            reportable: true
            onReportRequested: root.status.reportError(qsTr("Library import error"), message)
        }
        LibraryLabel { visible: root.library.busy; text: "Loading Library…" }
        LibraryLabel { Layout.fillWidth: true; visible: grid.filtered; text: "Filters search across all folders." }
        RowLayout {
            Layout.fillWidth: true
            LibraryLabel { Layout.fillWidth: true; text: root.library.assetModel.count + " assets" }
            Ui.Slider {
                objectName: "library-tile-size"
                Layout.preferredWidth: Ui.Metrics.comfortable * 4
                from: 56
                to: 200
                stepSize: 4
                value: grid.tileSize
                onValuePreviewed: next => grid.tileSize = next
                onValueCommitted: next => grid.tileSize = next
                accessibleName: "Tile size"
                density: Ui.EditorButton.Compact
            }
            LibraryButton { visible: grid.filtered; text: "Clear filters"; onClicked: root.clearFilters() }
        }
        Media.AssetGrid {
            id: grid
            objectName: "library-grid"
            Layout.fillWidth: true
            Layout.fillHeight: true
            browser: root.library
            externalDrag: true
            onImportRequested: { importError.message = ""; importDialog.open() }
            onClearFiltersRequested: root.clearFilters()
        }
    }
    FileDialog {
        id: relinkDialog
        objectName: "library-relink-dialog"
        property string assetId: ""
        title: qsTr("Pick the file's new location")
        fileMode: FileDialog.OpenFile
        onAccepted: root.library.relink(assetId, selectedFile)
    }
    FileDialog {
        id: importDialog
        fileMode: FileDialog.OpenFiles
        onAccepted: selectedFiles.forEach((file, index) => root.assets.upload("library-import:" + index, "asset", file))
    }
    Ui.Dialog {
        id: folderDialog
        objectName: "library-folder-dialog"
        title: "Create folder"
        width: Ui.Metrics.dialogCompactWidth
        Ui.TextField {
            id: folderName
            objectName: "library-folder-name"
            placeholderText: "Name"
            accessibleName: placeholderText
            onAccepted: folderDialog.accept()
        }
        onAccepted: root.library.createFolder(folderName.text)
    }
    Connections {
        target: root.assets
        function onUploaded(key) { if (key.startsWith("library-import:")) root.library.refresh() }
        function onFailed(key, message) { if (key.startsWith("library-import:")) importError.message = message }
    }
}
