import QtQuick
import QtQuick.Controls.Basic as Basic
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: sheet
    objectName: "preferencesDialog"
    required property Preferences preferences
    signal providersRequested()
    title: "Settings"
    width: Math.min(parent.width - Ui.Metrics.dialogNarrowInset * 2, Ui.Metrics.dialogWidth)
    height: Math.min(parent.height - Ui.Metrics.dialogNarrowInset * 2, implicitHeight)
    modal: true
    focus: true
    closePolicy: Basic.Popup.CloseOnEscape
    onOpened: preferences.refreshDevices()
    // Every field of the dialog has this width and ends on the right edge, so
    // the controls form one column and the labels take the room on the left.
    readonly property real fieldWidth: Math.max(InspectorTokens.rowControlMinWidth,
        Math.min(Ui.Metrics.panelWidth, scroller.availableWidth - InspectorTokens.rowGap - InspectorTokens.rowLabelMaxWidth))

    // A note under the rows of a section.
    component SectionNote: Ui.Text {
        width: parent.width
        wrapMode: Text.WordWrap
        tone: Ui.Text.Secondary
        role: Ui.Typography.SansCaption
    }

    contentItem: Basic.ScrollView {
        id: scroller
        clip: true
        contentWidth: availableWidth
        Basic.ScrollBar.horizontal.policy: Basic.ScrollBar.AlwaysOff
        Column {
            width: scroller.availableWidth
            spacing: Ui.Metrics.lg
            InspectorSection {
                title: "Appearance"
                width: parent.width
                divider: false
                InspectorRow {
                    label: "Theme"
                    width: parent.width
                    InspectorSelect {
                        objectName: "themePreference"
                        label: "Theme"
                        grow: false
                        width: sheet.fieldWidth
                        value: sheet.preferences.themePreference
                        options: [{label: "System", value: "System"}, {label: "Dark", value: "Dark"}, {label: "Light", value: "Light"}]
                        onChange: value => sheet.preferences.themePreference = value
                    }
                }
                InspectorRow {
                    label: "Interface scale"
                    width: parent.width
                    InspectorSelect {
                        objectName: "uiScale"
                        label: "Interface scale"
                        grow: false
                        width: sheet.fieldWidth
                        value: String(sheet.preferences.uiScale)
                        options: [{label: "75%", value: "0.75"}, {label: "100%", value: "1"},
                            {label: "125%", value: "1.25"}, {label: "150%", value: "1.5"},
                            {label: "175%", value: "1.75"}, {label: "200%", value: "2"}]
                        onChange: value => sheet.preferences.uiScale = Number(value)
                    }
                }
                InspectorRow {
                    label: "Text scale"
                    width: parent.width
                    InspectorSelect {
                        objectName: "textScale"
                        label: "Text scale"
                        grow: false
                        width: sheet.fieldWidth
                        value: String(sheet.preferences.textScale)
                        options: [{label: "100%", value: "1"}, {label: "125%", value: "1.25"},
                            {label: "150%", value: "1.5"}, {label: "175%", value: "1.75"},
                            {label: "200%", value: "2"}]
                        onChange: value => sheet.preferences.textScale = Number(value)
                    }
                }
                InspectorRow {
                    label: "Motion"
                    width: parent.width
                    InspectorSelect {
                        objectName: "motionPreference"
                        label: "Motion"
                        grow: false
                        width: sheet.fieldWidth
                        value: sheet.preferences.motionPreference
                        options: [{label: "System", value: "System"}, {label: "Reduce motion", value: "Reduce"},
                            {label: "Full motion", value: "Full"}]
                        onChange: value => sheet.preferences.motionPreference = value
                    }
                }
                SectionNote { text: "System motion follows the device setting where available. Otherwise, full motion is used." }
            }
            InspectorSection {
                title: "Keyboard"
                width: parent.width
                InspectorRow {
                    label: "Shortcut layout"
                    width: parent.width
                    InspectorSelect {
                        objectName: "keyboardLayout"
                        label: "Keyboard layout"
                        grow: false
                        width: sheet.fieldWidth
                        value: sheet.preferences.keyboardLayout
                        options: [{label: "Premiere Pro", value: "premiere"}, {label: "Final Cut Pro", value: "fcp"}]
                        onChange: value => sheet.preferences.keyboardLayout = value
                    }
                }
            }
            InspectorSection {
                title: "Media cache"
                width: parent.width
                InspectorRow {
                    label: "Cache folder"
                    width: parent.width
                    InspectorPillInput {
                        objectName: "cacheFolder"
                        grow: false
                        width: Math.max(0, sheet.fieldWidth - reset.width - Ui.Metrics.xs)
                        ariaLabel: "Cache folder"
                        allowEmpty: true
                        placeholder: "Built-in default"
                        value: sheet.preferences.cacheFolder
                        onCommit: value => sheet.preferences.cacheFolder = value
                    }
                    Ui.EditorButton {
                        id: reset
                        objectName: "resetCacheFolder"
                        text: "Reset"
                        accessibleName: "Reset the cache folder to the built-in default"
                        density: Ui.EditorButton.Compact
                        variant: Ui.EditorButton.Flat
                        enabled: sheet.preferences.cacheFolder !== ""
                        disabledReason: "The cache already uses the built-in folder."
                        onClicked: sheet.preferences.cacheFolder = ""
                    }
                }
                InspectorRow {
                    label: "Cache budget"
                    width: parent.width
                    InspectorPillInput {
                        objectName: "cacheBudgetMb"
                        grow: false
                        width: sheet.fieldWidth
                        unit: "MB"
                        monospace: true
                        ariaLabel: "Cache budget (MB)"
                        value: String(sheet.preferences.cacheBudgetMb)
                        onCommit: value => { if (Number.isFinite(Number(value))) sheet.preferences.cacheBudgetMb = Number(value) }
                    }
                }
                SectionNote { text: "The folder and the budget apply on the next launch. A budget of 0 or less turns off eviction." }
            }
            InspectorSection {
                title: "Playback"
                width: parent.width
                InspectorRow {
                    label: "Preroll"
                    width: parent.width
                    InspectorPillInput {
                        objectName: "prerollSeconds"
                        grow: false
                        width: sheet.fieldWidth
                        unit: "s"
                        monospace: true
                        ariaLabel: "Preroll (seconds)"
                        value: String(sheet.preferences.prerollSeconds)
                        onCommit: value => { if (Number.isFinite(Number(value)) && Number(value) >= 0) sheet.preferences.prerollSeconds = Number(value) }
                    }
                }
                InspectorRow {
                    label: "Postroll"
                    width: parent.width
                    InspectorPillInput {
                        objectName: "postrollSeconds"
                        grow: false
                        width: sheet.fieldWidth
                        unit: "s"
                        monospace: true
                        ariaLabel: "Postroll (seconds)"
                        value: String(sheet.preferences.postrollSeconds)
                        onCommit: value => { if (Number.isFinite(Number(value)) && Number(value) >= 0) sheet.preferences.postrollSeconds = Number(value) }
                    }
                }
                InspectorRow {
                    label: "Decoder"
                    width: parent.width
                    InspectorSelect {
                        objectName: "decoderMode"
                        label: "Decoder"
                        grow: false
                        width: sheet.fieldWidth
                        value: sheet.preferences.decoderMode
                        options: [{label: "Software (FFmpeg)", value: "sw"},
                            {label: "Hardware (a failure fails the clip)", value: "hw"},
                            {label: "Auto (hardware, else software)", value: "auto"}]
                        onChange: value => sheet.preferences.decoderMode = value
                    }
                }
                InspectorRow {
                    label: "Audio device"
                    width: parent.width
                    InspectorSelect {
                        objectName: "audioDevice"
                        label: "Audio device"
                        grow: false
                        width: sheet.fieldWidth
                        value: sheet.preferences.audioDevice
                        options: sheet.preferences.playbackDevices
                        onChange: value => sheet.preferences.audioDevice = value
                    }
                }
                InspectorToggleRow {
                    objectName: "scrubAudio"
                    label: "Play audio while scrubbing"
                    width: parent.width
                    checked: sheet.preferences.scrubAudio
                    onChange: next => sheet.preferences.scrubAudio = next
                }
                InspectorToggleRow {
                    objectName: "shuttleKeepsPitch"
                    label: "Keep pitch while shuttling"
                    width: parent.width
                    checked: sheet.preferences.shuttleKeepsPitch
                    onChange: next => sheet.preferences.shuttleKeepsPitch = next
                }
                InspectorToggleRow {
                    objectName: "stopOnAudioOverload"
                    label: "Stop playback on audio CPU overload"
                    width: parent.width
                    checked: sheet.preferences.stopOnAudioOverload
                    onChange: next => sheet.preferences.stopOnAudioOverload = next
                }
                InspectorToggleRow {
                    objectName: "libraryHoverScrub"
                    label: "Scrub clips in the Library"
                    width: parent.width
                    checked: LibraryScrub.enabled
                    onChange: next => LibraryScrub.enabled = next
                }
                SectionNote { text: "The decoder and the audio device apply on the next launch. Shift+S turns audio while scrubbing on or off. Shift+H turns Library scrubbing on or off." }
            }
            InspectorSection {
                title: "AI providers"
                width: parent.width
                InspectorRow {
                    label: "API keys and models"
                    width: parent.width
                    Ui.EditorButton {
                        objectName: "openProviderSettings"
                        text: "Manage providers…"
                        density: Ui.EditorButton.Compact
                        width: sheet.fieldWidth
                        onClicked: sheet.providersRequested()
                    }
                }
            }
        }
    }
    footer: Item {
        implicitHeight: closeButton.implicitHeight + sheet.padding
        Ui.EditorButton {
            id: closeButton
            objectName: "closePreferences"
            anchors.right: parent.right
            anchors.rightMargin: sheet.padding
            anchors.top: parent.top
            text: "Close"
            variant: Ui.EditorButton.Primary
            onClicked: sheet.close()
        }
    }
}
