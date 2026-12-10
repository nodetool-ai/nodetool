pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
InspectorSection {
    id: root
    required property ClipInspectorController controller
    property string newRole: "in"
    property string newPreset: "fade"
    readonly property var roleOptions: [{value:"in",label:"In"},{value:"out",label:"Out"},{value:"emphasis",label:"Emphasis"},{value:"loop",label:"Loop"}]
    readonly property var animations: (root.open && root.visible) ? (controller.clip.animations || []) : []
    property var editorIds: []
    property string editorIdsKey: ""
    onGroupedChanged: {
        const ids = grouped.map(a => a.id)
        const key = JSON.stringify(ids)
        if (key !== editorIdsKey) { editorIdsKey = key; editorIds = ids }
    }
    readonly property var grouped: roleOptions.reduce((list,role) => list.concat(animations.filter(a => a.role === role.value)),[])
    readonly property real inOutSpan: {
        const longest = role => animations.filter(a => a.role === role && a.enabled !== false).reduce((max,a) => Math.max(max,a.durationMs+(a.delayMs || 0)),0)
        return longest("in")+longest("out")
    }
    readonly property bool locked: controller.locked
    title: "Animate"
    // The heading counts the clip's animations, so a folded section still says what it holds.
    meta: animations.length > 0 ? String(animations.length) : ""
    defaultOpen: false
    function options(role) {
        return MotionAnimationCatalog.presets.filter(p => p.roles.indexOf(role) >= 0).map(p => ({value:p.id,label:MotionAnimationCatalog.labels.presets[p.id] || p.id})).concat([{value:"custom",label:"Custom (keyframes)"}])
    }
    function freshCustom() { return {curves:[{property:"opacity",keyframes:[{t:0,value:0},{t:1,value:1}]}]} }
    function presetPatch(id) {
        if (id === "custom") return {preset:"custom",params:undefined,custom:freshCustom()}
        const preset = MotionAnimationCatalog.presets.find(p => p.id === id)
        if (!preset) return {}
        const params = {}
        preset.params.forEach(p => params[p.name] = p.default)
        return {preset:id,durationMs:preset.defaultDurationMs,easing:preset.defaultEasing,params:preset.params.length ? params : undefined,custom:undefined}
    }
    function patch(id,values,phase) {
        const next = animations.map(a => a.id === id ? Object.assign({},a,values) : a)
        const payload = {action:"animations",animations:JSON.parse(JSON.stringify(next))}
        if (phase === "preview") controller.preview(payload)
        else if (phase === "commit") controller.commit(payload)
        else controller.write(payload)
    }
    function remove(id) { controller.write({action:"animations",animations:animations.filter(a => a.id !== id)}) }
    function add() {
        const next = Object.assign({id:controller.newAnimationId(),role:newRole,durationMs:800,enabled:true},presetPatch(newPreset))
        controller.write({action:"animations",animations:JSON.parse(JSON.stringify(animations.concat([next])))})
    }
    Column {
        width: parent.width
        topPadding: Ui.Metrics.xs
        spacing: Ui.Metrics.sm
        // The new animation: a role, a preset, then Add. Each field takes a row of its own,
        // so the controls keep their width in a narrow dock and line up with the cards below.
        Ui.InspectorCard {
            objectName: "motionAnimateComposer"
            width: parent.width
            spacing: InspectorTokens.rowSpacing
            InspectorRow {
                width: parent.width
                label: "Role"
                InspectorSelect {
                    objectName: "motionAnimateRole"
                    label: "New animation role"
                    value: root.newRole
                    options: root.roleOptions
                    disabled: root.locked
                    onChange: next => { root.newRole = next; root.newPreset = root.options(next)[0].value }
                }
            }
            InspectorRow {
                width: parent.width
                label: "Preset"
                InspectorSelect {
                    objectName: "motionAnimatePreset"
                    label: "New animation preset"
                    value: root.newPreset
                    options: root.options(root.newRole)
                    disabled: root.locked
                    onChange: next => root.newPreset = next
                }
            }
            Item {
                width: parent.width
                implicitHeight: addButton.implicitHeight
                Ui.EditorButton {
                    id: addButton
                    objectName: "motionAnimateAdd"
                    anchors.right: parent.right
                    text: "Add animation"
                    iconName: "add"
                    density: Ui.EditorButton.Compact
                    enabled: !root.locked
                    disabledReason: "Unlock the clip to add animations."
                    onClicked: root.add()
                }
            }
        }
        Ui.Banner {
            objectName: "motionAnimateOverlap"
            width: parent.width
            visible: root.inOutSpan > (root.controller.clip.durationMs || 0)
            status: Ui.Status.Warning
            message: "In and out together run " + root.inOutSpan + "ms, past the clip's " + root.controller.clip.durationMs + "ms. They overlap in the middle."
        }
        Ui.Text {
            objectName: "motionAnimateEmpty"
            width: parent.width
            visible: root.animations.length === 0
            text: "Add an entrance, exit, emphasis, or loop preset."
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            wrapMode: Text.WordWrap
        }
        // One card for each animation, in the order In, Out, Emphasis, Loop.
        Repeater {
            model: root.editorIds
            Ui.InspectorCard {
                id: card
                required property string modelData
                objectName: "motionAnimateCard_" + modelData
                width: parent ? parent.width : 0
                KeyframeClipAnimationEditor {
                    width: parent.width
                    animation: root.animations.find(a => a.id === card.modelData) || {role:"in",preset:"custom",durationMs:800}
                    controller: root.controller
                    options: root.options(animation.role)
                    onPatch: (values,phase) => root.patch(animation.id,values,phase)
                    onPresetChange: next => root.patch(animation.id,root.presetPatch(next),"")
                    onRemove: root.remove(animation.id)
                }
            }
        }
    }
}
