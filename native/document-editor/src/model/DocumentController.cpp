#include "model/DocumentController.h"

#include <QClipboard>
#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QGuiApplication>
#include <QJSEngine>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QSaveFile>
#include <QSettings>
#include <algorithm>
#include <cmath>
#include <utility>

namespace nt::document_editor {

namespace {

qreal clampZoomValue(qreal value) {
    if (!std::isfinite(value)) {
        return 1.0;
    }
    const qreal clamped = std::clamp(value, DocumentController::kZoomMin, DocumentController::kZoomMax);
    return std::round(clamped * 100.0) / 100.0;
}

bool isValidPaperTheme(const QString &theme) {
    return theme == QLatin1StringView("theme") || theme == QLatin1StringView("white") ||
           theme == QLatin1StringView("gray");
}

QVector<KnownMarkdownBlock> parseKnownBlocksJson(const QString &jsonText) {
    if (jsonText.trimmed().isEmpty()) {
        return {};
    }
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(jsonText.toUtf8(), &err);
    if (err.error != QJsonParseError::NoError) {
        return {};
    }
    QJsonArray arr;
    if (doc.isArray()) {
        arr = doc.array();
    } else if (doc.isObject()) {
        const QJsonObject obj = doc.object();
        if (obj.value(QStringLiteral("blocks")).isArray()) {
            arr = obj.value(QStringLiteral("blocks")).toArray();
        }
    }

    QVector<KnownMarkdownBlock> out;
    out.reserve(arr.size());
    for (const QJsonValue &val : arr) {
        if (!val.isObject()) {
            continue;
        }
        const QJsonObject o = val.toObject();
        const QString id = o.value(QStringLiteral("id")).toString();
        if (id.isEmpty()) {
            continue;
        }
        KnownMarkdownBlock known;
        known.id = id;
        if (o.contains(QStringLiteral("hash")) && o.value(QStringLiteral("hash")).isString()) {
            known.hash = o.value(QStringLiteral("hash")).toString();
        }
        if (o.contains(QStringLiteral("text")) && o.value(QStringLiteral("text")).isString()) {
            known.text = o.value(QStringLiteral("text")).toString();
        }
        out.append(std::move(known));
    }
    return out;
}

}  // namespace

DocumentController::DocumentController(QObject *parent)
    : QObject(parent),
      m_blocks(std::make_unique<MarkdownBlockModel>()),
      m_outline(std::make_unique<DocumentOutlineModel>()),
      m_snapshotBlocks(std::make_unique<MarkdownBlockModel>()),
      m_snapshotOutline(std::make_unique<DocumentOutlineModel>()),
      m_changes(std::make_unique<DocumentChangesModel>()),
      m_proposalDiff(std::make_unique<DocumentDiffLineModel>()),
      m_conflicts(std::make_unique<DocumentConflictModel>()),
      m_snapshots(std::make_unique<DocumentSnapshotListModel>()),
      m_sync(std::make_unique<DocumentSyncController>()) {
    QJSEngine::setObjectOwnership(m_blocks.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_outline.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_snapshotBlocks.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_snapshotOutline.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_changes.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_proposalDiff.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_conflicts.get(), QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(m_snapshots.get(), QJSEngine::CppOwnership);

    m_blocks->setIdGenerator([this]() { return nextBlockId(); });
    m_blocks->setMutationHooks(
        [this](const QString &coalesceKey) {
            if (!m_suppressModelMutationHook) {
                pushHistoryCheckpoint(coalesceKey);
            }
        },
        [this](const QString &activeBlockId) {
            if (!m_suppressModelMutationHook) {
                syncDerivedAfterModelChange(activeBlockId);
                m_sync->markDirty();
            }
        });

    DocumentSyncHost syncHost;
    syncHost.getDraft = [this]() { return m_blocks->toBlockDocument(); };
    syncHost.generateBlockId = [this]() { return nextBlockId(); };
    syncHost.applyCleanReload = [this](
                                    const MarkdownBlockDocument &doc,
                                    const QVector<BlockChange> &incomingChanges) {
        m_suppressModelMutationHook = true;
        m_blocks->reconcile(doc, true);
        m_suppressModelMutationHook = false;

        m_history.clear();
        emit historyChanged();

        const QVector<BlockChange> merged =
            mergeBlockChanges(m_changes->rawChanges(), incomingChanges);
        m_changes->setChanges(merged, doc);
        updateBlockChangeBadges();

        syncDerivedAfterModelChange(m_activeBlockId);
        emit externalReloaded();
    };
    syncHost.applyDirtyMerge = [this](
                                   const MarkdownBlockDocument &doc,
                                   const QVector<BlockChange> &landedChanges,
                                   const QVector<MarkdownBlockConflict> &incomingConflicts) {
        m_suppressModelMutationHook = true;
        m_blocks->reconcile(doc, false);
        m_suppressModelMutationHook = false;

        const QVector<BlockChange> merged =
            mergeBlockChanges(m_changes->rawChanges(), landedChanges);
        m_changes->setChanges(merged, doc);
        updateBlockChangeBadges();

        if (!incomingConflicts.isEmpty()) {
            m_conflicts->mergeConflicts(incomingConflicts);
        }

        syncDerivedAfterModelChange(m_activeBlockId);
        emit externalMerged(static_cast<int>(incomingConflicts.size()));
    };
    m_sync->setHost(std::move(syncHost));

    connect(m_sync.get(), &DocumentSyncController::dirtyChanged, this, [this](bool) {
        emit dirtyChanged();
    });
    connect(m_sync.get(), &DocumentSyncController::savingChanged, this, [this](bool) {
        emit savingChanged();
    });
    connect(m_sync.get(), &DocumentSyncController::saveErrorChanged, this, [this](const QString &) {
        emit saveErrorChanged();
    });
    connect(m_sync.get(), &DocumentSyncController::saveSucceeded, this, [this](const QString &) {
        if (!m_sync->isDirty()) {
            m_blocks->markAllClean();
        }
    });

    connect(m_changes.get(), &DocumentChangesModel::countChanged, this, [this]() {
        emit hasChangesChanged();
    });
    connect(m_conflicts.get(), &DocumentConflictModel::countChanged, this, [this]() {
        emit hasConflictsChanged();
    });
    connect(
        m_conflicts.get(),
        &DocumentConflictModel::acceptIncomingRequested,
        this,
        &DocumentController::acceptConflictIncoming);
    connect(
        m_conflicts.get(),
        &DocumentConflictModel::keepDraftRequested,
        this,
        &DocumentController::keepConflictDraft);
    connect(
        m_snapshots.get(),
        &DocumentSnapshotListModel::selectedVersionChanged,
        this,
        &DocumentController::selectedSnapshotVersionChanged);

    // Load persisted zoom/paper theme only when an application organization
    // name is configured (so unit tests stay isolated unless configured).
    if (!QCoreApplication::organizationName().isEmpty()) {
        loadDisplayPreferences();
    }
}

DocumentController::~DocumentController() {
    m_blocks->setMutationHooks({}, {});
    m_sync->setHost({});
}

bool DocumentController::dirty() const {
    return m_sync->isDirty();
}

bool DocumentController::saving() const {
    return m_sync->isSaving();
}

QString DocumentController::saveError() const {
    return m_sync->lastError();
}

bool DocumentController::canUndo() const {
    return m_history.canUndo();
}

bool DocumentController::canRedo() const {
    return m_history.canRedo();
}

QString DocumentController::proposalId() const {
    return m_activeProposal.has_value() ? m_activeProposal->id : QString();
}

QString DocumentController::proposalDraft() const {
    return m_activeProposal.has_value() ? m_activeProposal->draftContent : QString();
}

void DocumentController::setSaveCallback(SaveCallback callback) {
    m_sync->setSaveCallback(std::move(callback));
}

void DocumentController::setFetchLatestCallback(FetchLatestCallback callback) {
    m_sync->setFetchLatestCallback(std::move(callback));
}

void DocumentController::handleExternalUpdate(
    const QString &updatedAt,
    const QString &markdown,
    const QString &writerInstance,
    std::optional<QString> contentHash) {
    m_sync->handleExternalUpdate(updatedAt, markdown, writerInstance, std::move(contentHash));
}

void DocumentController::setExpectedContentHash(std::optional<QString> contentHash) {
    m_sync->setContentHash(std::move(contentHash));
}

void DocumentController::clearDeferredProposals() {
    m_deferredRestoringProposals.clear();
}

void DocumentController::flushAsync(FlushCompletion completion) {
    m_sync->flush(std::move(completion));
}

void DocumentController::setSnapshotsList(const std::vector<DocumentSnapshotEntry> &entries) {
    m_snapshots->setSnapshots(entries);
}

QVector<KnownMarkdownBlock> DocumentController::currentKnownBlocks() const {
    QVector<KnownMarkdownBlock> known;
    const auto &entries = m_blocks->entries();
    known.reserve(static_cast<qsizetype>(entries.size()));
    for (const auto &entry : entries) {
        known.append(KnownMarkdownBlock{
            entry.id,
            hashMarkdownBlock(entry.sourceText),
            std::nullopt,
        });
    }
    return known;
}

void DocumentController::setClockProvider(std::function<qint64()> clockFn) {
    m_clockProvider = std::move(clockFn);
}

void DocumentController::setBlockIdGenerator(std::function<QString()> generator) {
    m_blockIdGenerator = std::move(generator);
    m_blocks->setIdGenerator([this]() { return nextBlockId(); });
}

void DocumentController::setDisplayPrefsFilePath(const QString &iniFilePath) {
    m_displayPrefsFilePath = iniFilePath;
    if (!m_displayPrefsFilePath.isEmpty()) {
        loadDisplayPreferences();
    }
}

qint64 DocumentController::nowMs() const {
    if (m_clockProvider) {
        return m_clockProvider();
    }
    return QDateTime::currentMSecsSinceEpoch();
}

QString DocumentController::nextBlockId() const {
    if (m_blockIdGenerator) {
        return m_blockIdGenerator();
    }
    return MarkdownBlockModel::generateBlockId();
}

HistorySnapshot DocumentController::captureSnapshot() const {
    return HistorySnapshot{
        m_blocks->toBlockDocument(),
        m_activeBlockId,
        m_activeCursorOffset,
    };
}

void DocumentController::pushHistoryCheckpoint(const QString &coalesceKey) {
    const bool prevCanUndo = m_history.canUndo();
    const bool prevCanRedo = m_history.canRedo();
    m_history.push(captureSnapshot(), coalesceKey, nowMs());
    if (m_history.canUndo() != prevCanUndo || m_history.canRedo() != prevCanRedo) {
        emit historyChanged();
    }
}

void DocumentController::applyRestoredSnapshot(const HistorySnapshot &snapshot) {
    m_suppressModelMutationHook = true;
    m_blocks->reconcile(snapshot.document, false);
    m_suppressModelMutationHook = false;

    m_activeCursorOffset = snapshot.cursorOffset;
    syncDerivedAfterModelChange(snapshot.activeBlockId);
    m_sync->markDirty();
    emit historyChanged();
}

void DocumentController::syncDerivedAfterModelChange(const QString &preferredActiveBlockId) {
    m_outline->syncFromBlocks(m_blocks.get());
    setSourceMarkdownInternal(m_blocks->serialize());

    if (!preferredActiveBlockId.isEmpty()) {
        const int row = m_blocks->rowOfBlockId(preferredActiveBlockId);
        if (row >= 0) {
            m_activeBlockId = preferredActiveBlockId;
            m_activeBlockRow = row;
        } else if (m_blocks->count() > 0) {
            m_activeBlockRow = std::clamp(m_activeBlockRow, 0, m_blocks->count() - 1);
            m_activeBlockId = m_blocks->blockIdAt(m_activeBlockRow);
        } else {
            m_activeBlockId.clear();
            m_activeBlockRow = -1;
        }
    } else if (m_activeBlockRow >= m_blocks->count()) {
        m_activeBlockRow = m_blocks->count() - 1;
        m_activeBlockId = m_activeBlockRow >= 0 ? m_blocks->blockIdAt(m_activeBlockRow) : QString();
    } else if (!m_activeBlockId.isEmpty()) {
        const int row = m_blocks->rowOfBlockId(m_activeBlockId);
        if (row >= 0) {
            m_activeBlockRow = row;
        } else {
            m_activeBlockRow = m_blocks->count() > 0 ? 0 : -1;
            m_activeBlockId = m_activeBlockRow >= 0 ? m_blocks->blockIdAt(m_activeBlockRow) : QString();
        }
    }

    const int blockCount = m_blocks->count();
    if (hasMultiBlockSelection()) {
        if (blockCount == 0 || m_selectionStartRow >= blockCount) {
            clearMultiBlockSelection();
        } else if (m_selectionEndRow >= blockCount) {
            setMultiBlockSelection(m_selectionStartRow, blockCount - 1);
        }
    } else if (m_selectionBlockRow >= blockCount) {
        clearMultiBlockSelection();
    }

    refreshFocusedBlockMetadata();
    if (m_activeProposal.has_value()) {
        recomputeProposalState();
    }
}

void DocumentController::refreshFocusedBlockMetadata() {
    QString nextKind;
    int nextLevel = 0;
    if (m_activeBlockRow >= 0 && m_activeBlockRow < m_blocks->count()) {
        nextKind = m_blocks->blockKindAt(m_activeBlockRow);
        nextLevel = m_blocks->headingLevelAt(m_activeBlockRow);
    }
    m_focusedBlockKind = nextKind;
    m_focusedHeadingLevel = nextLevel;

    // Update active heading in outline (nearest heading at or before activeBlockRow).
    QString activeHeadingId;
    if (m_activeBlockRow >= 0) {
        const auto &entries = m_blocks->entries();
        for (int r = std::min(m_activeBlockRow, static_cast<int>(entries.size()) - 1); r >= 0; --r) {
            const auto &e = entries[static_cast<std::size_t>(r)];
            if (e.kind == QLatin1StringView("heading") && !e.headingText.trimmed().isEmpty()) {
                activeHeadingId = e.id;
                break;
            }
        }
    }
    m_outline->setActiveBlockId(activeHeadingId);
    emit activeBlockChanged();
}

void DocumentController::updateBlockChangeBadges() {
    QHash<QString, QString> badges;
    for (const BlockChange &c : m_changes->rawChanges()) {
        if (c.kind == BlockChangeKind::Modified) {
            badges.insert(c.blockId, QStringLiteral("modified"));
        } else if (c.kind == BlockChangeKind::Inserted) {
            badges.insert(c.blockId, QStringLiteral("inserted"));
        }
    }
    m_blocks->setChangeKinds(badges);
}

void DocumentController::setSourceMarkdownInternal(const QString &markdown) {
    if (m_sourceMarkdown == markdown) {
        return;
    }
    m_sourceMarkdown = markdown;
    emit sourceMarkdownChanged();
}

void DocumentController::setFileNameInternal(const QString &fileName) {
    const DocumentFilenameParts parts = splitDocumentFilename(fileName);
    const bool changed =
        m_fileName != fileName || m_title != parts.stem || m_extension != parts.extension;
    m_fileName = fileName;
    m_title = parts.stem;
    m_extension = parts.extension.isEmpty() ? QStringLiteral(".md") : parts.extension;
    if (changed) {
        emit fileNameChanged();
    }
}

void DocumentController::loadDocument(
    const QString &id,
    const QString &fileName,
    const QString &markdown,
    const QString &updatedAt,
    const QString &knownBlocksJson) {
    const bool idChanged = m_documentId != id;
    m_documentId = id;
    setFileNameInternal(fileName);

    const QVector<KnownMarkdownBlock> known = parseKnownBlocksJson(knownBlocksJson);
    const MarkdownSplitResult split = splitMarkdownBlocks(markdown);
    MarkdownBlockDocument doc;
    doc.leading = split.leading;
    doc.blocks = identifyBlocks(known, split.blocks, [this]() { return nextBlockId(); });

    m_suppressModelMutationHook = true;
    m_blocks->reconcile(doc, true);
    m_blocks->clearChangeKinds();
    m_blocks->clearSelectionState();
    m_suppressModelMutationHook = false;

    m_history.clear();
    m_changes->clear();
    m_conflicts->clear();
    m_activeProposal.reset();
    m_queuedProposal.reset();
    if (!m_restoring || idChanged) {
        m_deferredRestoringProposals.clear();
    }
    m_proposalReconcileStatus.clear();
    m_proposalDiff->clear();

    m_assistOpen = false;
    m_assistBusy = false;
    m_assistHasTurn = false;
    m_assistMode.clear();
    m_assistProposedText.clear();
    m_assistExplanation.clear();
    m_assistError.clear();

    m_selectedText.clear();
    m_selectionBlockRow = -1;
    m_selectionStartOffset = -1;
    m_selectionEndOffset = -1;
    m_selectionStartRow = -1;
    m_selectionEndRow = -1;
    m_persistentSelectionActive = false;

    m_activeBlockRow = m_blocks->count() > 0 ? 0 : -1;
    m_activeBlockId = m_activeBlockRow >= 0 ? m_blocks->blockIdAt(0) : QString();
    m_activeCursorOffset = 0;

    m_sync->reset(id, updatedAt, doc);
    m_outline->syncFromBlocks(m_blocks.get());
    setSourceMarkdownInternal(markdown);
    refreshFocusedBlockMetadata();

    if (idChanged) {
        emit documentIdChanged();
    }
    emit historyChanged();
    emit selectionChanged();
    emit persistentSelectionActiveChanged();
    emit proposalChanged();
    emit assistChanged();
}

bool DocumentController::loadLocalFile(const QString &filePath) {
    QFile file(filePath);
    if (!file.open(QIODevice::ReadOnly)) {
        return false;
    }
    const QString content = QString::fromUtf8(file.readAll());
    const QFileInfo info(filePath);
    setDocumentDirectory(info.absolutePath());
    const QString updatedAt =
        info.lastModified().isValid()
            ? info.lastModified().toUTC().toString(Qt::ISODateWithMs)
            : QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);
    loadDocument(info.absoluteFilePath(), info.fileName(), content, updatedAt);
    return true;
}

bool DocumentController::exportLocalFile(const QString &filePath) {
    const QString content =
        m_viewMode == QLatin1StringView("markdown") ? m_sourceMarkdown : m_blocks->serialize();
    const QByteArray bytes = content.toUtf8();
    QSaveFile file(filePath);
    if (!file.open(QIODevice::WriteOnly)) {
        m_lastLocalSaveError = file.errorString();
        return false;
    }
    if (file.write(bytes) != bytes.size()) {
        m_lastLocalSaveError = file.errorString();
        file.cancelWriting();
        return false;
    }
    if (!file.commit()) {
        m_lastLocalSaveError = file.errorString();
        return false;
    }
    m_lastLocalSaveError.clear();
    return true;
}

bool DocumentController::saveLocalFile(const QString &filePath) {
    if (!exportLocalFile(filePath)) {
        return false;
    }

    const QFileInfo info(filePath);
    const QString absPath = info.absoluteFilePath();
    const bool idChanged = m_documentId != absPath;
    m_documentId = absPath;
    m_sync->setDocumentId(absPath);
    setDocumentDirectory(info.absolutePath());
    setFileNameInternal(info.fileName());
    const QString updatedAt =
        info.lastModified().isValid()
            ? info.lastModified().toUTC().toString(Qt::ISODateWithMs)
            : QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);
    m_blocks->markAllClean();
    m_sync->markClean(updatedAt, m_blocks->toBlockDocument());
    if (idChanged) {
        emit documentIdChanged();
    }
    return true;
}

