#include "editor/host/FileGameStore.h"
#include "core/Error.h"
#include "document/Document.h"
#include "NativeGameJsonCodec.h"
#include <nodetool/qt/receiver.h>
#include <QFile>
#include <QFileInfo>
#include <QPointer>
#include <QSaveFile>
#include <algorithm>
#include <chrono>
#include <future>
#include <nodetool/core/lane.h>

namespace nodetool::game {
namespace {

constexpr qint64 kMaxDocumentBytes = 4 * 1024 * 1024;

// Lane worker only. These helpers touch no store state.
Json readDocumentJson(const QString &path) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly) || file.size() > kMaxDocumentBytes) {
    throw Error("file_error", "Cannot read bounded game document");
  }
  return Json::parse(file.readAll().toStdString());
}

void writeDocumentJson(const QString &path, const Json &value) {
  QSaveFile file(path);
  if (!file.open(QIODevice::WriteOnly)) {
    throw Error("file_error", "Cannot write game document");
  }
  const auto bytes = QByteArray::fromStdString(value.dump(2));
  if (file.write(bytes) != bytes.size() || !file.commit()) {
    throw Error("file_error", "Atomic document save failed");
  }
}

schema::NativeGameDocument readDocument(const QString &path) {
  return validateDocumentTyped(readDocumentJson(path));
}

const std::string &documentIdOf(const schema::NativeGameDocument &doc) {
  static const std::string empty;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return doc3d->id;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return doc2d->id;
  }
  return empty;
}

std::int64_t documentRevisionOf(const schema::NativeGameDocument &doc) {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return std::max<std::int64_t>(0, doc3d->revision);
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return std::max<std::int64_t>(0, doc2d->revision);
  }
  return 0;
}

// Keeps the editor's error codes: conflict, validation and file errors.
nodetool::Error storeError(const std::exception &e) {
  std::string message = e.what();
  nodetool::Errc code = nodetool::Errc::Invalid;
  if (const auto *error = dynamic_cast<const Error *>(&e)) {
    if (error->hasDetails()) {
      message += "\n" + Json::parse(error->details.raw).dump(2);
    }
    if (error->code == "conflict") {
      code = nodetool::Errc::Conflict;
    } else if (error->code == "file_error") {
      code = nodetool::Errc::NotFound;
    }
  }
  return nodetool::Error{code, std::move(message), {}};
}

template <class F> auto guarded(F work) {
  return [work = std::move(work)](std::stop_token) mutable -> decltype(work()) {
    try {
      return work();
    } catch (const std::exception &e) {
      return storeError(e);
    }
  };
}

} // namespace

FileGameStore::FileGameStore(QObject *parent)
    : GameStore(parent), lane_(std::make_unique<nodetool::Lane>(1)),
      receiver_(nodetool::qt::Receiver::create(this)) {}

FileGameStore::~FileGameStore() {
  // Writes the user asked for must land before the process can exit. Submit
  // the waiting draft, then wait until the lane ran every queued job. The
  // completions stay queued on this thread and die with the receiver.
  submitWaitingDraftNow();
  auto drained = std::make_shared<std::promise<void>>();
  auto done = drained->get_future();
  if (lane_->post(nodetool::Priority::Interactive,
                  [drained](std::stop_token) { drained->set_value(); })) {
    done.wait_for(std::chrono::seconds(10));
  }
}

QString FileGameStore::draftPathFor(const QString &location) {
  return location + QStringLiteral(".draft.json");
}

template <class T, class F> void FileGameStore::run(F work, Done<T> done) {
  const auto id = nextTask_++;
  QPointer<FileGameStore> self(this);
  auto task = lane_->submit<T>(nodetool::Priority::Interactive, guarded(std::move(work)))
                  .then(receiver_, [self, id, done = std::move(done)](nodetool::Result<T> result) {
                    if (!self) {
                      return;
                    }
                    // The Task ends after the callback, on this thread.
                    auto finished = self->tasks_.extract(id);
                    done(std::move(result));
                  });
  tasks_.emplace(id, std::move(task));
}

void FileGameStore::setLocation(const QString &location) {
  location_ = location.isEmpty() ? QString{} : QFileInfo(location).absoluteFilePath();
  ++locationGeneration_;
}

void FileGameStore::load(const QString &location, bool recover, Done<GameStoreLoad> done) {
  const QString path = QFileInfo(location).absoluteFilePath();
  QPointer<FileGameStore> self(this);
  run<GameStoreLoad>(
      [path, recover]() -> nodetool::Result<GameStoreLoad> {
        GameStoreLoad loaded{.location = path, .document = readDocument(path), .base = {}};
        loaded.base = loaded.document;
        const auto draftPath = draftPathFor(path);
        if (recover && QFile::exists(draftPath)) {
          auto pending = readDocument(draftPath);
          if (documentIdOf(pending) == documentIdOf(loaded.base) &&
              documentRevisionOf(pending) >= documentRevisionOf(loaded.base)) {
            loaded.document = std::move(pending);
            loaded.recovered = true;
          }
        }
        return loaded;
      },
      [self, done = std::move(done)](nodetool::Result<GameStoreLoad> result) {
        if (self && result) {
          self->location_ = result.value().location;
          ++self->locationGeneration_;
        }
        done(std::move(result));
      });
}

