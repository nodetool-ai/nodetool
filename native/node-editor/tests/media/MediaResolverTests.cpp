#include "../../src/media/MediaResolver.h"
#include "../host/TestEditorHost.h"
#include "../support/FakeMediaStore.h"
#include <nodetool/media/local.h>
#include <cstring>
#include <QtTest>
#include <QTcpServer>
#include <QTcpSocket>
#include <QSignalSpy>
#include <QFile>
#include <QTemporaryDir>
using namespace nodetool::node_editor;
namespace {
std::shared_ptr<EditorHost> host(const QUrl &base, const QString &token) { return testhost::openHost(base, token); }
using testmedia::FakeMedia;
}
class Tests : public QObject {
 Q_OBJECT
private slots:
 void authenticatedTextRetryAndScope() {
  QTcpServer server; QVERIFY(server.listen(QHostAddress::LocalHost));
  // Shared between the test scope and the nested socket readyRead handler.
  auto attempts = std::make_shared<int>(0);
  connect(&server, &QTcpServer::newConnection, &server, [serverPtr = &server, attempts] {
   auto socket = serverPtr->nextPendingConnection();
   connect(socket, &QTcpSocket::readyRead, socket, [attempts, socket] {
    const auto request = socket->readAll();
    QVERIFY(request.toLower().contains("authorization: bearer text-account"));
    if (++(*attempts) == 1) { socket->write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
    else { socket->write("HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\n# Saved text"); }
    socket->disconnectFromHost();
   });
   connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
  });
  MediaResolver resolver;
  const QUrl base(QString("http://127.0.0.1:%1").arg(server.serverPort()));
  const auto first = host(base, "text-account"); QVERIFY(first);
  resolver.setHost(first);
  QSignalSpy failed(&resolver, &MediaResolver::failed), loaded(&resolver, &MediaResolver::resolved);
  resolver.resolve("text", base.resolved(QUrl("/text")).toString());
  QTRY_COMPARE(failed.size(), 1);
  QCOMPARE(resolver.resolvedText("text"), QString());
  resolver.resolve("text", base.resolved(QUrl("/text")).toString());
  QTRY_COMPARE(loaded.size(), 1);
  QCOMPARE(resolver.resolvedText("text"), QString("# Saved text"));
  const auto second = host(base, "other-account"); QVERIFY(second);
  resolver.setHost(second);
  QCOMPARE(resolver.resolvedText("text"), QString());
 }
 void visibleGridDownloadsQueueWithoutDroppingRequests() {
  QTcpServer server;
  QVERIFY(server.listen(QHostAddress::LocalHost));
  QHash<QString, QPointer<QTcpSocket>> requests;
  connect(&server, &QTcpServer::newConnection, this, [&] {
    auto socket = server.nextPendingConnection();
    connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
      const auto bytes = socket->readAll();
      const auto path = QString::fromLatin1(bytes.split(' ').value(1));
      requests[path] = socket;
    });
    connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
  });
  MediaResolver resolver;
  QSignalSpy failed(&resolver, &MediaResolver::failed), loaded(&resolver, &MediaResolver::resolved);
  const QUrl base(QString("http://127.0.0.1:%1").arg(server.serverPort()));
  const auto session = host(base, {}); QVERIFY(session);
  resolver.setHost(session);
  for (int i = 0; i < 12; ++i) { resolver.resolve(QString::number(i), base.resolved(QUrl('/' + QString::number(i))).toString()); }
  QCOMPARE(failed.size(), 0);
  QTRY_COMPARE(requests.size(), 4);
  resolver.cancel("5");
  resolver.cancel("0");
  QTRY_VERIFY(requests.contains("/4"));
  QSet<QString> replied;
  QTRY_VERIFY(([&] {
    for (auto it = requests.cbegin(); it != requests.cend(); ++it) {
      if (it.key() == "/0" || replied.contains(it.key()) || !it.value()) { continue; }
      replied.insert(it.key());
      it.value()->write("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nimage");
      it.value()->disconnectFromHost();
    }
    return loaded.size() == 10;
  })());
  QVERIFY(!requests.contains("/5"));
  QCOMPARE(failed.size(), 0);
 }
 void queuedScopeResetCapacityAndKeyReuse() {
  QTcpServer server; QVERIFY(server.listen(QHostAddress::LocalHost));
  QHash<QString, QPointer<QTcpSocket>> requests;
  QHash<QString, QByteArray> headers;
  connect(&server, &QTcpServer::newConnection, this, [&] {
    auto socket = server.nextPendingConnection();
    connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
      const auto bytes = socket->property("request").toByteArray() + socket->readAll();
      socket->setProperty("request", bytes);
      if (!bytes.contains("\r\n\r\n")) { return; }
      const auto path = QString::fromLatin1(bytes.split(' ').value(1));
      requests[path] = socket; headers[path] = bytes;
    });
    connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
  });
  MediaResolver resolver;
  const QUrl base(QString("http://127.0.0.1:%1").arg(server.serverPort()));
  auto session = host(base, "account-one"); QVERIFY(session);
  resolver.setHost(session);
  QSignalSpy failed(&resolver, &MediaResolver::failed), loaded(&resolver, &MediaResolver::resolved);
  for (int i = 0; i < 300; ++i) { resolver.resolve(QString::number(i), base.resolved(QUrl('/' + QString::number(i))).toString()); }
  QCOMPARE(failed.size(), 40);
  QVERIFY(failed.first()[1].toString().contains("pending"));
  QTRY_COMPARE(requests.size(), 4);
  for (const auto &bytes : headers) { QVERIFY(bytes.toLower().contains("authorization: bearer account-one")); }
  session = host(base, "account-two"); QVERIFY(session);
  resolver.setHost(session);
  resolver.resolve("0", base.resolved(QUrl("/fresh")).toString());
  QTRY_VERIFY(requests.contains("/fresh"));
  QVERIFY(headers["/fresh"].toLower().contains("authorization: bearer account-two"));
  requests["/fresh"]->write("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nfresh");
  requests["/fresh"]->disconnectFromHost();
  QTRY_COMPARE(loaded.size(), 1);
  QCOMPARE(loaded[0][0].toString(), QString("0"));
  QFile file(loaded[0][1].toUrl().toLocalFile()); QVERIFY(file.open(QIODevice::ReadOnly));
  QCOMPARE(file.readAll(), QByteArray("fresh"));
  QCOMPARE(requests.size(), 5);
  QCOMPARE(failed.size(), 40);
 }
 void saveResolvedBytesAndNames() {
  MediaResolver resolver;
  QTemporaryDir directory;
  QVERIFY(directory.isValid());
  const auto destination = QUrl::fromLocalFile(directory.filePath("download.wav"));
  resolver.resolve("audio", "data:audio/x-wav;base64,c291bmQ=");
  QCOMPARE(resolver.suggestedFilename("audio", "", "audio"), QString("audio.wav"));
  QCOMPARE(resolver.suggestedFilename("audio", "Room tone", "audio"), QString("Room tone.wav"));
  QCOMPARE(resolver.suggestedFilename("audio", "Take.flac", "audio"), QString("Take.flac"));
  QCOMPARE(resolver.suggestedFilename("audio", "../folder\\Room tone", "audio"), QString("Room tone.wav"));
  QVERIFY(resolver.saveResolved("audio", destination));
  QFile saved(destination.toLocalFile());
  QVERIFY(saved.open(QIODevice::ReadOnly));
  QCOMPARE(saved.readAll(), QByteArray("sound"));
  saved.close();
  resolver.release("audio");
  QVERIFY(!resolver.saveResolved("audio", destination));
  resolver.resolve("audio", "data:audio/flac;base64,bmV3");
  QCOMPARE(resolver.suggestedFilename("audio", "", "audio"), QString("audio.flac"));
  QVERIFY(resolver.saveResolved("audio", destination));
  QVERIFY(saved.open(QIODevice::ReadOnly));
  QCOMPARE(saved.readAll(), QByteArray("new"));
  saved.close();
  QVERIFY(!resolver.saveResolved("audio", QUrl("https://example.com/write")));
  resolver.clear();
  QVERIFY(!resolver.saveResolved("audio", destination));
  QVERIFY(saved.open(QIODevice::ReadOnly));
  QCOMPARE(saved.readAll(), QByteArray("new"));
 }

 // The web's "Save to assets" (ContentCardBody.tsx VideoPreview.handleAddToAssets ->
 // AssetStore.createAsset -> uploadAsset) POSTs multipart to /api/assets with a "json"
 // part {content_type, name} and the file bytes, carrying the account's bearer token.
 void saveToAssetsPostsMultipartLikeTheWeb() {
  QTcpServer server; QVERIFY(server.listen(QHostAddress::LocalHost));
  QByteArray request; QPointer<QTcpSocket> client; int status = 200; QByteArray reply = R"({"id":"0123456789abcdef0123456789abcdef","content_type":"video/mp4"})";
  connect(&server, &QTcpServer::newConnection, this, [&] {
   auto socket = server.nextPendingConnection(); client = socket;
   connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
    request += socket->readAll();
    const auto split = request.indexOf("\r\n\r\n");
    if (split < 0) { return; }
    const auto header = request.left(split);
    const auto at = header.toLower().indexOf("content-length:");
    if (at < 0 || request.size() - split - 4 < header.mid(at + 15).split('\r').first().trimmed().toInt()) { return; }
    socket->write("HTTP/1.1 " + QByteArray::number(status) + " Result\r\nContent-Type: application/json\r\nContent-Length: " + QByteArray::number(reply.size()) + "\r\nConnection: close\r\n\r\n" + reply);
    socket->disconnectFromHost();
   });
   connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
  });
  MediaResolver resolver;
  const QUrl base(QString("http://127.0.0.1:%1").arg(server.serverPort()));
  const auto session = host(base, "assets-account"); QVERIFY(session);
  resolver.setHost(session);
  QSignalSpy savedAsset(&resolver, &MediaResolver::assetSaved), failedAsset(&resolver, &MediaResolver::assetSaveFailed);
  QVERIFY(!resolver.saveToAssets("clip", "Take one", "video"));
  QCOMPARE(failedAsset.size(), 1);
  failedAsset.clear();
  resolver.resolve("clip", "data:video/mp4;base64,bW92aWU=");
  QVERIFY(resolver.saveToAssets("clip", "Take one", "video"));
  QTRY_COMPARE(savedAsset.size(), 1);
  QCOMPARE(savedAsset[0][0].toString(), QString("clip"));
  QCOMPARE(savedAsset[0][1].toString(), QString("0123456789abcdef0123456789abcdef"));
  QVERIFY(request.startsWith("POST /api/assets"));
  QVERIFY(request.toLower().contains("authorization: bearer assets-account"));
  QVERIFY(request.toLower().contains("content-type: multipart/form-data"));
  QVERIFY(request.contains("name=\"json\""));
  QVERIFY(request.contains("\"content_type\":\"video/mp4\""));
  QVERIFY(request.contains("\"name\":\"Take one.mp4\""));
  QVERIFY(!request.contains("parent_id"));
  QVERIFY(request.contains("name=\"file\""));
  QVERIFY(request.contains("movie"));
  QCOMPARE(failedAsset.size(), 0);
  // A server refusal reports once, keeps the preview, and allows a retry.
  request.clear(); status = 400; reply = "{}";
  QVERIFY(resolver.saveToAssets("clip", "Take one", "video"));
  QTRY_COMPARE(failedAsset.size(), 1);
  QVERIFY(failedAsset[0][1].toString().contains("Could not save to assets"));
  QCOMPARE(savedAsset.size(), 1);
  request.clear(); status = 200; reply = R"({"name":"no id"})";
  QVERIFY(resolver.saveToAssets("clip", "Take one", "video"));
  QTRY_COMPARE(failedAsset.size(), 2);
  // Releasing or cancelling the key drops a pending upload without a late signal.
  request.clear(); reply = R"({"id":"ffffffffffffffffffffffffffffffff"})";
  QVERIFY(resolver.saveToAssets("clip", "Take one", "video"));
  resolver.cancel("clip");
  QTest::qWait(150);
  QCOMPARE(savedAsset.size(), 1); QCOMPARE(failedAsset.size(), 2);
  QVERIFY(!resolver.saveToAssets("clip", "Take one", "video"));
 }
 void resolvedBytesFollowTheLease() {
  MediaResolver resolver;
  resolver.resolve("img", "data:image/png;base64,aGVsbG8=");
  QCOMPARE(resolver.resolvedBytes("img"), QByteArray("hello"));
  QCOMPARE(resolver.resolvedBytes("missing"), QByteArray());
  resolver.release("img");
  QCOMPARE(resolver.resolvedBytes("img"), QByteArray());
 }
 void inlineAndReject() {
  MediaResolver resolver;
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  resolver.resolve("inline", "data:image/png;base64,aGVsbG8=");
  QCOMPARE(loaded.size(), 1);
  QFile file(loaded[0][1].toUrl().toLocalFile());
  QVERIFY(file.open(QIODevice::ReadOnly));
  QCOMPARE(file.readAll(), QByteArray("hello"));
  const auto path = file.fileName(); file.close();
  resolver.resolve("bad", "s3://private/file");
  QCOMPARE(failed.size(), 1);
  resolver.resolve("bytes", QVariantMap{{"type", "audio"}, {"data", QByteArray("sound")}});
  QCOMPARE(loaded.size(), 2);
  resolver.resolve("encoded", QVariantMap{{"type", "image"}, {"data", "aGVsbG8="}});
  QCOMPARE(loaded.size(), 3);
  resolver.resolve("array", QVariantMap{{"type", "video"}, {"data", QVariantList{1, 2, 3}}});
  QCOMPARE(loaded.size(), 4);
  resolver.clear();
  QVERIFY(!QFile::exists(path));
 }
 void leasedCacheAndLongSession() {
  MediaResolver resolver;
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  resolver.resolve("playing", "data:audio/wav;base64,cGxheWluZw==");
  const auto playing = loaded.takeFirst()[1].toUrl();
  resolver.resolve("same", "data:audio/wav;base64,cGxheWluZw==");
  QCOMPARE(loaded.takeFirst()[1].toUrl(), playing);
  resolver.release("same");
  QUrl oldest;
  for (int frame = 0; frame < 400; ++frame) {
   resolver.cancel("frame");
   resolver.release("frame");
   resolver.resolve("frame", QVariantMap{{"data", QByteArray::number(frame)}});
   QCOMPARE(loaded.size(), 1);
   const auto url = loaded.takeFirst()[1].toUrl();
   if (frame == 0) { oldest = url; }
  }
  QCOMPARE(failed.size(), 0);
  QVERIFY(QFile::exists(playing.toLocalFile()));
  QVERIFY(!QFile::exists(oldest.toLocalFile()));
 }
 void redirectAndOffServerHttpFail() {
  QTcpServer origin, external;
  QVERIFY(origin.listen(QHostAddress::LocalHost));
  QVERIFY(external.listen(QHostAddress::LocalHost));
  QByteArray externalRequest;
  connect(&external, &QTcpServer::newConnection, this, [&] {
   auto *socket = external.nextPendingConnection();
   connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
    externalRequest = socket->readAll();
    socket->write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
    socket->disconnectFromHost();
   });
   connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
  });
  connect(&origin, &QTcpServer::newConnection, this, [&] {
   auto *socket = origin.nextPendingConnection();
   connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
    const auto request = socket->readAll();
    if (request.contains("/error")) {
     socket->write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    } else {
     socket->write("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:" + QByteArray::number(external.serverPort()) + "/bytes\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }
    socket->disconnectFromHost();
   });
   connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
  });
  MediaResolver resolver;
  const QUrl base(QString("http://127.0.0.1:%1").arg(origin.serverPort()));
  const auto session = host(base, "secret"); QVERIFY(session);
  resolver.setHost(session);
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  // A server path goes through the session, which follows no redirect off the server.
  resolver.resolve("redirect", base.resolved(QUrl("/redirect")).toString());
  QTRY_COMPARE(failed.size(), 1);
  QTest::qWait(50);
  QVERIFY(externalRequest.isEmpty());
  QCOMPARE(loaded.size(), 0);
  resolver.resolve("error", base.resolved(QUrl("/error")).toString());
  QTRY_COMPARE(failed.size(), 2);
  // An http:// URL off the server is refused before any request.
  resolver.resolve("plain", QString("http://127.0.0.1:%1/bytes").arg(external.serverPort()));
  QCOMPARE(failed.size(), 3);
 }
 // Asset, package and file refs resolve through the MediaStore, and a second
 // resolve reuses the leased entry without a lookup.
 void storeRefsResolveThroughTheMediaStore() {
  FakeMedia media;
  media.put({nodetool::MediaRef::Kind::Asset, "0123456789ab"}, "image-bytes", "image/png");
  media.put({nodetool::MediaRef::Kind::Package, "pack/icon.png"}, "package-bytes", "image/png");
  MediaResolver resolver;
  resolver.setServices({media.store, {}, {}, {}, {}});
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  resolver.resolve("asset", QVariantMap{{"type", "image"}, {"asset_id", "0123456789ab"}});
  QTRY_COMPARE(loaded.size(), 1);
  const auto firstUrl = loaded[0][1].toUrl();
  QVERIFY(firstUrl.toLocalFile().endsWith(".png"));
  const auto lookups = media.link->lookups();
  resolver.resolve("other", QVariantMap{{"uri", "asset://0123456789ab.png"}});
  QCOMPARE(loaded.size(), 2);
  QCOMPARE(loaded[1][1].toUrl(), firstUrl);
  QCOMPARE(media.link->lookups(), lookups);
  QCOMPARE(resolver.resolvedBytes("asset"), QByteArray("image-bytes"));
  QTemporaryDir downloads;
  QVERIFY(downloads.isValid());
  const auto destination = QUrl::fromLocalFile(downloads.filePath("asset.png"));
  QVERIFY(resolver.saveResolved("asset", destination));
  QFile downloaded(destination.toLocalFile());
  QVERIFY(downloaded.open(QIODevice::ReadOnly));
  QCOMPARE(downloaded.readAll(), QByteArray("image-bytes"));
  resolver.resolve("package", "package://pack/icon.png");
  QTRY_COMPARE(loaded.size(), 3);
  QCOMPARE(resolver.resolvedBytes("package"), QByteArray("package-bytes"));
  // A missing asset fails, and a stale reply after a newer resolve changes nothing.
  resolver.resolve("missing", QVariantMap{{"asset_id", "ffffffffffff"}});
  QTRY_COMPARE(failed.size(), 1);
  resolver.resolve("changing", QVariantMap{{"asset_id", "0123456789ab"}});
  resolver.resolve("changing", "data:image/png;base64,bmV3");
  QTest::qWait(50);
  QCOMPARE(resolver.resolvedBytes("changing"), QByteArray("new"));
  // Without a store, a ref fails at once.
  resolver.setServices({});
  resolver.resolve("asset", QVariantMap{{"asset_id", "0123456789ab"}});
  QCOMPARE(failed.size(), 2);
  QVERIFY(failed.last()[1].toString().contains("Connect to a server"));
 }
 // The store's file reaches QML as a link with an extension, and the entry's
 // lease keeps the file until clear() drops the entry.
 void storeFileReachesQmlThroughALink() {
  QTemporaryDir root;
  QVERIFY(root.isValid());
  const auto path = root.filePath("clip");
  { QFile file(path); QVERIFY(file.open(QIODevice::WriteOnly)); file.write("movie"); }
  auto local = nodetool::media::local::open({}, [&] { nodetool::MediaGrants g; g.mediaRoots = {root.path().toStdString()}; return g; }());
  QVERIFY(local);
  std::shared_ptr<nodetool::MediaStore> store = std::move(local).value();
  MediaResolver resolver;
  resolver.setServices({store, {}, {}, {}, {}});
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  resolver.resolve("clip", QUrl::fromLocalFile(path).toString());
  QTRY_COMPARE(loaded.size() + failed.size(), 1);
  QCOMPARE(failed.size(), 0);
  const QFileInfo link(loaded[0][1].toUrl().toLocalFile());
  QVERIFY(link.isSymLink());
  QCOMPARE(QFileInfo(link.symLinkTarget()).canonicalFilePath(), QFileInfo(path).canonicalFilePath());
  QCOMPARE(resolver.resolvedBytes("clip"), QByteArray("movie"));
  resolver.clear();
  QVERIFY(!QFileInfo(link.filePath()).isSymLink());
  QVERIFY(QFile::exists(path));
  (void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
 }
 // Without a link, the entry names the store's own file, which eviction keeps.
 void evictionKeepsTheStoreFileWithoutALink() {
  QTemporaryDir root;
  QVERIFY(root.isValid());
  const auto path = root.filePath("photo.png");
  { QFile file(path); QVERIFY(file.open(QIODevice::WriteOnly)); file.write("user-photo"); }
  auto local = nodetool::media::local::open({}, [&] { nodetool::MediaGrants g; g.mediaRoots = {root.path().toStdString()}; return g; }());
  QVERIFY(local);
  std::shared_ptr<nodetool::MediaStore> store = std::move(local).value();
  MediaResolver resolver;
  MediaResolver::Services services{store, {}, {}, {}, {}};
  services.place = [](const QString &, const QString &) -> qint64 { return -1; };
  resolver.setServices(services);
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  resolver.resolve("photo", QUrl::fromLocalFile(path).toString());
  QTRY_COMPARE(loaded.size() + failed.size(), 1);
  QCOMPARE(failed.size(), 0);
  // A second key resolves the same file while it is leased, then both release.
  resolver.resolve("other", QUrl::fromLocalFile(path).toString());
  QCOMPARE(loaded.size(), 2);
  resolver.release("photo");
  resolver.release("other");
  for (int frame = 0; frame < 300; ++frame) {
   resolver.resolve("frame", QVariantMap{{"data", QByteArray::number(frame)}});
  }
  QCOMPARE(failed.size(), 0);
  QVERIFY(QFile::exists(path));
  resolver.clear();
  QVERIFY(QFile::exists(path));
  (void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
 }
 // A store entry ends with its last key: a release or a resolve of another item
 // removes the link, and two keys on one item share one link.
 void storeEntriesEndWithTheirLastKey() {
  QTemporaryDir root;
  QVERIFY(root.isValid());
  const auto first = root.filePath("a.wav"), second = root.filePath("b.wav");
  for (const auto &path : {first, second}) { QFile file(path); QVERIFY(file.open(QIODevice::WriteOnly)); file.write("audio"); }
  auto local = nodetool::media::local::open({}, [&] { nodetool::MediaGrants g; g.mediaRoots = {root.path().toStdString()}; return g; }());
  QVERIFY(local);
  std::shared_ptr<nodetool::MediaStore> store = std::move(local).value();
  MediaResolver resolver;
  resolver.setServices({store, {}, {}, {}, {}});
  QSignalSpy loaded(&resolver, &MediaResolver::resolved), failed(&resolver, &MediaResolver::failed);
  // Two keys acquire the same file at once and get one link.
  resolver.resolve("left", QUrl::fromLocalFile(first).toString());
  resolver.resolve("right", QUrl::fromLocalFile(first).toString());
  QTRY_COMPARE(loaded.size() + failed.size(), 2);
  QCOMPARE(failed.size(), 0);
  const auto link = loaded[0][1].toUrl().toLocalFile();
  QCOMPARE(loaded[1][1].toUrl().toLocalFile(), link);
  QCOMPARE(QDir(QFileInfo(link).path()).entryList(QDir::Files | QDir::System).size(), 1);
  resolver.release("left");
  QVERIFY(QFileInfo(link).isSymLink());
  // Resolving another item on the same key drops the first item's link.
  resolver.resolve("right", QUrl::fromLocalFile(second).toString());
  QTRY_COMPARE(loaded.size(), 3);
  QVERIFY(!QFileInfo(link).isSymLink());
  const auto next = loaded[2][1].toUrl().toLocalFile();
  resolver.release("right");
  QVERIFY(!QFileInfo(next).isSymLink());
  QVERIFY(QFile::exists(first));
  QVERIFY(QFile::exists(second));
  (void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
 }
 // Cancelling an upload removes its temporary file.
 void cancelledUploadRemovesItsFile() {
  MediaResolver resolver;
  QString uploaded;
  nodetool::Completion<QByteArray> pending;
  MediaResolver::Services services;
  services.upload = [&](const QString &, const QString &filePath, const QJsonObject &) { // json-boundary: asset upload metadata
   uploaded = filePath;
   return pending.operation();
  };
  resolver.setServices(services);
  QVERIFY(resolver.saveTextToAssets("text", "hello", "note.txt", "text/plain"));
  QVERIFY(QFile::exists(uploaded));
  resolver.cancel("text");
  QVERIFY(!QFile::exists(uploaded));
 }
};
QTEST_GUILESS_MAIN(Tests)
#include "MediaResolverTests.moc"
