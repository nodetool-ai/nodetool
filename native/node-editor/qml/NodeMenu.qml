pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.NodeEditor

// The floating node menu (web components/node_menu/NodeMenu.tsx, NamespacePanel.tsx,
// TypeFilterChips.tsx, QuickActionTiles.tsx, SearchResultItem.tsx, NodeInfo.tsx):
// a draggable panel with search, provider & type filter chips, a grouped namespace
// sidebar with provider/namespace badges, elevated home tile cards, rich node rows
// and a live right-hand documentation & I/O inspector.
Rectangle {
    id: root
    EditorRoles { id: roles }
    required property NodeCatalog catalog
    required property PackSetup packSetup
    color: roles.node
    radius: Ui.Metrics.radiusOverlay
    border.width: Ui.Metrics.border
    border.color: roles.dockBorder
    clip: true

    property string query: ""
    // The selected namespace path, such as ["nodetool", "image"]. Empty shows the home tiles.
    property var selectedPath: []
    property var hovered: null
    // Provider quick filter: "", "local", or "api".
    property string providerFilter: ""
    // Exact input/output type filters ("", "image", "str", "audio", "video", "float", ...).
    property string inputTypeFilter: ""
    property string outputTypeFilter: ""

    readonly property string selectedPathString: selectedPath.join(".")
    readonly property bool searching: query.trim() !== ""
    readonly property bool hasTypeOrProviderFilter: providerFilter !== "" || inputTypeFilter !== "" || outputTypeFilter !== ""
    readonly property bool homeLayout: root.catalog.nodes.length > 0 && !searching && selectedPath.length === 0 && !hasTypeOrProviderFilter
    readonly property int activeExtraFilterCount: (inputTypeFilter !== "" ? 1 : 0) + (outputTypeFilter !== "" ? 1 : 0)

    function focusSearch() {
        search.forceActiveFocus(Qt.OtherFocusReason)
    }
    // NodeMenuStore.openNodeMenu starts each opening with an empty search at the home view.
    function reset() {
        search.text = ""
        query = ""
        selectedPath = []
        providerFilter = ""
        inputTypeFilter = ""
        outputTypeFilter = ""
        hovered = null
        highlighted = -1
    }
    function close() {
        root.catalog.closeMenu()
    }
    // NodeInfoPanel.tsx opens the menu at a node's namespace or searching one of its tags.
    function showPath(path, term) {
        search.text = term
        query = term
        providerFilter = ""
        inputTypeFilter = ""
        outputTypeFilter = ""
        selectedPath = Array.from(path)
    }
    function clearAllFilters() {
        providerFilter = ""
        inputTypeFilter = ""
        outputTypeFilter = ""
        highlighted = -1
    }

    // Nodes whose provider key is missing stay out unless the user shows them
    // (web hooks/useNodeProviderFilter.ts), as in the node library.
    readonly property bool keyFilterActive: root.packSetup.secretsLoaded
    readonly property bool showWithoutKey: root.packSetup.showNodesWithoutKey
    readonly property int missingKeyCount: {
        if (!keyFilterActive) {
            return 0
        }
        const configured = root.packSetup.configuredKeys
        let count = 0
        for (const node of root.catalog.nodes) {
            if (!!node.keyGate && !configured.includes(node.keyGate)) {
                ++count
            }
        }
        return count
    }
    readonly property var listedNodes: {
        const allNodes = root.catalog.nodes
        if (showWithoutKey || !keyFilterActive) {
            return allNodes
        }
        const configured = root.packSetup.configuredKeys
        const out = []
        for (const node of allNodes) {
            if (!(!!node.keyGate && !configured.includes(node.keyGate))) {
                out.push(node)
            }
        }
        return out
    }
    // Optional packs that are off hide their nodes. A search still finds them.
    readonly property var browsable: {
        const optionalCategories = root.packSetup.categories
        void optionalCategories
        const out = []
        for (const node of listedNodes) {
            if (root.packSetup.namespaceVisible(node.namespace)) {
                out.push(node)
            }
        }
        return out
    }

    function inPath(node, path) {
        const prefix = path.join(".")
        return prefix === "" || node.namespace === prefix || node.namespace.startsWith(prefix + ".")
    }
    function matchesTypeList(types, expected) {
        if (!expected) {
            return true
        }
        if (!types) {
            return false
        }
        for (const t of types) {
            if (t === expected) {
                return true
            }
            if (expected === "str" && t === "text") {
                return true
            }
            if (expected === "text" && t === "str") {
                return true
            }
            if (expected === "float" && t === "int") {
                return true
            }
        }
        return false
    }
    function matchesFilters(node) {
        if (providerFilter !== "") {
            const kind = node.providerKind || (node.provider && node.provider !== "local" ? "api" : "local")
            if (kind !== providerFilter) {
                return false
            }
        }
        if (inputTypeFilter !== "" && !matchesTypeList(node.inputTypes, inputTypeFilter)) {
            return false
        }
        if (outputTypeFilter !== "" && !matchesTypeList(node.outputTypes, outputTypeFilter)) {
            return false
        }
        return true
    }

    // Namespace display names & icon lookup (matching web NamespaceItem.tsx & NamespaceIcon.tsx).
    function formatNamespaceName(raw) {
        const key = (raw || "").toLowerCase()
        const known = {
            "nodetool": "NodeTool",
            "openai": "OpenAI",
            "anthropic": "Anthropic",
            "claude": "Claude",
            "claude_code": "Claude Code",
            "codex": "Codex",
            "gemini": "Gemini",
            "google": "Google",
            "vertex": "Vertex AI",
            "fal": "FAL",
            "kie": "Kie",
            "elevenlabs": "ElevenLabs",
            "huggingface": "Hugging Face",
            "replicate": "Replicate",
            "mistral": "Mistral",
            "ollama": "Ollama",
            "groq": "Groq",
            "deepseek": "DeepSeek",
            "xai": "xAI",
            "minimax": "MiniMax",
            "together": "Together",
            "apify": "Apify",
            "mlx": "MLX",
            "lib": "Library",
            "ai": "AI",
            "io": "I/O",
            "3d": "3D",
            "ocr": "OCR",
            "json": "JSON",
            "pdf": "PDF",
            "sql": "SQL",
            "http": "HTTP",
            "rss": "RSS",
            "svg": "SVG",
            "rag": "RAG"
        }
        if (known[key]) {
            return known[key]
        }
        const words = (raw || "").replace(/_/g, " ").split(" ")
        const out = []
        for (const w of words) {
            out.push(w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)
        }
        return out.join(" ")
    }
    function namespaceProviderLogo(raw) {
        const key = (raw || "").toLowerCase()
        const map = {
            "openai": "openai",
            "codex": "openai",
            "anthropic": "anthropic",
            "claude": "claude",
            "claude_code": "claude",
            "gemini": "gemini",
            "google": "google",
            "vertex": "vertexai",
            "fal": "fal",
            "replicate": "replicate",
            "mistral": "mistral",
            "elevenlabs": "elevenlabs",
            "huggingface": "huggingface",
            "ollama": "ollama",
            "groq": "groq",
            "deepseek": "deepseek",
            "xai": "xai",
            "together": "together",
            "minimax": "minimax",
            "tripo": "tripo",
            "hunyuan3d": "hunyuan"
        }
        return map[key] || ""
    }
    function namespaceMaterialIcon(raw) {
        const key = (raw || "").toLowerCase()
        const map = {
            "nodetool": "hub",
            "lib": "apps",
            "mlx": "memory",
            "search": "search",
            "transformers": "autoAwesome",
            "user": "star",
            "vector": "categoryOutlined",
            "messaging": "forum",
            "kie": "movie",
            "apify": "autoAwesome"
        }
        return map[key] || "apps"
    }
    function tileHintType(type) {
        const t = (type || "").toLowerCase()
        if (t.startsWith("nodetool.image.") || t === "nodetool.constant.image") return "image"
        if (t.startsWith("nodetool.video.") || t === "nodetool.constant.video" || t.startsWith("kie.")) return "video"
        if (t.startsWith("nodetool.audio.") || t === "nodetool.constant.audio") return "audio"
        if (t.startsWith("nodetool.agents.") || t.startsWith("nodetool.text.") || t === "nodetool.constant.string") return "str"
        if (t.startsWith("nodetool.code.")) return "code"
        if (t === "nodetool.constant.bool") return "bool"
        if (t === "nodetool.constant.float" || t === "nodetool.constant.integer") return "float"
        if (t === "nodetool.constant.date" || t === "nodetool.constant.datetime") return "date"
        if (t === "nodetool.constant.list") return "list"
        if (t === "nodetool.constant.dict" || t === "nodetool.constant.json") return "dict"
        if (t === "nodetool.constant.dataframe") return "dataframe"
        if (t === "nodetool.constant.document") return "document"
        if (t === "nodetool.constant.model3d") return "model_3d"
        return "any"
    }
    function tileMaterialIconOverride(type) {
        const t = (type || "").toLowerCase()
        if (t.startsWith("nodetool.code.")) return "code"
        if (t.startsWith("nodetool.agents.")) return "smartToy"
        if (t === "nodetool.constant.date" || t === "nodetool.constant.datetime") return "schedule"
        if (t === "nodetool.constant.model3d") return "viewInAr"
        if (t.startsWith("kie.")) return "movie"
        return ""
    }
    function tileProviderLogo(type) {
        const rootNs = (type || "").split(".")[0].toLowerCase()
        return namespaceProviderLogo(rootNs)
    }

    // The namespace tree as flat rows grouped into LOCAL and PROVIDERS (NamespacePanel.tsx).
    readonly property var namespaceRows: {
        const tree = {}
        for (const node of browsable) {
            if (!matchesFilters(node)) {
                continue
            }
            let level = tree
            const isLocal = (node.providerKind || (node.provider && node.provider !== "local" ? "api" : "local")) === "local"
            for (const part of node.namespace.split(".")) {
                if (!level[part]) {
                    level[part] = { children: {}, local: false, count: 0 }
                }
                level[part].local = level[part].local || isLocal
                level[part].count += 1
                level = level[part].children
            }
        }
        const matching = new Set()
        if (searching) {
            for (const node of searchMatches) {
                const parts = node.namespace.split(".")
                for (let i = 1; i <= parts.length; ++i) {
                    matching.add(parts.slice(0, i).join("."))
                }
            }
        }
        const rows = []
        const selected = selectedPath
        const visit = (level, path) => {
            const keys = Object.keys(level).sort((a, b) => a.localeCompare(b))
            for (const key of keys) {
                const full = path.concat([key])
                const fullString = full.join(".")
                const hasChildren = Object.keys(level[key].children).length > 0
                const open = selected.length >= full.length && selected[full.length - 1] === key
                    && full.every((part, index) => selected[index] === part)
                rows.push({
                    kind: "namespace",
                    name: key,
                    displayName: formatNamespaceName(key),
                    path: full,
                    pathString: fullString,
                    depth: path.length,
                    count: level[key].count,
                    local: level[key].local,
                    hasChildren: hasChildren,
                    expanded: open,
                    selected: fullString === root.selectedPathString,
                    highlighted: matching.has(fullString)
                })
                if (open && hasChildren) {
                    visit(level[key].children, full)
                }
            }
        }
        const localRoots = {}
        const providerRoots = {}
        let hasLocal = false
        let hasProviders = false
        for (const key of Object.keys(tree)) {
            if (tree[key].local) {
                localRoots[key] = tree[key]
                hasLocal = true
            } else {
                providerRoots[key] = tree[key]
                hasProviders = true
            }
        }
        if (hasLocal) {
            rows.push({ kind: "section", label: qsTr("LOCAL") })
            visit(localRoots, [])
        }
        if (hasProviders) {
            rows.push({ kind: "section", label: qsTr("PROVIDERS") })
            visit(providerRoots, [])
        }
        return rows
    }
    function selectPath(path) {
        // A second click on the selected namespace returns to its parent.
        selectedPath = path.join(".") === selectedPathString ? path.slice(0, -1) : path
        highlighted = -1
    }

    function buildFilterTypeOptions() {
        const seen = new Set()
        for (const node of listedNodes) {
            if (node.inputTypes) {
                for (const t of node.inputTypes) {
                    if (t) seen.add(t)
                }
            }
            if (node.outputTypes) {
                for (const t of node.outputTypes) {
                    if (t) seen.add(t)
                }
            }
        }
        const sorted = Array.from(seen).sort((a, b) => a.localeCompare(b))
        const opts = [{ value: "", label: qsTr("All types") }]
        for (const t of sorted) {
            opts.push({ value: t, label: t === "float" ? qsTr("number (float)") : t })
        }
        return opts
    }

    // The search order of the node library (utils/nodeSearch.ts rankSearchNodes),
    // ranked in src/graph/CatalogSearch.cpp. A search covers every listed node.
    readonly property var searchMatches: {
        if (!searching) {
            return []
        }
        void root.catalog.recent
        const pool = []
        for (const node of listedNodes) {
            if (matchesFilters(node)) {
                pool.push(node)
            }
        }
        const order = root.catalog.rank(pool, query)
        const ranked = []
        for (const index of order) {
            ranked.push(pool[index])
        }
        return ranked
    }
    readonly property var visibleNodes: {
        if (searching) {
            if (selectedPath.length === 0) {
                return searchMatches
            }
            const scoped = []
            for (const node of searchMatches) {
                if (inPath(node, selectedPath)) {
                    scoped.push(node)
                }
            }
            return scoped
        }
        if (selectedPath.length === 0 && !hasTypeOrProviderFilter) {
            return []
        }
        void root.catalog.recent
        const listed = []
        for (const node of browsable) {
            if (inPath(node, selectedPath) && matchesFilters(node)) {
                listed.push(node)
            }
        }
        const order = root.catalog.rank(listed, "")
        const ranked = []
        for (const index of order) {
            ranked.push(listed[index])
        }
        return ranked
    }

    // Active node shown in the right-hand NodeInfo inspector: hovered row, else
    // keyboard-highlighted row, else first visible row when browsing/searching.
    readonly property var inspectedNode: {
        if (homeLayout) {
            return null
        }
        if (hovered) {
            return hovered
        }
        if (highlighted >= 0 && highlighted < visibleNodes.length) {
            return visibleNodes[highlighted]
        }
        return visibleNodes.length > 0 ? visibleNodes[0] : null
    }

    // NamespaceList.tsx InfoBox buildContextMessage.
    readonly property string infoText: {
        if (homeLayout) {
            return qsTr("Click or drag a tile to add it to the canvas")
        }
        if (searching) {
            return selectedPathString !== ""
                ? qsTr("%1 results in %2 • %3 total match '%4'").arg(visibleNodes.length).arg(selectedPathString).arg(searchMatches.length).arg(query.trim())
                : qsTr("%1 results • Showing most relevant for '%2'").arg(visibleNodes.length).arg(query.trim())
        }
        if (selectedPathString !== "") {
            return qsTr("%1 nodes in %2").arg(visibleNodes.length).arg(selectedPathString)
        }
        return visibleNodes.length === 1 ? qsTr("1 matching node") : qsTr("%1 matching nodes").arg(visibleNodes.length)
    }

    // ui_primitives/HighlightText.tsx: each case-insensitive match of the whole
    // search text shows in the primary color at weight 600.
    function escapeMarkup(text) {
        return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    }
    function highlight(text) {
        const value = text || ""
        const needle = query.trim().toLowerCase()
        if (needle === "") {
            return escapeMarkup(value)
        }
        const lower = value.toLowerCase()
        const color = Ui.Theme.accentPrimary.toString()
        let out = ""
        let from = 0
        for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
            out += escapeMarkup(value.slice(from, at)) + "<font color=\"" + color + "\"><b>"
                + escapeMarkup(value.slice(at, at + needle.length)) + "</b></font>"
            from = at + needle.length
        }
        return out + escapeMarkup(value.slice(from))
    }

    // The row the arrow keys picked. Enter adds it (stores/NodeMenuStore.ts moveSelectionUp/Down).
    property int highlighted: -1
    onQueryChanged: highlighted = -1
    function moveHighlight(delta) {
        const count = homeLayout ? 0 : visibleNodes.length
        if (count === 0) {
            highlighted = -1
            return
        }
        if (delta > 0) {
            highlighted = highlighted < 0 ? 0 : (highlighted + 1) % count
        } else {
            highlighted = highlighted <= 0 ? count - 1 : highlighted - 1
        }
        hovered = null
        rows.positionViewAtIndex(highlighted, ListView.Contain)
    }
    function addHighlighted() {
        if (highlighted < 0 || highlighted >= visibleNodes.length || root.catalog.readOnly) {
            return false
        }
        root.catalog.add(visibleNodes[highlighted].type)
        return true
    }

    readonly property var quickActions: root.catalog.quickActions
    readonly property list<string> quickActionTypeList: {
        const types = []
        for (const section of quickActions) {
            for (const tile of section.tiles) {
                types.push(tile.type)
            }
        }
        return types
    }
    readonly property var nodeIndex: {
        const index = {}
        for (const node of root.catalog.nodes) {
            index[node.type] = node
        }
        return index
    }
    // Recent nodes that are not quick actions (RecentNodesTiles.tsx filteredRecentNodes).
    readonly property list<string> recentTiles: {
        const out = []
        for (const type of root.catalog.recent) {
            if (!quickActionTypeList.includes(type)) {
                out.push(type)
            }
        }
        return out
    }
    function tileLabel(type) {
        const node = nodeIndex[type]
        return node ? node.label : type.split(".").pop()
    }
    function sectionIcon(title) {
        if (title === "Favorites") return "star"
        if (title === "Recent nodes") return "recent"
        if (title === "AI nodes") return "autoAwesome"
        if (title === "Provider models") return "hub"
        if (title === "Constants") return "dataObject"
        return "apps"
    }

    // Inline filter pill button for Local / API and quick output types.
    component FilterPill: Basic.Button {
        id: pill
        property bool active: false
        property string typeIconName: ""
        property color typeIconColor: Ui.Theme.textSecondary
        property string labelText: ""
        implicitHeight: Ui.Metrics.compact
        implicitWidth: pillRow.implicitWidth + 2 * Ui.Metrics.md
        leftPadding: 0; rightPadding: 0; topPadding: 0; bottomPadding: 0
        focusPolicy: Qt.TabFocus
        Accessible.name: labelText
        HoverHandler { cursorShape: Qt.PointingHandCursor }
        background: Rectangle {
            radius: Ui.Metrics.radiusControl
            color: pill.active
                ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.20 : 0.12)
                : pill.hovered ? Ui.Theme.actionHover : "transparent"
            border.width: Ui.Metrics.border
            border.color: pill.active
                ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, 0.45)
                : pill.hovered ? roles.divider : "transparent"
        }
        contentItem: Item {
            RowLayout {
                id: pillRow
                anchors.centerIn: parent
                spacing: Ui.Metrics.xs
                TypeIcon {
                    visible: pill.typeIconName !== ""
                    name: pill.typeIconName
                    size: Ui.Metrics.iconXs
                    ink: pill.active ? Ui.Theme.accentPrimary : pill.typeIconColor
                }
                Ui.Text {
                    text: pill.labelText
                    role: Ui.Typography.SansCaption
                    weight: Font.Medium
                    tone: pill.active ? Ui.Text.Primary : (pill.hovered ? Ui.Text.Primary : Ui.Text.Secondary)
                    domainColor: pill.active ? Ui.Theme.accentPrimary : undefined
                    tight: true
                }
            }
        }
    }

    // Elevated card tile for Home quick-actions, favorites, and recent nodes
    // (QuickActionTiles.tsx, FavoritesTiles.tsx, RecentNodesTiles.tsx).
    component Tile: Basic.Button {
        id: tile
        required property string tileType
        required property string tileLabel
        property bool removable: false
        readonly property bool available: !!root.nodeIndex[tileType]
        readonly property string hintType: root.tileHintType(tileType)
        readonly property string providerLogo: root.tileProviderLogo(tileType)
        readonly property string materialOverride: root.tileMaterialIconOverride(tileType)
        readonly property string resolvedIcon: available ? root.nodeIndex[tileType].icon : TypeIcons.icon(hintType)
        readonly property color resolvedColor: available ? root.nodeIndex[tileType].color : TypeIcons.color(hintType)
        signal removed()

        implicitHeight: 74 * Ui.Theme.uiScale
        height: implicitHeight
        text: tileLabel
        enabled: available && !root.catalog.readOnly
        focusPolicy: Qt.TabFocus
        Accessible.name: tileLabel
        onClicked: root.catalog.add(tileType)
        onHoveredChanged: if (available) root.hovered = hovered ? root.nodeIndex[tileType] : null

        DragHandler {
            target: null
            onActiveChanged: if (active && tile.available) root.catalog.drag(tile.tileType)
        }
        HoverHandler {
            id: tileHover
            cursorShape: tile.enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
        }

        background: Rectangle {
            radius: Ui.Metrics.radiusCard
            color: !tile.enabled
                ? (roles.dark ? Qt.rgba(1, 1, 1, 0.02) : Qt.rgba(24 / 255, 24 / 255, 27 / 255, 0.025))
                : tile.down
                    ? Ui.Theme.actionPressed
                    : tile.hovered
                        ? Qt.tint(roles.node, Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.10 : 0.06))
                        : roles.node
            border.width: tile.visualFocus ? Ui.Metrics.focus : Ui.Metrics.border
            border.color: tile.visualFocus
                ? Ui.Theme.borderFocus
                : tile.hovered && tile.enabled
                    ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, 0.65)
                    : roles.divider
            Behavior on border.color { enabled: !Ui.Theme.reducedMotion; ColorAnimation { duration: Ui.Metrics.motionQuick } }
        }

        contentItem: Item {
            opacity: tile.enabled ? 1.0 : 0.50
            ColumnLayout {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.sm
                anchors.rightMargin: Ui.Metrics.sm
                anchors.topMargin: Ui.Metrics.sm
                anchors.bottomMargin: Ui.Metrics.xs
                spacing: Ui.Metrics.xs
                Rectangle {
                    Layout.alignment: Qt.AlignHCenter
                    Layout.preferredWidth: 30 * Ui.Theme.uiScale
                    Layout.preferredHeight: 30 * Ui.Theme.uiScale
                    radius: Ui.Metrics.radiusControl
                    color: tile.providerLogo !== ""
                        ? roles.recessed
                        : Qt.rgba(tile.resolvedColor.r, tile.resolvedColor.g, tile.resolvedColor.b, roles.dark ? 0.14 : 0.10)
                    border.width: Ui.Metrics.border
                    border.color: tile.providerLogo !== ""
                        ? roles.divider
                        : Qt.rgba(tile.resolvedColor.r, tile.resolvedColor.g, tile.resolvedColor.b, roles.dark ? 0.24 : 0.20)
                    Ui.ProviderIcon {
                        anchors.centerIn: parent
                        visible: tile.providerLogo !== ""
                        entry: tile.providerLogo
                        size: Ui.Metrics.iconMd
                    }
                    Ui.Icon {
                        anchors.centerIn: parent
                        visible: tile.providerLogo === "" && tile.materialOverride !== ""
                        name: tile.materialOverride !== "" ? tile.materialOverride : "apps"
                        size: Ui.Metrics.iconSm
                        domainColor: tile.resolvedColor
                    }
                    TypeIcon {
                        anchors.centerIn: parent
                        visible: tile.providerLogo === "" && tile.materialOverride === ""
                        name: tile.resolvedIcon
                        size: Ui.Metrics.iconSm
                        ink: tile.resolvedColor
                    }
                }
                Ui.Text {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    text: tile.tileLabel
                    role: Ui.Typography.SansCaption
                    weight: Font.Medium
                    tone: tile.enabled ? Ui.Text.Primary : Ui.Text.Disabled
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignTop
                    wrapMode: Text.WordWrap
                    maximumLineCount: 2
                    elide: Text.ElideRight
                    lineHeight: 1.2
                }
            }
            Ui.ToolbarIconButton {
                visible: tile.removable
                opacity: tileHover.hovered ? 1.0 : 0.65
                objectName: "catalog-favorite-remove-" + tile.tileType
                anchors.top: parent.top
                anchors.right: parent.right
                anchors.margins: Ui.Metrics.micro
                iconName: "close"
                iconSize: 12 * Ui.Theme.uiScale
                implicitWidth: 20 * Ui.Theme.uiScale
                implicitHeight: 20 * Ui.Theme.uiScale
                accessibleName: qsTr("Remove %1 from favorites").arg(tile.tileLabel)
                onClicked: tile.removed()
            }
        }
    }

    // A titled card-grid section on the Home view.
    component TileSection: ColumnLayout {
        id: section
        property string title: ""
        property var tiles: []
        property string tilePrefix: "catalog-tile-"
        property string clearName: ""
        property string clearLabel: ""
        property bool removable: false
        signal cleared()
        signal removed(string type)
        spacing: Ui.Metrics.sm
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs
            Ui.Icon {
                name: root.sectionIcon(section.title)
                size: Ui.Metrics.iconXs
                tone: Ui.Text.Secondary
            }
            Ui.Text {
                text: section.title
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }
            Rectangle {
                radius: Ui.Metrics.radiusPill
                color: roles.node
                border.width: Ui.Metrics.border
                border.color: roles.divider
                implicitWidth: sectionCountText.implicitWidth + Ui.Metrics.md
                implicitHeight: sectionCountText.implicitHeight + Ui.Metrics.micro
                Ui.Text {
                    id: sectionCountText
                    anchors.centerIn: parent
                    text: section.tiles.length
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }
            }
            Item { Layout.fillWidth: true }
            Ui.ToolbarIconButton {
                visible: section.clearName !== ""
                objectName: section.clearName
                iconName: "close"
                iconSize: Ui.Metrics.iconXs
                implicitWidth: Ui.Metrics.small
                implicitHeight: Ui.Metrics.small
                accessibleName: section.clearLabel
                onClicked: section.cleared()
            }
        }
        Flow {
            id: flow
            Layout.fillWidth: true
            Layout.preferredHeight: implicitHeight
            spacing: Ui.Metrics.sm
            readonly property int columns: Math.max(2, Math.floor((width + spacing) / (122 * Ui.Theme.uiScale + spacing)))
            Repeater {
                model: section.tiles
                delegate: Tile {
                    required property var modelData
                    objectName: section.tilePrefix + modelData.type
                    tileType: modelData.type
                    tileLabel: modelData.label
                    removable: section.removable
                    width: Math.floor((flow.width - (flow.columns - 1) * flow.spacing) / flow.columns)
                    onRemoved: section.removed(modelData.type)
                }
            }
        }
    }

    // Subtle 1px top specular highlight for floating overlay depth.
    Rectangle {
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: Ui.Metrics.border
        height: Ui.Metrics.border
        color: roles.dockHighlight
        z: 2
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.border
        spacing: 0

        // 1. Draggable header bar with subtle center grip pill (NodeMenu.tsx .draggable-header).
        Rectangle {
            objectName: "node-menu-header"
            Layout.fillWidth: true
            Layout.preferredHeight: 36 * Ui.Theme.uiScale
            color: roles.nodeHeader
            DragHandler {
                id: headerDrag
                target: null
                property point last
                onActiveChanged: if (active) last = centroid.scenePosition
                onCentroidChanged: {
                    if (!active) {
                        return
                    }
                    const point = centroid.scenePosition
                    root.catalog.moveMenu(point.x - last.x, point.y - last.y)
                }
            }
            HoverHandler { cursorShape: headerDrag.active ? Qt.ClosedHandCursor : Qt.OpenHandCursor }
            // Centered drag handle pill.
            Rectangle {
                anchors.centerIn: parent
                width: 36 * Ui.Theme.uiScale
                height: 3 * Ui.Theme.uiScale
                radius: Ui.Metrics.radiusPill
                color: headerDrag.active ? Ui.Theme.textSecondary : roles.divider
            }
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.sm
                spacing: Ui.Metrics.sm
                Ui.Text {
                    text: qsTr("Nodes")
                    role: Ui.Typography.SansLabel
                    weight: Font.DemiBold
                    tight: true
                }
                Rectangle {
                    radius: Ui.Metrics.radiusPill
                    color: roles.recessed
                    border.width: Ui.Metrics.border
                    border.color: roles.divider
                    implicitWidth: catalogCountText.implicitWidth + Ui.Metrics.md
                    implicitHeight: catalogCountText.implicitHeight + Ui.Metrics.xs
                    Ui.Text {
                        id: catalogCountText
                        objectName: "catalog-count"
                        anchors.centerIn: parent
                        text: root.homeLayout ? root.browsable.length : root.visibleNodes.length
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                }
                Item { Layout.fillWidth: true }
                Ui.ToolbarIconButton {
                    objectName: "node-menu-close"
                    iconName: "close"
                    iconSize: Ui.Metrics.iconXs
                    implicitWidth: Ui.Metrics.small
                    implicitHeight: Ui.Metrics.small
                    accessibleName: qsTr("Close the node menu")
                    onClicked: root.close()
                }
            }
        }

        // 2. Search + Provider + Output Type Filter Chips row (NodeMenu.tsx + TypeFilterChips.tsx).
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.standard + Ui.Metrics.md * 2
            color: roles.nodeHeader
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.lg
                anchors.topMargin: Ui.Metrics.xs
                anchors.bottomMargin: Ui.Metrics.sm
                spacing: Ui.Metrics.sm

                Ui.TextField {
                    id: search
                    objectName: "nodeSearch"
                    accessibleName: qsTr("Search nodes")
                    placeholderText: qsTr("Search nodes…")
                    density: Ui.EditorButton.Compact
                    Layout.preferredWidth: root.width >= 760 ? 248 * Ui.Theme.uiScale : Math.min(280 * Ui.Theme.uiScale, root.width - 2 * Ui.Metrics.lg)
                    Layout.fillWidth: root.width < 640
                    leftPadding: Ui.Metrics.xxl + Ui.Metrics.micro
                    rightPadding: search.text !== "" ? Ui.Metrics.xxl : Ui.Metrics.md
                    background: Rectangle {
                        color: roles.field
                        radius: Ui.Metrics.radiusControl
                        border.width: search.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
                        border.color: search.activeFocus ? Ui.Theme.borderFocus : roles.fieldBorder
                    }
                    onValuePreviewed: value => root.query = value
                    onValueCommitted: value => root.query = value
                    onEditCanceled: root.query = value
                    // Arrows pick a row, Enter adds it, Ctrl+Backspace clears, and Escape or
                    // Space in an empty search closes the menu (web components/search/SearchInput.tsx).
                    Keys.priority: Keys.BeforeItem
                    Keys.onPressed: event => {
                        if (event.key === Qt.Key_Down) {
                            root.moveHighlight(1)
                            event.accepted = true
                        } else if (event.key === Qt.Key_Up) {
                            root.moveHighlight(-1)
                            event.accepted = true
                        } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && root.highlighted >= 0) {
                            root.addHighlighted()
                            event.accepted = true
                        } else if ((event.key === Qt.Key_Backspace || event.key === Qt.Key_Delete) && (event.modifiers & Qt.ControlModifier)) {
                            search.text = ""
                            root.query = ""
                            event.accepted = true
                        } else if ((event.key === Qt.Key_Space && search.text === "") || event.key === Qt.Key_Escape) {
                            root.close()
                            event.accepted = true
                        }
                    }
                    TypeIcon {
                        x: Ui.Metrics.sm
                        anchors.verticalCenter: parent.verticalCenter
                        name: "search"
                        size: Ui.Metrics.iconSm
                        ink: search.activeFocus ? Ui.Theme.accentPrimary : Ui.Theme.textSecondary
                    }
                    Ui.ToolbarIconButton {
                        objectName: "node-menu-search-clear"
                        visible: search.text !== ""
                        anchors.right: parent.right
                        anchors.rightMargin: Ui.Metrics.micro
                        anchors.verticalCenter: parent.verticalCenter
                        iconName: "close"
                        iconSize: 12 * Ui.Theme.uiScale
                        implicitWidth: 22 * Ui.Theme.uiScale
                        implicitHeight: 22 * Ui.Theme.uiScale
                        accessibleName: qsTr("Clear search")
                        onClicked: {
                            search.text = ""
                            root.query = ""
                            search.forceActiveFocus()
                        }
                    }
                }

                Item { Layout.fillWidth: true; visible: root.width >= 640 }

                // Local / API provider quick chips.
                RowLayout {
                    visible: root.width >= 640
                    spacing: Ui.Metrics.micro
                    FilterPill {
                        objectName: "node-menu-filter-local"
                        labelText: qsTr("Local")
                        active: root.providerFilter === "local"
                        onClicked: root.providerFilter = root.providerFilter === "local" ? "" : "local"
                    }
                    FilterPill {
                        objectName: "node-menu-filter-api"
                        labelText: qsTr("API")
                        active: root.providerFilter === "api"
                        onClicked: root.providerFilter = root.providerFilter === "api" ? "" : "api"
                    }
                }

                Rectangle {
                    visible: root.width >= 820
                    Layout.preferredWidth: Ui.Metrics.border
                    Layout.preferredHeight: 16 * Ui.Theme.uiScale
                    color: roles.divider
                }

                // Output type quick filter chips (Image, Text, Audio, Video, Number).
                RowLayout {
                    visible: root.width >= 820
                    spacing: Ui.Metrics.micro
                    Ui.Text {
                        text: qsTr("OUTPUT")
                        role: Ui.Typography.SansCaption
                        weight: Font.DemiBold
                        tone: Ui.Text.Secondary
                        font.letterSpacing: 0.6
                        Layout.rightMargin: Ui.Metrics.xs
                        tight: true
                    }
                    FilterPill {
                        objectName: "node-menu-filter-type-image"
                        labelText: qsTr("Image")
                        typeIconName: "image"
                        typeIconColor: TypeIcons.color("image")
                        active: root.outputTypeFilter === "image"
                        onClicked: root.outputTypeFilter = root.outputTypeFilter === "image" ? "" : "image"
                    }
                    FilterPill {
                        objectName: "node-menu-filter-type-str"
                        labelText: qsTr("Text")
                        typeIconName: "quote"
                        typeIconColor: TypeIcons.color("str")
                        active: root.outputTypeFilter === "str"
                        onClicked: root.outputTypeFilter = root.outputTypeFilter === "str" ? "" : "str"
                    }
                    FilterPill {
                        objectName: "node-menu-filter-type-audio"
                        labelText: qsTr("Audio")
                        typeIconName: "equalizer"
                        typeIconColor: TypeIcons.color("audio")
                        active: root.outputTypeFilter === "audio"
                        onClicked: root.outputTypeFilter = root.outputTypeFilter === "audio" ? "" : "audio"
                    }
                    FilterPill {
                        objectName: "node-menu-filter-type-video"
                        labelText: qsTr("Video")
                        typeIconName: "movie"
                        typeIconColor: TypeIcons.color("video")
                        active: root.outputTypeFilter === "video"
                        onClicked: root.outputTypeFilter = root.outputTypeFilter === "video" ? "" : "video"
                    }
                    FilterPill {
                        objectName: "node-menu-filter-type-float"
                        labelText: qsTr("Number")
                        typeIconName: "number"
                        typeIconColor: TypeIcons.color("float")
                        active: root.outputTypeFilter === "float"
                        onClicked: root.outputTypeFilter = root.outputTypeFilter === "float" ? "" : "float"
                    }
                }

                Rectangle {
                    visible: root.width >= 640
                    Layout.preferredWidth: Ui.Metrics.border
                    Layout.preferredHeight: 16 * Ui.Theme.uiScale
                    color: roles.divider
                }

                // Advanced input/output type Filters button + Popover.
                Basic.Button {
                    id: filtersBtn
                    objectName: "node-menu-more-filters"
                    visible: root.width >= 640
                    implicitHeight: Ui.Metrics.compact
                    implicitWidth: filtersBtnRow.implicitWidth + 2 * Ui.Metrics.md
                    leftPadding: 0; rightPadding: 0; topPadding: 0; bottomPadding: 0
                    focusPolicy: Qt.TabFocus
                    Accessible.name: qsTr("Type filters")
                    onClicked: {
                        const opts = root.buildFilterTypeOptions()
                        inputTypeSelect.options = opts
                        outputTypeSelect.options = opts
                        filtersPopover.openAt(filtersBtn)
                    }
                    HoverHandler { cursorShape: Qt.PointingHandCursor }
                    background: Rectangle {
                        radius: Ui.Metrics.radiusControl
                        color: root.activeExtraFilterCount > 0
                            ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.18 : 0.10)
                            : filtersBtn.hovered ? Ui.Theme.actionHover : roles.microButton
                        border.width: Ui.Metrics.border
                        border.color: root.activeExtraFilterCount > 0
                            ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, 0.45)
                            : roles.divider
                    }
                    contentItem: Item {
                        RowLayout {
                            id: filtersBtnRow
                            anchors.centerIn: parent
                            spacing: Ui.Metrics.xs
                            Ui.Icon {
                                name: "filterList"
                                size: Ui.Metrics.iconXs
                                domainColor: root.activeExtraFilterCount > 0 ? Ui.Theme.accentPrimary : undefined
                                tone: Ui.Text.Secondary
                            }
                            Ui.Text {
                                text: root.activeExtraFilterCount > 0 ? qsTr("Filters (%1)").arg(root.activeExtraFilterCount) : qsTr("Filters")
                                role: Ui.Typography.SansCaption
                                weight: Font.Medium
                                tone: root.activeExtraFilterCount > 0 ? Ui.Text.Primary : Ui.Text.Secondary
                                domainColor: root.activeExtraFilterCount > 0 ? Ui.Theme.accentPrimary : undefined
                                tight: true
                            }
                        }
                    }
                    Ui.Popover {
                        id: filtersPopover
                        objectName: "node-menu-filters-popover"
                        popupType: Basic.Popup.Window
                        width: 280 * Ui.Theme.uiScale
                        ColumnLayout {
                            width: parent.width
                            spacing: Ui.Metrics.sm
                            RowLayout {
                                Layout.fillWidth: true
                                Ui.Text {
                                    Layout.fillWidth: true
                                    text: qsTr("Filter by port types")
                                    role: Ui.Typography.SansLabel
                                    weight: Font.DemiBold
                                    tight: true
                                }
                                Ui.EditorButton {
                                    visible: root.hasTypeOrProviderFilter
                                    variant: Ui.EditorButton.Flat
                                    density: Ui.EditorButton.Compact
                                    text: qsTr("Reset")
                                    onClicked: root.clearAllFilters()
                                }
                            }
                            Ui.Text {
                                Layout.fillWidth: true
                                text: qsTr("Show only nodes that accept or produce specific data types.")
                                role: Ui.Typography.SansCaption
                                tone: Ui.Text.Secondary
                                wrapMode: Text.WordWrap
                            }
                            Ui.Text {
                                text: qsTr("Input type")
                                role: Ui.Typography.SansCaption
                                weight: Font.Medium
                                tone: Ui.Text.Secondary
                                tight: true
                            }
                            Ui.Select {
                                id: inputTypeSelect
                                objectName: "node-menu-input-type-select"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                accessibleName: qsTr("Input type")
                                options: []
                                value: root.inputTypeFilter
                                onValueCommitted: val => { root.inputTypeFilter = String(val || "") }
                            }
                            Ui.Text {
                                text: qsTr("Output type")
                                role: Ui.Typography.SansCaption
                                weight: Font.Medium
                                tone: Ui.Text.Secondary
                                tight: true
                            }
                            Ui.Select {
                                id: outputTypeSelect
                                objectName: "node-menu-output-type-select"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                accessibleName: qsTr("Output type")
                                options: []
                                value: root.outputTypeFilter
                                onValueCommitted: val => { root.outputTypeFilter = String(val || "") }
                            }
                        }
                    }
                }
            }
        }

        Rectangle { Layout.fillWidth: true; Layout.preferredHeight: Ui.Metrics.border; color: roles.divider }

        // Optional missing-key notice strip (matching Catalog.qml & web MissingKeyNotice).
        Rectangle {
            objectName: "node-menu-missing-keys"
            visible: root.missingKeyCount > 0 && root.keyFilterActive
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.standard
            color: roles.recessed
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.md
                spacing: Ui.Metrics.sm
                Ui.Icon { name: "info"; size: Ui.Metrics.iconXs; tone: Ui.Text.Secondary }
                Ui.Text {
                    Layout.fillWidth: true
                    text: root.showWithoutKey
                        ? qsTr("Showing %1 provider nodes that need an API key").arg(root.missingKeyCount)
                        : qsTr("%1 provider nodes hidden (API key not configured)").arg(root.missingKeyCount)
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    elide: Text.ElideRight
                    tight: true
                }
                Ui.EditorButton {
                    variant: Ui.EditorButton.Flat
                    density: Ui.EditorButton.Compact
                    text: root.showWithoutKey ? qsTr("Hide them") : qsTr("Show them")
                    onClicked: root.packSetup.showNodesWithoutKey = !root.showWithoutKey
                }
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right; anchors.bottom: parent.bottom
                height: Ui.Metrics.border; color: roles.divider
            }
        }

        // 3. Main 3-column body: Namespace Sidebar | Home Cards or Node List | Node Info Inspector.
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            // Left Namespace Sidebar (NamespacePanel.tsx: ~212 px wide, recessed surface).
            Rectangle {
                Layout.preferredWidth: 212 * Ui.Theme.uiScale
                Layout.fillHeight: true
                visible: root.catalog.nodes.length > 0
                color: roles.recessed

                ColumnLayout {
                    anchors.fill: parent
                    spacing: 0

                    // Pinned Home / All Results row.
                    Ui.ListRow {
                        id: homeNavRow
                        objectName: "node-menu-home"
                        flat: true
                        Layout.fillWidth: true
                        Layout.leftMargin: Ui.Metrics.sm
                        Layout.rightMargin: Ui.Metrics.sm
                        Layout.topMargin: Ui.Metrics.sm
                        Layout.preferredHeight: 34 * Ui.Theme.uiScale
                        implicitHeight: 34 * Ui.Theme.uiScale
                        active: root.selectedPath.length === 0
                        text: root.searching ? qsTr("All results") : qsTr("Home")
                        onClicked: { root.selectedPath = []; root.highlighted = -1 }
                        Rectangle {
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            visible: homeNavRow.active
                            width: Ui.Metrics.micro
                            height: 16 * Ui.Theme.uiScale
                            radius: Ui.Metrics.radiusPill
                            color: Ui.Theme.accentPrimary
                        }
                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: Ui.Metrics.md
                            anchors.rightMargin: Ui.Metrics.sm
                            spacing: Ui.Metrics.sm
                            Rectangle {
                                Layout.preferredWidth: 24 * Ui.Theme.uiScale
                                Layout.preferredHeight: 24 * Ui.Theme.uiScale
                                radius: Ui.Metrics.radiusControl
                                color: homeNavRow.active
                                    ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.20 : 0.12)
                                    : roles.node
                                border.width: Ui.Metrics.border
                                border.color: homeNavRow.active
                                    ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, 0.45)
                                    : roles.divider
                                Ui.Icon {
                                    anchors.centerIn: parent
                                    name: root.searching ? "search" : "home"
                                    size: Ui.Metrics.iconXs
                                    tone: Ui.Text.Secondary
                                    domainColor: homeNavRow.active ? Ui.Theme.accentPrimary : undefined
                                }
                            }
                            Ui.Text {
                                Layout.fillWidth: true
                                text: root.searching ? qsTr("All results") : qsTr("Home")
                                role: Ui.Typography.SansLabel
                                weight: homeNavRow.active ? Font.DemiBold : Font.Medium
                                tone: homeNavRow.active ? Ui.Text.Primary : Ui.Text.Secondary
                                elide: Text.ElideRight
                                tight: true
                            }
                        }
                    }

                    // Virtualized grouped namespace tree.
                    ListView {
                        id: namespaces
                        objectName: "node-menu-namespaces"
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        Layout.topMargin: Ui.Metrics.xs
                        Layout.bottomMargin: Ui.Metrics.xs
                        clip: true
                        boundsBehavior: Flickable.StopAtBounds
                        Basic.ScrollBar.vertical: Ui.ScrollBar {}
                        model: root.namespaceRows
                        delegate: Item {
                            id: nsSlot
                            required property var modelData
                            readonly property bool isSection: modelData.kind === "section"
                            width: ListView.view.width
                            height: isSection ? 26 * Ui.Theme.uiScale : (modelData.depth === 0 ? 34 * Ui.Theme.uiScale : 28 * Ui.Theme.uiScale)

                            // Section eyebrow ("LOCAL", "PROVIDERS").
                            Ui.Text {
                                visible: nsSlot.isSection
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.bottom: parent.bottom
                                anchors.leftMargin: Ui.Metrics.lg
                                anchors.bottomMargin: Ui.Metrics.xs
                                text: nsSlot.isSection ? nsSlot.modelData.label : ""
                                role: Ui.Typography.SansCaption
                                weight: Font.DemiBold
                                tone: Ui.Text.Secondary
                                font.letterSpacing: 0.8
                                tight: true
                            }

                            // Interactive namespace row.
                            Ui.ListRow {
                                id: namespaceRow
                                visible: !nsSlot.isSection
                                flat: true
                                objectName: nsSlot.isSection ? "" : ("node-menu-namespace-" + nsSlot.modelData.pathString)
                                x: Ui.Metrics.sm
                                width: parent.width - Ui.Metrics.sm * 2
                                height: parent.height
                                implicitHeight: height
                                text: nsSlot.isSection ? "" : nsSlot.modelData.displayName
                                active: !nsSlot.isSection && nsSlot.modelData.selected
                                onClicked: if (!nsSlot.isSection) root.selectPath(nsSlot.modelData.path)

                                readonly property string logoKey: (!nsSlot.isSection && nsSlot.modelData.depth === 0) ? root.namespaceProviderLogo(nsSlot.modelData.name) : ""

                                Rectangle {
                                    anchors.left: parent.left
                                    anchors.verticalCenter: parent.verticalCenter
                                    visible: namespaceRow.active
                                    width: Ui.Metrics.micro
                                    height: 16 * Ui.Theme.uiScale
                                    radius: Ui.Metrics.radiusPill
                                    color: Ui.Theme.accentPrimary
                                }

                                // Subtle vertical tree guide for nested namespaces.
                                Rectangle {
                                    visible: !nsSlot.isSection && nsSlot.modelData.depth > 0
                                    x: Ui.Metrics.lg + (nsSlot.modelData.depth - 1) * Ui.Metrics.lg
                                    anchors.top: parent.top
                                    anchors.bottom: parent.bottom
                                    width: Ui.Metrics.border
                                    color: roles.divider
                                }

                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: nsSlot.isSection ? 0 : (nsSlot.modelData.depth === 0 ? Ui.Metrics.md : Ui.Metrics.lg + nsSlot.modelData.depth * Ui.Metrics.md)
                                    anchors.rightMargin: Ui.Metrics.sm
                                    spacing: Ui.Metrics.sm

                                    // 24x24 rounded icon badge for top-level namespaces (NamespaceIcon.tsx).
                                    Rectangle {
                                        visible: !nsSlot.isSection && nsSlot.modelData.depth === 0
                                        Layout.preferredWidth: 24 * Ui.Theme.uiScale
                                        Layout.preferredHeight: 24 * Ui.Theme.uiScale
                                        radius: Ui.Metrics.radiusControl
                                        color: namespaceRow.active
                                            ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.18 : 0.10)
                                            : roles.node
                                        border.width: Ui.Metrics.border
                                        border.color: namespaceRow.active
                                            ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, 0.40)
                                            : roles.divider
                                        Ui.ProviderIcon {
                                            anchors.centerIn: parent
                                            visible: namespaceRow.logoKey !== ""
                                            entry: namespaceRow.logoKey
                                            size: Ui.Metrics.iconXs
                                        }
                                        Ui.Icon {
                                            anchors.centerIn: parent
                                            visible: namespaceRow.logoKey === ""
                                            name: nsSlot.isSection ? "apps" : root.namespaceMaterialIcon(nsSlot.modelData.name)
                                            size: Ui.Metrics.iconXs
                                            tone: Ui.Text.Secondary
                                            domainColor: namespaceRow.active ? Ui.Theme.accentPrimary : undefined
                                        }
                                    }

                                    Ui.Text {
                                        Layout.fillWidth: true
                                        text: nsSlot.isSection ? "" : nsSlot.modelData.displayName
                                        role: Ui.Typography.SansLabel
                                        weight: !nsSlot.isSection && (nsSlot.modelData.selected || nsSlot.modelData.highlighted) ? Font.DemiBold : Font.Normal
                                        tone: !nsSlot.isSection && (nsSlot.modelData.selected || nsSlot.modelData.highlighted) ? Ui.Text.Primary : Ui.Text.Secondary
                                        domainColor: !nsSlot.isSection && nsSlot.modelData.highlighted ? Ui.Theme.accentPrimary : undefined
                                        elide: Text.ElideRight
                                        tight: true
                                    }

                                    Ui.Text {
                                        visible: !nsSlot.isSection && nsSlot.modelData.count > 0
                                        text: nsSlot.isSection ? "" : nsSlot.modelData.count
                                        role: Ui.Typography.MonoCaption
                                        tone: Ui.Text.Disabled
                                        tight: true
                                    }

                                    Ui.Icon {
                                        visible: !nsSlot.isSection && nsSlot.modelData.hasChildren
                                        name: !nsSlot.isSection && nsSlot.modelData.expanded ? "expandMore" : "navigateNext"
                                        size: Ui.Metrics.iconXs
                                        tone: Ui.Text.Secondary
                                    }
                                }
                            }
                        }
                    }

                    // Optional packs footer trigger inside sidebar (NamespacePanel.tsx).
                    OptionalPacksSection {
                        catalog: root.catalog
                        packSetup: root.packSetup
                        Layout.fillWidth: true
                        Layout.margins: Ui.Metrics.sm
                    }
                }
            }

            Rectangle { Layout.fillHeight: true; Layout.preferredWidth: Ui.Metrics.border; color: roles.divider; visible: root.catalog.nodes.length > 0 }

            // Center pane: Home card grid OR Search/Browse node list.
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                color: root.homeLayout ? roles.recessed : roles.node

                // Home View: Favorites, Recent, AI nodes, Provider models, Constants.
                Flickable {
                    id: home
                    objectName: "catalog-home"
                    visible: root.homeLayout
                    anchors.fill: parent
                    clip: true
                    contentWidth: width
                    contentHeight: homeColumn.implicitHeight + Ui.Metrics.xl * 2
                    boundsBehavior: Flickable.StopAtBounds
                    Basic.ScrollBar.vertical: Ui.ScrollBar {}
                    ColumnLayout {
                        id: homeColumn
                        x: Ui.Metrics.xl
                        y: Ui.Metrics.lg
                        width: home.width - Ui.Metrics.xl * 2
                        spacing: Ui.Metrics.xl
                        TileSection {
                            objectName: "catalog-favorites"
                            Layout.fillWidth: true
                            visible: root.catalog.favorites.length > 0
                            title: qsTr("Favorites")
                            tilePrefix: "catalog-favorite-tile-"
                            tiles: root.catalog.favorites.map(type => ({ type: type, label: root.tileLabel(type) }))
                            removable: true
                            clearName: "catalog-favorites-clear"
                            clearLabel: qsTr("Clear all favorites")
                            onCleared: root.catalog.clearFavorites()
                            onRemoved: type => root.catalog.toggleFavorite(type)
                        }
                        TileSection {
                            objectName: "catalog-recent"
                            Layout.fillWidth: true
                            visible: root.recentTiles.length > 0
                            title: qsTr("Recent nodes")
                            tilePrefix: "catalog-recent-tile-"
                            tiles: root.recentTiles.map(type => ({ type: type, label: root.tileLabel(type) }))
                            clearName: "catalog-recent-clear"
                            clearLabel: qsTr("Clear recent nodes")
                            onCleared: root.catalog.clearRecent()
                        }
                        Repeater {
                            model: root.quickActions
                            delegate: TileSection {
                                required property var modelData
                                Layout.fillWidth: true
                                title: qsTr(modelData.title)
                                tiles: modelData.tiles
                            }
                        }
                    }
                }

                // Search & Namespace Browse List.
                ListView {
                    id: rows
                    objectName: "catalog-rows"
                    visible: !root.homeLayout
                    anchors.fill: parent
                    topMargin: Ui.Metrics.sm
                    bottomMargin: Ui.Metrics.sm
                    spacing: Ui.Metrics.xs
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    Basic.ScrollBar.vertical: Ui.ScrollBar {}
                    model: root.visibleNodes
                    delegate: Ui.ListRow {
                        id: nodeRow
                        flat: true
                        required property var modelData
                        required property int index
                        active: index === root.highlighted
                        x: Ui.Metrics.md
                        width: ListView.view.width - Ui.Metrics.md * 2
                        // Search results show summary description; browse rows stay crisp and compact.
                        height: (root.searching ? 60 : 46) * Ui.Theme.uiScale
                        implicitHeight: height
                        text: modelData.label
                        enabled: !root.catalog.readOnly
                        objectName: "catalog-node-" + modelData.type
                        onClicked: root.catalog.add(modelData.type)
                        onHoveredChanged: if (hovered) root.hovered = modelData

                        readonly property bool isApi: (modelData.providerKind || (modelData.provider && modelData.provider !== "local" ? "api" : "local")) === "api"
                        readonly property string providerBadge: isApi ? (modelData.providerName || "API") : qsTr("Local")
                        readonly property string summaryText: modelData.summary !== undefined ? modelData.summary : (modelData.description || "").split("\n")[0]

                        DragHandler {
                            objectName: "catalog-drag-" + nodeRow.modelData.type
                            target: null
                            onActiveChanged: if (active) root.catalog.drag(nodeRow.modelData.type)
                        }
                        HoverHandler {
                            id: rowHover
                            cursorShape: nodeRow.enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                        }

                        // Single card-like background (avoids double-blending over ListRow default bg).
                        background: Rectangle {
                            radius: Ui.Metrics.radiusControl
                            color: nodeRow.down
                                ? Ui.Theme.actionPressed
                                : nodeRow.active
                                    ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.14 : 0.09)
                                    : rowHover.hovered ? Ui.Theme.actionHover : "transparent"
                            border.width: nodeRow.visualFocus ? Ui.Metrics.focus : Ui.Metrics.border
                            border.color: nodeRow.visualFocus
                                ? Ui.Theme.borderFocus
                                : nodeRow.active
                                    ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, 0.45)
                                    : rowHover.hovered ? roles.divider : "transparent"
                        }
                        Rectangle {
                            visible: nodeRow.active
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            width: Ui.Metrics.focus
                            height: parent.height - Ui.Metrics.md * 2
                            radius: Ui.Metrics.radiusPill
                            color: Ui.Theme.accentPrimary
                        }

                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: Ui.Metrics.md
                            anchors.rightMargin: Ui.Metrics.sm
                            spacing: Ui.Metrics.md

                            // 28x28 rounded tinted type icon badge.
                            Rectangle {
                                Layout.preferredWidth: 28 * Ui.Theme.uiScale
                                Layout.preferredHeight: 28 * Ui.Theme.uiScale
                                radius: Ui.Metrics.radiusControl
                                color: Qt.rgba(rowIcon.ink.r, rowIcon.ink.g, rowIcon.ink.b, roles.dark ? 0.12 : 0.09)
                                border.width: Ui.Metrics.border
                                border.color: Qt.rgba(rowIcon.ink.r, rowIcon.ink.g, rowIcon.ink.b, roles.dark ? 0.24 : 0.18)
                                TypeIcon {
                                    id: rowIcon
                                    anchors.centerIn: parent
                                    name: nodeRow.modelData.icon
                                    size: Ui.Metrics.iconSm
                                    ink: nodeRow.modelData.color
                                }
                            }

                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: Ui.Metrics.micro

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: Ui.Metrics.sm
                                    Ui.Text {
                                        objectName: "nativeButtonLabel"
                                        Layout.fillWidth: true
                                        textFormat: Text.StyledText
                                        text: root.highlight(nodeRow.modelData.label)
                                        role: Ui.Typography.SansLabel
                                        weight: Font.Medium
                                        elide: Text.ElideRight
                                        tight: true
                                    }
                                    // Provider pill (Local vs API provider name).
                                    Rectangle {
                                        radius: Ui.Metrics.radiusControl
                                        color: nodeRow.isApi
                                            ? Qt.rgba(Ui.Theme.accentPrimary.r, Ui.Theme.accentPrimary.g, Ui.Theme.accentPrimary.b, roles.dark ? 0.16 : 0.10)
                                            : (roles.dark ? Qt.rgba(1, 1, 1, 0.05) : Qt.rgba(24 / 255, 24 / 255, 27 / 255, 0.05))
                                        implicitWidth: providerText.implicitWidth + Ui.Metrics.sm * 2
                                        implicitHeight: providerText.implicitHeight + Ui.Metrics.micro * 2
                                        Ui.Text {
                                            id: providerText
                                            anchors.centerIn: parent
                                            text: nodeRow.providerBadge
                                            role: Ui.Typography.MonoCaption
                                            tone: Ui.Text.Secondary
                                            domainColor: nodeRow.isApi ? Ui.Theme.accentPrimary : undefined
                                            tight: true
                                        }
                                    }
                                    // Primary output type micro-pill.
                                    Rectangle {
                                        visible: !!(nodeRow.modelData.primaryOutputType || "")
                                        radius: Ui.Metrics.radiusControl
                                        color: roles.recessed
                                        border.width: Ui.Metrics.border
                                        border.color: roles.divider
                                        implicitWidth: outTypeRow.implicitWidth + Ui.Metrics.sm * 2
                                        implicitHeight: outTypeRow.implicitHeight + Ui.Metrics.micro * 2
                                        RowLayout {
                                            id: outTypeRow
                                            anchors.centerIn: parent
                                            spacing: Ui.Metrics.xs
                                            Rectangle {
                                                width: 6 * Ui.Theme.uiScale
                                                height: 6 * Ui.Theme.uiScale
                                                radius: Ui.Metrics.radiusPill
                                                color: nodeRow.modelData.color
                                            }
                                            Ui.Text {
                                                text: nodeRow.modelData.primaryOutputType || ""
                                                role: Ui.Typography.MonoCaption
                                                tone: Ui.Text.Secondary
                                                tight: true
                                            }
                                        }
                                    }
                                }

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: Ui.Metrics.xs
                                    Ui.Text {
                                        objectName: "node-menu-row-namespace"
                                        Layout.fillWidth: !root.searching
                                        textFormat: Text.StyledText
                                        text: root.highlight(nodeRow.modelData.namespace)
                                        role: Ui.Typography.MonoCaption
                                        tone: Ui.Text.Disabled
                                        elide: Text.ElideRight
                                        tight: true
                                    }
                                    Ui.Text {
                                        visible: root.searching && nodeRow.summaryText !== ""
                                        text: "·"
                                        role: Ui.Typography.SansCaption
                                        tone: Ui.Text.Disabled
                                        tight: true
                                    }
                                    Ui.Text {
                                        objectName: "node-menu-row-description"
                                        visible: root.searching
                                        Layout.fillWidth: true
                                        textFormat: Text.StyledText
                                        text: root.highlight(nodeRow.summaryText)
                                        role: Ui.Typography.SansCaption
                                        tone: Ui.Text.Secondary
                                        elide: Text.ElideRight
                                        maximumLineCount: 1
                                        tight: true
                                    }
                                }
                            }

                            // Favorite star: visible on hover or once favorited (NodeItem.tsx).
                            Ui.ToolbarIconButton {
                                id: star
                                objectName: "catalog-favorite-" + nodeRow.modelData.type
                                visible: rowHover.hovered || active
                                active: root.catalog.favorites.includes(nodeRow.modelData.type)
                                iconName: active ? "star" : "starBorder"
                                iconTone: active ? Ui.Text.Warning : Ui.Text.Secondary
                                iconSize: Ui.Metrics.iconSm
                                implicitWidth: Ui.Metrics.small
                                implicitHeight: Ui.Metrics.small
                                accessibleName: active ? qsTr("Remove from favorites") : qsTr("Add to favorites")
                                onClicked: root.catalog.toggleFavorite(nodeRow.modelData.type)
                            }
                        }
                    }

                    Ui.EmptyState {
                        objectName: "catalog-empty-state"
                        anchors.centerIn: parent
                        width: parent.width
                        maxTextWidth: width - Ui.Metrics.xl * 2
                        visible: rows.count === 0
                        title: root.catalog.nodes.length === 0 ? qsTr("No nodes loaded") : qsTr("No matching nodes")
                        message: root.catalog.nodes.length === 0
                            ? qsTr("Connect to a server to load nodes.")
                            : (root.hasTypeOrProviderFilter
                                ? qsTr("No nodes match the active filters. Try clearing filters or searching another term.")
                                : qsTr("Type to search, or pick another namespace."))
                    }
                }
            }

            // 4. Right-hand Rich Node Inspector Pane (NodeInfo.tsx parity + live preview during search).
            Rectangle { Layout.fillHeight: true; Layout.preferredWidth: Ui.Metrics.border; color: roles.divider; visible: infoPane.visible }
            Rectangle {
                id: infoPane
                visible: !root.homeLayout && !!root.inspectedNode && root.width >= 760
                Layout.preferredWidth: 296 * Ui.Theme.uiScale
                Layout.fillHeight: true
                color: roles.recessed

                readonly property string activeSummary: root.inspectedNode
                    ? (root.inspectedNode.summary !== undefined ? root.inspectedNode.summary : (root.inspectedNode.description || "").split("\n")[0])
                    : ""
                readonly property list<string> activeTags: root.inspectedNode && root.inspectedNode.tags ? root.inspectedNode.tags : []
                readonly property list<string> activeUseCases: root.inspectedNode && root.inspectedNode.useCases ? root.inspectedNode.useCases : []
                readonly property int activeInputCount: root.inspectedNode && root.inspectedNode.inputs ? root.inspectedNode.inputs.length : 0
                readonly property int activeOutputCount: root.inspectedNode && root.inspectedNode.outputs ? root.inspectedNode.outputs.length : 0

                Flickable {
                    id: info
                    objectName: "node-menu-info"
                    anchors.fill: parent
                    clip: true
                    contentWidth: width
                    contentHeight: infoColumn.implicitHeight + 2 * Ui.Metrics.lg
                    boundsBehavior: Flickable.StopAtBounds
                    Basic.ScrollBar.vertical: Ui.ScrollBar {}

                    ColumnLayout {
                        id: infoColumn
                        x: Ui.Metrics.lg
                        y: Ui.Metrics.lg
                        width: info.width - 2 * Ui.Metrics.lg
                        spacing: Ui.Metrics.md

                        // Node identity header.
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.sm
                            Rectangle {
                                Layout.preferredWidth: 32 * Ui.Theme.uiScale
                                Layout.preferredHeight: 32 * Ui.Theme.uiScale
                                Layout.alignment: Qt.AlignTop
                                radius: Ui.Metrics.radiusControl
                                color: root.inspectedNode
                                    ? Qt.rgba(infoIcon.ink.r, infoIcon.ink.g, infoIcon.ink.b, roles.dark ? 0.14 : 0.10)
                                    : roles.node
                                border.width: Ui.Metrics.border
                                border.color: root.inspectedNode
                                    ? Qt.rgba(infoIcon.ink.r, infoIcon.ink.g, infoIcon.ink.b, roles.dark ? 0.28 : 0.22)
                                    : roles.divider
                                TypeIcon {
                                    id: infoIcon
                                    anchors.centerIn: parent
                                    name: root.inspectedNode ? root.inspectedNode.icon : "help"
                                    size: Ui.Metrics.iconMd
                                    ink: root.inspectedNode ? root.inspectedNode.color : Ui.Theme.textSecondary
                                }
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: Ui.Metrics.micro
                                Ui.Text {
                                    Layout.fillWidth: true
                                    text: root.inspectedNode ? root.inspectedNode.label : ""
                                    role: Ui.Typography.SansLabel
                                    weight: Font.DemiBold
                                    wrapMode: Text.WordWrap
                                    tight: true
                                }
                                Ui.Text {
                                    Layout.fillWidth: true
                                    text: root.inspectedNode ? root.inspectedNode.namespace : ""
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Secondary
                                    wrapMode: Text.WrapAnywhere
                                    tight: true
                                }
                            }
                        }

                        // Clean parsed summary description.
                        Ui.Text {
                            objectName: "node-menu-info-description"
                            visible: text !== ""
                            Layout.fillWidth: true
                            text: infoPane.activeSummary
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            wrapMode: Text.WordWrap
                            lineHeight: 1.4
                        }

                        // Clickable uppercase tag pills (clicking filters search, matching NodeInfo.tsx).
                        Flow {
                            visible: infoPane.activeTags.length > 0
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs
                            Repeater {
                                model: infoPane.activeTags
                                delegate: Basic.Button {
                                    id: tagBtn
                                    required property string modelData
                                    objectName: "node-menu-info-tag-" + modelData
                                    implicitWidth: tagText.implicitWidth + Ui.Metrics.sm * 2
                                    implicitHeight: tagText.implicitHeight + Ui.Metrics.xs * 2
                                    leftPadding: 0; rightPadding: 0; topPadding: 0; bottomPadding: 0
                                    focusPolicy: Qt.TabFocus
                                    onClicked: {
                                        search.text = modelData
                                        root.query = modelData
                                        search.forceActiveFocus()
                                    }
                                    HoverHandler { cursorShape: Qt.PointingHandCursor }
                                    background: Rectangle {
                                        radius: Ui.Metrics.radiusControl
                                        color: tagBtn.hovered ? Ui.Theme.actionHover : roles.node
                                        border.width: Ui.Metrics.border
                                        border.color: tagBtn.hovered ? Ui.Theme.accentPrimary : roles.divider
                                    }
                                    contentItem: Item {
                                        Ui.Text {
                                            id: tagText
                                            anchors.centerIn: parent
                                            text: tagBtn.modelData.toUpperCase()
                                            role: Ui.Typography.MonoCaption
                                            tone: tagBtn.hovered ? Ui.Text.Primary : Ui.Text.Secondary
                                            tight: true
                                        }
                                    }
                                }
                            }
                        }

                        // Bulleted Use Cases (NodeInfo.tsx).
                        ColumnLayout {
                            visible: infoPane.activeUseCases.length > 0
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs
                            Ui.Text {
                                text: qsTr("USE CASES")
                                role: Ui.Typography.SansCaption
                                weight: Font.DemiBold
                                tone: Ui.Text.Secondary
                                font.letterSpacing: 0.6
                                tight: true
                            }
                            Repeater {
                                model: infoPane.activeUseCases
                                delegate: Ui.Text {
                                    required property string modelData
                                    Layout.fillWidth: true
                                    text: "•  " + modelData
                                    role: Ui.Typography.SansCaption
                                    tone: Ui.Text.Secondary
                                    wrapMode: Text.WordWrap
                                    lineHeight: 1.35
                                }
                            }
                        }

                        Rectangle {
                            visible: infoPane.activeInputCount > 0 || infoPane.activeOutputCount > 0
                            Layout.fillWidth: true
                            Layout.preferredHeight: Ui.Metrics.border
                            color: roles.divider
                        }

                        // Inputs table with color-coded type badges (NodeInfo.tsx .inputs-outputs).
                        ColumnLayout {
                            objectName: "node-menu-info-inputs"
                            visible: infoPane.activeInputCount > 0
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.micro
                            RowLayout {
                                Layout.fillWidth: true
                                Layout.bottomMargin: Ui.Metrics.micro
                                Ui.Text {
                                    Layout.fillWidth: true
                                    text: qsTr("INPUTS")
                                    role: Ui.Typography.SansCaption
                                    weight: Font.DemiBold
                                    tone: Ui.Text.Secondary
                                    font.letterSpacing: 0.6
                                    tight: true
                                }
                                Ui.Text {
                                    text: infoPane.activeInputCount
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Disabled
                                    tight: true
                                }
                            }
                            Repeater {
                                model: root.inspectedNode && root.inspectedNode.inputs ? root.inspectedNode.inputs : []
                                delegate: Rectangle {
                                    id: inRow
                                    required property var modelData
                                    required property int index
                                    Layout.fillWidth: true
                                    implicitHeight: 24 * Ui.Theme.uiScale
                                    radius: Ui.Metrics.xs
                                    color: index % 2 === 0 ? roles.node : "transparent"
                                    RowLayout {
                                        anchors.fill: parent
                                        anchors.leftMargin: Ui.Metrics.sm
                                        anchors.rightMargin: Ui.Metrics.xs
                                        spacing: Ui.Metrics.sm
                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: inRow.modelData.name
                                            role: Ui.Typography.SansCaption
                                            tone: Ui.Text.Primary
                                            elide: Text.ElideRight
                                            tight: true
                                        }
                                        Rectangle {
                                            radius: Ui.Metrics.xs
                                            color: Qt.rgba(inRow.modelData.color.r, inRow.modelData.color.g, inRow.modelData.color.b, roles.dark ? 0.14 : 0.10)
                                            implicitWidth: inTypeText.implicitWidth + Ui.Metrics.md + 4 * Ui.Theme.uiScale
                                            implicitHeight: 18 * Ui.Theme.uiScale
                                            Ui.Text {
                                                id: inTypeText
                                                anchors.verticalCenter: parent.verticalCenter
                                                anchors.left: parent.left
                                                anchors.leftMargin: Ui.Metrics.xs
                                                text: inRow.modelData.type
                                                role: Ui.Typography.MonoCaption
                                                tone: Ui.Text.Secondary
                                                tight: true
                                            }
                                            Rectangle {
                                                anchors.right: parent.right
                                                anchors.top: parent.top
                                                anchors.bottom: parent.bottom
                                                width: 3 * Ui.Theme.uiScale
                                                radius: Ui.Metrics.micro
                                                color: inRow.modelData.color
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Outputs table with color-coded type badges (NodeInfo.tsx .inputs-outputs).
                        ColumnLayout {
                            objectName: "node-menu-info-outputs"
                            visible: infoPane.activeOutputCount > 0
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.micro
                            RowLayout {
                                Layout.fillWidth: true
                                Layout.bottomMargin: Ui.Metrics.micro
                                Ui.Text {
                                    Layout.fillWidth: true
                                    text: qsTr("OUTPUTS")
                                    role: Ui.Typography.SansCaption
                                    weight: Font.DemiBold
                                    tone: Ui.Text.Secondary
                                    font.letterSpacing: 0.6
                                    tight: true
                                }
                                Ui.Text {
                                    text: infoPane.activeOutputCount
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Disabled
                                    tight: true
                                }
                            }
                            Repeater {
                                model: root.inspectedNode && root.inspectedNode.outputs ? root.inspectedNode.outputs : []
                                delegate: Rectangle {
                                    id: outRow
                                    required property var modelData
                                    required property int index
                                    Layout.fillWidth: true
                                    implicitHeight: 24 * Ui.Theme.uiScale
                                    radius: Ui.Metrics.xs
                                    color: index % 2 === 0 ? roles.node : "transparent"
                                    RowLayout {
                                        anchors.fill: parent
                                        anchors.leftMargin: Ui.Metrics.sm
                                        anchors.rightMargin: Ui.Metrics.xs
                                        spacing: Ui.Metrics.sm
                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: outRow.modelData.name
                                            role: Ui.Typography.SansCaption
                                            tone: Ui.Text.Primary
                                            elide: Text.ElideRight
                                            tight: true
                                        }
                                        Rectangle {
                                            radius: Ui.Metrics.xs
                                            color: Qt.rgba(outRow.modelData.color.r, outRow.modelData.color.g, outRow.modelData.color.b, roles.dark ? 0.14 : 0.10)
                                            implicitWidth: outTypeText.implicitWidth + Ui.Metrics.md + 4 * Ui.Theme.uiScale
                                            implicitHeight: 18 * Ui.Theme.uiScale
                                            Ui.Text {
                                                id: outTypeText
                                                anchors.verticalCenter: parent.verticalCenter
                                                anchors.left: parent.left
                                                anchors.leftMargin: Ui.Metrics.xs
                                                text: outRow.modelData.type
                                                role: Ui.Typography.MonoCaption
                                                tone: Ui.Text.Secondary
                                                tight: true
                                            }
                                            Rectangle {
                                                anchors.right: parent.right
                                                anchors.top: parent.top
                                                anchors.bottom: parent.bottom
                                                width: 3 * Ui.Theme.uiScale
                                                radius: Ui.Metrics.micro
                                                color: outRow.modelData.color
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 5. Bottom Status & Keyboard Shortcut Legend Bar.
        Rectangle { Layout.fillWidth: true; Layout.preferredHeight: Ui.Metrics.border; color: roles.divider }
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 30 * Ui.Theme.uiScale
            color: roles.chrome
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.lg
                anchors.rightMargin: Ui.Metrics.lg
                spacing: Ui.Metrics.md
                Ui.Text {
                    id: infoLine
                    objectName: "node-menu-info-box"
                    Layout.fillWidth: true
                    elide: Text.ElideRight
                    text: root.infoText
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }
                RowLayout {
                    visible: root.width >= 600
                    spacing: Ui.Metrics.md
                    RowLayout {
                        spacing: Ui.Metrics.xs
                        Rectangle {
                            radius: Ui.Metrics.xs
                            color: roles.node
                            border.width: Ui.Metrics.border
                            border.color: roles.divider
                            implicitWidth: kbdNav.implicitWidth + Ui.Metrics.sm
                            implicitHeight: 18 * Ui.Theme.uiScale
                            Ui.Text { id: kbdNav; anchors.centerIn: parent; text: "↑↓"; role: Ui.Typography.MonoCaption; tone: Ui.Text.Secondary; tight: true }
                        }
                        Ui.Text { text: qsTr("Navigate"); role: Ui.Typography.SansCaption; tone: Ui.Text.Disabled; tight: true }
                    }
                    RowLayout {
                        spacing: Ui.Metrics.xs
                        Rectangle {
                            radius: Ui.Metrics.xs
                            color: roles.node
                            border.width: Ui.Metrics.border
                            border.color: roles.divider
                            implicitWidth: kbdAdd.implicitWidth + Ui.Metrics.sm
                            implicitHeight: 18 * Ui.Theme.uiScale
                            Ui.Text { id: kbdAdd; anchors.centerIn: parent; text: "↵"; role: Ui.Typography.MonoCaption; tone: Ui.Text.Secondary; tight: true }
                        }
                        Ui.Text { text: qsTr("Add"); role: Ui.Typography.SansCaption; tone: Ui.Text.Disabled; tight: true }
                    }
                    RowLayout {
                        spacing: Ui.Metrics.xs
                        Rectangle {
                            radius: Ui.Metrics.xs
                            color: roles.node
                            border.width: Ui.Metrics.border
                            border.color: roles.divider
                            implicitWidth: kbdEsc.implicitWidth + Ui.Metrics.sm
                            implicitHeight: 18 * Ui.Theme.uiScale
                            Ui.Text { id: kbdEsc; anchors.centerIn: parent; text: "Esc"; role: Ui.Typography.MonoCaption; tone: Ui.Text.Secondary; tight: true }
                        }
                        Ui.Text { text: qsTr("Close"); role: Ui.Typography.SansCaption; tone: Ui.Text.Disabled; tight: true }
                    }
                }
            }
        }
    }
}
