// nt-panel: slot=bottom id=activity order=95 title="Activity"
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "activityPanel"
    property string filterState: "All"
    property var timeline: null
    property var controller: serverActivity
    property var localController: localActivity
    readonly property var activeStatuses: ["running", "scheduled", "queued", "pending", "submitted", "processing", "cancelling", "recovering", "needs_attention", "accepted", "submitting", "submission_unknown"]
    readonly property var failedStatuses: ["failed", "error", "interrupted", "unobserved", "needs_attention", "unavailable"]
    readonly property var allRows: localController.rows.concat(controller.rows)
    readonly property var filteredRows: allRows.filter(row => {
        const query = search.text.toLowerCase().trim()
        const matchesText = !query || [row.title, row.id, row.detail, row.kind, row.status, row.source].join(" ").toLowerCase().indexOf(query) >= 0
        const active = panel.activeStatuses.indexOf(row.status) >= 0
        return matchesText && (panel.filterState === "All" || (panel.filterState === "Active" ? active : panel.failedStatuses.indexOf(row.status) >= 0))
    })
    ActivityController { id: serverActivity; timeline: panel.timeline; active: panel.visible }
    LocalActivity { id: localActivity; timeline: panel.timeline }
    function bindTimeline() {
        let ancestor = panel.parent
        while (ancestor) {
            if (ancestor.timeline !== undefined && ancestor.timeline) { panel.timeline = ancestor.timeline; return }
            ancestor = ancestor.parent
        }
    }
    // An ISO time as the local clock, with the date when it is not today.
    function clock(iso) {
        if (!iso) return ""
        const when = new Date(iso)
        if (isNaN(when.getTime())) return iso
        return when.toDateString() === new Date().toDateString()
            ? Qt.formatTime(when, "HH:mm:ss") : Qt.formatDateTime(when, "d MMM HH:mm")
    }
    function statusLabel(status) {
        const text = String(status || "").replace(/_/g, " ")
        return text.charAt(0).toUpperCase() + text.slice(1)
    }
    Component.onCompleted: bindTimeline()
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.md
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.none
                Ui.Text { objectName: "activityTitle"; Layout.fillWidth: true; role: Ui.Typography.SansLabel; text: "Background activity"; elide: Text.ElideRight }
                Ui.Text {
                    Layout.fillWidth: true
                    visible: text !== ""
                    text: panel.controller.scopeLabel
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                }
            }
            Ui.ToolbarIconButton {
                objectName: "activityRefresh"
                iconName: "refresh"
                loading: panel.controller.busy
                enabled: !panel.controller.busy
                disabledReason: "Refreshing activity."
                accessibleName: "Refresh background activity"
                onClicked: panel.controller.refresh()
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Ui.TextField {
                id: search
                objectName: "activitySearch"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                density: Ui.EditorButton.Compact
                leadingIcon: "search"
                clearable: true
                placeholderText: "Search activity"
                accessibleName: "Search activity"
                selectByMouse: true
            }
            Ui.Select {
                id: stateFilter
                objectName: "activityFilter"
                density: Ui.EditorButton.Compact
                options: [{label: "All", value: "All"}, {label: "Active", value: "Active"}, {label: "Failures", value: "Failures"}]
                value: panel.filterState
                accessibleName: "Filter activity by state"
                onValueCommitted: next => panel.filterState = next
            }
        }
        Ui.Banner {
            objectName: "activityError"
            readonly property string text: [panel.controller.error, panel.localController.error].filter(value => !!value).join("\n")
            Layout.fillWidth: true
            visible: text !== ""
            status: Ui.Status.Warning
            message: text
            retryable: panel.controller.error !== "" && !panel.controller.busy
            onRetryRequested: panel.controller.refresh()
            Accessible.role: Accessible.AlertMessage
        }
        ListView {
            id: activityList
            objectName: "activityList"
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            spacing: Ui.Metrics.sm
            boundsBehavior: Flickable.StopAtBounds
            model: panel.filteredRows
            ScrollBar.vertical: Ui.ScrollBar {}
            header: Item {
                width: ListView.view.width
                height: lastChecked.visible ? lastChecked.implicitHeight + Ui.Metrics.sm : 0
                Ui.Text {
                    id: lastChecked
                    width: parent.width
                    visible: !!panel.controller.lastUpdated
                    text: "Server checked " + panel.clock(panel.controller.lastUpdated)
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                }
            }
            delegate: Rectangle {
                id: card
                required property var modelData
                required property int index
                readonly property bool running: panel.activeStatuses.indexOf(modelData.status) >= 0
                readonly property bool failed: panel.failedStatuses.indexOf(modelData.status) >= 0
                readonly property bool succeeded: ["done", "completed", "complete", "succeeded", "success", "ready"].indexOf(modelData.status) >= 0
                objectName: "activityRow_" + index
                width: ListView.view.width
                height: content.implicitHeight + Ui.Metrics.lg * 2
                radius: Ui.Metrics.radiusCard
                color: Ui.Theme.surfacePanel
                border.width: Ui.Metrics.border
                border.color: card.failed ? Ui.Theme.borderError : Ui.Theme.borderSubtle
                ColumnLayout {
                    id: content
                    anchors { left: parent.left; right: parent.right; top: parent.top; margins: Ui.Metrics.lg }
                    spacing: Ui.Metrics.xs
                    // State mark, title and status on one line.
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Ui.Metrics.sm
                        Item {
                            Layout.preferredWidth: Ui.Metrics.iconSm
                            Layout.preferredHeight: Ui.Metrics.iconSm
                            Layout.alignment: Qt.AlignVCenter
                            Ui.BusyIndicator {
                                anchors.fill: parent
                                visible: card.running
                                running: visible
                                accessibleName: "Running"
                            }
                            Ui.Icon {
                                anchors.centerIn: parent
                                visible: !card.running && (card.failed || card.succeeded)
                                name: card.failed ? "error" : "check"
                                size: Ui.Metrics.iconSm
                                tone: card.failed ? Ui.Text.Error : Ui.Text.Success
                            }
                            Ui.StatusDot {
                                anchors.centerIn: parent
                                visible: !card.running && !card.failed && !card.succeeded
                                active: false
                            }
                        }
                        Ui.Text {
                            Layout.fillWidth: true
                            text: card.modelData.title
                            role: Ui.Typography.SansLabel
                            elide: Text.ElideRight
                        }
                        Ui.Text {
                            text: panel.statusLabel(card.modelData.status)
                            role: Ui.Typography.SansCaption
                            tone: card.failed ? Ui.Text.Error : card.succeeded ? Ui.Text.Success : Ui.Text.Secondary
                        }
                    }
                    Ui.Text {
                        Layout.fillWidth: true
                        text: card.modelData.source + (card.modelData.stale ? " (last known)" : "") + " · " + card.modelData.kind
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        wrapMode: Text.Wrap
                    }
                    Ui.Text {
                        Layout.fillWidth: true
                        visible: text !== ""
                        text: card.modelData.detail || ""
                        role: Ui.Typography.SansCaption
                        tone: card.failed ? Ui.Text.Error : Ui.Text.Secondary
                        wrapMode: Text.Wrap
                    }
                    Ui.Progress {
                        objectName: "activityProgress_" + card.index
                        Layout.fillWidth: true
                        visible: card.modelData.progress >= 0
                        value: Math.max(0, Math.min(1, card.modelData.progress))
                        accessibleName: "Reported progress"
                    }
                    Ui.TextArea {
                        objectName: "activityId_" + card.index
                        Layout.fillWidth: true
                        value: card.modelData.id
                        role: Ui.Typography.MonoCaption
                        variant: Ui.TextArea.Plain
                        readOnly: true
                        selectByMouse: true
                        wrapMode: TextEdit.WrapAnywhere
                        accessibleName: "Activity ID " + text
                    }
                    // Cost, time and the action on the last line.
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Ui.Metrics.md
                        Ui.Text {
                            Layout.fillWidth: true
                            text: "Cost " + card.modelData.cost
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            elide: Text.ElideRight
                        }
                        Ui.Text {
                            visible: text !== ""
                            text: panel.clock(card.modelData.updatedAt || "")
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                        }
                        Ui.EditorButton {
                            objectName: "activityCancel_" + card.index
                            text: "Cancel"
                            density: Ui.EditorButton.Compact
                            visible: !!card.modelData.cancellable
                            enabled: card.modelData.source === "Local" || (!panel.controller.busy && panel.controller.connected)
                            disabledReason: panel.controller.connected ? "Wait for the refresh to finish." : "Reconnect to the server to cancel this job."
                            accessibleName: "Cancel " + card.modelData.title
                            onClicked: {
                                if (card.modelData.source === "Local") { panel.localController.cancel(card.modelData.id) }
                                else { panel.controller.cancel(card.modelData.id, card.modelData.source) }
                            }
                        }
                    }
                }
            }
            ColumnLayout {
                anchors.centerIn: parent
                width: parent.width - Ui.Metrics.xl * 2
                visible: activityList.count === 0
                spacing: Ui.Metrics.md
                Ui.BusyIndicator {
                    Layout.alignment: Qt.AlignHCenter
                    visible: panel.controller.busy
                    running: visible
                    accessibleName: "Loading activity"
                }
                Ui.Icon {
                    Layout.alignment: Qt.AlignHCenter
                    visible: !panel.controller.busy
                    name: panel.allRows.length ? "search" : panel.controller.error ? "warning" : "schedule"
                    size: Ui.Metrics.iconLg
                    tone: panel.controller.error && !panel.allRows.length ? Ui.Text.Warning : Ui.Text.Secondary
                }
                Ui.Text {
                    objectName: "activityEmpty"
                    Layout.fillWidth: true
                    text: panel.controller.busy ? "Loading activity…" : panel.allRows.length ? "No activity matches this filter." : panel.controller.error ? "Activity could not be refreshed. Retry when the server is available." : "No background activity yet. Renders, proxies, and generations appear here."
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                    wrapMode: Text.Wrap
                    horizontalAlignment: Text.AlignHCenter
                }
                Ui.EditorButton {
                    Layout.alignment: Qt.AlignHCenter
                    // The header already has a refresh button, so only filtered rows need an action here.
                    visible: !panel.controller.busy && panel.allRows.length > 0
                    text: "Clear filters"
                    density: Ui.EditorButton.Compact
                    onClicked: { search.clear(); panel.filterState = "All" }
                }
            }
        }
        Ui.EditorButton {
            objectName: "activityMore"
            Layout.alignment: Qt.AlignHCenter
            visible: panel.controller.hasMore
            enabled: !panel.controller.busy
            text: "Load older activity"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            onClicked: panel.controller.loadMore()
        }
    }
}
