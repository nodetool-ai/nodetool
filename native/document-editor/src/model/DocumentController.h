#pragma once
// Top-level QML-bindable controller uniting MarkdownBlockModel,
// DocumentOutlineModel, DocumentHistory, DocumentSyncController, change marks,
// staged proposals, merge conflicts, snapshots, selection, and inline assist.
//
// Thread affinity: UI thread only.

#include "core/DocumentAssist.h"
#include "core/DocumentChanges.h"
#include "core/MarkdownBlocks.h"
#include "model/DocumentAuxiliaryModels.h"
#include "model/DocumentHistory.h"
#include "model/DocumentOutlineModel.h"
#include "model/DocumentSyncController.h"
#include "model/MarkdownBlockModel.h"

#include <QObject>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>
#include <memory>
#include <optional>
#include <vector>

namespace nt::document_editor {

// Main controller for NodeTool.DocumentEditor.
// Thread affinity: UI thread only.
class DocumentController : public QObject {
    Q_OBJECT
    QML_NAMED_ELEMENT(DocumentController)

    // Document identity & content.
    Q_PROPERTY(QString documentId READ documentId NOTIFY documentIdChanged)
    Q_PROPERTY(QString fileName READ fileName NOTIFY fileNameChanged)
    Q_PROPERTY(QString title READ title NOTIFY fileNameChanged)
    Q_PROPERTY(QString extension READ extension NOTIFY fileNameChanged)
    Q_PROPERTY(QString documentDirectory READ documentDirectory WRITE setDocumentDirectory NOTIFY documentDirectoryChanged)
    Q_PROPERTY(QString sourceMarkdown READ sourceMarkdown NOTIFY sourceMarkdownChanged)
    Q_PROPERTY(QString viewMode READ viewMode WRITE setViewMode NOTIFY viewModeChanged)

    // Sync & history state.
    Q_PROPERTY(bool dirty READ dirty NOTIFY dirtyChanged)
    Q_PROPERTY(bool saving READ saving NOTIFY savingChanged)
    Q_PROPERTY(bool restoring READ restoring WRITE setRestoring NOTIFY restoringChanged)
    Q_PROPERTY(QString saveError READ saveError NOTIFY saveErrorChanged)
    Q_PROPERTY(QStringList supportedSaveAsFormats READ supportedSaveAsFormats WRITE setSupportedSaveAsFormats NOTIFY supportedSaveAsFormatsChanged)
    Q_PROPERTY(bool saveAsManaged READ saveAsManaged WRITE setSaveAsManaged NOTIFY saveAsManagedChanged)
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY historyChanged)
    Q_PROPERTY(bool canRedo READ canRedo NOTIFY historyChanged)

    // Display & layout state.
    Q_PROPERTY(qreal zoom READ zoom WRITE setZoom NOTIFY zoomChanged)
    Q_PROPERTY(QString paperTheme READ paperTheme WRITE setPaperTheme NOTIFY paperThemeChanged)
    Q_PROPERTY(QString sidePanelTab READ sidePanelTab WRITE setSidePanelTab NOTIFY sidePanelTabChanged)
    Q_PROPERTY(bool sidePanelOpen READ sidePanelOpen WRITE setSidePanelOpen NOTIFY sidePanelOpenChanged)
    Q_PROPERTY(bool snapshotsMode READ snapshotsMode WRITE setSnapshotsMode NOTIFY snapshotsModeChanged)
    Q_PROPERTY(bool directApply READ directApply WRITE setDirectApply NOTIFY directApplyChanged)

    // Focus & selection state.
    Q_PROPERTY(QString activeBlockId READ activeBlockId NOTIFY activeBlockChanged)
    Q_PROPERTY(int activeBlockRow READ activeBlockRow NOTIFY activeBlockChanged)
    Q_PROPERTY(QString selectedText READ selectedText NOTIFY selectionChanged)
    Q_PROPERTY(bool persistentSelectionActive READ persistentSelectionActive WRITE setPersistentSelectionActive NOTIFY persistentSelectionActiveChanged)
    Q_PROPERTY(bool hasMultiBlockSelection READ hasMultiBlockSelection NOTIFY selectionChanged)
    Q_PROPERTY(int selectionStartRow READ selectionStartRow NOTIFY selectionChanged)
    Q_PROPERTY(int selectionEndRow READ selectionEndRow NOTIFY selectionChanged)
    Q_PROPERTY(QString focusedBlockKind READ focusedBlockKind NOTIFY activeBlockChanged)
    Q_PROPERTY(int focusedHeadingLevel READ focusedHeadingLevel NOTIFY activeBlockChanged)

