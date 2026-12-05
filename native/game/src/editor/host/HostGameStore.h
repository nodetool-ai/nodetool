#pragma once
#include "editor/host/GameStore.h"
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <optional>
#include <string>
#include <vector>

namespace nodetool {
class Lane;
} // namespace nodetool

namespace nodetool::qt {
class Receiver;
} // namespace nodetool::qt

namespace nodetool::game {

class GameHost;

// What load does with a host-mode draft (A4d). A draft written against the
// current revision is recovered. A draft written against another revision
// opens as a conflict. Pure function.
enum class DraftDisposition { Recover, Conflict };
DraftDisposition draftDisposition(const std::string &draftBase, const std::string &currentRevision);
// The draft file of `gameId` at `baseRevision` in `directory`:
// <gameId>.<baseRevision>.draft.json. Empty for a game id that is not
// 1 to 128 characters of [A-Za-z0-9_-], or a revision that is not decimal.
QString hostDraftPath(const QString &directory, const QString &gameId, const std::string &baseRevision);

// The workspace of each game the store loaded, as nativeGames.get answers it
// (game-editor-migration D1). Thread-safe: a load job records, the asset
// stage's lane job reads.
class GameWorkspaces {
public:
  void record(const std::string &gameId, std::string workspaceId) {
    std::lock_guard lock(mutex_);
    workspaces_.insert_or_assign(gameId, std::move(workspaceId));
  }
  // Empty for a game the store did not load, or a backend that names no workspace.
  std::string of(const std::string &gameId) const {
    std::lock_guard lock(mutex_);
    const auto found = workspaces_.find(gameId);
    return found == workspaces_.end() ? std::string() : found->second;
  }

private:
  mutable std::mutex mutex_;
  std::map<std::string, std::string> workspaces_;
};

// A game document stored through nodetool::documents as kind NativeGame
// (game-editor-migration A4b). The location is the game id. The store keeps
// the base revision of the last load or save: Revision::updatedAt holds the
// integer game revision as a decimal string (R3). A save validates in process
// (D4) and writes the candidate with revision base + 1.
//
// The mutation id of a save is created once per payload. A save whose outcome
// is unknown (Cancelled, Timeout, Offline) keeps it, so a retry of the same
// document on the same base replays instead of conflicting.
//
// Thread affinity: UI thread only. Document calls and their encoding run on
// one lane worker, in call order. Lane jobs capture values only (the
// Documents facade, ids, documents), never the store. Completions capture a
// QPointer to the store and run on the UI thread.
//
// Ownership and destruction: EditorController owns the store. The store
// shares the GameHost. Documents::watch drives external changes (A4c): an
// event from this instance is an echo and is dropped, an Updated event with
// another revision emits changed(external), Deleted emits removed() and
// blocks saves, and Resync (or an event without a revision, as the server
// sends for native games) loads the game and compares the revision. setHost() and destruction drop the host reference
// through GameHost::release, so neither blocks the UI thread. Destruction
// silences every pending completion (pending_), drops the receiver and then stops the lane. A lane job still running finishes on the
// retained worker with its own captures.
class HostGameStore final : public GameStore {
  Q_OBJECT
public:
  // Drafts go to `draftDirectory`, the application data folder in the
  // editor. An empty directory writes no drafts.
  explicit HostGameStore(std::shared_ptr<GameHost> host, QString draftDirectory = {},
                         QObject *parent = nullptr);
  ~HostGameStore() override;

  QString location() const override { return location_; }
  void setLocation(const QString &location) override;
  void load(const QString &location, bool recover, Done<GameStoreLoad> done) override;
  void save(schema::NativeGameDocument document, std::optional<schema::NativeGameDocument> base,
            Done<GameStoreSaved> done) override;
  void saveAs(const QString &location, schema::NativeGameDocument document,
              Done<GameStoreSaved> done) override;
  void writeDraft(schema::NativeGameDocument document, Done<void> done) override;
  void discardDraft(Done<void> done) override;

  // Replaces the host, for a reconnect or a sign-in. Returns at once. Pending
  // document calls complete with Errc::Cancelled: their outcome is unknown.
  // The mutation id of an unknown save survives, so a retry replays.
  void setHost(std::shared_ptr<GameHost> host);
  std::shared_ptr<GameHost> host() const { return host_; }

  // The revision the next save compares against. Empty before a load.
  const std::string &baseRevision() const { return baseRevision_; }
  // True after the stored document was deleted. Every save then fails.
  bool deleted() const { return deleted_; }
  // Watch events from this editor's own instance that were dropped.
  int droppedEchoes() const { return droppedEchoes_; }
  // The workspaces of loaded games. Shared so an asset stage can outlive the store.
  std::shared_ptr<const GameWorkspaces> workspaces() const { return workspaces_; }

private:
  struct Pending {
    nodetool::Task task;
    // Completes the caller with an error instead of the lane result.
    std::function<void(nodetool::Error)> abort;
    // True for calls that reach the host. setHost aborts them.
    bool hostBound = false;
  };
  struct PendingMutation {
    std::string location;
    std::string base;
    schema::NativeGameDocument document;
    std::string id;
  };
  struct Loaded;

  template <class T>
  void run(std::function<nodetool::Result<T>(std::stop_token)> job, Done<T> done, bool hostBound);
  void fail(nodetool::Error error, Done<GameStoreSaved> done);
  void abortHostCalls();
  void subscribe();
  void onEvent(const nodetool::documents::DocumentEvent &event);
  void checkRevision();
  void markDeleted();
  std::string mutationIdFor(const schema::NativeGameDocument &document);
  void submitDraft();
  void dropPendingDraft();

  struct PendingDraft {
    QString path;
    QString location;
    schema::NativeGameDocument document;
    std::vector<Done<void>> done;
  };
  QString draftDirectory_;
  std::optional<PendingDraft> pendingDraft_;
  bool draftInFlight_ = false;

  std::shared_ptr<GameHost> host_;
  std::shared_ptr<GameWorkspaces> workspaces_ = std::make_shared<GameWorkspaces>();
  QString location_;
  std::string baseRevision_;
  bool deleted_ = false;
  std::optional<PendingMutation> pendingMutation_;
  std::uint64_t nextTask_ = 0;
  int droppedEchoes_ = 0;

  // Declaration order is destruction order in reverse: the watch and the
  // tasks go first, then the receiver, then the lane.
  std::unique_ptr<nodetool::Lane> lane_;
  // Shared because Op::then takes a shared receiver and holds it weakly.
  std::shared_ptr<nodetool::qt::Receiver> receiver_;
  std::map<std::uint64_t, Pending> pending_;
  nodetool::Subscription watch_;
};

} // namespace nodetool::game
