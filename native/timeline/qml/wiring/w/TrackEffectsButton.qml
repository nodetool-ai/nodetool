pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls as Controls
import NodeTool.Timeline

TrackIconButton {
    id: button
    required property string trackId
    required property TimelineModel timeline
    readonly property bool expanded: TrackEffectsState.panelVisible && TrackEffectsState.expandedFxTrackId === trackId
    required property int effectCount
    required property bool hasEnabledEffects
    readonly property string toolTip: effectCount === 0 ? "Effects chain (empty)"
        : "Effects chain (" + effectCount + (effectCount === 1 ? " effect)" : " effects)")
    objectName: "track-fx-" + trackId
    iconKey: "graphicEq"
    tone: expanded || hasEnabledEffects ? "idle" : "dim"
    function editorAbove() {
        let p = parent
        while (p) {
            if (p.dockStore !== undefined && p.dockCanvas !== undefined) return p
            p = p.parent
        }
        return null
    }
    onClicked: {
        const editor = editorAbove()
        const store = editor ? editor.dockStore : null
        const canvas = editor ? editor.dockCanvas : null
        if (expanded) {
            TrackEffectsState.expandedFxTrackId = ""
            if (store) store.dispatch({type: "hide", panelId: "trackEffects"})
            return
        }
        TrackEffectsState.expandedFxTrackId = trackId
        if (canvas && store) {
            const fxGroup = canvas.groupIdOfPanel("trackEffects")
            const tracksGroup = canvas.groupIdOfPanel("tracks")
            if (fxGroup && fxGroup === tracksGroup) {
                const region = store.regionOfGroup(tracksGroup)
                const zone = region === "left" || region === "right" ? "bottom" : "right"
                store.splitPanelZone("trackEffects", region, tracksGroup, zone)
            }
            canvas.revealPanel("trackEffects")
        } else if (store) {
            store.dispatch({type: "reveal", panelId: "trackEffects"})
        }
    }
    activeFocusOnTab: true
    accessibleName: expanded ? "Hide effects chain" : "Show effects chain"
    description: toolTip
    Accessible.checkable: true
    Accessible.checked: expanded
}