void DocumentController::setRestoring(bool restoring) {
    if (m_restoring == restoring) {
        return;
    }
    m_restoring = restoring;
    m_blocks->setReadOnly(restoring);
    emit restoringChanged();
    if (!m_restoring && !m_deferredRestoringProposals.empty()) {
        auto deferred = std::exchange(m_deferredRestoringProposals, {});
        for (const auto &proposal : deferred) {
            if (!proposal.assetId.isEmpty() && !m_documentId.isEmpty() &&
                proposal.assetId != m_documentId) {
                continue;
            }
            receiveProposal(
                proposal.id,
                proposal.assetId,
                proposal.threadId,
                proposal.turnId,
                proposal.baseContent,
                proposal.draftContent);
        }
    }
}

void DocumentController::setSupportedSaveAsFormats(const QStringList &formats) {
    if (m_supportedSaveAsFormats == formats) {
        return;
    }
    m_supportedSaveAsFormats = formats;
    emit supportedSaveAsFormatsChanged();
}

void DocumentController::setSaveAsManaged(bool managed) {
    if (m_saveAsManaged == managed) {
        return;
    }
    m_saveAsManaged = managed;
    emit saveAsManagedChanged();
}

void DocumentController::reportSaveAsFinished(
    bool ok,
    const QString &error,
    bool overwriteRequired,
    const QString &targetPath) {
    m_saveAsAllowOverwrite = false;
    emit saveAsFinished(ok, error, overwriteRequired, targetPath);
}

