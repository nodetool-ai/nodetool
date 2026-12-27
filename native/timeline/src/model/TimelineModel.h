#pragma once

#include "app/EditRegistry.h"
#include "model/ChangeSet.h"
#include "model/DocumentEdit.h"
#include "model/DocumentIndex.h"
#include "model/DocumentJsonView.h"
#include "model/SnapshotJsonCache.h"
#include "model/TimelineSource.h"
#include "model/TimelineTypes.h"
#include "model/TrackListModel.h"

#include <QHash>
#include <QJsonArray>
#include <QObject>
#include <QSet>
#include <QUndoStack>
#include <QThread>
#include <atomic>

#include <functional>
#include <memory>
#include <optional>
#include <vector>
#include <QtQmlIntegration/qqmlintegration.h>

class AutomationRecorder;
namespace nt::documentservice { class DocumentServiceClient; }

// Registers the UI-thread value without adding QML dependencies to timeline_core.
struct ChangeSetForeign {
    Q_GADGET
    QML_FOREIGN(ChangeSet)
    QML_VALUE_TYPE(changeSet)
};

// Emits only the notifications that touch one key: a clip, a track, or the track
// list. A listener for one key costs nothing on an edit elsewhere.
// Owned by its TimelineModel through Qt parent ownership.
// Thread affinity: UI thread only.
class ChangeKeyNotifier : public QObject {
    Q_OBJECT
public:
    using QObject::QObject;
    int receiverCount(bool transient) const {
        return transient ? receivers(SIGNAL(previewed(ChangeSet))) : receivers(SIGNAL(changed(ChangeSet)));
    }
signals:
    // A settled edit touched this key, or the document was replaced.
    void changed(const ChangeSet& changes);
    // A transient preview edit (previewChanged) touched this key.
    void previewed(const ChangeSet& changes);
};

// The document the editor shows. It owns the immutable typed schema tree (`m_root`);
// QML only observes it. As a TimelineSource it emits sourceChanged after settled
// notifications and forwards previewChanged for transient snapshots.
// Thread affinity: UI thread only.
class TimelineModel : public TimelineSource {
    Q_OBJECT
    Q_MOC_INCLUDE("audio/automation/AutomationRecorder.h")
    QML_ELEMENT
    QML_UNCREATABLE("Created by main")
    Q_PROPERTY(QString effectMatteId READ effectMatteId NOTIFY effectMatteChanged)
    Q_PROPERTY(QString timelineId READ timelineId NOTIFY timelineIdChanged)
    Q_PROPERTY(QString projectId READ projectId NOTIFY projectIdChanged)
    Q_PROPERTY(QString sourcePath READ sourcePath NOTIFY sourcePathChanged)
    Q_PROPERTY(QString name READ name NOTIFY nameChanged)
    Q_PROPERTY(double fps READ fps NOTIFY fpsChanged)
    Q_PROPERTY(bool dropFrame READ dropFrame NOTIFY dropFrameChanged)
    Q_PROPERTY(double durationMs READ durationMs NOTIFY durationMsChanged)
    Q_PROPERTY(int canvasWidth READ canvasWidth NOTIFY canvasWidthChanged)
    Q_PROPERTY(int canvasHeight READ canvasHeight NOTIFY canvasHeightChanged)
    // The later of `durationMs` and the last clip end (TracksRegion `contentEndMs`).
    Q_PROPERTY(double contentEndMs READ contentEndMs NOTIFY contentEndMsChanged)
    Q_PROPERTY(int clipCount READ clipCount NOTIFY clipCountChanged)
    Q_PROPERTY(TrackListModel* tracks READ tracks CONSTANT)
    Q_PROPERTY(AutomationRecorder* automationRecorder READ automationRecorder CONSTANT)
    // The edit history (D10): one command per edit, one per gesture.
    Q_PROPERTY(QUndoStack* undoStack READ undoStack CONSTANT)
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY historyChanged)
    Q_PROPERTY(bool canRedo READ canRedo NOTIFY historyChanged)
    Q_PROPERTY(QString undoText READ undoText NOTIFY historyChanged)
    Q_PROPERTY(QString redoText READ redoText NOTIFY historyChanged)
    Q_PROPERTY(bool documentServiceActive READ documentServiceActive NOTIFY documentServiceChanged)
    Q_PROPERTY(bool documentServiceReady READ documentServiceReady NOTIFY documentServiceChanged)
    Q_PROPERTY(bool documentServicePending READ documentServicePending NOTIFY documentServiceChanged)
    Q_PROPERTY(bool documentServiceEditsRetained READ documentServiceEditsRetained NOTIFY documentServiceChanged)
    Q_PROPERTY(bool documentServiceAutomationRetryAvailable READ documentServiceAutomationRetryAvailable NOTIFY documentServiceChanged)
    Q_PROPERTY(QString documentServiceError READ documentServiceError NOTIFY documentServiceChanged)
    Q_PROPERTY(qint64 documentServiceRevision READ documentServiceRevision NOTIFY documentServiceChanged)
    // The document's `markers` ({id, timeMs, label, color?, note?}), in
    // document order.
    Q_PROPERTY(QVariantList markers READ markers NOTIFY markersChanged)
    // A read-only document takes no edit: applyEdit, commitEdit and the
    // marker edits return no edit. A cloud timeline opened by a viewer, or
    // one whose access was removed, is read-only.
    Q_PROPERTY(bool readOnly READ readOnly NOTIFY readOnlyChanged)

