// nt-panel: slot=bottom id=activity order=95 title="Activity"
import QtQuick
import NodeTool.Timeline
import NodeTool.Activity as Activity

// The shared NodeTool.Activity panel over the timeline's two sources: the
// local render history and the server activity of the open timeline's project.
Activity.ActivityPanel {
    id: panel
    property var timeline: null
    readonly property var controller: serverActivity
    readonly property var localController: localActivity
    sources: [localActivity, serverActivity]
    ActivityController { id: serverActivity; timeline: panel.timeline }
    LocalActivity { id: localActivity; timeline: panel.timeline }
    function bindTimeline() {
        let ancestor = panel.parent
        while (ancestor) {
            if (ancestor.timeline !== undefined && ancestor.timeline) { panel.timeline = ancestor.timeline; return }
            ancestor = ancestor.parent
        }
    }
    Component.onCompleted: bindTimeline()
}
