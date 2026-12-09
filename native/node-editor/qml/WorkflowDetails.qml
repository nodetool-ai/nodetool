pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
Rectangle {
    id: root
    required property var controller
    required property string kind
    readonly property bool metadata: root.kind === "metadata"
    color: Ui.Theme.surfaceOverlay
    border.color: Ui.Theme.borderControl
    border.width: Ui.Metrics.border
    radius: Ui.Metrics.radiusOverlay
    Basic.ScrollView {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.xl
        contentWidth: availableWidth
        clip: true
        ColumnLayout {
            width: parent.width
            spacing: Ui.Metrics.md
            Ui.Text {
                objectName: "details-title"
                text: root.kind === "versions" ? "Version history" : "Workflow metadata"
                role: Ui.Typography.SansTitle
                Layout.fillWidth: true
                wrapMode: Text.Wrap
            }
            Ui.Text {
                visible: !root.controller.available
                text: "Save this local workflow to a server first."
                role: Ui.Typography.SansBody
                Layout.fillWidth: true
                wrapMode: Text.Wrap
            }
            Ui.Text {
                objectName: "versions-error"
                text: root.controller.error
                visible: text !== ""
                role: Ui.Typography.SansBody
                Layout.fillWidth: true
                wrapMode: Text.WrapAnywhere
            }
            Ui.EditorButton {
                text: "Refresh"
                enabled: root.controller.available && !root.controller.busy
                onClicked: root.controller.load(root.kind)
            }
            Ui.Text {
                visible: root.metadata
                text: "Tags"
                role: Ui.Typography.SansLabel
            }
            Ui.TextField {
                visible: root.metadata
                Layout.fillWidth: true
                placeholderText: "Separate tags with commas"
                accessibleName: "Tags separated by commas"
                value: (root.controller.metadata.tags || []).join(", ")
                enabled: root.controller.available
                onValueCommitted: value => root.controller.saveMetadata({tags: [...new Set(value.split(",").map(tag => tag.trim().toLowerCase()).filter(tag => tag.length))]})
            }
            Repeater {
                model: root.metadata ? ["name", "description", "tool_name", "run_mode", "workspace_id"] : []
                ColumnLayout {
                    id: field
                    required property string modelData
                    Layout.fillWidth: true
                    Ui.Text {
                        text: ({name: "Name", description: "Description", tool_name: "Tool name", run_mode: "Run mode (workflow, chat, app or tool)", workspace_id: "Workspace ID"})[field.modelData]
                        role: Ui.Typography.SansLabel
                    }
                    Ui.TextField {
                        objectName: "metadata-" + field.modelData
                        Layout.fillWidth: true
                        accessibleName: field.modelData
                        value: root.controller.metadata[field.modelData] || (field.modelData === "run_mode" ? "workflow" : "")
                        enabled: root.controller.available
                        onValueCommitted: value => {
                            let patch = {}
                            patch[field.modelData] = value
                            root.controller.saveMetadata(patch)
                        }
                    }
                }
            }
            Ui.Text {
                visible: root.metadata && root.controller.available
                text: "Triggers"
                role: Ui.Typography.SansTitle
                Layout.topMargin: Ui.Metrics.md
                Layout.fillWidth: true
            }
            Ui.Text {
                objectName: "triggers-empty"
                visible: root.metadata && root.controller.available && root.controller.triggers.length === 0
                text: "No triggers in this workflow. Add a Schedule, Interval, File Watch, or Manual trigger node and save."
                role: Ui.Typography.SansBody
                tone: Ui.Text.Secondary
                Layout.fillWidth: true
                wrapMode: Text.Wrap
            }
            Repeater {
                model: root.metadata && root.controller.available ? root.controller.triggers : []
                Rectangle {
                    id: triggerCard
                    required property var modelData
                    Layout.fillWidth: true
                    implicitHeight: cardBody.implicitHeight + Ui.Metrics.md * 2
                    color: Ui.Theme.surfaceCard
                    border.color: triggerCard.modelData.disabled_reason || triggerCard.modelData.last_error
                        ? Ui.Theme.statusError
                        : Ui.Theme.borderControl
                    border.width: Ui.Metrics.border
                    radius: Ui.Metrics.radiusControl
                    ColumnLayout {
                        id: cardBody
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.md
                        spacing: Ui.Metrics.xs
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.sm
                            Ui.Text {
                                text: triggerCard.modelData.kind_label + " · " + triggerCard.modelData.node_id
                                role: Ui.Typography.SansLabel
                                Layout.fillWidth: true
                                elide: Text.ElideRight
                            }
                            Ui.Text {
                                text: triggerCard.modelData.enabled
                                    ? "Active"
                                    : (triggerCard.modelData.disabled_reason ? "Disabled (" + triggerCard.modelData.disabled_reason + ")" : "Inactive")
                                role: Ui.Typography.SansCaption
                                tone: triggerCard.modelData.enabled
                                    ? Ui.Text.Success
                                    : (triggerCard.modelData.disabled_reason ? Ui.Text.Error : Ui.Text.Secondary)
                            }
                        }
                        Ui.Text {
                            visible: !!triggerCard.modelData.schedule_label
                            text: triggerCard.modelData.schedule_label || ""
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            Layout.fillWidth: true
                            wrapMode: Text.Wrap
                        }
                        Ui.Text {
                            visible: !!triggerCard.modelData.next_fire_at
                            text: "Next fire: " + root.controller.absoluteLabel(triggerCard.modelData.next_fire_at || "")
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            Layout.fillWidth: true
                            wrapMode: Text.Wrap
                        }
                        Ui.Text {
                            visible: (triggerCard.modelData.run_count || 0) > 0 || !!triggerCard.modelData.last_fired_at
                            text: "Runs: " + (triggerCard.modelData.run_count || 0)
                                + (triggerCard.modelData.last_fired_at ? " · Last fired: " + root.controller.absoluteLabel(triggerCard.modelData.last_fired_at) : "")
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            Layout.fillWidth: true
                            wrapMode: Text.Wrap
                        }
                        Ui.Text {
                            visible: !!triggerCard.modelData.last_error
                            text: triggerCard.modelData.last_error || ""
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Error
                            Layout.fillWidth: true
                            wrapMode: Text.WrapAnywhere
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.sm
                            Ui.EditorButton {
                                objectName: "trigger-toggle-" + triggerCard.modelData.node_id
                                text: triggerCard.modelData.enabled ? "Deactivate" : "Activate"
                                enabled: !root.controller.triggersBusy
                                onClicked: triggerCard.modelData.enabled
                                    ? root.controller.stopTrigger(triggerCard.modelData.id)
                                    : root.controller.startTrigger(triggerCard.modelData.id)
                            }
                            Ui.EditorButton {
                                objectName: "trigger-fire-" + triggerCard.modelData.node_id
                                text: "Fire now"
                                enabled: triggerCard.modelData.enabled && !root.controller.triggersBusy
                                onClicked: root.controller.fireTrigger(triggerCard.modelData.id)
                            }
                        }
                    }
                }
            }
        }
    }
}
