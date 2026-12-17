// nt-panel: slot=left id=effects order=11 title="Effects"
// The effects a clip can take. Double-click one to add it to the selection, or drag it onto a clip.
// Effect Controls edits an effect once it is on a clip, and the Color panel adds the grades.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import "../../src/edit/clipeffects/ClipEffectsCatalog.js" as Catalog
import "../Inspector/AudioEffectsKnobs.js" as AudioKnobs
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "effectsPanel"
    implicitWidth: 320
    implicitHeight: parent && parent.parent ? parent.parent.height : 480
    color: Ui.Theme.surfaceCanvas
    function editorAbove() {
        let item = parent
        while (item) {
            if (item.timeline !== undefined && item.clock !== undefined) return item
            item = item.parent
        }
        return null
    }
    function findGestures(item) {
        if (!item) return null
        if (item.gestures !== undefined) return item.gestures
        const children = item.children || []
        for (let i = 0; i < children.length; ++i) {
            const found = findGestures(children[i])
            if (found) return found
        }
        return null
    }
    property var editor: null
    property var gestures: null
    function attach() {
        editor = editorAbove()
        gestures = findGestures(editor)
    }
    Component.onCompleted: Qt.callLater(attach)
    onParentChanged: Qt.callLater(attach)
    readonly property var timelineModel: editor ? editor.timeline : null
    readonly property var selectionIds: gestures ? gestures.selection : []
    property var selectedClips: []
    function refreshSelection() { selectedClips=visible && timelineModel ? timelineModel.effectClips(selectionIds) : [] }
    onSelectionIdsChanged: refreshSelection()
    onTimelineModelChanged: refreshSelection()
    onVisibleChanged: refreshSelection()
    Connections {
        target: root.timelineModel
        function onChanged(changes) { if (changes.affectsClips(root.selectionIds) || changes.tracksChanged) root.refreshSelection() }
    }
    readonly property string audioReason: computeDisabledReason("audio")
    readonly property string videoReason: computeDisabledReason("video")
    property string status: ""
    property bool statusIsWarning: false

    function accepts(kind, clip) {
        const sound = clip.mediaType === "audio" || clip.mediaType === "midi"
        return kind === "audio" ? sound : !sound
    }
    function editable(clip) {
        return !clip.locked
    }
    function canApply(kind, clip) { return accepts(kind, clip) && editable(clip) }
    // Why double-clicking this kind of effect does nothing now, or "" when it works.
    function disabledReason(kind) { return kind === "audio" ? audioReason : videoReason }
    function computeDisabledReason(kind) {
        if (selectionIds.length === 0) return "Select a clip on the timeline first."
        const fitting = selectedClips.filter(clip => accepts(kind, clip))
        if (fitting.length === 0) return kind === "audio" ? "Select an audio clip for this effect." : "Select a video, image or text clip for this effect."
        if (!fitting.some(clip => editable(clip))) return "Unlock the clip or its track first."
        return ""
    }
    function applyTo(kind, type, label, clips) {
        const payload = kind === "audio"
            ? {audio: clips.map(clip => ({clipId: clip.id, type: type}))}
            : {visual: clips.map(clip => ({clipId: clip.id, effect: Catalog.makeEffect(type, ClipEffectsUi.newId())}))}
        if (!root.timelineModel || !root.timelineModel.applyEdit("applyClipEffects", payload)) return false
        statusIsWarning = false
        status = "Added " + label + (clips.length === 1 ? " to " + (clips[0].name || "the clip") : " to " + clips.length + " clips") + ". Edit it in Effect Controls."
        return true
    }
    function applyToSelection(kind, type, label) {
        const reason = disabledReason(kind)
        if (reason !== "") {
            statusIsWarning = true
            status = reason
            return false
        }
        return applyTo(kind, type, label, selectedClips.filter(clip => canApply(kind, clip)))
    }
    readonly property string query: search.text.trim().toLowerCase()
    // The kind of effect the list shows: "all", "video" or "audio".
    property string category: "all"
    function matching(list) { return list.filter(effect => effect.label.toLowerCase().includes(query)) }
    readonly property var videoEffects: category === "audio" ? [] : matching(Catalog.addableEffects)
    readonly property var audioEffects: category === "video" ? [] : matching(AudioKnobs.types.map(type => ({value: type, label: AudioKnobs.labels[type]})))
    function clearFilters() {
        search.text = ""
        category = "all"
    }

    // The search field and the kind filter sit above the list and do not scroll with it.
    Item {
        id: header
        objectName: "effectsPanelHeader"
        width: root.width
        height: filter.y + filter.height + Ui.Metrics.md
        Ui.TextField {
            id: search
            objectName: "effectsSearch"
            x: Ui.Metrics.lg
            y: Ui.Metrics.md
            width: Math.max(0, root.width - 2 * Ui.Metrics.lg)
            placeholderText: "Search effects"
            accessibleName: "Search effects"
            density: Ui.EditorButton.Compact
            leadingIcon: "search"
            clearable: true
        }
        Ui.SegmentedControl {
            id: filter
            objectName: "effectsPanelFilter"
            x: Ui.Metrics.lg
            y: search.y + search.height + Ui.Metrics.sm
            variant: Ui.SegmentedControl.Tray
            density: Ui.EditorButton.Compact
            accessibleName: "Show effects of this kind"
            optionNamePrefix: "effectsPanelFilter_"
            options: [{label: "All", value: "all"}, {label: "Video", value: "video"}, {label: "Audio", value: "audio"}]
            value: root.category
            onValueCommitted: next => root.category = next
        }
        Ui.Separator { y: parent.height - height; width: parent.width }
    }
    Flickable {
        id: viewport
        objectName: "effectsPanelViewport"
        // The viewport spans the panel, so the scroll bar sits on the panel edge inside the content padding.
        y: header.height
        width: root.width
        height: Math.max(0, footer.y - y)
        contentWidth: width
        contentHeight: content.y + content.height + Ui.Metrics.md
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: Ui.ScrollBar {}
        Column {
            id: content
            x: Ui.Metrics.lg
            y: Ui.Metrics.xs
            width: Math.max(0, viewport.width - 2 * Ui.Metrics.lg)
            InspectorSection {
                objectName: "effectsPanelVideo"
                width: parent.width
                title: "Video"
                meta: String(root.videoEffects.length)
                divider: false
                visible: root.videoEffects.length > 0
                Repeater {
                    model: root.videoEffects
                    delegate: EffectsPanelRow {
                        required property var modelData
                        objectName: "effectsAdd_" + modelData.value
                        width: parent.width
                        kind: "video"
                        effectType: modelData.value
                        label: modelData.label
                        panel: root
                    }
                }
            }
            InspectorSection {
                objectName: "effectsPanelAudio"
                width: parent.width
                title: "Audio"
                meta: String(root.audioEffects.length)
                divider: root.videoEffects.length > 0
                visible: root.audioEffects.length > 0
                Repeater {
                    model: root.audioEffects
                    delegate: EffectsPanelRow {
                        required property var modelData
                        objectName: "audioEffectsAdd-" + modelData.value
                        width: parent.width
                        kind: "audio"
                        effectType: modelData.value
                        label: modelData.label
                        panel: root
                    }
                }
            }
            Item {
                objectName: "effectsPanelNoMatch"
                width: parent.width
                height: visible ? noMatch.implicitHeight + 2 * Ui.Metrics.xxl : 0
                visible: root.videoEffects.length === 0 && root.audioEffects.length === 0
                Ui.EmptyState {
                    id: noMatch
                    anchors.horizontalCenter: parent.horizontalCenter
                    y: Ui.Metrics.xxl
                    maxTextWidth: Math.max(Ui.Metrics.panelWidth / 4, parent.width - Ui.Metrics.xl)
                    title: "No matching effects"
                    message: root.query !== "" ? "No " + (root.category === "all" ? "" : root.category + " ") + "effect name contains “" + search.text.trim() + "”."
                        : "No effects of this kind."
                    actionText: "Clear search"
                    onActionTriggered: root.clearFilters()
                }
            }
        }
    }
    Column {
        id: footer
        objectName: "effectsPanelFooter"
        y: root.height - height
        width: root.width
        bottomPadding: Ui.Metrics.md
        spacing: Ui.Metrics.md
        Ui.Separator { width: parent.width }
        Ui.Text {
            objectName: "effectsPanelStatus"
            x: Ui.Metrics.lg
            width: Math.max(0, parent.width - 2 * Ui.Metrics.lg)
            text: root.status !== "" ? root.status : "Double-click an effect to add it to the selection, or drag it onto a clip. The Color panel adds grades."
            wrapMode: Text.WordWrap
            role: Ui.Typography.SansCaption
            tone: root.statusIsWarning ? Ui.Text.Warning : Ui.Text.Secondary
        }
    }
}
