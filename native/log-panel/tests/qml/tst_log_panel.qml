import QtQuick
import QtTest
import NodeTool.LogPanel

Item {
    id: host
    width: 640
    height: 320

    LogModel {
        id: logModel
    }

    LogPanel {
        id: panel
        anchors.fill: parent
        model: logModel
        sequencePrefix: "T"
    }

    SignalSpy {
        id: activatedSpy
        target: panel
        signalName: "entryActivated"
    }

    TestCase {
        name: "LogPanel"
        when: windowShown

        function init() {
            logModel.clearAll()
            activatedSpy.clear()
        }

        function test_emptyStateThenRows() {
            const list = findChild(panel, "logList")
            verify(list !== null)
            verify(!list.visible)
            logModel.appendEntry("warning", "script", "Low ammo", "scene\u001fcube", "Cube", 4)
            tryCompare(list, "count", 1)
            verify(list.visible)
        }

        function test_targetButtonEmitsTargetId() {
            logModel.appendEntry("error", "runtime", "Crash", "opaque-42", "Boss", 7)
            const list = findChild(panel, "logList")
            tryCompare(list, "count", 1)
            tryVerify(() => list.itemAtIndex(0) !== null)
            const button = findChild(list.itemAtIndex(0), "logEntryTarget")
            verify(button !== null)
            verify(button.visible)
            compare(button.text, "Boss")
            mouseClick(button)
            compare(activatedSpy.count, 1)
            compare(activatedSpy.signalArguments[0][0], "opaque-42")
        }

        function test_targetButtonHiddenWithoutLabel() {
            logModel.appendEntry("log", "runtime", "Started", "scene-only", "", 1)
            const list = findChild(panel, "logList")
            tryCompare(list, "count", 1)
            tryVerify(() => list.itemAtIndex(0) !== null && list.itemAtIndex(0).message === "Started")
            verify(!findChild(list.itemAtIndex(0), "logEntryTarget").visible)
        }

        function test_filterButtonTogglesModel() {
            logModel.appendEntry("log", "runtime", "Started")
            const logs = findChild(panel, "logFilterLogs")
            mouseClick(logs)
            compare(logModel.showLogs, false)
            compare(logModel.count, 0)
            mouseClick(logs)
            compare(logModel.showLogs, true)
        }
    }
}
