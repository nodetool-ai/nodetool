#pragma once
#include <QObject>
#include <QString>
#include <QVariantList>
#include <QtQmlIntegration/qqmlintegration.h>

// One feed of background activity rows: server jobs, generations, local
// renders, or any other host-owned work. A host subclasses it and passes the
// instances to ActivityModel or ActivityPanel. The package never creates one.
//
// ActivityModel reads the rows in C++. Each row is a QVariantMap with these
// keys: id, source, kind, title, status, detail, progress (a ratio in 0..1, or
// -1 when not reported), cost, cancellable, stale and updatedAt (ISO 8601).
//
// UI thread only.
class ActivitySource : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("A host creates activity sources in C++.")
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool connected READ connected NOTIFY changed)
    Q_PROPERTY(bool hasMore READ hasMore NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QString scopeLabel READ scopeLabel NOTIFY changed)
    Q_PROPERTY(QString lastUpdated READ lastUpdated NOTIFY changed)
    // True while a panel shows the source. A polling source polls only then.
    Q_PROPERTY(bool active READ active WRITE setActive NOTIFY activeChanged)
public:
    explicit ActivitySource(QObject* parent = nullptr);
    ~ActivitySource() override;
    virtual QVariantList rows() const = 0;
    virtual bool busy() const { return false; }
    // False when the source cannot act on its rows, such as a server feed
    // without a connection. Cancellation is then unavailable.
    virtual bool connected() const { return true; }
    virtual bool hasMore() const { return false; }
    virtual QString error() const { return {}; }
    virtual QString scopeLabel() const { return {}; }
    virtual QString lastUpdated() const { return {}; }
    bool active() const { return m_active; }
    void setActive(bool value);
    Q_INVOKABLE virtual void refresh() {}
    Q_INVOKABLE virtual void loadMore() {}
    // `source` is the row's source label. A source with one label can ignore it.
    Q_INVOKABLE virtual void cancel(const QString& id, const QString& source) = 0;
signals:
    void changed();
    void activeChanged();
protected:
    // Called after `active` changes.
    virtual void activeUpdated(bool value) { Q_UNUSED(value) }
private:
    bool m_active = false;
};
