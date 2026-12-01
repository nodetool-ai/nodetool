#pragma once
#include <QObject>
#include <QPointer>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>
#include "model/TimelineModel.h"
class FollowPathControls : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(QVariantList shapeOptions READ options NOTIFY changed)
    Q_PROPERTY(QVariantList allClipOptions READ clipOptions NOTIFY changed)
    Q_PROPERTY(bool hasAnyClip READ hasAnyClip NOTIFY hasAnyClipChanged)
  public:
    explicit FollowPathControls(QObject* parent = nullptr) : QObject(parent) {}
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    Q_INVOKABLE QVariantList options() const;
    QVariantList clipOptions() const;
    bool hasAnyClip() const { return m_hasAnyClip; }
    Q_INVOKABLE QString firstClipId() const;
    Q_INVOKABLE QVariantMap params(const QString& id) const;
    static QVariantMap shapeParams(const QVariantMap& shape);
  signals:
    void changed();
    void hasAnyClipChanged();
  private:
    void updateHasAnyClip();
    QPointer<TimelineModel> m_timeline;
    bool m_hasAnyClip = false;
};
