#pragma once
// Block change marks, reverts, line-level diff, and staged proposal
// reconciliation: C++20 port of
// C++20 port of documentChanges.ts and the pure diff /
// reconciliation logic from DocumentProposalPanel.tsx.
//
// Thread affinity: thread-safe. All types are pure value types and all
// functions are pure with no mutable shared state.

#include "core/MarkdownBlocks.h"

#include <QString>
#include <QVector>
#include <optional>

namespace nt::document_editor {

enum class BlockChangeKind {
    Modified,
    Inserted,
    Deleted,
};

// One marked block change from an outside/agent write.
// Thread affinity: thread-safe value type.
struct BlockChange {
    BlockChangeKind kind = BlockChangeKind::Modified;
    QString blockId;
    // Previous text when kind == Modified.
    QString previousText;
    // Previous block when kind == Deleted.
    std::optional<MarkdownBlock> previousBlock;
    // The block it followed when kind == Deleted, or nullopt when it was first.
    std::optional<QString> afterId;

    static BlockChange modified(QString blockId, QString previousText);
    static BlockChange inserted(QString blockId);
    static BlockChange deleted(
        QString blockId,
        MarkdownBlock previousBlock,
        std::optional<QString> afterId);

    bool operator==(const BlockChange&) const = default;
};

// The changes that took `before` to `after`, in document order.
QVector<BlockChange> diffBlockChanges(
    const MarkdownBlockDocument& before,
    const MarkdownBlockDocument& after);

// Add `incoming` to the marks already shown, preserving earliest content and
// dropping inserted-then-deleted blocks.
QVector<BlockChange> mergeBlockChanges(
    const QVector<BlockChange>& existing,
    const QVector<BlockChange>& incoming);

// Undo one change on `document`.
MarkdownBlockDocument revertBlockChange(
    const MarkdownBlockDocument& document,
    const BlockChange& change);

enum class DiffLineKind {
    Unchanged,
    Added,
    Removed,
};

// One line of a line-level diff.
// Thread affinity: thread-safe value type.
struct DiffLine {
    DiffLineKind kind = DiffLineKind::Unchanged;
    QString text;

    bool operator==(const DiffLine&) const = default;
};

// Line-level LCS diff between `before` and `after` with prefix/suffix trimming.
QVector<DiffLine> computeLineDiff(const QString& before, const QString& after);

// Pairs unambiguous 1-to-1 in-place block replacements between two exact
// anchors so a rewritten block still keeps its base block id during 3-way
// reconciliation.
MarkdownBlockDocument alignInPlaceReplacements(
    const MarkdownBlockDocument& base,
    const MarkdownBlockDocument& doc);

enum class ProposalReconciliationKind {
    Clean,
    Merged,
    Conflict,
};

// Result of reconciling a staged proposal draft against live content.
// Thread affinity: thread-safe value type.
struct ProposalReconciliation {
    ProposalReconciliationKind kind = ProposalReconciliationKind::Clean;
    QString mergedContent;
    int conflictCount = 0;

    bool operator==(const ProposalReconciliation&) const = default;
};

// Reconciles a staged proposal draft against the document's live content via a
// 3-way Markdown block merge.
ProposalReconciliation reconcileProposalWithCurrent(
    const QString& baseContent,
    const QString& currentContent,
    const QString& draftContent);

}  // namespace nt::document_editor
