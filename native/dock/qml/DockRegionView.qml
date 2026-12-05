pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Dock
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    required property DockCanvas dock
    required property string region
    readonly property list<string> groupIds: root.dock.layoutRevision >= 0
        ? root.dock.store.visibleGroupIds(root.region, root.dock.maximizedGroup)
        : []
    readonly property bool horizontal: region === "viewport" || region === "bottom"
    readonly property real totalWeight: root.dock.layoutRevision >= 0
        ? root.dock.store.totalGroupWeight(root.region, root.dock.maximizedGroup)
        : 0
    readonly property real length: Math.max(0, (horizontal ? width : height) - Ui.Metrics.sm * Math.max(0, groupIds.length - 1))

    // Reads layoutRevision so a binding follows weight changes that keep the total weight.
    function groupLength(index: int): real {
        if (root.dock.layoutRevision < 0 || totalWeight <= 0 || index < 0 || index >= groupIds.length) {
            return 0
        }
        return length * root.dock.store.groupWeight(groupIds[index]) / totalWeight
    }
    function offset(index: int): real {
        let result = 0
        for (let i = 0; i < index; ++i) {
            result += groupLength(i) + Ui.Metrics.sm
        }
        return result
    }

    objectName: "dockRegion_" + region
    onXChanged: dock.noteGeometry()
    onYChanged: dock.noteGeometry()

    Repeater {
        model: root.groupIds.length
        delegate: DockGroup {
            required property int index
            dock: root.dock
            region: root.region
            groupId: index >= 0 && index < root.groupIds.length ? root.groupIds[index] : ""
            x: root.horizontal ? root.offset(index) : 0
            y: root.horizontal ? 0 : root.offset(index)
            width: root.horizontal ? root.groupLength(index) : root.width
            height: root.horizontal ? root.height : root.groupLength(index)
        }
    }
    Repeater {
        model: Math.max(0, root.groupIds.length - 1)
        delegate: DockResizeHandle {
            required property int index
            objectName: "dockResizeGroups_" + root.region + "_" + index
            vertical: root.horizontal
            x: root.horizontal ? root.offset(index) + root.groupLength(index) : 0
            y: root.horizontal ? 0 : root.offset(index) + root.groupLength(index)
            width: root.horizontal ? Ui.Metrics.sm : root.width
            height: root.horizontal ? root.height : Ui.Metrics.sm
            label: "Resize " + root.dock.store.editorLabel + " " + root.region + " panel groups"
            onResizeStarted: root.dock.store.beginResize()
            onResizeFinished: canceled => root.dock.store.finishResize(canceled)
            value: root.groupLength(index)
            minimum: Math.min(64, (value + root.groupLength(index + 1)) / 2)
            maximum: Math.max((value + root.groupLength(index + 1)) / 2, value + root.groupLength(index + 1) - 64)
            onResizeRequested: next => {
                if (index + 1 >= root.groupIds.length) {
                    return
                }
                const firstId = root.groupIds[index]
                const secondId = root.groupIds[index + 1]
                const combinedWeight = root.dock.store.groupWeight(firstId) + root.dock.store.groupWeight(secondId)
                const combinedLength = root.groupLength(index) + root.groupLength(index + 1)
                const firstWeight = Math.max(0.05, Math.min(combinedWeight - 0.05, combinedWeight * next / Math.max(1, combinedLength)))
                root.dock.store.resizeGroupPair(root.region, firstId, firstWeight, secondId, combinedWeight - firstWeight)
            }
        }
    }
}
