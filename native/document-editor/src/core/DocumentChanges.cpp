#include "core/DocumentChanges.h"

#include <QHash>
#include <QSet>
#include <QStringList>
#include <algorithm>
#include <cstdint>
#include <utility>
#include <vector>

namespace nt::document_editor {

namespace {

constexpr int64_t kMaxLineLcsCells = 250'000;

QStringList splitDiffLines(const QString& text) {
    if (text.isEmpty()) {
        return {};
    }
    QString normalized = text;
    normalized.replace(QStringLiteral("\r\n"), QStringLiteral("\n"));
    return normalized.split(QLatin1Char('\n'), Qt::KeepEmptyParts);
}

}  // namespace

BlockChange BlockChange::modified(QString blockId, QString previousText) {
    BlockChange change;
    change.kind = BlockChangeKind::Modified;
    change.blockId = std::move(blockId);
    change.previousText = std::move(previousText);
    return change;
}

BlockChange BlockChange::inserted(QString blockId) {
    BlockChange change;
    change.kind = BlockChangeKind::Inserted;
    change.blockId = std::move(blockId);
    return change;
}

BlockChange BlockChange::deleted(
    QString blockId,
    MarkdownBlock previousBlock,
    std::optional<QString> afterId) {
    BlockChange change;
    change.kind = BlockChangeKind::Deleted;
    change.blockId = std::move(blockId);
    change.previousBlock = std::move(previousBlock);
    change.afterId = std::move(afterId);
    return change;
}

QVector<BlockChange> diffBlockChanges(
    const MarkdownBlockDocument& before,
    const MarkdownBlockDocument& after) {
    QHash<QString, MarkdownBlock> oldById;
    oldById.reserve(before.blocks.size());
    for (const auto& block : before.blocks) {
        oldById.insert(block.id, block);
    }

    QSet<QString> kept;
    kept.reserve(after.blocks.size());
    for (const auto& block : after.blocks) {
        kept.insert(block.id);
    }

    QVector<BlockChange> changes;
    for (const auto& block : after.blocks) {
        const auto prevIt = oldById.constFind(block.id);
        if (prevIt == oldById.constEnd()) {
            changes.append(BlockChange::inserted(block.id));
        } else if (prevIt.value().text != block.text) {
            changes.append(BlockChange::modified(block.id, prevIt.value().text));
        }
    }

    for (qsizetype index = 0; index < before.blocks.size(); ++index) {
        const auto& block = before.blocks.at(index);
        if (!kept.contains(block.id)) {
            const std::optional<QString> afterId =
                index > 0 ? std::optional<QString>(before.blocks.at(index - 1).id) : std::nullopt;
            changes.append(BlockChange::deleted(block.id, block, afterId));
        }
    }

    return changes;
}

QVector<BlockChange> mergeBlockChanges(
    const QVector<BlockChange>& existing,
    const QVector<BlockChange>& incoming) {
    QVector<std::optional<BlockChange>> entries;
    QHash<QString, qsizetype> indexById;
    entries.reserve(existing.size() + incoming.size());

    for (const auto& change : existing) {
        const auto it = indexById.constFind(change.blockId);
        if (it != indexById.constEnd()) {
            entries[it.value()] = change;
        } else {
            indexById.insert(change.blockId, entries.size());
            entries.append(change);
        }
    }

    for (const auto& change : incoming) {
        const auto it = indexById.constFind(change.blockId);
        if (it == indexById.constEnd()) {
            indexById.insert(change.blockId, entries.size());
            entries.append(change);
            continue;
        }
        const qsizetype slotIndex = it.value();
        const std::optional<BlockChange>& slot = entries.at(slotIndex);
        if (!slot.has_value()) {
            indexById.insert(change.blockId, entries.size());
            entries.append(change);
            continue;
        }
        const BlockChange earlier = *slot;
        if (earlier.kind == BlockChangeKind::Inserted) {
            if (change.kind == BlockChangeKind::Deleted) {
                entries[slotIndex] = std::nullopt;
                indexById.remove(change.blockId);
            }
            continue;
        }
        if (earlier.kind == BlockChangeKind::Modified && change.kind == BlockChangeKind::Deleted) {
            BlockChange combined = change;
            if (combined.previousBlock.has_value()) {
                combined.previousBlock->text = earlier.previousText;
            }
            entries[slotIndex] = std::move(combined);
        }
    }

    QVector<BlockChange> merged;
    merged.reserve(entries.size());
    for (const auto& entry : entries) {
        if (entry.has_value()) {
            merged.append(*entry);
        }
    }
    return merged;
}

MarkdownBlockDocument revertBlockChange(
    const MarkdownBlockDocument& document,
    const BlockChange& change) {
    if (change.kind == BlockChangeKind::Modified) {
        MarkdownBlockDocument next = document;
        for (auto& block : next.blocks) {
            if (block.id == change.blockId) {
                block.text = change.previousText;
            }
        }
        return next;
    }

    if (change.kind == BlockChangeKind::Inserted) {
        MarkdownBlockDocument next;
        next.leading = document.leading;
        next.blocks.reserve(document.blocks.size());
        for (const auto& block : document.blocks) {
            if (block.id != change.blockId) {
                next.blocks.append(block);
            }
        }
        return next;
    }

    // Deleted: restore after `afterId`, or first if absent.
    for (const auto& block : document.blocks) {
        if (block.id == change.blockId) {
            return document;
        }
    }
    if (!change.previousBlock.has_value()) {
        return document;
    }

    qsizetype at = 0;
    if (change.afterId.has_value()) {
        qsizetype found = -1;
        for (qsizetype i = 0; i < document.blocks.size(); ++i) {
            if (document.blocks.at(i).id == *change.afterId) {
                found = i;
                break;
            }
        }
        at = found + 1;
    }

    MarkdownBlockDocument next = document;
    MarkdownBlock restored = *change.previousBlock;
    restored.gap = QStringLiteral("\n\n");
    if (at == next.blocks.size() && at > 0) {
        const QString lastGap = next.blocks.at(at - 1).gap;
        restored.gap = lastGap;
        next.blocks[at - 1].gap = QStringLiteral("\n\n");
    }
    next.blocks.insert(at, std::move(restored));
    return next;
}

QVector<DiffLine> computeLineDiff(const QString& before, const QString& after) {
    const QStringList a = splitDiffLines(before);
    const QStringList b = splitDiffLines(after);

    qsizetype prefix = 0;
    const qsizetype maxPrefix = std::min(a.size(), b.size());
    while (prefix < maxPrefix && a.at(prefix) == b.at(prefix)) {
        ++prefix;
    }

    qsizetype suffix = 0;
    const qsizetype maxSuffix = std::min(a.size() - prefix, b.size() - prefix);
    while (suffix < maxSuffix && a.at(a.size() - 1 - suffix) == b.at(b.size() - 1 - suffix)) {
        ++suffix;
    }

    QVector<DiffLine> result;
    const qsizetype m = a.size() - prefix - suffix;
    const qsizetype n = b.size() - prefix - suffix;

    result.reserve(prefix + suffix + m + n);
    for (qsizetype i = 0; i < prefix; ++i) {
        result.append(DiffLine{DiffLineKind::Unchanged, a.at(i)});
    }

    if (m > 0 || n > 0) {
        if (static_cast<int64_t>(m) * static_cast<int64_t>(n) > kMaxLineLcsCells) {
            for (qsizetype i = 0; i < m; ++i) {
                result.append(DiffLine{DiffLineKind::Removed, a.at(prefix + i)});
            }
            for (qsizetype j = 0; j < n; ++j) {
                result.append(DiffLine{DiffLineKind::Added, b.at(prefix + j)});
            }
        } else {
            const size_t width = static_cast<size_t>(n + 1);
            std::vector<uint32_t> dp(static_cast<size_t>(m + 1) * width, 0);
            for (qsizetype i = m - 1; i >= 0; --i) {
                for (qsizetype j = n - 1; j >= 0; --j) {
                    const size_t ui = static_cast<size_t>(i);
                    const size_t uj = static_cast<size_t>(j);
                    if (a.at(prefix + i) == b.at(prefix + j)) {
                        dp[ui * width + uj] = dp[(ui + 1) * width + (uj + 1)] + 1;
                    } else {
                        const uint32_t down = dp[(ui + 1) * width + uj];
                        const uint32_t right = dp[ui * width + (uj + 1)];
                        dp[ui * width + uj] = down >= right ? down : right;
                    }
                }
            }
            qsizetype i = 0;
            qsizetype j = 0;
            while (i < m && j < n) {
                const size_t ui = static_cast<size_t>(i);
                const size_t uj = static_cast<size_t>(j);
                if (a.at(prefix + i) == b.at(prefix + j)) {
                    result.append(DiffLine{DiffLineKind::Unchanged, a.at(prefix + i)});
                    ++i;
                    ++j;
                } else if (dp[(ui + 1) * width + uj] >= dp[ui * width + (uj + 1)]) {
                    result.append(DiffLine{DiffLineKind::Removed, a.at(prefix + i)});
                    ++i;
                } else {
                    result.append(DiffLine{DiffLineKind::Added, b.at(prefix + j)});
                    ++j;
                }
            }
            while (i < m) {
                result.append(DiffLine{DiffLineKind::Removed, a.at(prefix + i)});
                ++i;
            }
            while (j < n) {
                result.append(DiffLine{DiffLineKind::Added, b.at(prefix + j)});
                ++j;
            }
        }
    }

    for (qsizetype i = a.size() - suffix; i < a.size(); ++i) {
        result.append(DiffLine{DiffLineKind::Unchanged, a.at(i)});
    }
    return result;
}

MarkdownBlockDocument alignInPlaceReplacements(
    const MarkdownBlockDocument& base,
    const MarkdownBlockDocument& doc) {
    QHash<QString, qsizetype> baseIndexById;
    baseIndexById.reserve(base.blocks.size());
    for (qsizetype i = 0; i < base.blocks.size(); ++i) {
        baseIndexById.insert(base.blocks.at(i).id, i);
    }

    QSet<QString> docIds;
    docIds.reserve(doc.blocks.size());
    for (const auto& block : doc.blocks) {
        docIds.insert(block.id);
    }

    QVector<std::pair<qsizetype, qsizetype>> anchors;
    anchors.append({-1, -1});
    qsizetype lastBaseIndex = -1;
    for (qsizetype docIndex = 0; docIndex < doc.blocks.size(); ++docIndex) {
        const auto it = baseIndexById.constFind(doc.blocks.at(docIndex).id);
        if (it != baseIndexById.constEnd() && it.value() > lastBaseIndex) {
            anchors.append({it.value(), docIndex});
            lastBaseIndex = it.value();
        }
    }
    anchors.append({base.blocks.size(), doc.blocks.size()});

    bool changed = false;
    QVector<MarkdownBlock> nextBlocks = doc.blocks;
    for (qsizetype k = 0; k + 1 < anchors.size(); ++k) {
        const auto [bStart, dStart] = anchors.at(k);
        const auto [bEnd, dEnd] = anchors.at(k + 1);
        QVector<qsizetype> missingBase;
        for (qsizetype i = bStart + 1; i < bEnd; ++i) {
            if (!docIds.contains(base.blocks.at(i).id)) {
                missingBase.append(i);
            }
        }
        QVector<qsizetype> createdDoc;
        for (qsizetype j = dStart + 1; j < dEnd; ++j) {
            if (!baseIndexById.contains(doc.blocks.at(j).id)) {
                createdDoc.append(j);
            }
        }
        if (missingBase.size() == 1 && createdDoc.size() == 1) {
            nextBlocks[createdDoc.at(0)].id = base.blocks.at(missingBase.at(0)).id;
            changed = true;
        }
    }

    return changed ? MarkdownBlockDocument{doc.leading, std::move(nextBlocks)} : doc;
}

ProposalReconciliation reconcileProposalWithCurrent(
    const QString& baseContent,
    const QString& currentContent,
    const QString& draftContent) {
    if (currentContent == baseContent) {
        return ProposalReconciliation{
            ProposalReconciliationKind::Clean,
            draftContent,
            0,
        };
    }
    if (currentContent == draftContent) {
        return ProposalReconciliation{
            ProposalReconciliationKind::Merged,
            draftContent,
            0,
        };
    }

    int seq = 0;
    const auto nextId = [&seq]() -> QString {
        return QStringLiteral("proposal-block-%1").arg(++seq);
    };
    const MarkdownSplitResult baseSplit = splitMarkdownBlocks(baseContent);
    const MarkdownBlockDocument baseDoc{
        baseSplit.leading,
        identifyBlocks(QVector<KnownMarkdownBlock>{}, baseSplit.blocks, nextId),
    };
    const MarkdownBlockDocument localDoc = alignInPlaceReplacements(
        baseDoc,
        convertOutsideWrite(
            baseDoc, currentContent, MarkdownBlockAuthor{MarkdownBlockAuthorKind::Person, std::nullopt}, nextId)
            .document);
    const MarkdownBlockDocument proposedDoc = alignInPlaceReplacements(
        baseDoc,
        convertOutsideWrite(
            baseDoc, draftContent, MarkdownBlockAuthor{MarkdownBlockAuthorKind::Agent, std::nullopt}, nextId)
            .document);
    const MergeBlockDocumentsResult merged = mergeBlockDocuments(baseDoc, localDoc, proposedDoc);

    QSet<QString> baseIds;
    for (const auto& block : baseDoc.blocks) {
        baseIds.insert(block.id);
    }
    QSet<QString> localIds;
    for (const auto& block : localDoc.blocks) {
        localIds.insert(block.id);
    }
    QSet<QString> remoteIds;
    for (const auto& block : proposedDoc.blocks) {
        remoteIds.insert(block.id);
    }
    QSet<QString> survivingBaseIds;
    for (const QString& id : baseIds) {
        if (localIds.contains(id) && remoteIds.contains(id)) {
            survivingBaseIds.insert(id);
        }
    }

    struct AnchorSet {
        bool hasNullAnchor = false;
        QSet<QString> ids;
    };
    const auto creationAnchors = [&survivingBaseIds, &baseIds](const MarkdownBlockDocument& doc) -> AnchorSet {
        AnchorSet anchors;
        std::optional<QString> lastSurviving;
        for (const auto& block : doc.blocks) {
            if (survivingBaseIds.contains(block.id)) {
                lastSurviving = block.id;
            } else if (!baseIds.contains(block.id)) {
                if (lastSurviving.has_value()) {
                    anchors.ids.insert(*lastSurviving);
                } else {
                    anchors.hasNullAnchor = true;
                }
            }
        }
        return anchors;
    };

    const AnchorSet localCreations = creationAnchors(localDoc);
    const AnchorSet remoteCreations = creationAnchors(proposedDoc);
    int extraConflicts = 0;
    if (remoteCreations.hasNullAnchor && localCreations.hasNullAnchor) {
        ++extraConflicts;
    }
    for (const QString& anchor : remoteCreations.ids) {
        if (localCreations.ids.contains(anchor)) {
            ++extraConflicts;
        }
    }
    if (localDoc.leading != baseDoc.leading
        && proposedDoc.leading != baseDoc.leading
        && localDoc.leading != proposedDoc.leading) {
        ++extraConflicts;
    }

    const int conflictCount = static_cast<int>(merged.conflicts.size()) + extraConflicts;
    if (conflictCount > 0) {
        return ProposalReconciliation{
            ProposalReconciliationKind::Conflict,
            draftContent,
            conflictCount,
        };
    }

    return ProposalReconciliation{
        ProposalReconciliationKind::Merged,
        serializeMarkdownBlocks(merged.document),
        0,
    };
}

}  // namespace nt::document_editor
