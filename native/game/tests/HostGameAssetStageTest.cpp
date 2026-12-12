#include "editor/host/GameHost.h"
#include "editor/host/HostGameAssetStage.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QTemporaryDir>
#include <QtTest>
#include <filesystem>
#include <fstream>
#include <nodetool/media/fake.h>
#include <algorithm>
#include <mutex>
#include <optional>
#include <thread>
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
    const std::uintmax_t expectedLinks = placed.value() == PlaceMethod::HardLink ? 3 : 2;
    QCOMPARE(fs::hard_link_count(from), expectedLinks);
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
    auto local = localGameAssetRef({"/projects/p"})(kGame, entry);
    QVERIFY(local.has_value());
    QCOMPARE(local->id, "/projects/p/games/" + std::string(kGame) + "/assets/" + entry.digest);
    // The first folder that holds the game wins.
    QTemporaryDir second;
    QVERIFY(QDir(second.path()).mkpath(QStringLiteral("games/") + QString::fromLatin1(kGame)));
    const fs::path secondFolder = second.path().toStdString();
    local = localGameAssetRef({"/projects/p", secondFolder})(kGame, entry);
    QVERIFY(local.has_value());
    QCOMPARE(local->id, (secondFolder / "games" / kGame / "assets" / entry.digest).string());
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
    QCOMPARE(readAll(result->value().root + "/textures/a.png"), std::string("first-bytes"));
    QCOMPARE(readAll(result->value().root + "/b.bin"), std::string("second-bytes"));
    QCOMPARE(stage.pinnedRoot(), result->value().root);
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
    QVERIFY(QDir(stage.pinnedRoot()).exists() || stage.pinnedRoot() == stage.root());
    QVERIFY(QDir(QString::fromStdString(pinned->dir().string())).exists());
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

  void rootExistsBeforeAnyLoad() {
    QTemporaryDir session;
    Fixture fixture;
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QString::fromLatin1(kGame));
    QVERIFY(QDir(stage.root()).exists());
  }

  void invalidGameIdGetsNoRoot() {
    QTemporaryDir session;
    Fixture fixture;
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QStringLiteral("../escape"));
    QVERIFY(stage.root().isEmpty());
    QVERIFY(!QFile::exists(session.filePath("../escape")));
  }

  void pinnedGenerationKeepsItsFilesAndUnchangedDigestsAreReused() {
    QTemporaryDir session;
    Fixture fixture;
    fixture.put("same-bytes");
    fixture.put("old-bytes");
    fixture.put("new-bytes!");
    HostGameAssetStage stage(fixture.host, session.path(), digestRef());
    stage.setLocation(QString::fromLatin1(kGame));
    const auto load = [&stage](std::vector<AssetManifestEntry> manifest) {
      std::optional<nodetool::Result<StagedAssets>> result;
      stage.load<StagedAssets>(std::move(manifest), passThrough(),
                               [&](nodetool::Result<StagedAssets> value) { result.emplace(std::move(value)); });
      if (!QTest::qWaitFor([&] { return result.has_value(); }, 10000) || !result->has_value()) {
        return QString();
      }
      return result->value().root;
    };
    const auto first = load({entryFor("a", "a.bin", "same-bytes"), entryFor("b", "b.bin", "old-bytes")});
    QVERIFY(!first.isEmpty());
    // The fake store has no file, so the stage copies (R4 records it).
    QCOMPARE(stage.copiedBytes(), std::uint64_t(std::string("same-bytes").size() + std::string("old-bytes").size()));
    auto pinned = stage.pin();

    const auto second = load({entryFor("a", "a.bin", "same-bytes"), entryFor("b", "b.bin", "new-bytes!")});
    QVERIFY(!second.isEmpty());
    QVERIFY(first != second);
    // The pinned generation still has the bytes it was loaded with.
    QCOMPARE(readAll(first + "/b.bin"), std::string("old-bytes"));
    QCOMPARE(readAll(second + "/b.bin"), std::string("new-bytes!"));
    // The unchanged digest came from the previous generation, not from a copy of the lease.
    QCOMPARE(stage.pinLeases()->reused(), std::size_t(1));
    QVERIFY(stage.copiedBytes() <= std::uint64_t(std::string("new-bytes!").size() + std::string("same-bytes").size()));
    pinned.reset();
    QVERIFY(QTest::qWaitFor([&] { return !QDir(first).exists(); }, 10000));

    // An old generation nobody pins is removed once the next one staged.
    const auto third = load({entryFor("a", "a.bin", "same-bytes")});
    QVERIFY(!third.isEmpty());
    QVERIFY(QTest::qWaitFor([&] { return !QDir(second).exists(); }, 10000));
    QVERIFY(QDir(third).exists());
  }

  // R2: an unpin, a cancel and the stage destructor on the UI thread hand the
  // generation directory to the reaper. The removal runs on its worker.
  void uiThreadNeverRemovesAGenerationDirectory() {
    QTemporaryDir session;
    Fixture fixture;
    fixture.put("pinned-bytes");
    struct Removals {
      std::mutex mutex;
      std::vector<std::pair<fs::path, std::thread::id>> calls;
    };
    auto removals = std::make_shared<Removals>();
    auto reaper = std::make_shared<GenerationReaper>([removals](const fs::path &dir) {
      std::error_code ec;
      fs::remove_all(dir, ec);
      std::lock_guard lock(removals->mutex);
      removals->calls.emplace_back(dir, std::this_thread::get_id());
    });
    const auto removed = [removals](const QString &dir) {
      std::lock_guard lock(removals->mutex);
      return std::any_of(removals->calls.begin(), removals->calls.end(),
                         [&](const auto &call) { return call.first == fs::path(dir.toStdString()); });
    };
    QString first;
    QString second;
    std::shared_ptr<const void> pinned;
    {
      HostGameAssetStage stage(fixture.host, session.path(), digestRef(), nullptr, reaper);
      stage.setLocation(QString::fromLatin1(kGame));
      const auto load = [&stage] {
        std::optional<nodetool::Result<StagedAssets>> result;
        stage.load<StagedAssets>({entryFor("a", "a.bin", "pinned-bytes")}, passThrough(),
                                 [&](nodetool::Result<StagedAssets> value) { result.emplace(std::move(value)); });
        if (!QTest::qWaitFor([&] { return result.has_value(); }, 10000) || !result->has_value()) {
          return QString();
        }
        return result->value().root;
      };
      first = load();
      QVERIFY(!first.isEmpty());
      // The external player holds the first generation.
      pinned = stage.pin();
      second = load();
      QVERIFY(!second.isEmpty());
      // A cancel on the UI thread ends the second generation.
      stage.cancel();
      // The stage destructor drops the rest.
    }
    QVERIFY(QDir(first).exists());
    // The player exits: the UI thread drops the last holder.
    pinned.reset();
    QVERIFY(QTest::qWaitFor([&] { return removed(first) && removed(second); }, 10000));
    QVERIFY(!QDir(first).exists());
    QVERIFY(!QDir(second).exists());
    std::lock_guard lock(removals->mutex);
    QVERIFY(!removals->calls.empty());
    for (const auto &call : removals->calls) {
      QVERIFY(call.second != std::this_thread::get_id());
    }
  }

  void copyReplacesAHardLinkedTarget() {
    QTemporaryDir dir;
    Fixture fixture;
    fixture.put("fresh-bytes");
    const fs::path cache = dir.filePath("cache.bin").toStdString();
    std::ofstream(cache) << "cache-bytes";
    const fs::path target = dir.filePath("stage/a.bin").toStdString();
    fs::create_directories(target.parent_path());
    fs::create_hard_link(cache, target);
    auto media = fixture.host->media();
    auto lease = awaitOp(media->acquire(nodetool::MediaRef{nodetool::MediaRef::Kind::Asset, sha256("fresh-bytes")},
                                        nodetool::MediaRequest{nodetool::MediaUse::Export, nodetool::Priority::Default}),
                         {});
    QVERIFY2(lease.has_value(), lease.has_value() ? "" : lease.error().message.c_str());
    if (!lease.value().complete()) {
      QVERIFY(awaitOp(lease.value().whenComplete(), {}).has_value());
    }
    auto copied = copyLeaseTo(lease.value(), target, {});
    QVERIFY2(copied.has_value(), copied.has_value() ? "" : copied.error().message.c_str());
    QCOMPARE(readAll(QString::fromStdString(target.string())), std::string("fresh-bytes"));
    // The file the target was linked to is untouched.
    QCOMPARE(readAll(QString::fromStdString(cache.string())), std::string("cache-bytes"));
  }
};

QTEST_MAIN(HostGameAssetStageTest)
#include "HostGameAssetStageTest.moc"
