#pragma once
#include <QObject>
#include <QHash>
#include <QJsonObject> // json-boundary: asset upload metadata
#include <QQueue>
#include <QSet>
#include <QTemporaryDir>
#include <QUrl>
#include <QVariant>
#include <functional>
#include <memory>
#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
class QThreadPool;
namespace nodetool {
class MediaLease;
class MediaStore;
}
namespace nodetool::node_editor {
class EditorHost;
// Resolves media values to local files for QML. Asset, file and package refs
// go through the host's MediaStore. Server paths and server URLs go through
// EditorRpc::rest, other https:// URLs through EditorRpc::fetchExternal.
// local-media:// values come from LocalMediaStore, and inline bytes go to the
// resolver's own cache.
//
// Thread: UI thread only. Store waits and reads run on pool_, two private
// worker threads.
// Ownership: the window or test owns it. The cache entry of a store item holds
// its MediaLease, so the store keeps the file while the entry lives. An entry
// lives while a key leases it, and until makeRoom evicts it or clear() runs.
class MediaResolver final : public QObject {
  Q_OBJECT
public:
  // The calls setHost binds to the host. Tests bind fakes.
  struct Services {
    std::shared_ptr<nodetool::MediaStore> media;
    // The server's origin. An absolute URL on it is a server path.
    QUrl origin;
    // A GET of a server path with its query, such as "/api/storage/a.png".
    std::function<nodetool::Op<QByteArray>(const QString &path)> get;
    // A GET of an https:// URL off the server, without credentials.
    std::function<nodetool::Op<QByteArray>(const QString &url, qsizetype maxBytes)> fetchExternal;
    // A multipart POST of the file at `filePath` with `json` to `path`.
    std::function<nodetool::Op<QByteArray>(const QString &path, const QString &filePath, const QJsonObject &json)> upload; // json-boundary: asset upload metadata
  };
  explicit MediaResolver(QObject *parent = nullptr);
  ~MediaResolver() override;
  // Clears every preview and binds the host. Null unbinds.
  void setHost(const std::shared_ptr<EditorHost> &host);
  void setServices(Services services);
  Q_INVOKABLE void resolve(const QString &key, const QVariant &source);
  Q_INVOKABLE QString resolvedText(const QString &key) const;
  Q_INVOKABLE void cancel(const QString &key);
  // Stop and clear every consumer for this key before releasing its URLs.
  Q_INVOKABLE void release(const QString &key);
  Q_INVOKABLE void clear();
  Q_INVOKABLE QString suggestedFilename(const QString &key, const QString &requested, const QString &kind) const;
  Q_INVOKABLE bool saveResolved(const QString &key, const QUrl &destination);
  // Web "Save to assets": uploads the leased bytes through POST /api/assets as the account.
  Q_INVOKABLE bool saveToAssets(const QString &key, const QString &requested, const QString &kind);
  // Web Preview Download and Add to assets for a value without media: the value as a text file.
  Q_INVOKABLE bool saveText(const QString &key, const QString &text, const QUrl &destination);
  Q_INVOKABLE bool saveTextToAssets(const QString &key, const QString &text, const QString &name, const QString &contentType);
  // The leased bytes, for clipboard copy. Empty once the key is released or unresolved.
  Q_INVOKABLE QByteArray resolvedBytes(const QString &key) const;
signals:
  void resolved(QString key, QUrl localUrl);
  void failed(QString key, QString message);
  void cleared();
  void saved(QString key, QUrl destination);
  void saveFailed(QString key, QString message);
  void assetSaved(QString key, QString assetId);
  void assetSaveFailed(QString key, QString message);
private:
  // A store item on the UI thread: the lease and the store's file, or the
  // bytes when the store names no file.
  struct Stored {
    std::shared_ptr<nodetool::MediaLease> lease;
    QString path;
    QByteArray bytes;
    QString contentType;
  };
  struct PendingFetch { QString key; quint64 serial; QString target; bool external; QString suffix; };
  void fetch(const PendingFetch &request);
  void acquire(const QString &key, quint64 serial, int kind, const QString &id);
  void adopt(const QString &key, quint64 serial, Stored stored);
  void store(const QString &key, quint64 serial, const QByteArray &bytes, const QString &suffix, const QString &contentType = {});
  bool current(const QString &key, quint64 serial) const;
  void drainFetches();
  bool useCached(const QString &key, quint64 serial, const QString &identity);
  // A compressed PNG of a local-media image, for saving. Its display cache is
  // written for speed instead. Empty for any other identity.
  QByteArray savedLocalImage(const QString &identity) const;
  bool makeRoom(qint64 bytes);
  // Posts the file at `filePath` to /api/assets. A temporary file is removed
  // when the upload ends. live() is checked then, so a released key emits nothing.
  bool postAsset(const QString &key, const QString &filePath, bool temporary, const QString &name, const QString &mime,
    std::function<bool()> live);
  // A new file name in the cache with a suffix from `suffix`, `contentType` or the bytes.
  QString cachePath(const QString &suffix, const QString &contentType, const QByteArray &bytes) const;
  struct CacheEntry {
    QUrl url;
    qint64 bytes;
    quint64 used;
    QString contentType;
    // Set for a store item. `url` is then a link in the cache to the store's file.
    std::shared_ptr<nodetool::MediaLease> lease;
  };
  QQueue<PendingFetch> pending_;
  QHash<QString, CacheEntry> entries_;
  QHash<QString, QString> identities_;
  QHash<QString, QSet<QString>> leases_;
  Services services_;
  QTemporaryDir cache_;
  QHash<QString, quint64> serials_;
  quint64 next_ = 0;
  qint64 diskBytes_ = 0;
  // Owned. The destructor stops its jobs and waits for them off the UI thread.
  std::shared_ptr<QThreadPool> pool_;
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // In-flight calls by key. Declared after receiver_, so destroyed first.
  QHash<QString, std::shared_ptr<nodetool::Task>> fetches_;
  QHash<QString, std::shared_ptr<nodetool::Task>> stores_;
  QHash<QString, std::shared_ptr<nodetool::Task>> uploads_;
};
}
