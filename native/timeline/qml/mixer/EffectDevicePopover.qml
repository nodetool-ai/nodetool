pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.UiPrimitives as Ui
import QtQuick.Controls as Controls
import NodeTool.Timeline
import "../Tracks/automation/automationTargets.js" as Targets
import "../vst"
Ui.Popover {
    id: root
    property TimelineModel timeline: null
    property string trackId: ""
    property string effectId: ""
    // JSON data from the document, controller, or shared JavaScript API.
    property var previews: ({})
    property int openGeneration: 0
    signal cancelGestures()
    // JSON data from the document, controller, or shared JavaScript API.
    readonly property var effect: (controller.channel.effects || []).find(e => e.id === effectId) || null
    // JSON data from the document, controller, or shared JavaScript API.
    readonly property var displayed: Object.assign({},effect || {},previews)
    // JSON records consumed by the shared registry, menu, or control API.
    readonly property var fields: effect ? ({
        gain:[{param:"gainDb",label:"Gain",min:-24,max:24,step:.1,digits:1,unit:"dB"}],
        filter:[{param:"frequency",label:"Frequency",min:20,max:20000,step:10,unit:"Hz"},{param:"q",label:"Q",min:.1,max:20,step:.1,digits:1}],
        compressor:[{param:"attackMs",label:"Attack",min:0,max:500,step:1,unit:"ms"},{param:"releaseMs",label:"Release",min:0,max:2000,step:1,unit:"ms"},{param:"kneeDb",label:"Knee",min:0,max:40,step:.5,digits:1,unit:"dB"}]
    })[effect.type] || [] : []
    width: Math.min(parent?parent.width:420,effect ? (effect.type==="fable" ? TrackEffectsReference.data.fableWidths[effect.kind] : ({gain:200,eq3:420,filter:240,compressor:380,vst:300})[effect.type]) || 320 : 320)
    height: Math.min(implicitHeight,parent?parent.height*.9:implicitHeight)
    onAboutToHide: { root.cancelGestures(); root.cancelPreview() }
    AutomationController { id:controller; timeline:root.timeline; trackId:root.trackId; master:root.trackId==="" }
    Connections { target:root.timeline; function onDocumentReplaced() { root.close() } }
    function show(trackId,effectId,anchor) {
        root.cancelGestures()
        root.cancelPreview()
        root.trackId=trackId; root.effectId=effectId; root.previews={}; root.openGeneration=controller.gestureGeneration()
        root.openAt(anchor)
    }
    function formatHz(hz) { return hz>=1000?(hz/1000).toFixed(hz>=10000?1:2)+" kHz":Math.round(hz)+" Hz" }
    function fieldValue(def,value) { return Number((def.min+Math.round((Math.max(def.min,Math.min(def.max,value))-def.min)/def.step)*def.step).toFixed(4)) }
    function preview(p) { previews=Object.assign({},previews,p); controller.previewDevice(effectId, previews) }
    function cancelPreview() { controller.cancelDevice(effectId); previews={} }
    function patch(p) {
        if(controller.gestureGeneration()!==openGeneration) { cancelPreview(); return }
        const finalPatch=Object.assign({},previews,p)
        previews={}
        controller.commitDevice(effectId,finalPatch,trackId===""?"updateMasterEffect":"updateTrackEffect",{effectId:effectId,patch:finalPatch})
    }
    Flickable {
        anchors.fill: parent
        clip:true; contentWidth:width; contentHeight:params.implicitHeight; implicitHeight:params.implicitHeight
        boundsBehavior:Flickable.StopAtBounds
        Controls.ScrollBar.vertical:Ui.ScrollBar {}
        Column {
            id:params; width:parent.width; spacing:Ui.Metrics.md
            Row {
                width:parent.width
                spacing:Ui.Metrics.xs
                Ui.Text { role: Ui.Typography.SansLabel; anchors.verticalCenter:parent.verticalCenter; width:parent.width-closeEffect.width-parent.spacing; elide: Text.ElideRight; text:root.effect?(root.effect.type==="vst"?((root.effect.plugin && root.effect.plugin.name) || "VST3 Plugin"):(root.effect.type==="fable"?TrackEffectsReference.data.strings.labels[root.effect.kind]:(Targets.EFFECT_LABELS[root.effect.type] || root.effect.type))+" device"):"";}
                Ui.ToolbarIconButton { id:closeEffect; objectName:"close-effect-popover"; iconName:"close"; accessibleName:qsTr("Close effect"); onClicked:root.close() }
            }
            Loader {
                width:parent.width; active:root.effect!==null && root.effect.type==="eq3"
                sourceComponent:Column {
                    spacing:Ui.Metrics.md
                    MixerEq3Curve {
                        id:eqCurve
                        width:parent.width;effect:root.displayed;disabled:root.effect===null || root.effect.enabled===false;onPreview:p=>root.preview(p);onCommit:p=>root.patch(p);onCanceled:root.cancelPreview()
                        Connections { target:root; function onCancelGestures() { eqCurve.cancel() } }
                    }
                    Row {
                        width:parent.width;spacing:Ui.Metrics.micro
                        Repeater {
                            model:[{band:"low",label:"Low shelf",color:Ui.Theme.statusInfo},{band:"mid",label:"Mid peak",color:Ui.Theme.statusSuccess},{band:"high",label:"High shelf",color:Ui.Theme.statusWarning}]
                            delegate:Ui.Surface {
                                id: eqEntry
                                // JSON record supplied by the delegate model.
                                required property var modelData
                                // Three equal cards. The mid card carries one more line (Q), so all take its height.
                                width:(parent.width-2*Ui.Metrics.micro)/3;height:2*Ui.Metrics.xxxl+Ui.Metrics.xs
                                Rectangle { width:parent.width;height:Ui.Metrics.micro;color:eqEntry.modelData.color }
                                Column {
                                    x:Ui.Metrics.sm;y:Ui.Metrics.sm;width:parent.width-2*Ui.Metrics.sm
                                    Ui.Text { role: Ui.Typography.SansCaption; text:eqEntry.modelData.label;tone: Ui.Text.Secondary;}
                                    Ui.Text { role: Ui.Typography.MonoCaption; text:((root.displayed[eqEntry.modelData.band+"GainDb"] || 0)>=0?"+":"")+(root.displayed[eqEntry.modelData.band+"GainDb"] || 0).toFixed(1)+" dB";}
                                    Ui.Text { role: Ui.Typography.MonoCaption; text:root.formatHz(root.displayed[eqEntry.modelData.band+"Freq"] || 0);}
                                    Ui.Text { role: Ui.Typography.MonoCaption; visible:eqEntry.modelData.band==="mid";text:"Q "+(root.displayed.midQ || 1).toFixed(2);}
                                }
                            }
                        }
                    }
                    Ui.Text { role: Ui.Typography.SansCaption; width:parent.width;text:"Drag bands · scroll mid for Q";wrapMode:Text.WordWrap;tone: Ui.Text.Secondary;}
                }
            }
            Loader {
                width:parent.width;active:root.effect!==null && root.effect.type==="compressor"
                sourceComponent:Row {
                    spacing:Ui.Metrics.md
                    MixerCompressorCurve {
                        id:compressorCurve
                        effect:root.displayed;disabled:root.effect===null || root.effect.enabled===false;onPreview:p=>root.preview(p);onCommit:p=>root.patch(p);onCanceled:root.cancelPreview()
                        Connections { target:root; function onCancelGestures() { compressorCurve.cancel() } }
                    }
                    Grid {
                        width:parent.width-compressorCurve.width-parent.spacing;columns:2;spacing:Ui.Metrics.micro
                        Repeater {
                            model:[{key:"thresholdDb",label:"Threshold",unit:" dB"},{key:"ratio",label:"Ratio",unit:":1"},{key:"kneeDb",label:"Knee",unit:" dB"},{key:"attackMs",label:"Attack",unit:" ms"}]
                            delegate:Ui.Surface {
                                id: compressorEntry
                                // JSON record supplied by the delegate model.
                                required property var modelData
                                // The 2x2 grid of readouts spans the curve's height.
                                width:(parent.width-Ui.Metrics.micro)/2;height:(compressorCurve.height-Ui.Metrics.micro)/2
                                Rectangle { width:parent.width;height:Ui.Metrics.micro;color:compressorEntry.modelData.key==="thresholdDb"?Ui.Theme.statusInfo:Ui.Theme.statusWarning }
                                Column {
                                    x:Ui.Metrics.sm;y:Ui.Metrics.md;width:parent.width-2*Ui.Metrics.sm
                                    Ui.Text { role: Ui.Typography.SansCaption; text:compressorEntry.modelData.label;tone: Ui.Text.Secondary;}
                                    Ui.Text { role: Ui.Typography.MonoCaption; text:(root.displayed[compressorEntry.modelData.key] || 0).toFixed(1)+compressorEntry.modelData.unit;}
                                }
                            }
                        }
                    }
                }
            }
            Loader {
                width:parent.width; active:root.effect!==null && root.effect.type==="fable"
                sourceComponent: FableEffectEditor {
                    effect:root.displayed; disabled:root.effect===null || root.effect.enabled===false
                    onPreview:p=>root.preview(p)
                    onCommit:p=>{const all=Object.assign({},root.previews,p); if(Object.keys(all).length) root.patch(all); else root.previews={}}
                    onEditCanceled:root.cancelPreview()
                }
            }
            Column {
                width:parent.width;visible:root.effect!==null && root.effect.type==="filter";spacing:Ui.Metrics.xs
                Ui.Text { role: Ui.Typography.SansCaption; text:"Mode";tone: Ui.Text.Secondary;}
                Ui.Select {
                    objectName: "filter-mode"
                    width: parent.width
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Filter mode")
                    enabled: root.effect !== null && root.effect.enabled !== false
                    options: [{value:"lowpass",label:"Low-pass"},{value:"highpass",label:"High-pass"},{value:"bandpass",label:"Band-pass"}]
                    value: root.effect ? root.effect.mode : "lowpass"
                    onValueCommitted: selected => root.patch({mode: selected})
                }
            }
            Repeater {
                model:root.fields
                delegate:InspectorSliderRow {
                    cancelOnFocusLoss: true
                    // JSON record supplied by the delegate model.
                    required property var modelData
                    width:params.width;objectName:"effect-param-"+modelData.param
                    label:modelData.label;min:modelData.min;max:modelData.max;step:modelData.step
                    disabled:root.effect===null || root.effect.enabled===false
                    readonly property real current:root.displayed[modelData.param] || 0
                    value:current
                    display:current.toFixed(modelData.digits===undefined?(modelData.step<1?2:0):modelData.digits)+(modelData.unit?" "+modelData.unit:"")
                    onPreview:value=>{var p={};p[modelData.param]=root.fieldValue(modelData,value);root.preview(p)}
                    onCanceled: root.cancelPreview()
                    onChange:value=>{var p={};p[modelData.param]=root.fieldValue(modelData,value);root.patch(p)}
                }
            }
            Loader {
                width:parent.width; active:root.effect!==null && root.effect.type==="vst"
                sourceComponent: VstPluginControl {
                    width: parent.width
                    instrumentMode: false
                    instanceId: root.trackId === "" ? ("master-fx:" + root.effectId) : ("fx:" + root.trackId + ":" + root.effectId)
                    editorTitle: root.effect && root.effect.plugin && root.effect.plugin.name ? root.effect.plugin.name : "VST3 Effect"
                    plugin: root.effect ? (root.effect.plugin || null) : null
                    pluginState: root.effect ? (root.effect.state || "") : ""
                    wet: root.effect && root.effect.wet !== undefined ? root.effect.wet : 1.0
                    disabled: root.effect === null || root.effect.enabled === false
                    onPluginChosen: pluginRef => root.patch({ plugin: pluginRef, state: null })
                    onParameterPreviewed: patch => root.preview(patch)
                    onEditCanceled: root.cancelPreview()
                    onWetChangedRequested: value => root.patch({ wet: value })
                }
            }
            Ui.Text { role: Ui.Typography.SansCaption; width:parent.width;visible:root.effect!==null && root.effect.type==="compressor";text:"Drag T = threshold · R = ratio · scroll T = knee";wrapMode:Text.WordWrap;tone: Ui.Text.Secondary;}
            Ui.EditorButton { objectName:"remove-effect";variant:Ui.EditorButton.Destructive;text:"Remove effect";onClicked:{if (root.effect && root.effect.type === "vst") VstHost.closeEditor(root.trackId === "" ? ("master-fx:" + root.effectId) : ("fx:" + root.trackId + ":" + root.effectId)); controller.edit(root.trackId===""?"removeMasterEffect":"removeTrackEffect",{effectId:root.effectId});root.close()} }
        }
    }
}
