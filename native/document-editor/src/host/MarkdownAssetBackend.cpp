// A Markdown document as Node models it (document editor PRD R11,
// docs/plans/native-apps/daemon.md 7.8): a `text/markdown` asset with a file
// in its project folder and versions in `text_document_versions`.
//
// The daemon has no text read method. The asset row comes from Rows::get and
// the bytes of the file from MediaStore, as a file under its media roots. Writes, versions and the asset change
// events go to the daemon (`store.generic.v1`).

#include "host/BackendUtil.h"
#include "host/DocumentBackend.h"

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/generic_ops.h>
#include <nodetool/daemon/text_documents.h>
#endif

#include <QCryptographicHash>
#include <QPointer>
#include <QStringList>
#include <QThreadPool>

#include <algorithm>
#include <filesystem>
#include <optional>
#include <span>
#include <vector>
#include <utility>

namespace nt::document_editor::host {

namespace {

using nodetool::Bytes;
using nodetool::Errc;
using nodetool::Error;
using nodetool::Priority;
using nodetool::Result;

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)

using Json = nlohmann::json;
using nodetool::daemon::Reply;

// The asset metadata key where the web editor caches block ids between
// sessions (R20, useMarkdownDocumentSync of the web app).
constexpr const char *kDocumentBlocksKey = "document_blocks";
// A Markdown file above this size is refused, not loaded into the editor.
constexpr std::uint64_t kMaxTextBytes = 64ULL * 1024 * 1024;
// How many revisions of own writes the echo filter remembers.
constexpr qsizetype kOwnRevisions = 16;

QString textOf(const Json &object, const char *key) {
    if (!object.is_object()) {
        return {};
    }
    const auto found = object.find(key);
    return found != object.end() && found->is_string() ? QString::fromStdString(found->get<std::string>())
                                                         : QString{};
}

Json parseRow(const Bytes &bytes) {
    const auto view = bytes.view();
    return Json::parse(
        std::string_view(
            reinterpret_cast<const char *>(view.data()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
            view.size()),
        nullptr, false);
}

bool isMarkdownAsset(const Json &row) {
    const QString name = textOf(row, "name").toLower();
    return textOf(row, "content_type") == QStringLiteral("text/markdown") || name.endsWith(QStringLiteral(".md")) ||
           name.endsWith(QStringLiteral(".markdown"));
}

// `metadata.document_blocks.blocks` as the JSON array DocumentController::loadDocument reads.
QString storedBlockIds(const Json &row) {
    if (!row.is_object() || !row.contains("metadata") || !row["metadata"].is_object()) {
        return {};
    }
    const Json &metadata = row["metadata"];
    const auto cache = metadata.find(kDocumentBlocksKey);
    if (cache == metadata.end() || !cache->is_object() || !cache->contains("blocks") || !(*cache)["blocks"].is_array()) {
        return {};
    }
    Json blocks = Json::array();
    for (const Json &entry : (*cache)["blocks"]) {
        if (entry.is_object() && entry.contains("id") && entry["id"].is_string() && entry.contains("hash") &&
            entry["hash"].is_string()) {
            blocks.push_back({{"id", entry["id"]}, {"hash", entry["hash"]}});
        }
    }
    return blocks.empty() ? QString{} : QString::fromStdString(blocks.dump());
}

// The cache the web editor writes: `{version: 1, blocks: [{id, hash}]}`.
Json blockIdCache(const QVector<KnownMarkdownBlock> &blocks) {
    Json list = Json::array();
    for (const auto &block : blocks) {
        if (block.hash.has_value()) {
            list.push_back({{"id", block.id.toStdString()}, {"hash", block.hash->toStdString()}});
        }
    }
    return {{"version", 1}, {"blocks", std::move(list)}};
}

std::filesystem::path pathFromUtf8(const QString &text) {
    const QByteArray utf8 = text.toUtf8();
    return std::filesystem::path(std::u8string_view(
        reinterpret_cast<const char8_t *>(utf8.constData()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        static_cast<std::size_t>(utf8.size())));
}

// The file of an asset under the media roots: its stored `workspace_path`
// inside the one root that holds it. The daemon answers no folder path to a
// client, so the roots the host granted are searched. Nullopt: no root holds
// it. Runs on a pool thread.
Result<std::optional<std::filesystem::path>> findProjectFile(
    const std::vector<std::filesystem::path> &roots, const std::filesystem::path &relative) {
    namespace fs = std::filesystem;
    if (relative.empty() || relative.is_absolute() ||
        std::find(relative.begin(), relative.end(), fs::path("..")) != relative.end()) {
        return Error{Errc::Invalid, "The stored path of the document leaves its project folder.", {}};
    }
    std::vector<fs::path> found;
    for (const auto &folder : roots) {
        std::error_code ec;
        const fs::path root = fs::canonical(folder, ec);
        if (ec) {
            continue;
        }
        const fs::path candidate = root / relative;
        // A link is another file: the document's own file is a regular file under the folder.
        if (fs::is_symlink(candidate, ec) || !fs::is_regular_file(candidate, ec)) {
            continue;
        }
        const fs::path canonical = fs::canonical(candidate, ec);
        if (!ec && std::find(found.begin(), found.end(), canonical) == found.end()) {
            found.push_back(canonical);
        }
    }
    if (found.size() > 1) {
        return Error{Errc::Conflict, "More than one project folder holds the path of the document.", {}};
    }
    if (found.empty()) {
        return std::optional<fs::path>{};
    }
    return std::optional<fs::path>{found.front()};
}

// Runs `work` on a thread of Qt's global pool and answers its result. A lane
// thread cannot read a lease (ByteReader::read wants a worker thread), and the
// UI thread must not block. The job holds only what `work` captured, so it can
// outlive the backend. Dropping the Op requests the stop.
template <class T, class F> nodetool::Op<T> runOnWorker(F work) {
    nodetool::Completion<T> completion;
    auto op = completion.operation();
    // Shared: QThreadPool wants a copyable function, and `work` can hold a lease, which moves only.
    auto shared = std::make_shared<F>(std::move(work));
    QThreadPool::globalInstance()->start([completion, shared]() mutable {
        if (completion.stopToken().stop_requested()) {
            return;
        }
        try {
            completion.complete((*shared)(completion.stopToken()));
        } catch (const std::exception &e) {
            completion.complete(Error{Errc::Internal, e.what(), {}});
        }
    });
    return op;
}

// Every byte of a lease as text. Runs on a pool thread.
Result<std::string> readAll(const nodetool::MediaLease &lease, std::stop_token stop) {
    const std::unique_ptr<nodetool::ByteReader> reader = lease.openReader();
    if (!reader) {
        return Error{Errc::Internal, "The file of the document cannot be read.", {}};
    }
    const std::uint64_t size = reader->size();
    if (size > kMaxTextBytes) {
        return Error{Errc::Invalid, "The document is too large to open.", {}};
    }
    std::string text(static_cast<std::size_t>(size), '\0');
    std::size_t offset = 0;
    while (offset < text.size()) {
        const auto got = reader->read(
            offset, std::as_writable_bytes(std::span<char>(text.data() + offset, text.size() - offset)), stop);
        if (!got) {
            return got.error();
        }
        if (got.value() == 0) {
            break;
        }
        offset += got.value();
    }
    text.resize(offset);
    return text;
}

// Thread affinity: UI thread only. Owned by DocumentEditorHost through
// std::unique_ptr<DocumentBackend>. The destructor ends the watch, cancels the
// operations in m_tasks, which requests the stop of a read on a pool thread.
class MarkdownAssetBackend final : public DocumentBackend {
public:
    explicit MarkdownAssetBackend(MarkdownAssetBackendOptions options)
        : m_options(std::move(options)), m_fullId(m_options.assetId) {}

    void load(LoadDone done) override {
        // A document that cannot be saved is not opened.
        if (const QString refusal = !readRefusal().isEmpty() ? readRefusal() : writeRefusal(); !refusal.isEmpty()) {
            done(false, {}, refusal);
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(
            m_options.rows->get(nodetool::rows::Kind::Asset, id(), Priority::Interactive)
                .then(m_options.receiver, [self, done = std::move(done)](Result<Bytes> res) mutable {
                    if (!self) {
                        return;
                    }
                    if (!res) {
                        done(false, {}, QString::fromStdString(res.error().message));
                        return;
                    }
                    const Json row = parseRow(res.value());
                    if (!row.is_object()) {
                        done(false, {}, QStringLiteral("Document %1 was not found.").arg(self->m_options.assetId));
                        return;
                    }
                    if (!isMarkdownAsset(row)) {
                        done(false, {}, QStringLiteral("%1 is not a Markdown document.").arg(textOf(row, "name")));
                        return;
                    }
                    if (const QString full = textOf(row, "id"); !full.isEmpty()) {
                        self->m_fullId = full;
                    }
                    BackendDocument document;
                    document.fileName = textOf(row, "name");
                    document.updatedAt = textOf(row, "updated_at");
                    document.knownBlocksJson = storedBlockIds(row);
                    if (row.contains("metadata") && row["metadata"].is_object() &&
                        row["metadata"].contains(kDocumentBlocksKey)) {
                        self->m_storedBlocks = row["metadata"][kDocumentBlocksKey];
                    }
                    self->readText(std::move(document), textOf(row, "workspace_path"), std::move(done));
                }));
    }

    void save(const DocumentSaveRequest &request, const QString & /*fileName*/, SaveCompletion done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            DocumentSaveResult res;
            res.retryable = false;
            res.error = refusal;
            done(res);
            return;
        }
        nodetool::daemon::TextWrite write;
        write.id = id();
        write.markdown = request.markdown.toUtf8().toStdString();
        // The daemon keeps the content this save replaces as an `autosave`
        // version, unless the newest version already holds it (7.8).
        write.cause = nodetool::daemon::TextCause{"autosave", {}};
        write.expectedUpdatedAt = request.expectedUpdatedAt.toStdString();
        if (request.expectedContentHash.has_value()) {
            write.expectedContentHash = request.expectedContentHash->toStdString();
        }

        ++m_writing;
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(nodetool::daemon::writeTextDocument(*m_options.daemon, std::move(write))
                          .then(m_options.receiver, [self, blocks = request.knownBlocks,
                                                     done = std::move(done)](Result<Reply> res) mutable {
                              if (!self) {
                                  return;
                              }
                              if (!res) {
                                  const Error &err = res.error();
                                  DocumentSaveResult out;
                                  out.conflict = (err.code == Errc::Conflict);
                                  out.retryable = err.retryable;
                                  // A null latestMarkdown makes DocumentSyncController load the latest
                                  // text, revision, and raw content hash via fetchLatest and merge.
                                  if (out.conflict && err.subject != "content_hash" && err.subject != "updated_at") {
                                      out.updatedAt = QString::fromStdString(err.subject);
                                  }
                                  out.error = QString::fromStdString(err.message);
                                  self->finishWrite();
                                  done(out);
                                  return;
                              }
                              const QString updatedAt = revisionOf(res.value().result);
                              const std::optional<QString> contentHash = contentHashOf(res.value().result);
                              self->rememberOwnRevision(updatedAt);
                              self->storeBlockIds(updatedAt, contentHash, blocks, std::move(done));
                          }));
    }

    void watch(ChangeHandler changed) override {
        m_watch = {};
        m_changed = std::move(changed);
        if (!m_options.daemon || !m_options.receiver) {
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        m_watch = m_options.daemon->watch(
            "asset", m_fullId.toStdString(), m_options.receiver,
            [self](const nodetool::daemon::wire::ChangeEvent &event) {
                if (self) {
                    self->handleEvent(event);
                }
            });
    }

    void metadata(MetadataDone done) override {
        if (!m_options.rows) {
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(m_options.rows->get(nodetool::rows::Kind::Asset, id(), Priority::Default)
                          .then(m_options.receiver, [self, done = std::move(done)](Result<Bytes> res) {
                              if (!self || !res) {
                                  return;
                              }
                              const QJsonDocument doc = QJsonDocument::fromJson(detail::bytesToQByteArray(res.value()));
                              if (doc.isObject()) {
                                  done(doc.object().toVariantMap());
                              }
                          }));
    }

    void listVersions(VersionsDone done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            done(false, {}, refusal);
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(nodetool::daemon::textDocumentVersions(*m_options.daemon, id())
                          .then(m_options.receiver, [self, done = std::move(done)](Result<Bytes> res) {
                              if (!self) {
                                  return;
                              }
                              if (!res) {
                                  done(false, {}, QString::fromStdString(res.error().message));
                                  return;
                              }
                              done(true, detail::parseSnapshotsJson(detail::bytesToQByteArray(res.value())), {});
                          }));
    }

    void getVersion(int version, VersionDone done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            done(false, {}, refusal);
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(nodetool::daemon::textDocumentVersion(*m_options.daemon, id(), version)
                          .then(m_options.receiver, [self, done = std::move(done)](Result<Bytes> res) {
                              if (!self) {
                                  return;
                              }
                              if (!res) {
                                  done(false, {}, QString::fromStdString(res.error().message));
                                  return;
                              }
                              done(true, textOf(parseRow(res.value()), "content"), {});
                          }));
    }

    void createVersion(Done done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            done(false, refusal);
            return;
        }
        settle(nodetool::daemon::createTextDocumentVersion(*m_options.daemon, id(), "manual"), std::move(done));
    }

    void renameVersion(int version, const QString &name, Done done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            done(false, refusal);
            return;
        }
        const QString trimmed = name.trimmed();
        settle(nodetool::daemon::renameTextDocumentVersion(
                   *m_options.daemon, id(), version,
                   trimmed.isEmpty() ? std::nullopt : std::optional<std::string>(trimmed.toStdString())),
               std::move(done));
    }

    void deleteVersion(int version, Done done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            done(false, refusal);
            return;
        }
        settle(nodetool::daemon::deleteTextDocumentVersion(*m_options.daemon, id(), version), std::move(done));
    }

    void restoreVersion(int version, Done done) override {
        if (const QString refusal = writeRefusal(); !refusal.isEmpty()) {
            done(false, refusal);
            return;
        }
        ++m_writing;
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(nodetool::daemon::restoreTextDocumentVersion(*m_options.daemon, id(), version)
                          .then(m_options.receiver, [self, done = std::move(done)](Result<Reply> res) {
                              if (!self) {
                                  return;
                              }
                              if (res) {
                                  self->rememberOwnRevision(revisionOf(res.value().result));
                              }
                              self->finishWrite();
                              done(res.has_value(), res ? QString{} : QString::fromStdString(res.error().message));
                          }));
    }

private:
    std::string id() const { return m_fullId.toStdString(); }

    static QString revisionOf(const Json &result) {
        return result.is_object() && result.contains("revision") ? textOf(result["revision"], "updatedAt") : QString{};
    }

    static std::optional<QString> contentHashOf(const Json &result) {
        if (!result.is_object() || !result.contains("revision")) {
            return std::nullopt;
        }
        const QString hash = textOf(result["revision"], "contentHash");
        return hash.isEmpty() ? std::nullopt : std::optional<QString>(hash);
    }

    // Empty when the asset row and the bytes of the file can be read.
    QString readRefusal() const {
        if (!m_options.rows) {
            return QStringLiteral("No document backend attached.");
        }
        if (!m_options.media) {
            return QStringLiteral("No media store is attached, so the file of the document cannot be read.");
        }
        return {};
    }

    // Empty when the daemon serves the writes and the versions.
    QString writeRefusal() const {
        if (!m_options.daemon) {
            return QStringLiteral("Markdown documents need the NodeTool daemon in this build.");
        }
        if (!m_options.daemon->supports(nodetool::daemon::kTextDocumentsCapability)) {
            return QStringLiteral("The NodeTool daemon of this install has no Markdown documents (store.generic.v1).");
        }
        return {};
    }

    // The second half of a load: where the file is. An asset with a file in a
    // project folder is read as a file under the media roots. Any other asset,
    // or one no root holds, goes to the asset resolver of the media store.
    void readText(BackendDocument document, const QString &workspacePath, LoadDone done) {
        nodetool::MediaRef asset{nodetool::MediaRef::Kind::Asset, id()};
        if (workspacePath.isEmpty()) {
            readRef(std::move(asset), std::move(document), std::move(done));
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(
            runOnWorker<std::optional<std::filesystem::path>>(
                    [roots = m_options.media->grants().mediaRoots, relative = pathFromUtf8(workspacePath)](
                        std::stop_token) { return findProjectFile(roots, relative); })
                .then(m_options.receiver, [self, asset = std::move(asset), document = std::move(document),
                                           done = std::move(done)](
                                              Result<std::optional<std::filesystem::path>> found) mutable {
                    if (!self) {
                        return;
                    }
                    if (!found) {
                        done(false, {}, QString::fromStdString(found.error().message));
                        return;
                    }
                    self->readRef(found.value() ? nodetool::MediaRef{nodetool::MediaRef::Kind::File,
                                                                     found.value()->string()}
                                                : std::move(asset),
                                  std::move(document), std::move(done));
                }));
    }

    // The last part of a load: the bytes through the media store.
    void readRef(nodetool::MediaRef ref, BackendDocument document, LoadDone done) {
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(
            m_options.media->acquire(std::move(ref), nodetool::MediaRequest{nodetool::MediaUse::Export, Priority::Interactive})
                .then(m_options.receiver, [self, document = std::move(document),
                                           done = std::move(done)](Result<nodetool::MediaLease> res) mutable {
                    if (!self) {
                        return;
                    }
                    if (!res) {
                        done(false, {}, QString::fromStdString(res.error().message));
                        return;
                    }
                    // The job owns the lease, so the file stays pinned for the read.
                    self->m_tasks.track(
                        runOnWorker<std::string>(
                                [lease = std::move(res).value()](std::stop_token stop) { return readAll(lease, stop); })
                            .then(self->m_options.receiver, [self, document = std::move(document),
                                                             done = std::move(done)](Result<std::string> text) mutable {
                                if (!self) {
                                    return;
                                }
                                if (!text) {
                                    done(false, {}, QString::fromStdString(text.error().message));
                                    return;
                                }
                                // Capture the exact raw-file SHA-256 hex baseline before UTF-8 decoding
                                // so the first save detects external edits even when the asset row has no
                                // recorded content_hash or workspace metadata.
                                const QByteArray rawDigest = QCryptographicHash::hash(
                                    QByteArrayView(text.value().data(), static_cast<qsizetype>(text.value().size())),
                                    QCryptographicHash::Sha256);
                                document.contentHash = QString::fromLatin1(rawDigest.toHex());
                                document.markdown = QString::fromUtf8(text.value().data(),
                                                                      static_cast<qsizetype>(text.value().size()));
                                done(true, document, {});
                            }));
                }));
    }

    // The second half of a save. The web editor sends the block ids with the
    // text in one `assets.update`. `assets.writeText` takes no metadata, so the
    // ids follow in `assets.updateMetadata`. They are a cache: a failure here
    // leaves the save a success with the revision of the text write.
    void storeBlockIds(
        const QString &textRevision,
        const std::optional<QString> &contentHash,
        const QVector<KnownMarkdownBlock> &blocks,
        SaveCompletion done) {
        const auto finish = [](MarkdownAssetBackend &self, const QString &updatedAt,
                               const std::optional<QString> &hash, const SaveCompletion &completion) {
            DocumentSaveResult out;
            out.ok = true;
            out.updatedAt = updatedAt;
            out.contentHash = hash;
            self.finishWrite();
            completion(out);
        };
        Json cache = blockIdCache(blocks);
        if ((!m_options.daemon->supports(nodetool::daemon::wire::capability::kStoreGeneric) &&
             !m_options.daemon->supports(nodetool::daemon::wire::capability::kAssetsWrite)) ||
            cache == m_storedBlocks) {
            finish(*this, textRevision, contentHash, done);
            return;
        }
        QPointer<MarkdownAssetBackend> self(this);
        // The text write changed the fingerprint in the metadata, and the
        // update compares the whole stored value, so the row is read again.
        m_tasks.track(
            m_options.rows->get(nodetool::rows::Kind::Asset, id(), Priority::Interactive)
                .then(m_options.receiver, [self, textRevision, contentHash, finish, cache = std::move(cache),
                                           done = std::move(done)](Result<Bytes> res) mutable {
                    if (!self) {
                        return;
                    }
                    const Json row = res ? parseRow(res.value()) : Json();
                    // Another writer came between: its change arrives through the watch.
                    if (!row.is_object() || textOf(row, "updated_at") != textRevision) {
                        finish(*self, textRevision, contentHash, done);
                        return;
                    }
                    const Json expected = row.contains("metadata") ? row["metadata"] : Json();
                    Json next = expected.is_object() ? expected : Json::object();
                    next[kDocumentBlocksKey] = cache;
                    Json params = {{"id", self->id()}, {"expectedMetadata", expected}, {"metadata", std::move(next)}};
                    self->m_tasks.track(
                        nodetool::daemon::callGenericOrLegacy(self->m_options.daemon, self->m_options.daemon->workLane(),
                                                              "assets.updateMetadata", std::move(params))
                            .then(self->m_options.receiver, [self, textRevision, contentHash, finish,
                                                             cache = std::move(cache),
                                                             done = std::move(done)](Result<Reply> updated) mutable {
                                if (!self) {
                                    return;
                                }
                                QString updatedAt = textRevision;
                                if (updated) {
                                    const QString rowRevision = textOf(parseRow(updated.value().payload), "updated_at");
                                    if (!rowRevision.isEmpty()) {
                                        updatedAt = rowRevision;
                                        self->rememberOwnRevision(updatedAt);
                                        self->m_storedBlocks = std::move(cache);
                                    }
                                }
                                finish(*self, updatedAt, contentHash, done);
                            }));
                }));
    }

    // One version edit that changes no content.
    void settle(nodetool::Op<Reply> op, Done done) {
        QPointer<MarkdownAssetBackend> self(this);
        m_tasks.track(std::move(op).then(m_options.receiver, [self, done = std::move(done)](Result<Reply> res) {
            if (!self) {
                return;
            }
            done(res.has_value(), res ? QString{} : QString::fromStdString(res.error().message));
        }));
    }

    void rememberOwnRevision(const QString &updatedAt) {
        if (updatedAt.isEmpty()) {
            return;
        }
        m_ownRevisions.append(updatedAt);
        while (m_ownRevisions.size() > kOwnRevisions) {
            m_ownRevisions.removeFirst();
        }
    }

    // The end of one own write: the events that arrived during it are judged
    // now, when the revisions of the write are known.
    void finishWrite() {
        if (m_writing > 0) {
            --m_writing;
        }
        if (m_writing > 0 || m_deferred.isEmpty()) {
            return;
        }
        const QStringList deferred = std::exchange(m_deferred, {});
        const bool foreign = std::any_of(deferred.begin(), deferred.end(), [this](const QString &revision) {
            return revision.isEmpty() || !m_ownRevisions.contains(revision);
        });
        if (foreign && m_changed) {
            m_changed(BackendChange{});
        }
    }

    // One asset event of the daemon. All sessions of this process share one
    // connection, so the writer instance cannot tell two editors apart. The
    // echo of an own write is known by its revision.
    void handleEvent(const nodetool::daemon::wire::ChangeEvent &event) {
        using nodetool::daemon::wire::Change;
        if (!m_changed || (!event.id.empty() && QString::fromStdString(event.id) != m_fullId)) {
            return;
        }
        if (event.change == Change::Deleted) {
            m_changed(BackendChange{true, {}});
            return;
        }
        if (event.change == Change::Revoked) {
            return;
        }
        const QString revision = event.revision ? QString::fromStdString(event.revision->updatedAt) : QString{};
        if (!revision.isEmpty() && m_ownRevisions.contains(revision)) {
            return;
        }
        if (m_writing > 0) {
            m_deferred.append(revision);
            return;
        }
        m_changed(BackendChange{});
    }

    const MarkdownAssetBackendOptions m_options;
    // The 32-character id of the row. The caller's id until the first load.
    QString m_fullId;
    ChangeHandler m_changed;
    // The revisions the writes of this backend produced, oldest first.
    QStringList m_ownRevisions;
    // The revisions of events that arrived during an own write. Empty text: a resync.
    QStringList m_deferred;
    // Own writes in flight: saves and restores.
    int m_writing = 0;
    // The block id cache this backend last stored in the asset metadata.
    Json m_storedBlocks;
    nodetool::Subscription m_watch;
    // Last, so its destructor cancels before the state above goes.
    detail::TaskSet m_tasks;
};

#else  // NODETOOL_DOCUMENT_EDITOR_DAEMON

// A build with no daemon client. Thread affinity: UI thread only. Stateless.
class MarkdownAssetBackend final : public DocumentBackend {
public:
    explicit MarkdownAssetBackend(MarkdownAssetBackendOptions /*options*/) {}

    void load(LoadDone done) override { done(false, {}, refusal()); }
    void save(const DocumentSaveRequest & /*request*/, const QString & /*fileName*/, SaveCompletion done) override {
        DocumentSaveResult res;
        res.retryable = false;
        res.error = refusal();
        done(res);
    }
    void watch(ChangeHandler /*changed*/) override {}
    void metadata(MetadataDone /*done*/) override {}
    void listVersions(VersionsDone done) override { done(false, {}, refusal()); }
    void getVersion(int /*version*/, VersionDone done) override { done(false, {}, refusal()); }
    void createVersion(Done done) override { done(false, refusal()); }
    void renameVersion(int /*version*/, const QString & /*name*/, Done done) override { done(false, refusal()); }
    void deleteVersion(int /*version*/, Done done) override { done(false, refusal()); }
    void restoreVersion(int /*version*/, Done done) override { done(false, refusal()); }

private:
    static QString refusal() { return QStringLiteral("Markdown documents need the NodeTool daemon in this build."); }
};

#endif  // NODETOOL_DOCUMENT_EDITOR_DAEMON

}  // namespace

std::unique_ptr<DocumentBackend> makeMarkdownAssetBackend(MarkdownAssetBackendOptions options) {
    return std::make_unique<MarkdownAssetBackend>(std::move(options));
}

}  // namespace nt::document_editor::host
