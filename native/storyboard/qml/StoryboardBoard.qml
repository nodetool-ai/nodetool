import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Media
import "shotDraft.js" as Draft

// The storyboard: a toolbar over a grid of shot cards grouped under scene headers, the board
// settings, and the selected shot's inspector under the grid. A port of web StoryboardBoard.
// A structural edit (add, insert, duplicate, move, delete) and a settings change save at once.
Item {
    id: board
    objectName: "storyboardBoard"
    required property StoryWorkspace workspace
    required property var controller
    // A ShotWorkflow: renders and the prompt preview.
    required property var renders
    property var mediaBrowser: null
    property QtObject entitySource: null
    property Component clipPlayer: null
    property bool readOnly: false
    property bool placeable: false
    property string viewMode: "board"
    readonly property bool serviceMode: workspace.serviceMode
    readonly property bool localEdits: !readOnly
    readonly property bool canEdit: !readOnly && (!serviceMode || workspace.serviceCanEdit)
    readonly property bool canMove: canEdit
    // True when the host handles droppedFileResolveRequested: it resolves a Files-panel
    // or OS file drop into a library asset and assigns it to the shot.
    property bool resolvesDroppedFiles: false
    signal droppedFileResolveRequested(string shotId, string kind, string dragText, var urls)
    property string dropError: ""
    signal editShotRequested(string shotId)
    signal entityRequested(string entityId)
    signal createEntityRequested()
    signal scriptRequested(string scriptId)
    signal placeShotRequested(string shotId)

    readonly property StoryboardShotModel shotModel: (workspace && workspace.shotModel) ? workspace.shotModel : null
    readonly property StoryboardSceneModel sceneModel: (workspace && workspace.sceneModel) ? workspace.sceneModel : null
    readonly property int shotCount: shotModel ? shotModel.count : shots.length
    property int projectionRevision: 0

    readonly property var document: {
        void workspace.resourceRevision
        return workspace.activeResourceJson().document || ({})
    }
    readonly property var shots: (shotModel && sceneModel) ? [] : (document.shots || [])

    function shotCardRecord(sv) {
        const kf = sv.hasKeyframe ? { asset_id: sv.keyframeAssetId, uri: sv.keyframeUri } : null
        const cl = sv.hasClip ? { asset_id: sv.clipAssetId, uri: sv.clipUri, duration: sv.clipDurationMs / 1000 } : null
        const stillModel = (sv.stillModelId !== "" && sv.stillModelProvider !== "")
            ? { id: sv.stillModelId, provider: sv.stillModelProvider } : null
        const clipModel = (sv.clipModelId !== "" && sv.clipModelProvider !== "")
            ? { id: sv.clipModelId, provider: sv.clipModelProvider } : null
        let kfVersions = null
        if (sv.keyframeVersionAssetIds && sv.keyframeVersionAssetIds.length > 0) {
            kfVersions = []
            for (let i = 0; i < sv.keyframeVersionAssetIds.length; ++i) {
                kfVersions.push({
                    asset_id: sv.keyframeVersionAssetIds[i],
                    uri: sv.keyframeVersionUris[i] || ""
                })
            }
        }
        let clVersions = null
        if (sv.clipVersionAssetIds && sv.clipVersionAssetIds.length > 0) {
            clVersions = []
            for (let i = 0; i < sv.clipVersionAssetIds.length; ++i) {
                clVersions.push({
                    asset_id: sv.clipVersionAssetIds[i],
                    uri: sv.clipVersionUris[i] || "",
                    duration: sv.clipVersionDurations[i] || 0
                })
            }
        }
        return {
            id: sv.id,
            scene_id: sv.sceneId,
            index: sv.index,
            slug: sv.slug,
            action: sv.action,
            dialogue: sv.dialogue,
            narration: sv.narration,
            motion: sv.motion,
            end_state: sv.endState,
            sound: sv.sound,
            notes: sv.notes,
            script_text_snapshot: sv.scriptTextSnapshot,
            duration_seconds: sv.durationSeconds,
            render_mode: sv.renderMode,
            status: sv.status,
            failure_reason: sv.failureReason,
            still_model: stillModel,
            clip_model: clipModel,
            cost_estimate: sv.costEstimate,
            keyframe: kf,
            clip: cl,
            keyframe_versions: kfVersions,
            clip_versions: clVersions,
            covered_by: sv.hasCoveredBy ? ({}) : null,
            script_line_ids: sv.scriptLineIds,
            entity_ids: sv.entityIds,
            location_id: sv.locationId,
            caption: sv.caption,
            sceneNumber: sv.sceneNumber,
            shotNumberInScene: sv.shotNumberInScene,
            isGenerating: sv.isGenerating,
            hasKeyframe: sv.hasKeyframe,
            hasClip: sv.hasClip
        }
    }

    function shotRecordById(shotId) {
        void projectionRevision
        if (!shotId) return null
        if (shotModel) {
            const row = shotModel.indexOfShot(shotId)
            return row >= 0 ? shotCardRecord(shotModel.shotAt(row)) : null
        }
        return rawShotById(shotId)
    }

    function rawShotById(shotId) {
        if (!shotId) return null
        const list = shots
        for (let i = 0; i < list.length; ++i) {
            if (list[i] && list[i].id === shotId) return list[i]
        }
        return null
    }

    function firstKeyframeRef() {
        void projectionRevision
        if (shotModel) {
            const total = shotModel.count
            for (let i = 0; i < total; ++i) {
                const sv = shotModel.shotAt(i)
                if (sv.hasKeyframe) {
                    return { asset_id: sv.keyframeAssetId, uri: sv.keyframeUri }
                }
            }
            return null
        }
        for (let i = 0; i < ordered.length; ++i) {
            if (ordered[i] && ordered[i].keyframe) return ordered[i].keyframe
        }
        return null
    }

    readonly property bool hasAnyKeyframe: {
        void projectionRevision
        return firstKeyframeRef() !== null
    }

    readonly property var groups: {
        void projectionRevision
        if (shotModel && sceneModel) {
            const result = []
            const sceneTotal = sceneModel.count
            const shotTotal = shotModel.count
            let cursor = 0
            for (let g = 0; g < sceneTotal; ++g) {
                const sc = sceneModel.sceneAt(g)
                const list = []
                for (let s = 0; s < sc.shotCount && cursor < shotTotal; ++s) {
                    list.push(shotCardRecord(shotModel.shotAt(cursor)))
                    cursor += 1
                }
                result.push({
                    sceneId: sc.id,
                    number: sc.number,
                    shots: list,
                    slugline: sc.slugline
                })
            }
            return result
        }
        const rawScenes = (document.screenplay || {}).scenes || []
        const orderedGroups = Draft.sceneOrder(shots)
        const fallback = []
        for (let index = 0; index < orderedGroups.length; ++index) {
            const group = orderedGroups[index]
            let slugline = ""
            for (let i = 0; i < rawScenes.length; ++i) {
                if (rawScenes[i] && rawScenes[i].id === group.sceneId) {
                    slugline = rawScenes[i].slugline || ""
                    break
                }
            }
            fallback.push({
                sceneId: group.sceneId,
                number: index + 1,
                shots: group.shots,
                slugline: slugline
            })
        }
        return fallback
    }
    readonly property var ordered: groups.reduce((list, group) => list.concat(group.shots), [])
    readonly property var orderIndex: {
        const result = {}
        ordered.forEach((shot, index) => result[shot.id] = index)
        return result
    }
    // The Repeaters make all cards again when the shots change. Only a shot that is new on the
    // board fades in. A change to this object does not notify, so the cards keep their state.
    property var shownShots: ({})
    property string shownFor: ""
    function firstShow(id) {
        const key = String(workspace.resourceId || "")
        if (key !== shownFor) { shownFor = key; shownShots = ({}) }
        if (shownShots[id]) return false
        shownShots[id] = true
        return true
    }
    readonly property var captions: {
        void projectionRevision
        const result = {}
        if (shotModel) {
            const total = shotModel.count
            for (let i = 0; i < total; ++i) {
                const sv = shotModel.shotAt(i)
                result[sv.id] = sv.caption
            }
            return result
        }
        for (const group of groups) group.shots.forEach((shot, index) => result[shot.id] = "Scene " + group.number + " | Shot " + (index + 1))
        return result
    }
    readonly property bool searching: query.trim() !== ""
    readonly property var visibleGroups: {
        const rawWords = query.toLowerCase().split(/\s+/)
        const words = []
        for (let w = 0; w < rawWords.length; ++w) {
            if (rawWords[w] !== "") words.push(rawWords[w])
        }
        if (words.length === 0) return groups
        const out = []
        for (let g = 0; g < groups.length; ++g) {
            const group = groups[g]
            const matched = []
            for (let s = 0; s < group.shots.length; ++s) {
                const shot = group.shots[s]
                const parts = [captions[shot.id], shot.slug, shot.action, shot.dialogue, shot.narration, shot.motion,
                               shot.end_state, shot.sound, shot.notes, shot.script_text_snapshot, group.slugline]
                const clean = []
                for (let p = 0; p < parts.length; ++p) {
                    if (typeof parts[p] === "string" && parts[p] !== "") clean.push(parts[p])
                }
                const text = clean.join("\n").toLowerCase()
                let allMatch = true
                for (let w = 0; w < words.length; ++w) {
                    if (!text.includes(words[w])) { allMatch = false; break }
                }
                if (allMatch) matched.push(shot)
            }
            if (matched.length > 0) {
                out.push(Object.assign({}, group, {shots: matched}))
            }
        }
        return out
    }
    readonly property int visibleCount: visibleGroups.reduce((count, group) => count + group.shots.length, 0)
    readonly property var activeShot: selectedShotId === "" ? null : shotRecordById(selectedShotId)
    readonly property var pendingStills: {
        void projectionRevision
        const out = []
        if (shotModel) {
            const total = shotModel.count
            for (let i = 0; i < total; ++i) {
                const sv = shotModel.shotAt(i)
                if (sv.renderMode === "keyframe" && !sv.hasKeyframe && !sv.isGenerating) out.push(sv)
            }
            return out
        }
        for (let i = 0; i < shots.length; ++i) {
            const shot = shots[i]
            if ((shot.render_mode || "keyframe") === "keyframe" && !shot.keyframe && !Draft.isGenerating(shot)) out.push(shot)
        }
        return out
    }
    readonly property var pendingClips: {
        void projectionRevision
        const out = []
        if (shotModel) {
            const total = shotModel.count
            for (let i = 0; i < total; ++i) {
                const sv = shotModel.shotAt(i)
                if (!sv.hasClip && !sv.isGenerating && (sv.renderMode !== "keyframe" || sv.hasKeyframe)) out.push(sv)
            }
            return out
        }
        for (let i = 0; i < shots.length; ++i) {
            const shot = shots[i]
            if (!shot.clip && !Draft.isGenerating(shot) && ((shot.render_mode || "keyframe") !== "keyframe" || !!shot.keyframe)) out.push(shot)
        }
        return out
    }
    readonly property real ratio: {
        const parts = (workspace.aspectRatio || "16:9").split(":").map(Number)
        return parts.length === 2 && parts[0] > 0 && parts[1] > 0 ? parts[0] / parts[1] : 16 / 9
    }
    readonly property string summary: {
        const names = []
        const entityIds = workspace.boardEntityIds || []
        for (let i = 0; i < entityIds.length; ++i) {
            const n = entityName(entityIds[i])
            if (n !== "") names.push(n)
        }
        const parts = [shotCount + (shotCount === 1 ? " shot" : " shots")]
        if ((workspace.style || "").trim() !== "") parts.push(workspace.style.trim() + " style")
        if (names.length > 0) parts.push("entity: " + names.join(", "))
        return parts.join(" · ")
    }

    property string query: ""
    property string selectedShotId: ""
    property bool settingsOpen: shotCount === 0
    property bool stillsOnly: false
    // The minimum card width in characters, as the web size slider.
    property int cardSize: 36
    property string dragShotId: ""
    property string dropTargetId: ""
    property var renderQueue: []
    property string renderQueueKind: ""
    property var renderQueueModel: null
    property string renderQueueOptionsJson: "{}"
    property string pendingBatchJson: ""
    property string deleteShotId: ""
    readonly property int activeRendersCount: renders && renders.activeRenderCount !== undefined ? Number(renders.activeRenderCount) : (renders && renders.busy ? 1 : 0)
    readonly property int queuedRendersCount: (renders && renders.queuedRenderCount !== undefined ? Number(renders.queuedRenderCount) : 0) + renderQueue.length

    function entityName(id) {
        if (entitySource && entitySource.entities) {
            const list = entitySource.entities
            for (let i = 0; i < list.length; ++i) {
                const row = list[i]
                if (row && String(row.id) === String(id) && row.name) return String(row.name)
            }
        }
        if (!mediaBrowser) return ""
        mediaBrowser.requestThumbnail(id)
        return (mediaBrowser.details[id] || {}).name || ""
    }
    function boardEntityContexts() {
        const ids = workspace.boardEntityIds || []
        const out = []
        for (let i = 0; i < ids.length; ++i) {
            const id = String(ids[i] || "")
            if (id === "") continue
            let name = ""
            let kind = ""
            let refAssetId = id
            if (entitySource && entitySource.entities) {
                const list = entitySource.entities
                for (let j = 0; j < list.length; ++j) {
                    const row = list[j]
                    if (row && String(row.id) === id) {
                        name = String(row.name || "")
                        kind = String(row.kind || "")
                        refAssetId = String(row.referenceAssetId || id)
                        break
                    }
                }
            }
            if (name === "" && mediaBrowser && mediaBrowser.details && mediaBrowser.details[id]) {
                const detail = mediaBrowser.details[id]
                name = String(detail.name || "")
                kind = String(detail.kind || "")
                refAssetId = String(detail.referenceAssetId || id)
            }
            out.push({ id: id, name: name, kind: kind, referenceAssetId: refAssetId })
        }
        return out
    }
    function setBoardEntities(ids) {
        if (!canEdit) return false
        const clean = []
        const seen = {}
        for (let i = 0; i < ids.length; ++i) {
            const id = String(ids[i] || "")
            if (id !== "" && !seen[id]) { seen[id] = true; clean.push(id) }
        }
        if (typeof workspace.editStoryboard === "function") {
            return commit(workspace.editStoryboard("setEntityIds", { entityIds: clean }))
        }
        return commit(workspace.patchDocument("entityIds", clean))
    }
    function toggleBoardEntity(id) {
        if (!canEdit || !id) return
        const current = workspace.boardEntityIds || []
        const next = []
        let existed = false
        for (let i = 0; i < current.length; ++i) {
            const entry = String(current[i])
            if (entry === id) { existed = true; continue }
            next.push(entry)
        }
        if (!existed) next.push(id)
        setBoardEntities(next)
    }
    function addBoardEntity(id) {
        if (!canEdit || !id) return
        const current = (workspace.boardEntityIds || []).map(entry => String(entry))
        if (!current.includes(id)) setBoardEntities(current.concat([id]))
    }
    function openCastPicker(anchorButton) {
        castPickerLoader.active = true
        if (castPickerLoader.item) {
            castPickerLoader.item.returnFocusTo = anchorButton || null
            castPickerLoader.item.open()
        }
    }
    // A committed act: write it into the draft and save at once in local/server mode.
    // Collaborative serviceMode transmits each edit directly through the document service.
    function commit(changed) { if (changed && localEdits && !serviceMode) workspace.save(); return changed }
    function addShot(afterShotId) {
        if (!canEdit) return
        const id = workspace.insertShot(afterShotId || "")
        if (id !== "") { selectedShotId = id; if (!serviceMode) workspace.save() }
    }
    function duplicate(shotId) {
        if (!canEdit) return
        const id = workspace.duplicateShot(shotId)
        if (id !== "") { selectedShotId = id; if (!serviceMode) workspace.save() }
    }
    function remove(shotId) {
        if (!canEdit) return
        if (selectedShotId === shotId) selectedShotId = ""
        commit(workspace.removeShot(shotId))
    }
    function nudge(shotId, direction) { if (canEdit) commit(workspace.nudgeShot(shotId, direction)) }
    function setBoard(field, value) { if (canEdit) commit(workspace.patchBoard(field, value)) }
    function undoEdit() {
        if (readOnly || !workspace.canUndo) return
        commit(workspace.undo())
    }
    function redoEdit() {
        if (readOnly || !workspace.canRedo) return
        commit(workspace.redo())
    }
    function hasFocusedDescendant(item) {
        let node = item
        while (node) {
            if (node === board) return true
            node = node.parent
        }
        return false
    }
    function isTextInputItem(item) {
        return !!item && (item instanceof TextInput || item instanceof TextEdit)
    }
    readonly property bool undoShortcutActive: board.visible && board.localEdits
        && board.hasFocusedDescendant(Window.activeFocusItem)
        && !board.isTextInputItem(Window.activeFocusItem)

    Keys.onPressed: event => {
        if (!board.localEdits) return
        if (event.matches(StandardKey.Redo)
                || ((event.modifiers & (Qt.ControlModifier | Qt.MetaModifier))
                    && (event.modifiers & Qt.ShiftModifier) && event.key === Qt.Key_Z)) {
            if (board.workspace.canRedo) {
                board.redoEdit()
                event.accepted = true
            }
        } else if (event.matches(StandardKey.Undo)
                   || ((event.modifiers & (Qt.ControlModifier | Qt.MetaModifier))
                       && !(event.modifiers & Qt.ShiftModifier) && event.key === Qt.Key_Z)) {
            if (board.workspace.canUndo) {
                board.undoEdit()
                event.accepted = true
            }
        }
    }
    Shortcut {
        objectName: "storyboardUndoShortcut"
        sequences: [StandardKey.Undo]
        context: Qt.WindowShortcut
        enabled: board.undoShortcutActive && board.workspace.canUndo
        onActivated: board.undoEdit()
    }
    Shortcut {
        objectName: "storyboardRedoShortcut"
        sequences: [StandardKey.Redo, "Ctrl+Shift+Z", "Meta+Shift+Z"]
        context: Qt.WindowShortcut
        enabled: board.undoShortcutActive && board.workspace.canRedo
        onActivated: board.redoEdit()
    }
    function select(shotId) { selectedShotId = selectedShotId === shotId ? "" : shotId }
    function step(delta) {
        const list = visibleGroups.reduce((all, group) => all.concat(group.shots), [])
        if (list.length === 0) return
        const at = list.findIndex(shot => shot.id === selectedShotId)
        selectedShotId = list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + delta))].id
    }

    // Renders read the saved board, so each waits until no save is open.
    function openRender(kind, shotIds) {
        renderDialog.active = true
        const first = shotRecordById(shotIds[0]) || {}
        const mode = kind === "image" ? "image" : (first.render_mode || "keyframe") === "keyframe" ? "image_to_video" : "video"
        renderDialog.shotIds = shotIds
        if (renderDialog.item) {
            renderDialog.item.batchShotCount = shotIds.length
            renderDialog.item.openFor(kind, mode, kind === "image" ? first.still_model : first.clip_model, first, boardEntityContexts())
        }
    }
    function startQueue(kind, model, shotIds, options) {
        const opts = options || ({})
        if (typeof renders.renderBatch === "function") {
            if (workspace.dirty || controller.busy) {
                pendingBatchJson = JSON.stringify({ kind: kind, model: model, shotIds: shotIds, options: opts })
                return
            }
            pendingBatchJson = ""
            renders.renderBatch(controller.result, shotIds, kind, model, opts)
            return
        }
        renderQueueKind = kind
        renderQueueModel = model
        renderQueueOptionsJson = JSON.stringify(opts)
        renderQueue = shotIds
        runQueue()
    }
    function runQueue() {
        if (pendingBatchJson !== "" && !workspace.dirty && !controller.busy) {
            let batch = null
            try { batch = JSON.parse(pendingBatchJson) } catch (e) { batch = null }
            pendingBatchJson = ""
            if (batch) {
                renders.renderBatch(controller.result, batch.shotIds, batch.kind, batch.model, batch.options || ({}))
            }
            return
        }
        if (renderQueue.length === 0 || renders.busy || workspace.dirty || controller.busy) return
        const next = renderQueue[0]
        renderQueue = renderQueue.slice(1)
        let opts = {}
        try { opts = JSON.parse(renderQueueOptionsJson || "{}") } catch (e) { opts = {} }
        if (opts && Object.keys(opts).length > 0) {
            renders.render(controller.result, next, renderQueueKind, renderQueueModel, opts)
        } else {
            renders.render(controller.result, next, renderQueueKind, renderQueueModel)
        }
    }
    Connections {
        target: board.workspace
        function onResourceChanged() { board.projectionRevision += 1 }
    }
    Connections {
        target: board.controller
        function onChanged() { if (board.renderQueue.length > 0 || board.pendingBatchJson !== "") Qt.callLater(board.runQueue) }
    }
    Connections {
        target: board.renders
        function onStateChanged() {
            if (board.renders.state === "failed" || board.renders.state === "cancelled") { board.renderQueue = []; board.pendingBatchJson = "" }
            else if (board.renderQueue.length > 0 || board.pendingBatchJson !== "") Qt.callLater(board.runQueue)
        }
    }

    // Drag to reorder: the card under the pointer is the drop target, and the shot lands at its place.
    readonly property var cardItems: ({})
    function dragTo(point) {
        let target = ""
        for (const id in cardItems) {
            const item = cardItems[id]
            if (!item || id === dragShotId) continue
            const local = item.mapFromItem(null, point.x, point.y)
            if (local.x >= 0 && local.y >= 0 && local.x <= item.width && local.y <= item.height) { target = id; break }
        }
        dropTargetId = target
    }
    function dropDragged() {
        if (canMove && dropTargetId !== "" && dragShotId !== "") {
            if (shotModel) {
                const row = shotModel.indexOfShot(dropTargetId)
                if (row >= 0) {
                    const target = shotModel.shotAt(row)
                    commit(workspace.moveShot(dragShotId, target.sceneId, Math.max(0, target.shotNumberInScene - 1)))
                }
            } else {
                const target = rawShotById(dropTargetId)
                if (target) {
                    let pos = 0
                    for (let g = 0; g < groups.length; ++g) {
                        const list = groups[g].shots
                        for (let s = 0; s < list.length; ++s) {
                            if (list[s].id === target.id) { pos = s; break }
                        }
                    }
                    commit(workspace.moveShot(dragShotId, target.scene_id || "", pos))
                }
            }
        }
        dragShotId = ""
        dropTargetId = ""
    }

    Loader {
        id: renderDialog
        property var shotIds: []
        active: false
        source: "ShotRenderDialog.qml"
        onLoaded: {
            if (item.renderConfigured) {
                item.renderConfigured.connect((kind, model, options) => board.startQueue(kind, model, renderDialog.shotIds, options))
            } else {
                item.renderRequested.connect((kind, model) => board.startQueue(kind, model, renderDialog.shotIds, {}))
            }
        }
    }
    Loader {
        id: castPickerLoader
        objectName: "storyboardCastPickerLoader"
        active: false
        source: "BoardEntityPickerDialog.qml"
        onLoaded: {
            item.entitySource = Qt.binding(() => board.entitySource)
            item.mediaBrowser = Qt.binding(() => board.mediaBrowser)
            item.fallbackEntitiesJson = Qt.binding(() => JSON.stringify(board.boardEntityContexts()))
            item.selectedIds = Qt.binding(() => board.workspace.boardEntityIds || [])
            item.dialogTitle = "Manage board cast & references"
            item.subtitle = "Attach or remove characters, locations, styles, and props on this storyboard."
            item.entityToggled.connect(id => board.toggleBoardEntity(id))
            item.entityCreatedAndSelected.connect(id => board.addBoardEntity(id))
            item.openEntitiesPanelRequested.connect(() => board.createEntityRequested())
        }
    }
    ShotMediaViewer {
        id: viewer
        shots: board.ordered
        mediaBrowser: board.mediaBrowser
        clipPlayer: board.clipPlayer
    }
    Ui.Dialog {
        id: deleteDialog
        objectName: "shotDeleteDialog"
        title: "Delete shot?"
        width: Math.min(Ui.Metrics.dialogWidth, board.width)
        readonly property var target: {
            void board.projectionRevision
            if (board.deleteShotId === "") return null
            if (board.shotModel) {
                const row = board.shotModel.indexOfShot(board.deleteShotId)
                return row >= 0 ? board.shotModel.shotAt(row) : null
            }
            return board.rawShotById(board.deleteShotId)
        }
        contentItem: ColumnLayout {
            Ui.Text {
                Layout.fillWidth: true
                wrapMode: Text.Wrap
                text: "Remove “" + (deleteDialog.target ? (deleteDialog.target.index + 1) + ". " + (deleteDialog.target.slug || "Untitled shot") : "")
                    + "” from the board. Generated stills and clips stay in your asset library."
            }
        }
        footer: RowLayout {
            spacing: Ui.Metrics.sm
            Item { Layout.fillWidth: true }
            Ui.EditorButton { Layout.bottomMargin: Ui.Metrics.xl; text: "Cancel"; onClicked: deleteDialog.close() }
            Ui.EditorButton {
                objectName: "shotDeleteConfirm"
                Layout.bottomMargin: Ui.Metrics.xl
                Layout.rightMargin: Ui.Metrics.xl
                variant: Ui.EditorButton.Destructive
                text: "Delete"
                onClicked: { deleteDialog.close(); board.remove(board.deleteShotId) }
            }
        }
    }
    function handleCardMediaDrop(shotId, kind, assetId, uri, dragText, urls) {
        dropError = ""
        if (!canEdit || !shotId || (kind !== "image" && kind !== "video")) return
        if (assetId !== "") {
            if (commit(workspace.assignShotMedia(shotId, kind, assetId, uri))) {
                if (mediaBrowser) mediaBrowser.requestThumbnail(assetId)
            } else if (workspace.error !== "") {
                dropError = workspace.error
            }
            return
        }
        if (resolvesDroppedFiles) {
            droppedFileResolveRequested(shotId, kind, dragText, urls)
            return
        }
        dropError = "Drop an image or video from the Library to assign it to this shot."
    }
    function confirmDelete(shotId) { deleteShotId = shotId; deleteDialog.open() }

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.none

        RowLayout {
            objectName: "storyboardViewModeBar"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            Layout.topMargin: Ui.Metrics.sm
            Layout.bottomMargin: Ui.Metrics.sm
            spacing: Ui.Metrics.sm

            Ui.SegmentedControl {
                objectName: "storyboardViewMode"
                variant: Ui.SegmentedControl.Tray
                density: Ui.EditorButton.Compact
                accessibleName: "Storyboard view"
                value: board.viewMode
                options: [
                    { value: "board", label: "Board", iconName: "gridGoldenratio", objectName: "storyboardMode_board" },
                    { value: "beats", label: "Beat Sheet", iconName: "checklist", objectName: "storyboardMode_beats" },
                    { value: "text", label: "Text", iconName: "descriptionOutlined", objectName: "storyboardMode_text" },
                    { value: "preview", label: "Preview", iconName: "playArrow", objectName: "storyboardMode_preview" }
                ]
                onValueCommitted: next => board.viewMode = String(next)
            }
            Item { Layout.fillWidth: true }
            Ui.EditorButton {
                visible: board.viewMode !== "board" && board.localEdits
                enabled: board.workspace.canUndo
                density: Ui.EditorButton.Compact
                iconName: "undo"
                text: "Undo"
                onClicked: board.undoEdit()
            }
            Ui.EditorButton {
                visible: board.viewMode !== "board" && board.localEdits
                enabled: board.workspace.canRedo
                density: Ui.EditorButton.Compact
                iconName: "redo"
                text: "Redo"
                onClicked: board.redoEdit()
            }
        }
        Ui.Separator { Layout.fillWidth: true }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            Loader {
                id: beatSheetLoader
                objectName: "storyboardBeatSheetLoader"
                anchors.fill: parent
                active: board.viewMode === "beats"
                visible: active
                source: "StoryboardBeatSheetView.qml"
                onLoaded: {
                    item.workspace = Qt.binding(() => board.workspace)
                    item.mediaBrowser = Qt.binding(() => board.mediaBrowser)
                    item.selectedShotId = Qt.binding(() => board.selectedShotId)
                    item.query = Qt.binding(() => board.query)
                    item.readOnly = Qt.binding(() => !board.canEdit)
                    item.shotSelected.connect(id => board.selectedShotId = id)
                    item.shotEditRequested.connect(id => board.editShotRequested(id))
                    item.addShotRequested.connect(sceneId => {
                        let lastShotId = ""
                        if (board.sceneModel) {
                            const sceneIdx = board.sceneModel.indexOfScene(sceneId)
                            if (sceneIdx >= 0) {
                                const sc = board.sceneModel.sceneAt(sceneIdx)
                                if (sc.shotIds && sc.shotIds.length > 0) {
                                    lastShotId = sc.shotIds[sc.shotIds.length - 1]
                                }
                            }
                        } else {
                            const allGroups = board.groups
                            for (let i = 0; i < allGroups.length; ++i) {
                                if (allGroups[i].sceneId === sceneId && allGroups[i].shots.length > 0) {
                                    lastShotId = allGroups[i].shots[allGroups[i].shots.length - 1].id
                                    break
                                }
                            }
                        }
                        board.addShot(lastShotId)
                    })
                    item.moveShotRequested.connect((id, delta) => board.nudge(id, delta))
                }
            }

            Loader {
                id: textViewLoader
                objectName: "storyboardTextViewLoader"
                anchors.fill: parent
                active: board.viewMode === "text"
                visible: active
                source: "StoryboardTextView.qml"
                onLoaded: {
                    item.workspace = Qt.binding(() => board.workspace)
                    item.mediaBrowser = Qt.binding(() => board.mediaBrowser)
                    item.readOnly = Qt.binding(() => !board.canEdit)
                    item.shotSelected.connect(id => board.selectedShotId = id)
                }
            }

            Loader {
                id: cutPreviewLoader
                objectName: "storyboardCutPreviewLoader"
                anchors.fill: parent
                active: board.viewMode === "preview"
                visible: active
                source: "StoryboardCutPreview.qml"
                onLoaded: {
                    item.workspace = Qt.binding(() => board.workspace)
                    item.mediaBrowser = Qt.binding(() => board.mediaBrowser)
                    item.clipPlayer = Qt.binding(() => board.clipPlayer)
                    item.readOnly = Qt.binding(() => !board.canEdit)
                    item.shotSelected.connect(id => board.selectedShotId = id)
                    item.shotEditRequested.connect(id => board.editShotRequested(id))
                }
            }

            Flickable {
                id: scroll
                objectName: "storyboardScroll"
                anchors.fill: parent
                visible: board.viewMode === "board"
                clip: true
                contentWidth: width
                contentHeight: content.implicitHeight + 2 * Ui.Metrics.xl
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: Ui.ScrollBar {}
                readonly property bool compact: width < Ui.Metrics.touch * 14

        ColumnLayout {
            id: content
            x: scroll.compact ? Ui.Metrics.md : Ui.Metrics.xl
            y: scroll.compact ? Ui.Metrics.md : Ui.Metrics.xl
            width: scroll.width - 2 * x
            spacing: scroll.compact ? Ui.Metrics.md : Ui.Metrics.lg

            // The board, then the work on it.
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.lg
                Ui.Text {
                    objectName: "storyboardTitle"
                    Layout.fillWidth: true
                    text: board.workspace.resourceName || "Untitled film"
                    role: Ui.Typography.SansTitle
                    elide: Text.ElideRight
                }
                Ui.EditorButton {
                    objectName: "storyboardSettingsToggle"
                    visible: board.localEdits
                    iconName: "tune"
                    variant: board.settingsOpen ? Ui.EditorButton.Primary : Ui.EditorButton.Default
                    text: "Board settings"
                    Accessible.expandable: true
                    Accessible.expanded: board.settingsOpen
                    onClicked: board.settingsOpen = !board.settingsOpen
                }
            }
            Ui.Text { Layout.fillWidth: true; text: board.summary; role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; wrapMode: Text.Wrap }
            Ui.Banner {
                objectName: "storyboardDropError"
                Layout.fillWidth: true
                visible: board.dropError !== ""
                status: Ui.Status.Error
                message: board.dropError
                actionText: "Dismiss"
                onActionTriggered: board.dropError = ""
            }
            Flow {
                Layout.fillWidth: true
                visible: board.shotCount > 0 || board.localEdits || board.serviceMode
                spacing: Ui.Metrics.md
                Ui.EditorButton {
                    objectName: "storyboardSaveProject"
                    visible: board.workspace.projectSaveEnabled && !board.readOnly
                    enabled: board.workspace.dirty && board.workspace.serviceCanEdit && !board.controller.busy
                    text: "Save to project"
                    onClicked: board.workspace.save()
                }
                Ui.EditorButton {
                    objectName: "storyboardUndo"
                    visible: board.localEdits
                    enabled: board.workspace.canUndo
                    iconName: "undo"
                    text: "Undo"
                    shortcutText: "Ctrl+Z"
                    onClicked: board.undoEdit()
                }
                Ui.EditorButton {
                    objectName: "storyboardRedo"
                    visible: board.localEdits
                    enabled: board.workspace.canRedo
                    iconName: "redo"
                    text: "Redo"
                    shortcutText: "Ctrl+Shift+Z"
                    onClicked: board.redoEdit()
                }
                Ui.EditorButton {
                    objectName: "storyboardReconnect"
                    visible: board.serviceMode && !board.workspace.serviceAvailable && board.workspace.error !== ""
                    text: "Reconnect"
                    onClicked: board.workspace.reconnectDocumentService()
                }
                Ui.EditorButton {
                    visible: board.workspace.serviceEditsRetained
                    text: "Discard unconfirmed edit"
                    onClicked: board.workspace.discardRetainedServiceEdits()
                }
                Ui.EditorButton {
                    objectName: "storyboardSlideshow"
                    visible: board.shotCount > 0
                    iconName: "playArrow"
                    text: "Slideshow"
                    enabled: board.hasAnyKeyframe
                    onClicked: {
                        const kf = board.firstKeyframeRef()
                        if (kf) viewer.openTake("image", kf)
                    }
                }
                Ui.EditorButton {
                    objectName: "storyboardRenderStills"
                    visible: board.localEdits
                    iconName: "autoAwesome"
                    text: "Render stills"
                    enabled: board.canEdit && board.pendingStills.length > 0 && !board.renders.busy && board.renderQueue.length === 0
                    onClicked: board.openRender("image", board.pendingStills.map(shot => shot.id))
                }
                Ui.EditorButton {
                    objectName: "storyboardRenderClips"
                    visible: board.localEdits
                    iconName: "movieOutlined"
                    text: "Render clips"
                    enabled: board.canEdit && board.pendingClips.length > 0 && !board.renders.busy && board.renderQueue.length === 0
                    onClicked: board.openRender("video", board.pendingClips.map(shot => shot.id))
                }
                Ui.EditorButton {
                    objectName: "storyboardSendToTimeline"
                    visible: board.localEdits && board.shotCount > 0
                    iconName: "movieOutlined"
                    text: "Send to timeline"
                    enabled: !board.workspace.dirty && !board.controller.busy && !!board.workspace.resourceId
                    onClicked: board.controller.assembleStoryboard(board.workspace.activeResourceJson())
                }
                Ui.EditorButton {
                    objectName: "storyboardStopRenders"
                    visible: board.activeRendersCount > 0 || board.queuedRendersCount > 0 || board.renders.busy
                    iconName: "stop"
                    text: board.queuedRendersCount > 0
                        ? "Stop (" + board.activeRendersCount + " active, " + board.queuedRendersCount + " waiting)"
                        : (board.activeRendersCount > 1 ? "Stop (" + board.activeRendersCount + " active)" : "Stop render")
                    onClicked: { board.renderQueue = []; board.pendingBatchJson = ""; board.renders.cancel() }
                }
            }
            Ui.Text {
                Layout.fillWidth: true
                visible: board.serviceMode && !board.workspace.serviceAvailable && board.workspace.error === ""
                text: "Connecting to the storyboard session…"
                tone: Ui.Text.Secondary
                role: Ui.Typography.SansLabel
            }
            Ui.Text {
                Layout.fillWidth: true
                visible: text !== ""
                text: board.renders.error || board.workspace.error || ""
                tone: Ui.Text.Error
                role: Ui.Typography.SansLabel
                wrapMode: Text.Wrap
            }

            // Board settings: the screenplay fields and the direction.
            Rectangle {
                objectName: "storyboardSettings"
                Layout.fillWidth: true
                visible: board.settingsOpen && board.localEdits
                implicitHeight: settings.implicitHeight + 2 * Ui.Metrics.xl
                radius: Ui.Metrics.radiusCard
                color: Ui.Theme.surfacePanel
                border.width: Ui.Metrics.border
                border.color: Ui.Theme.borderSubtle
                ColumnLayout {
                    id: settings
                    x: Ui.Metrics.xl
                    y: Ui.Metrics.xl
                    width: parent.width - 2 * Ui.Metrics.xl
                    spacing: Ui.Metrics.xl
                    RowLayout {
                        Layout.fillWidth: true
                        Ui.Text { Layout.fillWidth: true; text: "Board settings"; role: Ui.Typography.SansTitle }
                        Ui.ToolbarIconButton { iconName: "close"; text: "Close board settings"; onClicked: board.settingsOpen = false }
                    }
                    GridLayout {
                        Layout.fillWidth: true
                        columns: width < Ui.Metrics.touch * 14 ? 1 : 2
                        columnSpacing: Ui.Metrics.xl
                        rowSpacing: Ui.Metrics.xl
                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.preferredWidth: 2
                            Layout.alignment: Qt.AlignTop
                            spacing: Ui.Metrics.md
                            Ui.Text { text: "Screenplay"; role: Ui.Typography.SansCaption; tone: Ui.Text.Disabled; font.capitalization: Font.AllUppercase }
                            Ui.Text { text: "Title"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                            Ui.TextField {
                                objectName: "storyboardTitleField"
                                Layout.fillWidth: true
                                enabled: board.canEdit
                                value: board.workspace.resourceName || ""
                                placeholderText: "Untitled film"
                                accessibleName: "Title"
                                onValueCommitted: next => board.setBoard("name", next)
                            }
                            Ui.Text { text: "Brief"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                            Ui.TextArea {
                                objectName: "storyboardBriefField"
                                Layout.fillWidth: true
                                Layout.minimumHeight: Ui.Metrics.touch * 2
                                enabled: board.canEdit
                                value: board.workspace.brief || ""
                                placeholderText: "Describe the film you want to make."
                                accessibleName: "Brief"
                                onValueCommitted: next => board.setBoard("brief", next)
                            }
                            Ui.Text { text: "Visual style"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                            Ui.TextField {
                                objectName: "storyboardStyleField"
                                Layout.fillWidth: true
                                enabled: board.canEdit
                                value: board.workspace.style || ""
                                placeholderText: "Describe the visual style."
                                accessibleName: "Visual style"
                                onValueCommitted: next => board.setBoard("style", next)
                            }
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: Ui.Metrics.sm
                                Ui.Text { Layout.fillWidth: true; text: "Cast and ingredients"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                                Ui.EditorButton {
                                    id: manageCastButton
                                    objectName: "storyboardManageCast"
                                    visible: board.localEdits
                                    enabled: board.canEdit
                                    density: Ui.EditorButton.Compact
                                    iconName: "add"
                                    text: (board.workspace.boardEntityIds || []).length === 0 ? "Add cast" : "Manage cast"
                                    onClicked: board.openCastPicker(manageCastButton)
                                }
                            }
                            Ui.Text {
                                visible: (board.workspace.boardEntityIds || []).length === 0
                                text: "No entities yet."
                                role: Ui.Typography.SansCaption
                                tone: Ui.Text.Secondary
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: Ui.Metrics.sm
                                Repeater {
                                    model: board.workspace.boardEntityIds || []
                                    delegate: Row {
                                        required property string modelData
                                        required property int index
                                        spacing: Ui.Metrics.micro
                                        Ui.EditorButton {
                                            objectName: "workspaceInspectEntity"
                                            density: Ui.EditorButton.Compact
                                            text: board.entityName(parent.modelData) || "Reference " + (parent.index + 1)
                                            enabled: !board.controller.busy
                                            onClicked: board.entityRequested(parent.modelData)
                                        }
                                        Ui.ToolbarIconButton {
                                            objectName: "workspaceRemoveEntity_" + parent.modelData
                                            visible: board.canEdit
                                            iconName: "close"
                                            text: "Remove " + (board.entityName(parent.modelData) || "entity") + " from board"
                                            onClicked: board.toggleBoardEntity(parent.modelData)
                                        }
                                    }
                                }
                            }
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.preferredWidth: 1
                            Layout.alignment: Qt.AlignTop
                            spacing: Ui.Metrics.md
                            Ui.Text { text: "Direction"; role: Ui.Typography.SansCaption; tone: Ui.Text.Disabled; font.capitalization: Font.AllUppercase }
                            Ui.Text { text: "Aspect ratio"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                            Ui.Select {
                                objectName: "storyboardAspectRatio"
                                Layout.fillWidth: true
                                enabled: board.canEdit
                                options: [{value: "16:9", label: "16:9 — Widescreen"}, {value: "9:16", label: "9:16 — Vertical"}, {value: "1:1", label: "1:1 — Square"},
                                          {value: "4:3", label: "4:3 — Classic"}, {value: "21:9", label: "21:9 — Cinematic"}]
                                value: board.workspace.aspectRatio || "16:9"
                                accessibleName: "Aspect ratio"
                                onValueCommitted: next => board.setBoard("aspectRatio", next)
                            }
                        }
                    }
                }
            }

            // The shot toolbar: what acts on the grid sits right above it.
            Flow {
                objectName: "storyboardShotToolbar"
                Layout.fillWidth: true
                visible: board.shotCount > 0 || board.localEdits
                spacing: Ui.Metrics.md
                Ui.TextField {
                    objectName: "storyboardSearch"
                    visible: board.shotCount > 0
                    width: Math.min(content.width, Ui.Metrics.xl * 20)
                    value: board.query
                    placeholderText: "Search shots"
                    accessibleName: "Search shots by title or description"
                    onValuePreviewed: next => board.query = next
                    onValueCommitted: next => board.query = next
                }
                Ui.Text {
                    visible: board.searching
                    height: Ui.Metrics.standard
                    verticalAlignment: Text.AlignVCenter
                    text: board.visibleCount + " of " + board.shotCount + " shots"
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                }
                Ui.EditorButton {
                    objectName: "storyboardAddShot"
                    visible: board.localEdits
                    enabled: board.canEdit
                    iconName: "add"
                    text: "Add shot"
                    onClicked: board.addShot("")
                }
                Row {
                    visible: board.shotCount > 0
                    spacing: Ui.Metrics.none
                    Accessible.role: Accessible.Grouping
                    Accessible.name: "Card media"
                    Repeater {
                        model: [{label: "Clips", stills: false}, {label: "Stills", stills: true}]
                        delegate: Ui.EditorButton {
                            required property var modelData
                            objectName: "storyboardCardMedia_" + modelData.label
                            density: Ui.EditorButton.Compact
                            text: modelData.label
                            active: board.stillsOnly === modelData.stills
                            onClicked: board.stillsOnly = modelData.stills
                        }
                    }
                }
                Row {
                    visible: board.shotCount > 0 && !scroll.compact
                    spacing: Ui.Metrics.sm
                    Ui.Text { anchors.verticalCenter: parent.verticalCenter; text: "Size"; role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary }
                    Ui.Slider {
                        objectName: "storyboardCardSize"
                        anchors.verticalCenter: parent.verticalCenter
                        width: Ui.Metrics.xxxl * 4
                        from: 24
                        to: 72
                        stepSize: 4
                        value: board.cardSize
                        accessibleName: "Cards at least " + board.cardSize + " characters wide"
                        onValuePreviewed: next => board.cardSize = Math.round(next / 4) * 4
                    }
                }
            }

            Ui.EmptyState {
                objectName: "storyboardEmpty"
                Layout.fillWidth: true
                visible: board.shotCount === 0
                title: "No shots yet"
                message: !board.localEdits ? "This storyboard has no shots." : "Add a shot to start your storyboard."
            }
            Ui.EmptyState {
                Layout.fillWidth: true
                visible: board.shotCount > 0 && board.visibleGroups.length === 0
                title: "No matching shots"
                message: "Try a different search."
            }

            // The grid: one block per scene, its header above its cards.
            Flow {
                id: grid
                objectName: "storyboardGrid"
                Layout.fillWidth: true
                spacing: Ui.Metrics.xl
                activeFocusOnTab: true
                Accessible.role: Accessible.Grouping
                Accessible.name: "Storyboard shots"
                Keys.onLeftPressed: board.step(-1)
                Keys.onRightPressed: board.step(1)
                Keys.onUpPressed: board.step(-cards.columns)
                Keys.onDownPressed: board.step(cards.columns)
                Keys.onReturnPressed: if (board.selectedShotId !== "" && board.localEdits) board.editShotRequested(board.selectedShotId)
                readonly property real charWidth: Ui.Typography.pixelSize(Ui.Typography.SansBody) * 0.55
                readonly property real minCard: Math.min(width, board.cardSize * charWidth)
                QtObject { id: cards; readonly property int columns: Math.max(1, Math.floor((grid.width + grid.spacing) / (grid.minCard + grid.spacing))) }
                GridReflow { id: shotReflow; columns: cards.columns; enabled: board.visibleCount > 0 }
                Repeater {
                    model: board.visibleGroups
                    delegate: ColumnLayout {
                        id: scene
                        required property var modelData
                        readonly property int columns: modelData.shots.length > 1 ? cards.columns : 1
                        objectName: "storyboardScene_" + modelData.number
                        width: modelData.shots.length > 1 ? grid.width : Math.min(grid.width, Math.max(grid.minCard, Math.min(grid.width, Math.max(80, board.cardSize) * grid.charWidth)) )
                        spacing: Ui.Metrics.xl
                        Accessible.role: Accessible.Grouping
                        Accessible.name: "Scene " + modelData.number
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs
                            RowLayout {
                                Layout.fillWidth: true
                                Layout.topMargin: Ui.Metrics.md
                                spacing: Ui.Metrics.md
                                Ui.Text { text: "Scene " + scene.modelData.number; role: Ui.Typography.MonoCaption; tone: Ui.Text.Secondary; Accessible.role: Accessible.Heading }
                                Ui.Text { Layout.fillWidth: true; visible: text !== ""; text: scene.modelData.slugline; role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; elide: Text.ElideRight }
                                Item { Layout.fillWidth: true; visible: scene.modelData.slugline === "" }
                            }
                            Ui.Separator { Layout.fillWidth: true }
                        }
                        GridLayout {
                            Layout.fillWidth: true
                            columns: scene.columns
                            columnSpacing: Ui.Metrics.xl
                            rowSpacing: Ui.Metrics.xl
                            Repeater {
                                model: scene.modelData.shots
                                delegate: Item {
                                    id: slot
                                    required property var modelData
                                    Layout.fillWidth: true
                                    Layout.preferredWidth: 1
                                    Layout.alignment: Qt.AlignTop
                                    implicitHeight: shotCard.implicitHeight
                                    transform: slotGlide.shift
                                    GridGlide { id: slotGlide; target: slot; active: shotReflow.active }
                                    property bool fresh: false
                                    Component.onCompleted: fresh = board.firstShow(slot.modelData.id)
                                    HoverHandler { id: slotHover }
                                    ShotCard {
                                        id: shotCard
                                        width: parent.width
                                        shot: slot.modelData
                                        cardIndex: board.shotModel ? slot.modelData.index : (board.orderIndex[slot.modelData.id] || 0)
                                        animateIn: slot.fresh
                                        boardDocument: board.document
                                        caption: board.shotModel ? slot.modelData.caption : (board.captions[slot.modelData.id] || "")
                                        mediaBrowser: board.mediaBrowser
                                        clipPlayer: board.clipPlayer
                                        selected: board.selectedShotId === slot.modelData.id
                                        stillsOnly: board.stillsOnly
                                        readOnly: !board.localEdits
                                        reorderable: board.canMove
                                        draggable: board.canMove && !board.searching
                                        dropTarget: board.dropTargetId === slot.modelData.id
                                        rendering: typeof board.renders.isShotRendering === "function"
                                            ? ((board.renders.activeRenderCount >= 0 || board.renders.queuedRenderCount >= 0)
                                               && board.renders.isShotRendering(slot.modelData.id))
                                            : false
                                        placeable: board.placeable
                                        boardId: String(board.workspace.resourceId || "")
                                        boardUpdatedAt: String(board.workspace.updatedAt || "")
                                        ratio: board.ratio
                                        Component.onCompleted: board.cardItems[slot.modelData.id] = shotCard
                                        Component.onDestruction: if (board.cardItems[slot.modelData.id] === shotCard) delete board.cardItems[slot.modelData.id]
                                        onSelectRequested: { board.select(slot.modelData.id); grid.forceActiveFocus() }
                                        onEditRequested: board.editShotRequested(slot.modelData.id)
                                        onRenderRequested: kind => board.openRender(kind, [slot.modelData.id])
                                        onCancelRenderRequested: {
                                            if (typeof board.renders.cancelShotRender === "function") board.renders.cancelShotRender(slot.modelData.id)
                                            else board.renders.cancel()
                                        }
                                        onPlaceAtPlayheadRequested: board.placeShotRequested(slot.modelData.id)
                                        onDuplicateRequested: board.duplicate(slot.modelData.id)
                                        onNudgeRequested: direction => board.nudge(slot.modelData.id, direction)
                                        onDeleteRequested: board.confirmDelete(slot.modelData.id)
                                        onFullscreenRequested: (kind, take) => viewer.openTake(kind, take)
                                        onDragStarted: board.dragShotId = slot.modelData.id
                                        onDragMoved: point => board.dragTo(point)
                                        onDragEnded: board.dropDragged()
                                        onMediaDropped: (kind, assetId, uri, dragText, urls) => board.handleCardMediaDrop(slot.modelData.id, kind, assetId, uri, dragText, urls)
                                    }
                                    // The + between cards inserts a shot after this one.
                                    Ui.ToolbarIconButton {
                                        objectName: "shotInsert_" + slot.modelData.id
                                        // Centred on the gap between this card and the next.
                                        anchors.horizontalCenter: parent.right
                                        anchors.horizontalCenterOffset: Ui.Metrics.md
                                        anchors.verticalCenter: parent.verticalCenter
                                        z: Ui.Metrics.layerOverlay
                                        visible: board.localEdits && !board.searching
                                        enabled: board.canEdit
                                        opacity: slotHover.hovered || activeFocus ? 1 : 0
                                        Behavior on opacity {
                                            enabled: !Ui.Theme.reducedMotion
                                            NumberAnimation { duration: Ui.Metrics.motionQuick; easing.type: Easing.OutCubic }
                                        }
                                        iconName: "add"
                                        text: "Insert a shot after " + (board.captions[slot.modelData.id] || "")
                                        onClicked: board.addShot(slot.modelData.id)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // The selected shot's inspector, under the grid.
            Rectangle {
                objectName: "shotInspector"
                Layout.fillWidth: true
                visible: !!board.activeShot
                implicitHeight: inspector.implicitHeight + 2 * Ui.Metrics.md
                radius: Ui.Metrics.radiusCard
                color: Ui.Theme.surfacePanel
                border.width: Ui.Metrics.border
                border.color: Ui.Theme.borderSubtle
                Flow {
                    id: inspector
                    x: Ui.Metrics.xl
                    y: Ui.Metrics.md
                    width: parent.width - 2 * Ui.Metrics.xl
                    spacing: Ui.Metrics.lg
                    readonly property var shot: board.activeShot || ({})
                    readonly property string scriptId: board.workspace.linkedScriptId
                    Ui.Text {
                        height: Ui.Metrics.standard
                        verticalAlignment: Text.AlignVCenter
                        text: "Shot " + ((inspector.shot.index || 0) + 1) + " selected"
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                    }
                    Ui.Text {
                        width: Math.min(inspector.width, Math.max(Ui.Metrics.xl * 15, implicitWidth))
                        height: Math.max(Ui.Metrics.standard, implicitHeight)
                        verticalAlignment: Text.AlignVCenter
                        wrapMode: Text.Wrap
                        text: (inspector.shot.action || "").trim() || "No action described"
                        role: Ui.Typography.SansLabel
                    }
                    Ui.Text { height: Ui.Metrics.standard; verticalAlignment: Text.AlignVCenter; text: "Appears in"; role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary }
                    Ui.EditorButton {
                        visible: inspector.scriptId !== "" && (inspector.shot.script_line_ids || []).length > 0
                        density: Ui.EditorButton.Compact
                        text: "Script"
                        description: "Open the script these shot lines come from"
                        onClicked: board.scriptRequested(inspector.scriptId)
                    }
                    Ui.Text {
                        visible: !(inspector.scriptId !== "" && (inspector.shot.script_line_ids || []).length > 0)
                        height: Ui.Metrics.standard
                        verticalAlignment: Text.AlignVCenter
                        text: "Nothing yet"
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Disabled
                    }
                    Ui.EditorButton {
                        objectName: "shotInspectorEdit"
                        visible: board.localEdits
                        enabled: board.canEdit
                        variant: Ui.EditorButton.Primary
                        text: "Edit"
                        description: "Open this shot's fields, takes, and script lines"
                        onClicked: board.editShotRequested(inspector.shot.id)
                    }
                    Ui.EditorButton {
                        visible: board.localEdits
                        variant: Ui.EditorButton.Flat
                        text: "Regenerate"
                        description: "Render a new still and choose its model"
                        loading: Draft.isGenerating(inspector.shot)
                        enabled: board.canEdit && !Draft.isGenerating(inspector.shot)
                        onClicked: board.openRender("image", [inspector.shot.id])
                    }
                    Ui.EditorButton {
                        objectName: "shotInspectorDelete"
                        visible: board.localEdits
                        variant: Ui.EditorButton.Flat
                        text: "Delete"
                        description: "Delete this shot"
                        enabled: board.canEdit && !Draft.isGenerating(inspector.shot)
                        onClicked: board.confirmDelete(inspector.shot.id)
                    }
                    Ui.ToolbarIconButton { iconName: "close"; text: "Clear shot selection"; onClicked: board.selectedShotId = "" }
                }
            }
        }
    }
        }
    }
}