void DocumentController::setDocumentDirectory(const QString &directory) {
    if (m_documentDirectory == directory) {
        return;
    }
    m_documentDirectory = directory;
    emit documentDirectoryChanged();
}

void DocumentController::setViewMode(const QString &mode) {
    if (mode != QLatin1StringView("formatted") && mode != QLatin1StringView("markdown")) {
        return;
    }
    if (m_viewMode == mode) {
        return;
    }

    if (mode == QLatin1StringView("markdown")) {
        setSourceMarkdownInternal(m_blocks->serialize());
    } else {
        // Reconcile Markdown source back into blocks preserving untouched IDs and change marks.
        const MarkdownBlockDocument prevDoc = m_blocks->toBlockDocument();
        const MarkdownSplitResult split = splitMarkdownBlocks(m_sourceMarkdown);
        MarkdownBlockDocument nextDoc;
        nextDoc.leading = split.leading;
        nextDoc.blocks = identifyBlocks(prevDoc.blocks, split.blocks, [this]() { return nextBlockId(); });

        m_suppressModelMutationHook = true;
        m_blocks->reconcile(nextDoc, !m_sync->isDirty());
        m_suppressModelMutationHook = false;
        updateBlockChangeBadges();
        m_outline->syncFromBlocks(m_blocks.get());
        const int blockCount = m_blocks->count();
        if (hasMultiBlockSelection()) {
            if (blockCount == 0 || m_selectionStartRow >= blockCount) {
                clearMultiBlockSelection();
            } else if (m_selectionEndRow >= blockCount) {
                setMultiBlockSelection(m_selectionStartRow, blockCount - 1);
            }
        } else if (m_selectionBlockRow >= blockCount) {
            clearMultiBlockSelection();
        }
        refreshFocusedBlockMetadata();
    }

    m_viewMode = mode;
    emit viewModeChanged();
}

