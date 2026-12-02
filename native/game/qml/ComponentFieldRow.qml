pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "field-" + (componentKey.length > 0 ? componentKey + "-" : "") + fieldPath

    required property EditorController editor
    required property string componentKey
    required property string fieldPath
    required property string label
    required property string valueKind
    required property bool boolValue
    required property int intValue
    required property real doubleValue
    required property string stringValue
    required property real vecX
    required property real vecY
    required property real vecZ
    required property real vecW
    required property list<string> enumOptions
    required property bool hasMin
    required property real minValue
    required property bool hasMax
    required property real maxValue
    required property bool readOnly

    readonly property vector3d eulerDegrees: valueKind === "quat"
        ? editor.quaternionToEulerDegrees(vecX, vecY, vecZ, vecW)
        : Qt.vector3d(0, 0, 0)

    readonly property bool isSelectField: valueKind === "enum"
        || valueKind === "entityRef"
        || (valueKind === "assetRef" && enumOptions.length > 0)

    implicitHeight: rowLayout.implicitHeight + Ui.Metrics.xs

    function commitField(nextValue): void {
        if (root.readOnly) {
            return
        }
        if (root.componentKey.length === 0) {
            root.editor.editEntityField(root.fieldPath, nextValue)
        } else {
            root.editor.editComponentField(root.componentKey, root.fieldPath, nextValue)
        }
    }

    function commitEuler(pitch: real, yaw: real, roll: real): void {
        if (root.readOnly) {
            return
        }
        if (root.componentKey === "transform" && root.fieldPath === "rotation") {
            root.editor.setEntityRotationEuler(pitch, yaw, roll)
            return
        }
        const q = root.editor.eulerDegreesToQuaternion(pitch, yaw, roll)
        root.commitField([q.x, q.y, q.z, q.scalar])
    }

    function buildSelectOptions() {
        const items = []
        if (root.valueKind === "entityRef") {
            items.push({ label: qsTr("(None)"), value: "" })
            const tree = root.editor.entityTreeModel
            for (let i = 0; i < tree.count; ++i) {
                const idx = tree.index(i, 0)
                const isHdr = Boolean(tree.data(idx, EntityTreeModel.IsGroupHeaderRole))
                if (isHdr) {
                    continue
                }
                const id = String(tree.data(idx, EntityTreeModel.EntityIdRole))
                if (root.fieldPath === "parentId" && id === root.editor.selectedId) {
                    continue
                }
                const name = String(tree.data(idx, EntityTreeModel.NameRole))
                items.push({ label: name.length > 0 ? name : id, value: id })
            }
            return items
        }
        for (let i = 0; i < root.enumOptions.length; ++i) {
            const opt = root.enumOptions[i]
            items.push({ label: opt, value: opt })
        }
        return items
    }

    RowLayout {
        id: rowLayout
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: Ui.Metrics.md
        anchors.rightMargin: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        Ui.Text {
            Layout.preferredWidth: Ui.Metrics.xxxl * 3
            Layout.alignment: Qt.AlignVCenter
            text: root.label
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            tight: true
            elide: Text.ElideRight
        }

        Loader {
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
            sourceComponent: {
                if (root.valueKind === "bool") {
                    return boolEditor
                }
                if (root.isSelectField) {
                    return selectEditor
                }
                if (root.valueKind === "int" || root.valueKind === "double") {
                    return numberEditor
                }
                if (root.valueKind === "vec2") {
                    return vec2Editor
                }
                if (root.valueKind === "vec3") {
                    return vec3Editor
                }
                if (root.valueKind === "quat") {
                    return quatEditor
                }
                if (root.valueKind === "color") {
                    return colorEditor
                }
                return stringEditor
            }
        }
    }

    Component {
        id: boolEditor
        Item {
            implicitHeight: checkBox.implicitHeight
            Ui.CheckBox {
                id: checkBox
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                density: Ui.EditorButton.Compact
                checked: root.boolValue
                enabled: !root.readOnly
                accessibleName: root.label
                onCheckedChangedByUser: checked => root.commitField(checked)
            }
        }
    }

    Component {
        id: selectEditor
        Ui.Select {
            density: Ui.EditorButton.Compact
            readOnly: root.readOnly
            accessibleName: root.label
            value: root.stringValue
            options: {
                root.enumOptions
                root.editor.entityTreeModel.count
                root.editor.selectedId
                return root.buildSelectOptions()
            }
            onValueCommitted: nextVal => root.commitField(String(nextVal))
        }
    }

    Component {
        id: numberEditor
        Ui.NumberField {
            density: Ui.EditorButton.Compact
            integer: root.valueKind === "int"
            value: root.valueKind === "int" ? root.intValue : root.doubleValue
            from: root.hasMin ? root.minValue : -Infinity
            to: root.hasMax ? root.maxValue : Infinity
            stepSize: root.valueKind === "int" ? 1 : 0.1
            readOnly: root.readOnly
            accessibleName: root.label
            onValueCommitted: nextVal => root.commitField(root.valueKind === "int" ? Math.trunc(nextVal) : nextVal)
        }
    }

    Component {
        id: vec2Editor
        RowLayout {
            spacing: Ui.Metrics.xs

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.vecX
                stepSize: 0.1
                readOnly: root.readOnly
                accessibleName: root.label + " X"
                onValueCommitted: v => root.commitField([v, root.vecY])
            }

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.vecY
                stepSize: 0.1
                readOnly: root.readOnly
                accessibleName: root.label + " Y"
                onValueCommitted: v => root.commitField([root.vecX, v])
            }
        }
    }

    Component {
        id: vec3Editor
        RowLayout {
            spacing: Ui.Metrics.xs

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.vecX
                stepSize: 0.1
                readOnly: root.readOnly
                accessibleName: root.label + " X"
                onValueCommitted: v => root.commitField([v, root.vecY, root.vecZ])
            }

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.vecY
                stepSize: 0.1
                readOnly: root.readOnly
                accessibleName: root.label + " Y"
                onValueCommitted: v => root.commitField([root.vecX, v, root.vecZ])
            }

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.vecZ
                stepSize: 0.1
                readOnly: root.readOnly
                accessibleName: root.label + " Z"
                onValueCommitted: v => root.commitField([root.vecX, root.vecY, v])
            }
        }
    }

    Component {
        id: quatEditor
        RowLayout {
            spacing: Ui.Metrics.xs

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.eulerDegrees.x
                stepSize: 1
                readOnly: root.readOnly
                accessibleName: root.label + " Pitch"
                onValueCommitted: v => root.commitEuler(v, root.eulerDegrees.y, root.eulerDegrees.z)
            }

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.eulerDegrees.y
                stepSize: 1
                readOnly: root.readOnly
                accessibleName: root.label + " Yaw"
                onValueCommitted: v => root.commitEuler(root.eulerDegrees.x, v, root.eulerDegrees.z)
            }

            Ui.NumberField {
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                value: root.eulerDegrees.z
                stepSize: 1
                readOnly: root.readOnly
                accessibleName: root.label + " Roll"
                onValueCommitted: v => root.commitEuler(root.eulerDegrees.x, root.eulerDegrees.y, v)
            }
        }
    }

    Component {
        id: colorEditor
        Ui.ColorField {
            density: Ui.EditorButton.Compact
            value: root.stringValue
            readOnly: root.readOnly
            accessibleName: root.label
            onValueCommitted: nextColor => root.commitField(nextColor)
        }
    }

    Component {
        id: stringEditor
        Ui.TextField {
            density: Ui.EditorButton.Compact
            value: root.stringValue
            readOnly: root.readOnly
            placeholderText: root.valueKind === "assetRef" ? qsTr("Asset ID") : ""
            accessibleName: root.label
            onValueCommitted: nextText => root.commitField(nextText)
        }
    }
}
