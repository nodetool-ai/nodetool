// A Markdown field inside a `DocumentKind` document: Documents::load, save and
// watch, and the version procedures of the server session or, with no
// server, the generic version helpers on the daemon (`store.generic.v1` + `rows.replace_refs.v1`).

#include "host/BackendUtil.h"
#include "host/DocumentBackend.h"

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/document_versions.h>
#endif

#include <QCryptographicHash>
#include <QPointer>
#include <QUuid>

#include <optional>
#include <utility>

namespace nt::document_editor::host {

namespace {

using nodetool::Bytes;
using nodetool::Errc;
using nodetool::Error;
using nodetool::Priority;
using nodetool::Result;
using nodetool::documents::ChangeEvent;
using nodetool::documents::DocumentEnvelope;
using nodetool::documents::DocumentEvent;
using nodetool::documents::DocumentKind;
using nodetool::documents::Revision;
using nodetool::documents::SaveRequest;
using nodetool::documents::SaveResult;

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
// The kinds whose versions the daemon serves. A script and a storyboard keep none.
bool keepsVersions(DocumentKind kind) noexcept {
    return kind != DocumentKind::Script && kind != DocumentKind::Storyboard;
}
#endif

QString versionRouterFor(DocumentKind kind) {
    switch (kind) {
    case DocumentKind::Workflow:
        return QStringLiteral("workflow");
    case DocumentKind::Script:
        return QStringLiteral("script");
    case DocumentKind::Storyboard:
        return QStringLiteral("storyboard");
    case DocumentKind::ImageDocument:
        return QStringLiteral("image_document");
    case DocumentKind::Timeline:
        return QStringLiteral("timeline");
    case DocumentKind::JsScript:
        return QStringLiteral("jsscript");
    case DocumentKind::Application:
        return QStringLiteral("application");
    }
    return QStringLiteral("script");
}

nodetool::rows::Kind rowKindFor(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow:
        return nodetool::rows::Kind::Workflow;
    case DocumentKind::Script:
        return nodetool::rows::Kind::Script;
    case DocumentKind::Storyboard:
        return nodetool::rows::Kind::Storyboard;
    case DocumentKind::ImageDocument:
        return nodetool::rows::Kind::ImageDocument;
    case DocumentKind::Timeline:
        return nodetool::rows::Kind::Timeline;
    // Rows has no kind for these, and the editor opens neither.
    case DocumentKind::JsScript:
    case DocumentKind::Application:
        break;
    }
    return nodetool::rows::Kind::Script;
}

QJsonArray knownBlocksToJsonArray(const QVector<KnownMarkdownBlock> &blocks) {
    QJsonArray arr;
    for (const auto &block : blocks) {
        QJsonObject obj;
        obj.insert(QStringLiteral("id"), block.id);
        if (block.hash.has_value()) {
            obj.insert(QStringLiteral("hash"), *block.hash);
        }
        if (block.text.has_value()) {
            obj.insert(QStringLiteral("text"), *block.text);
        }
        arr.append(obj);
    }
    return arr;
}

QString serializeJsonArrayValue(const QJsonValue &value) {
    if (value.isArray()) {
        return QString::fromUtf8(QJsonDocument(value.toArray()).toJson(QJsonDocument::Compact));
    }
    if (value.isString()) {
        return value.toString();
    }
    return {};
}

// The document of an envelope and the JSON it came from.
struct DecodedEnvelope {
    BackendDocument document;
    QJsonObject raw;
};

DecodedEnvelope decodeEnvelope(const DocumentEnvelope &envelope, const QString &fallbackName) {
    DecodedEnvelope out;
    BackendDocument &payload = out.document;
    payload.updatedAt = QString::fromStdString(envelope.revision.updatedAt);

    const QJsonDocument doc = QJsonDocument::fromJson(detail::bytesToQByteArray(envelope.body));
    if (!doc.isObject()) {
        payload.fileName = fallbackName;
        return out;
    }

    const QJsonObject root = doc.object();
    out.raw = root;
    payload.fileName = detail::firstNonEmptyString(root, {"fileName", "file_name", "name", "title"});
    if (payload.fileName.isEmpty()) {
        payload.fileName = fallbackName;
    }
    if (payload.updatedAt.isEmpty()) {
        payload.updatedAt = detail::firstNonEmptyString(root, {"updatedAt", "updated_at"});
    }

    // Prefer structured Script document.setup.markdown, then document.markdown,
    // then top-level markdown/content/body. Track field presence separately from
    // string emptiness so an intentionally empty canonical document never falls
    // back to obsolete legacy fields.
    std::optional<QString> markdown;
    if (root.value(QStringLiteral("document")).isObject()) {
        const QJsonObject docObj = root.value(QStringLiteral("document")).toObject();
        if (docObj.value(QStringLiteral("setup")).isObject()) {
            const QJsonObject setupObj = docObj.value(QStringLiteral("setup")).toObject();
            if (setupObj.value(QStringLiteral("markdown")).isString()) {
                markdown = setupObj.value(QStringLiteral("markdown")).toString();
            } else if (setupObj.value(QStringLiteral("content")).isString()) {
                markdown = setupObj.value(QStringLiteral("content")).toString();
            }
            if (setupObj.contains(QStringLiteral("knownBlocks"))) {
                payload.knownBlocksJson = serializeJsonArrayValue(setupObj.value(QStringLiteral("knownBlocks")));
            } else if (setupObj.contains(QStringLiteral("known_blocks"))) {
                payload.knownBlocksJson = serializeJsonArrayValue(setupObj.value(QStringLiteral("known_blocks")));
            }
        }
        if (!markdown.has_value() && docObj.value(QStringLiteral("markdown")).isString()) {
            markdown = docObj.value(QStringLiteral("markdown")).toString();
        }
    }
    if (!markdown.has_value()) {
        if (root.value(QStringLiteral("markdown")).isString()) {
            markdown = root.value(QStringLiteral("markdown")).toString();
        } else if (root.value(QStringLiteral("content")).isString()) {
            markdown = root.value(QStringLiteral("content")).toString();
        } else if (root.value(QStringLiteral("body")).isString()) {
            markdown = root.value(QStringLiteral("body")).toString();
        }
    }
    if (markdown.has_value()) {
        payload.markdown = *markdown;
    }
    if (payload.knownBlocksJson.isEmpty()) {
        if (root.contains(QStringLiteral("knownBlocks"))) {
            payload.knownBlocksJson = serializeJsonArrayValue(root.value(QStringLiteral("knownBlocks")));
        } else if (root.contains(QStringLiteral("known_blocks"))) {
            payload.knownBlocksJson = serializeJsonArrayValue(root.value(QStringLiteral("known_blocks")));
        }
    }
    return out;
}

Bytes encodeSaveBody(
    DocumentKind kind, const QJsonObject &baseEnvelope, const QString &fileName, const DocumentSaveRequest &request) {
    QJsonObject body;
    const QJsonArray knownBlocks = knownBlocksToJsonArray(request.knownBlocks);

    if (kind == DocumentKind::Script) {
        if (!fileName.isEmpty()) {
            body.insert(QStringLiteral("name"), fileName);
        }
        QJsonObject scriptDoc = baseEnvelope.value(QStringLiteral("document")).isObject()
                                    ? baseEnvelope.value(QStringLiteral("document")).toObject()
                                    : QJsonObject{};
        if (!scriptDoc.contains(QStringLiteral("cast"))) {
            scriptDoc.insert(QStringLiteral("cast"), QJsonArray{});
        }
        if (!scriptDoc.contains(QStringLiteral("sections"))) {
            scriptDoc.insert(QStringLiteral("sections"), QJsonArray{});
        }
        QJsonObject setup = scriptDoc.value(QStringLiteral("setup")).isObject()
                                ? scriptDoc.value(QStringLiteral("setup")).toObject()
                                : QJsonObject{};
        if (!setup.contains(QStringLiteral("stage"))) {
            setup.insert(QStringLiteral("stage"), QStringLiteral("done"));
        }
        setup.insert(QStringLiteral("markdown"), request.markdown);
        setup.remove(QStringLiteral("content"));
        setup.insert(QStringLiteral("knownBlocks"), knownBlocks);
        scriptDoc.insert(QStringLiteral("setup"), setup);
        scriptDoc.remove(QStringLiteral("markdown"));
        body.insert(QStringLiteral("document"), scriptDoc);
    } else {
        body = baseEnvelope;
        if (!fileName.isEmpty()) {
            body.insert(QStringLiteral("name"), fileName);
        }
        body.insert(QStringLiteral("markdown"), request.markdown);
        body.insert(QStringLiteral("knownBlocks"), knownBlocks);
    }

    return detail::qByteArrayToBytes(QJsonDocument(body).toJson(QJsonDocument::Compact));
}

// Thread affinity: UI thread only. Owned by DocumentEditorHost through
// std::unique_ptr<DocumentBackend>. The destructor ends the watch and cancels
// the operations in m_tasks.
class DocumentKindBackend final : public DocumentBackend {
public:
    explicit DocumentKindBackend(DocumentKindBackendOptions options) : m_options(std::move(options)) {}

