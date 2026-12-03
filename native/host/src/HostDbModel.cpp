#include "HostDbModel.h"

#include "HostQmlSingleton.h"

#include <QJsonDocument>
#include <QJsonParseError>
#include <QQmlEngine>
#include <QSet>
#include <algorithm>
#include <utility>

HostDbModel::HostDbModel(QObject* parent) : QAbstractListModel(parent) {}

HostDbModel::~HostDbModel() {
  cancelActiveRequest();
}

void HostDbModel::classBegin() {
  m_qmlConstructing = true;
}

void HostDbModel::componentComplete() {
  m_qmlConstructing = false;
  if (!m_client) {
    if (QQmlEngine* engine = qmlEngine(this)) {
      auto* host = engine->singletonInstance<HostQmlSingleton*>(QStringLiteral("NodeTool.Host"),
                                                                QStringLiteral("Host"));
      if (host != nullptr) {
        connect(host, &HostQmlSingleton::clientChanged, this, [this, weakHost = QPointer<HostQmlSingleton>(host)]() {
          if (!m_client && weakHost && weakHost->client() != nullptr) {
            setClient(weakHost->client());
          }
        });
        if (host->client() != nullptr) {
          setClient(host->client());
          return;
        }
      }
    }
  }
  scheduleRefreshIfReady();
}

int HostDbModel::rowCount(const QModelIndex& parent) const {
  return parent.isValid() ? 0 : count();
}

QVariant HostDbModel::data(const QModelIndex& index, int role) const {
  if (!checkIndex(index, CheckIndexOption::IndexIsValid | CheckIndexOption::ParentIsInvalid)) {
    return {};
  }
  const auto& entry = m_rows[static_cast<size_t>(index.row())];
  switch (role) {
    case IdRole:
    case RowIdRole:
      return entry.id;
    case NameRole:
      return entry.name;
    case ContentTypeRole:
      return entry.contentType;
    case ParentIdRole:
      return entry.parentId;
    case UpdatedAtRole:
      return entry.updatedAt;
    case RowJsonRole:
      return entry.rowJson;
    case RowRole:
      return entry.object.toVariantMap();
    default:
      return {};
  }
}

QHash<int, QByteArray> HostDbModel::roleNames() const {
  return {
      {IdRole, "id"},
      {RowIdRole, "rowId"},
      {NameRole, "name"},
      {ContentTypeRole, "contentType"},
      {ParentIdRole, "parentId"},
      {UpdatedAtRole, "updatedAt"},
      {RowJsonRole, "rowJson"},
      {RowRole, "row"},
  };
}

bool HostDbModel::canFetchMore(const QModelIndex& parent) const {
  return !parent.isValid() && !m_loading && !m_nextCursor.isEmpty() && m_client != nullptr &&
         !m_collection.isEmpty();
}

void HostDbModel::fetchMore(const QModelIndex& parent) {
  if (!canFetchMore(parent)) {
    return;
  }
  startListRequest(m_nextCursor, true);
}

void HostDbModel::setClient(HostClient* client) {
  if (m_client == client) {
    return;
  }
  cancelActiveRequest();
  if (m_client) {
    disconnect(m_client, nullptr, this, nullptr);
  }
  m_client = client;
  if (m_client) {
    connect(m_client, &HostClient::collectionChanged, this, [this](const QString& changed) {
      if (m_autoRefresh && !m_collection.isEmpty() && changed == m_collection) {
        refresh();
      }
    });
    connect(m_client, &HostClient::databaseChanged, this, [this]() {
      if (m_autoRefresh && !m_collection.isEmpty()) {
        refresh();
      }
    });
    connect(m_client, &HostClient::readyChanged, this, [this]() {
      if (m_autoRefresh && m_client && m_client->backend() != QLatin1String("none") &&
          !m_collection.isEmpty()) {
        cancelActiveRequest();
        m_refreshQueued = false;
        setNextCursor({});
        refresh();
      }
    });
  }
  emit clientChanged();
  scheduleRefreshIfReady();
}

void HostDbModel::setCollection(const QString& collection) {
  if (m_collection == collection) {
    return;
  }
  cancelActiveRequest();
  m_refreshQueued = false;
  m_collection = collection;
  setNextCursor({});
  emit collectionChanged();
  scheduleRefreshIfReady();
}

void HostDbModel::setQueryJson(const QString& queryJson) {
  if (m_queryJson == queryJson) {
    return;
  }
  cancelActiveRequest();
  m_refreshQueued = false;
  m_queryJson = queryJson;
  setNextCursor({});
  emit queryJsonChanged();
  scheduleRefreshIfReady();
}

