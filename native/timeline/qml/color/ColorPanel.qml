// nt-panel: slot=right id=color order=5 title="Color"
// Grades the selected clip through ordinary effects, so the web editor renders the same result:
// Basic Correction is a color effect plus an exposure effect for Exposure, Whites and Blacks,
// Wheels a liftGammaGain, Curves a curves, Hue Saturation Curves a hueSatCurves and Vignette a
// vignette. A section's switch is its effect's enabled field. The header's fx button turns every
// grade effect of the clip off or on in one edit. This panel owns these grades, and
// Effect Controls lists them to see, enable and key them.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import "../../src/edit/clipeffects" as ClipEffects
import "../../src/edit/clipeffects/ClipEffectsCatalog.js" as Catalog
import "../../src/edit/inspectorsections" as Sections
import "ColorWheelMath.js" as WheelMath
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "colorPanel"
    implicitWidth: 360
    implicitHeight: parent && parent.parent ? parent.parent.height : 480
    color: Ui.Theme.surfaceCanvas
    function editorAbove() {
        let item = parent;
        while (item) {
            if (item.timeline !== undefined && item.clock !== undefined)
                return item;
            item = item.parent;
        }
        return null;
    }
    function findGestures(item) {
        if (!item)
            return null;
        if (item.gestures !== undefined)
            return item.gestures;
        const children = item.children || [];
        for (let i = 0; i < children.length; ++i) {
            const found = findGestures(children[i]);
            if (found)
                return found;
        }
        return null;
    }
    property var editor: null
    property var gestures: null
    function attach() {
        editor = editorAbove();
        gestures = findGestures(editor);
    }
    Component.onCompleted: Qt.callLater(attach)
    onParentChanged: Qt.callLater(attach)
    readonly property var selection: gestures ? gestures.selection : []
    ClipInspectorController {
        id: inspector
        objectName: "colorPanelInspector"
        timeline: root.editor ? root.editor.timeline : null
        clock: root.editor ? root.editor.clock : null
        clipId: root.selection.length === 1 ? root.selection[0] : ""
    }
    ClipEffects.ClipEffectsEdits {
        id: edits
        timelineModel: inspector.timeline
        controller: inspector
    }
    ColorMatchController {
        id: matcher
        objectName: "colorMatchController"
        capture: root.editor ? root.editor.frameCapture : null
        clock: root.editor ? root.editor.clock : null
        clipId: inspector.clipId
    }
    readonly property bool hasPicture: edits.visual
    readonly property var color_: edits.color
    readonly property var wheels: edits.effects.find(effect => effect.type === "liftGammaGain") ?? null
    readonly property var curves: edits.effects.find(effect => effect.type === "curves") ?? null
    readonly property var vignette: edits.effects.find(effect => effect.type === "vignette") ?? null
    readonly property var exposure: edits.effects.find(effect => effect.type === "exposure") ?? null
    readonly property var hueSat: edits.effects.find(effect => effect.type === "hueSatCurves") ?? null
    readonly property bool hueSatOn: hueSat ? hueSat.enabled : true
    // The effects this panel grades with, which the fx button turns off and on together.
    readonly property var gradeEffects: [color_, exposure, wheels, curves, hueSat, vignette].filter(effect => !!effect)
    readonly property bool fxOn: gradeEffects.length === 0 || gradeEffects.some(effect => effect.enabled)
    // Basic Correction in the Premiere order: the balance, then the tone, then the color. Exposure,
    // Whites and Blacks are fields of the exposure effect, the rest of the color effect.
    readonly property var basicRows: {
        const color = key => Object.assign({source: "color"}, Catalog.colorFields.find(field => field.key === key));
        const light = (key, label, min, max) => ({source: "exposure", key, label, min, max, step: 0.01, origin: 0});
        return [color("temperature"), color("tint"), light("exposure", "Exposure", -5, 5), color("contrast"),
            color("highlights"), color("shadows"), light("whites", "Whites", -2, 2), light("blacks", "Blacks", -1, 1),
            color("brightness"), color("saturation"), color("hue")];
    }
    readonly property bool basicOn: color_ ? color_.enabled : true
    readonly property bool wheelsOn: wheels ? wheels.enabled : true
    readonly property bool curvesOn: curves ? curves.enabled : true
    readonly property bool vignetteOn: vignette ? vignette.enabled : true
    // The id of a section effect that a running gesture creates. A preview step reaches only the
    // picture, so the effect stays absent from edits.effects until the commit. Each step reuses this
    // id, and the picture sees one effect for the whole drag.
    property var pendingIds: ({})
    // Writes to the section's effect, and creates it where the panel's order puts it.
    function writeSection(type, change, phase) {
        const existing = edits.effects.find(effect => effect.type === type);
        if (existing) {
            edits.patch(existing.id, change, phase);
            return;
        }
        const id = pendingIds[type] || ClipEffectsUi.newId();
        if (phase === "preview")
            pendingIds[type] = id;
        else
            delete pendingIds[type];
        const out = edits.effects.slice();
        out.splice(WheelMath.insertionIndex(out, type), 0, Object.assign(WheelMath.identity(type, id), change));
        edits.write(out, phase);
    }
    function removeSection(effect) {
        if (effect)
            edits.remove(effect.id);
    }
    function writeBasic(row, value, phase) {
        const change = {};
        change[row.key] = value;
        if (row.source === "exposure") {
            if (!root.exposure)
                change.enabled = root.basicOn;
            root.writeSection("exposure", change, phase);
            return;
        }
        change.enabled = root.basicOn;
        edits.updateColor(change, phase);
    }
    function basicValue(row) {
        const effect = row.source === "exposure" ? root.exposure : root.color_;
        return effect?.[row.key] ?? row.origin;
    }
    // Basic Correction is two effects, so its switch and reset write both in one edit.
    function setBasicEnabled(next) {
        const out = edits.effects.map(effect => root.exposure && effect.id === root.exposure.id ? Object.assign({}, effect, {
                    enabled: next
                }) : effect);
        const index = out.findIndex(effect => effect.id === "inspector:color");
        if (index >= 0)
            out[index] = Object.assign({}, out[index], {
                enabled: next
            });
        else
            out.push({
                id: "inspector:color",
                type: "color",
                enabled: next
            });
        edits.write(out);
    }
    function resetBasic() {
        edits.write(edits.effects.filter(effect => effect.id !== "inspector:color" && !(root.exposure && effect.id === root.exposure.id)));
    }
    function setGradeEnabled(next) {
        const ids = root.gradeEffects.map(effect => effect.id);
        edits.write(edits.effects.map(effect => ids.includes(effect.id) ? Object.assign({}, effect, {
                    enabled: next
                }) : effect));
    }
    function fold(key: string, fallback: bool): bool {
        void ClipEffectsUi.preferences.foldRevision
        return ClipEffectsUi.preferences.folded("colorPanel." + key, fallback)
    }
    Ui.EmptyState {
        objectName: "colorPanelEmpty"
        anchors.centerIn: parent
        visible: !root.hasPicture
        // Keep a positive width, so the text wraps in a narrow dock instead of running past the edges.
        maxTextWidth: Math.max(Ui.Metrics.panelWidth / 4, Math.min(root.width - Ui.Metrics.xxl, Ui.Metrics.dialogCompactWidth))
        title: root.selection.length > 1 ? "Several clips selected" : inspector.selectedClipId ? "This clip has no picture" : "No clip selected"
        message: root.selection.length > 1 ? "Select one clip to grade it." : "Select a video or image clip on the timeline to grade it."
    }
    Flickable {
        id: viewport
        objectName: "colorPanelViewport"
        // The viewport spans the panel, so the scroll bar sits on the panel edge inside the content padding.
        anchors.fill: parent
        visible: root.hasPicture
        contentWidth: width
        contentHeight: content.y + content.height + Ui.Metrics.xl
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: Ui.ScrollBar {
            objectName: "colorPanelScrollBar"
        }
        Column {
            id: content
            x: Ui.Metrics.lg
            y: Ui.Metrics.md
            width: Math.max(0, viewport.width - 2 * Ui.Metrics.lg)
            // The clip the grade belongs to, and the fx switch that bypasses the whole grade.
            Item {
                objectName: "colorPanelHeader"
                width: parent.width
                height: Math.max(fxButton.implicitHeight, scopeLabel.implicitHeight) + Ui.Metrics.sm
                Ui.Icon {
                    id: scopeIcon
                    anchors.left: parent.left
                    anchors.verticalCenter: fxButton.verticalCenter
                    name: "palette"
                    size: Ui.Metrics.iconSm
                    tone: root.fxOn ? Ui.Text.Secondary : Ui.Text.Disabled
                }
                Ui.Text {
                    id: scopeLabel
                    objectName: "colorPanelScope"
                    anchors.left: scopeIcon.right
                    anchors.leftMargin: Ui.Metrics.sm
                    anchors.right: fxButton.left
                    anchors.rightMargin: Ui.Metrics.md
                    anchors.verticalCenter: fxButton.verticalCenter
                    // Clip scope: the grade belongs to this clip instance only.
                    text: inspector.clipName || inspector.selectedClipId || ""
                    elide: Text.ElideRight
                    role: Ui.Typography.SansLabel
                    tone: root.fxOn ? Ui.Text.Primary : Ui.Text.Secondary
                }
                Ui.EditorButton {
                    id: fxButton
                    objectName: "colorPanelFx"
                    anchors.right: parent.right
                    anchors.top: parent.top
                    text: "fx"
                    variant: Ui.EditorButton.Flat
                    density: Ui.EditorButton.Compact
                    active: root.fxOn
                    textTone: !enabled ? Ui.Text.Disabled : root.fxOn ? Ui.Text.Primary : Ui.Text.Secondary
                    enabled: !edits.locked && root.gradeEffects.length > 0
                    accessibleName: root.fxOn ? "Bypass the grade" : "Turn the grade on"
                    description: root.fxOn ? "Turn off every Color panel effect of this clip." : "Turn the Color panel effects of this clip back on."
                    disabledReason: edits.locked ? "The clip is locked." : "This clip has no grade yet."
                    onClicked: root.setGradeEnabled(!root.fxOn)
                }
            }
            Ui.Banner {
                objectName: "colorPanelLocked"
                width: parent.width
                visible: edits.locked
                status: Ui.Status.Info
                message: "This clip or its track is locked. Unlock it to change its grade."
            }
            Item {
                width: parent.width
                height: Ui.Metrics.sm
                visible: edits.locked
            }
            // Masks limit one grade effect at a time: pick the effect, then create or edit its masks.
            Column {
                objectName: "colorMasks"
                visible: root.hasPicture && root.gradeEffects.length > 0
                width: parent.width
                spacing: Ui.Metrics.micro
                bottomPadding: Ui.Metrics.sm
                readonly property var targets: root.gradeEffects.map(effect => ({label: Catalog.name(effect.type), value: effect.id}))
                property string chosen: ""
                readonly property string effectId: targets.some(target => target.value === chosen) ? chosen : (targets.length > 0 ? targets[0].value : "")
                Ui.Select {
                    objectName: "colorMasksTarget"
                    width: parent.width
                    density: Ui.EditorButton.Compact
                    options: parent.targets
                    value: parent.effectId
                    currentIndex: Math.max(0, parent.targets.findIndex(target => target.value === parent.effectId))
                    accessibleName: "Effect to mask"
                    onValueCommitted: value => parent.chosen = value
                }
                ClipEffects.EffectMasksSection {
                    visible: parent.effectId !== ""
                    width: parent.width
                    editor: edits
                    effectId: parent.effectId
                }
            }
            InspectorSection {
                id: basicSection
                objectName: "colorBasicSection"
                width: parent.width
                title: "Basic Correction"
                checkable: true
                checked: root.basicOn
                checkboxDisabled: edits.locked
                open: root.fold("basic", true)
                divider: false
                action: ({
                        icon: "refresh",
                        label: "Reset Basic Correction",
                        disabled: (!root.color_ && !root.exposure) || edits.locked,
                        onClick: () => root.resetBasic()
                    })
                onToggled: next => ClipEffectsUi.preferences.setFolded("colorPanel.basic", next)
                onCheckedChangedByUser: next => root.setBasicEnabled(next)
                // The rows fall in three groups, as in Premiere: the balance, the tone, then the color.
                // The first row of a group carries the group caption above it.
                Repeater {
                    model: root.basicRows
                    delegate: Column {
                        id: basicRow
                        required property var modelData
                        readonly property string group: modelData.key === "temperature" ? "White balance" : modelData.key === "exposure" ? "Tone" : modelData.key === "saturation" ? "Color" : ""
                        width: parent.width
                        topPadding: basicRow.group !== "" && basicRow.modelData.key !== "temperature" ? Ui.Metrics.sm : 0
                        spacing: Ui.Metrics.micro
                        Ui.Text {
                            width: parent.width
                            visible: basicRow.group !== ""
                            text: basicRow.group
                            elide: Text.ElideRight
                            role: Ui.Typography.SansCaption
                            tone: root.basicOn ? Ui.Text.Secondary : Ui.Text.Disabled
                        }
                        InspectorSliderRow {
                            objectName: "colorBasic_" + basicRow.modelData.key
                            width: parent.width
                            label: basicRow.modelData.label
                            min: basicRow.modelData.min
                            max: basicRow.modelData.max
                            step: basicRow.modelData.step
                            origin: basicRow.modelData.origin
                            value: root.basicValue(basicRow.modelData)
                            display: basicRow.modelData.key === "hue" ? value.toFixed(0) + "°" : value.toFixed(2)
                            disabled: edits.locked || !root.basicOn
                            onGestureStarted: edits.begin()
                            onPreview: next => root.writeBasic(basicRow.modelData, next, "preview")
                            onChange: next => root.writeBasic(basicRow.modelData, next, "commit")
                            onCanceled: edits.cancel()
                        }
                    }
                }
            }
            InspectorSection {
                objectName: "colorWheelsSection"
                width: parent.width
                title: "Wheels"
                checkable: true
                checked: root.wheelsOn
                checkboxDisabled: edits.locked
                open: root.fold("wheels", true)
                action: ({
                        icon: "refresh",
                        label: "Reset Wheels",
                        disabled: !root.wheels || edits.locked,
                        onClick: () => root.removeSection(root.wheels)
                    })
                onToggled: next => ClipEffectsUi.preferences.setFolded("colorPanel.wheels", next)
                onCheckedChangedByUser: next => root.writeSection("liftGammaGain", {
                        enabled: next
                    }, "apply")
                // Three wheels share the row. A wide panel holds each wheel at a readable size and
                // centers the row, so the wheels do not grow past the sliders around them.
                Item {
                    width: parent.width
                    height: wheelsRow.height
                    Row {
                        id: wheelsRow
                        readonly property real wheelWidth: Math.max(0, Math.min(Ui.Metrics.panelWidth / 2, (parent.width - 2 * spacing) / 3))
                        anchors.horizontalCenter: parent.horizontalCenter
                        spacing: Ui.Metrics.md
                        Repeater {
                            model: ["lift", "gamma", "gain"]
                            delegate: ColorWheel {
                                required property string modelData
                                width: wheelsRow.wheelWidth
                                title: modelData === "lift" ? "Shadows" : modelData === "gamma" ? "Midtones" : "Highlights"
                                kind: modelData
                                values: root.wheels ? root.wheels[modelData] : []
                                disabled: edits.locked || !root.wheelsOn
                                onGestureStarted: edits.begin()
                                onGestureCancelled: edits.cancel()
                                onPatch: (next, phase) => {
                                    const change = {};
                                    change[modelData] = next;
                                    root.writeSection("liftGammaGain", change, phase);
                                }
                            }
                        }
                    }
                }
            }
            InspectorSection {
                objectName: "colorMatchSection"
                width: parent.width
                title: "Match"
                open: root.fold("match", true)
                onToggled: next => ClipEffectsUi.preferences.setFolded("colorPanel.match", next)
                Sections.InspectorCaption {
                    // The caption type comes from a directory import, so the width reads from a sibling.
                    width: matchSources.width
                    text: "Grade this clip toward a reference. Match sets the wheels and saturation, and you can edit them afterward."
                }
                // The two reference sources share the row and split it evenly. A narrow dock
                // stacks them, so neither label is cut.
                Flow {
                    id: matchSources
                    readonly property bool stacked: width < useFrame.implicitWidth + useShot.implicitWidth + spacing
                    readonly property real buttonWidth: stacked ? width : Math.max(0, (width - spacing) / 2)
                    width: parent.width
                    spacing: Ui.Metrics.sm
                    topPadding: Ui.Metrics.xs
                    bottomPadding: Ui.Metrics.xs
                    Ui.EditorButton {
                        id: useFrame
                        objectName: "colorMatchUseFrame"
                        width: matchSources.buttonWidth
                        text: "Use playhead frame"
                        iconName: "photoCamera"
                        density: Ui.EditorButton.Compact
                        enabled: !matcher.busy
                        onClicked: matcher.useFrameAtPlayhead()
                    }
                    Ui.EditorButton {
                        id: useShot
                        objectName: "colorMatchUseShot"
                        width: matchSources.buttonWidth
                        text: "Use selected clip"
                        iconName: "movieOutlined"
                        density: Ui.EditorButton.Compact
                        enabled: !matcher.busy
                        onClicked: matcher.useSelectedShot()
                    }
                }
                // The chosen reference: its frame on a media plate, its source, and Clear.
                Ui.InspectorCard {
                    objectName: "colorMatchReference"
                    width: parent.width
                    visible: matcher.hasReference
                    Row {
                        width: parent.width
                        spacing: Ui.Metrics.md
                        Rectangle {
                            id: referencePlate
                            width: Math.round(Math.min(Ui.Metrics.xxxl * 4, parent.width * 0.4))
                            height: Math.round(width * 9 / 16)
                            color: Ui.Theme.scrimMedia
                            border.width: Ui.Metrics.border
                            border.color: Ui.Theme.borderSubtle
                            FrameImage {
                                objectName: "colorMatchReferenceImage"
                                anchors.fill: parent
                                anchors.margins: Ui.Metrics.border
                                image: matcher.referenceImage
                            }
                        }
                        Column {
                            width: Math.max(0, parent.width - referencePlate.width - parent.spacing)
                            spacing: Ui.Metrics.xs
                            Ui.Text {
                                objectName: "colorMatchReferenceLabel"
                                width: parent.width
                                text: "Reference"
                                elide: Text.ElideRight
                                role: Ui.Typography.SansLabel
                            }
                            Ui.Text {
                                width: parent.width
                                text: matcher.referenceClipName || (root.editor ? "Frame at " + TimelineFormat.playheadTimecode(matcher.referenceTimeMs, root.editor.timeline.fps) : "")
                                elide: Text.ElideRight
                                role: Ui.Typography.SansCaption
                                tone: Ui.Text.Secondary
                            }
                            Ui.EditorButton {
                                objectName: "colorMatchClear"
                                text: "Clear"
                                iconName: "close"
                                variant: Ui.EditorButton.Flat
                                density: Ui.EditorButton.Compact
                                enabled: !matcher.busy
                                accessibleName: "Clear the reference"
                                onClicked: matcher.clearReference()
                            }
                        }
                    }
                }
                InspectorToggleRow {
                    objectName: "colorMatchProtectSkin"
                    width: parent.width
                    label: "Protect skin tones"
                    checked: matcher.protectSkin
                    onChange: next => matcher.protectSkin = next
                }
                // Match fills the row, so the main action of the section reads first. Cancel joins it while a match runs.
                Item {
                    width: parent.width
                    height: matchRun.implicitHeight + Ui.Metrics.xs
                    Ui.EditorButton {
                        id: matchRun
                        objectName: "colorMatchRun"
                        anchors.left: parent.left
                        anchors.right: matchCancel.visible ? matchCancel.left : parent.right
                        anchors.rightMargin: matchCancel.visible ? Ui.Metrics.sm : 0
                        anchors.bottom: parent.bottom
                        text: "Match"
                        iconName: "autoFixHigh"
                        variant: Ui.EditorButton.Primary
                        density: Ui.EditorButton.Compact
                        enabled: matcher.hasReference && !edits.locked && !matcher.busy
                        disabledReason: !matcher.hasReference ? "Choose a reference first." : edits.locked ? "The clip is locked." : ""
                        loading: matcher.busy
                        onClicked: matcher.match()
                    }
                    Ui.EditorButton {
                        id: matchCancel
                        objectName: "colorMatchCancel"
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                        text: "Cancel"
                        variant: Ui.EditorButton.Flat
                        density: Ui.EditorButton.Compact
                        visible: matcher.busy
                        onClicked: matcher.cancel()
                    }
                }
                Ui.Text {
                    objectName: "colorMatchMessage"
                    width: parent.width
                    visible: text !== ""
                    text: matcher.error || matcher.status
                    wrapMode: Text.WordWrap
                    role: Ui.Typography.SansCaption
                    tone: matcher.error ? Ui.Text.Error : Ui.Text.Secondary
                }
            }
            InspectorSection {
                objectName: "colorCurvesSection"
                width: parent.width
                title: "Curves"
                checkable: true
                checked: root.curvesOn
                checkboxDisabled: edits.locked
                open: root.fold("curves", true)
                action: ({
                        icon: "refresh",
                        label: "Reset Curves",
                        disabled: !root.curves || edits.locked,
                        onClick: () => root.removeSection(root.curves)
                    })
                onToggled: next => ClipEffectsUi.preferences.setFolded("colorPanel.curves", next)
                onCheckedChangedByUser: next => root.writeSection("curves", {
                        enabled: next
                    }, "apply")
                ClipEffects.ToneCurveEditor {
                    objectName: "colorCurvesEditor"
                    width: parent.width
                    master: root.curves ? root.curves.master || [] : []
                    r: root.curves ? root.curves.r : undefined
                    g: root.curves ? root.curves.g : undefined
                    b: root.curves ? root.curves.b : undefined
                    disabled: edits.locked || !root.curvesOn
                    onGestureStarted: edits.begin()
                    onGestureCancelled: edits.cancel()
                    onPatch: (change, phase) => root.writeSection("curves", change, phase)
                }
            }
            InspectorSection {
                objectName: "colorHueSatSection"
                width: parent.width
                title: "Hue Saturation Curves"
                checkable: true
                checked: root.hueSatOn
                checkboxDisabled: edits.locked
                open: root.fold("hueSat", true)
                action: ({
                        icon: "refresh",
                        label: "Reset Hue Saturation Curves",
                        disabled: !root.hueSat || edits.locked,
                        onClick: () => root.removeSection(root.hueSat)
                    })
                onToggled: next => ClipEffectsUi.preferences.setFolded("colorPanel.hueSat", next)
                onCheckedChangedByUser: next => root.writeSection("hueSatCurves", {
                        enabled: next
                    }, "apply")
                Repeater {
                    model: Catalog.hueSatChannels
                    delegate: ClipEffects.ToneCurveEditor {
                        required property var modelData
                        objectName: "colorHueSat_" + modelData.value
                        width: parent.width
                        bottomPadding: Ui.Metrics.md
                        graphHeight: width * 0.4
                        customChannels: [modelData]
                        curves: root.hueSat ?? ({})
                        disabled: edits.locked || !root.hueSatOn
                        onGestureStarted: edits.begin()
                        onGestureCancelled: edits.cancel()
                        onPatch: (change, phase) => root.writeSection("hueSatCurves", change, phase)
                    }
                }
            }
            InspectorSection {
                objectName: "colorVignetteSection"
                width: parent.width
                title: "Vignette"
                checkable: true
                checked: root.vignetteOn
                checkboxDisabled: edits.locked
                open: root.fold("vignette", true)
                action: ({
                        icon: "refresh",
                        label: "Reset Vignette",
                        disabled: !root.vignette || edits.locked,
                        onClick: () => root.removeSection(root.vignette)
                    })
                onToggled: next => ClipEffectsUi.preferences.setFolded("colorPanel.vignette", next)
                onCheckedChangedByUser: next => root.writeSection("vignette", {
                        enabled: next
                    }, "apply")
                Repeater {
                    model: [
                        {
                            key: "amount",
                            label: "Amount",
                            fallback: 0,
                            max: 1
                        },
                        {
                            key: "radius",
                            label: "Midpoint",
                            fallback: 0.9,
                            max: 2
                        },
                        {
                            key: "roundness",
                            label: "Roundness",
                            fallback: 0,
                            min: -1,
                            max: 1
                        },
                        {
                            key: "softness",
                            label: "Feather",
                            fallback: 0.5,
                            max: 1
                        }
                    ]
                    delegate: InspectorSliderRow {
                        required property var modelData
                        objectName: "colorVignette_" + modelData.key
                        width: parent.width
                        label: modelData.label
                        min: modelData.min ?? 0
                        max: modelData.max
                        step: 0.01
                        origin: modelData.fallback
                        value: root.vignette?.[modelData.key] ?? modelData.fallback
                        // Premiere shows roundness as -100..100.
                        display: modelData.key === "roundness" ? (value * 100).toFixed(0) : value.toFixed(2)
                        disabled: edits.locked || !root.vignetteOn
                        onGestureStarted: edits.begin()
                        onPreview: next => {
                            const change = {};
                            change[modelData.key] = next;
                            root.writeSection("vignette", change, "preview");
                        }
                        onChange: next => {
                            const change = {};
                            change[modelData.key] = next;
                            root.writeSection("vignette", change, "commit");
                        }
                        onCanceled: edits.cancel()
                    }
                }
            }
        }
    }
}
