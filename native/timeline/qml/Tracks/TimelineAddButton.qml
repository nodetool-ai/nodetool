pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

ToolButton {
    id: button
    required property ClipGestureController gestures
    objectName: "timelineAddButton"
    iconName: "add"
    label: "Add"
    description: "Add a text clip or generated media at the playhead"
    trailingIconName: "arrowDropDown"
    menuButton: true
    menuExpanded: addMenu.visible
    onClicked: addMenu.visible ? addMenu.close() : addMenu.openAt(button)
    Keys.onDownPressed: event => {
        if (enabled) addMenu.openAt(button)
        event.accepted = true
    }

    Ui.ContextMenu {
        id: addMenu
        objectName: "timelineAddMenu"
        entries: [
            { id: "addText", label: "Text clip", icon: "title",
              tooltip: "Put words over the picture at the playhead" },
            { id: "generate", label: "Generate media…", icon: "autoAwesome",
              tooltip: "Generate video, audio, or music at the playhead",
              enabled: AiHostRegistry.revision >= 0 && !!AiHostRegistry.host(button.gestures) }
        ]
        onEntryTriggered: id => {
            if (id === "addText") {
                button.gestures.runAction("addTextAtPlayhead")
            } else if (id === "generate") {
                const host = AiHostRegistry.host(button.gestures)
                if (host) host.openReview()
            }
        }
    }
}
