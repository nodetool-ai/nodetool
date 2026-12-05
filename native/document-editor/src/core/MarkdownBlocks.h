#pragma once
// The block model of a Markdown document: C++20 port of
// packages/protocol/src/markdown-blocks.ts. The TypeScript is the reference.
// tests/markdown-blocks.oracle.test.mjs runs both on the same corpus and fails
// on any difference, so keep them in lockstep.
//
// Thread affinity: thread-safe. All types are pure value types and all
// functions are pure with no mutable shared state.

#include <QString>
#include <QVector>
#include <functional>
#include <optional>

namespace nt::document_editor {

// What a block is, as far as splitting can tell from its first line.
enum class MarkdownBlockKind {
    FrontMatter,
    Fence,
    Heading,
    Rule,
    List,
    Html,
    IndentedCode,
    Definition,
    Table,
    Quote,
    Paragraph,
};

QString markdownBlockKindToString(MarkdownBlockKind kind);
std::optional<MarkdownBlockKind> markdownBlockKindFromString(const QString& value);

// One block as cut from the file.
// Thread affinity: thread-safe value type.
struct MarkdownBlockSource {
    QString text;
    QString gap;
    MarkdownBlockKind kind = MarkdownBlockKind::Paragraph;

    bool operator==(const MarkdownBlockSource&) const = default;
};

// A block with its stable id.
// Thread affinity: thread-safe value type.
struct MarkdownBlock {
    QString id;
    QString text;
    QString gap;
    MarkdownBlockKind kind = MarkdownBlockKind::Paragraph;

    bool operator==(const MarkdownBlock&) const = default;
};

// Result of splitMarkdownBlocks.
// Thread affinity: thread-safe value type.
struct MarkdownSplitResult {
    QString leading;
    QVector<MarkdownBlockSource> blocks;

    bool operator==(const MarkdownSplitResult&) const = default;
};

// A Markdown file as blocks. `leading` is the blank space before the first.
// Thread affinity: thread-safe value type.
struct MarkdownBlockDocument {
    QString leading;
    QVector<MarkdownBlock> blocks;

    bool operator==(const MarkdownBlockDocument&) const = default;
};

// What a stored block id cache holds per block. `text` enables similarity.
// Thread affinity: thread-safe value type.
struct KnownMarkdownBlock {
    QString id;
    std::optional<QString> hash;
    std::optional<QString> text;

    bool operator==(const KnownMarkdownBlock&) const = default;
};
using MarkdownBlockRef = KnownMarkdownBlock;

// Who made a block operation.
enum class MarkdownBlockAuthorKind {
    Person,
    Agent,
    Workflow,
    Outside,
};

QString markdownBlockAuthorKindToString(MarkdownBlockAuthorKind kind);
std::optional<MarkdownBlockAuthorKind> markdownBlockAuthorKindFromString(const QString& value);

// Thread affinity: thread-safe value type.
struct MarkdownBlockAuthor {
    MarkdownBlockAuthorKind kind = MarkdownBlockAuthorKind::Person;
    std::optional<QString> id;

    bool operator==(const MarkdownBlockAuthor&) const = default;
};

// Kind of one block operation.
enum class MarkdownBlockOpKind {
    Create,
    Delete,
    Move,
    SetContent,
};

QString markdownBlockOpKindToString(MarkdownBlockOpKind kind);
std::optional<MarkdownBlockOpKind> markdownBlockOpKindFromString(const QString& value);

// One block operation. Position is given by `after`, the id of the block the
// operated block follows, or nullopt for the first position.
// Thread affinity: thread-safe value type.
struct MarkdownBlockOp {
    MarkdownBlockOpKind op = MarkdownBlockOpKind::SetContent;
    QString id;
    std::optional<QString> after;
    QString text;
    QString gap;
    MarkdownBlockKind kind = MarkdownBlockKind::Paragraph;
    MarkdownBlockAuthor author;

    static MarkdownBlockOp create(
        QString id,
        std::optional<QString> after,
        QString text,
        QString gap,
        MarkdownBlockKind kind,
        MarkdownBlockAuthor author);
    static MarkdownBlockOp remove(QString id, MarkdownBlockAuthor author);
    static MarkdownBlockOp move(
        QString id,
        std::optional<QString> after,
        MarkdownBlockAuthor author);
    static MarkdownBlockOp setContent(
        QString id,
        QString text,
        QString gap,
        MarkdownBlockKind kind,
        MarkdownBlockAuthor author);

