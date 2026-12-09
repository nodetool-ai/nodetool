pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// Modal dialog for test-firing a WebhookTrigger node with custom HTTP method,
// path, JSON/text body, headers, and query parameters.
Rectangle {
    id: root
    objectName: "webhook-test-dialog"
    property string nodeTitle: qsTr("Webhook Trigger")
    property string initialMethod: "POST"
    property string initialPath: "/webhook"
    property string initialBody: "{}"
    property string initialHeaders: "{}"
    property string initialQuery: "{}"

    property string methodValue: initialMethod
    property string pathText: initialPath
    property string bodyText: initialBody
    property string headersText: initialHeaders
    property string queryText: initialQuery
    property string validationError: ""

    readonly property string fireShortcutLabel: Qt.platform.os === "osx" ? "⌘↵" : "Ctrl+↵"

    signal fireRequested(var payload, var draft)
    signal cancelRequested()

    color: Ui.Theme.surfaceOverlay
    implicitWidth: Ui.Metrics.dialogWidth
    implicitHeight: column.implicitHeight + Ui.Metrics.xl * 2

    function activate() {
        bodyField.forceActiveFocus(Qt.MouseFocusReason)
    }

    function parseJsonObject(raw, label) {
        const trimmed = raw.trim()
        if (trimmed === "") return { ok: true, value: {} }
        try {
            const parsed = JSON.parse(trimmed)
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
                return { ok: false, error: label + " must be a JSON object." }
            }
            return { ok: true, value: parsed }
        } catch (err) {
            return { ok: false, error: label + " is not valid JSON: " + err.message }
        }
    }

    function parseBody(raw) {
        const trimmed = raw.trim()
        if (trimmed === "") return { ok: true, value: {} }
        try {
            return { ok: true, value: JSON.parse(trimmed) }
        } catch (err) {
            if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
                return { ok: false, error: "Body is not valid JSON: " + err.message }
            }
            return { ok: true, value: raw }
        }
    }

    function submit() {
        const bodyRes = parseBody(bodyField.text)
        if (!bodyRes.ok) {
            validationError = bodyRes.error
            return
        }
        const headersRes = parseJsonObject(headersField.text, "Headers")
        if (!headersRes.ok) {
            validationError = headersRes.error
            return
        }
        const queryRes = parseJsonObject(queryField.text, "Query")
        if (!queryRes.ok) {
            validationError = queryRes.error
            return
        }
        validationError = ""
        const pathValue = pathField.text.trim() !== "" ? pathField.text.trim() : "/webhook"
        const method = methodSelect.value !== "" ? methodSelect.value : "POST"
        const payload = {
            method: method,
            path: pathValue,
            body: bodyRes.value,
            headers: headersRes.value,
            query: queryRes.value
        }
        const draft = {
            method: method,
            path: pathValue,
            body: bodyField.text,
            headers: headersField.text,
            query: queryField.text
        }
        fireRequested(payload, draft)
    }

    Keys.onPressed: event => {
        const command = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
        if (event.key === Qt.Key_Escape) {
            root.cancelRequested()
            event.accepted = true
        } else if (command && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
            root.submit()
            event.accepted = true
        }
    }

    ColumnLayout {
        id: column
        anchors.fill: parent
        anchors.margins: Ui.Metrics.xl
        spacing: Ui.Metrics.md

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs
            Ui.Text {
                text: qsTr("Test webhook payload")
                role: Ui.Typography.SansTitle
            }
            Ui.Text {
                text: root.nodeTitle
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.md

            ColumnLayout {
                Layout.preferredWidth: Ui.Metrics.standard * 3.5
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Method")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.Select {
                    id: methodSelect
                    objectName: "webhook-test-method"
                    Layout.fillWidth: true
                    accessibleName: qsTr("HTTP Method")
                    Component.onCompleted: {
                        options = ["POST", "GET", "PUT", "PATCH", "DELETE"]
                        value = root.methodValue
                    }
                    onValueCommitted: v => {
                        methodSelect.value = v
                        root.methodValue = v
                    }
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Path")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.TextField {
                    id: pathField
                    objectName: "webhook-test-path"
                    Layout.fillWidth: true
                    accessibleName: qsTr("Webhook Path")
                    value: root.pathText
                    placeholderText: "/webhook"
                    onTextEdited: root.validationError = ""
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: Ui.Metrics.xs
            Ui.Text {
                text: qsTr("Body (JSON or text)")
                role: Ui.Typography.SansLabel
                tone: Ui.Text.Secondary
            }
            Ui.ScrollArea {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: Ui.Metrics.standard * 4
                contentWidth: availableWidth
                Ui.TextArea {
                    id: bodyField
                    objectName: "webhook-test-body"
                    width: parent.width
                    role: Ui.Typography.MonoBody
                    accessibleName: qsTr("Webhook Body")
                    value: root.bodyText
                    placeholderText: "{\"event\": \"test\"}"
                    onTextEdited: root.validationError = ""
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.md

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Headers (JSON)")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.ScrollArea {
                    Layout.fillWidth: true
                    Layout.preferredHeight: Ui.Metrics.standard * 2.5
                    contentWidth: availableWidth
                    Ui.TextArea {
                        id: headersField
                        objectName: "webhook-test-headers"
                        width: parent.width
                        role: Ui.Typography.MonoBody
                        accessibleName: qsTr("Webhook Headers")
                        value: root.headersText
                        placeholderText: "{\"content-type\": \"application/json\"}"
                        onTextEdited: root.validationError = ""
                    }
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Query (JSON)")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.ScrollArea {
                    Layout.fillWidth: true
                    Layout.preferredHeight: Ui.Metrics.standard * 2.5
                    contentWidth: availableWidth
                    Ui.TextArea {
                        id: queryField
                        objectName: "webhook-test-query"
                        width: parent.width
                        role: Ui.Typography.MonoBody
                        accessibleName: qsTr("Webhook Query")
                        value: root.queryText
                        placeholderText: "{}"
                        onTextEdited: root.validationError = ""
                    }
                }
            }
        }

        Ui.Text {
            objectName: "webhook-test-error"
            Layout.fillWidth: true
            visible: root.validationError !== ""
            text: root.validationError
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Error
            wrapMode: Text.Wrap
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Item { Layout.fillWidth: true }
            Ui.EditorButton {
                objectName: "webhook-test-cancel"
                text: qsTr("Cancel")
                onClicked: root.cancelRequested()
            }
            Ui.EditorButton {
                objectName: "webhook-test-fire"
                text: qsTr("Fire") + "  " + root.fireShortcutLabel
                variant: Ui.EditorButton.Primary
                onClicked: root.submit()
            }
        }
    }
}
