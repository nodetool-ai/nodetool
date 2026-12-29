#pragma once

// Saving a server timeline (PLAN.md M5b; DESIGN.md D4, D31, D34).
//
// A save goes through Host Documents (`timeline.update` on a server) with
// `{id, baseUpdatedAt, mutationId, editingInstance, document, fps, width, height}`.
// The request runs on the Host's lanes. The UI thread only waits in an event loop.
// One save stays pending until the server answers it: a lost reply (Timeout,
// Offline, Cancelled, a server error) keeps its mutation id, base and body,
// and the next save repeats it before it sends a newer edit with a new id
// on the revision that the repeat returned (host interface, section 7.4).
// `document` is the raw sequence the editor holds (every field the server
// sent, edited clips included) without the sequence-row fields (id, name,
// fps, size, duration, timestamps). The server compares `baseUpdatedAt` and
// swaps atomically:
//   - success: the response's `updatedAt` becomes the next base, and the sent
//     content becomes the acknowledged content.
//   - refusal for undeclared keys (Invalid with unknown fields): nothing was
//     saved. The save is over and is not retried. The edits stay, the current
//     document goes to `<id>.recovery.json`, and `unknownFields` names the paths.
//   - conflict (`error.data.apiCode` ALREADY_EXISTS, or `code` CONFLICT):
//     write the current local document to `<id>.local.json`, fetch and merge
//     the newer server copy without ops, then retry on the
//     debounce (D34). Stop only if recovery fails, the revision does not
//     advance, or five recoveries in one chain do not settle the conflict.
//     In that stopped state, failed fetches retry with the doubling delay.
//     A committed edit, notice or reconnect refresh starts a new chain.
//     Committed edits keep the local copy current until saving succeeds.
//     Remove only this session's local copy once a save leaves it clean.
//     The conflict property stays true throughout recovery until the merged
//     document is saved or clean again, and while recovery is stopped.
//   - any other failure: the current document is written to
//     `<id>.recovery.json`; a transient one (no answer, 5xx, 408, 429) is retried
//     with a doubling delay, up to 30 s.
// A recovery or conflict file that cannot be written is reported
// (`recoveryError`, `lastError`). The client never saves without a base.
//
// Dirty compares the document and editable row settings (fps, width, height)
// with acknowledged content, so a merged command, an undo during a save, or a branch
// cannot pass for saved. The undo stack's clean state follows it, for the UI.
// Autosave runs after 5 s idle or 30 s of continued edits (D34) while the document is
// dirty. A document differing from the last undo-stack notification is a
// gesture preview: timers wait and recheck until it is committed or cancelled.
// Explicit saves also refuse previews. `flushBeforeQuit` saves what is pending
// within a bounded elapsed time, or leaves a recovery file (in a fallback
// folder when the backup folder takes none). Fallbacks are namespaced by
// serverKey/userKey. `keptCopy` names only the
// current raw document. Recovery stays until a replacement is written.
// If every folder rejects quit recovery, compact JSON goes to stderr between
// explicit markers. No file was kept, so the exit code still reports loss.
//
// External sync starts on a zero-delay timer, unless setExternalSync(false)
// disables it first. Updated notices ignore own echoes and coalesce during
// saves/fetches. Reconnect/resync fetches once, merging without ops. Fetches
// resolve assets and probe media off the GUI thread. Only newer copies apply,
// after any gesture preview ends. Clean editors adopt without a save. Dirty
// editors merge against the last loaded/adopted/saved document, acknowledge
// the server content, retain refused units' previous merge base, and debounce
// a save of the merged draft. Refused values are offered as externalConflicts.
// Accept is one undoable acceptExternalUnit edit. Discard keeps the draft.
// The document applier rebases native undo checkpoints with the external
// delta. Typed checkpoints retain the JSON rebaser and replay fallback.
// A missing applier or invalid merge keeps the draft and a local copy, with
// an error. A deleted sequence stops server writes and keeps committed work
// locally. Quit allows one synchronous CAS recovery within its total budget.
//
// Startup archives earlier recovery/local files with a timestamp and unique
// suffix, preserving their kind. Backup and namespaced fallback folders are
// scanned, including archives from older launches. `earlierCopy` offers one
// at a time. Restore applies document content through one restoreDocument
// edit, preserving the loaded sequence row and save base. Even after server
// acknowledgement the archive stays offered until explicit Discard.

#include "server/ServerTimeline.h"
#include "server/sync/ResourceChangeClient.h"
#include "server/sync/TimelineMerge.h"
#include "model/generated/TimelineSchema.h"

#include <nodetool/documents/documents.h>
#include <nodetool/session/session.h>

#include <QElapsedTimer>
#include <QDeadlineTimer>
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QStringList>
#include <QTimer>
#include <QUrl>
#include <QVariantList>