QVariantMap HostDbModel::query() const {
  if (m_queryJson.isEmpty()) {
    return {};
  }
  const QJsonDocument doc = QJsonDocument::fromJson(m_queryJson.toUtf8());
  return doc.isObject() ? doc.object().toVariantMap() : QVariantMap{};
}

void HostDbModel::setQuery(const QVariantMap& query) {
  if (query.isEmpty()) {
    setQueryJson({});
    return;
  }
  const QString compact = QString::fromUtf8(
      QJsonDocument(QJsonObject::fromVariantMap(query)).toJson(QJsonDocument::Compact));
  setQueryJson(compact);
}

void HostDbModel::setAutoRefresh(bool enabled) {
  if (m_autoRefresh == enabled) {
    return;
  }
  m_autoRefresh = enabled;
  emit autoRefreshChanged();
  if (m_autoRefresh) {
    scheduleRefreshIfReady();
  }
}

void HostDbModel::refresh() {
  if (m_client == nullptr || m_collection.isEmpty()) {
    return;
  }
  if (m_activeCallId != 0) {
    m_refreshQueued = true;
    return;
  }
  startListRequest({}, false);
}

QString HostDbModel::rowJsonForId(const QString& id) const {
  const int row = indexOf(id);
  if (row < 0) {
    return {};
  }
  return m_rows[static_cast<size_t>(row)].rowJson;
}

QVariantMap HostDbModel::get(const QString& id) const {
  const int row = indexOf(id);
  if (row < 0) {
    return {};
  }
  return m_rows[static_cast<size_t>(row)].object.toVariantMap();
}

int HostDbModel::indexOf(const QString& id) const {
  if (id.isEmpty()) {
    return -1;
  }
  for (size_t i = 0; i < m_rows.size(); ++i) {
    if (m_rows[i].id == id) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

HostDbModel::RowEntry HostDbModel::entryFromObject(const QJsonObject& obj) {
  RowEntry entry;
  entry.object = obj;
  entry.id = obj.value(QStringLiteral("id")).toString();
  if (entry.id.isEmpty()) {
    entry.id = obj.value(QStringLiteral("key")).toString();
  }
  entry.name = obj.value(QStringLiteral("name")).toString();
  if (entry.name.isEmpty()) {
    entry.name = obj.value(QStringLiteral("title")).toString();
  }
  if (entry.name.isEmpty()) {
    entry.name = obj.value(QStringLiteral("key")).toString();
  }
  entry.contentType = obj.value(QStringLiteral("content_type")).toString();
  if (entry.contentType.isEmpty()) {
    entry.contentType = obj.value(QStringLiteral("contentType")).toString();
  }
  if (entry.contentType.isEmpty()) {
    entry.contentType = obj.value(QStringLiteral("kind")).toString();
  }
  entry.parentId = obj.value(QStringLiteral("parent_id")).toString();
  if (entry.parentId.isEmpty()) {
    entry.parentId = obj.value(QStringLiteral("parentId")).toString();
  }
  entry.updatedAt = obj.value(QStringLiteral("updated_at")).toString();
  if (entry.updatedAt.isEmpty()) {
    entry.updatedAt = obj.value(QStringLiteral("updatedAt")).toString();
  }
  if (entry.updatedAt.isEmpty()) {
    entry.updatedAt = obj.value(QStringLiteral("created_at")).toString();
  }
  if (entry.updatedAt.isEmpty()) {
    entry.updatedAt = obj.value(QStringLiteral("createdAt")).toString();
  }
  entry.rowJson = QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Compact));
  return entry;
}

bool HostDbModel::hasUniqueIds(const std::vector<RowEntry>& rows) {
  QSet<QString> ids;
  ids.reserve(static_cast<qsizetype>(rows.size()));
  for (const auto& row : rows) {
    if (row.id.isEmpty()) {
      return false;
    }
    ids.insert(row.id);
  }
  return static_cast<size_t>(ids.size()) == rows.size();
}

QList<int> HostDbModel::diffRoles(const RowEntry& before, const RowEntry& after) {
  QList<int> roles;
  if (before.id != after.id) {
    roles.append(IdRole);
    roles.append(RowIdRole);
  }
  if (before.name != after.name) {
    roles.append(NameRole);
  }
  if (before.contentType != after.contentType) {
    roles.append(ContentTypeRole);
  }
  if (before.parentId != after.parentId) {
    roles.append(ParentIdRole);
  }
  if (before.updatedAt != after.updatedAt) {
    roles.append(UpdatedAtRole);
  }
  if (before.rowJson != after.rowJson) {
    roles.append(RowJsonRole);
    roles.append(RowRole);
  }
  return roles;
}

