import QtQuick
import NodeTool.Timeline
import NodeTool.ProviderSettings as Providers

// The shared NodeTool.ProviderSettings dialog over the timeline's services:
// the engine's TimelineHost, the active server target, or NODETOOL_SERVER_URL.
// Entry points find it by its objectName, providerSettingsDialog.
Providers.ProviderSettingsDialog {
    source: TimelineProviderSource {}
}
