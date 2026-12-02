#pragma once

// Bridge between native QML (Model3dStyleSection, Model3dCameraOverlay, ClipBody)
// and C++ typed document edits + asynchronous glTF/GLB metadata inspection.
//
// Ownership: owned by its QML parent or C++ stack caller.
// Thread affinity: UI thread only. Public properties and invokables run on the
// UI thread; GLB/glTF file parsing runs on QThreadPool::globalInstance() and
// delivers immutable snapshots back to the UI thread via Qt::QueuedConnection,
// guarded by a shared mutex-protected cancellation state so workers never race
// with ~Model3dBridge() (native/AGENTS.md rules 1, 9-13).

#include "model/TimelineModel.h"

#include <QHash>
#include <QList>
#include <QMetaObject>
#include <QObject>
#include <QPointer>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

#include <cstdint>
#include <memory>

class Model3dCameraDragState;

struct Model3dBounds {
    Q_GADGET
    QML_VALUE_TYPE(model3dBounds)
    Q_PROPERTY(bool valid MEMBER valid)
    Q_PROPERTY(QList<double> center MEMBER center)
    Q_PROPERTY(double radius MEMBER radius)
    Q_PROPERTY(QList<double> min MEMBER min)
    Q_PROPERTY(QList<double> max MEMBER max)
public:
    bool valid = false;
    QList<double> center;
    double radius = 0.0;
    QList<double> min;
    QList<double> max;
    bool operator==(const Model3dBounds&) const = default;
};

struct Model3dCameraMoveSpec {
    Q_GADGET
    QML_VALUE_TYPE(model3dCameraMoveSpec)
    Q_PROPERTY(QString id MEMBER id)
    Q_PROPERTY(QString label MEMBER label)
    Q_PROPERTY(QString unit MEMBER unit)
    Q_PROPERTY(double defaultAmount MEMBER defaultAmount)
    Q_PROPERTY(QString describe MEMBER describe)
    Q_PROPERTY(QStringList properties MEMBER properties)
    Q_PROPERTY(bool sampled MEMBER sampled)
public:
    QString id;
    QString label;
    QString unit;
    double defaultAmount = 0.0;
    QString describe;
    QStringList properties;
    bool sampled = false;
    bool operator==(const Model3dCameraMoveSpec&) const = default;
};

struct Model3dFreeCamera {
    Q_GADGET
    QML_VALUE_TYPE(model3dFreeCamera)
    Q_PROPERTY(QString mode MEMBER mode)
    Q_PROPERTY(QList<double> position MEMBER position)
    Q_PROPERTY(QList<double> target MEMBER target)
    Q_PROPERTY(double rollDeg MEMBER rollDeg)
    Q_PROPERTY(double fovDeg MEMBER fovDeg)
public:
    QString mode = QStringLiteral("free");
    QList<double> position;
    QList<double> target;
    double rollDeg = 0.0;
    double fovDeg = 35.0;
    bool operator==(const Model3dFreeCamera&) const = default;
};

class Model3dBridge : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString clipId READ clipId WRITE setClipId NOTIFY clipIdChanged)
    Q_PROPERTY(QString assetPath READ assetPath WRITE setAssetPath NOTIFY assetPathChanged)
    Q_PROPERTY(bool metadataEnabled READ metadataEnabled WRITE setMetadataEnabled NOTIFY metadataEnabledChanged)
    Q_PROPERTY(QStringList cameraNames READ cameraNames NOTIFY metadataChanged)
    Q_PROPERTY(QStringList animationNames READ animationNames NOTIFY metadataChanged)
    Q_PROPERTY(Model3dBounds bounds READ bounds NOTIFY metadataChanged)
    Q_PROPERTY(QString status READ status NOTIFY metadataChanged)
    Q_PROPERTY(QString statusMessage READ statusMessage NOTIFY metadataChanged)
    Q_PROPERTY(bool cameraDragEnabled READ cameraDragEnabled WRITE setCameraDragEnabled NOTIFY cameraDragEnabledChanged)
    Q_PROPERTY(bool baked READ baked NOTIFY bakedChanged)

public:
    explicit Model3dBridge(QObject* parent = nullptr);
    ~Model3dBridge() override;

    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);

    QString clipId() const { return m_clipId; }
    void setClipId(const QString& clipId);

    QString assetPath() const { return m_activeAssetPath; }
    void setAssetPath(const QString& path);

    bool metadataEnabled() const { return m_metadataEnabled; }
    void setMetadataEnabled(bool enabled);

    QStringList cameraNames() const { return m_cameraNames; }
    QStringList animationNames() const { return m_animationNames; }
    Model3dBounds bounds() const { return m_bounds; }
    QString status() const { return m_status; }
    QString statusMessage() const { return m_statusMessage; }

    bool cameraDragEnabled() const;
    void setCameraDragEnabled(bool enabled);

    bool baked() const { return m_baked; }

    Q_INVOKABLE QList<Model3dCameraMoveSpec> cameraMoveSpecs() const;
    Q_INVOKABLE Model3dCameraMoveSpec cameraMoveSpec(const QString& moveId) const;
    Q_INVOKABLE bool applyCameraMove(const QString& clipId, const QString& moveId, double amount, double startMs,
                                     double durationMs, const QString& easing = QStringLiteral("linear"));
    Q_INVOKABLE bool setReferencePass(const QString& clipId, const QString& pass);
    Q_INVOKABLE Model3dFreeCamera orbitToFree(const QVariantMap& orbitCamera, double aspect = 16.0 / 9.0) const;

signals:
    void timelineChanged();
    void clipIdChanged();
    void assetPathChanged();
    void metadataEnabledChanged();
    void metadataChanged();
    void cameraDragEnabledChanged();
    void bakedChanged();

private:
    struct CachedMetadata {
        QString cacheKey;
        QStringList cameraNames;
        QStringList animationNames;
        Model3dBounds bounds;
        QString status;
        QString statusMessage;
    };

    struct AsyncState;

    void updateTimelineConnections();
    void refreshFromClip();
    void loadMetadataForPath(const QString& path);
    void applyMetadata(const CachedMetadata& metadata);
    void clearMetadata();
    Model3dCameraDragState* dragState() const;

    QPointer<TimelineModel> m_timeline;
    QString m_clipId;
    QString m_explicitAssetPath;
    QString m_activeAssetPath;
    QString m_loadedCacheKey;
    bool m_metadataEnabled = true;

    QStringList m_cameraNames;
    QStringList m_animationNames;
    Model3dBounds m_bounds;
    QString m_status = QStringLiteral("ready");
    QString m_statusMessage;
    bool m_localCameraDragEnabled = false;
    bool m_baked = false;

    QMetaObject::Connection m_clipConnection;
    QMetaObject::Connection m_docReplacedConnection;
    QMetaObject::Connection m_dragStateConnection;
    QString m_connectedClipId;

    std::uint64_t m_requestGeneration = 0;
    QHash<QString, CachedMetadata> m_cache;

    // Shared between Model3dBridge (UI thread) and in-flight QThreadPool workers;
    // unique ownership is impossible because worker runnables may finish after
    // Model3dBridge is destroyed.
    std::shared_ptr<AsyncState> m_asyncState;
};
