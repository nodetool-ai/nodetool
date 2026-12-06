pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.TimelinePlayer
import NodeTool.Media
import NodeTool.ProjectFolder as Folder
import NodeTool.UiPrimitives as Ui
import "AssetContext.js" as Context

Ui.Surface {
    id: explorer
    variant: Ui.Surface.Canvas
    objectName: "assetExplorer"
    property var timeline: null
    // The editor's ProjectFolderState and AutosaveController, when an editor hosts the Library.
    property var projectFolder: null
    property var saver: null
    property alias browser: browserModel
    property alias selectedId: grid.selectedId
    property var actionCallback: null
    readonly property string libraryIdentity: browserModel.libraryScope
    onLibraryIdentityChanged: Qt.callLater(() => {
        action.close(); moveDialog.close()
        actionCallback = null
        grid.selectedId = ""
        preview.closePreview()
    })
    readonly property var selectedAsset: grid.selectedAsset
    implicitWidth: Ui.Metrics.panelWidth
    readonly property bool docked: !!parent && !!parent.dock
    width: docked ? parent.width : implicitWidth
    height: docked ? parent.height : parent && parent.parent ? parent.parent.height : TimelineMetrics.trackHeight * 9
    clip: true

    AssetGallery {
        id: gallery
        browser: browserModel
        videoPreview: Component {
            Item {
                id: galleryPlayer
                property string assetId: ""
                property string mediaType: ""
                property real durationMs: 0
                readonly property bool ready: galleryReview.ready
                readonly property bool busy: galleryReview.busy
                readonly property string error: galleryReview.error
                readonly property bool playing: galleryReview.previewClock.playing
                readonly property real time: galleryReview.previewClock.time
                function togglePlay() { if (galleryReview.ready) galleryReview.togglePlay() }
                function seek(ms) { galleryReview.previewClock.seek(ms) }
                function load() {
                    galleryReview.close()
                    if (assetId !== "" && (mediaType === "video" || mediaType === "audio")) {
                        galleryReview.preview(assetId, mediaType, durationMs)
                    }
                }
                onAssetIdChanged: load()
                onMediaTypeChanged: load()
                Component.onCompleted: load()
                Component.onDestruction: galleryReview.close()
                CandidatePreview {
                    id: galleryReview
                    timeline: browserModel.timeline
                    audioMode: "system"
                }
                FrameAnimation {
                    running: galleryReview.previewClock.playing
                    onTriggered: galleryReview.previewClock.tick()
                }
                PreviewCompositor {
                    objectName: "assetGalleryVideo"
                    anchors.fill: parent
                    visible: galleryPlayer.mediaType === "video" && galleryReview.ready
                    timeline: galleryReview.previewTimeline
                    clock: galleryReview.previewClock
                }
            }
        }
    }
    AssetBrowser {
        id: browserModel
        timeline: explorer.timeline
        autosave: explorer.saver
        folderWorkspaceId: explorer.projectFolder ? explorer.projectFolder.workspaceId : ""
    }
    Component.onCompleted: Qt.callLater(() => {
        const editor = Context.editorFor(explorer)
        if (editor) {
            explorer.timeline = editor.timeline
            explorer.projectFolder = Qt.binding(() => editor.projectFolder || null)
            explorer.saver = Qt.binding(() => editor.saver || null)
        }
        browserModel.refresh()
    })
    function relinkSelected() {
        if (selectedAsset && selectedAsset.offline) { relinkDialog.assetId = selectedAsset.id; relinkDialog.open() }
    }
    // Opens the asset's folder and selects it, once the server says which folder that is.
    function revealAsset(id) { browserModel.locateAsset(id) }
    Connections {
        target: browserModel
        function onAssetLocated(asset) {
            explorer.clearFilters()
            browserModel.folderId = asset.parent_id || ""
            grid.selectedId = asset.id
        }
    }
    function clearFilters() {
        searchDelay.stop(); tagDelay.stop()
        search.text = ""; tagSearch.text = ""
        browserModel.searchText = ""; browserModel.tagFilter = ""
        browserModel.typeFilter = ""; browserModel.favoritesOnly = false
    }
    function navigateFolder(id) {
        clearFilters()
        browserModel.openFolder(id)
    }
    onSelectedAssetChanged: {
        if (preview && preview.asset && (!selectedAsset || preview.asset.id !== selectedAsset.id)) preview.closePreview()
    }
    function ask(title, explanation, value, callback, destructive = false, needsValue = true, allowEmpty = false, fieldLabel = "Name") {
        action.allowEmpty = allowEmpty; action.fieldLabel = fieldLabel
        action.title = title; action.explanation = explanation; action.initialValue = value
        action.actionLabel = title; action.destructive = destructive; action.needsValue = needsValue
        action.returnFocusTo = explorer.Window.window ? explorer.Window.window.activeFocusItem : null
        explorer.actionCallback = callback; action.open()
    }
    function renameSelected() {
        const row = selectedAsset
        if (!row) return
        ask("Rename", "Rename “" + row.name + "”.", row.name, value => browserModel.renameAsset(row.id, value))
    }
    function editTagsSelected() {
        const row = selectedAsset
        if (!row) return
        const tags = row.metadata ? row.metadata.tags : null
        const current = tags && typeof tags.join === "function" ? tags.join(", ") : ""
        ask("Edit tags", "Tags for “" + row.name + "”, separated by commas.", current,
            value => browserModel.setAssetTags(row.id, value.split(",").map(tag => tag.trim()).filter(tag => tag !== "")), false, true, true, "Tags")
    }
    function toggleFavoriteSelected() {
        const row = selectedAsset
        if (row) browserModel.setFavorite(row.id, !row.favorite)
    }
    function deleteSelected() {
        const row = selectedAsset
        if (!row) return
        const contents = row.content_type === "folder" ? " All assets inside this folder will also be deleted." : ""
        ask("Delete", "Permanently delete “" + row.name + "” from the server?" + contents + " This cannot be undone.", "", () => browserModel.deleteAsset(row.id), true, false)
    }
    function isEntityAsset(row) {
        const marker = row && row.metadata ? row.metadata.nodetool_entity : null
        return !!marker && ["character", "location", "style", "prop"].indexOf(marker.kind) >= 0
    }
    // Hands an image to the Entities panel, which edits it when it already is an entity.
    function useAsEntity() {
        const row = selectedAsset
        const editor = row ? Context.editorFor(explorer) : null
        if (!editor) return
        const id = row.id, existing = isEntityAsset(row)
        // The menu is still closing. Opening the editor now would let the menu's focus return take focus from the name field.
        Qt.callLater(() => editor.openEntityEditor(id, existing))
    }
    function showPreview(row) {
        preview.openAsset(row)
    }
    property bool filtersExpanded: false
    readonly property bool filtersActive: browserModel.favoritesOnly || browserModel.tagFilter !== ""
    // The open folder is the last breadcrumb. The first breadcrumb is the Library root.
    readonly property string folderName: {
        const trail = browserModel.breadcrumbs
        return trail.length > 1 ? String(trail[trail.length - 1].name || "Folder") : "Library"
    }

    ScrollView {
        id: libraryScroll
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        contentWidth: width
        contentHeight: libraryColumn.height
        // The panel sets the size. An implicit size from the content makes a binding loop.
        implicitWidth: 0
        implicitHeight: 0
        ScrollBar.vertical: Ui.ScrollBar {}
        clip: true
        ColumnLayout {
            id: libraryColumn
            width: libraryScroll.width
            // The grid fills the panel and scrolls itself. The page scrolls only when the panel is too short.
            height: Math.max(implicitHeight, libraryScroll.height)
            spacing: Ui.Metrics.sm
            // Header: the panel name and the actions that add to the Library.
            RowLayout {
                objectName: "libraryHeader"
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                LibraryLabel {
                    Layout.fillWidth: true
                    text: "Library"
                    tone: Ui.Text.Primary
                    weight: Font.DemiBold
                    wrapMode: Text.NoWrap
                    elide: Text.ElideRight
                    Accessible.role: Accessible.Heading
                }
                LibraryButton {
                    iconName: "refresh"
                    accessibleName: "Refresh"
                    enabled: browserModel.configured
                    loading: browserModel.busy
                    onClicked: { if (browserModel.busy) return; browserModel.refresh(); if (explorer.projectFolder) explorer.projectFolder.refresh() }
                }
                LibraryButton {
                    objectName: "libraryCreateFolder"
                    iconName: "createNewFolder"
                    accessibleName: "New folder"
                    enabled: browserModel.configured && !browserModel.busy
                    onClicked: explorer.ask("Create folder", "Create a folder in the current Library folder.", "", value => browserModel.createFolder(value))
                }
                LibraryButton {
                    objectName: "assetImportButton"
                    iconName: "fileUpload"
                    text: "Import"
                    description: "Add files from this computer to the current folder"
                    enabled: browserModel.configured
                    onClicked: files.open()
                }
            }
            // Search, the type filter, and the toggle for the other filters.
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                LibraryField {
                    id: search
                    objectName: "librarySearch"
                    Layout.fillWidth: true
                    Layout.minimumWidth: Ui.Metrics.comfortable * 2
                    placeholderText: "Search Library"
                    leadingIcon: "search"
                    clearable: true
                    onTextEdited: searchDelay.restart()
                    onAccepted: { searchDelay.stop(); browserModel.searchText = text }
                    // Clear, Escape, and focus loss end the edit. The filter follows the text at once.
                    onValueCommitted: next => { searchDelay.stop(); browserModel.searchText = next }
                    onEditCanceled: { searchDelay.stop(); browserModel.searchText = text }
                    Timer { id: searchDelay; interval: 250; onTriggered: browserModel.searchText = search.text }
                }
                Ui.MenuButton {
                    id: types
                    objectName: "libraryTypeFilter"
                    readonly property var options: [{label:"All types",value:""},{label:"Images",value:"image"},{label:"Video",value:"video"},{label:"Audio",value:"audio"},{label:"Folders",value:"folder"},{label:"Other",value:"other"}]
                    readonly property var current: options.find(option => option.value === browserModel.typeFilter) || options[0]
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Flat
                    iconName: "categoryOutlined"
                    active: browserModel.typeFilter !== ""
                    accessibleName: "Asset type: " + current.label
                    menu: typeMenu
                    Ui.ContextMenu {
                        id: typeMenu
                        objectName: "libraryTypeMenu"
                        returnFocusTo: types
                        Repeater {
                            model: types.options
                            delegate: Ui.MenuItem {
                                required property var modelData
                                objectName: "libraryType_" + (modelData.value || "all")
                                text: modelData.label
                                checkable: true
                                checked: browserModel.typeFilter === modelData.value
                                onTriggered: browserModel.typeFilter = modelData.value
                            }
                        }
                    }
                }
                LibraryButton {
                    objectName: "libraryFiltersButton"
                    iconName: "tune"
                    accessibleName: "Filters"
                    description: explorer.filtersActive && !explorer.filtersExpanded ? "Tag or Favorites filters are on" : ""
                    checkable: true
                    checked: explorer.filtersExpanded
                    active: explorer.filtersActive
                    onClicked: explorer.filtersExpanded = checked
                }
            }
            RowLayout {
                objectName: "libraryFilterRow"
                visible: explorer.filtersExpanded
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                LibraryField {
                    id: tagSearch
                    objectName: "libraryTagFilter"
                    Layout.fillWidth: true
                    Layout.minimumWidth: Ui.Metrics.comfortable * 2
                    placeholderText: "Filter by tag"
                    leadingIcon: "filterList"
                    clearable: true
                    onTextEdited: tagDelay.restart()
                    onAccepted: { tagDelay.stop(); browserModel.tagFilter = text.trim() }
                    onValueCommitted: next => { tagDelay.stop(); browserModel.tagFilter = next.trim() }
                    onEditCanceled: { tagDelay.stop(); browserModel.tagFilter = text.trim() }
                    Timer { id: tagDelay; interval: 250; onTriggered: browserModel.tagFilter = tagSearch.text.trim() }
                }
                LibraryButton {
                    objectName: "libraryFavoritesButton"
                    text: "Favorites"
                    iconName: checked ? "star" : "starBorder"
                    checkable: true
                    checked: browserModel.favoritesOnly
                    onClicked: browserModel.favoritesOnly = checked
                }
            }
            // Breadcrumbs: Up, the Library root, then each folder. A narrow dock scrolls them to the open folder.
            RowLayout {
                objectName: "libraryBreadcrumbs"
                Layout.fillWidth: true
                visible: browserModel.folderId !== ""
                spacing: Ui.Metrics.xs
                LibraryButton { objectName: "assetFolderUp"; iconName: "arrowUpward"; accessibleName: "Up"; enabled: browserModel.folderId !== ""; onClicked: { explorer.clearFilters(); browserModel.goUp() } }
                Flickable {
                    id: crumbView
                    Layout.fillWidth: true
                    Layout.preferredHeight: Ui.Metrics.compact
                    contentWidth: crumbs.implicitWidth
                    contentHeight: height
                    flickableDirection: Flickable.HorizontalFlick
                    boundsBehavior: Flickable.StopAtBounds
                    clip: true
                    function showOpenFolder() { contentX = Math.max(0, contentWidth - width) }
                    onContentWidthChanged: showOpenFolder()
                    onWidthChanged: showOpenFolder()
                    Row {
                        id: crumbs
                        height: parent.height
                        spacing: Ui.Metrics.micro
                        LibraryButton { objectName: "libraryRootBreadcrumb"; anchors.verticalCenter: parent.verticalCenter; iconName: "home"; accessibleName: "Library root"; onClicked: explorer.navigateFolder("") }
                        Repeater {
                            id: folderTrail
                            // The folders from the Library root to the open folder. The root row has an empty id.
                            model: browserModel.breadcrumbs.filter(row => row.id !== "")
                            Row {
                                id: crumb
                                required property var modelData
                                required property int index
                                readonly property bool current: index === folderTrail.count - 1
                                anchors.verticalCenter: parent ? parent.verticalCenter : undefined
                                spacing: Ui.Metrics.micro
                                Ui.Icon { anchors.verticalCenter: parent.verticalCenter; name: "chevronRight"; size: Ui.Metrics.iconXs; tone: Ui.Text.Secondary }
                                LibraryButton {
                                    id: crumbButton
                                    readonly property bool truncated: implicitWidth > width
                                    anchors.verticalCenter: parent.verticalCenter
                                    width: Math.min(implicitWidth, Ui.Metrics.panelWidth / 3)
                                    variant: Ui.EditorButton.Flat
                                    text: crumb.modelData.name || "Folder"
                                    textTone: crumb.current ? Ui.Text.Primary : Ui.Text.Secondary
                                    description: truncated ? text : ""
                                    onClicked: explorer.navigateFolder(crumb.modelData.id)
                                }
                            }
                        }
                    }
                }
            }
            Folder.ProjectFolderNotice {
                Layout.fillWidth: true
                folderState: explorer.projectFolder === null || !explorer.projectFolder.loaded || explorer.projectFolder.projectId === "" ? "" : !explorer.projectFolder.hasFolder ? "none" : explorer.projectFolder.folderAccessible ? "ok" : "missing"
                folderPath: explorer.projectFolder !== null ? explorer.projectFolder.folderPath : ""
                projectName: explorer.projectFolder !== null ? explorer.projectFolder.projectName : ""
                revealable: explorer.projectFolder !== null && explorer.projectFolder.canReveal
                revealLabel: explorer.projectFolder !== null ? explorer.projectFolder.revealLabel() : ""
                locateError: explorer.projectFolder !== null ? explorer.projectFolder.locateError : ""
                busy: explorer.projectFolder !== null && explorer.projectFolder.busy
                onRevealRequested: if (explorer.projectFolder !== null) explorer.projectFolder.reveal()
                onLocateRequested: folder => { if (explorer.projectFolder !== null) explorer.projectFolder.locate(folder) }
            }
            Ui.Banner {
                objectName: "libraryLoadError"
                Layout.fillWidth: true
                visible: browserModel.error !== ""
                status: Ui.Status.Error
                message: browserModel.error
                retryable: true
                onRetryRequested: if (!browserModel.busy) browserModel.refresh()
            }
            RowLayout {
                objectName: "libraryFilterNotice"
                Layout.fillWidth: true
                visible: grid.filtered
                spacing: Ui.Metrics.sm
                Ui.Icon { name: "filterList"; size: Ui.Metrics.iconXs; tone: Ui.Text.Secondary }
                LibraryLabel {
                    Layout.fillWidth: true
                    text: "Filters search across all folders."
                    role: Ui.Typography.SansCaption
                    wrapMode: Text.NoWrap
                    elide: Text.ElideRight
                }
                LibraryButton { text: "Clear filters"; variant: Ui.EditorButton.Flat; onClicked: explorer.clearFilters() }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                LibraryLabel {
                    objectName: "libraryAssetCount"
                    Layout.fillWidth: true
                    text: browserModel.assetModel.count === 1 ? "1 asset" : browserModel.assetModel.count + " assets"
                    role: Ui.Typography.SansCaption
                    wrapMode: Text.NoWrap
                    elide: Text.ElideRight
                }
                Ui.Icon { name: "zoomOut"; size: Ui.Metrics.iconXs; tone: Ui.Text.Secondary }
                Ui.Slider {
                    objectName: "libraryTileSize"
                    Layout.preferredWidth: Ui.Metrics.comfortable * 3
                    from: 56
                    to: 200
                    stepSize: 4
                    value: grid.tileSize
                    onValuePreviewed: next => grid.tileSize = next
                    onValueCommitted: next => grid.tileSize = next
                    accessibleName: "Tile size"
                    density: Ui.EditorButton.Compact
                }
                Ui.Icon { name: "zoomIn"; size: Ui.Metrics.iconXs; tone: Ui.Text.Secondary }
            }
            AssetGrid {
                id: grid
                objectName: "libraryGrid"
                Layout.fillWidth: true
                Layout.fillHeight: true
                // A fixed preferred height keeps the column height independent of the grid content.
                Layout.preferredHeight: TimelineMetrics.trackHeight
                Layout.minimumHeight: TimelineMetrics.trackHeight
                browser: browserModel
                scrub: LibraryScrub
                scrubOverlay: Component {
                    Item {
                        LibraryScrubFrame {
                            objectName: "libraryScrubFrame"
                            x: Ui.Metrics.border
                            y: Ui.Metrics.border
                            width: parent.width - 2 * Ui.Metrics.border
                            height: parent.height - 2 * Ui.Metrics.border
                            visible: LibraryScrub.frameReady
                            scrub: LibraryScrub
                        }
                        Rectangle {
                            objectName: "libraryScrubPlayhead"
                            x: Math.round(LibraryScrub.fraction * (parent.width - width))
                            width: Ui.Metrics.focus
                            height: parent.height
                            color: TimelineVisuals.overlay
                        }
                    }
                }
                navigateFolder: id => explorer.navigateFolder(id)
                onPreviewRequested: row => gallery.openAsset(row)
                onActionsRequested: row => { selectedId = row.id; assetMenu.returnFocusTo = explorer.Window.window ? explorer.Window.window.activeFocusItem : null; assetMenu.popup() }
                onImportRequested: files.open()
                onClearFiltersRequested: explorer.clearFilters()
                // The grid draws its own empty folder state. These cover the states before it has rows.
                Ui.EmptyState {
                    objectName: "libraryNotConfigured"
                    anchors.centerIn: parent
                    visible: !browserModel.configured
                    maxTextWidth: Math.max(0, grid.width - 2 * Ui.Metrics.lg)
                    title: "No Library"
                    message: "Open a server timeline to browse and import assets."
                }
                Column {
                    objectName: "libraryLoading"
                    anchors.centerIn: parent
                    visible: browserModel.configured && browserModel.busy && browserModel.assetModel.count === 0
                    spacing: Ui.Metrics.sm
                    Ui.BusyIndicator { anchors.horizontalCenter: parent.horizontalCenter; running: parent.visible; accessibleName: "Loading Library" }
                    LibraryLabel { anchors.horizontalCenter: parent.horizontalCenter; text: "Loading Library…"; role: Ui.Typography.SansCaption; wrapMode: Text.NoWrap }
                }
            }
            // The selected asset's file: missing from where the asset expects it, or used in place.
            RowLayout {
                objectName: "libraryFileState"
                Layout.fillWidth: true
                readonly property bool offline: !!explorer.selectedAsset && explorer.selectedAsset.offline === true
                readonly property bool linked: !!explorer.selectedAsset && explorer.selectedAsset.linked === true
                visible: offline || linked
                spacing: Ui.Metrics.sm
                Ui.Chip {
                    id: fileStateChip
                    objectName: "libraryFileStateChip"
                    variant: Ui.Chip.Tone
                    tone: parent.offline ? Ui.Text.Warning : Ui.Text.Secondary
                    text: parent.offline ? "Missing" : "Linked"
                    HoverHandler { id: fileStateHover }
                    Ui.Tooltip {
                        trigger: fileStateChip
                        visible: fileStateHover.hovered
                        text: fileStateChip.parent.offline
                            ? "The file is not where this asset expects it. Relink it to the file's new location, or remove the asset."
                            : "This asset uses a file outside the project folder in place."
                    }
                }
                LibraryLabel {
                    Layout.fillWidth: true
                    text: explorer.selectedAsset ? String(explorer.selectedAsset.name || "") : ""
                    role: Ui.Typography.SansCaption
                    elide: Text.ElideRight
                    wrapMode: Text.NoWrap
                }
                LibraryButton {
                    objectName: "libraryRelink"
                    visible: parent.offline
                    text: "Relink"
                    iconName: "link"
                    description: "Pick the file's new location"
                    enabled: !browserModel.busy
                    onClicked: explorer.relinkSelected()
                }
            }
            Ui.Toggle {
                objectName: "libraryPreviewAudio"
                visible: preview.visible && (preview.mediaType === "audio" || preview.mediaType === "video")
                text: "Preview audio"
                onToggled: preview.audioMode = checked ? "system" : "none"
            }
            AssetPreview {
                id: preview
                browser: browserModel
                Layout.fillWidth: true
                Layout.preferredHeight: Math.min(implicitHeight, explorer.height / 3)
            }
            LibraryButton {
                id: transfersToggle
                objectName: "libraryTransfersToggle"
                visible: browserModel.transfers.length > 0
                Layout.fillWidth: true
                variant: Ui.EditorButton.Flat
                contentAlignment: Qt.AlignLeft
                iconName: checked ? "expandMore" : "chevronRight"
                text: "Transfers (" + browserModel.transfers.length + ")"
                checkable: true
            }
            ListView {
                id: transferRows
                objectName: "libraryTransfers"
                visible: transfersToggle.visible && transfersToggle.checked
                Layout.fillWidth: true
                Layout.preferredHeight: Math.min(contentHeight, explorer.height / 4)
                clip: true
                spacing: Ui.Metrics.sm
                boundsBehavior: Flickable.StopAtBounds
                model: browserModel.transfers
                ScrollBar.vertical: Ui.ScrollBar {}
                delegate: Column {
                    id: transfer
                    required property var modelData
                    readonly property bool failed: modelData.status === "failed"
                    width: ListView.view.width
                    spacing: Ui.Metrics.xs
                    LibraryLabel {
                        width: parent.width
                        text: transfer.modelData.name + " · " + transfer.modelData.status
                        tone: transfer.failed ? Ui.Text.Error : Ui.Text.Primary
                        wrapMode: Text.NoWrap
                        elide: Text.ElideMiddle
                    }
                    LibraryLabel {
                        width: parent.width
                        visible: text !== ""
                        text: transfer.modelData.error || ""
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Error
                    }
                    LibraryButton { visible: transfer.failed; text: "Retry import"; onClicked: browserModel.retryImport(transfer.modelData.id) }
                }
            }
            LibraryButton {
                visible: transferRows.visible
                text: "Clear finished transfers"
                variant: Ui.EditorButton.Flat
                onClicked: browserModel.clearFinishedTransfers()
            }
        }
    }
    Ui.ContextMenu {
        id: assetMenu
        Ui.MenuItem {
            objectName: "libraryEntityAction"
            text: explorer.isEntityAsset(explorer.selectedAsset) ? "Edit entity…" : "Use as entity…"
            enabled: !!explorer.selectedAsset && String(explorer.selectedAsset.content_type || "").startsWith("image/") && !browserModel.busy
            onTriggered: explorer.useAsEntity()
        }
        Ui.MenuItem { text: "Rename"; enabled: !!explorer.selectedAsset && !browserModel.busy; onTriggered: explorer.renameSelected() }
        Ui.MenuItem { text: "Move to folder…"; enabled: !!explorer.selectedAsset && !browserModel.busy; onTriggered: moveDialog.open() }
        Ui.MenuItem { objectName: "libraryEditTags"; text: "Edit tags…"; enabled: !!explorer.selectedAsset && !browserModel.busy; onTriggered: explorer.editTagsSelected() }
        Ui.MenuItem {
            objectName: "libraryFavorite"
            text: explorer.selectedAsset && explorer.selectedAsset.favorite ? "Remove from Favorites" : "Add to Favorites"
            enabled: !!explorer.selectedAsset && !browserModel.busy
            onTriggered: explorer.toggleFavoriteSelected()
        }


        Ui.MenuItem {
            objectName: "libraryRelinkAction"
            text: "Relink…"
            enabled: !!explorer.selectedAsset && explorer.selectedAsset.offline === true && !browserModel.busy
            onTriggered: explorer.relinkSelected()
        }
        Ui.Separator {}
        Ui.MenuItem { text: "Delete from server…"; enabled: !!explorer.selectedAsset && !browserModel.busy; onTriggered: explorer.deleteSelected() }
    }

    AssetBrowser {
        id: destinationBrowser
        timeline: explorer.timeline
        autosave: explorer.saver
        typeFilter: "folder"
    }
    Ui.Dialog {
        id: moveDialog
        property string movingId: ""
        property string destinationId: ""
        title: "Move asset"
        width: Math.min(Ui.Metrics.panelWidth, parent ? parent.width - Ui.Metrics.xl * 2 : Ui.Metrics.panelWidth)
        height: Math.min(implicitHeight, parent ? parent.height - Ui.Metrics.xl * 2 : implicitHeight)
        onOpened: { movingId = grid.selectedId; destinationId = ""; destinationBrowser.refresh() }
        ColumnLayout {
            width: parent.width
            LibraryLabel { Layout.fillWidth: true; text: "Choose a destination folder, or move to the Library root." }
            Ui.Select {
                id: moveTarget
                Layout.fillWidth: true
                options: [{id:"",name:"Library root"}].concat(destinationBrowser.assets.filter(row => row.id !== moveDialog.movingId)).map(row => ({label:row.name,value:row.id}))
                value: moveDialog.destinationId
                accessibleName: "Destination folder"
                onValueCommitted: next => moveDialog.destinationId = next
            }
            LibraryLabel { Layout.fillWidth: true; visible: destinationBrowser.busy; text: "Loading folders…" }
            LibraryLabel { Layout.fillWidth: true; visible: destinationBrowser.error !== ""; text: destinationBrowser.error; tone: Ui.Text.Error }
            RowLayout {
                LibraryButton { text: "Cancel"; onClicked: moveDialog.close() }
                LibraryButton { text: "Move"; enabled: !destinationBrowser.busy && !browserModel.busy; onClicked: { browserModel.moveAsset(moveDialog.movingId, moveDialog.destinationId); moveDialog.close() } }
            }
        }
    }

    LibraryActionDialog { id: action; objectName: "libraryActionDialog"; onConfirmed: value => { if (explorer.actionCallback) explorer.actionCallback(value) } }
    FileDialog {
        id: relinkDialog
        property string assetId: ""
        title: "Pick the file's new location"
        fileMode: FileDialog.OpenFile
        onAccepted: browserModel.relinkAsset(assetId, selectedFile)
    }
    FileDialog { id: files; title: "Import assets"; fileMode: FileDialog.OpenFiles; onAccepted: browserModel.importFiles(selectedFiles) }
    DropArea {
        id: fileDrop
        anchors.fill: parent
        keys: ["text/uri-list"]
        enabled: browserModel.configured
        onEntered: drag => { drag.accepted = drag.hasUrls }
        onDropped: drop => { if (drop.hasUrls) { browserModel.importFiles(drop.urls); drop.acceptProposedAction() } }
        // The drop frame sits inside the panel margin, so the panel edge stays visible around it.
        Rectangle {
            objectName: "libraryDropFrame"
            anchors.fill: parent
            anchors.margins: Ui.Metrics.md
            visible: fileDrop.containsDrag
            radius: Ui.Metrics.radiusCard
            color: Ui.Theme.actionSelected
            border.width: Ui.Metrics.focus
            border.color: Ui.Theme.borderFocus
            Column {
                anchors.centerIn: parent
                width: parent.width - 2 * Ui.Metrics.xl
                spacing: Ui.Metrics.sm
                Ui.Icon { anchors.horizontalCenter: parent.horizontalCenter; name: "fileUpload"; size: Ui.Metrics.iconLg; tone: Ui.Text.Primary }
                LibraryLabel { width: parent.width; horizontalAlignment: Text.AlignHCenter; text: "Drop files to import"; tone: Ui.Text.Primary }
                LibraryLabel { width: parent.width; horizontalAlignment: Text.AlignHCenter; text: "Into " + explorer.folderName; role: Ui.Typography.SansCaption; wrapMode: Text.NoWrap; elide: Text.ElideMiddle }
            }
        }
    }
}
