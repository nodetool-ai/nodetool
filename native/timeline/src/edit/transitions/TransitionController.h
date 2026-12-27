#pragma once
#include "model/TimelineModel.h"
#include <QPointer>
#include <QtQmlIntegration/qqmlintegration.h>

// UI thread only.
class TransitionController : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* model READ model WRITE setModel NOTIFY modelChanged)
public:
    explicit TransitionController(QObject* parent = nullptr) : QObject(parent) {}
    ~TransitionController() override;
    TimelineModel* model() const { return m_model; }
    void setModel(TimelineModel* model);
    Q_INVOKABLE bool apply(const QString& action, const QJsonObject& payload);
    Q_INVOKABLE void beginGesture(const QString& action, const QJsonObject& payload);
    Q_INVOKABLE void cancelGesture();
    Q_INVOKABLE void preview(const QJsonObject& payload);
    Q_INVOKABLE void commit(const QString& action, const QJsonObject& payload);
    Q_INVOKABLE void beginDuration(const QString& clipId, double durationMs) {
        beginGesture(QStringLiteral("setTransitionDuration"), {{"clipId", clipId}, {"durationMs", durationMs}});
    }
    Q_INVOKABLE void previewDuration(double durationMs) { preview({{"durationMs", durationMs}}); }
    Q_INVOKABLE void commitDuration(double durationMs) {
        commit(QStringLiteral("setTransitionDuration"), {{"durationMs", durationMs}});
    }
    Q_INVOKABLE bool easingReadable(const QString& value) const;
signals:
    void modelChanged();
    void documentChanged();
private:
    QJsonObject withSourceCaps(QJsonObject payload) const;
    QJsonObject gesturePayload(const QJsonObject& payload) const;
    QPointer<TimelineModel> m_model;
    QJsonArray m_lastPreview;
    QJsonObject m_before;
    nt::schema::Root m_beforeRoot;
    QJsonObject m_payload;
    QString m_action;
    quint64 m_generation = 0;
    bool m_gesture = false;
    bool m_cancelled = false;
    bool m_cancellingCommand = false;
};
