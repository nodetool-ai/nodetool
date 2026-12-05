#include "editor/host/GameHost.h"
#include "editor/host/HostGameAssetStage.h"
#include <QCryptographicHash>
#include <QFile>
#include <QTemporaryDir>
#include <QtTest>
#include <filesystem>
#include <fstream>
#include <nodetool/media/fake.h>
#include <optional>
#include <sys/stat.h>

using namespace nodetool::game;
namespace fs = std::filesystem;

namespace {

constexpr auto kGame = "0123456789abcdef0123456789abcdef";

std::string sha256(const std::string &bytes) {
  return QCryptographicHash::hash(QByteArray::fromStdString(bytes), QCryptographicHash::Sha256)
      .toHex()
      .toStdString();
}

nodetool::Bytes bytesOf(const std::string &text) {
  const auto view = std::as_bytes(std::span(text));
  return nodetool::Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

AssetManifestEntry entryFor(const std::string &id, const std::string &path, const std::string &bytes) {
  return AssetManifestEntry{.id = id, .kind = "texture", .path = path, .digest = sha256(bytes), .size = bytes.size(), .dependencies = {}};
}

std::string readAll(const QString &path) {
  QFile file(path);
  return file.open(QIODevice::ReadOnly) ? file.readAll().toStdString() : std::string{};
}

struct Fixture {
  std::shared_ptr<nodetool::media::fake::Link> link = std::make_shared<nodetool::media::fake::Link>();
  std::shared_ptr<GameHost> host;

  Fixture() {
    nodetool::MediaGrants grants;
    grants.ownerId = "1";
    grants.readAssetMedia = true;
    auto media = nodetool::media::fake::make(nodetool::media::fake::Options{.link = link, .work = {}}, grants);
    host = GameHost::adopt(nullptr, std::shared_ptr<nodetool::MediaStore>(std::move(media)));
  }
  void put(const std::string &bytes) {
    nodetool::media::fake::Media media;
    media.ref = {nodetool::MediaRef::Kind::Asset, sha256(bytes)};
    media.revision = sha256(bytes);
    media.size = bytes.size();
    media.contentType = "application/octet-stream";
    media.bytes = bytesOf(bytes);
    link->put(std::move(media));
  }
};

// Tests name assets by digest as Asset refs, which the fake store grants.
GameAssetRef digestRef() {
  return [](const std::string &, const AssetManifestEntry &entry) -> std::optional<nodetool::MediaRef> {
    return nodetool::MediaRef{nodetool::MediaRef::Kind::Asset, entry.digest};
  };
}

GameAssetStage::Work<StagedAssets> passThrough() {
  return [](const StagedAssets &staged, std::stop_token) -> nodetool::Result<StagedAssets> { return staged; };
}

} // namespace

class HostGameAssetStageTest final : public QObject {
  Q_OBJECT
private slots:
  void placeFileClonesOrLinks() {
    QTemporaryDir dir;
    const fs::path from = dir.filePath("source.bin").toStdString();
    std::ofstream(from) << "payload";
    auto placed = placeFile(from, dir.filePath("out/clone.bin").toStdString());
    QVERIFY(placed.has_value());
    // A temporary folder on APFS, btrfs or XFS clones. Elsewhere it hard links.
    QVERIFY(placed.value() == PlaceMethod::Clone || placed.value() == PlaceMethod::HardLink);
    QCOMPARE(readAll(dir.filePath("out/clone.bin")), std::string("payload"));
    QVERIFY(!fs::is_symlink(dir.filePath("out/clone.bin").toStdString()));

    auto linked = placeFile(from, dir.filePath("out/link.bin").toStdString(), {.allowClone = false});
    QVERIFY(linked.has_value());
    QCOMPARE(linked.value(), PlaceMethod::HardLink);
    QCOMPARE(fs::hard_link_count(from), std::uintmax_t(2));
  }

  void placeFileFallsBackToACopy() {
    QTemporaryDir dir;
    const fs::path from = dir.filePath("source.bin").toStdString();
    std::ofstream(from) << "payload";
    auto copied = placeFile(from, dir.filePath("copy.bin").toStdString(), {.allowClone = false, .allowHardLink = false});
    QVERIFY(copied.has_value());
    QCOMPARE(copied.value(), PlaceMethod::Copy);
    QCOMPARE(readAll(dir.filePath("copy.bin")), std::string("payload"));
    QCOMPARE(fs::hard_link_count(from), std::uintmax_t(1));
    // Replacing an existing file works too.
    QVERIFY(placeFile(from, dir.filePath("copy.bin").toStdString(), {.allowClone = false, .allowHardLink = false}));
  }