void HostDbModel::startListRequest(const QString& cursor, bool append) {
  if (m_client == nullptr || m_collection.isEmpty()) {
    return;
  }
  const uint64_t generation = ++m_requestGeneration;
  setLoading(true);

  QJsonObject payload;
  if (!m_queryJson.isEmpty()) {
    const QJsonDocument queryDoc = QJsonDocument::fromJson(m_queryJson.toUtf8());
    if (queryDoc.isObject() && !queryDoc.object().isEmpty()) {
      payload.insert(QStringLiteral("query"), queryDoc.object());
    }
  }
  if (!cursor.isEmpty()) {
    payload.insert(QStringLiteral("cursor"), cursor);
  }
  const QString json = QString::fromUtf8(QJsonDocument(payload).toJson(QJsonDocument::Compact));
  const QString service = QStringLiteral("host.db.") + m_collection + QStringLiteral(".list");

  QPointer<HostDbModel> weakSelf(this);
  m_activeCallId = m_client->callAsync(
      service, json, [weakSelf, generation, append](gr::ServiceCallResult result) {
        if (!weakSelf) {
          return;
        }
        weakSelf->handleListResult(generation, append, result);
      });
}

void HostDbModel::handleListResult(uint64_t generation, bool append,
                                   const gr::ServiceCallResult& result) {
  if (generation != m_requestGeneration) {
    return;
  }
  m_activeCallId = 0;
  setLoading(false);

  if (!result.ok()) {
    if (result.status != gr::ServiceCallResult::Status::Cancelled &&
        result.status != gr::ServiceCallResult::Status::Stopped) {
      setErrorState(QString::fromStdString(result.errorCode),
                    QString::fromStdString(result.errorMessage));
    }
  } else {
    QJsonParseError parseErr{};
    const QJsonDocument doc = QJsonDocument::fromJson(
        QByteArray(result.json.data(), static_cast<qsizetype>(result.json.size())), &parseErr);
    if (parseErr.error != QJsonParseError::NoError || !doc.isObject()) {
      setErrorState(QStringLiteral("invalid_response"),
                    QStringLiteral("Invalid JSON payload from host.db list"));
    } else {
      setErrorState({}, {});
      const QJsonObject root = doc.object();
      const QJsonArray rawRows = root.value(QStringLiteral("rows")).toArray();
      std::vector<RowEntry> parsed;
      parsed.reserve(static_cast<size_t>(rawRows.size()));
      for (const QJsonValue& value : rawRows) {
        if (value.isObject()) {
          parsed.push_back(entryFromObject(value.toObject()));
        }
      }
      const QJsonValue nextVal = root.value(QStringLiteral("next"));
      setNextCursor(nextVal.isString() ? nextVal.toString() : QString{});
      if (append) {
        appendRows(std::move(parsed));
      } else {
        applyRows(std::move(parsed), false);
      }
    }
  }

  if (m_refreshQueued) {
    m_refreshQueued = false;
    refresh();
  }
}

