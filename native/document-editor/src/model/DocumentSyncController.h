#pragma once
// Callback-seam synchronization state machine for NodeTool.DocumentEditor
// (porting documentSync.ts and useMarkdownDocumentSync.ts).
//
// Keeps persistence behind pluggable C++ callbacks so `native/host`
// (`Host::documents()`) attaches later with zero coupling.
//
// Thread affinity: UI thread only.

#include "core/DocumentChanges.h"
#include "core/MarkdownBlocks.h"

#include <QObject>
#include <QPointer>
#include <QString>
#include <QTimer>
#include <QVector>
#include <functional>
#include <optional>
#include <vector>

namespace nt::document_editor {

// Payload handed to the persistence backend on each autosave / flush.
// Thread affinity: thread-safe value type.
struct DocumentSaveRequest {
    QString documentId;
    QString markdown;
    QVector<KnownMarkdownBlock> knownBlocks;
    QString expectedUpdatedAt;
    QString writerInstance;
    // Optional SHA-256 hex of the exact raw file bytes last loaded or saved.
    std::optional<QString> expectedContentHash = std::nullopt;
};

// Result passed back to the completion callback of a save attempt.
// Thread affinity: thread-safe value type.
struct DocumentSaveResult {
    bool ok = false;
    bool conflict = false;
    bool retryable = true;
    QString updatedAt;
    QString latestMarkdown;
    QString error;
    // Optional SHA-256 hex of the saved file bytes returned by the backend.
    std::optional<QString> contentHash = std::nullopt;
};

// Result of fetching the latest remote document during CAS recovery when
// `DocumentSaveResult::latestMarkdown` was not already provided.
// Thread affinity: thread-safe value type.
struct DocumentFetchResult {
    bool ok = false;
    QString updatedAt;
    QString markdown;
    QString error;
    // Optional SHA-256 hex of the exact raw file bytes fetched.
    std::optional<QString> contentHash = std::nullopt;
};

using SaveCompletion = std::function<void(const DocumentSaveResult &)>;
using SaveCallback = std::function<void(const DocumentSaveRequest &, SaveCompletion)>;
using FetchLatestCompletion = std::function<void(const DocumentFetchResult &)>;
using FetchLatestCallback = std::function<void(FetchLatestCompletion)>;
using FlushCompletion = std::function<void(bool ok, const QString &error)>;

// Callbacks connecting DocumentSyncController to DocumentController.
// Thread affinity: UI thread only.
struct DocumentSyncHost {
    std::function<MarkdownBlockDocument()> getDraft;
    std::function<void(
        const MarkdownBlockDocument &document,
        const QVector<BlockChange> &incomingChanges)>
        applyCleanReload;
    std::function<void(
        const MarkdownBlockDocument &document,
        const QVector<BlockChange> &landedChanges,
        const QVector<MarkdownBlockConflict> &conflicts)>
        applyDirtyMerge;
    std::function<QString()> generateBlockId;
};

// Debounced autosave, bounded transient retry, CAS conflict recovery, flush
// coordination, echo suppression, and external-write reload/merge engine.
// Thread affinity: UI thread only.
class DocumentSyncController : public QObject {
    Q_OBJECT

public:
    static constexpr int kDefaultDebounceMs = 750;
    static constexpr int kDefaultRetryDelayMs = 5000;
    static constexpr int kDefaultMaxRetries = 3;
    static constexpr int kDefaultMaxCasRecoveries = 5;

    explicit DocumentSyncController(QObject *parent = nullptr);
    ~DocumentSyncController() override;
    Q_DISABLE_COPY_MOVE(DocumentSyncController)

    void setHost(DocumentSyncHost host);
    void setSaveCallback(SaveCallback callback);
    void setFetchLatestCallback(FetchLatestCallback callback);

    void setDebounceMs(int ms) noexcept { m_debounceMs = ms; }
    void setRetryDelayMs(int ms) noexcept { m_retryDelayMs = ms; }
    void setMaxRetries(int count) noexcept { m_maxRetries = count; }
    void setMaxCasRecoveries(int count) noexcept { m_maxCasRecoveries = count; }