    void load(LoadDone done) override {
        if (!m_options.documents) {
            done(false, {}, QStringLiteral("No document backend attached."));
            return;
        }
        QPointer<DocumentKindBackend> self(this);
        m_tasks.track(
            m_options.documents->load(m_options.kind, id(), Priority::Interactive)
                .then(m_options.receiver, [self, done = std::move(done)](Result<DocumentEnvelope> res) {
                    if (!self) {
                        return;
                    }
                    if (!res) {
                        done(false, {}, QString::fromStdString(res.error().message));
                        return;
                    }
                    const DocumentEnvelope &envelope = res.value();
                    self->m_schemaVersion = envelope.revision.schemaVersion;
                    DecodedEnvelope decoded = decodeEnvelope(
                        envelope,
                        self->m_fileName.isEmpty() ? self->m_options.documentId + QStringLiteral(".md")
                                                   : self->m_fileName);
                    self->m_lastEnvelope = decoded.raw;
                    self->m_fileName = decoded.document.fileName;
                    done(true, decoded.document, {});
                }));
    }

    void save(const DocumentSaveRequest &request, const QString &fileName, SaveCompletion done) override {
        if (!m_options.documents) {
            DocumentSaveResult res;
            res.retryable = false;
            res.error = QStringLiteral("No document backend attached.");
            done(res);
            return;
        }

        // Keep mutationId stable across retries of the exact same save payload.
        const QByteArray payloadHash = QCryptographicHash::hash(
            (request.documentId + QLatin1Char('\0') + request.expectedUpdatedAt + QLatin1Char('\0') +
             request.markdown)
                .toUtf8(),
            QCryptographicHash::Sha256);
        const QString mutationKey = QString::fromLatin1(payloadHash.toHex());
        if (mutationKey != m_lastMutationKey || m_lastMutationId.isEmpty()) {
            m_lastMutationKey = mutationKey;
            m_lastMutationId = QUuid::createUuid().toString(QUuid::Id128).toLower();
        }
        if (!fileName.isEmpty()) {
            m_fileName = fileName;
        }

        SaveRequest saveReq;
        saveReq.kind = m_options.kind;
        saveReq.id = request.documentId.toStdString();
        saveReq.mutationId = m_lastMutationId.toStdString();
        saveReq.base = Revision{request.expectedUpdatedAt.toStdString(), m_schemaVersion};
        saveReq.body = encodeSaveBody(m_options.kind, m_lastEnvelope, fileName, request);
        saveReq.editingInstance = request.writerInstance.toStdString();

        QPointer<DocumentKindBackend> self(this);
        m_tasks.track(m_options.documents->save(std::move(saveReq))
                          .then(m_options.receiver, [self, done = std::move(done)](Result<SaveResult> res) {
                              if (!self) {
                                  return;
                              }
                              DocumentSaveResult out;
                              if (res) {
                                  const SaveResult &saved = res.value();
                                  self->m_schemaVersion = saved.revision.schemaVersion;
                                  self->m_lastMutationKey.clear();
                                  self->m_lastMutationId.clear();
                                  out.ok = true;
                                  out.updatedAt = QString::fromStdString(saved.revision.updatedAt);
                              } else {
                                  const Error &err = res.error();
                                  out.ok = false;
                                  out.conflict = (err.code == Errc::Conflict);
                                  out.retryable = err.retryable;
                                  out.updatedAt = out.conflict ? QString::fromStdString(err.subject) : QString{};
                                  // Leave latestMarkdown null on conflict so DocumentSyncController
                                  // fetches the latest document via FetchLatestCallback.
                                  out.latestMarkdown = QString{};
                                  out.error = QString::fromStdString(err.message);
                              }
                              done(out);
                          }));
    }

