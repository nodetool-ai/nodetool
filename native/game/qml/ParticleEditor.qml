pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

ColumnLayout {
    id: root
    objectName: "particleEditor"

    required property EditorController editor
    property string selectedEmitterId: ""
    property int modelSyncSeq: 0

    readonly property ParticleEmitterModel emitterModel: editor.particleEmitterModel
    readonly property real fieldLabelWidth: Ui.Metrics.xxxl * 2 + Ui.Metrics.md

    readonly property int activeRow: {
        root.modelSyncSeq
        root.emitterModel.count
        root.editor.selectedId
        if (root.emitterModel.count === 0) {
            return -1
        }
        const matched = root.emitterModel.rowForEmitter(root.selectedEmitterId)
        return matched >= 0 ? matched : 0
    }

    readonly property string activeEmitterId: root.activeRow >= 0
        ? String(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.EmitterIdRole))
        : ""
    readonly property bool activePlayOnStart: root.activeRow >= 0
        ? Boolean(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.PlayOnStartRole))
        : true
    readonly property real activeDuration: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.DurationRole))
        : 1.0
    readonly property bool activeLoop: root.activeRow >= 0
        ? Boolean(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.LoopRole))
        : true
    readonly property real activeRate: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.RateRole))
        : 10.0
    readonly property int activeMaxParticles: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.MaxParticlesRole))
        : 256
    readonly property string activeShapeKind: root.activeRow >= 0
        ? String(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.ShapeKindRole))
        : "point"
    readonly property string activeSpace: root.activeRow >= 0
        ? String(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.SpaceRole))
        : "world"
    readonly property real activeLifetimeMin: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.LifetimeMinRole))
        : 0.5
    readonly property real activeLifetimeMax: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.LifetimeMaxRole))
        : 1.0
    readonly property real activeSpeedMin: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.SpeedMinRole))
        : 1.0
    readonly property real activeSpeedMax: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.SpeedMaxRole))
        : 3.0
    readonly property real activeSizeMin: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.SizeMinRole))
        : 0.1
    readonly property real activeSizeMax: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.SizeMaxRole))
        : 0.25
    readonly property string activeColorHex: root.activeRow >= 0
        ? String(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.ColorRole))
        : ""
    readonly property real activeOpacity: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.OpacityRole))
        : 1.0
    readonly property real activeGravityX: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.GravityXRole))
        : 0.0
    readonly property real activeGravityY: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.GravityYRole))
        : 0.0
    readonly property real activeGravityZ: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.GravityZRole))
        : 0.0
    readonly property real activeDrag: root.activeRow >= 0
        ? Number(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.DragRole))
        : 0.0
    readonly property string activeBlend: root.activeRow >= 0
        ? String(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.BlendRole))
        : "alpha"
    readonly property bool activeUnlit: root.activeRow >= 0
        ? Boolean(root.emitterModel.data(root.emitterModel.index(root.activeRow, 0), ParticleEmitterModel.UnlitRole))
        : false

    function buildEmitterOptions() {
        const items = []
        for (let i = 0; i < root.emitterModel.count; ++i) {
            const id = String(root.emitterModel.data(root.emitterModel.index(i, 0), ParticleEmitterModel.EmitterIdRole))
            items.push({ label: id, value: id })
        }
        return items
    }

    spacing: Ui.Metrics.xs

    Connections {
        target: root.emitterModel
        function onDataChanged(): void {
            root.modelSyncSeq += 1
        }
        function onRowsInserted(): void {
            root.modelSyncSeq += 1
        }
        function onRowsRemoved(): void {
            root.modelSyncSeq += 1
        }
        function onCountChanged(): void {
            root.modelSyncSeq += 1
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs

        Ui.Icon {
            name: "autoAwesome"
            size: Ui.Metrics.iconXs
            tone: Ui.Text.Secondary
        }

        Ui.Text {
            Layout.fillWidth: true
            text: qsTr("Particle Emitters (%1)").arg(root.emitterModel.count)
            role: Ui.Typography.SansCaption
            weight: Font.DemiBold
            tone: Ui.Text.Secondary
            tight: true
            elide: Text.ElideRight
        }

        Ui.MenuButton {
            objectName: "particleAddPresetButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            iconName: "add"
            text: qsTr("Preset")
            enabled: root.emitterModel.count < 8
            accessibleName: qsTr("Add particle emitter from preset")
            menuComponent: Component {
                Ui.ContextMenu {
                    objectName: "particleAddPresetMenu"
                    entries: [
                        { id: "sparks", label: qsTr("Sparks") },
                        { id: "smoke", label: qsTr("Smoke") },
                        { id: "fire", label: qsTr("Fire") },
                        { id: "rain", label: qsTr("Rain") },
                        { id: "magic", label: qsTr("Magic") }
                    ]
                    onEntryTriggered: presetId => root.editor.addParticleEmitter(presetId)
                }
            }
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        visible: root.activeRow >= 0

        Ui.Select {
            id: emitterSelect
            objectName: "particleEmitterSelect"
            Layout.fillWidth: true
            density: Ui.EditorButton.Compact
            accessibleName: qsTr("Selected particle emitter")
            value: root.activeEmitterId
            options: {
                root.modelSyncSeq
                root.emitterModel.count
                return root.buildEmitterOptions()
            }
            onValueCommitted: nextId => root.selectedEmitterId = String(nextId)
        }

        Ui.MenuButton {
            objectName: "particleApplyPresetButton"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            text: qsTr("Apply")
            accessibleName: qsTr("Apply preset to selected emitter")
            menuComponent: Component {
                Ui.ContextMenu {
                    objectName: "particleApplyPresetMenu"
                    entries: [
                        { id: "sparks", label: qsTr("Sparks") },
                        { id: "smoke", label: qsTr("Smoke") },
                        { id: "fire", label: qsTr("Fire") },
                        { id: "rain", label: qsTr("Rain") },
                        { id: "magic", label: qsTr("Magic") }
                    ]
                    onEntryTriggered: presetId => root.editor.applyParticlePreset(root.activeEmitterId, presetId)
                }
            }
        }

        Ui.ToolbarIconButton {
            objectName: "particleRemoveEmitterButton"
            iconName: "deleteOutline"
            iconTone: Ui.Text.Error
            accessibleName: qsTr("Remove selected particle emitter")
            onClicked: root.editor.removeParticleEmitter(root.activeEmitterId)
        }
    }

    Ui.ScrollArea {
        Layout.fillWidth: true
        Layout.preferredHeight: Math.min(Ui.Metrics.xxxl * 8, fieldsColumn.implicitHeight + Ui.Metrics.sm)
        visible: root.activeRow >= 0

        ColumnLayout {
            id: fieldsColumn
            width: parent.width - Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Ui.Toggle {
                    objectName: "particlePlayOnStartToggle"
                    text: qsTr("Play on start")
                    checked: root.activePlayOnStart
                    accessibleName: qsTr("Play emitter on start")
                    onCheckedChangedByUser: nextVal => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "playOnStart", nextVal)
                }

                Ui.Toggle {
                    objectName: "particleLoopToggle"
                    text: qsTr("Loop")
                    checked: root.activeLoop
                    accessibleName: qsTr("Loop emitter")
                    onCheckedChangedByUser: nextVal => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "loop", nextVal)
                }

                Item {
                    Layout.fillWidth: true
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Rate / Dur")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "particleRateField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeRate
                    from: 0
                    to: 1000
                    stepSize: 1
                    accessibleName: qsTr("Emission rate")
                    onValueCommitted: v => root.editor.editParticleEmitterField(root.activeEmitterId, "rate", v)
                }

                Ui.NumberField {
                    objectName: "particleDurationField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeDuration
                    from: 0.01
                    to: 600
                    stepSize: 0.1
                    unit: "s"
                    accessibleName: qsTr("Emitter duration")
                    onValueCommitted: v => root.editor.editParticleEmitterField(root.activeEmitterId, "duration", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Max / Drag")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "particleMaxField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeMaxParticles
                    from: 1
                    to: 4096
                    stepSize: 16
                    integer: true
                    accessibleName: qsTr("Max particles")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "maxParticles", Math.round(v))
                }

                Ui.NumberField {
                    objectName: "particleDragField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeDrag
                    from: 0
                    to: 100
                    stepSize: 0.1
                    accessibleName: qsTr("Particle drag")
                    onValueCommitted: v => root.editor.editParticleEmitterField(root.activeEmitterId, "drag", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Shape / Space")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.Select {
                    objectName: "particleShapeSelect"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Emitter shape")
                    value: root.activeShapeKind
                    options: [
                        { label: qsTr("Point"), value: "point" },
                        { label: qsTr("Sphere"), value: "sphere" },
                        { label: qsTr("Cone"), value: "cone" },
                        { label: qsTr("Box"), value: "box" }
                    ]
                    onValueCommitted: nextVal => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "shapeKind", String(nextVal))
                }

                Ui.Select {
                    objectName: "particleSpaceSelect"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Simulation space")
                    value: root.activeSpace
                    options: [
                        { label: qsTr("World"), value: "world" },
                        { label: qsTr("Local"), value: "local" }
                    ]
                    onValueCommitted: nextVal => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "space", String(nextVal))
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Lifetime")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "particleLifetimeMinField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeLifetimeMin
                    from: 0.01
                    to: 60
                    stepSize: 0.1
                    accessibleName: qsTr("Lifetime minimum")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "lifetimeMin", v)
                }

                Ui.NumberField {
                    objectName: "particleLifetimeMaxField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeLifetimeMax
                    from: 0.01
                    to: 60
                    stepSize: 0.1
                    accessibleName: qsTr("Lifetime maximum")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "lifetimeMax", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Speed")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "particleSpeedMinField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeSpeedMin
                    from: 0
                    to: 1000
                    stepSize: 0.25
                    accessibleName: qsTr("Speed minimum")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "speedMin", v)
                }

                Ui.NumberField {
                    objectName: "particleSpeedMaxField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeSpeedMax
                    from: 0
                    to: 1000
                    stepSize: 0.25
                    accessibleName: qsTr("Speed maximum")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "speedMax", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Size")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "particleSizeMinField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeSizeMin
                    from: 0
                    to: 1000
                    stepSize: 0.05
                    accessibleName: qsTr("Size minimum")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "sizeMin", v)
                }

                Ui.NumberField {
                    objectName: "particleSizeMaxField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeSizeMax
                    from: 0
                    to: 1000
                    stepSize: 0.05
                    accessibleName: qsTr("Size maximum")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "sizeMax", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Color")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.ColorField {
                    objectName: "particleColorField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeColorHex
                    accessibleName: qsTr("Particle color")
                    onValueCommitted: nextColor => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "color", nextColor)
                }

                Ui.NumberField {
                    objectName: "particleOpacityField"
                    Layout.preferredWidth: Ui.Metrics.xxxl * 2
                    density: Ui.EditorButton.Compact
                    value: root.activeOpacity
                    from: 0
                    to: 1
                    stepSize: 0.05
                    accessibleName: qsTr("Particle opacity")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "opacity", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Gravity")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.NumberField {
                    objectName: "particleGravityXField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeGravityX
                    from: -1000
                    to: 1000
                    stepSize: 0.5
                    accessibleName: qsTr("Gravity X")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "gravityX", v)
                }

                Ui.NumberField {
                    objectName: "particleGravityYField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeGravityY
                    from: -1000
                    to: 1000
                    stepSize: 0.5
                    accessibleName: qsTr("Gravity Y")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "gravityY", v)
                }

                Ui.NumberField {
                    objectName: "particleGravityZField"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    value: root.activeGravityZ
                    from: -1000
                    to: 1000
                    stepSize: 0.5
                    accessibleName: qsTr("Gravity Z")
                    onValueCommitted: v => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "gravityZ", v)
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    Layout.preferredWidth: root.fieldLabelWidth
                    text: qsTr("Blend")
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    tight: true
                }

                Ui.Select {
                    objectName: "particleBlendSelect"
                    Layout.fillWidth: true
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Particle blend mode")
                    value: root.activeBlend
                    options: [
                        { label: qsTr("Alpha"), value: "alpha" },
                        { label: qsTr("Additive"), value: "additive" }
                    ]
                    onValueCommitted: nextVal => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "blend", String(nextVal))
                }

                Ui.Toggle {
                    objectName: "particleUnlitToggle"
                    text: qsTr("Unlit")
                    checked: root.activeUnlit
                    accessibleName: qsTr("Unlit particle shading")
                    onCheckedChangedByUser: nextVal => root.editor.editParticleEmitterField(
                        root.activeEmitterId, "unlit", nextVal)
                }
            }
        }
    }
}
