#include "editor/host/HostGameAssetStage.h"
#include "editor/host/DatabaseSnapshot.h"
#include "editor/host/GameHost.h"
#include "editor/host/HostGameStore.h"
#include <QDir>
#include <fstream>
#include <system_error>
#if defined(__APPLE__)
#include <sys/clonefile.h>
#elif defined(__linux__)
#include <fcntl.h>
#include <linux/fs.h>
#include <sys/ioctl.h>
#include <unistd.h>
#endif

namespace nodetool::game {
namespace fs = std::filesystem;

namespace {

bool cloneFile(const fs::path &from, const fs::path &to) {
#if defined(__APPLE__)
  return ::clonefile(from.c_str(), to.c_str(), 0) == 0;
#elif defined(__linux__)
  const int in = ::open(from.c_str(), O_RDONLY | O_CLOEXEC);
  if (in < 0) {
    return false;
  }
  const int out = ::open(to.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
  bool ok = false;
  if (out >= 0) {
    ok = ::ioctl(out, FICLONE, in) == 0;
    ::close(out);
    if (!ok) {
      ::unlink(to.c_str());
    }
  }
  ::close(in);
  return ok;
#else
  (void)from;
  (void)to;
  return false;
#endif
}

// The target of `entryPath` under `root`, or empty when it leaves the root.
fs::path targetOf(const fs::path &root, const std::string &entryPath) {
  const fs::path relative = fs::path(entryPath).lexically_normal();
  if (entryPath.empty() || relative.is_absolute() || relative.has_root_name()) {
    return {};
  }
  for (const auto &part : relative) {
    if (part == "..") {
      return {};
    }
  }
  return root / relative;
}

} // namespace

nodetool::Result<std::uint64_t> copyLeaseTo(const nodetool::MediaLease &lease, const fs::path &to,
                                            std::stop_token stop) {
  auto reader = lease.openReader();
  if (!reader) {
    return nodetool::Error{nodetool::Errc::Internal, "The lease has no reader", {}};
  }
  std::error_code ec;
  fs::create_directories(to.parent_path(), ec);
  // A new file beside the target, renamed over it at the end. Writing to the
  // target itself would write through a hard link into a cache or server file.
  fs::path temp = to;
  temp += ".staging";
  fs::remove(temp, ec);
  const auto fail = [&temp](nodetool::Error error) -> nodetool::Result<std::uint64_t> {
    std::error_code ignored;
    fs::remove(temp, ignored);
    return error;
  };
  std::ofstream out(temp, std::ios::binary | std::ios::trunc);
  if (!out) {
    return fail(nodetool::Error{nodetool::Errc::Internal, "Cannot write a staged asset", to.string()});
  }
  std::vector<std::byte> buffer(256 * 1024);
  std::uint64_t offset = 0;
  while (offset < reader->size()) {
    auto read = reader->read(offset, buffer, stop);
    if (!read) {
      return fail(read.error());
    }
    if (read.value() == 0) {
      return fail(nodetool::Error{nodetool::Errc::Corrupt, "A staged asset ended early", to.string()});
    }
    out.write(reinterpret_cast<const char *>(buffer.data()), static_cast<std::streamsize>(read.value())); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): raw bytes
    offset += read.value();
  }
  out.close();
  if (!out) {
    return fail(nodetool::Error{nodetool::Errc::Internal, "Cannot write a staged asset", to.string()});
  }
  fs::rename(temp, to, ec);
  if (ec) {
    return fail(nodetool::Error{nodetool::Errc::Internal, "Cannot place a staged asset: " + ec.message(), to.string()});
  }
  return offset;
}

nodetool::Result<PlaceMethod> placeFile(const fs::path &from, const fs::path &to, PlaceOptions options) {
  std::error_code ec;
  fs::create_directories(to.parent_path(), ec);
  fs::remove(to, ec);
  if (options.allowClone && cloneFile(from, to)) {
    return PlaceMethod::Clone;
  }
  if (options.allowHardLink) {
    ec.clear();
    fs::create_hard_link(from, to, ec);
    if (!ec) {
      return PlaceMethod::HardLink;
    }
  }
  ec.clear();
  fs::copy_file(from, to, fs::copy_options::overwrite_existing, ec);
  if (ec) {
    return nodetool::Error{nodetool::Errc::Internal, "Cannot place a staged asset: " + ec.message(), to.string()};
  }
  return PlaceMethod::Copy;
}

GameAssetRef remoteGameAssetRef(std::function<std::string(const std::string &gameId)> workspaceOf) {
  return [workspaceOf = std::move(workspaceOf)](const std::string &gameId,
                                                const AssetManifestEntry &entry) -> std::optional<nodetool::MediaRef> {
    const std::string workspaceId = gameId.empty() || !workspaceOf ? std::string() : workspaceOf(gameId);
    if (workspaceId.empty() || gameId.empty() || entry.digest.empty()) {
      return std::nullopt;
    }
    return nodetool::MediaRef{nodetool::MediaRef::Kind::File,
                              "workspace://" + workspaceId + "/games/" + gameId + "/assets/" + entry.digest};
  };
}

GameAssetRef localGameAssetRef(std::vector<fs::path> projectFolders, fs::path database) {
  struct Cache {
    std::mutex mutex;
    std::map<std::string, fs::path> folders;
  };
  return [projectFolders = std::move(projectFolders), database = std::move(database),
          cache = std::make_shared<Cache>()](const std::string &gameId,
                                             const AssetManifestEntry &entry) -> std::optional<nodetool::MediaRef> {
    if (projectFolders.empty() || gameId.empty() || entry.digest.empty()) {
      return std::nullopt;
    }
    std::lock_guard lock(cache->mutex);
    auto known = cache->folders.find(gameId);
    if (known == cache->folders.end()) {
      fs::path projectFolder;
      // The folder of the game's workspace row, when it is granted.
      if (const auto workspace = gameWorkspaceFolder(database, gameId)) {
        const auto folder = workspace->lexically_normal();
        for (const auto &granted : projectFolders) {
          const auto relative = folder.lexically_relative(granted.lexically_normal());
          if (!relative.empty() && *relative.begin() != "..") {
            projectFolder = folder;
            break;
          }
        }
      }
      if (projectFolder.empty()) {
        projectFolder = projectFolders.front();
        for (const auto &folder : projectFolders) {
          std::error_code ec;
          if (fs::is_directory(folder / "games" / gameId, ec)) {
            projectFolder = folder;
            break;
          }
        }
      }
      known = cache->folders.emplace(gameId, std::move(projectFolder)).first;
    }
    return nodetool::MediaRef{nodetool::MediaRef::Kind::File,
                              (known->second / "games" / gameId / "assets" / entry.digest).string()};
  };
}

GenerationReaper::GenerationReaper(Remove remove)
    : remove_(remove ? std::move(remove)
                     : Remove([](const fs::path &dir) {
                         std::error_code ec;
                         fs::remove_all(dir, ec);
                       })),
      lane_(std::make_unique<nodetool::Lane>(1)) {}

GenerationReaper::~GenerationReaper() = default;

void GenerationReaper::remove(fs::path dir) {
  if (dir.empty()) {
    return;
  }
  // A full or stopped lane drops the removal. The session directory removal
  // on exit covers it.
  (void)lane_->post(nodetool::Priority::Background,
                    [remove = remove_, dir = std::move(dir)](std::stop_token) { remove(dir); });
}

HostGameAssetStage::Generation::~Generation() {
  // The last holder ends the generation. No one reads its files any more.
  if (reaper_) {
    reaper_->remove(dir_);
  }
}

std::size_t HostGameAssetStage::Generation::size() const {
  std::lock_guard lock(mutex_);
  return leases_.size();
}

std::uint64_t HostGameAssetStage::Generation::copiedBytes() const {
  std::lock_guard lock(mutex_);
  return copiedBytes_;
}

std::size_t HostGameAssetStage::Generation::reused() const {
  std::lock_guard lock(mutex_);
  return reused_;
}

void HostGameAssetStage::Generation::add(nodetool::MediaLease lease) {
  std::lock_guard lock(mutex_);
  leases_.push_back(std::move(lease));
}

void HostGameAssetStage::Generation::placed(const std::string &digest, fs::path file, std::uint64_t copied,
                                            bool reused) {
  std::lock_guard lock(mutex_);
  files_.insert_or_assign(digest, std::move(file));
  copiedBytes_ += copied;
  reused_ += reused ? 1 : 0;
}

fs::path HostGameAssetStage::Generation::fileOf(const std::string &digest) const {
  std::lock_guard lock(mutex_);
  const auto found = files_.find(digest);
  return found == files_.end() ? fs::path() : found->second;
}

std::shared_ptr<HostGameAssetStage::Generation> HostGameAssetStage::Generation::takePrevious() {
  std::lock_guard lock(mutex_);
  return std::exchange(previous_, nullptr);
}

HostGameAssetStage::HostGameAssetStage(std::shared_ptr<GameHost> host, QString sessionRoot, GameAssetRef refFor,
                                       QObject *parent, std::shared_ptr<GenerationReaper> reaper)
    : GameAssetStage(parent), host_(std::move(host)), sessionRoot_(std::move(sessionRoot)),
      refFor_(std::move(refFor)),
      reaper_(reaper ? std::move(reaper) : std::make_shared<GenerationReaper>()) {}

HostGameAssetStage::~HostGameAssetStage() {
  current_.reset();
  previous_.reset();
  GameHost::release(std::move(host_));
}

void HostGameAssetStage::setLocation(const QString &location) {
  if (location == gameId_) {
    return;
  }
  gameId_ = location;
  QString root;
  if (!sessionRoot_.isEmpty() && validGameId(location)) {
    root = QDir(sessionRoot_).filePath(location);
    // The external player writes its document here before any asset load.
    QDir().mkpath(root);
  }
  resetRoot(std::move(root));
}

void HostGameAssetStage::setHost(std::shared_ptr<GameHost> host) {
  cancel();
  GameHost::release(std::exchange(host_, std::move(host)));
}

void HostGameAssetStage::releaseGeneration() {
  if (current_) {
    previous_ = std::move(current_);
  }
}

QString HostGameAssetStage::pinnedRoot() const {
  return current_ ? QString::fromStdString(current_->dir().string()) : root();
}

GameAssetStage::Stager HostGameAssetStage::stager() const {
  const fs::path dir = root().isEmpty() ? fs::path()
                                        : fs::path(root().toStdString()) / ("g" + std::to_string(generation()));
  current_ = std::make_shared<Generation>(dir, std::exchange(previous_, nullptr), reaper_);
  return [media = host_ ? host_->media() : nullptr, refFor = refFor_, gameId = gameId_.toStdString(),
          generation = current_](const std::vector<AssetManifestEntry> &manifest, StagedAssets current,
                                 std::stop_token stop) -> nodetool::Result<StagedAssets> {
    // The previous generation is dropped here, on the lane worker, once its
    // files are no longer needed for reuse.
    auto previous = generation->takePrevious();
    if (manifest.empty()) {
      return current;
    }
    // ByteReader::read needs the Worker role. See ScopedWorkerRole.
    const ScopedWorkerRole role;
    if (current.root.isEmpty() || generation->dir().empty()) {
      return nodetool::Error{nodetool::Errc::Invalid, "Open a game before loading its assets", {}};
    }
    if (!media) {
      return nodetool::Error{nodetool::Errc::Offline, "The host has no media store", {}};
    }
    const fs::path root = generation->dir();
    current.root = QString::fromStdString(root.string());
    for (const auto &entry : manifest) {
      if (stop.stop_requested()) {
        return nodetool::Error{nodetool::Errc::Cancelled, "asset load cancelled", {}};
      }
      const auto target = targetOf(root, entry.path);
      if (target.empty()) {
        return nodetool::Error{nodetool::Errc::Invalid, "An asset path leaves the game folder", entry.path};
      }
      const auto ref = refFor ? refFor(gameId, entry) : std::nullopt;
      if (!ref) {
        return nodetool::Error{nodetool::Errc::Invalid, "An asset has no media reference", entry.id};
      }
      auto lease = awaitOp(media->acquire(*ref, nodetool::MediaRequest{nodetool::MediaUse::Export,
                                                                        nodetool::Priority::Default}),
                           stop);
      if (!lease) {
        return lease.error();
      }
      if (!lease.value().complete()) {
        auto completed = awaitOp(lease.value().whenComplete(), stop);
        if (!completed) {
          return completed.error();
        }
      }
      // A file this generation or the previous one placed for the digest.
      fs::path known = entry.digest.empty() ? fs::path() : generation->fileOf(entry.digest);
      if (known.empty() && previous && !entry.digest.empty()) {
        known = previous->fileOf(entry.digest);
      }
      std::error_code ec;
      std::uint64_t copied = 0;
      bool reused = false;
      if (!known.empty() && fs::is_regular_file(known, ec)) {
        auto placed = placeFile(known, target);
        if (!placed) {
          return placed.error();
        }
        copied = placed.value() == PlaceMethod::Copy ? fs::file_size(target, ec) : 0;
        reused = true;
      } else if (const auto source = media->compatibilityPath(lease.value()); !source.empty()) {
        auto placed = placeFile(source, target);
        if (!placed) {
          return placed.error();
        }
        copied = placed.value() == PlaceMethod::Copy ? fs::file_size(target, ec) : 0;
      } else {
        auto written = copyLeaseTo(lease.value(), target, stop);
        if (!written) {
          return written.error();
        }
        copied = written.value();
      }
      generation->placed(entry.digest, target, copied, reused);
      // The lease pins the cache entry the placed file came from while the
      // generation lives.
      generation->add(std::move(lease).value());
    }
    return current;
  };
}

} // namespace nodetool::game
