#pragma once
#include "ActivitySource.h"

#include <QAbstractListModel>
#include <QList>
#include <QPointer>
#include <QQmlListProperty>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

// The Activity panel's list: the rows of every source, in source order, with
// the search text and the state filter applied. It routes refresh, paging and
// cancellation back to the source that owns a row. It does not own the
// sources: the host keeps them alive, and a destroyed source drops out.
//
// UI thread only.
class ActivityModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QQmlListProperty<ActivitySource> sources READ sourceList NOTIFY sourcesChanged)
    // Passed to every source. A polling source polls only while it is true.
    Q_PROPERTY(bool active READ active WRITE setActive NOTIFY activeChanged)
    Q_PROPERTY(QString searchText READ searchText WRITE setSearchText NOTIFY filterChanged)
    // "All", "Active" or "Failures".
    Q_PROPERTY(QString filterState READ filterState WRITE setFilterState NOTIFY filterChanged)
    Q_PROPERTY(int count READ count NOTIFY summaryChanged)
    // The rows before the search and the state filter.
    Q_PROPERTY(int totalCount READ totalCount NOTIFY summaryChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY summaryChanged)
    Q_PROPERTY(bool hasMore READ hasMore NOTIFY summaryChanged)
    Q_PROPERTY(QString error READ error NOTIFY summaryChanged)
    // True when a source with an error can refresh now.
    Q_PROPERTY(bool retryable READ retryable NOTIFY summaryChanged)
    Q_PROPERTY(QString scopeLabel READ scopeLabel NOTIFY summaryChanged)
    Q_PROPERTY(QString lastUpdated READ lastUpdated NOTIFY summaryChanged)
public:
    enum Role {
        IdRole = Qt::UserRole + 1, SourceRole, KindRole, TitleRole, StatusRole, StatusLabelRole, DetailRole,
        ProgressRole, CostRole, CancellableRole, StaleRole, UpdatedAtRole, RunningRole, FailedRole,
        SucceededRole, CancelEnabledRole, CancelReasonRole, UpdatedClockRole
    };
    Q_ENUM(Role)
    explicit ActivityModel(QObject* parent = nullptr);

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

    QQmlListProperty<ActivitySource> sourceList();
    QList<ActivitySource*> sources() const;
    void setSources(const QList<ActivitySource*>& sources);
    bool active() const { return m_active; }
    void setActive(bool value);
    QString searchText() const { return m_searchText; }
    void setSearchText(const QString& value);
    QString filterState() const { return m_filterState; }
    void setFilterState(const QString& value);
    int count() const { return static_cast<int>(m_rows.size()); }
    int totalCount() const { return m_totalCount; }
    bool busy() const;
    bool hasMore() const;
    QString error() const;
    bool retryable() const;
    QString scopeLabel() const;
    QString lastUpdated() const;

    Q_INVOKABLE void refresh();
    Q_INVOKABLE void loadMore();
    // Cancels the work of the row at `row` through its source.
    Q_INVOKABLE void cancel(int row);
    Q_INVOKABLE void clearFilters();
    // The source and the row map at `row`, or null and an empty map.
    ActivitySource* sourceAt(int row) const;
    QVariantMap rowAt(int row) const;

    static bool isActiveStatus(const QString& status);
    static bool isFailedStatus(const QString& status);
    static bool isSucceededStatus(const QString& status);
    // An ISO time as the local clock, with the date when it is not today. An
    // unreadable time comes back unchanged.
    Q_INVOKABLE static QString clock(const QString& iso);
    // "needs_attention" reads "Needs attention".
    static QString statusLabel(const QString& status);
signals:
    void sourcesChanged();
    void activeChanged();
    void filterChanged();
    void summaryChanged();
private:
    struct Entry {
        QVariantMap row;
        QPointer<ActivitySource> source;
        QString key;
    };
    void rebuild();
    void attach(ActivitySource* source);
    void detachAll();
    bool matches(const QVariantMap& row) const;
    QList<QPointer<ActivitySource>> m_sources;
    QList<Entry> m_rows;
    int m_totalCount = 0;
    bool m_active = false;
    QString m_searchText;
    QString m_filterState = QStringLiteral("All");
};
