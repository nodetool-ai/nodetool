#pragma once
#include <QByteArray>
#include <QObject>
#include <QString>
#include <QUrl>
#include <QVariant>

namespace nodetool::outputviews {

// The media calls that the output views make. A view asks for a media value
// under a key it chooses, shows the local URL that `resolved` reports, and
// releases the key when it no longer shows it. The host implements the class:
// the node editor's MediaResolver resolves asset, file, server and inline
// values. The package holds no implementation and does no network access.
//
// Thread: UI thread only. Every signal is emitted on the UI thread.
// Ownership: the host owns the object and outlives the views it serves.
class MediaSource : public QObject {
  Q_OBJECT
public:
  using QObject::QObject;
  ~MediaSource() override = default;
  // Starts to resolve `source` under `key`. Emits `resolved` or `failed` for
  // the key. A new call for the same key replaces the previous request.
  Q_INVOKABLE virtual void resolve(const QString &key, const QVariant &source) = 0;
  // The text of a resolved text value. Empty when the key has none.
  Q_INVOKABLE virtual QString resolvedText(const QString &key) const = 0;
  // Stops a pending request for `key`. A resolved value stays.
  Q_INVOKABLE virtual void cancel(const QString &key) = 0;
  // The view no longer shows `key`. Stop and clear every consumer first.
  Q_INVOKABLE virtual void release(const QString &key) = 0;
  // Drops every value. Emits `cleared`.
  Q_INVOKABLE virtual void clear() = 0;
  // A file name for a save dialog, from `requested` or the resolved value.
  Q_INVOKABLE virtual QString suggestedFilename(const QString &key, const QString &requested, const QString &kind) const = 0;
  // Copies the resolved value to `destination`. Emits `saved` or `saveFailed`.
  Q_INVOKABLE virtual bool saveResolved(const QString &key, const QUrl &destination) = 0;
  // Adds the resolved value to the asset library. Emits `assetSaved` or `assetSaveFailed`.
  Q_INVOKABLE virtual bool saveToAssets(const QString &key, const QString &requested, const QString &kind) = 0;
  // Writes `text` to `destination`, for a value without media. Emits `saved` or `saveFailed`.
  Q_INVOKABLE virtual bool saveText(const QString &key, const QString &text, const QUrl &destination) = 0;
  // Adds `text` to the asset library as a file. Emits `assetSaved` or `assetSaveFailed`.
  Q_INVOKABLE virtual bool saveTextToAssets(const QString &key, const QString &text, const QString &name, const QString &contentType) = 0;
  // The bytes of a resolved value, for a clipboard copy. Empty once released.
  Q_INVOKABLE virtual QByteArray resolvedBytes(const QString &key) const = 0;
signals:
  void resolved(QString key, QUrl localUrl);
  void failed(QString key, QString message);
  void cleared();
  void saved(QString key, QUrl destination);
  void saveFailed(QString key, QString message);
  void assetSaved(QString key, QString assetId);
  void assetSaveFailed(QString key, QString message);
};

}  // namespace nodetool::outputviews
