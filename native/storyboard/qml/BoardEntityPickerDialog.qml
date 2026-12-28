pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Media

// Searchable project entity picker dialog with inline New entity creation.
// Works for both board-level cast management and per-shot entity selection.
Ui.Dialog {
    id: dialog
    objectName: "boardEntityPickerDialog"

    // Optional duck-typed EntitySource (entities, images, imageUrls, loading,
    // imagesLoading, saving, error, saveError, ensureLoaded, reload, loadImages, save).
    property QtObject entitySource: null
    property QtObject mediaBrowser: null
    // Optional JSON-encoded fallback list of {id, name, kind, descriptor?, imageUrl?} when entitySource is absent.
    property string fallbackEntitiesJson: "[]"
    property list<string> selectedIds: []
    property string dialogTitle: "Manage cast & references"
    property string subtitle: "Choose characters, locations, styles, or props from this project."
    property bool allowCreate: true
    property bool creating: false
    property string searchText: ""
    property string kindFilter: ""
    property string draftKind: "character"
    property string draftName: ""
    property string draftDescriptor: ""
    property string draftImageId: ""
    property string inlineError: ""
    property bool awaitingCreateSave: false

    signal entityToggled(string entityId)
    signal entityCreatedAndSelected(string entityId)
    signal openEntitiesPanelRequested()

    readonly property bool hasLiveSource: !!dialog.entitySource && Boolean(dialog.entitySource.configured)
    readonly property bool sourceLoading: !!dialog.entitySource && Boolean(dialog.entitySource.loading)
    readonly property bool sourceSaving: !!dialog.entitySource && Boolean(dialog.entitySource.saving)
    readonly property string sourceError: dialog.entitySource ? String(dialog.entitySource.error || "") : ""
    readonly property string sourceSaveError: dialog.entitySource ? String(dialog.entitySource.saveError || "") : ""
    readonly property int entityCount: filteredEntitiesModel.count

    title: dialog.creating ? "New entity" : dialog.dialogTitle
    modal: true
    width: Math.min(Ui.Metrics.dialogWidth, parent ? Math.max(Ui.Metrics.dialogCompactWidth, parent.width - 2 * Ui.Metrics.xl) : Ui.Metrics.dialogWidth)
    height: Math.min(Ui.Metrics.touch * 13, parent ? Math.max(Ui.Metrics.touch * 8, parent.height - 2 * Ui.Metrics.xl) : Ui.Metrics.touch * 13)

    ListModel { id: filteredEntitiesModel }
    ListModel { id: candidateImagesModel }

    function kindLabel(kind) {
        if (kind === "character") return "Character"
        if (kind === "location") return "Location"
        if (kind === "style") return "Style"
        if (kind === "prop") return "Prop"
        return String(kind || "")
    }

    function kindIcon(kind) {
        if (kind === "character") return "personOutline"
        if (kind === "location") return "placeOutlined"
        if (kind === "style") return "paletteOutlined"
        if (kind === "prop") return "categoryOutlined"
        return "accountTree"
    }

    function isSelected(id) {
        const ids = dialog.selectedIds || []
        for (let i = 0; i < ids.length; ++i) {
            if (String(ids[i]) === id) return true
        }
        return false
    }

    function imageUrlFor(entity) {
        const refId = String(entity.referenceAssetId || entity.id || "")
        if (dialog.entitySource && dialog.entitySource.imageUrls && refId !== "") {
            const url = dialog.entitySource.imageUrls[refId]
            if (url) return String(url)
        }
        if (dialog.mediaBrowser && refId !== "") {
            dialog.mediaBrowser.requestThumbnail(refId)
            const thumb = dialog.mediaBrowser.thumbnails ? dialog.mediaBrowser.thumbnails[refId] : ""
            if (thumb) return String(thumb)
        }
        return String(entity.imageUrl || "")
    }

    function sourceEntityRows() {
        const rows = []
        const seen = {}
        if (dialog.entitySource && dialog.entitySource.entities && typeof dialog.entitySource.entities.length === "number") {
            const list = dialog.entitySource.entities
            for (let i = 0; i < list.length; ++i) {
                const row = list[i]
                if (!row || !row.id) continue
                const id = String(row.id)
                seen[id] = true
                rows.push({
                    id: id,
                    name: String(row.name || "Untitled entity"),
                    kind: String(row.kind || ""),
                    descriptor: String(row.descriptor || ""),
                    referenceAssetId: String(row.referenceAssetId || id)
                })
            }
        }
        let fallback = []
        if (dialog.fallbackEntitiesJson !== "" && dialog.fallbackEntitiesJson !== "[]") {
            try {
                const parsed = JSON.parse(dialog.fallbackEntitiesJson)
                if (Array.isArray(parsed)) fallback = parsed
            } catch (e) {}
        }
        for (let j = 0; j < fallback.length; ++j) {
            const entry = fallback[j]
            if (!entry || !entry.id) continue
            const id = String(entry.id)
            if (seen[id]) continue
            seen[id] = true
            rows.push({
                id: id,
                name: String(entry.name || "Untitled entity"),
                kind: String(entry.kind || ""),
                descriptor: String(entry.descriptor || ""),
                referenceAssetId: String(entry.referenceAssetId || id),
                imageUrl: String(entry.imageUrl || "")
            })
        }
        return rows
    }

    function rebuildEntities() {
        filteredEntitiesModel.clear()
        const rows = sourceEntityRows()
        const needle = dialog.searchText.trim().toLowerCase()
        const kindNeed = dialog.kindFilter
        for (let i = 0; i < rows.length; ++i) {
            const row = rows[i]
            if (kindNeed !== "" && row.kind !== kindNeed) continue
            if (needle !== "") {
                const hay = (row.name + " " + row.kind + " " + row.descriptor).toLowerCase()
                if (!hay.includes(needle)) continue
            }
            filteredEntitiesModel.append({
                entityId: row.id,
                name: row.name,
                kind: row.kind,
                descriptor: row.descriptor,
                imageUrl: imageUrlFor(row),
                selected: isSelected(row.id)
            })
        }
    }

    function rebuildImages() {
        candidateImagesModel.clear()
        if (!dialog.entitySource || !dialog.entitySource.images) return
        const images = dialog.entitySource.images
        for (let i = 0; i < images.length; ++i) {
            const img = images[i]
            if (!img || !img.id || img.isEntity) continue
            candidateImagesModel.append({
                assetId: String(img.id),
                name: String(img.name || "Image"),
                imageUrl: String(img.url || "")
            })
        }
        if (dialog.draftImageId === "" && candidateImagesModel.count > 0) {
            dialog.draftImageId = candidateImagesModel.get(0).assetId
        }
    }

    function startCreate() {
        dialog.inlineError = ""
        if (!dialog.hasLiveSource) {
            dialog.close()
            dialog.openEntitiesPanelRequested()
            return
        }
        dialog.draftKind = "character"
        dialog.draftName = ""
        dialog.draftDescriptor = ""
        dialog.draftImageId = ""
        dialog.awaitingCreateSave = false
        dialog.creating = true
        dialog.entitySource.loadImages()
        rebuildImages()
    }

    function submitCreate() {
        dialog.inlineError = ""
        const trimmedName = dialog.draftName.trim()
        if (trimmedName === "") {
            dialog.inlineError = "Enter a name for the new entity."
            return
        }
        if (dialog.draftImageId === "") {
            dialog.inlineError = "Choose a reference image first."
            return
        }
        if (!dialog.entitySource) return
        dialog.awaitingCreateSave = true
        dialog.entitySource.save({
            id: "",
            referenceAssetId: dialog.draftImageId,
            kind: dialog.draftKind,
            name: trimmedName,
            descriptor: dialog.draftDescriptor.trim(),
            voiceId: "",
            tags: []
        })
    }

    onOpened: {
        dialog.creating = false
        dialog.awaitingCreateSave = false
        dialog.inlineError = ""
        dialog.searchText = ""
        dialog.kindFilter = ""
        if (dialog.entitySource && dialog.entitySource.configured) {
            dialog.entitySource.ensureLoaded()
        }
        rebuildEntities()
    }
    onSelectedIdsChanged: if (dialog.opened) rebuildEntities()
    onFallbackEntitiesJsonChanged: if (dialog.opened) rebuildEntities()
    onSearchTextChanged: if (dialog.opened) rebuildEntities()
    onKindFilterChanged: if (dialog.opened) rebuildEntities()

    Connections {
        target: dialog.entitySource
        ignoreUnknownSignals: true
        function onEntitiesChanged() { if (dialog.opened) dialog.rebuildEntities() }
        function onImageUrlsChanged() { if (dialog.opened) dialog.rebuildEntities() }
        function onImagesChanged() { if (dialog.opened && dialog.creating) dialog.rebuildImages() }
        function onSaved(entity) {
            if (!dialog.awaitingCreateSave) return
            dialog.awaitingCreateSave = false
            const newId = entity && entity.id ? String(entity.id) : ""
            dialog.creating = false
            dialog.rebuildEntities()
            if (newId !== "") dialog.entityCreatedAndSelected(newId)
        }
    }

    contentItem: Item {
        implicitWidth: dialog.availableWidth
        implicitHeight: dialog.availableHeight

        ColumnLayout {
            anchors.fill: parent
            visible: !dialog.creating
            spacing: Ui.Metrics.md

            Ui.Text {
                Layout.fillWidth: true
                text: dialog.subtitle
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.Wrap
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                Ui.TextField {
                    id: searchField
                    objectName: "entityPickerSearch"
                    Layout.fillWidth: true
                    value: dialog.searchText
                    placeholderText: "Search entities…"
                    leadingIcon: "search"
                    clearable: true
                    accessibleName: "Search entities"
                    onValuePreviewed: next => dialog.searchText = next
                    onValueCommitted: next => dialog.searchText = next
                }
                Ui.Select {
                    objectName: "entityPickerKindFilter"
                    Layout.preferredWidth: Ui.Metrics.touch * 3.5
                    options: [
                        { label: "All kinds", value: "" },
                        { label: "Character", value: "character" },
                        { label: "Location", value: "location" },
                        { label: "Style", value: "style" },
                        { label: "Prop", value: "prop" }
                    ]
                    value: dialog.kindFilter
                    accessibleName: "Filter by kind"
                    onValueCommitted: next => dialog.kindFilter = next
                }
            }

            Ui.Banner {
                Layout.fillWidth: true
                visible: dialog.sourceError !== ""
                status: Ui.Status.Error
                message: dialog.sourceError
                actionText: "Retry"
                onActionTriggered: if (dialog.entitySource) dialog.entitySource.reload()
            }

            RowLayout {
                Layout.alignment: Qt.AlignHCenter
                visible: dialog.sourceLoading && filteredEntitiesModel.count === 0
                spacing: Ui.Metrics.sm
                Ui.BusyIndicator { running: parent.visible; accessibleName: "Loading entities" }
                Ui.Text { text: "Loading project entities…"; role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary }
            }

            Ui.EmptyState {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: !dialog.sourceLoading && filteredEntitiesModel.count === 0
                title: dialog.searchText.trim() !== "" || dialog.kindFilter !== "" ? "No matching entities" : "No entities yet"
                message: dialog.searchText.trim() !== "" || dialog.kindFilter !== ""
                    ? "Try a different search or clear the kind filter."
                    : "Create a character, location, style, or prop to attach it to this storyboard."
                actionText: dialog.allowCreate ? "New entity" : ""
                onActionTriggered: dialog.startCreate()
            }

            ListView {
                id: entitiesList
                objectName: "entityPickerList"
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: filteredEntitiesModel.count > 0
                clip: true
                reuseItems: true
                cacheBuffer: Ui.Metrics.touch * 4
                spacing: Ui.Metrics.xs
                boundsBehavior: Flickable.StopAtBounds
                model: filteredEntitiesModel
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Ui.ListRow {
                    id: entityRow
                    required property string entityId
                    required property string name
                    required property string kind
                    required property string descriptor
                    required property string imageUrl
                    required property bool selected

                    objectName: "entityPickerRow_" + entityRow.entityId
                    width: entitiesList.width
                    height: Ui.Metrics.touch + Ui.Metrics.sm
                    flat: true
                    active: entityRow.selected
                    accessibleName: entityRow.name + (entityRow.selected ? ", attached" : "")
                    Accessible.checkable: true
                    Accessible.checked: entityRow.selected
                    onClicked: dialog.entityToggled(entityRow.entityId)

                    Rectangle {
                        id: avatarBox
                        x: Ui.Metrics.sm
                        anchors.verticalCenter: parent.verticalCenter
                        width: Ui.Metrics.comfortable
                        height: Ui.Metrics.comfortable
                        radius: Ui.Metrics.radiusControl
                        color: Ui.Theme.surfaceInput
                        border.width: Ui.Metrics.border
                        border.color: Ui.Theme.borderSubtle

                        StableImage {
                            anchors.fill: parent
                            anchors.margins: Ui.Metrics.border
                            visible: entityRow.imageUrl !== ""
                            source: entityRow.imageUrl
                            fillMode: Image.PreserveAspectCrop
                        }
                        Ui.Icon {
                            anchors.centerIn: parent
                            visible: entityRow.imageUrl === ""
                            name: dialog.kindIcon(entityRow.kind)
                            size: Ui.Metrics.iconSm
                            tone: Ui.Text.Secondary
                        }
                    }

                    Ui.Text {
                        id: entityNameLabel
                        anchors.left: avatarBox.right
                        anchors.leftMargin: Ui.Metrics.md
                        anchors.right: entityKindChip.left
                        anchors.rightMargin: Ui.Metrics.sm
                        anchors.top: parent.top
                        anchors.topMargin: Ui.Metrics.xs
                        text: entityRow.name
                        role: Ui.Typography.SansLabel
                        elide: Text.ElideRight
                    }

                    Ui.Text {
                        anchors.left: avatarBox.right
                        anchors.leftMargin: Ui.Metrics.md
                        anchors.right: entityKindChip.left
                        anchors.rightMargin: Ui.Metrics.sm
                        anchors.top: entityNameLabel.bottom
                        text: entityRow.descriptor !== "" ? entityRow.descriptor : "No prompt description"
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        elide: Text.ElideRight
                    }

                    Ui.Chip {
                        id: entityKindChip
                        anchors.right: checkMark.left
                        anchors.rightMargin: Ui.Metrics.sm
                        anchors.verticalCenter: parent.verticalCenter
                        variant: Ui.Chip.Tone
                        text: dialog.kindLabel(entityRow.kind)
                    }

                    Ui.Icon {
                        id: checkMark
                        anchors.right: parent.right
                        anchors.rightMargin: Ui.Metrics.md
                        anchors.verticalCenter: parent.verticalCenter
                        name: entityRow.selected ? "check" : "add"
                        size: Ui.Metrics.iconSm
                        tone: entityRow.selected ? Ui.Text.Info : Ui.Text.Secondary
                    }
                }
            }
        }

        ColumnLayout {
            anchors.fill: parent
            visible: dialog.creating
            spacing: Ui.Metrics.md

            Ui.Banner {
                Layout.fillWidth: true
                visible: dialog.inlineError !== "" || dialog.sourceSaveError !== ""
                status: Ui.Status.Error
                message: dialog.inlineError !== "" ? dialog.inlineError : dialog.sourceSaveError
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.md
                ColumnLayout {
                    Layout.preferredWidth: Ui.Metrics.touch * 4
                    spacing: Ui.Metrics.xs
                    Ui.Text { text: "Kind"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                    Ui.Select {
                        objectName: "entityPickerCreateKind"
                        Layout.fillWidth: true
                        options: [
                            { label: "Character", value: "character" },
                            { label: "Location", value: "location" },
                            { label: "Style", value: "style" },
                            { label: "Prop", value: "prop" }
                        ]
                        value: dialog.draftKind
                        accessibleName: "Entity kind"
                        onValueCommitted: next => dialog.draftKind = next
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Ui.Text { text: "Name"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                    Ui.TextField {
                        objectName: "entityPickerCreateName"
                        Layout.fillWidth: true
                        value: dialog.draftName
                        placeholderText: "e.g. Elena, Greenhouse interior"
                        accessibleName: "Entity name"
                        onValuePreviewed: next => dialog.draftName = next
                        onValueCommitted: next => dialog.draftName = next
                    }
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text { text: "Prompt description"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                Ui.TextArea {
                    objectName: "entityPickerCreateDescriptor"
                    Layout.fillWidth: true
                    Layout.preferredHeight: Ui.Metrics.touch * 2
                    value: dialog.draftDescriptor
                    placeholderText: "Describe appearance or visual details for renders"
                    accessibleName: "Entity prompt description"
                    onValuePreviewed: next => dialog.draftDescriptor = next
                    onValueCommitted: next => dialog.draftDescriptor = next
                }
            }

            Ui.Text { text: "Reference image"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }

            Ui.EmptyState {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: candidateImagesModel.count === 0
                title: dialog.entitySource && dialog.entitySource.imagesLoading ? "Loading project images…" : "No unused project images"
                message: "Upload an image in the Library or open the Entities panel to generate one."
                actionText: "Open Entities panel"
                onActionTriggered: {
                    dialog.creating = false
                    dialog.close()
                    dialog.openEntitiesPanelRequested()
                }
            }

            ListView {
                id: imageStrip
                objectName: "entityPickerImageList"
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: candidateImagesModel.count > 0
                orientation: ListView.Horizontal
                clip: true
                reuseItems: true
                cacheBuffer: Ui.Metrics.touch * 4
                spacing: Ui.Metrics.sm
                boundsBehavior: Flickable.StopAtBounds
                model: candidateImagesModel
                ScrollBar.horizontal: Ui.ScrollBar {}

                delegate: Ui.ListRow {
                    id: imgTile
                    required property string assetId
                    required property string name
                    required property string imageUrl

                    objectName: "entityPickerImage_" + imgTile.assetId
                    width: Ui.Metrics.touch * 2.5
                    height: imageStrip.height
                    flat: true
                    active: dialog.draftImageId === imgTile.assetId
                    accessibleName: imgTile.name
                    onClicked: dialog.draftImageId = imgTile.assetId

                    Rectangle {
                        id: previewFrame
                        anchors.top: parent.top
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.margins: Ui.Metrics.xs
                        height: parent.height - Ui.Metrics.standard - Ui.Metrics.xs
                        radius: Ui.Metrics.radiusControl
                        color: Ui.Theme.surfaceInput
                        border.width: dialog.draftImageId === imgTile.assetId ? Ui.Metrics.focus : Ui.Metrics.border
                        border.color: dialog.draftImageId === imgTile.assetId ? Ui.Theme.accentPrimary : Ui.Theme.borderSubtle

                        StableImage {
                            anchors.fill: parent
                            anchors.margins: Ui.Metrics.border
                            source: imgTile.imageUrl
                            fillMode: Image.PreserveAspectCrop
                        }
                    }

                    Ui.Text {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                        anchors.margins: Ui.Metrics.xs
                        text: imgTile.name
                        role: Ui.Typography.SansCaption
                        elide: Text.ElideRight
                        horizontalAlignment: Text.AlignHCenter
                    }
                }
            }
        }
    }

    footer: RowLayout {
        spacing: Ui.Metrics.sm
        Ui.EditorButton {
            objectName: "entityPickerNewButton"
            Layout.leftMargin: Ui.Metrics.xl
            Layout.bottomMargin: Ui.Metrics.xl
            visible: !dialog.creating && dialog.allowCreate
            iconName: "add"
            text: "New entity"
            onClicked: dialog.startCreate()
        }
        Ui.EditorButton {
            objectName: "entityPickerBackButton"
            Layout.leftMargin: Ui.Metrics.xl
            Layout.bottomMargin: Ui.Metrics.xl
            visible: dialog.creating
            iconName: "arrowBack"
            text: "Back"
            onClicked: { dialog.creating = false; dialog.inlineError = "" }
        }
        Item { Layout.fillWidth: true }
        Ui.EditorButton {
            objectName: "entityPickerDone"
            Layout.rightMargin: Ui.Metrics.xl
            Layout.bottomMargin: Ui.Metrics.xl
            visible: !dialog.creating
            variant: Ui.EditorButton.Primary
            text: "Done"
            onClicked: dialog.close()
        }
        Ui.EditorButton {
            objectName: "entityPickerCreateConfirm"
            Layout.rightMargin: Ui.Metrics.xl
            Layout.bottomMargin: Ui.Metrics.xl
            visible: dialog.creating
            variant: Ui.EditorButton.Primary
            text: "Create & attach"
            loading: dialog.sourceSaving
            enabled: !dialog.sourceSaving && dialog.draftName.trim() !== "" && dialog.draftImageId !== ""
            onClicked: dialog.submitCreate()
        }
    }
}
