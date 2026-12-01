pragma ComponentBehavior: Bound
// nt-panel: slot=laneOverlay id=automationCurve order=100 title="Automation"
import QtQuick
import NodeTool.Timeline
import "automationTargets.js" as Targets
Item {
    id: root
    property TimelineModel timeline: null
    property string trackId: ""
    property string trackType: ""
    property bool locked: false
    // JSON data from the document, controller, or shared JavaScript API.
    property var track: ({})
    property TimelineViewState viewState: null
    property ClipGestureController gestures: null
    readonly property string effectiveTrackId: trackId !== "" ? trackId : (track.id || "")
    readonly property string effectiveTrackType: trackType !== "" ? trackType : (track.type || "")
    readonly property bool active: AutomationUIState.showAutomation
        && (effectiveTrackType === "audio" || effectiveTrackType === "midi"
            || effectiveTrackType === "video" || effectiveTrackType === "overlay")
    // JSON data from the document, controller, or shared JavaScript API.
    readonly property var currentTrack: !active ? ({}) : (controller.hasChannel ? controller.channel : track)
    readonly property string shown: active ? AutomationUIState.shownKey(currentTrack) : ""
    // JSON data from the document, controller, or shared JavaScript API.
    readonly property var spec: active ? (Targets.automationTargetSpecs(currentTrack).find(s => s.key === shown) || null) : null
    AutomationController { id: controller; timeline: root.active ? root.timeline : null; trackId: root.effectiveTrackId }
    Loader {
        anchors.fill: parent
        active: root.active && root.spec !== null
        sourceComponent: AutomationLaneView {
            timeline: root.timeline
            track: root.currentTrack
            lane: (root.currentTrack.automation || []).find(l => Targets.key(l.target) === root.shown) || {id:"shown:"+root.shown,target:root.spec.target,points:[]}
            mainLane: true
            msPerPx: root.viewState ? root.viewState.msPerPx : 10
            viewportLeft: root.viewState ? root.viewState.scrollLeftPx : 0
            viewportWidth: root.viewState ? root.viewState.viewportWidthPx : width
        }
    }
}
