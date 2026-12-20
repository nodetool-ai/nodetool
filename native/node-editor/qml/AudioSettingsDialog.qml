pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// Modal dialog for configuring live audio playback device, sample rate,
// and backend mode, with live session status telemetry.
Ui.Surface {
    id: root
    objectName: "audio-settings-dialog"
    required property AudioSettingsState settings

    variant: Ui.Surface.Overlay
    radius: Ui.Metrics.none
    border.width: Ui.Metrics.none
    implicitWidth: Math.round(Ui.Metrics.xxxl * 15)
    implicitHeight: mainColumn.implicitHeight + Ui.Metrics.xl * 2

    function activate() {
        if (deviceSelect.enabled) {
            deviceSelect.forceActiveFocus(Qt.MouseFocusReason)
        } else {
            modeControl.forceActiveFocus(Qt.MouseFocusReason)
        }
    }

    Keys.onPressed: event => {
        if (event.key === Qt.Key_Escape) {
            root.settings.cancel()
            event.accepted = true
        }
    }

    ColumnLayout {
        id: mainColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.xl
        spacing: Ui.Metrics.lg

        // Header
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                objectName: "audio-settings-title"
                Layout.fillWidth: true
                text: qsTr("Audio Settings")
                role: Ui.Typography.SansTitle
                tight: true
            }

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Output device, sample rate, and playback mode for live audio sessions.")
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.WordWrap
            }
        }

        // Audio Mode
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                text: qsTr("Audio mode")
                role: Ui.Typography.SansLabel
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.SegmentedControl {
                id: modeControl
                objectName: "audio-settings-mode"
                optionNamePrefix: "audio-settings-mode-"
                accessibleName: qsTr("Audio mode")
                density: Ui.EditorButton.Standard
                options: [
                    { label: qsTr("System Audio"), value: "system", iconName: "volumeUpOutlined" },
                    { label: qsTr("Null / Silent"), value: "null", iconName: "volumeOffOutlined" }
                ]
                value: root.settings.audioBackend
                onValueCommitted: v => root.settings.setAudioBackend(String(v))
            }
        }

        // Output Device
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Text {
                    text: qsTr("Output device")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Item { Layout.fillWidth: true }

                Ui.Text {
                    objectName: "audio-settings-device-count"
                    text: root.settings.deviceCount === 0
                          ? qsTr("No hardware devices detected")
                          : (root.settings.deviceCount === 1
                             ? qsTr("1 device")
                             : qsTr("%1 devices").arg(root.settings.deviceCount))
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Select {
                    id: deviceSelect
                    objectName: "audio-settings-device"
                    Layout.fillWidth: true
                    enabled: root.settings.audioBackend === "system"
                    accessibleName: qsTr("Audio output device")
                    options: root.settings.deviceLabels.map(
                        (label, index) => ({ label: label, value: root.settings.deviceValues[index] })
                    )
                    value: root.settings.audioDeviceName
                    onValueCommitted: v => root.settings.setAudioDeviceName(String(v))
                }

                Ui.ToolbarIconButton {
                    id: refreshButton
                    objectName: "audio-settings-refresh"
                    iconName: "refresh"
                    accessibleName: qsTr("Refresh audio devices")
                    onClicked: root.settings.refreshDevices()
                }
            }

            Ui.Status {
                objectName: "audio-settings-env-override"
                Layout.fillWidth: true
                visible: root.settings.envDeviceOverride !== ""
                status: Ui.Status.Info
                message: qsTr("NODETOOL_LIVE_AUDIO_DEVICE=\"%1\" overrides the saved device for this process.")
                    .arg(root.settings.envDeviceOverride)
                wrap: true
            }

            Ui.Status {
                objectName: "audio-settings-device-error"
                Layout.fillWidth: true
                visible: root.settings.deviceListError !== ""
                status: Ui.Status.Warning
                message: root.settings.deviceListError
                wrap: true
            }
        }

        // Sample Rate
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                text: qsTr("Sample rate")
                role: Ui.Typography.SansLabel
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.SegmentedControl {
                id: sampleRateControl
                objectName: "audio-settings-sample-rate"
                optionNamePrefix: "audio-settings-rate-"
                accessibleName: qsTr("Sample rate")
                density: Ui.EditorButton.Standard
                options: [
                    { label: qsTr("44.1 kHz (44100 Hz)"), value: 44100 },
                    { label: qsTr("48 kHz (48000 Hz)"), value: 48000 }
                ]
                value: root.settings.sampleRate
                onValueCommitted: v => root.settings.setSampleRate(Number(v))
            }
        }

        // Live Status Summary Card
        Ui.Surface {
            objectName: "audio-settings-live-status"
            Layout.fillWidth: true
            variant: Ui.Surface.Panel
            implicitHeight: statusColumn.implicitHeight + Ui.Metrics.lg * 2

            ColumnLayout {
                id: statusColumn
                anchors.fill: parent
                anchors.margins: Ui.Metrics.lg
                spacing: Ui.Metrics.md

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm

                    Ui.StatusDot {
                        objectName: "audio-settings-live-dot"
                        active: root.settings.sessionActive && root.settings.audioDeviceRunning
                    }

                    Ui.Text {
                        text: qsTr("Live status")
                        role: Ui.Typography.SansLabel
                        tone: Ui.Text.Primary
                        tight: true
                    }

                    Item { Layout.fillWidth: true }

                    Ui.Chip {
                        objectName: "audio-settings-live-chip"
                        text: root.settings.sessionActive
                              ? (root.settings.sessionPlaying ? qsTr("Playing") : qsTr("Paused"))
                              : qsTr("Idle")
                        variant: Ui.Chip.Tone
                        tone: root.settings.sessionActive
                              ? (root.settings.sessionPlaying ? Ui.Text.Success : Ui.Text.Warning)
                              : Ui.Text.Secondary
                    }
                }

                GridLayout {
                    Layout.fillWidth: true
                    columns: 2
                    columnSpacing: Ui.Metrics.lg
                    rowSpacing: Ui.Metrics.xs

                    Ui.Text {
                        text: qsTr("Backend")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                    Ui.Text {
                        objectName: "audio-settings-status-backend"
                        Layout.fillWidth: true
                        text: root.settings.activeBackendText
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Primary
                        elide: Text.ElideRight
                        tight: true
                    }

                    Ui.Text {
                        text: qsTr("Device")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                    Ui.Text {
                        objectName: "audio-settings-status-device"
                        Layout.fillWidth: true
                        text: root.settings.activeDeviceText
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Primary
                        elide: Text.ElideRight
                        tight: true
                    }

                    Ui.Text {
                        text: qsTr("Sample rate")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                    Ui.Text {
                        objectName: "audio-settings-status-rate"
                        Layout.fillWidth: true
                        text: root.settings.activeSampleRate > 0
                              ? qsTr("%1 Hz").arg(root.settings.activeSampleRate)
                              : qsTr("—")
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Primary
                        tight: true
                    }

                    Ui.Text {
                        text: qsTr("Audio stream")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                    Ui.Text {
                        objectName: "audio-settings-status-running"
                        Layout.fillWidth: true
                        text: root.settings.sessionActive
                              ? (root.settings.audioDeviceRunning ? qsTr("Running") : qsTr("Stopped"))
                              : qsTr("No active session")
                        role: Ui.Typography.MonoCaption
                        tone: root.settings.sessionActive && root.settings.audioDeviceRunning
                              ? Ui.Text.Success
                              : Ui.Text.Secondary
                        tight: true
                    }

                    Ui.Text {
                        text: qsTr("Underruns")
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                    Ui.Text {
                        objectName: "audio-settings-status-underruns"
                        Layout.fillWidth: true
                        text: root.settings.sessionActive ? String(root.settings.underruns) : qsTr("—")
                        role: Ui.Typography.MonoCaption
                        tone: root.settings.sessionActive && root.settings.underruns > 0
                              ? Ui.Text.Warning
                              : Ui.Text.Primary
                        tight: true
                    }
                }
            }
        }

        // Apply error
        Ui.Status {
            objectName: "audio-settings-error"
            Layout.fillWidth: true
            visible: root.settings.applyError !== ""
            status: Ui.Status.Error
            message: root.settings.applyError
            wrap: true
        }

        Item { Layout.fillHeight: true }

        Ui.Separator { Layout.fillWidth: true }

        // Footer
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Text {
                objectName: "audio-settings-dirty-hint"
                Layout.fillWidth: true
                text: root.settings.dirty
                      ? qsTr("Unsaved changes")
                      : qsTr("Applies immediately to active live sessions.")
                role: Ui.Typography.SansCaption
                tone: root.settings.dirty ? Ui.Text.Warning : Ui.Text.Secondary
                elide: Text.ElideRight
                tight: true
            }

            Ui.EditorButton {
                objectName: "audio-settings-cancel"
                text: qsTr("Cancel")
                onClicked: root.settings.cancel()
            }

            Ui.EditorButton {
                objectName: "audio-settings-apply"
                text: qsTr("Apply")
                enabled: root.settings.dirty
                onClicked: root.settings.apply()
            }

            Ui.EditorButton {
                objectName: "audio-settings-ok"
                text: qsTr("OK")
                variant: Ui.EditorButton.Primary
                onClicked: root.settings.applyAndClose()
            }
        }
    }
}