#include <cstdio>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

class QUndoStack;
class QThread;

namespace nt::server {

class TimelineHost;

struct SaveTarget {
    QUrl server;
    QString token;
    QString timelineId;
    QString backupDir;  // the folder that holds `<id>.json`, the raw backup of the last load
    // When set, a save goes only to the server that answers with this instance token.
    QString expectedInstance = {};
    // The Documents handle that saves. Empty: uses host->documents() or opens a server handle.
    // Shared because the app's other document users can hold the same handle.
    std::shared_ptr<nodetool::documents::Documents> documents = {};
    // Optional unified TimelineHost (Local Datastore or Remote ServerSession).
    // Shared across Documents, MediaStore, Rows, and ResourceChangeClient.
    std::shared_ptr<TimelineHost> host = {};
};

struct SaveResult {
    bool ok = false;
    bool conflict = false;
    QString updatedAt;
    QStringList unknownFields;  // the document paths the server's schema does not declare
    QString error;
    QString keptCopy;  // the local document written on a conflict or a failure
    QString recoveryError;  // a recovery or conflict file that could not be written
};

// What a manual save returns to QML, the menus and the assistant.
struct SaveDocumentResult {
    Q_GADGET
    Q_PROPERTY(bool ok MEMBER ok)
    Q_PROPERTY(QString error MEMBER error)
    Q_PROPERTY(bool conflict MEMBER conflict)
public:
    bool ok = false;
    QString error;
    bool conflict = false;
};

// The document part of a raw sequence: everything but the sequence-row fields.
QJsonObject documentForSave(const QJsonObject& rawSequence);
// The same projection of a typed root (D9 boundary: `toJson`, then the selection).
QJsonObject documentForSave(const nt::schema::Root& root);
// What a save sends and acknowledges: `{document, fps, width, height}`.
QJsonObject saveContent(const nt::schema::Root& root);
// D22: true when the save projections of the two roots are equal. Equal
// pointers give the answer with no field comparison.
bool sameSaveContent(const nt::schema::Root& a, const nt::schema::Root& b);
// The typed root of a raw sequence, with no normalization (D1, D9 boundary).
nt::schema::Root rootFromJson(const QJsonObject& rawSequence);

class AutosaveController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString externalState READ externalState NOTIFY stateChanged)
    Q_PROPERTY(QVariantList externalConflicts READ externalConflicts NOTIFY stateChanged)
    Q_PROPERTY(bool dirty READ dirty NOTIFY stateChanged)
    Q_PROPERTY(bool saving READ saving NOTIFY stateChanged)
    Q_PROPERTY(bool conflict READ conflict NOTIFY stateChanged)
    // The paths of the last refused save that the server's schema does not declare.
    Q_PROPERTY(QStringList unknownFields READ unknownFields NOTIFY stateChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY stateChanged)
    // A written copy of the current raw document, or empty.
    Q_PROPERTY(QString keptCopy READ keptCopy NOTIFY stateChanged)
    // Why that copy could not be written; empty when it was.
    Q_PROPERTY(QString recoveryError READ recoveryError NOTIFY stateChanged)
    Q_PROPERTY(QString earlierCopy READ earlierCopy NOTIFY stateChanged)
    Q_PROPERTY(QString earlierCopyError READ earlierCopyError NOTIFY stateChanged)
    Q_PROPERTY(bool restoringEarlier READ restoringEarlier NOTIFY stateChanged)

