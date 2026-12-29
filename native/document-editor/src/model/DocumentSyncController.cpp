#include "model/DocumentSyncController.h"

#include <QHash>
#include <QUuid>
#include <utility>

namespace nt::document_editor {

DocumentSyncController::DocumentSyncController(QObject *parent)
    : QObject(parent),
      m_writerInstance(QUuid::createUuid().toString(QUuid::Id128)) {
    m_debounceTimer.setSingleShot(true);
    m_retryTimer.setSingleShot(true);

    QPointer<DocumentSyncController> self(this);
    connect(&m_debounceTimer, &QTimer::timeout, this, [self]() {
        if (!self || self->m_disposed) {
            return;
        }
        self->startSave(false);
    });
    connect(&m_retryTimer, &QTimer::timeout, this, [self]() {
        if (!self || self->m_disposed) {
            return;
        }
        self->startSave(false);
    });
}

DocumentSyncController::~DocumentSyncController() {
    m_disposed = true;
    m_debounceTimer.stop();
    m_retryTimer.stop();
    try {
        finishPendingFlushes(false, QStringLiteral("Document closed before flush completed"));
    } catch (...) {
        m_pendingFlushes.clear();
    }
}

void DocumentSyncController::setHost(DocumentSyncHost host) {
    m_host = std::move(host);
}

void DocumentSyncController::setSaveCallback(SaveCallback callback) {
    m_saveCallback = std::move(callback);
}

void DocumentSyncController::setFetchLatestCallback(FetchLatestCallback callback) {
    m_fetchLatestCallback = std::move(callback);
}

QString DocumentSyncController::generateId() const {
    if (m_host.generateBlockId) {
        return m_host.generateBlockId();
    }
    return QUuid::createUuid().toString(QUuid::Id128);
}

void DocumentSyncController::reset(
    const QString &documentId,
    const QString &updatedAt,
    const MarkdownBlockDocument &initialDocument,
    std::optional<QString> contentHash) {
    const bool wasDirty = isDirty();
    m_debounceTimer.stop();
    m_retryTimer.stop();
    auto cancelledFlushes = std::move(m_pendingFlushes);
    m_pendingFlushes.clear();
    ++m_generation;
    m_documentId = documentId;
    m_revision = updatedAt;
    m_contentHash = std::move(contentHash);
    m_baseDocument = initialDocument;
    m_editVersion = 0;
    m_savedVersion = 0;
    m_inFlight = false;
    m_followupRequested = false;
    m_flushAfterInFlight = false;
    m_expectOwnWrite = false;
    m_disposed = false;
    m_retryCount = 0;
    m_casRecoveryCount = 0;

    setSavingState(false);
    setErrorState({});
    emitDirtyIfChanged(wasDirty);

    // Complete outstanding flushes after resetting state so reentrant callbacks
    // see the new generation and cannot block attached consumers (e.g. ChatSession).
    for (auto &cb : cancelledFlushes) {
        if (cb) {
            cb(false, QStringLiteral("Document reset before flush completed"));
        }
    }
}

void DocumentSyncController::markDirty() {
    if (m_disposed) {
        return;
    }
    const bool wasDirty = isDirty();
    ++m_editVersion;
    m_retryCount = 0;
    m_retryTimer.stop();
    if (m_inFlight) {
        m_followupRequested = true;
    } else if (m_saveCallback) {
        scheduleDebounce();
    }
    emitDirtyIfChanged(wasDirty);
}

void DocumentSyncController::markClean(
    const QString &updatedAt,
    const MarkdownBlockDocument &savedDocument,
    std::optional<QString> contentHash) {
    const bool wasDirty = isDirty();
    m_debounceTimer.stop();
    m_retryTimer.stop();
    m_revision = updatedAt;
    m_contentHash = std::move(contentHash);
    m_baseDocument = savedDocument;
    m_savedVersion = m_editVersion;
    m_retryCount = 0;
    setErrorState({});
    emitDirtyIfChanged(wasDirty);
}

void DocumentSyncController::flush(FlushCompletion completion) {
    m_debounceTimer.stop();
    m_retryTimer.stop();

    if (completion) {
        m_pendingFlushes.push_back(std::move(completion));
    }

    if (m_inFlight) {
        m_flushAfterInFlight = true;
        return;
    }

    if (!isDirty() || !m_saveCallback) {
        finishPendingFlushes(true, {});
        return;
    }

    m_casRecoveryCount = 0;
    startSave(true);
}

void DocumentSyncController::expectOwnWrite() {
    m_expectOwnWrite = true;
}

void DocumentSyncController::cancelOwnWrite() {
    m_expectOwnWrite = false;
}

void DocumentSyncController::dispose() {
    m_disposed = true;
    m_debounceTimer.stop();
    m_retryTimer.stop();
    if (m_inFlight) {
        m_flushAfterInFlight = true;
    } else if (isDirty() && m_saveCallback) {
        startSave(true);
    }
}

void DocumentSyncController::scheduleDebounce() {
    if (m_disposed || !m_saveCallback) {
        return;
    }
    m_retryTimer.stop();
    m_debounceTimer.start(std::max(0, m_debounceMs));
}

void DocumentSyncController::scheduleRetry() {
    if (m_disposed || !m_saveCallback) {
        return;
    }
    m_debounceTimer.stop();
    m_retryTimer.start(std::max(0, m_retryDelayMs));
}

void DocumentSyncController::startSave(bool isFlush) {
    if (m_inFlight) {
        if (isFlush) {
            m_flushAfterInFlight = true;
        }
        return;
    }
    if ((!isFlush && m_disposed) || !isDirty() || !m_saveCallback || !m_host.getDraft) {
        finishPendingFlushes(true, {});
        return;
    }

    const MarkdownBlockDocument draft = m_host.getDraft();
    const quint64 draftEditVersion = m_editVersion;
    const quint64 generation = m_generation;

    DocumentSaveRequest request;
    request.documentId = m_documentId;
    request.markdown = serializeMarkdownBlocks(draft);
    request.expectedUpdatedAt = m_revision;
    request.expectedContentHash = m_contentHash;
    request.writerInstance = m_writerInstance;
    request.knownBlocks.reserve(draft.blocks.size());
    for (const auto &block : draft.blocks) {
        request.knownBlocks.append(KnownMarkdownBlock{
            block.id,
            hashMarkdownBlock(block.text),
            std::nullopt,
        });
    }

    setSavingState(true);
    setErrorState({});

    const QString sentRevision = request.expectedUpdatedAt;
    const std::optional<QString> sentContentHash = request.expectedContentHash;
    QPointer<DocumentSyncController> self(this);
    m_saveCallback(
        request,
        [self, draft, draftEditVersion, sentRevision, sentContentHash, isFlush, generation](
            const DocumentSaveResult &result) {
            if (!self || self->m_generation != generation) {
                return;
            }
            self->handleSaveCompleted(
                result, draft, draftEditVersion, sentRevision, sentContentHash, isFlush);
        });
}

void DocumentSyncController::handleSaveCompleted(
    const DocumentSaveResult &result,
    const MarkdownBlockDocument &savedDraft,
    quint64 savedEditVersion,
    const QString &sentRevision,
    const std::optional<QString> &sentContentHash,
    bool isFlush) {
    if (result.ok) {
        const bool wasDirty = isDirty();
        m_retryCount = 0;
        m_casRecoveryCount = 0;
        m_baseDocument = savedDraft;
        if (!result.updatedAt.isEmpty()) {
            m_revision = result.updatedAt;
        }
        if (result.contentHash.has_value()) {
            m_contentHash = result.contentHash;
        }
        if (m_editVersion == savedEditVersion) {
            m_savedVersion = savedEditVersion;
        }
        setSavingState(false);
        setErrorState({});
        emitDirtyIfChanged(wasDirty);
        emit saveSucceeded(m_revision);

        if (m_flushAfterInFlight) {
            m_flushAfterInFlight = false;
            m_followupRequested = false;
            if (isDirty()) {
                startSave(true);
            } else {
                finishPendingFlushes(true, {});
            }
        } else if (m_followupRequested || isDirty()) {
            m_followupRequested = false;
            if (isFlush) {
                startSave(true);
            } else {
                scheduleDebounce();
            }
        } else {
            finishPendingFlushes(true, {});
        }
        return;
    }

    if (result.conflict) {
        const QString errMsg =
            result.error.isEmpty() ? QStringLiteral("Document modified since last read") : result.error;
        recoverFromCasConflict(
            result.updatedAt, result.latestMarkdown, result.contentHash,
            errMsg, sentRevision, sentContentHash, isFlush);
        return;
    }

    // Transient or permanent error.
    const QString errMsg = result.error.isEmpty() ? QStringLiteral("Save failed") : result.error;
    setSavingState(false);
    setErrorState(errMsg);
    emit saveFailed(errMsg);

    if (!m_disposed && result.retryable && m_retryCount < m_maxRetries) {
        ++m_retryCount;
        scheduleRetry();
    } else {
        m_retryCount = 0;
    }

    m_flushAfterInFlight = false;
    m_followupRequested = false;
    finishPendingFlushes(false, errMsg);
}

void DocumentSyncController::recoverFromCasConflict(
    const QString &latestUpdatedAt,
    const QString &latestMarkdown,
    const std::optional<QString> &latestContentHash,
    const QString &conflictError,
    const QString &sentRevision,
    const std::optional<QString> &sentContentHash,
    bool isFlush) {
    if (!latestMarkdown.isNull() || !m_fetchLatestCallback) {
        finishCasRecovery(
            latestUpdatedAt, latestMarkdown, latestContentHash,
            conflictError, sentRevision, sentContentHash, isFlush);
        return;
    }

    const quint64 generation = m_generation;
    QPointer<DocumentSyncController> self(this);
    m_fetchLatestCallback(
        [self, conflictError, sentRevision, sentContentHash, isFlush, generation](
            const DocumentFetchResult &fetched) {
            if (!self || self->m_generation != generation) {
                return;
            }
            if (!fetched.ok) {
                const QString err = fetched.error.isEmpty() ? conflictError : fetched.error;
                self->setSavingState(false);
                self->setErrorState(err);
                emit self->saveFailed(err);
                self->m_flushAfterInFlight = false;
                self->finishPendingFlushes(false, err);
                return;
            }
            self->finishCasRecovery(
                fetched.updatedAt, fetched.markdown, fetched.contentHash,
                conflictError, sentRevision, sentContentHash, isFlush);
        });
}

void DocumentSyncController::finishCasRecovery(
    const QString &latestUpdatedAt,
    const QString &latestMarkdown,
    const std::optional<QString> &latestContentHash,
    const QString &conflictError,
    const QString &sentRevision,
    const std::optional<QString> &sentContentHash,
    bool isFlush) {
    setSavingState(false);

    if (!latestMarkdown.isNull()) {
        handleExternalUpdate(latestUpdatedAt, latestMarkdown, {}, latestContentHash);
    } else {
        if (!latestUpdatedAt.isEmpty()) {
            m_revision = latestUpdatedAt;
        }
        if (latestContentHash.has_value()) {
            m_contentHash = latestContentHash;
        }
    }

    if (!isDirty()) {
        m_casRecoveryCount = 0;
        m_flushAfterInFlight = false;
        finishPendingFlushes(true, {});
        return;
    }

    const bool shouldRetryImmediately = isFlush || m_flushAfterInFlight;
    if (!shouldRetryImmediately) {
        if (!m_disposed) {
            scheduleDebounce();
        }
        finishPendingFlushes(false, conflictError);
        return;
    }

    ++m_casRecoveryCount;
    const bool revisionAdvanced = (!m_revision.isEmpty() && m_revision != sentRevision) ||
                                  (m_contentHash.has_value() && m_contentHash != sentContentHash);
    if (!revisionAdvanced || m_casRecoveryCount >= m_maxCasRecoveries) {
        setErrorState(conflictError);
        emit saveFailed(conflictError);
        m_flushAfterInFlight = false;
        finishPendingFlushes(false, conflictError);
        return;
    }

    m_flushAfterInFlight = false;
    startSave(true);
}

void DocumentSyncController::handleExternalUpdate(
    const QString &updatedAt,
    const QString &markdown,
    const QString &writerInstance,
    std::optional<QString> contentHash) {
    // Own-write echo suppression.
    if (!writerInstance.isEmpty() && writerInstance == m_writerInstance) {
        return;
    }
    const bool sameHash = !contentHash.has_value() || contentHash == m_contentHash;
    if (!updatedAt.isEmpty() && updatedAt == m_revision && sameHash && !isDirty()) {
        return;
    }

    const bool suppressMarks = m_expectOwnWrite;
    m_expectOwnWrite = false;

    const auto idGen = [this]() { return generateId(); };
    const MarkdownBlockAuthor outsideAuthor{MarkdownBlockAuthorKind::Outside, std::nullopt};

    if (!isDirty()) {
        const OutsideWriteResult converted =
            convertOutsideWrite(m_baseDocument, markdown, outsideAuthor, idGen);
        const QVector<BlockChange> incoming =
            suppressMarks ? QVector<BlockChange>{}
                          : diffBlockChanges(m_baseDocument, converted.document);
        m_baseDocument = converted.document;
        if (!updatedAt.isEmpty()) {
            m_revision = updatedAt;
        }
        if (contentHash.has_value()) {
            m_contentHash = contentHash;
        }
        if (m_host.applyCleanReload) {
            m_host.applyCleanReload(converted.document, incoming);
        }
        emit externalReloaded();
        return;
    }

    // Dirty editor: 3-way per-block merge. Draft wins on conflicting blocks.
    const MarkdownBlockDocument local =
        m_host.getDraft ? m_host.getDraft() : m_baseDocument;
    const MarkdownBlockDocument remote =
        convertOutsideWrite(m_baseDocument, markdown, outsideAuthor, idGen).document;
    const MergeBlockDocumentsResult merged =
        mergeBlockDocuments(m_baseDocument, local, remote);

    QVector<BlockChange> landedIncoming;
    if (!suppressMarks) {
        QHash<QString, QString> landedText;
        landedText.reserve(merged.document.blocks.size());
        for (const auto &b : merged.document.blocks) {
            landedText.insert(b.id, b.text);
        }
        QHash<QString, QString> remoteText;
        remoteText.reserve(remote.blocks.size());
        for (const auto &b : remote.blocks) {
            remoteText.insert(b.id, b.text);
        }
        const QVector<BlockChange> allRemote = diffBlockChanges(m_baseDocument, remote);
        for (const BlockChange &c : allRemote) {
            const bool landed = (c.kind == BlockChangeKind::Deleted)
                                    ? !landedText.contains(c.blockId)
                                    : (landedText.contains(c.blockId) &&
                                       landedText.value(c.blockId) == remoteText.value(c.blockId));
            if (landed) {
                landedIncoming.append(c);
            }
        }
    }

    m_baseDocument = merged.nextBase;
    if (!updatedAt.isEmpty()) {
        m_revision = updatedAt;
    }
    if (contentHash.has_value()) {
        m_contentHash = contentHash;
    }

    if (m_host.applyDirtyMerge) {
        m_host.applyDirtyMerge(merged.document, landedIncoming, merged.conflicts);
    }

    // The merged draft still differs from the server copy where local edits won.
    markDirty();
    emit externalMerged(static_cast<int>(merged.conflicts.size()));
}

void DocumentSyncController::finishPendingFlushes(bool ok, const QString &error) {
    if (m_pendingFlushes.empty()) {
        return;
    }
    auto callbacks = std::move(m_pendingFlushes);
    m_pendingFlushes.clear();
    for (auto &cb : callbacks) {
        if (cb) {
            cb(ok, error);
        }
    }
}

void DocumentSyncController::setSavingState(bool saving) {
    if (m_inFlight == saving) {
        return;
    }
    m_inFlight = saving;
    emit savingChanged(m_inFlight);
}

void DocumentSyncController::setErrorState(const QString &error) {
    if (m_lastError == error) {
        return;
    }
    m_lastError = error;
    emit saveErrorChanged(m_lastError);
}

void DocumentSyncController::emitDirtyIfChanged(bool wasDirty) {
    const bool nowDirty = isDirty();
    if (wasDirty != nowDirty) {
        emit dirtyChanged(nowDirty);
    }
}

}  // namespace nt::document_editor
