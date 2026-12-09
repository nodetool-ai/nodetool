#include "CatalogSource.h"

#include "../run/RunController.h"

#include <nodetool/graph_runner.h>
#include <nodetool/qt/receiver.h>

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>    // json-boundary: catalog payload
#include <QJsonDocument> // json-boundary: catalog wire codec
#include <QPointer>
#include <QSet>

#include <mutex>
#include <utility>

namespace nodetool::node_editor {
namespace {

// The snapshot file is a few megabytes. A larger one is not a snapshot.
constexpr qint64 kMaxSnapshotBytes = static_cast<qint64>(std::uint64_t{64} << 20U);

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

struct SnapshotCacheKey {
  QString catalogPath;
  qint64 catalogSize = -1;
  qint64 catalogMtime = -1;
  QString snapshotPath;
  qint64 snapshotSize = -1;
  qint64 snapshotMtime = -1;
  bool operator==(const SnapshotCacheKey &) const = default;
};

SnapshotCacheKey snapshotCacheKeyFor(const QString &catalogPath, const QString &snapshotPath) {
  SnapshotCacheKey key;
  key.catalogPath = catalogPath;
  if (!catalogPath.isEmpty()) {
    const QFileInfo info(catalogPath);
    if (info.exists()) {
      key.catalogSize = info.size();
      key.catalogMtime = info.lastModified().toMSecsSinceEpoch();
    }
  }
  key.snapshotPath = snapshotPath;
  if (!snapshotPath.isEmpty()) {
    const QFileInfo info(snapshotPath);
    if (info.exists()) {
      key.snapshotSize = info.size();
      key.snapshotMtime = info.lastModified().toMSecsSinceEpoch();
    }
  }
  return key;
}

// Guards the process-wide decoded local snapshot cache so multiple tabs share
// one CoW QVector<NodeMetadata> instead of re-parsing nodes.ndjson per tab.
std::mutex &snapshotCacheMutex() {
  static std::mutex mutex;
  return mutex;
}

struct SnapshotCacheEntry {
  SnapshotCacheKey key;
  QVector<schema::NodeMetadata> nodes;
};

SnapshotCacheEntry &snapshotCache() {
  static SnapshotCacheEntry entry;
  return entry;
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
  if (std::exchange(m_pending, false)) {
    if (std::exchange(m_pendingTyped, false)) { loadRemoteTyped(); }
    else { loadRemote(); }
  }
}

void CatalogSource::expectHost(bool expected) { m_waiting = expected; }

void CatalogSource::failWaiting(const QString &message) {
  m_waiting = false;
  m_pendingTyped = false;
  if (std::exchange(m_pending, false)) { emit failed(message); }
}

void CatalogSource::reset() {
  ++m_epoch;
  m_load = nodetool::Task{};
  m_rest = {};
  m_waiting = false;
  m_pending = false;
  m_pendingTyped = false;
}

void CatalogSource::load() {
  if (m_rest) {
    loadRemote();
  } else if (m_waiting) {
    m_pending = true;
    m_pendingTyped = false;
  } else {
    loadSnapshot();
  }
}

void CatalogSource::loadTyped() {
  if (m_rest) {
    loadRemoteTyped();
  } else if (m_waiting) {
    m_pending = true;
    m_pendingTyped = true;
  } else {
    loadSnapshotTyped();
  }
}

void CatalogSource::loadRemoteTyped() {
  const auto epoch = ++m_epoch;
  m_load = m_rest("GET", "/api/nodes/metadata?fields=full", {})
               .then(m_receiver, [self = QPointer(this), epoch](nodetool::Result<QByteArray> reply) {
                 if (!self || epoch != self->m_epoch) { return; }
                 if (!reply) { emit self->failed(QString::fromStdString(reply.error().message)); return; }
                 auto catalog = parseMetadataTyped(reply.value());
                 if (!catalog) { emit self->failed(QString::fromStdString(catalog.error().message)); return; }
                 emit self->loadedTyped(std::move(catalog).value());
               });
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
  const QString catalogPath = m_snapshotDir.isEmpty() ? defaultCatalogPath() : QString();
  const auto dir = m_snapshotDir.isEmpty() ? defaultSnapshotDir() : m_snapshotDir;
  if (catalogPath.isEmpty() && dir.isEmpty()) {
    emit failed(QStringLiteral("Connect to a server first"));
    return;
  }
  const auto epoch = ++m_epoch;
  const auto snapshotPath = dir.isEmpty() ? QString() : QDir(dir).filePath(QStringLiteral("types.json"));
  // Grab the shared local runner on the UI thread only if we need types.json generated.
  std::shared_ptr<gr::GraphRunner> runner;
  if (catalogPath.isEmpty() && m_snapshotDir.isEmpty() && !snapshotPath.isEmpty() && !QFileInfo::exists(snapshotPath)) {
    runner = RunController::localRunner();
  }
  m_load = m_lane->submit<QJsonObject>(nodetool::Priority::Interactive, [catalogPath, snapshotPath, runner = std::move(runner)](std::stop_token stop) -> nodetool::Result<QJsonObject> { // json-boundary: guest type snapshot decode
                    if (!catalogPath.isEmpty()) {
                      QFile file(catalogPath);
                      if (file.open(QIODevice::ReadOnly) && file.size() <= kMaxSnapshotBytes) {
                        auto parsed = parseNdjson(file.readAll());
                        if (parsed) {
                          // Merge any local guest-only node types missing from nodes.ndjson (e.g. nodetool.constant.Constant).
                          if (!snapshotPath.isEmpty() && QFileInfo::exists(snapshotPath)) {
                            QFile snapFile(snapshotPath);
                            if (snapFile.open(QIODevice::ReadOnly) && snapFile.size() <= kMaxSnapshotBytes) {
                              if (auto snap = parseSnapshot(snapFile.readAll())) {
                                auto nodes = parsed.value().value(QLatin1String("nodes")).toArray();
                                QSet<QString> seen;
                                seen.reserve(nodes.size());
                                for (const auto &entry : nodes) {
                                  seen.insert(entry.toObject().value(QLatin1String("node_type")).toString());
                                }
                                for (const auto &entry : snap.value().value(QLatin1String("nodes")).toArray()) {
                                  const auto type = entry.toObject().value(QLatin1String("node_type")).toString();
                                  if (!type.isEmpty() && !seen.contains(type)) {
                                    seen.insert(type);
                                    nodes.append(entry);
                                  }
                                }
                                parsed.value().insert(QLatin1String("nodes"), std::move(nodes));
                              }
                            }
                          }
                          return parsed;
                        }
                      }
                    }
                    if (!snapshotPath.isEmpty() && !QFileInfo::exists(snapshotPath) && runner) {
                      for (int waited = 0; waited < 600 && !stop.stop_requested(); ++waited) {
                        if (runner->waitUntilLoaded(100)) { break; }
                        if (!runner->loadError().empty()) { break; }
                      }
                      if (stop.stop_requested()) {
                        return nodetool::Error{nodetool::Errc::Cancelled, "Catalog snapshot load cancelled", {}};
                      }
                    }
                    QFile file(snapshotPath);
                    if (!file.open(QIODevice::ReadOnly)) {
                      return nodetool::Error{nodetool::Errc::NotFound, "No node type snapshot at " + snapshotPath.toStdString(), {}};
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

void CatalogSource::loadSnapshotTyped() {
  const QString catalogPath = m_snapshotDir.isEmpty() ? defaultCatalogPath() : QString();
  const auto dir = m_snapshotDir.isEmpty() ? defaultSnapshotDir() : m_snapshotDir;
  if (catalogPath.isEmpty() && dir.isEmpty()) {
    emit failed(QStringLiteral("Connect to a server first"));
    return;
  }
  const auto epoch = ++m_epoch;
  const auto snapshotPath = dir.isEmpty() ? QString() : QDir(dir).filePath(QStringLiteral("types.json"));
  std::shared_ptr<gr::GraphRunner> runner;
  if (catalogPath.isEmpty() && m_snapshotDir.isEmpty() && !snapshotPath.isEmpty() && !QFileInfo::exists(snapshotPath)) {
    runner = RunController::localRunner();
  }
  m_load = m_lane->submit<QVector<schema::NodeMetadata>>(nodetool::Priority::Interactive, [catalogPath, snapshotPath, runner = std::move(runner)](std::stop_token stop) -> nodetool::Result<QVector<schema::NodeMetadata>> {
                    const auto checkCache = [&](const SnapshotCacheKey &key) -> std::optional<QVector<schema::NodeMetadata>> {
                      std::scoped_lock lock(snapshotCacheMutex());
                      const auto &cached = snapshotCache();
                      if (!cached.nodes.isEmpty() && cached.key == key) { return cached.nodes; }
                      return std::nullopt;
                    };
                    const auto storeCache = [&](const SnapshotCacheKey &key, const QVector<schema::NodeMetadata> &nodes) {
                      std::scoped_lock lock(snapshotCacheMutex());
                      snapshotCache() = SnapshotCacheEntry{key, nodes};
                    };
                    if (const auto key = snapshotCacheKeyFor(catalogPath, snapshotPath); key.catalogSize >= 0 || key.snapshotSize >= 0) {
                      if (auto hit = checkCache(key)) { return *hit; }
                    }
                    if (!catalogPath.isEmpty()) {
                      QFile file(catalogPath);
                      if (file.open(QIODevice::ReadOnly) && file.size() <= kMaxSnapshotBytes) {
                        auto parsed = parseNdjsonTyped(file.readAll());
                        if (parsed) {
                          if (!snapshotPath.isEmpty() && QFileInfo::exists(snapshotPath)) {
                            QFile snapFile(snapshotPath);
                            if (snapFile.open(QIODevice::ReadOnly) && snapFile.size() <= kMaxSnapshotBytes) {
                              if (auto snap = parseSnapshotTyped(snapFile.readAll())) {
                                auto &nodes = parsed.value();
                                QSet<QString> seen;
                                seen.reserve(nodes.size());
                                for (const auto &entry : nodes) {
                                  seen.insert(entry.node_type);
                                }
                                for (auto &entry : snap.value()) {
                                  if (!entry.node_type.isEmpty() && !seen.contains(entry.node_type)) {
                                    seen.insert(entry.node_type);
                                    nodes.append(std::move(entry));
                                  }
                                }
                              }
                            }
                          }
                          storeCache(snapshotCacheKeyFor(catalogPath, snapshotPath), parsed.value());
                          return parsed;
                        }
                      }
                    }
                    if (!snapshotPath.isEmpty() && !QFileInfo::exists(snapshotPath) && runner) {
                      for (int waited = 0; waited < 600 && !stop.stop_requested(); ++waited) {
                        if (runner->waitUntilLoaded(100)) { break; }
                        if (!runner->loadError().empty()) { break; }
                      }
                      if (stop.stop_requested()) {
                        return nodetool::Error{nodetool::Errc::Cancelled, "Catalog snapshot load cancelled", {}};
                      }
                    }
                    if (const auto key = snapshotCacheKeyFor(catalogPath, snapshotPath); key.snapshotSize >= 0) {
                      if (auto hit = checkCache(key)) { return *hit; }
                    }
                    QFile file(snapshotPath);
                    if (!file.open(QIODevice::ReadOnly)) {
                      return nodetool::Error{nodetool::Errc::NotFound, "No node type snapshot at " + snapshotPath.toStdString(), {}};
                    }
                    if (file.size() > kMaxSnapshotBytes) {
                      return nodetool::Error{nodetool::Errc::Corrupt, "The node type snapshot is too large", {}};
                    }
                    auto parsed = parseSnapshotTyped(file.readAll());
                    if (parsed) { storeCache(snapshotCacheKeyFor(catalogPath, snapshotPath), parsed.value()); }
                    return parsed;
                  })
               .then(m_receiver, [self = QPointer(this), epoch](nodetool::Result<QVector<schema::NodeMetadata>> catalog) {
                 if (!self || epoch != self->m_epoch) { return; }
                 if (!catalog) { emit self->failed(QString::fromStdString(catalog.error().message)); return; }
                 emit self->loadedTyped(std::move(catalog).value());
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

nodetool::Result<QVector<schema::NodeMetadata>> CatalogSource::parseMetadataTyped(const QByteArray &bytes) { // json-boundary: REST catalog wire decode
  auto parsed = parseMetadata(bytes);
  if (!parsed) { return parsed.error(); }
  auto raw = parsed.value().value(QLatin1String("nodes")).toArray();
  if (raw.isEmpty()) { raw = parsed.value().value(QLatin1String("data")).toArray(); }
  QVector<schema::NodeMetadata> nodes;
  nodes.reserve(raw.size());
  for (const auto &entry : raw) {
    nodes.append(schema::NodeMetadata::fromJson(entry.toObject()));
  }
  return nodes;
}

nodetool::Result<QVector<schema::NodeMetadata>> CatalogSource::parseSnapshotTyped(const QByteArray &bytes) { // json-boundary: guest type snapshot decode
  auto parsed = parseSnapshot(bytes);
  if (!parsed) { return parsed.error(); }
  const auto raw = parsed.value().value(QLatin1String("nodes")).toArray();
  QVector<schema::NodeMetadata> nodes;
  nodes.reserve(raw.size());
  for (const auto &entry : raw) {
    nodes.append(schema::NodeMetadata::fromJson(entry.toObject()));
  }
  return nodes;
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

nodetool::Result<QJsonObject> CatalogSource::parseNdjson(const QByteArray &bytes) { // json-boundary: node catalog ndjson decode
  QJsonArray nodes;
  qsizetype start = 0;
  const qsizetype size = bytes.size();
  while (start < size) {
    qsizetype end = bytes.indexOf('\n', start);
    if (end < 0) { end = size; }
    const QByteArray line = bytes.mid(start, end - start).trimmed();
    start = end + 1;
    if (line.isEmpty()) { continue; }
    QJsonParseError parse{}; // json-boundary: node catalog ndjson codec
    const auto doc = QJsonDocument::fromJson(line, &parse); // json-boundary: node catalog ndjson codec
    if (parse.error != QJsonParseError::NoError || !doc.isObject()) { continue; }
    const auto obj = doc.object();
    const auto meta = obj.value(QLatin1String("metadata")).isObject() ? obj.value(QLatin1String("metadata")).toObject() : obj;
    if (!meta.value(QLatin1String("node_type")).toString().isEmpty()) {
      nodes.append(meta);
    }
  }
  if (nodes.isEmpty()) {
    return nodetool::Error{nodetool::Errc::Corrupt, "The node catalog file has no valid entries", {}};
  }
  return QJsonObject{{"nodes", std::move(nodes)}}; // json-boundary: catalog payload
}

nodetool::Result<QVector<schema::NodeMetadata>> CatalogSource::parseNdjsonTyped(const QByteArray &bytes) { // json-boundary: node catalog ndjson decode
  QVector<schema::NodeMetadata> nodes;
  qsizetype start = 0;
  const qsizetype size = bytes.size();
  while (start < size) {
    qsizetype end = bytes.indexOf('\n', start);
    if (end < 0) { end = size; }
    const QByteArray line = bytes.mid(start, end - start).trimmed();
    start = end + 1;
    if (line.isEmpty()) { continue; }
    QJsonParseError parse{}; // json-boundary: node catalog ndjson codec
    const auto doc = QJsonDocument::fromJson(line, &parse); // json-boundary: node catalog ndjson codec
    if (parse.error != QJsonParseError::NoError || !doc.isObject()) { continue; }
    const auto obj = doc.object();
    const auto meta = obj.value(QLatin1String("metadata")).isObject() ? obj.value(QLatin1String("metadata")).toObject() : obj;
    if (!meta.value(QLatin1String("node_type")).toString().isEmpty()) {
      nodes.append(schema::NodeMetadata::fromJson(meta));
    }
  }
  if (nodes.isEmpty()) {
    return nodetool::Error{nodetool::Errc::Corrupt, "The node catalog file has no valid entries", {}};
  }
  return nodes;
}

QString CatalogSource::defaultSnapshotDir() {
  const auto bundle = RunController::guestBundlePath();
  if (bundle.isEmpty()) { return {}; }
  const QFileInfo info(bundle);
  return info.dir().filePath(info.completeBaseName() + QStringLiteral(".assets"));
}

QString CatalogSource::defaultCatalogPath() {
  const QString env = qEnvironmentVariable("NODETOOL_NODE_CATALOG_PATH").trimmed();
  if (!env.isEmpty() && QFileInfo::exists(env)) { return env; }
  QStringList roots;
  if (QCoreApplication::instance()) {
    const QString appDir = QCoreApplication::applicationDirPath();
    for (const auto *rel : {"node-catalog/nodes.ndjson", "../Resources/node-catalog/nodes.ndjson",
                            "../share/nodetool/node-catalog/nodes.ndjson"}) {
      const QString candidate = QDir(appDir).filePath(QLatin1String(rel));
      if (QFileInfo::exists(candidate)) { return QFileInfo(candidate).canonicalFilePath(); }
    }
    roots.append(appDir);
  }
  const QString bundle = RunController::guestBundlePath();
  if (!bundle.isEmpty()) { roots.append(QFileInfo(bundle).absolutePath()); }
  for (const auto &root : roots) {
    QDir dir(root);
    for (int depth = 0; depth < 6; ++depth) {
      const QString candidate = dir.filePath(QStringLiteral("packages/node-catalog/data/nodes.ndjson"));
      if (QFileInfo::exists(candidate)) { return QFileInfo(candidate).canonicalFilePath(); }
      if (!dir.cdUp()) { break; }
    }
  }
  return {};
}

} // namespace nodetool::node_editor
