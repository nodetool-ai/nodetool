#include "editor/host/HostGameAssetStage.h"
#include "editor/host/GameHost.h"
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

// Lane worker only. Copies the leased bytes to `to` through a reader.
nodetool::Result<void> copyLease(const nodetool::MediaLease &lease, const fs::path &to, std::stop_token stop) {
  auto reader = lease.openReader();
  if (!reader) {
    return nodetool::Error{nodetool::Errc::Internal, "The lease has no reader", {}};
  }
  std::ofstream out(to, std::ios::binary | std::ios::trunc);
  if (!out) {
    return nodetool::Error{nodetool::Errc::Internal, "Cannot write a staged asset", to.string()};
  }
  std::vector<std::byte> buffer(256 * 1024);
  std::uint64_t offset = 0;
  while (offset < reader->size()) {
    auto read = reader->read(offset, buffer, stop);
    if (!read) {
      return read.error();
    }
    if (read.value() == 0) {
      return nodetool::Error{nodetool::Errc::Corrupt, "A staged asset ended early", to.string()};
    }
    out.write(reinterpret_cast<const char *>(buffer.data()), static_cast<std::streamsize>(read.value())); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): raw bytes
    offset += read.value();
  }
  out.close();
  if (!out) {
    return nodetool::Error{nodetool::Errc::Internal, "Cannot write a staged asset", to.string()};
  }
  return {};
}

} // namespace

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

GameAssetRef localGameAssetRef(fs::path projectFolder) {
  return [projectFolder = std::move(projectFolder)](const std::string &gameId,
                                                    const AssetManifestEntry &entry) -> std::optional<nodetool::MediaRef> {
    if (projectFolder.empty() || gameId.empty() || entry.digest.empty()) {
      return std::nullopt;
    }
    return nodetool::MediaRef{nodetool::MediaRef::Kind::File,
                              (projectFolder / "games" / gameId / "assets" / entry.digest).string()};
  };
}

HostGameAssetStage::HostGameAssetStage(std::shared_ptr<GameHost> host, QString sessionRoot, GameAssetRef refFor,
                                       QObject *parent)
    : GameAssetStage(parent), host_(std::move(host)), sessionRoot_(std::move(sessionRoot)),
      refFor_(std::move(refFor)) {}

HostGameAssetStage::~HostGameAssetStage() {
  current_.reset();
  GameHost::release(std::move(host_));
}

void HostGameAssetStage::setLocation(const QString &location) {
  if (location == gameId_) {
    return;
  }
  gameId_ = location;
  resetRoot(location.isEmpty() || sessionRoot_.isEmpty() ? QString{} : QDir(sessionRoot_).filePath(location));
}

void HostGameAssetStage::setHost(std::shared_ptr<GameHost> host) {
  cancel();
  GameHost::release(std::exchange(host_, std::move(host)));
}

void HostGameAssetStage::releaseGeneration() { current_.reset(); }

GameAssetStage::Stager HostGameAssetStage::stager() const {
  current_ = std::make_shared<LeaseSet>();
  return [media = host_ ? host_->media() : nullptr, refFor = refFor_, gameId = gameId_.toStdString(),
          leases = current_](const std::vector<AssetManifestEntry> &manifest, StagedAssets current,
                             std::stop_token stop) -> nodetool::Result<StagedAssets> {
    if (manifest.empty()) {
      return current;
    }
    // The stage lane is private and exists to block on media: ByteReader::read
    // needs the Worker role, which a Lane thread does not have by default.
    nodetool::setThreadRole(nodetool::ThreadRole::Worker);
    if (current.root.isEmpty()) {
      return nodetool::Error{nodetool::Errc::Invalid, "Open a game before loading its assets", {}};
    }
    if (!media) {
      return nodetool::Error{nodetool::Errc::Offline, "The host has no media store", {}};
    }
    const fs::path root = current.root.toStdString();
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
      const auto source = media->compatibilityPath(lease.value());
      if (!source.empty()) {
        auto placed = placeFile(source, target);
        if (!placed) {
          return placed.error();
        }
      } else {
        std::error_code ec;
        fs::create_directories(target.parent_path(), ec);
        auto copied = copyLease(lease.value(), target, stop);
        if (!copied) {
          return copied.error();
        }
      }
      // The lease pins the cache entry the placed file came from while the
      // generation is current.
      leases->add(std::move(lease).value());
    }
    return current;
  };
}

} // namespace nodetool::game