    // Staged proposals, change marks, conflicts, snapshots.
    Q_PROPERTY(bool hasProposal READ hasProposal NOTIFY proposalChanged)
    Q_PROPERTY(QString proposalId READ proposalId NOTIFY proposalChanged)
    Q_PROPERTY(QString proposalDraft READ proposalDraft WRITE setProposalDraft NOTIFY proposalChanged)
    Q_PROPERTY(QString proposalReconcileStatus READ proposalReconcileStatus NOTIFY proposalChanged)
    Q_PROPERTY(bool hasQueuedProposal READ hasQueuedProposal NOTIFY proposalChanged)
    Q_PROPERTY(bool hasChanges READ hasChanges NOTIFY hasChangesChanged)
    Q_PROPERTY(bool hasConflicts READ hasConflicts NOTIFY hasConflictsChanged)
    Q_PROPERTY(int selectedSnapshotVersion READ selectedSnapshotVersion NOTIFY selectedSnapshotVersionChanged)

    // Inline selection assist.
    Q_PROPERTY(bool assistOpen READ assistOpen NOTIFY assistChanged)
    Q_PROPERTY(bool assistBusy READ assistBusy WRITE setAssistBusy NOTIFY assistChanged)
    Q_PROPERTY(QString assistMode READ assistMode NOTIFY assistChanged)
    Q_PROPERTY(QString assistProposedText READ assistProposedText NOTIFY assistChanged)
    Q_PROPERTY(QString assistExplanation READ assistExplanation NOTIFY assistChanged)
    Q_PROPERTY(QString assistError READ assistError WRITE setAssistError NOTIFY assistChanged)

    // Owned row-level models.
    Q_PROPERTY(nt::document_editor::MarkdownBlockModel *blocks READ blocks CONSTANT)
    Q_PROPERTY(nt::document_editor::DocumentOutlineModel *outline READ outline CONSTANT)
    Q_PROPERTY(nt::document_editor::MarkdownBlockModel *snapshotBlocks READ snapshotBlocks CONSTANT)
    Q_PROPERTY(nt::document_editor::DocumentOutlineModel *snapshotOutline READ snapshotOutline CONSTANT)
    Q_PROPERTY(nt::document_editor::DocumentChangesModel *changes READ changes CONSTANT)
    Q_PROPERTY(nt::document_editor::DocumentDiffLineModel *proposalDiff READ proposalDiff CONSTANT)
    Q_PROPERTY(nt::document_editor::DocumentConflictModel *conflicts READ conflicts CONSTANT)
    Q_PROPERTY(nt::document_editor::DocumentSnapshotListModel *snapshots READ snapshots CONSTANT)

public:
    static constexpr qreal kZoomMin = 0.75;
    static constexpr qreal kZoomMax = 2.0;
    static constexpr qreal kZoomStep = 0.1;

    explicit DocumentController(QObject *parent = nullptr);
    ~DocumentController() override;
    Q_DISABLE_COPY_MOVE(DocumentController)

    // Property getters.
    QString documentId() const { return m_documentId; }
    QString fileName() const { return m_fileName; }
    QString title() const { return m_title; }
    QString extension() const { return m_extension; }
    QString documentDirectory() const { return m_documentDirectory; }
    QString sourceMarkdown() const { return m_sourceMarkdown; }
    QString viewMode() const { return m_viewMode; }

    bool dirty() const;
    bool saving() const;
    bool restoring() const noexcept { return m_restoring; }
    QString saveError() const;
    QString lastLocalSaveError() const { return m_lastLocalSaveError; }
    QStringList supportedSaveAsFormats() const { return m_supportedSaveAsFormats; }
    bool saveAsManaged() const noexcept { return m_saveAsManaged; }
    bool saveAsAllowOverwrite() const noexcept { return m_saveAsAllowOverwrite; }
    bool canUndo() const;
    bool canRedo() const;

    qreal zoom() const noexcept { return m_zoom; }
    QString paperTheme() const { return m_paperTheme; }
    QString sidePanelTab() const { return m_sidePanelTab; }
    bool sidePanelOpen() const noexcept { return m_sidePanelOpen; }
    bool snapshotsMode() const noexcept { return m_snapshotsMode; }
    bool directApply() const noexcept { return m_directApply; }