void DocumentController::setSourceMarkdown(const QString &markdown) {
    if (m_restoring || m_sourceMarkdown == markdown) {
        return;
    }
    pushHistoryCheckpoint(QStringLiteral("source"));

    const MarkdownBlockDocument prevDoc = m_blocks->toBlockDocument();
    const MarkdownSplitResult split = splitMarkdownBlocks(markdown);
    MarkdownBlockDocument nextDoc;
    nextDoc.leading = split.leading;
    nextDoc.blocks = identifyBlocks(prevDoc.blocks, split.blocks, [this]() { return nextBlockId(); });

    m_suppressModelMutationHook = true;
    m_blocks->reconcile(nextDoc, false);
    m_suppressModelMutationHook = false;

    updateBlockChangeBadges();
    m_outline->syncFromBlocks(m_blocks.get());
    setSourceMarkdownInternal(markdown);
    const int blockCount = m_blocks->count();
    if (hasMultiBlockSelection()) {
        if (blockCount == 0 || m_selectionStartRow >= blockCount) {
            clearMultiBlockSelection();
        } else if (m_selectionEndRow >= blockCount) {
            setMultiBlockSelection(m_selectionStartRow, blockCount - 1);
        }
    } else if (m_selectionBlockRow >= blockCount) {
        clearMultiBlockSelection();
    }

    refreshFocusedBlockMetadata();
    if (m_activeProposal.has_value()) {
        recomputeProposalState();
    }
    m_sync->markDirty();
}

void DocumentController::setSidePanelTab(const QString &tab) {
    if (tab != QLatin1StringView("chat") && tab != QLatin1StringView("structure")) {
        return;
    }
    if (m_sidePanelTab == tab) {
        return;
    }
    m_sidePanelTab = tab;
    emit sidePanelTabChanged();
}

