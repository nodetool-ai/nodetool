#include "ui/CanvasOverlay.h"
#include "CompatibleNodePicker.h"
#include "canvas/CanvasStyle.h"
#include "canvas/EditorSceneApi.h"
#include "WorkflowGraphModel.h"
#include "CompatibleNodePlacement.h"
#include "BodyConnectionRules.h"
#include "NodeCreation.h"
#include "document/ConnectionTypes.h"
#include <QApplication>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QWheelEvent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QSet>
#include <QTimer>
#include <QUuid>
#include <immer/flex_vector_transient.hpp>
#include <algorithm>

namespace nodetool {
namespace schema = node_editor::schema;
namespace {
schema::PropertyTypeMetadata propertyTypeOf(const schema::Property &prop) {
  if (!prop.type.type.isEmpty()) { return prop.type; }
  if (prop.extras.value(QLatin1String("type")).isString()) {
    schema::PropertyTypeMetadata out;
    out.omittedFields_.set();
    return out.withType(prop.extras.value(QLatin1String("type")).toString());
  }
  return {};
}
schema::PropertyTypeMetadata outputTypeOf(const schema::OutputSlot &slot) {
  if (!slot.type.type.isEmpty()) { return slot.type; }
  if (slot.extras.value(QLatin1String("type")).isString()) {
    schema::PropertyTypeMetadata out;
    out.omittedFields_.set();
    return out.withType(slot.extras.value(QLatin1String("type")).toString());
  }
  return {};
}
QString typeSignature(const schema::PropertyTypeMetadata &type, int depth = 0) {
  if (depth > 32) { return {}; }
  QString out = type.type + QChar('|') + type.type_nameOr() + QChar('|')
      + (type.optional.value_or(false) ? QChar('1') : QChar('0'));
  if (type.type_args.has_value() && !type.type_args->empty()) {
    out += QChar('[');
    for (size_t i = 0; i < type.type_args->size(); ++i) {
      if (i > 0) { out += QChar(','); }
      if (const auto *arg = type.type_args->at(i).get()) { out += typeSignature(*arg, depth + 1); }
    }
    out += QChar(']');
  }
  return out;
}
// KeyboardConnectionPicker.tsx titleize: snake_case words, each capitalized.
QString titleizedHandle(const QString &name) {
  auto words = name.split('_');
  for (auto &word : words) { if (!word.isEmpty()) { word[0] = word[0].toUpper(); } }
  return words.join(' ');
}
QString metadataNodeType(const schema::NodeMetadata &metadata) {
  return !metadata.node_type.isEmpty() ? metadata.node_type : metadata.extras.value(QLatin1String("type")).toString();
}
// web config/data_types.ts labelForType over NODETOOL_DATA_TYPES.
QString labelForType(const QString &type) {
  static const QHash<QString, QString> labels{
    {"any", "Any"}, {"notype", "No Type"}, {"asset", "Asset"}, {"audio", "Audio"}, {"video", "Video"}, {"sketch", "Sketch"},
    {"timeline", "Timeline"}, {"script", "Script"}, {"storyboard", "Storyboard"}, {"entity", "Entity"}, {"keyframe", "Keyframe"},
    {"video_element", "Video Element"}, {"shot", "Shot"}, {"game_slot", "Game Slot"}, {"slot_fill", "Slot Fill"}, {"bool", "Boolean"},
    {"chunk", "Chunk"}, {"cv", "CV"}, {"dataframe", "Dataframe"}, {"document", "Document"}, {"dict", "Dictionary"}, {"enum", "Enumeration"},
    {"file", "File"}, {"float", "Float"}, {"folder", "Folder"}, {"image", "Image"}, {"int", "Integer"}, {"list", "List"}, {"str", "String"},
    {"tensor", "Tensor"}, {"text", "Text"}, {"union", "Union"}, {"language_model", "Language Model"}, {"embedding_model", "Embedding Model"},
    {"asr_model", "ASR Model"}, {"rerank_model", "Rerank Model"}, {"bytes", "Bytes"}, {"collection", "Collection"}, {"font", "Font"},
    {"image_size", "Image size"}, {"llama_cpp_model", "Llama.cpp model"}, {"llama_model", "Llama model (HF)"}, {"message", "Message"},
    {"mistral_model", "Mistral model"}, {"model_3d_model", "3D pipeline model"}, {"none", "None"}, {"task", "Task"}, {"thread", "Thread"},
    {"model_ref", "Model Reference"}, {"image_model", "Image Model"}, {"tjs.cached", "Transformers.js model (tjs.*)"},
    {"torch_tensor", "Torch tensor"}, {"tts_model", "TTS model"}, {"music_model", "Music model"},
    {"audio_to_audio_model", "Audio to audio model"}, {"video_model", "Video model"}, {"workflow", "Workflow"}, {"datetime", "DateTime"},
    {"date", "Date"}, {"object", "Object"}, {"json", "JSON"}, {"model_3d", "Model 3D"}, {"np_array", "NumPy Array"}};
  auto name = type;
  if (name.startsWith("nodetool.")) { name = name.mid(9); }
  if (name == "model3d") { name = "model_3d"; }
  if (const auto found = labels.constFind(name); found != labels.constEnd()) { return found.value(); }
  if (name.startsWith("tjs.")) { return labels.value("tjs.cached"); }
  return {};
}
// web InputContextMenu.tsx NODE_PATHS_BY_TYPE and LIST_CONSTANT_PATHS.
struct NodePaths { QString input, constant, sourceHandle, label; };
const NodePaths *nodePathsFor(const QString &type) {
  static const QHash<QString, NodePaths> paths{
    {"str", {"nodetool.input.StringInput", "nodetool.constant.String"}},
    {"int", {"nodetool.input.IntegerInput", "nodetool.constant.Integer"}},
    {"float", {"nodetool.input.FloatInput", "nodetool.constant.Float"}},
    {"bool", {"nodetool.input.BooleanInput", "nodetool.constant.Bool"}},
    {"boolean", {"nodetool.input.BooleanInput", "nodetool.constant.Bool"}},
    {"image", {"nodetool.input.ImageInput", "nodetool.constant.Image"}},
    {"audio", {"nodetool.input.AudioInput", "nodetool.constant.Audio"}},
    {"video", {"nodetool.input.VideoInput", "nodetool.constant.Video"}},
    {"document", {"nodetool.input.DocumentInput", "nodetool.constant.Document"}},
    {"dataframe", {"nodetool.input.DataframeInput", "nodetool.constant.DataFrame"}},
    {"enum", {"nodetool.input.SelectInput", "nodetool.constant.Select"}},
    {"language_model", {"nodetool.input.LanguageModelInput", "nodetool.constant.LanguageModelConstant"}},
    {"image_model", {"nodetool.input.ImageModelInput", "nodetool.constant.ImageModelConstant"}},
    {"video_model", {"nodetool.input.VideoModelInput", "nodetool.constant.VideoModelConstant"}},
    {"tts_model", {"nodetool.input.TTSModelInput", "nodetool.constant.TTSModelConstant"}},
    {"asr_model", {"nodetool.input.ASRModelInput", "nodetool.constant.ASRModelConstant"}},
    {"embedding_model", {"nodetool.input.EmbeddingModelInput", "nodetool.constant.EmbeddingModelConstant"}},
    {"image_size", {"nodetool.input.ImageSizeInput", "nodetool.constant.ImageSize", "image_size"}}};
  const auto found = paths.constFind(type);
  return found == paths.constEnd() ? nullptr : &found.value();
}
const NodePaths *listPathsFor(const QString &element) {
  static const QHash<QString, NodePaths> paths{
    {"image", {"nodetool.input.ImageListInput", "nodetool.constant.ImageList", {}, "Image List"}},
    {"video", {"nodetool.input.VideoListInput", "nodetool.constant.VideoList", {}, "Video List"}},
    {"audio", {"nodetool.input.AudioListInput", "nodetool.constant.AudioList", {}, "Audio List"}},
    {"text", {"nodetool.input.TextListInput", "nodetool.constant.TextList", {}, "Text List"}},
    {"str", {"nodetool.input.StringListInput", "nodetool.constant.TextList", {}, "Text List"}}};
  const auto found = paths.constFind(element);
  return found == paths.constEnd() ? nullptr : &found.value();
}
// web utils/codeGenEntryPoints.ts: a handle name as a free JavaScript identifier on the Code node.
const QString codeNodeType = QStringLiteral("nodetool.code.Code");
QString codePortName(const QString &handle, const QString &fallback, const QSet<QString> &taken) {
  // @nodetool-ai/protocol api-schemas/code-gen.ts RESERVED_PORT_NAMES.
  static const QSet<QString> reserved{"await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
    "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "function", "if", "implements", "import", "in",
    "instanceof", "interface", "let", "new", "null", "package", "private", "protected", "public", "return", "static", "super",
    "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield"};
  static const QRegularExpression outside(QStringLiteral("[^A-Za-z0-9_$]")), identifier(QStringLiteral("^[A-Za-z_$][A-Za-z0-9_$]*$"));
  auto base = QString(handle).replace(outside, QStringLiteral("_"));
  if (!base.isEmpty() && base.front().isDigit()) { base.prepend('_'); }
  base = base.left(64);
  if (!identifier.match(base).hasMatch()) { base = fallback; }
  const auto free = [&](const QString &name) { return !taken.contains(name) && !reserved.contains(name); };
  if (free(base)) { return base; }
  const auto stem = base.left(61);
  int suffix = 2;
  while (!free(stem + "_" + QString::number(suffix))) { ++suffix; }
  return stem + "_" + QString::number(suffix);
}
// web utils/dynamicSlots.ts defaultValueForType.
QJsonValue defaultValueFor(const QString &type) { // json-boundary: dynamic property seed value
  if (type == "str" || type == "text" || type == "any") { return QString(); }
  if (type == "int" || type == "float" || type == "number") { return 0; }
  if (type == "bool") { return false; }
  if (type == "list") { return QJsonArray{}; } // json-boundary: dynamic property seed value
  if (type == "dict") { return QJsonObject{}; } // json-boundary: dynamic property seed value
  return QJsonValue::Null; // json-boundary: dynamic property seed value
}
// web utils/TypeHandler.ts isCollectType: a list of one concrete element type.
bool isCollect(const schema::PropertyTypeMetadata &type) {
  if (type.type != QLatin1String("list") || !type.type_args.has_value() || type.type_args->size() != 1) { return false; }
  const auto *elem = type.type_args->front().get();
  return elem && !elem->type.isEmpty() && elem->type != QLatin1String("any");
}
} // namespace

CompatibleNodePicker::CompatibleNodePicker(WorkflowGraphModel &model,
    EditorSceneApi &scene, QuickCanvas &canvas, QQmlEngine *engine, QObject *parent)
    : QObject(parent), model_(model), scene_(scene), canvas_(canvas), engine_(engine) {
  connect(&scene_.interaction(), &canvas::CanvasInteraction::looseWireDropped, this, &CompatibleNodePicker::open);
  connect(&scene_.interaction(), &canvas::CanvasInteraction::wireBodyDropped, this, &CompatibleNodePicker::openBody);
  connect(&scene_.interaction(), &canvas::CanvasInteraction::handleContextMenuRequested, this, &CompatibleNodePicker::open);
  connect(&model_, &WorkflowGraphModel::projectionAboutToChange, this, &CompatibleNodePicker::cancel);
  connect(&canvas_, &CanvasSurface::viewportMoved, this, [this] { if (active_) { positionWidget(); } });
  qApp->installEventFilter(this);
}
CompatibleNodePicker::~CompatibleNodePicker() {
  qApp->removeEventFilter(this);
  active_ = false;
  ++generation_;
}
void CompatibleNodePicker::setTypedCatalog(std::vector<schema::NodeMetadata> catalog) {
  cancel();
  catalog_ = std::move(catalog);
  compatibleCache_.clear();
}
void CompatibleNodePicker::setCatalog(const QJsonArray &catalog) { // json-boundary: legacy JSON facade
  std::vector<schema::NodeMetadata> decoded;
  decoded.reserve(static_cast<size_t>(catalog.size()));
  for (const auto &v : catalog) { decoded.push_back(schema::NodeMetadata::fromJson(v.toObject())); }
  setTypedCatalog(std::move(decoded));
}
QString CompatibleNodePicker::title() const {
  if (keyboard_) { return tr("Connect %1").arg(titleizedHandle(handle_)); }
  if (body_ != QtNodes::InvalidNodeId) { return port_ == QtNodes::PortType::Out ? tr("Choose an input port") : tr("Choose an output port"); }
  return port_ == QtNodes::PortType::Out ? tr("Connect to a new node") : tr("Connect from a new node");
}
bool CompatibleNodePicker::current() const {
  if (!active_ || model_.readOnly() || model_.resourceId(node_) != resource_
      || (body_ != QtNodes::InvalidNodeId && model_.resourceId(body_) != bodyResource_)) { return false; }
  return model_.portName(node_, port_, index_) == handle_
      && model_.portTypeMetadata(node_, port_, index_) == type_;
}
bool CompatibleNodePicker::initialize(QtNodes::NodeId node, QtNodes::PortType port,
    QtNodes::PortIndex index, const QPointF &position) {
  if (model_.readOnly() || !model_.nodeExists(node) || model_.metadata(node).isEmpty() || !engine_ ||
      (port != QtNodes::PortType::In && port != QtNodes::PortType::Out)) { return false; }
  const auto name = model_.portName(node, port, index);
  const auto type = model_.portTypeMetadata(node, port, index);
  if (name.isEmpty() || type.type.isEmpty()) { return false; }
  type_ = type;
  node_ = node;
  port_ = port;
  index_ = index;
  position_ = position;
  resource_ = model_.resourceId(node);
  handle_ = name;
  return true;
}
void CompatibleNodePicker::addCandidate(QVector<Candidate> &into, QVariantMap row) {
  const auto label = row["label"].toString();
  const auto text = (label + " " + row["type"].toString() + " " + row["port"].toString()).toCaseFolded();
  into.append(Candidate{std::move(row), text, label.toCaseFolded()});
}
QVector<CompatibleNodePicker::Candidate> CompatibleNodePicker::catalogCandidates() const {
  QVector<Candidate> result;
  QSet<QString> seen;
  const bool forward = port_ == QtNodes::PortType::Out;
  struct MatchedPort { QString name, title; schema::PropertyTypeMetadata type; };
  for (const auto &metadata : catalog_) {
    const auto type = metadataNodeType(metadata);
    if (type.isEmpty() || metadata.hiddenOr(false)) { continue; }
    QVector<MatchedPort> matches;
    if (forward) {
      if (metadata.properties.has_value()) {
        for (const auto &prop : *metadata.properties) {
          if (prop.name.isEmpty()) { continue; }
          const auto other = propertyTypeOf(prop);
          if (node_editor::connectionTypesCompatible(type_, other)) {
            matches.append({prop.name, prop.titleOr(prop.name), other});
          }
        }
      }
    } else {
      if (metadata.outputs.has_value()) {
        for (const auto &slot : *metadata.outputs) {
          if (slot.name.isEmpty()) { continue; }
          const auto other = outputTypeOf(slot);
          if (node_editor::connectionTypesCompatible(other, type_)) {
            matches.append({slot.name, slot.extras.value(QLatin1String("title")).toString(slot.name), other});
          }
        }
      }
    }
    const bool typed = std::any_of(matches.begin(), matches.end(), [](const auto &p) { return p.type.type != QLatin1String("any"); });
    if (typed) { matches.removeIf([](const auto &p) { return p.type.type == QLatin1String("any"); }); }
    if (forward) {
      if (metadata.input_fields.has_value()) {
        const auto &declared = *metadata.input_fields;
        const auto isDeclared = [&](const MatchedPort &p) {
          return std::find(declared.begin(), declared.end(), p.name) != declared.end();
        };
        if (std::any_of(matches.begin(), matches.end(), isDeclared)) {
          matches.removeIf([&](const MatchedPort &p) { return !isDeclared(p); });
        }
      }
    } else {
      const auto primary = metadata.primary_outputOr();
      const auto found = std::find_if(matches.begin(), matches.end(), [&](const auto &p) { return p.name == primary; });
      if (found != matches.end()) { const auto selected = *found; matches = {selected}; }
    }
    const auto nodeTitle = metadata.title.isEmpty() ? type.section('.', -1) : metadata.title;
    const auto nodeNs = metadata.namespace_.isEmpty() ? type.section('.', 0, -2) : metadata.namespace_;
    for (const auto &match : matches) {
      const auto key = type + "\n" + match.name;
      if (seen.contains(key)) { continue; }
      seen.insert(key);
      addCandidate(result, QVariantMap{{"key", key}, {"type", type}, {"port", match.name},
        {"label", nodeTitle}, {"namespace", nodeNs},
        {"portLabel", match.title}, {"typeLabel", match.type.type}});
      result.last().node = {type, metadata.title, metadata.namespace_,
        metadata.description, metadata.deprecatedOr(false)};
    }
  }
  return result;
}
void CompatibleNodePicker::open(QtNodes::NodeId node, QtNodes::PortType port,
    QtNodes::PortIndex index, const QPointF &position) {
  cancel();
  if (!initialize(node, port, index, position)) { return; }
  // The rows depend only on the catalog, the direction and the port type.
  const auto cacheKey = QString::number(int(port)) + QChar(':') + typeSignature(type_);
  auto cached = compatibleCache_.find(cacheKey);
  if (cached == compatibleCache_.end()) { cached = compatibleCache_.insert(cacheKey, catalogCandidates()); }
  candidates_ = *cached;
  rowsValid_ = false;
  buildFixed();
  showWidget();
}
void CompatibleNodePicker::openKeyboard(QtNodes::NodeId node, QtNodes::PortType port,
    QtNodes::PortIndex index, const QPointF &position) {
  cancel();
  if (!initialize(node, port, index, position)) { return; }
  keyboard_ = true;
  const auto cacheKey = QString::number(int(port)) + QChar(':') + typeSignature(type_);
  auto cached = compatibleCache_.find(cacheKey);
  if (cached == compatibleCache_.end()) { cached = compatibleCache_.insert(cacheKey, catalogCandidates()); }
  candidates_ = *cached;
  existing_ = existingCandidates();
  rowsValid_ = false;
  if (!connectedEdges().isEmpty()) {
    const auto count = connectedEdges().size();
    fixed_.append(FixedAction{"fixed\ndisconnect", count == 1 ? tr("Disconnect 1 edge") : tr("Disconnect %1 edges").arg(count),
                              {}, {}, {}, {}, false, true});
  }
  showWidget();
}
QStringList CompatibleNodePicker::connectedEdges() const {
  QStringList ids;
  const bool forward = port_ == QtNodes::PortType::Out;
  for (const auto &value : model_.edgeSnapshot()) {
    const auto edge = schema::GraphEdge::fromJson(value.toObject());
    if ((forward ? edge.source : edge.target) == resource_ && (forward ? edge.sourceHandle : edge.targetHandle) == handle_) {
      ids.append(edge.idOr());
    }
  }
  return ids;
}
// KeyboardConnectionPicker.tsx: every compatible port on another node whose wire
// the graph would accept. A wire that already exists or closes a cycle is left out.
QVector<CompatibleNodePicker::Candidate> CompatibleNodePicker::existingCandidates() const {
  QVector<Candidate> result;
  const bool forward = port_ == QtNodes::PortType::Out;
  QHash<QString, QStringList> downstream;
  QSet<QString> wired;
  for (const auto &value : model_.edgeSnapshot()) {
    const auto edge = schema::GraphEdge::fromJson(value.toObject());
    downstream[edge.source].append(edge.target);
    wired.insert(edge.source + "\n" + edge.sourceHandle + "\n" + edge.target + "\n" + edge.targetHandle);
  }
  const auto reaches = [&](const QString &from, const QString &to) {
    QStringList pending{from};
    QSet<QString> visited;
    while (!pending.isEmpty()) {
      const auto id = pending.takeLast();
      if (id == to) { return true; }
      if (visited.contains(id)) { continue; }
      visited.insert(id);
      pending.append(downstream.value(id));
    }
    return false;
  };
  struct Entry { QPointF position; QString resource; QtNodes::NodeId id; };
  QVector<Entry> nodes;
  for (const auto id : model_.allNodeIds()) {
    if (id == node_ || model_.isGroup(id) || model_.isComment(id) || model_.metadata(id).isEmpty()) { continue; }
    nodes.append({model_.nodeData(id, QtNodes::NodeRole::Position).toPointF(), model_.resourceId(id), id});
  }
  // allNodeIds is unordered. Reading order keeps the list stable between opens.
  std::sort(nodes.begin(), nodes.end(), [](const Entry &a, const Entry &b) {
    return a.position.y() != b.position.y() ? a.position.y() < b.position.y()
         : a.position.x() != b.position.x() ? a.position.x() < b.position.x() : a.resource < b.resource;
  });
  for (const auto &entry : nodes) {
    const auto snapshot = schema::GraphNode::fromJson(model_.nodeSnapshot(entry.id));
    const auto metadata = schema::NodeMetadata::fromJson(model_.metadata(entry.id));
    // Downstream of our output: the other node must not already reach this one.
    if (forward ? reaches(entry.resource, resource_) : reaches(resource_, entry.resource)) { continue; }
    // The title the card shows (node.data.title || metadata.title on the web).
    const auto title = model_.layout(entry.id).title;
    for (const auto &port : typedBodyPorts(snapshot, metadata, !forward)) {
      if (port.name == "__control__" || handle_ == "__control__") { continue; }
      const bool compatible = forward ? node_editor::connectionTypesCompatible(type_, port.type)
                                      : node_editor::connectionTypesCompatible(port.type, type_);
      if (!compatible) { continue; }
      const auto key = forward ? resource_ + "\n" + handle_ + "\n" + entry.resource + "\n" + port.name
                               : entry.resource + "\n" + port.name + "\n" + resource_ + "\n" + handle_;
      if (wired.contains(key)) { continue; }
      addCandidate(result, QVariantMap{{"key", "existing\n" + entry.resource + "\n" + port.name}, {"port", port.name},
        {"type", snapshot.type}, {"label", title}, {"portLabel", titleizedHandle(port.name)},
        {"typeLabel", tr("Existing node")}, {"existing", true}});
      // The filter reads node title and handle title, as the web does.
      result.last().text = (title + " " + titleizedHandle(port.name)).toCaseFolded();
    }
  }
  return result;
}
void CompatibleNodePicker::showWidget() {
  active_ = true;
  // Keep the picker item for its lifetime so the QML compiles once.
  if (!widget_) {
    const QUrl source("qrc:/qt/qml/NodeTool/NodeEditor/CompatibleNodePicker.qml");
    const QVariantMap properties{{"picker", QVariant::fromValue(this)}};
    widget_ = CanvasOverlay::onQuickCanvas(canvas_, *engine_, source, properties, 80);
    if (!widget_->rootObject()) { cancel(); return; }
    widget_->setObjectName("compatible-node-picker");
  }
  widget_->rootObject()->setProperty("activationToken", generation_);
  widget_->setEnabled(true);
  positionWidget();
  widget_->show();
  canvas_.setFocus(Qt::MouseFocusReason);
  widget_->setFocus(Qt::MouseFocusReason);
  emit changed();
  QTimer::singleShot(0, this, [this, token = generation_] {
    if (current() && token == generation_ && widget_) { QMetaObject::invokeMethod(widget_->rootObject(), "activate"); }
  });
}
void CompatibleNodePicker::applyBody(const QString &port, const QJsonArray &prefix, // json-boundary: document command batch prefix
    const std::optional<schema::PropertyTypeMetadata> &sourceTypeOverride, bool newDynamicInput) {
  if (!current()) { cancel(); return; }
  const bool forward = port_ == QtNodes::PortType::Out;
  const auto command = bodyConnectionCommand(model_, forward ? node_ : body_, forward ? handle_ : port,
      forward ? body_ : node_, forward ? port : handle_, prefix, sourceTypeOverride, newDynamicInput);
  cancel();
  if (applyCommand) { applyCommand(command); }
}
void CompatibleNodePicker::openBody(QtNodes::NodeId node, QtNodes::PortType port,
    QtNodes::PortIndex index, QtNodes::NodeId target, const QPointF &position) {
  cancel();
  if (!initialize(node, port, index, position) || !model_.nodeExists(target) || model_.metadata(target).isEmpty()) { return; }
  body_ = target;
  bodyResource_ = model_.resourceId(target);
  active_ = true;
  const auto snapshot = schema::GraphNode::fromJson(model_.nodeSnapshot(target));
  const auto metadata = schema::NodeMetadata::fromJson(model_.metadata(target));
  const auto origin = schema::GraphNode::fromJson(model_.nodeSnapshot(node));
  const bool forward = port == QtNodes::PortType::Out;
  const auto dynamic = [&](bool output) {
    const auto name = dynamicBodyPortName(origin, snapshot, metadata, output);
    QJsonObject command{{"op", output ? "addDynamicOutput" : "addDynamicInput"}, {"id", bodyResource_}, {"name", name}}; // json-boundary: document command payload
    schema::PropertyTypeMetadata declared = type_;
    if (output) {
      declared = schema::PropertyTypeMetadata{};
      declared.omittedFields_.set();
      declared = declared.withType(type_.type);
      declared.optional = false;
      declared.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{};
      declared.type_name = schema::Nullable<QString>{QString{}};
    }
    if (output || type_.type != QLatin1String("any")) { command["type"] = declared.toJson(); }
    applyBody(name, QJsonArray{command}, output ? std::optional<schema::PropertyTypeMetadata>{declared} : std::nullopt, !output); // json-boundary: document command batch prefix
  };
  if (!forward && metadata.supports_dynamic_outputsOr(false)) { dynamic(true); return; }
  const auto &type = snapshot.type;
  if (type == QLatin1String("nodetool.control.Reroute")) { applyBody(forward ? "input_value" : "output"); return; }
  if (forward && type == QLatin1String("nodetool.workflows.base_node.Preview")) { applyBody("value"); return; }
  if (forward && handle_ == QLatin1String("__control__")) { applyBody("__control__"); return; }
  if (forward && metadata.supports_dynamic_inputsOr(false) && !schemaOnlyInputs(type)) {
    const auto local = canvas_.mapToNode(target, position);
    for (const auto &row : model_.layout(target).rows) {
      if ((row.action == "addInput" || row.action == "addContentInput") && row.rect.contains(local)) {
        dynamic(false);
        return;
      }
    }
  }
  for (const auto &candidate : typedBodyPorts(snapshot, metadata, !forward)) {
    const bool compatible = forward ? node_editor::connectionTypesCompatible(type_, candidate.type)
                                    : node_editor::connectionTypesCompatible(candidate.type, type_);
    if (!compatible) { continue; }
    addCandidate(candidates_, QVariantMap{{"key", candidate.name}, {"port", candidate.name},
      {"type", type}, {"label", candidate.name}, {"portLabel", candidate.name}, {"typeLabel", candidate.type.type}});
  }
  rowsValid_ = false;
  if (candidates_.size() == 1) { applyBody(candidates_.first().row["port"].toString()); return; }
  if (candidates_.size() > 1) { showWidget(); return; }
  if (forward && metadata.supports_dynamic_inputsOr(false) && !schemaOnlyInputs(type)) { dynamic(false); return; }
  cancel();
}
QVariantList CompatibleNodePicker::rows() const {
  if (rowsValid_) { return rowsCache_; }
  rowsCache_.clear();
  if (body_ == QtNodes::InvalidNodeId) {
    // ConnectableNodes.tsx: rankSearchNodes over the compatible nodes, with the
    // recent and quick-action boosts. A node keeps its compatible ports together.
    QList<CatalogSearchNode> nodes;
    QVector<QVector<int>> ports;
    QHash<QString, int> at;
    for (int i = 0; i < candidates_.size(); ++i) {
      const auto &node = candidates_[i].node;
      auto found = at.constFind(node.type);
      if (found == at.constEnd()) { found = at.insert(node.type, int(nodes.size())); nodes.append(node); ports.append(QVector<int>{}); }
      ports[found.value()].append(i);
    }
    if (keyboard_) {
      // The web lists the existing ports first, filtered by node and handle title.
      const auto terms = query_.simplified().toCaseFolded().split(' ', Qt::SkipEmptyParts);
      for (const auto &candidate : existing_) {
        if (std::all_of(terms.begin(), terms.end(), [&](const auto &term) { return candidate.text.contains(term); })) { rowsCache_.append(candidate.row); }
      }
    }
    const auto recent = recentTypes ? recentTypes() : QStringList{};
    for (const int node : ranker_.rank(nodes, query_, recent)) {
      for (const int i : ports[node]) { rowsCache_.append(candidates_[i].row); }
    }
    rowsValid_ = true;
    return rowsCache_;
  }
  // A body drop lists one node's ports, which the query matches by name.
  const auto terms = query_.simplified().toCaseFolded().split(' ', Qt::SkipEmptyParts);
  for (const auto &candidate : candidates_) {
    if (std::all_of(terms.begin(), terms.end(), [&](const auto &term) { return candidate.text.contains(term); })) { rowsCache_.append(candidate.row); }
  }
  rowsValid_ = true;
  return rowsCache_;
}
const schema::NodeMetadata *CompatibleNodePicker::metadataFor(const QString &type) const {
  for (const auto &entry : catalog_) {
    if (metadataNodeType(entry) == type) { return &entry; }
  }
  return nullptr;
}
void CompatibleNodePicker::buildFixed() {
  fixed_.clear();
  const auto &source = type_;
  const auto &type = source.type;
  const auto add = [this](const QString &key, const QString &label, const QString &nodeType, const QString &port,
                          const QString &receivingName = {}, const QJsonObject &overrides = {}, bool replace = false) { // json-boundary: dynamic property overrides
    if (!metadataFor(nodeType)) { return; }
    fixed_.append(FixedAction{"fixed\n" + key, label, nodeType, port, receivingName, overrides, replace});
  };
  if (port_ == QtNodes::PortType::Out) {
    // OutputContextMenu.tsx: Preview, Output, Reroute, Save <Type>, the quick actions, Delete output.
    add("preview", tr("Preview"), "nodetool.workflows.base_node.Preview", "value");
    add("output", tr("Output"), "nodetool.output.Output", "value");
    add("reroute", tr("Reroute"), "nodetool.control.Reroute", "input_value");
    if (!type.isEmpty()) {
      const auto label = labelForType(type).remove(' ');
      if (const auto *save = metadataFor("nodetool." + label.toLower() + ".Save" + label)) {
        QString port = "value";
        if (save->properties.has_value()) {
          for (const auto &property : *save->properties) {
            if (node_editor::connectionTypesCompatible(source, propertyTypeOf(property))) { port = property.name; break; }
          }
        }
        const auto typeName = source.type_nameOr();
        const auto text = type == "string" ? tr("Save text")
            : !typeName.isEmpty() ? tr("Save %1").arg(typeName.left(1).toUpper() + typeName.mid(1)) : tr("Save");
        add("save", text, metadataNodeType(*save), port);
      }
    }
    // OutputContextMenu.tsx: "Transform this output…" seeds a Code node input from the output.
    if (!type.isEmpty() && !handle_.startsWith("__") && metadataFor(codeNodeType)) {
      FixedAction transform{"fixed\ntransform", tr("Transform this output…"), codeNodeType};
      transform.code = true;
      fixed_.append(transform);
    }
    // web config/outputQuickActions.ts outputQuickActionsFor.
    if (type == "image") {
      add("upscale", tr("Upscale"), "nodetool.image.Upscale", "image");
      add("remove-background", tr("Remove background"), "nodetool.image.RemoveBackground", "image");
      add("edit", tr("Edit with prompt"), "nodetool.image.ImageToImage", "image");
    }
    if (model_.metadata(node_)["supports_dynamic_outputs"].toBool()
        && model_.nodeSnapshot(node_)["dynamic_outputs"].toObject().contains(handle_)) {
      fixed_.append(FixedAction{"fixed\ndelete-output", tr("Delete output"), {}, {}, {}, {}, false, true});
    }
    return;
  }
  // InputContextMenu.tsx: the collect element rows, Constant, Input, Prompt.
  const bool collect = isCollect(source);
  const QString elementType = collect ? source.type_args->front().get()->type : QString{};
  const auto *special = collect ? listPathsFor(elementType) : nullptr;
  const auto *paths = nodePathsFor(type);
  const auto label = labelForType(type).remove(' ');
  const auto inputPath = special ? special->input : paths ? paths->input : "nodetool.input." + label + "Input";
  const auto constantPath = special ? special->constant : paths ? paths->constant : "nodetool.constant." + label;
  QJsonObject enumPresets; // json-boundary: dynamic property overrides
  if (type == "enum") {
    if (!source.type_nameOr().isEmpty()) { enumPresets["enum_type_name"] = source.type_nameOr(); }
    if (source.values.has_value() && source.values->value.has_value() && !source.values->value->empty()) {
      QJsonArray values; // json-boundary: dynamic enum options override
      for (const auto &v : *source.values->value) { values.append(schema::toJson_PropertyTypeMetadataValuesItem(v)); }
      enumPresets["options"] = values;
      enumPresets["value"] = values.first();
    }
  }
  if (collect) {
    const auto elementLabel = labelForType(elementType).remove(' ');
    const auto *elementPaths = nodePathsFor(elementType);
    const auto shown = labelForType(elementType);
    if (!elementLabel.isEmpty()) {
      add("collect-constant", tr("Create %1 constant").arg(shown), "nodetool.constant." + elementLabel, "output");
    }
    const auto elementInput = elementPaths ? elementPaths->input : elementLabel.isEmpty() ? QString() : "nodetool.input." + elementLabel + "Input";
    if (!elementInput.isEmpty()) { add("collect-input", tr("Create %1 input").arg(shown), elementInput, "output", handle_); }
  }
  add("constant", special ? tr("Create %1 constant").arg(special->label) : tr("Constant"), constantPath,
      paths && !paths->sourceHandle.isEmpty() ? paths->sourceHandle : QString("output"), {}, enumPresets, !collect);
  auto inputPresets = enumPresets;
  if (inputPath == "nodetool.input.IntegerInput" || inputPath == "nodetool.input.FloatInput") {
    // useConnectionHandlers.ts: min, max and default of the target property.
    const auto targetMeta = schema::NodeMetadata::fromJson(model_.metadata(node_));
    if (targetMeta.properties.has_value()) {
      for (const auto &property : *targetMeta.properties) {
        if (property.name != handle_) { continue; }
        if (property.min.has_value() && property.min->value.has_value()) { inputPresets["min"] = *property.min->value; }
        if (property.max.has_value() && property.max->value.has_value()) { inputPresets["max"] = *property.max->value; }
        if (property.default_.has_value() && property.default_->isDouble()) { inputPresets["value"] = *property.default_; }
        break;
      }
    }
  }
  add("input", special ? tr("Create %1 input").arg(special->label) : tr("Input"), inputPath, "output", handle_, inputPresets, !collect);
  if (type == "str") { add("prompt", tr("Prompt"), "nodetool.text.Prompt", "output", {}, {}, !collect); }
  // InputContextMenu.tsx: "Create value with AI…" seeds a Code node output from the input.
  if (!type.isEmpty() && !handle_.startsWith("__") && metadataFor(codeNodeType)) {
    FixedAction value{"fixed\ncreate-value", tr("Create value with AI…"), codeNodeType};
    value.code = true;
    fixed_.append(value);
  }
}
QVariantList CompatibleNodePicker::fixedRows() const {
  QVariantList result;
  if (body_ != QtNodes::InvalidNodeId || (!keyboard_ && !query_.trimmed().isEmpty())) { return result; }
  for (const auto &action : fixed_) {
    result.append(QVariantMap{{"key", action.key}, {"label", action.label}, {"destructive", action.destructive}});
  }
  return result;
}
void CompatibleNodePicker::setQuery(const QString &query) { if (query_ != query) { query_ = query; rowsValid_ = false; emit changed(); } }
void CompatibleNodePicker::choose(const QString &key, int generation) {
  if (generation != generation_) { return; }
  if (!current()) { cancel(); return; }
  if (key == "fixed\ndisconnect" && keyboard_) {
    // The dialog's Disconnect action removes every wire on the handle.
    QJsonArray commands; // json-boundary: document command batch payload
    for (const auto &id : connectedEdges()) { commands.append(QJsonObject{{"op", "removeEdge"}, {"id", id}}); } // json-boundary: document command payload
    cancel();
    if (applyCommand && !commands.isEmpty()) { applyCommand(QJsonObject{{"op", "batch"}, {"commands", commands}}); } // json-boundary: document command batch payload
    return;
  }
  if (key.startsWith("existing\n") && keyboard_) {
    const auto parts = key.split('\n');
    if (parts.size() != 3) { return; }
    QtNodes::NodeId other = QtNodes::InvalidNodeId;
    for (const auto id : model_.allNodeIds()) { if (model_.resourceId(id) == parts[1]) { other = id; } }
    if (other == QtNodes::InvalidNodeId) { cancel(); return; }
    const bool forward = port_ == QtNodes::PortType::Out;
    const auto command = bodyConnectionCommand(model_, forward ? node_ : other, forward ? handle_ : parts[2],
        forward ? other : node_, forward ? parts[2] : handle_);
    cancel();
    if (applyCommand) { applyCommand(command); }
    return;
  }
  if (key.startsWith("fixed\n")) {
    if (!query_.trimmed().isEmpty()) { return; }
    const auto action = std::find_if(fixed_.cbegin(), fixed_.cend(), [&](const auto &a) { return a.key == key; });
    if (action == fixed_.cend()) { return; }
    if (action->destructive) { deleteOutput(generation); return; }
    const auto *metadata = metadataFor(action->type);
    if (!metadata) { cancel(); return; }
    if (action->code) { chooseCode(*metadata); return; }
    QString id;
    const auto command = connectCommand(*metadata, port_ == QtNodes::PortType::Out, resource_, handle_, action->port, position_, id,
        action->overrides, action->receivingName, action->replaceTarget);
    cancel();
    if (applyCommand && applyCommand(command)) { emit nodeCreated(id); }
    return;
  }
  QVariantMap row;
  for (const auto &value : rows()) { if (value.toMap()["key"].toString() == key) { row = value.toMap(); break; } }
  if (row.isEmpty()) { return; }
  if (body_ != QtNodes::InvalidNodeId) { applyBody(row["port"].toString()); return; }
  const auto *metadata = metadataFor(row["type"].toString());
  if (!metadata) { cancel(); return; }
  QString id;
  const auto command = connectCommand(*metadata, port_ == QtNodes::PortType::Out, resource_, handle_, row["port"].toString(), position_, id);
  // Close before document projection destroys any scene items or Quick objects.
  cancel();
  if (applyCommand && applyCommand(command)) { emit nodeCreated(id); }
}
// One canonical add-node/add-edge batch. `forward` wires `resource`'s output `handle` into the new
// node's `port`; otherwise the new node's output `port` feeds `resource`'s input `handle`.
QJsonObject CompatibleNodePicker::connectCommand(const schema::NodeMetadata &metadata, bool forward, const QString &resource, // json-boundary: document command batch output
    const QString &handle, const QString &port, const QPointF &position, QString &id,
    const QJsonObject &overrides, const QString &receivingName, bool replaceTarget, const QJsonObject &dynamic) const { // json-boundary: dynamic overrides
  schema::Rows<schema::GraphNode> existing;
  {
    auto t = existing.transient();
    for (const auto nodeId : model_.allNodeIds()) {
      t.push_back(schema::Box<schema::GraphNode>{schema::GraphNode::fromJson(model_.nodeSnapshot(nodeId))});
    }
    existing = t.persistent();
  }
  NodeCreationOptions options;
  if (forward) { options.receivingName = handle; options.useMetadataStyle = true; }
  else { options.receivingName = receivingName; }
  auto node = createNativeNodeTyped(metadata, position, existing, overrides, options);
  if (!dynamic.isEmpty()) {
    auto raw = node.toJson(); // json-boundary: dynamic slot overrides
    for (auto it = dynamic.begin(); it != dynamic.end(); ++it) { raw[it.key()] = it.value(); }
    node = schema::GraphNode::fromJson(raw);
  }
  id = node.id;
  schema::GraphEdge edge;
  edge.omittedFields_.set();
  edge = edge.withSource(forward ? resource : id).withTarget(forward ? id : resource)
             .withSourceHandle(forward ? handle : port).withTargetHandle(forward ? port : handle);
  edge.id = schema::Nullable<QString>{QUuid::createUuid().toString(QUuid::Id128)};
  WorkflowGraphModel preview;
  // A snippet entry lays out as the Code node it creates.
  const auto createdJson = metadata.extras.contains(QLatin1String("code_snippet"))
      ? metadata.extras.value(QLatin1String("code_snippet")).toObject().value(QLatin1String("code_node")).toObject()
      : metadata.toJson();
  const auto nodeJsonPreview = node.toJson();
  preview.project(QJsonObject{{"nodes", QJsonArray{nodeJsonPreview}}, {"edges", QJsonArray{edge.toJson()}}}, QJsonArray{createdJson}); // json-boundary: WorkflowGraphModel::project bridge until Slice 8B
  const auto previewId = *preview.allNodeIds().begin();
  const auto &layout = preview.layout(previewId);
  auto placed = position;
  if (forward) {
    const auto count = preview.ports(previewId, QtNodes::PortType::In).size();
    double offset = node_metrics::contentTop + node_metrics::rowHeight / 2.0;
    for (qsizetype i = 0; i < count; ++i) {
      if (preview.portName(previewId, QtNodes::PortType::In, QtNodes::PortIndex(i)) == port) { offset = layout.inputY[i]; break; }
    }
    placed += QPointF(60, -offset);
  } else {
    placed -= QPointF(40 + layout.size.width(), layout.size.height() / 2.0);
  }
  QVector<QRectF> obstacles;
  for (const auto existingId : model_.allNodeIds()) {
    obstacles.append(QRectF(model_.nodeData(existingId, QtNodes::NodeRole::Position).toPointF(), model_.layout(existingId).size));
  }
  placed.setY(compatibleNodeY(QRectF(placed, layout.size), obstacles));
  auto ui = (node.ui_properties.has_value() && node.ui_properties->value.has_value())
      ? node.ui_properties->value->get() : schema::GraphNodeUiProperties{};
  schema::GraphNodePosition pos;
  pos.omittedFields_.set();
  pos = pos.withX(placed.x()).withY(placed.y());
  ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
  node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
      schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
  QJsonArray commands; // json-boundary: document command batch payload
  if (replaceTarget && !forward) {
    for (const auto &value : model_.edgeSnapshot()) {
      const auto existingEdge = schema::GraphEdge::fromJson(value.toObject());
      if (existingEdge.target == resource && existingEdge.targetHandle == handle) {
        commands.append(QJsonObject{{"op", "removeEdge"}, {"id", existingEdge.idOr()}}); // json-boundary: document command payload
      }
    }
  }
  commands.append(QJsonObject{{"op", "addNode"}, {"node", node.toJson()}}); // json-boundary: document command payload
  commands.append(QJsonObject{{"op", "addEdge"}, {"edge", edge.toJson()}}); // json-boundary: document command payload
  return QJsonObject{{"op", "batch"}, {"commands", commands}}; // json-boundary: document command batch payload
}
// web hooks/useCodeGenFromHandle.ts transformOutput and createValue: one Code node whose
// seeded slot carries the handle's type, wired to the handle. An input that takes one
// source drops its current edge in the same step. The web opens the Code assistant
// dialog here. Native opens the chat with a draft that names the node.
bool CompatibleNodePicker::chooseCode(const schema::NodeMetadata &metadata) {
  const bool forward = port_ == QtNodes::PortType::Out;
  const auto slotType = type_;
  const auto &kind = slotType.type;
  QSet<QString> taken;
  if (forward) {
    if (metadata.properties.has_value()) {
      for (const auto &prop : *metadata.properties) { taken.insert(prop.name); }
    }
  } else {
    if (metadata.outputs.has_value()) {
      for (const auto &slot : *metadata.outputs) { taken.insert(slot.name); }
    }
  }
  const auto name = codePortName(handle_, forward ? QStringLiteral("value") : QStringLiteral("output"), taken);
  const auto slotJson = slotType.toJson();
  const auto dynamic = forward
      ? QJsonObject{{"dynamic_inputs", QJsonObject{{name, QJsonObject{{"type", slotJson}}}}}, // json-boundary: dynamic slot overrides
                    {"dynamic_properties", QJsonObject{{name, defaultValueFor(kind)}}}} // json-boundary: dynamic slot overrides
      : QJsonObject{{"dynamic_outputs", QJsonObject{{name, slotJson}}}}; // json-boundary: dynamic slot overrides
  const auto handle = handle_;
  QString id;
  const auto command = connectCommand(metadata, forward, resource_, handle_, name, position_, id, {}, {}, !forward && !isCollect(slotType), dynamic);
  cancel();
  if (!applyCommand || !applyCommand(command)) { return false; }
  emit nodeCreated(id);
  emit codeRequested(id, forward
      ? tr("Write the code for the Code node (id %1). Its input \"%2\" (%3) receives the \"%4\" output. It should ").arg(id, name, kind, handle)
      : tr("Write the code for the Code node (id %1). Its output \"%2\" (%3) feeds the \"%4\" input. It should ").arg(id, name, kind, handle));
  return true;
}
// Web useAddConnectedNode: a node of `type` beside an output, wired to `targetPort`, in one step.
// The output handle's scene position is the anchor the loose-wire picker would have used.
bool CompatibleNodePicker::addConnected(QtNodes::NodeId source, const QString &outputName, const QString &type, const QString &targetPort) {
  if (model_.readOnly() || !model_.nodeExists(source) || model_.metadata(source).isEmpty()) { return false; }
  const auto count = model_.ports(source, QtNodes::PortType::Out).size();
  const auto &layout = model_.layout(source);
  const auto *metadata = metadataFor(type);
  if (!metadata) { return false; }
  for (qsizetype i = 0; i < count; ++i) {
    if (model_.portName(source, QtNodes::PortType::Out, QtNodes::PortIndex(i)) != outputName) { continue; }
    const auto anchor = model_.nodeData(source, QtNodes::NodeRole::Position).toPointF()
        + QPointF(layout.size.width(), i < layout.outputY.size() ? layout.outputY[i] : node_metrics::contentTop + node_metrics::rowHeight / 2.0);
    QString id;
    const auto command = connectCommand(*metadata, true, model_.resourceId(source), outputName, targetPort, anchor, id);
    if (applyCommand && applyCommand(command)) { emit nodeCreated(id); return true; }
    return false;
  }
  return false;
}
void CompatibleNodePicker::search(const QString &query, int generation) { if (generation == generation_ && current()) { setQuery(query); } }
void CompatibleNodePicker::dismiss(int generation) { if (generation == generation_) { cancel(); } }
bool CompatibleNodePicker::canDeleteOutput() const {
    if (!active_ || body_ != QtNodes::InvalidNodeId || port_ != QtNodes::PortType::Out || model_.readOnly()) { return false; }
    if (!model_.metadata(node_)["supports_dynamic_outputs"].toBool()) { return false; }
    return model_.nodeSnapshot(node_)["dynamic_outputs"].toObject().contains(handle_);
}
void CompatibleNodePicker::deleteOutput(int generation) {
    if (generation != generation_ || !current() || !canDeleteOutput()) { return; }
    const QJsonObject command{{"op", "removeDynamicOutput"}, {"id", resource_}, {"name", handle_}}; // json-boundary: document command payload
    // Close before document projection destroys any scene items or Quick objects.
    cancel();
    if (applyCommand) { applyCommand(command); }
}
void CompatibleNodePicker::cancel() {
  scene_.resetDraftConnection();
  ++generation_;
  active_ = false;
  keyboard_ = false;
  existing_.clear();
  candidates_.clear();
  fixed_.clear();
  rowsValid_ = false;
  query_.clear();
  body_ = QtNodes::InvalidNodeId;
  bodyResource_.clear();
  if (widget_) { widget_->hide(); widget_->setEnabled(false); }
  emit changed();
}
bool CompatibleNodePicker::owns(QObject *object) const {
  if (!widget_) { return false; }
  for (auto *p = object; p; p = p->parent()) {
    if (p == widget_->rootObject()) { return true; }
  }
  return false;
}
void CompatibleNodePicker::positionWidget() {
  if (!widget_) { return; }
  const auto size = QSize(std::min(340, canvas_.viewportWidget().width()), std::min(380, canvas_.viewportWidget().height()));
  auto point = canvas_.mapFromScene(position_);
  point.setX(std::clamp(point.x(), 0, std::max(0, canvas_.viewportWidget().width() - size.width())));
  point.setY(std::clamp(point.y(), 0, std::max(0, canvas_.viewportWidget().height() - size.height())));
  widget_->setGeometry(QRect(canvas_.viewportWidget().mapTo(&canvas_.hostWidget(), point), size));
}
bool CompatibleNodePicker::eventFilter(QObject *object, QEvent *event) {
  if (!active_) { return QObject::eventFilter(object, event); }
  if (event->type() == QEvent::ShortcutOverride && (owns(object) || (widget_ && widget_->ownsFocus(object)))) { event->accept(); return true; }
  if ((event->type() == QEvent::MouseButtonPress || event->type() == QEvent::Wheel) && !owns(object)) {
    const auto target = qobject_cast<QWidget *>(object);
    const bool sameWindow = object == canvas_.hostWidget().window()->windowHandle() || (target && target->window() == canvas_.hostWidget().window());
    const auto global = event->type() == QEvent::MouseButtonPress
        ? static_cast<QMouseEvent *>(event)->globalPosition() : static_cast<QWheelEvent *>(event)->globalPosition();
    bool inside = false;
    if (widget_) {
      const auto *item = qobject_cast<QQuickItem *>(object);
      const auto *quickWindow = widget_->rootObject()->window();
      if (sameWindow || object == quickWindow || (item && item->window() == quickWindow)) {
        inside = widget_->geometry().contains(canvas_.viewportWidget().mapFromGlobal(global.toPoint()));
      }
    }
    // Window-system delivery visits the top-level window before routing to the
    // child Quick widget. Preserve that delivery when its point is in the menu.
    if (!inside) { cancel(); }
  }
  if (event->type() == QEvent::Resize && object == &canvas_.viewportWidget()) { positionWidget(); }
  return QObject::eventFilter(object, event);
}
}
