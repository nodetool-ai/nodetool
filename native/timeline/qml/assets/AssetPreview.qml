import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.TimelinePlayer
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "assetPreview"
    property var browser: null
    property var asset: null
    property string audioMode: "none"
    readonly property string mediaType: browser && asset ? browser.mediaType(asset) : ""
    readonly property bool supported: ["image", "video", "audio"].indexOf(mediaType) >= 0
    readonly property string mediaLabel: mediaType === "image" ? "Image" : mediaType === "video" ? "Video" : mediaType === "audio" ? "Audio" : ""
    implicitHeight: Ui.Metrics.comfortable * 7
    visible: asset !== null
    clip: true
    border.width: Ui.Metrics.border
    border.color: Ui.Theme.borderSubtle

    // Minutes, seconds, and tenths, as in 1:05.3. A monospace face keeps the readout still while it counts.
    function clockText(ms) {
        const tenths = Math.max(0, Math.floor(Number(ms) / 100))
        const seconds = Math.floor(tenths / 10) % 60
        return Math.floor(tenths / 600) + ":" + (seconds < 10 ? "0" : "") + seconds + "." + tenths % 10
    }

    function loadPreview() {
        review.close()
        if (!asset || !supported) return
        const seconds = Number(asset.duration)
        review.preview(String(asset.id || ""), mediaType, isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0)
    }
    function openAsset(row) {
        asset = row
    }
    function closePreview() {
        review.close()
        asset = null
    }
    onAssetChanged: {
        review.close()
        Qt.callLater(loadPreview)
    }
    onBrowserChanged: closePreview()
    onVisibleChanged: { if (!visible) review.close() }
    Component.onDestruction: review.close()

    CandidatePreview {
        id: review
        objectName: "libraryPreviewService"
        timeline: root.browser ? root.browser.timeline : null
        audioMode: root.audioMode
    }
    Connections {
        target: root.browser
        function onTimelineChanged() { root.closePreview() }
    }
    Connections {
        target: root.browser ? root.browser.timeline : null
        function onDocumentReplaced() { root.closePreview() }
    }
    FrameAnimation { running: root.visible && review.previewClock.playing; onTriggered: review.previewClock.tick() }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Ui.Text {
                id: previewTitle
                Layout.fillWidth: true
                text: root.asset ? String(root.asset.name || "Preview") : "Preview"
                textFormat: Text.PlainText
                elide: Text.ElideRight
                role: Ui.Typography.SansLabel
                tight: true
                HoverHandler { id: titleHover }
                Ui.Tooltip { trigger: previewTitle; visible: titleHover.hovered && previewTitle.truncated; text: previewTitle.text }
            }
            Ui.Chip {
                visible: root.mediaLabel !== ""
                variant: Ui.Chip.Tone
                tone: Ui.Text.Secondary
                text: root.mediaLabel
            }
            Ui.CloseButton { objectName: "assetPreviewClose"; accessibleName: "Close preview"; onClicked: root.closePreview() }
        }
        // A dark well holds the picture, so letterboxing reads as part of the frame.
        Rectangle {
            objectName: "assetPreviewWell"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: Ui.Metrics.comfortable * 2
            radius: Ui.Metrics.radiusControl
            color: Ui.Theme.surfaceCanvas
            border.width: Ui.Metrics.border
            border.color: Ui.Theme.borderSubtle
            PreviewCompositor {
                objectName: "assetPreviewPicture"
                anchors.fill: parent
                anchors.margins: Ui.Metrics.border
                visible: review.ready && root.mediaType !== "audio"
                timeline: review.previewTimeline
                clock: review.previewClock
            }
            Column {
                anchors.centerIn: parent
                width: parent.width - 2 * Ui.Metrics.lg
                spacing: Ui.Metrics.sm
                visible: status.text !== "" || review.busy
                Ui.BusyIndicator {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: review.busy
                    running: visible
                    accessibleName: "Loading preview"
                }
                Ui.Icon {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: review.ready && root.mediaType === "audio"
                    name: "playArrow"
                    size: Ui.Metrics.iconLg
                    tone: Ui.Text.Secondary
                }
                Ui.Text {
                    id: status
                    width: parent.width
                    wrapMode: Text.Wrap
                    horizontalAlignment: Text.AlignHCenter
                    textFormat: Text.PlainText
                    text: !root.supported ? "Preview is available for images, video and audio."
                        : review.busy ? "Downloading and loading preview…"
                        : review.error !== "" ? review.error
                        : review.ready && root.mediaType === "audio" ? "Audio preview"
                        : review.ready ? "" : "Preview could not be opened. Retry to load the media."
                    role: Ui.Typography.SansCaption
                    tone: review.error !== "" ? Ui.Text.Error : Ui.Text.Secondary
                }
                Ui.EditorButton {
                    objectName: "assetPreviewRetry"
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: root.supported && !review.busy && !review.ready
                    density: Ui.EditorButton.Compact
                    iconName: "refresh"
                    text: "Retry preview"
                    onClicked: root.loadPreview()
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            visible: review.ready && root.mediaType !== "image"
            spacing: Ui.Metrics.sm
            Ui.ToolbarIconButton {
                objectName: "assetPreviewPlay"
                iconName: review.previewClock.playing ? "pause" : "playArrow"
                accessibleName: review.previewClock.playing ? "Pause" : "Play"
                onClicked: review.togglePlay()
            }
            Ui.Slider {
                objectName: "assetPreviewSeek"
                Layout.fillWidth: true
                from: 0
                to: Math.max(1, review.previewClock.durationMs)
                value: review.previewClock.time
                onValuePreviewed: next => review.previewClock.seek(next)
                accessibleName: "Preview time"
                density: Ui.EditorButton.Compact
            }
            Ui.Text {
                objectName: "assetPreviewClock"
                text: root.clockText(review.previewClock.time) + " / " + root.clockText(review.previewClock.durationMs)
                textFormat: Text.PlainText
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }
        }
    }
}
