pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import QtQuick.Dialogs
import NodeTool.ModelPicker

// Follows web MediaChatComposer.tsx: attach, permission, model and reasoning
// chips, the @ asset picker and Send.
Ui.Surface {
    id: root
    required property var session
    property string previousThread: ""
    readonly property bool running: session && ["loading", "running", "streaming", "sending", "stopping"].indexOf(session.turnStatus) >= 0
    readonly property bool hasAttachments: !!session && !!session.attachments && session.attachments.length > 0
    // The @ mention being typed, as {start, end, query}, or null.
    property var mention: null
    property int dismissedMention: -1
    property string mentionTab: "recent"
    property int mentionIndex: 0
    readonly property var mentionAssets: !mention || !session ? [] : (mentionTab === "recent" ? session.recentAssets : session.assetResults) || []
    // MediaChatComposer.tsx isCompact: icon-first chips below the narrow card width.
    readonly property bool compact: width > 0 && width < ChatMetrics.narrowComposer
    // usePromptHistory.ts: sent prompts for this composer, the entry being
    // shown (-1 for the live draft) and the draft kept while navigating.
    property var promptHistory: []
    property int historyIndex: -1
    property string historyStash: ""
    readonly property var activePermission: {
        const modes = root.session && root.session.permissionModes ? root.session.permissionModes : []
        for (let i = 0; i < modes.length; ++i) {
            if (modes[i].value === root.session.permissionMode) {
                return modes[i]
            }
        }
        return {value: "default", label: qsTr("Default"), description: ""}
    }
    // The composer is the prompt field: an input surface whose border
    // answers hover and takes the focus colour while the prompt is edited.
    variant: Ui.Surface.Input
    radius: ChatMetrics.composerRadius
    border.width: editor.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
    border.color: editor.activeFocus ? Ui.Theme.borderFocus : composerHover.hovered ? Qt.tint(Ui.Theme.borderControl, Ui.Theme.actionPressed) : Ui.Theme.borderControl
    HoverHandler { id: composerHover }
    implicitHeight: composerContent.implicitHeight + Ui.Metrics.md * 2
    objectName: "chatComposer"
    // The host app's provider settings dialog. The standalone chat app has none and opens the web settings.
    function nativeProviderSettings() {
        const pending = root.Window.window ? [root.Window.window.contentItem] : []
        while (pending.length > 0) {
            const item = pending.shift()
            if (item.objectName === "providerSettingsDialog") {
                return item
            }
            const data = item.data || []
            for (let i = 0; i < data.length; ++i) {
                pending.push(data[i])
            }
        }
        return null
    }
    function focusEditor() {
        editor.forceActiveFocus()
    }
    // useTextareaAssetMention.tsx syncFromTextarea.
    function syncMention() {
        if (!root.session || !root.session.mentionTrigger) {
            return
        }
        const trigger = root.session.mentionTrigger(editor.text, editor.cursorPosition)
        if (trigger.start === undefined) {
            root.dismissedMention = -1
            root.closeMention()
            return
        }
        if (trigger.start === root.dismissedMention) {
            return
        }
        root.dismissedMention = -1
        if (!root.mention || root.mention.start !== trigger.start) {
            root.mentionIndex = 0
            root.mentionTab = root.session.recentAssets.length > 0 ? "recent" : "saved"
        }
        root.mention = trigger
        root.session.searchAssets(trigger.query)
    }
    function closeMention() {
        if (root.mention === null) {
            return
        }
        root.mention = null
        root.mentionIndex = 0
        root.session.closeAssetSearch()
    }
    // A picked asset is attached, not written into the prompt.
    function selectMention(index) {
        const asset = root.mentionAssets[index]
        if (!asset || !root.mention) {
            return
        }
        const result = root.session.removeMention(editor.text, root.mention.start, root.mention.end)
        root.session.attachAsset(asset)
        editor.text = result.text
        root.session.draft = result.text
        editor.cursorPosition = result.caret
        root.closeMention()
        editor.forceActiveFocus()
    }
    function submit() {
        if (!root.session || root.running) {
            return
        }
        if (editor.text.trim().length === 0 && !root.hasAttachments) {
            return
        }
        root.recordPrompt(editor.text)
        root.session.send()
    }
    // usePromptHistory.ts record: skips blanks and consecutive duplicates.
    function recordPrompt(prompt) {
        root.historyIndex = -1
        root.historyStash = ""
        if (prompt.trim().length === 0 || root.promptHistory[root.promptHistory.length - 1] === prompt) {
            return
        }
        const history = root.promptHistory.slice()
        history.push(prompt)
        while (history.length > ChatMetrics.promptHistory) {
            history.shift()
        }
        root.promptHistory = history
    }
    function showHistory(prompt) {
        editor.text = prompt
        root.session.draft = prompt
        editor.cursorPosition = prompt.length
    }
    // usePromptHistory.ts handleKeyDown: Up from the start of the field steps
    // back, Down from its end steps forward and past the newest entry restores
    // the draft. Returns true when it took the key.
    function navigateHistory(up) {
        const history = root.promptHistory
        if (history.length === 0) {
            return false
        }
        if (up) {
            if (root.historyIndex === -1) {
                if (editor.selectionStart !== 0 || editor.selectionEnd !== 0) {
                    return false
                }
                root.historyStash = editor.text
                root.historyIndex = history.length - 1
                root.showHistory(history[root.historyIndex])
                return true
            }
            if (root.historyIndex > 0) {
                root.historyIndex -= 1
                root.showHistory(history[root.historyIndex])
            }
            return true
        }
        if (root.historyIndex === -1 || editor.selectionStart !== editor.text.length || editor.selectionEnd !== editor.text.length) {
            return false
        }
        if (root.historyIndex < history.length - 1) {
            root.historyIndex += 1
            root.showHistory(history[root.historyIndex])
            return true
        }
        root.historyIndex = -1
        root.showHistory(root.historyStash)
        return true
    }
    ColumnLayout {
        id: composerContent
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.md
        Ui.Surface {
            id: mentionMenu
            objectName: "assetMentionMenu"
            variant: Ui.Surface.Overlay
            visible: root.mention !== null
            radius: Ui.Metrics.radiusOverlay
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(ChatMetrics.mentionMenu, mentionContent.implicitHeight + Ui.Metrics.xs * 2)
            ColumnLayout {
                id: mentionContent
                anchors.fill: parent
                anchors.margins: Ui.Metrics.xs
                spacing: Ui.Metrics.xs
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Ui.EditorButton {
                        objectName: "assetMentionRecent"
                        focusPolicy: Qt.NoFocus
                        text: qsTr("Recent")
                        variant: Ui.EditorButton.Flat
                        active: root.mentionTab === "recent"
                        onClicked: {
                            root.mentionTab = "recent"
                            root.mentionIndex = 0
                            editor.forceActiveFocus()
                        }
                    }
                    Ui.EditorButton {
                        objectName: "assetMentionSaved"
                        focusPolicy: Qt.NoFocus
                        text: qsTr("Saved")
                        variant: Ui.EditorButton.Flat
                        active: root.mentionTab === "saved"
                        onClicked: {
                            root.mentionTab = "saved"
                            root.mentionIndex = 0
                            editor.forceActiveFocus()
                        }
                    }
                    Item {
                        Layout.fillWidth: true
                    }
                }
                ListView {
                    id: mentionList
                    objectName: "assetMentionList"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.preferredHeight: contentHeight
                    clip: true
                    model: root.mentionAssets
                    currentIndex: root.mentionIndex
                    ScrollBar.vertical: Ui.ScrollBar {}
                    onAtYEndChanged: if (atYEnd && root.mentionTab === "saved") root.session.loadMoreAssets()
                    delegate: Ui.ListRow {
                        id: assetRow
                        required property var modelData
                        required property int index
                        objectName: "assetMention-" + modelData.id
                        focusPolicy: Qt.NoFocus
                        width: ListView.view.width
                        active: index === root.mentionIndex
                        accessibleName: (modelData.name || modelData.id) + ", " + (modelData.content_type || "")
                        onClicked: root.selectMention(index)
                        onHoveredChanged: if (hovered) root.mentionIndex = index
                        RowLayout {
                            width: assetRow.availableWidth
                            spacing: Ui.Metrics.sm
                            Ui.Text {
                                Layout.fillWidth: true
                                role: Ui.Typography.SansLabel
                                text: assetRow.modelData.name || assetRow.modelData.id
                                elide: Text.ElideMiddle
                            }
                            Ui.Text {
                                role: Ui.Typography.SansCaption
                                tone: Ui.Text.Secondary
                                text: assetRow.modelData.content_type || ""
                            }
                        }
                    }
                }
                Ui.Text {
                    objectName: "assetMentionEmpty"
                    Layout.fillWidth: true
                    Layout.margins: Ui.Metrics.sm
                    visible: root.mentionAssets.length === 0
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                    text: root.mentionTab === "recent" ? qsTr("No recent assets") : qsTr("No matching assets")
                }
            }
        }
        ScrollView {
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(Ui.Metrics.comfortable * 5, Math.max(Ui.Metrics.comfortable * 2, editor.implicitHeight))
            // The draft and its placeholder wrap at the composer width instead of scrolling sideways.
            contentWidth: availableWidth
            Ui.TextArea {
                id: editor
                objectName: "chatInput"
                variant: Ui.TextArea.Plain
                value: root.session ? root.session.draft : ""
                placeholderText: qsTr("Ask anything, or type @ to add an asset…")
                wrapMode: TextEdit.Wrap
                selectByMouse: true
                accessibleName: qsTr("Message prompt")
                onValuePreviewed: value => {
                    if (root.session && root.session.draft !== value) {
                        root.session.draft = value
                    }
                }
                onTextChanged: root.syncMention()
                onCursorPositionChanged: root.syncMention()
                // MediaChatComposer.tsx handleKeyDown: an IME composition keeps its
                // keys, the mention picker takes navigation keys next, then Escape
                // stops a reply in flight, then prompt history, then Enter sends
                // and Shift+Enter inserts a line.
                Keys.onPressed: event => {
                    if (inputMethodComposing) {
                        return
                    }
                    if (root.mention !== null && !inputMethodComposing) {
                        if (event.key === Qt.Key_Escape) {
                            root.dismissedMention = root.mention.start
                            root.closeMention()
                            event.accepted = true
                            return
                        }
                        const count = root.mentionAssets.length
                        if (count > 0 && event.key === Qt.Key_Down) {
                            root.mentionIndex = (root.mentionIndex + 1) % count
                            event.accepted = true
                            return
                        }
                        if (count > 0 && event.key === Qt.Key_Up) {
                            root.mentionIndex = (root.mentionIndex - 1 + count) % count
                            event.accepted = true
                            return
                        }
                        if (count > 0 && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Tab)) {
                            root.selectMention(Math.min(root.mentionIndex, count - 1))
                            event.accepted = true
                            return
                        }
                    }
                    if (event.key === Qt.Key_Escape && root.running && root.session.turnStatus !== "stopping") {
                        root.session.stop()
                        event.accepted = true
                        return
                    }
                    const plain = (event.modifiers & (Qt.ShiftModifier | Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) === 0
                    if (plain && (event.key === Qt.Key_Up || event.key === Qt.Key_Down) && root.navigateHistory(event.key === Qt.Key_Up)) {
                        event.accepted = true
                        return
                    }
                    // The web sends on Enter and Ctrl+Enter and leaves Shift, Alt and
                    // Cmd (Meta on the web) to the text field.
                    if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !(event.modifiers & (Qt.ShiftModifier | Qt.AltModifier))) {
                        root.submit()
                        event.accepted = true
                    }
                }
            }
        }
        Repeater {
            model: root.session ? root.session.attachments : []
            delegate: RowLayout {
                id: attachmentRow
                required property var modelData
                Layout.fillWidth: true
                Ui.Text {
                    role: Ui.Typography.SansLabel
                    Layout.fillWidth: true
                    text: attachmentRow.modelData.name + " · " + attachmentRow.modelData.status
                    tone: Ui.Text.Secondary
                    elide: Text.ElideMiddle
                }
                Ui.Progress {
                    accessibleName: qsTr("Attachment upload progress")
                    from: 0
                    to: 100
                    visible: attachmentRow.modelData.status === "uploading"
                    value: attachmentRow.modelData.progress || 0
                }
                Ui.EditorButton {
                    text: attachmentRow.modelData.status === "uploading" ? qsTr("Cancel upload") : qsTr("Remove")
                    onClicked: root.session.removeAttachment(attachmentRow.modelData.id)
                }
            }
        }
        // One row, as in MediaChatComposer.tsx: attach and permission on the
        // left, the chat model, reasoning and Send on the right.
        RowLayout {
            id: chipRow
            objectName: "composerChips"
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs
            Ui.ToolbarIconButton {
                text: qsTr("Add to message")
                iconName: "add"
                variant: Ui.EditorButton.Flat
                enabled: !!root.session && !root.running
                onClicked: fileDialog.open()
            }
            // PermissionSelector.tsx: the thread's permission mode, dot only when narrow.
            Ui.MenuButton {
                id: permissionChip
                objectName: "permissionChip"
                visible: !!root.session && !!root.session.permissionModes
                text: root.activePermission.label
                iconName: "statusDot"
                description: qsTr("Permission: ") + root.activePermission.label + " — " + root.activePermission.description
                accessibleName: qsTr("Permission mode: ") + root.activePermission.label
                display: root.compact ? AbstractButton.IconOnly : AbstractButton.TextBesideIcon
                circular: true
                variant: Ui.EditorButton.Flat
                menu: permissionMenu
                Ui.ContextMenu {
                    id: permissionMenu
                    Instantiator {
                        model: root.session && root.session.permissionModes ? root.session.permissionModes : []
                        delegate: Ui.MenuItem {
                            required property var modelData
                            objectName: "permission-" + modelData.value
                            text: modelData.label
                            iconName: "statusDot"
                            accessibleName: modelData.label + ", " + modelData.description
                            checkable: true
                            checked: !!root.session && root.session.permissionMode === modelData.value
                            onTriggered: root.session.permissionMode = modelData.value
                        }
                        onObjectAdded: (index, object) => permissionMenu.insertItem(index, object)
                        onObjectRemoved: (index, object) => permissionMenu.removeItem(object)
                    }
                }
            }
            // Takes only the space the chips leave and shows while the prompt
            // is edited or a reply runs, when its whole text fits.
            Ui.ShortcutHint {
                objectName: "composerShortcutHint"
                Layout.fillWidth: true
                Layout.minimumWidth: Ui.Metrics.none
                Layout.preferredWidth: Ui.Metrics.none
                horizontalAlignment: Text.AlignRight
                text: root.running ? qsTr("Esc to stop") : qsTr("Enter to send, Shift+Enter for a new line")
                opacity: !root.compact && (editor.activeFocus || root.running) && width >= implicitWidth ? 1 : 0
                Behavior on opacity {
                    enabled: !Ui.Theme.reducedMotion
                    NumberAnimation { duration: Ui.Metrics.motionQuick }
                }
            }
            // As in Claude, the chat model and its reasoning level sit beside
            // Send, the button that uses them (MediaChatComposer.tsx).
            Ui.EditorButton {
                id: modelChooser
                objectName: "chooseChatModel"
                Layout.maximumWidth: Math.max(Ui.Metrics.comfortable, root.width - Ui.Metrics.comfortable * 4)
                variant: Ui.EditorButton.Flat
                circular: true
                text: root.session && root.session.model
                      ? root.session.model + (root.session.modelCatalog.loaded && !root.session.modelCatalog.selectionAvailable ? qsTr(" (Unavailable)") : "")
                      : qsTr("Default model")
                accessibleName: qsTr("Choose provider and model")
                trailingIconName: "arrowDropDown"
                menuButton: true
                menuExpanded: modelPickerLoader.item ? modelPickerLoader.item.visible : false
                enabled: !!modelPickerLoader.item
                onClicked: modelPickerLoader.item.openAt(modelChooser)
            }
            // ReasoningSelector.tsx renders only for a model that takes a reasoning level.
            Ui.MenuButton {
                id: reasoningChip
                objectName: "reasoningChip"
                visible: !!root.session && !!root.session.reasoningSupported
                readonly property var level: {
                    const levels = root.session && root.session.reasoningLevels ? root.session.reasoningLevels : []
                    for (let i = 0; i < levels.length; ++i) {
                        if (levels[i].value === (root.session ? root.session.reasoningEffort : "")) {
                            return levels[i]
                        }
                    }
                    return {value: "", label: qsTr("Default")}
                }
                text: level.label
                iconName: "memory"
                description: qsTr("Reasoning: ") + level.label
                accessibleName: qsTr("Reasoning level: ") + level.label
                display: root.compact ? AbstractButton.IconOnly : AbstractButton.TextBesideIcon
                circular: true
                variant: Ui.EditorButton.Flat
                menu: reasoningMenu
                Ui.ContextMenu {
                    id: reasoningMenu
                    Instantiator {
                        model: root.session && root.session.reasoningLevels ? root.session.reasoningLevels : []
                        delegate: Ui.MenuItem {
                            required property var modelData
                            objectName: "reasoning-" + (modelData.value || "default")
                            text: modelData.label
                            accessibleName: modelData.label + ", " + modelData.description
                            checkable: true
                            checked: !!root.session && root.session.reasoningEffort === modelData.value
                            onTriggered: root.session.reasoningEffort = modelData.value
                        }
                        onObjectAdded: (index, object) => reasoningMenu.insertItem(index, object)
                        onObjectRemoved: (index, object) => reasoningMenu.removeItem(object)
                    }
                }
            }
            Ui.ToolbarIconButton {
                objectName: "sendMessage"
                text: root.running ? qsTr("Stop") : qsTr("Send")
                iconName: root.running ? "stop" : "send"
                variant: Ui.EditorButton.Primary
                Layout.preferredWidth: Ui.Metrics.xxxl
                implicitHeight: Ui.Metrics.xxxl
                enabled: !!root.session && root.session.turnStatus !== "stopping" && (root.running || editor.text.trim().length > 0 || root.hasAttachments)
                onClicked: {
                    if (root.running) {
                        root.session.stop()
                    } else {
                        root.submit()
                    }
                }
            }
        }
    }
    Component.onCompleted: previousThread = session ? session.selectedThreadId : ""
    Connections {
        target: root.session
        ignoreUnknownSignals: true
        function onStateChanged() {
            if (root.session.selectedThreadId !== root.previousThread) {
                root.previousThread = root.session.selectedThreadId
                editor.cancelEdit()
            } else if (root.session.selectedThreadId !== "" && root.session.draft === "" && editor.text !== "" && !editor.inputMethodComposing) {
                // A sent draft clears the prompt.
                editor.cancelEdit()
                editor.text = ""
            }
        }
        function onModelPickerRequested() {
            if (modelPickerLoader.item) {
                modelPickerLoader.item.openAt(modelChooser)
            }
        }
        function onProviderSetupRequested() {
            const dialog = root.nativeProviderSettings()
            if (dialog) {
                dialog.open()
            } else if (modelPickerLoader.item) {
                modelPickerLoader.item.openAt(modelChooser)
            }
        }
    }
    Loader {
        id: modelPickerLoader
        active: !!root.session && !!root.session.modelCatalog
        sourceComponent: ModelPicker {
            catalog: root.session.modelCatalog
            allowServerDefault: true
            onUseServerDefaultRequested: {
                root.session.useServerDefaultModel()
                close()
            }
            onAddProvidersRequested: {
                const dialog = root.nativeProviderSettings()
                close()
                if (dialog) {
                    dialog.open()
                } else {
                    root.session.openProviderSettings()
                }
            }
            onConnectProviderRequested: provider => {
                const dialog = root.nativeProviderSettings()
                if (dialog && dialog.preselect) dialog.preselect(provider)
            }
        }
    }
    FileDialog {
        id: fileDialog
        title: qsTr("Attach a file")
        onAccepted: root.session.addAttachment(selectedFile)
    }
}
