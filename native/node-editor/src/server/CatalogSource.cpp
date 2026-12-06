#include "CatalogSource.h"

#include "../run/RunController.h"

#include <nodetool/qt/receiver.h>

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>    // json-boundary: catalog payload
#include <QJsonDocument> // json-boundary: catalog wire codec
#include <QPointer>

#include <utility>

namespace nodetool::node_editor {
namespace {

// The snapshot file is a few megabytes. A larger one is not a snapshot.
constexpr qint64 kMaxSnapshotBytes = qint64{64} << 20;

// Parses a type string of the guest's resolver ("list[image]",
// "union[int, float]") into {type, type_args, optional}.
QJsonObject parseType(const QString &text, qsizetype &at) { // json-boundary: node metadata type object
  qsizetype start = at;
  while (at < text.size() && text[at] != '[' && text[at] != ',' && text[at] != ']') { ++at; }
  QJsonObject type{{"type", text.mid(start, at - start).trimmed()}, {"optional", false}}; // json-boundary: node metadata type object
  QJsonArray args;
  if (at < text.size() && text[at] == '[') {
    ++at;
    while (at < text.size() && text[at] != ']') {
      args.append(parseType(text, at));
      if (at < text.size() && text[at] == ',') { ++at; }
    }
    if (at < text.size()) { ++at; }
  }
  type.insert("type_args", args);
  return type;
}

QJsonObject typeOf(const QString &text) { // json-boundary: node metadata type object
  qsizetype at = 0;
  return parseType(text, at);
}

QString namespaceOf(const QString &nodeType) {
  const auto dot = nodeType.lastIndexOf('.');
  return dot < 0 ? QString{} : nodeType.left(dot);
}

QString titleOf(const QString &nodeType) {
  const auto dot = nodeType.lastIndexOf('.');
  return dot < 0 ? nodeType : nodeType.mid(dot + 1);
}

} // namespace

CatalogSource::CatalogSource(QObject *parent)
    : QObject(parent), m_lane(std::make_unique<nodetool::Lane>(1)), m_receiver(nodetool::qt::Receiver::create(this)) {}

CatalogSource::~CatalogSource() {
  m_load = nodetool::Task{};
  (void)m_lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
}

void CatalogSource::setRest(RestCall rest) {
  m_rest = std::move(rest);
  if (!m_rest) { return; }
  m_waiting = false;
  if (std::exchange(m_pending, false)) { loadRemote(); }
}

void CatalogSource::expectHost(bool expected) { m_waiting = expected; }

void CatalogSource::failWaiting(const QString &message) {
  m_waiting = false;
  if (std::exchange(m_pending, false)) { emit failed(message); }
}

void CatalogSource::reset() {
  ++m_epoch;
  m_load = nodetool::Task{};
  m_rest = {};
  m_waiting = false;
  m_pending = false;
}

void CatalogSource::load() {
  if (m_rest) {
    loadRemote();
  } else if (m_waiting) {
    m_pending = true;
  } else {
    loadSnapshot();
  }
}

void CatalogSource::loadRemote() {
  const auto epoch = ++m_epoch;
  m_load = m_rest("GET", "/api/nodes/metadata?fields=full", {})
               .then(m_receiver, [self = QPointer(this), epoch](nodetool::Result<QByteArray> reply) {
                 if (!self || epoch != self->m_epoch) { return; }
                 if (!reply) { emit self->failed(QString::fromStdString(reply.error().message)); return; }
                 auto catalog = parseMetadata(reply.value());
                 if (!catalog) { emit self->failed(QString::fromStdString(catalog.error().message)); return; }
                 emit self->loaded(std::move(catalog).value());
               });
}

void CatalogSource::loadSnapshot() {
  const auto dir = m_snapshotDir.isEmpty() ? defaultSnapshotDir() : m_snapshotDir;
  if (dir.isEmpty()) {
    emit failed(QStringLiteral("Connect to a server first"));
    return;
  }
  const auto epoch = ++m_epoch;
  const auto path = QDir(dir).filePath(QStringLiteral("types.json"));
  m_load = m_lane->submit<QJsonObject>(nodetool::Priority::Interactive, [path](std::stop_token) -> nodetool::Result<QJsonObject> { // json-boundary: guest type snapshot decode
                    QFile file(path);
                    if (!file.open(QIODevice::ReadOnly)) {
                      return nodetool::Error{nodetool::Errc::NotFound, "No node type snapshot at " + path.toStdString(), {}};
                    }
                    if (file.size() > kMaxSnapshotBytes) {
                      return nodetool::Error{nodetool::Errc::Corrupt, "The node type snapshot is too large", {}};
                    }
                    return parseSnapshot(file.readAll());
                  })
               .then(m_receiver, [self = QPointer(this), epoch](nodetool::Result<QJsonObject> catalog) { // json-boundary: catalog payload
                 if (!self || epoch != self->m_epoch) { return; }
                 if (!catalog) { emit self->failed(QString::fromStdString(catalog.error().message)); return; }
                 emit self->loaded(std::move(catalog).value());
               });
}

nodetool::Result<QJsonObject> CatalogSource::parseMetadata(const QByteArray &bytes) { // json-boundary: REST catalog wire decode
  QJsonParseError parse{}; // json-boundary: REST catalog wire codec
  const auto document = QJsonDocument::fromJson(bytes, &parse); // json-boundary: REST catalog wire codec
  if (parse.error != QJsonParseError::NoError || (!document.isObject() && !document.isArray())) {
    return nodetool::Error{nodetool::Errc::Corrupt, "Invalid or oversized JSON response", {}};
  }
  return document.isArray() ? QJsonObject{{"nodes", document.array()}} : document.object(); // json-boundary: catalog payload
}

nodetool::Result<QJsonObject> CatalogSource::parseSnapshot(const QByteArray &bytes) { // json-boundary: guest type snapshot decode
  QJsonParseError parse{}; // json-boundary: guest type snapshot codec
  const auto root = QJsonDocument::fromJson(bytes, &parse).object(); // json-boundary: guest type snapshot codec
  if (parse.error != QJsonParseError::NoError || !root["types"].isObject()) {
    return nodetool::Error{nodetool::Errc::Corrupt, "The node type snapshot is not valid", {}};
  }
  const auto types = root["types"].toObject();
  const auto flags = root["flags"].toObject();
  QJsonArray nodes;
  for (auto it = types.begin(); it != types.end(); ++it) {
    const auto flag = flags[it.key()].toObject();
    if (!flag["requires"].toArray().isEmpty()) { continue; }
    const auto entry = it.value().toObject();
    const auto defaults = entry["descriptorDefaults"].toObject();
    const auto propertyMeta = defaults["propertyMeta"].toObject();
    const auto nodeType = entry["nodeType"].toString(it.key());
    QJsonArray properties;
    const auto propertyTypes = entry["propertyTypes"].toObject();
    for (auto p = propertyTypes.begin(); p != propertyTypes.end(); ++p) {
      QJsonObject property{{"name", p.key()}, {"type", typeOf(p.value().toString())}}; // json-boundary: node metadata property
      const auto meta = propertyMeta[p.key()].toObject();
      for (const auto *key : {"description", "min", "max"}) {
        if (meta.contains(key)) { property.insert(key, meta[key]); }
      }
      properties.append(property);
    }
    QJsonArray outputs;
    const auto outputTypes = entry["outputs"].toObject();
    for (auto o = outputTypes.begin(); o != outputTypes.end(); ++o) {
      outputs.append(QJsonObject{{"name", o.key()}, {"type", typeOf(o.value().toString())}, // json-boundary: node metadata output
                                 {"stream", flag["is_streaming_output"].toBool()}});
    }
    QJsonObject node{{"node_type", nodeType}, // json-boundary: node metadata
                     {"title", defaults["name"].toString(titleOf(nodeType))},
                     {"namespace", namespaceOf(nodeType)},
                     {"description", QString{}},
                     {"properties", properties},
                     {"outputs", outputs},
                     {"supports_dynamic_inputs", entry["supportsDynamicInputs"].toBool()}};
    for (const auto *key : {"is_streaming_input", "is_streaming_output", "is_controlled", "is_join_node", "is_trigger",
                            "retry_safe", "audio_sink", "input_mode", "output_correlation", "always_emit_output_updates"}) {
      if (defaults.contains(key)) { node.insert(key, defaults[key]); }
    }
    nodes.append(node);
  }
  return QJsonObject{{"nodes", nodes}}; // json-boundary: catalog payload
}

QString CatalogSource::defaultSnapshotDir() {
  const auto bundle = RunController::guestBundlePath();
  if (bundle.isEmpty()) { return {}; }
  const QFileInfo info(bundle);
  return info.dir().filePath(info.completeBaseName() + QStringLiteral(".assets"));
}

} // namespace nodetool::node_editor
