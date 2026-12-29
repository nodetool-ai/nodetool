#pragma once
#include "assets/TimelineMediaConsumer.h"
#include "assets/AssetMedia.h"
#include "model/TimelineModel.h"
#include "server/SessionRpc.h"
#include <QPointer>
#include <QThread>
#include <functional>
#include <QtQmlIntegration/qqmlintegration.h>
// UI thread only. Background workers fetch linked assets or scripts and post
// results back through QMetaObject::invokeMethod(..., Qt::QueuedConnection).
class ProductionReview : public nt::assets::TimelineMediaConsumer {
    Q_OBJECT
    Q_INTERFACES(QQmlParserStatus)
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(QVariantMap summary READ summary NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool approved READ approved NOTIFY changed)
public:
    using ReadCall = std::function<nt::server::RpcResult(const QString&, const QJsonObject&)>;
    using MediaResolver = std::function<nt::Clip(const QString&, const QJsonObject&, const QJsonObject&, nt::assets::MediaProtection&, quint64)>;
    explicit ProductionReview(QObject* parent = nullptr);
    explicit ProductionReview(const nt::server::AssetCacheRoot& cache, QObject* parent = nullptr);
    ~ProductionReview() override;
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* model);
    QVariantMap summary() const { return m_summary.toVariantMap(); }
    QString error() const { return m_error; }
    bool busy() const { return m_worker != nullptr; }
    bool approved() const { return !m_approvedToken.isEmpty() && m_approvedToken == m_token; }
    void setReadCall(ReadCall call) { m_call = std::move(call); }
    void setMediaResolver(MediaResolver resolver) { m_resolver = std::move(resolver); }
    Q_INVOKABLE bool reviewShot(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model,
                               const QJsonArray& entityLibrary = {}, const QJsonObject& script = {});
    Q_INVOKABLE bool approve();
    Q_INVOKABLE bool consume(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model,
                            const QJsonArray& entityLibrary = {}, const QJsonObject& script = {});
    Q_INVOKABLE bool canPlaceShot(const QJsonObject& board, const QString& shotId) const;
    Q_INVOKABLE bool placeShot(const QJsonObject& board, const QString& shotId, double startMs, const QString& trackId = {}, const QString& dropMode = "overlap");
signals:
    void changed();
    void placed(QString clipId);
private:
    friend class ProductionReviewTest;
    static QJsonObject shotSummary(const QJsonObject& board, const QString& shotId, const QString& kind,
                                   const QJsonObject& model, const QJsonArray& entityLibrary, const QJsonObject& script, QString& error);
    void clearApproval();
    void resetProtection();
    static QString fingerprint(const QJsonObject& summary);
    QPointer<TimelineModel> m_timeline;
    QMetaObject::Connection m_approvedChangedConnection;
    QJsonObject m_summary;
    QString m_token;
    QString m_inputToken;
    quint64 m_generation = 0;
    QString m_approvedToken;
    QString m_error;
    ReadCall m_call;
    MediaResolver m_resolver;
    QThread* m_worker = nullptr;
    quint64 m_serial = 0;
};
