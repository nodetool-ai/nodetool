#include "MediaResolver.h"
#include "OutputValues.h"
#include "LocalMediaStore.h"
#include "host/EditorHost.h"
#include "host/HostCall.h"
#include <QBuffer>
#include <QImage>
#include <QImageWriter>
#include <QDir>
#include <QCryptographicHash>
#include <QFile>
#include <QFileInfo>
#include <QMimeDatabase>
#include <QPointer>
#include <QSaveFile>
#include <QThreadPool>
#include <QTimer>
#include <QRegularExpression>
#include <QJsonDocument> // json-boundary: asset upload JSON I/O
#include <QUrlQuery>
#include <QUuid>
#include <filesystem>
#include <memory>
#include <span>
#include <nodetool/app_host/app_host.h>
#include <nodetool/media/media.h>
using namespace nodetool::outputviews;
namespace nodetool::node_editor {
namespace {
constexpr qint64 ItemLimit = 32 * 1024 * 1024;
constexpr qint64 CacheLimit = 128 * 1024 * 1024;
bool httpUrl(const QUrl &url) {
  return url.isValid() && (url.scheme() == "http" || url.scheme() == "https") &&
         !url.host().isEmpty() && url.userInfo().isEmpty();
}
// A symbolic link, else a hard link, else a copy. std::filesystem makes a real
// link on Windows too, where QFile::link writes a .lnk shortcut.
qint64 placeInCache(const QString &from, const QString &to) {
  const std::filesystem::path source(from.toStdU16String()), target(to.toStdU16String());
  std::error_code error;
  std::filesystem::create_symlink(source, target, error);
  if (!error) { return 0; }
  error.clear();
  std::filesystem::create_hard_link(source, target, error);
  if (!error) { return 0; }
  if (!QFile::copy(from, to)) { QFile::remove(to); return -1; }
  return QFileInfo(to).size();
}
}
MediaResolver::MediaResolver(QObject *parent) : MediaSource(parent), pool_(std::make_shared<QThreadPool>()) { pool_->setMaxThreadCount(2); }
MediaResolver::~MediaResolver() {
  // Drops every task first, which stops the store waits, then waits for the pool off the UI thread.
  fetches_.clear();
  stores_.clear();
  uploads_.clear();
  entries_.clear();
  nodetool::app::detail::runOffUiThread([pool = std::move(pool_)] { pool->waitForDone(); });
}
void MediaResolver::setHost(const std::shared_ptr<EditorHost> &host) {
  if (!host) { setServices({}); return; }
  // The same host again keeps the previews.
  if (services_.media == host->media() && services_.origin == host->baseUrl() && services_.get) { return; }
  std::weak_ptr<EditorHost> weak = host;
  const auto closed = [] { return nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}; };
  Services services;
  services.media = host->media();
  services.origin = host->baseUrl();
  services.get = [weak, closed](const QString &path) -> nodetool::Op<QByteArray> {
    auto live = weak.lock();
    if (!live) { nodetool::Completion<QByteArray> done; done.complete(closed()); return done.operation(); }
    constexpr QLatin1String kExampleThumbPrefix("/api/workflows/examples/thumbnails/");
    if (live->isLocal() && hasDaemon(live) && path.startsWith(kExampleThumbPrefix)) {
      const QUrl parsed(path);
      const QString rawName = parsed.path().mid(kExampleThumbPrefix.size());
      const QString filename = QUrl::fromPercentEncoding(rawName.toUtf8());
      return daemonCallBytes(live, QStringLiteral("workflows.exampleThumbnail"), QJsonObject{{"filename", filename}}); // json-boundary: daemon RPC params
    }
    return live->rpc().rest("GET", path);
  };
  services.fetchExternal = [weak, closed](const QString &url, qsizetype maxBytes) -> nodetool::Op<QByteArray> {
    auto live = weak.lock();
    if (!live) { nodetool::Completion<QByteArray> done; done.complete(closed()); return done.operation(); }
    return live->rpc().fetchExternal(url, maxBytes);
  };
  services.upload = [weak](const QString &path, const QString &filePath, const QJsonObject &json) -> nodetool::Op<QByteArray> { // json-boundary: asset upload metadata
    return uploadAsset(weak.lock(), path, filePath, json);
  };
  setServices(std::move(services));
}
void MediaResolver::setServices(Services services) {
  clear();
  services_ = std::move(services);
}
QString MediaResolver::resolvedText(const QString &key) const {
  const auto identity = identities_.value(key);
  if (!leases_.value(key).contains(identity) || !entries_.contains(identity)) { return {}; }
  QFile file(entries_.value(identity).url.toLocalFile());
  if (!file.open(QIODevice::ReadOnly)) { return {}; }
  return QString::fromUtf8(file.read(65536));
}
void MediaResolver::cancel(const QString &key) {
  pending_.removeIf([&key](const auto &request) { return request.key == key; });
  serials_.remove(key);
  identities_.remove(key);
  fetches_.remove(key);
  stores_.remove(key);
  dropUpload(key);
  QTimer::singleShot(0, this, [self = QPointer(this)] { if (self) { self->drainFetches(); } });
}
void MediaResolver::dropUpload(const QString &key) {
  uploads_.remove(key);
  const auto file = uploadFiles_.take(key);
  if (!file.isEmpty()) { QFile::remove(file); }
}
void MediaResolver::release(const QString &key) { dropUnleased(leases_.take(key)); }
bool MediaResolver::leased(const QString &identity) const {
  for (auto lease = leases_.cbegin(); lease != leases_.cend(); ++lease) {
    if (lease->contains(identity)) { return true; }
  }
  return false;
}
void MediaResolver::lease(const QString &key, const QString &identity) {
  auto previous = leases_.value(key);
  previous.remove(identity);
  leases_[key] = {identity};
  dropUnleased(previous);
}
void MediaResolver::dropUnleased(const QSet<QString> &identities) {
  // A store entry holds a MediaLease, an open file in the store, so it ends with its last key.
  for (const auto &identity : identities) {
    const auto entry = entries_.constFind(identity);
    if (entry != entries_.cend() && entry->lease && !leased(identity)) { drop(identity); }
  }
}
bool MediaResolver::drop(const QString &identity) {
  const auto entry = entries_.find(identity);
  if (entry == entries_.end()) { return true; }
  const auto path = entry->url.toLocalFile();
  if (entry->owned && !QFile::remove(path) && QFile::exists(path)) { return false; }
  diskBytes_ -= entry->bytes;
  entries_.erase(entry);
  return true;
}
bool MediaResolver::useCached(const QString &key, quint64 serial, const QString &identity) {
  if (!current(key, serial)) { return false; }
  identities_[key] = identity;
  auto entry = entries_.find(identity);
  if (entry == entries_.end()) { return false; }
  entry->used = ++next_;
  const auto url = entry->url;
  lease(key, identity);
  emit resolved(key, url);
  return true;
}
bool MediaResolver::makeRoom(qint64 bytes) {
  while (entries_.size() >= 256 || diskBytes_ + bytes > CacheLimit) {
    auto oldest = entries_.cend();
    for (auto it = entries_.cbegin(); it != entries_.cend(); ++it) {
      if (!leased(it.key()) && (oldest == entries_.cend() || it->used < oldest->used)) { oldest = it; }
    }
    if (oldest == entries_.cend()) { return false; }
    // An entry the cache does not own keeps its file, which is the store's.
    if (!drop(oldest.key())) { return false; }
  }
  return true;
}
void MediaResolver::clear() {
  emit cleared();
  pending_.clear();
  serials_.clear();
  identities_.clear();
  leases_.clear();
  entries_.clear();
  fetches_.clear();
  stores_.clear();
  uploads_.clear();
  uploadFiles_.clear();
  if (cache_.isValid()) {
    for (const auto &name : QDir(cache_.path()).entryList(QDir::Files | QDir::System)) { QFile::remove(cache_.filePath(name)); }
  }
  diskBytes_ = 0;
}
namespace {
// A QImage over the store's pixels, which it keeps alive without a copy.
QImage localImage(const QString &uri) {
  const auto stored = LocalMediaStore::instance().image(uri);
  if (stored.isNull()) { return {}; }
  // native-rules #2: naked new of a shared_ptr box, freed by the naked delete in the cleanup lambda below
  auto *owner = new std::shared_ptr<const std::vector<uint8_t>>(stored.rgba);
  return QImage(stored.rgba->data(), int(stored.width), int(stored.height), int(stored.width) * 4,
                QImage::Format_RGBA8888,
                [](void *data) { delete static_cast<std::shared_ptr<const std::vector<uint8_t>> *>(data); }, owner);
}
}
bool MediaResolver::current(const QString &key, quint64 serial) const { return serials_.value(key) == serial; }
void MediaResolver::resolve(const QString &key, const QVariant &source) {
  cancel(key);
  const auto serial = ++next_;
  serials_[key] = serial;
  auto map = source.toMap();
  if (source.metaType() == QMetaType::fromType<OutputLocator>()) { map = source.value<OutputLocator>().source; }
  if (source.metaType() == QMetaType::fromType<QJsonObject>()) { map = source.value<QJsonObject>().toVariantMap(); } // json-boundary: QVariant media ref bridge
  QString uri = map.isEmpty() && source.metaType() == QMetaType::fromType<QString>()
                    ? source.toString() : map.value("uri").toString();
  QString id = map.value("asset_id").toString().trimmed();
  const auto data = map.isEmpty() ? source : map.value("data");
  if (uri.isEmpty() && id.isEmpty()) {
    if (data.metaType() == QMetaType::fromType<QByteArray>()) {
      if (useCached(key, serial, "bytes:" + QString::fromLatin1(QCryptographicHash::hash(data.toByteArray(), QCryptographicHash::Sha256).toHex()))) { return; }
      store(key, serial, data.toByteArray(), {});
      return;
    }
    if (data.metaType() == QMetaType::fromType<QVariantList>()) {
      const auto values = data.toList();
      if (values.size() > ItemLimit) { emit failed(key, "Media exceeds the 32 MiB preview limit"); return; }
      QByteArray bytes;
      bytes.reserve(values.size());
      for (const auto &value : values) {
        bool ok = false;
        const auto number = value.toInt(&ok);
        if (!ok || number < 0 || number > 255) { emit failed(key, "Invalid media byte array"); return; }
        bytes.append(static_cast<char>(number));
      }
      if (useCached(key, serial, "bytes:" + QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex()))) { return; }
      store(key, serial, bytes, {});
      return;
    }
    if (data.metaType() == QMetaType::fromType<QString>()) {
      uri = data.toString();
      if (!uri.isEmpty() && !uri.contains(':') && !uri.startsWith('/')) { uri.prepend("data:application/octet-stream;base64,"); }
    }
  }
  if (id.isEmpty() && uri.startsWith("asset://")) {
    id = uri.mid(8).section('?', 0, 0).section('#', 0, 0).section('/', -1);
    if (id.contains('.')) { id = id.section('.', 0, -2); }
  }
  if (id.isEmpty() && LocalMediaStore::isLocalMedia(uri)) {
    if (useCached(key, serial, uri)) { return; }
    const auto clip = LocalMediaStore::instance().clip(uri);
    if (!clip.isNull()) {
      store(key, serial, clip.bytes, {}, clip.contentType);
      return;
    }
    const auto image = localImage(uri);
    if (image.isNull()) { emit failed(key, "This run's image is no longer kept"); return; }
    // The cache file only feeds the preview, so it is written for speed: BMP
    // when the image is opaque (Qt's BMP drops alpha), otherwise PNG without
    // compression.
    bool opaque = true;
    for (int y = 0; y < image.height() && opaque; ++y) {
      const auto *line = reinterpret_cast<const uchar *>(image.constScanLine(y));
      for (int x = 0; x < image.width() && opaque; ++x) { opaque = line[x * 4 + 3] == 255; }
    }
    QByteArray bytes;
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::WriteOnly);
    QImageWriter writer(&buffer, opaque ? "BMP" : "PNG");
    writer.setQuality(100);
    if (!writer.write(opaque ? image.convertToFormat(QImage::Format_RGB888) : image)) {
      emit failed(key, "Could not prepare the run's image");
      return;
    }
    // Cached under the URI that useCached recorded, so later resolves reuse it.
    store(key, serial, bytes, opaque ? "bmp" : "png", opaque ? "image/bmp" : "image/png");
    return;
  }
  if (!id.isEmpty()) {
    acquire(key, serial, int(nodetool::MediaRef::Kind::Asset), id);
    return;
  }
  if (uri.startsWith("data:")) {
    const auto comma = uri.indexOf(',');
    if (comma < 0 || uri.size() > ItemLimit * 2 || !uri.left(comma).endsWith(";base64")) { emit failed(key, "Unsupported inline media encoding"); return; }
    const auto decoded = QByteArray::fromBase64Encoding(uri.mid(comma + 1).toLatin1(), QByteArray::AbortOnBase64DecodingErrors);
    if (!decoded) { emit failed(key, "Invalid inline media data"); return; }
    if (useCached(key, serial, "bytes:" + QString::fromLatin1(QCryptographicHash::hash(decoded.decoded, QCryptographicHash::Sha256).toHex()))) { return; }
    store(key, serial, decoded.decoded, {}, uri.mid(5, comma - 5).section(';', 0, 0));
    return;
  }
  auto url = QUrl(uri);
  if (uri.startsWith("package://") || (url.isRelative() && url.path().startsWith("/api/assets/packages/") && !uri.startsWith("//"))) {
    const auto package = uri.startsWith("package://") ? uri.mid(10) : url.path().mid(21);
    acquire(key, serial, int(nodetool::MediaRef::Kind::Package), package);
    return;
  }
  if (url.scheme() == "file") {
    acquire(key, serial, int(nodetool::MediaRef::Kind::File), url.toLocalFile());
    return;
  }
  if (url.isRelative() && url.path() == "/api/files/local" && !uri.startsWith("//")) {
    acquire(key, serial, int(nodetool::MediaRef::Kind::File), QUrlQuery(url).queryItemValue("path", QUrl::FullyDecoded));
    return;
  }
  const auto origin = services_.origin;
  const bool onServer = httpUrl(url) && origin.isValid() && url.scheme() == origin.scheme() && url.host() == origin.host() &&
                        url.port(url.scheme() == "https" ? 443 : 80) == origin.port(origin.scheme() == "https" ? 443 : 80);
  const bool serverPath = (url.isRelative() && url.path().startsWith("/api/") && !uri.startsWith("//")) || onServer;
  if (!serverPath && !(url.isValid() && url.scheme() == "https" && !url.host().isEmpty() && url.userInfo().isEmpty())) {
    emit failed(key, "Unsupported media locator. Use an asset, HTTPS URL, package asset, or server file"); return;
  }
  const auto target = serverPath ? url.toString(QUrl::RemoveScheme | QUrl::RemoveAuthority | QUrl::FullyEncoded) : url.toString(QUrl::FullyEncoded);
  const auto identity = serverPath ? "server:" + target : target;
  if (useCached(key, serial, identity)) { return; }
  fetch({key, serial, target, !serverPath, QFileInfo(url.path()).suffix()});
}
void MediaResolver::acquire(const QString &key, quint64 serial, int kind, const QString &id) {
  const auto refKind = nodetool::MediaRef::Kind(kind);
  const auto prefix = refKind == nodetool::MediaRef::Kind::Asset ? "asset:" : refKind == nodetool::MediaRef::Kind::File ? "file:" : "package:";
  if (useCached(key, serial, prefix + id)) { return; }
  if (!services_.media) { emit failed(key, "Connect to a server to resolve media"); return; }
  // An export acquire downloads the whole item, so the lease completes and the store names its file.
  // Store reads need a Worker thread, which a Lane thread is not, so the job runs on the pool.
  // Dropping the task stops `completion`, which ends the waits.
  nodetool::Completion<Stored> completion;
  auto job = completion.operation();
  const auto work = [media = services_.media, ref = nodetool::MediaRef{refKind, id.toStdString()}](std::stop_token stop) -> nodetool::Result<Stored> {
      auto lease = media->acquire(ref, {nodetool::MediaUse::Export, nodetool::Priority::Interactive}).wait(stop);
      if (!lease) { return lease.error(); }
      if (!lease.value().complete()) {
        auto completed = lease.value().whenComplete().wait(stop);
        if (!completed) { return completed.error(); }
      }
      Stored stored;
      stored.contentType = QString::fromStdString(std::string(lease.value().contentType()));
      stored.path = QString::fromStdString(media->compatibilityPath(lease.value()).string());
      if (stored.path.isEmpty()) {
        if (lease.value().size() > std::uint64_t(ItemLimit)) { return nodetool::Error{nodetool::Errc::Unsupported, "Media exceeds the 32 MiB preview limit", "too-large"}; }
        // The store names no file, so the bytes go to the resolver's cache.
        auto reader = lease.value().openReader();
        if (!reader) { return nodetool::Error{nodetool::Errc::Internal, "media lease has no reader", {}}; }
        stored.bytes.resize(qsizetype(reader->size()));
        std::uint64_t offset = 0;
        while (offset < reader->size()) {
          auto read = reader->read(offset, std::span<std::byte>(reinterpret_cast<std::byte *>(stored.bytes.data()) + offset, reader->size() - offset), stop);
          if (!read) { return read.error(); }
          if (read.value() == 0) { break; }
          offset += read.value();
        }
        stored.bytes.resize(qsizetype(offset));
      }
      stored.lease = std::make_shared<nodetool::MediaLease>(std::move(lease).value());
      return stored;
    };
  pool_->start([completion, work] { completion.complete(work(completion.stopToken())); });
  auto task = std::make_shared<nodetool::Task>();
  stores_.insert(key, task);
  *task = std::move(job).then(receiver_, [self = QPointer(this), key, serial, refKind, id](nodetool::Result<Stored> result) {
    if (!self || !self->current(key, serial)) { return; }
    const auto owner = self.data();
    // Dropping the task destroys this callback, so the result moves out first.
    auto value = std::move(result);
    const auto current = key;
    const auto at = serial;
    owner->stores_.remove(current);
    if (!value && value.error().code == nodetool::Errc::NotGranted && refKind == nodetool::MediaRef::Kind::File) {
      if (owner->services_.origin.isEmpty() && QFileInfo(id).isFile()) {
        // In local/daemon mode, regular local files (e.g. inside a project folder
        // outside dataDir) can be adopted directly without an HTTP /api/files/local route.
        Stored direct;
        direct.path = id;
        owner->adopt(current, at, std::move(direct));
        return;
      }
      if (owner->services_.get) {
        // A file outside the store's media roots is read through the server, as the web does.
        QUrlQuery query;
        query.addQueryItem("path", id);
        owner->fetch({current, at, "/api/files/local?" + query.toString(QUrl::FullyEncoded), false, QFileInfo(id).suffix()});
        return;
      }
    }
    if (!value) {
      emit owner->failed(current, value.error().subject == "too-large" ? QStringLiteral("Media exceeds the 32 MiB preview limit")
        : QStringLiteral("Media request failed (%1)").arg(QString::fromStdString(value.error().message)));
      return;
    }
    owner->adopt(current, at, std::move(value).value());
  });
}
void MediaResolver::adopt(const QString &key, quint64 serial, Stored stored) {
  if (!current(key, serial)) { return; }
  const auto identity = identities_.value(key);
  // Another key resolved the same item first, so its entry serves this key too.
  if (useCached(key, serial, identity)) { return; }
  if (stored.path.isEmpty()) {
    store(key, serial, stored.bytes, {}, stored.contentType);
    if (entries_.contains(identity)) { entries_[identity].lease = std::move(stored.lease); }
    return;
  }
  if (!makeRoom(0)) { emit failed(key, "Preview cache limit reached. Close the workflow to release previews"); return; }
  // AVFoundation, the macOS media backend, identifies a file by its
  // extension, so QML gets a link with one to the store's file.
  QString link = stored.path;
  qint64 spent = 0;
  bool owned = false;
  if (cache_.isValid()) {
    QFile head(stored.path);
    const auto sniff = head.open(QIODevice::ReadOnly) ? head.read(4096) : QByteArray{};
    const auto candidate = cachePath(QFileInfo(stored.path).suffix(), stored.contentType, sniff);
    const auto placed = services_.place ? services_.place(stored.path, candidate) : placeInCache(stored.path, candidate);
    if (placed >= 0) { link = candidate; spent = placed; owned = true; }
  }
  diskBytes_ += spent;
  const auto contentType = stored.contentType.isEmpty() ? QMimeDatabase().mimeTypeForFile(stored.path).name() : stored.contentType;
  entries_.insert(identity, {QUrl::fromLocalFile(link), spent, ++next_, contentType, std::move(stored.lease), owned});
  lease(key, identity);
  emit resolved(key, QUrl::fromLocalFile(link));
}
void MediaResolver::drainFetches() {
  while (fetches_.size() < 4 && !pending_.isEmpty()) {
    const auto request = pending_.dequeue();
    if (current(request.key, request.serial) && !useCached(request.key, request.serial, identities_.value(request.key))) {
      fetch(request);
    }
  }
}
void MediaResolver::fetch(const PendingFetch &request) {
  const auto key = request.key;
  const auto serial = request.serial;
  if (!current(key, serial)) { return; }
  if (fetches_.size() >= 4) {
    if (pending_.size() >= 256) { emit failed(key, "Too many pending media previews. Close another gallery and retry"); return; }
    pending_.enqueue(request);
    return;
  }
  if ((request.external && !services_.fetchExternal) || (!request.external && !services_.get)) {
    emit failed(key, "Connect to a server to resolve media"); return;
  }
  auto op = request.external ? services_.fetchExternal(request.target, ItemLimit) : services_.get(request.target);
  auto task = std::make_shared<nodetool::Task>();
  fetches_.insert(key, task);
  *task = std::move(op).then(receiver_, [self = QPointer(this), key, serial, suffix = request.suffix](nodetool::Result<QByteArray> body) {
    if (!self || !self->current(key, serial)) { return; }
    const auto owner = self.data();
    // Dropping the task destroys this callback, so its captures move out first.
    auto value = std::move(body);
    const auto current = key;
    const auto at = serial;
    const auto extension = suffix;
    owner->fetches_.remove(current);
    QTimer::singleShot(0, owner, [owner] { owner->drainFetches(); });
    if (!value) { emit owner->failed(current, QStringLiteral("Media request failed (%1)").arg(QString::fromStdString(value.error().message))); return; }
    if (value.value().size() > ItemLimit) { emit owner->failed(current, "Media exceeds the 32 MiB preview limit"); return; }
    owner->store(current, at, value.value(), extension);
  });
}
QString MediaResolver::suggestedFilename(const QString &key, const QString &requested, const QString &kind) const {
  // The name is a suggestion inside the user's chosen directory, never a path.
  auto name = QFileInfo(QString(requested).replace('\\', '/')).fileName().trimmed();
  if (!name.isEmpty() && !QFileInfo(name).suffix().isEmpty()) { return name; }
  const auto identity = identities_.value(key);
  const auto entry = entries_.constFind(identity);
  QString extension;
  if (entry != entries_.cend() && leases_.value(key).contains(identity)) {
    const auto mime = entry->contentType.section(';', 0, 0).trimmed().toLower();
    static const QHash<QString, QString> audioExtensions{
      {"audio/mp3", "mp3"}, {"audio/mpeg", "mp3"}, {"audio/mpeg3", "mp3"},
      {"audio/wav", "wav"}, {"audio/wave", "wav"}, {"audio/x-wav", "wav"}, {"audio/vnd.wave", "wav"},
      {"audio/ogg", "ogg"}, {"audio/vorbis", "ogg"}, {"audio/opus", "opus"},
      {"audio/webm", "webm"}, {"audio/flac", "flac"}, {"audio/x-flac", "flac"},
      {"audio/aac", "aac"}, {"audio/aacp", "aac"}, {"audio/mp4", "m4a"}, {"audio/x-m4a", "m4a"},
      {"audio/aiff", "aiff"}, {"audio/x-aiff", "aiff"}, {"audio/basic", "au"}, {"audio/x-ms-wma", "wma"}
    };
    extension = LocalMediaStore::isLocalMedia(identity) && entry->contentType.startsWith("image/") ? QStringLiteral("png") : audioExtensions.value(mime);
    if (extension.isEmpty() && mime.startsWith("audio/")) {
      extension = mime.mid(6);
      if (extension.startsWith("x-")) { extension.remove(0, 2); }
      extension = extension.section('+', 0, 0);
      if (!extension.contains(QRegularExpression("^[a-z0-9]{1,8}$"))) { extension.clear(); }
    }
    if (extension.isEmpty() && (mime.startsWith("video/") || mime.startsWith("image/"))) {
      extension = QMimeDatabase().mimeTypeForName(mime).preferredSuffix();
    }
    if (extension.isEmpty()) {
      static const QHash<QString, QString> extraExtensions{
        {"model/gltf-binary", "glb"}, {"model/gltf+json", "gltf"}, {"model/obj", "obj"},
        {"application/pdf", "pdf"}, {"text/markdown", "md"}, {"text/plain", "txt"},
        {"text/html", "html"}, {"application/json", "json"}
      };
      extension = extraExtensions.value(mime);
    }
    if (extension.isEmpty()) { extension = QFileInfo(entry->url.path()).suffix(); }
  }
  if (name.isEmpty()) {
    name = kind == "audio" ? "audio" : kind == "video" ? "video" : kind == "model_3d" ? "model" : kind == "document" ? "document" : "image";
  }
  return extension.isEmpty() ? name : name + '.' + extension;
}
QByteArray MediaResolver::savedLocalImage(const QString &identity) const {
  if (!LocalMediaStore::isLocalMedia(identity)) { return {}; }
  auto image = localImage(identity);
  if (image.isNull()) {
    const auto entry = entries_.constFind(identity);
    if (entry != entries_.cend()) { image.load(entry->url.toLocalFile()); }
  }
  QByteArray bytes;
  QBuffer buffer(&bytes);
  buffer.open(QIODevice::WriteOnly);
  return !image.isNull() && image.save(&buffer, "PNG") ? bytes : QByteArray{};
}
bool MediaResolver::saveResolved(const QString &key, const QUrl &destination) {
  const auto identity = identities_.value(key);
  const auto entry = entries_.constFind(identity);
  if (!serials_.contains(key) || entry == entries_.cend() || !leases_.value(key).contains(identity) || !destination.isLocalFile()) {
    emit saveFailed(key, "The media preview is no longer available"); return false;
  }
  QSaveFile output(destination.toLocalFile());
  if (LocalMediaStore::isLocalMedia(identity) && entry->contentType.startsWith("image/")) {
    const auto png = savedLocalImage(identity);
    if (png.isEmpty() || !output.open(QIODevice::WriteOnly) || output.write(png) != png.size() || !output.commit()) {
      emit saveFailed(key, "Could not save media to the selected file"); return false;
    }
    emit saved(key, destination);
    return true;
  }
  QFile source(entry->url.toLocalFile());
  if (!source.open(QIODevice::ReadOnly) || !output.open(QIODevice::WriteOnly)) {
    emit saveFailed(key, "Could not save media to the selected file"); return false;
  }
  while (!source.atEnd()) {
    const auto bytes = source.read(64 * 1024);
    if (bytes.isEmpty() || output.write(bytes) != bytes.size()) {
      output.cancelWriting(); emit saveFailed(key, "Could not save media to the selected file"); return false;
    }
  }
  if (!output.commit()) { emit saveFailed(key, "Could not save media to the selected file"); return false; }
  emit saved(key, destination);
  return true;
}
QByteArray MediaResolver::resolvedBytes(const QString &key) const {
  const auto identity = identities_.value(key);
  const auto entry = entries_.constFind(identity);
  if (!serials_.contains(key) || entry == entries_.cend() || !leases_.value(key).contains(identity)) { return {}; }
  QFile file(entry->url.toLocalFile());
  return file.open(QIODevice::ReadOnly) ? file.read(ItemLimit) : QByteArray{};
}
// Web: ContentCardBody.tsx handleAddToAssets -> AssetStore.createAsset -> uploadAsset. The
// multipart "json" part carries {content_type, name} and the server files the asset under the
// account's own folder, so no parent_id is sent.
bool MediaResolver::saveToAssets(const QString &key, const QString &requested, const QString &kind) {
  const auto identity = identities_.value(key);
  const auto entry = entries_.constFind(identity);
  if (!serials_.contains(key) || entry == entries_.cend() || !leases_.value(key).contains(identity)) {
    emit assetSaveFailed(key, "The media preview is no longer available"); return false;
  }
  if (!services_.upload) { emit assetSaveFailed(key, "Connect to a server to save assets"); return false; }
  if (uploads_.contains(key)) { emit assetSaveFailed(key, "This media is already being saved"); return false; }
  auto mime = entry->contentType.section(';', 0, 0).trimmed();
  QString file = entry->url.toLocalFile();
  bool temporary = false;
  if (LocalMediaStore::isLocalMedia(identity) && entry->contentType.startsWith("image/")) {
    const auto png = savedLocalImage(identity);
    file = cachePath("png", {}, {});
    QSaveFile output(file);
    if (png.isEmpty() || !output.open(QIODevice::WriteOnly) || output.write(png) != png.size() || !output.commit()) {
      emit assetSaveFailed(key, "Could not read the cached media"); return false;
    }
    temporary = true;
    mime = QStringLiteral("image/png");
  }
  if (QFileInfo(file).size() == 0) { emit assetSaveFailed(key, "Could not read the cached media"); return false; }
  const auto serial = serials_.value(key);
  return postAsset(key, file, temporary, suggestedFilename(key, requested, kind), mime,
    [self = QPointer(this), key, serial] { return self && self->current(key, serial); });
}
bool MediaResolver::saveText(const QString &key, const QString &text, const QUrl &destination) {
  QSaveFile output(destination.toLocalFile());
  const auto bytes = text.toUtf8();
  if (!destination.isLocalFile() || !output.open(QIODevice::WriteOnly) || output.write(bytes) != bytes.size() || !output.commit()) {
    emit saveFailed(key, "Could not save the output to the selected file"); return false;
  }
  emit saved(key, destination);
  return true;
}
bool MediaResolver::saveTextToAssets(const QString &key, const QString &text, const QString &name, const QString &contentType) {
  if (!services_.upload) { emit assetSaveFailed(key, "Connect to a server to save assets"); return false; }
  if (uploads_.contains(key)) { emit assetSaveFailed(key, "This output is already being saved"); return false; }
  if (text.isEmpty()) { emit assetSaveFailed(key, "The output is empty"); return false; }
  const auto file = cachePath("txt", {}, {});
  QSaveFile output(file);
  const auto bytes = text.toUtf8();
  if (!output.open(QIODevice::WriteOnly) || output.write(bytes) != bytes.size() || !output.commit()) {
    emit assetSaveFailed(key, "Could not prepare the output for upload"); return false;
  }
  return postAsset(key, file, true, name, contentType, [] { return true; });
}
bool MediaResolver::postAsset(const QString &key, const QString &filePath, bool temporary, const QString &name,
    const QString &mime, std::function<bool()> live) {
  const auto type = mime.isEmpty() ? QStringLiteral("application/octet-stream") : mime;
  auto task = std::make_shared<nodetool::Task>();
  uploads_.insert(key, task);
  if (temporary) { uploadFiles_.insert(key, filePath); }
  *task = services_.upload("/api/assets", filePath, QJsonObject{{"name", name}, {"content_type", type}}) // json-boundary: asset upload metadata
    .then(receiver_, [self = QPointer(this), key, task = std::weak_ptr<nodetool::Task>(task), filePath, temporary, live = std::move(live)](nodetool::Result<QByteArray> reply) {
      if (temporary) { QFile::remove(filePath); }
      if (!self) { return; }
      const auto owner = self.data();
      // Dropping the task destroys this callback, so its captures move out first.
      const auto current = key;
      const auto alive = live;
      const auto value = std::move(reply);
      if (owner->uploads_.value(current) == task.lock()) { owner->uploads_.remove(current); owner->uploadFiles_.remove(current); }
      if (!alive()) { return; }
      const auto id = value ? QJsonDocument::fromJson(value.value()).object().value("id").toString() : QString{}; // json-boundary: upload response decode
      if (id.isEmpty()) {
        emit owner->assetSaveFailed(current, QStringLiteral("Could not save to assets (%1)").arg(value ? QStringLiteral("no asset id") : QString::fromStdString(value.error().message)));
        return;
      }
      emit owner->assetSaved(current, id);
    });
  return true;
}
QString MediaResolver::cachePath(const QString &suffix, const QString &contentType, const QByteArray &bytes) const {
  const QRegularExpression plainSuffix("^[a-zA-Z0-9]{1,8}$");
  auto fileSuffix = suffix;
  if (!fileSuffix.contains(plainSuffix)) {
    // AVFoundation, the macOS media backend, identifies a file by its
    // extension. A data URI or an extensionless URL gets one from its type.
    QMimeDatabase types;
    auto type = types.mimeTypeForName(contentType.section(';', 0, 0).trimmed());
    if (!type.isValid() || type.isDefault()) { type = types.mimeTypeForData(bytes); }
    fileSuffix = type.preferredSuffix();
  }
  const auto extension = fileSuffix.contains(plainSuffix) ? "." + fileSuffix : QString{};
  return cache_.filePath(QUuid::createUuid().toString(QUuid::Id128) + extension);
}
void MediaResolver::store(const QString &key, quint64 serial, const QByteArray &bytes, const QString &suffix, const QString &contentType) {
  if (!current(key, serial)) { return; }
  const auto knownIdentity = identities_.value(key);
  if (entries_.contains(knownIdentity) && useCached(key, serial, knownIdentity)) { return; }
  if (bytes.isEmpty()) { emit failed(key, "Media response was empty"); return; }
  if ((bytes.size() > ItemLimit && LocalMediaStore::instance().clip(knownIdentity).isNull()) || !cache_.isValid() || !makeRoom(bytes.size())) {
    emit failed(key, "Preview cache limit reached. Close the workflow to release previews"); return;
  }
  const auto path = cachePath(suffix, contentType, bytes);
  QFile file(path);
  if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size()) { file.remove(); emit failed(key, "Could not cache media preview"); return; }
  file.close();
  diskBytes_ += bytes.size();
  const auto identity = identities_.value(key);
  entries_.insert(identity, {QUrl::fromLocalFile(path), bytes.size(), ++next_, contentType.isEmpty() ? QMimeDatabase().mimeTypeForData(bytes).name() : contentType, {}});
  lease(key, identity);
  emit resolved(key, QUrl::fromLocalFile(path));
}
}
