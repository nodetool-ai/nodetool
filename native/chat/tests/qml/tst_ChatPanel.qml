import QtQuick
import QtQuick.Window
import QtQuick.Controls
import QtTest
import NodeTool.Chat
import NodeTool.UiPrimitives as Ui

TestCase {
    id: test
    name: "ChatPanel"
    when: windowShown
    visible: true
    width: 1100
    height: 760
    ChatPanel { id: panel; anchors.fill: parent; session: testSession; visible: !loadingView.active }
    QtObject {
        id: loadingSession
        property bool historyLoading: true
        property bool hasMoreHistory: false
        property string selectedThreadId: "loading"
        property string turnStatus: "idle"
        property string connectionStatus: "connected"
        property string draft: ""
        property string provider: ""
        property string model: ""
        property var messages: null
        property var attachments: []
        signal stateChanged()
    }
    Loader {
        id: loadingView
        anchors.fill: parent
        active: false
        sourceComponent: Component { ConversationView { session: loadingSession } }
    }

    function overflow(item, boundary, failures) {
        if (!item.visible || item.opacity === 0) return
        const point = item.mapToItem(boundary, 0, 0)
        if (item.width > 0 && item.height > 0 && (point.x < -1 || point.x + item.width > boundary.width + 1))
            failures.push(item.objectName + ":" + item.toString() + " " + point.x + "+" + item.width)
        // Horizontal scrolling is an explicit escape at the dock's 100 px minimum.
        const childBoundary = item.objectName === "chatWidthViewport" ? item.contentItem : boundary
        for (let i = 0; i < item.children.length; ++i) overflow(item.children[i], childBoundary, failures)
    }

    Component { id: oversized; Rectangle { width: 900; height: 20 } }
    function test_overflowDetectorRejectsOversizedContent() {
        const item = createTemporaryObject(oversized, panel)
        verify(item !== null)
        const failures = []
        overflow(item, panel, failures)
        // The test panel is 1100 px wide, so deliberately cross its edge.
        item.width = panel.width + 50
        overflow(item, panel, failures)
        verify(failures.length > 0)
        expectFailContinue("", "Deliberately oversized content must fail the width assertion")
        compare(failures.join("\n"), "")
    }
    function test_codeAndStatusLabels() {
        const card = createTemporaryObject(actionCard, test, {
            width: 360, messageId: "labels", role: "assistant", text: "", status: "",
            parts: [{type: "tool_call", tool: true, expanded: true, code: "print(1)", displayStatus: "completed"}],
            session: actionSession
        })
        verify(card !== null)
        tryVerify(() => findText(card, "Code") !== null)
        compare(findText(card, "Code · "), null)
        // ToolCallRow names no status for a finished call, only its timing.
        compare(findText(card, "Done"), null)
        for (const pair of [["running", "Running"], ["completed", "Done"], ["failed", "Failed"], ["waiting", "Waiting"]])
            compare(card.statusLabel(pair[0]), pair[1])
    }
    function test_hostWidth_data() {
        const rows = []
        for (const width of [100, 320, 360, 520])
            for (const fixture of ["tool-presentation", "execution-tree", "thinking", "markdown", "plans-approvals", "tool-approval", "secret-request", "media-resources", "sub-agents"])
                rows.push({tag: fixture + "-" + width, fixture: fixture, panelWidth: width})
        return rows
    }
    function test_hostWidth(data) {
        test.width = data.panelWidth
        Ui.Theme.preference = Ui.Theme.Dark
        if (data.fixture === "tool-approval") testDriver.replay("plans-approvals", 1, 1)
        else if (data.fixture === "secret-request") testDriver.replay("plans-approvals", 1, 2)
        else testDriver.replay(data.fixture, data.fixture === "plans-approvals" ? 1 : 100000)
        const list = findChild(panel, "chatMessages")
        tryVerify(() => list.count > 0)
        findChild(panel, "chatConversation").followBottom = false
        wait(150)
        list.positionViewAtBeginning()
        wait(150)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/host-" + data.tag + ".png")
        const viewport = findChild(panel, "chatWidthViewport")
        compare(viewport.contentWidth, Math.max(data.panelWidth, ChatMetrics.minimumContentWidth))
        const failures = []
        overflow(panel, panel, failures)
        compare(failures.join("\n"), "")
        if (["tool-presentation", "thinking", "tool-approval", "sub-agents"].indexOf(data.fixture) >= 0) {
            for (let i = 0; i < 12; ++i) {
                const button = findText(panel, "Show details") || findToolRow(panel, false)
                if (!button) break
                button.clicked()
                wait(30)
            }
            list.positionViewAtBeginning()
            wait(100)
            const expandedFailures = []
            overflow(panel, panel, expandedFailures)
            compare(expandedFailures.join("\n"), "")
            if (directory) grabImage(panel).save(directory + "/host-" + data.tag + "-expanded.png")
        }
        if (data.panelWidth === 100) {
            viewport.contentX = viewport.contentWidth - viewport.width
            wait(30)
            compare(viewport.contentX, viewport.contentWidth - viewport.width)
            viewport.contentX = 0
        }
    }
    function test_mediaResources() {
        testDriver.replay("media-resources")
        tryVerify(() => findText(panel, "Production notes") !== null)
        verify(findText(panel, "timeline · Evening cut") !== null)
        verify(findText(panel, "Exterior at dusk. Hold the final frame for two seconds.") !== null)
        verify(findText(panel, "Open resource") === null)
        const directory = testDriver.screenshotDirectory()
        const list = findChild(panel, "chatMessages")
        list.positionViewAtEnd()
        wait(100)
        if (directory) grabImage(panel).save(directory + "/media-resources.png")
    }
    function test_mediaHeavyHistory() {
        testDriver.mediaHistory(2000)
        const list = findChild(panel, "chatMessages")
        tryCompare(list, "count", 2000)
        list.positionViewAtBeginning()
        wait(100)
        verify(list.contentItem.children.length < 100)
        tryVerify(() => findText(panel, "Open large image") !== null)
    }
    function test_mediaImageDialog() {
        testDriver.mediaHistory(1)
        tryVerify(() => findText(panel, "Open large image") !== null)
        const list = findChild(panel, "chatMessages")
        list.positionViewAtBeginning()
        wait(150)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/media-group.png")
        mouseClick(findText(panel, "Open large image"))
        tryVerify(() => findText(Overlay.overlay, "Close image") !== null)
        wait(150)
        if (directory) grabImage(panel.Window.window.contentItem).save(directory + "/media-large.png")
        keyClick(Qt.Key_Escape)
    }

    function typeLetters(text) {
        for (let i = 0; i < text.length; ++i) keyClick(text[i].toUpperCase().charCodeAt(0))
    }
    function visibleChildren(item) {
        const names = []
        for (let i = 0; i < item.children.length; ++i)
            if (item.children[i].visible) {
                const child = item.children[i]
                names.push(itemName(child) + "@" + child.x + "," + child.y + " " + child.width + "x" + child.height)
            }
        return names
    }
    function isOverlay(item) {
        return String(item).startsWith("QQuickOverlay")
    }
    // The deepest visible item at a point in the window, last child first.
    // The popup overlay covers the window, so skip it when no popup is open.
    function topItemAt(item, x, y) {
        if (!item.visible) return null
        for (let i = item.children.length - 1; i >= 0; --i) {
            const child = item.children[i]
            if (isOverlay(child) && visibleChildren(child).length === 0) continue
            const point = item.mapToItem(child, x, y)
            if (point.x < 0 || point.y < 0 || point.x >= child.width || point.y >= child.height)
                continue
            const found = topItemAt(child, point.x, point.y)
            if (found) return found
        }
        return item
    }
    function itemName(item) {
        return item ? (item.objectName || String(item)) : "none"
    }
    function wheelState(view, conversation, startY, lowestY, steps, movements) {
        const root = view.Window.contentItem
        const center = view.mapToItem(root, view.width / 2, view.height / 2)
        let overlay = []
        for (let i = 0; i < root.children.length; ++i)
            if (isOverlay(root.children[i])) overlay = visibleChildren(root.children[i])
        return "steps=" + steps + " movements=" + movements
            + " startY=" + startY + " lowestY=" + lowestY + " contentY=" + view.contentY
            + " originY=" + view.originY + " contentHeight=" + view.contentHeight
            + " height=" + view.height + " contentEnd=" + conversation.contentEnd
            + " interactive=" + view.interactive + " moving=" + view.moving
            + " followBottom=" + conversation.followBottom
            + " anchoringTurn=" + conversation.anchoringTurn
            + " holdingViewport=" + conversation.holdingViewport
            + " windowActive=" + view.Window.active
            + " popups=[" + overlay.join(",") + "]"
            + " top=" + itemName(topItemAt(root, center.x, center.y))
    }
    function findVisible(item, name) {
        if (!item.visible) return null
        if (item.objectName === name) return item
        for (let i = 0; i < item.children.length; ++i) {
            const found = findVisible(item.children[i], name)
            if (found) return found
        }
        return null
    }
    function findTextStarting(item, prefix) {
        if (!item.visible) return null
        if (item.linkColour !== undefined && typeof item.text === "string" && item.text.startsWith(prefix)) return item
        for (let i = 0; i < item.children.length; ++i) {
            const found = findTextStarting(item.children[i], prefix)
            if (found) return found
        }
        return null
    }
    function findValueStarting(item, prefix) {
        if (!item.visible) return null
        if (item.linkColour !== undefined && typeof item.value === "string" && item.value.startsWith(prefix)) return item
        for (let i = 0; i < item.children.length; ++i) {
            const found = findValueStarting(item.children[i], prefix)
            if (found) return found
        }
        return null
    }
    // Screenshots the newest messages, which replays add below the fold.
    function saveAtEnd(path) {
        const list = findChild(panel, "chatMessages")
        list.contentY = list.originY + list.contentHeight - list.height
        wait(100)
        grabImage(panel).save(path)
    }
    // Clicks a control once the message list has stopped moving it, so the
    // press lands on the control and not where it was a frame earlier.
    function clickSettled(name) {
        let last = -1
        tryVerify(() => {
            const control = findVisible(panel, name)
            if (!control) return false
            const y = control.mapToItem(panel, 0, 0).y
            const settled = y === last
            last = y
            wait(50)
            return settled
        })
        mouseClick(findVisible(panel, name))
    }
    // MessageView.tsx ToolCallRow: the whole header row folds a call open.
    function findToolRow(item, open) {
        if (!item.visible) return null
        if (typeof item.objectName === "string" && item.objectName.startsWith("toolDetails_") && item.open !== undefined
                && item.enabled && (open === undefined || item.open === open)) return item
        for (let i = 0; i < item.children.length; ++i) {
            const found = findToolRow(item.children[i], open)
            if (found) return found
        }
        return null
    }
    function findValueContaining(item, part) {
        if (!item.visible) return null
        if (item.linkColour !== undefined && typeof item.value === "string" && item.value.indexOf(part) >= 0) return item
        for (let i = 0; i < item.children.length; ++i) {
            const found = findValueContaining(item.children[i], part)
            if (found) return found
        }
        return null
    }
    function findText(item, text) {
        if (!item.visible) return null
        if (item.visible && item.text !== undefined && item.text === text) return item
        for (let i = 0; i < item.children.length; ++i) {
            const found = findText(item.children[i], text)
            if (found) return found
        }
        return null
    }
    QtObject {
        id: actionSession
        property string connectionStatus: "connected"
        property var responses: []
        function markdownPages(text) { return testSession.markdownPages(text) }
        function styleMarkdownLinks(document, colour) { testSession.styleMarkdownLinks(document, colour) }
        function styleReadingRhythm(document, blockGap, itemGap, headingGap) { testSession.styleReadingRhythm(document, blockGap, itemGap, headingGap) }
        function copyText(text) { responses = responses.concat([{copy: text}]) }
        function respondToAction(id, allow, feedback) { responses = responses.concat([{id: id, allow: allow, feedback: feedback}]) }
        function openProviderSettings() { responses = responses.concat([{settings: true}]) }
        function saveSecret(id, value) { responses = responses.concat([{id: id, secret: value}]) }
        function allowActionAlways(id) { responses = responses.concat([{id: id, always: true}]) }
        property var resolvedMedia: ({})
        property bool embeddedMedia: false
        function resolveImage(source) {}
        function mediaKey(locator) { return "" }
    }
    Component { id: actionCard; MessageDelegate {} }
    function test_approvalButtonsUseServerId() {
        testDriver.replay("plans-approvals", 1)
        actionSession.responses = []
        const card = createTemporaryObject(actionCard, test, {
            width: 700, messageId: "test", role: "assistant", text: "", status: "",
            parts: testDriver.currentParts(), session: actionSession
        })
        verify(card !== null)
        mouseClick(findText(card, "Run this plan"))
        compare(actionSession.responses[0].id, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        compare(actionSession.responses[0].allow, true)
        verify(actionSession.responses[0].feedback === undefined)
        const field = findChild(card, "planFeedback")
        verify(field !== null)
        field.forceActiveFocus()
        typeLetters("revise")
        tryVerify(() => findText(card, "Revise").enabled)
        mouseClick(findText(card, "Revise"))
        compare(actionSession.responses[1].allow, false)
        compare(actionSession.responses[1].feedback, "revise")
        mouseClick(findText(card, "Don’t run"))
        verify(actionSession.responses[2].feedback === undefined)
    }
    function test_secretSettingsAndDecline() {
        testDriver.replay("plans-approvals", 1, 2)
        actionSession.responses = []
        const card = createTemporaryObject(actionCard, test, {
            width: 700, messageId: "test", role: "assistant", text: "", status: "",
            parts: testDriver.currentParts(), session: actionSession
        })
        verify(card !== null)
        verify(findText(card, "Allow") === null)
        verify(findText(card, "Run this plan") === null)
        mouseClick(findText(card, "Open settings"))
        verify(actionSession.responses[0].settings)
        mouseClick(findText(card, "Not now"))
        compare(actionSession.responses[1].id, "cccccccccccccccccccccccccccccccc")
        compare(actionSession.responses[1].allow, false)
        verify(actionSession.responses[1].feedback === undefined)
        const value = findVisible(card, "secretValue")
        verify(value !== null)
        compare(value.echoMode, TextInput.Password)
        verify(!findVisible(card, "saveSecret").enabled)
        value.forceActiveFocus()
        keyClick(Qt.Key_S); keyClick(Qt.Key_K)
        verify(findVisible(card, "saveSecret").enabled)
        mouseClick(findVisible(card, "saveSecret"))
        compare(actionSession.responses[2].id, "cccccccccccccccccccccccccccccccc")
        compare(actionSession.responses[2].secret, "sk")
        compare(value.text, "")
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(card).save(directory + "/secret-request.png")
    }
    function test_planPreviewAndApprovalDetails() {
        testDriver.replay("plans-approvals", 1)
        tryVerify(() => findText(panel, "Run this plan") !== null)
        verify(findText(panel, "Revise") !== null)
        verify(!findText(panel, "Revise").enabled)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/plan-approval.png")
        testSession.disconnectFromServer()
        wait(30)
        testDriver.resetSession()
        testDriver.replay("plans-approvals", 1, 1)
        tryVerify(() => findVisible(panel, "approvalFold_arguments") !== null)
        verify(findText(panel, "Always allow") !== null)
        verify(findText(panel, "Hide arguments") === null)
        mouseClick(findVisible(panel, "approvalFold_arguments"))
        tryVerify(() => findText(panel, "Hide arguments") !== null)
        if (directory) grabImage(panel).save(directory + "/tool-approval.png")
    }
    function test_compactionCard() {
        testDriver.replay("compaction")
        tryVerify(() => findText(panel, "Earlier conversation summarized") !== null)
        verify(findText(panel, "Hide details") === null)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/compaction-collapsed.png")
        const button = findText(panel, "Show details")
        button.forceActiveFocus()
        keyClick(Qt.Key_Space)
        tryVerify(() => findText(panel, "Hide details") !== null)
        if (directory) grabImage(panel).save(directory + "/compaction-expanded.png")
    }
    function test_appEventChip() {
        testDriver.replay("app-events")
        tryVerify(() => findText(panel, "Pressed \u201CSuggest options\u201D \u00B7 run suggest") !== null)
        verify(findText(panel, "Pressed \u201CContinue\u201D \u00B7 run render \u00B7 go to review") !== null)
        verify(findText(panel, "render finished") !== null)
        verify(findText(panel, "[app event] not json") !== null)
        const firstRow = findVisible(panel, "message_11111111111111111111111111111111")
        verify(firstRow !== null)
        verify(findVisible(firstRow, "chatAppEventChip") !== null)
        compare(firstRow.actionBar.visible, false)
        verify(findText(firstRow, "operationId") === null)
    }
    function test_subAgentTranscript() {
        testDriver.replay("sub-agents")
        tryVerify(() => findText(panel, "Audit the config loader") !== null)
        verify(findText(panel, "2 messages") !== null)
        verify(findText(panel, "Checked three files.") === null)
        const button = findVisible(panel, "toolDetails_call-1")
        verify(button !== null)
        mouseClick(button)
        tryVerify(() => findText(panel, "Checked three files.") !== null)
        verify(findText(panel, "Read every config file and report unused keys.") !== null)
        tryVerify(() => findText(panel, "Searched todo") !== null)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/sub-agents.png")
    }
    function test_longExecutionExpansionSurvivesScroll() {
        testDriver.longExecution()
        tryVerify(() => findVisible(panel, "nested_execution:long-run") !== null)
        const list = findVisible(panel, "nested_execution:long-run")
        tryCompare(list, "count", 2000)
        list.positionViewAtBeginning()
        tryVerify(() => findVisible(list, "message_log:0") !== null)
        mouseClick(findText(findVisible(list, "message_log:0"), "Show details"))
        tryVerify(() => findText(list, "Section 1 of 2") !== null)
        list.positionViewAtEnd()
        wait(100)
        verify(list.contentItem.children.length < 80)
        list.positionViewAtBeginning()
        tryVerify(() => findText(list, "Section 1 of 2") !== null)
    }
    function test_executionTreeShrinksWithHost() {
        testDriver.replay("execution-tree")
        tryVerify(() => findVisible(panel, "nested_audit") !== null)
        const execution = findVisible(panel, "nested_execution:0123456789abcdef0123456789abcdef")
        const task = findVisible(panel, "nested_audit")
        tryCompare(execution, "width", ChatMetrics.columnWidth - Ui.Metrics.md * 2)
        tryCompare(task, "width", execution.width - Ui.Metrics.md * 2)
        for (const width of [100, 520, 360, 320, 1100, 100]) {
            test.width = width
            const viewport = findChild(panel, "chatWidthViewport")
            tryCompare(viewport, "contentWidth", Math.max(width, ChatMetrics.minimumContentWidth))
            tryCompare(execution, "width", Math.min(viewport.contentWidth - Ui.Metrics.xl * 2, ChatMetrics.columnWidth) - Ui.Metrics.md * 2)
            tryCompare(task, "width", execution.width - Ui.Metrics.md * 2)
            compare(execution.highlightItem.width, execution.width)
            compare(task.highlightItem.width, task.width)
        }
        const failures = []
        overflow(panel, panel, failures)
        compare(failures.join("\n"), "")
    }
    function test_executionTree() {
        testDriver.replay("execution-tree")
        tryVerify(() => findText(panel, "Execution plan · 0/1 tasks") !== null)
        verify(findText(panel, "1 running") !== null)
        tryVerify(() => findText(panel, "Audit configuration") !== null)
        tryVerify(() => findText(panel, "Read config files") !== null)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/execution-tree.png")
    }
    function init() {
        loadingView.active = false
        loadingSession.historyLoading = true
        test.width = 1100
        testSession.selectThread("a")
        testSession.draft = ""
        const conversation = findChild(panel, "chatConversation")
        conversation.scrollPositions = ({})
        conversation.previousThread = ""
        conversation.followBottom = true
        conversation.anchorIndex = 0
        conversation.anchorOffset = 0
        testSession.disconnectFromServer()
        wait(30)
        testDriver.resetSession()
        wait(30)
    }
    function test_linkColours() {
        testDriver.replay("link-colours")
        // Pages split by layout, which differs between platforms, so match the Markdown page by its start.
        const source = "## Markdown colours\n\n[NodeTool](https://nodetool.ai) with"
        tryVerify(() => findTextStarting(panel, source) !== null)
        const area = findTextStarting(panel, source)
        const original = Ui.Theme.preference
        try {
            for (const scheme of [Ui.Theme.Dark, Ui.Theme.Light]) {
                Ui.Theme.preference = scheme
                compare(area.color, Ui.Theme.textPrimary)
                function luminance(colour) {
                    function linear(value) { return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4) }
                    return 0.2126 * linear(colour.r) + 0.7152 * linear(colour.g) + 0.0722 * linear(colour.b)
                }
                const foreground = luminance(area.linkColour)
                const background = luminance(Ui.Theme.surfacePanel)
                verify((Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05) >= 4.5)
                wait(100)
                const pixels = grabImage(panel)
                let linkPixels = 0
                for (let y = 0; y < pixels.height; ++y) {
                    for (let x = 0; x < pixels.width; ++x) {
                        if (Math.abs(pixels.red(x, y) / 255 - area.linkColour.r) + Math.abs(pixels.green(x, y) / 255 - area.linkColour.g) + Math.abs(pixels.blue(x, y) / 255 - area.linkColour.b) < 0.03) linkPixels++
                    }
                }

                const directory = testDriver.screenshotDirectory()
                if (directory) grabImage(panel).save(directory + (scheme === Ui.Theme.Dark ? "/link-colours-dark.png" : "/link-colours-light.png"))
                verify(linkPixels > 10, "Rendered link must use the theme colour: " + scheme + ", " + pixels.width + "x" + pixels.height + ", pixels=" + linkPixels)
            }
        } finally {
            Ui.Theme.preference = original
        }
    }
    function test_markdownAndScreenshot() {
        testDriver.replay("markdown")
        tryVerify(function() { return findText(panel, "cpp") !== null })
        mouseClick(findText(panel, "Copy code"))
        compare(testDriver.clipboardText(), "int answer = 42;\n")
        const list = findChild(panel, "chatMessages")
        list.positionViewAtBeginning()
        wait(100)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/markdown.png")
        list.positionViewAtEnd()
        wait(100)
        if (directory) grabImage(panel).save(directory + "/markdown-mixed.png")
    }
    function test_zz_linkSchemes() {
        testSession.openExternal("https://nodetool.ai")
        compare(testDriver.openedLink(), "https://nodetool.ai")
        testSession.openExternal("file:///etc/passwd")
        compare(testDriver.openedLink(), "https://nodetool.ai")
        verify(testSession.error.indexOf("not supported") >= 0)
    }
    property int streamTicks: 0
    property double lastTick: 0
    property double longestTick: 0
    Timer {
        id: streamTimer
        interval: 10
        repeat: true
        onTriggered: {
            const now = Date.now()
            if (test.lastTick) test.longestTick = Math.max(test.longestTick, now - test.lastTick)
            test.lastTick = now
            testDriver.stream("a", "A long streamed paragraph with **Markdown**.\n\n".repeat(45))
            test.streamTicks++
            if (test.streamTicks === 60) {
                stop()
                testDriver.stream("a", "Done", true)
            }
        }
    }
    function test_longDocumentRemainsInteractive() {
        streamTicks = 0
        lastTick = 0
        longestTick = 0
        streamTimer.start()
        testSession.draft = "Keep this draft while streaming"
        tryCompare(test, "streamTicks", 60, 10000)
        compare(testSession.draft, "Keep this draft while streaming")
        verify(longestTick < 500, "Longest GUI timer interval: " + longestTick + "ms")
        compare(testSession.turnStatus, "idle")
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/markdown-long-stream.png")
    }
    function test_thinkingAndScreenshot() {
        testDriver.replay("thinking", 1)
        tryVerify(function() { return findText(panel, "Thinking") !== null })
        const toggle = findVisible(panel, "toolDetails_0")
        verify(toggle.Accessible.expanded)
        mouseClick(toggle)
        compare(toggle.Accessible.expanded, false)
        testDriver.stream("a", "Answer", true)
        tryVerify(function() { return findText(panel, "Thought for 1s") !== null })
        compare(toggle.Accessible.expanded, false)
        mouseClick(toggle)
        wait(80)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/thinking.png")
    }
    function test_thoughtExpansionSurvivesScrolling() {
        findChild(panel, "chatConversation").followBottom = false
        testDriver.thoughtHistory(2000)
        const list = findChild(panel, "chatMessages")
        tryCompare(list, "count", 2000)
        list.positionViewAtBeginning()
        wait(100)
        let first = findVisible(panel, "message_0")
        verify(first !== null)
        mouseClick(findVisible(first, "toolDetails_0"))
        list.positionViewAtEnd()
        wait(100)
        list.positionViewAtBeginning()
        wait(100)
        first = findVisible(panel, "message_0")
        verify(findVisible(first, "toolDetails_0").Accessible.expanded)
    }
    // ChatMarkdown.tsx, SearchResults.tsx, GenerationBatchProgress.tsx and
    // MediaOutputGroup.tsx content kinds.
    function test_richMessageContent() {
        testDriver.replay("rich-content", 1)
        tryVerify(() => findText(panel, "asset · aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") !== null)
        const prose = findValueStarting(panel, " and <b>bold</b>")
        verify(prose !== null)
        verify(prose.value.indexOf("alert") < 0)
        verify(prose.text.indexOf("<b>") < 0)
        compare(prose.textFormat, TextEdit.MarkdownText)
        tryVerify(() => findVisible(panel, "markdownMath") !== null)
        compare(findVisible(panel, "markdownMath").text, "1/2")
        tryVerify(() => findVisible(panel, "markdownImage") !== null && findVisible(panel, "markdownImage").status === Image.Ready, 5000)
        verify(findText(panel, "Chart") !== null)
        verify(findValueStarting(panel, "def area(r):") !== null)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/rich-markdown.png")

        testDriver.resetSession()
        testDriver.replay("rich-content", 2, 1)
        tryVerify(() => findVisible(panel, "toolDetails_dddddddddddddddddddddddddddddddd") !== null)
        clickSettled("toolDetails_dddddddddddddddddddddddddddddddd")
        tryVerify(() => findVisible(panel, "searchResult_1") !== null)
        tryVerify(() => findText(findVisible(panel, "searchResult_0"), "NodeTool") !== null)
        tryVerify(() => findText(findVisible(panel, "searchResult_0"), "nodetool.ai") !== null)
        verify(findText(findVisible(panel, "searchResult_1"), "Getting started") !== null)
        verify(findVisible(panel, "toolResult_dddddddddddddddddddddddddddddddd") === null)
        if (directory) saveAtEnd(directory + "/search-results.png")

        testDriver.resetSession()
        testDriver.replay("rich-content", 2, 3)
        tryVerify(() => findVisible(panel, "batchToggle") !== null)
        const batch = findVisible(panel, "batchToggle")
        compare(batch.text, "1 of 2 done · About 20s left")
        clickSettled("batchToggle")
        tryVerify(() => findText(panel, "Fox · Done · Took 6s") !== null)
        verify(findText(panel, "fal:flux") !== null)
        verify(findText(panel, "Owl · Queued · Expected 20s") !== null)
        verify(findText(panel, "An owl at night") !== null)
        // ToolCallTimeline.tsx: two tool rows get a footer that folds them.
        verify(findText(panel, "Working · 1/2") !== null)
        clickSettled("toolTimelineToggle")
        tryVerify(() => findVisible(panel, "batchToggle") === null)
        verify(findText(panel, "2 steps") !== null)
        clickSettled("toolTimelineToggle")
        tryVerify(() => findVisible(panel, "batchToggle") !== null)
        if (directory) saveAtEnd(directory + "/generation-batch.png")

        testDriver.resetSession()
        testDriver.replay("rich-content", 1, 5)
        tryVerify(() => findVisible(panel, "mediaGrid") !== null)
        const grid = findVisible(panel, "mediaGrid")
        const tiles = () => {
            const ready = []
            for (let i = 0; i < grid.children.length; ++i) {
                const image = findChild(grid.children[i], "mediaTileImage")
                if (image && image.status === Image.Ready) ready.push(image)
            }
            return ready.length
        }
        tryVerify(() => tiles() === 2, 5000)
        verify(findText(panel, "2 items") !== null)
        if (directory) saveAtEnd(directory + "/media-grid.png")

        testDriver.resetSession()
        testDriver.replay("media-resources")
        // The player needs Qt Multimedia, which the build may leave out.
        tryVerify(() => findText(panel, "Open media") !== null)
        compare(findVisible(panel, "loadMediaPlayer") !== null, testSession.embeddedMedia)
    }
    function test_persistedToolsAndScreenshot() {
        testDriver.persistedTools()
        const list = findChild(panel, "chatMessages")
        tryCompare(list, "count", 2)
        tryVerify(function() { return findText(panel, "Failed") !== null })
        verify(findText(panel, "Ran 2 searches") !== null)
        verify(findText(panel, "1.2s") !== null)
        const code = findVisible(panel, "toolDetails_00000000000000000000000000000003")
        verify(code !== null)
        wait(80)
        mouseClick(code)
        tryVerify(function() { return findText(panel, "Code · javascript") !== null })
        wait(80)
        const message = findVisible(panel, "message_00000000000000000000000000000067")
        verify(message !== null)
        const conversation = findChild(panel, "chatConversation")
        conversation.followBottom = false
        function copySection(name, label) {
            const section = findVisible(message, name)
            verify(section !== null)
            const button = findChild(section, "copyTextButton")
            verify(button !== null)
            compare(button.text, label)
            compare(button.Accessible.name, label)
            list.forceLayout()
            // visible does not imply that a ListView descendant is inside its viewport.
            const point = button.mapToItem(list, 0, 0)
            const target = Math.max(list.originY, Math.min(list.originY + list.contentHeight - list.height,
                list.contentY + point.y - (list.height - button.height) / 2))
            // An unchanged view renders no new frame, so only a scroll is waited on.
            if (Math.abs(target - list.contentY) >= 1) {
                list.contentY = target
                verify(waitForRendering(button))
            }
            const position = button.mapToItem(list, 0, 0)
            verify(position.y >= 0 && position.y + button.height <= list.height)
            mouseClick(button, button.width / 2, button.height / 2, Qt.LeftButton, Qt.NoModifier, 0)
        }
        copySection("toolCode_00000000000000000000000000000003", "Copy code")
        tryVerify(function() { return testDriver.clipboardText() === "console.log(2);"; })
        copySection("toolResult_00000000000000000000000000000003", "Copy result")
        tryVerify(function() { return testDriver.clipboardText() === JSON.stringify({stdout: "2\n"}, null, 4) + "\n"; })
        wait(80)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/persisted-tools.png")
    }
    function test_groupFormationKeepsScroll() {
        testDriver.history("a", 100)
        testDriver.replay("tool-presentation", 1)
        const list = findChild(panel, "chatMessages")
        const conversation = findChild(panel, "chatConversation")
        conversation.followBottom = false
        list.positionViewAtIndex(40, ListView.Beginning)
        wait(80)
        conversation.captureAnchor()
        const before = list.contentY
        testDriver.replay("tool-presentation")
        wait(80)
        compare(list.count, 101)
        verify(Math.abs(list.contentY - before) < 1)
    }
    function test_groupedCallsAndScreenshot() {
        testDriver.replay("tool-presentation")
        const list = findChild(panel, "chatMessages")
        tryCompare(list, "count", 1)
        tryVerify(function() { return findText(panel, "Ran 3 searches") !== null })
        mouseClick(findToolRow(panel, false))
        const toggle = findVisible(panel, "groupCall_00000000000000000000000000000002")
        verify(toggle !== null)
        wait(80)
        mouseClick(toggle)
        tryVerify(function() { return findText(panel, '{\n    "query": "tiktok creative"\n}\n') !== null })
        const directory = testDriver.screenshotDirectory()
        wait(80)
        if (directory) grabImage(panel).save(directory + "/tool-presentation.png")
    }
    function test_longToolConversationStaysVirtualized() {
        testDriver.toolHistory(2000)
        const list = findChild(panel, "chatMessages")
        tryCompare(list, "count", 2000)
        list.positionViewAtEnd()
        wait(50)
        verify(list.contentItem.children.length < 100)
        list.positionViewAtBeginning()
        wait(50)
        verify(findText(panel, "Read notes.txt") !== null)
    }
    function test_toolExpansionSurvivesRecycling() {
        findChild(panel, "chatConversation").followBottom = false
        testDriver.toolHistory(2000)
        const list = findChild(panel, "chatMessages")
        tryCompare(list, "count", 2000)
        list.positionViewAtBeginning()
        wait(80)
        const first = findVisible(panel, "message_0")
        verify(first !== null)
        mouseClick(findToolRow(first, false))
        tryVerify(function() { return findText(first, "Arguments") !== null })
        list.positionViewAtEnd()
        wait(80)
        verify(list.contentItem.children.length < 100)
        const last = findVisible(panel, "message_1999")
        verify(last !== null)
        verify(findText(last, "Arguments") === null)
        list.positionViewAtBeginning()
        wait(80)
        const restored = findVisible(panel, "message_0")
        verify(restored !== null)
        verify(findText(restored, "Arguments") !== null)
        mouseClick(findToolRow(restored, true))
        tryVerify(function() { return findText(restored, "Arguments") === null })
    }
    function test_collapsedFailureAndScreenshots() {
        testDriver.replay("compact-tools")
        tryVerify(function() { return findText(panel, "Failed") !== null })
        compare(findText(panel, "Arguments"), null)
        compare(findText(panel, "Result"), null)
        wait(80)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/compact-tools-collapsed.png")
        const toggle = findVisible(panel, "toolDetails_cccccccccccccccccccccccccccccccc")
        verify(toggle !== null)
        wait(80)
        mouseClick(toggle)
        tryVerify(function() { return findText(panel, "Code · javascript") !== null })
        wait(80)
        if (directory) grabImage(panel).save(directory + "/compact-tools-expanded.png")
    }
    // The assistant panel at the music editor's right-panel width, for a
    // visual comparison with the design reference.
    Component { id: narrowPanel; ChatPanel { width: 380; height: 760; session: testSession } }
    function test_assistantPanelRender() {
        testDriver.replay("assistant-panel")
        const narrow = createTemporaryObject(narrowPanel, test)
        verify(narrow !== null)
        wait(300)
        const directory = testDriver.screenshotDirectory()
        // Twice the logical size, as the 2x design reference.
        if (directory) {
            let saved = false
            narrow.grabToImage(function(result) { result.saveToFile(directory + "/assistant-panel.png"); saved = true },
                Qt.size(narrow.width * 2, narrow.height * 2))
            tryVerify(function() { return saved })
        }
        tryVerify(function() { return findVisible(narrow, "planCard") !== null })
        verify(findVisible(narrow, "toolRowBusy") !== null)
        verify(findVisible(narrow, "toolRowDone") !== null)
    }
    function test_toolResultKeepsArguments() {
        testDriver.replay("tool-calls")
        tryVerify(function() { return findText(panel, "Read notes.txt") !== null })
        compare(findText(panel, "Arguments"), null)
        compare(findText(panel, "Result"), null)
        mouseClick(findText(panel, "Read notes.txt"))
        tryVerify(function() { return findText(panel, "Arguments") !== null })
        verify(findText(panel, "Result") !== null)
    }
    function test_executionCodeAndCopy() {
        testDriver.replay("code-execution")
        tryVerify(function() { return findToolRow(panel, false) !== null })
        compare(findText(panel, "Code · javascript"), null)
        mouseClick(findToolRow(panel, false))
        tryVerify(function() { return findText(panel, "Code · javascript") !== null })
        wait(80)
        const list = findChild(panel, "chatMessages")
        const conversation = findChild(panel, "chatConversation")
        conversation.followBottom = false
        function clickCopy(label) {
            const button = findText(panel, label)
            verify(button !== null)
            list.forceLayout()
            const point = button.mapToItem(list, 0, 0)
            const target = Math.max(list.originY, Math.min(list.originY + list.contentHeight - list.height,
                list.contentY + point.y - (list.height - button.height) / 2))
            if (Math.abs(target - list.contentY) >= 1) {
                list.contentY = target
                verify(waitForRendering(button))
            }
            const position = button.mapToItem(list, 0, 0)
            verify(position.y >= 0 && position.y + button.height <= list.height)
            mouseClick(button, button.width / 2, button.height / 2, Qt.LeftButton, Qt.NoModifier, 0)
        }
        clickCopy("Copy code")
        tryVerify(function() { return testDriver.clipboardText() === 'const scenes = ["Opening", "Finale"];\nconsole.log(scenes.length);' })
        clickCopy("Copy result")
        tryVerify(function() { return testDriver.clipboardText().indexOf('"stdout": "2\\n"') >= 0 })
    }
    function test_composerMultilineAndDraftSwitch() {
        const input = findChild(panel, "chatInput")
        verify(input !== null)
        input.forceActiveFocus()
        typeLetters("first")
        keyClick(Qt.Key_Return, Qt.ShiftModifier)
        typeLetters("second")
        compare(testSession.draft, "first\nsecond")
        testSession.selectThread("b")
        tryCompare(input, "text", "")
        typeLetters("other")
        testSession.selectThread("a")
        tryCompare(input, "text", "first\nsecond")
    }
    // MediaChatComposer.tsx: Enter sends, and usePromptHistory.ts recalls sent
    // prompts with Up from the start of the field and Down from its end.
    function test_composerEnterSendsAndRecallsHistory() {
        const composer = findChild(panel, "chatComposer")
        const input = findChild(panel, "chatInput")
        verify(composer !== null)
        verify(input !== null)
        testSession.draft = ""
        composer.promptHistory = []
        input.forceActiveFocus()
        typeLetters("one")
        keyClick(Qt.Key_Return)
        // The test session has no server, so the send is refused and the draft kept.
        compare(composer.promptHistory, ["one"])
        verify(testSession.error.indexOf("Connect") === 0)
        compare(testSession.draft, "one")
        testSession.draft = ""
        tryCompare(input, "text", "")
        typeLetters("draft")
        keyClick(Qt.Key_Home)
        keyClick(Qt.Key_Up)
        tryCompare(input, "text", "one")
        keyClick(Qt.Key_End)
        keyClick(Qt.Key_Down)
        tryCompare(input, "text", "draft")
        compare(composer.historyIndex, -1)
        // Up away from the start of the field moves the caret instead.
        keyClick(Qt.Key_Up)
        compare(input.text, "draft")
        testSession.draft = ""
    }
    // MediaChatComposer.tsx isCompact and PermissionSelector.tsx.
    Component { id: sizedComposer; ChatComposer { session: testSession } }
    function test_composerNarrowChipsAndPermission() {
        const wide = createTemporaryObject(sizedComposer, test, {width: 600})
        const narrow = createTemporaryObject(sizedComposer, test, {width: 400})
        verify(wide !== null && narrow !== null)
        compare(wide.compact, false)
        compare(narrow.compact, true)
        compare(findChild(wide, "mediaModeChip"), null)
        const permission = findChild(wide, "permissionChip")
        verify(permission !== null)
        compare(permission.display, AbstractButton.TextBesideIcon)
        compare(permission.text, "Default")
        compare(permission.accessibleName, "Permission mode: Default")
        compare(findChild(narrow, "permissionChip").display, AbstractButton.IconOnly)
        testSession.permissionMode = "plan"
        compare(permission.text, "Plan")
        testSession.permissionMode = "unknown"
        compare(testSession.permissionMode, "plan")
        testSession.permissionMode = "default"
    }
    function test_accessibleComposerAndSendState() {
        const input = findChild(panel, "chatInput")
        const send = findChild(panel, "sendMessage")
        verify(input !== null)
        verify(send !== null)
        verify(Qt.colorEqual(input.selectedTextColor, Ui.Theme.textOnAccent))
        compare(input.Accessible.name, "Message prompt")
        compare(send.enabled, false)
        testSession.draft = "Make a film"
        tryCompare(send, "enabled", true)
    }
    function test_longMessageIsReadableInBoundedSections() {
        testDriver.longHistory("a")
        tryVerify(function() { return findVisible(panel, "message_long") !== null })
        const message = findVisible(panel, "message_long")
        verify(message !== null)
        verify(findText(message, "Section 1 of 3") !== null)
        const next = findText(message, "Next section")
        verify(next !== null)
        const view = findChild(panel, "chatMessages")
        view.positionViewAtEnd()
        wait(30)
        verify(next.visible)
        mouseClick(next)
        tryVerify(function() { return findText(message, "Section 2 of 3") !== null })
        compare(findText(message, "Copy full text"), null)
    }
    // A reply that streams past its first section shows the newest text, not
    // a hidden later section.
    function test_streamedTextPastASectionStaysVisible() {
        const view = findChild(panel, "chatMessages")
        const paragraph = "This paragraph streams into a long reply and fills the first section. ".repeat(6) + "\n\n"
        for (let i = 0; i < 14; ++i)
            testDriver.stream("a", paragraph, false)
        testDriver.stream("a", "Newest streamed words.", false)
        view.positionViewAtEnd()
        wait(50)
        const row = view.itemAtIndex(view.count - 1)
        verify(row !== null)
        tryVerify(() => findValueContaining(row, "Newest streamed words.") !== null, 2000)
        testDriver.stream("a", "", true)
        wait(50)
        verify(findValueContaining(view.itemAtIndex(view.count - 1), "Newest streamed words.") !== null)
    }
    function test_historyLoadingIsSeparateFromTurnAndEmptyState() {
        loadingView.active = true
        wait(30)
        const label = findChild(loadingView.item, "chatHistoryLoadingLabel")
        const prompt = findChild(loadingView.item, "chatHistoryEmptyPrompt")
        verify(label !== null)
        compare(label.visible, true)
        compare(prompt.visible, false)
        compare(loadingSession.turnStatus, "idle")
        loadingSession.historyLoading = false
        tryCompare(label, "visible", false)
        tryCompare(prompt, "visible", true)
    }
    function test_incompleteMarkdownStreams() {
        const first = "**Starting `code"
        testDriver.stream("a", first)
        wait(50)
        compare(testSession.turnStatus, "streaming")
        const view = findChild(panel, "chatMessages")
        view.positionViewAtEnd()
        wait(30)
        const middle = "\n```cpp\nint x = 1;"
        testDriver.stream("a", middle)
        wait(50)
        view.positionViewAtEnd()
        wait(30)
        testDriver.stream("a", "\n```\n**done**", true)
        wait(30)
        compare(testSession.turnStatus, "idle")
    }
    function test_structuredPartsRenderThroughCppModel() {
        testDriver.approval("a")
        tryVerify(function() { return findText(panel, "Allow this action?") !== null }, 5000)
        tryVerify(function() { return findText(panel, "Allow once") !== null }, 5000)
        tryVerify(function() { return findText(panel, "Deny") !== null }, 5000)
    }
    function test_scrollAnchorSurvivesThreadSwitch() {
        testDriver.history("a", 100)
        wait(80)
        const view = findChild(panel, "chatMessages")
        verify(view !== null)
        view.positionViewAtIndex(30, ListView.Beginning)
        wait(30)
        view.movementEnded()
        const before = view.contentY
        const beforeIndex = view.indexAt(1, view.contentY + 1)
        verify(before > 0)
        testSession.selectThread("b")
        wait(30)
        testSession.selectThread("a")
        wait(80)
        verify(Math.abs(view.contentY - before) < 40, "Reader position should survive switching threads: y " + before + " -> " + view.contentY + ", row " + beforeIndex + " -> " + view.indexAt(1, view.contentY + 1))
    }
    function test_conversationAndComposerShareCenteredColumn() {
        test.width = 1600
        testDriver.history("a", 1)
        wait(80)
        const composer = findChild(panel, "chatComposer")
        const message = findVisible(panel, "message_0")
        verify(composer !== null)
        verify(message !== null)
        compare(composer.width, 800)
        compare(message.width, 800)
        compare(Math.round(composer.mapToItem(panel, 0, 0).x), Math.round(message.mapToItem(panel, 0, 0).x))
    }
    function test_themeAndScaleKeepDraftAndOpenPicker() {
        testSession.draft = "Keep this draft"
        const chooser = findChild(panel, "chooseChatModel")
        verify(chooser !== null)
        chooser.forceActiveFocus()
        keyClick(Qt.Key_Space)
        const popup = findChild(test.Window.window.contentItem, "sharedModelPicker")
        verify(popup !== null)
        tryCompare(popup, "visible", true)
        Ui.Theme.preference = Ui.Theme.Light
        Ui.Theme.uiScale = 1.25
        Ui.Theme.textScale = 1.5
        Ui.Theme.reducedMotion = true
        compare(testSession.draft, "Keep this draft")
        compare(popup.visible, true)
        Ui.Theme.preference = Ui.Theme.Dark
        compare(testSession.draft, "Keep this draft")
        compare(popup.visible, true)
        keyClick(Qt.Key_Escape)
        tryCompare(popup, "visible", false)
        Ui.Theme.preference = Ui.Theme.System
        Ui.Theme.uiScale = 1
        Ui.Theme.textScale = 1
        Ui.Theme.reducedMotion = false
    }
    function test_scaleAcrossBreakpointPreservesOpenPicker() {
        test.width = 700
        testSession.draft = "Draft at breakpoint"
        const chooser = findChild(panel, "chooseChatModel")
        verify(chooser !== null)
        chooser.forceActiveFocus()
        keyClick(Qt.Key_Space)
        const search = findChild(test.Window.window.contentItem, "modelPickerSearch")
        verify(search !== null)
        Ui.Theme.uiScale = 1.25
        wait(30)
        const currentSearch = findChild(test.Window.window.contentItem, "modelPickerSearch")
        verify(currentSearch === search && currentSearch.visible, "Scaling must preserve the open picker")
        compare(testSession.draft, "Draft at breakpoint")
        keyClick(Qt.Key_Escape)
        Ui.Theme.uiScale = 1
    }
    function test_modelPickerUsesServerDefaultAndRestoresFocus() {
        const chooser = findChild(panel, "chooseChatModel")
        verify(chooser !== null)
        testSession.provider = "test-provider"
        testSession.model = "test-model"
        compare(chooser.Accessible.expandable, true)
        compare(chooser.Accessible.expanded, false)
        compare(chooser.checkable, false)
        chooser.forceActiveFocus()
        keyClick(Qt.Key_Space)
        wait(30)
        compare(chooser.Accessible.expanded, true)
        const search = findChild(test.Window.window.contentItem, "modelPickerSearch")
        const defaultButton = findChild(test.Window.window.contentItem, "modelPickerServerDefault")
        verify(search !== null)
        verify(defaultButton !== null)
        tryCompare(search, "activeFocus", true)
        mouseClick(defaultButton)
        compare(testSession.provider, "")
        compare(testSession.model, "")
        tryCompare(chooser, "activeFocus", true)
        compare(chooser.Accessible.expanded, false)
    }
    QtObject {
        id: resendSession
        property string connectionStatus: "connected"
        property string turnStatus: "idle"
        property bool historyLoading: false
        property var versions: ({u2: {index: 2, count: 3}})
        property var calls: []
        property var resolvedMedia: ({})
        property bool embeddedMedia: false
        function markdownPages(text) { return testSession.markdownPages(text) }
        function styleMarkdownLinks(document, colour) { testSession.styleMarkdownLinks(document, colour) }
        function styleReadingRhythm(document, blockGap, itemGap, headingGap) { testSession.styleReadingRhythm(document, blockGap, itemGap, headingGap) }
        function copyText(text) { calls = calls.concat([["copy", text]]) }
        function resendFrom(id, text) { calls = calls.concat([["resend", id, text]]) }
        function retryLatest() { calls = calls.concat([["retry"]]) }
        function selectVersion(id, index) { calls = calls.concat([["version", id, index]]) }
        function resolveImage(source) {}
    }
    function resendCard(properties) {
        resendSession.calls = []
        resendSession.turnStatus = "idle"
        const card = createTemporaryObject(actionCard, test, Object.assign({
            y: 80, width: 700, text: "", status: "", parts: [], session: resendSession
        }, properties))
        verify(card !== null)
        return card
    }
    function test_editSendsTheChangedPrompt() {
        const card = resendCard({messageId: "u1", role: "user", text: "Draft a title"})
        mouseMove(card, card.width / 2, card.height / 2)
        const edit = findChild(card.actionBar, "editMessageButton")
        verify(edit.visible)
        verify(edit.enabled)
        compare(findChild(card.actionBar, "retryReplyButton").visible, false)
        mouseClick(edit)
        const field = findChild(card, "promptEditorField")
        tryCompare(field, "visible", true)
        compare(field.text, "Draft a title")
        field.text = "Draft a shorter title"
        mouseClick(findChild(card, "sendEditButton"))
        compare(JSON.stringify(resendSession.calls), JSON.stringify([["resend", "u1", "Draft a shorter title"]]))
        tryCompare(field, "visible", false)
        // Escape leaves the prompt as it was.
        mouseClick(edit)
        tryCompare(field, "activeFocus", true)
        keyClick(Qt.Key_Escape)
        tryCompare(findChild(card, "promptEditor"), "visible", false)
        compare(resendSession.calls.length, 1)
    }
    function test_copyAndRetryUnderTheLatestReply() {
        const card = resendCard({messageId: "a1", role: "assistant", text: "A Quiet Harbour", latest: true})
        compare(card.actionBar.opacity, 0)
        mouseMove(card, card.width / 2, card.height / 2)
        tryCompare(card.actionBar, "opacity", 1)
        compare(findChild(card.actionBar, "editMessageButton").visible, false)
        mouseClick(findChild(card.actionBar, "copyMessageButton"))
        mouseClick(findChild(card.actionBar, "retryReplyButton"))
        compare(JSON.stringify(resendSession.calls), JSON.stringify([["copy", "A Quiet Harbour"], ["retry"]]))
        resendSession.turnStatus = "streaming"
        compare(findChild(card.actionBar, "retryReplyButton").enabled, false)
        mouseMove(test, test.width - 1, test.height - 1)
        const earlier = resendCard({messageId: "a0", role: "assistant", text: "Earlier reply", latest: false})
        compare(findChild(earlier.actionBar, "retryReplyButton").visible, false)
        tryCompare(earlier.actionBar, "opacity", 0)
    }
    function test_versionSwitcherMovesBetweenVersions() {
        const card = resendCard({messageId: "u2", role: "user", text: "Second take"})
        const switcher = findChild(card.actionBar, "versionSwitcher")
        verify(switcher.visible)
        mouseMove(card, card.width / 2, card.height / 2)
        tryCompare(card.actionBar, "opacity", 1)
        compare(findChild(card.actionBar, "versionLabel").text, "2/3")
        compare(switcher.Accessible.name, "Version 2 of 3")
        mouseClick(findChild(card.actionBar, "previousVersionButton"))
        mouseClick(findChild(card.actionBar, "nextVersionButton"))
        compare(JSON.stringify(resendSession.calls), JSON.stringify([["version", "u2", 1], ["version", "u2", 3]]))
        const single = resendCard({messageId: "u9", role: "user", text: "Only take"})
        compare(findChild(single.actionBar, "versionSwitcher").visible, false)
    }
    function test_hoverToolbarFloatsWithoutMovingTheMessage() {
        mouseMove(test, test.width - 1, test.height - 1)
        const card = resendCard({messageId: "a3", role: "assistant", text: "One line"})
        waitForRendering(card)
        const height = card.height
        const y = card.y
        const bar = card.actionBar
        compare(bar.opacity, 0)
        mouseMove(card, card.width / 2, card.height / 2)
        tryCompare(bar, "opacity", 1)
        compare(card.height, height)
        compare(card.y, y)
        // The toolbar sits on the top right corner, above the content.
        compare(bar.x + bar.width, card.x + card.width)
        compare(bar.y + bar.height, card.y)
        // The pointer can move from the row onto the protruding toolbar.
        mouseMove(bar, bar.width / 2, bar.height / 2)
        wait(Ui.Metrics.motionQuick * 2)
        compare(bar.opacity, 1)
        mouseMove(test, test.width - 1, test.height - 1)
        tryCompare(bar, "opacity", 0)
        // Keyboard focus on an action shows the toolbar.
        findChild(bar, "copyMessageButton").forceActiveFocus(Qt.TabFocusReason)
        tryCompare(bar, "opacity", 1)
        compare(card.height, height)
    }
    function test_hoverToolbarNeverCoversText_data() {
        return [{tag: "user", role: "user", text: "Hi"}, {tag: "assistant", role: "assistant", text: "Hello."}]
    }
    function test_hoverToolbarNeverCoversText(data) {
        mouseMove(test, test.width - 1, test.height - 1)
        const card = resendCard({messageId: "t" + data.tag, role: data.role, text: data.text})
        waitForRendering(card)
        mouseMove(card, card.width - Ui.Metrics.xs, card.height / 2)
        tryCompare(card.actionBar, "opacity", 1)
        const label = findText(card, data.text)
        verify(label !== null)
        const textBox = label.mapToItem(test, 0, 0)
        const bar = card.actionBar.mapToItem(test, 0, 0)
        const overlaps = bar.x < textBox.x + label.width && textBox.x < bar.x + card.actionBar.width
            && bar.y < textBox.y + label.height && textBox.y < bar.y + card.actionBar.height
        verify(!overlaps, "toolbar " + JSON.stringify(bar) + " covers text " + JSON.stringify(textBox))
    }
    function test_hoverToolbarScreenshots() {
        const directory = testDriver.screenshotDirectory()
        testSession.selectThread("a")
        testDriver.history("a", 6)
        testDriver.userTurn("a", "ffffffffffffffffffffffffffffffff", "A longer prompt that wraps over several lines, so the toolbar has to clear a tall bubble. ".repeat(4))
        const view = findChild(panel, "chatMessages")
        tryCompare(view, "count", 7)
        view.positionViewAtBeginning()
        wait(100)
        for (const index of [0, 1, 6]) {
            const row = view.itemAtIndex(index).children[0]
            mouseMove(row, row.width - Ui.Metrics.comfortable, row.height / 2)
            tryCompare(row.actionBar, "opacity", 1)
            const corner = row.actionBar.mapToItem(view, 0, 0)
            verify(corner.y >= 0, "the toolbar of row " + index + " starts inside the list")
            if (directory) grabImage(panel).save(directory + "/hover-toolbar-row" + index + "-" + row.role + ".png")
        }
        mouseMove(test, test.width - 1, test.height - 1)
        const user = resendCard({messageId: "u5", role: "user", text: "Hi", x: 300, y: 470})
        const reply = resendCard({messageId: "a5", role: "assistant", text: "Hello.", x: 300, y: 545})
        waitForRendering(reply)
        for (const card of [user, reply]) {
            mouseMove(card, card.width / 2, card.height / 2)
            tryCompare(card.actionBar, "opacity", 1)
            if (directory) grabImage(test).save(directory + "/hover-toolbar-short-" + card.role + ".png")
        }
    }
    function test_respondingPulseWhileAReplyStreams() {
        testDriver.resetSession()
        testDriver.stream("a", "Thinking about it")
        tryCompare(testSession, "turnStatus", "streaming")
        const pulse = findChild(panel, "chatRespondingPulse")
        verify(pulse !== null)
        tryCompare(pulse, "visible", true)
        testDriver.stream("a", " done.", true)
        tryCompare(testSession, "turnStatus", "idle")
        tryCompare(pulse, "visible", false)
    }
    // MediaChatComposer.tsx: the chat model sits beside Send, as in Claude.
    function test_modelChooserSitsBesideSend() {
        const composer = createTemporaryObject(sizedComposer, test, {width: 600})
        const chooser = findChild(composer, "chooseChatModel")
        const send = findChild(composer, "sendMessage")
        verify(chooser !== null && send !== null)
        // Attach, permission, model and Send share one row.
        const permission = findChild(composer, "permissionChip")
        const permissionCentre = permission.mapToItem(composer, 0, permission.height / 2).y
        const chooserCentre = chooser.mapToItem(composer, 0, chooser.height / 2).y
        const sendCentre = send.mapToItem(composer, 0, send.height / 2).y
        verify(Math.abs(chooserCentre - sendCentre) < 2, chooserCentre + " vs " + sendCentre)
        verify(Math.abs(permissionCentre - sendCentre) < 2, permissionCentre + " vs " + sendCentre)
        verify(chooser.mapToItem(composer, chooser.width, 0).x <= send.mapToItem(composer, 0, 0).x)
    }
    // ChatView.tsx centerEmptyState: a new chat greets by the time of day
    // and holds the composer in the middle of the panel.
    function test_newChatGreetsWithCentredComposer() {
        test.width = 1100
        testSession.selectThread("b")
        const conversation = findChild(panel, "chatConversation")
        tryCompare(conversation, "emptyCentered", true)
        const prompt = findChild(conversation, "chatHistoryEmptyPrompt")
        verify(["Good morning", "Good afternoon", "Good evening"].indexOf(prompt.text) >= 0, prompt.text)
        compare(conversation.greeting(8), "Good morning")
        compare(conversation.greeting(13), "Good afternoon")
        compare(conversation.greeting(22), "Good evening")
        const composer = findChild(conversation, "chatComposer")
        const top = composer.mapToItem(conversation, 0, 0).y
        verify(top > conversation.height * 0.25 && top + composer.height < conversation.height * 0.85,
               "composer at " + top + " of " + conversation.height)
        verify(prompt.mapToItem(conversation, 0, 0).y < top)
        testSession.selectThread("a")
    }
    function test_titleMenuRenamesAndDeletes() {
        test.width = 1100
        testSession.selectThread("a")
        testDriver.history("a", 3)
        const conversation = findChild(panel, "chatConversation")
        tryCompare(conversation, "titleMenuShown", true)
        const button = findChild(conversation, "chatTitleMenu")
        verify(button.visible)
        compare(button.text, "First conversation")
        conversation.startTitleRename()
        const field = findChild(conversation, "chatTitleRename")
        verify(field.visible)
        verify(!button.visible)
        compare(field.text, "First conversation")
        keyClick(Qt.Key_Escape)
        tryCompare(conversation, "renamingTitle", false)
        verify(button.visible)
        const dialog = findChild(conversation, "chatTitleDeleteDialog")
        findChild(conversation, "chatTitleDeleteItem").triggered()
        tryCompare(dialog, "visible", true)
        compare(dialog.threadId, "a")
        compare(dialog.label, "First conversation")
        dialog.close()
        testSession.selectThread("b")
        tryCompare(conversation, "titleMenuShown", false)
        testSession.selectThread("a")
    }
    // useChatScrollAnchor.ts: a sent prompt is held near the top of the view
    // while the reply grows below it, and the jump button stays hidden.
    function test_sentPromptIsHeldNearTheTop() {
        test.width = 1100
        testSession.selectThread("a")
        testDriver.history("a", 30)
        const conversation = findChild(panel, "chatConversation")
        const view = findChild(panel, "chatMessages")
        tryCompare(view, "count", 30)
        conversation.followBottom = true
        view.positionViewAtEnd()
        wait(30)
        testDriver.userTurn("a", "anchored-prompt", "Where is my prompt?")
        tryCompare(conversation, "anchoringTurn", true)
        verify(conversation.tailHeight > 0)
        tryVerify(function() {
            const row = view.itemAtIndex(view.count - 1)
            if (!row) return false
            const top = row.mapToItem(view, 0, 0).y
            return top >= 0 && top < view.height * 0.25
        }, 2000)
        compare(findChild(conversation, "chatScrollToLatest").visible, false)
        testDriver.stream("a", "A short reply.", true)
        wait(50)
        const row = view.itemAtIndex(view.count - 2)
        verify(row !== null)
        verify(row.mapToItem(view, 0, 0).y < view.height * 0.25)
        conversation.releaseTurnAnchor()
        conversation.followBottom = true
        view.positionViewAtEnd()
    }
    // ScrollToBottomButton.tsx: scrolled up, a round arrow jumps to the end.
    function test_jumpToLatestFloatsOverTheMessages() {
        test.width = 1100
        testSession.selectThread("a")
        testDriver.history("a", 30)
        const conversation = findChild(panel, "chatConversation")
        const view = findChild(panel, "chatMessages")
        tryCompare(view, "count", 30)
        const composer = findChild(conversation, "chatComposer")
        const composerTop = composer.mapToItem(conversation, 0, 0).y
        view.positionViewAtBeginning()
        conversation.followBottom = false
        const jump = findChild(conversation, "chatScrollToLatest")
        tryCompare(jump, "visible", true)
        compare(composer.mapToItem(conversation, 0, 0).y, composerTop)
        mouseClick(jump)
        tryCompare(view, "atYEnd", true)
        compare(conversation.followBottom, true)
        compare(jump.visible, false)
    }
    // MessageView.tsx ToolCallRow: a glyph on the rail, the verb in sans,
    // the thing it acted on in mono, and the whole row folds details open.
    function test_toolCallsReadAsATimeline() {
        testDriver.replay("tool-calls")
        tryVerify(function() { return findText(panel, "Read notes.txt") !== null })
        const row = findText(panel, "Read notes.txt")
        compare(findChild(row, "toolRowLabel").text, "Read")
        const detail = findChild(row, "toolRowDetail")
        compare(detail.text, "notes.txt")
        compare(detail.role, Ui.Typography.MonoCaption)
        verify(findVisible(panel, "toolGlyph") !== null)
        compare(findText(panel, "Show details"), null)
        compare(row.open, false)
        compare(row.Accessible.expanded, false)
        mouseClick(row)
        tryCompare(row, "open", true)
        verify(findText(panel, "Arguments") !== null)
        const directory = testDriver.screenshotDirectory()
        if (directory) grabImage(panel).save(directory + "/tool-timeline.png")
    }
    // useChatScrollAnchor.ts free-scrolling: a reader who scrolled up keeps
    // their place while the reply streams, until they jump back.
    function test_streamingLeavesAScrolledUpReaderInPlace() {
        test.width = 1100
        testSession.selectThread("a")
        testDriver.history("a", 30)
        const conversation = findChild(panel, "chatConversation")
        const view = findChild(panel, "chatMessages")
        tryCompare(view, "count", 30)
        conversation.followBottom = true
        view.positionViewAtEnd()
        wait(30)
        // Wheel scrolling is movement too. A drag over the rows would select
        // their text instead. Scroll until the view is past the follow
        // threshold instead of a fixed number of steps.
        // On the Windows runner the wheel sometimes does not move the view.
        // The failure message records the view state to find the cause.
        const startY = view.contentY
        let lowestY = startY
        let movements = 0
        const countMovement = function() { ++movements }
        view.movementStarted.connect(countMovement)
        let steps = 0
        for (; steps < 60 && conversation.nearEnd; ++steps) {
            mouseWheel(view, view.width / 2, view.height / 2, 0, 120)
            wait(20)
            lowestY = Math.min(lowestY, view.contentY)
        }
        view.movementStarted.disconnect(countMovement)
        verify(!conversation.nearEnd, "wheel scrolling left the view near the end: "
               + wheelState(view, conversation, startY, lowestY, steps, movements))
        tryCompare(view, "moving", false)
        compare(conversation.followBottom, false)
        const jump = findChild(conversation, "chatScrollToLatest")
        tryCompare(jump, "visible", true)
        const before = view.contentY
        for (let i = 0; i < 20; ++i) {
            testDriver.stream("a", "More streamed text that grows the reply. ", false)
            wait(10)
        }
        wait(50)
        verify(Math.abs(view.contentY - before) < 1, "moved from " + before + " to " + view.contentY)
        compare(conversation.followBottom, false)
        testDriver.stream("a", "", true)
        mouseClick(jump)
        tryCompare(view, "atYEnd", true)
        compare(conversation.followBottom, true)
    }
    // A position set in code, such as a jump to a row, is the reader's
    // position too, so the next reflow keeps it.
    function test_codePositionSurvivesReflow() {
        test.width = 1100
        testSession.selectThread("a")
        testDriver.history("a", 60)
        const conversation = findChild(panel, "chatConversation")
        const view = findChild(panel, "chatMessages")
        tryCompare(view, "count", 60)
        conversation.followBottom = true
        view.positionViewAtEnd()
        wait(30)
        // The reader stops a little above the end, close enough that the
        // streaming reply stays instantiated.
        conversation.enterFreeScrolling()
        view.contentY = conversation.contentEnd - view.height - 400
        conversation.settleScroll()
        compare(conversation.followBottom, false)
        view.contentY -= view.height / 2
        const placed = view.contentY
        const heightBefore = view.contentHeight
        for (let i = 0; i < 20; ++i) {
            testDriver.stream("a", "More streamed text that grows the reply. ", false)
            wait(10)
        }
        verify(view.contentHeight > heightBefore, "the reply grew the content")
        wait(50)
        verify(Math.abs(view.contentY - placed) < 1, "moved from " + placed + " to " + view.contentY)
        testDriver.stream("a", "", true)
    }
    // Dragging the scroll bar hands the position to the reader too, and
    // letting go near the end follows new content again.
    function test_scrollBarDragStopsFollowing() {
        test.width = 1100
        testSession.selectThread("a")
        testDriver.history("a", 30)
        const conversation = findChild(panel, "chatConversation")
        const view = findChild(panel, "chatMessages")
        tryCompare(view, "count", 30)
        conversation.followBottom = true
        view.positionViewAtEnd()
        wait(30)
        const bar = findChild(conversation, "chatMessagesScrollBar")
        verify(bar !== null)
        mousePress(bar, bar.width / 2, bar.height - Ui.Metrics.xl)
        tryCompare(bar, "pressed", true)
        compare(conversation.followBottom, false)
        mouseRelease(bar, bar.width / 2, bar.height - Ui.Metrics.xl)
        tryCompare(bar, "pressed", false)
        // Released at the end: within the follow threshold again.
        view.positionViewAtEnd()
        conversation.settleScroll()
        compare(conversation.followBottom, true)
        view.positionViewAtBeginning()
        conversation.settleScroll()
        compare(conversation.followBottom, false)
        conversation.followBottom = true
        view.positionViewAtEnd()
    }
    function test_messagesHaveNoCopyButtons() {
        testDriver.codeHistory("a", "int value = 0;\n")
        tryVerify(function() { return findVisible(panel, "message_code") !== null })
        const message = findVisible(panel, "message_code")
        verify(message !== null)
        compare(findText(message, "Copy full text"), null)
        compare(findText(message, "Copy code 1"), null)
    }
    function test_narrowNavigationStartsInConversation() {
        test.width = 400
        wait(50)
        verify(findChild(panel, "chatInput") !== null)
        const chats = findText(panel, "Chats")
        verify(chats !== null)
        mouseClick(chats)
        wait(100)
        verify(findChild(panel, "chatThreads") !== null)
    }
}
