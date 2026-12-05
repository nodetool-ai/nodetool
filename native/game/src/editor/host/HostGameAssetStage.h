#pragma once
#include "editor/host/GameAssetStage.h"
#include <filesystem>
#include <memory>
#include <mutex>
#include <nodetool/media/media.h>
#include <optional>
#include <vector>

namespace nodetool::game {

class GameHost;

// How placeFile put a file in the stage directory.
enum class PlaceMethod { Clone, HardLink, Copy };

struct PlaceOptions {
  bool allowClone = true;
  bool allowHardLink = true;
};

// Places `from` at `to`, replacing a file there: a copy-on-write clone where
// the file system has one, else a hard link, else a copy. PreparedAssets
// refuses symlinks that leave its root, so the stage never links
// symbolically. Thread-safe.
nodetool::Result<PlaceMethod> placeFile(const std::filesystem::path &from, const std::filesystem::path &to,
                                        PlaceOptions options = {});

// The MediaRef of one manifest entry of a game, or nullopt when the entry has
// no ref. Pure function, called on the lane worker.
using GameAssetRef =
    std::function<std::optional<nodetool::MediaRef>(const std::string &gameId, const AssetManifestEntry &)>;
// Remote: workspace://<workspaceId>/games/<gameId>/assets/<sha256>, where
// `workspaceOf` names the workspace of a game id. Thread-safe as `workspaceOf` is.
GameAssetRef remoteGameAssetRef(std::function<std::string(const std::string &gameId)> workspaceOf);
// Local: <projectFolder>/games/<gameId>/assets/<sha256>, an absolute path.
GameAssetRef localGameAssetRef(std::filesystem::path projectFolder);

// Host mode (game-editor-migration A4e): acquires one MediaLease per manifest
// entry and places its bytes at the entry path in a session directory,
// <sessionRoot>/<gameId>. PreparedAssets then checks size and digest as in
// file mode.
//
// Thread affinity, ownership and destruction: as GameAssetStage. The leases
// of one generation live in a LeaseSet shared by the stage and its lane job.
// The stage drops its reference when the generation ends (load, cancel, a
// change of game, destruction). pin() hands the set to a holder that must
// keep the files valid longer, such as the external player until its child
// exits (A4f).
class HostGameAssetStage final : public GameAssetStage {
  Q_OBJECT
public:
  // Thread-safe. The leases of one generation.
  class LeaseSet {
  public:
    void add(nodetool::MediaLease lease) {
      std::lock_guard lock(mutex_);
      leases_.push_back(std::move(lease));
    }
    std::size_t size() const {
      std::lock_guard lock(mutex_);
      return leases_.size();
    }

  private:
    mutable std::mutex mutex_;
    std::vector<nodetool::MediaLease> leases_;
  };

  HostGameAssetStage(std::shared_ptr<GameHost> host, QString sessionRoot, GameAssetRef refFor,
                     QObject *parent = nullptr);
  ~HostGameAssetStage() override;

  // `location` is the game id.
  void setLocation(const QString &location) override;
  void setHost(std::shared_ptr<GameHost> host);

  // Leases held for the current generation.
  std::size_t heldLeases() const { return current_ ? current_->size() : 0; }
  // Keeps the current generation's leases alive while the holder lives.
  std::shared_ptr<const void> pin() const override { return current_; }
  std::shared_ptr<const LeaseSet> pinLeases() const { return current_; }

protected:
  Stager stager() const override;
  void releaseGeneration() override;

private:
  std::shared_ptr<GameHost> host_;
  QString sessionRoot_;
  QString gameId_;
  GameAssetRef refFor_;
  // Replaced by stager() on every load. Mutable because stager() is const.
  mutable std::shared_ptr<LeaseSet> current_;
};

} // namespace nodetool::game
