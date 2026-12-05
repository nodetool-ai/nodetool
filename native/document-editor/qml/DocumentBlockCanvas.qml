pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "documentBlockCanvas"

    required property DocumentController controller
    required property MarkdownBlockModel blocksModel
    property bool readOnly: false
    property real zoom: controller.zoom
    property string paperTheme: controller.paperTheme
    property BlockRichTextHelper activeHelper: null

    property Component mediaPlayer: null
    property Component timelineEmbed: null
    property Component shotEmbed: null
    property Component scriptEmbed: null
    property Component model3dEmbed: null

    signal selectionAssistRequested(Item anchorItem)
    signal focusRowRequested(int targetRow, bool atEnd)

    readonly property color paperColor:
        root.paperTheme === "white"
            ? Ui.Theme.surfacePanel
            : (root.paperTheme === "gray" ? Ui.Theme.surfaceOverlay : Ui.Theme.surfaceCanvas)
    readonly property bool showPaperBorder: root.paperTheme !== "theme"

    color: Ui.Theme.surfaceCanvas
    clip: true

    function scrollToRow(row: int): void {
        if (row < 0 || row >= root.blocksModel.count) {
            return
        }
        blockList.positionViewAtIndex(row, ListView.Contain)
        if (!root.readOnly) {
            root.controller.setActiveBlock(row)
        }
    }

    function focusBlockRow(row: int, atEnd: bool): void {
        if (row < 0 || row >= root.blocksModel.count) {
            return
        }
        blockList.positionViewAtIndex(row, ListView.Contain)
        root.controller.setActiveBlock(row)
        root.focusRowRequested(row, atEnd)
    }

    Rectangle {
        id: paperSheet
        objectName: "documentPaperSheet"
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.topMargin: root.showPaperBorder ? Ui.Metrics.md : 0
        anchors.bottomMargin: root.showPaperBorder ? Ui.Metrics.md : 0
        width: Math.min(parent.width - (root.showPaperBorder ? Ui.Metrics.xl : 0),
                        Math.round(Ui.Metrics.dialogWidth * root.zoom + Ui.Metrics.xxl))
        color: root.paperColor
        radius: root.showPaperBorder ? Ui.Metrics.radiusCard : 0
        border.width: root.showPaperBorder ? Ui.Metrics.border : 0
        border.color: Ui.Theme.borderSubtle

        Ui.EmptyState {
            objectName: "documentCanvasEmpty"
            anchors.centerIn: parent
            visible: root.blocksModel.count === 0
            title: root.readOnly ? qsTr("Empty snapshot") : qsTr("Empty document")
            message: root.readOnly
                ? qsTr("This snapshot has no content.")
                : qsTr("Add a paragraph to start writing.")
            actionText: root.readOnly ? "" : qsTr("Add paragraph")
            onActionTriggered: {
                const id = root.blocksModel.insertBlockAt(0, "")
                root.controller.setActiveBlockById(id)
            }
        }

        ListView {
            id: blockList
            objectName: "documentBlockList"
            anchors.fill: parent
            anchors.margins: Ui.Metrics.lg
            visible: root.blocksModel.count > 0
            clip: true
            spacing: Ui.Metrics.sm
            boundsBehavior: Flickable.StopAtBounds
            model: root.blocksModel

            Ui.ScrollBar.vertical: Ui.ScrollBar {}

            delegate: Item {
                id: blockDelegate
                required property int index
                required property string blockId
                required property string kind
                required property string sourceText
                required property int headingLevel
                required property string listType
                required property string codeLanguage
                required property string codeBody
                required property int tableRowCount
                required property int tableColumnCount
                required property string embedSrc
                required property string embedAlt
                required property string embedTitle
                required property string embedKind
                required property string resourceKind
                required property string resourceId
                required property string resourceSubTarget
                required property bool rawPreserved
                required property string changeKind
                required property bool selected

                readonly property bool isTextBlock:
                    kind === "paragraph" || kind === "heading" || kind === "quote" || kind === "list"
                readonly property bool isHighlighted:
                    selected || (!root.readOnly && root.controller.persistentSelectionActive
                                 && index === root.controller.activeBlockRow)
                readonly property bool hasChangeMark:
                    changeKind === "modified" || changeKind === "inserted"

                objectName: "blockRow_" + index
                width: blockList.width
                height: frameRect.implicitHeight

                Rectangle {
                    id: frameRect
                    anchors.left: parent.left
                    anchors.right: parent.right
                    implicitHeight: delegateRow.implicitHeight + Ui.Metrics.xs + Ui.Metrics.xs
                    radius: Ui.Metrics.radiusControl
                    color: blockDelegate.isHighlighted ? Ui.Theme.actionSelected : "transparent"
                    border.width: blockDelegate.isHighlighted ? Ui.Metrics.border : 0
                    border.color: Ui.Theme.borderFocus

                    RowLayout {
                        id: delegateRow
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.xs
                        spacing: Ui.Metrics.sm

                        Rectangle {
                            objectName: "blockChangeGutter_" + blockDelegate.index
                            visible: blockDelegate.hasChangeMark
                            Layout.preferredWidth: Ui.Metrics.xs
                            Layout.fillHeight: true
                            radius: Ui.Metrics.micro
                            color: Ui.Theme.statusInfo
                        }

                        Loader {
                            id: kindLoader
                            Layout.fillWidth: true
                            sourceComponent: {
                                if (blockDelegate.isTextBlock) return textBlockComponent
                                if (blockDelegate.kind === "fence") return codeBlockComponent
                                if (blockDelegate.kind === "table") return tableBlockComponent
                                if (blockDelegate.kind === "embed") return embedBlockComponent
                                if (blockDelegate.kind === "rule") return ruleBlockComponent
                                return rawBlockComponent
                            }
                        }
                    }
                }

                Component {
                    id: textBlockComponent
                    DocumentTextBlock {
                        id: textBlock
                        controller: root.controller
                        blocks: root.blocksModel
                        blockRow: blockDelegate.index
                        blockId: blockDelegate.blockId
                        kind: blockDelegate.kind
                        sourceText: blockDelegate.sourceText
                        headingLevel: blockDelegate.headingLevel
                        listType: blockDelegate.listType
                        readOnly: root.readOnly
                        zoom: root.zoom
                        onHelperActivated: (h, row) => {
                            if (!root.readOnly) {
                                root.activeHelper = h
                                root.controller.setActiveBlock(row)
                            }
                        }
                        onHelperDeactivated: h => {
                            if (root.activeHelper === h) {
                                root.activeHelper = null
                            }
                        }
                        onFocusBlockRequested: (targetRow, atEnd) => root.focusBlockRow(targetRow, atEnd)
                        onSelectionAssistRequested: anchorItem => root.selectionAssistRequested(anchorItem)

                        Connections {
                            target: root
                            function onFocusRowRequested(targetRow: int, atEnd: bool): void {
                                if (targetRow === textBlock.blockRow) {
                                    textBlock.focusAt(atEnd)
                                }
                            }
                        }
                    }
                }

                Component {
                    id: codeBlockComponent
                    DocumentCodeBlock {
                        controller: root.controller
                        blocks: root.blocksModel
                        blockRow: blockDelegate.index
                        blockId: blockDelegate.blockId
                        codeLanguage: blockDelegate.codeLanguage
                        codeBody: blockDelegate.codeBody
                        readOnly: root.readOnly
                    }
                }

                Component {
                    id: tableBlockComponent
                    DocumentTableBlock {
                        controller: root.controller
                        blocks: root.blocksModel
                        blockRow: blockDelegate.index
                        blockId: blockDelegate.blockId
                        sourceText: blockDelegate.sourceText
                        tableRowCount: blockDelegate.tableRowCount
                        tableColumnCount: blockDelegate.tableColumnCount
                        readOnly: root.readOnly
                    }
                }

                Component {
                    id: embedBlockComponent
                    DocumentEmbedBlock {
                        controller: root.controller
                        blockRow: blockDelegate.index
                        blockId: blockDelegate.blockId
                        embedSrc: blockDelegate.embedSrc
                        embedAlt: blockDelegate.embedAlt
                        embedTitle: blockDelegate.embedTitle
                        embedKind: blockDelegate.embedKind
                        resourceKind: blockDelegate.resourceKind
                        resourceId: blockDelegate.resourceId
                        resourceSubTarget: blockDelegate.resourceSubTarget
                        mediaPlayer: root.mediaPlayer
                        timelineEmbed: root.timelineEmbed
                        shotEmbed: root.shotEmbed
                        scriptEmbed: root.scriptEmbed
                        model3dEmbed: root.model3dEmbed
                    }
                }

                Component {
                    id: ruleBlockComponent
                    Ui.ListRow {
                        objectName: "ruleBlock_" + blockDelegate.index
                        accessibleName: qsTr("Horizontal rule")
                        enabled: !root.readOnly
                        active: !root.readOnly && root.controller.activeBlockRow === blockDelegate.index
                        onClicked: root.controller.setActiveBlock(blockDelegate.index)

                        Ui.Separator {
                            width: parent.width
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                }

                Component {
                    id: rawBlockComponent
                    DocumentRawBlock {
                        controller: root.controller
                        blocks: root.blocksModel
                        blockRow: blockDelegate.index
                        blockId: blockDelegate.blockId
                        kind: blockDelegate.kind
                        sourceText: blockDelegate.sourceText
                        readOnly: root.readOnly
                    }
                }
            }
        }
    }
}
