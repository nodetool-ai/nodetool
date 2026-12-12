#pragma once
#include "NativeGameTypes.h"
#include <QObject>
#include <QString>
#include <functional>
#include <nodetool/core/result.h>
#include <optional>

namespace nodetool::game {

// The result of GameStore::load. `document` is what the editor shows: the
// stored document, or the draft when a draft was recovered. `base` is always
// the stored document, the base a later save compares against.
struct GameStoreLoad {
  QString location;
  schema::NativeGameDocument document;
  schema::NativeGameDocument base;
  bool recovered = false;
  // A draft exists, but it was written against a stored revision that is no
  // longer current. `document` is the stored document then, not the draft.
  bool draftConflict = false;
  // Where the store kept that draft. Empty when the store keeps none.
  QString conflictDraft;
};

struct GameStoreSaved {
  QString location;
};

// The seam between EditorController and the storage of one game document
// (game-editor-migration D2). FileGameStore stores a path on disk. A later
// HostGameStore stores through nodetool::documents.
//
// Thread affinity: UI thread only. Every call returns at once. Its completion
// runs later on the UI thread, never inside the call. A completion that the
// store drops (the store was destroyed) never runs. Document calls (load,
// save, saveAs) complete in the order they were made, and so do draft calls
// (writeDraft, discardDraft, exportConflictDraft). A store may run the two
// kinds on separate workers, so a draft call need not wait for a save.
class GameStore : public QObject {
  Q_OBJECT
public:
  template <class T> using Done = std::function<void(nodetool::Result<T>)>;

  explicit GameStore(QObject *parent = nullptr) : QObject(parent) {}
  ~GameStore() override = default;

  // The document the store reads and writes. Empty until a load or saveAs
  // succeeds, or until setLocation.
  virtual QString location() const = 0;
  // Adopts a location for a document the editor opened from memory. A draft
  // still waiting for the old location is written there, not dropped.
  virtual void setLocation(const QString &location) = 0;

  // Reads the document at `location`. With `recover`, a draft that belongs to
  // the same document and is not older replaces it. On success the store
  // adopts `location`.
  virtual void load(const QString &location, bool recover, Done<GameStoreLoad> done) = 0;
  // Writes `document` to the current location. Fails with Errc::Conflict when
  // the stored document no longer equals `base`. No base means the stored
  // document is not known, which is a conflict when one exists. Removes the
  // draft on success.
  virtual void save(schema::NativeGameDocument document,
                    std::optional<schema::NativeGameDocument> base,
                    Done<GameStoreSaved> done) = 0;
  // Writes `document` to `location` without a conflict check and adopts it.
  virtual void saveAs(const QString &location, schema::NativeGameDocument document,
                      Done<GameStoreSaved> done) = 0;
  // Records an unsaved document so that load can recover it. Writes are
  // coalesced: only the newest document of a burst is written. A failure
  // reaches `done`. A write the store drops completes with Errc::Cancelled.
  virtual void writeDraft(schema::NativeGameDocument document, Done<void> done) = 0;
  // Removes the draft of the current location.
  virtual void discardDraft(Done<void> done) = 0;
  // Copies the conflict draft of the last load to `target`. Errc::NotFound
  // when there is none, Errc::Unsupported for a store that keeps none.
  virtual void exportConflictDraft(const QString &target, Done<void> done) = 0;
  // Why every save is refused, for the notices bar. Empty for a writable store.
  virtual QString readOnlyReason() const { return {}; }

signals:
  // The stored document changed. `external` is true when a writer other than
  // this store changed it, as a save found.
  void changed(const QString &location, bool external);
  // The stored document was deleted. Every later save fails.
  void removed(const QString &location);
};

} // namespace nodetool::game
