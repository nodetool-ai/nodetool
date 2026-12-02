pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.CodeEditor
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "scriptsPanel"
    clip: true

    required property EditorController editor

    property string selectedScriptId: ""
    property bool creatingScript: false
    property string newScriptDraft: ""
    property string createError: ""

    readonly property bool wideLayout: width >= 540
    readonly property int selectedRow: {
        root.editor.scriptListModel.count
        root.editor.revision
        return root.editor.scriptListModel.rowForScript(root.selectedScriptId)
    }
    readonly property string selectedSource: {
        root.editor.scriptListModel.count
        root.editor.revision
        return root.selectedScriptId.length > 0
            ? root.editor.scriptListModel.sourceForScript(root.selectedScriptId)
            : ""
    }
    readonly property string currentLanguage: {
        root.editor.scriptListModel.count
        root.editor.revision
        if (root.selectedScriptId.length === 0) {
            return "luau"
        }
        const lang = root.editor.scriptListModel.languageForScript(root.selectedScriptId)
        return lang.length > 0 ? lang : "luau"
    }
    readonly property int selectedStateVersion: {
        root.editor.scriptListModel.count
        root.editor.revision
        const row = root.selectedRow
        if (row < 0) {
            return 1
        }
        const idx = root.editor.scriptListModel.index(row, 0)
        return Number(root.editor.scriptListModel.data(idx, ScriptListModel.StateVersionRole))
    }
    readonly property int selectedUsedByCount: {
        root.editor.scriptListModel.count
        root.editor.revision
        const row = root.selectedRow
        if (row < 0) {
            return 0
        }
        const idx = root.editor.scriptListModel.index(row, 0)
        return Number(root.editor.scriptListModel.data(idx, ScriptListModel.UsedByCountRole))
    }
    readonly property string selectedUsedBySummary: {
        root.editor.scriptListModel.count
        root.editor.revision
        const row = root.selectedRow
        if (row < 0) {
            return ""
        }
        const idx = root.editor.scriptListModel.index(row, 0)
        return String(root.editor.scriptListModel.data(idx, ScriptListModel.UsedBySummaryRole))
    }

    function selectScript(scriptId: string): void {
        if (scriptId.length === 0) {
            return
        }
        const row = root.editor.scriptListModel.rowForScript(scriptId)
        if (row < 0) {
            return
        }
        root.selectedScriptId = scriptId
        codeEditor.resetValue(root.editor.scriptListModel.sourceForScript(scriptId))
        codeEditor.focusEditor()
    }

    function ensureValidSelection(): void {
        const model = root.editor.scriptListModel
        if (model.count === 0) {
            if (root.selectedScriptId.length > 0) {
                root.selectedScriptId = ""
                codeEditor.resetValue("")
            }
            return
        }
        if (model.rowForScript(root.selectedScriptId) < 0) {
            const firstId = String(model.data(model.index(0, 0), ScriptListModel.ScriptIdRole))
            root.selectedScriptId = firstId
            codeEditor.resetValue(model.sourceForScript(firstId))
        }
    }

    function buildScriptOptions() {
        const model = root.editor.scriptListModel
        const items = []
        for (let i = 0; i < model.count; ++i) {
            const id = String(model.data(model.index(i, 0), ScriptListModel.ScriptIdRole))
            items.push({ label: id, value: id })
        }
        return items
    }

    function applyScriptSource(nextText: string): void {
        if (root.selectedScriptId.length === 0) {
            return
        }
        if (root.editor.editScript(root.selectedScriptId, nextText)) {
            codeEditor.resetValue(nextText)
        }
    }

    function submitNewScript(): void {
        const trimmed = root.newScriptDraft.trim()
        if (trimmed.length === 0) {
            root.createError = qsTr("Enter a script ID.")
            return
        }
        if (root.editor.createScript(trimmed)) {
            root.creatingScript = false
            root.newScriptDraft = ""
            root.createError = ""
            root.selectScript(trimmed)
        } else {
            root.createError = root.editor.diagnostic.length > 0
                ? root.editor.diagnostic
                : qsTr("Could not create script.")
        }
    }

    Component.onCompleted: root.ensureValidSelection()

    Connections {
        target: root.editor.scriptListModel
        function onCountChanged(): void {
            root.ensureValidSelection()
        }
        function onModelReset(): void {
            root.ensureValidSelection()
        }
    }

    Connections {
        target: root.editor
        function onDocumentChanged(): void {
            root.ensureValidSelection()
        }
    }

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            Ui.Select {
                objectName: "scriptSelectorBox"
                visible: !root.wideLayout && root.editor.scriptListModel.count > 0
                Layout.preferredWidth: Ui.Metrics.xxxl * 5
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Active script")
                value: root.selectedScriptId
                options: {
                    root.editor.scriptListModel.count
                    root.editor.revision
                    return root.buildScriptOptions()
                }
                onValueCommitted: nextId => root.selectScript(String(nextId))
            }

            Ui.EditorButton {
                objectName: "newScriptButton"
                iconName: "add"
                text: qsTr("New")
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Create new script")
                onClicked: {
                    root.creatingScript = !root.creatingScript
                    root.createError = ""
                    if (root.creatingScript) {
                        newScriptField.forceActiveFocus()
                    }
                }
            }

            Ui.ToolbarIconButton {
                objectName: "deleteScriptButton"
                iconName: "deleteOutline"
                iconTone: Ui.Text.Error
                accessibleName: qsTr("Delete selected script")
                enabled: root.selectedScriptId.length > 0
                onClicked: {
                    const target = root.selectedScriptId
                    if (target.length > 0 && root.editor.deleteScript(target)) {
                        root.ensureValidSelection()
                    }
                }
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.EditorButton {
                objectName: "compileScriptButton"
                variant: Ui.EditorButton.Primary
                density: Ui.EditorButton.Compact
                text: root.width < 460 ? qsTr("Apply") : qsTr("Compile / Apply")
                accessibleName: qsTr("Compile and apply script")
                shortcutText: "Mod+S"
                enabled: root.selectedScriptId.length > 0 && codeEditor.dirty
                onClicked: root.applyScriptSource(codeEditor.draftText)
            }

            Ui.EditorButton {
                objectName: "scriptDiagnosticButton"
                variant: root.editor.scriptDiagnosticRunning
                    ? Ui.EditorButton.Destructive
                    : Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                iconName: root.editor.scriptDiagnosticRunning ? "stop" : "playArrow"
                text: root.editor.scriptDiagnosticRunning
                    ? qsTr("Cancel")
                    : root.width < 460
                        ? qsTr("10s Diag")
                        : qsTr("Run 10s Diagnostic")
                accessibleName: root.editor.scriptDiagnosticRunning
                    ? qsTr("Cancel script diagnostic")
                    : qsTr("Run 10 second script diagnostic")
                enabled: root.editor.scriptListModel.count > 0 || root.editor.scriptDiagnosticRunning
                onClicked: {
                    if (root.editor.scriptDiagnosticRunning) {
                        root.editor.cancelScriptDiagnostic()
                    } else {
                        root.editor.runScriptDiagnostic(10)
                    }
                }
            }

            Item {
                Layout.fillWidth: true
            }

            Ui.Chip {
                visible: root.selectedScriptId.length > 0 && codeEditor.dirty
                variant: Ui.Chip.Tone
                tone: Ui.Text.Warning
                text: qsTr("Modified")
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.sm
            Layout.rightMargin: Ui.Metrics.sm
            Layout.bottomMargin: Ui.Metrics.sm
            spacing: Ui.Metrics.xs
            visible: root.creatingScript

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.TextField {
                    id: newScriptField
                    objectName: "newScriptIdField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    placeholderText: qsTr("Script ID (e.g. player_controller)")
                    accessibleName: qsTr("New script ID")
                    value: root.newScriptDraft
                    onValuePreviewed: v => root.newScriptDraft = v
                    onValueCommitted: v => {
                        root.newScriptDraft = v
                        root.submitNewScript()
                    }
                }

                Ui.EditorButton {
                    objectName: "confirmNewScriptButton"
                    variant: Ui.EditorButton.Primary
                    density: Ui.EditorButton.Compact
                    text: qsTr("Create")
                    onClicked: root.submitNewScript()
                }

                Ui.EditorButton {
                    variant: Ui.EditorButton.Flat
                    density: Ui.EditorButton.Compact
                    text: qsTr("Cancel")
                    onClicked: {
                        root.creatingScript = false
                        root.newScriptDraft = ""
                        root.createError = ""
                    }
                }
            }

            Ui.Text {
                visible: root.createError.length > 0
                text: root.createError
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Error
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
            }
        }

        Ui.Banner {
            objectName: "scriptDiagnosticBanner"
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.sm
            Layout.rightMargin: Ui.Metrics.sm
            Layout.bottomMargin: Ui.Metrics.sm
            visible: root.editor.scriptDiagnosticError.length > 0
                || root.editor.scriptDiagnosticSummary.length > 0
            status: root.editor.scriptDiagnosticError.length > 0
                ? Ui.Status.Error
                : Ui.Status.Info
            message: root.editor.scriptDiagnosticError.length > 0
                ? root.editor.scriptDiagnosticError
                : root.editor.scriptDiagnosticSummary
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0
            visible: root.editor.scriptListModel.count > 0

            ListView {
                id: scriptSidebar
                objectName: "scriptListView"
                visible: root.wideLayout
                Layout.preferredWidth: Ui.Metrics.xxxl * 6
                Layout.fillHeight: true
                clip: true
                reuseItems: true
                model: root.editor.scriptListModel
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Ui.ListRow {
                    id: scriptRow
                    required property string scriptId
                    required property int lineCount
                    required property int usedByCount
                    required property string usedBySummary

                    objectName: "scriptRow-" + scriptId
                    width: scriptSidebar.width
                    height: scriptRowContent.implicitHeight + Ui.Metrics.md
                    flat: true
                    active: scriptId === root.selectedScriptId
                    accessibleName: scriptId
                    onClicked: root.selectScript(scriptId)

                    ColumnLayout {
                        id: scriptRowContent
                        anchors.fill: parent
                        anchors.leftMargin: Ui.Metrics.md
                        anchors.rightMargin: Ui.Metrics.md
                        spacing: Ui.Metrics.micro

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs

                            Ui.Icon {
                                name: "code"
                                size: Ui.Metrics.iconXs
                                tone: scriptRow.active ? Ui.Text.Primary : Ui.Text.Secondary
                            }

                            Ui.Text {
                                Layout.fillWidth: true
                                text: scriptRow.scriptId
                                role: Ui.Typography.MonoCaption
                                weight: scriptRow.active ? Font.DemiBold : Font.Normal
                                tight: true
                                elide: Text.ElideRight
                            }
                        }

                        Ui.Text {
                            Layout.fillWidth: true
                            text: scriptRow.usedByCount > 0
                                ? qsTr("%1 lines · %2").arg(scriptRow.lineCount).arg(scriptRow.usedBySummary)
                                : qsTr("%1 lines · Unused").arg(scriptRow.lineCount)
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            tight: true
                            elide: Text.ElideRight
                        }
                    }
                }
            }

            Ui.Separator {
                visible: root.wideLayout
                orientation: Qt.Vertical
                Layout.fillHeight: true
            }

            ColumnLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 0

                RowLayout {
                    Layout.fillWidth: true
                    Layout.leftMargin: Ui.Metrics.md
                    Layout.rightMargin: Ui.Metrics.md
                    Layout.topMargin: Ui.Metrics.xs
                    Layout.bottomMargin: Ui.Metrics.xs
                    spacing: Ui.Metrics.sm
                    visible: root.selectedScriptId.length > 0

                    Ui.Text {
                        text: root.selectedScriptId
                        role: Ui.Typography.MonoCaption
                        weight: Font.DemiBold
                        tight: true
                    }

                    Ui.Chip {
                        objectName: "scriptLanguageBadge"
                        variant: Ui.Chip.Tone
                        tone: root.currentLanguage === "luau" ? Ui.Text.Info : Ui.Text.Secondary
                        text: root.currentLanguage === "luau" ? qsTr("Luau") : qsTr("JS")
                    }

                    Ui.Text {
                        Layout.fillWidth: true
                        text: root.selectedUsedByCount > 0
                            ? qsTr("Used by: %1").arg(root.selectedUsedBySummary)
                            : qsTr("Not attached to any entity")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                        elide: Text.ElideRight
                    }
                }

                CodeEditor {
                    id: codeEditor
                    objectName: "scriptCodeEditor"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.leftMargin: Ui.Metrics.sm
                    Layout.rightMargin: Ui.Metrics.sm
                    Layout.bottomMargin: Ui.Metrics.xs
                    language: root.currentLanguage === "luau" ? "luau" : "javascript"
                    value: root.selectedSource
                    readOnly: root.selectedScriptId.length === 0
                    accessibleName: qsTr("Behavior script editor")
                    onValueCommitted: committed => root.applyScriptSource(committed)
                }

                Ui.Separator {
                    Layout.fillWidth: true
                }

                RowLayout {
                    Layout.fillWidth: true
                    Layout.leftMargin: Ui.Metrics.md
                    Layout.rightMargin: Ui.Metrics.md
                    Layout.topMargin: Ui.Metrics.xs
                    Layout.bottomMargin: Ui.Metrics.xs
                    spacing: Ui.Metrics.md

                    Ui.Text {
                        objectName: "scriptCursorPosition"
                        text: qsTr("Ln %1, Col %2").arg(codeEditor.cursorLine + 1).arg(codeEditor.cursorColumn + 1)
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Ui.Text {
                        objectName: "scriptCharCount"
                        text: qsTr("%1 chars").arg(codeEditor.draftText.length)
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }

                    Item {
                        Layout.fillWidth: true
                    }

                    Ui.Text {
                        objectName: "scriptStateVersion"
                        visible: root.selectedScriptId.length > 0
                        text: qsTr("State v%1").arg(root.selectedStateVersion)
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                }
            }
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: root.editor.scriptListModel.count === 0

            Ui.EmptyState {
                anchors.centerIn: parent
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 4, root.width - Ui.Metrics.xl)
                title: qsTr("No scripts yet")
                message: qsTr("Create a Luau behavior script to attach to entities in this game.")
                actionText: qsTr("New script")
                onActionTriggered: {
                    root.creatingScript = true
                    newScriptField.forceActiveFocus()
                }
            }
        }
    }
}
