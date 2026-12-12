pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.UiPrimitives as Ui

Item {
    id: grid
    required property var browser
    property var scrub: null
    property Component scrubOverlay: null
    property string selectedId: ""
    property var navigateFolder: null
    // A drag leaves the window as an application/x-nodetool-drag asset payload, as on the web.
    property bool externalDrag: false
    // Forwarded to every AssetItem tile.
    property bool captionAtRest: false
    property bool tileDragEnabled: true
    property bool tileActionsEnabled: true
    signal previewRequested(var asset)
    signal actionsRequested(var asset)
    signal importRequested()
    signal clearFiltersRequested()
    readonly property var selectedAsset: {
        void browser.assetModel.revision
        if (typeof browser.assetModel.get !== "function") return null
        return browser.assetModel.indexOf(selectedId) >= 0 ? browser.assetModel.get(selectedId) : null
    }
    readonly property bool filtered: browser.searchText !== "" || browser.typeFilter !== "" || browser.tagFilter !== "" || browser.favoritesOnly
    property real tileSize: 84
    // Gutters between tiles and the padding at the grid edge are one size, so the
    // scroll bar has its own lane at the right edge and never covers a tile.
    readonly property real itemSpacing: Ui.Metrics.sm
    readonly property real edgePadding: Ui.Metrics.sm
    readonly property real innerWidth: Math.max(0, width - 2 * edgePadding)
    readonly property int columns: Math.max(1, Math.min(100, Math.floor((innerWidth + itemSpacing) / (tileSize + itemSpacing))))
    // Whole-pixel tiles keep borders and rings crisp. Columns plus gutters fill the inner width.
    readonly property real itemSize: Math.max(1, Math.floor(Math.min((innerWidth + itemSpacing) / columns - itemSpacing, tileSize * 1.1)))
    readonly property real cellSize: itemSize + itemSpacing
    // A width left over below one column centres the block, so both side margins match.
    readonly property real blockWidth: columns * cellSize - itemSpacing
    GridReflow { id: reflow; columns: grid.columns; enabled: tiles.count > 0 }

    GridView {
        id: tiles
        x: Math.round((grid.width - grid.blockWidth) / 2)
        // The view holds exactly its columns. Half a pixel absorbs rounding in the column count.
        width: grid.columns * grid.cellSize + 0.5
        height: grid.height
        topMargin: grid.itemSpacing
        clip: true
        cellWidth: grid.cellSize
        cellHeight: grid.cellSize
        model: grid.browser.assetModel
        // A reused tile would glide in from the cell of its previous asset.
        reuseItems: !reflow.active
        // Two rows build ahead of the scroll, so tiles exist before they enter.
        cacheBuffer: Math.ceil(2 * cellHeight)
        pixelAligned: true
        // The bar sits at the grid edge, in the padding lane, not at the edge of the tile block.
        ScrollBar.vertical: Ui.ScrollBar {
            parent: grid
            x: grid.width - width
            y: 0
            height: grid.height
        }
        // Tiles move under a resting pointer, which sends no hover of its own.
        onContentYChanged: if (grid.scrub) grid.scrub.clear()
        delegate: AssetItem {
            id: tile
            browser: grid.browser
            externalDrag: grid.externalDrag
            captionAtRest: grid.captionAtRest
            dragEnabled: grid.tileDragEnabled
            actionsEnabled: grid.tileActionsEnabled
            scrub: grid.scrub
            scrubOverlay: grid.scrubOverlay
            navigateFolder: grid.navigateFolder
            width: grid.itemSize
            height: grid.itemSize
            selected: grid.selectedId === tile.asset.id
            onSelectedByUser: grid.selectedId = tile.asset.id
            onPreviewRequested: grid.previewRequested(tile.asset)
            onActionsRequested: grid.actionsRequested(tile.asset)
            transform: glide.shift
            GridGlide { id: glide; target: tile; active: reflow.active }
            GridView.onReused: glide.reset()
            // A pooled tile waits for another asset, so it drops this one's scrub and drag.
            GridView.onPooled: { if (grid.scrub) grid.scrub.leave(tile.asset.id || ""); tile.cancelDrag(); tile.resetForReuse() }
        }
    }
    Column {
        anchors.centerIn: parent
        width: parent.width - 2 * Ui.Metrics.lg
        visible: tiles.count === 0 && !grid.browser.busy && grid.browser.configured
        spacing: Ui.Metrics.md
        Ui.Text {
            width: parent.width
            text: grid.filtered ? "No matching assets" : "This folder is empty"
            horizontalAlignment: Text.AlignHCenter
            role: Ui.Typography.SansLabel
        }
        Ui.Text {
            width: parent.width
            text: grid.filtered ? "No assets match the current Library filters. Clear filters or choose another folder." : "Drop files here or use Import to add assets."
            wrapMode: Text.WordWrap
            horizontalAlignment: Text.AlignHCenter
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
        }
        Ui.EditorButton {
            anchors.horizontalCenter: parent.horizontalCenter
            density: Ui.EditorButton.Compact
            text: grid.filtered ? "Clear filters" : "Import assets"
            accessibleName: text
            onClicked: { if (grid.filtered) grid.clearFiltersRequested(); else grid.importRequested() }
        }
    }
}
