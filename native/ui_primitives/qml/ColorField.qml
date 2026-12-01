pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

FocusScope {
    id: root
    property string value: "#ffffff"
    property bool allowAlpha: false
    property bool readOnly: false
    property int density: Ui.EditorButton.Standard
    property string accessibleName: "Color"
    readonly property bool editing: root._popoverEditing || hexField.editing

    property bool _popoverEditing: false
    property bool _popoverCanceled: false
    property bool _inEmit: false
    property string _baselineValue: "#ffffff"
    property string _draftValue: "#ffffff"
    property string _hexBaseline: "#ffffff"
    property int _red: 255
    property int _green: 255
    property int _blue: 255
    property int _alpha: 255
    property bool _syncingChannels: false

    readonly property list<string> paletteColors: [
        "#ffffff", "#d4d4d8", "#71717a", "#18181b",
        "#ef4444", "#f97316", "#eab308", "#22c55e",
        "#06b6d4", "#3b82f6", "#6366f1", "#a855f7",
        "#ec4899", "#f43f5e", "#14b8a6", "#000000"
    ]

    readonly property string _displayHex: root._popoverEditing
        ? root._draftValue
        : (hexField.editing && root._isValidHex(hexField.text) ? root._normalizeHex(hexField.text) : root.value)
    readonly property color previewColor: root._hexToColor(root._displayHex)

    signal editStarted()
    signal valuePreviewed(string value)
    signal valueCommitted(string value)
    signal editCanceled()

    implicitWidth: Math.max(Ui.Metrics.small + Ui.Metrics.xs + Ui.Metrics.xxxl * 3, row.implicitWidth)
    implicitHeight: Math.max(
        density === Ui.EditorButton.Compact ? Ui.Metrics.compact
            : density === Ui.EditorButton.Comfortable ? Ui.Metrics.comfortable
            : Ui.Metrics.standard,
        hexField.implicitHeight
    )

    function _isValidHex(raw) {
        const trimmed = raw.trim()
        if (root.allowAlpha) {
            return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)
        }
        return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)
    }

    function _isAnyValidHex(raw) {
        const trimmed = raw.trim()
        return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)
    }

    function _normalizeHex(raw) {
        const trimmed = raw.trim()
        if (!root._isValidHex(trimmed)) return ""
        let hex = trimmed.substring(1).toLowerCase()
        if (hex.length === 3 || hex.length === 4) {
            let expanded = ""
            for (let i = 0; i < hex.length; ++i) {
                const ch = hex.charAt(i)
                expanded += ch + ch
            }
            hex = expanded
        }
        return "#" + hex
    }

    function _hexToColor(raw) {
        const trimmed = raw.trim()
        if (!root._isAnyValidHex(trimmed)) return Qt.rgba(0, 0, 0, 0)
        let hex = trimmed.substring(1)
        if (hex.length === 3 || hex.length === 4) {
            let expanded = ""
            for (let i = 0; i < hex.length; ++i) {
                const ch = hex.charAt(i)
                expanded += ch + ch
            }
            hex = expanded
        }
        const r = parseInt(hex.substring(0, 2), 16) / 255
        const g = parseInt(hex.substring(2, 4), 16) / 255
        const b = parseInt(hex.substring(4, 6), 16) / 255
        const a = hex.length === 8 ? parseInt(hex.substring(6, 8), 16) / 255 : 1
        return Qt.rgba(r, g, b, a)
    }

    function _channelHex(channel) {
        const clamped = Math.max(0, Math.min(255, Math.round(channel)))
        const out = clamped.toString(16)
        return out.length < 2 ? "0" + out : out
    }

    function _formatChannels(r, g, b, a) {
        const rgb = "#" + root._channelHex(r) + root._channelHex(g) + root._channelHex(b)
        if (root.allowAlpha && a < 255) {
            return rgb + root._channelHex(a)
        }
        return rgb
    }

    function _syncChannelsFromHex(raw) {
        const c = root._hexToColor(raw)
        root._syncingChannels = true
        root._red = Math.round(c.r * 255)
        root._green = Math.round(c.g * 255)
        root._blue = Math.round(c.b * 255)
        root._alpha = Math.round(c.a * 255)
        root._syncingChannels = false
    }

    function _emitPreview(nextHex) {
        root._inEmit = true
        root.valuePreviewed(nextHex)
        root._inEmit = false
    }

    function _beginPopoverEdit() {
        if (!root._popoverEditing) {
            root._popoverEditing = true
            root._inEmit = true
            root.editStarted()
            root._inEmit = false
        }
    }

    function _openPopover() {
        if (!root.enabled || root.readOnly) return
        if (popover.visible) {
            root._commitPopover()
            return
        }
        if (hexField.editing) {
            if (hexField.valid) hexField.finishEdit()
            else hexField.cancelEdit()
        }
        root._popoverCanceled = false
        root._popoverEditing = false
        root._baselineValue = root.value
        root._draftValue = root._isValidHex(root.value) ? root._normalizeHex(root.value) : root.value
        root._syncChannelsFromHex(root._draftValue)
        popover.openAt(swatchTrigger)
    }

    function _selectSwatch(hexStr) {
        if (!root.enabled || root.readOnly) return
        const normalized = root._normalizeHex(hexStr)
        if (normalized === "") return
        root._beginPopoverEdit()
        root._draftValue = normalized
        root._syncChannelsFromHex(normalized)
        root._emitPreview(normalized)
    }

    function _updateChannel(channelIndex, channelValue) {
        if (root._syncingChannels || !root.enabled || root.readOnly) return
        const clamped = Math.max(0, Math.min(255, Math.round(channelValue)))
        root._beginPopoverEdit()
        root._syncingChannels = true
        if (channelIndex === 0) root._red = clamped
        else if (channelIndex === 1) root._green = clamped
        else if (channelIndex === 2) root._blue = clamped
        else if (channelIndex === 3) root._alpha = clamped
        root._syncingChannels = false
        const nextHex = root._formatChannels(root._red, root._green, root._blue, root._alpha)
        if (nextHex !== root._draftValue) {
            root._draftValue = nextHex
            root._emitPreview(nextHex)
        }
    }

    function _commitPopover() {
        const wasEditing = root._popoverEditing
        const finalValue = root._draftValue
        const baseline = root._baselineValue
        root._popoverEditing = false
        root._popoverCanceled = false
        if (popover.visible) popover.close()
        if (!wasEditing) return
        if (finalValue !== baseline) {
            root._inEmit = true
            root.valueCommitted(finalValue)
            root._inEmit = false
        } else {
            root._inEmit = true
            root.editCanceled()
            root._inEmit = false
        }
        root._draftValue = root.value
        root._syncChannelsFromHex(root.value)
        hexField.text = root.value
    }

    function _cancelPopover() {
        const wasEditing = root._popoverEditing
        root._popoverCanceled = true
        root._popoverEditing = false
        root._draftValue = root._baselineValue
        root._syncChannelsFromHex(root._baselineValue)
        hexField.text = root.value
        if (popover.visible) popover.close()
        if (wasEditing) {
            root._inEmit = true
            root.editCanceled()
            root._inEmit = false
        }
    }

    function cancelEdit() {
        if (popover.visible || root._popoverEditing) {
            root._cancelPopover()
        }
        if (hexField.editing) {
            hexField.cancelEdit()
        }
    }

    Component.onCompleted: {
        root._draftValue = root.value
        root._baselineValue = root.value
        root._syncChannelsFromHex(root.value)
    }

    onValueChanged: {
        if (root._inEmit) return
        if (popover.visible || root._popoverEditing) {
            const wasEditing = root._popoverEditing
            root._popoverCanceled = true
            root._popoverEditing = false
            popover.close()
            if (wasEditing) {
                root._inEmit = true
                root.editCanceled()
                root._inEmit = false
            }
        }
        if (hexField.editing) {
            hexField.cancelEdit()
        }
        root._baselineValue = root.value
        root._draftValue = root.value
        root._syncChannelsFromHex(root.value)
        hexField.text = root.value
    }

    onEnabledChanged: if (!enabled) root.cancelEdit()
    onReadOnlyChanged: if (readOnly) root.cancelEdit()

    RowLayout {
        id: row
        anchors.fill: parent
        spacing: Ui.Metrics.xs

        Item {
            id: swatchTrigger
            objectName: "colorSwatchTrigger"
            Layout.preferredWidth: Ui.Metrics.small
            Layout.preferredHeight: Ui.Metrics.small
            Layout.alignment: Qt.AlignVCenter
            activeFocusOnTab: root.enabled
            opacity: root.enabled ? 1 : 0.5
            Accessible.role: Accessible.Button
            Accessible.name: root.accessibleName + " swatch"
            Accessible.onPressAction: root._openPopover()

            Keys.onPressed: event => {
                if (event.key === Qt.Key_Space || event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                    root._openPopover()
                    event.accepted = true
                }
            }

            Rectangle {
                anchors.fill: parent
                radius: Ui.Metrics.radiusControl
                color: Ui.Theme.alphaSurfaceBase
                visible: root.previewColor.a < 1

                Rectangle {
                    x: Ui.Metrics.border
                    y: Ui.Metrics.border
                    width: (parent.width - 2 * Ui.Metrics.border) / 2
                    height: (parent.height - 2 * Ui.Metrics.border) / 2
                    color: Ui.Theme.alphaSurfaceChecker
                }
                Rectangle {
                    x: parent.width / 2
                    y: parent.height / 2
                    width: (parent.width - 2 * Ui.Metrics.border) / 2
                    height: (parent.height - 2 * Ui.Metrics.border) / 2
                    color: Ui.Theme.alphaSurfaceChecker
                }
            }

            Rectangle {
                anchors.fill: parent
                radius: Ui.Metrics.radiusControl
                color: root.previewColor
                border.width: swatchTrigger.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
                border.color: swatchTrigger.activeFocus ? Ui.Theme.borderFocus : Ui.Theme.borderControl
            }

            MouseArea {
                anchors.fill: parent
                enabled: root.enabled && !root.readOnly
                cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                onClicked: root._openPopover()
            }
        }

        Ui.TextField {
            id: hexField
            objectName: "colorHexField"
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
            value: root._popoverEditing ? root._draftValue : root.value
            density: root.density
            readOnly: root.readOnly
            enabled: root.enabled
            role: Ui.Typography.MonoLabel
            accessibleName: root.accessibleName
            placeholderText: root.allowAlpha ? "#rrggbbaa" : "#rrggbb"
            valid: !editing || root._isValidHex(text)
            errorText: root.allowAlpha
                ? qsTr("Enter a hex color (#rgb, #rrggbb, or #rrggbbaa).")
                : qsTr("Enter a hex color (#rgb or #rrggbb).")

            onEditStarted: {
                root._hexBaseline = root.value
                root._inEmit = true
                root.editStarted()
                root._inEmit = false
            }

            onValuePreviewed: draft => {
                if (root._isValidHex(draft)) {
                    const normalized = root._normalizeHex(draft)
                    root._syncChannelsFromHex(normalized)
                    root._emitPreview(normalized)
                }
            }

            onValueCommitted: draft => {
                const normalized = root._normalizeHex(draft)
                if (normalized === "") {
                    hexField.text = root.value
                    root._syncChannelsFromHex(root.value)
                    root._inEmit = true
                    root.editCanceled()
                    root._inEmit = false
                    return
                }
                hexField.text = normalized
                root._draftValue = normalized
                root._syncChannelsFromHex(normalized)
                if (normalized !== root._hexBaseline) {
                    root._inEmit = true
                    root.valueCommitted(normalized)
                    root._inEmit = false
                } else {
                    root._inEmit = true
                    root.editCanceled()
                    root._inEmit = false
                }
            }

            onEditCanceled: {
                root._syncChannelsFromHex(root.value)
                root._inEmit = true
                root.editCanceled()
                root._inEmit = false
            }
        }
    }

    Ui.Popover {
        id: popover
        objectName: "colorPopover"
        closePolicy: Ui.Popover.CloseOnPressOutside
        onOpened: {
            if (popoverLoader.item) {
                popoverLoader.item.forceActiveFocus()
            }
        }
        onClosed: {
            if (root._popoverEditing && !root._popoverCanceled) {
                root._commitPopover()
            }
            root._popoverCanceled = false
        }

        contentItem: Loader {
            id: popoverLoader
            active: popover.visible
            sourceComponent: FocusScope {
                id: popoverBody
                objectName: "colorPopoverBody"
                focus: true
                implicitWidth: popoverColumn.implicitWidth
                implicitHeight: popoverColumn.implicitHeight

                Keys.onPressed: event => {
                    if (event.key === Qt.Key_Escape) {
                        root._cancelPopover()
                        event.accepted = true
                    }
                }

                Column {
                    id: popoverColumn
                    spacing: Ui.Metrics.sm
                    width: Ui.Metrics.small * 8 + Ui.Metrics.xs * 7

                    Row {
                        spacing: Ui.Metrics.sm
                        width: parent.width

                        Item {
                            width: Ui.Metrics.compact
                            height: Ui.Metrics.compact
                            anchors.verticalCenter: parent.verticalCenter

                            Rectangle {
                                anchors.fill: parent
                                radius: Ui.Metrics.radiusControl
                                color: Ui.Theme.alphaSurfaceBase
                                visible: root.previewColor.a < 1

                                Rectangle {
                                    x: Ui.Metrics.border
                                    y: Ui.Metrics.border
                                    width: (parent.width - 2 * Ui.Metrics.border) / 2
                                    height: (parent.height - 2 * Ui.Metrics.border) / 2
                                    color: Ui.Theme.alphaSurfaceChecker
                                }
                                Rectangle {
                                    x: parent.width / 2
                                    y: parent.height / 2
                                    width: (parent.width - 2 * Ui.Metrics.border) / 2
                                    height: (parent.height - 2 * Ui.Metrics.border) / 2
                                    color: Ui.Theme.alphaSurfaceChecker
                                }
                            }

                            Rectangle {
                                anchors.fill: parent
                                radius: Ui.Metrics.radiusControl
                                color: root.previewColor
                                border.width: Ui.Metrics.border
                                border.color: Ui.Theme.borderControl
                            }
                        }

                        Ui.Text {
                            objectName: "colorPopoverHex"
                            anchors.verticalCenter: parent.verticalCenter
                            text: root._draftValue
                            role: Ui.Typography.MonoLabel
                            tone: Ui.Text.Primary
                        }
                    }

                    Grid {
                        columns: 8
                        spacing: Ui.Metrics.xs

                        Repeater {
                            model: root.paletteColors
                            delegate: Item {
                                id: swatchDelegate
                                required property string modelData
                                required property int index
                                objectName: "colorSwatch-" + swatchDelegate.index
                                width: Ui.Metrics.small
                                height: Ui.Metrics.small
                                activeFocusOnTab: true
                                readonly property bool selected: root._normalizeHex(root._draftValue) === swatchDelegate.modelData
                                Accessible.role: Accessible.Button
                                Accessible.name: swatchDelegate.modelData
                                Accessible.onPressAction: root._selectSwatch(swatchDelegate.modelData)

                                Keys.onPressed: event => {
                                    if (event.key === Qt.Key_Space || event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                                        root._selectSwatch(swatchDelegate.modelData)
                                        event.accepted = true
                                    }
                                }

                                Rectangle {
                                    anchors.fill: parent
                                    radius: Ui.Metrics.xs
                                    color: root._hexToColor(swatchDelegate.modelData)
                                    border.width: swatchDelegate.selected || swatchDelegate.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
                                    border.color: swatchDelegate.selected || swatchDelegate.activeFocus ? Ui.Theme.borderFocus : Ui.Theme.borderControl
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: root._selectSwatch(swatchDelegate.modelData)
                                }
                            }
                        }
                    }

                    Ui.Separator {
                        width: parent.width
                    }

                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.xs
                        Ui.Text {
                            text: "R"
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            Layout.preferredWidth: Ui.Metrics.lg
                        }
                        Ui.Slider {
                            id: sliderR
                            objectName: "colorSliderR"
                            Layout.fillWidth: true
                            density: Ui.EditorButton.Compact
                            from: 0
                            to: 255
                            stepSize: 1
                            value: root._red
                            accessibleName: qsTr("Red")
                            onValuePreviewed: v => root._updateChannel(0, v)
                            onValueCommitted: v => root._updateChannel(0, v)
                            onEditCanceled: root._cancelPopover()
                        }
                        Ui.Text {
                            text: String(root._red)
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            horizontalAlignment: Text.AlignRight
                            Layout.preferredWidth: Ui.Metrics.xxl
                        }
                    }

                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.xs
                        Ui.Text {
                            text: "G"
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            Layout.preferredWidth: Ui.Metrics.lg
                        }
                        Ui.Slider {
                            id: sliderG
                            objectName: "colorSliderG"
                            Layout.fillWidth: true
                            density: Ui.EditorButton.Compact
                            from: 0
                            to: 255
                            stepSize: 1
                            value: root._green
                            accessibleName: qsTr("Green")
                            onValuePreviewed: v => root._updateChannel(1, v)
                            onValueCommitted: v => root._updateChannel(1, v)
                            onEditCanceled: root._cancelPopover()
                        }
                        Ui.Text {
                            text: String(root._green)
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            horizontalAlignment: Text.AlignRight
                            Layout.preferredWidth: Ui.Metrics.xxl
                        }
                    }

                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.xs
                        Ui.Text {
                            text: "B"
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            Layout.preferredWidth: Ui.Metrics.lg
                        }
                        Ui.Slider {
                            id: sliderB
                            objectName: "colorSliderB"
                            Layout.fillWidth: true
                            density: Ui.EditorButton.Compact
                            from: 0
                            to: 255
                            stepSize: 1
                            value: root._blue
                            accessibleName: qsTr("Blue")
                            onValuePreviewed: v => root._updateChannel(2, v)
                            onValueCommitted: v => root._updateChannel(2, v)
                            onEditCanceled: root._cancelPopover()
                        }
                        Ui.Text {
                            text: String(root._blue)
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            horizontalAlignment: Text.AlignRight
                            Layout.preferredWidth: Ui.Metrics.xxl
                        }
                    }

                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.xs
                        visible: root.allowAlpha
                        Ui.Text {
                            text: "A"
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            Layout.preferredWidth: Ui.Metrics.lg
                        }
                        Ui.Slider {
                            id: sliderA
                            objectName: "colorSliderA"
                            Layout.fillWidth: true
                            density: Ui.EditorButton.Compact
                            from: 0
                            to: 255
                            stepSize: 1
                            value: root._alpha
                            accessibleName: qsTr("Alpha")
                            onValuePreviewed: v => root._updateChannel(3, v)
                            onValueCommitted: v => root._updateChannel(3, v)
                            onEditCanceled: root._cancelPopover()
                        }
                        Ui.Text {
                            text: String(root._alpha)
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            horizontalAlignment: Text.AlignRight
                            Layout.preferredWidth: Ui.Metrics.xxl
                        }
                    }

                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.xs
                        Item { Layout.fillWidth: true }
                        Ui.EditorButton {
                            objectName: "colorCancelButton"
                            density: Ui.EditorButton.Compact
                            variant: Ui.EditorButton.Flat
                            text: qsTr("Cancel")
                            onClicked: root._cancelPopover()
                        }
                        Ui.EditorButton {
                            objectName: "colorApplyButton"
                            density: Ui.EditorButton.Compact
                            variant: Ui.EditorButton.Primary
                            text: qsTr("Apply")
                            onClicked: root._commitPopover()
                        }
                    }
                }
            }
        }
    }
}
