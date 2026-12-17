import QtQuick
import NodeTool.UiPrimitives as Ui

// Library text. Server names and errors show literally.
Ui.Text {
    role: Ui.Typography.SansLabel
    tone: Ui.Text.Secondary
    wrapMode: Text.Wrap
    textFormat: Text.PlainText
}