    void watch(ChangeHandler changed) override {
        m_watch = {};
        if (!m_options.documents || !m_options.receiver) {
            return;
        }
        QPointer<DocumentKindBackend> self(this);
        m_watch = m_options.documents->watch(
            m_options.kind, id(), m_options.receiver,
            [self, changed = std::move(changed)](const DocumentEvent &event) {
                if (!self || event.kind != self->m_options.kind) {
                    return;
                }
                if (!event.id.empty() && QString::fromStdString(event.id) != self->m_options.documentId) {
                    return;
                }
                if (event.event == ChangeEvent::Deleted) {
                    changed(BackendChange{true, {}});
                    return;
                }
                const QString writer = QString::fromStdString(event.writerInstance);
                // Suppress own-write echoes.
                if (!event.writerInstance.empty() &&
                    (event.writerInstance == self->m_options.documents->instanceId() ||
                     writer == self->m_options.editingInstance)) {
                    return;
                }
                changed(BackendChange{false, writer});
            });
    }

    void metadata(MetadataDone done) override {
        if (!m_options.rows) {
            return;
        }
        QPointer<DocumentKindBackend> self(this);
        m_tasks.track(m_options.rows->get(rowKindFor(m_options.kind), id(), Priority::Default)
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
        QPointer<DocumentKindBackend> self(this);
        if (m_options.session) {
            m_tasks.track(m_options.session->callTrpc("versions.list", versionInput(), false, Priority::Default)
                              .then(m_options.receiver, [self, done = std::move(done)](Result<std::string> res) {
                                  if (!self) {
                                      return;
                                  }
                                  if (!res) {
                                      done(false, {}, QString::fromStdString(res.error().message));
                                      return;
                                  }
                                  done(true, detail::parseSnapshotsJson(QByteArray::fromStdString(res.value())), {});
                              }));
            return;
        }
        if (m_options.versions) {
            m_tasks.track(m_options.versions(m_options.kind, id())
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
            return;
        }
        done(false, {}, noVersions());
    }

    void getVersion(int version, VersionDone done) override {
        QPointer<DocumentKindBackend> self(this);
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
        if (daemonVersions()) {
            m_tasks.track(nodetool::daemon::documentVersion(*m_options.daemon, m_options.kind, id(), version)
                              .then(m_options.receiver, [self, done = std::move(done)](Result<Bytes> res) {
                                  if (!self) {
                                      return;
                                  }
                                  if (!res) {
                                      done(false, {}, QString::fromStdString(res.error().message));
                                      return;
                                  }
                                  // A version holds the document as a load answers it.
                                  DocumentEnvelope envelope;
                                  envelope.body = std::move(res).value();
                                  done(true, decodeEnvelope(envelope, {}).document.markdown, {});
                              }));
            return;
        }
#endif
        if (!m_options.session) {
            done(false, {}, noVersions());
            return;
        }
        m_tasks.track(m_options.session->callTrpc("versions.get", versionInput(version), false, Priority::Interactive)
                          .then(m_options.receiver, [self, done = std::move(done)](Result<std::string> res) {
                              if (!self) {
                                  return;
                              }
                              if (!res) {
                                  done(false, {}, QString::fromStdString(res.error().message));
                                  return;
                              }
                              const QJsonDocument doc = QJsonDocument::fromJson(QByteArray::fromStdString(res.value()));
                              QString versionMarkdown;
                              if (doc.isObject()) {
                                  const QJsonObject obj = doc.object();
                                  if (obj.value(QStringLiteral("content")).isString()) {
                                      versionMarkdown = obj.value(QStringLiteral("content")).toString();
                                  } else if (obj.value(QStringLiteral("markdown")).isString()) {
                                      versionMarkdown = obj.value(QStringLiteral("markdown")).toString();
                                  }
                              }
                              done(true, versionMarkdown, {});
                          }));
    }

    void createVersion(Done done) override {
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
        if (daemonVersions()) {
            settle(nodetool::daemon::createDocumentVersion(*m_options.daemon, m_options.kind, id()), std::move(done));
            return;
        }
#endif
        QJsonObject input = versionInputObject();
        input.insert(QStringLiteral("saveType"), QStringLiteral("checkpoint"));
        mutate("versions.create", input, std::move(done));
    }

    void renameVersion(int version, const QString &name, Done done) override {
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
        if (daemonVersions()) {
            const QString trimmed = name.trimmed();
            settle(nodetool::daemon::renameDocumentVersion(
                       *m_options.daemon, m_options.kind, id(), version,
                       trimmed.isEmpty() ? std::nullopt : std::optional<std::string>(trimmed.toStdString())),
                   std::move(done));
            return;
        }
#endif
        QJsonObject input = versionInputObject(version);
        input.insert(QStringLiteral("name"), name);
        mutate("versions.rename", input, std::move(done));
    }

    void deleteVersion(int version, Done done) override {
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
        if (daemonVersions()) {
            settle(nodetool::daemon::deleteDocumentVersion(*m_options.daemon, m_options.kind, id(), version), std::move(done));
            return;
        }
#endif
        mutate("versions.delete", versionInputObject(version), std::move(done));
    }

    void restoreVersion(int version, Done done) override {
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
        if (daemonVersions()) {
            // A restore is a save of this editor, so its change event is an echo.
            settle(nodetool::daemon::restoreDocumentVersion(*m_options.daemon, m_options.kind, id(), version,
                                                            m_options.editingInstance.toStdString()),
                   std::move(done));
            return;
        }
#endif
        mutate("versions.restore", versionInputObject(version), std::move(done));
    }

private:
    std::string id() const { return m_options.documentId.toStdString(); }

    static QString noVersions() { return QStringLiteral("This document has no version history here."); }

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
    // With no server session: whether the daemon serves the version methods of this kind.
    bool daemonVersions() const {
        return !m_options.session && m_options.daemon && keepsVersions(m_options.kind) &&
               m_options.daemon->supports(nodetool::daemon::kDocumentVersionsCapability) &&
               m_options.daemon->supports(nodetool::daemon::wire::capability::kRowsReplaceRefs);
    }

    // One version write of the daemon.
    void settle(nodetool::Op<nodetool::daemon::Reply> op, Done done) {
        QPointer<DocumentKindBackend> self(this);
        m_tasks.track(std::move(op).then(m_options.receiver, [self, done = std::move(done)](Result<nodetool::daemon::Reply> res) {
            if (!self) {
                return;
            }
            done(res.has_value(), res ? QString{} : QString::fromStdString(res.error().message));
        }));
    }
#endif

    QJsonObject versionInputObject(int version = 0) const {
        QJsonObject input;
        input.insert(QStringLiteral("documentId"), m_options.documentId);
        input.insert(QStringLiteral("documentType"), versionRouterFor(m_options.kind));
        if (version > 0) {
            input.insert(QStringLiteral("version"), version);
        }
        return input;
    }

    std::string versionInput(int version = 0) const {
        return QJsonDocument(versionInputObject(version)).toJson(QJsonDocument::Compact).toStdString();
    }

    // One version mutation of the server session.
    void mutate(const char *procedure, const QJsonObject &input, Done done) {
        if (!m_options.session) {
            done(false, noVersions());
            return;
        }
        QPointer<DocumentKindBackend> self(this);
        m_tasks.track(m_options.session
                          ->callTrpc(procedure, QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(), true,
                                     Priority::Interactive)
                          .then(m_options.receiver, [self, done = std::move(done)](Result<std::string> res) {
                              if (!self) {
                                  return;
                              }
                              done(res.has_value(), res ? QString{} : QString::fromStdString(res.error().message));
                          }));
    }

    const DocumentKindBackendOptions m_options;
    int m_schemaVersion = 0;
    QJsonObject m_lastEnvelope;
    QString m_fileName;
    QString m_lastMutationKey;
    QString m_lastMutationId;
    nodetool::Subscription m_watch;
    // Last, so its destructor cancels before the state above goes.
    detail::TaskSet m_tasks;
};

}  // namespace

std::unique_ptr<DocumentBackend> makeDocumentKindBackend(DocumentKindBackendOptions options) {
    return std::make_unique<DocumentKindBackend>(std::move(options));
}

}  // namespace nt::document_editor::host