void DocumentController::setSidePanelOpen(bool open) {
    if (m_sidePanelOpen == open) {
        return;
    }
    m_sidePanelOpen = open;
    emit sidePanelOpenChanged();
}

void DocumentController::setDirectApply(bool directApply) {
    if (m_directApply == directApply) {
        return;
    }
    m_directApply = directApply;
    emit directApplyChanged();
}

bool DocumentController::renameTitle(const QString &newTitle) {
    if (m_restoring) {
        return false;
    }
    const QString committed = commitDocumentFilename(newTitle, m_extension);
    if (committed.isEmpty()) {
        return false;
    }
    if (committed == m_fileName) {
        return true;
    }
    setFileNameInternal(committed);
    emit renameRequested(committed);
    return true;
}

void DocumentController::undo() {
    if (m_restoring) {
        return;
    }
    const auto restored = m_history.undo(captureSnapshot());
    if (!restored.has_value()) {
        return;
    }
    applyRestoredSnapshot(*restored);
}

void DocumentController::redo() {
    if (m_restoring) {
        return;
    }
    const auto restored = m_history.redo(captureSnapshot());
    if (!restored.has_value()) {
        return;
    }
    applyRestoredSnapshot(*restored);
}

void DocumentController::flush() {
    m_sync->flush();
}

void DocumentController::requestCloseFlush() {
    QPointer<DocumentController> self(this);
    flushAsync([self](bool ok, const QString &error) {
        if (!self) {
            return;
        }
        emit self->closeFlushFinished(ok, error);
    });
}

void DocumentController::requestManualSnapshot() {
    emit manualSnapshotRequested();
}

void DocumentController::expectOwnWrite() {
    m_sync->expectOwnWrite();
}

void DocumentController::cancelOwnWrite() {
    m_sync->cancelOwnWrite();
}

void DocumentController::setZoom(qreal zoom) {
    const qreal clamped = clampZoomValue(zoom);
    if (qFuzzyCompare(m_zoom, clamped)) {
        return;
    }
    m_zoom = clamped;
    saveDisplayPreferences();
    emit zoomChanged();
}

void DocumentController::zoomIn() {
    setZoom(m_zoom + kZoomStep);
}

void DocumentController::zoomOut() {
    setZoom(m_zoom - kZoomStep);
}

void DocumentController::resetZoom() {
    setZoom(1.0);
}

void DocumentController::setPaperTheme(const QString &theme) {
    if (!isValidPaperTheme(theme) || m_paperTheme == theme) {
        return;
    }
    m_paperTheme = theme;
    saveDisplayPreferences();
    emit paperThemeChanged();
}

void DocumentController::loadDisplayPreferences() {
    std::unique_ptr<QSettings> settings;
    if (!m_displayPrefsFilePath.isEmpty()) {
        settings = std::make_unique<QSettings>(m_displayPrefsFilePath, QSettings::IniFormat);
    } else if (!QCoreApplication::organizationName().isEmpty()) {
        settings = std::make_unique<QSettings>();
    } else {
        return;
    }

    settings->beginGroup(QStringLiteral("DocumentEditor"));
    if (settings->contains(QStringLiteral("zoom"))) {
        const qreal loadedZoom = clampZoomValue(settings->value(QStringLiteral("zoom")).toReal());
        if (!qFuzzyCompare(m_zoom, loadedZoom)) {
            m_zoom = loadedZoom;
            emit zoomChanged();
        }
    }
    if (settings->contains(QStringLiteral("paperTheme"))) {
        const QString loadedTheme = settings->value(QStringLiteral("paperTheme")).toString();
        if (isValidPaperTheme(loadedTheme) && m_paperTheme != loadedTheme) {
            m_paperTheme = loadedTheme;
            emit paperThemeChanged();
        }
    }
    settings->endGroup();
}

void DocumentController::saveDisplayPreferences() const {
    std::unique_ptr<QSettings> settings;
    if (!m_displayPrefsFilePath.isEmpty()) {
        settings = std::make_unique<QSettings>(m_displayPrefsFilePath, QSettings::IniFormat);
    } else if (!QCoreApplication::organizationName().isEmpty()) {
        settings = std::make_unique<QSettings>();
    } else {
        return;
    }

    settings->beginGroup(QStringLiteral("DocumentEditor"));
    settings->setValue(QStringLiteral("zoom"), m_zoom);
    settings->setValue(QStringLiteral("paperTheme"), m_paperTheme);
    settings->endGroup();
    settings->sync();
}

void DocumentController::setActiveBlock(int row) {
    if (row < 0 || row >= m_blocks->count()) {
        if (m_activeBlockRow != -1 || !m_activeBlockId.isEmpty()) {
            m_activeBlockRow = -1;
            m_activeBlockId.clear();
            refreshFocusedBlockMetadata();
        }
        return;
    }
    const QString id = m_blocks->blockIdAt(row);
    if (m_activeBlockRow == row && m_activeBlockId == id) {
        return;
    }
    m_activeBlockRow = row;
    m_activeBlockId = id;
    refreshFocusedBlockMetadata();
}

void DocumentController::setActiveBlockById(const QString &blockId) {
    const int row = m_blocks->rowOfBlockId(blockId);
    if (row >= 0) {
        setActiveBlock(row);
    }
}

void DocumentController::scrollToBlock(const QString &blockId) {
    const int row = m_blocks->rowOfBlockId(blockId);
    if (row < 0) {
        return;
    }
    setActiveBlock(row);
    emit scrollToBlockRequested(row, blockId);
}

void DocumentController::setBlockSelection(
    int row,
    int start,
    int end,
    const QString &selectedPlainText) {
    m_selectionStartRow = -1;
    m_selectionEndRow = -1;
    m_selectionBlockRow = row;
    m_selectionStartOffset = std::min(start, end);
    m_selectionEndOffset = std::max(start, end);
    m_activeCursorOffset = end;
    m_selectedText = selectedPlainText;

    if (row >= 0 && row < m_blocks->count()) {
        m_activeBlockRow = row;
        m_activeBlockId = m_blocks->blockIdAt(row);
        m_blocks->setSingleSelection(row, m_selectionStartOffset, m_selectionEndOffset);
        refreshFocusedBlockMetadata();
    } else {
        m_blocks->clearSelectionState();
    }
    emit selectionChanged();
}

