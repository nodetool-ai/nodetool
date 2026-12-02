#pragma once
#include "model/TimelineModel.h"
#include <QPointer>
#include <QAbstractListModel>
#include <QQuickItem>
#include <QtQmlIntegration/qqmlintegration.h>

namespace nt::wiring::w {
const QJsonObject& effectReference();
}

class TrackEffectsReference : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON
    Q_PROPERTY(QVariantMap data READ data CONSTANT)
public:
    explicit TrackEffectsReference(QObject* parent = nullptr) : QObject(parent) {}
    QVariantMap data() const;
    Q_INVOKABLE QVariantMap makeFableEffect(const QString& kind) const;
    Q_INVOKABLE QQuickItem* windowItem(QQuickItem* anchor, const QString& name) const;
};

// TrackHeader's fixed roles do not include the raw effects array.
// GUI thread only. The view owns this model and borrows its effect rows.
class TrackEffectsModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(QString trackId READ trackId WRITE setTrackId NOTIFY changed)
    Q_PROPERTY(QVariantMap track READ track NOTIFY changed)
    Q_PROPERTY(int count READ count NOTIFY changed)
    Q_PROPERTY(bool hasEnabledEffects READ hasEnabledEffects NOTIFY changed)
public:
    explicit TrackEffectsModel(QObject* parent = nullptr) : QAbstractListModel(parent) {}
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    QString trackId() const { return m_trackId; }
    void setTrackId(const QString& id);
    QVariantMap track() const;
    enum Role { EffectRole = Qt::UserRole + 1, EffectIdRole, EffectTypeRole, EnabledRole };
    int count() const { return m_effects.size(); }
    bool hasEnabledEffects() const;
    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

signals:
    void changed();
private:
    void refresh();
    QJsonArray m_effects;
    QPointer<TimelineModel> m_timeline;
    QString m_trackId;
};
