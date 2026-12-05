pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentToolbar"

    required property DocumentController controller
    property BlockRichTextHelper activeHelper: null

    signal linkRequested(Item anchorItem)
    signal embedRequested()

    readonly property int targetRow: root.controller.activeBlockRow >= 0
        ? root.controller.activeBlockRow
        : (root.controller.blocks.count > 0 ? 0 : -1)
    readonly property string activeKind: root.controller.focusedBlockKind
    readonly property int activeHeading: root.controller.focusedHeadingLevel
    readonly property string activeListType: root.targetRow >= 0
        ? root.controller.blocks.listTypeAt(root.targetRow)
        : ""
    readonly property bool isListBlock: root.activeKind === "list"

    variant: Ui.Surface.Panel
    implicitHeight: toolbarFlow.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

    function ensureTargetRow(): int {
        if (root.targetRow >= 0) {
            return root.targetRow
        }
        root.controller.blocks.insertBlockAt(0, "")
        root.controller.setActiveBlock(0)
        return 0
    }

    function insertRowAfterActive(): int {
        return root.targetRow >= 0 ? root.targetRow + 1 : root.controller.blocks.count
    }

    Flow {
        id: toolbarFlow
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: Ui.Metrics.md
        anchors.rightMargin: Ui.Metrics.md
        spacing: Ui.Metrics.xs

        Ui.ToolbarIconButton {
            objectName: "toolbarUndoButton"
            iconName: "undo"
            enabled: root.controller.canUndo
            accessibleName: qsTr("Undo")
            shortcutText: "Mod+Z"
            onClicked: root.controller.undo()
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarRedoButton"
            iconName: "redo"
            enabled: root.controller.canRedo
            accessibleName: qsTr("Redo")
            shortcutText: "Mod+Shift+Z"
            onClicked: root.controller.redo()
        }

        Ui.Separator {
            orientation: Qt.Vertical
            height: Ui.Metrics.compact
        }

        Ui.EditorButton {
            objectName: "toolbarParagraphButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "P"
            active: root.activeKind === "paragraph"
            accessibleName: qsTr("Paragraph")
            shortcutText: "Mod+Alt+0"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.setBlockKind(row, "paragraph", 0)
            }
        }

        Ui.EditorButton {
            objectName: "toolbarH1Button"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "H1"
            active: root.activeKind === "heading" && root.activeHeading === 1
            accessibleName: qsTr("Heading 1")
            shortcutText: "Mod+Alt+1"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.setBlockKind(row, "heading", 1)
            }
        }

        Ui.EditorButton {
            objectName: "toolbarH2Button"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "H2"
            active: root.activeKind === "heading" && root.activeHeading === 2
            accessibleName: qsTr("Heading 2")
            shortcutText: "Mod+Alt+2"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.setBlockKind(row, "heading", 2)
            }
        }

        Ui.EditorButton {
            objectName: "toolbarH3Button"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "H3"
            active: root.activeKind === "heading" && root.activeHeading === 3
            accessibleName: qsTr("Heading 3")
            shortcutText: "Mod+Alt+3"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.setBlockKind(row, "heading", 3)
            }
        }

        Ui.Separator {
            orientation: Qt.Vertical
            height: Ui.Metrics.compact
        }

        Ui.EditorButton {
            objectName: "toolbarBoldButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "B"
            enabled: root.activeHelper !== null
            active: root.activeHelper !== null && root.activeHelper.bold
            accessibleName: qsTr("Bold")
            shortcutText: "Mod+B"
            onClicked: if (root.activeHelper) root.activeHelper.toggleBold()
        }

        Ui.EditorButton {
            objectName: "toolbarItalicButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "I"
            enabled: root.activeHelper !== null
            active: root.activeHelper !== null && root.activeHelper.italic
            accessibleName: qsTr("Italic")
            shortcutText: "Mod+I"
            onClicked: if (root.activeHelper) root.activeHelper.toggleItalic()
        }

        Ui.EditorButton {
            objectName: "toolbarStrikeButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: "S"
            enabled: root.activeHelper !== null
            active: root.activeHelper !== null && root.activeHelper.strikethrough
            accessibleName: qsTr("Strikethrough")
            shortcutText: "Mod+Shift+X"
            onClicked: if (root.activeHelper) root.activeHelper.toggleStrikethrough()
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarInlineCodeButton"
            iconName: "code"
            enabled: root.activeHelper !== null
            active: root.activeHelper !== null && root.activeHelper.inlineCode
            accessibleName: qsTr("Inline code")
            shortcutText: "Mod+E"
            onClicked: if (root.activeHelper) root.activeHelper.toggleInlineCode()
        }

        Ui.ToolbarIconButton {
            id: linkButton
            objectName: "toolbarLinkButton"
            iconName: "link"
            enabled: root.activeHelper !== null
            active: root.activeHelper !== null && root.activeHelper.linkUrl !== ""
            accessibleName: qsTr("Insert link")
            shortcutText: "Mod+K"
            onClicked: root.linkRequested(linkButton)
        }

        Ui.Separator {
            orientation: Qt.Vertical
            height: Ui.Metrics.compact
        }

        Ui.EditorButton {
            objectName: "toolbarBulletListButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: qsTr("Bullet")
            active: root.isListBlock && root.activeListType === "bullet"
            accessibleName: qsTr("Bullet list")
            shortcutText: "Mod+Shift+8"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.toggleListType(row, "bullet")
            }
        }

        Ui.EditorButton {
            objectName: "toolbarNumberedListButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: qsTr("1. List")
            active: root.isListBlock && root.activeListType === "numbered"
            accessibleName: qsTr("Numbered list")
            shortcutText: "Mod+Shift+7"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.toggleListType(row, "numbered")
            }
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarCheckListButton"
            iconName: "checklist"
            active: root.isListBlock && root.activeListType === "check"
            accessibleName: qsTr("Checklist")
            shortcutText: "Mod+Shift+9"
            onClicked: {
                const row = root.ensureTargetRow()
                root.controller.blocks.toggleListType(row, "check")
            }
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarOutdentButton"
            iconName: "arrowBack"
            enabled: root.isListBlock && root.targetRow >= 0
            accessibleName: qsTr("Outdent list item")
            onClicked: {
                if (root.targetRow >= 0) {
                    root.controller.blocks.indentListBlock(root.targetRow, -1)
                }
            }
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarIndentButton"
            iconName: "arrowForward"
            enabled: root.isListBlock && root.targetRow >= 0
            accessibleName: qsTr("Indent list item")
            onClicked: {
                if (root.targetRow >= 0) {
                    root.controller.blocks.indentListBlock(root.targetRow, 1)
                }
            }
        }

        Ui.Separator {
            orientation: Qt.Vertical
            height: Ui.Metrics.compact
        }

        Ui.EditorButton {
            objectName: "toolbarQuoteButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            text: qsTr("Quote")
            active: root.activeKind === "quote"
            accessibleName: qsTr("Blockquote")
            onClicked: {
                const row = root.ensureTargetRow()
                const nextKind = root.activeKind === "quote" ? "paragraph" : "quote"
                root.controller.blocks.setBlockKind(row, nextKind, 0)
            }
        }

        Ui.EditorButton {
            objectName: "toolbarCodeBlockButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            iconName: "code"
            text: qsTr("Code")
            accessibleName: qsTr("Insert code block")
            onClicked: {
                const insertAt = root.insertRowAfterActive()
                const id = root.controller.blocks.insertBlockAt(insertAt, "```\n\n```")
                root.controller.setActiveBlockById(id)
            }
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarTableButton"
            iconName: "viewColumn"
            accessibleName: qsTr("Insert table")
            onClicked: {
                const insertAt = root.insertRowAfterActive()
                const id = root.controller.blocks.insertTableAt(insertAt, 3, 3)
                root.controller.setActiveBlockById(id)
            }
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarEmbedButton"
            iconName: "image"
            accessibleName: qsTr("Insert embed")
            onClicked: root.embedRequested()
        }

        Ui.ToolbarIconButton {
            objectName: "toolbarRuleButton"
            iconName: "remove"
            accessibleName: qsTr("Insert horizontal rule")
            onClicked: {
                const insertAt = root.insertRowAfterActive()
                const id = root.controller.blocks.insertRuleAt(insertAt)
                root.controller.setActiveBlockById(id)
            }
        }
    }
}
