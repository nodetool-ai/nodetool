#pragma once
#include "ActivitySource.h"
#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include "server/SessionRpc.h"
#include <QPointer>
#include <QThread>
#include <QTimer>
#include <QtQmlIntegration/qqmlintegration.h>
#include <functional>

// The timeline's server activity source: the jobs, generations and video
// proxies of the open timeline's project, polled over the timeline's server
// session while the Activity panel shows (NodeTool.Activity).
//
// UI thread only. Network requests run on a dedicated QThread worker with
// results posted back to the UI thread via Qt::QueuedConnection.
class ActivityController : public ActivitySource {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
public:
    using Call = std::function<nt::server::RpcResult(bool, const QString&, const QJsonObject&)>;
    explicit ActivityController(QObject* parent = nullptr);
    ~ActivityController() override;
    Q_DISABLE_COPY_MOVE(ActivityController)
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* value);
    void setTarget(std::optional<nt::server::SaveTarget> target);
    void setCall(Call call) { m_call = std::move(call); }
    QVariantList rows() const override;
    bool busy() const override { return m_worker; }
    bool connected() const override { return m_target.has_value(); }
    bool hasMore() const override { return !m_jobCursor.isEmpty() || !m_generationCursor.isEmpty(); }
    QString error() const override { return m_error; }
    QString scopeLabel() const override;
    QString lastUpdated() const override { return m_lastUpdated; }
    bool polling() const { return m_poll.isActive(); }
    void refresh() override;
    void loadMore() override;
    // An empty `source` cancels the one row with `id`.
    void cancel(const QString& id, const QString& source) override;
    void cancel(const QString& id) { cancel(id, {}); }
protected:
    void activeUpdated(bool value) override;
private:
    void request(bool more, const QString& cancelId = {}, const QString& cancelSource = {});
    void reset();
    QString projectId() const;
    QPointer<TimelineModel> m_timeline;
    std::optional<nt::server::SaveTarget> m_target;
    bool m_explicitTarget = false;
    Call m_call;
    QPointer<QThread> m_worker;
    QTimer m_poll;
    quint64 m_epoch = 0;
    QVariantList m_rows;
    QString m_jobCursor, m_generationCursor, m_error, m_lastUpdated;
    QString m_jobHeadCursor, m_generationHeadCursor;
    bool m_stale = true;
};
