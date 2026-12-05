#pragma once
#include "editor/host/GameAssetStage.h"
#include <cstdint>
#include <filesystem>
#include <map>
#include <stop_token>
#include <string>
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
// The project folder is the folder of the game's workspace row in `database`
// when it is one of `projectFolders` or inside one. Without such a row it is
// the first of `projectFolders` that holds games/<gameId>, else the first.
// Reads the database and the file system once per game id: lane worker only.
GameAssetRef localGameAssetRef(std::vector<std::filesystem::path> projectFolders,
                               std::filesystem::path database = {});

// Lane worker only. Writes the leased bytes to `to` through a temporary file
// and a rename, so a file already at `to`, such as a hard link into a cache,
// is replaced and never written through. Returns the bytes copied.
nodetool::Result<std::uint64_t> copyLeaseTo(const nodetool::MediaLease &lease, const std::filesystem::path &to,
                                            std::stop_token stop);

// Thread-safe. Removes ended generation directories on a lane worker of its
// own, so neither the UI thread nor the stage lane runs a recursive removal.
// A removal job captures the path and the remove function only, never the
// reaper, so the reaper is never destroyed on its own worker.
//
// Ownership and destruction: the stage and every Generation share the reaper.
// The last holder destroys it, on whichever thread drops the last reference.
// ~Lane stops the lane and waits at most 20 ms for its worker. A removal
// still queued then is dropped. A removal still running after the 20 ms goes
// on, on a worker thread that is never joined: the lane state keeps itself
// alive until that worker exits. The session directory removal on exit
// removes any directory left behind.
class GenerationReaper {
public:
  using Remove = std::function<void(const std::filesystem::path &)>;
  // `remove` runs on the reaper's worker. The default is fs::remove_all.
  explicit GenerationReaper(Remove remove = {});
  ~GenerationReaper();
  GenerationReaper(const GenerationReaper &) = delete;
  GenerationReaper &operator=(const GenerationReaper &) = delete;

  // Queues the removal of `dir`. Does nothing for an empty path.
  void remove(std::filesystem::path dir);

private:
  Remove remove_;
  std::unique_ptr<nodetool::Lane> lane_;
};

// Host mode (game-editor-migration A4e): acquires one MediaLease per manifest
// entry and places its bytes at the entry path in a directory of its own for
// each generation, <sessionRoot>/<gameId>/g<generation>. A placed file is
// never written again, so a generation directory stays valid while anything
// holds it. An entry whose digest the previous generation placed is placed
// from that file (R4). PreparedAssets then checks size and digest as in file
// mode.
//
// Thread affinity: as GameAssetStage. A Generation is shared by the stage
// (UI thread) and its lane job. Its leases, placed files and counters are
// guarded by its mutex.
//
// Ownership and destruction: the stage owns the current Generation and drops
// it when the generation ends (load, cancel, a change of game, destruction).
// The next lane job holds the previous Generation until its files were
// reused, then drops it. pin() hands the Generation to a holder that must
// keep the files valid longer, such as the external player until its child
// exits (A4f). The last holder hands the generation directory to the
// GenerationReaper, which removes it on its own worker. No holder thread runs
// the removal.
class HostGameAssetStage final : public GameAssetStage {
  Q_OBJECT
public:
  // Thread-safe. The leases and placed files of one generation.
  class Generation {
  public:
    Generation(std::filesystem::path dir, std::shared_ptr<Generation> previous,
               std::shared_ptr<GenerationReaper> reaper)
        : dir_(std::move(dir)), reaper_(std::move(reaper)), previous_(std::move(previous)) {}
    ~Generation();
    Generation(const Generation &) = delete;
    Generation &operator=(const Generation &) = delete;

    const std::filesystem::path &dir() const { return dir_; }
    std::size_t size() const;
    // Bytes copied because neither a clone nor a hard link worked (R4).
    std::uint64_t copiedBytes() const;
    // Entries placed from the previous generation's file of the same digest.
    std::size_t reused() const;

    // Lane worker only.
    void add(nodetool::MediaLease lease);
    void placed(const std::string &digest, std::filesystem::path file, std::uint64_t copied, bool reused);
    std::filesystem::path fileOf(const std::string &digest) const;
    std::shared_ptr<Generation> takePrevious();

  private:
    const std::filesystem::path dir_;
    const std::shared_ptr<GenerationReaper> reaper_;
    mutable std::mutex mutex_;
    std::shared_ptr<Generation> previous_;
    std::vector<nodetool::MediaLease> leases_;
    std::map<std::string, std::filesystem::path> files_;
    std::uint64_t copiedBytes_ = 0;
    std::size_t reused_ = 0;
  };
  // The former name, kept for callers that only count leases.
  using LeaseSet = Generation;

  // `reaper` removes ended generation directories. Null makes one.
  HostGameAssetStage(std::shared_ptr<GameHost> host, QString sessionRoot, GameAssetRef refFor,
                     QObject *parent = nullptr, std::shared_ptr<GenerationReaper> reaper = nullptr);
  ~HostGameAssetStage() override;

  // `location` is the game id. An id that is not 1 to 128 characters of
  // [A-Za-z0-9_-] gives no root. Creates the root directory.
  void setLocation(const QString &location) override;
  void setHost(std::shared_ptr<GameHost> host);

  // Leases held for the current generation.
  std::size_t heldLeases() const { return current_ ? current_->size() : 0; }
  // Bytes the current generation copied.
  std::uint64_t copiedBytes() const { return current_ ? current_->copiedBytes() : 0; }
  // Keeps the current generation's leases and directory alive while the holder lives.
  std::shared_ptr<const void> pin() const override { return current_; }
  std::shared_ptr<const Generation> pinLeases() const { return current_; }
  // The current generation's directory, or the root before the first load.
  QString pinnedRoot() const override;

protected:
  Stager stager() const override;
  void releaseGeneration() override;

private:
  std::shared_ptr<GameHost> host_;
  QString sessionRoot_;
  QString gameId_;
  GameAssetRef refFor_;
  std::shared_ptr<GenerationReaper> reaper_;
  // Replaced by stager() on every load. Mutable because stager() is const.
  mutable std::shared_ptr<Generation> current_;
  // The generation that ended last, kept so the next one can reuse its files.
  mutable std::shared_ptr<Generation> previous_;
};

} // namespace nodetool::game
