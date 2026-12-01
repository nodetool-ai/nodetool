import QtQuick
import QtQuick.Controls.Basic as Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.NodeEditor.Media 1.0

ColumnLayout {
    id: root
    required property var modelData
    property var resolver: null
    readonly property var doc: modelData.document || ({})
    property string requestKey: "document-" + String(root)
    property bool ready: false
    property bool loading: false
    property string failure: ""
    property string fetchedText: ""
    property url resolvedUrl: ""
    property bool sourceMode: false
    property string statusText: ""
    readonly property bool hasInlineText: doc.hasInlineText === true
    readonly property bool isPdf: doc.isPdf === true
    readonly property bool isBinary: doc.isBinary === true
    readonly property string bodyText: hasInlineText ? (doc.inlineText || "") : fetchedText
    readonly property bool hasReadableText: !isPdf && !isBinary && (hasInlineText || fetchedText.length > 0)
    spacing: Ui.Metrics.xs

    function reset() {
        if (resolver) {
            resolver.cancel(requestKey)
            resolver.release(requestKey)
        }
        loading = false
        failure = ""
        fetchedText = ""
        resolvedUrl = ""
        statusText = ""
    }

    function load() {
        reset()
        if (hasInlineText || !resolver) { return }
        const locator = doc.locator || ({})
        if (!locator.uri && !locator.asset_id && !locator.data) { return }
        loading = true
        resolver.resolve(requestKey, locator)
    }

    onModelDataChanged: if (ready) load()
    Component.onCompleted: { ready = true; load() }
    Component.onDestruction: reset()

    MediaClipboard { id: clipboard }

    Connections {
        target: root.resolver
        function onResolved(key, url) {
            if (key !== root.requestKey) { return }
            root.loading = false
            root.resolvedUrl = url
            if (!root.isPdf && !root.isBinary) {
                root.fetchedText = root.resolver.resolvedText(key)
            }
        }
        function onFailed(key, message) {
            if (key !== root.requestKey) { return }
            root.loading = false
            root.failure = message
        }
        function onSaved(key) { if (key === root.requestKey) { root.statusText = "Saved" } }
        function onSaveFailed(key, message) { if (key === root.requestKey) { root.statusText = message } }
        function onCleared() { root.reset() }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Icon { name: "descriptionOutlined"; domainColor: Ui.Theme.accentPrimary }
        Ui.Text {
            objectName: "output-document-title"
            Layout.fillWidth: true
            text: root.doc.title || "Document"
            role: Ui.Typography.SansLabel
            elide: Text.ElideRight
        }
        Ui.EditorButton {
            objectName: "document-toggle-source"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: !root.sourceMode
            text: root.sourceMode ? "Formatted" : "Source"
            visible: root.hasReadableText
            onClicked: root.sourceMode = !root.sourceMode
        }
        Ui.EditorButton {
            objectName: "document-copy"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Copy"
            visible: root.hasReadableText && root.bodyText.length > 0
            onClicked: root.statusText = clipboard.copyText(root.bodyText) ? "Copied!" : "Could not copy"
        }
        Ui.EditorButton {
            objectName: "document-save"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Save"
            visible: !!root.resolver && (root.hasReadableText || root.resolvedUrl.toString().length > 0)
            onClicked: {
                root.statusText = ""
                const suggested = root.resolvedUrl.toString().length > 0
                    ? root.resolver.suggestedFilename(root.requestKey, root.doc.title || "", "document")
                    : (root.doc.title || "document.md")
                saveDialog.selectedFile = saveDialog.currentFolder.toString() + "/" + suggested
                saveDialog.open()
            }
        }
        Ui.EditorButton {
            objectName: "document-open-external"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Open"
            visible: (root.doc.externalUrl || "").length > 0 || (root.isPdf && root.resolvedUrl.toString().length > 0)
            onClicked: Qt.openUrlExternally(root.resolvedUrl.toString().length > 0 ? root.resolvedUrl : root.doc.externalUrl)
        }
        Ui.EditorButton {
            id: expand
            objectName: "document-expand"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Full view"
            visible: root.hasReadableText
            onClicked: full.open()
        }
    }

    Ui.Text {
        visible: root.statusText.length > 0
        text: root.statusText
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
    }

    Ui.Text {
        visible: root.loading
        text: "Loading document…"
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
    }

    Ui.Text {
        visible: root.failure.length > 0
        text: root.failure
        role: Ui.Typography.SansCaption
        wrapMode: Text.Wrap
        Layout.fillWidth: true
    }

    Ui.EditorButton {
        objectName: "document-retry"
        variant: Ui.EditorButton.Outlined
        visible: root.failure.length > 0
        text: "Retry document"
        onClicked: root.load()
    }

    Rectangle {
        objectName: "output-document-binary"
        Layout.fillWidth: true
        implicitHeight: binaryColumn.implicitHeight + Ui.Metrics.lg * 2
        visible: root.isPdf || root.isBinary
        color: Ui.Theme.surfacePanel
        radius: Ui.Metrics.radiusControl
        border.width: Ui.Metrics.border
        border.color: Ui.Theme.borderSubtle
        ColumnLayout {
            id: binaryColumn
            anchors.fill: parent
            anchors.margins: Ui.Metrics.lg
            spacing: Ui.Metrics.xs
            Ui.Text {
                Layout.fillWidth: true
                text: root.isPdf ? "PDF document" : "Binary document"
                role: Ui.Typography.SansLabel
            }
            Ui.Text {
                Layout.fillWidth: true
                text: root.doc.subtitle || "Use Open or Save to inspect this document."
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.Wrap
            }
        }
    }

    Timer { id: styleTimer; interval: 0; onTriggered: docBody.style() }

    Ui.TextArea {
        id: docBody
        objectName: "output-document-text"
        property bool styling: false
        function style() {
            if (styling || root.sourceMode) { return }
            styling = true
            OutputStyle.styleMarkdown(textDocument, Ui.Theme.accentPrimary, Ui.Theme.surfaceOverlay, Ui.Typography.font(Ui.Typography.MonoCode))
            styling = false
        }
        onTextChanged: if (!styling && !root.sourceMode) styleTimer.restart()
        Component.onCompleted: if (!root.sourceMode) styleTimer.restart()
        visible: root.hasReadableText
        Layout.fillWidth: true
        variant: Ui.TextArea.Plain
        role: root.sourceMode ? Ui.Typography.MonoCode : Ui.Typography.SansBody
        readOnly: true
        textFormat: root.sourceMode ? TextEdit.PlainText : TextEdit.MarkdownText
        value: root.bodyText
        wrapMode: TextEdit.WrapAnywhere
    }

    FileDialog {
        id: saveDialog
        fileMode: FileDialog.SaveFile
        onAccepted: {
            if (!root.resolver) { return }
            if (root.resolvedUrl.toString().length > 0) {
                root.resolver.saveResolved(root.requestKey, selectedFile)
            } else {
                root.resolver.saveText(root.requestKey, root.bodyText, selectedFile)
            }
        }
    }

    Ui.Dialog {
        id: full
        title: root.doc.title || "Document"
        returnFocusTo: expand
        width: parent ? Math.max(0, parent.width - Ui.Metrics.xl * 2) : Ui.Metrics.dialogWidth
        height: parent ? Math.max(0, parent.height - Ui.Metrics.xl * 2) : Ui.Metrics.dialogWidth
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.sm
            Flickable {
                Layout.fillWidth: true
                Layout.fillHeight: true
                contentWidth: width
                contentHeight: fullBody.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                Basic.ScrollBar.vertical: Ui.ScrollBar {}
                Ui.TextArea {
                    id: fullBody
                    width: parent.width
                    variant: Ui.TextArea.Plain
                    role: root.sourceMode ? Ui.Typography.MonoCode : Ui.Typography.SansBody
                    readOnly: true
                    textFormat: root.sourceMode ? TextEdit.PlainText : TextEdit.MarkdownText
                    value: root.bodyText
                    wrapMode: TextEdit.WrapAnywhere
                }
            }
            Ui.EditorButton {
                variant: Ui.EditorButton.Outlined
                objectName: "document-close"
                text: "Close"
                onClicked: full.close()
            }
        }
    }
}
