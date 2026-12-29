pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import NodeTool.UiPrimitives as Ui
import NodeTool.Media

// Reusable @ entity mention autocomplete popup for Ui.TextArea prompt fields.
// Stays non-focus-stealing so typing continues smoothly while navigating
// suggestions with Up/Down/Enter/Tab/Escape.
Ui.Popover {
    id: popup
    objectName: "entityMentionPopup"

    property Item targetArea: null
    property QtObject entitySource: null
    // JSON-encoded fallback list of {id, name, kind, descriptor?, imageUrl?} when entitySource is absent.
    property string entitiesJson: "[]"
    property bool mentionsEnabled: true
    property int activeIndex: 0
    property int triggerStart: -1
    property int triggerEnd: -1
    property string activeQuery: ""
    property bool suppressed: false
    property int suppressedStart: -1

    readonly property int matchCount: matchesModel.count

    signal mentionSelected(string entityId, string entityName, string updatedText, int newCursorPosition)

    focus: false
    modal: false
    returnFocusTo: null
    width: Math.min(Ui.Metrics.dialogCompactWidth, parent ? Math.max(Ui.Metrics.touch * 6, parent.width - 2 * Ui.Metrics.lg) : Ui.Metrics.dialogCompactWidth)
    height: matchesModel.count > 0
        ? Math.min(Ui.Metrics.touch * 5.5, matchesModel.count * Ui.Metrics.comfortable + 2 * Ui.Metrics.md)
        : Ui.Metrics.comfortable

    ListModel { id: matchesModel }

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

    function isBoundaryChar(ch) {
        return ch === " " || ch === "\t" || ch === "\n" || ch === "\r"
            || ch === "(" || ch === "[" || ch === "{" || ch === ","
            || ch === ";" || ch === ":" || ch === "\"" || ch === "'"
    }

    function extractTrigger(text, cursorPos) {
        const str = String(text || "")
        const pos = Math.max(0, Math.min(Number(cursorPos) || 0, str.length))
        let at = -1
        for (let i = pos - 1; i >= 0; --i) {
            const ch = str.charAt(i)
            if (ch === "\n" || ch === "\r") return null
            if (ch === "@") {
                if (i === 0 || isBoundaryChar(str.charAt(i - 1))) {
                    at = i
                }
                break
            }
            if (pos - i > 40) return null
        }
        if (at < 0) return null
        const query = str.slice(at + 1, pos)
        if (query.startsWith(" ")) return null
        return { start: at, end: pos, query: query }
    }

    function currentEntityRows() {
        const rows = []
        const seen = {}
        if (popup.entitySource && popup.entitySource.entities && typeof popup.entitySource.entities.length === "number") {
            const src = popup.entitySource.entities
            const urls = popup.entitySource.imageUrls || ({})
            for (let i = 0; i < src.length; ++i) {
                const row = src[i]
                if (!row || !row.id) continue
                const id = String(row.id)
                const refId = String(row.referenceAssetId || id)
                seen[id] = true
                rows.push({
                    id: id,
                    name: String(row.name || ""),
                    kind: String(row.kind || ""),
                    descriptor: String(row.descriptor || ""),
                    imageUrl: String(urls[refId] || row.imageUrl || "")
                })
            }
        }
        if (popup.entitiesJson !== "" && popup.entitiesJson !== "[]") {
            try {
                const parsed = JSON.parse(popup.entitiesJson)
                if (Array.isArray(parsed)) {
                    for (let j = 0; j < parsed.length; ++j) {
                        const item = parsed[j]
                        if (!item || !item.id) continue
                        const id = String(item.id)
                        if (seen[id]) continue
                        seen[id] = true
                        rows.push(item)
                    }
                }
            } catch (e) {}
        }
        return rows
    }

    function rebuildMatches(query) {
        matchesModel.clear()
        const raw = currentEntityRows()
        if (raw.length === 0) return
        const needle = String(query || "").trim().toLowerCase()
        const prefixMatches = []
        const otherMatches = []
        for (let i = 0; i < raw.length; ++i) {
            const row = raw[i]
            if (!row) continue
            const id = String(row.id || "")
            const name = String(row.name || "").trim()
            if (id === "" || name === "") continue
            const kind = String(row.kind || "")
            const descriptor = String(row.descriptor || "")
            const imageUrl = String(row.imageUrl || "")
            const nameLower = name.toLowerCase()
            const kindLower = kind.toLowerCase()
            const descLower = descriptor.toLowerCase()
            if (needle === "") {
                prefixMatches.push({ entityId: id, name: name, kind: kind, descriptor: descriptor, imageUrl: imageUrl })
            } else if (nameLower.startsWith(needle)) {
                prefixMatches.push({ entityId: id, name: name, kind: kind, descriptor: descriptor, imageUrl: imageUrl })
            } else if (nameLower.includes(needle) || kindLower.includes(needle) || descLower.includes(needle)) {
                otherMatches.push({ entityId: id, name: name, kind: kind, descriptor: descriptor, imageUrl: imageUrl })
            }
        }
        const combined = prefixMatches.concat(otherMatches)
        const limit = Math.min(combined.length, 24)
        for (let j = 0; j < limit; ++j) {
            matchesModel.append(combined[j])
        }
    }

    function positionNearCursor() {
        if (!popup.targetArea || !popup.parent) return
        const rect = popup.targetArea.cursorRectangle
        const origin = popup.targetArea.mapToItem(popup.parent, rect.x, rect.y)
        const belowY = origin.y + Math.max(rect.height, Ui.Metrics.standard) + Ui.Metrics.xs
        const aboveY = origin.y - popup.height - Ui.Metrics.xs
        const maxX = Math.max(0, popup.parent.width - popup.width - Ui.Metrics.sm)
        const maxY = Math.max(0, popup.parent.height - popup.height - Ui.Metrics.sm)
        popup.x = Math.max(Ui.Metrics.sm, Math.min(origin.x, maxX))
        popup.y = Math.max(Ui.Metrics.sm, Math.min(belowY + popup.height <= popup.parent.height ? belowY : aboveY, maxY))
    }

    function refresh() {
        if (!popup.mentionsEnabled || !popup.targetArea || !popup.targetArea.activeFocus
                || !popup.targetArea.enabled || popup.targetArea.readOnly) {
            if (popup.visible) popup.close()
            popup.triggerStart = -1
            popup.triggerEnd = -1
            popup.activeQuery = ""
            return
        }
        const trig = extractTrigger(popup.targetArea.text, popup.targetArea.cursorPosition)
        if (!trig) {
            popup.suppressed = false
            popup.suppressedStart = -1
            popup.triggerStart = -1
            popup.triggerEnd = -1
            popup.activeQuery = ""
            if (popup.visible) popup.close()
            return
        }
        if (popup.suppressed && popup.suppressedStart === trig.start) {
            if (popup.visible) popup.close()
            return
        }
        popup.suppressed = false
        popup.suppressedStart = -1
        popup.triggerStart = trig.start
        popup.triggerEnd = trig.end
        popup.activeQuery = trig.query
        rebuildMatches(trig.query)
        if (matchesModel.count === 0) {
            if (popup.visible) popup.close()
            return
        }
        if (popup.activeIndex < 0 || popup.activeIndex >= matchesModel.count) {
            popup.activeIndex = 0
        }
        positionNearCursor()
        if (!popup.visible) popup.open()
    }

    function dismissForCurrentTrigger() {
        popup.suppressed = true
        popup.suppressedStart = popup.triggerStart
        if (popup.visible) popup.close()
    }

    function acceptIndex(idx) {
        if (!popup.targetArea || idx < 0 || idx >= matchesModel.count) return false
        const row = matchesModel.get(idx)
        const text = String(popup.targetArea.text || "")
        const start = Math.max(0, Math.min(popup.triggerStart, text.length))
        const end = Math.max(start, Math.min(popup.triggerEnd, text.length))
        const before = text.slice(0, start)
        const after = text.slice(end)
        const needsSpace = after.length === 0 || !isBoundaryChar(after.charAt(0))
        const insertion = "@" + row.name + (needsSpace ? " " : "")
        const updated = before + insertion + after
        const newPos = before.length + insertion.length
        popup.close()
        popup.triggerStart = -1
        popup.triggerEnd = -1
        popup.activeQuery = ""
        popup.targetArea.text = updated
        popup.targetArea.cursorPosition = newPos
        popup.mentionSelected(row.entityId, row.name, updated, newPos)
        return true
    }

    function handleKey(event) {
        if (!popup.visible || matchesModel.count === 0) return false
        if (event.key === Qt.Key_Down) {
            popup.activeIndex = (popup.activeIndex + 1) % matchesModel.count
            mentionList.positionViewAtIndex(popup.activeIndex, ListView.Contain)
            event.accepted = true
            return true
        }
        if (event.key === Qt.Key_Up) {
            popup.activeIndex = (popup.activeIndex - 1 + matchesModel.count) % matchesModel.count
            mentionList.positionViewAtIndex(popup.activeIndex, ListView.Contain)
            event.accepted = true
            return true
        }
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Tab) {
            event.accepted = true
            popup.acceptIndex(popup.activeIndex)
            return true
        }
        if (event.key === Qt.Key_Escape) {
            event.accepted = true
            popup.dismissForCurrentTrigger()
            return true
        }
        return false
    }

    onEntitiesJsonChanged: if (popup.targetArea && popup.targetArea.activeFocus) Qt.callLater(popup.refresh)
    onEntitySourceChanged: if (popup.targetArea && popup.targetArea.activeFocus) Qt.callLater(popup.refresh)
    onMentionsEnabledChanged: if (!popup.mentionsEnabled && popup.visible) popup.close()

    Connections {
        target: popup.entitySource
        ignoreUnknownSignals: true
        function onEntitiesChanged() { if (popup.targetArea && popup.targetArea.activeFocus) Qt.callLater(popup.refresh) }
        function onChanged() { if (popup.targetArea && popup.targetArea.activeFocus) Qt.callLater(popup.refresh) }
    }

    Connections {
        target: popup.targetArea
        ignoreUnknownSignals: true
        function onTextChanged() { Qt.callLater(popup.refresh) }
        function onCursorPositionChanged() { Qt.callLater(popup.refresh) }
        function onActiveFocusChanged() { Qt.callLater(popup.refresh) }
    }

    contentItem: ListView {
        id: mentionList
        objectName: "entityMentionList"
        implicitWidth: popup.availableWidth
        implicitHeight: Math.min(Ui.Metrics.touch * 5, matchesModel.count * Ui.Metrics.comfortable)
        clip: true
        reuseItems: true
        cacheBuffer: Ui.Metrics.comfortable * 4
        boundsBehavior: Flickable.StopAtBounds
        model: matchesModel
        currentIndex: popup.activeIndex
        ScrollBar.vertical: Ui.ScrollBar {}

        delegate: Ui.ListRow {
            id: rowItem
            required property int index
            required property string entityId
            required property string name
            required property string kind
            required property string descriptor
            required property string imageUrl

            objectName: "entityMentionRow_" + rowItem.entityId
            width: mentionList.width
            height: Ui.Metrics.comfortable
            flat: true
            active: rowItem.index === popup.activeIndex
            accessibleName: rowItem.name + (rowItem.kind !== "" ? ", " + popup.kindLabel(rowItem.kind) : "")
            onClicked: popup.acceptIndex(rowItem.index)

            Rectangle {
                id: thumbBox
                x: Ui.Metrics.sm
                anchors.verticalCenter: parent.verticalCenter
                width: Ui.Metrics.compact
                height: Ui.Metrics.compact
                radius: Ui.Metrics.radiusControl
                color: Ui.Theme.surfaceInput
                border.width: Ui.Metrics.border
                border.color: Ui.Theme.borderSubtle

                StableImage {
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.border
                    visible: rowItem.imageUrl !== ""
                    source: rowItem.imageUrl
                    fillMode: Image.PreserveAspectCrop
                }
                Ui.Icon {
                    anchors.centerIn: parent
                    visible: rowItem.imageUrl === ""
                    name: popup.kindIcon(rowItem.kind)
                    size: Ui.Metrics.iconSm
                    tone: Ui.Text.Secondary
                }
            }

            Ui.Text {
                id: nameText
                anchors.left: thumbBox.right
                anchors.leftMargin: Ui.Metrics.sm
                anchors.right: kindChip.left
                anchors.rightMargin: Ui.Metrics.sm
                anchors.verticalCenter: parent.verticalCenter
                text: "@" + rowItem.name
                role: Ui.Typography.SansLabel
                elide: Text.ElideRight
            }

            Ui.Chip {
                id: kindChip
                anchors.right: parent.right
                anchors.rightMargin: Ui.Metrics.sm
                anchors.verticalCenter: parent.verticalCenter
                variant: Ui.Chip.Tone
                text: popup.kindLabel(rowItem.kind)
            }
        }
    }
}
