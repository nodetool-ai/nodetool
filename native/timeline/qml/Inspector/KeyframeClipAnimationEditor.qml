pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
Column {
    id: root
    required property var animation
    required property ClipInspectorController controller
    property var options: []
    readonly property var preset: MotionAnimationCatalog.presets.find(p => p.id === animation.preset)
    readonly property bool isCustom: animation.preset === "custom"
    readonly property bool handKeyed: isCustom && animation.role === "emphasis" && (animation.delayMs || 0) === 0 && animation.params && animation.params.keyframed === true
    readonly property bool timed: !(preset && preset.fullClip) && !handKeyed
    readonly property string roleLabel: animation.role === "in" ? "In" : animation.role === "out" ? "Out" : animation.role === "loop" ? "Loop" : "Emphasis"
    readonly property int staggerCount: {
        const text = controller.clip.textStyle?.text || ""
        const unit = animation.stagger?.unit
        if (unit === "character") return Math.max(1, Array.from(text).length)
        if (unit === "line") return Math.max(1, text.split("\n").length)
        return Math.max(1, text.trim().split(/\s+/).filter(word => word !== "").length)
    }
    readonly property real staggerSpan: {
        const stagger = animation.stagger
        if (!stagger) return 0
        const spread = stagger.offsetMs * Math.max(0, staggerCount - 1)
        return animation.durationMs + (stagger.from === "center" ? spread / 2 : spread)
    }
    readonly property var easingOptions: [
        {value:"linear",label:"linear"},{value:"easeIn",label:"easeIn"},{value:"easeOut",label:"easeOut"},
        {value:"easeInOut",label:"easeInOut"},{value:"easeOutBack",label:"easeOutBack"},
        {value:"easeOutElastic",label:"easeOutElastic"},{value:"easeOutBounce",label:"easeOutBounce"},
        {value:"hold",label:"Hold"}
    ]
    readonly property var staggerUnitOptions: [{value:"word",label:"Word"},{value:"character",label:"Character"},{value:"line",label:"Line"}]
    readonly property var staggerFromOptions: [{value:"start",label:"Start"},{value:"end",label:"End"},{value:"center",label:"Center"}]
    signal patch(var values, string phase)
    signal presetChange(string value)
    signal remove()
    spacing: Ui.Metrics.md
    function param(name,value,phase) {
        const params = Object.assign({},animation.params || {})
        params[name] = value
        patch({params:params},phase || "")
    }
    RowLayout {
        width: root.width
        Ui.Text { Layout.fillWidth: true; text: root.roleLabel; role: Ui.Typography.SansLabel }
        KeyframeButton { text: "×"; label: "Remove " + root.roleLabel + " animation"; enabled: !root.controller.locked; onClicked: root.remove() }
    }
    InspectorToggleRow { width: root.width; label: "Enabled"; checked: root.animation.enabled !== false; disabled: root.controller.locked; onChange: next => root.patch({enabled:next},"") }
    InspectorRow { width: root.width; label: "Preset"; InspectorSelect { label: root.roleLabel + " animation preset"; value: root.animation.preset; options: root.options; disabled: root.controller.locked; onChange: next => root.presetChange(next) } }
    InspectorRow {
        width: root.width
        visible: root.timed
        label: root.animation.role === "loop" ? "Period" : "Duration"
        InspectorPillInput {
            value: String(root.animation.durationMs || 0)
            unit: "ms"
            ariaLabel: root.roleLabel + " animation " + (root.animation.role === "loop" ? "period" : "duration")
            disabled: root.controller.locked
            onCommit: raw => {
                const n = Number(raw)
                if (Number.isFinite(n) && n >= 1) root.patch({durationMs:n},"")
            }
        }
    }
    InspectorRow {
        width: root.width
        visible: root.timed
        label: "Delay"
        InspectorPillInput {
            value: String(root.animation.delayMs || 0)
            unit: "ms"
            ariaLabel: root.roleLabel + " animation delay"
            disabled: root.controller.locked
            onCommit: raw => {
                const n = Number(raw)
                if (Number.isFinite(n) && n >= 0) root.patch({delayMs:n},"")
            }
        }
    }
    MotionEasingField { width: root.width; visible: root.isCustom; controller: root.controller; value: root.animation.easing || ""; disabled: root.controller.locked; ariaLabel: root.roleLabel + " animation easing"; onChange: next => root.patch({easing:next || undefined},"") }
    InspectorRow {
        width: root.width
        visible: !root.isCustom
        label: "Easing"
        InspectorSelect {
            label: root.roleLabel + " animation easing"
            value: root.animation.easing || (root.preset ? root.preset.defaultEasing : "") || "linear"
            options: root.easingOptions
            disabled: root.controller.locked
            onChange: next => root.patch({easing:next},"")
        }
    }
    InspectorToggleRow {
        width: root.width
        visible: root.controller.clip.mediaType === "text" && !(root.preset && root.preset.fullClip)
        label: "Stagger"
        checked: !!root.animation.stagger
        disabled: root.controller.locked
        onChange: next => root.patch({stagger:next ? {unit:"word",offsetMs:120} : undefined},"")
    }
    Column {
        width: root.width
        visible: !!root.animation.stagger
        InspectorRow {
            width: root.width
            label: "Unit"
            InspectorSelect {
                label: root.roleLabel + " animation stagger unit"
                value: root.animation.stagger ? (root.animation.stagger.unit || "start") : ""
                options: root.staggerUnitOptions
                disabled: root.controller.locked
                onChange: next => root.patch({stagger:Object.assign({},root.animation.stagger,{unit:next})},"")
            }
        }
        InspectorRow {
            width: root.width
            label: "From"
            InspectorSelect {
                label: root.roleLabel + " animation stagger from"
                value: root.animation.stagger ? (root.animation.stagger.from || "start") : ""
                options: root.staggerFromOptions
                disabled: root.controller.locked
                onChange: next => root.patch({stagger:Object.assign({},root.animation.stagger,{from:next})},"")
            }
        }
        InspectorRow {
            width: root.width
            label: "Offset"
            InspectorPillInput { value: String(root.animation.stagger ? root.animation.stagger.offsetMs : 120); unit: "ms"; ariaLabel: root.roleLabel + " animation stagger offset"; disabled: root.controller.locked; onCommit: raw => { const n = Number(raw); if (Number.isFinite(n) && n > 0) root.patch({stagger:Object.assign({},root.animation.stagger,{offsetMs:n})},"") } }
        }
    }
    Ui.Text {
        objectName: "staggerOverrunWarning"
        width: root.width
        visible: root.controller.clip.mediaType === "text" && !(root.preset && root.preset.fullClip) &&
                 !!root.animation.stagger && root.staggerSpan > (root.controller.clip.durationMs || 0)
        text: "Staggered over " + root.staggerCount + " " + ((root.animation.stagger?.unit || "word").charAt(0).toUpperCase() + (root.animation.stagger?.unit || "word").slice(1)) + (root.staggerCount === 1 ? "" : "s") +
              " this runs " + Math.round(root.staggerSpan) + "ms, past the clip's " +
              (root.controller.clip.durationMs || 0) + "ms. The last units are cut off."
        role: Ui.Typography.SansLabel
        tone: Ui.Text.Secondary
        wrapMode: Text.WordWrap
    }
    KeyframeClipCustomCurves {
        width: root.width
        visible: root.isCustom
        controller: root.controller
        custom: root.animation.custom || {curves:[]}
        sourceAnchored: !!(root.animation.custom && root.animation.custom.timeBase === "source")
        onChange: next => root.patch({custom:next},"")
    }
    FollowPathControls { id: followPathControls; timeline: root.controller.timeline }
    InspectorRow {
        id: shapeRow
        width: root.width
        visible: root.animation.preset === "followPath" && shapeOptions.length > 0
        label: "Use shape clip"
        readonly property var shapeOptions: followPathControls.shapeOptions
        InspectorSelect {
            objectName: "followPathShapePicker"
            label: "Use shape clip"
            value: ""
            options: [{value:"",label:"Choose shape clip"}].concat(shapeRow.shapeOptions)
            disabled: root.controller.locked
            onChange: next => {
                const geometry = followPathControls.params(next)
                if (Object.keys(geometry).length > 0)
                    root.patch({params:Object.assign({},root.animation.params || {},geometry)},"")
            }
        }
    }
    Repeater {
        model: root.preset ? root.preset.params : []
        MotionAnimationParam {
            required property var modelData
            width: root.width
            spec: modelData
            value: root.animation.params && root.animation.params[modelData.name] !== undefined ? root.animation.params[modelData.name] : modelData.default
            controller: root.controller
            onChange: (next,phase) => root.param(spec.name,next,phase)
        }
    }
    Ui.Text { width: root.width; visible: !!root.preset; text: root.preset ? (MotionAnimationCatalog.labels.descriptions[root.preset.id] || root.preset.describe) : ""; role: Ui.Typography.SansLabel; tone: Ui.Text.Secondary; wrapMode: Text.WordWrap }
}
