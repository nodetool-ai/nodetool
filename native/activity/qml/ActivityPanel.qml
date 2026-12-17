pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import NodeTool.Activity
import NodeTool.UiPrimitives as Ui

// The background activity list: search, state filter, the rows of every
// source, refresh, paging and cancellation. A host passes its
// ActivitySource objects in `sources`. Polling runs while the panel shows.
Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "activityPanel"
    property alias sources: feed.sources
    readonly property alias model: feed
    property alias filterState: feed.filterState
    ActivityModel {
        id: feed
        active: panel.visible
        searchText: search.text
    }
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
                    text: feed.scopeLabel
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                }
            }
            Ui.ToolbarIconButton {
                objectName: "activityRefresh"
                iconName: "refresh"
                loading: feed.busy
                enabled: !feed.busy
                disabledReason: "Refreshing activity."
                accessibleName: "Refresh background activity"
                onClicked: feed.refresh()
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
                objectName: "activityFilter"
                density: Ui.EditorButton.Compact
                options: [{label: "All", value: "All"}, {label: "Active", value: "Active"}, {label: "Failures", value: "Failures"}]
                value: feed.filterState
                accessibleName: "Filter activity by state"
                onValueCommitted: next => feed.filterState = next
            }
        }
        Ui.Banner {
            objectName: "activityError"
            readonly property string text: feed.error
            Layout.fillWidth: true
            visible: text !== ""
            status: Ui.Status.Warning
            message: text
            retryable: feed.retryable
            onRetryRequested: feed.refresh()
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
            model: feed
            ScrollBar.vertical: Ui.ScrollBar {}
            header: Item {
                width: ListView.view.width
                height: lastChecked.visible ? lastChecked.implicitHeight + Ui.Metrics.sm : 0
                Ui.Text {
                    id: lastChecked
                    width: parent.width
                    visible: !!feed.lastUpdated
                    text: "Server checked " + feed.clock(feed.lastUpdated)
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                }
            }
            delegate: ActivityRow {
                width: ListView.view.width
                onCancelRequested: feed.cancel(index)
            }
            ColumnLayout {
                anchors.centerIn: parent
                width: parent.width - Ui.Metrics.xl * 2
                visible: activityList.count === 0
                spacing: Ui.Metrics.md
                Ui.BusyIndicator {
                    Layout.alignment: Qt.AlignHCenter
                    visible: feed.busy
                    running: visible
                    accessibleName: "Loading activity"
                }
                Ui.Icon {
                    Layout.alignment: Qt.AlignHCenter
                    visible: !feed.busy
                    name: feed.totalCount ? "search" : feed.error ? "warning" : "schedule"
                    size: Ui.Metrics.iconLg
                    tone: feed.error && !feed.totalCount ? Ui.Text.Warning : Ui.Text.Secondary
                }
                Ui.Text {
                    objectName: "activityEmpty"
                    Layout.fillWidth: true
                    text: feed.busy ? "Loading activity…" : feed.totalCount ? "No activity matches this filter." : feed.error ? "Activity could not be refreshed. Retry when the server is available." : "No background activity yet. Renders, proxies, and generations appear here."
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                    wrapMode: Text.Wrap
                    horizontalAlignment: Text.AlignHCenter
                }
                Ui.EditorButton {
                    Layout.alignment: Qt.AlignHCenter
                    // The header already has a refresh button, so only filtered rows need an action here.
                    visible: !feed.busy && feed.totalCount > 0
                    text: "Clear filters"
                    density: Ui.EditorButton.Compact
                    onClicked: { search.clear(); feed.clearFilters() }
                }
            }
        }
        Ui.EditorButton {
            objectName: "activityMore"
            Layout.alignment: Qt.AlignHCenter
            visible: feed.hasMore
            enabled: !feed.busy
            text: "Load older activity"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            onClicked: feed.loadMore()
        }
    }
}
