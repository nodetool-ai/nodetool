#include "HostCallResult.h"

#include "HostClient.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>

namespace {

QVariant parseJsonValue(const QByteArray& raw) {
  const QByteArray trimmed = raw.trimmed();
  if (trimmed.isEmpty() || trimmed == "null") {
    return {};
  }
  QJsonParseError err{};
  const QJsonDocument doc = QJsonDocument::fromJson(trimmed, &err);
  if (err.error == QJsonParseError::NoError) {
    if (doc.isObject()) {
      return doc.object().toVariantMap();
    }
    if (doc.isArray()) {
      return doc.array().toVariantList();
    }
  }
  // QJsonDocument only parses top-level objects/arrays; wrap scalar JSON values
  // (strings, numbers, booleans) in an array to decode them cleanly.
  QByteArray wrapped;
  wrapped.reserve(trimmed.size() + 2);
  wrapped.append('[');
  wrapped.append(trimmed);
  wrapped.append(']');
  QJsonParseError scalarErr{};
  const QJsonDocument wrappedDoc = QJsonDocument::fromJson(wrapped, &scalarErr);
  if (scalarErr.error == QJsonParseError::NoError && wrappedDoc.isArray() &&
      !wrappedDoc.array().isEmpty()) {
    return wrappedDoc.array().at(0).toVariant();
  }
  return QString::fromUtf8(trimmed);
}

}  // namespace

HostCallResult::HostCallResult(HostClient* client, QObject* parent)
    : QObject(parent), m_client(client) {}

HostCallResult::~HostCallResult() {
  if (!m_done && m_callId != 0 && m_client) {
    m_client->cancelCall(m_callId);
  }
}

void HostCallResult::cancel() {
  if (m_done || m_callId == 0 || !m_client) {
    return;
  }
  const uint64_t id = m_callId;
  m_callId = 0;
  m_client->cancelCall(id);
}

void HostCallResult::settle(const gr::ServiceCallResult& result) {
  if (m_done) {
    return;
  }
  m_callId = 0;
  if (result.ok()) {
    const QByteArray bytes(result.json.data(), static_cast<qsizetype>(result.json.size()));
    m_rawJson = QString::fromUtf8(bytes);
    m_value = parseJsonValue(bytes);
    m_ok = true;
    emit rawJsonChanged();
    emit valueChanged();
    emit okChanged();
  } else {
    m_errorCode = QString::fromStdString(result.errorCode);
    m_error = QString::fromStdString(result.errorMessage);
    if (m_error.isEmpty()) {
      m_error = m_errorCode.isEmpty() ? QStringLiteral("Host call failed") : m_errorCode;
    }
    emit errorCodeChanged();
    emit errorChanged();
  }
  m_done = true;
  emit doneChanged();
  emit finished();
}