void FileGameStore::save(schema::NativeGameDocument document,
                         std::optional<schema::NativeGameDocument> base,
                         Done<GameStoreSaved> done) {
  if (location_.isEmpty()) {
    run<GameStoreSaved>(
        []() -> nodetool::Result<GameStoreSaved> {
          return nodetool::Error{nodetool::Errc::NotFound, "Choose a save path", {}};
        },
        std::move(done));
    return;
  }
  // The save writes the newest document, so a draft still waiting is stale.
  dropPendingDraft();
  const QString path = location_;
  QPointer<FileGameStore> self(this);
  run<GameStoreSaved>(
      [path, document = std::move(document),
       base = std::move(base)]() -> nodetool::Result<GameStoreSaved> {
        if (QFile::exists(path)) {
          bool changedExternally = !base.has_value();
          if (!changedExternally) {
            try {
              changedExternally = readDocument(path) != *base;
            } catch (const Error &err) {
              if (err.code == "file_error") {
                throw;
              }
              changedExternally = true;
            } catch (...) {
              changedExternally = true;
            }
          }
          if (changedExternally) {
            throw Error("conflict", "Saved document changed externally. Reopen before saving.");
          }
        }
        writeDocumentJson(path, schema::toJson(document));
        QFile::remove(draftPathFor(path));
        return GameStoreSaved{.location = path};
      },
      [self, path, done = std::move(done)](nodetool::Result<GameStoreSaved> result) {
        if (self) {
          if (result) {
            emit self->changed(path, false);
          } else if (result.error().code == nodetool::Errc::Conflict) {
            emit self->changed(path, true);
          }
        }
        done(std::move(result));
      });
}

void FileGameStore::saveAs(const QString &location, schema::NativeGameDocument document,
                           Done<GameStoreSaved> done) {
  const QString path = QFileInfo(location).absoluteFilePath();
  if (path == location_) {
    dropPendingDraft();
  }
  const auto generation = locationGeneration_;
  QPointer<FileGameStore> self(this);
  run<GameStoreSaved>(
      [path, document = std::move(document)]() -> nodetool::Result<GameStoreSaved> {
        writeDocumentJson(path, schema::toJson(document));
        QFile::remove(draftPathFor(path));
        return GameStoreSaved{.location = path};
      },
      [self, path, generation, done = std::move(done)](nodetool::Result<GameStoreSaved> result) {
        if (self && result) {
          if (self->locationGeneration_ == generation) {
            self->location_ = path;
            ++self->locationGeneration_;
          }
          emit self->changed(path, false);
        }
        done(std::move(result));
      });
}

void FileGameStore::writeDraft(schema::NativeGameDocument document, Done<void> done) {
  if (location_.isEmpty()) {
    run<void>([]() -> nodetool::Result<void> { return {}; }, std::move(done));
    return;
  }
  // A newer draft replaces the waiting one of the same location. A draft
  // still waiting for another location is that document's newest unsaved
  // state, so it is written there first.
  if (pendingDraft_ && pendingDraft_->location != location_) {
    submitWaitingDraftNow();
  }
  if (!pendingDraft_) {
    pendingDraft_.emplace(PendingDraft{.location = location_, .document = std::move(document)});
  } else {
    pendingDraft_->document = std::move(document);
  }
  pendingDraft_->done.push_back(std::move(done));
  if (!draftInFlight_) {
    submitDraft();
  }
}

void FileGameStore::submitWaitingDraftNow() {
  if (!pendingDraft_) {
    return;
  }
  auto draft = std::move(*pendingDraft_);
  pendingDraft_.reset();
  run<void>(
      [path = draftPathFor(draft.location),
       document = std::move(draft.document)]() -> nodetool::Result<void> {
        writeDocumentJson(path, schema::toJson(document));
        return {};
      },
      [waiting = std::move(draft.done)](nodetool::Result<void> result) {
        for (const auto &done : waiting) {
          done(result);
        }
      });
}

void FileGameStore::submitDraft() {
  if (!pendingDraft_) {
    return;
  }
  auto draft = std::move(*pendingDraft_);
  pendingDraft_.reset();
  draftInFlight_ = true;
  QPointer<FileGameStore> self(this);
  run<void>(
      [path = draftPathFor(draft.location),
       document = std::move(draft.document)]() -> nodetool::Result<void> {
        writeDocumentJson(path, schema::toJson(document));
        return {};
      },
      [self, waiting = std::move(draft.done)](nodetool::Result<void> result) {
        for (const auto &done : waiting) {
          done(result);
        }
        if (self) {
          self->draftInFlight_ = false;
          self->submitDraft();
        }
      });
}

void FileGameStore::dropPendingDraft() {
  if (!pendingDraft_ || pendingDraft_->location != location_) {
    return;
  }
  auto waiting = std::move(pendingDraft_->done);
  pendingDraft_.reset();
  run<void>(
      []() -> nodetool::Result<void> {
        return nodetool::Error{nodetool::Errc::Cancelled, "draft replaced by a save", {}};
      },
      [waiting = std::move(waiting)](nodetool::Result<void> result) {
        for (const auto &done : waiting) {
          done(result);
        }
      });
}

void FileGameStore::discardDraft(Done<void> done) {
  dropPendingDraft();
  const QString path = location_;
  run<void>(
      [path]() -> nodetool::Result<void> {
        if (!path.isEmpty()) {
          QFile::remove(draftPathFor(path));
        }
        return {};
      },
      std::move(done));
}

void FileGameStore::exportConflictDraft(const QString &target, Done<void> done) {
  (void)target;
  run<void>(
      []() -> nodetool::Result<void> {
        return nodetool::Error{nodetool::Errc::Unsupported, "A file draft has no conflict copy", {}};
      },
      std::move(done));
}

} // namespace nodetool::game
