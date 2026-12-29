pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// Modal dialog for test-firing WebhookTrigger, EmailTrigger, or FileWatchTrigger
// nodes with structured test payloads.
Rectangle {
    id: root
    objectName: "trigger-test-dialog"
    // "webhook" | "email" | "file_watch"
    property string triggerKind: "webhook"
    property string nodeTitle: qsTr("Trigger")

    // Webhook fields
    property string initialMethod: "POST"
    property string initialPath: "/webhook"
    property string initialBody: "{}"
    property string initialHeaders: "{}"
    property string initialQuery: "{}"

    // Email fields
    property string initialEmailFrom: "sender@example.com"
    property string initialEmailSubject: "Test email"
    property string initialEmailBody: "Hello from test trigger"
    property string initialEmailMessageId: ""

    // File watch fields
    property string initialFileEvent: "created"
    property string initialFilePath: "/tmp/sample.txt"
    property string initialFileDestPath: ""
    property bool initialFileIsDirectory: false

    property string methodValue: initialMethod
    property string fileEventValue: initialFileEvent
    property string validationError: ""

    readonly property string fireShortcutLabel: Qt.platform.os === "osx" ? "⌘↵" : "Ctrl+↵"
    readonly property string headingText: triggerKind === "email"
        ? qsTr("Test email payload")
        : triggerKind === "file_watch"
            ? qsTr("Test file watch event")
            : qsTr("Test webhook payload")

    signal fireRequested(var payload, var draft)
    signal cancelRequested()

    color: Ui.Theme.surfaceOverlay
    implicitWidth: Ui.Metrics.dialogWidth
    implicitHeight: column.implicitHeight + Ui.Metrics.xl * 2

    function activate() {
        if (triggerKind === "email") {
            emailSubjectField.forceActiveFocus(Qt.MouseFocusReason)
        } else if (triggerKind === "file_watch") {
            filePathField.forceActiveFocus(Qt.MouseFocusReason)
        } else {
            bodyField.forceActiveFocus(Qt.MouseFocusReason)
        }
    }

    function findNonFinitePath(value, path) {
        if (typeof value === "number") {
            return isFinite(value) ? "" : path
        }
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; ++i) {
                const bad = findNonFinitePath(value[i], path + "[" + i + "]")
                if (bad !== "") return bad
            }
            return ""
        }
        if (value !== null && typeof value === "object") {
            const keys = Object.keys(value)
            for (let i = 0; i < keys.length; ++i) {
                const key = keys[i]
                const bad = findNonFinitePath(value[key], path + "." + key)
                if (bad !== "") return bad
            }
        }
        return ""
    }

    function isNonFiniteNumberLiteral(text) {
        return /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text) && !isFinite(Number(text))
    }

    function hasNonFiniteJsonLiteral(text) {
        let inString = false
        let escaped = false
        for (let i = 0; i < text.length; ++i) {
            const ch = text[i]
            if (inString) {
                if (escaped) {
                    escaped = false
                } else if (ch === "\\") {
                    escaped = true
                } else if (ch === "\"") {
                    inString = false
                }
                continue
            }
            if (ch === "\"") {
                inString = true
                continue
            }
            if (ch === "-" || (ch >= "0" && ch <= "9")) {
                const match = text.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)
                if (match) {
                    if (!isFinite(Number(match[0]))) return true
                    i += match[0].length - 1
                }
            }
        }
        return false
    }

    function parseJsonObject(raw, label) {
        const trimmed = raw.trim()
        if (trimmed === "") return { ok: true, value: {} }
        try {
            const parsed = JSON.parse(trimmed)
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
                return { ok: false, error: label + " must be a JSON object." }
            }
            const badPath = findNonFinitePath(parsed, label)
            if (badPath !== "") {
                return { ok: false, error: badPath + " must be a finite number." }
            }
            return { ok: true, value: parsed }
        } catch (err) {
            if (hasNonFiniteJsonLiteral(trimmed)) {
                return { ok: false, error: label + " must contain only finite numbers." }
            }
            return { ok: false, error: label + " is not valid JSON: " + err.message }
        }
    }

    function parseBody(raw) {
        const trimmed = raw.trim()
        if (trimmed === "") return { ok: true, value: {} }
        try {
            const parsed = JSON.parse(trimmed)
            const badPath = findNonFinitePath(parsed, "Body")
            if (badPath !== "") {
                return { ok: false, error: badPath + " must be a finite number." }
            }
            return { ok: true, value: parsed }
        } catch (err) {
            if (isNonFiniteNumberLiteral(trimmed)) {
                return { ok: false, error: "Body must be a finite number." }
            }
            if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
                if (hasNonFiniteJsonLiteral(trimmed)) {
                    return { ok: false, error: "Body must contain only finite numbers." }
                }
                return { ok: false, error: "Body is not valid JSON: " + err.message }
            }
            return { ok: true, value: raw }
        }
    }

    function submit() {
        if (triggerKind === "email") {
            const fromValue = emailFromField.text.trim()
            if (fromValue === "") {
                validationError = qsTr("From address is required.")
                return
            }
            const subjectValue = emailSubjectField.text
            const bodyValue = emailBodyField.text
            const rawMsgId = emailMessageIdField.text.trim()
            const msgId = rawMsgId !== "" ? rawMsgId : ("test-" + Date.now())
            validationError = ""
            const payload = {
                source: "email",
                email: {
                    from: fromValue,
                    subject: subjectValue,
                    body: bodyValue,
                    date: new Date().toISOString(),
                    message_id: msgId
                }
            }
            const draft = {
                emailFrom: fromValue,
                emailSubject: subjectValue,
                emailBody: bodyValue,
                emailMessageId: rawMsgId
            }
            fireRequested(payload, draft)
            return
        }

        if (triggerKind === "file_watch") {
            const pathValue = filePathField.text.trim()
            if (pathValue === "") {
                validationError = qsTr("Path is required.")
                return
            }
            const ev = fileEventSelect.value !== "" ? fileEventSelect.value : "created"
            const destValue = ev === "moved" ? fileDestPathField.text.trim() : ""
            const isDir = fileIsDirCheck.checked
            validationError = ""
            const payload = {
                event: ev,
                path: pathValue,
                dest_path: destValue,
                is_directory: isDir
            }
            const draft = {
                fileEvent: ev,
                filePath: pathValue,
                fileDestPath: fileDestPathField.text.trim(),
                fileIsDirectory: isDir
            }
            fireRequested(payload, draft)
            return
        }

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
                text: root.headingText
                role: Ui.Typography.SansTitle
            }
            Ui.Text {
                text: root.nodeTitle
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
            }
        }

        // ---- Webhook fields ----
        ColumnLayout {
            visible: root.triggerKind === "webhook"
            Layout.fillWidth: true
            Layout.fillHeight: visible
            spacing: Ui.Metrics.md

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
                        value: root.initialPath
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
                        value: root.initialBody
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
                            value: root.initialHeaders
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
                            value: root.initialQuery
                            placeholderText: "{}"
                            onTextEdited: root.validationError = ""
                        }
                    }
                }
            }
        }

        // ---- Email fields ----
        ColumnLayout {
            visible: root.triggerKind === "email"
            Layout.fillWidth: true
            Layout.fillHeight: visible
            spacing: Ui.Metrics.md

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.md

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Ui.Text {
                        text: qsTr("From")
                        role: Ui.Typography.SansLabel
                        tone: Ui.Text.Secondary
                    }
                    Ui.TextField {
                        id: emailFromField
                        objectName: "email-test-from"
                        Layout.fillWidth: true
                        accessibleName: qsTr("From address")
                        value: root.initialEmailFrom
                        placeholderText: "sender@example.com"
                        onTextEdited: root.validationError = ""
                    }
                }

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Ui.Text {
                        text: qsTr("Message ID (optional)")
                        role: Ui.Typography.SansLabel
                        tone: Ui.Text.Secondary
                    }
                    Ui.TextField {
                        id: emailMessageIdField
                        objectName: "email-test-message-id"
                        Layout.fillWidth: true
                        accessibleName: qsTr("Message ID")
                        value: root.initialEmailMessageId
                        placeholderText: "Auto-generated"
                        onTextEdited: root.validationError = ""
                    }
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Subject")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.TextField {
                    id: emailSubjectField
                    objectName: "email-test-subject"
                    Layout.fillWidth: true
                    accessibleName: qsTr("Email Subject")
                    value: root.initialEmailSubject
                    placeholderText: "Test email"
                    onTextEdited: root.validationError = ""
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Body")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.ScrollArea {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.minimumHeight: Ui.Metrics.standard * 4
                    contentWidth: availableWidth
                    Ui.TextArea {
                        id: emailBodyField
                        objectName: "email-test-body"
                        width: parent.width
                        role: Ui.Typography.SansBody
                        accessibleName: qsTr("Email Body")
                        value: root.initialEmailBody
                        placeholderText: "Message content..."
                        onTextEdited: root.validationError = ""
                    }
                }
            }
        }

        // ---- File watch fields ----
        ColumnLayout {
            visible: root.triggerKind === "file_watch"
            Layout.fillWidth: true
            spacing: Ui.Metrics.md

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Event")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.Select {
                    id: fileEventSelect
                    objectName: "filewatch-test-event"
                    Layout.fillWidth: true
                    accessibleName: qsTr("File Watch Event")
                    Component.onCompleted: {
                        options = ["created", "modified", "deleted", "moved"]
                        value = root.fileEventValue
                    }
                    onValueCommitted: v => {
                        fileEventSelect.value = v
                        root.fileEventValue = v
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
                    id: filePathField
                    objectName: "filewatch-test-path"
                    Layout.fillWidth: true
                    accessibleName: qsTr("File Path")
                    value: root.initialFilePath
                    placeholderText: "/path/to/file.txt"
                    onTextEdited: root.validationError = ""
                }
            }

            ColumnLayout {
                visible: root.fileEventValue === "moved"
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Text {
                    text: qsTr("Destination path")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Ui.TextField {
                    id: fileDestPathField
                    objectName: "filewatch-test-dest-path"
                    Layout.fillWidth: true
                    accessibleName: qsTr("Destination Path")
                    value: root.initialFileDestPath
                    placeholderText: "/path/to/renamed.txt"
                    onTextEdited: root.validationError = ""
                }
            }

            Ui.CheckBox {
                id: fileIsDirCheck
                objectName: "filewatch-test-is-dir"
                text: qsTr("Is directory")
                checked: root.initialFileIsDirectory
            }
        }

        Ui.Text {
            objectName: "trigger-test-error"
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
                objectName: "trigger-test-cancel"
                text: qsTr("Cancel")
                onClicked: root.cancelRequested()
            }
            Ui.EditorButton {
                objectName: "trigger-test-fire"
                text: qsTr("Fire") + "  " + root.fireShortcutLabel
                variant: Ui.EditorButton.Primary
                onClicked: root.submit()
            }
        }
    }
}