    QString documentId() const { return m_documentId; }
    QString revision() const { return m_revision; }
    std::optional<QString> contentHash() const { return m_contentHash; }
    void setContentHash(std::optional<QString> hash) { m_contentHash = std::move(hash); }
    QString writerInstance() const { return m_writerInstance; }
    bool isDirty() const noexcept { return m_editVersion != m_savedVersion; }
    bool isSaving() const noexcept { return m_inFlight; }
    QString lastError() const { return m_lastError; }
    const MarkdownBlockDocument &baseDocument() const noexcept { return m_baseDocument; }

    // Reset state when opening or loading a document.
    void reset(
        const QString &documentId,
        const QString &updatedAt,
        const MarkdownBlockDocument &initialDocument,
        std::optional<QString> contentHash = std::nullopt);

    // Notify that the user modified the draft.
    void markDirty();

    // Mark clean without saving (e.g. after a local file save).
    void markClean(
        const QString &updatedAt,
        const MarkdownBlockDocument &savedDocument,
        std::optional<QString> contentHash = std::nullopt);
    void setDocumentId(const QString &documentId) { m_documentId = documentId; }

    // Flush any pending/dirty changes immediately and invoke `completion` when
    // the write settles.
    void flush(FlushCompletion completion = {});

    // Suppress change marks on the next outside write (e.g. version restore).
    void expectOwnWrite();
    void cancelOwnWrite();

    // Deliver an external content update (from WebSocket resource_change or
    // file watcher). Handles echo suppression, clean reload, or 3-way dirty merge.
    void handleExternalUpdate(
        const QString &updatedAt,
        const QString &markdown,
        const QString &writerInstance = {},
        std::optional<QString> contentHash = std::nullopt);

    void dispose();

signals:
    void dirtyChanged(bool dirty);
    void savingChanged(bool saving);
    void saveErrorChanged(const QString &error);
    void saveSucceeded(const QString &updatedAt);
    void saveFailed(const QString &error);
    void externalReloaded();
    void externalMerged(int conflictCount);

private:
    void scheduleDebounce();
    void scheduleRetry();
    void startSave(bool isFlush);
    void handleSaveCompleted(
        const DocumentSaveResult &result,
        const MarkdownBlockDocument &savedDraft,
        quint64 savedEditVersion,
        const QString &sentRevision,
        const std::optional<QString> &sentContentHash,
        bool isFlush);
    void recoverFromCasConflict(
        const QString &latestUpdatedAt,
        const QString &latestMarkdown,
        const std::optional<QString> &latestContentHash,
        const QString &conflictError,
        const QString &sentRevision,
        const std::optional<QString> &sentContentHash,
        bool isFlush);
    void finishCasRecovery(
        const QString &latestUpdatedAt,
        const QString &latestMarkdown,
        const std::optional<QString> &latestContentHash,
        const QString &conflictError,
        const QString &sentRevision,
        const std::optional<QString> &sentContentHash,
        bool isFlush);
    void finishPendingFlushes(bool ok, const QString &error);
    void setSavingState(bool saving);
    void setErrorState(const QString &error);
    void emitDirtyIfChanged(bool wasDirty);
    QString generateId() const;

    DocumentSyncHost m_host;
    SaveCallback m_saveCallback;
    FetchLatestCallback m_fetchLatestCallback;

    QTimer m_debounceTimer;
    QTimer m_retryTimer;

    int m_debounceMs = kDefaultDebounceMs;
    int m_retryDelayMs = kDefaultRetryDelayMs;
    int m_maxRetries = kDefaultMaxRetries;
    int m_maxCasRecoveries = kDefaultMaxCasRecoveries;

    QString m_documentId;
    QString m_revision;
    std::optional<QString> m_contentHash;
    QString m_writerInstance;
    MarkdownBlockDocument m_baseDocument;

    quint64 m_editVersion = 0;
    quint64 m_savedVersion = 0;
    quint64 m_generation = 0;

    bool m_inFlight = false;
    bool m_followupRequested = false;
    bool m_flushAfterInFlight = false;
    bool m_expectOwnWrite = false;
    bool m_disposed = false;

    int m_retryCount = 0;
    int m_casRecoveryCount = 0;
    QString m_lastError;

    std::vector<FlushCompletion> m_pendingFlushes;
};

}  // namespace nt::document_editor
