#pragma once
#include "EntitySource.h"

// A scripted EntitySource. A test sets the state fields, calls update(), and
// reads the calls the panel made. UI thread only.
class FakeEntitySource : public EntitySource {
    Q_OBJECT
public:
    using EntitySource::EntitySource;
    bool configuredValue = true;
    QVariantList entitiesValue, imagesValue;
    QVariantMap imageUrlsValue;
    bool loadingValue = false, savingValue = false;
    QString errorValue, saveErrorValue, actionErrorValue;
    QList<QVariantMap> saves;
    QStringList removes, resolved;
    QList<bool> resets;
    int reloads = 0, ensures = 0;
    bool configured() const override { return configuredValue; }
    QVariantList entities() const override { return entitiesValue; }
    QVariantMap imageUrls() const override { return imageUrlsValue; }
    QVariantList images() const override { return imagesValue; }
    bool loading() const override { return loadingValue; }
    bool imagesLoading() const override { return false; }
    bool uploading() const override { return false; }
    QString uploadError() const override { return {}; }
    bool saving() const override { return savingValue; }
    QString error() const override { return errorValue; }
    QString imagesError() const override { return {}; }
    QString saveError() const override { return saveErrorValue; }
    QString actionError() const override { return actionErrorValue; }
    bool canUndo() const override { return false; }
    QString removedName() const override { return {}; }
    void ensureLoaded() override { ++ensures; }
    void reload() override { ++reloads; }
    void resetForDocument(bool reloadNow) override { resets.append(reloadNow); }
    void loadImages() override {}
    void uploadImages(const QList<QUrl>&) override {}
    void resolveImages(const QStringList& ids) override { resolved.append(ids); }
    void save(const QVariantMap& draft) override { saves.append(draft); }
    void remove(const QString& id) override { removes.append(id); }
    void undoRemove() override {}
    void dismissRemoved() override {}
    void clearActionError() override {}
    void setEntities(const QVariantList& rows) {
        entitiesValue = rows;
        emit entitiesChanged();
        emit changed();
    }
    // Answers a save as a host does: the entity comes back with its id.
    void finishSave(const QVariantMap& entity) {
        emit changed();
        emit saved(entity);
    }
    static QVariantMap entity(const QString& id, const QString& kind, const QString& name, const QString& descriptor) {
        return {{"id", id}, {"kind", kind}, {"name", name}, {"descriptor", descriptor},
            {"tags", QStringList{}}, {"referenceAssetId", id}};
    }
};