public:
    // Returns the current typed root on the UI thread (D8). A save captures it
    // and encodes it on a worker.
    using DocumentFn = std::function<nt::schema::Root()>;

    AutosaveController(AssetCacheRoot cache, SaveTarget target, QUndoStack* undo, DocumentFn document,
                       QString baseUpdatedAt, QByteArray sourceJson = {}, QObject* parent = nullptr);
    ~AutosaveController() override;
    const AssetCacheRoot& assetCache() const { return m_cache; }
    const std::shared_ptr<TimelineHost>& host() const noexcept { return m_host; }
    const std::shared_ptr<nodetool::session::ServerSession>& session() const noexcept { return m_session; }

    // Test seam: scheduled or running fetch workers, across controllers.
    static int liveFetchWorkers();

    QString externalState() const { return m_externalState; }
    QVariantList externalConflicts() const;
    Q_INVOKABLE bool acceptExternalConflict(const QString& id, QObject* timeline);
    Q_INVOKABLE bool discardExternalConflict(const QString& id);
    Q_INVOKABLE void setExternalSync(bool on);
    // Test seam: overrides only the WebSocket origin, before deferred startup.
    void setExternalSyncUrl(const QUrl& url) { m_syncUrl = url; }
    Q_INVOKABLE void externalChanged(QString event, QString updatedAt, QJsonArray ops, bool hasOps);
    Q_INVOKABLE void refreshExternal();
    // Tells the socket the project the document is in now (set_open_project).
    // Cheap when the project did not change.
    Q_INVOKABLE void syncOpenProject();
    bool dirty() const;
    bool saving() const { return m_saving; }
    bool conflict() const { return m_conflict; }
    QStringList unknownFields() const { return m_unknownFields; }
    // Deduplicated, sorted 32-hex asset IDs scanned by nodetool::protocol::refsOf during the last save preflight.
    QStringList lastAssetRefs() const { return m_lastAssetRefs; }
    QString lastError() const { return m_lastError; }
    QString keptCopy() const;
    QString recoveryError() const;
    QString baseUpdatedAt() const { return m_base; }
    // The mutation id of the save that has no answer yet, or empty.
    QString pendingMutationId() const { return m_pending ? m_pending->mutationId : QString(); }
    QString earlierCopy() const { return m_earlierCopies.value(0); }
    QString earlierCopyError() const { return m_earlierCopyError; }
    bool restoringEarlier() const { return m_restoringEarlier; }
    Q_INVOKABLE bool restoreEarlierCopy(QObject* timeline);
    Q_INVOKABLE bool discardEarlierCopy();

    void setDebounceMs(int ms) { m_timer.setInterval(ms); }
    void setMaxDeferMs(int ms) { m_deadline.setInterval(ms); }
    void setAutosave(bool on);
    void setRetryBaseMs(int ms) { m_retryBaseMs = ms; }
    // Fallback roots for quit recovery, each with server/user
    // subfolders. Default: the app's local data folder, then the temp folder.
    void setQuitFallbackDirs(const QStringList& dirs);
    // Borrowed stream for the final quit recovery log.
    void setLastResortStream(FILE* stream) { m_lastResortStream = stream; }
    // Test seam: runs on the encoding worker before a save encodes its captured root.
    void setBeforeEncode(std::function<void()> hook) { m_beforeEncode = std::move(hook); }

    // Saves now, dirty or not. Blocks until the server answers.
    SaveResult saveNow();
    Q_INVOKABLE nt::server::SaveDocumentResult saveDocument();
    // Before the app quits: saves pending edits within `timeoutMs` of elapsed
    // time. Returns true when the server holds the current document; otherwise
    // the current document is in `<id>.recovery.json` (or `<id>.local.json` on
    // a conflict), in the backup folder or else a fallback folder; `keptCopy`
    // names it, and is empty when no folder took it. Total write failure
    // also logs the full document to the last-resort stream.
    bool flushBeforeQuit(int timeoutMs);
    // The document changed outside the undo stack's index (a merge).
    void documentChanged();

signals:
    void stateChanged();
    // Legacy measurement seam. Save identity comparisons do not serialize or hash.
    void contentHashed() const;
    void saved(const QString& updatedAt);
    void conflictDetected();
    // A save response filed the timeline under another project.
    void projectChanged(const QString& projectId);
    // Pushed by the server for the open project's folder (sync::ResourceChangeClient).
    void workspaceFilesChanged(const QString& workspaceId);
    void documentFileChanged(const QJsonObject& resource);

