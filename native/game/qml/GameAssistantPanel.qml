pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "assistantPanel"

    required property EditorController editor

    readonly property bool chatActive: root.editor.hasChat && root.editor.assistantSession !== null

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    Loader {
        id: chatLoader
        objectName: "assistantChatLoader"
        anchors.fill: parent
        active: root.chatActive
        visible: active
        source: active ? Qt.resolvedUrl("AssistantChatEmbed.qml") : ""
        onLoaded: {
            if (item) {
                item.session = root.editor.assistantSession
            }
        }
    }

    Binding {
        target: chatLoader.item
        property: "session"
        value: root.editor.assistantSession
        when: chatLoader.item !== null
    }

    Ui.EmptyState {
        objectName: "assistantOfflineState"
        anchors.centerIn: parent
        visible: !root.chatActive
        maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
        title: qsTr("Assistant unavailable offline")
        message: root.editor.hasChat
            ? qsTr("Launch game-editor with --server and --game-id, or open this game inside the NodeTool desktop host, to connect the assistant.")
            : qsTr("This build was compiled without chat support (GAME_EDITOR_CHAT=OFF). Connect through the NodeTool host or rebuild with GAME_EDITOR_CHAT=ON.")
    }
}
