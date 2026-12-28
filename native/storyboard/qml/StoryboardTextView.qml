pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import "shotDraft.js" as Draft

// Markdown text editor view over StoryboardMarkdownBridge.
// Displays live parse diagnostics, Apply/Revert controls, optional debounced auto-sync,
// and a virtualized shot outline sidebar.
Item {
    id: root
    objectName: "storyboardTextView"

    property QtObject workspace: null
    property QtObject mediaBrowser: null
    property bool readOnly: false
    property bool autoSync: false
    property int debounceMs: 500
    property bool outlineVisible: true

    readonly property bool dirty: bridge.dirty
    readonly property int warningCount: bridge.warningCount
    readonly property int shotCount: bridge.shotCount
    readonly property int sceneCount: bridge.sceneCount
    readonly property string markdownText: bridge.markdown
    readonly property StoryboardMarkdownBridge markdownBridge: bridge

    signal documentApplied(var patch)
    signal shotSelected(string shotId)

    property bool _externalUpdatePending: false
    property bool _applyingInternal: false
    property bool _diagnosticsExpanded: false

    function currentDocumentMap() {
        const res = root.workspace ? root.workspace.resource : null
        return (res && res.document) ? res.document : ({})
    }

    function currentEntitiesMap() {
        const out = {}
        const res = root.workspace ? root.workspace.resource : null
        const doc = res && res.document ? res.document : null
        const ids = doc ? Draft.listOf(doc.entityIds) : []
        if (!root.mediaBrowser || !root.mediaBrowser.details) {
            return out
        }
        for (let i = 0; i < ids.length; ++i) {
            const id = String(ids[i] || "")
            const detail = root.mediaBrowser.details[id]
            if (id !== "" && detail) {
                out[id] = {
                    name: String(detail.name || ""),
                    kind: String(detail.kind || ""),
                    descriptor: String(detail.descriptor || "")
                }
            }
        }
        return out
    }

    function syncFromWorkspace(force) {
        if (_applyingInternal) {
            return
        }
        if (bridge.dirty && !force) {
            _externalUpdatePending = true
            return
        }
        _externalUpdatePending = false
        bridge.loadDocument(currentDocumentMap(), currentEntitiesMap())
    }

    function applyChanges() {
        if (root.readOnly) {
            return false
        }
        parseTimer.stop()
        autoSyncTimer.stop()
        bridge.parse(editorArea.text, currentDocumentMap(), currentEntitiesMap())
        _applyingInternal = true
        const ok = root.workspace ? bridge.applyToWorkspace(root.workspace) : bridge.apply()
        _applyingInternal = false
        if (ok) {
            _externalUpdatePending = false
        }
        return ok
    }

    function jumpToLine(line) {
        const offset = bridge.lineOffsetForLine(line)
        editorArea.cursorPosition = offset
        editorArea.forceActiveFocus()
    }

    onWorkspaceChanged: syncFromWorkspace(true)
    Component.onCompleted: syncFromWorkspace(true)

    Connections {
        target: root.workspace
        function onResourceChanged() {
            root.syncFromWorkspace(false)
        }
    }

    StoryboardMarkdownBridge {
        id: bridge
        onDocumentApplied: patch => root.documentApplied(patch)
    }

    Timer {
        id: parseTimer
        interval: Ui.Metrics.motionNormal
        repeat: false
        onTriggered: {
            bridge.parse(editorArea.text, root.currentDocumentMap(), root.currentEntitiesMap())
            if (root.autoSync && !root.readOnly && bridge.dirty && !bridge.hasWarnings) {
                autoSyncTimer.restart()
            }
        }
    }

    Timer {
        id: autoSyncTimer
        interval: Math.max(Ui.Metrics.motionNormal, root.debounceMs)
        repeat: false
        onTriggered: {
            if (root.autoSync && !root.readOnly && bridge.dirty && !bridge.hasWarnings) {
                root.applyChanges()
            }
        }
    }

    readonly property bool showOutlinePane: root.outlineVisible && width >= Ui.Metrics.dialogWidth

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.none

        // Toolbar
        Ui.Surface {
            Layout.fillWidth: true
            variant: Ui.Surface.Panel
            implicitHeight: toolbarRow.implicitHeight + Ui.Metrics.lg

            RowLayout {
                id: toolbarRow
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.lg
                anchors.topMargin: Ui.Metrics.sm
                anchors.bottomMargin: Ui.Metrics.sm
                spacing: Ui.Metrics.md

                Ui.Text {
                    text: "Markdown"
                    role: Ui.Typography.SansTitle
                }

                Ui.Text {
                    text: bridge.shotCount + (bridge.shotCount === 1 ? " shot" : " shots") +
                        " · " + bridge.sceneCount + (bridge.sceneCount === 1 ? " scene" : " scenes")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }

                Ui.Chip {
                    objectName: "markdownSyncChip"
                    variant: Ui.Chip.Tone
                    text: bridge.dirty ? "Unsaved changes" : "Synced"
                    tone: bridge.dirty ? Ui.Text.Warning : Ui.Text.Success
                }

                Item {
                    Layout.fillWidth: true
                }

                Ui.Toggle {
                    objectName: "markdownAutoSyncToggle"
                    visible: !root.readOnly
                    checked: root.autoSync
                    text: "Auto-sync"
                    accessibleName: "Automatically sync valid Markdown edits to the board"
                    onCheckedChangedByUser: next => {
                        root.autoSync = next
                        if (next && bridge.dirty && !bridge.hasWarnings) {
                            autoSyncTimer.restart()
                        } else if (!next) {
                            autoSyncTimer.stop()
                        }
                    }
                }

                Ui.EditorButton {
                    objectName: "markdownRevertButton"
                    visible: !root.readOnly
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Flat
                    iconName: "undo"
                    text: "Revert"
                    enabled: bridge.dirty
                    onClicked: {
                        parseTimer.stop()
                        autoSyncTimer.stop()
                        bridge.reset()
                        root._externalUpdatePending = false
                    }
                }

                Ui.EditorButton {
                    objectName: "markdownApplyButton"
                    visible: !root.readOnly
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Primary
                    iconName: "sync"
                    text: "Apply"
                    enabled: bridge.dirty
                    onClicked: root.applyChanges()
                }

                Ui.ToolbarIconButton {
                    objectName: "markdownOutlineToggle"
                    iconName: "panelRight"
                    text: root.outlineVisible ? "Hide outline" : "Show outline"
                    active: root.outlineVisible
                    onClicked: root.outlineVisible = !root.outlineVisible
                }
            }
        }

        // External update notice when board changed while local Markdown edits are unsaved
        Ui.Banner {
            objectName: "markdownExternalUpdateBanner"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.lg
            Layout.rightMargin: Ui.Metrics.lg
            Layout.topMargin: Ui.Metrics.sm
            visible: root._externalUpdatePending
            status: Ui.Status.Info
            message: "The storyboard changed outside the Markdown editor."
            actionText: "Reload"
            onActionTriggered: root.syncFromWorkspace(true)
        }

        // Live parse diagnostics banner
        Ui.Banner {
            objectName: "markdownDiagnosticsBanner"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.lg
            Layout.rightMargin: Ui.Metrics.lg
            Layout.topMargin: Ui.Metrics.sm
            visible: bridge.hasWarnings
            status: Ui.Status.Warning
            message: bridge.warningCount === 1
                ? bridge.firstDiagnostic
                : (bridge.warningCount + " parse warnings — " + bridge.firstDiagnostic)
            actionText: root._diagnosticsExpanded ? "Hide list" : "Show all"
            onActionTriggered: root._diagnosticsExpanded = !root._diagnosticsExpanded
        }

        // Expandable diagnostics list (virtualized)
        Ui.Surface {
            objectName: "markdownDiagnosticsListContainer"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.lg
            Layout.rightMargin: Ui.Metrics.lg
            Layout.topMargin: Ui.Metrics.xs
            visible: bridge.hasWarnings && root._diagnosticsExpanded
            variant: Ui.Surface.Overlay
            implicitHeight: Math.min(Ui.Metrics.touch * 4, diagnosticsList.contentHeight + Ui.Metrics.sm)

            ListView {
                id: diagnosticsList
                objectName: "markdownDiagnosticsList"
                anchors.fill: parent
                anchors.margins: Ui.Metrics.xs
                clip: true
                reuseItems: true
                cacheBuffer: Ui.Metrics.touch * 4
                boundsBehavior: Flickable.StopAtBounds
                model: bridge.diagnosticsModel
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Ui.ListRow {
                    id: diagRow
                    required property int line
                    required property int displayLine
                    required property string code
                    required property string message

                    width: diagnosticsList.width
                    height: Ui.Metrics.compact
                    flat: true
                    accessibleName: "Line " + displayLine + ": " + message
                    onClicked: root.jumpToLine(diagRow.line)

                    Ui.Text {
                        id: diagLineLabel
                        x: Ui.Metrics.sm
                        width: Ui.Metrics.touch + Ui.Metrics.md
                        anchors.verticalCenter: parent.verticalCenter
                        text: "Ln " + diagRow.displayLine
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Warning
                        textFormat: Text.PlainText
                    }
                    Ui.Text {
                        x: diagLineLabel.x + diagLineLabel.width + Ui.Metrics.sm
                        width: Math.max(0, parent.width - x - Ui.Metrics.sm)
                        anchors.verticalCenter: parent.verticalCenter
                        text: diagRow.message
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Primary
                        elide: Text.ElideRight
                        textFormat: Text.PlainText
                    }
                }
            }
        }

        // Main content: Markdown editor + Outline sidebar
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: Ui.Metrics.lg
            spacing: Ui.Metrics.lg

            // Editor pane
            Ui.ScrollArea {
                Layout.fillWidth: true
                Layout.fillHeight: true

                Ui.TextArea {
                    id: editorArea
                    objectName: "storyboardMarkdownEditor"
                    width: parent.width
                    variant: Ui.TextArea.Code
                    role: Ui.Typography.MonoCode
                    readOnly: root.readOnly
                    value: bridge.markdown
                    placeholderText: "# Film Title\n\n## INT. LOCATION - DAY\n\n### Opening shot\nDescribe the visual action here.\n\n- **Duration:** 4s"
                    accessibleName: "Storyboard Markdown source"
                    onValuePreviewed: next => {
                        bridge.setMarkdown(next)
                        parseTimer.restart()
                        autoSyncTimer.stop()
                    }
                    onValueCommitted: next => {
                        bridge.setMarkdown(next)
                        parseTimer.stop()
                        bridge.parse(next, root.currentDocumentMap(), root.currentEntitiesMap())
                    }
                }
            }

            // Shot outline sidebar
            Ui.Surface {
                objectName: "markdownOutlinePane"
                visible: root.showOutlinePane
                Layout.preferredWidth: Ui.Metrics.panelWidth
                Layout.fillHeight: true
                variant: Ui.Surface.Panel

                ColumnLayout {
                    anchors.fill: parent
                    spacing: Ui.Metrics.none

                    Item {
                        Layout.fillWidth: true
                        implicitHeight: Ui.Metrics.comfortable

                        Ui.Text {
                            x: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            text: "Outline"
                            role: Ui.Typography.SansLabel
                            tone: Ui.Text.Primary
                        }
                        Ui.Text {
                            anchors.right: parent.right
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            text: bridge.shotCount + (bridge.shotCount === 1 ? " shot" : " shots")
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            textFormat: Text.PlainText
                        }
                    }

                    Ui.Separator {
                        Layout.fillWidth: true
                    }

                    Item {
                        Layout.fillWidth: true
                        Layout.fillHeight: true

                        Ui.EmptyState {
                            anchors.centerIn: parent
                            width: parent.width - Ui.Metrics.xl
                            visible: outlineList.count === 0
                            title: "No headings"
                            message: "Add ## Scene and ### Shot headings to build the outline."
                        }

                        ListView {
                            id: outlineList
                            objectName: "markdownOutlineList"
                            anchors.fill: parent
                            visible: count > 0
                            clip: true
                            reuseItems: true
                            cacheBuffer: Ui.Metrics.touch * 6
                            boundsBehavior: Flickable.StopAtBounds
                            model: bridge.outlineModel
                            ScrollBar.vertical: Ui.ScrollBar {}

                            delegate: Ui.ListRow {
                                id: outlineRow
                                required property int line
                                required property int displayLine
                                required property string entryRole
                                required property string title
                                required property int shotNumber
                                required property string shotId
                                required property string status
                                required property bool hasWarning
                                required property string warningMessage

                                readonly property bool isShot: entryRole === "shot"
                                readonly property bool isScene: entryRole === "scene"
                                readonly property real indent: isShot ? Ui.Metrics.xl : (isScene ? Ui.Metrics.md : Ui.Metrics.xs)

                                width: outlineList.width
                                height: Ui.Metrics.standard
                                flat: true
                                accessibleName: title + ", line " + displayLine
                                onClicked: {
                                    root.jumpToLine(outlineRow.line)
                                    if (outlineRow.isShot && outlineRow.shotId !== "") {
                                        root.shotSelected(outlineRow.shotId)
                                    }
                                }

                                Ui.Text {
                                    id: badgeText
                                    x: outlineRow.indent
                                    width: outlineRow.isShot ? Ui.Metrics.xl + Ui.Metrics.md : Ui.Metrics.none
                                    visible: outlineRow.isShot
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: "#" + outlineRow.shotNumber
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Secondary
                                    textFormat: Text.PlainText
                                }

                                Ui.Text {
                                    x: outlineRow.isShot ? (badgeText.x + badgeText.width + Ui.Metrics.xs) : outlineRow.indent
                                    width: Math.max(0, warnIcon.x - x - Ui.Metrics.xs)
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: outlineRow.title
                                    role: outlineRow.isShot ? Ui.Typography.SansCaption : Ui.Typography.SansLabel
                                    tone: outlineRow.isShot ? Ui.Text.Primary : Ui.Text.Secondary
                                    elide: Text.ElideRight
                                    textFormat: Text.PlainText
                                }

                                Ui.Icon {
                                    id: warnIcon
                                    visible: outlineRow.hasWarning
                                    anchors.right: lineNum.left
                                    anchors.rightMargin: Ui.Metrics.xs
                                    anchors.verticalCenter: parent.verticalCenter
                                    name: "warning"
                                    size: Ui.Metrics.iconXs
                                    tone: Ui.Text.Warning
                                }

                                Ui.Text {
                                    id: lineNum
                                    anchors.right: parent.right
                                    anchors.rightMargin: Ui.Metrics.sm
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: String(outlineRow.displayLine)
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Disabled
                                    textFormat: Text.PlainText
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