public:
    // Observer installation and callbacks are UI-thread only. The disabled path
    // reads one relaxed atomic and never constructs payloads or lifetime guards.
    class MeasurementObserver {
    public:
        virtual ~MeasurementObserver() = default;
        virtual void phase(const char*, bool) const noexcept = 0;
        virtual void crossing(const char*, const QJsonValue&) const noexcept = 0;
    };
private:
    struct MeasurementRegistration {
        // Shared with scopes because a callback may destroy the model.
        std::shared_ptr<const MeasurementObserver> observer;
        unsigned active = 0; // UI thread only.
    };
public:
    bool clearMeasurementObserver() noexcept {
        Q_ASSERT(QThread::currentThread() == thread());
        if (m_measurement && m_measurement->active) { return false; }
        m_measuring.store(false, std::memory_order_relaxed);
        m_measurement.reset();
        return true;
    }
    bool setMeasurementObserver(std::shared_ptr<const MeasurementObserver> observer) {
        Q_ASSERT(QThread::currentThread() == thread());
        if (m_measurement && m_measurement->active) { return false; }
        m_measurement = observer ? std::make_shared<MeasurementRegistration>(MeasurementRegistration{std::move(observer), 0}) : nullptr;
        m_measuring.store(bool(m_measurement), std::memory_order_relaxed);
        return true;
    }
    template<class Payload>
    void crossing(const char* site, Payload&& payload) const {
        if (!m_measuring.load(std::memory_order_relaxed)) { return; }
        Q_ASSERT(QThread::currentThread() == thread());
        // Keep the observer alive if the callback destroys the model.
        const auto observer = m_measurement;
        ++observer->active;
        observer->observer->crossing(site, payload());
        --observer->active;
    }
    class Measurement {
    public:
        Measurement(const TimelineModel& model, const char* phase) : m_phase(phase) {
            if (!model.m_measuring.load(std::memory_order_relaxed)) { return; }
            Q_ASSERT(QThread::currentThread() == model.thread());
            m_observer = model.m_measurement;
            ++m_observer->active;
            m_observer->observer->phase(m_phase, true);
        }
        ~Measurement() noexcept {
            if (!m_observer) { return; }
            m_observer->observer->phase(m_phase, false);
            --m_observer->active;
        }
        Measurement(const Measurement&) = delete;
        Measurement& operator=(const Measurement&) = delete;
    private:
        // Shared with the model because a synchronous signal can destroy it
        // before this scope closes. Destruction never accesses the model.
        std::shared_ptr<MeasurementRegistration> m_observer;
        const char* m_phase;
    };
    explicit TimelineModel(QObject* parent = nullptr);
    ~TimelineModel() override;

    void setTimeline(nt::Timeline timeline);
    void setMediaPlayhead(double timeMs);
    AutomationRecorder* automationRecorder();
    // Rewrites one undo checkpoint (a raw sequence) for an adopted external change.
    using HistoryRebase = std::function<QJsonObject(const QJsonObject&)>;
    // Replace the document with an adopted external change and rebase the
    // undo history instead of clearing it.
    void adoptExternalTimeline(nt::Timeline timeline, const HistoryRebase& rebase);
    // Replaces the document with an empty one: every clip leaves the preview,
    // so its decoders close.
    void close();
    Q_INVOKABLE void setEffectMattePreview(const QString& clipId, const QString& effectId);
    QString effectMatteId() const { return QString::fromStdString(m_timeline->matteEffectId); }
    // Adds runtime paths by media identity and refreshes matching snapshot clips (D19).
    void registerMedia(const nt::Clip& media);
    void registerMatteMedia(const QString& assetId, const std::string& path);
    QSet<QString> resolvedMediaPaths() const;
    // True while the loaded document's media plan delivers its clips' media (setTimeline).
    bool mediaBound() const { return m_mediaBinding != nullptr; }

    // The immutable typed document root (authority, D3/D8).
    const nt::schema::Root& root() const { return m_root; }
    const nt::schema::TimelineClip* findSchemaClip(const QString& clipId) const;
    const nt::schema::TimelineTrack* findSchemaTrack(const QString& trackId) const;
    const ChangeSet& lastChangeSet() const { return m_lastChangeSet; }

    // Projected player view (D11) with derived `raw` cache (R8).
    const nt::Timeline& timeline() const { return *m_timeline; }
    // An immutable snapshot the render thread keeps by pointer (D8, D11).
    std::shared_ptr<const nt::Timeline> snapshot() const override;
    // UI-thread writes, audio-thread atomic reads. Never changes document/undo.
    std::optional<double> mixerOverrideValue(const QString& trackId, const QString& param, bool master = false) const;
    void setMixerOverride(const QString& trackId, const QString& param, std::optional<double> value, bool master = false);
    void setDeviceOverride(const QString& trackId, const QString& deviceId, const QJsonObject& patch, bool hold = false);
    // GUI thread only, the single producer of the track instrument's parameter
    // queue. Sends one normalized value to the active plan's instrument. Never
    // changes the document or undo. False means no live instrument or a full queue.
    Q_INVOKABLE bool sendInstrumentParameter(const QString& trackId, int index, double normalized);
    void holdMixerOverride(const QString& trackId,const QString& param,double value, bool master = false);
    void releaseMixerOverride(const QString& trackId,const QString& param,double endMs,double value,double after);

    QString timelineId() const { return m_root ? m_root->id() : QString(); }
    QString projectId() const { return m_root && m_root->has(nt::schema::Document::Field::ProjectId) ? m_root->projectId() : QString(); }
    QString sourcePath() const { return m_timeline->sourcePath; }
    QString name() const { return m_root ? m_root->name() : QString(); }
    double fps() const { return m_timeline->fps; }
    bool dropFrame() const { return m_timeline->dropFrame; }
    double durationMs() const { return m_timeline->durationMs; }
    int canvasWidth() const { return m_timeline->width; }
    int canvasHeight() const { return m_timeline->height; }
    double contentEndMs() const;
    int clipCount() const { return m_root ? static_cast<int>(m_root->clips.size()) : 0; }
    TrackListModel* tracks() const { return m_tracks; }

    QUndoStack* undoStack() const { return m_undo; }
    bool canUndo() const;
    bool canRedo() const;
    QString undoText() const;
    QString redoText() const;
    Q_INVOKABLE bool undo();
    Q_INVOKABLE bool redo();

    // A service session opens into an empty model on the UI thread.
    bool openDocumentService(quint16 port, const QString& token);
    Q_INVOKABLE bool reconnectDocumentService();
    Q_INVOKABLE void discardDocumentServiceEdits();
    bool documentServiceEditsRetained() const;
    bool documentServiceActive() const;
    bool documentServiceReady() const;
    bool documentServicePending() const;
    QString documentServiceError() const;
    bool documentServiceAutomationRetryAvailable() const;
    bool commitAutomationPass(const QJsonObject& payload);
    qint64 documentServiceRevision() const;
    // Initial command application preserves active automation gestures. History
    // navigation and source changes outside this scope invalidate them.
    bool pushingCommand() const { return m_pushingCommand; }
    void pushCommand(std::unique_ptr<QUndoCommand> command);
    // Assistant review (issue #8146). While a staging scope is open, or once for a named edit after
    // stageNextEdit, a document command is handed to the stager instead of the undo stack, and the
    // document stays as it was. The stager decides what to do with the before and after roots.
    struct StagedCommit {
        QString label;
        QString editName;     // the registered edit that made it, or empty for a commit of roots
        QJsonObject payload;  // that edit's payload
        nt::schema::Root before;
        nt::schema::Root after;
    };
    using CommitStager = std::function<void(const StagedCommit&)>;
    void setCommitStager(CommitStager stager) { m_stager = std::move(stager); }
    // An edit that finishes later, such as filler removal after its audio analysis, is staged
    // when it lands. Cleared by clearStagedNext or when it is staged.
    void stageNextEdit(const QString& editName) { m_stageNext.insert(editName); }
    void clearStagedNext() { m_stageNext.clear(); }
    // Commits handed to the stager so far. A caller compares it before and after a call.
    quint64 stagedCommits() const { return m_stagedCommits; }
    class StagingScope {
    public:
        explicit StagingScope(TimelineModel& model) : m_model(model) { ++m_model.m_stagingDepth; }
        ~StagingScope() { --m_model.m_stagingDepth; }
        StagingScope(const StagingScope&) = delete;
        StagingScope& operator=(const StagingScope&) = delete;
    private:
        TimelineModel& m_model;
    };
    // Counts document replacements (setTimeline, close). A gesture started
    // under one generation never writes into another.
    quint64 documentGeneration() const override { return m_generation; }
    bool hasTransient() const override { return m_hasTransient; }
    // Keyed notifications. Each notifier is created on first use and lives as long
    // as the model. A full replacement reaches every notifier.
    ChangeKeyNotifier* clipNotifier(const QString& clipId);
    ChangeKeyNotifier* trackNotifier(const QString& trackId);
    // The track list or the master channel changed: any track row, the order, or `master`.
    ChangeKeyNotifier* trackListNotifier();
    // One of `fields` changed on any clip, or clips were added, removed or reordered.
    // One notification per edit, however many of the fields changed.
    ChangeKeyNotifier* clipFieldNotifier(const QStringList& fields);
    // A top-level document field changed, such as `tempo`, or the document was replaced.
    ChangeKeyNotifier* documentFieldNotifier(const QString& field);
    // Increments for every change that the editor did not push itself: undo, redo, a
    // replacement, a sync or a transient preview. A gesture token taken under one
    // value is stale under the next. externalEdit() fires on each increment.
    quint64 externalEditGeneration() const { return m_externalEditGeneration; }
    // Receivers that the keyed notifiers reached, for the perf harness.
    qint64 keyedListenerCalls() const { return m_keyedListenerCalls; }
    // Rows and headers that the JSON views encoded, for the perf harness.
    qint64 jsonViewEncodes() const { return m_jsonView.encodes(); }

    // The document as the server holds it (D9 boundary): derived from `m_root`.
    QJsonArray clipsJson() const;
    // The tracks as JSON for QML properties that take JSON. Cached per track list, so
    // every listener of one notification shares one array and compares it in O(1).
    QJsonArray tracksJson() const;
    // The clip as JSON without its notes, controllers and versions, for the
    // inspector properties. Cached per clip node, so every inspector shares one
    // object, and an edit of a MIDI clip encodes no note.
    QJsonObject clipInspectorObject(const QString& clipId) const;
    // clipInspectorObject as a QVariantMap, cached per clip node as well.
    QVariantMap clipInspectorMap(const QString& clipId) const;
    QByteArray documentJson() const;
    // The JSON form of the typed root for the JSON edits and the gesture code
    // that still takes JSON (typed-document.md step 3.3). Cached per node.
    QJsonObject documentObject() const;
    QJsonObject clipObject(const nt::Clip& clip) const;
    QJsonObject trackObject(const nt::Track& track) const;
    // UI-thread handoff to persistence (D8): the typed root. Unlike snapshot(),
    // this builds no player projection. A worker reads it with no lock.
    nt::schema::Root documentSnapshot() const { return m_root; }
    // Diagnostic maxima per undo command.
    qint64 undoRetainedEntityBytes() const;
    qsizetype undoRetainedSnapshotClips() const;
    // Bytes of the distinct clip rows and note lists that the whole undo history holds.
    // A row shared by several endpoints counts once.
    qint64 undoHistoryClipBytes() const;
    // Replaces the clips array on `m_root` with no undo entry (gestures & live preview).
    bool replaceClips(const QJsonArray& clips);
    // Replaces only the given clips, matched by id, in place.
    bool patchClips(const QJsonArray& changed);
    // Transient preview for one step of a drag (previewChanged only).
    bool previewClips(const QJsonArray& changed);
    // Replaces `m_root` with a typed root, with no undo entry (typed gestures & live preview).
    bool replaceRoot(const nt::schema::Root& nextRoot, bool transient = false);
    // Updates only track effects in the render/audio snapshot, retaining the UI rows.
    bool previewTrackEffects(const QJsonArray& tracks);
    // Shows a track at a height during a resize drag, with no undo entry.
    bool previewTrackHeight(const QString& trackId, double heightPx);
    void settleTransient();
    // O(1) through the snapshot's id index. Null: no such clip.
    const nt::Clip* findClip(const QString& clipId) const;
    // Borrowed indices into timeline(), built once per document root on the UI thread (D13).
    const std::vector<size_t>& trackClipIndices(const QString& trackId) const;
    bool trackClipIndexChanged(const QString& trackId) const;
    // Diagnostic mode emits legacy notifications in addition to exact changes.
    void setDebugCoarseNotifications(bool enabled) { m_debugCoarseNotifications = enabled; }
    quint64 notificationClipVisits() const { return m_notificationClipVisits; }
    quint64 trackIndexVisits() const { return m_docIndex.visits(); }
    quint64 clipQueryVisits() const { return m_clipQueryVisits; }
    quint64 effectClipReads() const { return m_effectClipReads; }
    quint64 noteHistoryScans() const { return 0; }
    quint64 clipValidationParses() const { return m_clipValidationParses; }
    Q_INVOKABLE QVariantMap clipAt(const QString& trackId, double ms) const;
    Q_INVOKABLE QVariantList effectClips(const QStringList& ids) const;
    // True when the last ChangeSet touched the clip (or was structural/fullReplacement).
    Q_INVOKABLE bool clipTouched(const QString& clipId) const;
    // True when the last ChangeSet touched a clip on the track.
    bool trackTouched(const QString& trackId) const;
    // Goes up when the takes (`versions`) of a clip can have changed.
    quint64 takesRevision() const { return m_takesRevision; }
    // Pushes one undo command from `before` to `after` (and applies `after`).
    quint64 commitEdit(const QString& text, const QJsonArray& before, const QJsonArray& after, int mergeId = 0,
                       bool continuation = false);
    // Typed commit: pushes one undo command from `before` to `after` without JSON conversion.
    quint64 commitRoot(const QString& text, const nt::schema::Root& before, const nt::schema::Root& after,
                       int mergeId = 0, bool continuation = false);

    Q_INVOKABLE quint64 applyEdit(const QString& name, const QJsonObject& payload);
    // In a service session the nonzero token means queued, with the document
    // updated by the subsequent confirmed delta.
    Q_INVOKABLE quint64 applyEditBatch(const QJsonArray& edits, const QString& label = {});
    quint64 applyServiceGesture(const QJsonArray& edits, const QString& label,
                                const nt::schema::Root& before, const nt::schema::Root& after,
                                std::function<void()> applied);
    // Synchronous edit callable (accepts either a typed Edit or a legacy JSON Edit).
    quint64 applyEdit(const QString& label, const QJsonObject& payload, const nt::app::Edit& edit);

    bool readOnly() const;
    // False before the first document and after close(): there is nothing to save.
    bool hasDocument() const { return m_hasDocument; }
    void setReadOnly(bool readOnly);

    // Settlement (typed-document.md): binds to the last undo entry matching `token`.
    bool settleCommand(quint64 token, const QJsonObject& document);
    bool settleDocument(const QJsonObject& document);
    // The newest undo entry while it is the current state: its settlement token and the document
    // before it. Token 0 and a null root for an empty stack, a cursor below the top, or an entry
    // that is not a document command.
    struct LastCommand {
        quint64 token = 0;
        nt::schema::Root before;
    };
    LastCommand lastCommand() const;
    // Updates `projectId` with no undo entry. Undo and redo keep the current projectId (D4).
    bool setProjectId(const QString& projectId);

    // Moves one clip to a new start on its track, as one undoable edit.
    Q_INVOKABLE bool setName(const QString& name);
    Q_INVOKABLE bool moveClip(const QString& clipId, double startMs);

    // Markers: typed edits on `m_root->markers`.
    QVariantList markers() const;
    QJsonArray markersJson() const;
    bool replaceMarkers(const QJsonArray& markers);
    Q_INVOKABLE QString addMarker(double timeMs, const QString& label);
    Q_INVOKABLE bool deleteMarker(const QString& markerId);