private:
    void restartStoppedChain();
    void startExternalSync();
    void queueExternal(const QJsonArray& ops, bool hasOps, bool withoutOps);
    void processExternal();
    void fetchExternal(bool recovery);
    bool applyFetched();
    void syncFailure(const QString& error, bool recovery);
    void clearLocalCopyIfClean();
    void scheduleSave();
    void debounceExpired();
    void findEarlierCopies();
    QString fallbackSubdir() const;
    QStringList copyDirs() const;
    SaveResult keepConflictCopy();
    // `deadlineMs` > 0 cancels the wait after that time; the save stays pending.
    SaveResult save(int deadlineMs = 0);
    struct PendingSave {
        QString mutationId;
        QString base;
        nt::schema::Root root;  // the captured root
        QJsonObject sequence;  // its full sequence
        QByteArray body;  // its saveContent as JSON
        std::vector<std::string> assetRefs;  // deduplicated sorted 32-hex refs from preflight
    };
    nodetool::Result<nodetool::documents::SaveResult> send(const PendingSave& save, int deadlineMs);
    struct Encoded {
        QJsonObject document;  // the full sequence of the captured root
        QByteArray body;  // content as compact JSON
        std::vector<std::string> assetRefs;  // deduplicated sorted 32-hex refs from preflight
        std::optional<nodetool::Error> validationError;  // strict protocol preflight refusal, if any
    };
    // Encodes `root` on a worker while this thread runs its event loop (D8, D22).
    Encoded encodeOnWorker(const nt::schema::Root& root);
    // The root of the last committed-change notification differs from the
    // current one: a gesture preview is active.
    bool previewActive() const;
    void syncClean();
    // Writes `doc` to `<id>.<suffix>.json`; returns the path, or sets `error`.
    QString writeCopy(const QString& suffix, const QJsonObject& doc, QString* error = nullptr);
    QString writeCopyWithFallbacks(const QString& suffix, const QJsonObject& doc, QString* error);
    QString writeCopyIn(const QString& dir, const QString& suffix, const QJsonObject& doc, QString* error);
    QString copyPath(const QString& suffix) const;  // in the backup folder; empty without one
    void removeCopy(const QString& suffix) const;

    const AssetCacheRoot m_cache;
    SaveTarget m_target;
    QUndoStack* m_undo;
    DocumentFn m_document;
    QString m_base;
    QByteArray m_sourceJson;  // Writer order for this revision, shared by value with the encoding worker.
    // Shared with the app/engine host when wired through TimelineHost.
    std::shared_ptr<TimelineHost> m_host;
    // Shared across Documents and ResourceChangeClient in remote mode.
    std::shared_ptr<nodetool::session::ServerSession> m_session;
    std::shared_ptr<nodetool::documents::Documents> m_documents;
    // Ops hold it weakly. Thread-safe post onto this controller's thread.
    std::shared_ptr<nodetool::Receiver> m_receiver;
    std::unique_ptr<nodetool::Subscription> m_localWatch;
    std::optional<PendingSave> m_pending;
    QTimer m_timer;
    QTimer m_deadline;
    QTimer m_retry;
    bool m_retryRecovery = false;
    QPointer<QThread> m_fetchWorker;
    QPointer<QThread> m_restoreWorker;
    std::unique_ptr<nt::TimelineMediaBinding> m_restoredMedia;
    bool m_restoringEarlier = false;
    QTimer m_externalRetry;
    std::unique_ptr<sync::ResourceChangeClient> m_changes;
    QUrl m_syncUrl;
    QJsonObject m_mergeBase;
    struct ExternalConflict {
        sync::MergeConflict unit;
        std::vector<nt::Clip> media;
        std::vector<AssetCacheRoot::Lease> mediaLeases;
        // Shared with TimelineMedia bindings until the conflict is accepted or discarded.
        std::shared_ptr<const nt::TimelineMedia> pendingMedia;
    };
    QList<ExternalConflict> m_externalConflicts;
    std::vector<std::unique_ptr<nt::TimelineMediaBinding>> m_conflictMedia;
    QString m_externalState = QStringLiteral("idle");
    bool m_externalSync = true;
    bool m_fetching = false;
    bool m_deleted = false;
    bool m_pendingExternal = false;
    bool m_pendingHasOps = true;
    bool m_pendingWithoutOps = false;
    QJsonArray m_pendingOps;
    bool m_activeHasOps = false;
    bool m_activeWithoutOps = false;
    QJsonArray m_activeOps;
    bool m_recovering = false;
    int m_casRecoveries = 0;
    bool m_flushing = false;
    std::optional<QDeadlineTimer> m_quitDeadline;
    std::optional<nt::Timeline> m_fetched;
    std::vector<AssetCacheRoot::Lease> m_fetchedLeases;
    QElapsedTimer m_fetchElapsed;
    int m_retryBaseMs = 1000;
    int m_retryAttempt = 0;
    // D22. Shared with the model and its undo history: each root is an
    // immutable snapshot that several owners keep (typed-document.md D3).
    nt::schema::Root m_ackRoot;  // the root whose save the server acknowledged (or the load)
    nt::schema::Root m_committedRoot;  // updated only by committed-change notifications
    nt::schema::Root m_copyRoot;  // the document in m_keptCopy
    std::function<void()> m_beforeEncode;
    bool m_syncing = false;
    bool m_autosave = true;
    bool m_saving = false;
    bool m_conflict = false;
    bool m_recoveryStopped = false;
    QStringList m_unknownFields;
    QStringList m_lastAssetRefs;
    QString m_lastError;
    QString m_keptCopy;
    QString m_recoveryError;
    QStringList m_fallbackDirs;
    QStringList m_earlierCopies;
    QString m_earlierCopyError;
    QSet<QString> m_sessionCopies;
    FILE* m_lastResortStream = stderr;
};

// main()'s exit code after the window closed: flushes `autosave` (may be
// null), keeps `rc` when the server or a copy on disk holds the edits, and
// returns kExitUnsavedEditsLost when nothing does.
inline constexpr int kExitUnsavedEditsLost = 4;
int exitCodeAfterQuit(AutosaveController* autosave, int rc, int timeoutMs);

}  // namespace nt::server
