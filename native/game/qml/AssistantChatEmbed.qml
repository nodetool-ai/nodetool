pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Chat
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "assistantChatEmbed"

    property QtObject session: null

    ChatPanel {
        anchors.fill: parent
        session: root.session
        embedded: true
    }
}
