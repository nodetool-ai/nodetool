#pragma once

#include "HostClient.h"

#include <QAbstractListModel>
#include <QJsonArray>
#include <QJsonObject>
#include <QPointer>
#include <QQmlParserStatus>
#include <QString>
#include <QVariantMap>
#include <QtQml/qqmlregistration.h>
#include <cstdint>
#include <vector>

// Live QAbstractListModel over a NodeTool Host DB collection (such as "assets"
// or "storyboards"), backed by HostClient::callAsync("host.db.<collection>.list").
// Applies incremental row diffs instead of full model resets, supports cursor
// pagination through fetchMore(), and refreshes automatically when local writes
// or external SQLite commits occur.
//
// Thread affinity: UI thread only.
class HostDbModel : public QAbstractListModel, public QQmlParserStatus {
  Q_OBJECT
  Q_INTERFACES(QQmlParserStatus)
  QML_ELEMENT

  Q_PROPERTY(HostClient* client READ client WRITE setClient NOTIFY clientChanged)
  Q_PROPERTY(QString collection READ collection WRITE setCollection NOTIFY collectionChanged)
  Q_PROPERTY(QString queryJson READ queryJson WRITE setQueryJson NOTIFY queryJsonChanged)
  Q_PROPERTY(int count READ count NOTIFY countChanged)
  Q_PROPERTY(int revision READ revision NOTIFY revisionChanged)
  Q_PROPERTY(bool loading READ loading NOTIFY loadingChanged)
  Q_PROPERTY(bool hasMore READ hasMore NOTIFY hasMoreChanged)
  Q_PROPERTY(QString nextCursor READ nextCursor NOTIFY nextCursorChanged)
  Q_PROPERTY(QString error READ error NOTIFY errorChanged)
  Q_PROPERTY(QString errorCode READ errorCode NOTIFY errorCodeChanged)
  Q_PROPERTY(bool autoRefresh READ autoRefresh WRITE setAutoRefresh NOTIFY autoRefreshChanged)

public:
  enum Role {
    IdRole = Qt::UserRole + 1,
    RowIdRole,
    NameRole,
    ContentTypeRole,
    ParentIdRole,
    UpdatedAtRole,
    RowJsonRole,
    RowRole,
  };

  explicit HostDbModel(QObject* parent = nullptr);
  ~HostDbModel() override;
  HostDbModel(const HostDbModel&) = delete;
  HostDbModel& operator=(const HostDbModel&) = delete;

  void classBegin() override;
  void componentComplete() override;

  int rowCount(const QModelIndex& parent = {}) const override;
  QVariant data(const QModelIndex& index, int role) const override;
  QHash<int, QByteArray> roleNames() const override;
  bool canFetchMore(const QModelIndex& parent) const override;
  void fetchMore(const QModelIndex& parent) override;

  HostClient* client() const noexcept { return m_client.data(); }
  void setClient(HostClient* client);

  QString collection() const { return m_collection; }
  void setCollection(const QString& collection);

  QString queryJson() const { return m_queryJson; }
  void setQueryJson(const QString& queryJson);
  QVariantMap query() const;
  Q_INVOKABLE void setQuery(const QVariantMap& query);

  int count() const noexcept { return static_cast<int>(m_rows.size()); }
  int revision() const noexcept { return m_revision; }
  bool loading() const noexcept { return m_loading; }
  bool hasMore() const noexcept { return !m_nextCursor.isEmpty(); }
  QString nextCursor() const { return m_nextCursor; }
  QString error() const { return m_error; }
  QString errorCode() const { return m_errorCode; }

  bool autoRefresh() const noexcept { return m_autoRefresh; }
  void setAutoRefresh(bool enabled);

  Q_INVOKABLE void refresh();
  Q_INVOKABLE QString rowJsonForId(const QString& id) const;
  Q_INVOKABLE int indexOf(const QString& id) const;
  QVariantMap get(const QString& id) const;

signals:
  void clientChanged();
  void collectionChanged();
  void queryJsonChanged();
  void countChanged();
  void revisionChanged();
  void loadingChanged();
  void hasMoreChanged();
  void nextCursorChanged();
  void errorChanged();
  void errorCodeChanged();
  void autoRefreshChanged();

private:
  struct RowEntry {
    QString id;
    QString name;
    QString contentType;
    QString parentId;
    QString updatedAt;
    QString rowJson;
    QJsonObject object;
  };

  static RowEntry entryFromObject(const QJsonObject& obj);
  static bool hasUniqueIds(const std::vector<RowEntry>& rows);
  static QList<int> diffRoles(const RowEntry& before, const RowEntry& after);

  void startListRequest(const QString& cursor, bool append);
  void handleListResult(uint64_t generation, bool append, const gr::ServiceCallResult& result);
  bool applyRows(std::vector<RowEntry> next, bool reset = false);
  bool appendRows(std::vector<RowEntry> page);
  void cancelActiveRequest();
  void setLoading(bool loading);
  void setNextCursor(const QString& cursor);
  void setErrorState(const QString& code, const QString& message);
  void scheduleRefreshIfReady();

  QPointer<HostClient> m_client;
  QString m_collection;
  QString m_queryJson;
  std::vector<RowEntry> m_rows;

  int m_revision = 0;
  bool m_loading = false;
  bool m_autoRefresh = true;
  bool m_qmlConstructing = false;
  bool m_refreshQueued = false;
  uint64_t m_requestGeneration = 0;
  uint64_t m_activeCallId = 0;
  QString m_nextCursor;
  QString m_error;
  QString m_errorCode;
};