  void refForms() {
    const auto entry = entryFor("a", "a.png", "abc");
    auto remote = remoteGameAssetRef([](const std::string &) {
      return std::string("fedcba9876543210fedcba9876543210");
    })(kGame, entry);
    QVERIFY(remote.has_value());
    QCOMPARE(remote->id, "workspace://fedcba9876543210fedcba9876543210/games/" + std::string(kGame) + "/assets/" + entry.digest);
    QVERIFY(nodetool::detail::parseWorkspaceRef(*remote).has_value());
    auto local = localGameAssetRef("/projects/p")(kGame, entry);
    QVERIFY(local.has_value());
    QCOMPARE(local->id, "/projects/p/games/" + std::string(kGame) + "/assets/" + entry.digest);
    QVERIFY(!remoteGameAssetRef({})(kGame, entry).has_value());
    QVERIFY(!remoteGameAssetRef([](const std::string &) { return std::string(); })(kGame, entry).has_value());
  }

  void stagesLeasesAndHoldsThemWhileCurrent() {
    QTemporaryDir session;
    Fixture fixture;
    fixture.put("first-bytes");
    fixture.put("second-bytes");
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QString::fromLatin1(kGame));
    QCOMPARE(stage.root(), session.filePath(QString::fromLatin1(kGame)));

    std::optional<nodetool::Result<StagedAssets>> result;
    stage.load<StagedAssets>({entryFor("a", "textures/a.png", "first-bytes"), entryFor("b", "b.bin", "second-bytes")},
                             passThrough(), [&](nodetool::Result<StagedAssets> value) { result.emplace(std::move(value)); });
    QVERIFY(QTest::qWaitFor([&] { return result.has_value(); }, 10000));
    QVERIFY2(result->has_value(), result->has_value() ? "" : result->error().message.c_str());
    QCOMPARE(readAll(stage.root() + "/textures/a.png"), std::string("first-bytes"));
    QCOMPARE(readAll(stage.root() + "/b.bin"), std::string("second-bytes"));
    QCOMPARE(stage.heldLeases(), std::size_t(2));

    // A pin keeps the generation's leases past its end.
    auto pinned = stage.pinLeases();
    // The external player holds the same set through the base interface (A4f).
    GameAssetStage &base = stage;
    auto player = base.pin();
    QCOMPARE(player.get(), static_cast<const void *>(pinned.get()));
    stage.cancel();
    QCOMPARE(stage.heldLeases(), std::size_t(0));
    QCOMPARE(pinned->size(), std::size_t(2));
    QCOMPARE(pinned.use_count(), long(2));
  }

  void anotherGameEndsTheGeneration() {
    QTemporaryDir session;
    Fixture fixture;
    fixture.put("bytes");
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QString::fromLatin1(kGame));
    std::optional<nodetool::Result<StagedAssets>> result;
    stage.load<StagedAssets>({entryFor("a", "a.bin", "bytes")}, passThrough(),
                             [&](nodetool::Result<StagedAssets> value) { result.emplace(std::move(value)); });
    QVERIFY(QTest::qWaitFor([&] { return result.has_value(); }, 10000));
    QCOMPARE(stage.heldLeases(), std::size_t(1));
    stage.setLocation(QStringLiteral("ffffffffffffffffffffffffffffffff"));
    QCOMPARE(stage.heldLeases(), std::size_t(0));
  }

  void pathThatLeavesTheRootIsRefused() {
    QTemporaryDir session;
    Fixture fixture;
    fixture.put("bytes");
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QString::fromLatin1(kGame));
    std::optional<nodetool::Result<StagedAssets>> result;
    stage.load<StagedAssets>({entryFor("a", "../escape.bin", "bytes")}, passThrough(),
                             [&](nodetool::Result<StagedAssets> value) { result.emplace(std::move(value)); });
    QVERIFY(QTest::qWaitFor([&] { return result.has_value(); }, 10000));
    QVERIFY(!result->has_value());
    QCOMPARE(result->error().code, nodetool::Errc::Invalid);
    QVERIFY(!QFile::exists(session.filePath("escape.bin")));
  }

  void missingMediaFails() {
    QTemporaryDir session;
    Fixture fixture;
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QString::fromLatin1(kGame));
    std::optional<nodetool::Result<StagedAssets>> result;
    stage.load<StagedAssets>({entryFor("a", "a.bin", "absent")}, passThrough(),
                             [&](nodetool::Result<StagedAssets> value) { result.emplace(std::move(value)); });
    QVERIFY(QTest::qWaitFor([&] { return result.has_value(); }, 10000));
    QVERIFY(!result->has_value());
    QCOMPARE(stage.heldLeases(), std::size_t(0));
  }
};

QTEST_MAIN(HostGameAssetStageTest)
#include "HostGameAssetStageTest.moc"
