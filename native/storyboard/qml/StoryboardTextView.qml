pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// Markdown text editor view backed by workspace.textDraft (or a local
// StoryboardMarkdownBridge fallback when hosted without a StoryWorkspace).
// Draft state survives view destruction when StoryboardBoard switches viewMode.
Item {
    id: root
    objectName: "storyboardTextView"

    property QtObject workspace: null
    property QtObject mediaBrowser: null
    property bool readOnly: false
    property bool autoSync: false
    property int debounceMs: 500
    property bool outlineVisible: true

    readonly property StoryboardTextDraft textDraft: (root.workspace && root.workspace.textDraft) ? root.workspace.textDraft : null
    readonly property StoryboardShotModel shotModel: (root.workspace && root.workspace.shotModel) ? root.workspace.shotModel : null
    readonly property StoryboardSceneModel sceneModel: (root.workspace && root.workspace.sceneModel) ? root.workspace.sceneModel : null
    readonly property bool hasWorkspaceDraft: textDraft !== null
    readonly property QtObject activeSource: hasWorkspaceDraft ? textDraft : fallbackBridge

    readonly property bool dirty: activeSource.dirty
    readonly property bool conflict: hasWorkspaceDraft ? textDraft.conflict : _fallbackConflict
    readonly property string draftState: hasWorkspaceDraft ? textDraft.stateName : (fallbackBridge.dirty ? (fallbackBridge.hasWarnings ? "invalid" : "dirty") : "clean")
    readonly property int warningCount: activeSource.warningCount
    readonly property int shotCount: activeSource.shotCount
    readonly property int sceneCount: activeSource.sceneCount
    readonly property string markdownText: activeSource.markdown
    readonly property StoryboardMarkdownBridge markdownBridge: hasWorkspaceDraft ? textDraft.bridge : fallbackBridge

    signal documentApplied(var patch)
    signal shotSelected(string shotId)

    property bool _fallbackConflict: false
    property bool _applyingFallback: false
    property bool _diagnosticsExpanded: false

    // Compatibility fallback only for mock workspaces without StoryboardTextDraft.
    function fallbackDocumentMap() {
        const res = root.workspace ? root.workspace.activeResourceJson() : null
        return (res && res.document) ? res.document : ({})
    }

    function currentEntitiesMap() {
        const out = {}
        if (!root.mediaBrowser || !root.mediaBrowser.details) {
            return out
        }
        const ids = (root.workspace && root.workspace.entityIds !== undefined)
            ? root.workspace.entityIds
            : (fallbackDocumentMap().entityIds || [])
        const count = ids && typeof ids.length === "number" ? ids.length : 0
        for (let i = 0; i < count; ++i) {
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

    function syncEntities() {
        if (hasWorkspaceDraft) {
            textDraft.setEntities(currentEntitiesMap())
        }
    }

    function syncFromWorkspace(force) {
        if (hasWorkspaceDraft) {
            syncEntities()
            if (force) {
                textDraft.reloadFromWorkspace()
            }
            return
        }
        if (_applyingFallback) {
            return
        }
        if (fallbackBridge.dirty && !force) {
            _fallbackConflict = true
            return
        }
        _fallbackConflict = false
        fallbackBridge.loadDocument(fallbackDocumentMap(), currentEntitiesMap())
    }

    function applyChanges() {
        if (root.readOnly) {
            return false
        }
        parseTimer.stop()
        autoSyncTimer.stop()
        if (hasWorkspaceDraft) {
            syncEntities()
            if (editorArea.text !== textDraft.markdown) {
                textDraft.markdown = editorArea.text
            }
            return textDraft.apply()
        }
        if (_fallbackConflict) {
            return false
        }
        if (!fallbackBridge.parse(editorArea.text, fallbackDocumentMap(), currentEntitiesMap())) {
            return false
        }
        _applyingFallback = true
        const ok = root.workspace ? fallbackBridge.applyToWorkspace(root.workspace) : fallbackBridge.apply()
        _applyingFallback = false
        if (ok) {
            _fallbackConflict = false
        }
        return ok
    }

    function retrySave() {
        if (root.readOnly || !hasWorkspaceDraft) {
            return false
        }
        return textDraft.retrySave()
    }

    function jumpToLine(line) {
        const offset = activeSource.lineOffsetForLine(line)
        editorArea.cursorPosition = offset
        editorArea.forceActiveFocus()
    }

    onWorkspaceChanged: {
        if (hasWorkspaceDraft) {
            syncEntities()
        } else {
            syncFromWorkspace(true)
        }
    }
    onMediaBrowserChanged: syncEntities()
    Component.onCompleted: {
        if (hasWorkspaceDraft) {
            syncEntities()
        } else {
            syncFromWorkspace(true)
        }
    }

    Connections {
        target: root.workspace
        enabled: !root.hasWorkspaceDraft
        function onResourceChanged() {
            root.syncFromWorkspace(false)
        }
    }

    Connections {
        target: root.textDraft
        enabled: root.hasWorkspaceDraft
        function onDocumentApplied(patch) {
            root.documentApplied(patch)
        }
    }

    StoryboardMarkdownBridge {
        id: fallbackBridge
        onDocumentApplied: patch => {
            if (!root.hasWorkspaceDraft) {
                root.documentApplied(patch)
            }
        }
    }

    Timer {
        id: parseTimer
        interval: Ui.Metrics.motionNormal
        repeat: false
        onTriggered: {
            let clean = false
            if (root.hasWorkspaceDraft) {
                root.syncEntities()
                clean = root.textDraft.parseNow()
            } else {
                clean = fallbackBridge.parse(editorArea.text, root.fallbackDocumentMap(), root.currentEntitiesMap())
            }
            if (root.autoSync && !root.readOnly && clean && root.dirty && !root.conflict &&
                root.draftState !== "saveFailed" && root.draftState !== "applying" && root.draftState !== "saving") {
                autoSyncTimer.restart()
            }
        }
    }

    Timer {
        id: autoSyncTimer
        interval: Math.max(Ui.Metrics.motionNormal, root.debounceMs)
        repeat: false
        onTriggered: {
            if (root.autoSync && !root.readOnly && root.dirty && !root.conflict &&
                !root.activeSource.hasWarnings && root.draftState !== "saveFailed") {
                root.applyChanges()
            }
        }
    }

    readonly property bool showOutlinePane: root.outlineVisible && width >= Ui.Metrics.dialogWidth
    readonly property string chipLabel: {
        if (root.draftState === "conflict") return "Conflict"
        if (root.draftState === "saveFailed") return "Save failed"
        if (root.draftState === "applying") return "Applying…"
        if (root.draftState === "saving") return "Saving…"
        if (root.draftState === "invalid") return "Parse warnings"
        if (root.dirty) return "Unsaved changes"
        return "Synced"
    }
    readonly property int chipTone: {
        if (root.draftState === "conflict" || root.draftState === "saveFailed") return Ui.Text.Error
        if (root.draftState === "applying" || root.draftState === "saving") return Ui.Text.Secondary
        if (root.dirty || root.draftState === "invalid") return Ui.Text.Warning
        return Ui.Text.Success
    }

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
                    text: root.shotCount + (root.shotCount === 1 ? " shot" : " shots") +
                        " · " + root.sceneCount + (root.sceneCount === 1 ? " scene" : " scenes")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }

                Ui.Chip {
                    objectName: "markdownSyncChip"
                    variant: Ui.Chip.Tone
                    text: root.chipLabel
                    tone: root.chipTone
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
                        if (next && root.dirty && !root.conflict && !root.activeSource.hasWarnings &&
                            root.draftState !== "saveFailed") {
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
                    enabled: root.dirty && root.draftState !== "applying" && root.draftState !== "saving"
                    onClicked: {
                        parseTimer.stop()
                        autoSyncTimer.stop()
                        if (root.hasWorkspaceDraft) {
                            root.textDraft.discard()
                        } else {
                            fallbackBridge.reset()
                            root._fallbackConflict = false
                        }
                    }
                }

                Ui.EditorButton {
                    objectName: "markdownApplyButton"
                    visible: !root.readOnly
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Primary
                    iconName: "sync"
                    text: (root.hasWorkspaceDraft && root.textDraft.canRetrySave) ? "Retry save" : "Apply"
                    enabled: root.hasWorkspaceDraft
                        ? (root.textDraft.canRetrySave || root.textDraft.canApply)
                        : (fallbackBridge.dirty && !root._fallbackConflict && !fallbackBridge.hasWarnings)
                    onClicked: {
                        if (root.hasWorkspaceDraft && root.textDraft.canRetrySave) {
                            root.retrySave()
                        } else {
                            root.applyChanges()
                        }
                    }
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
            visible: root.conflict
            status: Ui.Status.Warning
            message: (root.hasWorkspaceDraft && root.textDraft.statusError !== "")
                ? root.textDraft.statusError
                : "The storyboard changed outside the Markdown editor. Reload before applying."
            actionText: "Reload"
            onActionTriggered: root.syncFromWorkspace(true)
        }

        // Save failure notice when mutation was applied or rejected during persistence
        Ui.Banner {
            objectName: "markdownSaveFailedBanner"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.lg
            Layout.rightMargin: Ui.Metrics.lg
            Layout.topMargin: Ui.Metrics.sm
            visible: root.hasWorkspaceDraft && root.draftState === "saveFailed"
            status: Ui.Status.Error
            message: (root.hasWorkspaceDraft && root.textDraft.statusError !== "")
                ? root.textDraft.statusError
                : "Save was not confirmed. Your draft is retained."
            actionText: (root.hasWorkspaceDraft && root.textDraft.canRetrySave) ? "Retry save" : "Reload"
            onActionTriggered: {
                if (root.hasWorkspaceDraft && root.textDraft.canRetrySave) {
                    root.retrySave()
                } else {
                    root.syncFromWorkspace(true)
                }
            }
        }

        // Live parse diagnostics banner
        Ui.Banner {
            objectName: "markdownDiagnosticsBanner"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.lg
            Layout.rightMargin: Ui.Metrics.lg
            Layout.topMargin: Ui.Metrics.sm
            visible: root.activeSource.hasWarnings
            status: Ui.Status.Warning
            message: root.warningCount === 1
                ? root.activeSource.firstDiagnostic
                : (root.warningCount + " parse warnings — " + root.activeSource.firstDiagnostic)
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
            visible: root.activeSource.hasWarnings && root._diagnosticsExpanded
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
                model: root.activeSource.diagnosticsModel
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
                    value: root.activeSource.markdown
                    placeholderText: "# Film Title\n\n## INT. LOCATION - DAY\n\n### Opening shot\nDescribe the visual action here.\n\n- **Duration:** 4s"
                    accessibleName: "Storyboard Markdown source"
                    onValuePreviewed: next => {
                        root.activeSource.markdown = next
                        parseTimer.restart()
                        autoSyncTimer.stop()
                    }
                    onValueCommitted: next => {
                        root.activeSource.markdown = next
                        parseTimer.stop()
                        if (root.hasWorkspaceDraft) {
                            root.syncEntities()
                            root.textDraft.parseNow()
                        } else {
                            fallbackBridge.parse(next, root.fallbackDocumentMap(), root.currentEntitiesMap())
                        }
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
                            text: root.shotCount + (root.shotCount === 1 ? " shot" : " shots")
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
                            model: root.activeSource.outlineModel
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
