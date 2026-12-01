import QtQuick
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.NodeEditor.Media 1.0

ColumnLayout {
    id: root
    required property var modelData
    property var resolver: null
    readonly property var info: modelData.model3d || ({})
    property string requestKey: "model3d-" + String(root)
    property bool ready: false
    property bool loading: false
    property string failure: ""
    property url resolvedUrl: ""
    property string saveStatus: ""
    property bool wireframe: false
    spacing: Ui.Metrics.xs

    function reset() {
        if (resolver) {
            resolver.cancel(requestKey)
            resolver.release(requestKey)
        }
        loading = false
        failure = ""
        resolvedUrl = ""
        saveStatus = ""
    }

    function load() {
        reset()
        if (!info || !resolver) { return }
        const locator = info.locator || ({})
        if (!locator.uri && !locator.asset_id && !locator.data) { return }
        loading = true
        resolver.resolve(requestKey, locator)
    }

    onModelDataChanged: if (ready) load()
    Component.onCompleted: { ready = true; load() }
    Component.onDestruction: reset()

    Connections {
        target: root.resolver
        function onResolved(key, url) {
            if (key !== root.requestKey) { return }
            root.loading = false
            root.resolvedUrl = url
            viewport.source = url
        }
        function onFailed(key, message) {
            if (key !== root.requestKey) { return }
            root.loading = false
            root.failure = message
        }
        function onSaved(key) {
            if (key === root.requestKey) { root.saveStatus = "Saved" }
        }
        function onSaveFailed(key, message) {
            if (key === root.requestKey) { root.saveStatus = message }
        }
        function onCleared() { root.reset(); viewport.clear() }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Icon { name: "viewInAr"; domainColor: Ui.Theme.accentPrimary }
        Ui.Text {
            objectName: "model3d-title"
            Layout.fillWidth: true
            text: root.info.filename || "3D Model"
            role: Ui.Typography.SansLabel
            elide: Text.ElideRight
        }
        Ui.EditorButton {
            objectName: "model3d-wireframe"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: !root.wireframe
            text: "Wire"
            accessibleName: "Toggle wireframe"
            enabled: viewport.status === "ready"
            onClicked: root.wireframe = !root.wireframe
        }
        Ui.EditorButton {
            objectName: "model3d-reset"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Reset"
            accessibleName: "Reset 3D camera"
            enabled: viewport.status === "ready"
            onClicked: viewport.resetCamera()
        }
        Ui.EditorButton {
            objectName: "model3d-download"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Save"
            accessibleName: "Download 3D model"
            enabled: root.resolvedUrl.toString().length > 0 && !!root.resolver
            onClicked: {
                root.saveStatus = ""
                const suggested = root.resolver.suggestedFilename(root.requestKey, root.info.filename || "", "model_3d")
                saveDialog.selectedFile = saveDialog.currentFolder.toString() + "/" + suggested
                saveDialog.open()
            }
        }
        Ui.EditorButton {
            id: expand
            objectName: "model3d-expand"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Full view"
            accessibleName: "Open 3D model in full view"
            enabled: viewport.status === "ready"
            onClicked: full.open()
        }
    }

    Rectangle {
        Layout.fillWidth: true
        Layout.preferredHeight: Ui.Metrics.comfortable * 5
        color: Ui.Theme.surfaceCanvas
        radius: Ui.Metrics.radiusControl
        border.width: Ui.Metrics.border
        border.color: Ui.Theme.borderSubtle
        clip: true

        Model3DView {
            id: viewport
            objectName: "output-model3d"
            anchors.fill: parent
            anchors.margins: Ui.Metrics.border
            wireframe: root.wireframe
            backgroundColor: Ui.Theme.surfaceCanvas
            gridColor: Ui.Theme.borderControl
            meshColor: Ui.Theme.textSecondary
            wireColor: Ui.Theme.accentPrimary
            visible: status === "ready"
            MouseArea {
                anchors.fill: parent
                property real lastX: 0
                property real lastY: 0
                cursorShape: pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                preventStealing: true
                onPressed: mouse => { lastX = mouse.x; lastY = mouse.y }
                onPositionChanged: mouse => {
                    if (!pressed) { return }
                    viewport.orbit(mouse.x - lastX, mouse.y - lastY)
                    lastX = mouse.x
                    lastY = mouse.y
                }
                onWheel: wheel => {
                    viewport.zoomBy(wheel.angleDelta.y)
                    wheel.accepted = true
                }
                onDoubleClicked: full.open()
            }
        }

        ColumnLayout {
            anchors.centerIn: parent
            width: Math.max(0, parent.width - Ui.Metrics.xl * 2)
            visible: viewport.status !== "ready"
            spacing: Ui.Metrics.xs
            Ui.Text {
                objectName: "model3d-status"
                Layout.fillWidth: true
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                text: root.loading ? "Loading 3D model…"
                    : root.failure.length > 0 ? root.failure
                    : viewport.status === "error" ? viewport.errorMessage
                    : "3D model preview unavailable"
            }
            Ui.EditorButton {
                objectName: "model3d-retry"
                Layout.alignment: Qt.AlignHCenter
                variant: Ui.EditorButton.Outlined
                visible: root.failure.length > 0
                text: "Retry"
                onClicked: root.load()
            }
        }
    }

    Ui.Text {
        objectName: "model3d-stats"
        Layout.fillWidth: true
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
        wrapMode: Text.Wrap
        text: [
            viewport.format || (root.info.format ? String(root.info.format).toUpperCase() : ""),
            viewport.status === "ready" ? (viewport.triangleCount + " triangles · " + viewport.vertexCount + " vertices") : "",
            viewport.status === "ready" ? "Drag to orbit, scroll to zoom" : "",
            root.saveStatus
        ].filter(Boolean).join(" · ")
    }

    FileDialog {
        id: saveDialog
        fileMode: FileDialog.SaveFile
        onAccepted: if (root.resolver) { root.resolver.saveResolved(root.requestKey, selectedFile) }
    }

    Ui.Dialog {
        id: full
        title: (root.info.filename || "3D Model") + " · interactive preview"
        returnFocusTo: expand
        width: parent ? Math.max(0, parent.width - Ui.Metrics.xl * 2) : Ui.Metrics.dialogWidth
        height: parent ? Math.max(0, parent.height - Ui.Metrics.xl * 2) : Ui.Metrics.dialogWidth
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.sm
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                color: Ui.Theme.surfaceCanvas
                radius: Ui.Metrics.radiusControl
                border.width: Ui.Metrics.border
                border.color: Ui.Theme.borderSubtle
                clip: true
                Model3DView {
                    id: fullViewport
                    objectName: "output-model3d-full"
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.border
                    source: full.opened ? root.resolvedUrl : ""
                    wireframe: root.wireframe
                    backgroundColor: Ui.Theme.surfaceCanvas
                    gridColor: Ui.Theme.borderControl
                    meshColor: Ui.Theme.textSecondary
                    wireColor: Ui.Theme.accentPrimary
                    MouseArea {
                        anchors.fill: parent
                        property real lastX: 0
                        property real lastY: 0
                        cursorShape: pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                        preventStealing: true
                        onPressed: mouse => { lastX = mouse.x; lastY = mouse.y }
                        onPositionChanged: mouse => {
                            if (!pressed) { return }
                            fullViewport.orbit(mouse.x - lastX, mouse.y - lastY)
                            lastX = mouse.x
                            lastY = mouse.y
                        }
                        onWheel: wheel => {
                            fullViewport.zoomBy(wheel.angleDelta.y)
                            wheel.accepted = true
                        }
                    }
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Ui.Text {
                    Layout.fillWidth: true
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    text: (fullViewport.format || "3D") + " · " + fullViewport.triangleCount + " triangles · " + fullViewport.vertexCount + " vertices"
                }
                Ui.EditorButton { variant: Ui.EditorButton.Outlined; text: "Wire"; flat: !root.wireframe; onClicked: root.wireframe = !root.wireframe }
                Ui.EditorButton { variant: Ui.EditorButton.Outlined; text: "Reset"; flat: true; onClicked: fullViewport.resetCamera() }
                Ui.EditorButton { variant: Ui.EditorButton.Outlined; objectName: "model3d-close"; text: "Close"; onClicked: full.close() }
            }
        }
    }
}
