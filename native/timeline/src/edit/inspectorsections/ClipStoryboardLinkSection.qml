pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

// The timeline Inspector's half of the storyboard <-> timeline clip link
// (matching ClipStoryboardLink.tsx / LinkShotDialog.tsx):
// - For a clip linked to a storyboard shot: displays a clickable shot badge that
//   jumps to the shot in the Storyboard panel.
// - For an unlinked, unlocked video clip without a script line: offers "Link to shot",
//   opening a storyboard/shot picker that invokes ShotWorkflow::link ("shot.link").
InspectorSection {
    id: root
    objectName: "inspectorStoryboardLink"
    property TimelineModel timelineModel: null
    property QtObject gestures: null
    property ClipInspectorController controller: null

    signal openShotRequested(string boardId, string shotId)
    signal shotLinked(string clipId, string boardId, string shotId)

    readonly property string clipId: controller ? controller.selectedClipId : ""
    readonly property string mediaType: controller ? controller.mediaType : ""
    readonly property bool clipLocked: !controller || controller.locked
    readonly property string scriptLineId: controller ? controller.scriptLineId : ""
    readonly property string storyboardBoardId: controller ? String(controller.clip.storyboardBoardId || "") : ""
    readonly property string storyboardShotId: controller ? String(controller.clip.storyboardShotId || "") : ""
    readonly property bool linked: storyboardBoardId !== "" && storyboardShotId !== ""
    readonly property bool canLink: !linked && clipId !== "" && mediaType === "video" && !clipLocked && scriptLineId === ""

    property string resolvedBoardId: ""
    property string resolvedShotId: ""
    property string resolvedShotLabel: ""

    readonly property string badgeText: {
        if (!linked) return ""
        if (resolvedBoardId === storyboardBoardId && resolvedShotId === storyboardShotId && resolvedShotLabel !== "") {
            return resolvedShotLabel
        }
        return "Shot " + storyboardShotId.slice(0, 8)
    }

    title: "Storyboard"
    defaultOpen: true
    visible: linked || canLink

    function formatShotLabel(shot) {
        const idx = Number(shot.index) || 0
        const num = idx + 1 < 10 ? "0" + (idx + 1) : String(idx + 1)
        const slug = String(shot.slug || "").trim()
        const action = String(shot.action || "").trim()
        const name = slug !== "" ? slug : (action !== "" ? action.slice(0, 48) : "Untitled shot")
        return "SH " + num + " · " + name
    }

    function editorAbove() {
        let item = parent
        while (item) {
            if (typeof item.openStoryResource === "function") return item
            item = item.parent
        }
        return null
    }

    function openLinkedShot() {
        if (!linked) return
        openShotRequested(storyboardBoardId, storyboardShotId)
        const host = editorAbove()
        if (host) {
            host.openStoryResource("storyboards", storyboardBoardId)
        }
    }

    function resolveFromBoard(board) {
        if (!board || String(board.id || "") !== storyboardBoardId) return
        const doc = board.document || {}
        const shots = doc.shots || []
        for (let i = 0; i < shots.length; ++i) {
            const shot = shots[i]
            if (shot && String(shot.id || "") === storyboardShotId) {
                resolvedBoardId = storyboardBoardId
                resolvedShotId = storyboardShotId
                resolvedShotLabel = formatShotLabel(shot)
                return
            }
        }
    }

    function isList(v) { return !!v && typeof v === "object" && typeof v.length === "number" }

    // Direct programmatic hook for tests and keyboard actions: invokes ShotWorkflow::link.
    function linkToBoardShot(board, shotId) {
        if (!canLink || !board || !shotId) return false
        linkDialogLoader.active = true
        if (!linkDialogLoader.item) return false
        return linkDialogLoader.item.performLink(board, shotId)
    }

    // Lazy metadata lookup: mounted ONLY when a linked clip is actually shown in the Inspector,
    // keeping idle Inspector listener counts at zero.
    Loader {
        id: badgeLookupLoader
        active: root.visible && root.linked && !!root.timelineModel
        sourceComponent: Item {
            id: lookupHost
            AssistController {
                id: lookupDocs
                objectName: "clipStoryboardLookup"
                timeline: root.timelineModel
                documentOnly: true
                linkedResourcesActive: false
                onChanged: {
                    if (!busy && result && typeof result === "object" && !root.isList(result)) {
                        root.resolveFromBoard(result)
                    }
                }
            }
            function fetchBoard() {
                if (root.storyboardBoardId !== "" && !lookupDocs.busy) {
                    lookupDocs.openStoryboard(root.storyboardBoardId)
                }
            }
            Component.onCompleted: Qt.callLater(fetchBoard)
            Connections {
                target: root
                function onStoryboardBoardIdChanged() { lookupHost.fetchBoard() }
                function onStoryboardShotIdChanged() {
                    if (lookupDocs.result && typeof lookupDocs.result === "object") {
                        root.resolveFromBoard(lookupDocs.result)
                    }
                }
            }
        }
    }

    InspectorRow {
        width: parent.width
        visible: root.linked
        label: "Shot"
        Ui.EditorButton {
            objectName: "clipStoryboardBadge"
            density: Ui.EditorButton.Compact
            iconName: "layers"
            text: root.badgeText
            description: "Open this shot in the Storyboard panel"
            onClicked: root.openLinkedShot()
        }
    }

    InspectorRow {
        width: parent.width
        visible: root.canLink
        label: "Shot"
        Ui.EditorButton {
            objectName: "clipLinkToShotButton"
            density: Ui.EditorButton.Compact
            iconName: "link"
            text: "Link to shot"
            description: "Link this video clip to a storyboard shot"
            onClicked: {
                linkDialogLoader.active = true
                if (linkDialogLoader.item) linkDialogLoader.item.openPicker()
            }
        }
    }

    // Lazy LinkShotDialog: created only when the user opens "Link to shot".
    Loader {
        id: linkDialogLoader
        objectName: "clipLinkShotDialogLoader"
        active: false
        sourceComponent: Ui.Dialog {
            id: dialog
            objectName: "clipLinkShotDialog"
            title: "Link to shot"
            width: parent ? Math.min(Ui.Metrics.dialogCompactWidth, parent.width) : Ui.Metrics.dialogCompactWidth

            property string selectedBoardId: ""
            property string selectedShotId: ""
            property string linkError: ""
            property int boardsRevision: 0
            property int shotsRevision: 0

            ListModel { id: boardListModel }
            ListModel { id: shotListModel }

            AssistController {
                id: pickerDocs
                objectName: "linkShotDocuments"
                timeline: dialog.opened ? root.timelineModel : null
                documentOnly: true
                linkedResourcesActive: false
                onChanged: {
                    if (busy) return
                    if (root.isList(result)) {
                        dialog.loadBoardList(result)
                    } else if (result && typeof result === "object" && String(result.id || "") === dialog.selectedBoardId && dialog.selectedBoardId !== "") {
                        dialog.loadBoardShots(result)
                    }
                }
            }

            ShotWorkflow {
                id: linker
                objectName: "linkShotWorkflow"
                timeline: root.timelineModel
            }

            function openPicker() {
                selectedBoardId = ""
                selectedShotId = ""
                linkError = ""
                boardListModel.clear()
                shotListModel.clear()
                boardsRevision = boardsRevision + 1
                shotsRevision = shotsRevision + 1
                open()
                if (root.timelineModel) pickerDocs.listStoryboards()
            }

            function loadBoardList(rows) {
                boardListModel.clear()
                for (let i = 0; i < rows.length; ++i) {
                    const item = rows[i]
                    if (!item || !item.id) continue
                    boardListModel.append({
                        boardId: String(item.id),
                        name: String(item.name || "Untitled storyboard")
                    })
                }
                boardsRevision = boardsRevision + 1
            }

            function loadBoardShots(board) {
                shotListModel.clear()
                const doc = board && board.document ? board.document : {}
                const rawShots = doc.shots || []
                const sorted = []
                for (let i = 0; i < rawShots.length; ++i) {
                    if (rawShots[i] && rawShots[i].id) sorted.push(rawShots[i])
                }
                sorted.sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0))
                for (let i = 0; i < sorted.length; ++i) {
                    const shot = sorted[i]
                    shotListModel.append({
                        shotId: String(shot.id),
                        label: root.formatShotLabel(shot)
                    })
                }
                shotsRevision = shotsRevision + 1
            }

            function boardSelectOptions() {
                void boardsRevision
                const placeholder = pickerDocs.busy && boardListModel.count === 0
                    ? "Loading storyboards…"
                    : boardListModel.count === 0
                        ? "No storyboards available"
                        : "Choose a storyboard"
                const options = [{value: "", label: placeholder}]
                for (let i = 0; i < boardListModel.count; ++i) {
                    const row = boardListModel.get(i)
                    options.push({value: row.boardId, label: row.name})
                }
                return options
            }

            function shotSelectOptions() {
                void shotsRevision
                const placeholder = selectedBoardId === ""
                    ? "Choose a storyboard first"
                    : pickerDocs.busy && shotListModel.count === 0
                        ? "Loading shots…"
                        : shotListModel.count === 0
                            ? "No shots on this storyboard"
                            : "Choose a shot"
                const options = [{value: "", label: placeholder}]
                for (let i = 0; i < shotListModel.count; ++i) {
                    const row = shotListModel.get(i)
                    options.push({value: row.shotId, label: row.label})
                }
                return options
            }

            function selectBoard(nextBoardId) {
                selectedBoardId = nextBoardId
                selectedShotId = ""
                linkError = ""
                shotListModel.clear()
                shotsRevision = shotsRevision + 1
                if (nextBoardId !== "" && root.timelineModel) {
                    pickerDocs.openStoryboard(nextBoardId)
                }
            }

            function performLink(boardObj, shotId) {
                linkError = ""
                if (!boardObj || !shotId || root.clipId === "") return false
                const ok = linker.link(boardObj, root.clipId, shotId)
                if (!ok) {
                    linkError = "Could not link clip to this shot."
                    return false
                }
                const boardId = String(boardObj.id || "")
                root.shotLinked(root.clipId, boardId, shotId)
                return true
            }

            contentItem: ColumnLayout {
                spacing: Ui.Metrics.md
                Ui.Text {
                    Layout.fillWidth: true
                    wrapMode: Text.WordWrap
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    text: "Link this video clip and its linked audio to a storyboard shot so it follows the shot's selected take."
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Ui.Text { text: "Storyboard"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                    Ui.Select {
                        objectName: "linkShotBoardSelect"
                        Layout.fillWidth: true
                        accessibleName: "Storyboard"
                        value: dialog.selectedBoardId
                        options: dialog.boardSelectOptions()
                        enabled: !pickerDocs.busy || boardListModel.count > 0
                        onValueCommitted: next => dialog.selectBoard(String(next))
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Ui.Text { text: "Shot"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
                    Ui.Select {
                        objectName: "linkShotShotSelect"
                        Layout.fillWidth: true
                        accessibleName: "Shot"
                        value: dialog.selectedShotId
                        options: dialog.shotSelectOptions()
                        enabled: dialog.selectedBoardId !== "" && !pickerDocs.busy
                        onValueCommitted: next => dialog.selectedShotId = String(next)
                    }
                }
                Ui.Text {
                    objectName: "linkShotError"
                    Layout.fillWidth: true
                    visible: text !== ""
                    text: dialog.linkError !== "" ? dialog.linkError : pickerDocs.error
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Error
                    wrapMode: Text.WordWrap
                }
            }
            footer: RowLayout {
                spacing: Ui.Metrics.sm
                Item { Layout.fillWidth: true }
                Ui.EditorButton { Layout.bottomMargin: Ui.Metrics.xl; text: "Cancel"; onClicked: dialog.close() }
                Ui.EditorButton {
                    objectName: "linkShotConfirm"
                    Layout.bottomMargin: Ui.Metrics.xl
                    Layout.rightMargin: Ui.Metrics.xl
                    variant: Ui.EditorButton.Primary
                    text: "Link"
                    enabled: dialog.selectedBoardId !== "" && dialog.selectedShotId !== "" && !pickerDocs.busy && !linker.busy
                    onClicked: {
                        if (dialog.performLink(pickerDocs.result, dialog.selectedShotId)) {
                            dialog.close()
                        }
                    }
                }
            }
        }
    }
}