    QString activeBlockId() const { return m_activeBlockId; }
    int activeBlockRow() const noexcept { return m_activeBlockRow; }
    QString selectedText() const { return m_selectedText; }
    bool persistentSelectionActive() const noexcept { return m_persistentSelectionActive; }
    bool hasMultiBlockSelection() const noexcept {
        return m_selectionStartRow >= 0 && m_selectionEndRow >= m_selectionStartRow;
    }
    int selectionStartRow() const noexcept { return m_selectionStartRow; }
    int selectionEndRow() const noexcept { return m_selectionEndRow; }
    QString focusedBlockKind() const { return m_focusedBlockKind; }
    int focusedHeadingLevel() const noexcept { return m_focusedHeadingLevel; }

    bool hasProposal() const noexcept { return m_activeProposal.has_value(); }
    QString proposalId() const;
    QString proposalDraft() const;
    QString proposalReconcileStatus() const { return m_proposalReconcileStatus; }
    bool hasQueuedProposal() const noexcept { return m_queuedProposal.has_value(); }
    bool hasChanges() const noexcept { return m_changes->count() > 0; }
    bool hasConflicts() const noexcept { return m_conflicts->count() > 0; }
    int selectedSnapshotVersion() const noexcept { return m_snapshots->selectedVersion(); }

    bool assistOpen() const noexcept { return m_assistOpen; }
    bool assistBusy() const noexcept { return m_assistBusy; }
    QString assistMode() const { return m_assistMode; }
    QString assistProposedText() const { return m_assistProposedText; }
    QString assistExplanation() const { return m_assistExplanation; }
    QString assistError() const { return m_assistError; }

    // Owned sub-models (C++ owned via std::unique_ptr with CppOwnership).
    MarkdownBlockModel *blocks() const noexcept { return m_blocks.get(); }
    DocumentOutlineModel *outline() const noexcept { return m_outline.get(); }
    MarkdownBlockModel *snapshotBlocks() const noexcept { return m_snapshotBlocks.get(); }
    DocumentOutlineModel *snapshotOutline() const noexcept { return m_snapshotOutline.get(); }
    DocumentChangesModel *changes() const noexcept { return m_changes.get(); }
    DocumentDiffLineModel *proposalDiff() const noexcept { return m_proposalDiff.get(); }
    DocumentConflictModel *conflicts() const noexcept { return m_conflicts.get(); }
    DocumentSnapshotListModel *snapshots() const noexcept { return m_snapshots.get(); }

    // C++ persistence & test seams (no native/host dependency).
    DocumentSyncController *syncController() const noexcept { return m_sync.get(); }
    void setSaveCallback(SaveCallback callback);
    void setFetchLatestCallback(FetchLatestCallback callback);
    void handleExternalUpdate(
        const QString &updatedAt,
        const QString &markdown,
        const QString &writerInstance = {},
        std::optional<QString> contentHash = std::nullopt);
    void setExpectedContentHash(std::optional<QString> contentHash);
    void clearDeferredProposals();
    void flushAsync(FlushCompletion completion);
    void setSnapshotsList(const std::vector<DocumentSnapshotEntry> &entries);
    QVector<KnownMarkdownBlock> currentKnownBlocks() const;
    void setClockProvider(std::function<qint64()> clockFn);
    void setBlockIdGenerator(std::function<QString()> generator);
    void setDisplayPrefsFilePath(const QString &iniFilePath);

    // Document loading & local file I/O.
    Q_INVOKABLE void loadDocument(
        const QString &id,
        const QString &fileName,
        const QString &markdown,
        const QString &updatedAt,
        const QString &knownBlocksJson = {});
    Q_INVOKABLE bool loadLocalFile(const QString &filePath);
    Q_INVOKABLE bool saveLocalFile(const QString &filePath);
    Q_INVOKABLE bool exportLocalFile(const QString &filePath);
    Q_INVOKABLE void setDocumentDirectory(const QString &directory);
    Q_INVOKABLE void setRestoring(bool restoring);
    Q_INVOKABLE void setSupportedSaveAsFormats(const QStringList &formats);
    Q_INVOKABLE void setSaveAsManaged(bool managed);
    Q_INVOKABLE void reportSaveAsFinished(
        bool ok,
        const QString &error = {},
        bool overwriteRequired = false,
        const QString &targetPath = {});

    // View mode, source editing, layout.
    Q_INVOKABLE void setViewMode(const QString &mode);
    Q_INVOKABLE void setSourceMarkdown(const QString &markdown);
    Q_INVOKABLE void setSidePanelTab(const QString &tab);
    Q_INVOKABLE void setSidePanelOpen(bool open);
    Q_INVOKABLE void setDirectApply(bool directApply);

    // Title rename.
    Q_INVOKABLE bool renameTitle(const QString &newTitle);

