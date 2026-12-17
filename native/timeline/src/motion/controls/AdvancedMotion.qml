pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls as Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
InspectorSection {
    id: root
    property var timelineModel: null
    property var gestures: null
    property var controller: null
    readonly property var clip: controller ? controller.clip : ({})
    readonly property bool locked: !clip.id || !controller || controller.locked
    readonly property var channels: [{value:"positionX",label:"Position X"},{value:"positionY",label:"Position Y"},{value:"scale",label:"Scale"},{value:"rotation",label:"Rotation"},{value:"opacity",label:"Opacity"}]
    readonly property var links: clip.animationLinks || []
    readonly property string linkIdentity: (clip.id || "") + ":" + links.length
    readonly property string repeaterIdentity: clip.id && clip.repeater ? clip.id : ""
    readonly property string echoIdentity: clip.id && clip.temporalEcho ? clip.id : ""
    readonly property int maxLinks: 32
    readonly property bool linksFull: links.length >= maxLinks
    // Why the add buttons are off, for their tooltips. The panel banner also explains a lock.
    readonly property string addBlockedReason: locked ? "Unlock the clip to add links." : linksFull ? "A clip holds at most " + maxLinks + " links." : ""
    objectName: "advancedMotion"
    title: "Advanced motion"
    defaultOpen: false
    visible: !!clip.id && clip.mediaType !== "audio" && clip.mediaType !== "midi"
    FollowPathControls { id: clips; timeline: root.timelineModel }
    readonly property var clipOptions: (root.open && root.visible && root.links.length > 0) ? clips.allClipOptions : []
    InspectorEdits { id: edits; model: root.timelineModel }
    property string gestureClipId: ""
    Connections { target: root.controller; function onChanged() { if (root.gestureClipId && root.gestureClipId !== root.clip.id) { edits.cancelGesture(); root.gestureClipId = "" } } }
    Component.onDestruction: edits.cancelGesture()
    function write(field, value, phase) {
        if (locked) return
        const patch = {}; patch[field] = value
        const payload = {clipId:clip.id, patch:patch}
        if (phase === "preview") edits.preview(payload)
        else if (phase === "commit") { if (gestureClipId === clip.id) edits.commit("patchClip",payload); else edits.apply("patchClip",payload); gestureClipId = "" }
        else edits.apply("patchClip",payload)
    }
    function cancel() { edits.cancelGesture(); gestureClipId = "" }
    function begin() { if (!locked) { gestureClipId = clip.id; edits.beginGesture("patchClip",{clipId:clip.id}) } }
    function nested(field, key, value, phase) {
        const next = Object.assign({},clip[field] || {}); next[key] = value; write(field,next,phase)
    }
    function vector(field, key, axis, value, phase) {
        const next = Object.assign({},clip[field] || {})
        next[key] = Object.assign({},key === "colorStep" ? {hueDegrees:0} : {x:0,y:0},next[key] || {},{[axis]:value})
        write(field,next,phase)
    }
    function link(index, key, value, phase) {
        const next = links.map((item,i) => i === index ? Object.assign({},item,{[key]:value}) : item)
        write("animationLinks",next,phase)
    }
    // One card for each effect. A card shows its fields only while the effect is on.
    Column {
        width: parent.width
        topPadding: Ui.Metrics.xs
        spacing: Ui.Metrics.sm
        Ui.InspectorCard {
            objectName: "motionRepeaterCard"
            width: parent.width
            InspectorToggleRow { objectName: "motionRepeaterEnabled"; width: parent.width; label: "Repeater"; checked: !!root.clip.repeater; disabled: root.locked; onChange: next => root.write("repeater",next ? {count:2,positionStep:{x:0,y:0},timeStepMs:0} : null,"") }
            Ui.Text {
                width: parent.width
                visible: !root.repeaterIdentity
                text: "Draws copies of this clip in a grid. Each copy can shift in place, time and color."
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.WordWrap
            }
            Ui.Separator { width: parent.width; visible: !!root.repeaterIdentity }
            Repeater {
                model: root.repeaterIdentity ? [{key:"count",label:"Copies",min:1,max:128},{key:"columns",label:"Columns",min:1,max:128},{key:"timeStepMs",label:"Time step (ms)",min:-10000,max:10000}] : []
                InspectorRow {
                    id: repeatRow
                    required property var modelData
                    width: parent ? parent.width : 0; label: modelData.label
                    InspectorPillInput { objectName: "motionRepeater_" + repeatRow.modelData.key; value: String((root.clip.repeater || {})[repeatRow.modelData.key] ?? (repeatRow.modelData.key === "columns" ? (root.clip.repeater || {}).count : 0)); ariaLabel: repeatRow.modelData.label; disabled: root.locked; scrub: ({step:1,min:repeatRow.modelData.min,max:repeatRow.modelData.max})
                        property string gestureOwner: ""
                        onGestureStarted: { gestureOwner = root.clip.id; root.begin() }
                        onPreview: raw => { if (gestureOwner !== root.clip.id) return; const n = Number(raw); if (Number.isFinite(n) && n >= repeatRow.modelData.min && n <= repeatRow.modelData.max && (repeatRow.modelData.key === "timeStepMs" || Number.isInteger(n))) root.nested("repeater",repeatRow.modelData.key,n,"preview") }
                        onCommit: raw => { if (gestureOwner && gestureOwner !== root.clip.id) { gestureOwner = ""; return } gestureOwner = ""; const n = Number(raw); if (raw.trim() && Number.isFinite(n) && n >= repeatRow.modelData.min && n <= repeatRow.modelData.max && (repeatRow.modelData.key === "timeStepMs" || Number.isInteger(n))) root.nested("repeater",repeatRow.modelData.key,n,"commit"); else root.cancel() }
                    }
                }
            }
            Ui.Text {
                width: parent.width
                visible: !!root.repeaterIdentity
                text: "Shift for each copy"
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            Repeater {
                model: root.repeaterIdentity ? [{key:"positionStep",axis:"x",label:"Step X"},{key:"positionStep",axis:"y",label:"Step Y"},{key:"rowStep",axis:"x",label:"Row X"},{key:"rowStep",axis:"y",label:"Row Y"},{key:"colorStep",axis:"hueDegrees",label:"Hue"},{key:"colorStep",axis:"brightness",label:"Brightness"}] : []
                InspectorRow {
                    id: vectorRow
                    required property var modelData
                    width: parent ? parent.width : 0; label: modelData.label
                    InspectorPillInput { value: String(((root.clip.repeater || {})[vectorRow.modelData.key] || {})[vectorRow.modelData.axis] ?? 0); ariaLabel: vectorRow.modelData.label + " step"; disabled: root.locked
                        onCommit: raw => { const n = Number(raw); if (raw.trim() && Number.isFinite(n)) root.vector("repeater",vectorRow.modelData.key,vectorRow.modelData.axis,n,"") }
                    }
                }
            }
        }
        Ui.InspectorCard {
            objectName: "motionEchoCard"
            width: parent.width
            InspectorToggleRow { objectName:"motionEchoEnabled"; width: parent.width; label: "Temporal echo"; checked: !!root.clip.temporalEcho; disabled: root.locked; onChange: next => root.write("temporalEcho",next ? {copies:2,intervalMs:100,opacityDecay:0.5} : null,"") }
            Ui.Text {
                width: parent.width
                visible: !root.echoIdentity
                text: "Trails fading copies of this clip behind its motion."
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.WordWrap
            }
            Ui.Separator { width: parent.width; visible: !!root.echoIdentity }
            Repeater {
                model: root.echoIdentity ? [{key:"copies",label:"Copies"},{key:"intervalMs",label:"Interval (ms)"},{key:"opacityDecay",label:"Opacity decay"}] : []
                InspectorRow {
                    id: echoRow
                    required property var modelData
                    width: parent ? parent.width : 0; label: modelData.label
                    InspectorPillInput { objectName:"motionEcho_" + echoRow.modelData.key; value: String((root.clip.temporalEcho || {})[echoRow.modelData.key]); ariaLabel: "Echo " + echoRow.modelData.label.toLowerCase(); disabled: root.locked
                        onCommit: raw => { const n = Number(raw); if (raw.trim() && Number.isFinite(n) && ((echoRow.modelData.key === "copies" && Number.isInteger(n) && n >= 1 && n <= 32) || (echoRow.modelData.key === "intervalMs" && n > 0) || (echoRow.modelData.key === "opacityDecay" && n >= 0 && n <= 1))) root.nested("temporalEcho",echoRow.modelData.key,n,"") }
                    }
                }
            }
        }
        Ui.InspectorCard {
            objectName: "motionLinksCard"
            width: parent.width
            InspectorRow {
                width: parent.width
                label: "Links"
                Ui.Text {
                    visible: root.links.length > 0
                    text: root.links.length + " / " + root.maxLinks
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                }
            }
            Ui.Text {
                objectName: "motionLinksEmpty"
                width: parent.width
                visible: root.links.length === 0
                text: "Drive a channel of this clip from another clip, or add a wiggle for random motion."
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.WordWrap
            }
            Repeater {
                model: Array.from({length:Number(root.linkIdentity.split(":").pop())}, (_,i) => root.linkIdentity + ":" + i)
                Column {
                    id: linkRow
                    required property int index
                    width: parent ? parent.width : 0
                    spacing: Ui.Metrics.sm
                    readonly property var item: root.links[index] || ({})
                    readonly property bool wiggle: item.kind === "wiggle"
                    readonly property string heading: (wiggle ? "Wiggle " : "Link ") + (index + 1)
                    Ui.Separator { width: parent.width }
                    Item {
                        width: parent.width
                        height: Math.max(Ui.Metrics.compact, removeButton.implicitHeight)
                        Ui.Text {
                            anchors.left: parent.left
                            anchors.right: removeButton.left
                            anchors.rightMargin: Ui.Metrics.md
                            anchors.verticalCenter: parent.verticalCenter
                            text: linkRow.heading
                            role: Ui.Typography.SansLabel
                            elide: Text.ElideRight
                        }
                        Ui.EditorButton {
                            id: removeButton
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            text: "Remove"
                            iconName: "deleteOutline"
                            accessibleName: "Remove " + linkRow.heading.toLowerCase()
                            variant: Ui.EditorButton.Flat
                            density: Ui.EditorButton.Compact
                            enabled: !root.locked
                            disabledReason: root.locked ? "Unlock the clip to remove links." : ""
                            onClicked: root.write("animationLinks",root.links.filter((_,i) => i !== linkRow.index),"")
                        }
                    }
                    InspectorRow { width: parent.width; label: "Target"; InspectorSelect { label:"Target"; value:linkRow.item.target; options:root.channels; disabled:root.locked; onChange: next => root.link(linkRow.index,"target",next,"") } }
                    InspectorRow { width: parent.width; visible: !linkRow.wiggle; label:"Source clip"; InspectorSelect { label:"Source clip"; value:linkRow.item.sourceClipId || ""; options:root.clipOptions; disabled:root.locked; onChange:next => root.link(linkRow.index,"sourceClipId",next,"") } }
                    InspectorRow { width: parent.width; visible: !linkRow.wiggle; label:"Source channel"; InspectorSelect { label:"Source channel"; value:linkRow.item.source || "positionX"; options:root.channels; disabled:root.locked; onChange:next => root.link(linkRow.index,"source",next,"") } }
                    Repeater {
                        model: linkRow.wiggle ? [{key:"amplitude",label:"Amplitude"},{key:"frequencyHz",label:"Frequency (Hz)"},{key:"seed",label:"Seed"}] : [{key:"timeOffsetMs",label:"Time offset (ms)"},{key:"scale",label:"Scale"},{key:"offset",label:"Offset"}]
                        InspectorRow {
                            id: linkField
                            required property var modelData
                            width: linkRow.width; label: modelData.label
                            InspectorPillInput { objectName:"motionLink_" + linkRow.index + "_" + linkField.modelData.key; value:String(linkRow.item[linkField.modelData.key] ?? ""); ariaLabel:linkField.modelData.label; disabled:root.locked
                                onCommit: raw => { const k = linkField.modelData.key; const v = Number(raw); if (raw.trim() && Number.isFinite(v) && (k !== "frequencyHz" || v >= 0)) root.link(linkRow.index,k,v,"") }
                            }
                        }
                    }
                    InspectorToggleRow { width: parent.width; visible: !linkRow.wiggle; label:"Loop"; checked:!!linkRow.item.loop; disabled:root.locked; onChange: next => root.link(linkRow.index,"loop",next,"") }
                }
            }
            // The actions wrap onto a second line in a narrow dock.
            Flow {
                width: parent.width
                topPadding: root.links.length > 0 ? Ui.Metrics.xs : 0
                spacing: Ui.Metrics.xs
                Ui.EditorButton {
                    objectName:"motionAddLink"
                    text: "Add link"
                    iconName: "link"
                    density: Ui.EditorButton.Compact
                    enabled: !root.locked && !root.linksFull && clips.hasAnyClip
                    disabledReason: root.addBlockedReason || (clips.hasAnyClip ? "" : "Add another clip to the timeline to link to it.")
                    onClicked: { const first = clips.firstClipId(); if (first) root.write("animationLinks",root.links.concat([{target:"positionX",sourceClipId:first,source:"positionX"}]),"") }
                }
                Ui.EditorButton {
                    objectName:"motionAddWiggle"
                    text: "Add wiggle"
                    iconName: "graphicEq"
                    density: Ui.EditorButton.Compact
                    enabled: !root.locked && !root.linksFull
                    disabledReason: root.addBlockedReason
                    onClicked: root.write("animationLinks",root.links.concat([{target:"positionX",kind:"wiggle",amplitude:10,frequencyHz:1}]),"")
                }
            }
        }
    }
}
