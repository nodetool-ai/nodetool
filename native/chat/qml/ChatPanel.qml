pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    property var session: null
    property bool embedded: false
    readonly property real composerHeight: conversation.composerHeight
    readonly property bool narrow: width < ChatMetrics.narrow
    property var scrollPositions: ({})
    property bool threadPickerActive: false
    onNarrowChanged: if (!narrow) threadPickerActive = false
    objectName: "chatPanel"
    Ui.Surface {
        anchors.fill: parent
        variant: Ui.Surface.Canvas
        visible: !root.embedded
    }
    Flickable {
        id: viewport
        objectName: "chatWidthViewport"
        anchors.fill: parent
        clip: true
        contentWidth: Math.max(width, ChatMetrics.minimumContentWidth)
        contentHeight: height
        flickableDirection: Flickable.HorizontalFlick
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.horizontal: Ui.ScrollBar { policy: viewport.contentWidth > viewport.width ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff }
        ColumnLayout {
            width: viewport.contentWidth
            height: viewport.height
            spacing: Ui.Metrics.none
            // One strip for a lost connection or a session error, with
            // Reconnect when the open chat can resume.
            Ui.Banner {
                objectName: "chatErrorBanner"
                readonly property bool canReconnect: !!root.session && root.session.connectionStatus === "disconnected" && root.session.selectedThreadId.length > 0
                readonly property string error: root.session ? root.session.error : ""
                Layout.fillWidth: true
                Layout.margins: Ui.Metrics.md
                visible: error.length > 0 || canReconnect
                status: error.length > 0 ? Ui.Status.Error : Ui.Status.Warning
                message: error.length > 0 ? error : qsTr("The connection to NodeTool was lost.")
                actionText: canReconnect ? qsTr("Reconnect") : ""
                onActionTriggered: root.session.resumeConnection()
                Accessible.role: Accessible.AlertMessage
                Accessible.name: message
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: Ui.Metrics.none
                Loader {
                    Layout.preferredWidth: ChatMetrics.sidebar
                    Layout.fillHeight: true
                    active: !root.embedded && !root.narrow
                    visible: active
                    sourceComponent: ThreadList { session: root.session }
                }
                Ui.Separator {
                    Layout.fillHeight: true
                    visible: !root.embedded && !root.narrow
                    orientation: Qt.Vertical
                }
                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    ConversationView {
                        id: conversation
                        anchors.fill: parent
                        visible: !root.embedded && !root.narrow || !root.threadPickerActive
                        session: root.session
                        scrollPositions: root.scrollPositions
                        showBack: root.narrow
                        embedded: root.embedded
                        onBackRequested: root.threadPickerActive = true
                    }
                    Loader {
                        anchors.fill: parent
                        active: !root.embedded && root.narrow && root.threadPickerActive
                        sourceComponent: ThreadList {
                            session: root.session
                            onThreadOpened: root.threadPickerActive = false
                        }
                    }
                }
            }
        }
    }
}
