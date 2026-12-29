// nt-panel: slot=toolbarHost id=aiGenerate order=90 title="Generate"
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.TimelinePlayer
import NodeTool.Storyboard
import NodeTool.UiPrimitives as Ui
import NodeTool.ModelPicker
import "../Tracks" as Tracks
import "../assets/AssetContext.js" as Context

Item {
    id: root
    readonly property var pickerCatalog: catalog
    property TimelineModel timeline: null
    property ClipGestureController gestures: null
    property TimelineViewState viewState: null
    property bool compact: false
    implicitWidth: button.implicitWidth
    implicitHeight: button.implicitHeight

    property string mediaMode: "Video"
    property var durationValue: null
    property string aspectValue: ""
    property string resolutionValue: ""
    property string voiceValue: ""
    property var referenceIds: []
    property string previewClipId: ""
    property string previewTakeId: ""
    property url previewUrl: ""
    AssetBrowser { id: referenceBrowser; timeline: root.timeline }
    EntityReferenceController {
        id: entities
        projectId: root.timeline ? root.timeline.projectId : ""
    }
    ModelCatalogController {
        id: catalog
        mode: mode.currentIndex === 0 ? "video" : mode.currentIndex === 1 ? "audio" : "music"
    }
    Connections { target: root.timeline; function onDocumentReplaced() { catalog.reload() } }
    property alias generationController: generation
    property var registeredGestures: null
    function registerHost() {
        if (registeredGestures) AiHostRegistry.unregisterHost(registeredGestures, root)
        registeredGestures = gestures
        if (registeredGestures) AiHostRegistry.registerHost(registeredGestures, root)
    }
    signal reviewRequested()
    function editorAbove() {
        let item = parent
        while (item) {
            if (item.dockCanvas !== undefined) return item
            item = item.parent
        }
        return null
    }
    // Shows the form: the AI panel holds it, so reveal that panel.
    function openReview() {
        generation.open()
        catalog.activate()
        const editor = editorAbove()
        if (editor && editor.dockCanvas) editor.dockCanvas.revealPanel("ai")
        reviewRequested()
        Qt.callLater(() => { if (form.visible) prompt.forceActiveFocus() })
    }
    // The image assets a Library drag carries: one tile, or the whole selection.
    function referenceImagesOf(source) {
        if (!source || !source.asset) return []
        const raw = source.asset
        // A selection is a list: a JavaScript array, or a sequence from C++.
        const assets = typeof raw === "object" && typeof raw.length === "number" ? Array.from(raw) : [raw]
        const images = []
        for (const asset of assets) {
            if (asset && asset.id && String(asset.content_type || "").startsWith("image/")) images.push(asset)
        }
        return images
    }
    // References apply to video, so a drop switches the form to Video.
    function addReferences(ids) {
        const known = new Set(root.referenceIds)
        const added = []
        for (const id of ids) {
            if (!known.has(id)) { known.add(id); added.push(id) }
        }
        if (added.length > 0) root.referenceIds = [...root.referenceIds, ...added]
        root.mediaMode = "Video"
    }
    function hostForm(target) {
        if (!target) return
        form.parent = target
        form.visible = true
    }
    function releaseForm(target) {
        if (form.parent !== target) return
        form.visible = false
        form.parent = root
    }
    // Generate with one Library image attached as a reference (Export Frame's route).
    function openWithReference(assetId) {
        root.mediaMode = "Video"
        if (!root.referenceIds.includes(assetId)) root.referenceIds = [...root.referenceIds, assetId]
        openReview()
    }
    Component.onCompleted: {
        registerHost()
        // The MCP generate tools reach this controller through the assistant
        // session. The Assistant panel's bindGenerationController(editor)
        // searches the editor's QObject children, and the toolbar host does not
        // create this form under the editor, so the form hands it over itself.
        Qt.callLater(() => {
            if (typeof nativeAssistantTools === "undefined" || !nativeAssistantTools) return
            if (nativeAssistantTools.timeline !== generation.timeline) return
            if (!nativeAssistantTools.generationController) nativeAssistantTools.generationController = generation
        })
    }
    Component.onDestruction: if (registeredGestures) AiHostRegistry.unregisterHost(registeredGestures, root)
    onGesturesChanged: registerHost()
    GenerationController {
        id: generation
        objectName: "generationController"
        timeline: root.timeline
        onClipInserted: clipId => {
            if (root.gestures) root.gestures.selection = [clipId]
        }
    }
    Connections {
        target: generation.previewTimeline
        function onChanged(changes) {
            if (!changes.affectsClips([root.previewClipId])) return
            if (root.previewTakeId !== "") root.previewUrl = generation.previewUrl(root.previewClipId, root.previewTakeId)
        }
    }
    Connections {
        target: root.gestures ? root.gestures.clock : null
        function onPlayingChanged() {
            if (root.gestures.clock.playing && generation.previewClock.playing) generation.stopPreview()
        }
    }
    Ui.ToolbarIconButton {
        id: button
        objectName: "generateButton"
        text: root.compact ? "" : "Generate"
        accessibleName: "Generate"
        display: root.compact ? AbstractButton.IconOnly : AbstractButton.TextBesideIcon
        iconName: "autoAwesome"
        onClicked: {
            root.openReview()
        }
    }
    readonly property string shortcutLabel: Qt.platform.os === "osx" ? "⌘↵" : "Ctrl+Enter"
    readonly property bool canGenerate: generation.ready && !generation.busy && prompt.text.trim() !== "" && catalog.selectionAvailable
    function openProviderSettings() {
        const dialog = Context.itemNamed(root.Window.window ? root.Window.window.contentItem : null, "providerSettingsDialog")
        if (dialog) dialog.open()
    }
    function submit() {
        if (!root.canGenerate) return
        const start = root.gestures && root.gestures.clock ? root.gestures.clock.time : 0
        generation.submit(mode.currentIndex === 0 ? "video" : mode.currentIndex === 1 ? "audio" : "music",
            catalog.selectedProvider, catalog.selectedModelId, prompt.text.trim(), mode.currentIndex === 1 ? 4 : Number(duration.currentText),
            aspect.currentText, resolution.currentText, voice.currentText, root.referenceIds, start, entities.selectedIds)
    }
    EntityMentionPopup {
        id: generateMentionPopup
        objectName: "generationMentionPopup"
        targetArea: prompt
        entitySource: entities
        mentionsEnabled: form.visible && mode.currentIndex === 0
        onMentionSelected: (entityId, entityName, updatedText, newCursorPosition) => {
            if (!entities.selectedIds.includes(entityId)) {
                entities.toggleEntity(entityId)
            }
        }
    }
    Ui.Dialog {
        id: entityPicker
        objectName: "entityPicker"
        width: Math.min(Ui.Metrics.dialogCompactWidth, (parent ? parent.width : 0) - 2 * Ui.Metrics.xl)
        height: Math.min(500, (parent ? parent.height : 0) - 2 * Ui.Metrics.xl)
        modal: true
        title: "Choose entities"
        returnFocusTo: pickEntities
        ColumnLayout {
            anchors.fill: parent
            spacing: Ui.Metrics.md
            Ui.Banner { Layout.fillWidth: true; visible: entities.error !== ""; status: Ui.Status.Error; message: entities.error; retryable: true; onRetryRequested: entities.reload() }
            Ui.EmptyState {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: !entities.loading && entities.error === "" && entities.entities.length === 0
                maxTextWidth: width
                title: "No entities yet"
                message: "Create characters, products or places in the Entities panel, then attach them here."
            }
            ListView {
                visible: entities.entities.length > 0
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                model: entities.entities
                delegate: Ui.EditorButton {
                    variant: Ui.EditorButton.Flat
                    contentAlignment: Qt.AlignLeft
                    required property var modelData
                    readonly property bool chosen: entities.selectedIds.includes(modelData.id)
                    width: ListView.view.width
                    text: modelData.name || modelData.id
                    active: chosen
                    trailingIconName: chosen ? "check" : ""
                    Accessible.checkable: true
                    Accessible.checked: chosen
                    onClicked: entities.toggleEntity(modelData.id)
                }
            }
            Ui.EditorButton { Layout.alignment: Qt.AlignRight; variant: Ui.EditorButton.Primary; text: "Done"; onClicked: entityPicker.close() }
        }
    }
    Ui.Dialog {
        id: referencePicker
        objectName: "referencePicker"
        width: Math.min(Ui.Metrics.dialogCompactWidth, (parent ? parent.width : 0) - 2 * Ui.Metrics.xl)
        height: Math.min(500, (parent ? parent.height : 0) - 2 * Ui.Metrics.xl)
        modal: true
        title: "Choose reference images"
        returnFocusTo: pickReferences
        ColumnLayout {
            anchors.fill: parent
            spacing: Ui.Metrics.md
            Ui.EditorButton { text: "Up"; iconName: "arrowBack"; variant: Ui.EditorButton.Flat; visible: referenceBrowser.folderId !== ""; onClicked: referenceBrowser.goUp() }
            Ui.Banner { Layout.fillWidth: true; visible: referenceBrowser.error !== ""; status: Ui.Status.Error; message: referenceBrowser.error; retryable: true; onRetryRequested: referenceBrowser.refresh() }
            Ui.EmptyState {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: !referenceBrowser.busy && referenceBrowser.error === "" && referenceBrowser.assets.length === 0
                maxTextWidth: width
                title: "No assets in this folder"
                message: "Add images to the Library, or open another folder."
            }
            ListView {
                visible: referenceBrowser.assets.length > 0
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                model: referenceBrowser.assets
                delegate: Ui.EditorButton {
                    variant: Ui.EditorButton.Flat
                    contentAlignment: Qt.AlignLeft
                    required property var modelData
                    readonly property bool folder: modelData.content_type === "folder"
                    readonly property bool chosen: root.referenceIds.includes(modelData.id)
                    width: ListView.view.width
                    visible: folder || String(modelData.content_type || "").startsWith("image/")
                    height: visible ? implicitHeight : 0
                    iconName: folder ? "folderOutlined" : "image"
                    trailingIconName: folder ? "arrowRight" : chosen ? "check" : ""
                    active: chosen
                    text: modelData.name || modelData.id
                    accessibleName: (folder ? "Folder " : "") + (modelData.name || modelData.id)
                    onClicked: {
                        if (folder) referenceBrowser.openFolder(modelData.id)
                        else if (chosen) root.referenceIds = root.referenceIds.filter(id => id !== modelData.id)
                        else root.referenceIds = [...root.referenceIds, modelData.id]
                    }
                }
            }
            Ui.EditorButton { Layout.alignment: Qt.AlignRight; variant: Ui.EditorButton.Primary; text: "Done"; onClicked: referencePicker.close() }
        }
    }
    // The form lives in the AI panel. This item owns it and its state; the panel only
    // gives it a place (hostForm) and hands it back (releaseForm) when the panel goes away.
    // Without a panel, as when the toolbar runs alone, the form stays hidden here.
    Item {
        id: form
        objectName: "generateForm"
        visible: false
        width: parent ? parent.width : 0
        height: formColumn.implicitHeight
        // The AI panel's tab shows the form without openReview(): open the
        // generation connection and the catalog here too, or Generate stays off.
        onVisibleChanged: {
            if (visible) {
                generation.open()
                catalog.activate()
                if (entities.entities.length === 0 && !entities.loading) entities.reload()
            } else {
                generation.stopPreview()
            }
        }
        ColumnLayout {
            id: formColumn
            width: parent.width
            spacing: Ui.Metrics.lg
            // Tools for the selected clip come first. Each hides itself when it does not apply.
            // Do not bind a parent ColumnLayout's visible to children's .visible, because Qt Quick
            // returns child.visible == false whenever an ancestor has visible == false.
            ColumnLayout {
                id: clipTools
                readonly property bool anyVisible: workflowTool.implicitHeight > 0 || regenerateTool.implicitHeight > 0 || lineTool.implicitHeight > 0 || operationsTool.implicitHeight > 0
                Layout.fillWidth: true
                spacing: Ui.Metrics.xl
                WorkflowClip { id: workflowTool; timeline: root.timeline; gestures: root.gestures; controller: generation; active: form.visible; Layout.fillWidth: true }
                RegenerateClip { id: regenerateTool; timeline: root.timeline; gestures: root.gestures; controller: generation; active: form.visible; Layout.fillWidth: true }
                LineDelivery { id: lineTool; timeline: root.timeline; gestures: root.gestures; controller: generation; active: form.visible; Layout.fillWidth: true }
                ClipOperations { id: operationsTool; timeline: root.timeline; gestures: root.gestures; controller: generation; active: form.visible; Layout.fillWidth: true }
            }
            Ui.Separator { visible: clipTools.height > 0; Layout.fillWidth: true; Layout.topMargin: Ui.Metrics.xs; Layout.bottomMargin: Ui.Metrics.xs }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.micro
                Ui.Text { role: Ui.Typography.SansLabel; text: "New clip"; Layout.fillWidth: true }
                Ui.Text { role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; text: "The result lands at the playhead."; Layout.fillWidth: true; wrapMode: Text.Wrap }
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text { role: Ui.Typography.SansCaption; text: "Media"; tone: Ui.Text.Secondary }
                Ui.Select {
                    id: mode
                    objectName: "generationMode"
                    Layout.fillWidth: true
                    options: ["Video", "Speech", "Music"].map(choice => ({label: choice, value: choice}))
                    value: root.mediaMode
                    accessibleName: "Media type"
                    onValueCommitted: next => root.mediaMode = next
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text { role: Ui.Typography.SansCaption; text: mode.currentIndex === 1 ? "Text" : "Prompt"; tone: Ui.Text.Secondary }
                Ui.TextArea {
                    id: prompt
                    objectName: "generationPrompt"
                    Layout.fillWidth: true
                    Layout.preferredHeight: Ui.Metrics.touch * 2.5
                    wrapMode: TextEdit.Wrap
                    selectByMouse: true
                    placeholderText: mode.currentIndex === 1 ? "What should the voice say?" : "Describe what to generate (type @ to mention an entity)"
                    accessibleName: mode.currentIndex === 1 ? "Speech text" : "Prompt"
                    onTextChanged: {
                        if (activeFocus && text.includes("@") && entities.entities.length === 0 && !entities.loading) {
                            entities.reload()
                        }
                    }
                    Keys.priority: Keys.BeforeItem
                    Keys.onPressed: event => {
                        if (generateMentionPopup.handleKey(event)) return
                    }
                }
            }
            Shortcut {
                enabled: prompt.activeFocus
                sequences: ["Ctrl+Return", "Ctrl+Enter"]
                onActivated: root.submit()
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text { role: Ui.Typography.SansCaption; text: "Model"; tone: Ui.Text.Secondary }
                ModelPickerButton {
                    id: modelPicker
                    objectName: "generationModel"
                    Layout.fillWidth: true
                    catalog: root.pickerCatalog
                    Accessible.name: "Model"
                    onAddProvidersRequested: root.openProviderSettings()
                }
            }
            Ui.Banner {
                Layout.fillWidth: true
                visible: catalog.error !== ""
                status: Ui.Status.Error
                message: catalog.error
                actionText: "Providers"
                onActionTriggered: root.openProviderSettings()
            }
            // Parameters share one row. Each column carries its own label, so hidden columns leave no gap.
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.md
                ColumnLayout {
                    visible: mode.currentIndex !== 1
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                    spacing: Ui.Metrics.xs
                    Ui.Text { role: Ui.Typography.SansCaption; text: "Duration (s)"; tone: Ui.Text.Secondary }
                    Ui.Select {
                        id: duration
                        objectName: "generationDuration"
                        Layout.fillWidth: true
                        readonly property var choices: mode.currentIndex === 2 ? [15, 30, 60, 120] :
                            catalog.constraints.durations && catalog.constraints.durations.length ? catalog.constraints.durations : [2, 3, 4, 5, 6, 8, 10, 12, 15]
                        options: choices.map(choice => ({label: String(choice), value: choice}))
                        value: choices.includes(root.durationValue) ? root.durationValue : choices.includes(mode.currentIndex === 2 ? 30 : 4) ? (mode.currentIndex === 2 ? 30 : 4) : choices[0]
                        onChoicesChanged: root.durationValue = null
                        accessibleName: "Duration in seconds"
                        onValueCommitted: next => root.durationValue = next
                    }
                }
                ColumnLayout {
                    visible: mode.currentIndex === 0
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                    spacing: Ui.Metrics.xs
                    Ui.Text { role: Ui.Typography.SansCaption; text: "Aspect ratio"; tone: Ui.Text.Secondary }
                    Ui.Select {
                        id: aspect
                        objectName: "generationAspect"
                        Layout.fillWidth: true
                        readonly property var choices: catalog.constraints.aspectRatios && catalog.constraints.aspectRatios.length ? catalog.constraints.aspectRatios : ["21:9", "16:9", "4:3", "1:1", "9:16", "3:4"]
                        options: choices.map(choice => ({label: String(choice), value: choice}))
                        value: choices.includes(root.aspectValue) ? root.aspectValue : choices.includes("16:9") ? "16:9" : choices[0]
                        onChoicesChanged: root.aspectValue = ""
                        accessibleName: "Aspect ratio"
                        onValueCommitted: next => root.aspectValue = next
                    }
                }
                ColumnLayout {
                    visible: mode.currentIndex === 0
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                    spacing: Ui.Metrics.xs
                    Ui.Text { role: Ui.Typography.SansCaption; text: "Resolution"; tone: Ui.Text.Secondary }
                    Ui.Select {
                        id: resolution
                        objectName: "generationResolution"
                        Layout.fillWidth: true
                        readonly property var choices: catalog.constraints.resolutions && catalog.constraints.resolutions.length ? catalog.constraints.resolutions : ["720p", "1080p", "1440p", "4K"]
                        options: choices.map(choice => ({label: String(choice), value: choice}))
                        value: choices.includes(root.resolutionValue) ? root.resolutionValue : choices.includes("720p") ? "720p" : choices[0]
                        onChoicesChanged: root.resolutionValue = ""
                        accessibleName: "Resolution"
                        onValueCommitted: next => root.resolutionValue = next
                    }
                }
                ColumnLayout {
                    visible: mode.currentIndex === 1
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                    spacing: Ui.Metrics.xs
                    Ui.Text { role: Ui.Typography.SansCaption; text: "Voice"; tone: Ui.Text.Secondary }
                    Ui.Select {
                        id: voice
                        objectName: "generationVoice"
                        Layout.fillWidth: true
                        readonly property var choices: catalog.constraints.voices || []
                        options: choices.map(choice => ({label: String(choice), value: choice}))
                        value: choices.includes(root.voiceValue) ? root.voiceValue : choices[0]
                        accessibleName: "Voice"
                        onValueCommitted: next => root.voiceValue = next
                    }
                }
            }
            ColumnLayout {
                visible: mode.currentIndex === 0
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text { role: Ui.Typography.SansCaption; text: "References"; tone: Ui.Text.Secondary }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    Ui.EditorButton {
                        id: pickReferences
                        objectName: "pickGenerationReferences"
                        iconName: "image"
                        text: "Add image"
                        onClicked: { referenceBrowser.refresh(); referencePicker.open() }
                    }
                    Ui.Text {
                        role: Ui.Typography.SansCaption
                        Layout.fillWidth: true
                        text: root.referenceIds.length === 0 ? "None" : root.referenceIds.length === 1 ? "1 image" : root.referenceIds.length + " images"
                        tone: Ui.Text.Secondary
                        elide: Text.ElideRight
                    }
                    Ui.EditorButton { text: "Clear"; accessibleName: "Clear reference images"; variant: Ui.EditorButton.Flat; density: Ui.EditorButton.Compact; visible: root.referenceIds.length > 0; onClicked: root.referenceIds = [] }
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    Ui.EditorButton { id: pickEntities; objectName: "pickGenerationEntities"; iconName: "accountTree"; text: "Add entity"; onClicked: { entities.reload(); entityPicker.open() } }
                    Ui.Text {
                        role: Ui.Typography.SansCaption
                        Layout.fillWidth: true
                        text: entities.selectedIds.length === 0 ? "None" : entities.selectedIds.length === 1 ? "1 entity" : entities.selectedIds.length + " entities"
                        tone: Ui.Text.Secondary
                        elide: Text.ElideRight
                    }
                    Ui.EditorButton { text: "Clear"; accessibleName: "Clear entities"; variant: Ui.EditorButton.Flat; density: Ui.EditorButton.Compact; visible: entities.selectedIds.length > 0; onClicked: entities.clear() }
                }
            }
            RowLayout {
                visible: generationStatus.text !== ""
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                Ui.BusyIndicator { visible: generation.busy; running: generation.busy; accessibleName: "Generating" }
                Ui.Text {
                    id: generationStatus
                    role: Ui.Typography.SansLabel
                    objectName: "generationStatus"
                    Layout.fillWidth: true
                    text: ({ pending: "Queued", queued: "Queued", running: "Generating…", recovering: "Checking generation status…", cancelling: "Cancelling…", completed: "Completed", failed: "Failed", cancelled: "Cancelled", needs_attention: "Needs attention", interrupted: "Interrupted" })[generation.state] || ""
                    tone: generation.state === "completed" ? Ui.Text.Success : generation.state === "failed" || generation.state === "needs_attention" ? Ui.Text.Error : Ui.Text.Secondary
                    wrapMode: Text.Wrap
                }
            }
            Ui.Banner {
                objectName: "generationError"
                Layout.fillWidth: true
                visible: generation.error !== ""
                status: Ui.Status.Error
                message: generation.error
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                Ui.EditorButton { objectName: "generationCancel"; text: "Cancel generation"; iconName: "stop"; variant: Ui.EditorButton.Flat; visible: generation.busy; onClicked: generation.cancel() }
                Item { Layout.fillWidth: true }
                Ui.EditorButton {
                    objectName: "generationSubmit"
                    variant: Ui.EditorButton.Primary
                    iconName: "autoAwesome"
                    text: "Generate"
                    enabled: root.canGenerate
                    loading: generation.busy
                    shortcutText: root.shortcutLabel
                    disabledReason: !generation.ready ? "Generation is not ready yet." : generation.busy ? "A generation is running."
                        : prompt.text.trim() === "" ? (mode.currentIndex === 1 ? "Enter the text to speak first." : "Describe what to generate first.")
                        : !catalog.selectionAvailable ? "Choose a model first." : ""
                    onClicked: root.submit()
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                visible: root.previewTakeId !== ""
                spacing: Ui.Metrics.sm
                Ui.Separator { Layout.fillWidth: true }
                Ui.Text { role: Ui.Typography.SansLabel; text: root.previewUrl.toString() === "" ? "Loading preview…" : "Preview" }
                PreviewCompositor {
                    objectName: "generationPreview"
                    Layout.fillWidth: true
                    Layout.preferredHeight: Ui.Metrics.touch * 5
                    visible: root.previewUrl.toString() !== ""
                    timeline: generation.previewTimeline
                    clock: generation.previewClock
                }
                FrameAnimation { running: form.visible && generation.previewClock.playing; onTriggered: generation.previewClock.tick() }
                RowLayout {
                    visible: root.previewUrl.toString() !== ""
                    spacing: Ui.Metrics.sm
                    Ui.EditorButton {
                        objectName: "generationPreviewPlay"
                        iconName: generation.previewClock.playing ? "stop" : "playArrow"
                        text: generation.previewClock.playing ? "Pause" : "Play"
                        onClicked: {
                            if (!generation.previewClock.playing && root.gestures && root.gestures.clock) root.gestures.clock.pause()
                            generation.playPreview()
                        }
                    }
                    Ui.Slider { Layout.fillWidth: true; from: 0; to: Math.max(1, generation.previewTimeline.contentEndMs); value: generation.previewClock.time; onValuePreviewed: next => generation.previewClock.seek(next); accessibleName: "Preview time" }
                }
            }
            Ui.Separator { visible: form.visible && generation.candidates.length > 0; Layout.fillWidth: true }
            Ui.Text { role: Ui.Typography.SansLabel; visible: form.visible && generation.candidates.length > 0; text: "Review takes" }
            Repeater {
                model: form.visible ? generation.candidates : []
                delegate: Ui.Surface {
                    id: takeRow
                    required property var modelData
                    readonly property bool previewing: root.previewClipId === modelData.clipId && root.previewTakeId === modelData.id
                    Layout.fillWidth: true
                    implicitHeight: takeContent.implicitHeight + Ui.Metrics.md * 2
                    variant: Ui.Surface.Input
                    selected: previewing
                    ColumnLayout {
                        id: takeContent
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.md
                        spacing: Ui.Metrics.sm
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.sm
                            Ui.TextField {
                                id: takeLabel
                                objectName: "generationTakeLabel"
                                Layout.fillWidth: true
                                value: takeRow.modelData.label || "Take"
                                accessibleName: "Take name"
                            }
                            Ui.EditorButton {
                                objectName: "renameGenerationTake"
                                text: "Rename"
                                variant: Ui.EditorButton.Flat
                                enabled: !!takeRow.modelData.recorded && !takeRow.modelData.clipMissing
                                onClicked: generation.renameTake(takeRow.modelData.clipId, takeRow.modelData.id, takeLabel.text)
                            }
                        }
                        Ui.Text {
                            role: Ui.Typography.SansCaption
                            visible: !!takeRow.modelData.clipMissing || takeRow.modelData.status === "failed"
                            Layout.fillWidth: true
                            wrapMode: Text.Wrap
                            tone: takeRow.modelData.clipMissing ? Ui.Text.Warning : Ui.Text.Error
                            text: takeRow.modelData.clipMissing ? "The clip for this take was deleted." : "This take failed."
                        }
                        Flow {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.sm
                            Ui.EditorButton {
                                objectName: "previewGenerationTake"
                                text: "Preview"
                                iconName: "playArrow"
                                enabled: takeRow.modelData.status === "success" && !takeRow.modelData.clipMissing
                                onClicked: {
                                    generation.stopPreview()
                                    root.previewClipId = takeRow.modelData.clipId
                                    root.previewTakeId = takeRow.modelData.id
                                    root.previewUrl = generation.previewUrl(root.previewClipId, root.previewTakeId)
                                }
                            }
                            Ui.Select {
                                id: extensionTiming
                                property string selectedTiming: "Keep cut"
                                visible: takeRow.modelData.operation === "extension" || takeRow.modelData.source === "extended"
                                options: ["Keep cut", "Available space", "Ripple"].map(choice => ({label: choice, value: choice}))
                                value: selectedTiming
                                accessibleName: "Extension timing"
                                onValueCommitted: next => selectedTiming = next
                            }
                            Ui.EditorButton {
                                objectName: "applyGenerationTake"
                                text: "Apply"
                                iconName: "check"
                                variant: Ui.EditorButton.Primary
                                enabled: takeRow.modelData.status === "success" && !takeRow.modelData.clipMissing && takeRow.previewing && root.previewUrl.toString() !== ""
                                disabledReason: takeRow.modelData.status === "success" && !takeRow.modelData.clipMissing && !takeRow.previewing ? "Preview this take before you apply it." : ""
                                onClicked: {
                                    if (extensionTiming.visible) generation.applyExtension(takeRow.modelData.clipId, takeRow.modelData.id,
                                        ["keep-cut", "available-space", "ripple"][extensionTiming.currentIndex])
                                    else generation.apply(takeRow.modelData.clipId, takeRow.modelData.id)
                                }
                            }
                            Ui.EditorButton { objectName: "restoreGenerationClip"; text: "Restore clip"; visible: !!takeRow.modelData.clipMissing; onClicked: generation.restoreClip(takeRow.modelData.clipId) }
                            Ui.EditorButton {
                                text: "Delete"
                                accessibleName: "Delete take"
                                iconName: "deleteOutline"
                                variant: Ui.EditorButton.Flat
                                enabled: !takeRow.modelData.recorded || !takeRow.modelData.clipMissing
                                onClicked: generation.deleteTake(takeRow.modelData.clipId, takeRow.modelData.id)
                            }
                        }
                    }
                }
            }
        }
        // Image assets dragged from the Library become references for the new clip.
        DropArea {
            id: referenceDrop
            objectName: "generationReferenceDrop"
            anchors.fill: parent
            keys: ["application/x-nodetool-asset"]
            readonly property int imageCount: containsDrag ? root.referenceImagesOf(drag.source).length : 0
            onEntered: drag => {
                if (root.referenceImagesOf(drag.source).length > 0) drag.accept(Qt.CopyAction)
                else drag.accepted = false
            }
            onDropped: drop => {
                const images = root.referenceImagesOf(drop.source)
                if (images.length === 0) return
                root.addReferences(images.map(asset => asset.id))
                drop.accept(Qt.CopyAction)
            }
            Rectangle {
                anchors.fill: parent
                visible: referenceDrop.containsDrag
                color: Ui.Theme.actionSelected
                border.color: Ui.Theme.accentPrimary
                border.width: Ui.Metrics.border
                radius: Ui.Metrics.radiusControl
                Rectangle {
                    anchors.centerIn: parent
                    width: dropHint.implicitWidth + 2 * Ui.Metrics.md
                    height: dropHint.implicitHeight + 2 * Ui.Metrics.sm
                    radius: Ui.Metrics.radiusControl
                    color: Ui.Theme.surfacePanel
                    Ui.Text {
                        id: dropHint
                        objectName: "generationReferenceDropHint"
                        anchors.centerIn: parent
                        role: Ui.Typography.SansLabel
                        text: referenceDrop.imageCount === 1 ? "Add as reference image" : "Add " + referenceDrop.imageCount + " reference images"
                    }
                }
            }
        }
    }
}
