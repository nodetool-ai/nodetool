#pragma once
#include <QObject>
#include <QHash>
#include <QUrl>
#include <QVariantList>
#include <QtQmlIntegration/qqmlintegration.h>

namespace nt::app {
struct Panel {
    QString slot;
    QString id;
    QUrl source;
    int order = 0;
    QString title;
};
bool registerPanel(Panel panel);
}
// GUI thread only. The QML engine owns the registry and its slot cache.
class PanelRegistry : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON
public:
    explicit PanelRegistry(QObject* parent = nullptr) : QObject(parent) {}
    Q_INVOKABLE QStringList idsForSlot(const QString& slot) const;
    Q_INVOKABLE QUrl sourceForPanel(const QString& id) const;
    Q_INVOKABLE QVariantList forSlot(const QString& slot) const;
private:
    mutable QHash<QString, QVariantList> m_slots;
    mutable size_t m_registeredCount = 0;

};
