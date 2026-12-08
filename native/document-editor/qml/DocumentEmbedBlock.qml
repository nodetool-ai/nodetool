pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentEmbedBlock_" + root.blockRow

    required property DocumentController controller
    required property int blockRow
    required property string blockId
    required property string embedSrc
    required property string embedAlt
    required property string embedTitle
    required property string embedKind
    required property string resourceKind
    required property string resourceId
    required property string resourceSubTarget
    property Component mediaPlayer: null
    property Component timelineEmbed: null
    property Component shotEmbed: null
    property Component scriptEmbed: null
    property Component model3dEmbed: null

    readonly property Component customComponent: {
        if (root.embedKind === "video" || root.embedKind === "audio") {
            return root.mediaPlayer
        }
        if (root.embedKind === "model3d") {
            return root.model3dEmbed
        }
        if (root.embedKind === "resource") {
            if (root.resourceKind === "timeline") {
                return root.timelineEmbed
            }
            if (root.resourceKind === "storyboard") {
                return root.shotEmbed
            }
            if (root.resourceKind === "script") {
                return root.scriptEmbed
            }
            if (root.resourceKind === "model3d") {
                return root.model3dEmbed
            }
        }
        return null
    }

    readonly property bool isRenderableImage:
        root.embedKind === "image" && root.embedSrc !== "" && !root.embedSrc.startsWith("asset://")

    readonly property string badgeText:
        root.resourceKind !== "" ? root.resourceKind : (root.embedKind !== "" ? root.embedKind : qsTr("embed"))

    readonly property string iconForKind: {
        if (root.embedKind === "image") return "image"
        if (root.embedKind === "video") return "movie"
        if (root.embedKind === "audio") return "audiotrack"
        if (root.embedKind === "model3d" || root.resourceKind === "model3d") return "viewInAr"
        if (root.resourceKind === "timeline") return "timeline"
        if (root.resourceKind === "storyboard") return "viewCarouselOutlined"
        if (root.resourceKind === "script") return "descriptionOutlined"
        return "article"
    }

    variant: Ui.Surface.Panel
    implicitHeight: cardColumn.implicitHeight + Ui.Metrics.md + Ui.Metrics.md

    ColumnLayout {
        id: cardColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        Item {
            id: previewHost
            Layout.fillWidth: true
            implicitHeight: customLoader.active
                ? Math.max(Ui.Metrics.touch + Ui.Metrics.touch, customLoader.implicitHeight)
                : (imagePreview.visible
                    ? Math.min(Ui.Metrics.dialogCompactWidth, Math.max(Ui.Metrics.touch + Ui.Metrics.touch, imagePreview.implicitHeight))
                    : fallbackCard.implicitHeight)

            Image {
                id: imagePreview
                objectName: "embedImage_" + root.blockRow
                anchors.fill: parent
                visible: root.isRenderableImage && status !== Image.Error
                asynchronous: true
                fillMode: Image.PreserveAspectFit
                source: root.isRenderableImage ? root.embedSrc : ""
            }

            Loader {
                id: customLoader
                objectName: "embedCustomLoader_" + root.blockRow
                anchors.fill: parent
                active: root.customComponent !== null
                sourceComponent: root.customComponent
            }

            Ui.Surface {
                id: fallbackCard
                objectName: "embedFallbackCard_" + root.blockRow
                anchors.fill: parent
                visible: !customLoader.active && !imagePreview.visible
                variant: Ui.Surface.Input
                implicitHeight: fallbackRow.implicitHeight + Ui.Metrics.lg + Ui.Metrics.lg

                RowLayout {
                    id: fallbackRow
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.lg
                    spacing: Ui.Metrics.md

                    Ui.Icon {
                        name: root.iconForKind
                        size: Ui.Metrics.iconLg
                        tone: Ui.Text.Secondary
                    }

                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: Ui.Metrics.xs

                        Ui.Text {
                            Layout.fillWidth: true
                            text: root.embedAlt !== "" ? root.embedAlt : (root.embedTitle !== "" ? root.embedTitle : root.embedSrc)
                            role: Ui.Typography.SansLabel
                            weight: Font.Medium
                            elide: Text.ElideRight
                            tight: true
                        }

                        Ui.Text {
                            Layout.fillWidth: true
                            text: root.embedSrc
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            elide: Text.ElideMiddle
                            tight: true
                        }
                    }
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Chip {
                variant: Ui.Chip.Tone
                tone: Ui.Text.Secondary
                text: root.badgeText
            }

            Ui.Text {
                Layout.fillWidth: true
                text: root.embedAlt !== "" ? root.embedAlt : (root.embedTitle !== "" ? root.embedTitle : root.embedSrc)
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
                tight: true
            }

            Ui.EditorButton {
                objectName: "embedOpenButton_" + root.blockRow
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "openInNew"
                text: qsTr("Open")
                enabled: root.embedSrc !== ""
                accessibleName: qsTr("Open embedded resource")
                onClicked: {
                    root.controller.setActiveBlock(root.blockRow)
                    root.controller.requestOpenResource(root.embedSrc)
                }
            }
        }
    }
}
