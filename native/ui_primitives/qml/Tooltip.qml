import QtQuick
import QtQuick.Controls.Basic
import NodeTool.UiPrimitives as Ui

ToolTip {
    id: root
    property Item trigger: null
    // Set when a host reads anchorPoint or triggerBounds while the tooltip is hidden.
    property bool followsTrigger: false
    parent: trigger ? trigger.Overlay.overlay : Overlay.overlay
    delay: Metrics.tooltipDelay
    padding: Metrics.sm
    margins: 0
    width: parent ? Math.min(implicitWidth, parent.width) : implicitWidth
    height: parent ? Math.min(implicitHeight, parent.height) : implicitHeight
    readonly property point anchorPoint: tracker.anchor
    readonly property rect triggerBounds: tracker.bounds
    x: Math.max(0, Math.min(parent ? parent.width - width : 0, anchorPoint.x))
    y: parent && anchorPoint.y + height <= parent.height ? anchorPoint.y : Math.max(0, anchorPoint.y - (trigger ? trigger.height : 0) - height)
    // A host that sets TooltipHost.routeToHost shows the text itself when this overlay cannot place it
    // beside the trigger, as in a QQuickWidget sized to a toolbar. The popup then stays invisible.
    readonly property bool fitsOverlay: !parent || (implicitWidth <= parent.width && (anchorPoint.y + implicitHeight <= parent.height || anchorPoint.y - (trigger ? trigger.height : 0) - implicitHeight >= 0))
    readonly property bool hosted: TooltipHost.routeToHost && !fitsOverlay
    property bool hostShowing: false
    opacity: hosted ? 0 : 1
    function syncHost(showing) {
        if (showing && hosted) {
            hostShowing = true
            TooltipHost.requested(text)
        } else if (hostShowing) {
            hostShowing = false
            TooltipHost.requested("")
        }
    }
    onHostedChanged: syncHost(visible)
    // A hidden tooltip keeps its last shown text, so a text change lays out nothing and an exit fade
    // keeps its words. Many hidden tooltips change text together when their buttons change state.
    property string shownText: ""
    onTextChanged: {
        if (visible) { shownText = text }
        if (hostShowing) syncHost(true)
    }
    // Hide on aboutToHide, not closed: the exit transition delays closed, so a stale hide would arrive after
    // the next tooltip's request and cancel it.
    onAboutToHide: syncHost(false)
    onAboutToShow: { shownText = text; tracker.prepare(); syncHost(true) }
    Ui.TooltipTracker {
        id: tracker
        trigger: root.trigger
        overlay: root.parent
        active: root.visible
        followsTrigger: root.followsTrigger
        onDismissed: root.close()
    }
    contentItem: Ui.Text { text: root.shownText; role: Typography.SansCaption; wrapMode: Text.Wrap; clip: true }
    background: Rectangle { color: Theme.surfaceOverlay; radius: Metrics.radiusOverlay; border.width: Metrics.border; border.color: Theme.borderControl }
}
