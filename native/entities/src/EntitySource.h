#pragma once
#include <QList>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

// The project entities that EntityPanel lists and edits. A host subclasses it
// over its own storage and passes the instance to the panel. The package never
// creates one and never reads a server, a document or a file.
//
// Each entity row is a QVariantMap with id, kind (character, location, style
// or prop), name, descriptor, tags (a string list), voice_id and
// referenceAssetId. Each image row has id, name, url and isEntity.
// imageUrls maps an asset id to a URL that an Image can load.
//
// UI thread only. A source may load on a worker thread and post the result back.
class EntitySource : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("A host creates entity sources in C++.")
    Q_PROPERTY(bool configured READ configured NOTIFY changed)
    Q_PROPERTY(QVariantList entities READ entities NOTIFY entitiesChanged)
    Q_PROPERTY(QVariantMap imageUrls READ imageUrls NOTIFY imageUrlsChanged)
    Q_PROPERTY(QVariantList images READ images NOTIFY imagesChanged)
    Q_PROPERTY(bool loading READ loading NOTIFY changed)
    Q_PROPERTY(bool imagesLoading READ imagesLoading NOTIFY changed)
    Q_PROPERTY(bool uploading READ uploading NOTIFY changed)
    Q_PROPERTY(QString uploadError READ uploadError NOTIFY changed)
    Q_PROPERTY(bool saving READ saving NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QString imagesError READ imagesError NOTIFY changed)
    Q_PROPERTY(QString saveError READ saveError NOTIFY changed)
    Q_PROPERTY(QString actionError READ actionError NOTIFY changed)
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY changed)
    Q_PROPERTY(QString removedName READ removedName NOTIFY changed)
public:
    explicit EntitySource(QObject* parent = nullptr);
    ~EntitySource() override;
    // False when the host has no storage to read, such as no open server document.
    virtual bool configured() const = 0;
    virtual QVariantList entities() const = 0;
    virtual QVariantMap imageUrls() const = 0;
    virtual QVariantList images() const = 0;
    virtual bool loading() const = 0;
    virtual bool imagesLoading() const = 0;
    virtual bool uploading() const = 0;
    virtual QString uploadError() const = 0;
    virtual bool saving() const = 0;
    virtual QString error() const = 0;
    virtual QString imagesError() const = 0;
    virtual QString saveError() const = 0;
    virtual QString actionError() const = 0;
    // True while a removal can be undone.
    virtual bool canUndo() const = 0;
    // The name of the entity that undoRemove() restores.
    virtual QString removedName() const = 0;
    // Loads the entity list once. reload() always loads it.
    Q_INVOKABLE virtual void ensureLoaded() = 0;
    Q_INVOKABLE virtual void reload() = 0;
    // Clears every list and state for a new document, then reloads when reloadNow is true.
    Q_INVOKABLE virtual void resetForDocument(bool reloadNow = false) = 0;
    Q_INVOKABLE virtual void loadImages() = 0;
    Q_INVOKABLE virtual void uploadImages(const QList<QUrl>& files) = 0;
    // Adds the URLs of images outside the listed scope, such as new pictures, to imageUrls.
    Q_INVOKABLE virtual void resolveImages(const QStringList& ids) = 0;
    // The draft has id (empty to create), referenceAssetId, kind, name, descriptor, voiceId and tags.
    Q_INVOKABLE virtual void save(const QVariantMap& draft) = 0;
    Q_INVOKABLE virtual void remove(const QString& id) = 0;
    Q_INVOKABLE virtual void undoRemove() = 0;
    Q_INVOKABLE virtual void dismissRemoved() = 0;
    Q_INVOKABLE virtual void clearActionError() = 0;
signals:
    // Covers every state property except the three lists.
    void changed();
    void entitiesChanged();
    void imagesChanged();
    void imageUrlsChanged();
    // After an upload, with the new asset ids.
    void imagesUploaded(const QStringList& ids);
    void saved(const QVariantMap& entity);
    void removed(const QString& id);
};
