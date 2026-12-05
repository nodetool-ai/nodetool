#pragma once
#include "editor/host/GameStore.h"
#include <cstdint>
#include <map>
#include <memory>
#include <vector>

namespace nodetool {
class Lane;
} // namespace nodetool

namespace nodetool::qt {
class Receiver;
} // namespace nodetool::qt

namespace nodetool::game {

// A game document stored as a JSON file. The draft is `<path>.draft.json`
// beside it (game-editor-migration A1b).
//
// Thread affinity: UI thread only. Every file read and write runs on one lane
// worker, in call order. Lane jobs capture values only, never the store.
// Completions capture a QPointer to the store and run on the UI thread.
//
// Ownership and destruction: EditorController owns the store. Destruction
// first submits a waiting draft and waits up to 10 s until the lane ran every
// queued write, so no requested write is lost at exit. Then it silences every
// pending completion (tasks_), drops the receiver and stops the lane.
class FileGameStore final : public GameStore {
  Q_OBJECT
public:
  explicit FileGameStore(QObject *parent = nullptr);
  ~FileGameStore() override;

  QString location() const override { return location_; }
  void setLocation(const QString &location) override;
  void load(const QString &location, bool recover, Done<GameStoreLoad> done) override;
  void save(schema::NativeGameDocument document, std::optional<schema::NativeGameDocument> base,
            Done<GameStoreSaved> done) override;
  void saveAs(const QString &location, schema::NativeGameDocument document,
              Done<GameStoreSaved> done) override;
  void writeDraft(schema::NativeGameDocument document, Done<void> done) override;
  void discardDraft(Done<void> done) override;
  // Unsupported: a file-mode draft never opens as a conflict.
  void exportConflictDraft(const QString &target, Done<void> done) override;

  static QString draftPathFor(const QString &location);

private:
  struct PendingDraft {
    QString location;
    schema::NativeGameDocument document;
    std::vector<Done<void>> done;
  };

  template <class T, class F> void run(F work, Done<T> done);
  void dropPendingDraft();
  void submitDraft();
  // Writes the waiting draft outside the coalescing chain. The lane keeps
  // call order, so it lands after any draft in flight.
  void submitWaitingDraftNow();

  QString location_;
  // Advances on every location change, so a late saveAs cannot adopt a stale path.
  std::uint64_t locationGeneration_ = 0;
  std::optional<PendingDraft> pendingDraft_;
  bool draftInFlight_ = false;
  std::uint64_t nextTask_ = 0;

  // Declaration order is destruction order in reverse: the tasks go first,
  // then the receiver, then the lane.
  std::unique_ptr<nodetool::Lane> lane_;
  // Shared because Op::then takes a shared receiver and holds it weakly.
  std::shared_ptr<nodetool::qt::Receiver> receiver_;
  std::map<std::uint64_t, nodetool::Task> tasks_;
};

} // namespace nodetool::game