    bool operator==(const MarkdownBlockOp&) const = default;
};
using BlockOp = MarkdownBlockOp;

// Result of convertOutsideWrite.
// Thread affinity: thread-safe value type.
struct OutsideWriteResult {
    MarkdownBlockDocument document;
    QVector<MarkdownBlockOp> ops;

    bool operator==(const OutsideWriteResult&) const = default;
};

// Why a block conflicted in a three-way merge.
enum class MarkdownBlockConflictReason {
    Modified,
    Deleted,
};

QString markdownBlockConflictReasonToString(MarkdownBlockConflictReason reason);
std::optional<MarkdownBlockConflictReason> markdownBlockConflictReasonFromString(const QString& value);

// A block both sides changed. The draft's value was kept.
// Thread affinity: thread-safe value type.
struct MarkdownBlockConflict {
    QString blockId;
    MarkdownBlockConflictReason reason = MarkdownBlockConflictReason::Modified;
    std::optional<QString> local;
    std::optional<QString> external;

    bool operator==(const MarkdownBlockConflict&) const = default;
};
using DocumentMergeConflict = MarkdownBlockConflict;

// Result of mergeBlockDocuments.
// Thread affinity: thread-safe value type.
struct MergeBlockDocumentsResult {
    MarkdownBlockDocument document;
    QVector<MarkdownBlockConflict> conflicts;
    MarkdownBlockDocument nextBase;

    bool operator==(const MergeBlockDocumentsResult&) const = default;
};

// Cut a Markdown file into blocks. Joining the result with joinMarkdownBlocks
// returns `source` byte for byte.
MarkdownSplitResult splitMarkdownBlocks(const QString& source);

// Join blocks back into a file.
QString joinMarkdownBlocks(const QString& leading, const QVector<MarkdownBlockSource>& blocks);
QString joinMarkdownBlocks(const QString& leading, const QVector<MarkdownBlock>& blocks);

// The file a block document stands for.
QString serializeMarkdownBlocks(const MarkdownBlockDocument& document);

// A 53-bit content hash of a block's text, as 14 lowercase hex digits.
// Matches packages/protocol/src/markdown-blocks.ts bit-for-bit.
QString hashMarkdownBlock(const QString& text);

// Dice coefficient of the two texts' word sets, from 0 to 1.
double markdownBlockSimilarity(const QString& a, const QString& b);

// Give each block of `next` a stable id by matching with `previous`.
QVector<MarkdownBlock> identifyBlocks(
    const QVector<KnownMarkdownBlock>& previous,
    const QVector<MarkdownBlockSource>& next,
    const std::function<QString()>& newId);

// Convenience overload accepting previous MarkdownBlocks directly.
QVector<MarkdownBlock> identifyBlocks(
    const QVector<MarkdownBlock>& previous,
    const QVector<MarkdownBlockSource>& next,
    const std::function<QString()>& newId);

// The operations that turn `base` into `next`, matched by block id.
QVector<MarkdownBlockOp> diffBlocks(
    const QVector<MarkdownBlock>& base,
    const QVector<MarkdownBlock>& next,
    const MarkdownBlockAuthor& author);

// Apply operations in order.
QVector<MarkdownBlock> applyBlockOps(
    const QVector<MarkdownBlock>& blocks,
    const QVector<MarkdownBlockOp>& ops);

// Turn a write that did not come through the editor into block operations
// against `base`.
OutsideWriteResult convertOutsideWrite(
    const MarkdownBlockDocument& base,
    const QString& source,
    const MarkdownBlockAuthor& author,
    const std::function<QString()>& newId);

// Three-way merge of an outside write (`remote`) into a draft (`local`), per
// block. The draft wins where both changed a block.
MergeBlockDocumentsResult mergeBlockDocuments(
    const MarkdownBlockDocument& base,
    const MarkdownBlockDocument& local,
    const MarkdownBlockDocument& remote);

}  // namespace nt::document_editor
