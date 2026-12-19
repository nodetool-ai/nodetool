#include "canvas/PaintStates.h"

#include "canvas/EditorSceneApi.h"
#include "graph/TypeStyle.h"
#include "graph/WorkflowGraphModel.h"
#include <qtnodes/ConnectionIdUtils.hpp>
#include <qtnodes/AbstractNodeGeometry.hpp>

namespace nodetool::canvas {
using namespace QtNodes;

CardPaintState cardPaintState(const EditorSceneApi &scene, const WorkflowGraphModel &model, const CardItemState &item) {
  const auto id = item.id;
  const auto &layout = model.layout(id);
  const auto kind = model.isReroute(id) ? CardKind::Reroute
                  : model.isGroup(id)   ? CardKind::Group
                  : model.isComment(id) ? CardKind::Comment
                                        : CardKind::Node;
  const auto zoom = item.zoom;
  const auto hasResult = kind == CardKind::Node && model.hasRuntimeOutput(id);
  const auto running = kind == CardKind::Node && model.runningShown(id);
  CardPaintState state{
      .theme = scene.theme(),
      .layout = layout,
      .bounds = item.bounds,
      .kind = kind,
      .zoom = zoom,
      .groupOpacity = scene.groupOpacity(id),
      .animationPhase = scene.animationPhase(),
      .runningAngle = running ? scene.runningAngle() : 90,
      .groupDropTarget = scene.dropGroup() == id,
      .selected = item.selected,
      .focused = !model.focusedNode().isEmpty() && model.focusedNode() == model.resourceId(id),
      .readOnly = model.readOnly(),
      .bypassed = model.bypassed(id),
      .live = kind == CardKind::Node && model.isLiveNode(id),
      .grouped = model.depth(id) > 0,
      .runningShown = running,
      .runtimeConnected = model.runtimeConnected(),
      .headerActionHovered = item.headerActionHovered,
      .footerHovered = item.footerHovered,
      .comment = kind == CardKind::Comment ? model.comment(id) : QJsonValue{}, // json-boundary: comment markdown or Lexical JSON
      .runtime = model.runtimeState(id),
      .outputRect = hasResult ? model.canvasResultRect(id) : QRectF{},
      .preview = hasResult ? model.runtimePreview(id) : QImage{},
      .hasCanvasMedia = hasResult && !model.canvasPlaybackRect(id).isEmpty(),
      .body = {},
      .handles = {},
  };
  state.body.hasResult = hasResult && !layout.sourceTab;
  state.body.running = state.runtime.status == QStringLiteral("running");
  state.body.hovered = item.hovered;
  if (scene.sliderDraftNode() == id) {
    state.body.draftProperty = scene.sliderDraftProperty();
    state.body.draftValue = scene.sliderDraftValue();
  }
  if (scene.miniKeyboardActiveNode() == id) {
    state.body.activeMidiNote = scene.miniKeyboardActiveNote();
    state.body.activeGate = scene.miniKeyboardActiveGate();
  }
  if (layout.body == CardBody::StepSequencer) {
    state.body.livePlaying = model.livePlaying() && state.live;
    state.body.liveStreamSeconds = model.liveStreamSeconds();
  }
  if (scene.cropDraftNode() == id) { state.body.cropDraft = scene.cropDraft(); }
  if (scene.paintDraftNode() == id) { state.body.paintDraft = scene.paintDraft(); }
  if (scene.brushCursorNode() == id) { state.body.brushCursor = scene.brushCursor(); }

  if (zoom > zoomedOutThreshold && (kind == CardKind::Node || kind == CardKind::Reroute)) {
    const auto &hover = scene.hoveredHandle();
    const auto &focus = model.focusedHandle();
    const bool allowInlinePortLabels = kind == CardKind::Node && !layout.collapsed && layout.body != CardBody::Content;
    const bool allowOutputLabels = allowInlinePortLabels && layout.body != CardBody::Preview &&
                                   layout.body != CardBody::Output && layout.body != CardBody::ConstantString;
    for (const auto side : {PortType::In, PortType::Out}) {
      const auto &rows = side == PortType::In ? layout.inputY : layout.outputY;
      for (PortIndex index = 0; index < PortIndex(rows.size()); ++index) {
        if (!model.portVisible(id, side, index)) { continue; }
        const auto type = kind == CardKind::Reroute ? model.rerouteHandleType(id)
                                                    : model.portData<QString>(id, side, index, PortRole::DataType);
        QString portLabel;
        if (side == PortType::In && allowInlinePortLabels) {
          for (const auto &row : layout.rows) {
            if (row.kind == NodeRowKind::Handle && row.port == int(index) && row.renameLabelRect.isEmpty()) {
              portLabel = row.label;
              break;
            }
          }
        } else if (side == PortType::Out && allowOutputLabels &&
                   model.portName(id, side, index) != QLatin1String("__control__")) {
          portLabel = model.portData<QString>(id, side, index, PortRole::Caption);
        }
        state.handles.append(HandlePaintState{
            .position = scene.nodeGeometry().portPosition(id, side, index),
            .color = typeColor(type),
            .label = std::move(portLabel),
            .output = side == PortType::Out,
            .collect = side == PortType::In && model.portIsCollect(id, side, index),
            .hovered = hover.node == id && hover.type == side && hover.index == index,
            .focused = state.focused && focus.side == side && model.portName(id, side, index) == focus.name,
            .connectable = scene.handleConnectable(id, side, index),
        });
      }
    }
  }
  return state;
}

WirePaintState wireGeometry(const WorkflowGraphModel &model, ConnectionId id, QPointF out, QPointF in, bool draft) {
  WirePaintState state;
  state.out = out;
  state.in = in;
  state.visible = model.wireVisible(id);
  state.control = !draft && model.isControlWire(id);
  state.draft = draft;
  return state;
}

void fillWirePaintState(WirePaintState &state, const EditorSceneApi &scene, const WorkflowGraphModel &model,
                        ConnectionId id, bool selected, bool hovered, double zoom,
                        const std::function<bool(NodeId)> &nodeSelected) {
  state.selected = selected;
  state.hovered = hovered;
  if (state.draft) {
    const auto side = id.outNodeId != InvalidNodeId ? PortType::Out : PortType::In;
    const auto node = getNodeId(side, id);
    const auto index = getPortIndex(side, id);
    state.draftFromOutput = side == PortType::Out;
    state.sourceColor = typeColor(model.portData<QString>(node, side, index, PortRole::DataType));
    state.control = model.portIsControl(node, side, index);
  } else if (!state.control) {
    const auto runtime = model.runtimeEdgeState(id);
    state.sourceColor = model.wirePortColor(id, PortType::Out);
    state.targetColor = model.wirePortColor(id, PortType::In);
    state.endpointSelected = nodeSelected(id.outNodeId) || nodeSelected(id.inNodeId);
    state.bypassed = model.bypassed(id.outNodeId) || model.bypassed(id.inNodeId);
    state.streaming = model.metadata(id.outNodeId)["is_streaming_output"].toBool();
    state.flowing = model.runtimeWireFlowing(id) && model.runtimeConnected();
    state.messageSent = runtime.status == QLatin1String("message_sent");
    state.counter = runtime.counterInt();
    state.connecting = scene.draftEnd().node != InvalidNodeId;
    state.animationActive = scene.animationActive();
    state.animationPhase = scene.animationPhase();
    state.zoom = zoom;
    if (const auto live = model.liveEdgeValue(id)) {
      const QString srcHandle = model.edgeSourceHandle(id);
      const QString dstHandle = model.edgeTargetHandle(id);
      const bool isAudio = live->kind == WorkflowGraphModel::LiveEdgeValue::Kind::Audio;
      state.liveKind = WirePainter::classifyLiveWire(isAudio, srcHandle, dstHandle);
      state.liveIntensity =
          WirePainter::computeLiveIntensity(state.liveKind, live->value, live->peak, live->rms, srcHandle, dstHandle);
      state.liveHot = isAudio && live->peak >= 0.98f;
    }
  }
}

} // namespace nodetool::canvas
