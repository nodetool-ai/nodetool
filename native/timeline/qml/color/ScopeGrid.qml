pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

// The scopes one controller computes, as tiles that share the space.
Grid {
    id: grid
    property var shown: []
    required property var controller
    spacing: Ui.Metrics.sm
    readonly property int count: shown.length
    // The column count that gives each tile the most room. A scope reads best a little wider than
    // tall, so a tile counts its width and 1.6 times its height, whichever is less. A wide dock puts
    // the scopes in one row, a square one in two, and a tall narrow one in a column.
    function bestColumns(tiles, areaWidth, areaHeight) {
        let best = 1;
        let bestSize = -1;
        for (let candidate = 1; candidate <= tiles; ++candidate) {
            const rows = Math.ceil(tiles / candidate);
            const tileWidth = (areaWidth - (candidate - 1) * grid.spacing) / candidate;
            const tileHeight = (areaHeight - (rows - 1) * grid.spacing) / rows;
            const size = Math.min(tileWidth, tileHeight * 1.6);
            if (size > bestSize) {
                best = candidate;
                bestSize = size;
            }
        }
        return best;
    }
    columns: bestColumns(Math.max(1, count), width, height)
    readonly property int rowCount: Math.ceil(count / columns)
    readonly property real tileWidth: Math.max(0, (width - (columns - 1) * spacing) / columns)
    readonly property real tileHeight: Math.max(0, (height - (rowCount - 1) * spacing) / rowCount)
    Repeater {
        model: grid.shown
        delegate: ScopeTile {
            required property string modelData
            width: grid.tileWidth
            height: grid.tileHeight
            kind: modelData
            controller: grid.controller
        }
    }
}
