#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include <nodetool/qt/receiver.h>
#include <QObject>
#include <QPointer>
#include <QString>
#include <cstdint>
#include <functional>
#include <memory>
#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <stop_token>
#include <vector>

namespace nodetool::game {

// The directory that a manifest's asset paths resolve against, and the stage
// generation it belongs to.
struct StagedAssets {
  QString root;
  std::uint64_t generation = 0;
};

// The PreparedAssets manifest of a document's asset list. Pure function.
std::vector<AssetManifestEntry> assetManifestOf(const schema::NativeGameDocument &document);

// Turns a document's asset manifest into a verified directory and runs the
// asset load against it (game-editor-migration A2). File mode is
// FileGameAssetStage. A later host mode places MediaStore leases in a session
// directory.
//
// Thread affinity: UI thread only. Staging and the load work run on one lane
// worker. Lane jobs capture values only, never the stage. Completions capture
// a QPointer to the stage and run on the UI thread.
//
// Ownership and destruction: EditorController owns the stage. A new load, a
// change of directory, cancel() and destruction replace the one Task: the old
// work sees a stop request and its completion never runs. Destruction then
// drops the receiver, then stops the lane. A job still running when the lane
// stops finishes on the retained worker, with only its own captures.
class GameAssetStage : public QObject {
  Q_OBJECT
public:
  template <class T> using Done = std::function<void(nodetool::Result<T>)>;
  // Runs on the lane worker. It must poll `stop` and return soon after a stop
  // request.
  template <class T>
  using Work = std::function<nodetool::Result<T>(const StagedAssets &, std::stop_token)>;

  explicit GameAssetStage(QObject *parent = nullptr);
  ~GameAssetStage() override;

  // The document location. Empty for a document that was never saved. A
  // location in another directory cancels the running load and starts a new
  // generation. One in the same directory keeps both.
  virtual void setLocation(const QString &location) = 0;
  // The directory the current document's assets resolve against. Empty when
  // the stage has none.
  QString root() const { return root_; }
  // Advances on every load, cancel and change of directory.
  std::uint64_t generation() const { return generation_; }
  // Keeps the files of the current generation valid while the holder lives,
  // past the end of the generation. File mode needs none and returns null.
  virtual std::shared_ptr<const void> pin() const { return nullptr; }
  // The directory whose files pin() keeps valid. The external player reads
  // the document from there. File mode: the root.
  virtual QString pinnedRoot() const { return root_; }
  // True while a load has not completed and was not cancelled.
  bool busy() const { return task_.pending(); }

  // Stages `manifest`, then runs `work` with the staged root. Cancels the
  // previous load. `done` runs on the UI thread unless the load is cancelled
  // first.
  template <class T>
  void load(std::vector<AssetManifestEntry> manifest, Work<T> work, Done<T> done);
  // Stops the running load. Its completion never runs.
  void cancel();
  // Blocks until the lane ran every job queued before the call. A completion
  // of those jobs is then queued on the UI thread, not yet delivered. Tests
  // use it to order a completion against a later call.
  void waitForLane();

protected:
  // Runs on the lane worker. Captures values only.
  using Stager = std::function<nodetool::Result<StagedAssets>(
      const std::vector<AssetManifestEntry> &, StagedAssets, std::stop_token)>;
  // UI thread. Returns the staging step for the current location.
  virtual Stager stager() const = 0;
  // UI thread. Sets the root and starts a new generation.
  void resetRoot(QString root);
  // UI thread. The current generation ends: a load, a cancel or a change of
  // directory follows. The host stage drops its leases here.
  virtual void releaseGeneration() {}

private:
  QString root_;
  std::uint64_t generation_ = 0;

  // Declaration order is destruction order in reverse: the task goes first,
  // then the receiver, then the lane.
  std::unique_ptr<nodetool::Lane> lane_;
  // Shared because Op::then takes a shared receiver and holds it weakly.
  std::shared_ptr<nodetool::qt::Receiver> receiver_;
  nodetool::Task task_;
};

// File mode: the root is the document's directory. Nothing is copied.
//
// Thread affinity, ownership and destruction: as GameAssetStage.
class FileGameAssetStage final : public GameAssetStage {
  Q_OBJECT
public:
  using GameAssetStage::GameAssetStage;
  void setLocation(const QString &location) override;

protected:
  Stager stager() const override;
};

template <class T>
void GameAssetStage::load(std::vector<AssetManifestEntry> manifest, Work<T> work, Done<T> done) {
  releaseGeneration();
  ++generation_;
  const StagedAssets current{root_, generation_};
  QPointer<GameAssetStage> self(this);
  auto job = [stage = stager(), manifest = std::move(manifest), work = std::move(work),
              current](std::stop_token stop) -> nodetool::Result<T> {
    auto staged = stage(manifest, current, stop);
    if (!staged) {
      return staged.error();
    }
    if (stop.stop_requested()) {
      return nodetool::Error{nodetool::Errc::Cancelled, "asset load cancelled", {}};
    }
    return work(staged.value(), stop);
  };
  const auto generation = generation_;
  // Assigning the Task silences and stops the previous load.
  task_ = lane_->submit<T>(nodetool::Priority::Default, std::move(job))
              .then(receiver_, [self, generation, done = std::move(done)](nodetool::Result<T> result) {
                if (!self || self->generation_ != generation) {
                  return;
                }
                // The Task ends after the callback, on this thread. `done` may start a new load.
                auto finished = std::move(self->task_);
                done(std::move(result));
              });
}

} // namespace nodetool::game
