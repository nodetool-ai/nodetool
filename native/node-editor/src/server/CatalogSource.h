#pragma once
// The node catalog of WorkflowSession (A6 and A7d of
// docs/plans/native-apps/node-editor-migration.md): GET /api/nodes/metadata
// over EditorRpc with a server, and the guest's node type snapshot
// (guest.assets/types.json) without one.

#include "../host/HostCall.h"
#include "../model/generated/NodeEditorSchema.h"

#include <nodetool/core/lane.h>

#include <QByteArray>
#include <QJsonObject> // json-boundary: catalog payload {"nodes": [...]}
#include <QObject>
#include <QString>
#include <QVector>

#include <memory>

namespace nodetool::qt { class Receiver; }

namespace nodetool::node_editor {

// UI thread only. WorkflowSession owns it. It owns a one-thread Lane that
// reads the snapshot file, one Receiver created on itself, and the Task of
// the current load. Declaration order destroys the Task first, then the
// receiver, then the lane, which joins its thread.
class CatalogSource final : public QObject {
  Q_OBJECT
public:
  explicit CatalogSource(QObject *parent = nullptr);
  CatalogSource(const CatalogSource &) = delete;
  CatalogSource &operator=(const CatalogSource &) = delete;
  CatalogSource(CatalogSource &&) = delete;
  CatalogSource &operator=(CatalogSource &&) = delete;
  ~CatalogSource() override;

  // The REST call of the open host. Empty: no host. A load asked for while
  // a host opens runs when the call arrives.
  void setRest(RestCall rest);
  // A host is opening. load() waits for setRest or failWaiting.
  void expectHost(bool expected);
  // The host did not open. A waiting load fails with `message`.
  void failWaiting(const QString &message);
  // Drops the pending load and silences the one in flight.
  void reset();
  // The snapshot directory for loads without a server. Empty: the
  // guest.assets/ beside the guest bundle the local runner uses.
  void setSnapshotDir(const QString &dir) { m_snapshotDir = dir; }

  // Loads the catalog: from the server with a host, from the guest snapshot
  // when no host is open or opening.
  void load();
  // Loads the catalog directly into typed NodeMetadata on the worker lane so
  // the raw multi-megabyte JSON DOM is discarded line by line instead of
  // remaining resident alongside the typed catalog.
  void loadTyped();

  // The catalog from a node metadata reply: an array becomes {"nodes": array}.
  static nodetool::Result<QJsonObject> parseMetadata(const QByteArray &bytes); // json-boundary: REST catalog wire decode
  static nodetool::Result<QVector<schema::NodeMetadata>> parseMetadataTyped(const QByteArray &bytes); // json-boundary: REST catalog wire decode
  // The catalog from the bytes of types.json. Types whose flags list
  // `requires` cannot run in this process and are left out.
  static nodetool::Result<QJsonObject> parseSnapshot(const QByteArray &bytes); // json-boundary: guest type snapshot decode
  static nodetool::Result<QVector<schema::NodeMetadata>> parseSnapshotTyped(const QByteArray &bytes); // json-boundary: guest type snapshot decode
  // The catalog from packages/node-catalog/data/nodes.ndjson (one JSON record per line).
  static nodetool::Result<QJsonObject> parseNdjson(const QByteArray &bytes); // json-boundary: node catalog ndjson decode
  static nodetool::Result<QVector<schema::NodeMetadata>> parseNdjsonTyped(const QByteArray &bytes); // json-boundary: node catalog ndjson decode
  // guest.assets/ beside the local runner's guest bundle, or empty.
  static QString defaultSnapshotDir();
  // Full node catalog ndjson path (NODETOOL_NODE_CATALOG_PATH, packaged resources,
  // or packages/node-catalog/data/nodes.ndjson), or empty.
  static QString defaultCatalogPath();

signals:
  void loaded(QJsonObject catalog); // json-boundary: catalog payload
  void loadedTyped(QVector<nodetool::node_editor::schema::NodeMetadata> catalog);
  void failed(QString message);

private:
  void loadRemote();
  void loadRemoteTyped();
  void loadSnapshot();
  void loadSnapshotTyped();

  RestCall m_rest;
  QString m_snapshotDir;
  bool m_waiting = false, m_pending = false, m_pendingTyped = false;
  quint64 m_epoch = 0;
  std::unique_ptr<nodetool::Lane> m_lane;
  std::shared_ptr<nodetool::qt::Receiver> m_receiver;
  // Declared after the receiver and the lane, so it is destroyed first.
  nodetool::Task m_load;
};

} // namespace nodetool::node_editor
