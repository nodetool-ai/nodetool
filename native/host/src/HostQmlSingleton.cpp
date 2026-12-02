#include "HostQmlSingleton.h"

#include <QQmlEngine>

namespace {

HostCallResult* makeDeniedResult(QObject* owner, const QString& message) {
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to owner
  auto* result = new HostCallResult(nullptr, owner);
  gr::ServiceCallResult denied;
  denied.status = gr::ServiceCallResult::Status::Error;
  denied.errorCode = "not_granted";
  denied.errorMessage = message.toStdString();
  result->settle(denied);
  return result;
}

}  // namespace

HostQmlSingleton::HostQmlSingleton(QObject* parent) : QObject(parent) {}

HostQmlSingleton* HostQmlSingleton::create(QQmlEngine* qmlEngine, QJSEngine*) {
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to QQmlEngine
  return new HostQmlSingleton(qmlEngine);
}

void HostQmlSingleton::setClient(HostClient* client) {
  if (m_client == client) {
    return;
  }
  const bool wasReady = ready();
  if (m_client) {
    disconnect(m_client, nullptr, this, nullptr);
  }
  m_client = client;
  if (m_client) {
    connect(m_client, &HostClient::readyChanged, this, &HostQmlSingleton::readyChanged);
  }
  emit clientChanged();
  if (wasReady != ready()) {
    emit readyChanged();
  }
}

bool HostQmlSingleton::ready() const {
  return m_client != nullptr && m_client->ready();
}

QString HostQmlSingleton::backend() const {
  return m_client != nullptr ? m_client->backend() : QStringLiteral("none");
}

HostCallResult* HostQmlSingleton::call(const QString& service, const QVariantMap& params) {
  if (!m_client) {
    return makeDeniedResult(this, QStringLiteral("No HostClient configured on NodeTool.Host"));
  }
  return m_client->call(service, params);
}

HostDbModel* HostQmlSingleton::createModel(const QString& collection, const QVariantMap& query) {
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to HostQmlSingleton
  auto* model = new HostDbModel(this);
  model->setAutoRefresh(false);
  model->setCollection(collection);
  if (!query.isEmpty()) {
    model->setQuery(query);
  }
  model->setClient(m_client.data());
  model->setAutoRefresh(true);
  return model;
}

HostDbSingleton::HostDbSingleton(HostQmlSingleton* host, QObject* parent)
    : QObject(parent), m_host(host) {
  if (m_host) {
    connect(m_host, &HostQmlSingleton::clientChanged, this, &HostDbSingleton::clientChanged);
  }
}

HostDbSingleton* HostDbSingleton::create(QQmlEngine* qmlEngine, QJSEngine*) {
  HostQmlSingleton* host = nullptr;
  if (qmlEngine != nullptr) {
    host = qmlEngine->singletonInstance<HostQmlSingleton*>(QStringLiteral("NodeTool.Host"),
                                                           QStringLiteral("Host"));
  }
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to QQmlEngine
  return new HostDbSingleton(host, qmlEngine);
}

HostClient* HostDbSingleton::client() const {
  return m_host ? m_host->client() : nullptr;
}

void HostDbSingleton::setClient(HostClient* client) {
  if (m_host) {
    m_host->setClient(client);
  }
}

HostDbModel* HostDbSingleton::model(const QString& collection, const QVariantMap& query) {
  return createModel(collection, query);
}

HostDbModel* HostDbSingleton::createModel(const QString& collection, const QVariantMap& query) {
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to HostDbSingleton
  auto* dbModel = new HostDbModel(this);
  dbModel->setAutoRefresh(false);
  dbModel->setCollection(collection);
  if (!query.isEmpty()) {
    dbModel->setQuery(query);
  }
  dbModel->setClient(client());
  dbModel->setAutoRefresh(true);
  return dbModel;
}

HostCallResult* HostDbSingleton::get(const QString& collection, const QString& id) {
  QVariantMap params;
  params.insert(QStringLiteral("id"), id);
  return callService(QStringLiteral("host.db.") + collection + QStringLiteral(".get"), params);
}

HostCallResult* HostDbSingleton::list(const QString& collection, const QVariantMap& query,
                                      const QString& cursor) {
  QVariantMap params;
  if (!query.isEmpty()) {
    params.insert(QStringLiteral("query"), query);
  }
  if (!cursor.isEmpty()) {
    params.insert(QStringLiteral("cursor"), cursor);
  }
  return callService(QStringLiteral("host.db.") + collection + QStringLiteral(".list"), params);
}

HostCallResult* HostDbSingleton::create(const QString& collection, const QVariantMap& input) {
  QVariantMap params;
  params.insert(QStringLiteral("input"), input);
  return callService(QStringLiteral("host.db.") + collection + QStringLiteral(".create"), params);
}

HostCallResult* HostDbSingleton::update(const QString& collection, const QString& id,
                                        const QVariantMap& patch) {
  QVariantMap params;
  params.insert(QStringLiteral("id"), id);
  params.insert(QStringLiteral("patch"), patch);
  return callService(QStringLiteral("host.db.") + collection + QStringLiteral(".update"), params);
}

HostCallResult* HostDbSingleton::remove(const QString& collection, const QString& id) {
  QVariantMap params;
  params.insert(QStringLiteral("id"), id);
  return callService(QStringLiteral("host.db.") + collection + QStringLiteral(".delete"), params);
}

HostCallResult* HostDbSingleton::callService(const QString& service, const QVariantMap& params) {
  if (!m_host) {
    return makeDeniedResult(this, QStringLiteral("No Host singleton available"));
  }
  return m_host->call(service, params);
}
