pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls as Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "TimelineListPanel"
    property var controller: null
    property bool autoRefresh: true
    property bool dismissOnEscape: false
    signal dismissRequested()
    // Used by the offscreen layout fixture, never populated by the application.
    property var previewDocuments: null
    property string activeTimelineId: ""
    readonly property var documents: previewDocuments !== null ? previewDocuments : controller ? controller.documents : []
    readonly property bool canCreate: !!controller && !controller.busy && !!controller.projectId && controller.canCreateTimeline
    // Why the create buttons are off, for their tooltip.
    readonly property string createReason: !controller ? "Connect to a library to create timelines."
        : controller.busy ? "Wait for the list to finish loading."
        : !controller.projectId ? "Choose a project first."
        : !controller.canCreateTimeline ? "This library cannot create timelines." : ""
    width: 320
    height: 640
    color: Ui.Theme.surfaceCanvas
    Component.onCompleted: { if (autoRefresh && controller) Qt.callLater(controller.refresh) }

    function createTimeline() {
        if (!canCreate) return
        const created = controller.createTimeline()
        if (created.id) controller.openTimeline(created.id)
    }

    // The time of the last change: the clock for today, the date for older rows.
    function stamp(updatedAt) {
        if (!updatedAt) return ""
        const when = new Date(updatedAt)
        if (isNaN(when.getTime())) return ""
        const now = new Date()
        if (when.toDateString() === now.toDateString()) return Qt.formatTime(when, "HH:mm")
        if (when.getFullYear() === now.getFullYear()) return Qt.formatDate(when, "d MMM")
        return Qt.formatDate(when, "d MMM yyyy")
    }

    component TimelineListItem: Ui.ListRow {
        id: row
        required property var document
        property bool editing: false
        property bool canDelete: true
        property string updated: ""
        readonly property real iconGap: Ui.Metrics.xs
        // Rename and Delete show on hover and keyboard focus, in place of the time.
        readonly property bool showActions: !editing && (rowHover.hovered || row.activeFocus || renameButton.activeFocus || deleteButton.activeFocus)
        signal opened()
        signal contextRequested()
        signal renameRequested()
        signal deleteRequested()
        signal renamed(string name)
        signal renameCancelled()
        objectName: "TimelineListItem_" + document.id
        implicitHeight: Ui.Metrics.compact
        activeFocusOnTab: true
        accessibleName: document.name || "Untitled video"
        onClicked: if (!editing) opened()
        Keys.onMenuPressed: contextRequested()
        Keys.onPressed: event => {
            if (event.key === Qt.Key_F10 && (event.modifiers & Qt.ShiftModifier)) {
                contextRequested()
                event.accepted = true
            } else if (event.key === Qt.Key_F2 && !row.editing) {
                renameRequested()
                event.accepted = true
            }
        }
        HoverHandler { id: rowHover }
        Ui.Icon {
            objectName: "listPanelIcon"
            x: 0
            anchors.verticalCenter: parent.verticalCenter
            size: Ui.Metrics.iconLg
            name: "movieOutlined"
            tone: row.active ? Ui.Text.Primary : Ui.Text.Secondary
        }
        Ui.Text {
            x: Ui.Metrics.iconLg + row.iconGap
            anchors.verticalCenter: parent.verticalCenter
            width: Math.max(0, parent.width - x - trailing.width - Ui.Metrics.sm)
            visible: !row.editing
            text: row.document.name || "Untitled video"
            elide: Text.ElideRight
            role: Ui.Typography.SansLabel
            tone: row.document.name ? Ui.Text.Primary : Ui.Text.Secondary
        }
        TapHandler { enabled: !row.editing; acceptedButtons: Qt.RightButton; onTapped: row.contextRequested() }
        Item {
            id: trailing
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            visible: !row.editing
            width: row.showActions ? actions.width : updatedText.implicitWidth
            height: Ui.Metrics.small
            Ui.Text {
                id: updatedText
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                visible: !row.showActions
                text: row.updated
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
            }
            Row {
                id: actions
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                visible: row.showActions
                spacing: Ui.Metrics.micro
                Ui.ToolbarIconButton {
                    id: renameButton
                    width: Ui.Metrics.small
                    height: Ui.Metrics.small
                    iconName: "editOutlined"
                    iconSize: Ui.Metrics.iconXs
                    accessibleName: "Rename " + row.accessibleName
                    onClicked: row.renameRequested()
                }
                Ui.ToolbarIconButton {
                    id: deleteButton
                    width: Ui.Metrics.small
                    height: Ui.Metrics.small
                    iconName: "deleteOutline"
                    iconSize: Ui.Metrics.iconXs
                    accessibleName: "Delete " + row.accessibleName
                    enabled: row.canDelete
                    disabledReason: "This library cannot delete timelines."
                    onClicked: row.deleteRequested()
                }
            }
        }
        Ui.TextField {
            id: rename
            objectName: "timelineRenameField"
            x: Ui.Metrics.iconLg + row.iconGap
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - x
            visible: row.editing
            value: row.document.name
            accessibleName: "Timeline name"
            density: Ui.EditorButton.Compact
            function commitRename(proposed: string): void {
                if (!row.editing) return
                editing = false
                const trimmed = proposed.trim()
                if (trimmed === "" || trimmed === (row.document.name || "")) {
                    if (text !== value) text = value
                    row.renameCancelled()
                } else {
                    row.renamed(proposed)
                }
            }
            function cancelRename(): void {
                if (!row.editing) return
                editing = false
                if (text !== value) text = value
                row.renameCancelled()
            }
            onVisibleChanged: {
                if (visible) {
                    editing = false
                    if (text !== value) text = value
                    forceActiveFocus()
                    selectAll()
                }
            }
            onValueCommitted: value => commitRename(value)
            onAccepted: commitRename(text)
            onEditCanceled: cancelRename()
            onActiveFocusChanged: if (!activeFocus && row.editing) commitRename(text)
            Keys.onEscapePressed: event => {
                if (row.editing) {
                    cancelRename()
                    event.accepted = true
                }
            }
        }
    }
    component DocumentListPanel: Item {
        id: panel
        required property var listController
        required property var documents
        property string activeId: ""
        property string editingId: ""
        property string menuId: ""
        property string query: ""
        property bool dismissOnEscape: false
        property bool canCreate: false
        property string createReason: ""
        signal dismissRequested()
        signal createRequested()
        readonly property bool busy: listController ? listController.busy : false
        readonly property string errorMessage: listController ? listController.error : ""
        readonly property bool canDelete: !listController || listController.canDeleteTimeline
        readonly property var rows: {
            const needle = search.text.trim().toLowerCase()
            return documents.filter(d => !needle || (d.name || "").toLowerCase().includes(needle))
        }
        objectName: "DocumentListPanel"
        function requestDelete(id) {
            if (canDelete && listController) listController.requestDelete(id)
        }
        Item {
            id: searchContainer
            width: parent.width
            height: Ui.Metrics.touch
            Ui.Icon {
                id: searchIcon
                x: Ui.Metrics.md
                anchors.verticalCenter: search.verticalCenter
                size: Ui.Metrics.iconLg
                tone: Ui.Text.Disabled
                name: "search"
            }
            Ui.TextField {
                id: search
                objectName: "searchInput"
                y: Ui.Metrics.md
                x: searchIcon.x + searchIcon.width + Ui.Metrics.sm
                width: Math.max(0, parent.width - x - (clearSearch.visible ? clearSearch.width + Ui.Metrics.sm : Ui.Metrics.md))
                density: Ui.EditorButton.Compact
                placeholderText: "Search timelines"
                value: panel.query
                onValuePreviewed: value => panel.query = value
                onValueCommitted: value => panel.query = value
                accessibleName: "Search timelines"
                Component.onCompleted: forceActiveFocus()
                Keys.onEscapePressed: event => {
                    if (panel.dismissOnEscape) {
                        panel.dismissRequested()
                        event.accepted = true
                    } else if (text) {
                        panel.query = ""
                        clear()
                        event.accepted = true
                    }
                }
            }
            Ui.ToolbarIconButton {
                id: clearSearch
                anchors.right: parent.right
                anchors.verticalCenter: search.verticalCenter
                visible: !!search.text
                iconName: "close"
                accessibleName: "Clear search"
                onClicked: { panel.query = ""; search.clear(); search.forceActiveFocus() }
            }
        }
        ListView {
            id: list
            objectName: "timelineListView"
            y: searchContainer.height
            width: parent.width
            height: Math.max(0, parent.height - y - (listError.visible ? listError.height + Ui.Metrics.sm : 0))
            visible: !panel.busy && panel.rows.length > 0
            clip: true
            spacing: Ui.Metrics.micro
            boundsBehavior: Flickable.StopAtBounds
            model: panel.rows
            Controls.ScrollBar.vertical: Ui.ScrollBar {}
            delegate: Column {
                id: entry
                required property var modelData
                required property int index
                readonly property bool firstOfGroup: index === 0 || panel.rows[index - 1].group !== modelData.group
                width: ListView.view.width - Ui.Metrics.micro
                // The date group starts with a caption row.
                Item {
                    width: parent.width
                    height: visible ? Ui.Metrics.compact : 0
                    visible: entry.firstOfGroup && !!entry.modelData.group
                    Ui.Text {
                        x: Ui.Metrics.md
                        y: Ui.Metrics.md
                        text: (entry.modelData.group || "").toUpperCase()
                        tone: Ui.Text.Secondary
                        role: Ui.Typography.SansCaption
                    }
                }
                TimelineListItem {
                    width: parent.width
                    height: implicitHeight
                    document: entry.modelData
                    active: entry.modelData.id === panel.activeId
                    editing: entry.modelData.id === panel.editingId
                    canDelete: panel.canDelete
                    updated: root.stamp(entry.modelData.updatedAt)
                    onOpened: { if (panel.listController) panel.listController.openTimeline(entry.modelData.id) }
                    onContextRequested: {
                        panel.menuId = entry.modelData.id
                        contextMenu.openAt(this)
                    }
                    onRenameRequested: panel.editingId = entry.modelData.id
                    onDeleteRequested: panel.requestDelete(entry.modelData.id)
                    onRenamed: name => {
                        const id = entry.modelData.id
                        if (panel.editingId !== id) return
                        panel.editingId = ""
                        const controller = panel.listController
                        if (controller) Qt.callLater(() => controller.renameTimeline(id, name))
                    }
                    onRenameCancelled: panel.editingId = ""
                }
            }
        }
        // Loading, load failure, no match and no timelines share this place.
        Column {
            anchors.centerIn: parent
            width: parent.width - 2 * Ui.Metrics.xl
            spacing: Ui.Metrics.md
            visible: panel.busy || panel.rows.length === 0
            Ui.BusyIndicator {
                anchors.horizontalCenter: parent.horizontalCenter
                running: panel.busy
                visible: running
                accessibleName: "Loading timelines"
            }
            Ui.Icon {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: !panel.busy
                name: panel.errorMessage ? "error" : search.text ? "search" : "movieOutlined"
                size: Ui.Metrics.iconLg
                tone: panel.errorMessage ? Ui.Text.Error : Ui.Text.Secondary
            }
            Ui.Text {
                objectName: "emptyTitle"
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.WordWrap
                text: panel.busy ? "Loading timelines" : panel.errorMessage ? "Could not load timelines" : search.text ? "No matching timelines" : "No timelines yet"
                role: Ui.Typography.SansBody
            }
            Ui.Text {
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.WordWrap
                visible: text !== ""
                text: panel.busy ? "" : panel.errorMessage || (search.text ? "Try a different search term." : "Create a video timeline to start editing.")
                tone: panel.errorMessage ? Ui.Text.Error : Ui.Text.Secondary
                role: Ui.Typography.SansLabel
            }
            Ui.EditorButton {
                objectName: "emptyAction"
                anchors.horizontalCenter: parent.horizontalCenter
                visible: !panel.busy && (panel.errorMessage !== "" || search.text !== "" || panel.listController !== null)
                text: panel.errorMessage ? "Retry" : search.text ? "Clear search" : "New timeline"
                variant: panel.errorMessage || search.text ? Ui.EditorButton.Default : Ui.EditorButton.Primary
                density: Ui.EditorButton.Compact
                enabled: panel.errorMessage !== "" || search.text !== "" || panel.canCreate
                disabledReason: panel.createReason
                onClicked: {
                    if (panel.errorMessage) {
                        if (panel.listController) panel.listController.refresh()
                    } else if (search.text) {
                        panel.query = ""
                        search.clear()
                        search.forceActiveFocus()
                    } else {
                        panel.createRequested()
                    }
                }
            }
        }
        // Mutation and open failures keep the rows visible and show the server's error.
        Ui.Banner {
            id: listError
            objectName: "timelineListError"
            readonly property string text: panel.errorMessage
            anchors.bottom: parent.bottom
            width: parent.width
            visible: panel.errorMessage !== "" && panel.rows.length > 0
            status: Ui.Status.Error
            message: text
            Accessible.role: Accessible.AlertMessage
        }
        Ui.ContextMenu {
            id: contextMenu
            Ui.MenuItem {
                text: "Rename"
                onTriggered: {
                    const targetId = panel.menuId
                    contextMenu.returnFocusTo = null
                    contextMenu.dismiss()
                    Qt.callLater(() => { panel.editingId = targetId })
                }
            }
            Ui.MenuItem {
                text: "Delete"
                enabled: panel.canDelete
                onTriggered: panel.requestDelete(panel.menuId)
            }
        }
    }
    property bool newProjectOpen: false
    property string newProjectError: ""
    Item {
        id: projectSelector
        width: parent.width
        height: root.controller && (root.controller.projects.length > 0 || root.controller.canCreateProject) ? Ui.Metrics.compact + Ui.Metrics.md * 2 : 0
        visible: height > 0
        Ui.Select {
            objectName: "timelineListProjectSelect"
            anchors.left: parent.left
            anchors.right: createProjectButton.visible ? createProjectButton.left : parent.right
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            anchors.leftMargin: Ui.Metrics.lg
            anchors.rightMargin: createProjectButton.visible ? Ui.Metrics.xs : Ui.Metrics.lg
            anchors.topMargin: Ui.Metrics.md
            anchors.bottomMargin: Ui.Metrics.md
            density: Ui.EditorButton.Compact
            options: root.controller ? root.controller.projects.map(project => ({label: project.name, value: project.id})) : []
            value: root.controller ? root.controller.projectId : ""
            accessibleName: "Project"
            enabled: !!root.controller && !root.controller.busy && root.controller.projects.length > 0
            onValueCommitted: value => { if (root.controller) root.controller.projectId = value }
        }
        ProjectSettingsDialog.TimelineListButton {
            id: createProjectButton
            objectName: "createProjectButton"
            anchors.right: parent.right
            anchors.rightMargin: Ui.Metrics.lg
            anchors.verticalCenter: parent.verticalCenter
            iconName: "createNewFolder"
            accessibleLabel: "New project"
            description: "Create a new project folder"
            visible: !!root.controller && root.controller.canCreateProject
            enabled: !!root.controller && !root.controller.busy && root.controller.canCreateProject
            onClicked: {
                root.newProjectError = ""
                newProjectNameField.text = ""
                root.newProjectOpen = true
            }
        }
        Ui.Separator { anchors.bottom: parent.bottom; width: parent.width }
    }
    Item {
        id: header
        objectName: "panelHeader"
        y: projectSelector.height
        width: parent.width
        height: Ui.Metrics.comfortable
        Ui.PanelHeader {
            anchors.fill: parent
            anchors.leftMargin: Ui.Metrics.lg
            anchors.rightMargin: Ui.Metrics.lg
            text: "Timelines"
            // New music project (docs/MUSIC-MODE.md section 15, UI-1).
            ProjectSettingsDialog.TimelineListButton {
                id: createMusic
                objectName: "createMusicProject"
                iconName: "piano"
                accessibleLabel: "New music project"
                description: "A timeline with a bar ruler, four role tracks and the music panel"
                enabled: root.canCreate
                disabledReason: root.createReason
                onClicked: { musicDialog.returnFocusTo = createMusic; musicDialog.open() }
            }
            ProjectSettingsDialog.TimelineListButton {
                objectName: "createTimeline"
                iconName: "add"
                accessibleLabel: "New timeline"
                enabled: root.canCreate
                disabledReason: root.createReason
                onClicked: root.createTimeline()
            }
        }
        Ui.Separator { anchors.bottom: parent.bottom; width: parent.width }
    }
    DocumentListPanel {
        id: documentListPanel
        x: Ui.Metrics.lg
        y: header.y + header.height
        width: parent.width - 2 * Ui.Metrics.lg
        height: parent.height - y - Ui.Metrics.md
        documents: root.documents
        listController: root.controller
        activeId: root.activeTimelineId
        dismissOnEscape: root.dismissOnEscape
        canCreate: root.canCreate
        createReason: root.createReason
        onDismissRequested: root.dismissRequested()
        onCreateRequested: root.createTimeline()
    }
    NewMusicProjectDialog {
        id: musicDialog
        busy: root.controller ? root.controller.busy : false
        projects: root.controller ? root.controller.projects : []
        currentProjectId: root.controller ? root.controller.projectId : ""
        onCreateRequested: settings => {
            if (!root.controller) return
            const created = root.controller.createMusicTimeline(settings)
            if (created.id) {
                musicDialog.close()
                root.controller.openTimeline(created.id)
            } else {
                musicDialog.error = root.controller.error
            }
        }
    }
    ProjectSettingsDialog.TimelineListDialog {
        id: newProjectDialog
        objectName: "newProjectDialog"
        title: "New project"
        returnFocusTo: createProjectButton
        confirmText: "Create"
        confirmEnabled: newProjectNameField.text.trim() !== ""
        visible: root.newProjectOpen
        busy: root.controller ? root.controller.busy : false
        onConfirmed: {
            if (!root.controller) return
            const createdId = root.controller.createProject(newProjectNameField.text)
            if (createdId !== "") {
                root.newProjectOpen = false
                root.newProjectError = ""
            } else {
                root.newProjectError = root.controller.error || "Could not create the project."
            }
        }
        onCancelled: {
            root.newProjectOpen = false
            root.newProjectError = ""
        }
        content: Column {
            width: parent ? parent.width : 0
            spacing: Ui.Metrics.sm
            Ui.TextField {
                id: newProjectNameField
                objectName: "newProjectNameField"
                width: parent.width
                placeholderText: "Project name"
                accessibleName: "Project name"
                density: Ui.EditorButton.Compact
                onVisibleChanged: { if (visible) forceActiveFocus() }
                Keys.onReturnPressed: { if (root.newProjectOpen && text.trim() !== "") newProjectDialog.confirmed() }
                Keys.onEnterPressed: { if (root.newProjectOpen && text.trim() !== "") newProjectDialog.confirmed() }
            }
            Ui.Text {
                width: parent.width
                visible: root.newProjectError !== ""
                text: root.newProjectError
                tone: Ui.Text.Error
                role: Ui.Typography.SansCaption
                wrapMode: Text.WordWrap
            }
        }
    }
    ProjectSettingsDialog.TimelineListDialog {
        title: "Delete timeline"
        returnFocusTo: documentListPanel
        confirmText: "Delete"
        destructive: true
        visible: !!root.controller && !!root.controller.deleteTarget.id
        busy: root.controller ? root.controller.busy : false
        onConfirmed: { if (root.controller) root.controller.confirmDelete() }
        onCancelled: { if (root.controller) root.controller.cancelDelete() }
        content: Ui.Text {
            width: parent.width
            wrapMode: Text.WordWrap
            text: 'Delete "' + (root.controller ? root.controller.deleteTarget.name || "Untitled video" : "") + '"? This cannot be undone.'
            role: Ui.Typography.SansBody
        }
    }
}