void DocumentController::setMultiBlockSelection(int anchorRow, int focusRow) {
    if (m_blocks->count() == 0) {
        clearMultiBlockSelection();
        return;
    }
    const int clampedA = std::clamp(anchorRow, 0, m_blocks->count() - 1);
    const int clampedB = std::clamp(focusRow, 0, m_blocks->count() - 1);
    m_selectionStartRow = std::min(clampedA, clampedB);
    m_selectionEndRow = std::max(clampedA, clampedB);
    m_selectionBlockRow = -1;
    m_selectionStartOffset = -1;
    m_selectionEndOffset = -1;

    m_blocks->setMultiSelectionRange(m_selectionStartRow, m_selectionEndRow);

    QString combined;
    for (int r = m_selectionStartRow; r <= m_selectionEndRow; ++r) {
        combined.append(m_blocks->blockSourceAt(r));
        if (r < m_selectionEndRow) {
            combined.append(m_blocks->entries()[static_cast<std::size_t>(r)].gap);
        }
    }
    m_selectedText = combined;
    emit selectionChanged();
}

void DocumentController::clearMultiBlockSelection() {
    if (!hasMultiBlockSelection() && m_selectionBlockRow < 0 && m_selectedText.isEmpty()) {
        return;
    }
    m_selectionStartRow = -1;
    m_selectionEndRow = -1;
    m_selectionBlockRow = -1;
    m_selectionStartOffset = -1;
    m_selectionEndOffset = -1;
    m_selectedText.clear();
    m_blocks->clearSelectionState();
    emit selectionChanged();
}

QString DocumentController::copyMultiBlockSelection() const {
    if (!hasMultiBlockSelection()) {
        return {};
    }
    const auto &entries = m_blocks->entries();
    if (entries.empty()) {
        return {};
    }
    QString out;
    const int lo = std::clamp(m_selectionStartRow, 0, static_cast<int>(entries.size()) - 1);
    const int hi = std::clamp(m_selectionEndRow, lo, static_cast<int>(entries.size()) - 1);
    for (int r = lo; r <= hi; ++r) {
        out.append(entries[static_cast<std::size_t>(r)].sourceText);
        if (r < hi) {
            const QString &gap = entries[static_cast<std::size_t>(r)].gap;
            out.append(gap.isEmpty() ? QStringLiteral("\n\n") : gap);
        }
    }
    if (QClipboard *clipboard = QGuiApplication::clipboard(); clipboard != nullptr) {
        clipboard->setText(out);
    }
    return out;
}

void DocumentController::deleteMultiBlockSelection() {
    if (m_restoring || !hasMultiBlockSelection()) {
        return;
    }
    const int count = m_blocks->count();
    const int lo = m_selectionStartRow;
    const int hi = m_selectionEndRow;
    m_selectionStartRow = -1;
    m_selectionEndRow = -1;
    m_selectedText.clear();
    m_blocks->clearSelectionState();
    if (count > 0) {
        const int clampedLo = std::clamp(lo, 0, count - 1);
        const int clampedHi = std::clamp(hi, clampedLo, count - 1);
        m_blocks->removeBlockRange(clampedLo, clampedHi);
    }
    emit selectionChanged();
}

void DocumentController::setPersistentSelectionActive(bool active) {
    if (m_persistentSelectionActive == active) {
        return;
    }
    m_persistentSelectionActive = active;
    emit persistentSelectionActiveChanged();
}

void DocumentController::recomputeProposalState() {
    if (!m_activeProposal.has_value()) {
        m_proposalReconcileStatus.clear();
        m_proposalDiff->clear();
        return;
    }
    const QString current = m_blocks->serialize();
    const ProposalReconciliation rec = reconcileProposalWithCurrent(
        m_activeProposal->baseContent,
        current,
        m_activeProposal->draftContent);
    switch (rec.kind) {
    case ProposalReconciliationKind::Clean:
        m_proposalReconcileStatus = QStringLiteral("clean");
        break;
    case ProposalReconciliationKind::Merged:
        m_proposalReconcileStatus = QStringLiteral("merged");
        break;
    case ProposalReconciliationKind::Conflict:
        m_proposalReconcileStatus = QStringLiteral("conflict");
        break;
    }
    m_proposalDiff->setDiffLines(computeLineDiff(current, m_activeProposal->draftContent));
}

void DocumentController::receiveProposal(
    const QString &proposalId,
    const QString &assetId,
    const QString &threadId,
    const QString &turnId,
    const QString &baseContent,
    const QString &proposedContent) {
    StagedProposal incoming{
        proposalId,
        assetId,
        threadId,
        turnId,
        baseContent,
        proposedContent,
    };

    if (m_restoring) {
        // Defer incoming proposals (especially direct-apply) until snapshot
        // restoration settles and loads the restored document.
        m_deferredRestoringProposals.push_back(std::move(incoming));
        return;
    }

    if (m_directApply && !m_activeProposal.has_value()) {
        const QString current = m_blocks->serialize();
        const ProposalReconciliation rec =
            reconcileProposalWithCurrent(baseContent, current, proposedContent);
        if (rec.kind != ProposalReconciliationKind::Conflict) {
            const MarkdownBlockDocument beforeDoc = m_blocks->toBlockDocument();
            pushHistoryCheckpoint({});
            const MarkdownSplitResult split = splitMarkdownBlocks(rec.mergedContent);
            MarkdownBlockDocument nextDoc;
            nextDoc.leading = split.leading;
            nextDoc.blocks =
                identifyBlocks(beforeDoc.blocks, split.blocks, [this]() { return nextBlockId(); });

            m_suppressModelMutationHook = true;
            m_blocks->reconcile(nextDoc, false);
            m_suppressModelMutationHook = false;

            const QVector<BlockChange> incomingChanges = diffBlockChanges(beforeDoc, nextDoc);
            m_changes->setChanges(
                mergeBlockChanges(m_changes->rawChanges(), incomingChanges),
                nextDoc);
            updateBlockChangeBadges();
            syncDerivedAfterModelChange(m_activeBlockId);
            m_sync->markDirty();
            return;
        }
    }

    if (m_activeProposal.has_value()) {
        m_queuedProposal = std::move(incoming);
        emit proposalChanged();
        return;
    }

    m_activeProposal = std::move(incoming);
    recomputeProposalState();
    emit proposalChanged();
}