    // Undo / redo / sync.
    Q_INVOKABLE void undo();
    Q_INVOKABLE void redo();
    Q_INVOKABLE void flush();
    Q_INVOKABLE void requestCloseFlush();
    Q_INVOKABLE void requestManualSnapshot();
    Q_INVOKABLE void expectOwnWrite();
    Q_INVOKABLE void cancelOwnWrite();

    // Display controls.
    Q_INVOKABLE void setZoom(qreal zoom);
    Q_INVOKABLE void zoomIn();
    Q_INVOKABLE void zoomOut();
    Q_INVOKABLE void resetZoom();
    Q_INVOKABLE void setPaperTheme(const QString &theme);

    // Active block & selection.
    Q_INVOKABLE void setActiveBlock(int row);
    Q_INVOKABLE void setActiveBlockById(const QString &blockId);
    Q_INVOKABLE void scrollToBlock(const QString &blockId);
    Q_INVOKABLE void setBlockSelection(
        int row,
        int start,
        int end,
        const QString &selectedPlainText);
    Q_INVOKABLE void setMultiBlockSelection(int anchorRow, int focusRow);
    Q_INVOKABLE void clearMultiBlockSelection();
    Q_INVOKABLE QString copyMultiBlockSelection() const;
    Q_INVOKABLE void deleteMultiBlockSelection();
    Q_INVOKABLE void setPersistentSelectionActive(bool active);

    // Staged proposals.
    Q_INVOKABLE void receiveProposal(
        const QString &proposalId,
        const QString &assetId,
        const QString &threadId,
        const QString &turnId,
        const QString &baseContent,
        const QString &proposedContent);
    Q_INVOKABLE void setProposalDraft(const QString &text);
    Q_INVOKABLE bool acceptProposal(bool forceOverwrite = false);
    Q_INVOKABLE void rejectProposal();
    Q_INVOKABLE void promoteQueuedProposal();
    Q_INVOKABLE void dismissQueuedProposal();

    // Change marks.
    Q_INVOKABLE void revertChange(const QString &blockId);
    Q_INVOKABLE void dismissChange(const QString &blockId);
    Q_INVOKABLE void dismissAllChanges();

    // Merge conflicts.
    Q_INVOKABLE void acceptConflictIncoming(const QString &blockId);
    Q_INVOKABLE void keepConflictDraft(const QString &blockId);

    // Snapshots.
    Q_INVOKABLE void setSnapshotsMode(bool open);
    Q_INVOKABLE void selectSnapshot(int version, const QString &content);
    Q_INVOKABLE void addOrUpdateSnapshot(
        int version,
        const QString &name,
        const QString &saveType,
        const QString &createdAt,
        const QString &content = {});
    Q_INVOKABLE void clearSnapshots();
    Q_INVOKABLE void requestCreateSnapshot();
    Q_INVOKABLE void requestRenameSnapshot(int version, const QString &name);
    Q_INVOKABLE void requestRestoreSnapshot(int version);
    Q_INVOKABLE void requestDeleteSnapshot(int version);

    // Inline selection assist.
    Q_INVOKABLE void openSelectionAssist();
    Q_INVOKABLE void closeSelectionAssist();
    Q_INVOKABLE QString assistSystemPrompt() const;
    Q_INVOKABLE QString buildAssistPromptForInstruction(const QString &instruction) const;
    Q_INVOKABLE void applyAssistReply(const QString &rawReply);
    Q_INVOKABLE bool applyAssistReplacement(const QString &editedText);
    Q_INVOKABLE void setAssistBusy(bool busy);
    Q_INVOKABLE void setAssistError(const QString &error);

    // Export / Import / Embed signal dispatchers.
    Q_INVOKABLE void requestSaveAs(
        const QString &format,
        const QString &directory,
        const QString &name,
        bool allowOverwrite = false);
    Q_INVOKABLE void requestGoogleDocImport(const QString &urlOrId);
    Q_INVOKABLE void requestOpenResource(const QString &uri);

signals:
    void documentIdChanged();
    void fileNameChanged();
    void documentDirectoryChanged();
    void sourceMarkdownChanged();
    void viewModeChanged();
    void dirtyChanged();
    void savingChanged();
    void restoringChanged();
    void saveErrorChanged();
    void supportedSaveAsFormatsChanged();
    void saveAsManagedChanged();
    void saveAsFinished(bool ok, const QString &error, bool overwriteRequired, const QString &targetPath);
    void closeFlushFinished(bool ok, const QString &error);
    void historyChanged();
    void zoomChanged();
    void paperThemeChanged();
    void sidePanelTabChanged();
    void sidePanelOpenChanged();
    void snapshotsModeChanged();
    void directApplyChanged();
    void activeBlockChanged();
    void selectionChanged();
    void persistentSelectionActiveChanged();
    void proposalChanged();
    void hasChangesChanged();
    void hasConflictsChanged();
    void selectedSnapshotVersionChanged();
    void assistChanged();

