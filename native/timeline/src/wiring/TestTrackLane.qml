import QtQuick
Item {
    required property string trackId
    required property string trackType
    required property bool locked
    required property var timeline
    property int clicks: 0
    objectName: "probe-trackLane-" + trackId
    implicitWidth: 80
    implicitHeight: 24
    MouseArea {
        property bool playheadPassthrough: true
        anchors.fill: parent
        onClicked: parent.clicks++
    }
}
