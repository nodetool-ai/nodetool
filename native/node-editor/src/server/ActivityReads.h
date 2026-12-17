#pragma once
// The account activity reads of WorkflowSession (A6 of
// docs/plans/native-apps/node-editor-migration.md): generations, provider
// credits, FAL pricing estimates and the static run preflight, over EditorRpc.

#include "../host/HostCall.h"

#include <QJsonArray>  // json-boundary: tRPC generations.list wire values
#include <QJsonObject> // json-boundary: REST pricing and preflight wire values
#include <QObject>
#include <QString>

#include <functional>
#include <memory>
#include <vector>

namespace nodetool::qt { class Receiver; }

namespace nodetool::node_editor {

// UI thread only. WorkflowSession owns it. It owns one Receiver created on
// itself and the Tasks of its requests; the Tasks are declared after the
// receiver, so they are destroyed first. A completion holds a QPointer to
// this object, never `this`.
class ActivityReads final : public QObject {
  Q_OBJECT
public:
  using ObjectDone = std::function<void(QJsonObject, QString)>; // json-boundary: REST wire response
  using ArrayDone = std::function<void(QJsonArray, QString)>;   // json-boundary: tRPC wire response

  explicit ActivityReads(QObject *parent = nullptr);
  ~ActivityReads() override;

  // The calls of the open host. Empty calls: no host. A pending request runs
  // when calls arrive.
  void setCalls(TrpcCall trpc, RestCall rest);
  // A host is opening. Requests wait for setCalls or failWaiting.
  void expectHost(bool expected);
  // The host did not open. Waiting requests fail with `message`.
  void failWaiting(const QString &message);
  // Drops pending requests and silences the in-flight replies.
  void reset();

  // The account's generations.list page, newest first.
  void listGenerations(ArrayDone done);
  // Static preflight of the stored workflow `workflowId`. done gets the cost object.
  void preflightCost(const QString &workflowId, ObjectDone done);
  // GET /api/<provider>/credits. An empty reply (204) reports "No API key".
  void providerCredits(const QString &provider, ObjectDone done);
  // POST /api/fal/pricing/estimate. An empty reply (204) reports "No estimate".
  void falPricingEstimate(const QString &endpointId, ObjectDone done);

private:
  // Runs `call` now, queues it while a host opens, or fails it with `offline`.
  void whenHost(bool needsRest, std::function<void()> call, std::function<void(QString)> fail);
  void rest(const QByteArray &method, const QString &path, const QJsonObject &body, const QString &emptyReply, ObjectDone done); // json-boundary: REST wire request

  TrpcCall m_trpc;
  RestCall m_rest;
  bool m_waiting = false;
  quint64 m_epoch = 0;
  struct Pending {
    bool needsRest = true;
    std::function<void()> run;
    std::function<void(QString)> fail;
  };
  std::vector<Pending> m_pending;
  std::shared_ptr<nodetool::qt::Receiver> m_receiver;
  // Declared after the receiver, so it is destroyed first.
  HostTasks m_tasks;
};

} // namespace nodetool::node_editor
