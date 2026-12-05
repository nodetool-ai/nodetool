#include "editor/host/HostGameStore.h"
#include "NativeGameJsonCodec.h"
#include "core/Error.h"
#include "document/Document.h"
#include "editor/host/GameHost.h"
#include <QDir>
#include <QFile>
#include <QPointer>
#include <QRegularExpression>
#include <QSaveFile>
#include <QRandomGenerator>
#include <algorithm>
#include <cstring>
#include <nodetool/core/lane.h>
#include <nodetool/qt/receiver.h>

namespace nodetool::game {

using nodetool::documents::DocumentKind;

namespace {

constexpr std::size_t kMaxDocumentBytes = 4 * 1024 * 1024;

// Lane worker only. These helpers touch no store state.
nodetool::Bytes bytesOf(const std::string &text) {
  std::vector<std::byte> out(text.size());
  if (!text.empty()) {
    std::memcpy(out.data(), text.data(), text.size());
  }
  return nodetool::Bytes(std::move(out));
}

std::string textOf(const nodetool::Bytes &bytes) {
  const auto view = bytes.view();
  return {reinterpret_cast<const char *>(view.data()), view.size()}; // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

std::optional<std::int64_t> revisionNumber(const std::string &revision) {
  if (revision.empty() || revision.size() > 18 ||
      !std::all_of(revision.begin(), revision.end(), [](char c) { return c >= '0' && c <= '9'; })) {
    return std::nullopt;
  }
  return std::stoll(revision);
}

// Decodes and validates a stored document. Invalid for a malformed body.
nodetool::Result<schema::NativeGameDocument> decodeDocument(const nodetool::Bytes &body) {
  if (body.size() > kMaxDocumentBytes) {
    return nodetool::Error{nodetool::Errc::Invalid, "Game document exceeds 4 MiB", {}};
  }
  try {
    auto json = Json::parse(textOf(body));
    // The fake backend answers the stored save input, {"document": candidate}.
    if (json.is_object() && json.contains("document") && json.at("document").is_object() &&
        !json.contains("scenes")) {
      json = json.at("document");
    }
    return validateDocumentTyped(json);
  } catch (const std::exception &e) {
    return nodetool::Error{nodetool::Errc::Invalid, e.what(), {}};
  }
}

// The NativeGame save input: {"document": candidate}, where the candidate
// carries the revision it writes, base + 1 (R3). Validates in process first (D4).
nodetool::Result<nodetool::Bytes> encodeSave(const schema::NativeGameDocument &document,
                                             const std::string &base) {
  const auto number = revisionNumber(base);
  if (!number) {
    return nodetool::Error{nodetool::Errc::Invalid, "The game has no integer base revision", base};
  }
  try {
    Json candidate = schema::toJson(document);
    (void)validateDocumentTyped(candidate);
    candidate["revision"] = *number + 1;
    return bytesOf(Json{{"document", std::move(candidate)}}.dump());
  } catch (const std::exception &e) {
    std::string message = e.what();
    if (const auto *error = dynamic_cast<const Error *>(&e); error && error->hasDetails()) {
      message += "\n" + Json::parse(error->details.raw).dump(2);
    }
    return nodetool::Error{nodetool::Errc::Invalid, std::move(message), {}};
  }
}

std::string newMutationId() {
  static constexpr char kHex[] = "0123456789abcdef";
  std::string id(32, '0');
  auto *random = QRandomGenerator::system();
  for (std::size_t half = 0; half < 2; ++half) {
    auto bits = random->generate64();
    for (std::size_t i = 0; i < 16; ++i) {
      id[half * 16 + i] = kHex[bits & 0xF];
      bits >>= 4;
    }
  }
  return id;
}

bool outcomeUnknown(nodetool::Errc code) {
  return code == nodetool::Errc::Cancelled || code == nodetool::Errc::Timeout ||
         code == nodetool::Errc::Offline;
}

bool validGameId(const QString &id) {
  static const QRegularExpression pattern(QStringLiteral("^[A-Za-z0-9_-]{1,128}$"));
  return pattern.match(id).hasMatch();
}

// Lane worker only. Every draft file of `gameId` with its base revision.
std::vector<std::pair<QString, std::string>> draftsOf(const QString &directory, const QString &gameId) {
  std::vector<std::pair<QString, std::string>> found;
  if (directory.isEmpty() || !validGameId(gameId)) {
    return found;
  }
  const QDir dir(directory);
  const auto prefix = gameId + QLatin1Char('.');
  const auto suffix = QStringLiteral(".draft.json");
  for (const auto &name : dir.entryList({prefix + QStringLiteral("*") + suffix}, QDir::Files)) {
    const auto revision = name.mid(prefix.size(), name.size() - prefix.size() - suffix.size()).toStdString();
    if (revisionNumber(revision)) {
      found.emplace_back(dir.filePath(name), revision);
    }
  }
  return found;
}

void removeDrafts(const QString &directory, const QString &gameId) {
  for (const auto &[path, revision] : draftsOf(directory, gameId)) {
    QFile::remove(path);
  }
}

} // namespace

DraftDisposition draftDisposition(const std::string &draftBase, const std::string &currentRevision) {
  return draftBase == currentRevision ? DraftDisposition::Recover : DraftDisposition::Conflict;
}

QString hostDraftPath(const QString &directory, const QString &gameId, const std::string &baseRevision) {
  if (directory.isEmpty() || !validGameId(gameId) || !revisionNumber(baseRevision)) {
    return {};
  }
  return QDir(directory).filePath(gameId + QLatin1Char('.') + QString::fromStdString(baseRevision) +
                                  QStringLiteral(".draft.json"));
}

struct HostGameStore::Loaded {
  GameStoreLoad load;
  std::string revision;
};

HostGameStore::HostGameStore(std::shared_ptr<GameHost> host, QString draftDirectory, QObject *parent)
    : GameStore(parent), host_(std::move(host)), draftDirectory_(std::move(draftDirectory)), lane_(std::make_unique<nodetool::Lane>(1)),
      receiver_(nodetool::qt::Receiver::create(this)) {}

HostGameStore::~HostGameStore() {
  watch_ = nodetool::Subscription{};
  pending_.clear();
  receiver_.reset();
  lane_->stop();
  GameHost::release(std::move(host_));
}

template <class T>
void HostGameStore::run(std::function<nodetool::Result<T>(std::stop_token)> job, Done<T> done,
                        bool hostBound) {
  const auto id = nextTask_++;
  QPointer<HostGameStore> self(this);
  // Shared by the lane completion and abort(): whichever runs first takes it.
  auto sink = std::make_shared<Done<T>>(std::move(done));
  auto task = lane_->submit<T>(nodetool::Priority::Interactive, std::move(job))
                  .then(receiver_, [self, id, sink](nodetool::Result<T> result) {
                    if (!self || !*sink) {
                      return;
                    }
                    // The Task ends after the callback, on this thread.
                    auto finished = self->pending_.extract(id);
                    auto callback = std::exchange(*sink, nullptr);
                    callback(std::move(result));
                  });
  pending_.emplace(id, Pending{std::move(task),
                               [sink](nodetool::Error error) {
                                 if (*sink) {
                                   auto callback = std::exchange(*sink, nullptr);
                                   callback(std::move(error));
                                 }
                               },
                               hostBound});
}

void HostGameStore::fail(nodetool::Error error, Done<GameStoreSaved> done) {
  run<GameStoreSaved>(
      [error = std::move(error)](std::stop_token) -> nodetool::Result<GameStoreSaved> { return error; },
      std::move(done), false);
}

void HostGameStore::setLocation(const QString &location) {
  if (location == location_) {
    return;
  }
  location_ = location;
  baseRevision_.clear();
  deleted_ = false;
  subscribe();
}

void HostGameStore::load(const QString &location, bool recover, Done<GameStoreLoad> done) {
  auto documents = host_ ? host_->documents() : nullptr;
  const std::string id = location.trimmed().toStdString();
  QPointer<HostGameStore> self(this);
  run<Loaded>(
      [documents, id, location, recover, draftDirectory = draftDirectory_](std::stop_token stop) -> nodetool::Result<Loaded> {
        if (!documents) {
          return nodetool::Error{nodetool::Errc::Offline, "No host is connected", {}};
        }
        if (id.empty()) {
          return nodetool::Error{nodetool::Errc::Invalid, "Choose a game to open", {}};
        }
        auto envelope = awaitOp(documents->load(DocumentKind::NativeGame, id), stop);
        if (!envelope) {
          return envelope.error();
        }
        auto document = decodeDocument(envelope.value().body);
        if (!document) {
          return document.error();
        }
        Loaded loaded{GameStoreLoad{.location = location.trimmed(),
                                    .document = document.value(),
                                    .base = document.value()},
                      envelope.value().revision.updatedAt};
        if (recover) {
          auto drafts = draftsOf(draftDirectory, location.trimmed());
          // The newest base wins when several drafts were left behind.
          std::sort(drafts.begin(), drafts.end(), [](const auto &a, const auto &b) {
            return *revisionNumber(a.second) < *revisionNumber(b.second);
          });
          if (!drafts.empty()) {
            const auto &[path, draftBase] = drafts.back();
            if (draftDisposition(draftBase, loaded.revision) == DraftDisposition::Conflict) {
              loaded.load.draftConflict = true;
            } else {
              QFile file(path);
              if (file.open(QIODevice::ReadOnly) && file.size() <= static_cast<qint64>(kMaxDocumentBytes)) {
                auto draft = decodeDocument(nodetool::Bytes(
                    [&] {
                      const auto bytes = file.readAll();
                      std::vector<std::byte> out(static_cast<std::size_t>(bytes.size()));
                      std::memcpy(out.data(), bytes.constData(), out.size());
                      return out;
                    }()));
                if (draft) {
                  loaded.load.document = std::move(draft).value();
                  loaded.load.recovered = true;
                }
              }
            }
          }
        }
        return loaded;
      },
      [self, done = std::move(done)](nodetool::Result<Loaded> result) {
        if (!result) {
          done(result.error());
          return;
        }
        if (self) {
          if (self->location_ != result.value().load.location) {
            self->pendingMutation_.reset();
          }
          const bool moved = self->location_ != result.value().load.location;
          self->location_ = result.value().load.location;
          self->baseRevision_ = result.value().revision;
          self->deleted_ = false;
          if (moved) {
            self->subscribe();
          }
        }
        done(std::move(result.value().load));
      },
      true);
}

std::string HostGameStore::mutationIdFor(const schema::NativeGameDocument &document) {
  const auto location = location_.toStdString();
  if (pendingMutation_ && pendingMutation_->location == location &&
      pendingMutation_->base == baseRevision_ && pendingMutation_->document == document) {
    return pendingMutation_->id;
  }
  pendingMutation_ = PendingMutation{location, baseRevision_, document, newMutationId()};
  return pendingMutation_->id;
}

void HostGameStore::save(schema::NativeGameDocument document,
                         std::optional<schema::NativeGameDocument> base, Done<GameStoreSaved> done) {
  (void)base;
  if (location_.isEmpty()) {
    fail(nodetool::Error{nodetool::Errc::NotFound, "Open a game first", {}}, std::move(done));
    return;
  }
  if (deleted_) {
    fail(nodetool::Error{nodetool::Errc::NotFound, "The game was deleted. Saving is blocked.", {}},
         std::move(done));
    return;
  }
  // The save writes the newest document, so a draft still waiting is stale.
  dropPendingDraft();
  auto documents = host_ ? host_->documents() : nullptr;
  const auto mutationId = mutationIdFor(document);
  const auto location = location_;
  const auto baseRevision = baseRevision_;
  QPointer<HostGameStore> self(this);
  run<nodetool::documents::SaveResult>(
      [documents, id = location.toStdString(), mutationId, baseRevision,
       document = std::move(document)](std::stop_token stop) -> nodetool::Result<nodetool::documents::SaveResult> {
        if (!documents) {
          return nodetool::Error{nodetool::Errc::Offline, "No host is connected", {}};
        }
        auto body = encodeSave(document, baseRevision);
        if (!body) {
          return body.error();
        }
        nodetool::documents::SaveRequest request{DocumentKind::NativeGame, id, mutationId,
                                                 {baseRevision, 0}, std::move(body).value(), {}};
        return awaitOp(documents->save(std::move(request)), stop);
      },
      [self, location, mutationId, done = std::move(done)](nodetool::Result<nodetool::documents::SaveResult> result) {
        if (self && self->location_ == location) {
          const bool sameMutation = self->pendingMutation_ && self->pendingMutation_->id == mutationId;
          if (result) {
            self->baseRevision_ = result.value().revision.updatedAt;
            if (sameMutation) {
              self->pendingMutation_.reset();
            }
          } else if (!outcomeUnknown(result.error().code) && sameMutation) {
            // A refused payload never replays. Keep the id only while the outcome is unknown.
            self->pendingMutation_.reset();
          }
          if (result) {
            self->run<void>(
                [directory = self->draftDirectory_, location](std::stop_token) -> nodetool::Result<void> {
                  removeDrafts(directory, location);
                  return {};
                },
                [](nodetool::Result<void>) {}, false);
            emit self->changed(location, false);
          } else if (result.error().code == nodetool::Errc::Conflict) {
            emit self->changed(location, true);
          } else if (result.error().code == nodetool::Errc::NotFound) {
            self->markDeleted();
          }
        }
        if (!result) {
          auto error = result.error();
          if (error.code == nodetool::Errc::Conflict) {
            error.message = "The game changed on the server. Reload before saving.";
          }
          done(std::move(error));
          return;
        }
        done(GameStoreSaved{.location = location});
      },
      true);
}

void HostGameStore::saveAs(const QString &location, schema::NativeGameDocument document,
                           Done<GameStoreSaved> done) {
  (void)location;
  (void)document;
  fail(nodetool::Error{nodetool::Errc::Unsupported, "Save As is not available for a game on the server", {}},
       std::move(done));
}

void HostGameStore::writeDraft(schema::NativeGameDocument document, Done<void> done) {
  const auto path = hostDraftPath(draftDirectory_, location_, baseRevision_);
  if (path.isEmpty()) {
    run<void>([](std::stop_token) -> nodetool::Result<void> { return {}; }, std::move(done), false);
    return;
  }
  if (pendingDraft_ && pendingDraft_->path != path) {
    // A draft for another base or game is that document's newest state. Write it first.
    submitDraft();
  }
  if (!pendingDraft_) {
    pendingDraft_.emplace(PendingDraft{path, location_, std::move(document), {}});
  } else {
    pendingDraft_->document = std::move(document);
  }
  pendingDraft_->done.push_back(std::move(done));
  if (!draftInFlight_) {
    submitDraft();
  }
}

void HostGameStore::submitDraft() {
  if (!pendingDraft_) {
    return;
  }
  auto draft = std::move(*pendingDraft_);
  pendingDraft_.reset();
  draftInFlight_ = true;
  QPointer<HostGameStore> self(this);
  run<void>(
      [path = draft.path, directory = draftDirectory_, location = draft.location,
       document = std::move(draft.document)](std::stop_token) -> nodetool::Result<void> {
        // One draft per game: a draft of an older base is replaced.
        removeDrafts(directory, location);
        if (!QDir().mkpath(directory)) {
          return nodetool::Error{nodetool::Errc::Internal, "Cannot create the draft folder", {}};
        }
        QSaveFile file(path);
        const auto bytes = QByteArray::fromStdString(schema::toJson(document).dump(2));
        if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit()) {
          return nodetool::Error{nodetool::Errc::Internal, "Cannot write the draft", {}};
        }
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
      },
      false);
}

void HostGameStore::dropPendingDraft() {
  if (!pendingDraft_) {
    return;
  }
  auto waiting = std::move(pendingDraft_->done);
  pendingDraft_.reset();
  run<void>(
      [](std::stop_token) -> nodetool::Result<void> {
        return nodetool::Error{nodetool::Errc::Cancelled, "draft replaced by a save", {}};
      },
      [waiting = std::move(waiting)](nodetool::Result<void> result) {
        for (const auto &done : waiting) {
          done(result);
        }
      },
      false);
}

void HostGameStore::discardDraft(Done<void> done) {
  dropPendingDraft();
  run<void>(
      [directory = draftDirectory_, location = location_](std::stop_token) -> nodetool::Result<void> {
        removeDrafts(directory, location);
        return {};
      },
      std::move(done), false);
}

void HostGameStore::abortHostCalls() {
  std::vector<std::function<void(nodetool::Error)>> aborted;
  for (auto it = pending_.begin(); it != pending_.end();) {
    if (!it->second.hostBound) {
      ++it;
      continue;
    }
    aborted.push_back(std::move(it->second.abort));
    // Destroying the Task silences its completion and stops its lane job.
    it = pending_.erase(it);
  }
  // Completions run later, never inside the call.
  for (auto &abort : aborted) {
    receiver_->post([abort = std::move(abort)] {
      abort(nodetool::Error{nodetool::Errc::Cancelled,
                            "The connection changed. The outcome of the last call is unknown.", {}});
    });
  }
}

void HostGameStore::setHost(std::shared_ptr<GameHost> host) {
  abortHostCalls();
  watch_ = nodetool::Subscription{};
  auto old = std::exchange(host_, std::move(host));
  GameHost::release(std::move(old));
  subscribe();
  // Changes made while the store had no connection arrive as no event.
  if (!location_.isEmpty() && !baseRevision_.empty()) {
    checkRevision();
  }
}

void HostGameStore::subscribe() {
  watch_ = nodetool::Subscription{};
  auto documents = host_ ? host_->documents() : nullptr;
  if (!documents || location_.isEmpty()) {
    return;
  }
  QPointer<HostGameStore> self(this);
  watch_ = documents->watch(DocumentKind::NativeGame, location_.toStdString(), receiver_,
                            [self](const nodetool::documents::DocumentEvent &event) {
                              if (self) {
                                self->onEvent(event);
                              }
                            });
}

void HostGameStore::markDeleted() {
  if (deleted_) {
    return;
  }
  deleted_ = true;
  pendingMutation_.reset();
  emit removed(location_);
}

void HostGameStore::onEvent(const nodetool::documents::DocumentEvent &event) {
  using nodetool::documents::ChangeEvent;
  if (location_.isEmpty() || (!event.id.empty() && event.id != location_.toStdString())) {
    return;
  }
  const auto documents = host_ ? host_->documents() : nullptr;
  if (documents && !event.writerInstance.empty() && event.writerInstance == documents->instanceId()) {
    ++droppedEchoes_;
    return;
  }
  if (event.event == ChangeEvent::Deleted) {
    markDeleted();
    return;
  }
  if (event.event == ChangeEvent::Resync || event.revision.updatedAt.empty()) {
    checkRevision();
    return;
  }
  if (event.revision.updatedAt == baseRevision_) {
    // The store already holds this revision: its own save, reported without a writer.
    return;
  }
  emit changed(location_, true);
}

void HostGameStore::checkRevision() {
  auto documents = host_ ? host_->documents() : nullptr;
  const auto location = location_;
  QPointer<HostGameStore> self(this);
  // The lane keeps call order, so a running save lands before this load
  // reads the revision.
  run<std::string>(
      [documents, id = location.toStdString()](std::stop_token stop) -> nodetool::Result<std::string> {
        if (!documents) {
          return nodetool::Error{nodetool::Errc::Offline, "No host is connected", {}};
        }
        auto envelope = awaitOp(documents->load(DocumentKind::NativeGame, id), stop);
        if (!envelope) {
          return envelope.error();
        }
        return envelope.value().revision.updatedAt;
      },
      [self, location](nodetool::Result<std::string> revision) {
        if (!self || self->location_ != location) {
          return;
        }
        if (!revision) {
          if (revision.error().code == nodetool::Errc::NotFound) {
            self->markDeleted();
          }
          return;
        }
        if (revision.value() != self->baseRevision_) {
          emit self->changed(location, true);
        }
      },
      true);
}

} // namespace nodetool::game