signals:
    void mixerOverrideChanged(const QString& trackId, const QString& param);
    void beforeCommand();
    void timelineIdChanged();
    void projectIdChanged();
    void sourcePathChanged();
    void nameChanged();
    void fpsChanged();
    void dropFrameChanged();
    void durationMsChanged();
    void canvasWidthChanged();
    void canvasHeightChanged();
    void contentEndMsChanged();
    void clipCountChanged();
    void changed(const ChangeSet& changes);
    // Compatibility notifications: full replacement, or diagnostic mode only.
    void timelineChanged();
    void commandSettled();
    // Compatibility notification for a full replacement (or diagnostic mode).
    void clipsChanged();
    // A new document replaced the old one (emitted before clipsChanged).
    void documentReplaced();
    void markersChanged();
    void readOnlyChanged();
    void historyChanged();
    void documentServiceChanged();
    // A transient snapshot for the preview (previewClips).
    void previewChanged();
    void effectMatteChanged();
    // See externalEditGeneration().
    void externalEdit();

private:
    bool installServiceDocument(const QJsonObject& frame, bool snapshot);
    bool installRoot(const nt::schema::Root& nextRoot, bool fullReplacement = false, bool transient = false);
    bool installFromHistory(const nt::schema::Root& targetRoot, bool notifyBefore = true);
    void notifyChanges(bool forceFullReplacement = false);
    void notifyCompatibility(const ChangeSet& changes);
    void installTimeline(nt::Timeline timeline, const HistoryRebase* rebase);
    bool rebaseHistory(const HistoryRebase& rebase);
    bool patch(const QJsonArray& changed, bool transient);
    void clearMixerOverrides();
    void notifyKeys(const ChangeSet& changes, bool transient);
    void noteExternalEdit();

    bool m_debugCoarseNotifications = qEnvironmentVariableIntValue("NT_TIMELINE_DEBUG_COARSE") == 1;
    // Shared immutable typed root (authority, D3/D8).
    nt::schema::Root m_root;
    // Baseline root at the last notifyChanges() emission (for D5 diff).
    nt::schema::Root m_notifiedRoot;
    // Previous projected snapshot for runtime/sourcePath comparison.
    std::shared_ptr<const nt::Timeline> m_notifiedSnapshot;
    quint64 m_notifiedGeneration = 0;
    quint64 m_notificationClipVisits = 0;
    double m_notifiedContentEnd = 0;
    // Derived document index keyed to m_root (D13).
    nt::app::DocumentIndex m_docIndex;
    ChangeSet m_lastChangeSet;
    bool m_allClipsTouched = true;
    QSet<QString> m_lastTouchedClips;
    QSet<QString> m_lastTouchedTracks;
    // D19: runtime-only media path changes queued for the next notifyChanges().
    QHash<QString, QSet<QString>> m_runtimeClipChanges;
    QSet<QString> m_runtimeChangedTracks;
    bool m_hasTransient = false;

    std::atomic<bool> m_measuring{false};
    // Shared with active scopes, UI-thread only.
    std::shared_ptr<MeasurementRegistration> m_measurement;
    mutable quint64 m_clipQueryVisits = 0;
    mutable quint64 m_effectClipReads = 0;
    quint64 m_clipValidationParses = 0;
    mutable SnapshotJsonCache m_jsonCache;
    mutable DocumentJsonView m_jsonView;
    // clipInspectorObject and clipInspectorMap cache, by clip id: the clip node
    // the entry was built from, its object, and its map once a reader asks.
    struct ClipInspectorEntry {
        nt::schema::Box<nt::schema::TimelineClip> node;
        QJsonObject object;
        std::optional<QVariantMap> map;
    };
    ClipInspectorEntry* clipInspectorEntry(const QString& clipId) const;
    mutable QHash<QString, ClipInspectorEntry> m_clipInspectorMaps;
    bool m_pushingCommand = false;
    CommitStager m_stager;
    int m_stagingDepth = 0;
    QSet<QString> m_stageNext;
    QString m_applyingEdit;
    QJsonObject m_applyingPayload;
    quint64 m_stagedCommits = 0;
    // UI-only map. The model and published plans share each atomic handoff.
    mutable QHash<QString, std::shared_ptr<std::atomic<std::uint64_t>>> m_deviceRevisions;
    mutable QHash<QString, std::shared_ptr<nt::MixerOverride>> m_deviceOverrides;
    mutable std::shared_ptr<nt::MixerOverride> m_masterMixerOverride;
    mutable QHash<QString, std::shared_ptr<nt::MixerOverride>> m_mixerOverrides;
    mutable QHash<QString, std::shared_ptr<nt::InstrumentParameterLink>> m_instrumentLinks;
    // Shared with snapshot readers. Keep the source alive to compare cache identity safely.
    mutable std::shared_ptr<const nt::Timeline> m_mixerSnapshotSource, m_mixerSnapshot;
    // UI thread, uniquely model-owned. Views borrow the recorder and its host clock.
    std::unique_ptr<AutomationRecorder> m_automationRecorder;
    quint64 m_takesRevision = 0;
    // Projected immutable player snapshot shared with render/audio readers (D8, D11).
    std::shared_ptr<const nt::Timeline> m_timeline;
    TrackListModel* m_tracks;
    QUndoStack* m_undo;
    // Uniquely model-owned, with all socket and projection work on the UI thread.
    std::unique_ptr<nt::documentservice::DocumentServiceClient> m_documentService;
    bool m_readOnly = false;
    bool m_hasDocument = false;
    bool m_closing = false;  // close() installs an empty document that is no document
    quint64 m_generation = 0;
    // Keyed notifiers are children of this model (Qt parent ownership), never removed.
    QHash<QString, ChangeKeyNotifier*> m_clipNotifiers;
    QHash<QString, ChangeKeyNotifier*> m_trackNotifiers;
    struct ClipFieldNotifier {
        QSet<QString> fields;
        ChangeKeyNotifier* notifier = nullptr;
    };
    QHash<QString, ClipFieldNotifier> m_clipFieldNotifiers;  // keyed by the sorted joined field names
    QHash<QString, ChangeKeyNotifier*> m_documentFieldNotifiers;
    ChangeKeyNotifier* m_trackListNotifier = nullptr;
    quint64 m_externalEditGeneration = 0;
    qint64 m_keyedListenerCalls = 0;
    // D13: resolved runtime media paths keyed by mediaKey(schema::TimelineClip) and matte assetId.
    double m_mediaPlayhead = 0;
    std::unique_ptr<nt::TimelineMediaBinding> m_mediaBinding;
    QHash<QString, nt::app::ResolvedMediaPaths> m_media;
    QHash<QString, std::string> m_mattes;
};
