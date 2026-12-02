pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
Column {
    id: root
    required property ClipInspectorController controller
    property var custom: ({curves:[]})
    property bool sourceAnchored: false
    CustomCurvesModel {
        id: curvesModel
        custom: root.custom
        sourceAnchored: root.sourceAnchored
    }
    readonly property bool baked: curvesModel.baked
    readonly property list<string> properties: curvesModel.properties
    function propertyOptionList() {
        const list = curvesModel.properties
        const out = []
        for (let i = 0; i < list.length; ++i)
            out.push({value: list[i], label: list[i]})
        return out
    }
    function curveError(input) { return curvesModel.curveError(input) }
    readonly property string validationError: curvesModel.validationError
    signal change(var custom)
    spacing: Ui.Metrics.md
    function setCurves(curves) { change(Object.assign({},custom,{curves:curves})) }
    function patchCurve(index,patch) { setCurves(custom.curves.map((c,i) => i === index ? Object.assign({},c,patch) : c)) }
    function patchKeyframe(curveIndex,index,patch) {
        patchCurve(curveIndex,{keyframes:custom.curves[curveIndex].keyframes.map((k,i) => i === index ? Object.assign({},k,patch) : k)})
    }
    Ui.Text { width: root.width; visible: root.baked; text: "Baked from JavaScript"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary }
    Ui.Text { width: root.width; visible: root.sourceAnchored; text: "Times follow the source clock. Keyframe positions are read-only here."; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary; wrapMode: Text.WordWrap }
    Repeater {
        model: curvesModel
        Column {
            id: curveEditor
            required property string property
            required property var keyframesModel
            required property int index
            width: root.width
            spacing: Ui.Metrics.xs
            Row {
                spacing: Ui.Metrics.md
                Ui.Text { text: "Curve " + (curveEditor.index+1); role: Ui.Typography.SansLabel }
                KeyframeButton { text: "×"; label: "Delete curve " + (curveEditor.index+1); enabled: !root.controller.locked; onClicked: root.setCurves(root.custom.curves.filter((c,i) => i !== curveEditor.index)) }
            }
            InspectorRow {
                width: root.width
                label: "Property"
                InspectorSelect { label: "Curve property"; value: curveEditor.property; options: root.propertyOptionList(); disabled: root.controller.locked; onChange: next => root.patchCurve(curveEditor.index,{property:next}) }
            }
            Repeater {
                model: curveEditor.keyframesModel
                Row {
                    id: keyframeRow
                    required property string timeText
                    required property string valueText
                    required property string easing
                    required property bool canDelete
                    required property int index
                    spacing: Ui.Metrics.micro
                    InspectorPillInput {
                        objectName: "keyframeTime"
                        minWidth: Ui.Metrics.small * 2 + Ui.Metrics.xs
                        value: keyframeRow.timeText
                        disabled: root.controller.locked || root.sourceAnchored
                        ariaLabel: "Keyframe time"
                        scrub: ({step:0.01,min:0,max:1})
                        onCommit: raw => { const n = Number(raw); if (Number.isFinite(n)) root.patchKeyframe(curveEditor.index,keyframeRow.index,{t:Math.max(0,Math.min(1,n))}) }
                    }
                    InspectorPillInput {
                        minWidth: Ui.Metrics.standard * 2
                        value: keyframeRow.valueText
                        disabled: root.controller.locked
                        ariaLabel: "Keyframe value"
                        onCommit: raw => { const n = Number(raw); if (Number.isFinite(n)) root.patchKeyframe(curveEditor.index,keyframeRow.index,{value:n}) }
                    }
                    InspectorPillInput {
                        minWidth: Ui.Metrics.standard * 3
                        value: keyframeRow.easing
                        placeholder: "linear"
                        allowEmpty: true
                        disabled: root.controller.locked
                        ariaLabel: "Keyframe easing"
                        onCommit: raw => root.patchKeyframe(curveEditor.index,keyframeRow.index,{easing:raw.trim() || undefined})
                    }
                    KeyframeButton { text: "×"; label: "Delete keyframe"; enabled: !root.controller.locked && keyframeRow.canDelete; onClicked: root.patchCurve(curveEditor.index,{keyframes:root.custom.curves[curveEditor.index].keyframes.filter((k,i) => i !== keyframeRow.index)}) }
                }
            }
            Ui.EditorButton {
                text: "Add keyframe to curve " + (curveEditor.index+1)
                iconName: "add"
                enabled: !root.controller.locked
                onClicked: {
                    const keys = root.custom.curves[curveEditor.index].keyframes
                    const last = keys[keys.length-1]
                    root.patchCurve(curveEditor.index,{keyframes:keys.concat([{t:Math.min(1,(last ? last.t : 0)+0.1),value:last ? last.value : 0}])})
                }
            }
        }
    }
    Ui.Text {
        objectName: "customCurveWarning"
        width: root.width
        visible: !root.baked && root.validationError !== ""
        text: "These curves will not play: " + root.validationError + "."
        role: Ui.Typography.SansLabel
        tone: Ui.Text.Secondary
        wrapMode: Text.WordWrap
    }
    Ui.Text { width: root.width; visible: !root.baked; text: "Time (0–1), value, easing. linear, easeIn, easeOut, easeInOut, hold, cubic-bezier(x1,y1,x2,y2), spring(stiffness,damping,mass)"; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary; wrapMode: Text.WordWrap }
    Ui.EditorButton {
        text: "Add curve"
        iconName: "add"
        visible: !root.baked
        enabled: !root.controller.locked && curvesModel.canAddCurve
        onClicked: {
            const property = curvesModel.firstUnusedProperty()
            if (property) root.setCurves(root.custom.curves.concat([{property:property,keyframes:[{t:0,value:0},{t:1,value:1}]}]))
        }
    }
}
