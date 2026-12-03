#pragma once

#include "HostCallResult.h"
#include "HostClient.h"
#include "HostDbModel.h"

#include <QObject>
#include <QPointer>
#include <QString>
#include <QVariantMap>
#include <QtQml/qqmlregistration.h>

class QJSEngine;
class QQmlEngine;

// Per-QQmlEngine singleton exposing NodeTool.Host (`Host`).
// Holds no global mutable state: each QQmlEngine creates and owns its own
// instance and binds a HostClient via setClient().
//
// Thread affinity: UI thread only.
class HostQmlSingleton : public QObject {
  Q_OBJECT
  QML_NAMED_ELEMENT(Host)
  QML_SINGLETON

  Q_PROPERTY(HostClient* client READ client WRITE setClient NOTIFY clientChanged)
  Q_PROPERTY(bool ready READ ready NOTIFY readyChanged)
  Q_PROPERTY(QString backend READ backend NOTIFY readyChanged)

public:
  explicit HostQmlSingleton(QObject* parent = nullptr);
  ~HostQmlSingleton() override = default;
  HostQmlSingleton(const HostQmlSingleton&) = delete;
  HostQmlSingleton& operator=(const HostQmlSingleton&) = delete;

  static HostQmlSingleton* create(QQmlEngine* qmlEngine, QJSEngine* jsEngine);

  HostClient* client() const noexcept { return m_client.data(); }
  void setClient(HostClient* client);
  bool ready() const;
  QString backend() const;

  Q_INVOKABLE HostCallResult* call(const QString& service, const QVariantMap& params = {});
  Q_INVOKABLE HostDbModel* createModel(const QString& collection, const QVariantMap& query = {});

signals:
  void clientChanged();
  void readyChanged();

private:
  QPointer<HostClient> m_client;
};

// Per-QQmlEngine singleton exposing the `Db` namespace in `NodeTool.Host`
// (host-interface.md §4: `Db.model("storyboards", query)`, `Db.get`, `Db.list`,
// `Db.create`, `Db.update`, `Db.remove`).
//
// Thread affinity: UI thread only.
class HostDbSingleton : public QObject {
  Q_OBJECT
  QML_NAMED_ELEMENT(Db)
  QML_SINGLETON

  Q_PROPERTY(HostClient* client READ client WRITE setClient NOTIFY clientChanged)

public:
  explicit HostDbSingleton(HostQmlSingleton* host, QObject* parent = nullptr);
  ~HostDbSingleton() override = default;
  HostDbSingleton(const HostDbSingleton&) = delete;
  HostDbSingleton& operator=(const HostDbSingleton&) = delete;

  static HostDbSingleton* create(QQmlEngine* qmlEngine, QJSEngine* jsEngine);

  HostClient* client() const;
  void setClient(HostClient* client);

  Q_INVOKABLE HostDbModel* model(const QString& collection, const QVariantMap& query = {});
  Q_INVOKABLE HostDbModel* createModel(const QString& collection, const QVariantMap& query = {});
  Q_INVOKABLE HostCallResult* get(const QString& collection, const QString& id);
  Q_INVOKABLE HostCallResult* list(const QString& collection, const QVariantMap& query = {},
                                   const QString& cursor = {});
  Q_INVOKABLE HostCallResult* create(const QString& collection, const QVariantMap& input);
  Q_INVOKABLE HostCallResult* update(const QString& collection, const QString& id,
                                     const QVariantMap& patch);
  Q_INVOKABLE HostCallResult* remove(const QString& collection, const QString& id);

signals:
  void clientChanged();

private:
  HostCallResult* callService(const QString& service, const QVariantMap& params);

  QPointer<HostQmlSingleton> m_host;
};
