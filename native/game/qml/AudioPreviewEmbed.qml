pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.MediaPlayer as MP
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "audioPreviewEmbed"

    property url source
    property string label: ""
    property bool compact: true

    implicitWidth: player.implicitWidth
    implicitHeight: player.implicitHeight

    MP.MediaPlayer {
        id: player
        anchors.fill: parent
        source: root.source
        kind: "audio"
        compact: root.compact
        label: root.label
    }
}