    void renameRequested(const QString &newFileName);
    void manualSnapshotRequested();
    void createSnapshotRequested();
    void renameSnapshotRequested(int version, const QString &name);
    void restoreSnapshotRequested(int version);
    void deleteSnapshotRequested(int version);
    void saveAsRequested(const QString &format, const QString &directory, const QString &name);
    void googleDocImportRequested(const QString &urlOrId);
    void openResourceRequested(const QString &uri);
    void scrollToBlockRequested(int row, const QString &blockId);
    void externalReloaded();
    void externalMerged(int conflictCount);

private:
    struct StagedProposal {
        QString id;
        QString assetId;
        QString threadId;
        QString turnId;
        QString baseContent;
        QString draftContent;
    };

    qint64 nowMs() const;
    QString nextBlockId() const;
    HistorySnapshot captureSnapshot() const;
    void pushHistoryCheckpoint(const QString &coalesceKey);
    void applyRestoredSnapshot(const HistorySnapshot &snapshot);
    void syncDerivedAfterModelChange(const QString &preferredActiveBlockId);
    void refreshFocusedBlockMetadata();
    void updateBlockChangeBadges();
    void recomputeProposalState();
    void setSourceMarkdownInternal(const QString &markdown);
    void setFileNameInternal(const QString &fileName);
    void loadDisplayPreferences();
    void saveDisplayPreferences() const;

    // Owned components (nullptr Qt parent; unique ownership via std::unique_ptr).
    std::unique_ptr<MarkdownBlockModel> m_blocks;
    std::unique_ptr<DocumentOutlineModel> m_outline;
    std::unique_ptr<MarkdownBlockModel> m_snapshotBlocks;
    std::unique_ptr<DocumentOutlineModel> m_snapshotOutline;
    std::unique_ptr<DocumentChangesModel> m_changes;
    std::unique_ptr<DocumentDiffLineModel> m_proposalDiff;
    std::unique_ptr<DocumentConflictModel> m_conflicts;
    std::unique_ptr<DocumentSnapshotListModel> m_snapshots;
    std::unique_ptr<DocumentSyncController> m_sync;
    DocumentHistory m_history;

    std::function<qint64()> m_clockProvider;
    std::function<QString()> m_blockIdGenerator;
    QString m_displayPrefsFilePath;

    QString m_documentId;
    QString m_fileName;
    QString m_title;
    QString m_extension = QStringLiteral(".md");
    QString m_documentDirectory;
    QString m_sourceMarkdown;
    QString m_viewMode = QStringLiteral("formatted");

    qreal m_zoom = 1.0;
    QString m_paperTheme = QStringLiteral("theme");
    QString m_sidePanelTab = QStringLiteral("chat");
    bool m_sidePanelOpen = true;
    bool m_snapshotsMode = false;
    bool m_directApply = false;

    QString m_activeBlockId;
    int m_activeBlockRow = -1;
    int m_activeCursorOffset = 0;
    QString m_focusedBlockKind;
    int m_focusedHeadingLevel = 0;

    QString m_selectedText;
    int m_selectionBlockRow = -1;
    int m_selectionStartOffset = -1;
    int m_selectionEndOffset = -1;
    int m_selectionStartRow = -1;
    int m_selectionEndRow = -1;
    bool m_persistentSelectionActive = false;

    std::optional<StagedProposal> m_activeProposal;
    std::optional<StagedProposal> m_queuedProposal;
    std::vector<StagedProposal> m_deferredRestoringProposals;
    QString m_proposalReconcileStatus;

    bool m_assistOpen = false;
    bool m_assistBusy = false;
    bool m_assistHasTurn = false;
    QString m_assistMode;
    QString m_assistProposedText;
    QString m_assistExplanation;
    QString m_assistError;

    bool m_suppressModelMutationHook = false;
    bool m_restoring = false;
    bool m_saveAsManaged = false;
    bool m_saveAsAllowOverwrite = false;
    QString m_lastLocalSaveError;
    QStringList m_supportedSaveAsFormats{
        QStringLiteral("md"),
        QStringLiteral("txt"),
        QStringLiteral("html"),
        QStringLiteral("pdf"),
        QStringLiteral("google_doc"),
    };
};

}  // namespace nt::document_editor