void DocumentController::setProposalDraft(const QString &text) {
    if (m_restoring || !m_activeProposal.has_value() || m_activeProposal->draftContent == text) {
        return;
    }
    m_activeProposal->draftContent = text;
    recomputeProposalState();
    emit proposalChanged();
}

bool DocumentController::acceptProposal(bool forceOverwrite) {
    if (m_restoring || !m_activeProposal.has_value()) {
        return false;
    }
    const QString current = m_blocks->serialize();
    const ProposalReconciliation rec = reconcileProposalWithCurrent(
        m_activeProposal->baseContent,
        current,
        m_activeProposal->draftContent);
    if (rec.kind == ProposalReconciliationKind::Conflict && !forceOverwrite) {
        recomputeProposalState();
        emit proposalChanged();
        return false;
    }

    const QString targetMarkdown =
        (rec.kind == ProposalReconciliationKind::Conflict && forceOverwrite)
            ? m_activeProposal->draftContent
            : rec.mergedContent;

    const MarkdownBlockDocument beforeDoc = m_blocks->toBlockDocument();
    pushHistoryCheckpoint({});

    const MarkdownSplitResult split = splitMarkdownBlocks(targetMarkdown);
    MarkdownBlockDocument nextDoc;
    nextDoc.leading = split.leading;
    nextDoc.blocks =
        identifyBlocks(beforeDoc.blocks, split.blocks, [this]() { return nextBlockId(); });

    m_suppressModelMutationHook = true;
    m_blocks->reconcile(nextDoc, false);
    m_suppressModelMutationHook = false;

    const QVector<BlockChange> incomingChanges = diffBlockChanges(beforeDoc, nextDoc);
    m_changes->setChanges(mergeBlockChanges(m_changes->rawChanges(), incomingChanges), nextDoc);
    updateBlockChangeBadges();

    m_activeProposal.reset();
    m_proposalReconcileStatus.clear();
    m_proposalDiff->clear();

    syncDerivedAfterModelChange(m_activeBlockId);
    m_sync->markDirty();
    emit proposalChanged();
    return true;
}

void DocumentController::rejectProposal() {
    if (m_restoring || !m_activeProposal.has_value()) {
        return;
    }
    m_activeProposal.reset();
    m_proposalReconcileStatus.clear();
    m_proposalDiff->clear();
    emit proposalChanged();
}

void DocumentController::promoteQueuedProposal() {
    if (m_restoring || !m_queuedProposal.has_value()) {
        return;
    }
    m_activeProposal = std::move(m_queuedProposal);
    m_queuedProposal.reset();
    recomputeProposalState();
    emit proposalChanged();
}

void DocumentController::dismissQueuedProposal() {
    if (m_restoring || !m_queuedProposal.has_value()) {
        return;
    }
    m_queuedProposal.reset();
    emit proposalChanged();
}

void DocumentController::revertChange(const QString &blockId) {
    if (m_restoring) {
        return;
    }
    const auto change = m_changes->changeForBlock(blockId);
    if (!change.has_value()) {
        return;
    }
    pushHistoryCheckpoint({});

    const MarkdownBlockDocument reverted =
        revertBlockChange(m_blocks->toBlockDocument(), *change);
    m_suppressModelMutationHook = true;
    m_blocks->reconcile(reverted, false);
    m_suppressModelMutationHook = false;

    QVector<BlockChange> remaining;
    for (const BlockChange &c : m_changes->rawChanges()) {
        if (c.blockId != blockId) {
            remaining.append(c);
        }
    }
    m_changes->setChanges(remaining, reverted);
    updateBlockChangeBadges();

    syncDerivedAfterModelChange(m_activeBlockId);
    m_sync->markDirty();
}

void DocumentController::dismissChange(const QString &blockId) {
    if (m_restoring) {
        return;
    }
    QVector<BlockChange> remaining;
    bool removed = false;
    for (const BlockChange &c : m_changes->rawChanges()) {
        if (c.blockId == blockId) {
            removed = true;
        } else {
            remaining.append(c);
        }
    }
    if (!removed) {
        return;
    }
    m_changes->setChanges(remaining, m_blocks->toBlockDocument());
    updateBlockChangeBadges();
}

void DocumentController::dismissAllChanges() {
    if (m_restoring || m_changes->count() == 0) {
        return;
    }
    m_changes->clear();
    m_blocks->clearChangeKinds();
}

void DocumentController::acceptConflictIncoming(const QString &blockId) {
    if (m_restoring) {
        return;
    }
    const auto conflict = m_conflicts->findConflict(blockId);
    if (!conflict.has_value()) {
        return;
    }
    pushHistoryCheckpoint({});

    MarkdownBlockDocument draft = m_blocks->toBlockDocument();
    if (!conflict->external.has_value()) {
        // External side deleted this block.
        draft.blocks.erase(
            std::remove_if(
                draft.blocks.begin(),
                draft.blocks.end(),
                [&blockId](const MarkdownBlock &b) { return b.id == blockId; }),
            draft.blocks.end());
    } else {
        const MarkdownSplitResult split = splitMarkdownBlocks(*conflict->external);
        const MarkdownBlockKind kind =
            split.blocks.isEmpty() ? MarkdownBlockKind::Paragraph : split.blocks.first().kind;
        bool found = false;
        for (auto &block : draft.blocks) {
            if (block.id == blockId) {
                block.text = *conflict->external;
                block.kind = kind;
                found = true;
                break;
            }
        }
        if (!found) {
            MarkdownBlock restored;
            restored.id = blockId;
            restored.text = *conflict->external;
            restored.gap = QStringLiteral("\n\n");
            restored.kind = kind;
            draft.blocks.append(std::move(restored));
        }
    }

    m_suppressModelMutationHook = true;
    m_blocks->reconcile(draft, false);
    m_suppressModelMutationHook = false;

    m_conflicts->removeConflict(blockId);
    syncDerivedAfterModelChange(m_activeBlockId);
    m_sync->markDirty();
}

void DocumentController::keepConflictDraft(const QString &blockId) {
    if (m_restoring) {
        return;
    }
    m_conflicts->removeConflict(blockId);
}

void DocumentController::setSnapshotsMode(bool open) {
    if (m_snapshotsMode == open) {
        return;
    }
    m_snapshotsMode = open;
    emit snapshotsModeChanged();
}

