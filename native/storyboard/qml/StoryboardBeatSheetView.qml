pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Media
import "shotDraft.js" as Draft

// Structured beat-sheet view of a storyboard's scenes and shots.
// Uses a virtualized ListView with reusable delegates rather than a Repeater.
Item {
    id: root
    objectName: "storyboardBeatSheetView"

    property QtObject workspace: null
    property QtObject mediaBrowser: null
    property string selectedShotId: ""
    property string query: ""
    property bool readOnly: false
    property bool reorderable: !readOnly

    readonly property int shotCount: _shotCount
    readonly property int sceneCount: _sceneCount
    readonly property real totalDurationSeconds: _totalDurationSeconds

    signal shotSelected(string id)
    signal shotEditRequested(string id)
    signal addShotRequested(string sceneId)
    signal moveShotRequested(string id, int delta)

    property int _shotCount: 0
    property int _sceneCount: 0
    property real _totalDurationSeconds: 0

    function assetIdOf(ref) {
        if (!ref) {
            return ""
        }
        if (ref.asset_id) {
            return String(ref.asset_id)
        }
        const uri = ref.uri ? String(ref.uri) : ""
        return uri.startsWith("asset://") ? uri.slice(8) : ""
    }

    function formatTimecode(seconds) {
        const clamped = Math.max(0, Number(seconds) || 0)
        const totalTenths = Math.round(clamped * 10)
        const mins = Math.floor(totalTenths / 600)
        const secs = Math.floor((totalTenths % 600) / 10)
        const tenths = totalTenths % 10
        const secStr = (secs < 10 ? "0" : "") + secs
        return tenths === 0 ? (mins + ":" + secStr) : (mins + ":" + secStr + "." + tenths)
    }

    function formatDuration(seconds) {
        const value = Math.max(0, Number(seconds) || 0)
        if (value <= 0) {
            return "—"
        }
        return value.toFixed(value % 1 === 0 ? 0 : 1) + "s"
    }

    function statusLabelFor(shot) {
        if (Draft.isGenerating(shot)) {
            return shot.status === "clip_generating" ? "Rendering clip" : "Rendering still"
        }
        if (shot.status === "failed") {
            return "Failed"
        }
        if (shot.clip && (shot.clip.uri || shot.clip.asset_id)) {
            return "Clip"
        }
        if (shot.covered_by) {
            return "Covered"
        }
        if (shot.keyframe && (shot.keyframe.uri || shot.keyframe.asset_id)) {
            return "Still"
        }
        return "Planned"
    }

    function statusToneFor(statusLabel) {
        if (statusLabel === "Failed") {
            return Ui.Text.Error
        }
        if (statusLabel === "Clip") {
            return Ui.Text.Success
        }
        if (statusLabel === "Still" || statusLabel === "Rendering clip" || statusLabel === "Rendering still") {
            return Ui.Text.Info
        }
        return Ui.Text.Secondary
    }

    function matchesWords(haystack, words) {
        for (let i = 0; i < words.length; ++i) {
            if (!haystack.includes(words[i])) {
                return false
            }
        }
        return true
    }

    function sceneSluglineMap(scenes) {
        const map = {}
        const list = Draft.listOf(scenes)
        for (let i = 0; i < list.length; ++i) {
            const sc = list[i]
            if (sc && sc.id) {
                map[String(sc.id)] = String(sc.slugline || "")
            }
        }
        return map
    }

    function syncFromWorkspace() {
        rowsModel.clear()
        const rawWords = String(root.query || "").trim().toLowerCase().split(/\s+/)
        const words = []
        for (let w = 0; w < rawWords.length; ++w) {
            if (rawWords[w] !== "") {
                words.push(rawWords[w])
            }
        }

        let totalDuration = 0
        let globalShotNumber = 0
        let visibleShots = 0
        let visibleScenes = 0

        const typedShots = (root.workspace && root.workspace.shotModel) ? root.workspace.shotModel : null
        const typedScenes = (root.workspace && root.workspace.sceneModel) ? root.workspace.sceneModel : null

        if (typedShots && typedScenes) {
            const sceneTotal = typedScenes.count
            const shotTotal = typedShots.count
            let shotCursor = 0

            for (let g = 0; g < sceneTotal; ++g) {
                const sc = typedScenes.sceneAt(g)
                const sceneNumber = sc.number
                const sceneId = sc.id
                const slugline = sc.slugline
                const sceneShotTotal = sc.shotCount
                const matchedEntries = []
                let sceneDuration = 0

                for (let s = 0; s < sceneShotTotal && shotCursor < shotTotal; ++s) {
                    const sv = typedShots.shotAt(shotCursor)
                    shotCursor += 1
                    globalShotNumber += 1
                    const duration = sv.durationSeconds
                    const startAt = sv.startSeconds
                    totalDuration += duration

                    const titleText = sv.slug.trim()
                    const actionText = sv.action.trim()
                    const motionText = sv.motion.trim()
                    const dialogueText = sv.dialogue.trim()
                    const notesText = sv.notes.trim()
                    const haystack = (
                        "scene " + sceneNumber + " shot " + globalShotNumber + "\n" +
                        slugline + "\n" + titleText + "\n" + actionText + "\n" +
                        motionText + "\n" + dialogueText + "\n" + notesText
                    ).toLowerCase()

                    if (words.length > 0 && !matchesWords(haystack, words)) {
                        continue
                    }

                    const thumbId = sv.clipAssetId !== "" ? sv.clipAssetId : sv.keyframeAssetId
                    if (thumbId !== "" && root.mediaBrowser) {
                        root.mediaBrowser.requestThumbnail(thumbId)
                    }

                    sceneDuration += duration
                    matchedEntries.push({
                        rowType: "shot",
                        shotId: sv.id,
                        sceneId: sceneId,
                        sceneNumber: sceneNumber,
                        sceneSlugline: slugline,
                        shotNumber: globalShotNumber,
                        shotInScene: sv.shotNumberInScene,
                        sceneShotCount: sceneShotTotal,
                        title: titleText !== "" ? titleText : "Shot " + globalShotNumber,
                        action: actionText,
                        motion: motionText,
                        durationSeconds: duration,
                        startTimeSeconds: startAt,
                        statusLabel: sv.mediaStatus,
                        thumbnailAssetId: thumbId,
                        canMoveEarlier: s > 0,
                        canMoveLater: s < sceneShotTotal - 1
                    })
                }

                if (matchedEntries.length === 0) {
                    continue
                }

                visibleScenes += 1
                visibleShots += matchedEntries.length
                rowsModel.append({
                    rowType: "scene",
                    shotId: "",
                    sceneId: sceneId,
                    sceneNumber: sceneNumber,
                    sceneSlugline: slugline,
                    shotNumber: 0,
                    shotInScene: 0,
                    sceneShotCount: matchedEntries.length,
                    title: slugline !== "" ? slugline : "Scene " + sceneNumber,
                    action: "",
                    motion: "",
                    durationSeconds: sceneDuration,
                    startTimeSeconds: 0,
                    statusLabel: "",
                    thumbnailAssetId: "",
                    canMoveEarlier: false,
                    canMoveLater: false
                })

                for (let m = 0; m < matchedEntries.length; ++m) {
                    rowsModel.append(matchedEntries[m])
                }
            }
        } else {
            const res = root.workspace ? root.workspace.activeResourceJson() : null
            const doc = res && res.document ? res.document : null
            const rawShots = doc ? Draft.listOf(doc.shots) : []
            const rawScenes = doc && doc.screenplay ? Draft.listOf(doc.screenplay.scenes) : []
            const sluglines = sceneSluglineMap(rawScenes)
            const groups = Draft.sceneOrder(rawShots)
            let runningTime = 0

            for (let g = 0; g < groups.length; ++g) {
                const group = groups[g]
                const sceneNumber = g + 1
                const sceneId = String(group.sceneId || "")
                const slugline = sluglines[sceneId] || ""
                const matchedEntries = []
                let sceneDuration = 0

                for (let s = 0; s < group.shots.length; ++s) {
                    const shot = group.shots[s]
                    globalShotNumber += 1
                    const duration = Number(shot.duration_seconds) > 0 ? Number(shot.duration_seconds) : 0
                    const startAt = runningTime
                    runningTime += duration
                    totalDuration += duration

                    const titleText = String(shot.slug || "").trim()
                    const actionText = String(shot.action || "").trim()
                    const motionText = String(shot.motion || "").trim()
                    const dialogueText = String(shot.dialogue || "").trim()
                    const notesText = String(shot.notes || "").trim()
                    const haystack = (
                        "scene " + sceneNumber + " shot " + globalShotNumber + "\n" +
                        slugline + "\n" + titleText + "\n" + actionText + "\n" +
                        motionText + "\n" + dialogueText + "\n" + notesText
                    ).toLowerCase()

                    if (words.length > 0 && !matchesWords(haystack, words)) {
                        continue
                    }

                    const previewRef = (shot.clip && (shot.clip.uri || shot.clip.asset_id))
                        ? shot.clip
                        : (shot.keyframe && (shot.keyframe.uri || shot.keyframe.asset_id))
                            ? shot.keyframe
                            : null
                    const thumbId = assetIdOf(previewRef)
                    if (thumbId !== "" && root.mediaBrowser) {
                        root.mediaBrowser.requestThumbnail(thumbId)
                    }

                    sceneDuration += duration
                    const statusLabel = statusLabelFor(shot)
                    matchedEntries.push({
                        rowType: "shot",
                        shotId: String(shot.id || ""),
                        sceneId: sceneId,
                        sceneNumber: sceneNumber,
                        sceneSlugline: slugline,
                        shotNumber: globalShotNumber,
                        shotInScene: s + 1,
                        sceneShotCount: group.shots.length,
                        title: titleText !== "" ? titleText : "Shot " + globalShotNumber,
                        action: actionText,
                        motion: motionText,
                        durationSeconds: duration,
                        startTimeSeconds: startAt,
                        statusLabel: statusLabel,
                        thumbnailAssetId: thumbId,
                        canMoveEarlier: s > 0,
                        canMoveLater: s < group.shots.length - 1
                    })
                }

                if (matchedEntries.length === 0) {
                    continue
                }

                visibleScenes += 1
                visibleShots += matchedEntries.length
                rowsModel.append({
                    rowType: "scene",
                    shotId: "",
                    sceneId: sceneId,
                    sceneNumber: sceneNumber,
                    sceneSlugline: slugline,
                    shotNumber: 0,
                    shotInScene: 0,
                    sceneShotCount: matchedEntries.length,
                    title: slugline !== "" ? slugline : "Scene " + sceneNumber,
                    action: "",
                    motion: "",
                    durationSeconds: sceneDuration,
                    startTimeSeconds: 0,
                    statusLabel: "",
                    thumbnailAssetId: "",
                    canMoveEarlier: false,
                    canMoveLater: false
                })

                for (let m = 0; m < matchedEntries.length; ++m) {
                    rowsModel.append(matchedEntries[m])
                }
            }
        }

        root._shotCount = visibleShots
        root._sceneCount = visibleScenes
        root._totalDurationSeconds = totalDuration
    }

    function stepSelection(delta) {
        const total = rowsModel.count
        if (total === 0) {
            return
        }
        let currentIdx = -1
        for (let i = 0; i < total; ++i) {
            const entry = rowsModel.get(i)
            if (entry.rowType === "shot" && entry.shotId === root.selectedShotId) {
                currentIdx = i
                break
            }
        }
        let nextIdx = currentIdx < 0 ? (delta >= 0 ? 0 : total - 1) : currentIdx + delta
        while (nextIdx >= 0 && nextIdx < total && rowsModel.get(nextIdx).rowType !== "shot") {
            nextIdx += delta >= 0 ? 1 : -1
        }
        if (nextIdx >= 0 && nextIdx < total) {
            const chosen = rowsModel.get(nextIdx)
            if (chosen.rowType === "shot") {
                root.shotSelected(chosen.shotId)
                sheetList.positionViewAtIndex(nextIdx, ListView.Contain)
            }
        }
    }

    onWorkspaceChanged: syncFromWorkspace()
    onMediaBrowserChanged: if (root.mediaBrowser && rowsModel.count > 0) syncFromWorkspace()
    onQueryChanged: syncFromWorkspace()
    Component.onCompleted: syncFromWorkspace()

    Connections {
        target: root.workspace
        function onResourceChanged() {
            root.syncFromWorkspace()
        }
    }

    ListModel {
        id: rowsModel
    }

    readonly property bool wideColumns: width >= Ui.Metrics.dialogWidth

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.none

        // Header strip
        Ui.Surface {
            Layout.fillWidth: true
            variant: Ui.Surface.Panel
            implicitHeight: headerRow.implicitHeight + Ui.Metrics.xl

            RowLayout {
                id: headerRow
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.lg
                anchors.topMargin: Ui.Metrics.md
                anchors.bottomMargin: Ui.Metrics.md
                spacing: Ui.Metrics.md

                Ui.Text {
                    text: "Beat sheet"
                    role: Ui.Typography.SansTitle
                }
                Ui.Text {
                    Layout.fillWidth: true
                    text: root.shotCount + (root.shotCount === 1 ? " shot" : " shots") +
                        " · " + root.sceneCount + (root.sceneCount === 1 ? " scene" : " scenes") +
                        (root.totalDurationSeconds > 0 ? " · " + root.formatTimecode(root.totalDurationSeconds) : "")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                    textFormat: Text.PlainText
                }
                Ui.EditorButton {
                    objectName: "beatSheetAddShotButton"
                    visible: !root.readOnly
                    density: Ui.EditorButton.Compact
                    iconName: "add"
                    text: "Add shot"
                    onClicked: root.addShotRequested("")
                }
            }
        }

        // Column header bar
        Ui.Surface {
            Layout.fillWidth: true
            visible: rowsModel.count > 0
            variant: Ui.Surface.Canvas
            implicitHeight: Ui.Metrics.compact

            Item {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.lg

                Ui.Text {
                    x: Ui.Metrics.none
                    width: Ui.Metrics.touch + Ui.Metrics.md
                    anchors.verticalCenter: parent.verticalCenter
                    text: "#"
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }
                Ui.Text {
                    x: Ui.Metrics.touch + Ui.Metrics.lg
                    width: Ui.Metrics.touch + Ui.Metrics.xl
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Frame"
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }
                Ui.Text {
                    x: Ui.Metrics.touch * 2 + Ui.Metrics.xxxl
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.wideColumns ? "Beat & prompt" : "Shot"
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }
                Ui.Text {
                    id: headerActionsSpacer
                    anchors.right: parent.right
                    width: Ui.Metrics.touch + Ui.Metrics.touch + Ui.Metrics.md
                    visible: false
                    text: ""
                }
                Ui.Text {
                    id: headerStatusLabel
                    visible: root.wideColumns
                    anchors.right: headerActionsSpacer.left
                    anchors.rightMargin: Ui.Metrics.md
                    anchors.verticalCenter: parent.verticalCenter
                    width: Ui.Metrics.touch + Ui.Metrics.xl
                    horizontalAlignment: Text.AlignRight
                    text: "Status"
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }
                Ui.Text {
                    anchors.right: headerStatusLabel.visible ? headerStatusLabel.left : headerActionsSpacer.left
                    anchors.rightMargin: Ui.Metrics.md
                    anchors.verticalCenter: parent.verticalCenter
                    width: Ui.Metrics.touch
                    horizontalAlignment: Text.AlignRight
                    text: "Length"
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
            visible: rowsModel.count > 0
        }

        // Empty state or virtualized beat-sheet list
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            Ui.EmptyState {
                objectName: "beatSheetEmptyState"
                anchors.centerIn: parent
                width: Math.min(parent.width, Ui.Metrics.dialogCompactWidth)
                visible: rowsModel.count === 0
                title: root.query.trim() !== "" ? "No matching shots" : "No shots yet"
                message: root.query.trim() !== ""
                    ? "Try a different search filter."
                    : (root.readOnly ? "This storyboard has no shots." : "Add a shot to build out the beat sheet.")
                actionText: !root.readOnly && root.query.trim() === "" ? "Add first shot" : ""
                onActionTriggered: root.addShotRequested("")
            }

            ListView {
                id: sheetList
                objectName: "beatSheetListView"
                anchors.fill: parent
                visible: rowsModel.count > 0
                clip: true
                reuseItems: true
                cacheBuffer: Ui.Metrics.touch * 8
                boundsBehavior: Flickable.StopAtBounds
                spacing: Ui.Metrics.none
                model: rowsModel
                activeFocusOnTab: true
                Accessible.role: Accessible.List
                Accessible.name: "Storyboard beat sheet"
                ScrollBar.vertical: Ui.ScrollBar {}

                Keys.onUpPressed: root.stepSelection(-1)
                Keys.onDownPressed: root.stepSelection(1)
                Keys.onReturnPressed: if (root.selectedShotId !== "" && !root.readOnly) root.shotEditRequested(root.selectedShotId)

                delegate: Item {
                    id: rowContainer
                    required property int index
                    required property string rowType
                    required property string shotId
                    required property string sceneId
                    required property int sceneNumber
                    required property string sceneSlugline
                    required property int shotNumber
                    required property int shotInScene
                    required property int sceneShotCount
                    required property string title
                    required property string action
                    required property string motion
                    required property real durationSeconds
                    required property real startTimeSeconds
                    required property string statusLabel
                    required property string thumbnailAssetId
                    required property bool canMoveEarlier
                    required property bool canMoveLater

                    readonly property bool isScene: rowType === "scene"
                    readonly property bool isSelected: !isScene && shotId !== "" && shotId === root.selectedShotId

                    width: sheetList.width
                    height: isScene ? Ui.Metrics.comfortable : (Ui.Metrics.touch + Ui.Metrics.xl)

                    // Scene header row
                    Ui.Surface {
                        anchors.fill: parent
                        visible: rowContainer.isScene
                        variant: Ui.Surface.Overlay

                        Ui.Text {
                            id: sceneBadge
                            x: Ui.Metrics.lg
                            anchors.verticalCenter: parent.verticalCenter
                            text: "SCENE " + rowContainer.sceneNumber
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            textFormat: Text.PlainText
                        }

                        Ui.Text {
                            x: sceneBadge.x + sceneBadge.implicitWidth + Ui.Metrics.md
                            width: Math.max(0, sceneAddBtn.x - x - Ui.Metrics.md)
                            anchors.verticalCenter: parent.verticalCenter
                            text: rowContainer.sceneSlugline !== "" ? rowContainer.sceneSlugline : "Untitled scene"
                            role: Ui.Typography.SansLabel
                            tone: Ui.Text.Primary
                            elide: Text.ElideRight
                            textFormat: Text.PlainText
                        }

                        Ui.Text {
                            id: sceneMeta
                            anchors.right: sceneAddBtn.visible ? sceneAddBtn.left : parent.right
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            text: rowContainer.sceneShotCount + (rowContainer.sceneShotCount === 1 ? " shot" : " shots") +
                                (rowContainer.durationSeconds > 0 ? " · " + root.formatDuration(rowContainer.durationSeconds) : "")
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            textFormat: Text.PlainText
                        }

                        Ui.ToolbarIconButton {
                            id: sceneAddBtn
                            objectName: "beatSheetAddToScene_" + rowContainer.sceneNumber
                            visible: !root.readOnly
                            anchors.right: parent.right
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            iconName: "add"
                            text: "Add shot to scene " + rowContainer.sceneNumber
                            onClicked: root.addShotRequested(rowContainer.sceneId)
                        }
                    }

                    // Shot row
                    Ui.ListRow {
                        id: shotRow
                        objectName: rowContainer.isScene ? "" : ("beatSheetRow_" + rowContainer.shotId)
                        anchors.fill: parent
                        visible: !rowContainer.isScene
                        flat: true
                        active: rowContainer.isSelected
                        accessibleName: "Shot " + rowContainer.shotNumber + ", " + rowContainer.title
                        onClicked: root.shotSelected(rowContainer.shotId)
                        onDoubleClicked: if (!root.readOnly) root.shotEditRequested(rowContainer.shotId)

                        // Shot number + timecode
                        Item {
                            id: numCol
                            x: Ui.Metrics.lg
                            y: Ui.Metrics.sm
                            width: Ui.Metrics.touch + Ui.Metrics.md
                            height: parent.height - Ui.Metrics.lg

                            Ui.Text {
                                x: Ui.Metrics.none
                                y: Ui.Metrics.xs
                                width: parent.width
                                text: "#" + rowContainer.shotNumber
                                role: Ui.Typography.MonoLabel
                                tone: rowContainer.isSelected ? Ui.Text.Primary : Ui.Text.Secondary
                                textFormat: Text.PlainText
                            }
                            Ui.Text {
                                x: Ui.Metrics.none
                                anchors.bottom: parent.bottom
                                anchors.bottomMargin: Ui.Metrics.xs
                                width: parent.width
                                text: root.formatTimecode(rowContainer.startTimeSeconds)
                                role: Ui.Typography.MonoCaption
                                tone: Ui.Text.Disabled
                                textFormat: Text.PlainText
                            }
                        }

                        // Thumbnail
                        Rectangle {
                            id: thumbBox
                            x: Ui.Metrics.touch + Ui.Metrics.lg
                            anchors.verticalCenter: parent.verticalCenter
                            width: Ui.Metrics.touch + Ui.Metrics.xl
                            height: Ui.Metrics.comfortable
                            radius: Ui.Metrics.radiusControl
                            color: Ui.Theme.surfaceInput
                            border.width: Ui.Metrics.border
                            border.color: rowContainer.isSelected ? Ui.Theme.accentPrimary : Ui.Theme.borderSubtle

                            StableImage {
                                id: thumbImage
                                anchors.fill: parent
                                anchors.margins: Ui.Metrics.border
                                fillMode: Image.PreserveAspectCrop
                                source: root.mediaBrowser && rowContainer.thumbnailAssetId !== ""
                                    ? (root.mediaBrowser.thumbnails[rowContainer.thumbnailAssetId] || "")
                                    : ""
                                visible: source !== "" && status !== Image.Error
                            }
                            Ui.Icon {
                                anchors.centerIn: parent
                                visible: !thumbImage.visible
                                name: "image"
                                size: Ui.Metrics.iconSm
                                tone: Ui.Text.Disabled
                            }
                        }

                        // Action buttons on right edge
                        Row {
                            id: rowActions
                            anchors.right: parent.right
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: Ui.Metrics.micro

                            Ui.ToolbarIconButton {
                                objectName: rowContainer.isScene ? "" : ("beatSheetMoveUp_" + rowContainer.shotId)
                                visible: root.reorderable
                                enabled: rowContainer.canMoveEarlier
                                iconName: "arrowUpward"
                                text: "Move shot earlier"
                                onClicked: root.moveShotRequested(rowContainer.shotId, -1)
                            }
                            Ui.ToolbarIconButton {
                                objectName: rowContainer.isScene ? "" : ("beatSheetMoveDown_" + rowContainer.shotId)
                                visible: root.reorderable
                                enabled: rowContainer.canMoveLater
                                iconName: "arrowDownward"
                                text: "Move shot later"
                                onClicked: root.moveShotRequested(rowContainer.shotId, 1)
                            }
                            Ui.ToolbarIconButton {
                                objectName: rowContainer.isScene ? "" : ("beatSheetEdit_" + rowContainer.shotId)
                                visible: !root.readOnly
                                iconName: "editOutlined"
                                text: "Edit shot"
                                onClicked: root.shotEditRequested(rowContainer.shotId)
                            }
                        }

                        // Status badge
                        Ui.Chip {
                            id: statusBadge
                            visible: root.wideColumns
                            anchors.right: rowActions.left
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            variant: Ui.Chip.Tone
                            text: rowContainer.statusLabel
                            tone: root.statusToneFor(rowContainer.statusLabel)
                        }

                        // Duration
                        Ui.Text {
                            id: durationText
                            anchors.right: statusBadge.visible ? statusBadge.left : rowActions.left
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            width: Ui.Metrics.touch
                            horizontalAlignment: Text.AlignRight
                            text: root.formatDuration(rowContainer.durationSeconds)
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            textFormat: Text.PlainText
                        }

                        // Beat title + visual/motion prompt preview
                        Item {
                            id: textCol
                            x: thumbBox.x + thumbBox.width + Ui.Metrics.md
                            y: Ui.Metrics.sm
                            width: Math.max(0, durationText.x - x - Ui.Metrics.md)
                            height: parent.height - Ui.Metrics.lg

                            Ui.Text {
                                x: Ui.Metrics.none
                                y: Ui.Metrics.micro
                                width: parent.width
                                text: rowContainer.title
                                role: Ui.Typography.SansLabel
                                tone: Ui.Text.Primary
                                elide: Text.ElideRight
                                textFormat: Text.PlainText
                            }
                            Ui.Text {
                                x: Ui.Metrics.none
                                anchors.bottom: parent.bottom
                                anchors.bottomMargin: Ui.Metrics.micro
                                width: parent.width
                                text: rowContainer.action !== ""
                                    ? (rowContainer.motion !== "" ? rowContainer.action + " · Motion: " + rowContainer.motion : rowContainer.action)
                                    : (rowContainer.motion !== "" ? "Motion: " + rowContainer.motion : "No visual description yet")
                                role: Ui.Typography.SansCaption
                                tone: rowContainer.action !== "" || rowContainer.motion !== "" ? Ui.Text.Secondary : Ui.Text.Disabled
                                elide: Text.ElideRight
                                textFormat: Text.PlainText
                            }
                        }
                    }

                    Ui.Separator {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                    }
                }
            }
        }
    }
}
