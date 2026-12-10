#include "ActivityReads.h"

#include <nodetool/qt/receiver.h>

#include <QJsonDocument> // json-boundary: REST wire codec
#include <QPointer>

#include <utility>

namespace nodetool::node_editor {
namespace {
QString offlineMessage() { return QStringLiteral("Connect to a server first"); }

QString errorText(const nodetool::Error &error) {
  return QString::fromStdString(error.message.empty() ? std::string("Request failed") : error.message);
}
} // namespace

ActivityReads::ActivityReads(QObject *parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}
ActivityReads::~ActivityReads() = default;

void ActivityReads::setCalls(TrpcCall trpc, RestCall rest) {
  m_trpc = std::move(trpc);
  m_rest = std::move(rest);
  if (!m_trpc && !m_rest) { return; }
  m_waiting = false;
  for (auto &pending : std::exchange(m_pending, {})) {
    const bool ready = pending.needsRest ? bool(m_rest) : bool(m_trpc);
    if (ready) { pending.run(); }
    else { pending.fail(offlineMessage()); }
  }
}

void ActivityReads::expectHost(bool expected) { m_waiting = expected; }

void ActivityReads::failWaiting(const QString &message) {
  m_waiting = false;
  for (auto &pending : std::exchange(m_pending, {})) { pending.fail(message); }
}

void ActivityReads::reset() {
  ++m_epoch;
  m_tasks.clear();
  m_trpc = {};
  m_rest = {};
  m_waiting = false;
  m_pending.clear();
}

void ActivityReads::whenHost(bool needsRest, std::function<void()> call, std::function<void(QString)> fail) {
  if (needsRest ? bool(m_rest) : bool(m_trpc)) {
    call();
  } else if (m_waiting) {
    m_pending.push_back({needsRest, std::move(call), std::move(fail)});
  } else {
    fail(offlineMessage());
  }
}

void ActivityReads::listGenerations(ArrayDone done) {
  auto shared = std::make_shared<ArrayDone>(std::move(done));
  whenHost(
      false,
      [this, shared] {
        const auto epoch = m_epoch;
        // GENERATION_HISTORY_LIMIT finished generations plus room for running ones.
        m_tasks.add(m_trpc("generations.list", QJsonObject{{"limit", 100}}, false) // json-boundary: tRPC wire request
                        .then(m_receiver, [self = QPointer(this), epoch, shared](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
                          if (!self || epoch != self->m_epoch) { return; }
                          if (!data) { (*shared)({}, errorText(data.error())); return; }
                          auto object = data.value().toObject();
                          if (object["json"].isObject()) { object = object["json"].toObject(); }
                          if (!object["generations"].isArray()) { (*shared)({}, QStringLiteral("Invalid generations response")); return; }
                          (*shared)(object["generations"].toArray(), {});
                        }));
      },
      [shared](const QString &message) {
        (*shared)({}, message == offlineMessage() ? QStringLiteral("Connect to a server to load generations.") : message);
      });
}

void ActivityReads::preflightCost(const QString &workflowId, ObjectDone done) {
  const QJsonObject body{{"workflow_id", workflowId}, {"workspace_id", QJsonValue::Null}, // json-boundary: REST preflight wire request
                         {"workflow_etag", QJsonValue::Null}, {"interface_version", 1}, // json-boundary: REST preflight wire request
                         {"level", "static"}, {"inputs", QJsonObject{}}}; // json-boundary: REST preflight wire request
  rest("POST", "/api/sdk/v1/preflight", body, {}, [done = std::move(done)](QJsonObject summary, QString error) { // json-boundary: REST preflight wire response
    done(summary["cost"].toObject(), std::move(error));
  });
}

void ActivityReads::providerCredits(const QString &provider, ObjectDone done) {
  rest("GET", "/api/" + provider + "/credits", {}, QStringLiteral("No API key"), std::move(done));
}

void ActivityReads::falPricingEstimate(const QString &endpointId, ObjectDone done) {
  const QJsonObject body{{"endpoint_id", endpointId}, {"estimate_type", "historical_api_price"}, {"call_quantity", 1}}; // json-boundary: REST fal pricing wire request
  rest("POST", "/api/fal/pricing/estimate", body, QStringLiteral("No estimate"), std::move(done));
}

void ActivityReads::rest(const QByteArray &method, const QString &path, const QJsonObject &body, const QString &emptyReply, ObjectDone done) { // json-boundary: REST wire request
  auto shared = std::make_shared<ObjectDone>(std::move(done));
  whenHost(
      true,
      [this, method, path, body, emptyReply, shared] {
        const auto epoch = m_epoch;
        const auto bytes = method == "GET" ? QByteArray{} : QJsonDocument(body).toJson(QJsonDocument::Compact); // json-boundary: REST wire codec
        m_tasks.add(m_rest(method, path, bytes)
                        .then(m_receiver, [self = QPointer(this), epoch, emptyReply, shared](nodetool::Result<QByteArray> reply) {
                          if (!self || epoch != self->m_epoch) { return; }
                          if (!reply) { (*shared)({}, errorText(reply.error())); return; }
                          if (reply.value().trimmed().isEmpty()) {
                            (*shared)({}, emptyReply.isEmpty() ? QStringLiteral("Invalid or oversized JSON response") : emptyReply);
                            return;
                          }
                          QJsonParseError parse{}; // json-boundary: REST wire codec
                          const auto document = QJsonDocument::fromJson(reply.value(), &parse); // json-boundary: REST wire codec
                          if (parse.error != QJsonParseError::NoError || !document.isObject()) {
                            (*shared)({}, QStringLiteral("Invalid or oversized JSON response"));
                            return;
                          }
                          (*shared)(document.object(), {});
                        }));
      },
      [shared](const QString &message) { (*shared)({}, message); });
}

} // namespace nodetool::node_editor