void DocumentController::selectSnapshot(int version, const QString &content) {
    m_snapshots->setSnapshotContent(version, content);
    m_snapshots->setSelectedVersion(version);

    const MarkdownSplitResult split = splitMarkdownBlocks(content);
    MarkdownBlockDocument doc;
    doc.leading = split.leading;
    int seq = 0;
    doc.blocks = identifyBlocks(
        QVector<KnownMarkdownBlock>{},
        split.blocks,
        [&seq]() { return QStringLiteral("snap-%1").arg(++seq); });

    m_snapshotBlocks->reconcile(doc, true);
    m_snapshotOutline->syncFromBlocks(m_snapshotBlocks.get());
}

void DocumentController::addOrUpdateSnapshot(
    int version,
    const QString &name,
    const QString &saveType,
    const QString &createdAt,
    const QString &content) {
    m_snapshots->upsertSnapshot(DocumentSnapshotEntry{version, name, saveType, createdAt, content});
}

void DocumentController::clearSnapshots() {
    m_snapshots->clear();
    m_snapshotBlocks->clear();
    m_snapshotOutline->clear();
}

void DocumentController::requestCreateSnapshot() {
    emit createSnapshotRequested();
}

void DocumentController::requestRenameSnapshot(int version, const QString &name) {
    emit renameSnapshotRequested(version, name);
}

void DocumentController::requestRestoreSnapshot(int version) {
    emit restoreSnapshotRequested(version);
}

void DocumentController::requestDeleteSnapshot(int version) {
    emit deleteSnapshotRequested(version);
}

void DocumentController::openSelectionAssist() {
    m_assistOpen = true;
    m_assistBusy = false;
    m_assistHasTurn = false;
    m_assistMode.clear();
    m_assistProposedText.clear();
    m_assistExplanation.clear();
    m_assistError.clear();
    setPersistentSelectionActive(true);
    emit assistChanged();
}

void DocumentController::closeSelectionAssist() {
    const bool wasOpen = m_assistOpen;
    m_assistOpen = false;
    m_assistBusy = false;
    m_assistHasTurn = false;
    m_assistMode.clear();
    m_assistProposedText.clear();
    m_assistExplanation.clear();
    m_assistError.clear();
    setPersistentSelectionActive(false);
    if (wasOpen) {
        emit assistChanged();
    }
}

QString DocumentController::assistSystemPrompt() const {
    return documentAssistSystemPrompt();
}

QString DocumentController::buildAssistPromptForInstruction(const QString &instruction) const {
    if (m_assistHasTurn) {
        return buildAssistFollowUp(instruction);
    }
    return buildDocumentAssistPrompt(DocumentAssistRequest{
        m_blocks->serialize(),
        m_selectedText,
        instruction,
    });
}

void DocumentController::applyAssistReply(const QString &rawReply) {
    const AssistSelectionMode selMode =
        hasMultiBlockSelection() ? AssistSelectionMode::Multi : AssistSelectionMode::Single;
    const AssistReply parsed = parseAssistReply(rawReply, selMode);
    m_assistHasTurn = true;
    m_assistBusy = false;
    m_assistError.clear();
    m_assistMode = (parsed.mode == AssistReplyMode::Replace)
                       ? QStringLiteral("replace")
                       : QStringLiteral("note");
    m_assistProposedText = parsed.text;
    m_assistExplanation = parsed.why;
    emit assistChanged();
}

bool DocumentController::applyAssistReplacement(const QString &editedText) {
    if (m_restoring) {
        return false;
    }
    if (hasMultiBlockSelection()) {
        const int count = m_blocks->count();
        if (count == 0) {
            clearMultiBlockSelection();
            return false;
        }
        const int lo = std::clamp(m_selectionStartRow, 0, count - 1);
        const int hi = std::clamp(m_selectionEndRow, lo, count - 1);
        QStringList ids;
        for (int r = lo; r <= hi; ++r) {
            const QString id = m_blocks->blockIdAt(r);
            if (!id.isEmpty()) {
                ids.append(id);
            }
        }
        if (ids.isEmpty()) {
            return false;
        }
        m_blocks->replaceBlocksById(ids, editedText);
        clearMultiBlockSelection();
        closeSelectionAssist();
        return true;
    }

    const int targetRow = m_selectionBlockRow >= 0 ? m_selectionBlockRow : m_activeBlockRow;
    if (targetRow < 0 || targetRow >= m_blocks->count()) {
        return false;
    }
    const QString source = m_blocks->blockSourceAt(targetRow);
    QString updated;
    if (m_selectionStartOffset >= 0 && m_selectionEndOffset > m_selectionStartOffset &&
        m_selectionEndOffset <= source.size() &&
        source.mid(m_selectionStartOffset, m_selectionEndOffset - m_selectionStartOffset) ==
            m_selectedText) {
        updated = source.left(m_selectionStartOffset) + editedText +
                  source.mid(m_selectionEndOffset);
    } else if (!m_selectedText.isEmpty()) {
        const qsizetype idx = source.indexOf(m_selectedText);
        if (idx >= 0) {
            updated = source.left(idx) + editedText + source.mid(idx + m_selectedText.size());
        } else {
            updated = editedText;
        }
    } else {
        updated = editedText;
    }

    m_blocks->updateBlockSource(targetRow, updated);
    clearMultiBlockSelection();
    closeSelectionAssist();
    return true;
}

void DocumentController::setAssistBusy(bool busy) {
    if (m_assistBusy == busy) {
        return;
    }
    m_assistBusy = busy;
    emit assistChanged();
}

void DocumentController::setAssistError(const QString &error) {
    if (m_assistError == error && !m_assistBusy) {
        return;
    }
    m_assistBusy = false;
    m_assistError = error;
    emit assistChanged();
}

void DocumentController::requestSaveAs(
    const QString &format,
    const QString &directory,
    const QString &name,
    bool allowOverwrite) {
    m_saveAsAllowOverwrite = allowOverwrite;
    emit saveAsRequested(format, directory, name);
}

void DocumentController::requestGoogleDocImport(const QString &urlOrId) {
    emit googleDocImportRequested(urlOrId);
}

void DocumentController::requestOpenResource(const QString &uri) {
    emit openResourceRequested(uri);
}

}  // namespace nt::document_editor
