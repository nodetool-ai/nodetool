#pragma once
#include "model/TimelineModel.h"
#include <QPointer>
#include <QtQmlIntegration/qqmlintegration.h>

// UI thread only.
class SpeedController : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* model READ model WRITE setModel NOTIFY modelChanged)
  public:
    explicit SpeedController(QObject* parent = nullptr) : QObject(parent) {}
    ~SpeedController() override;
    TimelineModel* model() const { return m_model; }
    void setModel(TimelineModel* model);
    Q_INVOKABLE double clipDurationMs(const QString& id) const;
    Q_INVOKABLE double clipSourceRate(const QString& id) const;
    Q_INVOKABLE bool apply(const QString& action, const QJsonObject& payload);
    Q_INVOKABLE void beginGesture(const QString& action, const QJsonObject& payload);
    Q_INVOKABLE void preview(const QJsonObject& payload);
    Q_INVOKABLE void commit(const QString& action, const QJsonObject& payload);
    Q_INVOKABLE void cancelGesture();
    Q_INVOKABLE bool easingReadable(const QString& easing) const;
    Q_INVOKABLE QVariant parseDuration(const QString& text, double fps, double currentMs) const;
  signals:
    void modelChanged();
    void documentChanged();

  private:
    QPointer<TimelineModel> m_model;
    QJsonObject m_before;
    QJsonArray m_preview;
    QJsonObject m_payload;
    QString m_action;
    quint64 m_generation = 0;
    bool m_gesture = false;
    bool m_cancelled = false;
    bool m_cancellingCommand = false;
};
