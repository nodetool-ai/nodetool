// nt-panel: slot=right id=assistant order=90 title="Assistant"
import QtQuick
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.Chat
import "../assets/AssetContext.js" as Context
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: panel
    objectName: "timelineAssistantPanel"
    color: Ui.Theme.surfaceCanvas
    property var timeline: null
    property var chatSession: typeof nativeChatSession !== "undefined" ? nativeChatSession : null
    property var toolEngine: typeof nativeAssistantTools !== "undefined" ? nativeAssistantTools : null
    readonly property var review: toolEngine ? toolEngine.planningReview : ({})

    Component.onCompleted: Qt.callLater(() => {
        const editor = Context.editorFor(panel)
        panel.timeline = editor ? editor.timeline : null
        if (toolEngine) toolEngine.bindGenerationController(editor)
    })

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        Loader {
            objectName: "nativeChatPanel"
            Layout.fillWidth: true
            Layout.fillHeight: true
            sourceComponent: ChatPanel { session: panel.chatSession }
        }
        Ui.Banner {
            visible: !!panel.toolEngine && panel.toolEngine.error !== ""
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.lg
            status: Ui.Status.Error
            message: panel.toolEngine ? panel.toolEngine.error : ""
        }
        Ui.Separator { visible: planningReview.visible; Layout.fillWidth: true }
        // The planning review is a card above the composer area, so approval reads as one decision.
        Ui.Surface {
            id: planningReview
            visible: panel.review.kind !== undefined
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.lg
            implicitHeight: reviewContent.implicitHeight + Ui.Metrics.lg * 2
            variant: Ui.Surface.Panel
            ColumnLayout {
                id: reviewContent
                anchors.fill: parent
                anchors.margins: Ui.Metrics.lg
                spacing: Ui.Metrics.sm
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.micro
                    Ui.Text {
                        Layout.fillWidth: true
                        text: panel.review.kind === "planCandidate" ? qsTr("Review beat plan") : qsTr("Review production request")
                        role: Ui.Typography.SansLabel
                        elide: Text.ElideRight
                    }
                    Ui.Text {
                        Layout.fillWidth: true
                        wrapMode: Text.Wrap
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        text: (panel.review.requestCount || 0) + qsTr(" requests")
                            + (panel.review.provider ? " · " + panel.review.provider + " / " + panel.review.model : "")
                            + " · " + (panel.review.costKnown && panel.review.estimatedCredits === 0
                                       ? qsTr("No generation cost") : qsTr("Cost estimate unavailable"))
                    }
                }
                Basic.ScrollView {
                    visible: (panel.review.beats || []).length > 0 || (panel.review.requests || []).length > 0
                    Layout.fillWidth: true
                    Layout.preferredHeight: Math.min(reviewList.implicitHeight, Ui.Metrics.touch * 3)
                    contentWidth: availableWidth
                    clip: true
                    Column {
                        id: reviewList
                        width: parent.width
                        spacing: Ui.Metrics.sm
                        Repeater {
                            model: panel.review.beats || []
                            delegate: Row {
                                id: beatRow
                                required property var modelData
                                width: parent.width
                                spacing: Ui.Metrics.sm
                                Ui.Text {
                                    id: beatDuration
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Secondary
                                    text: (beatRow.modelData.durationMs / 1000) + qsTr(" s")
                                }
                                Ui.Text {
                                    width: beatRow.width - beatDuration.width - beatRow.spacing
                                    wrapMode: Text.Wrap
                                    role: Ui.Typography.SansLabel
                                    text: beatRow.modelData.prompt
                                }
                            }
                        }
                        Repeater {
                            model: panel.review.requests || []
                            delegate: Ui.Text {
                                required property var modelData
                                width: parent.width
                                wrapMode: Text.Wrap
                                role: Ui.Typography.SansLabel
                                text: modelData.kind + " · " + modelData.provider + " / " + modelData.model
                            }
                        }
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.topMargin: Ui.Metrics.xs
                    spacing: Ui.Metrics.sm
                    Item { Layout.fillWidth: true }
                    Ui.EditorButton { text: qsTr("Cancel planning"); variant: Ui.EditorButton.Flat; onClicked: panel.toolEngine.approvePlanning(false) }
                    Ui.EditorButton {
                        visible: panel.review.requiresApproval === true
                        text: panel.review.kind === "planCandidate" ? qsTr("Apply plan") : qsTr("Approve requests")
                        variant: Ui.EditorButton.Primary
                        onClicked: panel.toolEngine.approvePlanning(true)
                    }
                }
            }
        }
    }
}
