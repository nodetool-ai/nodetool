#pragma once
#include "ActivitySource.h"
#include "model/TimelineModel.h"
#include <QPointer>
#include <QtQmlIntegration/qqmlintegration.h>

// The timeline's local render history as an activity source
// (NodeTool.Activity): the LocalActivityStore rows of the open timeline's scope.
//
// UI thread only.
class LocalActivity : public ActivitySource {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
public:
    explicit LocalActivity(QObject* parent = nullptr);
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    QVariantList rows() const override;
    QString error() const override;
    // Returns whether the render accepted the request.
    bool cancel(const QString& id);
    void cancel(const QString& id, const QString& source) override;
private:
    QString scopeInputs() const;
    QString resolvedScope() const;
    void syncScope();
    QPointer<TimelineModel> m_timeline;
    mutable QString m_scopeInputs;
    mutable QString m_scope;
};
