// nt-panel: slot=left id=entities order=37 title="Entities"
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import NodeTool.Entities
import NodeTool.Media
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineEntitiesPanel"
    property alias library: store
    property alias assist: assistService
    property string selectedId: ""
    // The saved entity to scroll into view once the reloaded list contains it.
    property string revealId: ""
    // The id of the card that last held keyboard focus.
    property string focusedId: ""
    // The card that held focus when a reload destroyed it. The view then focuses another card by itself.
    property string restoreId: ""
    // True while the picker changes the image of the entity in the open editor.
    property bool changingImage: false
    // The Library image whose entity the editor should open on once the list has loaded.
    property string pendingEditId: ""
    property var referenceDialog: null
    property var hostEditor: null
    // True when the Library asked to edit an entity that the loaded list does not contain.
    property bool entityMissing: false
    readonly property bool configured: store.configured
    readonly property bool failed: configured && !store.loading && store.error !== ""
    readonly property bool listEmpty: store.entities.length === 0
    // The search text and the kind the grid is narrowed to. An empty value shows everything.
    property string searchText: ""
    property string kindFilter: ""
    readonly property bool filtering: searchText.trim() !== "" || kindFilter !== ""
    // The rows the grid shows. It is rebuilt only when the list or a filter changes.
    property var shown: []
    readonly property bool noMatches: !listEmpty && shown.length === 0
    clip: true
    // A plain focus target for after a removal, so no neighbouring card looks selected.
    activeFocusOnTab: false

    EntityLibrary { id: store }
    EntityAssist { id: assistService; objectName: "entityAssist" }

    function cardOf(item) {
        for (let ancestor = item; ancestor; ancestor = ancestor.parent) {
            if (ancestor.objectName.startsWith("entityCard_")) return ancestor
        }
        return null
    }
    function indexOfShown(id) {
        const rows = shown
        for (let index = 0; index < rows.length; ++index) if (rows[index].id === id) return index
        return -1
    }
    function reveal() {
        if (revealId === "") return
        let index = indexOfShown(revealId)
        // A saved entity that the filters hide clears them, so the person sees what they saved.
        if (index < 0 && filtering && entityFor(revealId)) {
            clearFilters()
            index = indexOfShown(revealId)
        }
        if (index < 0) return
        grid.positionViewAtIndex(index, GridView.Contain)
        revealId = ""
    }
    function matches(row, terms) {
        if (kindFilter !== "" && row.kind !== kindFilter) return false
        if (terms.length === 0) return true
        const haystack = [row.name || "", row.descriptor || "", (row.tags || []).join(" "), EntityKind.label(row.kind)].join(" ").toLowerCase()
        return terms.every(term => haystack.indexOf(term) >= 0)
    }
    function applyFilter() {
        const rows = store.entities
        if (!filtering) { shown = rows; return }
        const terms = searchText.toLowerCase().split(/\s+/).filter(term => term !== "")
        const result = []
        for (const row of rows) if (matches(row, terms)) result.push(row)
        shown = result
    }
    function clearFilters() {
        searchDelay.stop()
        search.cancelEdit()
        search.value = ""
        search.text = ""
        searchText = ""
        kindFilter = ""
    }
    function restoreFocus() {
        const id = restoreId
        restoreId = ""
        if (id === "") return
        const rows = shown
        for (let index = 0; index < rows.length; ++index) {
            if (rows[index].id !== id) continue
            grid.positionViewAtIndex(index, GridView.Contain)
            // The delegate may not exist until the view lays out at its new position.
            grid.forceLayout()
            const target = cardOf(grid.itemAtIndex(index))
            if (target) target.forceActiveFocus()
            return
        }
    }
    function focusedItem() { return panel.Window.window ? panel.Window.window.activeFocusItem : null }
    function startCreate() {
        changingImage = false
        picker.hideEntities = true
        picker.returnFocusTo = focusedItem()
        picker.open()
    }
    function startChangeImage() {
        changingImage = true
        // A new entity needs an image that is not one yet. Only an edit may reuse any image.
        picker.hideEntities = !editor.editing
        picker.returnFocusTo = editor.changeButton
        picker.open()
    }
    function edit(row) {
        editor.returnFocusTo = focusedItem()
        editor.openEdit(row)
    }
    function entityFor(assetId) {
        for (const row of store.entities) if (row.id === assetId) return row
        return null
    }
    // Asks the Library to reload, so its menu names the right action after an entity is saved or removed.
    function refreshLibrary() {
        const host = Context.editorFor(panel)
        if (host && host.refreshLibrary) host.refreshLibrary()
    }
    // Opens the editor on an image that is not an entity yet, such as one picked in the Library.
    // The Library may be stale, so an image that already is an entity opens as an edit.
    function useAsEntity(assetId) {
        entityMissing = false
        const existing = entityFor(assetId)
        if (existing) { edit(existing); return }
        store.resolveImages([assetId])
        editor.returnFocusTo = focusedItem()
        editor.openNew(assetId)
    }
    // Opens the editor on the entity an image carries. The list may still be loading, so wait for it.
    function editEntity(assetId) {
        entityMissing = false
        const row = entityFor(assetId)
        if (row) { edit(row); return }
        pendingEditId = assetId
        if (!store.loading) store.reload()
    }
    function finishPendingEdit() {
        if (pendingEditId === "" || store.loading) return
        const id = pendingEditId
        pendingEditId = ""
        const row = entityFor(id)
        if (row) edit(row)
        // An entity outside the loaded list is never reopened as a blank form. A failed load already shows its error.
        else entityMissing = store.error === ""
    }
    function openReference() {
        if (!referenceDialog) referenceDialog = referenceComponent.createObject(panel)
        referenceDialog.returnFocusTo = editor.newPictureButton
        referenceDialog.openFor(editor.kind, editor.nameText.text, editor.descriptorText.text, editor.referenceAssetId)
    }
    function useReference(id) {
        store.resolveImages([id])
        editor.referenceAssetId = id
    }
    function removeEntity(row) {
        if (selectedId === row.id) selectedId = ""
        store.remove(row.id)
    }
    // The panel loads when first shown and refreshes whenever it is shown again.
    onVisibleChanged: if (visible) store.reload()
    onSearchTextChanged: applyFilter()
    onKindFilterChanged: applyFilter()
    onParentChanged: panel.hostEditor = Context.editorFor(panel)
    Component.onCompleted: {
        applyFilter()
        Qt.callLater(() => { panel.hostEditor = Context.editorFor(panel) })
        if (visible) store.ensureLoaded()
    }
    Connections {
        target: panel.hostEditor ? panel.hostEditor.timeline : null
        function onDocumentReplaced() {
            panel.selectedId = ""
            panel.revealId = ""
            panel.focusedId = ""
            panel.restoreId = ""
            panel.pendingEditId = ""
            panel.entityMissing = false
            panel.clearFilters()
            if (editor.opened) editor.close()
            if (picker.opened) picker.close()
            if (panel.referenceDialog && panel.referenceDialog.opened) panel.referenceDialog.close()
            store.resetForDocument(panel.visible)
        }
    }

    Connections {
        target: panel.Window.window
        function onActiveFocusItemChanged() {
            const item = panel.Window.window.activeFocusItem
            const card = panel.cardOf(item)
            if (card) panel.focusedId = card.entityId
            // A destroyed card hands focus to the grid, then the window, which is not a choice to move away.
            else if (item === grid) { if (panel.restoreId === "") panel.restoreId = panel.focusedId }
            else if (item && item !== panel.Window.window.contentItem) { panel.focusedId = ""; panel.restoreId = "" }
        }
    }
    Connections {
        target: store
        function onEntitiesChanged() {
            panel.applyFilter()
            Qt.callLater(() => { panel.reveal(); panel.restoreFocus() })
        }
        function onChanged() { panel.finishPendingEdit() }
        function onSaved(entity) {
            panel.selectedId = entity.id || ""
            panel.revealId = panel.selectedId
            panel.reveal()
            panel.refreshLibrary()
        }
        function onRemoved() {
            panel.focusedId = ""
            panel.restoreId = ""
            panel.forceActiveFocus()
            panel.refreshLibrary()
        }
    }

    EntityCard { id: probe; visible: false; width: grid.cardWidth }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs
            Ui.Text {
                Layout.alignment: Qt.AlignVCenter
                text: "Entities"
                role: Ui.Typography.SansLabel
            }
            Ui.Text {
                objectName: "entityCount"
                visible: panel.configured && !panel.listEmpty
                Layout.fillWidth: true
                Layout.alignment: Qt.AlignVCenter
                Layout.leftMargin: Ui.Metrics.micro
                text: panel.filtering ? panel.shown.length + " of " + store.entities.length : String(store.entities.length)
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            Item { visible: !panel.configured || panel.listEmpty; Layout.fillWidth: true }
            LibraryButton {
                objectName: "entityRefreshButton"
                iconName: "refresh"
                accessibleName: "Refresh"
                enabled: panel.configured && !store.loading
                onClicked: store.reload()
            }
            LibraryButton {
                objectName: "entityNewButton"
                iconName: "add"
                accessibleName: "New entity"
                enabled: panel.configured
                onClicked: panel.startCreate()
            }
        }
        // Search and the kind filter. They appear once there is something to narrow.
        RowLayout {
            objectName: "entityFilterRow"
            visible: panel.configured && !panel.listEmpty
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs
            LibraryField {
                id: search
                objectName: "entitySearch"
                Layout.fillWidth: true
                Layout.minimumWidth: Ui.Metrics.comfortable * 2
                placeholderText: "Search entities"
                leadingIcon: "search"
                clearable: true
                onTextEdited: searchDelay.restart()
                onAccepted: { searchDelay.stop(); panel.searchText = search.text }
                // Clear, Escape, and focus loss end the edit. The filter follows the text at once.
                onValueCommitted: next => { searchDelay.stop(); panel.searchText = next }
                onEditCanceled: { searchDelay.stop(); panel.searchText = search.text }
                Timer { id: searchDelay; interval: 250; onTriggered: panel.searchText = search.text }
            }
            Ui.MenuButton {
                id: kinds
                objectName: "entityKindFilter"
                readonly property string currentLabel: panel.kindFilter !== "" ? EntityKind.label(panel.kindFilter) : "All kinds"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: panel.kindFilter !== "" ? EntityKind.icon(panel.kindFilter) : "filterList"
                active: panel.kindFilter !== ""
                accessibleName: "Kind: " + currentLabel
                description: "Show one kind of entity"
                menu: kindMenu
                Ui.ContextMenu {
                    id: kindMenu
                    objectName: "entityKindMenu"
                    returnFocusTo: kinds
                    Ui.MenuItem {
                        objectName: "entityKindFilter_all"
                        text: "All kinds"
                        iconName: "filterList"
                        checkable: true
                        checked: panel.kindFilter === ""
                        onTriggered: panel.kindFilter = ""
                    }
                    Ui.MenuSeparator {}
                    Repeater {
                        model: EntityKind.kinds
                        delegate: Ui.MenuItem {
                            required property string modelData
                            objectName: "entityKindFilter_" + modelData
                            text: EntityKind.label(modelData)
                            iconName: EntityKind.icon(modelData)
                            checkable: true
                            checked: panel.kindFilter === modelData
                            onTriggered: panel.kindFilter = modelData
                        }
                    }
                }
            }
        }
        Ui.Text {
            objectName: "entityNotConfigured"
            visible: !panel.configured
            Layout.fillWidth: true
            text: "Open a server timeline to use entities."
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            wrapMode: Text.Wrap
        }
        RowLayout {
            objectName: "entityLoading"
            visible: panel.configured && store.loading && panel.listEmpty
            Layout.alignment: Qt.AlignHCenter
            Layout.topMargin: Ui.Metrics.xl
            spacing: Ui.Metrics.md
            Ui.BusyIndicator { running: parent.visible; accessibleName: "Loading entities" }
            Ui.Text { text: "Loading entities"; role: Ui.Typography.SansBody; tone: Ui.Text.Secondary }
        }
        Ui.Banner {
            objectName: "entityError"
            visible: panel.failed
            Layout.fillWidth: true
            status: Ui.Status.Error
            message: store.error
            actionText: "Retry"
            onActionTriggered: store.reload()
        }
        Ui.Banner {
            objectName: "entityActionError"
            visible: store.actionError !== ""
            Layout.fillWidth: true
            status: Ui.Status.Error
            message: store.actionError
            actionText: "Dismiss"
            onActionTriggered: store.clearActionError()
        }
        Ui.Banner {
            objectName: "entityMissingBanner"
            visible: panel.entityMissing
            Layout.fillWidth: true
            status: Ui.Status.Warning
            message: "That entity is not in this list, so it cannot be edited here. Refresh and try again."
            actionText: "Dismiss"
            onActionTriggered: panel.entityMissing = false
        }
        RowLayout {
            Layout.fillWidth: true
            visible: store.canUndo
            spacing: Ui.Metrics.xs
            Ui.Banner {
                objectName: "entityRemovedBanner"
                Layout.fillWidth: true
                status: Ui.Status.Info
                message: "Removed “" + store.removedName + "”."
                actionText: "Undo"
                onActionTriggered: store.undoRemove()
            }
            Ui.ToolbarIconButton {
                objectName: "entityRemovedDismiss"
                iconName: "close"
                accessibleName: "Dismiss"
                onClicked: store.dismissRemoved()
            }
        }
        Ui.EmptyState {
            objectName: "entityEmpty"
            visible: panel.configured && !store.loading && store.error === "" && panel.listEmpty
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignHCenter
            Layout.topMargin: Ui.Metrics.xl
            maxTextWidth: panel.width - 2 * Ui.Metrics.md
            title: "No entities yet"
            message: "Tag an image as a character, location, style, or prop with the + button above, or right-click an image in the Library and choose Use as entity."
            actionText: "New entity"
            onActionTriggered: panel.startCreate()
        }
        Ui.EmptyState {
            objectName: "entityNoMatches"
            visible: panel.noMatches
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignHCenter
            Layout.topMargin: Ui.Metrics.xl
            maxTextWidth: panel.width - 2 * Ui.Metrics.md
            title: "No matching entities"
            message: panel.kindFilter !== "" && panel.searchText.trim() === ""
                ? "There is no " + EntityKind.label(panel.kindFilter).toLowerCase() + " in this list yet."
                : "Nothing matches “" + panel.searchText.trim() + "”" + (panel.kindFilter !== "" ? " in " + EntityKind.label(panel.kindFilter) : "") + "."
            actionText: "Clear filters"
            onActionTriggered: panel.clearFilters()
        }
        Item { visible: panel.shown.length === 0; Layout.fillWidth: true; Layout.fillHeight: true }
        GridView {
            id: grid
            objectName: "entityGrid"
            // The narrowest card that still shows its name and kind beside the actions.
            readonly property real minimumCard: Ui.Metrics.touch * 3 + Ui.Metrics.md
            readonly property real gap: Ui.Metrics.md
            readonly property real usableWidth: Math.max(0, width - Ui.Metrics.md)
            readonly property int columns: Math.max(1, Math.floor((usableWidth + gap) / (minimumCard + gap)))
            readonly property real cardWidth: Math.max(0, (usableWidth + gap) / columns - gap)
            visible: panel.shown.length > 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            cellWidth: cardWidth + gap
            cellHeight: probe.implicitHeight + gap
            model: panel.shown
            // A new model list snaps the view to the top before any handler can read the old offset.
            // So remember the last offset, and when a jump to zero is followed by a model change in
            // the same turn, put the view back where it was.
            property real heldY: 0
            property bool jumpedToTop: false
            onContentYChanged: {
                if (contentY === 0 && heldY > 0) {
                    jumpedToTop = true
                    Qt.callLater(() => { jumpedToTop = false })
                } else {
                    heldY = contentY
                    jumpedToTop = false
                }
            }
            onModelChanged: {
                if (!jumpedToTop) return
                Qt.callLater(() => { contentY = Math.max(0, Math.min(heldY, contentHeight - height)) })
            }
            ScrollBar.vertical: Ui.ScrollBar {}
            GridReflow { id: reflow; columns: grid.columns; enabled: grid.count > 0 }
            delegate: EntityCard {
                id: entityCard
                required property var modelData
                required property int index
                transform: glide.shift
                GridGlide { id: glide; target: entityCard; active: reflow.active }
                entity: modelData
                imageUrl: store.imageUrls[modelData.referenceAssetId] || ""
                selected: panel.selectedId === modelData.id
                width: grid.cardWidth
                onActiveFocusChanged: {
                    if (!activeFocus) return
                    panel.selectedId = modelData.id
                    grid.positionViewAtIndex(index, GridView.Contain)
                }
                onEditRequested: panel.edit(modelData)
                onRemoveRequested: panel.removeEntity(modelData)
            }
        }
    }

    EntityEditorDialog {
        id: editor
        library: store
        assist: assistService
        onChangeImageRequested: panel.startChangeImage()
        onNewPictureRequested: panel.openReference()
    }
    Component {
        id: referenceComponent
        EntityReferenceDialog {
            assist: assistService
            library: store
            onPicked: id => panel.useReference(id)
        }
    }
    EntityImagePickerDialog {
        id: picker
        library: store
        onPicked: id => {
            close()
            if (panel.changingImage) {
                editor.referenceAssetId = id
            } else {
                editor.returnFocusTo = returnFocusTo
                Qt.callLater(() => editor.openNew(id))
            }
        }
    }
}
