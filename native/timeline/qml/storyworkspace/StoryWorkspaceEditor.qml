import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.Storyboard
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "storyWorkspaceEditor"
    required property var controller
    required property var workspace
    property string kind: "scripts"
    property string fixedKind: ""
    property var mediaBrowser: null
    property QtObject entitySource: null
    // A TimelineFileDrop, or null when the host resolves no dropped files.
    property QtObject fileDrop: null
    // Lists documents for the link dialog without replacing the open document.
    property var picker: null
    readonly property bool linkedMode: fixedKind !== ""
    property bool unlinked: false
    property var steps: []
    property string selectedShotId: ""
    property string returnId: ""
    property string returnKind: ""
    property var voiceQueue: []
    property bool voiceNext: false
    property string voicingLineId: ""
    readonly property var voiceTargets: controller.scriptRows.filter(row => row.kind === "line" && row.hasVoice && row.status !== "voiced" && (row.text || "").trim() !== "" && !row.draftDirty)
    function voiceLine(lineId) {
        voicingLineId = lineId
        voicing.voice(controller.result, lineId)
    }
    function voiceAll() {
        voiceQueue = voiceTargets.map(row => row.id)
        voiceQueued()
    }
    function voiceQueued() {
        if (voiceQueue.length === 0) { voicingLineId = ""; return }
        const next = voiceQueue[0]
        voiceQueue = voiceQueue.slice(1)
        voiceLine(next)
    }
    property string playingTakeId: ""
    function playTake(take) {
        if (playingTakeId === take.id && takePlayer.ready) { takePlayer.togglePlay(); return }
        takePlayer.close()
        playingTakeId = take.id
        takePlayer.preview(take.assetId, "audio", take.durationMs || 0)
    }
    function seconds(ms) { return ms > 0 ? (ms / 1000).toFixed(1) + " s" : "" }
    function duration(ms) {
        if (ms < 60000) return seconds(ms)
        const total = Math.round(ms / 1000)
        return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0")
    }
    // Line, section and speaker edits save the script at once. Text stays a line draft until Save line.
    readonly property bool linesEditable: !controller.busy && !workspace.dirty && !lineEdits.saving
    // The line that takes focus once the save that creates or keeps it finishes.
    property string focusLineId: ""
    property bool focusAtEnd: false
    // The pauses the line menu offers, in milliseconds.
    readonly property list<int> pauseChoices: [0, 500, 1000, 2000]
    function pauseLabel(ms) { return ms === 0 ? "No pause after" : "Pause " + ms / 1000 + " s after" }
    function neighbourLine(lineId, step) { return controller.neighbourScriptLine(lineId, step) }
    function focusLine(lineId, atEnd) {
        for (let index = 0; index < scriptLines.count; ++index) {
            const item = scriptLines.itemAt(index)
            if (item && item.lineId === lineId && !item.isSection) { item.focusText(atEnd); return true }
        }
        return false
    }
    function focusAfterSave(lineId, atEnd) {
        if (lineId === "") return
        focusLineId = lineId
        focusAtEnd = atEnd
    }
    function applyPendingFocus() {
        if (focusLineId === "" || controller.busy) return
        const lineId = focusLineId
        focusLineId = ""
        focusLine(lineId, focusAtEnd)
    }
    function removeLine(lineId) {
        const next = neighbourLine(lineId, 1) || neighbourLine(lineId, -1)
        if (lineEdits.removeLine(lineId)) focusAfterSave(next, false)
    }
    function splitLine(row, field) {
        const start = Math.min(field.selectionStart, field.selectionEnd)
        const end = Math.max(field.selectionStart, field.selectionEnd)
        focusAfterSave(lineEdits.splitLine(row.id, field.text.slice(0, start), field.text.slice(end)), false)
    }
    function moveLine(lineId, step) { if (lineEdits.moveLine(lineId, step)) focusAfterSave(lineId, true) }
    function appendLine() {
        const sections = document.sections || []
        focusAfterSave(sections.length > 0 ? lineEdits.appendLineToSection(sections[sections.length - 1].id) : lineEdits.addSection(""), false)
    }
    // Enter splits the line at the caret and Shift+Enter keeps a newline. Backspace
    // removes an empty line without takes. Up and Down at the text edge move to the
    // next line, Alt+Up and Alt+Down move the line, and Ctrl+Enter voices it.
    function lineKey(event, row, field, lineDirty) {
        if (field.inputMethodComposing || !panel.linesEditable) return
        const enter = event.key === Qt.Key_Return || event.key === Qt.Key_Enter
        const command = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
        if (enter && command) {
            event.accepted = true
            if (lineDirty) lineEdits.saveLine(row.id)
            else if (row.hasVoice && field.text.trim() !== "" && !voicing.busy) voiceLine(row.id)
        } else if (enter && !(event.modifiers & Qt.ShiftModifier)) {
            event.accepted = true
            splitLine(row, field)
        } else if (event.key === Qt.Key_Backspace && field.text === "" && (row.takes || []).length === 0) {
            event.accepted = true
            const previous = neighbourLine(row.id, -1)
            if (lineEdits.removeLine(row.id)) focusAfterSave(previous, true)
        } else if ((event.key === Qt.Key_Up || event.key === Qt.Key_Down) && (event.modifiers & Qt.AltModifier)) {
            event.accepted = true
            moveLine(row.id, event.key === Qt.Key_Up ? -1 : 1)
        } else if (event.key === Qt.Key_Up && field.cursorPosition === 0 && field.selectedText === "") {
            const previous = neighbourLine(row.id, -1)
            if (previous !== "") { event.accepted = true; focusLine(previous, true) }
        } else if (event.key === Qt.Key_Down && field.cursorPosition === field.length && field.selectedText === "") {
            const next = neighbourLine(row.id, 1)
            if (next !== "") { event.accepted = true; focusLine(next, false) }
        }
    }
    function openLineMenu(row, anchor) {
        const pause = row.pauseAfterMs || 0
        lineMenu.lineId = row.id
        lineMenu.entries = [
            {id: "insertAbove", label: "Insert line above", icon: "insertAbove"},
            {id: "insertBelow", label: "Insert line below", icon: "insertBelow"},
            {id: "duplicate", label: "Duplicate line", icon: "duplicate"},
            {separator: true},
            {id: "moveUp", label: "Move up", icon: "arrowUpward", shortcut: "Alt+Up", enabled: lineEdits.canMoveLine(row.id, -1)},
            {id: "moveDown", label: "Move down", icon: "arrowDownward", shortcut: "Alt+Down", enabled: lineEdits.canMoveLine(row.id, 1)},
            {separator: true}
        ].concat(pauseChoices.map(ms => ({id: "pause" + ms, label: pauseLabel(ms), checked: pause === ms})), [
            {separator: true},
            {id: "delete", label: "Delete line", icon: "deleteOutline", destructive: true}
        ])
        lineMenu.openAt(anchor)
    }
    function lineMenuAction(action) {
        const lineId = lineMenu.lineId
        if (action === "insertAbove" || action === "insertBelow") focusAfterSave(lineEdits.insertLine(lineId, action === "insertAbove"), false)
        else if (action === "duplicate") focusAfterSave(lineEdits.duplicateLine(lineId), true)
        else if (action === "moveUp" || action === "moveDown") moveLine(lineId, action === "moveUp" ? -1 : 1)
        else if (action === "delete") removeLine(lineId)
        else if (action.startsWith("pause")) {
            const ms = Number(action.slice(5))
            lineEdits.updateLine(lineId, {pauseAfterMs: ms > 0 ? ms : null})
        }
    }
    function openSectionMenu(sectionId, anchor) {
        sectionMenu.sectionId = sectionId
        sectionMenu.entries = [
            {id: "addLine", label: "Add line to section", icon: "add"},
            {separator: true},
            {id: "delete", label: "Delete section and its lines", icon: "deleteOutline", destructive: true}
        ]
        sectionMenu.openAt(anchor)
    }
    readonly property var resource: {
        void workspace.resourceRevision
        return workspace.activeResourceJson()
    }
    readonly property bool hasDocument: !!workspace.resourceId && !(linkedMode && unlinked)
    readonly property var document: hasDocument ? resource.document || ({}) : ({})
    readonly property bool showingList: controller.result !== null && controller.result !== undefined && typeof controller.result.length === "number"
    readonly property var resourceList: {
        if (!showingList) return []
        const needle = documentSearch.text.trim().toLowerCase()
        const rows = Array.from(controller.result).filter(row => !needle || (row.name || "").toLowerCase().includes(needle))
        rows.sort((a, b) => (Date.parse(b.updatedAt || "") || 0) - (Date.parse(a.updatedAt || "") || 0))
        let previous = ""
        return rows.map(row => {
            const group = panel.dateGroup(row.updatedAt)
            const result = Object.assign({}, row, {dateGroup: group, showGroup: group !== previous})
            previous = group
            return result
        })
    }
    readonly property var scriptStats: {
        controller.scriptDraftRevision
        let lines = 0, words = 0, voicedMs = 0
        for (const row of controller.scriptRows) {
            if (row.kind !== "line") continue
            ++lines
            const text = (row.text || "").trim()
            if (text) words += text.split(/\s+/).length
            if (row.currentTakeMs > 0) voicedMs += row.currentTakeMs + (row.pauseAfterMs || 0)
        }
        return {lines, words, voicedMs}
    }
    readonly property string scriptSummary: scriptStats.lines + (scriptStats.lines === 1 ? " line · " : " lines · ") + scriptStats.words + (scriptStats.words === 1 ? " word" : " words")
        + (scriptStats.voicedMs > 0 ? " · " + duration(scriptStats.voicedMs) + " voiced" : "")
    readonly property string documentKind: document.shots !== undefined ? "storyboards" : "scripts"
    readonly property bool showsBoard: hasDocument && documentKind === "storyboards" && kind !== "entities"
    signal linkedResourceRequested(string kind, string id)
    clip: true

    function browse(nextKind) {
        kind = nextKind
        documentSearch.clear()
        selectedShotId = ""
        controller.listContextResources(kind, linked.checked)
    }
    // Each step either starts a server call or returns false to stop the sequence.
    function run(list) { steps = list; advance() }
    function advance() {
        while (steps.length > 0 && !controller.busy) {
            const next = steps[0]
            steps = steps.slice(1)
            if (next() === false) steps = []
        }
    }
    function newest(rows) {
        return Array.from(rows || []).sort((a, b) => (Date.parse(b.updatedAt || "") || 0) - (Date.parse(a.updatedAt || "") || 0))
    }
    function loadLinked() {
        if (fixedKind === "storyboards") {
            const board = workspace.linkedResources.find(row => row.kind === "storyboards")
            if (board) openResource(board.id, "storyboards")
            else unlinked = true
            return
        }
        run([() => controller.listContextResources("scripts", true), () => {
            const rows = showingList ? newest(controller.result) : []
            if (rows.length === 0) { unlinked = true; return false }
            openResource(rows[0].id, "scripts")
        }])
    }
    function linkDocument(id) {
        if (fixedKind === "storyboards") { openResource(id, "storyboards"); return }
        const previous = hasDocument ? workspace.resourceId : ""
        const list = []
        if (previous && previous !== id) list.push(() => controller.linkScript(previous, false))
        list.push(() => controller.linkScript(id, true), () => openResource(id, "scripts"))
        run(list)
    }
    function unlinkDocument() {
        if (!hasDocument) return
        const id = workspace.resourceId
        run([() => controller.linkScript(id, false), () => { unlinked = true }])
    }
    function createLinkedDocument() {
        const previous = hasDocument ? workspace.resourceId : ""
        const list = []
        if (previous) list.push(() => controller.linkScript(previous, false))
        list.push(() => controller.createLinkedScript(), () => loadLinked())
        run(list)
    }
    function choose() {
        linkDialog.currentId = hasDocument ? workspace.resourceId : ""
        linkDialog.open()
    }
    function openResource(id, nextKind) {
        if (fixedKind !== "" && nextKind !== fixedKind && nextKind !== "entities") {
            linkedResourceRequested(nextKind, id)
            return
        }
        unlinked = false
        kind = nextKind
        selectedShotId = ""
        if (kind === "scripts") controller.openScript(id)
        else controller.openStoryboard(id)
    }
    function entityName(id, index) {
        for (const speaker of document.cast || []) {
            if (speaker.entityId === id && speaker.name) return speaker.name
        }
        return "Reference " + (index + 1)
    }
    function openEntityInEditor(id) {
        if (!id) return
        const host = Context.editorFor(panel)
        if (host && typeof host.openEntityEditor === "function") {
            host.openEntityEditor(id, true)
            return
        }
        panel.returnId = panel.workspace.resourceId
        panel.returnKind = panel.documentKind
        panel.kind = "entities"
        panel.controller.openEntity(id)
    }
    function openEntitiesPanelForCreate() {
        const host = Context.editorFor(panel)
        if (host && host.dockCanvas) {
            host.dockCanvas.revealPanel("entities")
            const entPanel = Context.itemNamed(host, "timelineEntitiesPanel")
            if (entPanel && typeof entPanel.startCreate === "function") {
                entPanel.startCreate()
            }
        }
    }
    function placeShotAtPlayhead(shotId) {
        if (!shotId || !panel.controller || !panel.controller.result) return false
        const host = Context.editorFor(panel)
        const startMs = host && host.clock ? Number(host.clock.time) || 0 : 0
        return shotPlacer.placeShot(panel.controller.result, shotId, startMs)
    }

    function dateGroup(value) {
        const date = new Date(value || "")
        if (!Number.isFinite(date.getTime())) return ""
        const now = new Date()
        if (date.toDateString() === now.toDateString()) return "Today"
        const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
        if (date.toDateString() === yesterday.toDateString()) return "Yesterday"
        return now - date < 7 * 24 * 60 * 60 * 1000 ? "Previous 7 days" : "Earlier"
    }

    component DocumentGlyph: Ui.Icon {
        property bool board: false
        name: board ? "layers" : "subtitles"
        size: Ui.Metrics.iconSm
        tone: board ? Ui.Text.Info : Ui.Text.Warning
    }

    component WorkspaceButton: Ui.EditorButton {
        property bool primary: false
        property bool leftAligned: false
        property bool quiet: false
        variant: primary ? Ui.EditorButton.Primary : quiet ? Ui.EditorButton.Flat : Ui.EditorButton.Default
        contentAlignment: leftAligned ? Qt.AlignLeft : Qt.AlignHCenter
    }
    component WorkspaceLabel: Ui.Text {
        role: Ui.Typography.SansLabel
        tone: Ui.Text.Secondary
        wrapMode: Text.WordWrap
    }
    component WorkspaceField: Ui.TextField { selectByMouse: true }
    component WorkspaceArea: Ui.TextArea {
        property bool quiet: false
        variant: quiet ? Ui.TextArea.Quiet : Ui.TextArea.Field
        selectByMouse: true
    }
    component WorkspaceCheckBox: Ui.Toggle {}

    Connections {
        target: panel.controller
        function onChanged() {
            if (!panel.controller.busy && panel.steps.length > 0) Qt.callLater(panel.advance)
            if (!panel.controller.busy && panel.voiceNext) { panel.voiceNext = false; Qt.callLater(panel.voiceQueued) }
            if (!panel.controller.busy && panel.focusLineId !== "") Qt.callLater(panel.applyPendingFocus)
        }
    }
    ScriptLineEditor {
        id: lineEdits
        objectName: "scriptLineEdits"
        controller: panel.controller
    }
    Ui.ContextMenu {
        id: lineMenu
        objectName: "workspaceLineMenu"
        property string lineId: ""
        onEntryTriggered: action => panel.lineMenuAction(action)
    }
    Ui.ContextMenu {
        id: sectionMenu
        objectName: "workspaceSectionMenu"
        property string sectionId: ""
        onEntryTriggered: action => {
            if (action === "addLine") panel.focusAfterSave(lineEdits.appendLineToSection(sectionId), false)
            else if (action === "delete") lineEdits.removeSection(sectionId)
        }
    }
    CandidatePreview {
        id: takePlayer
        objectName: "workspaceTakePlayer"
        timeline: panel.controller.timeline
        audioMode: "system"
        onReadyChanged: if (ready && panel.playingTakeId !== "" && !previewClock.playing) togglePlay()
    }
    FrameAnimation {
        running: takePlayer.previewClock.playing
        onTriggered: {
            takePlayer.previewClock.tick()
            if (takePlayer.previewClock.time >= takePlayer.previewClock.durationMs) { takePlayer.close(); panel.playingTakeId = "" }
        }
    }
    Component.onDestruction: takePlayer.close()
    // Voices one line at a time. Each saved take reloads the script before the next line starts.
    ScriptVoicing {
        id: voicing
        timeline: panel.controller.timeline
        onSaved: scriptId => { panel.voiceNext = panel.voiceQueue.length > 0; panel.controller.openScript(scriptId) }
        onStateChanged: if (state === "failed" || state === "cancelled") { panel.voiceQueue = []; panel.voicingLineId = "" }
    }
    LinkDocumentDialog {
        id: linkDialog
        controller: panel.picker
        kind: panel.fixedKind || "scripts"
        onPicked: id => panel.linkDocument(id)
        onCreateRequested: panel.createLinkedDocument()
    }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm
        RowLayout {
            objectName: "workspaceLinkedHeader"
            Layout.fillWidth: true
            visible: panel.linkedMode && panel.hasDocument && panel.kind !== "entities"
            spacing: Ui.Metrics.sm
            DocumentGlyph { board: panel.documentKind === "storyboards" }
            Column {
                Layout.fillWidth: true
                spacing: Ui.Metrics.micro
                Ui.Text {
                    objectName: "workspaceLinkedName"
                    width: parent.width
                    text: workspace.resourceName || (panel.documentKind === "scripts" ? "Untitled script" : "Untitled storyboard")
                    role: Ui.Typography.SansLabel
                    elide: Text.ElideRight
                }
                Ui.Text {
                    width: parent.width
                    text: (document.shots ? document.shots.length + (document.shots.length === 1 ? " shot" : " shots") : panel.scriptSummary) + (workspace.dirty || controller.scriptDirty ? " · Edited" : "")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                }
            }
            Ui.ToolbarIconButton {
                objectName: "workspaceChangeLink"
                iconName: panel.fixedKind === "scripts" ? "link" : "swapHoriz"
                accessibleName: panel.fixedKind === "scripts" ? "Link a different script" : "Choose a different storyboard"
                description: accessibleName
                enabled: !controller.busy && !!panel.picker
                onClicked: panel.choose()
            }
            Ui.ToolbarIconButton {
                objectName: "workspaceUnlink"
                visible: panel.fixedKind === "scripts"
                iconName: "linkOff"
                accessibleName: "Unlink script"
                description: accessibleName
                enabled: !controller.busy && !controller.scriptDirty
                onClicked: panel.unlinkDocument()
            }
        }
        Ui.Separator { Layout.fillWidth: true; visible: panel.linkedMode && panel.hasDocument && panel.kind !== "entities" }
        Item {
            objectName: "workspaceLinkEmpty"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: panel.linkedMode && !panel.hasDocument && !controller.busy && panel.steps.length === 0
            Column {
                anchors.centerIn: parent
                width: Math.min(parent.width - 2 * Ui.Metrics.lg, Ui.Metrics.dialogCompactWidth)
                spacing: Ui.Metrics.md
                Ui.Icon {
                    anchors.horizontalCenter: parent.horizontalCenter
                    name: panel.fixedKind === "scripts" ? "subtitles" : "gridGoldenratio"
                    size: Ui.Metrics.iconLg
                    tone: Ui.Text.Secondary
                }
                Ui.Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    text: panel.fixedKind === "scripts" ? "No script linked" : "No storyboard chosen"
                    role: Ui.Typography.SansLabel
                }
                Ui.Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.WordWrap
                    text: controller.offline ? "Connect to a server to link documents."
                        : panel.fixedKind === "scripts" ? "Link a script to edit its lines beside the cut."
                        : "Choose a storyboard to see its shots beside the cut."
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                }
                Row {
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: Ui.Metrics.sm
                    visible: !controller.offline
                    Ui.EditorButton {
                        objectName: "workspaceLinkButton"
                        text: panel.fixedKind === "scripts" ? "Link script…" : "Choose storyboard…"
                        iconName: panel.fixedKind === "scripts" ? "link" : ""
                        variant: Ui.EditorButton.Primary
                        enabled: !!panel.picker
                        onClicked: panel.choose()
                    }
                    Ui.EditorButton {
                        visible: panel.fixedKind === "scripts"
                        text: "New script"
                        iconName: "add"
                        onClicked: panel.createLinkedDocument()
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            visible: !panel.linkedMode
            spacing: Ui.Metrics.sm
            Ui.Select {
                id: documentSelector
                objectName: "workspaceDocumentKind"
                visible: panel.fixedKind === ""
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                options: [{label: "Scripts", value: "scripts"}, {label: "Storyboards", value: "storyboards"}]
                value: panel.kind === "storyboards" || (panel.kind === "entities" && panel.returnKind === "storyboards") ? "storyboards" : "scripts"
                accessibleName: "Document type"
                enabled: !controller.busy
                onValueCommitted: next => panel.browse(next)
            }
            Ui.Text {
                objectName: "workspaceTitle"
                visible: panel.fixedKind !== ""
                Layout.fillWidth: true
                role: Ui.Typography.SansLabel
                text: panel.fixedKind === "storyboards" ? qsTr("Storyboards") : qsTr("Scripts")
            }
            WorkspaceButton { text: "Refresh"; enabled: !controller.busy; onClicked: panel.browse(panel.kind === "entities" ? panel.returnKind : panel.kind) }
        }
        WorkspaceField {
            id: documentSearch
            objectName: "workspaceSearch"
            Layout.fillWidth: true
            visible: !workspace.resourceId && !panel.linkedMode
            placeholderText: panel.kind === "storyboards" ? "Search storyboards" : "Search scripts"
            Accessible.name: placeholderText
        }
        WorkspaceCheckBox {
            id: linked
            text: "Linked to this timeline only"
            visible: panel.kind === "scripts" && !panel.linkedMode
            checked: false
            enabled: !controller.busy
            onToggled: panel.browse("scripts")
        }
        WorkspaceLabel {
            Layout.fillWidth: true
            text: workspace.error || controller.error
            // With no server, the list message already explains the state.
            visible: text !== "" && !(panel.linkedMode && controller.offline) && !(controller.offline && !workspace.error && !workspace.resourceId)
            tone: Ui.Text.Error
            Accessible.role: Accessible.AlertMessage
        }
        WorkspaceLabel { visible: controller.busy && !panel.hasDocument; text: "Loading documents…" }
        ColumnLayout {
            Layout.fillWidth: true
            visible: panel.hasDocument && !panel.linkedMode
            spacing: Ui.Metrics.sm
            RowLayout {
                Layout.fillWidth: true
                DocumentGlyph { board: panel.documentKind === "storyboards"; visible: panel.kind !== "entities" }
                WorkspaceLabel {
                    Layout.fillWidth: true
                    text: workspace.resourceName || (resource.metadata || {}).nodetool_entity?.name || (panel.documentKind === "scripts" ? "Untitled script" : "Untitled storyboard")
                    tone: Ui.Text.Primary
                    role: Ui.Typography.SansBody

                }
                WorkspaceLabel { text: workspace.dirty || controller.scriptDirty ? "Edited" : "Saved"; role: Ui.Typography.SansCaption; tone: workspace.dirty || controller.scriptDirty ? Ui.Text.Warning : Ui.Text.Secondary }
            }
            WorkspaceLabel {
                text: document.shots ? document.shots.length + (document.shots.length === 1 ? " shot" : " shots") : panel.scriptSummary
                visible: panel.kind !== "entities"
                role: Ui.Typography.SansCaption
            }
            Ui.Separator { Layout.fillWidth: true }
        }
        RowLayout {
            objectName: "workspaceScriptToolbar"
            Layout.fillWidth: true
            visible: panel.hasDocument && !!document.sections && panel.kind === "scripts"
            spacing: Ui.Metrics.xs
            Ui.ToolbarIconButton {
                objectName: "workspaceScriptUndo"
                iconName: "undo"
                text: "Undo script edit"
                description: text
                enabled: lineEdits.canUndo && panel.linesEditable && !controller.scriptDirty
                disabledReason: lineEdits.canUndo && controller.scriptDirty ? "Save or discard the line drafts first." : ""
                onClicked: lineEdits.undo()
            }
            Ui.ToolbarIconButton {
                objectName: "workspaceScriptRedo"
                iconName: "redo"
                text: "Redo script edit"
                description: text
                enabled: lineEdits.canRedo && panel.linesEditable && !controller.scriptDirty
                disabledReason: lineEdits.canRedo && controller.scriptDirty ? "Save or discard the line drafts first." : ""
                onClicked: lineEdits.redo()
            }
            Ui.Text {
                Layout.fillWidth: true
                text: lineEdits.saving ? "Saving…" : ""
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            WorkspaceButton {
                objectName: "workspaceAddSection"
                quiet: true
                iconName: "playlistAdd"
                text: "Add section"
                enabled: panel.linesEditable
                onClicked: panel.focusAfterSave(lineEdits.addSection("New section"), false)
            }
        }
        WorkspaceLabel {
            Layout.fillWidth: true
            visible: lineEdits.error !== "" && panel.hasDocument
            text: lineEdits.error
            tone: Ui.Text.Warning
        }
        Connections {
            target: panel.fileDrop
            function onStateChanged() {
                if (panel.fileDrop && panel.fileDrop.error !== "") {
                    storyboardBoard.dropError = panel.fileDrop.error
                    panel.fileDrop.clearError()
                }
            }
            function onResolved(shotId, kind, assetId, uri) {
                if (panel.workspace.assignShotMedia(shotId, kind, assetId, uri)) {
                    panel.workspace.save()
                    if (panel.mediaBrowser) panel.mediaBrowser.requestThumbnail(assetId)
                } else if (panel.workspace.error !== "") {
                    storyboardBoard.dropError = panel.workspace.error
                }
            }
        }
        StoryboardBoard {
            id: storyboardBoard
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: panel.showsBoard
            workspace: panel.workspace
            controller: panel.controller
            renders: shotRenders
            mediaBrowser: panel.mediaBrowser
            entitySource: panel.entitySource
            clipPlayer: shotClipPlayer
            placeable: !!panel.controller.timeline
            resolvesDroppedFiles: !!panel.fileDrop
            onDroppedFileResolveRequested: (shotId, kind, dragText, urls) => panel.fileDrop.resolveFile(shotId, dragText, urls, panel.controller.timeline ? panel.controller.timeline.projectId : "")
            onEditShotRequested: id => panel.selectedShotId = id
            onEntityRequested: id => panel.openEntityInEditor(id)
            onCreateEntityRequested: panel.openEntitiesPanelForCreate()
            onScriptRequested: id => panel.openResource(id, "scripts")
            onPlaceShotRequested: shotId => panel.placeShotAtPlayhead(shotId)
        }
        ScrollView {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: (!panel.linkedMode || panel.hasDocument) && !panel.showsBoard
            clip: true
            rightPadding: Ui.Metrics.md
            contentWidth: Math.max(0, width - rightPadding)
            ScrollBar.vertical: Ui.ScrollBar {}
            Column {
                width: scroll.contentWidth
                spacing: Ui.Metrics.md
                Column {
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    visible: !workspace.resourceId && !panel.linkedMode
                    WorkspaceLabel {
                        width: parent.width
                        objectName: "workspaceListMessage"
                        visible: !controller.busy && panel.resourceList.length === 0
                        text: documentSearch.text.trim() ? "No matching " + panel.kind + ". Try a different search." : panel.showingList ? "No " + panel.kind + " in this context." : "Open a server timeline to load " + panel.kind + "."
                    }
                    WorkspaceButton {
                        text: "New script"
                        visible: panel.kind === "scripts"
                        enabled: !controller.busy
                        onClicked: controller.createLinkedScript()
                    }
                }
                Repeater {
                    model: panel.linkedMode ? [] : panel.resourceList
                    delegate: Column {
                        required property var modelData
                        width: parent.width
                        spacing: Ui.Metrics.xs
                        WorkspaceLabel {
                            width: parent.width
                            visible: modelData.showGroup && modelData.dateGroup !== ""
                            text: modelData.dateGroup.toUpperCase()
                            role: Ui.Typography.SansCaption
                        }
                        WorkspaceButton {
                            id: documentRow
                            width: parent.width
                            objectName: "workspaceResource_" + modelData.id
                            text: modelData.name || "Untitled document"
                            leftAligned: true
                            quiet: true
                            enabled: !controller.busy
                            onClicked: panel.openResource(modelData.id, panel.kind)
                            iconName: panel.kind === "storyboards" ? "layers" : "subtitles"
                        }
                    }
                }
                Column {
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    visible: panel.hasDocument && (!panel.linkedMode || panel.kind === "entities")
                    WorkspaceButton {
                        objectName: "workspaceBackToDocument"
                        text: panel.kind === "entities" ? "Back to document" : "All " + panel.documentKind
                        enabled: !controller.busy
                        onClicked: {
                            if (panel.kind === "entities" && panel.returnId !== "") panel.openResource(panel.returnId, panel.returnKind)
                            else panel.browse(panel.documentKind)
                        }
                    }
                }
                Repeater {
                    model: panel.linkedMode ? [] : workspace.linkedResources
                    delegate: WorkspaceButton {
                        required property var modelData
                        width: parent.width
                        text: "Open linked " + (modelData.kind === "scripts" ? "script" : "storyboard")
                        enabled: !controller.busy
                        onClicked: panel.openResource(modelData.id, modelData.kind)
                    }
                }
                WorkspaceButton { text: "Open linked script"; visible: !panel.linkedMode && !!workspace.linkedScriptId; enabled: !controller.busy; onClicked: panel.openResource(workspace.linkedScriptId, "scripts") }
                WorkspaceButton { text: "Open linked storyboard"; visible: !panel.linkedMode && !!resource.storyboardId; enabled: !controller.busy; onClicked: panel.openResource(resource.storyboardId, "storyboards") }
                Flow {
                    objectName: "workspaceScriptVoiceBar"
                    width: parent.width
                    visible: !!document.sections
                    spacing: Ui.Metrics.sm
                    WorkspaceButton {
                        objectName: "workspaceVoiceAll"
                        primary: true
                        text: voicing.busy && panel.voiceQueue.length > 0 ? "Voicing… " + panel.voiceQueue.length + " left" : "Voice all (" + panel.voiceTargets.length + ")"
                        enabled: !controller.busy && !voicing.busy && panel.voiceTargets.length > 0 && !workspace.dirty
                        onClicked: panel.voiceAll()
                    }
                    WorkspaceButton {
                        text: "Stop"
                        visible: voicing.busy
                        onClicked: { panel.voiceQueue = []; voicing.cancel() }
                    }
                    WorkspaceButton {
                        objectName: "workspaceAddToTimeline"
                        readonly property bool linked: { controller.result; return controller.scriptOnTimeline() }
                        text: linked ? "Clips on this timeline" : "Add voice clips to timeline"
                        enabled: !linked && !controller.busy && !workspace.dirty
                        onClicked: controller.linkScript(workspace.resourceId, true)
                    }
                }
                WorkspaceLabel {
                    width: parent.width
                    visible: voicing.error !== ""
                    text: voicing.error
                    tone: Ui.Text.Error
                }
                Column {
                    id: speakersSection
                    objectName: "workspaceSpeakers"
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    visible: panel.hasDocument && document.cast !== undefined
                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.sm
                        WorkspaceLabel { Layout.fillWidth: true; text: "SPEAKERS"; role: Ui.Typography.SansCaption }
                        WorkspaceButton {
                            objectName: "workspaceAddSpeaker"
                            quiet: true
                            iconName: "add"
                            text: "Add speaker"
                            enabled: panel.linesEditable
                            onClicked: lineEdits.addSpeaker("")
                        }
                    }
                    WorkspaceLabel { width: parent.width; visible: (document.cast || []).length === 0; text: "Add a speaker to the script to give it a voice."; tone: Ui.Text.Secondary; wrapMode: Text.Wrap }
                    Repeater {
                        model: document.cast || []
                        delegate: Ui.Surface {
                            id: castMember
                            required property var modelData
                            width: parent.width
                            variant: Ui.Surface.Panel
                            implicitHeight: castColumn.implicitHeight + 2 * Ui.Metrics.md
                            Column {
                                id: castColumn
                                x: Ui.Metrics.md
                                y: Ui.Metrics.md
                                width: parent.width - 2 * Ui.Metrics.md
                                spacing: Ui.Metrics.sm
                                RowLayout {
                                    width: parent.width
                                    spacing: Ui.Metrics.sm
                                    WorkspaceField { Layout.fillWidth: true; value: castMember.modelData.name || ""; placeholderText: "Speaker name"; Accessible.name: "Speaker name"; enabled: !controller.busy && !controller.scriptDirty; onTextEdited: workspace.patchSpeaker(castMember.modelData.id, "name", text) }
                                    Ui.ToolbarIconButton {
                                        objectName: "workspaceRemoveSpeaker_" + castMember.modelData.id
                                        iconName: "deleteOutline"
                                        text: "Remove speaker"
                                        description: "Remove the speaker and unassign its lines"
                                        enabled: panel.linesEditable
                                        onClicked: lineEdits.removeSpeaker(castMember.modelData.id)
                                    }
                                }
                                WorkspaceLabel { text: "Voice"; role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary }
                                Loader {
                                    width: parent.width
                                    source: "ScriptVoicePicker.qml"
                                    onLoaded: {
                                        item.binding = Qt.binding(() => castMember.modelData.voice || null)
                                        item.editable = Qt.binding(() => !controller.busy && !controller.scriptDirty)
                                        item.changed.connect(binding => workspace.patchSpeaker(castMember.modelData.id, "voice", binding))
                                    }
                                }
                            }
                        }
                    }
                }
                Repeater {
                    id: scriptLines
                    model: document.sections ? controller.scriptRows : []
                    delegate: Item {
                        id: line
                        required property var modelData
                        readonly property bool isSection: modelData.kind === "section"
                        readonly property string lineId: modelData.id || ""
                        readonly property bool lineDirty: { controller.scriptDraftRevision; return controller.hasScriptLineDraft(modelData.scriptId || "", modelData.id || "") }
                        // Row actions stay out of the reading flow until the row is hovered or holds focus.
                        readonly property bool rowActive: lineHover.hovered || lineText.activeFocus || deleteLine.activeFocus || lineMenuButton.activeFocus
                        function focusText(atEnd) {
                            lineText.forceActiveFocus()
                            lineText.cursorPosition = atEnd ? lineText.length : 0
                        }
                        width: parent.width
                        height: lineContent.implicitHeight + (isSection ? Ui.Metrics.sm : 2 * Ui.Metrics.lg)
                        HoverHandler { id: lineHover }
                        Ui.Surface { anchors.fill: parent; visible: !line.isSection }
                        Column {
                            id: lineContent
                            x: line.isSection ? 0 : Ui.Metrics.lg
                            y: line.isSection ? 0 : Ui.Metrics.lg
                            width: parent.width - (line.isSection ? 0 : 2 * Ui.Metrics.lg)
                            spacing: Ui.Metrics.sm
                            WorkspaceLabel {
                                width: parent.width
                                // Retained drafts are a local heading, not a section of the script.
                                visible: line.isSection && line.lineId === "retainedDrafts"
                                text: (line.modelData.title || "").toUpperCase()
                                role: Ui.Typography.SansCaption
                            }
                            RowLayout {
                                width: parent.width
                                visible: line.isSection && line.lineId !== "retainedDrafts"
                                spacing: Ui.Metrics.xs
                                WorkspaceArea {
                                    objectName: "workspaceSectionTitle_" + line.lineId
                                    Layout.fillWidth: true
                                    quiet: true
                                    role: Ui.Typography.SansCaption
                                    wrapMode: TextEdit.NoWrap
                                    font.capitalization: Font.AllUppercase
                                    color: Ui.Theme.textSecondary
                                    value: line.modelData.title || ""
                                    placeholderText: "Section title"
                                    Accessible.name: "Section title"
                                    enabled: panel.linesEditable
                                    Keys.onReturnPressed: event => { event.accepted = true; finishEdit() }
                                    Keys.onEnterPressed: event => { event.accepted = true; finishEdit() }
                                    // An empty title would hide the section heading, so it restores the old title.
                                    onValueCommitted: next => { if (next.trim() === "") text = value; else lineEdits.setSectionTitle(line.lineId, next.trim()) }
                                }
                                Ui.ToolbarIconButton {
                                    id: sectionMenuButton
                                    objectName: "workspaceSectionMenu_" + line.lineId
                                    iconName: "moreVert"
                                    text: "Section actions"
                                    enabled: panel.linesEditable
                                    onClicked: panel.openSectionMenu(line.lineId, sectionMenuButton)
                                }
                            }
                            RowLayout {
                                width: parent.width
                                visible: !line.isSection
                                spacing: Ui.Metrics.sm
                                WorkspaceArea {
                                    id: lineText
                                    Layout.fillWidth: true
                                    Layout.alignment: Qt.AlignTop
                                    objectName: "workspaceScriptLine_" + line.lineId
                                    quiet: true
                                    role: Ui.Typography.SansBody
                                    enabled: !controller.busy && !workspace.dirty
                                    value: line.modelData.text || ""
                                    placeholderText: "Write a line…"
                                    Accessible.name: "Script line"
                                    Accessible.description: "Enter splits the line. Backspace on an empty line removes it."
                                    onTextEdited: controller.setScriptLineDraft(line.modelData.scriptId, line.lineId, text)
                                    Keys.onPressed: event => { if (!line.modelData.draftOrphan) panel.lineKey(event, line.modelData, lineText, line.lineDirty) }
                                }
                                Ui.ToolbarIconButton {
                                    id: deleteLine
                                    objectName: "workspaceDeleteLine_" + line.lineId
                                    Layout.alignment: Qt.AlignTop
                                    visible: !line.modelData.draftOrphan
                                    opacity: line.rowActive ? 1 : 0
                                    iconName: "deleteOutline"
                                    text: "Delete line"
                                    enabled: line.rowActive && panel.linesEditable
                                    onClicked: panel.removeLine(line.lineId)
                                }
                                Ui.ToolbarIconButton {
                                    id: lineMenuButton
                                    objectName: "workspaceLineMenu_" + line.lineId
                                    Layout.alignment: Qt.AlignTop
                                    visible: !line.modelData.draftOrphan
                                    opacity: line.rowActive ? 1 : 0
                                    iconName: "moreVert"
                                    text: "Line actions"
                                    enabled: line.rowActive && panel.linesEditable
                                    onClicked: panel.openLineMenu(line.modelData, lineMenuButton)
                                }
                            }
                            RowLayout {
                                width: parent.width
                                visible: !line.isSection && !line.modelData.draftOrphan
                                spacing: Ui.Metrics.sm
                                Ui.Select {
                                    objectName: "workspaceLineSpeaker_" + line.lineId
                                    Layout.alignment: Qt.AlignTop
                                    Layout.preferredWidth: Ui.Metrics.comfortable * 4
                                    options: [{label: "No speaker", value: ""}].concat((document.cast || []).map(member => ({label: member.name || "Unnamed", value: member.id})), [{label: "New speaker", value: "__new__"}])
                                    value: line.modelData.speakerId || ""
                                    accessibleName: "Speaker"
                                    enabled: panel.linesEditable
                                    onValueCommitted: next => {
                                        if (next === "__new__") lineEdits.addSpeaker(line.lineId)
                                        else lineEdits.updateLine(line.lineId, {speakerId: next || null})
                                    }
                                }
                                WorkspaceArea {
                                    objectName: "workspaceLineDirection_" + line.lineId
                                    Layout.fillWidth: true
                                    Layout.alignment: Qt.AlignTop
                                    wrapMode: TextEdit.Wrap
                                    value: line.modelData.direction || ""
                                    placeholderText: "Direction, e.g. warm, slow"
                                    Accessible.name: "Delivery direction"
                                    enabled: !controller.busy && !workspace.dirty
                                    onEditingFinished: if (text.trim() !== (line.modelData.direction || "")) lineEdits.updateLine(line.lineId, {direction: text.trim() || null})
                                }
                            }
                            RowLayout {
                                width: parent.width
                                visible: !line.isSection && !line.modelData.draftOrphan
                                spacing: Ui.Metrics.sm
                                readonly property bool active: panel.voicingLineId === line.lineId && voicing.busy
                                WorkspaceLabel {
                                    Layout.fillWidth: true
                                    role: Ui.Typography.SansCaption
                                    text: (parent.active ? "Voicing… " + voicing.state
                                        : !line.modelData.hasVoice ? "Assign a speaker with a voice"
                                        : line.modelData.status === "voiced" ? "Voiced" : line.modelData.status === "stale" ? "Voice outdated" : "Not voiced")
                                        + (line.modelData.pauseAfterMs > 0 ? " · " + panel.seconds(line.modelData.pauseAfterMs) + " pause after" : "")
                                    tone: parent.active ? Ui.Text.Info : line.modelData.status === "voiced" ? Ui.Text.Success : Ui.Text.Warning
                                }
                                WorkspaceButton {
                                    objectName: "workspaceVoiceLine_" + line.lineId
                                    quiet: true
                                    iconName: line.modelData.status === "draft" ? "" : "refresh"
                                    text: line.modelData.status === "draft" ? "Voice" : "Regenerate"
                                    shortcutText: "Ctrl+Enter"
                                    enabled: !!line.modelData.hasVoice && (line.modelData.text || "").trim() !== "" && !line.lineDirty && !voicing.busy && !controller.busy && !workspace.dirty
                                    onClicked: panel.voiceLine(line.lineId)
                                }
                                WorkspaceButton {
                                    text: "Recover"
                                    quiet: true
                                    visible: panel.voicingLineId === line.lineId && voicing.state === "failed" && voicing.error.indexOf("Recover") >= 0
                                    onClicked: voicing.recover(controller.result, line.lineId)
                                }
                            }
                            RowLayout {
                                id: currentTake
                                width: lineContent.width
                                visible: !line.isSection && !line.modelData.draftOrphan && (line.modelData.takes || []).length > 0
                                spacing: Ui.Metrics.sm
                                readonly property var take: (line.modelData.takes || []).find(item => item.id === line.modelData.currentTakeId) || null
                                readonly property bool playing: !!take && panel.playingTakeId === take.id && takePlayer.previewClock.playing
                                Ui.ToolbarIconButton {
                                    objectName: "workspacePlayCurrentTake_" + line.lineId
                                    variant: Ui.EditorButton.Flat
                                    iconName: currentTake.playing ? "pause" : "playArrow"
                                    text: currentTake.playing ? "Pause take" : "Play take"
                                    loading: !!currentTake.take && panel.playingTakeId === currentTake.take.id && takePlayer.busy
                                    enabled: !!currentTake.take && !!currentTake.take.assetId
                                    onClicked: panel.playTake(currentTake.take)
                                }
                                WorkspaceLabel {
                                    Layout.fillWidth: true
                                    role: Ui.Typography.SansCaption
                                    elide: Text.ElideRight
                                    wrapMode: Text.NoWrap
                                    text: !currentTake.take ? "No take selected"
                                        : "Take " + ((line.modelData.takes || []).indexOf(currentTake.take) + 1) + (currentTake.take.durationMs ? " · " + panel.seconds(currentTake.take.durationMs) : "")
                                            + (currentTake.take.textSnapshot && currentTake.take.textSnapshot !== line.modelData.text ? " · older text" : "")
                                }
                                WorkspaceButton {
                                    objectName: "workspaceOpenTakes_" + line.lineId
                                    quiet: true
                                    text: "Takes (" + (line.modelData.takes || []).length + ")"
                                    onClicked: { takesDialog.lineId = line.lineId; takesDialog.open() }
                                }
                            }
                            WorkspaceLabel { width: parent.width; visible: !!line.modelData.draftOrphan; text: "This line was removed remotely. Copy its text before discarding the draft."; tone: Ui.Text.Warning }
                            WorkspaceButton { objectName: "workspaceSaveLine_" + line.lineId; visible: line.lineDirty; text: "Save line"; primary: true; enabled: !controller.busy && !workspace.dirty && !line.modelData.draftOrphan && !lineEdits.saving; onClicked: lineEdits.saveLine(line.lineId) }
                        }
                    }
                }
                WorkspaceButton { objectName: "workspaceAddLine"; text: "Add line"; iconName: "add"; quiet: true; visible: !!document.sections; enabled: panel.linesEditable; onClicked: panel.appendLine() }
                Column {
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    visible: workspace.entityIds.length > 0
                    WorkspaceLabel { text: "Characters and references";  }
                    Repeater {
                        model: workspace.entityIds
                        delegate: WorkspaceButton {
                            required property string modelData
                            required property int index
                            width: parent.width
                            objectName: "workspaceInspectEntity"
                            text: panel.entityName(modelData, index)
                            leftAligned: true
                            enabled: !controller.busy
                            onClicked: { panel.returnId = workspace.resourceId; panel.returnKind = panel.documentKind; panel.kind = "entities"; controller.openEntity(modelData) }
                        }
                    }
                }
                Column {
                    id: entity
                    property var marker: (resource.metadata || {}).nodetool_entity || ({})
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    visible: !!marker.kind
                    Repeater {
                        model: [{key:"name",label:"Name"}, {key:"descriptor",label:"Descriptor"}, {key:"description",label:"Description"}, {key:"voice_id",label:"Voice ID"}, {key:"reference_asset_id",label:"Reference image ID"}]
                        delegate: Column {
                            id: entityField
                            required property var modelData
                            width: entity.width
                            spacing: Ui.Metrics.sm
                            WorkspaceLabel { text: entityField.modelData.label }
                            WorkspaceArea { width: parent.width; value: entity.marker[entityField.modelData.key] || ""; Accessible.name: entityField.modelData.label; enabled: !controller.busy; onTextEdited: workspace.patchEntity(entityField.modelData.key, text === "" && entityField.modelData.key === "reference_asset_id" ? null : text) }
                        }
                    }
                }
                WorkspaceCheckBox { id: metadata; text: "Document details"; visible: panel.hasDocument }
                Column {
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    visible: metadata.visible && metadata.checked
                    WorkspaceLabel { width: parent.width; text: workspace.resourceId || ""; role: Ui.Typography.MonoCaption; wrapMode: Text.WrapAnywhere }
                    Repeater {
                        model: document.cast || []
                        delegate: Column {
                            id: speaker
                            required property var modelData
                            width: parent.width
                            spacing: Ui.Metrics.sm
                            WorkspaceField { width: parent.width; value: speaker.modelData.entityId || ""; placeholderText: "Character entity ID"; Accessible.name: "Character entity ID"; enabled: !controller.busy && !controller.scriptDirty; onTextEdited: workspace.patchSpeaker(speaker.modelData.id, "entityId", text === "" ? null : text) }
                        }
                    }
                    WorkspaceArea { width: parent.width; visible: document.shots !== undefined; value: workspace.jsonDraft("", "entityIds", workspace.boardEntityIds); Accessible.name: "Storyboard entity IDs"; enabled: !controller.busy; onTextEdited: workspace.setJsonDraft("", "entityIds", text) }
                }
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            visible: workspace.dirty || controller.scriptDirty
            spacing: Ui.Metrics.sm
            Ui.Separator { Layout.fillWidth: true }
            WorkspaceLabel {
                Layout.fillWidth: true
                text: workspace.dirty ? "Unsaved document changes" : "Unsaved script lines. Save each edited line."
                tone: Ui.Text.Warning
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                WorkspaceButton { Layout.fillWidth: true; text: "Save document"; objectName: "workspaceSave"; primary: true; visible: workspace.dirty; enabled: !controller.busy; onClicked: workspace.save() }
                WorkspaceButton {
                    Layout.fillWidth: true
                    id: discardButton
                    text: workspace.dirty ? "Discard changes" : "Discard line drafts"
                    enabled: !controller.busy
                    onClicked: {
                        if (workspace.dirty) discardDialog.open()
                        else { lineDiscardDialog.scriptId = workspace.resourceId; lineDiscardDialog.open() }
                    }
                }
            }
        }
    }
    Component {
        id: shotClipPlayer
        Loader {
            id: clipLoader
            property string assetId: ""
            property real durationMs: 0
            property bool autoPlay: false
            property bool showControls: true
            readonly property bool ready: item ? item.ready : false
            function togglePlay() { if (item) item.togglePlay() }
            function setPlaying(shouldPlay) { if (item && typeof item.setPlaying === "function") item.setPlaying(shouldPlay) }
            source: Qt.resolvedUrl("ShotClipPlayer.qml")
            onLoaded: {
                item.timeline = Qt.binding(() => panel.controller.timeline)
                item.durationMs = Qt.binding(() => clipLoader.durationMs)
                item.assetId = Qt.binding(() => clipLoader.assetId)
                item.autoPlay = Qt.binding(() => clipLoader.autoPlay)
                item.showControls = Qt.binding(() => clipLoader.showControls)
                if (item.assetId !== "") item.load()
            }
        }
    }
    ProductionReview {
        id: shotPlacer
        objectName: "storyWorkspaceShotPlacer"
        timeline: panel.controller.timeline
        onChanged: if (error !== "") storyboardBoard.dropError = error
    }
    ShotWorkflow {
        id: shotRenders
        objectName: "shotRenders"
        timeline: panel.controller.timeline
        onSaved: board => panel.controller.openStoryboard(board.id)
    }
    // The shot editor covers the board while a shot is open.
    Loader {
        objectName: "shotEditorLoader"
        anchors.fill: parent
        z: Ui.Metrics.layerOverlay
        active: panel.selectedShotId !== "" && panel.documentKind === "storyboards" && panel.hasDocument
        sourceComponent: ShotEditor {
            workspace: panel.workspace
            controller: panel.controller
            mediaBrowser: panel.mediaBrowser
            entitySource: panel.entitySource
            clipPlayer: shotClipPlayer
            renders: shotRenders
            shotId: panel.selectedShotId
            Component.onCompleted: forceActiveFocus()
            onCloseRequested: panel.selectedShotId = ""
            onShotChangeRequested: id => panel.selectedShotId = id
            onCreateEntityRequested: panel.openEntitiesPanelForCreate()
            onScriptRequested: (scriptId, lineId) => { if (scriptId !== "") panel.openResource(scriptId, "scripts") }
        }
    }
    Ui.Dialog {
        id: takesDialog
        objectName: "scriptTakesDialog"
        property string lineId: ""
        readonly property var line: controller.scriptRows.find(row => row.id === lineId) || null
        title: "Takes"
        width: Math.min(Ui.Metrics.dialogWidth, parent ? parent.width - Ui.Metrics.xl * 2 : Ui.Metrics.dialogWidth)
        onClosed: { takePlayer.close(); panel.playingTakeId = "" }
        footer: RowLayout {
            spacing: Ui.Metrics.sm
            Item { Layout.fillWidth: true }
            Ui.EditorButton {
                objectName: "scriptTakesClose"
                Layout.bottomMargin: Ui.Metrics.xl
                Layout.rightMargin: Ui.Metrics.xl
                variant: Ui.EditorButton.Primary
                text: "Close"
                onClicked: takesDialog.close()
            }
        }
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.sm
            WorkspaceLabel { Layout.fillWidth: true; wrapMode: Text.Wrap; text: takesDialog.line ? takesDialog.line.text || "" : ""; tone: Ui.Text.Secondary }
            Column {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                            Repeater {
                                model: takesDialog.line ? (takesDialog.line.takes || []) : []
                                delegate: RowLayout {
                                    id: take
                                    required property var modelData
                                    required property int index
                                    readonly property bool current: modelData.id === takesDialog.line.currentTakeId
                                    width: parent.width
                                    spacing: Ui.Metrics.sm
                                    readonly property bool playing: panel.playingTakeId === modelData.id && takePlayer.previewClock.playing
                                    Ui.ToolbarIconButton {
                                        objectName: "workspacePlayTake_" + take.modelData.id
                                        variant: Ui.EditorButton.Flat
                                        iconName: take.playing ? "pause" : "playArrow"
                                        text: take.playing ? "Pause take" : "Play take"
                                        loading: panel.playingTakeId === take.modelData.id && takePlayer.busy
                                        enabled: !!take.modelData.assetId
                                        onClicked: panel.playTake(take.modelData)
                                    }
                                    Ui.Icon { visible: take.current; name: "check"; size: Ui.Metrics.iconSm; tone: Ui.Text.Success }
                                    WorkspaceLabel {
                                        Layout.fillWidth: true
                                        role: Ui.Typography.SansCaption
                                        elide: Text.ElideRight
                                        wrapMode: Text.NoWrap
                                        text: "Take " + (take.index + 1) + (take.modelData.durationMs ? " · " + panel.seconds(take.modelData.durationMs) : "")
                                            + (take.modelData.textSnapshot && take.modelData.textSnapshot !== takesDialog.line.text ? " · older text" : "")
                                        tone: take.current ? Ui.Text.Primary : Ui.Text.Secondary
                                    }
                                    WorkspaceButton {
                                        objectName: "workspaceUseTake_" + take.modelData.id
                                        quiet: true
                                        visible: !take.current
                                        text: "Use"
                                        enabled: !controller.busy && !workspace.dirty
                                        onClicked: lineEdits.updateLine(takesDialog.line.id, {currentTakeId: take.modelData.id})
                                    }
                                    Ui.ToolbarIconButton {
                                        variant: Ui.EditorButton.Flat
                                        iconName: take.modelData.favorite ? "star" : "starBorder"
                                        text: take.modelData.favorite ? "Remove favorite" : "Favorite"
                                        enabled: !controller.busy && !workspace.dirty
                                        onClicked: lineEdits.updateLine(takesDialog.line.id, {takes: takesDialog.line.takes.map(item => item.id === take.modelData.id ? Object.assign({}, item, {favorite: !item.favorite}) : item)})
                                    }
                                    Ui.ToolbarIconButton {
                                        objectName: "workspaceDeleteTake_" + take.modelData.id
                                        variant: Ui.EditorButton.Flat
                                        iconName: "deleteOutline"
                                        text: "Delete take"
                                        enabled: !controller.busy && !workspace.dirty
                                        onClicked: {
                                            const rest = takesDialog.line.takes.filter(item => item.id !== take.modelData.id)
                                            const fields = {takes: rest}
                                            if (take.current) fields.currentTakeId = rest.length > 0 ? rest[rest.length - 1].id : null
                                            lineEdits.updateLine(takesDialog.line.id, fields)
                                        }
                                    }
                                }
                            }
            }
        }
    }
    Ui.Dialog {
        id: lineDiscardDialog
        title: "Discard unsaved script lines?"
        width: Math.min(400 * Ui.Theme.uiScale, parent ? parent.width - Ui.Metrics.xl * 2 : 0)
        property string scriptId: ""
        returnFocusTo: discardButton
        RowLayout {
            Ui.EditorButton { text: "Discard"; onClicked: { controller.discardScriptDrafts(lineDiscardDialog.scriptId); lineDiscardDialog.close() } }
            Ui.EditorButton { text: "Cancel"; onClicked: lineDiscardDialog.close() }
        }
    }
    Ui.Dialog {
        id: discardDialog
        title: "Discard document changes?"
        width: Math.min(400 * Ui.Theme.uiScale, parent ? parent.width - Ui.Metrics.xl * 2 : 0)
        returnFocusTo: discardButton
        RowLayout {
            Ui.EditorButton { text: "Discard"; onClicked: { workspace.discard(); discardDialog.close() } }
            Ui.EditorButton { text: "Cancel"; onClicked: discardDialog.close() }
        }
    }
}
