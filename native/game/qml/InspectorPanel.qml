pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "inspectorPanel"

    required property EditorController editor

    property string mode: "fields"
    property string selectedAddKey: ""
    property string selectedBehaviorScriptId: ""

    signal editScriptRequested(string scriptId)

    function buildAddableOptions() {
        const model = root.editor.addableComponentModel
        const items = []
        for (let i = 0; i < model.count; ++i) {
            const idx = model.index(i, 0)
            const key = String(model.data(idx, AddableComponentModel.ComponentKeyRole))
            const name = String(model.data(idx, AddableComponentModel.DisplayNameRole))
            items.push({ label: name.length > 0 ? name : key, value: key })
        }
        return items
    }

    function effectiveAddKey(): string {
        const model = root.editor.addableComponentModel
        if (model.count === 0) {
            return ""
        }
        for (let i = 0; i < model.count; ++i) {
            const idx = model.index(i, 0)
            const key = String(model.data(idx, AddableComponentModel.ComponentKeyRole))
            if (key === root.selectedAddKey) {
                return key
            }
        }
        return String(model.data(model.index(0, 0), AddableComponentModel.ComponentKeyRole))
    }

    function addSelectedComponent(): void {
        const model = root.editor.addableComponentModel
        const targetKey = effectiveAddKey()
        if (targetKey.length === 0) {
            return
        }
        let defaultVariant = ""
        for (let i = 0; i < model.count; ++i) {
            const idx = model.index(i, 0)
            if (String(model.data(idx, AddableComponentModel.ComponentKeyRole)) === targetKey) {
                defaultVariant = String(model.data(idx, AddableComponentModel.DefaultVariantRole))
                break
            }
        }
        root.editor.addComponent(targetKey, defaultVariant)
    }

    function buildAttachableScripts() {
        const model = root.editor.scriptListModel
        const items = []
        for (let i = 0; i < model.count; ++i) {
            const id = String(model.data(model.index(i, 0), ScriptListModel.ScriptIdRole))
            if (!root.editor.isScriptAttachedToSelected(id)) {
                items.push({ label: id, value: id })
            }
        }
        return items
    }

    function effectiveBehaviorScript(): string {
        const opts = buildAttachableScripts()
        if (opts.length === 0) {
            return ""
        }
        for (let i = 0; i < opts.length; ++i) {
            if (opts[i].value === root.selectedBehaviorScriptId) {
                return opts[i].value
            }
        }
        return opts[0].value
    }

    function buildVariantOptions(opts) {
        const items = []
        for (let i = 0; i < opts.length; ++i) {
            items.push({ label: opts[i], value: opts[i] })
        }
        return items
    }

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            Ui.Text {
                Layout.fillWidth: true
                text: root.editor.is2D ? qsTr("2D Inspector") : qsTr("3D Inspector")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
                elide: Text.ElideRight
            }

            Ui.SegmentedControl {
                objectName: "inspectorModeControl"
                variant: Ui.SegmentedControl.Tray
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Inspector mode")
                value: root.mode
                options: [
                    { label: qsTr("Fields"), value: "fields", objectName: "inspectorModeFields" },
                    { label: qsTr("Game"), value: "game", objectName: "inspectorModeGame" },
                    { label: qsTr("JSON"), value: "json", objectName: "inspectorModeJson" }
                ]
                onValueCommitted: nextMode => root.mode = String(nextMode)
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        RowLayout {
            id: addComponentBar
            objectName: "addComponentBar"
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs
            visible: root.editor.hasSelection && root.mode === "fields"

            Ui.Select {
                id: addComponentBox
                objectName: "addComponentBox"
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Add component")
                enabled: root.editor.addableComponentModel.count > 0
                value: {
                    root.editor.addableComponentModel.count
                    root.editor.selectedId
                    root.selectedAddKey
                    return root.effectiveAddKey()
                }
                options: {
                    root.editor.addableComponentModel.count
                    root.editor.selectedId
                    return root.buildAddableOptions()
                }
                onValueCommitted: key => root.selectedAddKey = String(key)
            }

            Ui.EditorButton {
                id: addComponentButton
                objectName: "addComponentButton"
                text: qsTr("Add")
                density: Ui.EditorButton.Compact
                enabled: root.editor.addableComponentModel.count > 0
                accessibleName: qsTr("Add selected component")
                onClicked: root.addSelectedComponent()
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
            visible: addComponentBar.visible
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            GameSettingsTab {
                anchors.fill: parent
                visible: root.mode === "game"
                editor: root.editor
            }

            SceneSettingsSection {
                anchors.fill: parent
                visible: root.mode === "fields" && !root.editor.hasSelection
                editor: root.editor
            }

            Ui.EmptyState {
                anchors.centerIn: parent
                visible: root.mode === "json" && !root.editor.hasSelection
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 4, parent.width - Ui.Metrics.xl)
                title: qsTr("No entity selected")
                message: qsTr("Select an entity in the hierarchy or viewport to inspect its JSON.")
            }

            ColumnLayout {
                anchors.fill: parent
                spacing: 0
                visible: root.editor.hasSelection && root.mode === "fields"

                Ui.Banner {
                    objectName: "pausedRuntimeBanner"
                    Layout.fillWidth: true
                    Layout.margins: Ui.Metrics.sm
                    visible: root.editor.playing
                        && root.editor.paused
                        && root.editor.pausedRuntimeSummary.length > 0
                    status: Ui.Status.Info
                    message: root.editor.pausedRuntimeSummary
                }

                ListView {
                    id: schemaInspector
                    objectName: "schemaInspector"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.topMargin: Ui.Metrics.xs
                    Layout.bottomMargin: Ui.Metrics.xs
                    clip: true
                    spacing: Ui.Metrics.xs
                    reuseItems: true
                    cacheBuffer: 320
                    model: root.editor.inspectorModel
                    ScrollBar.vertical: Ui.ScrollBar {}

                    delegate: Item {
                        id: inspectorRow
                        required property int rowKind
                        required property string rowKey
                        required property string componentKey
                        required property string displayName
                        required property bool removable
                        required property bool expanded
                        required property string discriminatorField
                        required property string activeVariant
                        required property list<string> variantOptions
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
                        required property bool customWidget

                        objectName: rowKind === InspectorModel.ComponentHeaderRow
                            ? ("component-" + componentKey)
                            : ("inspectorRow-" + rowKey)
                        width: schemaInspector.width
                        implicitHeight: rowLoader.implicitHeight
                        height: implicitHeight

                        Loader {
                            id: rowLoader
                            width: parent.width
                            sourceComponent: {
                                if (inspectorRow.rowKind === InspectorModel.EntityHeaderRow) {
                                    return entityHeaderDelegate
                                }
                                if (inspectorRow.rowKind === InspectorModel.ComponentHeaderRow) {
                                    return componentHeaderDelegate
                                }
                                if (inspectorRow.rowKind === InspectorModel.CustomNoticeRow) {
                                    return customNoticeDelegate
                                }
                                return fieldRowDelegate
                            }
                        }

                        Component {
                            id: entityHeaderDelegate
                            Item {
                                implicitHeight: headerColumn.implicitHeight + Ui.Metrics.sm
                                ColumnLayout {
                                    id: headerColumn
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.verticalCenter: parent.verticalCenter
                                    anchors.leftMargin: Ui.Metrics.md
                                    anchors.rightMargin: Ui.Metrics.md
                                    spacing: Ui.Metrics.xs

                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: Ui.Metrics.xs

                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: qsTr("Entity · %1").arg(inspectorRow.stringValue)
                                            role: Ui.Typography.MonoCaption
                                            tone: Ui.Text.Secondary
                                            tight: true
                                            elide: Text.ElideRight
                                        }

                                        Ui.ToolbarIconButton {
                                            objectName: "deleteEntityButton"
                                            iconName: "deleteOutline"
                                            iconTone: Ui.Text.Error
                                            accessibleName: qsTr("Delete selected entity")
                                            onClicked: root.editor.deleteSelection()
                                        }
                                    }

                                    Ui.TextField {
                                        objectName: "entityNameField"
                                        Layout.fillWidth: true
                                        density: Ui.EditorButton.Compact
                                        value: inspectorRow.displayName
                                        placeholderText: qsTr("Entity name")
                                        accessibleName: qsTr("Entity name")
                                        onValueCommitted: nextName => root.editor.editEntityField("name", nextName)
                                    }
                                }
                            }
                        }

                        Component {
                            id: componentHeaderDelegate
                            ColumnLayout {
                                spacing: Ui.Metrics.xs

                                Ui.Separator {
                                    Layout.fillWidth: true
                                }

                                RowLayout {
                                    Layout.fillWidth: true
                                    Layout.leftMargin: Ui.Metrics.sm
                                    Layout.rightMargin: Ui.Metrics.md
                                    spacing: Ui.Metrics.xs

                                    Ui.EditorButton {
                                        objectName: "sectionToggle-" + inspectorRow.componentKey
                                        Layout.fillWidth: true
                                        variant: Ui.EditorButton.Flat
                                        density: Ui.EditorButton.Compact
                                        contentAlignment: Qt.AlignLeft
                                        iconName: inspectorRow.expanded ? "arrowDropDown" : "navigateNext"
                                        text: inspectorRow.displayName
                                        accessibleName: inspectorRow.displayName
                                        onClicked: root.editor.inspectorModel.toggleComponentExpanded(inspectorRow.componentKey)
                                    }

                                    Ui.Select {
                                        objectName: "variant-" + inspectorRow.componentKey
                                        visible: inspectorRow.variantOptions.length > 1
                                        density: Ui.EditorButton.Compact
                                        accessibleName: inspectorRow.displayName + " " + qsTr("variant")
                                        value: inspectorRow.activeVariant
                                        options: root.buildVariantOptions(inspectorRow.variantOptions)
                                        onValueCommitted: nextVar => root.editor.editComponentField(
                                            inspectorRow.componentKey,
                                            inspectorRow.discriminatorField,
                                            String(nextVar))
                                    }

                                    Ui.ToolbarIconButton {
                                        objectName: "remove-" + inspectorRow.componentKey
                                        visible: inspectorRow.removable
                                        iconName: "deleteOutline"
                                        accessibleName: qsTr("Remove %1").arg(inspectorRow.displayName)
                                        onClicked: root.editor.removeComponent(inspectorRow.componentKey)
                                    }
                                }
                            }
                        }

                        Component {
                            id: fieldRowDelegate
                            ComponentFieldRow {
                                editor: root.editor
                                componentKey: inspectorRow.componentKey
                                fieldPath: inspectorRow.fieldPath
                                label: inspectorRow.label
                                valueKind: inspectorRow.valueKind
                                boolValue: inspectorRow.boolValue
                                intValue: inspectorRow.intValue
                                doubleValue: inspectorRow.doubleValue
                                stringValue: inspectorRow.stringValue
                                vecX: inspectorRow.vecX
                                vecY: inspectorRow.vecY
                                vecZ: inspectorRow.vecZ
                                vecW: inspectorRow.vecW
                                enumOptions: inspectorRow.enumOptions
                                hasMin: inspectorRow.hasMin
                                minValue: inspectorRow.minValue
                                hasMax: inspectorRow.hasMax
                                maxValue: inspectorRow.maxValue
                                readOnly: inspectorRow.readOnly
                            }
                        }

                        Component {
                            id: customNoticeDelegate
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: Ui.Metrics.sm

                                Item {
                                    Layout.preferredWidth: Ui.Metrics.sm
                                }

                                Ui.Text {
                                    Layout.fillWidth: true
                                    text: inspectorRow.label
                                    role: Ui.Typography.SansCaption
                                    tone: Ui.Text.Secondary
                                    wrapMode: Text.WordWrap
                                }

                                Ui.EditorButton {
                                    variant: Ui.EditorButton.Flat
                                    density: Ui.EditorButton.Compact
                                    text: qsTr("JSON")
                                    accessibleName: qsTr("Open JSON view")
                                    onClicked: root.mode = "json"
                                }

                                Item {
                                    Layout.preferredWidth: Ui.Metrics.sm
                                }
                            }
                        }
                    }
                }

                Ui.Separator {
                    Layout.fillWidth: true
                    visible: root.editor.particleEmitterModel.hasParticlesComponent
                }

                ParticleEditor {
                    Layout.fillWidth: true
                    Layout.margins: Ui.Metrics.sm
                    visible: root.editor.particleEmitterModel.hasParticlesComponent
                    editor: root.editor
                }

                Ui.Separator {
                    Layout.fillWidth: true
                }

                ColumnLayout {
                    id: behaviorsStrip
                    objectName: "inspectorBehaviorsStrip"
                    Layout.fillWidth: true
                    Layout.margins: Ui.Metrics.sm
                    spacing: Ui.Metrics.xs

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Ui.Metrics.xs

                        Ui.Text {
                            text: qsTr("Behaviors")
                            role: Ui.Typography.SansCaption
                            weight: Font.DemiBold
                            tone: Ui.Text.Secondary
                            tight: true
                        }

                        Ui.Select {
                            id: addBehaviorSelect
                            objectName: "addBehaviorSelect"
                            Layout.fillWidth: true
                            density: Ui.EditorButton.Compact
                            accessibleName: qsTr("Attach behavior script")
                            enabled: options.length > 0
                            value: {
                                root.editor.scriptListModel.count
                                root.editor.selectedEntityScripts
                                root.selectedBehaviorScriptId
                                return root.effectiveBehaviorScript()
                            }
                            options: {
                                root.editor.scriptListModel.count
                                root.editor.selectedEntityScripts
                                return root.buildAttachableScripts()
                            }
                            onValueCommitted: scriptId => root.selectedBehaviorScriptId = String(scriptId)
                        }

                        Ui.EditorButton {
                            objectName: "addBehaviorButton"
                            density: Ui.EditorButton.Compact
                            text: qsTr("Attach")
                            enabled: addBehaviorSelect.options.length > 0
                            onClicked: {
                                const target = root.effectiveBehaviorScript()
                                if (target.length > 0) {
                                    root.editor.addBehaviorScript(root.editor.selectedId, target)
                                }
                            }
                        }
                    }

                    Repeater {
                        model: root.editor.selectedEntityScripts

                        delegate: RowLayout {
                            id: behaviorRow
                            required property int index
                            required property string modelData

                            Layout.fillWidth: true
                            spacing: Ui.Metrics.micro

                            Ui.Icon {
                                name: "code"
                                size: Ui.Metrics.iconXs
                                tone: Ui.Text.Secondary
                            }

                            Ui.Text {
                                Layout.fillWidth: true
                                text: behaviorRow.modelData
                                role: Ui.Typography.MonoCaption
                                tight: true
                                elide: Text.ElideRight
                            }

                            Ui.ToolbarIconButton {
                                objectName: "behaviorUp-" + behaviorRow.modelData
                                iconName: "arrowUpward"
                                enabled: behaviorRow.index > 0
                                accessibleName: qsTr("Move behavior up")
                                onClicked: root.editor.moveBehaviorScript(
                                    root.editor.selectedId,
                                    behaviorRow.index,
                                    behaviorRow.index - 1)
                            }

                            Ui.ToolbarIconButton {
                                objectName: "behaviorDown-" + behaviorRow.modelData
                                iconName: "arrowDownward"
                                enabled: behaviorRow.index + 1 < root.editor.selectedEntityScripts.length
                                accessibleName: qsTr("Move behavior down")
                                onClicked: root.editor.moveBehaviorScript(
                                    root.editor.selectedId,
                                    behaviorRow.index,
                                    behaviorRow.index + 1)
                            }

                            Ui.ToolbarIconButton {
                                objectName: "behaviorEdit-" + behaviorRow.modelData
                                iconName: "editOutlined"
                                accessibleName: qsTr("Edit script %1").arg(behaviorRow.modelData)
                                onClicked: root.editScriptRequested(behaviorRow.modelData)
                            }

                            Ui.ToolbarIconButton {
                                objectName: "behaviorRemove-" + behaviorRow.modelData
                                iconName: "deleteOutline"
                                iconTone: Ui.Text.Error
                                accessibleName: qsTr("Remove behavior %1").arg(behaviorRow.modelData)
                                onClicked: root.editor.removeBehaviorScript(
                                    root.editor.selectedId,
                                    behaviorRow.modelData)
                            }
                        }
                    }
                }
            }

            ColumnLayout {
                anchors.fill: parent
                anchors.margins: Ui.Metrics.sm
                visible: root.editor.hasSelection && root.mode === "json"
                spacing: Ui.Metrics.sm

                ScrollView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    ScrollBar.vertical: Ui.ScrollBar {}
                    ScrollBar.horizontal: Ui.ScrollBar {}

                    Ui.TextArea {
                        id: inspector
                        objectName: "entityInspector"
                        role: Ui.Typography.MonoCode
                        wrapMode: TextEdit.NoWrap
                        selectByMouse: true
                        accessibleName: qsTr("Selected entity JSON")
                        value: {
                            root.editor.revision
                            root.editor.selectedId
                            return root.editor.selectedJson()
                        }
                    }
                }

                Ui.EditorButton {
                    objectName: "applyJsonButton"
                    Layout.fillWidth: true
                    variant: Ui.EditorButton.Primary
                    density: Ui.EditorButton.Compact
                    text: root.editor.playing ? qsTr("Apply and restart play") : qsTr("Apply JSON")
                    enabled: root.editor.hasSelection
                    onClicked: root.editor.editEntity(inspector.text)
                }
            }
        }
    }
}