bool HostDbModel::applyRows(std::vector<RowEntry> next, bool reset) {
  auto equalEntries = [](const std::vector<RowEntry>& a, const std::vector<RowEntry>& b) {
    if (a.size() != b.size()) {
      return false;
    }
    for (size_t i = 0; i < a.size(); ++i) {
      if (a[i].id != b[i].id || a[i].rowJson != b[i].rowJson) {
        return false;
      }
    }
    return true;
  };

  if (equalEntries(m_rows, next)) {
    return false;
  }

  const size_t oldCount = m_rows.size();
  if (reset || (!m_rows.empty() && !hasUniqueIds(m_rows)) || (!next.empty() && !hasUniqueIds(next))) {
    beginResetModel();
    m_rows = std::move(next);
    endResetModel();
  } else if (m_rows.empty()) {
    beginInsertRows({}, 0, static_cast<int>(next.size()) - 1);
    m_rows = std::move(next);
    endInsertRows();
  } else if (next.empty()) {
    beginRemoveRows({}, 0, static_cast<int>(m_rows.size()) - 1);
    m_rows.clear();
    endRemoveRows();
  } else {
    QSet<QString> wanted;
    wanted.reserve(static_cast<qsizetype>(next.size()));
    for (const auto& row : next) {
      wanted.insert(row.id);
    }
    // Remove departed rows in contiguous runs from the back.
    for (int i = static_cast<int>(m_rows.size()) - 1; i >= 0;) {
      if (wanted.contains(m_rows[static_cast<size_t>(i)].id)) {
        --i;
        continue;
      }
      int first = i;
      while (first > 0 && !wanted.contains(m_rows[static_cast<size_t>(first - 1)].id)) {
        --first;
      }
      beginRemoveRows({}, first, i);
      m_rows.erase(m_rows.begin() + first, m_rows.begin() + i + 1);
      endRemoveRows();
      i = first - 1;
    }

    QSet<QString> present;
    present.reserve(static_cast<qsizetype>(m_rows.size()));
    for (const auto& row : m_rows) {
      present.insert(row.id);
    }

    for (size_t i = 0; i < next.size(); ++i) {
      const QString& id = next[i].id;
      if (!present.contains(id)) {
        size_t last = i;
        while (last + 1 < next.size() && !present.contains(next[last + 1].id)) {
          ++last;
        }
        beginInsertRows({}, static_cast<int>(i), static_cast<int>(last));
        m_rows.insert(m_rows.begin() + static_cast<std::ptrdiff_t>(i),
                      std::make_move_iterator(next.begin() + static_cast<std::ptrdiff_t>(i)),
                      std::make_move_iterator(next.begin() + static_cast<std::ptrdiff_t>(last + 1)));
        for (size_t k = i; k <= last; ++k) {
          present.insert(m_rows[k].id);
        }
        endInsertRows();
        i = last;
        continue;
      }

      if (m_rows[i].id != id) {
        size_t from = i + 1;
        while (from < m_rows.size() && m_rows[from].id != id) {
          ++from;
        }
        if (from < m_rows.size()) {
          beginMoveRows({}, static_cast<int>(from), static_cast<int>(from), {},
                        static_cast<int>(i));
          RowEntry moved = std::move(m_rows[from]);
          m_rows.erase(m_rows.begin() + static_cast<std::ptrdiff_t>(from));
          m_rows.insert(m_rows.begin() + static_cast<std::ptrdiff_t>(i), std::move(moved));
          endMoveRows();
        }
      }

      if (m_rows[i].rowJson != next[i].rowJson) {
        const QList<int> changed = diffRoles(m_rows[i], next[i]);
        m_rows[i] = std::move(next[i]);
        const QModelIndex idx = index(static_cast<int>(i));
        emit dataChanged(idx, idx, changed);
      }
    }
  }

  if (m_rows.size() != oldCount) {
    emit countChanged();
  }
  ++m_revision;
  emit revisionChanged();
  return true;
}

bool HostDbModel::appendRows(std::vector<RowEntry> page) {
  if (page.empty()) {
    return false;
  }
  QSet<QString> present;
  present.reserve(static_cast<qsizetype>(m_rows.size()));
  for (const auto& row : m_rows) {
    present.insert(row.id);
  }
  std::vector<RowEntry> toAdd;
  toAdd.reserve(page.size());
  for (auto& row : page) {
    if (!row.id.isEmpty() && present.contains(row.id)) {
      continue;
    }
    present.insert(row.id);
    toAdd.push_back(std::move(row));
  }
  if (toAdd.empty()) {
    return false;
  }
  const int first = static_cast<int>(m_rows.size());
  const int last = first + static_cast<int>(toAdd.size()) - 1;
  beginInsertRows({}, first, last);
  m_rows.insert(m_rows.end(), std::make_move_iterator(toAdd.begin()),
                std::make_move_iterator(toAdd.end()));
  endInsertRows();
  emit countChanged();
  ++m_revision;
  emit revisionChanged();
  return true;
}

void HostDbModel::cancelActiveRequest() {
  ++m_requestGeneration;
  if (m_activeCallId != 0 && m_client != nullptr) {
    m_client->cancelCall(m_activeCallId);
  }
  m_activeCallId = 0;
  setLoading(false);
}

void HostDbModel::setLoading(bool loading) {
  if (m_loading == loading) {
    return;
  }
  m_loading = loading;
  emit loadingChanged();
}

void HostDbModel::setNextCursor(const QString& cursor) {
  const bool hadMore = !m_nextCursor.isEmpty();
  if (m_nextCursor == cursor) {
    return;
  }
  m_nextCursor = cursor;
  emit nextCursorChanged();
  if (hadMore != (!m_nextCursor.isEmpty())) {
    emit hasMoreChanged();
  }
}

void HostDbModel::setErrorState(const QString& code, const QString& message) {
  if (m_errorCode != code) {
    m_errorCode = code;
    emit errorCodeChanged();
  }
  if (m_error != message) {
    m_error = message;
    emit errorChanged();
  }
}

void HostDbModel::scheduleRefreshIfReady() {
  if (m_qmlConstructing || !m_autoRefresh || m_client == nullptr || m_collection.isEmpty()) {
    return;
  }
  refresh();
}
